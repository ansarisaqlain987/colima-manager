import { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import {
  type ColimaStartArgs,
  type ColimaStatus,
  type Operation,
  type OperationOutputEvent,
  type StatusState,
  errorMessage,
} from '../lib/colima';

export const STATUS_REFRESH_INTERVAL_MS = 10_000;
const MAX_OPERATION_LOG_LINES = 400;

export function useColima() {
  const [statusState, setStatusState] = useState<StatusState>({ kind: 'loading' });
  const [operation, setOperation] = useState<Operation | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [lastChecked, setLastChecked] = useState<Date | null>(null);
  const [operationLog, setOperationLog] = useState<string[]>([]);
  const requestVersion = useRef(0);
  const actionInFlight = useRef(false);

  const refreshStatus = useCallback(async () => {
    const request = ++requestVersion.current;

    try {
      const status = await invoke<ColimaStatus>('get_colima_status');
      if (request !== requestVersion.current) return;
      setStatusState({ kind: 'ready', status });
      setLastChecked(new Date());
    } catch (error) {
      if (request !== requestVersion.current) return;
      setStatusState({ kind: 'unavailable', message: errorMessage(error) });
      setLastChecked(new Date());
    }
  }, []);

  useEffect(() => {
    void refreshStatus();
  }, [refreshStatus]);

  const runAction = useCallback(
    async (action: Operation, args?: ColimaStartArgs) => {
      if (actionInFlight.current) return;

      actionInFlight.current = true;
      requestVersion.current += 1;
      setOperation(action);
      setActionError(null);
      setOperationLog([]);

      try {
        if (action === 'start') {
          if (args) await invoke('colima_start', { args });
          else await invoke('colima_start');
        } else {
          await invoke('colima_stop');
        }
      } catch (error) {
        setActionError(errorMessage(error));
      } finally {
        await refreshStatus();
        actionInFlight.current = false;
        setOperation(null);
      }
    },
    [refreshStatus],
  );

  useEffect(() => {
    if (operation !== null) return;

    const refreshIfVisible = () => {
      if (document.visibilityState === 'visible') void refreshStatus();
    };
    const timer = window.setInterval(refreshIfVisible, STATUS_REFRESH_INTERVAL_MS);

    window.addEventListener('focus', refreshIfVisible);
    document.addEventListener('visibilitychange', refreshIfVisible);

    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', refreshIfVisible);
      document.removeEventListener('visibilitychange', refreshIfVisible);
    };
  }, [operation, refreshStatus]);

  useEffect(() => {
    let disposed = false;
    let unlistenStatus: (() => void) | undefined;
    let unlistenError: (() => void) | undefined;
    let unlistenOutput: (() => void) | undefined;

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

    return () => {
      disposed = true;
      unlistenStatus?.();
      unlistenError?.();
      unlistenOutput?.();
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

  return {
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
  };
}
