import { useState, type ChangeEvent } from 'react';
import { useColima } from './hooks/useColima';
import {
  EMPTY_START_OPTIONS,
  ONBOARDING_STORAGE_KEY,
  errorMessage,
  parseStartArgs,
  type StartOptions,
} from './lib/colima';
import './App.css';

const ARCH_OPTIONS = [
  { value: '', label: 'Colima default' },
  { value: 'aarch64', label: 'aarch64' },
  { value: 'x86_64', label: 'x86_64' },
];

const RUNTIME_OPTIONS = [
  { value: '', label: 'Colima default' },
  { value: 'docker', label: 'docker' },
  { value: 'containerd', label: 'containerd' },
  { value: 'incus', label: 'incus' },
];

const MOUNT_OPTIONS = [
  { value: '', label: 'Colima default' },
  { value: 'sshfs', label: 'sshfs' },
  { value: '9p', label: '9p' },
  { value: 'virtiofs', label: 'virtiofs' },
];

function onboardingDismissed(): boolean {
  try {
    return localStorage.getItem(ONBOARDING_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

function App() {
  const {
    statusState,
    operation,
    actionError,
    lastChecked,
    operationLog,
    refreshStatus,
    runAction,
    dismissActionError,
    reportActionError,
    openInstallGuide,
  } = useColima();
  const [startOptions, setStartOptions] = useState<StartOptions>(EMPTY_START_OPTIONS);
  const [showWelcome, setShowWelcome] = useState(() => !onboardingDismissed());

  const busy = operation !== null;
  const starting = operation === 'start';
  const stopping = operation === 'stop';

  const updateStartOption = (key: keyof StartOptions) => (event: ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
    setStartOptions((current) => ({ ...current, [key]: event.target.value }));
  };

  const handleStart = () => {
    try {
      const args = parseStartArgs(startOptions);
      void runAction('start', args ?? undefined);
    } catch (error) {
      reportActionError(errorMessage(error));
    }
  };

  const dismissWelcome = () => {
    setShowWelcome(false);
    try {
      localStorage.setItem(ONBOARDING_STORAGE_KEY, '1');
    } catch {
      // The dismiss still applies to this session if storage is unavailable.
    }
  };

  const copyOperationLog = async () => {
    try {
      await navigator.clipboard.writeText(operationLog.join('\n'));
    } catch (error) {
      reportActionError(`Could not copy the activity log: ${errorMessage(error)}`);
    }
  };

  if (statusState.kind === 'loading') {
    return (
      <main className="app">
        <div className="loading-container" role="status" aria-live="polite">
          <div className="spinner" aria-hidden="true"></div>
          <p className="loading-text">Checking Colima status...</p>
        </div>
      </main>
    );
  }

  const status = statusState.kind === 'ready' ? statusState.status : null;
  const unavailable = statusState.kind === 'unavailable';
  const statusLabel = unavailable ? 'Unavailable' : status?.active ? 'Running' : 'Stopped';
  const statusDotClass = unavailable ? 'unavailable' : status?.active ? 'active' : 'inactive';

  return (
    <main className="app">
      <div className="dashboard">
        <header className="header">
          <h1 className="app-title">Colima Manager</h1>
          <p className="app-subtitle">Container runtime management for macOS</p>
        </header>

        {showWelcome && (
          <section className="welcome-card" aria-label="Welcome">
            <div className="welcome-heading">
              <h2>Welcome to Colima Manager</h2>
              <button className="btn-link welcome-dismiss" onClick={dismissWelcome} aria-label="Dismiss welcome">
                ×
              </button>
            </div>
            <p>
              Colima Manager lives in your menu bar. Closing this window hides it; choose <strong>Open App</strong> from
              the menu-bar menu to bring it back.
            </p>
            <p className="welcome-hint">
              Colima is required. The status card below shows whether it is available on this Mac.
            </p>
            <button className="btn-link install-link" onClick={() => void openInstallGuide()}>
              Colima installation guide
            </button>
          </section>
        )}

        {actionError && (
          <div className="error-banner" role="alert">
            <span className="error-icon" aria-hidden="true">
              ⚠
            </span>
            <span className="error-message">{actionError}</span>
            <button type="button" className="btn-error-dismiss" onClick={dismissActionError}>
              Dismiss
            </button>
          </div>
        )}

        <div className="status-card">
          <div className="card-header">
            <div className="status-indicator" role="status" aria-live="polite" aria-atomic="true">
              <span className={`status-dot ${statusDotClass}`} aria-hidden="true"></span>
              <span className="status-text">{statusLabel}</span>
            </div>
            <div className="action-buttons">
              {status && !status.active && (
                <button
                  className={`btn btn-start ${starting ? 'btn-loading' : ''}`}
                  onClick={handleStart}
                  disabled={busy}
                  aria-busy={starting}
                >
                  {starting ? (
                    <>
                      <span className="button-spinner" aria-hidden="true"></span>
                      Starting...
                    </>
                  ) : (
                    'Start'
                  )}
                </button>
              )}
              {status?.active && (
                <button
                  className={`btn btn-stop ${stopping ? 'btn-loading' : ''}`}
                  onClick={() => void runAction('stop')}
                  disabled={busy}
                  aria-busy={stopping}
                >
                  {stopping ? (
                    <>
                      <span className="button-spinner" aria-hidden="true"></span>
                      Stopping...
                    </>
                  ) : (
                    'Stop'
                  )}
                </button>
              )}
              <button
                className="btn btn-refresh"
                onClick={() => void refreshStatus()}
                disabled={busy}
                aria-label="Refresh status"
                title="Refresh status"
              >
                <span aria-hidden="true">↻</span>
              </button>
            </div>
          </div>

          {status?.active && (
            <div className="card-body">
              <div className="specs-grid">
                <div className="spec-item">
                  <div className="spec-icon" aria-hidden="true">
                    ⚙
                  </div>
                  <div className="spec-content">
                    <span className="spec-label">CPUs</span>
                    <span className="spec-value">{status.cpu ?? '—'}</span>
                  </div>
                </div>

                <div className="spec-item">
                  <div className="spec-icon" aria-hidden="true">
                    💾
                  </div>
                  <div className="spec-content">
                    <span className="spec-label">Memory</span>
                    <span className="spec-value">{status.memory ?? '—'}</span>
                  </div>
                </div>

                <div className="spec-item">
                  <div className="spec-icon" aria-hidden="true">
                    💿
                  </div>
                  <div className="spec-content">
                    <span className="spec-label">Disk</span>
                    <span className="spec-value">{status.disk ?? '—'}</span>
                  </div>
                </div>

                {status.container_runtime && (
                  <div className="spec-item">
                    <div className="spec-icon" aria-hidden="true">
                      🐳
                    </div>
                    <div className="spec-content">
                      <span className="spec-label">Runtime</span>
                      <span className="spec-value">{status.container_runtime}</span>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {status && !status.active && (
            <div className="card-body card-body-empty">
              <p className="empty-text">
                Colima is currently stopped. Click <strong>Start</strong> to get started.
              </p>

              <details className="start-options">
                <summary>Start options</summary>
                <div className="options-grid">
                  <label className="option-field">
                    <span>Profile</span>
                    <input
                      type="text"
                      value={startOptions.profile}
                      onChange={updateStartOption('profile')}
                      placeholder="default"
                      disabled={busy}
                    />
                  </label>
                  <label className="option-field">
                    <span>CPUs</span>
                    <input
                      type="number"
                      min={1}
                      max={64}
                      step={1}
                      value={startOptions.cpu}
                      onChange={updateStartOption('cpu')}
                      placeholder="Colima default"
                      disabled={busy}
                    />
                  </label>
                  <label className="option-field">
                    <span>Memory (GiB)</span>
                    <input
                      type="number"
                      min={0}
                      step={0.5}
                      value={startOptions.memory}
                      onChange={updateStartOption('memory')}
                      placeholder="Colima default"
                      disabled={busy}
                    />
                  </label>
                  <label className="option-field">
                    <span>Disk (GiB)</span>
                    <input
                      type="number"
                      min={1}
                      max={8192}
                      step={1}
                      value={startOptions.disk}
                      onChange={updateStartOption('disk')}
                      placeholder="Colima default"
                      disabled={busy}
                    />
                  </label>
                  <label className="option-field">
                    <span>Architecture</span>
                    <select value={startOptions.arch} onChange={updateStartOption('arch')} disabled={busy}>
                      {ARCH_OPTIONS.map((option) => (
                        <option key={option.value} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="option-field">
                    <span>Runtime</span>
                    <select
                      value={startOptions.containerRuntime}
                      onChange={updateStartOption('containerRuntime')}
                      disabled={busy}
                    >
                      {RUNTIME_OPTIONS.map((option) => (
                        <option key={option.value} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="option-field">
                    <span>Mount type</span>
                    <select value={startOptions.mountType} onChange={updateStartOption('mountType')} disabled={busy}>
                      {MOUNT_OPTIONS.map((option) => (
                        <option key={option.value} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                <p className="options-hint">
                  Leave a field at its default to use Colima&apos;s configured value. Options apply to the next Start.
                </p>
              </details>
            </div>
          )}

          {statusState.kind === 'unavailable' && (
            <div className="card-body card-body-empty">
              <p className="empty-text">Colima status is unavailable. Check Colima and try again.</p>
              <p className="error-detail">{statusState.message}</p>
              <button className="btn btn-outline" onClick={() => void refreshStatus()} disabled={busy}>
                Retry
              </button>
              <button className="btn-link install-link" onClick={() => void openInstallGuide()}>
                Colima installation guide
              </button>
            </div>
          )}
        </div>

        {operationLog.length > 0 && (
          <details className="activity-log">
            <summary>Activity log ({operationLog.length} lines)</summary>
            <pre className="activity-log-content" aria-label="Operation output" tabIndex={0}>
              {operationLog.join('\n')}
            </pre>
            <button type="button" className="activity-log-copy" onClick={() => void copyOperationLog()}>
              Copy log
            </button>
          </details>
        )}

        <footer className="footer">
          {lastChecked && (
            <span className="last-checked">
              Last checked <time dateTime={lastChecked.toISOString()}>{lastChecked.toLocaleTimeString()}</time>
            </span>
          )}
        </footer>
      </div>
    </main>
  );
}

export default App;
