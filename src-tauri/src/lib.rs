use std::env;
use std::path::PathBuf;
use std::process::Command;

use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::TrayIconBuilder,
    Manager,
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

#[derive(Default, serde::Deserialize)]
struct ColimaStartArgs {
    #[serde(default)]
    profile: Option<String>,
    #[serde(default)]
    cpu: Option<usize>,
    #[serde(default)]
    memory: Option<u64>,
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

fn spawn_update_tray_item<R: tauri::Runtime + 'static>(
    toggle: MenuItem<R>,
    status_item: MenuItem<R>,
) {
    // Spawn an async task to check status and update the menu items
    tauri::async_runtime::spawn(async move {
        match get_colima_status().await {
            Ok(status) => {
                if status.active {
                    let _ = toggle.set_text("Stop Colima");
                    let _ = toggle.set_enabled(true);
                    let _ = status_item.set_text("Status\t\t\t\t🟢");
                    let _ = status_item.set_enabled(false);
                } else {
                    let _ = toggle.set_text("Start Colima");
                    let _ = toggle.set_enabled(true);
                    let _ = status_item.set_text("Status\t\t\t\t🔴");
                    let _ = status_item.set_enabled(false);
                }
            }
            Err(_) => {
                let _ = toggle.set_text("Colima not present");
                let _ = toggle.set_enabled(false);
                let _ = status_item.set_text("Status\t\t\t\t⚪️");
                let _ = status_item.set_enabled(false);
            }
        }
    });
}

#[tauri::command]
async fn colima_start(args: Option<ColimaStartArgs>) -> Result<(), String> {
    let args = args.unwrap_or_default();

    let profile = sanitize_string_arg(args.profile);
    let cpu = args.cpu;
    let memory = args.memory;
    let disk = args.disk;
    let arch = sanitize_string_arg(args.arch);
    let container_runtime = sanitize_string_arg(args.container_runtime);
    let mount_type = sanitize_string_arg(args.mount_type);

    let mut cmd = build_colima_command()?;
    cmd.arg("start");

    if let Some(profile) = profile {
        cmd.arg("--profile").arg(profile);
    }
    if let Some(cpu) = cpu {
        cmd.arg("--cpu").arg(cpu.to_string());
    }
    if let Some(memory) = memory {
        cmd.arg("--memory").arg(memory.to_string());
    }
    if let Some(disk) = disk {
        cmd.arg("--disk").arg(disk.to_string());
    }
    if let Some(arch) = arch {
        cmd.arg("--arch").arg(arch);
    }
    if let Some(runtime) = container_runtime {
        cmd.arg("--runtime").arg(runtime);
    }
    if let Some(mount) = mount_type {
        cmd.arg("--mount-type").arg(mount);
    }

    tauri::async_runtime::spawn_blocking(move || run_blocking_command(cmd))
        .await
        .map_err(|e| format!("Failed to run colima start: {}", e))??;

    Ok(())
}

#[tauri::command]
async fn colima_stop(args: Option<ColimaStopArgs>) -> Result<(), String> {
    let args = args.unwrap_or_default();

    let profile = sanitize_string_arg(args.profile);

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

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(move |app| {
            if let Some(window) = app.get_webview_window("main") {
                window.hide()?;
            }

            let open = MenuItem::with_id(app, "open", "Open App", true, None::<&str>)?;
            // Use a tab between label and emoji so the OS places the emoji in a right-aligned column
            let status = MenuItem::with_id(app, "status", "Status\t⚪️", false, None::<&str>)?;
            let toggle = MenuItem::with_id(app, "toggle", "Start Colima", true, None::<&str>)?;
            let toggle_for_setup = toggle.clone();
            let status_for_setup = status.clone();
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

            let tray = TrayIconBuilder::new()
                .menu(&menu)
                .icon(icon)
                .on_menu_event(move |app, event| {
                    match event.id.as_ref() {
                        "open" => {
                            if let Some(window) = app.get_webview_window("main") {
                                let _ = window.show();
                                let _ = window.unminimize();
                                let _ = window.set_focus();
                            }
                        }

                        "toggle" => {
                            // Disable the item and show a transient label while working
                            let _ = toggle.set_enabled(false);
                            // Decide action based on current status
                            let toggle_for_task = toggle.clone();
                            let status_for_task = status.clone();
                            tauri::async_runtime::spawn(async move {
                                let toggle = toggle_for_task;
                                match get_colima_status().await {
                                    Ok(s) => {
                                        if s.active {
                                            let _ = toggle.set_text("Stopping...");
                                            let _ = colima_stop(None).await;
                                        } else {
                                            let _ = toggle.set_text("Starting...");
                                            let _ = colima_start(None).await;
                                        }
                                    }
                                    Err(_) => {
                                        // If colima not present, keep it disabled with message
                                    }
                                }

                                // Refresh label/state after operation
                                spawn_update_tray_item(toggle.clone(), status_for_task.clone());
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
            spawn_update_tray_item(toggle_for_setup, status_for_setup);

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
            colima_stop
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
}
