import { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { useColima } from './hooks/useColima';
import { usePreferences, type ResetPreferencesOutcome } from './hooks/usePreferences';
import { AboutUpdates } from './components/AboutUpdates';
import { ActivityPanel } from './components/ActivityPanel';
import { HealthPanel } from './components/HealthPanel';
import { KubernetesFailureGuidance } from './components/KubernetesFailureGuidance';
import { KubernetesPanel } from './components/KubernetesPanel';
import { LifecycleActions } from './components/LifecycleActions';
import { LifecycleDialog, type LifecycleAction, type LifecycleChoice } from './components/LifecycleDialog';
import { PreferencesDialog } from './components/PreferencesDialog';
import { ProfileSwitcher } from './components/ProfileSwitcher';
import { StartOptionsFields } from './components/StartOptionsFields';
import {
  EMPTY_START_OPTIONS,
  ONBOARDING_STORAGE_KEY,
  classifyKubernetesFailure,
  errorMessage,
  formatDiagnostics,
  formatStartCommandPreview,
  isColimaMissingError,
  isKubernetesPreference,
  normalizeContainerRuntime,
  parseGibLabel,
  parseStartArgs,
  startOptionsFromProfile,
  validateProfileName,
  type ColimaProfile,
  type ColimaStartArgs,
  type KubernetesPreference,
  type StartOptionField,
  type StartOptions,
} from './lib/colima';
import './App.css';

const START_OPTIONS_PREFIX = 'colima-manager:start-options:';

function onboardingDismissed(): boolean {
  try {
    return localStorage.getItem(ONBOARDING_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

function readStoredStartOptions(profile: string, kubernetesDefault: KubernetesPreference): StartOptions | null {
  try {
    const raw = localStorage.getItem(`${START_OPTIONS_PREFIX}${profile}`);
    if (!raw) return null;

    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return null;

    const source = parsed as Record<string, unknown>;
    const options = { ...EMPTY_START_OPTIONS };
    for (const key of Object.keys(options) as (keyof StartOptions)[]) {
      if (key === 'kubernetes') continue;
      const value = source[key];
      if (typeof value === 'string') options[key] = value;
    }
    // Older stored options have no Kubernetes preference. Follow the profile's
    // saved setting instead of treating the missing field as "inherit".
    options.kubernetes = isKubernetesPreference(source.kubernetes) ? source.kubernetes : kubernetesDefault;
    options.profile = '';
    return options;
  } catch {
    return null;
  }
}

function writeStoredStartOptions(profile: string, options: StartOptions) {
  try {
    localStorage.setItem(`${START_OPTIONS_PREFIX}${profile}`, JSON.stringify({ ...options, profile: '' }));
  } catch {
    // Remembering options is best-effort when storage is unavailable.
  }
}

function buildStartArgs(options: StartOptions, profile: string): ColimaStartArgs {
  const parsed = parseStartArgs({ ...options, profile: '' });
  return { ...(parsed ?? {}), profile };
}

function previewStartCommand(options: StartOptions, profile: string): string {
  try {
    return formatStartCommandPreview(buildStartArgs(options, profile.trim() || '<profile>'));
  } catch {
    return 'Fix invalid start options to preview the command.';
  }
}

function diskShrinkError(args: ColimaStartArgs, profile: ColimaProfile | null): string | null {
  if (args.disk === undefined || !profile?.disk) return null;
  const current = parseGibLabel(profile.disk);
  if (current !== null && args.disk < current) {
    return `Disk can only grow. The current disk size is ${profile.disk}.`;
  }
  return null;
}

function App() {
  const {
    preferences,
    loading: preferencesLoading,
    loadError: preferencesError,
    saving: preferencesSaving,
    errors: preferencesErrors,
    reload: reloadPreferences,
    updatePreferences,
    resetPreferences,
    setLaunchAtLogin,
  } = usePreferences();

  const {
    statusState,
    profiles,
    selectedProfile,
    refreshing,
    operation,
    operationStartedAt,
    cancelling,
    actionError,
    lastChecked,
    operationLog,
    diagnostics,
    diagnosticsError,
    diagnosticsLoading,
    refreshStatus,
    recheck,
    selectProfile,
    runAction,
    cancelOperation,
    dismissActionError,
    reportActionError,
    openInstallGuide,
    openUpdateGuide,
  } = useColima({
    autoRefresh: preferences.auto_refresh,
    refreshIntervalSeconds: preferences.refresh_interval_seconds,
  });

  const [startOptions, setStartOptions] = useState<StartOptions>(EMPTY_START_OPTIONS);
  const [newProfileOptions, setNewProfileOptions] = useState<StartOptions>(EMPTY_START_OPTIONS);
  const [newProfileOpen, setNewProfileOpen] = useState(false);
  const [preferencesOpen, setPreferencesOpen] = useState(false);
  const [showWelcome, setShowWelcome] = useState(() => !onboardingDismissed());
  const [dialogAction, setDialogAction] = useState<LifecycleAction | null>(null);
  const loadedOptionsFor = useRef<string | null>(null);

  const profileInfo = profiles.find((profile) => profile.name === selectedProfile) ?? null;
  const busy = operation !== null;
  const starting = operation === 'start';
  const stopping = operation === 'stop';

  useEffect(() => {
    if (!profileInfo || loadedOptionsFor.current === selectedProfile) return;
    loadedOptionsFor.current = selectedProfile;

    const profileDefaults = startOptionsFromProfile(profileInfo);
    const initial = readStoredStartOptions(selectedProfile, profileDefaults.kubernetes) ?? profileDefaults;
    setStartOptions({
      ...initial,
      arch: profileInfo.arch ?? initial.arch,
      containerRuntime: normalizeContainerRuntime(profileInfo.container_runtime) ?? initial.containerRuntime,
      profile: '',
    });
  }, [profileInfo, selectedProfile]);

  const updateStartOption = (field: StartOptionField, value: string) => {
    setStartOptions((current) => {
      const next = { ...current, [field]: value };
      writeStoredStartOptions(selectedProfile, next);
      return next;
    });
  };

  const updateKubernetesPreference = (preference: KubernetesPreference) => {
    setStartOptions((current) => {
      const next = { ...current, kubernetes: preference };
      writeStoredStartOptions(selectedProfile, next);
      return next;
    });
  };

  const applyStartPreset = (cpu: string, memory: string) => {
    setStartOptions((current) => {
      const next = { ...current, cpu, memory };
      writeStoredStartOptions(selectedProfile, next);
      return next;
    });
  };

  const updateNewProfileOption = (field: StartOptionField, value: string) => {
    setNewProfileOptions((current) => ({ ...current, [field]: value }));
  };

  const applyNewProfilePreset = (cpu: string, memory: string) => {
    setNewProfileOptions((current) => ({ ...current, cpu, memory }));
  };

  const closeNewProfile = () => {
    setNewProfileOpen(false);
    setNewProfileOptions(EMPTY_START_OPTIONS);
  };

  const handleStart = () => {
    try {
      const args = buildStartArgs(startOptions, selectedProfile);
      const shrinkError = diskShrinkError(args, profileInfo);
      if (shrinkError) {
        reportActionError(shrinkError);
        return;
      }
      void runAction('start', args);
    } catch (error) {
      reportActionError(errorMessage(error));
    }
  };

  const openLifecycleDialog = (action: LifecycleAction) => {
    if (busy) return;
    setDialogAction(action);
  };

  const handleStop = () => {
    if (busy) return;
    if (preferences.confirm_before_stop) openLifecycleDialog('stop');
    else void runAction('stop', { profile: selectedProfile, force: false });
  };

  const closeLifecycleDialog = () => setDialogAction(null);

  const confirmLifecycleAction = async ({ force, confirmName }: LifecycleChoice): Promise<boolean> => {
    switch (dialogAction) {
      case 'stop':
        return await runAction('stop', { profile: selectedProfile, force });
      case 'restart':
        return await runAction('restart', { profile: selectedProfile });
      case 'update':
        return await runAction('update', { profile: selectedProfile });
      case 'prune':
        return await runAction('prune', { profile: selectedProfile });
      case 'delete':
        return await runAction('delete', { profile: selectedProfile, confirm_name: confirmName });
      default:
        return false;
    }
  };

  const handleCreateProfile = async () => {
    const name = newProfileOptions.profile.trim();
    const nameError = validateProfileName(name);
    if (nameError) {
      reportActionError(nameError);
      return;
    }
    if (profiles.some((profile) => profile.name === name)) {
      reportActionError(`A profile named "${name}" already exists.`);
      return;
    }

    try {
      const args = parseStartArgs(newProfileOptions);
      if (!args?.profile) {
        reportActionError('Enter a valid profile name and start options.');
        return;
      }

      const started = await runAction('start', args);
      if (started) {
        writeStoredStartOptions(name, { ...newProfileOptions, profile: '' });
        setNewProfileOptions(EMPTY_START_OPTIONS);
        setNewProfileOpen(false);
        await selectProfile(name);
      }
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

  const copyDiagnostics = async () => {
    try {
      await navigator.clipboard.writeText(formatDiagnostics(diagnostics, operationLog));
    } catch (error) {
      reportActionError(`Could not copy diagnostics: ${errorMessage(error)}`);
    }
  };

  const openKubernetesGuide = async () => {
    try {
      await invoke('open_kubernetes_guide');
    } catch (error) {
      reportActionError(`Could not open the Kubernetes guide: ${errorMessage(error)}`);
    }
  };

  const openK3sRequirements = async () => {
    try {
      await invoke('open_k3s_requirements');
    } catch (error) {
      reportActionError(`Could not open the k3s requirements guide: ${errorMessage(error)}`);
    }
  };

  const openRepository = async () => {
    try {
      await invoke('open_repository');
    } catch (error) {
      reportActionError(`Could not open the repository: ${errorMessage(error)}`);
    }
  };

  const closePreferences = () => setPreferencesOpen(false);

  const handleResetPreferences = async (): Promise<ResetPreferencesOutcome> => {
    const outcome = await resetPreferences();
    if (!outcome.resetApplied) return outcome;
    // "Default profile" is the shared selected-profile state, not a persisted
    // preference field. Resetting returns to the profile named default (or the
    // first profile) through the same path as the profile switcher.
    const nextProfile = profiles.find((profile) => profile.name === 'default') ?? profiles[0];
    if (!busy && nextProfile && nextProfile.name !== selectedProfile) {
      const selection = await selectProfile(nextProfile.name);
      if (!selection.ok && selection.error) {
        return { ...outcome, profileError: selection.error };
      }
    }
    return outcome;
  };

  const appHeader = (
    <header className="header">
      <h1 className="app-title">Colima Manager</h1>
      <p className="app-subtitle">Container runtime management for macOS</p>
      <button
        type="button"
        className="btn btn-preferences"
        onClick={() => setPreferencesOpen(true)}
        aria-haspopup="dialog"
      >
        Preferences
      </button>
    </header>
  );

  const preferencesDialog = preferencesOpen ? (
    <PreferencesDialog
      preferences={preferences}
      loading={preferencesLoading}
      loadError={preferencesError}
      saving={preferencesSaving}
      errors={preferencesErrors}
      profiles={profiles}
      selectedProfile={selectedProfile}
      profileBusy={busy}
      onRetryLoad={() => void reloadPreferences()}
      onUpdate={updatePreferences}
      onReset={handleResetPreferences}
      onSetLaunchAtLogin={setLaunchAtLogin}
      onSelectProfile={selectProfile}
      onClose={closePreferences}
    />
  ) : null;

  if (statusState.kind === 'loading') {
    return (
      <main className="app">
        <div className="dashboard">
          {appHeader}
          <div className="loading-container" role="status" aria-live="polite">
            <div className="spinner" aria-hidden="true"></div>
            <p className="loading-text">Checking Colima status...</p>
          </div>
        </div>
        {preferencesDialog}
      </main>
    );
  }

  const status = statusState.kind === 'ready' ? statusState.status : null;
  const unavailable = statusState.kind === 'unavailable';
  const missingColima = unavailable && isColimaMissingError(statusState.message);
  const invalidColimaPath = missingColima && statusState.message.includes('COLIMA_PATH is set');
  const stale = statusState.kind === 'ready' && statusState.stale;
  const statusLabel = unavailable ? 'Unavailable' : status?.active ? 'Running' : 'Stopped';
  const statusDotClass = unavailable ? 'unavailable' : status?.active ? 'active' : 'inactive';
  const noProfiles = statusState.kind === 'ready' && profiles.length === 0;
  const kubernetesEnabled = status?.kubernetes === true || profileInfo?.kubernetes === true;
  // Classify only the current error: it already embeds the failed command's
  // captured stdout/stderr, so stale operation-log lines cannot retrigger it.
  const kubernetesFailureKind = actionError ? classifyKubernetesFailure(actionError) : null;

  return (
    <main className="app">
      <div className="dashboard">
        {appHeader}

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

        {kubernetesFailureKind && (
          <KubernetesFailureGuidance
            kind={kubernetesFailureKind}
            onOpenKubernetesGuide={() => void openKubernetesGuide()}
            onOpenK3sRequirements={() => void openK3sRequirements()}
          />
        )}

        {missingColima ? (
          <section className="setup-card" aria-labelledby="setup-heading">
            <h2 id="setup-heading">{invalidColimaPath ? 'COLIMA_PATH could not be used' : 'Set up Colima'}</h2>
            <p>
              {invalidColimaPath
                ? 'COLIMA_PATH is set but does not point to a Colima executable. Correct the path, then re-check.'
                : 'Colima Manager could not find the Colima CLI. Install Colima, then re-check.'}
            </p>
            <p className="error-detail">{statusState.message}</p>
            {!invalidColimaPath && (
              <pre className="setup-command" aria-label="Install command">
                brew install colima
              </pre>
            )}
            <div className="setup-actions">
              <button className="btn btn-start" type="button" onClick={() => void recheck()} disabled={refreshing}>
                Retry
              </button>
              <button className="btn-link install-link" type="button" onClick={() => void openInstallGuide()}>
                Installation guide
              </button>
              <button className="btn-link install-link" type="button" onClick={() => void openUpdateGuide()}>
                Update guide
              </button>
            </div>
          </section>
        ) : (
          <>
            {(!unavailable || profiles.length > 0) && (
              <>
                <ProfileSwitcher
                  profiles={profiles}
                  selectedProfile={selectedProfile}
                  disabled={busy}
                  newProfileOpen={newProfileOpen}
                  onSelect={(profile) => void selectProfile(profile)}
                  onNewProfile={() => {
                    if (newProfileOpen) closeNewProfile();
                    else setNewProfileOpen(true);
                  }}
                />

                {newProfileOpen && (
                  <section className="new-profile-card" aria-labelledby="new-profile-heading">
                    <h2 id="new-profile-heading">New profile</h2>
                    <p className="new-profile-hint">Choose a name and initial settings, then start the new profile.</p>
                    <StartOptionsFields
                      idPrefix="new-profile"
                      options={newProfileOptions}
                      onChange={updateNewProfileOption}
                      onPreset={applyNewProfilePreset}
                      disabled={busy}
                      showProfileName
                      currentProfile={null}
                      commandPreview={previewStartCommand(
                        newProfileOptions,
                        newProfileOptions.profile.trim() || '<profile>',
                      )}
                    />
                    <div className="new-profile-actions">
                      <button
                        className="btn btn-start"
                        type="button"
                        onClick={() => void handleCreateProfile()}
                        disabled={busy}
                      >
                        Create and start
                      </button>
                      <button className="btn btn-outline" type="button" onClick={closeNewProfile} disabled={busy}>
                        Cancel
                      </button>
                    </div>
                  </section>
                )}
              </>
            )}

            {!unavailable && noProfiles && (
              <div className="status-card">
                <div className="card-body card-body-empty">
                  <p className="empty-text">
                    No Colima profiles were found. Use <strong>New profile</strong> to create your first one.
                  </p>
                </div>
              </div>
            )}

            {(!noProfiles || unavailable) && (
              <div className="status-card">
                <div className="card-header">
                  <div className="status-indicator" role="status" aria-live="polite" aria-atomic="true">
                    <span className={`status-dot ${statusDotClass}`} aria-hidden="true"></span>
                    <span className="status-text">{statusLabel}</span>
                    {stale && <span className="stale-label">Stale</span>}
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
                        onClick={handleStop}
                        disabled={busy}
                        aria-busy={stopping}
                        aria-haspopup={preferences.confirm_before_stop ? 'dialog' : undefined}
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

                {statusState.kind === 'ready' && statusState.stale && (
                  <p className="stale-detail">
                    Could not refresh: {statusState.error ?? 'Unknown error'}. Showing the last known state.
                  </p>
                )}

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
                      <StartOptionsFields
                        idPrefix="start"
                        options={startOptions}
                        onChange={updateStartOption}
                        onPreset={applyStartPreset}
                        disabled={busy}
                        showProfileName={false}
                        currentProfile={profileInfo}
                        commandPreview={previewStartCommand(startOptions, selectedProfile)}
                      />
                      <p className="options-hint">
                        Leave a field blank to use Colima&apos;s configured value. Options apply to the next Start.
                      </p>
                    </details>
                  </div>
                )}

                {unavailable && (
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
            )}

            {profiles.length > 0 && profileInfo && (
              <KubernetesPanel
                key={profileInfo.name}
                profile={profileInfo}
                status={status}
                busy={busy}
                preference={startOptions.kubernetes}
                onPreferenceChange={updateKubernetesPreference}
                onReportError={reportActionError}
                onOpenKubernetesGuide={() => void openKubernetesGuide()}
                onOpenK3sRequirements={() => void openK3sRequirements()}
              />
            )}

            {profiles.length > 0 && (
              <LifecycleActions
                profile={selectedProfile}
                running={status?.active === true}
                statusKnown={status !== null}
                busy={busy}
                onAction={openLifecycleDialog}
              />
            )}
          </>
        )}

        <ActivityPanel
          operation={operation}
          operationStartedAt={operationStartedAt}
          operationLog={operationLog}
          cancelling={cancelling}
          onCancel={() => void cancelOperation()}
          onCopy={() => void copyOperationLog()}
        />

        <HealthPanel
          diagnostics={diagnostics}
          error={diagnosticsError}
          loading={diagnosticsLoading}
          onRecheck={() => void recheck()}
          onCopy={() => void copyDiagnostics()}
          onInstall={() => void openInstallGuide()}
          onUpdate={() => void openUpdateGuide()}
        />

        <AboutUpdates
          diagnostics={diagnostics}
          diagnosticsLoading={diagnosticsLoading}
          busy={busy}
          onOpenRepository={() => void openRepository()}
        />

        <footer className="footer">
          {lastChecked && (
            <span className="last-checked">
              Last checked <time dateTime={lastChecked.toISOString()}>{lastChecked.toLocaleTimeString()}</time>
            </span>
          )}
          {refreshing && (
            <span className="updating-indicator" aria-live="polite">
              Updating...
            </span>
          )}
        </footer>
      </div>

      {dialogAction && (
        <LifecycleDialog
          key={`${dialogAction}:${selectedProfile}`}
          action={dialogAction}
          profile={selectedProfile}
          running={status?.active === true}
          kubernetesEnabled={kubernetesEnabled}
          busy={busy}
          cancelling={cancelling}
          onCancel={() => void cancelOperation()}
          onClose={closeLifecycleDialog}
          onConfirm={confirmLifecycleAction}
        />
      )}
      {preferencesDialog}
    </main>
  );
}

export default App;
