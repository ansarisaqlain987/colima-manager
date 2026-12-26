import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { errorMessage, type MacosSettings } from '../lib/colima';

type SettingField = keyof MacosSettings;

const SETTING_FIELDS: SettingField[] = ['launch_at_login', 'open_window_at_launch'];

const SETTING_COMMANDS: Record<SettingField, string> = {
  launch_at_login: 'set_launch_at_login',
  open_window_at_launch: 'set_open_window_at_launch',
};

const SETTING_COPY: Record<SettingField, { label: string; description: string }> = {
  launch_at_login: {
    label: 'Launch at login',
    description: 'Start Colima Manager automatically when you sign in to this Mac.',
  },
  open_window_at_launch: {
    label: 'Open window at launch',
    description:
      'The first launch always opens this window. When this is off, later launches start in the menu bar instead.',
  },
};

const NO_SAVING: Record<SettingField, boolean> = {
  launch_at_login: false,
  open_window_at_launch: false,
};

export function MacosSettingsPanel() {
  const [settings, setSettings] = useState<MacosSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState<Record<SettingField, boolean>>(NO_SAVING);
  const [saveErrors, setSaveErrors] = useState<Partial<Record<SettingField, string>>>({});
  const loadRequest = useRef(0);
  const headingId = `${useId()}-heading`;

  const loadSettings = useCallback(async () => {
    const request = ++loadRequest.current;
    setLoading(true);
    setLoadError(null);

    try {
      const next = await invoke<MacosSettings>('get_macos_settings');
      if (request !== loadRequest.current) return;
      setSettings(next);
    } catch (error) {
      if (request !== loadRequest.current) return;
      setLoadError(errorMessage(error));
    } finally {
      if (request === loadRequest.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSettings();
    return () => {
      loadRequest.current += 1;
    };
  }, [loadSettings]);

  const updateSetting = async (field: SettingField, enabled: boolean) => {
    setSaving((current) => ({ ...current, [field]: true }));
    setSaveErrors((current) => ({ ...current, [field]: undefined }));

    try {
      const actual = await invoke<boolean>(SETTING_COMMANDS[field], { enabled });
      setSettings((current) => (current ? { ...current, [field]: actual } : current));
    } catch (error) {
      setSaveErrors((current) => ({ ...current, [field]: errorMessage(error) }));
    } finally {
      setSaving((current) => ({ ...current, [field]: false }));
    }
  };

  const handleToggle = (field: SettingField, enabled: boolean) => {
    if (!settings || saving[field]) return;
    void updateSetting(field, enabled);
  };

  return (
    <section className="macos-settings" aria-labelledby={headingId} aria-busy={loading}>
      <h2 id={headingId}>macOS settings</h2>
      <p className="macos-settings-intro">
        Choose how Colima Manager starts and how it lets you know about operations while it runs in the menu bar.
      </p>

      {loading && (
        <p className="macos-settings-loading" role="status" aria-live="polite">
          <span className="macos-settings-spinner" aria-hidden="true"></span>
          Loading macOS settings…
        </p>
      )}

      {!loading && loadError && (
        <div className="macos-settings-load-error">
          <p role="alert">Could not load macOS settings: {loadError}</p>
          <button className="btn btn-outline macos-settings-retry" type="button" onClick={() => void loadSettings()}>
            Retry
          </button>
        </div>
      )}

      {!loading && !loadError && settings && (
        <>
          <h3 className="macos-settings-subheading">Startup</h3>
          <div className="macos-settings-fields">
            {SETTING_FIELDS.map((field) => {
              const { label, description } = SETTING_COPY[field];
              const descriptionId = `${headingId}-${field}-description`;
              const inputId = `${headingId}-${field}`;
              const isSaving = saving[field];
              const saveError = saveErrors[field];

              return (
                <div key={field} className="macos-setting" aria-busy={isSaving || undefined}>
                  <div className="macos-setting-row">
                    <div className="macos-setting-copy">
                      <label className="macos-setting-label" htmlFor={inputId}>
                        {label}
                      </label>
                      <p className="macos-setting-description" id={descriptionId}>
                        {description}
                      </p>
                    </div>
                    <div className="macos-setting-control">
                      <input
                        id={inputId}
                        className="macos-switch"
                        type="checkbox"
                        role="switch"
                        checked={settings[field]}
                        onChange={(event) => handleToggle(field, event.target.checked)}
                        disabled={isSaving}
                        aria-describedby={descriptionId}
                        aria-busy={isSaving || undefined}
                      />
                      {isSaving && (
                        <span className="macos-setting-saving" role="status" aria-live="polite">
                          Saving…
                        </span>
                      )}
                    </div>
                  </div>
                  {saveError && (
                    <p className="macos-setting-error" role="alert">
                      Could not update {label}: {saveError}
                    </p>
                  )}
                </div>
              );
            })}
          </div>

          <div className="macos-settings-info">
            <h3 className="macos-settings-subheading">Background notifications</h3>
            <p>
              When the Colima Manager window is hidden or minimized, a notification appears after an operation finishes,
              whether it succeeds or fails. macOS notification permission is managed in System Settings.
            </p>
          </div>

          <div className="macos-settings-info">
            <h3 className="macos-settings-subheading">Tray and window</h3>
            <p>
              Closing this window hides it. Use the menu-bar icon → <strong>Open App</strong> to bring it back.
            </p>
          </div>
        </>
      )}
    </section>
  );
}
