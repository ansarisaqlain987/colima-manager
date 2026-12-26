use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};

pub const SETTINGS_FILE_NAME: &str = "settings.json";
pub const FIRST_RUN_MARKER_FILE_NAME: &str = "first-run-complete";

/// Application settings persisted as JSON in the app config directory.
///
/// Unknown keys are kept in `extra` and written back out, so fields added by a
/// newer version are not lost when this version saves the startup preference.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct AppSettings {
    pub open_window_at_launch: bool,
    #[serde(flatten)]
    pub extra: serde_json::Map<String, serde_json::Value>,
}

impl AppSettings {
    /// Reads settings without failing: a missing, unreadable, or malformed
    /// file yields the defaults (window hidden at launch).
    pub fn load(path: &Path) -> Self {
        std::fs::read_to_string(path)
            .ok()
            .and_then(|contents| serde_json::from_str(&contents).ok())
            .unwrap_or_default()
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

    /// Persists `open_window_at_launch` and returns the value that was stored.
    pub fn set_open_window_at_launch(&self, enabled: bool) -> Result<bool, String> {
        let Some(file) = &self.file else {
            return Err("Could not resolve the app settings directory.".to_string());
        };
        let mut settings = self
            .settings
            .lock()
            .map_err(|_| "App settings are unavailable.".to_string())?;
        let mut updated = settings.clone();
        updated.open_window_at_launch = enabled;
        updated.save(file)?;
        *settings = updated;
        Ok(settings.open_window_at_launch)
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
    fn settings_persist_and_preserve_unknown_fields() {
        let path = temp_settings_path("persist");
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(
            &path,
            br#"{"open_window_at_launch":false,"future_setting":42}"#,
        )
        .unwrap();

        let store = SettingsStore::load(Some(path.clone()));
        assert!(!store.current().open_window_at_launch);
        assert!(store.set_open_window_at_launch(true).unwrap());

        let saved: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(saved["open_window_at_launch"], true);
        assert_eq!(saved["future_setting"], 42);

        let reloaded = AppSettings::load(&path);
        assert!(reloaded.open_window_at_launch);
        assert_eq!(
            reloaded.extra.get("future_setting"),
            Some(&serde_json::json!(42))
        );

        assert!(!store.set_open_window_at_launch(false).unwrap());
        assert!(!AppSettings::load(&path).open_window_at_launch);

        remove(&path);
    }

    #[test]
    fn settings_store_creates_the_config_directory_when_saving() {
        let path = temp_settings_path("create-dir");
        let store = SettingsStore::load(Some(path.clone()));
        assert_eq!(store.current(), AppSettings::default());

        assert!(store.set_open_window_at_launch(true).unwrap());
        assert!(path.exists());
        assert!(store.current().open_window_at_launch);
        assert!(AppSettings::load(&path).open_window_at_launch);

        remove(&path);
    }

    #[test]
    fn settings_store_without_a_file_does_not_claim_persistence() {
        let store = SettingsStore::load(None);
        assert!(!store.current().open_window_at_launch);
        assert!(store.set_open_window_at_launch(true).is_err());
        assert!(!store.current().open_window_at_launch);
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
