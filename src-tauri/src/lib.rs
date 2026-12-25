use std::io::{BufRead, BufReader};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::TrayIconBuilder,
    AppHandle, Emitter, Manager, Wry,
};

mod cli;

use cli::{
    build_colima_command, build_start_flags, is_colima_missing_error, is_not_running_message,
    parse_status_json, sanitize_string_arg, ColimaStartArgs, ColimaStatus, ColimaStopArgs,
};

const OPERATION_TIMEOUT: Duration = Duration::from_secs(30 * 60);
const MAX_CAPTURE_LINES: usize = 400;
const OPERATION_OUTPUT_EVENT: &str = "colima-operation-output";

#[derive(Clone, serde::Serialize)]
struct OperationOutputPayload {
    action: &'static str,
    stream: &'static str,
    line: String,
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

            return Err(format_command_failure(
                "status",
                output.status.code(),
                &stdout,
                &stderr,
            ));
        }

        parse_status_json(&stdout)
    })
    .await
    .map_err(|e| format!("Failed to run get_colima_status: {}", e))?
}

fn append_command_output(message: &mut String, stdout: &str, stderr: &str) {
    let stdout = stdout.trim();
    let stderr = stderr.trim();

    if !stdout.is_empty() {
        message.push_str("\nstdout:\n");
        message.push_str(stdout);
    }
    if !stderr.is_empty() {
        message.push_str("\nstderr:\n");
        message.push_str(stderr);
    }
}

fn format_command_failure(
    action: &str,
    exit_code: Option<i32>,
    stdout: &str,
    stderr: &str,
) -> String {
    let mut message = match exit_code {
        Some(code) => format!("Colima {action} failed with exit code {code}."),
        None => format!("Colima {action} failed."),
    };
    append_command_output(&mut message, stdout, stderr);
    message
}

fn format_command_timeout(action: &str, timeout: Duration, stdout: &str, stderr: &str) -> String {
    let seconds = timeout.as_secs_f64().ceil() as u64;
    let duration = if seconds >= 60 {
        let minutes = seconds / 60;
        format!("{minutes} minute{}", if minutes == 1 { "" } else { "s" })
    } else {
        format!("{seconds} second{}", if seconds == 1 { "" } else { "s" })
    };
    let mut message = format!("Colima {action} timed out after {duration}.");
    append_command_output(&mut message, stdout, stderr);
    message
}

fn push_captured_line(lines: &mut Vec<String>, line: String) {
    if lines.len() == MAX_CAPTURE_LINES {
        lines.remove(0);
    }
    lines.push(line);
}

fn record_operation_line<F>(
    stdout_lines: &mut Vec<String>,
    stderr_lines: &mut Vec<String>,
    action: &'static str,
    is_stderr: bool,
    line: String,
    emit: &mut F,
) where
    F: FnMut(OperationOutputPayload),
{
    if is_stderr {
        push_captured_line(stderr_lines, line.clone());
    } else {
        push_captured_line(stdout_lines, line.clone());
    }

    emit(OperationOutputPayload {
        action,
        stream: if is_stderr { "stderr" } else { "stdout" },
        line,
    });
}

fn run_operation_command(
    cmd: Command,
    action: &'static str,
    app: &AppHandle,
) -> Result<(), String> {
    run_operation_command_with_timeout(cmd, action, OPERATION_TIMEOUT, |payload| {
        let _ = app.emit(OPERATION_OUTPUT_EVENT, payload);
    })
}

fn run_operation_command_with_timeout<F>(
    mut cmd: Command,
    action: &'static str,
    timeout: Duration,
    mut emit: F,
) -> Result<(), String>
where
    F: FnMut(OperationOutputPayload),
{
    cmd.stdout(Stdio::piped()).stderr(Stdio::piped());
    let mut child = cmd
        .spawn()
        .map_err(|error| format!("Failed to execute colima {action}: {error}"))?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "Colima stdout was not captured.".to_string())?;
    let stderr = child
        .stderr
        .take()
        .ok_or_else(|| "Colima stderr was not captured.".to_string())?;

    let (sender, receiver) = mpsc::channel::<(bool, String)>();

    let stdout_sender = sender.clone();
    let stdout_handle = thread::spawn(move || {
        for line in BufReader::new(stdout).lines() {
            match line {
                Ok(line) if !line.trim().is_empty() => {
                    if stdout_sender.send((false, line)).is_err() {
                        break;
                    }
                }
                Ok(_) => {}
                Err(_) => break,
            }
        }
    });

    let stderr_sender = sender.clone();
    let stderr_handle = thread::spawn(move || {
        for line in BufReader::new(stderr).lines() {
            match line {
                Ok(line) if !line.trim().is_empty() => {
                    if stderr_sender.send((true, line)).is_err() {
                        break;
                    }
                }
                Ok(_) => {}
                Err(_) => break,
            }
        }
    });
    drop(sender);

    let mut stdout_lines = Vec::new();
    let mut stderr_lines = Vec::new();
    let deadline = Instant::now() + timeout;
    let mut timed_out = false;

    loop {
        if Instant::now() >= deadline {
            timed_out = true;
            let _ = child.kill();
            break;
        }

        match receiver.recv_timeout(Duration::from_millis(100)) {
            Ok((is_stderr, line)) => record_operation_line(
                &mut stdout_lines,
                &mut stderr_lines,
                action,
                is_stderr,
                line,
                &mut emit,
            ),
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => break,
        }
    }

    if timed_out {
        let _ = child.wait();
        let _ = stdout_handle.join();
        let _ = stderr_handle.join();

        for (is_stderr, line) in receiver.try_iter() {
            record_operation_line(
                &mut stdout_lines,
                &mut stderr_lines,
                action,
                is_stderr,
                line,
                &mut emit,
            );
        }

        return Err(format_command_timeout(
            action,
            timeout,
            &stdout_lines.join("\n"),
            &stderr_lines.join("\n"),
        ));
    }

    let status = child
        .wait()
        .map_err(|error| format!("Failed to wait for colima {action}: {error}"))?;
    let _ = stdout_handle.join();
    let _ = stderr_handle.join();

    if status.success() {
        Ok(())
    } else {
        Err(format_command_failure(
            action,
            status.code(),
            &stdout_lines.join("\n"),
            &stderr_lines.join("\n"),
        ))
    }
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
    app: &AppHandle,
) -> Result<(), String> {
    let flags = build_start_flags(args.unwrap_or_default())?;
    let _guard = state.begin()?;

    let mut cmd = build_colima_command()?;
    cmd.args(flags);

    let app_for_task = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        run_operation_command(cmd, "start", &app_for_task)
    })
    .await
    .map_err(|e| format!("Failed to run colima start: {}", e))??;

    Ok(())
}

async fn stop_colima_operation(
    args: Option<ColimaStopArgs>,
    state: &OperationState,
    app: &AppHandle,
) -> Result<(), String> {
    let args = args.unwrap_or_default();
    let profile = sanitize_string_arg(args.profile);
    let _guard = state.begin()?;

    let mut cmd = build_colima_command()?;
    cmd.arg("stop");

    if let Some(profile) = profile {
        cmd.arg("--profile").arg(profile);
    }

    let app_for_task = app.clone();
    tauri::async_runtime::spawn_blocking(move || run_operation_command(cmd, "stop", &app_for_task))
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
    let result = start_colima_operation(args, state.inner(), &app).await;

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
    let result = stop_colima_operation(args, state.inner(), &app).await;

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
                                            stop_colima_operation(None, &state, &app_handle).await
                                        } else {
                                            start_colima_operation(None, &state, &app_handle).await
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
    use crate::cli::format_bytes;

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
    fn failure_message_includes_exit_code_and_both_streams() {
        let message = format_command_failure(
            "start",
            Some(1),
            "provisioning runtime\n",
            "fatal: could not start\n",
        );

        assert!(message.starts_with("Colima start failed with exit code 1."));
        assert!(message.contains("stdout:\nprovisioning runtime"));
        assert!(message.contains("stderr:\nfatal: could not start"));
    }

    #[test]
    fn failure_message_has_a_fallback_when_streams_are_empty() {
        assert_eq!(
            format_command_failure("stop", Some(2), "", "  "),
            "Colima stop failed with exit code 2."
        );
        assert_eq!(
            format_command_failure("stop", None, "", ""),
            "Colima stop failed."
        );
    }

    #[test]
    fn timeout_message_keeps_partial_output() {
        let message =
            format_command_timeout("start", OPERATION_TIMEOUT, "pulling image", "still working");

        assert!(message.starts_with("Colima start timed out after 30 minutes."));
        assert!(message.contains("stdout:\npulling image"));
        assert!(message.contains("stderr:\nstill working"));
    }

    #[test]
    fn streams_child_stdout_and_stderr_as_payloads() {
        let mut command = Command::new("sh");
        command.args([
            "-c",
            r#"printf 'line one\nline two\n'; printf 'warning\n' >&2"#,
        ]);
        let mut payloads = Vec::new();

        run_operation_command_with_timeout(command, "start", Duration::from_secs(5), |payload| {
            payloads.push(payload)
        })
        .expect("child should exit successfully");

        let stdout: Vec<&str> = payloads
            .iter()
            .filter(|payload| payload.stream == "stdout")
            .map(|payload| payload.line.as_str())
            .collect();
        let stderr: Vec<&str> = payloads
            .iter()
            .filter(|payload| payload.stream == "stderr")
            .map(|payload| payload.line.as_str())
            .collect();

        assert_eq!(stdout, vec!["line one", "line two"]);
        assert_eq!(stderr, vec!["warning"]);
        assert!(payloads.iter().all(|payload| payload.action == "start"));
    }

    #[test]
    fn runner_failure_keeps_exit_code_and_both_streams() {
        let mut command = Command::new("sh");
        command.args(["-c", r#"printf 'out\n'; printf 'err\n' >&2; exit 3"#]);

        let error =
            run_operation_command_with_timeout(command, "stop", Duration::from_secs(5), |_| {})
                .unwrap_err();

        assert!(error.starts_with("Colima stop failed with exit code 3."));
        assert!(error.contains("stdout:\nout"));
        assert!(error.contains("stderr:\nerr"));
    }

    #[test]
    fn runner_times_out_and_keeps_partial_output() {
        let mut command = Command::new("sh");
        command.args(["-c", r#"printf 'partial\n'; exec sleep 5"#]);
        let started = Instant::now();

        let error = run_operation_command_with_timeout(
            command,
            "start",
            Duration::from_millis(500),
            |_| {},
        )
        .unwrap_err();

        assert!(error.starts_with("Colima start timed out after 1 second."));
        assert!(error.contains("stdout:\npartial"));
        assert!(started.elapsed() < Duration::from_secs(4));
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
