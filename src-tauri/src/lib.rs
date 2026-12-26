use std::io::{BufRead, BufReader};
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::{TrayIcon, TrayIconBuilder},
    AppHandle, Emitter, Manager, Wry,
};

#[cfg(target_os = "macos")]
use tauri_plugin_autostart::MacosLauncher;
use tauri_plugin_autostart::ManagerExt as _;
use tauri_plugin_notification::NotificationExt;

mod cli;
mod kubernetes;
mod notifications;
mod settings;

use cli::{
    build_colima_command, build_lifecycle_flags, build_start_flags, build_stop_flags,
    inspect_colima_path, is_colima_missing_error, is_not_running_message, parse_profile_list_json,
    parse_status_json, sanitize_string_arg, validate_delete_confirmation, ColimaDeleteArgs,
    ColimaExecutableInfo, ColimaLifecycleAction, ColimaLifecycleArgs, ColimaProfile,
    ColimaStartArgs, ColimaStatus, ColimaStopArgs,
};
use kubernetes::KubernetesInfo;
use notifications::{operation_notification, should_notify_for_window_state};
use settings::{
    should_show_main_window, Preferences, PreferencesPatch, ResetPreferencesResult, SettingsStore,
    FIRST_RUN_MARKER_FILE_NAME, SETTINGS_FILE_NAME,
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

#[derive(Default)]
struct OperationControl {
    busy: bool,
    cancel_flag: Arc<AtomicBool>,
}

#[derive(Clone, Default)]
struct OperationState {
    inner: Arc<Mutex<OperationControl>>,
}

struct OperationGuard {
    inner: Arc<Mutex<OperationControl>>,
}

impl OperationState {
    fn begin(&self) -> Result<OperationGuard, String> {
        let mut inner = self
            .inner
            .lock()
            .map_err(|_| "Operation state is unavailable.".to_string())?;
        if inner.busy {
            return Err("Another Colima operation is already in progress.".to_string());
        }

        inner.busy = true;
        inner.cancel_flag = Arc::new(AtomicBool::new(false));
        Ok(OperationGuard {
            inner: Arc::clone(&self.inner),
        })
    }

    fn request_cancel(&self) -> bool {
        self.inner
            .lock()
            .map(|inner| {
                if inner.busy {
                    inner.cancel_flag.store(true, Ordering::Release);
                    true
                } else {
                    false
                }
            })
            .unwrap_or(false)
    }

    fn cancellation_flag(&self) -> Arc<AtomicBool> {
        self.inner
            .lock()
            .map(|inner| Arc::clone(&inner.cancel_flag))
            .unwrap_or_else(|_| Arc::new(AtomicBool::new(false)))
    }
}

impl Drop for OperationGuard {
    fn drop(&mut self) {
        if let Ok(mut inner) = self.inner.lock() {
            inner.cancel_flag.store(false, Ordering::Release);
            inner.busy = false;
        }
    }
}

#[derive(Clone)]
struct TrayItems {
    toggle: MenuItem<Wry>,
    status: MenuItem<Wry>,
    tray: TrayIcon<Wry>,
}

#[derive(Debug, serde::Serialize)]
struct ColimaProfileList {
    profiles: Vec<ColimaProfile>,
    selected_profile: String,
}

#[derive(Debug, serde::Serialize)]
struct ColimaDiagnostics {
    app_version: String,
    platform: String,
    executable: ColimaExecutableInfo,
    version: Option<String>,
    version_error: Option<String>,
    default_profile: Option<ColimaProfile>,
    profiles_error: Option<String>,
    selected_profile: String,
}

#[derive(Clone)]
struct SelectedProfile {
    name: Arc<Mutex<String>>,
    file: Option<PathBuf>,
}

fn normalize_profile_name(value: &str) -> Result<String, String> {
    let name = value.trim();
    if name.is_empty() {
        return Err("Profile name cannot be empty.".to_string());
    }
    if name.chars().count() > 64 {
        return Err("Profile name must be at most 64 characters.".to_string());
    }
    if name.chars().any(char::is_control) {
        return Err("Profile name cannot contain control characters.".to_string());
    }
    if name.starts_with('-') {
        return Err("Profile name cannot start with '-'.".to_string());
    }
    Ok(name.to_string())
}

impl SelectedProfile {
    fn load(file: Option<PathBuf>) -> Self {
        let stored = file
            .as_ref()
            .and_then(|path| std::fs::read_to_string(path).ok())
            .and_then(|value| normalize_profile_name(&value).ok())
            .unwrap_or_else(|| "default".to_string());

        Self {
            name: Arc::new(Mutex::new(stored)),
            file,
        }
    }

    fn name(&self) -> String {
        self.name
            .lock()
            .map(|name| name.clone())
            .unwrap_or_else(|_| "default".to_string())
    }

    fn set(&self, value: &str) -> Result<(), String> {
        let name = normalize_profile_name(value)?;
        let mut guard = self
            .name
            .lock()
            .map_err(|_| "Selected-profile state is unavailable.".to_string())?;

        if let Some(path) = &self.file {
            if let Some(parent) = path.parent() {
                std::fs::create_dir_all(parent)
                    .map_err(|error| format!("Could not save the selected profile: {error}"))?;
            }
            std::fs::write(path, format!("{name}\n"))
                .map_err(|error| format!("Could not save the selected profile: {error}"))?;
        }

        *guard = name;
        Ok(())
    }
}

fn resolve_selected_profile(profiles: &[ColimaProfile], requested: &str) -> String {
    if profiles.is_empty() {
        return requested.to_string();
    }
    if profiles.iter().any(|profile| profile.name == requested) {
        return requested.to_string();
    }
    if profiles.iter().any(|profile| profile.name == "default") {
        return "default".to_string();
    }
    profiles
        .first()
        .map(|profile| profile.name.clone())
        .unwrap_or_else(|| requested.to_string())
}

#[derive(Clone, serde::Serialize)]
struct OperationStartedPayload {
    action: &'static str,
    profile: String,
}

#[derive(Clone, serde::Serialize)]
struct OperationFinishedPayload {
    action: &'static str,
    profile: String,
    success: bool,
}

async fn get_colima_status_for(profile: String) -> Result<ColimaStatus, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let output = build_colima_command()?
            .arg("--profile")
            .arg(&profile)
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

#[tauri::command]
async fn get_colima_status(
    profile: Option<String>,
    selected: tauri::State<'_, SelectedProfile>,
) -> Result<ColimaStatus, String> {
    let profile = sanitize_string_arg(profile).unwrap_or_else(|| selected.name());
    get_colima_status_for(profile).await
}

#[tauri::command]
async fn get_kubernetes_info(
    profile: Option<String>,
    selected: tauri::State<'_, SelectedProfile>,
) -> Result<KubernetesInfo, String> {
    let profile = sanitize_string_arg(profile).unwrap_or_else(|| selected.name());
    tauri::async_runtime::spawn_blocking(move || kubernetes::collect_kubernetes_info(&profile))
        .await
        .map_err(|error| format!("Failed to read Kubernetes information: {error}"))
}

fn load_colima_profiles() -> Result<Vec<ColimaProfile>, String> {
    let output = build_colima_command()?
        .args(["list", "--json"])
        .output()
        .map_err(|error| format!("Failed to execute colima list: {error}"))?;
    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr = String::from_utf8_lossy(&output.stderr);

    if !output.status.success() {
        return Err(format_command_failure(
            "list",
            output.status.code(),
            &stdout,
            &stderr,
        ));
    }

    let mut profiles = parse_profile_list_json(&stdout)?;
    kubernetes::enrich_profiles_from_config_base(
        &mut profiles,
        &kubernetes::config_base_from_env(),
    );
    Ok(profiles)
}

#[tauri::command]
async fn list_colima_profiles(
    selected: tauri::State<'_, SelectedProfile>,
    app: AppHandle,
) -> Result<ColimaProfileList, String> {
    let requested = selected.name();
    let profiles = tauri::async_runtime::spawn_blocking(load_colima_profiles)
        .await
        .map_err(|error| format!("Failed to list Colima profiles: {error}"))??;
    let selected_profile = resolve_selected_profile(&profiles, &requested);

    if selected_profile != requested {
        let _ = selected.set(&selected_profile);
        spawn_update_tray_items(app);
    }

    Ok(ColimaProfileList {
        profiles,
        selected_profile,
    })
}

#[tauri::command]
fn set_selected_profile(
    profile: String,
    selected: tauri::State<'_, SelectedProfile>,
    app: AppHandle,
) -> Result<(), String> {
    selected.set(&profile)?;
    spawn_update_tray_items(app);
    Ok(())
}

#[tauri::command]
fn cancel_colima_operation(state: tauri::State<'_, OperationState>) -> bool {
    state.request_cancel()
}

fn collect_diagnostics(selected_profile: String) -> ColimaDiagnostics {
    let executable = inspect_colima_path();
    let (version, version_error) = match &executable.path {
        Some(path) => match Command::new(path).arg("version").output() {
            Ok(output) => {
                let stdout = String::from_utf8_lossy(&output.stdout);
                let stderr = String::from_utf8_lossy(&output.stderr);

                if output.status.success() {
                    let version = stdout
                        .lines()
                        .map(str::trim)
                        .find(|line| !line.is_empty())
                        .map(String::from);
                    let error = version
                        .is_none()
                        .then(|| "colima version returned no output.".to_string());
                    (version, error)
                } else {
                    (
                        None,
                        Some(format_command_failure(
                            "version",
                            output.status.code(),
                            &stdout,
                            &stderr,
                        )),
                    )
                }
            }
            Err(error) => (
                None,
                Some(format!("Failed to execute colima version: {error}")),
            ),
        },
        None => (None, None),
    };

    let (default_profile, profiles_error) = match load_colima_profiles() {
        Ok(profiles) => (
            profiles
                .into_iter()
                .find(|profile| profile.name == "default"),
            None,
        ),
        Err(error) => (None, Some(error)),
    };

    ColimaDiagnostics {
        app_version: env!("CARGO_PKG_VERSION").to_string(),
        platform: format!("{} ({})", std::env::consts::OS, std::env::consts::ARCH),
        executable,
        version,
        version_error,
        default_profile,
        profiles_error,
        selected_profile,
    }
}

#[tauri::command]
async fn get_diagnostics(
    selected: tauri::State<'_, SelectedProfile>,
) -> Result<ColimaDiagnostics, String> {
    let selected_profile = selected.name();
    tauri::async_runtime::spawn_blocking(move || collect_diagnostics(selected_profile))
        .await
        .map_err(|error| format!("Failed to run diagnostics: {error}"))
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

fn format_command_cancelled(action: &str, stdout: &str, stderr: &str) -> String {
    let mut message = format!(
        "Colima {action} was cancelled. The operation may be incomplete; inspect the profile and run colima delete if cleanup is needed."
    );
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
    cancel_requested: Arc<AtomicBool>,
) -> Result<(), String> {
    run_operation_command_with_timeout(
        cmd,
        action,
        OPERATION_TIMEOUT,
        cancel_requested,
        |payload| {
            let _ = app.emit(OPERATION_OUTPUT_EVENT, payload);
        },
    )
}

fn run_operation_command_with_timeout<F>(
    mut cmd: Command,
    action: &'static str,
    timeout: Duration,
    cancel_requested: Arc<AtomicBool>,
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
    let mut cancelled = false;

    loop {
        if cancel_requested.load(Ordering::Acquire) {
            cancelled = true;
            let _ = child.kill();
            break;
        }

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

    if timed_out || cancelled {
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

        let stdout = stdout_lines.join("\n");
        let stderr = stderr_lines.join("\n");
        return Err(if cancelled {
            format_command_cancelled(action, &stdout, &stderr)
        } else {
            format_command_timeout(action, timeout, &stdout, &stderr)
        });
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

fn tray_tooltip(profile: &str, status: &str) -> String {
    format!("Colima Manager — {profile}: {status}")
}

fn apply_tray_status(items: &TrayItems, status: &ColimaStatus, profile: &str) {
    if status.active {
        let _ = items.toggle.set_text("Stop Colima");
        let _ = items.toggle.set_enabled(true);
        let _ = items.status.set_text(format!("Status ({profile})\t\t\t🟢"));
        let _ = items
            .tray
            .set_tooltip(Some(tray_tooltip(profile, "Running")));
    } else {
        let _ = items.toggle.set_text("Start Colima");
        let _ = items.toggle.set_enabled(true);
        let _ = items.status.set_text(format!("Status ({profile})\t\t\t🔴"));
        let _ = items
            .tray
            .set_tooltip(Some(tray_tooltip(profile, "Stopped")));
    }
    let _ = items.status.set_enabled(false);
}

fn apply_tray_error(items: &TrayItems, error: &str, profile: &str) {
    let missing = is_colima_missing_error(error);
    let _ = items.toggle.set_text(if missing {
        "Colima not installed — Open App"
    } else {
        "Colima unavailable — Open App"
    });
    let _ = items.toggle.set_enabled(false);
    let _ = items.status.set_text(format!(
        "Status ({profile})\t\t\t{}",
        if missing { "⚪️" } else { "🟠" }
    ));
    let _ = items.status.set_enabled(false);
    let _ = items
        .tray
        .set_tooltip(Some(tray_tooltip(profile, "Unavailable")));
}

fn spawn_update_tray_items(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let items = app
            .try_state::<TrayItems>()
            .map(|state| state.inner().clone());
        let Some(items) = items else {
            return;
        };
        let profile = app
            .try_state::<SelectedProfile>()
            .map(|state| state.name())
            .unwrap_or_else(|| "default".to_string());

        let status = get_colima_status_for(profile.clone()).await;
        let still_selected = app
            .try_state::<SelectedProfile>()
            .map(|state| state.name() == profile)
            .unwrap_or(false);
        if !still_selected {
            return;
        }

        match status {
            Ok(status) => apply_tray_status(&items, &status, &profile),
            Err(error) => apply_tray_error(&items, &error, &profile),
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

async fn run_guarded_operation<F, Fut>(
    action: &'static str,
    profile: String,
    state: &OperationState,
    app: &AppHandle,
    prepare: F,
) -> Result<(), String>
where
    F: FnOnce() -> Fut,
    Fut: std::future::Future<Output = Result<Command, String>> + Send,
{
    // Hold the global operation lock while running preconditions so state a
    // precondition checked cannot change through another backend operation.
    let _guard = state.begin()?;
    let cancel_requested = state.cancellation_flag();
    let cmd = prepare().await?;
    let _ = app.emit(
        "colima-operation-started",
        OperationStartedPayload {
            action,
            profile: profile.clone(),
        },
    );

    let app_for_task = app.clone();
    let result = match tauri::async_runtime::spawn_blocking(move || {
        run_operation_command(cmd, action, &app_for_task, cancel_requested)
    })
    .await
    {
        Ok(result) => result,
        Err(error) => Err(format!("Failed to run colima {action}: {error}")),
    };
    let success = result.is_ok();
    let _ = app.emit(
        "colima-operation-finished",
        OperationFinishedPayload {
            action,
            profile: profile.clone(),
            success,
        },
    );
    notify_operation_result_if_hidden(app, action, &profile, success);

    result
}

fn notify_operation_result_if_hidden(app: &AppHandle, action: &str, profile: &str, success: bool) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let notifications_enabled = app.state::<SettingsStore>().current().notifications_enabled;
    let visible = window.is_visible().ok();
    let minimized = window.is_minimized().ok();
    if !should_notify_for_window_state(visible, minimized, notifications_enabled) {
        return;
    }

    let (title, body) = operation_notification(action, profile, success);
    let _ = app.notification().builder().title(title).body(body).show();
}

fn notify_operation_success(app: &AppHandle, result: &Result<(), String>) {
    if result.is_ok() {
        let _ = app.emit("colima-status-changed", ());
        spawn_update_tray_items(app.clone());
    }
}

async fn start_colima_operation(
    args: Option<ColimaStartArgs>,
    state: &OperationState,
    app: &AppHandle,
) -> Result<(), String> {
    let options = args.unwrap_or_default();
    let profile =
        sanitize_string_arg(options.profile.clone()).unwrap_or_else(|| "default".to_string());
    run_guarded_operation("start", profile, state, app, move || async move {
        let flags = build_start_flags(options)?;
        let mut cmd = build_colima_command()?;
        cmd.args(flags);
        Ok(cmd)
    })
    .await
}

async fn stop_colima_operation(
    args: Option<ColimaStopArgs>,
    state: &OperationState,
    app: &AppHandle,
) -> Result<(), String> {
    let args = args.unwrap_or_default();
    let profile =
        sanitize_string_arg(args.profile.clone()).unwrap_or_else(|| "default".to_string());
    run_guarded_operation("stop", profile, state, app, move || async move {
        let mut cmd = build_colima_command()?;
        cmd.args(build_stop_flags(&args));
        Ok(cmd)
    })
    .await
}

async fn lifecycle_colima_operation(
    action: ColimaLifecycleAction,
    args: Option<ColimaLifecycleArgs>,
    state: &OperationState,
    selected: &SelectedProfile,
    app: &AppHandle,
) -> Result<(), String> {
    let args = args.unwrap_or_default();
    let profile = sanitize_string_arg(args.profile).unwrap_or_else(|| selected.name());
    let flags_profile = profile.clone();
    let result = run_guarded_operation(action.action(), profile, state, app, move || async move {
        let mut cmd = build_colima_command()?;
        cmd.args(build_lifecycle_flags(action, &flags_profile));
        Ok(cmd)
    })
    .await;
    result
}

async fn delete_colima_operation(
    profile: String,
    state: &OperationState,
    app: &AppHandle,
) -> Result<(), String> {
    let status_profile = profile.clone();
    let result = run_guarded_operation("delete", profile, state, app, move || async move {
        let status = get_colima_status_for(status_profile.clone())
            .await
            .map_err(|error| {
                format!(
                    "Could not verify that profile \"{status_profile}\" is stopped before deleting: {error}"
                )
            })?;
        if status.active {
            return Err(format!(
                "Profile \"{status_profile}\" is active. Stop it before deleting."
            ));
        }

        let mut cmd = build_colima_command()?;
        cmd.args(build_lifecycle_flags(
            ColimaLifecycleAction::Delete,
            &status_profile,
        ));
        Ok(cmd)
    })
    .await;
    result
}

#[tauri::command]
async fn colima_start(
    args: Option<ColimaStartArgs>,
    state: tauri::State<'_, OperationState>,
    selected: tauri::State<'_, SelectedProfile>,
    app: AppHandle,
) -> Result<(), String> {
    let mut args = args.unwrap_or_default();
    if sanitize_string_arg(args.profile.clone()).is_none() {
        args.profile = Some(selected.name());
    }
    let result = start_colima_operation(Some(args), state.inner(), &app).await;
    notify_operation_success(&app, &result);
    result
}

#[tauri::command]
async fn colima_stop(
    args: Option<ColimaStopArgs>,
    state: tauri::State<'_, OperationState>,
    selected: tauri::State<'_, SelectedProfile>,
    app: AppHandle,
) -> Result<(), String> {
    let mut args = args.unwrap_or_default();
    if sanitize_string_arg(args.profile.clone()).is_none() {
        args.profile = Some(selected.name());
    }
    let result = stop_colima_operation(Some(args), state.inner(), &app).await;
    notify_operation_success(&app, &result);
    result
}

#[tauri::command]
async fn colima_restart(
    args: Option<ColimaLifecycleArgs>,
    state: tauri::State<'_, OperationState>,
    selected: tauri::State<'_, SelectedProfile>,
    app: AppHandle,
) -> Result<(), String> {
    let result = lifecycle_colima_operation(
        ColimaLifecycleAction::Restart,
        args,
        state.inner(),
        selected.inner(),
        &app,
    )
    .await;
    notify_operation_success(&app, &result);
    result
}

#[tauri::command]
async fn colima_update(
    args: Option<ColimaLifecycleArgs>,
    state: tauri::State<'_, OperationState>,
    selected: tauri::State<'_, SelectedProfile>,
    app: AppHandle,
) -> Result<(), String> {
    let result = lifecycle_colima_operation(
        ColimaLifecycleAction::Update,
        args,
        state.inner(),
        selected.inner(),
        &app,
    )
    .await;
    notify_operation_success(&app, &result);
    result
}

#[tauri::command]
async fn colima_prune(
    args: Option<ColimaLifecycleArgs>,
    state: tauri::State<'_, OperationState>,
    selected: tauri::State<'_, SelectedProfile>,
    app: AppHandle,
) -> Result<(), String> {
    let result = lifecycle_colima_operation(
        ColimaLifecycleAction::Prune,
        args,
        state.inner(),
        selected.inner(),
        &app,
    )
    .await;
    notify_operation_success(&app, &result);
    result
}

#[tauri::command]
async fn colima_delete(
    args: Option<ColimaDeleteArgs>,
    state: tauri::State<'_, OperationState>,
    selected: tauri::State<'_, SelectedProfile>,
    app: AppHandle,
) -> Result<(), String> {
    let args = args.unwrap_or_default();
    let profile = sanitize_string_arg(args.profile).unwrap_or_else(|| selected.name());
    validate_delete_confirmation(&profile, args.confirm_name.as_deref())?;
    let result = delete_colima_operation(profile, state.inner(), &app).await;
    notify_operation_success(&app, &result);
    result
}

fn preferences_settings_path(store: &SettingsStore) -> Result<String, String> {
    store
        .path()
        .map(|path| path.to_string_lossy().into_owned())
        .ok_or_else(|| "Could not resolve the app settings directory.".to_string())
}

fn read_launch_at_login(app: &AppHandle) -> Result<bool, String> {
    app.autolaunch()
        .is_enabled()
        .map_err(|error| format!("Could not read the launch-at-login setting: {error}"))
}

#[tauri::command]
fn get_preferences(app: AppHandle) -> Result<Preferences, String> {
    let store = app.state::<SettingsStore>();
    let settings_path = preferences_settings_path(store.inner())?;
    let launch_at_login = read_launch_at_login(&app)?;

    Ok(Preferences::from_settings(
        &store.current(),
        launch_at_login,
        settings_path,
    ))
}

#[tauri::command]
fn update_preferences(patch: PreferencesPatch, app: AppHandle) -> Result<Preferences, String> {
    patch.validate()?;
    let store = app.state::<SettingsStore>();
    let settings_path = preferences_settings_path(store.inner())?;
    let launch_at_login = read_launch_at_login(&app)?;
    let updated = store.update_preferences(&patch)?;

    Ok(Preferences::from_settings(
        &updated,
        launch_at_login,
        settings_path,
    ))
}

#[tauri::command]
fn reset_preferences(app: AppHandle) -> Result<ResetPreferencesResult, String> {
    let store = app.state::<SettingsStore>();
    let settings_path = preferences_settings_path(store.inner())?;
    let updated = store.reset_preferences()?;

    // Launch at login is OS-managed and has to be disabled separately from
    // the persisted prefs. The persisted reset happens first, so its snapshot
    // is always returned even when the autostart plugin reports a partial
    // failure; that outcome is carried as a warning so the UI can apply the
    // reset and still switch away from the old profile selection.
    let autostart = app.autolaunch();
    let (launch_at_login, warning) = match autostart.disable() {
        Ok(()) => match autostart.is_enabled() {
            Ok(enabled) => (enabled, None),
            Err(error) => (
                false,
                Some(format!(
                    "Preferences were reset and launch at login was disabled, but the launch-at-login setting could not be read: {error}"
                )),
            ),
        },
        Err(error) => (
            // Disabling failed, so assume login autostart is still enabled
            // unless the plugin can read back a different state.
            autostart.is_enabled().unwrap_or(true),
            Some(format!(
                "Preferences were reset, but launch at login could not be disabled: {error}"
            )),
        ),
    };

    Ok(ResetPreferencesResult {
        preferences: Preferences::from_settings(&updated, launch_at_login, settings_path),
        warning,
    })
}

#[tauri::command]
fn set_launch_at_login(enabled: bool, app: AppHandle) -> Result<bool, String> {
    let autostart = app.autolaunch();
    let result = if enabled {
        autostart.enable()
    } else {
        autostart.disable()
    };
    result.map_err(|error| {
        let verb = if enabled { "enable" } else { "disable" };
        format!("Could not {verb} launch at login: {error}")
    })?;

    read_launch_at_login(&app)
}

const COLIMA_INSTALL_URL: &str = "https://github.com/abiosoft/colima#installation";
const COLIMA_UPDATE_URL: &str = "https://colima.run/docs/installation/#updating-colima";
const KUBERNETES_GUIDE_URL: &str = "https://colima.run/docs/runtimes/#kubernetes";
const K3S_REQUIREMENTS_URL: &str = "https://docs.k3s.io/installation/requirements";
const REPOSITORY_URL: &str = "https://github.com/ansarisaqlain987/colima-manager";

fn open_external_url(url: &str, description: &str) -> Result<(), String> {
    Command::new("open")
        .arg(url)
        .spawn()
        .map(|_| ())
        .map_err(|error| format!("Could not open {description}: {error}"))
}

#[tauri::command]
fn open_install_guide() -> Result<(), String> {
    open_external_url(COLIMA_INSTALL_URL, "the Colima installation guide")
}

#[tauri::command]
fn open_update_guide() -> Result<(), String> {
    open_external_url(COLIMA_UPDATE_URL, "the Colima update guide")
}

#[tauri::command]
fn open_kubernetes_guide() -> Result<(), String> {
    open_external_url(KUBERNETES_GUIDE_URL, "the Kubernetes guide")
}

#[tauri::command]
fn open_k3s_requirements() -> Result<(), String> {
    open_external_url(K3S_REQUIREMENTS_URL, "the k3s requirements guide")
}

#[tauri::command]
fn open_repository() -> Result<(), String> {
    open_external_url(REPOSITORY_URL, "the Colima Manager repository")
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        // The single-instance plugin must be registered before any other plugin.
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            show_main_window(app)
        }))
        .plugin({
            #[cfg(target_os = "macos")]
            {
                tauri_plugin_autostart::Builder::new()
                    .macos_launcher(MacosLauncher::LaunchAgent)
                    .build()
            }
            #[cfg(not(target_os = "macos"))]
            {
                tauri_plugin_autostart::Builder::new().build()
            }
        })
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .setup(move |app| {
            app.manage(OperationState::default());
            let config_directory = app.path().app_config_dir().ok();
            let selected_profile_file = config_directory
                .as_ref()
                .map(|directory| directory.join("selected-profile"));
            app.manage(SelectedProfile::load(selected_profile_file));

            let settings = SettingsStore::load(
                config_directory
                    .as_ref()
                    .map(|directory| directory.join(SETTINGS_FILE_NAME)),
            );
            let startup_settings = settings.current();
            app.manage(settings);

            let first_run_marker =
                config_directory.map(|directory| directory.join(FIRST_RUN_MARKER_FILE_NAME));
            let first_run = first_run_marker
                .as_ref()
                .is_none_or(|marker| !marker.exists());

            if let Some(window) = app.get_webview_window("main") {
                if should_show_main_window(first_run, &startup_settings) {
                    window.show()?;
                    let _ = window.set_focus();
                    if first_run {
                        if let Some(marker) = first_run_marker {
                            if let Some(parent) = marker.parent() {
                                let _ = std::fs::create_dir_all(parent);
                            }
                            let _ = std::fs::write(marker, b"1");
                        }
                    }
                } else {
                    window.hide()?;
                }
            }

            let selected_profile = app.state::<SelectedProfile>().name();

            let open = MenuItem::with_id(app, "open", "Open App", true, None::<&str>)?;
            let refresh = MenuItem::with_id(app, "refresh", "Refresh", true, None::<&str>)?;
            // Use a tab between label and emoji so the OS places the emoji in a right-aligned column
            let status = MenuItem::with_id(app, "status", "Status\t⚪️", false, None::<&str>)?;
            let toggle = MenuItem::with_id(app, "toggle", "Start Colima", true, None::<&str>)?;
            let separator = PredefinedMenuItem::separator(app)?;
            let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;

            let menu = Menu::with_items(
                app,
                &[
                    &open, &refresh, &separator, &status, &toggle, &separator, &quit,
                ],
            )?;

            let tray = TrayIconBuilder::new()
                .menu(&menu)
                .icon_templated(tauri::include_image!("icons/tray-template.png"))
                .tooltip(tray_tooltip(&selected_profile, "Checking…"))
                .on_menu_event(move |app, event| {
                    match event.id.as_ref() {
                        "open" => show_main_window(app),

                        "refresh" => {
                            spawn_update_tray_items(app.clone());
                            let _ = app.emit("colima-status-changed", ());
                        }

                        "toggle" => {
                            let items = app.state::<TrayItems>().inner().clone();
                            // Disable the item and show a transient label while working
                            let _ = items.toggle.set_enabled(false);
                            let app_handle = app.clone();

                            tauri::async_runtime::spawn(async move {
                                let state = app_handle.state::<OperationState>().inner().clone();
                                let selected = app_handle.state::<SelectedProfile>().inner().name();

                                match get_colima_status_for(selected.clone()).await {
                                    Ok(current) => {
                                        let _ = items.toggle.set_text(if current.active {
                                            "Stopping..."
                                        } else {
                                            "Starting..."
                                        });

                                        let result = if current.active {
                                            stop_colima_operation(
                                                Some(ColimaStopArgs {
                                                    profile: Some(selected.clone()),
                                                    ..Default::default()
                                                }),
                                                &state,
                                                &app_handle,
                                            )
                                            .await
                                        } else {
                                            start_colima_operation(
                                                Some(ColimaStartArgs {
                                                    profile: Some(selected.clone()),
                                                    ..Default::default()
                                                }),
                                                &state,
                                                &app_handle,
                                            )
                                            .await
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
                                        apply_tray_error(&items, &error, &selected);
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

            app.manage(TrayItems {
                toggle,
                status,
                tray,
            });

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
            get_kubernetes_info,
            list_colima_profiles,
            set_selected_profile,
            cancel_colima_operation,
            get_diagnostics,
            colima_start,
            colima_stop,
            colima_restart,
            colima_update,
            colima_prune,
            colima_delete,
            open_install_guide,
            open_update_guide,
            open_kubernetes_guide,
            open_k3s_requirements,
            open_repository,
            get_preferences,
            update_preferences,
            reset_preferences,
            set_launch_at_login
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app_handle, event| {
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { .. } = event {
                show_main_window(app_handle);
            }
            #[cfg(not(target_os = "macos"))]
            {
                let _ = (app_handle, event);
            }
        });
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
        assert_eq!(status.kubernetes, Some(false));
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
        assert_eq!(status.kubernetes, None);
    }

    #[test]
    fn parses_kubernetes_status_flag() {
        let enabled = parse_status_json(r#"{"kubernetes": true}"#)
            .expect("kubernetes status flag should parse");
        assert_eq!(enabled.kubernetes, Some(true));

        let disabled = parse_status_json(r#"{"kubernetes": false}"#)
            .expect("kubernetes status flag should parse");
        assert_eq!(disabled.kubernetes, Some(false));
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
            kubernetes: None,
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
    fn start_flags_include_kubernetes_only_when_requested() {
        let with_kubernetes = |kubernetes| {
            build_start_flags(ColimaStartArgs {
                kubernetes,
                ..Default::default()
            })
            .expect("valid kubernetes toggle should build flags")
        };

        assert_eq!(with_kubernetes(Some(true)), vec!["start", "--kubernetes"]);
        assert_eq!(
            with_kubernetes(Some(false)),
            vec!["start", "--kubernetes=false"]
        );
        assert_eq!(with_kubernetes(None), vec!["start"]);
    }

    #[test]
    fn start_args_deserialize_the_optional_kubernetes_toggle() {
        let args: ColimaStartArgs =
            serde_json::from_str("{}").expect("missing fields should use serde defaults");
        assert_eq!(args.kubernetes, None);

        let args: ColimaStartArgs = serde_json::from_str(r#"{"kubernetes":true}"#)
            .expect("kubernetes should deserialize from snake_case JSON");
        assert_eq!(args.kubernetes, Some(true));

        let args: ColimaStartArgs = serde_json::from_str(r#"{"kubernetes":false}"#)
            .expect("kubernetes should deserialize from snake_case JSON");
        assert_eq!(args.kubernetes, Some(false));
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
    fn stop_flags_include_force_only_when_requested() {
        let default_stop = ColimaStopArgs {
            profile: Some("  dev  ".to_string()),
            ..Default::default()
        };
        assert_eq!(
            build_stop_flags(&default_stop),
            vec!["--profile", "dev", "stop"]
        );

        let force_stop = ColimaStopArgs {
            profile: Some("dev".to_string()),
            force: Some(true),
        };
        assert_eq!(
            build_stop_flags(&force_stop),
            vec!["--profile", "dev", "stop", "--force"]
        );

        let explicitly_without_force = ColimaStopArgs {
            profile: Some("dev".to_string()),
            force: Some(false),
        };
        assert_eq!(
            build_stop_flags(&explicitly_without_force),
            vec!["--profile", "dev", "stop"]
        );
        assert_eq!(build_stop_flags(&ColimaStopArgs::default()), vec!["stop"]);
    }

    #[test]
    fn lifecycle_flags_match_colima_arguments() {
        assert_eq!(
            build_lifecycle_flags(ColimaLifecycleAction::Restart, "dev"),
            vec!["--profile", "dev", "restart"]
        );
        assert_eq!(
            build_lifecycle_flags(ColimaLifecycleAction::Update, "dev"),
            vec!["--profile", "dev", "update"]
        );
        assert_eq!(
            build_lifecycle_flags(ColimaLifecycleAction::Prune, "dev"),
            vec!["--profile", "dev", "prune", "--force"]
        );
        assert_eq!(
            build_lifecycle_flags(ColimaLifecycleAction::Delete, "dev"),
            vec!["--profile", "dev", "delete", "--force", "--data"]
        );
    }

    #[test]
    fn lifecycle_action_names_match_operation_payloads() {
        assert_eq!(ColimaLifecycleAction::Restart.action(), "restart");
        assert_eq!(ColimaLifecycleAction::Update.action(), "update");
        assert_eq!(ColimaLifecycleAction::Prune.action(), "prune");
        assert_eq!(ColimaLifecycleAction::Delete.action(), "delete");
    }

    #[test]
    fn delete_confirmation_must_match_the_resolved_profile_name() {
        assert!(validate_delete_confirmation("dev", Some("dev")).is_ok());
        assert!(validate_delete_confirmation("dev", Some("  dev  ")).is_ok());
        assert!(validate_delete_confirmation("dev", Some("ops")).is_err());
        assert!(validate_delete_confirmation("dev", Some("Dev")).is_err());
        assert!(validate_delete_confirmation("dev", Some("")).is_err());
        assert!(validate_delete_confirmation("dev", None).is_err());

        let error = validate_delete_confirmation("dev", Some("ops")).unwrap_err();
        assert!(error.contains("\"dev\""));
        assert!(error.contains("confirmation"));
    }

    #[test]
    fn lifecycle_and_delete_args_default_to_none_and_use_snake_case() {
        let lifecycle: ColimaLifecycleArgs =
            serde_json::from_str("{}").expect("missing fields should use serde defaults");
        assert!(lifecycle.profile.is_none());

        let delete: ColimaDeleteArgs =
            serde_json::from_str("{}").expect("missing fields should use serde defaults");
        assert!(delete.profile.is_none());
        assert!(delete.confirm_name.is_none());

        let delete: ColimaDeleteArgs =
            serde_json::from_str(r#"{"profile":" dev ","confirm_name":"dev"}"#)
                .expect("snake_case fields should deserialize");
        assert_eq!(delete.profile.as_deref(), Some(" dev "));
        assert_eq!(delete.confirm_name.as_deref(), Some("dev"));

        let stop: ColimaStopArgs =
            serde_json::from_str("{}").expect("missing force should default to none");
        assert!(stop.force.is_none());
        let stop: ColimaStopArgs = serde_json::from_str(r#"{"profile":"dev","force":true}"#)
            .expect("force should deserialize");
        assert_eq!(stop.force, Some(true));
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

        run_operation_command_with_timeout(
            command,
            "start",
            Duration::from_secs(5),
            Arc::new(AtomicBool::new(false)),
            |payload| payloads.push(payload),
        )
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

        let error = run_operation_command_with_timeout(
            command,
            "stop",
            Duration::from_secs(5),
            Arc::new(AtomicBool::new(false)),
            |_| {},
        )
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
            Arc::new(AtomicBool::new(false)),
            |_| {},
        )
        .unwrap_err();

        assert!(error.starts_with("Colima start timed out after 1 second."));
        assert!(error.contains("stdout:\npartial"));
        assert!(started.elapsed() < Duration::from_secs(4));
    }

    #[test]
    fn runner_cancellation_stops_child_and_warns() {
        let mut command = Command::new("sh");
        command.args(["-c", r#"printf 'started\n'; exec sleep 5"#]);
        let cancel_requested = Arc::new(AtomicBool::new(false));
        let cancel_for_timer = Arc::clone(&cancel_requested);
        thread::spawn(move || {
            thread::sleep(Duration::from_millis(300));
            cancel_for_timer.store(true, Ordering::Release);
        });
        let started = Instant::now();

        let error = run_operation_command_with_timeout(
            command,
            "start",
            Duration::from_secs(30),
            cancel_requested,
            |_| {},
        )
        .unwrap_err();

        assert!(error.starts_with("Colima start was cancelled."));
        assert!(error.contains("incomplete"));
        assert!(error.contains("stdout:\nstarted"));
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
            kubernetes: Some(false),
        };
        let fixture: serde_json::Value =
            serde_json::from_str(include_str!("../../src/fixtures/colima-status.json"))
                .expect("shared fixture should be valid JSON");

        assert_eq!(serde_json::to_value(status).unwrap(), fixture);
    }

    #[test]
    fn parses_newline_delimited_profile_list() {
        let profiles = parse_profile_list_json(include_str!("../../src/fixtures/colima-list.json"))
            .expect("captured Colima list output should parse");

        assert_eq!(profiles.len(), 2);
        let default = &profiles[0];
        assert_eq!(default.name, "default");
        assert_eq!(default.status, "Stopped");
        assert!(!default.active);
        assert_eq!(default.arch.as_deref(), Some("aarch64"));
        assert_eq!(default.cpu, Some(2));
        assert_eq!(default.memory.as_deref(), Some("2 GB"));
        assert_eq!(default.disk.as_deref(), Some("100 GB"));
        assert_eq!(default.container_runtime.as_deref(), Some("docker"));
        assert_eq!(default.kubernetes, None);

        let docker = &profiles[1];
        assert_eq!(docker.name, "docker");
        assert_eq!(docker.disk.as_deref(), Some("20 GB"));
        assert_eq!(docker.container_runtime, None);
    }

    #[test]
    fn profile_list_accepts_arrays_empty_output_and_kubernetes_flag() {
        let profiles = parse_profile_list_json(
            r#"[{"name":"dev","status":"Running","arch":"x86_64","cpus":4,
                "memory":8589934592,"disk":107374182400,"runtime":"containerd",
                "kubernetes":true}]"#,
        )
        .expect("array-form profile output should parse");

        assert_eq!(profiles.len(), 1);
        assert!(profiles[0].active);
        assert_eq!(profiles[0].kubernetes, Some(true));
        assert_eq!(profiles[0].container_runtime.as_deref(), Some("containerd"));
        assert!(parse_profile_list_json(" \n ").unwrap().is_empty());
        assert!(parse_profile_list_json("not json").is_err());
    }

    fn profile(name: &str) -> ColimaProfile {
        ColimaProfile {
            name: name.to_string(),
            status: "Stopped".to_string(),
            active: false,
            arch: None,
            cpu: None,
            memory: None,
            disk: None,
            container_runtime: None,
            kubernetes: None,
        }
    }

    #[test]
    fn normalizes_and_validates_profile_names() {
        assert_eq!(normalize_profile_name("  dev  ").unwrap(), "dev");
        assert!(normalize_profile_name("   ").is_err());
        assert!(normalize_profile_name("-dev").is_err());
        assert!(normalize_profile_name(&"a".repeat(65)).is_err());
        assert!(normalize_profile_name("bad\nname").is_err());
    }

    #[test]
    fn selected_profile_falls_back_when_missing() {
        let profiles = vec![profile("dev"), profile("ops")];
        assert_eq!(resolve_selected_profile(&profiles, "ops"), "ops");
        assert_eq!(resolve_selected_profile(&profiles, "missing"), "dev");
        assert_eq!(resolve_selected_profile(&[], "requested"), "requested");

        let with_default = vec![profile("dev"), profile("default")];
        assert_eq!(
            resolve_selected_profile(&with_default, "missing"),
            "default"
        );
    }

    #[test]
    fn cancellation_flag_is_only_accepted_while_busy_and_resets() {
        let state = OperationState::default();
        assert!(!state.request_cancel());

        let guard = state.begin().unwrap();
        let old_flag = state.cancellation_flag();
        assert!(state.request_cancel());
        assert!(state.cancellation_flag().load(Ordering::Acquire));
        drop(guard);
        assert!(!state.cancellation_flag().load(Ordering::Acquire));
        assert!(!state.request_cancel());

        // A stale reference to the previous operation's flag cannot cancel the next one.
        old_flag.store(true, Ordering::Release);
        let next_guard = state.begin().unwrap();
        assert!(!state.cancellation_flag().load(Ordering::Acquire));
        drop(next_guard);
    }

    #[test]
    fn tray_tooltip_includes_profile_and_status() {
        assert_eq!(
            tray_tooltip("default", "Running"),
            "Colima Manager — default: Running"
        );
        assert_eq!(
            tray_tooltip("dev", "Stopped"),
            "Colima Manager — dev: Stopped"
        );
        assert_eq!(
            tray_tooltip("dev", "Unavailable"),
            "Colima Manager — dev: Unavailable"
        );
    }
}
