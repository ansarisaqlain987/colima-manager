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
}

impl ColimaStatus {
    pub(crate) fn inactive() -> Self {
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
}

#[derive(Default, serde::Deserialize)]
pub(crate) struct ColimaStopArgs {
    #[serde(default)]
    pub(crate) profile: Option<String>,
}
