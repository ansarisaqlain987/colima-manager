use std::env;
use std::path::PathBuf;
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::TrayIconBuilder,
    AppHandle, Emitter, Manager, Wry,
};

#[derive(Debug, serde::Serialize)]
pub struct ColimaStatus {
    pub active: bool,
    pub container_runtime: Option<String>,
    pub cpu: Option<usize>,
    pub memory: Option<String>,
    pub disk: Option<String>,
}

impl ColimaStatus {
    fn inactive() -> Self {
        Self {
            active: false,
            container_runtime: None,
            cpu: None,
            memory: None,
            disk: None,
        }
    }
}

#[derive(serde::Deserialize)]
struct ColimaStatusJson {
    runtime: Option<String>,
    cpu: Option<i64>,
    memory: Option<i64>,
    disk: Option<i64>,
}

#[derive(Clone, Default)]
struct OperationState {
    busy: Arc<AtomicBool>,
}

struct OperationGuard {
    busy: Arc<AtomicBool>,
}

impl OperationState {
    fn begin(&self) -> Result<OperationGuard, String> {
        self.busy
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .map(|_| OperationGuard {
                busy: Arc::clone(&self.busy),
            })
            .map_err(|_| "Another Colima operation is already in progress.".to_string())
    }
}

impl Drop for OperationGuard {
    fn drop(&mut self) {
        self.busy.store(false, Ordering::Release);
    }
}

#[derive(Clone)]
struct TrayItems {
    toggle: MenuItem<Wry>,
    status: MenuItem<Wry>,
}

fn resolve_colima_path() -> Result<PathBuf, String> {
    if let Some(path) = env::var_os("COLIMA_PATH") {
        let path = PathBuf::from(path);
        return if path.is_file() {
            Ok(path)
        } else {
            Err(format!(
                "COLIMA_PATH is set but does not point to a valid executable: {}",
                path.display()
            ))
        };
    }

    let path_env =
        env::var_os("PATH").ok_or_else(|| "PATH environment variable is not set.".to_string())?;

    for dir in env::split_paths(&path_env) {
        let candidate = dir.join("colima");
        if candidate.is_file() {
            return Ok(candidate);
        }
    }

    Err("Colima executable not found in PATH. Install Colima or set COLIMA_PATH.".to_string())
}

fn build_colima_command() -> Result<Command, String> {
    Ok(Command::new(resolve_colima_path()?))
}

fn sanitize_string_arg(value: Option<String>) -> Option<String> {
    value
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
}

fn format_bytes(bytes: u64) -> String {
    const KIB: f64 = 1024.0;
    const MIB: f64 = KIB * 1024.0;
    const GIB: f64 = MIB * 1024.0;

    let (value, unit) = if bytes as f64 >= GIB {
        (bytes as f64 / GIB, "GB")
    } else if bytes as f64 >= MIB {
        (bytes as f64 / MIB, "MB")
    } else if bytes as f64 >= KIB {
        (bytes as f64 / KIB, "KB")
    } else {
        return format!("{bytes} B");
    };

    let rounded = (value * 10.0).round() / 10.0;
    if rounded.fract() == 0.0 {
        format!("{rounded:.0} {unit}")
    } else {
        format!("{rounded:.1} {unit}")
    }
}

fn parse_status_json(json: &str) -> Result<ColimaStatus, String> {
    let parsed: ColimaStatusJson = serde_json::from_str(json)
        .map_err(|error| format!("Could not parse Colima status: {error}"))?;

    let cpu = parsed
        .cpu
        .and_then(|value| usize::try_from(value).ok())
        .filter(|value| *value > 0);
    let size = |value: Option<i64>| {
        value
            .and_then(|value| u64::try_from(value).ok())
            .filter(|value| *value > 0)
            .map(format_bytes)
    };

    Ok(ColimaStatus {
        active: true,
        container_runtime: sanitize_string_arg(parsed.runtime),
        cpu,
        memory: size(parsed.memory),
        disk: size(parsed.disk),
    })
}

fn is_not_running_message(stdout: &str, stderr: &str) -> bool {
    format!("{stdout}\n{stderr}")
        .to_lowercase()
        .contains("is not running")
}

fn is_colima_missing_error(error: &str) -> bool {
    let error = error.to_lowercase();
    error.contains("colima executable not found")
        || error.contains("colima is not installed")
        || error.contains("colima_path")
}

fn validate_choice(
    label: &str,
    value: Option<String>,
    allowed: &[&str],
) -> Result<Option<String>, String> {
    let Some(value) = sanitize_string_arg(value) else {
        return Ok(None);
    };

    if allowed.contains(&value.as_str()) {
        Ok(Some(value))
    } else {
        Err(format!(
            "Invalid {label} \"{value}\". Expected one of: {}.",
            allowed.join(", ")
        ))
    }
}

fn build_start_flags(options: ColimaStartArgs) -> Result<Vec<String>, String> {
    let ColimaStartArgs {
        profile,
        cpu,
        memory,
        disk,
        arch,
        container_runtime,
        mount_type,
    } = options;
    let mut flags = vec!["start".to_string()];

    if let Some(profile) = sanitize_string_arg(profile) {
        flags.push("--profile".to_string());
        flags.push(profile);
    }
    if let Some(cpu) = cpu {
        if !(1..=64).contains(&cpu) {
            return Err("CPU must be between 1 and 64.".to_string());
        }
        flags.push("--cpus".to_string());
        flags.push(cpu.to_string());
    }
    if let Some(memory) = memory {
        if !memory.is_finite() || memory <= 0.0 || memory > 512.0 {
            return Err("Memory must be greater than 0 and at most 512 GB.".to_string());
        }
        flags.push("--memory".to_string());
        flags.push(memory.to_string());
    }
    if let Some(disk) = disk {
        if !(1..=8192).contains(&disk) {
            return Err("Disk must be between 1 and 8192 GB.".to_string());
        }
        flags.push("--disk".to_string());
        flags.push(disk.to_string());
    }
    if let Some(arch) = validate_choice("architecture", arch, &["aarch64", "x86_64"])? {
        flags.push("--arch".to_string());
        flags.push(arch);
    }
    if let Some(runtime) = validate_choice(
        "runtime",
        container_runtime,
        &["docker", "containerd", "incus"],
    )? {
        flags.push("--runtime".to_string());
        flags.push(runtime);
    }
    if let Some(mount_type) =
        validate_choice("mount type", mount_type, &["sshfs", "9p", "virtiofs"])?
    {
        flags.push("--mount-type".to_string());
        flags.push(mount_type);
    }

    Ok(flags)
}

#[derive(Debug, Default, serde::Deserialize)]
struct ColimaStartArgs {
    #[serde(default)]
    profile: Option<String>,
    #[serde(default)]
    cpu: Option<usize>,
    #[serde(default)]
    memory: Option<f64>,
    #[serde(default)]
    disk: Option<u32>,
    #[serde(default)]
    arch: Option<String>,
    #[serde(default)]
    container_runtime: Option<String>,
    #[serde(default)]
    mount_type: Option<String>,
}

#[derive(Default, serde::Deserialize)]
struct ColimaStopArgs {
    #[serde(default)]
    profile: Option<String>,
}

#[tauri::command]
async fn get_colima_status() -> Result<ColimaStatus, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let output = build_colima_command()?
            .args(["status", "--json"])
            .output()
            .map_err(|e| {
                let msg = format!("Failed to execute colima: {}", e);
                if e.kind() == std::io::ErrorKind::NotFound {
                    "Colima is not installed. Please install colima first.".to_string()
                } else {
                    msg
                }
            })?;

        let stdout = String::from_utf8_lossy(&output.stdout);
        let stderr = String::from_utf8_lossy(&output.stderr);

        if !output.status.success() {
            if is_not_running_message(&stdout, &stderr) {
                return Ok(ColimaStatus::inactive());
            }

            let detail = if !stderr.trim().is_empty() {
                stderr.trim()
            } else {
                stdout.trim()
            };
            return Err(if detail.is_empty() {
                format!("Failed to read Colima status ({})", output.status)
            } else {
                detail.to_string()
            });
        }

        parse_status_json(&stdout)
    })
    .await
    .map_err(|e| format!("Failed to run get_colima_status: {}", e))?
}

fn run_blocking_command(mut cmd: Command) -> Result<(), String> {
    let output = cmd
        .output()
        .map_err(|e| format!("Failed to execute colima command: {}", e))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(stderr.trim().to_string());
    }

    Ok(())
}

fn apply_tray_status(items: &TrayItems, status: &ColimaStatus) {
    if status.active {
        let _ = items.toggle.set_text("Stop Colima");
        let _ = items.toggle.set_enabled(true);
        let _ = items.status.set_text("Status\t\t\t\t🟢");
    } else {
        let _ = items.toggle.set_text("Start Colima");
        let _ = items.toggle.set_enabled(true);
        let _ = items.status.set_text("Status\t\t\t\t🔴");
    }
    let _ = items.status.set_enabled(false);
}

fn apply_tray_error(items: &TrayItems, error: &str) {
    let missing = is_colima_missing_error(error);
    let _ = items.toggle.set_text(if missing {
        "Colima not installed — Open App"
    } else {
        "Colima unavailable — Open App"
    });
    let _ = items.toggle.set_enabled(false);
    let _ = items.status.set_text(if missing {
        "Status\t\t\t\t⚪️"
    } else {
        "Status\t\t\t\t🟠"
    });
    let _ = items.status.set_enabled(false);
}

fn spawn_update_tray_items(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let items = app
            .try_state::<TrayItems>()
            .map(|state| state.inner().clone());
        let Some(items) = items else {
            return;
        };

        match get_colima_status().await {
            Ok(status) => apply_tray_status(&items, &status),
            Err(error) => apply_tray_error(&items, &error),
        }
    });
}

fn show_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

fn report_tray_error(app: &AppHandle, error: &str) {
    show_main_window(app);
    let _ = app.emit("colima-error", error.to_string());
}

async fn start_colima_operation(
    args: Option<ColimaStartArgs>,
    state: &OperationState,
) -> Result<(), String> {
    let flags = build_start_flags(args.unwrap_or_default())?;
    let _guard = state.begin()?;

    let mut cmd = build_colima_command()?;
    cmd.args(flags);

    tauri::async_runtime::spawn_blocking(move || run_blocking_command(cmd))
        .await
        .map_err(|e| format!("Failed to run colima start: {}", e))??;

    Ok(())
}

async fn stop_colima_operation(
    args: Option<ColimaStopArgs>,
    state: &OperationState,
) -> Result<(), String> {
    let args = args.unwrap_or_default();
    let profile = sanitize_string_arg(args.profile);
    let _guard = state.begin()?;

    let mut cmd = build_colima_command()?;
    cmd.arg("stop");

    if let Some(profile) = profile {
        cmd.arg("--profile").arg(profile);
    }

    tauri::async_runtime::spawn_blocking(move || run_blocking_command(cmd))
        .await
        .map_err(|e| format!("Failed to run colima stop: {}", e))??;

    Ok(())
}

#[tauri::command]
async fn colima_start(
    args: Option<ColimaStartArgs>,
    state: tauri::State<'_, OperationState>,
    app: AppHandle,
) -> Result<(), String> {
    let result = start_colima_operation(args, state.inner()).await;

    if result.is_ok() {
        let _ = app.emit("colima-status-changed", ());
        spawn_update_tray_items(app.clone());
    }

    result
}

#[tauri::command]
async fn colima_stop(
    args: Option<ColimaStopArgs>,
    state: tauri::State<'_, OperationState>,
    app: AppHandle,
) -> Result<(), String> {
    let result = stop_colima_operation(args, state.inner()).await;

    if result.is_ok() {
        let _ = app.emit("colima-status-changed", ());
        spawn_update_tray_items(app.clone());
    }

    result
}

const COLIMA_INSTALL_URL: &str = "https://github.com/abiosoft/colima#installation";

#[tauri::command]
fn open_install_guide() -> Result<(), String> {
    Command::new("open")
        .arg(COLIMA_INSTALL_URL)
        .spawn()
        .map(|_| ())
        .map_err(|error| format!("Could not open the Colima installation guide: {error}"))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(move |app| {
            app.manage(OperationState::default());

            let first_run_marker = app
                .path()
                .app_config_dir()
                .ok()
                .map(|directory| directory.join("first-run-complete"));
            let first_run = first_run_marker
                .as_ref()
                .is_none_or(|marker| !marker.exists());

            if let Some(window) = app.get_webview_window("main") {
                if first_run {
                    window.show()?;
                    let _ = window.set_focus();
                    if let Some(marker) = first_run_marker {
                        if let Some(parent) = marker.parent() {
                            let _ = std::fs::create_dir_all(parent);
                        }
                        let _ = std::fs::write(marker, b"1");
                    }
                } else {
                    window.hide()?;
                }
            }

            let open = MenuItem::with_id(app, "open", "Open App", true, None::<&str>)?;
            // Use a tab between label and emoji so the OS places the emoji in a right-aligned column
            let status = MenuItem::with_id(app, "status", "Status\t⚪️", false, None::<&str>)?;
            let toggle = MenuItem::with_id(app, "toggle", "Start Colima", true, None::<&str>)?;
            let separator = PredefinedMenuItem::separator(app)?;
            let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;

            let menu = Menu::with_items(
                app,
                &[&open, &separator, &status, &toggle, &separator, &quit],
            )?;

            let icon = app
                .default_window_icon()
                .cloned()
                .ok_or_else(|| "Failed to get app default icon".to_string())?;

            app.manage(TrayItems {
                toggle: toggle.clone(),
                status: status.clone(),
            });

            let tray = TrayIconBuilder::new()
                .menu(&menu)
                .icon(icon)
                .icon_as_template(true)
                .tooltip("Colima Manager")
                .on_menu_event(move |app, event| {
                    match event.id.as_ref() {
                        "open" => show_main_window(app),

                        "toggle" => {
                            // Disable the item and show a transient label while working
                            let _ = toggle.set_enabled(false);
                            let toggle_for_task = toggle.clone();
                            let status_for_task = status.clone();
                            let app_handle = app.clone();

                            tauri::async_runtime::spawn(async move {
                                let items = TrayItems {
                                    toggle: toggle_for_task,
                                    status: status_for_task,
                                };
                                let state = app_handle.state::<OperationState>().inner().clone();

                                match get_colima_status().await {
                                    Ok(current) => {
                                        let _ = items.toggle.set_text(if current.active {
                                            "Stopping..."
                                        } else {
                                            "Starting..."
                                        });

                                        let result = if current.active {
                                            stop_colima_operation(None, &state).await
                                        } else {
                                            start_colima_operation(None, &state).await
                                        };

                                        match result {
                                            Ok(()) => {
                                                let _ =
                                                    app_handle.emit("colima-status-changed", ());
                                                spawn_update_tray_items(app_handle.clone());
                                            }
                                            Err(error) => {
                                                let _ = items.toggle.set_text(if current.active {
                                                    "Stop failed — Open App for details"
                                                } else {
                                                    "Start failed — Open App for details"
                                                });
                                                let _ = items.toggle.set_enabled(true);
                                                report_tray_error(&app_handle, &error);
                                            }
                                        }
                                    }
                                    Err(error) => {
                                        apply_tray_error(&items, &error);
                                        report_tray_error(&app_handle, &error);
                                    }
                                }
                            });
                        }

                        "quit" => {
                            app.exit(0);
                        }

                        _ => {}
                    }
                })
                .build(app)?;

            app.manage(tray);

            // Initialize the toggle and status label/state on startup
            spawn_update_tray_items(app.handle().clone());

            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_colima_status,
            colima_start,
            colima_stop,
            open_install_guide
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|_app_handle, _event| {});
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_running_status_json() {
        let status = parse_status_json(
            r#"{
                "display_name": "default",
                "driver": "macOS Virtualization.Framework",
                "arch": "aarch64",
                "runtime": "docker",
                "mount_type": "virtiofs",
                "kubernetes": false,
                "cpu": 4,
                "memory": 8589934592,
                "disk": 107374182400
            }"#,
        )
        .expect("valid status JSON should parse");

        assert!(status.active);
        assert_eq!(status.container_runtime.as_deref(), Some("docker"));
        assert_eq!(status.cpu, Some(4));
        assert_eq!(status.memory.as_deref(), Some("8 GB"));
        assert_eq!(status.disk.as_deref(), Some("100 GB"));
    }

    #[test]
    fn treats_missing_or_empty_status_details_as_none() {
        let status = parse_status_json(r#"{"cpu": 0, "memory": 0, "disk": -1}"#)
            .expect("optional status fields may be absent");

        assert!(status.active);
        assert_eq!(status.container_runtime, None);
        assert_eq!(status.cpu, None);
        assert_eq!(status.memory, None);
        assert_eq!(status.disk, None);
    }

    #[test]
    fn treats_only_not_running_as_a_stopped_instance() {
        let stopped = r#"time="2026-12-25T20:36:53+05:30" level=fatal msg="colima is not running""#;
        assert!(is_not_running_message("", stopped));
        assert!(is_not_running_message(
            "",
            r#"level=fatal msg="docker is not running""#
        ));
        assert!(!is_not_running_message("colima is running", ""));
        assert!(!is_not_running_message(
            "",
            r#"level=fatal msg="failed to inspect config""#
        ));
    }

    #[test]
    fn formats_byte_counts_for_display() {
        assert_eq!(format_bytes(1024 * 1024 * 1024), "1 GB");
        assert_eq!(
            format_bytes(1024 * 1024 * 1024 + 512 * 1024 * 1024),
            "1.5 GB"
        );
        assert_eq!(format_bytes(512 * 1024 * 1024), "512 MB");
        assert_eq!(format_bytes(1536), "1.5 KB");
        assert_eq!(format_bytes(512), "512 B");
    }

    #[test]
    fn rejects_invalid_status_json() {
        assert!(parse_status_json("not json").is_err());
        assert!(parse_status_json(r#"{"cpu": "four"}"#).is_err());
    }

    #[test]
    fn builds_start_flags_with_valid_options() {
        let flags = build_start_flags(ColimaStartArgs {
            profile: Some("dev".to_string()),
            cpu: Some(4),
            memory: Some(8.0),
            disk: Some(100),
            arch: Some("aarch64".to_string()),
            container_runtime: Some("docker".to_string()),
            mount_type: Some("virtiofs".to_string()),
        })
        .expect("valid start options should build flags");

        assert_eq!(
            flags,
            vec![
                "start",
                "--profile",
                "dev",
                "--cpus",
                "4",
                "--memory",
                "8",
                "--disk",
                "100",
                "--arch",
                "aarch64",
                "--runtime",
                "docker",
                "--mount-type",
                "virtiofs",
            ]
        );
    }

    #[test]
    fn defaults_start_flags_without_options() {
        assert_eq!(
            build_start_flags(ColimaStartArgs::default()).unwrap(),
            vec!["start"]
        );
    }

    #[test]
    fn rejects_invalid_start_option_values() {
        let with_cpu = |cpu| ColimaStartArgs {
            cpu: Some(cpu),
            ..Default::default()
        };
        assert!(build_start_flags(with_cpu(0)).unwrap_err().contains("CPU"));
        assert!(build_start_flags(with_cpu(65)).unwrap_err().contains("CPU"));

        let with_memory = |memory| ColimaStartArgs {
            memory: Some(memory),
            ..Default::default()
        };
        assert!(build_start_flags(with_memory(0.0)).is_err());
        assert!(build_start_flags(with_memory(512.5)).is_err());

        let with_disk = |disk| ColimaStartArgs {
            disk: Some(disk),
            ..Default::default()
        };
        assert!(build_start_flags(with_disk(0)).is_err());
        assert!(build_start_flags(with_disk(8193)).is_err());

        let with_arch = |arch: &str| ColimaStartArgs {
            arch: Some(arch.to_string()),
            ..Default::default()
        };
        assert!(build_start_flags(with_arch("arm64")).is_err());
        assert!(build_start_flags(with_arch("aarch64")).is_ok());

        let with_runtime = |runtime: &str| ColimaStartArgs {
            container_runtime: Some(runtime.to_string()),
            ..Default::default()
        };
        assert!(build_start_flags(with_runtime("podman")).is_err());

        let with_mount = |mount_type: &str| ColimaStartArgs {
            mount_type: Some(mount_type.to_string()),
            ..Default::default()
        };
        assert!(build_start_flags(with_mount("nfs")).is_err());
    }

    #[test]
    fn classifies_missing_colima_errors() {
        assert!(is_colima_missing_error(
            "Colima executable not found in PATH. Install Colima or set COLIMA_PATH."
        ));
        assert!(is_colima_missing_error(
            "COLIMA_PATH is set but does not point to a valid executable: /tmp/colima"
        ));
        assert!(is_colima_missing_error(
            "Colima is not installed. Please install colima first."
        ));
        assert!(!is_colima_missing_error("permission denied"));
    }

    #[test]
    fn operation_guard_rejects_overlap_and_recovers() {
        let state = OperationState::default();
        let guard = state.begin().expect("first operation should start");
        assert!(state.begin().is_err());
        drop(guard);
        assert!(state.begin().is_ok());
    }

    #[test]
    fn serialized_status_matches_the_shared_frontend_fixture() {
        let status = ColimaStatus {
            active: true,
            container_runtime: Some("docker".to_string()),
            cpu: Some(4),
            memory: Some("8 GB".to_string()),
            disk: Some("100 GB".to_string()),
        };
        let fixture: serde_json::Value =
            serde_json::from_str(include_str!("../../src/fixtures/colima-status.json"))
                .expect("shared fixture should be valid JSON");

        assert_eq!(serde_json::to_value(status).unwrap(), fixture);
    }
}
