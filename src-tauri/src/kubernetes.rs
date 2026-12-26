use std::env;
use std::ffi::OsStr;
use std::path::{Path, PathBuf};

use serde::Serialize;

use crate::cli::{sanitize_string_arg, ColimaProfile};

/// Kubernetes state for one Colima profile.
///
/// `enabled`, `version`, and `port` are read from the profile's `colima.yaml`
/// (`kubernetes.enabled`, `kubernetes.version`, and `kubernetes.port`). The
/// enabled flag is the authoritative value for the next start; `colima status
/// --json` only reports the live flag while the VM is active.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct KubernetesInfo {
    pub profile: String,
    pub enabled: Option<bool>,
    pub version: Option<String>,
    /// `None` when the config sets `port: 0`, which asks Colima to pick a free port.
    pub port: Option<u16>,
    /// Cluster/context/user name Colima writes for this profile.
    pub context_name: String,
    pub kubeconfig_path: String,
    pub kubeconfig_exists: bool,
    pub kubectl_available: bool,
    /// Resolved path to the profile config (`<base>/<profile>/colima.yaml`).
    pub config_path: String,
    /// Present when the profile config could not be read or parsed.
    pub config_error: Option<String>,
}

/// The parts of `colima.yaml` that the Kubernetes panel needs.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct KubernetesConfigValues {
    pub(crate) enabled: Option<bool>,
    pub(crate) version: Option<String>,
    pub(crate) port: Option<u16>,
}

#[derive(serde::Deserialize)]
struct ColimaConfigYaml {
    #[serde(default)]
    kubernetes: Option<KubernetesConfigYaml>,
}

#[derive(serde::Deserialize)]
struct KubernetesConfigYaml {
    #[serde(default)]
    enabled: Option<bool>,
    #[serde(default)]
    version: Option<String>,
    #[serde(default)]
    port: Option<u32>,
}

/// Parses only the Kubernetes fields out of a profile config.
pub(crate) fn parse_kubernetes_config(contents: &str) -> Result<KubernetesConfigValues, String> {
    if contents.trim().is_empty() {
        return Ok(KubernetesConfigValues::default());
    }

    let config: ColimaConfigYaml = serde_yaml_ng::from_str(contents)
        .map_err(|error| format!("Could not parse the Colima config: {error}"))?;

    let Some(kubernetes) = config.kubernetes else {
        return Ok(KubernetesConfigValues::default());
    };

    Ok(KubernetesConfigValues {
        enabled: kubernetes.enabled,
        version: sanitize_string_arg(kubernetes.version),
        port: kubernetes
            .port
            .filter(|port| *port != 0)
            .and_then(|port| u16::try_from(port).ok()),
    })
}

/// Resolves Colima's config base directory with the same precedence Colima uses.
///
/// An existing `COLIMA_HOME` wins. Otherwise an existing `~/.colima` wins,
/// then `$XDG_CONFIG_HOME/colima`, and finally `~/.colima`.
pub(crate) fn resolve_config_base(
    colima_home: Option<&OsStr>,
    home: &Path,
    xdg_config_home: Option<&OsStr>,
    exists: impl Fn(&Path) -> bool,
) -> PathBuf {
    if let Some(colima_home) = colima_home.filter(|value| !value.is_empty()) {
        let path = PathBuf::from(colima_home);
        if exists(&path) {
            return path;
        }
    }

    let default_base = home.join(".colima");
    if exists(&default_base) {
        return default_base;
    }

    match xdg_config_home.filter(|value| !value.is_empty()) {
        Some(xdg_config_home) => PathBuf::from(xdg_config_home).join("colima"),
        None => default_base,
    }
}

pub(crate) fn home_dir() -> Option<PathBuf> {
    env::var_os("HOME")
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .or_else(std::env::home_dir)
}

pub(crate) fn config_base_from_env() -> PathBuf {
    let colima_home = env::var_os("COLIMA_HOME");
    let xdg_config_home = env::var_os("XDG_CONFIG_HOME");
    let home = home_dir().unwrap_or_default();

    resolve_config_base(
        colima_home.as_deref(),
        &home,
        xdg_config_home.as_deref(),
        Path::is_dir,
    )
}

pub(crate) fn config_path_for(config_base: &Path, profile: &str) -> PathBuf {
    config_base.join(profile).join("colima.yaml")
}

/// The context/cluster/user name Colima writes for a profile.
///
/// `default`, `colima`, and an empty profile all map to `colima`. Every other
/// profile gets a `colima-` prefix, without doubling an existing prefix.
pub(crate) fn kubernetes_context_name(profile: Option<&str>) -> String {
    let profile = profile.map(str::trim).unwrap_or_default();
    if profile.is_empty() || profile == "default" || profile == "colima" {
        return "colima".to_string();
    }

    match profile.strip_prefix("colima-") {
        Some(short_name) => format!("colima-{short_name}"),
        None => format!("colima-{profile}"),
    }
}

/// Uses the first non-empty `KUBECONFIG` entry, otherwise `~/.kube/config`.
pub(crate) fn resolve_kubeconfig_path(
    kubeconfig_env: Option<&OsStr>,
    home: Option<&Path>,
) -> Option<PathBuf> {
    if let Some(value) = kubeconfig_env.filter(|value| !value.is_empty()) {
        if let Some(first) = env::split_paths(value).find(|entry| !entry.as_os_str().is_empty()) {
            return Some(first);
        }
    }

    home.map(|home| home.join(".kube").join("config"))
}

fn is_executable_file(path: &Path) -> bool {
    let Ok(metadata) = std::fs::metadata(path) else {
        return false;
    };
    if !metadata.is_file() {
        return false;
    }

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        metadata.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    {
        true
    }
}

/// Checks `PATH` for an executable named `kubectl` without running it.
pub(crate) fn kubectl_available(path_env: Option<&OsStr>) -> bool {
    let Some(path_env) = path_env else {
        return false;
    };

    env::split_paths(path_env)
        .filter(|dir| !dir.as_os_str().is_empty())
        .any(|dir| is_executable_file(&dir.join("kubectl")))
}

/// Reads and parses the config for a profile rooted at an injected base path.
pub(crate) fn read_kubernetes_config(
    config_base: &Path,
    profile: &str,
) -> (KubernetesConfigValues, Option<String>) {
    let config_path = config_path_for(config_base, profile);

    match std::fs::read_to_string(&config_path) {
        Ok(contents) => match parse_kubernetes_config(&contents) {
            Ok(values) => (values, None),
            Err(error) => (
                KubernetesConfigValues::default(),
                Some(format!(
                    "Could not parse Colima config at {}: {error}",
                    config_path.display()
                )),
            ),
        },
        Err(error) => (
            KubernetesConfigValues::default(),
            Some(format!(
                "Could not read Colima config at {}: {error}",
                config_path.display()
            )),
        ),
    }
}

fn kubernetes_info_from_roots(
    profile: &str,
    config_base: &Path,
    home: Option<&Path>,
    kubeconfig_env: Option<&OsStr>,
    path_env: Option<&OsStr>,
) -> KubernetesInfo {
    let config_path = config_path_for(config_base, profile);
    let (config, config_error) = read_kubernetes_config(config_base, profile);
    let kubeconfig = resolve_kubeconfig_path(kubeconfig_env, home);
    let kubeconfig_exists = kubeconfig.as_deref().is_some_and(Path::exists);

    KubernetesInfo {
        profile: profile.to_string(),
        enabled: config.enabled,
        version: config.version,
        port: config.port,
        context_name: kubernetes_context_name(Some(profile)),
        kubeconfig_path: kubeconfig
            .as_deref()
            .map(|path| path.to_string_lossy().into_owned())
            .unwrap_or_default(),
        kubeconfig_exists,
        kubectl_available: kubectl_available(path_env),
        config_path: config_path.to_string_lossy().into_owned(),
        config_error,
    }
}

/// Read-only collection of the Kubernetes information shown for a profile.
pub(crate) fn collect_kubernetes_info(profile: &str) -> KubernetesInfo {
    let home = home_dir();
    let kubeconfig_env = env::var_os("KUBECONFIG");
    let path_env = env::var_os("PATH");

    kubernetes_info_from_roots(
        profile,
        &config_base_from_env(),
        home.as_deref(),
        kubeconfig_env.as_deref(),
        path_env.as_deref(),
    )
}

/// Fills `ColimaProfile.kubernetes` from config contents supplied by the caller.
///
/// The list JSON in Colima 0.10.3 has no Kubernetes field, so the profile
/// config is the source of truth. Missing or malformed configs yield `None`.
pub(crate) fn enrich_kubernetes_enabled(
    profiles: &mut [ColimaProfile],
    mut configs: impl FnMut(&str) -> Option<String>,
) {
    for profile in profiles {
        profile.kubernetes = configs(&profile.name)
            .and_then(|contents| parse_kubernetes_config(&contents).ok())
            .and_then(|values| values.enabled);
    }
}

pub(crate) fn enrich_profiles_from_config_base(profiles: &mut [ColimaProfile], config_base: &Path) {
    enrich_kubernetes_enabled(profiles, |name| {
        std::fs::read_to_string(config_path_for(config_base, name)).ok()
    });
}

#[cfg(test)]
mod tests {
    use super::*;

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

    fn write_config(config_base: &Path, profile: &str, contents: &str) {
        let directory = config_base.join(profile);
        std::fs::create_dir_all(&directory).expect("profile directory should be created");
        std::fs::write(directory.join("colima.yaml"), contents)
            .expect("profile config should be written");
    }

    #[test]
    fn kubernetes_context_names_follow_colima_conventions() {
        assert_eq!(kubernetes_context_name(None), "colima");
        assert_eq!(kubernetes_context_name(Some("")), "colima");
        assert_eq!(kubernetes_context_name(Some("default")), "colima");
        assert_eq!(kubernetes_context_name(Some("colima")), "colima");
        assert_eq!(kubernetes_context_name(Some("dev")), "colima-dev");
        assert_eq!(kubernetes_context_name(Some("colima-dev")), "colima-dev");
        assert_eq!(kubernetes_context_name(Some("  dev  ")), "colima-dev");
    }

    #[test]
    fn resolves_config_base_with_colima_precedence() {
        let home = Path::new("/home/tester");
        let wants =
            |expected: &'static str| move |candidate: &Path| candidate == Path::new(expected);

        assert_eq!(
            resolve_config_base(
                Some(OsStr::new("/custom/colima")),
                home,
                Some(OsStr::new("/xdg")),
                wants("/custom/colima"),
            ),
            PathBuf::from("/custom/colima")
        );

        assert_eq!(
            resolve_config_base(
                Some(OsStr::new("/missing/colima")),
                home,
                Some(OsStr::new("/xdg")),
                wants("/home/tester/.colima"),
            ),
            PathBuf::from("/home/tester/.colima")
        );

        assert_eq!(
            resolve_config_base(None, home, Some(OsStr::new("/xdg")), |_| false),
            PathBuf::from("/xdg/colima")
        );

        assert_eq!(
            resolve_config_base(None, home, None, |_| false),
            PathBuf::from("/home/tester/.colima")
        );

        // Empty variables are ignored just like unset variables.
        assert_eq!(
            resolve_config_base(Some(OsStr::new("")), home, Some(OsStr::new("")), |_| false),
            PathBuf::from("/home/tester/.colima")
        );
        assert_eq!(
            resolve_config_base(Some(OsStr::new("")), home, Some(OsStr::new("/xdg")), |_| {
                false
            }),
            PathBuf::from("/xdg/colima")
        );
    }

    #[test]
    fn config_base_resolution_uses_real_directories_when_available() {
        let temp = tempfile::tempdir().expect("temp dir should be created");
        let home = temp.path().join("home");
        let colima_home = temp.path().join("custom");
        std::fs::create_dir_all(&home).unwrap();
        std::fs::create_dir_all(&colima_home).unwrap();

        assert_eq!(
            resolve_config_base(Some(colima_home.as_os_str()), &home, None, Path::is_dir,),
            colima_home
        );
        assert_eq!(
            resolve_config_base(Some(OsStr::new("")), &home, None, Path::is_dir),
            home.join(".colima")
        );
    }

    #[test]
    fn config_path_uses_the_profile_directory_name() {
        let base = Path::new("/base");
        assert_eq!(
            config_path_for(base, "default"),
            PathBuf::from("/base/default/colima.yaml")
        );
        assert_eq!(
            config_path_for(base, "colima-dev"),
            PathBuf::from("/base/colima-dev/colima.yaml")
        );
    }

    #[test]
    fn parses_kubernetes_config_fields() {
        let values = parse_kubernetes_config(
            r#"
cpu: 4
runtime: docker
kubernetes:
  enabled: true
  version: v1.35.0+k3s1
  port: 6443
  k3sArgs:
    - --disable=traefik
"#,
        )
        .expect("valid config should parse");

        assert_eq!(
            values,
            KubernetesConfigValues {
                enabled: Some(true),
                version: Some("v1.35.0+k3s1".to_string()),
                port: Some(6443),
            }
        );
    }

    #[test]
    fn treats_zero_port_and_missing_kubernetes_section_as_absent() {
        let automatic =
            parse_kubernetes_config("kubernetes:\n  enabled: false\n  port: 0\n").unwrap();
        assert_eq!(automatic.enabled, Some(false));
        assert_eq!(automatic.version, None);
        assert_eq!(automatic.port, None);

        assert_eq!(
            parse_kubernetes_config("cpu: 2\nruntime: docker\n").unwrap(),
            KubernetesConfigValues::default()
        );
        assert_eq!(
            parse_kubernetes_config("  \n").unwrap(),
            KubernetesConfigValues::default()
        );
        assert!(parse_kubernetes_config("kubernetes: [unterminated").is_err());
        assert!(parse_kubernetes_config("kubernetes:\n  enabled: maybe\n").is_err());
    }

    #[test]
    fn reads_configs_from_an_injected_base_and_falls_back_on_errors() {
        let temp = tempfile::tempdir().expect("temp dir should be created");
        let base = temp.path();

        write_config(
            base,
            "dev",
            "kubernetes:\n  enabled: true\n  version: v1.35.0+k3s1\n  port: 6443\n",
        );
        let (values, error) = read_kubernetes_config(base, "dev");
        assert_eq!(values.enabled, Some(true));
        assert_eq!(values.version.as_deref(), Some("v1.35.0+k3s1"));
        assert_eq!(values.port, Some(6443));
        assert_eq!(error, None);

        let (values, error) = read_kubernetes_config(base, "missing");
        assert_eq!(values, KubernetesConfigValues::default());
        let error = error.expect("missing config should be reported");
        assert!(error.contains("missing"));
        assert!(error.contains("colima.yaml"));

        write_config(base, "broken", "kubernetes: [");
        let (values, error) = read_kubernetes_config(base, "broken");
        assert_eq!(values, KubernetesConfigValues::default());
        assert!(error
            .expect("malformed config should be reported")
            .contains("parse"));
    }

    #[test]
    fn kubeconfig_path_uses_first_non_empty_kubeconfig_entry_or_default() {
        let home = Path::new("/home/tester");

        assert_eq!(
            resolve_kubeconfig_path(Some(OsStr::new("/first/config:/second/config")), Some(home)),
            Some(PathBuf::from("/first/config"))
        );
        assert_eq!(
            resolve_kubeconfig_path(Some(OsStr::new(":/second/config:")), Some(home)),
            Some(PathBuf::from("/second/config"))
        );
        assert_eq!(
            resolve_kubeconfig_path(None, Some(home)),
            Some(PathBuf::from("/home/tester/.kube/config"))
        );
        assert_eq!(
            resolve_kubeconfig_path(Some(OsStr::new("")), Some(home)),
            Some(PathBuf::from("/home/tester/.kube/config"))
        );
        assert_eq!(
            resolve_kubeconfig_path(Some(OsStr::new(":::")), Some(home)),
            Some(PathBuf::from("/home/tester/.kube/config"))
        );
        assert_eq!(resolve_kubeconfig_path(None, None), None);
    }

    #[test]
    fn kubectl_availability_checks_path_without_running_the_binary() {
        let temp = tempfile::tempdir().expect("temp dir should be created");
        let directory = temp.path();

        assert!(!kubectl_available(None));
        assert!(!kubectl_available(Some(OsStr::new(""))));
        assert!(!kubectl_available(Some(OsStr::new("/definitely/missing"))));

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;

            let kubectl = directory.join("kubectl");
            std::fs::write(&kubectl, "#!/bin/sh\nexit 1\n").unwrap();
            std::fs::set_permissions(&kubectl, std::fs::Permissions::from_mode(0o755)).unwrap();

            let path_env = format!("/definitely/missing:{}", directory.display());
            assert!(kubectl_available(Some(OsStr::new(&path_env))));

            std::fs::set_permissions(&kubectl, std::fs::Permissions::from_mode(0o644)).unwrap();
            assert!(!kubectl_available(Some(directory.as_os_str())));
        }
    }

    #[test]
    fn enriches_profile_kubernetes_flags_from_config_contents() {
        let mut profiles = vec![
            profile("default"),
            profile("dev"),
            profile("off"),
            profile("broken"),
            profile("missing"),
        ];
        profiles[4].kubernetes = Some(true);

        enrich_kubernetes_enabled(&mut profiles, |name| match name {
            "default" => Some("kubernetes:\n  enabled: true\n".to_string()),
            "dev" => Some("cpu: 4\nkubernetes:\n  enabled: true\n".to_string()),
            "off" => Some("kubernetes:\n  enabled: false\n".to_string()),
            "broken" => Some("kubernetes: [".to_string()),
            _ => None,
        });

        assert_eq!(profiles[0].kubernetes, Some(true));
        assert_eq!(profiles[1].kubernetes, Some(true));
        assert_eq!(profiles[2].kubernetes, Some(false));
        assert_eq!(profiles[3].kubernetes, None);
        assert_eq!(profiles[4].kubernetes, None);
    }

    #[test]
    fn kubernetes_info_is_built_from_injected_roots() {
        let temp = tempfile::tempdir().expect("temp dir should be created");
        let base = temp.path().join("colima");
        write_config(
            &base,
            "dev",
            "kubernetes:\n  enabled: true\n  version: v1.35.0+k3s1\n  port: 6443\n",
        );

        let home = temp.path().join("home");
        let kubeconfig = home.join(".kube").join("config");
        std::fs::create_dir_all(kubeconfig.parent().unwrap()).unwrap();
        std::fs::write(&kubeconfig, "apiVersion: v1\n").unwrap();

        let bin = temp.path().join("bin");
        std::fs::create_dir_all(&bin).unwrap();
        let kubectl = bin.join("kubectl");
        std::fs::write(&kubectl, "").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&kubectl, std::fs::Permissions::from_mode(0o755)).unwrap();
        }

        let info =
            kubernetes_info_from_roots("dev", &base, Some(&home), None, Some(bin.as_os_str()));

        assert_eq!(info.profile, "dev");
        assert_eq!(info.enabled, Some(true));
        assert_eq!(info.version.as_deref(), Some("v1.35.0+k3s1"));
        assert_eq!(info.port, Some(6443));
        assert_eq!(info.context_name, "colima-dev");
        assert_eq!(info.kubeconfig_path, kubeconfig.to_string_lossy());
        assert!(info.kubeconfig_exists);
        assert!(info.kubectl_available);
        assert_eq!(
            info.config_path,
            config_path_for(&base, "dev").to_string_lossy()
        );
        assert_eq!(info.config_error, None);

        let missing = kubernetes_info_from_roots(
            "missing",
            &base,
            Some(&home),
            Some(OsStr::new("/custom/kubeconfig")),
            None,
        );
        assert_eq!(missing.enabled, None);
        assert_eq!(missing.version, None);
        assert_eq!(missing.port, None);
        assert_eq!(missing.context_name, "colima-missing");
        assert_eq!(missing.kubeconfig_path, "/custom/kubeconfig");
        assert!(!missing.kubeconfig_exists);
        assert!(!missing.kubectl_available);
        assert!(missing
            .config_error
            .expect("missing config should be reported")
            .contains("colima.yaml"));
    }

    #[test]
    fn kubernetes_info_serializes_snake_case_fields() {
        let info = KubernetesInfo {
            profile: "default".to_string(),
            enabled: Some(false),
            version: Some("v1.35.0+k3s1".to_string()),
            port: None,
            context_name: "colima".to_string(),
            kubeconfig_path: "/Users/me/.kube/config".to_string(),
            kubeconfig_exists: false,
            kubectl_available: true,
            config_path: "/Users/me/.colima/default/colima.yaml".to_string(),
            config_error: None,
        };

        assert_eq!(
            serde_json::to_value(info).unwrap(),
            serde_json::json!({
                "profile": "default",
                "enabled": false,
                "version": "v1.35.0+k3s1",
                "port": null,
                "context_name": "colima",
                "kubeconfig_path": "/Users/me/.kube/config",
                "kubeconfig_exists": false,
                "kubectl_available": true,
                "config_path": "/Users/me/.colima/default/colima.yaml",
                "config_error": null
            })
        );
    }
}
