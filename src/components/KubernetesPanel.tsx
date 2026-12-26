import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import {
  errorMessage,
  normalizeContainerRuntime,
  runtimeSupportsKubernetes,
  type ColimaProfile,
  type ColimaStatus,
  type KubernetesInfo,
  type KubernetesPreference,
} from '../lib/colima';

interface KubernetesPanelProps {
  profile: ColimaProfile;
  status: ColimaStatus | null;
  busy: boolean;
  preference: KubernetesPreference;
  onPreferenceChange: (_preference: KubernetesPreference) => void;
  onReportError: (_message: string) => void;
  onOpenKubernetesGuide: () => void;
  onOpenK3sRequirements: () => void;
}

type StatusVariant = 'live' | 'off' | 'unknown';

function liveState(status: ColimaStatus | null): { label: string; variant: StatusVariant } {
  if (!status) return { label: 'Unknown', variant: 'unknown' };
  if (status.kubernetes === true) return { label: 'Running', variant: 'live' };
  if (status.kubernetes === false) return { label: 'Not running', variant: 'off' };
  if (!status.active) return { label: 'Not running', variant: 'off' };
  return { label: 'Unknown', variant: 'unknown' };
}

export function KubernetesPanel({
  profile,
  status,
  busy,
  preference,
  onPreferenceChange,
  onReportError,
  onOpenKubernetesGuide,
  onOpenK3sRequirements,
}: KubernetesPanelProps) {
  const headingId = useId();
  const toggleId = useId();
  const descriptionId = useId();
  const [info, setInfo] = useState<KubernetesInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const requestVersion = useRef(0);
  const toggleRef = useRef<HTMLInputElement>(null);

  const statusKnown = status !== null;
  const live = status?.kubernetes ?? null;
  const running = status?.active ?? profile.active;
  const runtime = normalizeContainerRuntime(status?.container_runtime ?? profile.container_runtime);
  const runtimeSupported = runtimeSupportsKubernetes(runtime);

  const loadInfo = useCallback(async () => {
    const request = requestVersion.current + 1;
    requestVersion.current = request;
    setLoading(true);
    setLoadError(null);

    try {
      const next = await invoke<KubernetesInfo>('get_kubernetes_info', { profile: profile.name });
      if (request !== requestVersion.current) return;
      setInfo(next);
    } catch (error) {
      if (request !== requestVersion.current) return;
      setInfo(null);
      setLoadError(errorMessage(error));
    } finally {
      if (request === requestVersion.current) setLoading(false);
    }
  }, [profile.name]);

  useEffect(() => {
    void loadInfo();
  }, [loadInfo, profile.kubernetes, live, running, runtime, statusKnown]);

  useEffect(
    () => () => {
      requestVersion.current += 1;
    },
    [],
  );

  // The profile list, live status, and config can change after a start or stop,
  // so reload the read-only Kubernetes info whenever any of those signals moves.
  const configEnabled = info ? (info.config_error ? null : info.enabled) : profile.kubernetes;
  const nextStartEnabled = preference === 'enable' ? true : preference === 'disable' ? false : configEnabled;

  useEffect(() => {
    if (toggleRef.current) toggleRef.current.indeterminate = nextStartEnabled === null;
  }, [nextStartEnabled]);

  const toggleDisabled = busy || running || !statusKnown || runtimeSupported === false;

  const liveDisplay = liveState(status);
  const nextDisplay: { label: string; variant: StatusVariant } =
    nextStartEnabled === true
      ? { label: 'Enabled for next start', variant: 'live' }
      : nextStartEnabled === false
        ? { label: 'Disabled for next start', variant: 'off' }
        : { label: 'Unknown', variant: 'unknown' };

  let mismatch: string | null = null;
  if (statusKnown && running) {
    if (live === true && nextStartEnabled === false) {
      mismatch =
        'Kubernetes is running now, but it is disabled for the next start. Stop this profile, enable it, then start it again.';
    } else if (live === false && nextStartEnabled === true) {
      mismatch =
        'Kubernetes is enabled for the next start but is not running in this VM. Stop and start the profile to apply it.';
    } else if (live === null && nextStartEnabled === true) {
      mismatch =
        'Kubernetes is enabled for the next start, but the live status did not report whether it is running now.';
    } else if (live === true && nextStartEnabled === null) {
      mismatch = 'Kubernetes is running now, but its saved next-start setting could not be read.';
    }
  }

  const preferenceDescription =
    preference === 'enable'
      ? 'The next Start will pass --kubernetes.'
      : preference === 'disable'
        ? 'The next Start will pass --kubernetes=false.'
        : configEnabled === null
          ? "Following the profile's saved Kubernetes setting (currently unknown)."
          : `Following the profile's saved Kubernetes setting (${configEnabled ? 'enabled' : 'disabled'}).`;

  const showDetails = nextStartEnabled === true || live === true;

  const handleToggle = (checked: boolean) => {
    if (toggleDisabled) return;
    onPreferenceChange(checked ? 'enable' : 'disable');
  };

  const resetToProfileSetting = () => {
    if (toggleDisabled) return;
    onPreferenceChange('inherit');
  };

  const copyValue = async (value: string, label: string) => {
    try {
      await navigator.clipboard.writeText(value);
    } catch (error) {
      onReportError(`Could not copy the Kubernetes ${label}: ${errorMessage(error)}`);
    }
  };

  return (
    <section className="kubernetes-panel" aria-labelledby={headingId} aria-busy={loading || undefined}>
      <div className="kubernetes-header">
        <h2 id={headingId}>Kubernetes</h2>
        <span className="kubernetes-profile">{profile.name}</span>
      </div>
      <p className="kubernetes-intro">
        Kubernetes runs k3s inside this profile&apos;s VM. Live status and the setting used by the next Start are shown
        separately.
      </p>

      <div className="kubernetes-status-grid" aria-live="polite">
        <div className="kubernetes-status-tile">
          <span className="kubernetes-status-label">Live</span>
          <strong className={`kubernetes-status-value is-${liveDisplay.variant}`}>{liveDisplay.label}</strong>
        </div>
        <div className="kubernetes-status-tile">
          <span className="kubernetes-status-label">Next start</span>
          <strong className={`kubernetes-status-value is-${nextDisplay.variant}`}>{nextDisplay.label}</strong>
        </div>
      </div>

      {mismatch && <p className="kubernetes-mismatch">{mismatch}</p>}

      {info?.config_error && (
        <p className="kubernetes-warning" role="note">
          Could not read this profile&apos;s Kubernetes config: {info.config_error}
        </p>
      )}

      <div className="kubernetes-toggle-row">
        <div className="kubernetes-toggle-copy">
          <label className="kubernetes-toggle-label" htmlFor={toggleId}>
            Kubernetes for next start
          </label>
          <p className="kubernetes-toggle-description" id={descriptionId}>
            {preferenceDescription}
          </p>
          {preference !== 'inherit' && (
            <button
              type="button"
              className="btn-link install-link kubernetes-reset"
              onClick={resetToProfileSetting}
              disabled={toggleDisabled}
            >
              Use profile setting
            </button>
          )}
        </div>
        <input
          ref={toggleRef}
          id={toggleId}
          className="toggle-switch kubernetes-switch"
          type="checkbox"
          checked={nextStartEnabled === true}
          disabled={toggleDisabled}
          onChange={(event) => handleToggle(event.target.checked)}
          aria-describedby={descriptionId}
        />
      </div>

      {running && (
        <p className="kubernetes-locked" role="note">
          Stop this profile to change Kubernetes for the next start.
        </p>
      )}
      {!running && busy && (
        <p className="kubernetes-locked" role="note">
          Wait for the current operation to finish before changing Kubernetes.
        </p>
      )}
      {!statusKnown && (
        <p className="kubernetes-locked" role="note">
          Colima status is unavailable. Re-check status before changing Kubernetes.
        </p>
      )}
      {runtimeSupported === false && (
        <p className="kubernetes-warning" role="note">
          Kubernetes cannot be enabled for this profile because its runtime is {runtime}. Only docker and containerd are
          supported.
        </p>
      )}
      {runtime === null && (
        <p className="kubernetes-note">
          Colima did not report this profile&apos;s container runtime, so Kubernetes support could not be confirmed.
          Check that the profile uses docker or containerd before enabling it.
        </p>
      )}

      <p className="kubernetes-note">
        Kubernetes needs extra CPU and memory: k3s requires at least about 2 CPU and 2 GiB, and Colima recommends 4 CPU
        and 8 GiB. It is only supported with the docker or containerd runtime.
      </p>

      {loading && !info && (
        <p className="kubernetes-loading" aria-live="polite">
          Loading Kubernetes details…
        </p>
      )}

      {loadError && (
        <div className="kubernetes-info-error">
          <p role="alert">Could not load Kubernetes details: {loadError}</p>
          <button type="button" className="btn btn-outline kubernetes-retry" onClick={() => void loadInfo()}>
            Retry
          </button>
        </div>
      )}

      {info && !info.kubectl_available && (
        <p className="kubernetes-warning" role="note">
          kubectl is not installed on this Mac. Install it with <code>brew install kubectl</code> to manage the cluster.
        </p>
      )}

      {showDetails && info && (
        <div className="kubernetes-details">
          <dl className="kubernetes-details-grid">
            <div className="kubernetes-detail">
              <dt>Context</dt>
              <dd>
                <code>{info.context_name}</code>
                <button
                  type="button"
                  className="btn-link install-link kubernetes-copy"
                  onClick={() => void copyValue(info.context_name, 'context name')}
                >
                  Copy context name
                </button>
              </dd>
            </div>
            <div className="kubernetes-detail">
              <dt>Kubeconfig</dt>
              <dd>
                <code>{info.kubeconfig_path}</code>
                <button
                  type="button"
                  className="btn-link install-link kubernetes-copy"
                  onClick={() => void copyValue(info.kubeconfig_path, 'kubeconfig path')}
                >
                  Copy kubeconfig path
                </button>
              </dd>
            </div>
            <div className="kubernetes-detail">
              <dt>Version</dt>
              <dd>{info.version ?? 'Colima default'}</dd>
            </div>
            <div className="kubernetes-detail">
              <dt>Port</dt>
              <dd>{info.port === null ? 'Automatic' : info.port}</dd>
            </div>
          </dl>
          {!info.kubeconfig_exists && (
            <p className="kubernetes-note">
              The kubeconfig file is not created yet. It will be created after Kubernetes starts.
            </p>
          )}
        </div>
      )}

      <div className="kubernetes-links">
        <button type="button" className="btn-link install-link" onClick={onOpenKubernetesGuide}>
          Colima Kubernetes guide
        </button>
        <button type="button" className="btn-link install-link" onClick={onOpenK3sRequirements}>
          k3s requirements
        </button>
      </div>
    </section>
  );
}
