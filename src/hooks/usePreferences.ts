import { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import {
  DEFAULT_PREFERENCES,
  errorMessage,
  preferencesWithDefaults,
  type Preferences,
  type PreferencesPatch,
  type ResetPreferencesResult,
} from '../lib/colima';

export type PreferencesControl =
  | 'launch_at_login'
  | 'open_window_at_launch'
  | 'auto_refresh'
  | 'refresh_interval_seconds'
  | 'notifications_enabled'
  | 'confirm_before_stop'
  | 'reset';

export type PreferencesSaving = Partial<Record<PreferencesControl, boolean>>;
export type PreferencesErrors = Partial<Record<PreferencesControl, string>>;

export interface ResetPreferencesOutcome {
  /** True when the persisted reset succeeded, even if a warning remains. */
  resetApplied: boolean;
  /** Set when the reset persisted but launch-at-login cleanup needs attention. */
  warning: string | null;
  /** Set by the app reset handler when returning to the default profile fails. */
  profileError: string | null;
}

export interface PreferencesState {
  preferences: Preferences;
  loading: boolean;
  loadError: string | null;
  saving: PreferencesSaving;
  errors: PreferencesErrors;
  reload: () => Promise<void>;
  updatePreferences: (_patch: PreferencesPatch, _control: PreferencesControl) => Promise<boolean>;
  resetPreferences: () => Promise<ResetPreferencesOutcome>;
  setLaunchAtLogin: (_enabled: boolean) => Promise<boolean>;
}

type Mutation = <Result>(_task: () => Promise<Result>) => Promise<Result>;

/**
 * Loads and mutates the persisted preferences through the backend. Until the
 * first successful load the safe defaults drive all behavior, so the app never
 * loses confirmation dialogs or auto-refresh because preferences are slow.
 */
export function usePreferences(): PreferencesState {
  const [preferences, setPreferences] = useState<Preferences>({ ...DEFAULT_PREFERENCES });
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState<PreferencesSaving>({});
  const [errors, setErrors] = useState<PreferencesErrors>({});

  const loadRequest = useRef(0);
  // Mutations run one after another so a full Preferences response can never
  // overwrite a newer result with an older snapshot. The UI still tracks busy
  // and error state per control.
  const mutationQueue = useRef<Promise<void>>(Promise.resolve());

  const reload = useCallback(async () => {
    const request = ++loadRequest.current;
    setLoading(true);
    setLoadError(null);

    try {
      const next = await invoke<Preferences>('get_preferences');
      if (request !== loadRequest.current) return;
      setPreferences(preferencesWithDefaults(next));
      setErrors({});
    } catch (error) {
      if (request !== loadRequest.current) return;
      setLoadError(errorMessage(error));
    } finally {
      if (request === loadRequest.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload();
    return () => {
      loadRequest.current += 1;
    };
  }, [reload]);

  const enqueueMutation: Mutation = useCallback((task) => {
    const result = mutationQueue.current.then(task);
    mutationQueue.current = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }, []);

  const setControlSaving = useCallback((control: PreferencesControl, value: boolean) => {
    setSaving((current) => ({ ...current, [control]: value }));
  }, []);

  const clearControlError = useCallback((control: PreferencesControl) => {
    setErrors((current) => {
      if (current[control] === undefined) return current;
      const next = { ...current };
      delete next[control];
      return next;
    });
  }, []);

  const updatePreferences = useCallback(
    async (patch: PreferencesPatch, control: PreferencesControl): Promise<boolean> => {
      setControlSaving(control, true);
      clearControlError(control);

      try {
        const next = await enqueueMutation(() => invoke<Preferences>('update_preferences', { patch }));
        setPreferences(preferencesWithDefaults(next));
        return true;
      } catch (error) {
        setErrors((current) => ({ ...current, [control]: errorMessage(error) }));
        return false;
      } finally {
        setControlSaving(control, false);
      }
    },
    [clearControlError, enqueueMutation, setControlSaving],
  );

  const resetPreferences = useCallback(async (): Promise<ResetPreferencesOutcome> => {
    setControlSaving('reset', true);
    clearControlError('reset');

    try {
      const result = await enqueueMutation(() => invoke<ResetPreferencesResult>('reset_preferences'));
      setPreferences(preferencesWithDefaults(result.preferences));
      setErrors(result.warning ? { reset: result.warning } : {});
      return { resetApplied: true, warning: result.warning ?? null, profileError: null };
    } catch (error) {
      setErrors((current) => ({
        ...current,
        reset: `Could not reset preferences: ${errorMessage(error)}`,
      }));
      return { resetApplied: false, warning: null, profileError: null };
    } finally {
      setControlSaving('reset', false);
    }
  }, [clearControlError, enqueueMutation, setControlSaving]);

  const setLaunchAtLogin = useCallback(
    async (enabled: boolean): Promise<boolean> => {
      setControlSaving('launch_at_login', true);
      clearControlError('launch_at_login');

      try {
        const actual = await enqueueMutation(() => invoke<boolean>('set_launch_at_login', { enabled }));
        setPreferences((current) => ({
          ...current,
          launch_at_login: typeof actual === 'boolean' ? actual : current.launch_at_login,
        }));
        return true;
      } catch (error) {
        setErrors((current) => ({ ...current, launch_at_login: errorMessage(error) }));
        return false;
      } finally {
        setControlSaving('launch_at_login', false);
      }
    },
    [clearControlError, enqueueMutation, setControlSaving],
  );

  return {
    preferences,
    loading,
    loadError,
    saving,
    errors,
    reload,
    updatePreferences,
    resetPreferences,
    setLaunchAtLogin,
  };
}
