import { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import {
  type ColimaDiagnostics,
  type ColimaProfile,
  type ColimaProfileList,
  type ColimaStatus,
  type Operation,
  type OperationArgsMap,
  type OperationOutputEvent,
  type StatusState,
  DEFAULT_REFRESH_INTERVAL_SECONDS,
  errorMessage,
  isColimaMissingError,
  refreshIntervalMilliseconds,
} from '../lib/colima';

export const STATUS_REFRESH_INTERVAL_MS = DEFAULT_REFRESH_INTERVAL_SECONDS * 1000;
const MAX_OPERATION_LOG_LINES = 400;
const OPERATION_COMMANDS: Record<Operation, string> = {
  start: 'colima_start',
  stop: 'colima_stop',
  restart: 'colima_restart',
  update: 'colima_update',
  prune: 'colima_prune',
  delete: 'colima_delete',
};

type RunAction = <Action extends Operation>(_action: Action, _args?: OperationArgsMap[Action]) => Promise<boolean>;

interface UseColimaOptions {
  autoRefresh?: boolean;
  refreshIntervalSeconds?: number;
}

export interface SelectProfileResult {
  ok: boolean;
  error: string | null;
}

export function useColima({
  autoRefresh = true,
  refreshIntervalSeconds = DEFAULT_REFRESH_INTERVAL_SECONDS,
}: UseColimaOptions = {}) {
  const [statusState, setStatusState] = useState<StatusState>({ kind: 'loading' });
  const [profiles, setProfiles] = useState<ColimaProfile[]>([]);
  const [selectedProfile, setSelectedProfile] = useState('default');
  const [operation, setOperation] = useState<Operation | null>(null);
  const [operationStartedAt, setOperationStartedAt] = useState<number | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [lastChecked, setLastChecked] = useState<Date | null>(null);
  const [operationLog, setOperationLog] = useState<string[]>([]);
  const [diagnostics, setDiagnostics] = useState<ColimaDiagnostics | null>(null);
  const [diagnosticsError, setDiagnosticsError] = useState<string | null>(null);
  const [diagnosticsLoading, setDiagnosticsLoading] = useState(false);
  const requestVersion = useRef(0);
  const diagnosticsVersion = useRef(0);
  const actionInFlight = useRef(false);
  const selectedProfileRef = useRef('default');

  const refreshStatus = useCallback(async () => {
    const request = ++requestVersion.current;
    setRefreshing(true);
    let selectionChanged = false;

    try {
      const listing = await invoke<ColimaProfileList>('list_colima_profiles');
      if (request !== requestVersion.current) return;
      selectionChanged = listing.selected_profile !== selectedProfileRef.current;
      selectedProfileRef.current = listing.selected_profile;
      setProfiles(listing.profiles);
      setSelectedProfile(listing.selected_profile);

      if (listing.profiles.length === 0) {
        setStatusState({
          kind: 'ready',
          status: {
            active: false,
            container_runtime: null,
            cpu: null,
            memory: null,
            disk: null,
            kubernetes: null,
          },
          stale: false,
          error: null,
        });
        setLastChecked(new Date());
        return;
      }

      const status = await invoke<ColimaStatus>('get_colima_status', {
        profile: listing.selected_profile,
      });
      if (request !== requestVersion.current) return;
      setStatusState({ kind: 'ready', status, stale: false, error: null });
      setLastChecked(new Date());
    } catch (error) {
      if (request !== requestVersion.current) return;
      const message = errorMessage(error);
      const missingColima = isColimaMissingError(message);
      setStatusState((previous) =>
        !missingColima && !selectionChanged && previous.kind === 'ready'
          ? { ...previous, stale: true, error: message }
          : { kind: 'unavailable', message },
      );
      setLastChecked(new Date());
    } finally {
      if (request === requestVersion.current) setRefreshing(false);
    }
  }, []);

  const refreshDiagnostics = useCallback(async () => {
    const request = ++diagnosticsVersion.current;
    setDiagnosticsLoading(true);

    try {
      const next = await invoke<ColimaDiagnostics>('get_diagnostics');
      if (request !== diagnosticsVersion.current) return;
      setDiagnostics(next);
      setDiagnosticsError(null);
    } catch (error) {
      if (request !== diagnosticsVersion.current) return;
      setDiagnosticsError(errorMessage(error));
    } finally {
      if (request === diagnosticsVersion.current) setDiagnosticsLoading(false);
    }
  }, []);

  const recheck = useCallback(async () => {
    await Promise.all([refreshStatus(), refreshDiagnostics()]);
  }, [refreshStatus, refreshDiagnostics]);

  useEffect(() => {
    void refreshStatus();
  }, [refreshStatus]);

  useEffect(() => {
    void refreshDiagnostics();
  }, [refreshDiagnostics]);

  const selectProfile = useCallback(
    async (profile: string): Promise<SelectProfileResult> => {
      if (actionInFlight.current || operation !== null || profile === selectedProfile) {
        return { ok: false, error: null };
      }

      requestVersion.current += 1;
      try {
        await invoke('set_selected_profile', { profile });
        await refreshStatus();
        void refreshDiagnostics();
        return { ok: true, error: null };
      } catch (error) {
        const message = errorMessage(error);
        setRefreshing(false);
        setActionError(message);
        return { ok: false, error: message };
      }
    },
    [operation, selectedProfile, refreshStatus, refreshDiagnostics],
  );

  const runAction = useCallback<RunAction>(
    async (action, args) => {
      if (actionInFlight.current) return false;

      actionInFlight.current = true;
      requestVersion.current += 1;
      setOperation(action);
      setOperationStartedAt(Date.now());
      setCancelling(false);
      setActionError(null);
      setOperationLog([]);

      let succeeded = false;
      try {
        if (args === undefined) await invoke(OPERATION_COMMANDS[action]);
        else await invoke(OPERATION_COMMANDS[action], { args });
        succeeded = true;
      } catch (error) {
        setActionError(errorMessage(error));
      } finally {
        await refreshStatus();
        void refreshDiagnostics();
        actionInFlight.current = false;
        setOperation(null);
        setOperationStartedAt(null);
        setCancelling(false);
      }

      return succeeded;
    },
    [refreshStatus, refreshDiagnostics],
  );

  const cancelOperation = useCallback(async () => {
    if (operation === null || cancelling) return;

    try {
      const accepted = await invoke<boolean>('cancel_colima_operation');
      if (accepted) setCancelling(true);
    } catch (error) {
      setActionError(errorMessage(error));
    }
  }, [operation, cancelling]);

  useEffect(() => {
    if (operation !== null || !autoRefresh) return;

    const refreshIfVisible = () => {
      if (document.visibilityState === 'visible') void refreshStatus();
    };
    const timer = window.setInterval(refreshIfVisible, refreshIntervalMilliseconds(refreshIntervalSeconds));

    window.addEventListener('focus', refreshIfVisible);
    document.addEventListener('visibilitychange', refreshIfVisible);

    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', refreshIfVisible);
      document.removeEventListener('visibilitychange', refreshIfVisible);
    };
  }, [operation, refreshStatus, autoRefresh, refreshIntervalSeconds]);

  useEffect(() => {
    let disposed = false;
    let unlistenStatus: (() => void) | undefined;
    let unlistenError: (() => void) | undefined;
    let unlistenOutput: (() => void) | undefined;
    let unlistenStarted: (() => void) | undefined;
    let unlistenFinished: (() => void) | undefined;

    void listen('colima-status-changed', () => {
      void refreshStatus();
    })
      .then((unlisten) => {
        if (disposed) unlisten();
        else unlistenStatus = unlisten;
      })
      .catch(() => undefined);

    void listen<string>('colima-error', (event) => {
      setActionError(event.payload);
      void refreshStatus();
    })
      .then((unlisten) => {
        if (disposed) unlisten();
        else unlistenError = unlisten;
      })
      .catch(() => undefined);

    void listen<OperationOutputEvent>('colima-operation-output', (event) => {
      const { stream, line } = event.payload;
      setOperationLog((previous) => [
        ...previous.slice(-(MAX_OPERATION_LOG_LINES - 1)),
        stream === 'stderr' ? `stderr: ${line}` : line,
      ]);
    })
      .then((unlisten) => {
        if (disposed) unlisten();
        else unlistenOutput = unlisten;
      })
      .catch(() => undefined);

    void listen('colima-operation-started', () => {
      if (!actionInFlight.current) void refreshStatus();
    })
      .then((unlisten) => {
        if (disposed) unlisten();
        else unlistenStarted = unlisten;
      })
      .catch(() => undefined);

    void listen('colima-operation-finished', () => {
      if (!actionInFlight.current) void refreshStatus();
    })
      .then((unlisten) => {
        if (disposed) unlisten();
        else unlistenFinished = unlisten;
      })
      .catch(() => undefined);

    return () => {
      disposed = true;
      unlistenStatus?.();
      unlistenError?.();
      unlistenOutput?.();
      unlistenStarted?.();
      unlistenFinished?.();
    };
  }, [refreshStatus]);

  const dismissActionError = useCallback(() => setActionError(null), []);
  const reportActionError = useCallback((message: string) => setActionError(message), []);
  const openInstallGuide = useCallback(async () => {
    try {
      await invoke('open_install_guide');
    } catch (error) {
      setActionError(errorMessage(error));
    }
  }, []);
  const openUpdateGuide = useCallback(async () => {
    try {
      await invoke('open_update_guide');
    } catch (error) {
      setActionError(errorMessage(error));
    }
  }, []);

  return {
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
    refreshDiagnostics,
    recheck,
    selectProfile,
    runAction,
    cancelOperation,
    dismissActionError,
    reportActionError,
    openInstallGuide,
    openUpdateGuide,
  };
}
