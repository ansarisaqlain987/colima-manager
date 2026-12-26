import { useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import type {
  PreferencesControl,
  PreferencesErrors,
  PreferencesSaving,
  ResetPreferencesOutcome,
} from '../hooks/usePreferences';
import type { SelectProfileResult } from '../hooks/useColima';
import {
  REFRESH_INTERVAL_OPTIONS,
  errorMessage,
  type ColimaProfile,
  type Preferences,
  type PreferencesPatch,
} from '../lib/colima';

interface PreferencesDialogProps {
  preferences: Preferences;
  loading: boolean;
  loadError: string | null;
  saving: PreferencesSaving;
  errors: PreferencesErrors;
  profiles: ColimaProfile[];
  selectedProfile: string;
  profileBusy: boolean;
  onRetryLoad: () => void;
  onUpdate: (_patch: PreferencesPatch, _control: PreferencesControl) => Promise<boolean>;
  onReset: () => Promise<ResetPreferencesOutcome>;
  onSetLaunchAtLogin: (_enabled: boolean) => Promise<boolean>;
  onSelectProfile: (_profile: string) => Promise<SelectProfileResult>;
  onClose: () => void;
}

interface TogglePreferenceProps {
  id: string;
  label: string;
  description: ReactNode;
  checked: boolean;
  busy: boolean;
  disabled?: boolean;
  error?: string;
  onChange: (_checked: boolean) => void;
}

function TogglePreference({ id, label, description, checked, busy, disabled, error, onChange }: TogglePreferenceProps) {
  const descriptionId = `${id}-description`;
  const errorId = `${id}-error`;

  return (
    <div className="preferences-row" aria-busy={busy || undefined}>
      <div className="preferences-row-copy">
        <label className="preferences-label" htmlFor={id}>
          {label}
        </label>
        <p className="preferences-description" id={descriptionId}>
          {description}
        </p>
      </div>
      <div className="preferences-row-control">
        <input
          id={id}
          className="toggle-switch"
          type="checkbox"
          role="switch"
          checked={checked}
          onChange={(event) => onChange(event.target.checked)}
          disabled={disabled || busy}
          aria-describedby={error ? `${descriptionId} ${errorId}` : descriptionId}
          aria-busy={busy || undefined}
        />
        {busy && (
          <span className="preferences-saving" role="status" aria-live="polite">
            Saving…
          </span>
        )}
      </div>
      {error && (
        <p className="preferences-field-error" id={errorId} role="alert">
          Could not update {label}: {error}
        </p>
      )}
    </div>
  );
}

export function PreferencesDialog({
  preferences,
  loading,
  loadError,
  saving,
  errors,
  profiles,
  selectedProfile,
  profileBusy,
  onRetryLoad,
  onUpdate,
  onReset,
  onSetLaunchAtLogin,
  onSelectProfile,
  onClose,
}: PreferencesDialogProps) {
  const idPrefix = useId();
  const headingId = `${idPrefix}-heading`;
  const descriptionId = `${idPrefix}-description`;
  const statusRefreshHeadingId = `${idPrefix}-status-refresh-heading`;
  const notificationsHeadingId = `${idPrefix}-notifications-heading`;
  const behaviorHeadingId = `${idPrefix}-behavior-heading`;
  const startupHeadingId = `${idPrefix}-startup-heading`;
  const settingsFileHeadingId = `${idPrefix}-settings-file-heading`;
  const autoRefreshId = `${idPrefix}-auto-refresh`;
  const intervalId = `${idPrefix}-refresh-interval`;
  const intervalDescriptionId = `${idPrefix}-refresh-interval-description`;
  const intervalErrorId = `${idPrefix}-refresh-interval-error`;
  const notificationsId = `${idPrefix}-notifications`;
  const confirmStopId = `${idPrefix}-confirm-before-stop`;
  const defaultProfileId = `${idPrefix}-default-profile`;
  const defaultProfileDescriptionId = `${idPrefix}-default-profile-description`;
  const defaultProfileErrorId = `${idPrefix}-default-profile-error`;
  const launchAtLoginId = `${idPrefix}-launch-at-login`;
  const openWindowId = `${idPrefix}-open-window-at-launch`;
  const settingsPathId = `${idPrefix}-settings-path`;

  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const resetStartRef = useRef<HTMLButtonElement>(null);
  const resetCancelRef = useRef<HTMLButtonElement>(null);
  const resetWasConfirming = useRef(false);
  const [resetConfirming, setResetConfirming] = useState(false);
  const [resetMessage, setResetMessage] = useState<string | null>(null);
  const [pathCopied, setPathCopied] = useState(false);
  const [copyError, setCopyError] = useState<string | null>(null);
  const [profileSaving, setProfileSaving] = useState(false);
  const [profileError, setProfileError] = useState<string | null>(null);

  const resetting = saving.reset === true;

  useEffect(() => {
    const previouslyFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeRef.current?.focus();
    return () => previouslyFocused?.focus();
  }, []);

  useEffect(() => {
    if (resetConfirming) {
      resetCancelRef.current?.focus();
    } else if (resetWasConfirming.current) {
      const resetButton = resetStartRef.current;
      if (resetButton && !resetButton.disabled) resetButton.focus();
      else closeRef.current?.focus();
    }
    resetWasConfirming.current = resetConfirming;
  }, [resetConfirming]);

  useEffect(() => {
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      if (resetConfirming) setResetConfirming(false);
      else onClose();
    };
    document.addEventListener('keydown', handleEscape);
    return () => document.removeEventListener('keydown', handleEscape);
  }, [onClose, resetConfirming]);

  const trapFocus = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Tab' || !dialogRef.current) return;

    const focusable = Array.from(
      dialogRef.current.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [href], [tabindex]:not([tabindex="-1"])',
      ),
    );

    if (focusable.length === 0) {
      event.preventDefault();
      dialogRef.current.focus();
      return;
    }

    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const active = document.activeElement;

    if (event.shiftKey) {
      if (active === first || active === dialogRef.current) {
        event.preventDefault();
        last.focus();
      }
    } else if (active === last) {
      event.preventDefault();
      first.focus();
    }
  };

  const handleCopyPath = async () => {
    if (!preferences.settings_path) return;
    try {
      await navigator.clipboard.writeText(preferences.settings_path);
      setPathCopied(true);
      setCopyError(null);
    } catch (error) {
      setPathCopied(false);
      setCopyError(errorMessage(error));
    }
  };

  const handleReset = async () => {
    setResetMessage(null);
    setProfileError(null);
    setProfileSaving(true);
    try {
      const outcome = await onReset();
      setResetConfirming(false);
      setProfileError(outcome.profileError);
      if (outcome.resetApplied && !outcome.warning && !outcome.profileError) {
        setResetMessage('Preferences reset to defaults. Launch at login was turned off.');
      }
    } finally {
      setProfileSaving(false);
    }
  };

  const handleSelectProfile = async (profile: string) => {
    if (profileSaving || resetting) return;
    setProfileSaving(true);
    setProfileError(null);
    try {
      const result = await onSelectProfile(profile);
      if (!result.ok && result.error) setProfileError(result.error);
    } catch (error) {
      setProfileError(errorMessage(error));
    } finally {
      setProfileSaving(false);
    }
  };

  const intervalOptions = REFRESH_INTERVAL_OPTIONS.includes(
    preferences.refresh_interval_seconds as (typeof REFRESH_INTERVAL_OPTIONS)[number],
  )
    ? [...REFRESH_INTERVAL_OPTIONS]
    : [...REFRESH_INTERVAL_OPTIONS, preferences.refresh_interval_seconds].sort((a, b) => a - b);

  const intervalBusy = saving.refresh_interval_seconds === true || saving.auto_refresh === true || resetting;
  const intervalError = errors.refresh_interval_seconds;
  const profileNames = profiles.map((profile) => profile.name);
  if (selectedProfile && !profileNames.includes(selectedProfile)) profileNames.unshift(selectedProfile);

  return (
    <div className="preferences-dialog-backdrop">
      <div
        ref={dialogRef}
        className="preferences-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={headingId}
        aria-describedby={descriptionId}
        tabIndex={-1}
        onKeyDown={trapFocus}
      >
        <div className="preferences-dialog-header">
          <div>
            <h2 id={headingId}>Preferences</h2>
            <p id={descriptionId} className="preferences-dialog-intro">
              Choose how Colima Manager refreshes, notifies, starts, and stops profiles.
            </p>
          </div>
          <button
            ref={closeRef}
            type="button"
            className="preferences-dialog-close"
            aria-label="Close preferences"
            onClick={onClose}
          >
            ×
          </button>
        </div>

        <div className="preferences-dialog-body">
          {loading && (
            <p className="preferences-loading" role="status" aria-live="polite">
              <span className="preferences-spinner" aria-hidden="true"></span>
              Loading preferences…
            </p>
          )}

          {!loading && loadError && (
            <div className="preferences-load-error">
              <p role="alert">Could not load preferences: {loadError}</p>
              <button className="btn btn-outline preferences-retry" type="button" onClick={onRetryLoad}>
                Retry
              </button>
            </div>
          )}

          {!loading && !loadError && (
            <>
              <section className="preferences-section" aria-labelledby={statusRefreshHeadingId}>
                <h3 className="preferences-section-heading" id={statusRefreshHeadingId}>
                  Status refresh
                </h3>
                <TogglePreference
                  id={autoRefreshId}
                  label="Auto-refresh"
                  description="Check Colima status on a timer while this window is visible."
                  checked={preferences.auto_refresh}
                  busy={saving.auto_refresh === true}
                  disabled={resetting}
                  error={errors.auto_refresh}
                  onChange={(checked) => void onUpdate({ auto_refresh: checked }, 'auto_refresh')}
                />

                <div className="preferences-row" aria-busy={intervalBusy || undefined}>
                  <div className="preferences-row-copy">
                    <label className="preferences-label" htmlFor={intervalId}>
                      Refresh interval
                    </label>
                    <p className="preferences-description" id={intervalDescriptionId}>
                      How often status is checked. Turn on auto-refresh to change the interval.
                    </p>
                  </div>
                  <div className="preferences-row-control">
                    <select
                      id={intervalId}
                      className="preferences-select"
                      value={preferences.refresh_interval_seconds}
                      onChange={(event) =>
                        void onUpdate(
                          { refresh_interval_seconds: Number(event.target.value) },
                          'refresh_interval_seconds',
                        )
                      }
                      disabled={
                        !preferences.auto_refresh ||
                        saving.refresh_interval_seconds === true ||
                        saving.auto_refresh === true ||
                        resetting
                      }
                      aria-describedby={
                        intervalError ? `${intervalDescriptionId} ${intervalErrorId}` : intervalDescriptionId
                      }
                      aria-busy={intervalBusy || undefined}
                    >
                      {intervalOptions.map((seconds) => (
                        <option key={seconds} value={seconds}>
                          {seconds} seconds
                        </option>
                      ))}
                    </select>
                    {saving.refresh_interval_seconds === true && (
                      <span className="preferences-saving" role="status" aria-live="polite">
                        Saving…
                      </span>
                    )}
                  </div>
                  {intervalError && (
                    <p className="preferences-field-error" id={intervalErrorId} role="alert">
                      Could not update Refresh interval: {intervalError}
                    </p>
                  )}
                </div>
              </section>

              <section className="preferences-section" aria-labelledby={notificationsHeadingId}>
                <h3 className="preferences-section-heading" id={notificationsHeadingId}>
                  Notifications
                </h3>
                <TogglePreference
                  id={notificationsId}
                  label="Background notifications"
                  description="Show a notification after an operation finishes while the window is hidden or minimized, whether it succeeds or fails."
                  checked={preferences.notifications_enabled}
                  busy={saving.notifications_enabled === true}
                  disabled={resetting}
                  error={errors.notifications_enabled}
                  onChange={(checked) => void onUpdate({ notifications_enabled: checked }, 'notifications_enabled')}
                />
                <p className="preferences-info">
                  Notification permission is managed in macOS System Settings → Notifications.
                </p>
              </section>

              <section className="preferences-section" aria-labelledby={behaviorHeadingId}>
                <h3 className="preferences-section-heading" id={behaviorHeadingId}>
                  Behavior
                </h3>
                <TogglePreference
                  id={confirmStopId}
                  label="Confirm before stopping"
                  description="When on, Stop opens a confirmation dialog with a force-stop option. When off, Stop performs a graceful stop directly."
                  checked={preferences.confirm_before_stop}
                  busy={saving.confirm_before_stop === true}
                  disabled={resetting}
                  error={errors.confirm_before_stop}
                  onChange={(checked) => void onUpdate({ confirm_before_stop: checked }, 'confirm_before_stop')}
                />

                <div className="preferences-row" aria-busy={profileSaving || undefined}>
                  <div className="preferences-row-copy">
                    <label className="preferences-label" htmlFor={defaultProfileId}>
                      Default profile
                    </label>
                    <p className="preferences-description" id={defaultProfileDescriptionId}>
                      The selected profile is remembered across launches and drives the window and menu-bar tray.
                    </p>
                  </div>
                  <div className="preferences-row-control">
                    <select
                      id={defaultProfileId}
                      className="preferences-select"
                      value={profiles.length === 0 ? '' : selectedProfile}
                      onChange={(event) => void handleSelectProfile(event.target.value)}
                      disabled={profileBusy || profileSaving || profiles.length === 0 || resetting}
                      aria-describedby={
                        profileError
                          ? `${defaultProfileDescriptionId} ${defaultProfileErrorId}`
                          : defaultProfileDescriptionId
                      }
                      aria-busy={profileSaving || undefined}
                    >
                      {profiles.length === 0 ? (
                        <option value="">No profiles available</option>
                      ) : (
                        profileNames.map((name) => (
                          <option key={name} value={name}>
                            {name}
                          </option>
                        ))
                      )}
                    </select>
                    {profileSaving && (
                      <span className="preferences-saving" role="status" aria-live="polite">
                        Saving…
                      </span>
                    )}
                  </div>
                  {profileError && (
                    <p className="preferences-field-error" id={defaultProfileErrorId} role="alert">
                      Could not update Default profile: {profileError}
                    </p>
                  )}
                </div>
              </section>

              <section className="preferences-section" aria-labelledby={startupHeadingId}>
                <h3 className="preferences-section-heading" id={startupHeadingId}>
                  Startup
                </h3>
                <TogglePreference
                  id={launchAtLoginId}
                  label="Launch at login"
                  description="Start Colima Manager automatically when you sign in to this Mac."
                  checked={preferences.launch_at_login}
                  busy={saving.launch_at_login === true}
                  disabled={resetting}
                  error={errors.launch_at_login}
                  onChange={(checked) => void onSetLaunchAtLogin(checked)}
                />
                <TogglePreference
                  id={openWindowId}
                  label="Open window at launch"
                  description="The first launch always opens this window. When off, later launches start in the menu bar instead."
                  checked={preferences.open_window_at_launch}
                  busy={saving.open_window_at_launch === true}
                  disabled={resetting}
                  error={errors.open_window_at_launch}
                  onChange={(checked) => void onUpdate({ open_window_at_launch: checked }, 'open_window_at_launch')}
                />
              </section>

              <section className="preferences-section" aria-labelledby={settingsFileHeadingId}>
                <h3 className="preferences-section-heading" id={settingsFileHeadingId}>
                  Settings file
                </h3>
                <p className="preferences-description">
                  Preferences are saved in this file on this Mac. Launch at login is managed by macOS.
                </p>
                <div className="preferences-path-row">
                  <code className="preferences-path" id={settingsPathId}>
                    {preferences.settings_path || 'Settings path unavailable'}
                  </code>
                  <button
                    type="button"
                    className="btn btn-outline preferences-copy"
                    onClick={() => void handleCopyPath()}
                    disabled={!preferences.settings_path}
                    aria-describedby={settingsPathId}
                  >
                    Copy settings path
                  </button>
                </div>
                {pathCopied && (
                  <p className="preferences-copy-status" role="status" aria-live="polite">
                    Settings path copied.
                  </p>
                )}
                {copyError && (
                  <p className="preferences-field-error" role="alert">
                    Could not copy the settings path: {copyError}
                  </p>
                )}

                <div className="preferences-reset">
                  {!resetConfirming ? (
                    <button
                      ref={resetStartRef}
                      type="button"
                      className="btn btn-outline preferences-reset-start"
                      onClick={() => {
                        setResetMessage(null);
                        setResetConfirming(true);
                      }}
                      disabled={resetting}
                    >
                      Reset to defaults
                    </button>
                  ) : (
                    <div className="preferences-reset-confirm" role="group" aria-label="Confirm reset preferences">
                      <p>
                        Reset all preferences to their defaults and turn off Launch at login? The selected profile
                        switches to <strong>default</strong> if it exists, otherwise the first profile.
                      </p>
                      <div className="preferences-reset-actions">
                        <button
                          ref={resetCancelRef}
                          type="button"
                          className="btn btn-outline"
                          onClick={() => setResetConfirming(false)}
                          disabled={resetting}
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          className="btn btn-danger"
                          onClick={() => void handleReset()}
                          disabled={resetting}
                          aria-busy={resetting || undefined}
                        >
                          {resetting ? 'Resetting…' : 'Reset preferences'}
                        </button>
                      </div>
                    </div>
                  )}
                  {resetMessage && (
                    <p className="preferences-reset-status" role="status" aria-live="polite">
                      {resetMessage}
                    </p>
                  )}
                </div>
                {errors.reset && (
                  <p className="preferences-field-error" role="alert">
                    {errors.reset}
                  </p>
                )}
              </section>

              <p className="preferences-note">
                Closing this window hides it. Use the menu-bar icon → <strong>Open App</strong> to bring it back.
              </p>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
