import { useCallback, useEffect, useRef, useState } from 'react';
import { check, type DownloadEvent, type Update } from '@tauri-apps/plugin-updater';
import { relaunch } from '@tauri-apps/plugin-process';
import { errorMessage } from '../lib/colima';

export type UpdaterPhase = 'idle' | 'checking' | 'up-to-date' | 'available' | 'installing' | 'installed';

export interface AppUpdateInfo {
  version: string;
  date: string | null;
  body: string | null;
}

export interface AppUpdateProgress {
  stage: 'downloading' | 'installing';
  downloadedBytes: number;
  contentLength: number | null;
}

export interface AppUpdaterController {
  phase: UpdaterPhase;
  update: AppUpdateInfo | null;
  progress: AppUpdateProgress | null;
  checkError: string | null;
  installError: string | null;
  restartError: string | null;
  restarting: boolean;
  checkForUpdates: () => Promise<void>;
  installUpdate: () => Promise<void>;
  restart: () => Promise<void>;
}

function toUpdateInfo(update: Update): AppUpdateInfo {
  return {
    version: update.version,
    date: update.date ?? null,
    body: update.body ?? null,
  };
}

export function useAppUpdater(): AppUpdaterController {
  const [phase, setPhase] = useState<UpdaterPhase>('idle');
  const [update, setUpdate] = useState<AppUpdateInfo | null>(null);
  const [progress, setProgress] = useState<AppUpdateProgress | null>(null);
  const [checkError, setCheckError] = useState<string | null>(null);
  const [installError, setInstallError] = useState<string | null>(null);
  const [restartError, setRestartError] = useState<string | null>(null);
  const [restarting, setRestarting] = useState(false);

  const updateRef = useRef<Update | null>(null);
  const mountedRef = useRef(true);
  const checkingRef = useRef(false);
  const installingRef = useRef(false);
  const restartingRef = useRef(false);
  const installedRef = useRef(false);

  const closeUpdate = useCallback((candidate: Update | null) => {
    if (!candidate) return;
    try {
      void candidate.close().catch(() => undefined);
    } catch {
      // Cleanup is best-effort; the update object is already being discarded.
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      const pending = updateRef.current;
      updateRef.current = null;
      closeUpdate(pending);
    };
  }, [closeUpdate]);

  const checkForUpdates = useCallback(async () => {
    if (checkingRef.current || installingRef.current || restartingRef.current || installedRef.current) return;

    checkingRef.current = true;
    const previous = updateRef.current;
    updateRef.current = null;
    closeUpdate(previous);

    setPhase('checking');
    setUpdate(null);
    setProgress(null);
    setCheckError(null);
    setInstallError(null);
    setRestartError(null);

    try {
      const next = await check();
      if (!mountedRef.current) {
        closeUpdate(next);
        return;
      }

      if (next) {
        updateRef.current = next;
        setUpdate(toUpdateInfo(next));
        setPhase('available');
      } else {
        setPhase('up-to-date');
      }
    } catch (error) {
      if (!mountedRef.current) return;
      setPhase('idle');
      setCheckError(`Could not check for updates: ${errorMessage(error)}`);
    } finally {
      checkingRef.current = false;
    }
  }, [closeUpdate]);

  const installUpdate = useCallback(async () => {
    const current = updateRef.current;
    if (!current || checkingRef.current || installingRef.current || restartingRef.current) return;

    installingRef.current = true;
    setPhase('installing');
    setInstallError(null);
    setRestartError(null);
    setProgress({ stage: 'downloading', downloadedBytes: 0, contentLength: null });

    const handleDownloadEvent = (event: DownloadEvent) => {
      if (!mountedRef.current) return;

      switch (event.event) {
        case 'Started': {
          const contentLength = event.data.contentLength;
          setProgress({
            stage: 'downloading',
            downloadedBytes: 0,
            contentLength: typeof contentLength === 'number' && contentLength > 0 ? contentLength : null,
          });
          break;
        }
        case 'Progress': {
          const chunkLength = event.data.chunkLength;
          setProgress((previousProgress) => {
            if (previousProgress?.stage === 'installing') return previousProgress;
            const base = previousProgress ?? { stage: 'downloading', downloadedBytes: 0, contentLength: null };
            return {
              ...base,
              stage: 'downloading',
              downloadedBytes:
                base.downloadedBytes + (Number.isFinite(chunkLength) && chunkLength > 0 ? chunkLength : 0),
            };
          });
          break;
        }
        case 'Finished': {
          setProgress((previousProgress) => ({
            stage: 'installing',
            downloadedBytes: previousProgress?.downloadedBytes ?? 0,
            contentLength: previousProgress?.contentLength ?? null,
          }));
          break;
        }
      }
    };

    try {
      await current.downloadAndInstall(handleDownloadEvent);
      if (!mountedRef.current) return;

      updateRef.current = null;
      installedRef.current = true;
      closeUpdate(current);
      setProgress(null);
      setPhase('installed');
    } catch (error) {
      if (!mountedRef.current) return;
      setProgress(null);
      setPhase('available');
      setInstallError(`Could not download and install the update: ${errorMessage(error)}`);
    } finally {
      installingRef.current = false;
    }
  }, [closeUpdate]);

  const restart = useCallback(async () => {
    if (!installedRef.current || checkingRef.current || installingRef.current || restartingRef.current) return;

    restartingRef.current = true;
    setRestarting(true);
    setRestartError(null);

    try {
      await relaunch();
    } catch (error) {
      if (mountedRef.current) {
        setRestartError(`Could not restart Colima Manager: ${errorMessage(error)}`);
      }
    } finally {
      restartingRef.current = false;
      if (mountedRef.current) setRestarting(false);
    }
  }, []);

  return {
    phase,
    update,
    progress,
    checkError,
    installError,
    restartError,
    restarting,
    checkForUpdates,
    installUpdate,
    restart,
  };
}
