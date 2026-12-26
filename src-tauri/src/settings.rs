use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};

pub const SETTINGS_FILE_NAME: &str = "settings.json";
pub const FIRST_RUN_MARKER_FILE_NAME: &str = "first-run-complete";
pub const DEFAULT_REFRESH_INTERVAL_SECONDS: u32 = 10;
pub const MIN_REFRESH_INTERVAL_SECONDS: u32 = 5;
pub const MAX_REFRESH_INTERVAL_SECONDS: u32 = 300;

const REFRESH_INTERVAL_ERROR: &str = "Refresh interval must be between 5 and 300 seconds.";

fn is_valid_refresh_interval(seconds: u32) -> bool {
    (MIN_REFRESH_INTERVAL_SECONDS..=MAX_REFRESH_INTERVAL_SECONDS).contains(&seconds)
}

/// Validates a refresh interval before it is persisted.
pub fn validate_refresh_interval(seconds: u32) -> Result<(), String> {
    if is_valid_refresh_interval(seconds) {
        Ok(())
    } else {
        Err(REFRESH_INTERVAL_ERROR.to_string())
    }
}

/// Deserializes the refresh interval leniently: a malformed or out-of-range
/// stored value must not fail startup, so it falls back to the default.
fn deserialize_refresh_interval<'de, D>(deserializer: D) -> Result<u32, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let value = serde_json::Value::deserialize(deserializer)?;
    Ok(value
        .as_u64()
        .and_then(|seconds| u32::try_from(seconds).ok())
        .filter(|seconds| is_valid_refresh_interval(*seconds))
        .unwrap_or(DEFAULT_REFRESH_INTERVAL_SECONDS))
}

/// Application settings persisted as JSON in the app config directory.
///
/// Unknown keys are kept in `extra` and written back out, so fields added by a
/// newer version are not lost when this version saves preferences. A missing or
/// invalid `refresh_interval_seconds` falls back to the 10 second default.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct AppSettings {
    pub open_window_at_launch: bool,
    pub auto_refresh: bool,
    #[serde(deserialize_with = "deserialize_refresh_interval")]
    pub refresh_interval_seconds: u32,
    pub notifications_enabled: bool,
    pub confirm_before_stop: bool,
    #[serde(flatten)]
    pub extra: serde_json::Map<String, serde_json::Value>,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            open_window_at_launch: false,
            auto_refresh: true,
            refresh_interval_seconds: DEFAULT_REFRESH_INTERVAL_SECONDS,
            notifications_enabled: true,
            confirm_before_stop: true,
            extra: serde_json::Map::new(),
        }
    }
}

impl AppSettings {
    /// Reads settings without failing: a missing, unreadable, or malformed
    /// file yields the defaults (window hidden at launch).
    pub fn load(path: &Path) -> Self {
        let mut settings: Self = std::fs::read_to_string(path)
            .ok()
            .and_then(|contents| serde_json::from_str(&contents).ok())
            .unwrap_or_default();
        if !is_valid_refresh_interval(settings.refresh_interval_seconds) {
            settings.refresh_interval_seconds = DEFAULT_REFRESH_INTERVAL_SECONDS;
        }
        settings
    }

    pub fn save(&self, path: &Path) -> Result<(), String> {
        let parent = path
            .parent()
            .ok_or_else(|| "Could not determine the app settings directory.".to_string())?;
        std::fs::create_dir_all(parent)
            .map_err(|error| format!("Could not create the app settings directory: {error}"))?;
        let contents = serde_json::to_string_pretty(self)
            .map_err(|error| format!("Could not serialize the app settings: {error}"))?;
        std::fs::write(path, format!("{contents}\n"))
            .map_err(|error| format!("Could not save the app settings: {error}"))
    }

    fn reset_preference_fields(&mut self) {
        let defaults = Self::default();
        self.open_window_at_launch = defaults.open_window_at_launch;
        self.auto_refresh = defaults.auto_refresh;
        self.refresh_interval_seconds = defaults.refresh_interval_seconds;
        self.notifications_enabled = defaults.notifications_enabled;
        self.confirm_before_stop = defaults.confirm_before_stop;
    }
}

/// Partial update for the persisted preference fields.
///
/// Omitted fields are left unchanged. The OS-managed launch-at-login state is
/// not part of this patch and is toggled through `set_launch_at_login`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct PreferencesPatch {
    pub open_window_at_launch: Option<bool>,
    pub auto_refresh: Option<bool>,
    pub refresh_interval_seconds: Option<u32>,
    pub notifications_enabled: Option<bool>,
    pub confirm_before_stop: Option<bool>,
}

impl PreferencesPatch {
    pub fn validate(&self) -> Result<(), String> {
        if let Some(seconds) = self.refresh_interval_seconds {
            validate_refresh_interval(seconds)?;
        }
        Ok(())
    }

    fn apply_to(&self, settings: &mut AppSettings) {
        if let Some(enabled) = self.open_window_at_launch {
            settings.open_window_at_launch = enabled;
        }
        if let Some(enabled) = self.auto_refresh {
            settings.auto_refresh = enabled;
        }
        if let Some(seconds) = self.refresh_interval_seconds {
            settings.refresh_interval_seconds = seconds;
        }
        if let Some(enabled) = self.notifications_enabled {
            settings.notifications_enabled = enabled;
        }
        if let Some(enabled) = self.confirm_before_stop {
            settings.confirm_before_stop = enabled;
        }
    }
}

/// Unified preferences snapshot returned to the frontend.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Preferences {
    pub launch_at_login: bool,
    pub open_window_at_launch: bool,
    pub auto_refresh: bool,
    pub refresh_interval_seconds: u32,
    pub notifications_enabled: bool,
    pub confirm_before_stop: bool,
    pub settings_path: String,
}

impl Preferences {
    pub fn from_settings(
        settings: &AppSettings,
        launch_at_login: bool,
        settings_path: String,
    ) -> Self {
        Self {
            launch_at_login,
            open_window_at_launch: settings.open_window_at_launch,
            auto_refresh: settings.auto_refresh,
            refresh_interval_seconds: settings.refresh_interval_seconds,
            notifications_enabled: settings.notifications_enabled,
            confirm_before_stop: settings.confirm_before_stop,
            settings_path,
        }
    }
}

/// Snapshot returned by `reset_preferences`.
///
/// A persisted reset is a success even when the OS-managed launch-at-login
/// cleanup could not complete. In that partial outcome the persisted snapshot
/// is still returned, with a `warning` describing the auto-start state that
/// was read (or assumed) afterwards.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ResetPreferencesResult {
    pub preferences: Preferences,
    pub warning: Option<String>,
}

/// In-memory settings store backed by `<app_config_dir>/settings.json`.
#[derive(Clone)]
pub struct SettingsStore {
    file: Option<PathBuf>,
    settings: Arc<Mutex<AppSettings>>,
}

impl SettingsStore {
    pub fn load(file: Option<PathBuf>) -> Self {
        let settings = file.as_deref().map(AppSettings::load).unwrap_or_default();
        Self {
            file,
            settings: Arc::new(Mutex::new(settings)),
        }
    }

    pub fn current(&self) -> AppSettings {
        self.settings
            .lock()
            .map(|settings| settings.clone())
            .unwrap_or_default()
    }

    pub fn path(&self) -> Option<&Path> {
        self.file.as_deref()
    }

    /// Applies only the present fields in `patch`, validates the interval, and
    /// only updates the in-memory settings after the file save succeeds.
    pub fn update_preferences(&self, patch: &PreferencesPatch) -> Result<AppSettings, String> {
        patch.validate()?;
        let Some(file) = self.file.as_deref() else {
            return Err("Could not resolve the app settings directory.".to_string());
        };
        let mut settings = self
            .settings
            .lock()
            .map_err(|_| "App settings are unavailable.".to_string())?;
        let mut updated = settings.clone();
        patch.apply_to(&mut updated);
        updated.save(file)?;
        *settings = updated;
        Ok(settings.clone())
    }

    /// Resets the five persisted preference fields to their defaults while
    /// keeping unknown keys intact.
    pub fn reset_preferences(&self) -> Result<AppSettings, String> {
        let Some(file) = self.file.as_deref() else {
            return Err("Could not resolve the app settings directory.".to_string());
        };
        let mut settings = self
            .settings
            .lock()
            .map_err(|_| "App settings are unavailable.".to_string())?;
        let mut updated = settings.clone();
        updated.reset_preference_fields();
        updated.save(file)?;
        *settings = updated;
        Ok(settings.clone())
    }
}

/// First launch always shows the window; later launches follow the preference.
pub fn should_show_main_window(first_run: bool, settings: &AppSettings) -> bool {
    first_run || settings.open_window_at_launch
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    fn temp_settings_path(label: &str) -> PathBuf {
        static NEXT_ID: AtomicUsize = AtomicUsize::new(0);
        let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
        std::env::temp_dir()
            .join(format!(
                "colima-manager-settings-{}-{}-{}",
                std::process::id(),
                id,
                label
            ))
            .join(SETTINGS_FILE_NAME)
    }

    fn remove(path: &Path) {
        if let Some(parent) = path.parent() {
            let _ = std::fs::remove_dir_all(parent);
        }
    }

    fn write_settings(path: &Path, contents: &str) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, contents).unwrap();
    }

    #[test]
    fn default_settings_have_safe_typed_values_and_snake_case_keys() {
        let settings = AppSettings::default();

        assert!(!settings.open_window_at_launch);
        assert!(settings.auto_refresh);
        assert_eq!(settings.refresh_interval_seconds, 10);
        assert!(settings.notifications_enabled);
        assert!(settings.confirm_before_stop);
        assert!(settings.extra.is_empty());

        assert_eq!(
            serde_json::to_value(&settings).unwrap(),
            serde_json::json!({
                "open_window_at_launch": false,
                "auto_refresh": true,
                "refresh_interval_seconds": 10,
                "notifications_enabled": true,
                "confirm_before_stop": true
            })
        );
    }

    #[test]
    fn old_settings_with_missing_preferences_fall_back_to_defaults() {
        let path = temp_settings_path("old-json");
        write_settings(
            &path,
            r#"{"open_window_at_launch":true,"future_setting":"kept"}"#,
        );

        let settings = AppSettings::load(&path);
        assert!(settings.open_window_at_launch);
        assert!(settings.auto_refresh);
        assert_eq!(settings.refresh_interval_seconds, 10);
        assert!(settings.notifications_enabled);
        assert!(settings.confirm_before_stop);
        assert_eq!(
            settings.extra.get("future_setting"),
            Some(&serde_json::json!("kept"))
        );

        remove(&path);
    }

    #[test]
    fn missing_or_malformed_settings_fall_back_to_default() {
        let path = temp_settings_path("fallback");
        assert_eq!(AppSettings::load(&path), AppSettings::default());
        assert!(!AppSettings::load(&path).open_window_at_launch);

        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, b"{not json").unwrap();
        assert_eq!(AppSettings::load(&path), AppSettings::default());

        std::fs::write(&path, br#"{"open_window_at_launch":"yes"}"#).unwrap();
        assert_eq!(AppSettings::load(&path), AppSettings::default());

        // A path that cannot be read as a file also falls back.
        let unreadable = temp_settings_path("unreadable");
        std::fs::create_dir_all(&unreadable).unwrap();
        assert_eq!(AppSettings::load(&unreadable), AppSettings::default());

        remove(&path);
        remove(&unreadable);
    }

    #[test]
    fn invalid_stored_refresh_interval_falls_back_without_losing_other_fields() {
        let path = temp_settings_path("invalid-interval");
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();

        for invalid in ["4", "301", "0", "-1", "\"ten\"", "null", "10.5"] {
            std::fs::write(
                &path,
                format!(
                    r#"{{"refresh_interval_seconds":{invalid},"auto_refresh":false,"future_setting":42}}"#
                ),
            )
            .unwrap();

            let settings = AppSettings::load(&path);
            assert_eq!(
                settings.refresh_interval_seconds, 10,
                "interval {invalid} should fall back"
            );
            assert!(!settings.auto_refresh);
            assert_eq!(
                settings.extra.get("future_setting"),
                Some(&serde_json::json!(42))
            );
        }

        for valid in [5, 10, 300] {
            std::fs::write(
                &path,
                format!(
                    r#"{{"refresh_interval_seconds":{valid},"auto_refresh":false,"future_setting":42}}"#
                ),
            )
            .unwrap();

            let settings = AppSettings::load(&path);
            assert_eq!(settings.refresh_interval_seconds, valid);
            assert!(!settings.auto_refresh);
        }

        remove(&path);
    }

    #[test]
    fn update_preferences_persists_only_present_fields_and_preserves_unknown_fields() {
        let path = temp_settings_path("persist");
        write_settings(
            &path,
            r#"{"open_window_at_launch":false,"future_setting":42}"#,
        );

        let store = SettingsStore::load(Some(path.clone()));
        let updated = store
            .update_preferences(&PreferencesPatch {
                auto_refresh: Some(false),
                refresh_interval_seconds: Some(45),
                ..Default::default()
            })
            .unwrap();

        assert!(!updated.open_window_at_launch);
        assert!(!updated.auto_refresh);
        assert_eq!(updated.refresh_interval_seconds, 45);
        assert!(updated.notifications_enabled);
        assert!(updated.confirm_before_stop);
        assert_eq!(
            updated.extra.get("future_setting"),
            Some(&serde_json::json!(42))
        );

        let saved: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(saved["open_window_at_launch"], false);
        assert_eq!(saved["auto_refresh"], false);
        assert_eq!(saved["refresh_interval_seconds"], 45);
        assert_eq!(saved["notifications_enabled"], true);
        assert_eq!(saved["confirm_before_stop"], true);
        assert_eq!(saved["future_setting"], 42);
        assert_eq!(AppSettings::load(&path), updated);

        let updated = store
            .update_preferences(&PreferencesPatch {
                open_window_at_launch: Some(true),
                ..Default::default()
            })
            .unwrap();
        assert!(updated.open_window_at_launch);
        assert!(!updated.auto_refresh);
        assert_eq!(updated.refresh_interval_seconds, 45);
        assert!(AppSettings::load(&path).open_window_at_launch);
        let updated = store
            .update_preferences(&PreferencesPatch {
                open_window_at_launch: Some(false),
                ..Default::default()
            })
            .unwrap();
        assert!(!updated.open_window_at_launch);
        assert!(!store.current().open_window_at_launch);
        assert_eq!(
            AppSettings::load(&path).extra.get("future_setting"),
            Some(&serde_json::json!(42))
        );

        remove(&path);
    }

    #[test]
    fn settings_store_creates_the_config_directory_when_saving() {
        let path = temp_settings_path("create-dir");
        let store = SettingsStore::load(Some(path.clone()));
        assert_eq!(store.current(), AppSettings::default());

        let updated = store
            .update_preferences(&PreferencesPatch {
                open_window_at_launch: Some(true),
                ..Default::default()
            })
            .unwrap();
        assert!(updated.open_window_at_launch);
        assert!(path.exists());
        assert!(store.current().open_window_at_launch);
        assert!(AppSettings::load(&path).open_window_at_launch);

        remove(&path);
    }

    #[test]
    fn settings_store_without_a_file_does_not_claim_persistence() {
        let store = SettingsStore::load(None);
        assert_eq!(store.current(), AppSettings::default());
        assert!(store.path().is_none());
        assert!(store
            .update_preferences(&PreferencesPatch {
                open_window_at_launch: Some(true),
                ..Default::default()
            })
            .is_err());
        assert!(store.reset_preferences().is_err());
        assert_eq!(store.current(), AppSettings::default());
    }

    #[test]
    fn update_rejects_refresh_intervals_outside_the_supported_range() {
        let path = temp_settings_path("interval-validation");
        let store = SettingsStore::load(Some(path.clone()));
        let before = store.current();

        for invalid in [0, 4, 301, 1000] {
            let result = store.update_preferences(&PreferencesPatch {
                auto_refresh: Some(false),
                refresh_interval_seconds: Some(invalid),
                ..Default::default()
            });

            assert_eq!(
                result.unwrap_err(),
                "Refresh interval must be between 5 and 300 seconds."
            );
            assert_eq!(store.current(), before);
            assert!(!path.exists());
        }

        for valid in [5, 300] {
            let updated = store
                .update_preferences(&PreferencesPatch {
                    refresh_interval_seconds: Some(valid),
                    ..Default::default()
                })
                .unwrap();
            assert_eq!(updated.refresh_interval_seconds, valid);
        }

        remove(&path);
    }

    #[test]
    fn failed_save_does_not_update_in_memory_settings() {
        let directory_at_settings_path = temp_settings_path("save-failure");
        std::fs::create_dir_all(&directory_at_settings_path).unwrap();
        let store = SettingsStore::load(Some(directory_at_settings_path.clone()));
        let before = store.current();

        assert!(store
            .update_preferences(&PreferencesPatch {
                auto_refresh: Some(false),
                ..Default::default()
            })
            .is_err());
        assert_eq!(store.current(), before);

        assert!(store.reset_preferences().is_err());
        assert_eq!(store.current(), before);

        remove(&directory_at_settings_path);
    }

    #[test]
    fn reset_preferences_restores_defaults_and_preserves_unknown_fields() {
        let path = temp_settings_path("reset");
        write_settings(
            &path,
            r#"{
                "open_window_at_launch": true,
                "auto_refresh": false,
                "refresh_interval_seconds": 90,
                "notifications_enabled": false,
                "confirm_before_stop": false,
                "future_setting": {"nested": true}
            }"#,
        );

        let store = SettingsStore::load(Some(path.clone()));
        let reset = store.reset_preferences().unwrap();

        assert_eq!(
            reset,
            AppSettings {
                extra: reset.extra.clone(),
                ..Default::default()
            }
        );
        assert_eq!(
            reset.extra.get("future_setting"),
            Some(&serde_json::json!({"nested": true}))
        );
        assert_eq!(AppSettings::load(&path), reset);

        let saved: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(saved["open_window_at_launch"], false);
        assert_eq!(saved["auto_refresh"], true);
        assert_eq!(saved["refresh_interval_seconds"], 10);
        assert_eq!(saved["notifications_enabled"], true);
        assert_eq!(saved["confirm_before_stop"], true);
        assert_eq!(saved["future_setting"], serde_json::json!({"nested": true}));

        remove(&path);
    }

    #[test]
    fn preferences_patch_deserializes_with_optional_fields() {
        let patch: PreferencesPatch = serde_json::from_str(
            r#"{"open_window_at_launch":true,"refresh_interval_seconds":30,"future_patch_field":1}"#,
        )
        .unwrap();
        assert_eq!(
            patch,
            PreferencesPatch {
                open_window_at_launch: Some(true),
                refresh_interval_seconds: Some(30),
                ..Default::default()
            }
        );

        let empty: PreferencesPatch = serde_json::from_str("{}").unwrap();
        assert_eq!(empty, PreferencesPatch::default());
    }

    #[test]
    fn preferences_serialize_with_the_documented_snake_case_shape() {
        let settings = AppSettings {
            open_window_at_launch: true,
            auto_refresh: false,
            refresh_interval_seconds: 30,
            notifications_enabled: false,
            confirm_before_stop: false,
            ..Default::default()
        };
        let preferences = Preferences::from_settings(
            &settings,
            true,
            "/tmp/colima-manager/settings.json".to_string(),
        );

        assert_eq!(
            serde_json::to_value(preferences).unwrap(),
            serde_json::json!({
                "launch_at_login": true,
                "open_window_at_launch": true,
                "auto_refresh": false,
                "refresh_interval_seconds": 30,
                "notifications_enabled": false,
                "confirm_before_stop": false,
                "settings_path": "/tmp/colima-manager/settings.json"
            })
        );
    }

    #[test]
    fn first_run_always_shows_and_later_launches_follow_the_preference() {
        let hidden_startup = AppSettings::default();
        assert!(should_show_main_window(true, &hidden_startup));
        assert!(!should_show_main_window(false, &hidden_startup));

        let opened_startup = AppSettings {
            open_window_at_launch: true,
            ..Default::default()
        };
        assert!(should_show_main_window(true, &opened_startup));
        assert!(should_show_main_window(false, &opened_startup));
    }
}
