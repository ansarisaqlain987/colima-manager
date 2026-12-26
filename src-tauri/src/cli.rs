use std::env;
use std::path::PathBuf;
use std::process::Command;

#[derive(Debug, serde::Serialize)]
pub struct ColimaStatus {
    pub active: bool,
    pub container_runtime: Option<String>,
    pub cpu: Option<usize>,
    pub memory: Option<String>,
    pub disk: Option<String>,
    pub kubernetes: Option<bool>,
}

impl ColimaStatus {
    pub(crate) fn inactive() -> Self {
        Self {
            active: false,
            container_runtime: None,
            cpu: None,
            memory: None,
            disk: None,
            kubernetes: None,
        }
    }
}

#[derive(serde::Deserialize)]
struct ColimaStatusJson {
    runtime: Option<String>,
    cpu: Option<i64>,
    memory: Option<i64>,
    disk: Option<i64>,
    kubernetes: Option<bool>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ColimaPathSource {
    ColimaPath,
    Path,
    InvalidColimaPath,
    PathUnavailable,
    NotFound,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct ColimaExecutableInfo {
    pub path: Option<String>,
    pub source: ColimaPathSource,
    pub colima_path_value: Option<String>,
    pub error: Option<String>,
}

fn colima_executable_info() -> ColimaExecutableInfo {
    if let Some(raw) = env::var_os("COLIMA_PATH") {
        let raw_text = raw.to_string_lossy().into_owned();
        let path = PathBuf::from(raw);
        return if path.is_file() {
            ColimaExecutableInfo {
                path: Some(path.to_string_lossy().into_owned()),
                source: ColimaPathSource::ColimaPath,
                colima_path_value: Some(raw_text),
                error: None,
            }
        } else {
            ColimaExecutableInfo {
                path: None,
                source: ColimaPathSource::InvalidColimaPath,
                error: Some(format!(
                    "COLIMA_PATH is set but does not point to a valid executable: {}",
                    path.display()
                )),
                colima_path_value: Some(raw_text),
            }
        };
    }

    let Some(path_env) = env::var_os("PATH") else {
        return ColimaExecutableInfo {
            path: None,
            source: ColimaPathSource::PathUnavailable,
            colima_path_value: None,
            error: Some("PATH environment variable is not set.".to_string()),
        };
    };

    for dir in env::split_paths(&path_env) {
        let candidate = dir.join("colima");
        if candidate.is_file() {
            return ColimaExecutableInfo {
                path: Some(candidate.to_string_lossy().into_owned()),
                source: ColimaPathSource::Path,
                colima_path_value: None,
                error: None,
            };
        }
    }

    ColimaExecutableInfo {
        path: None,
        source: ColimaPathSource::NotFound,
        colima_path_value: None,
        error: Some(
            "Colima executable not found in PATH. Install Colima or set COLIMA_PATH.".to_string(),
        ),
    }
}

pub(crate) fn inspect_colima_path() -> ColimaExecutableInfo {
    colima_executable_info()
}

fn resolve_colima_path() -> Result<PathBuf, String> {
    let info = colima_executable_info();
    match info.path {
        Some(path) => Ok(PathBuf::from(path)),
        None => Err(info
            .error
            .unwrap_or_else(|| "Colima executable not found in PATH.".to_string())),
    }
}

pub(crate) fn build_colima_command() -> Result<Command, String> {
    Ok(Command::new(resolve_colima_path()?))
}

pub(crate) fn sanitize_string_arg(value: Option<String>) -> Option<String> {
    value
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
}

pub(crate) fn format_bytes(bytes: u64) -> String {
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

pub(crate) fn parse_status_json(json: &str) -> Result<ColimaStatus, String> {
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
        kubernetes: parsed.kubernetes,
    })
}

pub(crate) fn is_not_running_message(stdout: &str, stderr: &str) -> bool {
    format!("{stdout}\n{stderr}")
        .to_lowercase()
        .contains("is not running")
}

pub(crate) fn is_colima_missing_error(error: &str) -> bool {
    let error = error.to_lowercase();
    error.contains("colima executable not found")
        || error.contains("colima is not installed")
        || error.contains("colima_path")
        || error.contains("path environment variable is not set")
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

pub(crate) fn build_start_flags(options: ColimaStartArgs) -> Result<Vec<String>, String> {
    let ColimaStartArgs {
        profile,
        cpu,
        memory,
        disk,
        arch,
        container_runtime,
        mount_type,
        kubernetes,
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
    if let Some(kubernetes) = kubernetes {
        flags.push(if kubernetes {
            "--kubernetes".to_string()
        } else {
            "--kubernetes=false".to_string()
        });
    }

    Ok(flags)
}

#[derive(Debug, Default, serde::Deserialize)]
pub(crate) struct ColimaStartArgs {
    #[serde(default)]
    pub(crate) profile: Option<String>,
    #[serde(default)]
    pub(crate) cpu: Option<usize>,
    #[serde(default)]
    pub(crate) memory: Option<f64>,
    #[serde(default)]
    pub(crate) disk: Option<u32>,
    #[serde(default)]
    pub(crate) arch: Option<String>,
    #[serde(default)]
    pub(crate) container_runtime: Option<String>,
    #[serde(default)]
    pub(crate) mount_type: Option<String>,
    #[serde(default)]
    pub(crate) kubernetes: Option<bool>,
}

#[derive(Debug, Default, serde::Deserialize)]
pub(crate) struct ColimaStopArgs {
    #[serde(default)]
    pub(crate) profile: Option<String>,
    #[serde(default)]
    pub(crate) force: Option<bool>,
}

#[derive(Debug, Default, serde::Deserialize)]
pub(crate) struct ColimaLifecycleArgs {
    #[serde(default)]
    pub(crate) profile: Option<String>,
}

#[derive(Debug, Default, serde::Deserialize)]
pub(crate) struct ColimaDeleteArgs {
    #[serde(default)]
    pub(crate) profile: Option<String>,
    #[serde(default)]
    pub(crate) confirm_name: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ColimaLifecycleAction {
    Restart,
    Update,
    Prune,
    Delete,
}

impl ColimaLifecycleAction {
    pub(crate) const fn action(self) -> &'static str {
        match self {
            Self::Restart => "restart",
            Self::Update => "update",
            Self::Prune => "prune",
            Self::Delete => "delete",
        }
    }

    const fn requires_force(self) -> bool {
        matches!(self, Self::Prune | Self::Delete)
    }
}

pub(crate) fn build_stop_flags(args: &ColimaStopArgs) -> Vec<String> {
    let mut flags = Vec::new();
    if let Some(profile) = sanitize_string_arg(args.profile.clone()) {
        flags.push("--profile".to_string());
        flags.push(profile);
    }
    flags.push("stop".to_string());
    if args.force.unwrap_or(false) {
        flags.push("--force".to_string());
    }
    flags
}

pub(crate) fn build_lifecycle_flags(action: ColimaLifecycleAction, profile: &str) -> Vec<String> {
    let mut flags = vec![
        "--profile".to_string(),
        profile.to_string(),
        action.action().to_string(),
    ];
    if action.requires_force() {
        flags.push("--force".to_string());
    }
    if action == ColimaLifecycleAction::Delete {
        flags.push("--data".to_string());
    }
    flags
}

pub(crate) fn validate_delete_confirmation(
    profile: &str,
    confirm_name: Option<&str>,
) -> Result<(), String> {
    match confirm_name.map(str::trim) {
        Some(confirm_name) if confirm_name == profile => Ok(()),
        _ => Err(format!(
            "Delete failed: confirmation must exactly match the profile name \"{profile}\"."
        )),
    }
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct ColimaProfile {
    pub name: String,
    pub status: String,
    pub active: bool,
    pub arch: Option<String>,
    pub cpu: Option<usize>,
    pub memory: Option<String>,
    pub disk: Option<String>,
    pub container_runtime: Option<String>,
    pub kubernetes: Option<bool>,
}

#[derive(serde::Deserialize)]
struct ColimaProfileJson {
    name: String,
    status: Option<String>,
    arch: Option<String>,
    cpus: Option<i64>,
    memory: Option<i64>,
    disk: Option<i64>,
    runtime: Option<String>,
    kubernetes: Option<bool>,
}

fn positive_usize(value: Option<i64>) -> Option<usize> {
    value
        .and_then(|value| usize::try_from(value).ok())
        .filter(|value| *value > 0)
}

fn formatted_bytes(value: Option<i64>) -> Option<String> {
    value
        .and_then(|value| u64::try_from(value).ok())
        .filter(|value| *value > 0)
        .map(format_bytes)
}

impl ColimaProfileJson {
    fn into_profile(self) -> ColimaProfile {
        let status = sanitize_string_arg(self.status).unwrap_or_else(|| "Unknown".to_string());
        let active = status.eq_ignore_ascii_case("running");

        ColimaProfile {
            name: self.name,
            status,
            active,
            arch: sanitize_string_arg(self.arch),
            cpu: positive_usize(self.cpus),
            memory: formatted_bytes(self.memory),
            disk: formatted_bytes(self.disk),
            container_runtime: sanitize_string_arg(self.runtime),
            kubernetes: self.kubernetes,
        }
    }
}

pub(crate) fn parse_profile_list_json(json: &str) -> Result<Vec<ColimaProfile>, String> {
    let trimmed = json.trim();
    if trimmed.is_empty() {
        return Ok(Vec::new());
    }

    if trimmed.starts_with('[') {
        let profiles: Vec<ColimaProfileJson> = serde_json::from_str(trimmed)
            .map_err(|error| format!("Could not parse Colima profile list: {error}"))?;
        return Ok(profiles
            .into_iter()
            .map(ColimaProfileJson::into_profile)
            .collect());
    }

    trimmed
        .lines()
        .enumerate()
        .filter(|(_, line)| !line.trim().is_empty())
        .map(|(index, line)| {
            serde_json::from_str::<ColimaProfileJson>(line)
                .map(ColimaProfileJson::into_profile)
                .map_err(|error| {
                    format!(
                        "Could not parse Colima profile list line {}: {error}",
                        index + 1
                    )
                })
        })
        .collect()
}
