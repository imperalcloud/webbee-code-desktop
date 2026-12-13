import { useCallback, useEffect, useState } from 'react';
import { invokeCommand, isTauriEnvironment, listenEvent } from './bridge';
import { isPreviewRuntime } from './ui-helpers';
// the version of this build, from the one place it is set (package.json, kept equal to tauri.conf.json and Cargo.toml)
import { version as BUILD_VERSION } from '../../package.json';

export type UpdatePhase =
  | 'idle'
  | 'checking'
  | 'downloading'
  | 'verifying'
  | 'ready'
  | 'applying'
  | 'error';

export interface AppUpdateStatus {
  status: UpdatePhase;
  current_version: string;
  available_version?: string | null;
  notes?: string | null;
  downloaded_bytes: number;
  total_bytes?: number | null;
  error?: string | null;
}

const INITIAL_STATUS: AppUpdateStatus = {
  status: 'idle',
  current_version: BUILD_VERSION,
  available_version: null,
  notes: null,
  downloaded_bytes: 0,
  total_bytes: null,
  error: null,
};

export function getPreviewUpdateStatus(): AppUpdateStatus | null {
  if (typeof window === 'undefined' || !isPreviewRuntime()) return null;
  const params = new URLSearchParams(window.location.search);
  const mode = params.get('preview_update');
  if (mode === 'ready') {
    return {
      status: 'ready',
      current_version: '0.2.3',
      available_version: '0.2.4',
      notes: 'Portable auto-update verified via SHA-256.',
      downloaded_bytes: 18_432_000,
      total_bytes: 18_432_000,
      error: null,
    };
  }
  if (mode === 'applying') {
    return {
      status: 'applying',
      current_version: '0.2.3',
      available_version: '0.2.4',
      notes: null,
      downloaded_bytes: 18_432_000,
      total_bytes: 18_432_000,
      error: null,
    };
  }
  return null;
}

export function isUpdateReadyToRestart(state: AppUpdateStatus | null | undefined): boolean {
  return state?.status === 'ready' || state?.status === 'applying';
}

export function useAppUpdater() {
  const [updateStatus, setUpdateStatus] = useState<AppUpdateStatus>(
    () => getPreviewUpdateStatus() ?? INITIAL_STATUS
  );
  const [restarting, setRestarting] = useState(false);
  const [restartError, setRestartError] = useState<string | null>(null);

  useEffect(() => {
    const preview = getPreviewUpdateStatus();
    if (preview) {
      setUpdateStatus(preview);
      return;
    }

    let cancelled = false;
    let unlisten: (() => void) | undefined;

    const syncSnapshot = () => {
      if (!isTauriEnvironment()) return;
      void invokeCommand<AppUpdateStatus>('get_update_status')
        .then((snap) => {
          if (!cancelled && snap && typeof snap.status === 'string') {
            setUpdateStatus(snap);
            if (snap.status === 'applying') {
              setRestarting(true);
            } else if (snap.status === 'error') {
              setRestarting(false);
            }
          }
        })
        .catch(() => {
          // Updater status unavailable in non-desktop builds (e.g. iOS/Android)
        });
    };

    void listenEvent<AppUpdateStatus>('app-update-status', (payload) => {
      if (!cancelled && payload && typeof payload.status === 'string') {
        setUpdateStatus(payload);
        if (payload.status === 'applying') {
          setRestarting(true);
        } else if (payload.status === 'error') {
          setRestarting(false);
        }
      }
    }).then((fn) => {
      if (cancelled) {
        fn();
        return;
      }
      unlisten = fn;
      syncSnapshot();
    });

    return () => {
      cancelled = true;
      if (unlisten) unlisten();
    };
  }, []);

  const restartToUpdate = useCallback(async () => {
    if (restarting) return;
    setRestartError(null);
    setRestarting(true);
    try {
      if (getPreviewUpdateStatus()) {
        setUpdateStatus((prev) => ({ ...prev, status: 'applying' }));
        return;
      }
      await invokeCommand('restart_to_update');
    } catch (err: unknown) {
      setRestarting(false);
      setRestartError(err instanceof Error ? err.message : String(err));
    }
  }, [restarting]);

  return {
    updateStatus,
    isReady: isUpdateReadyToRestart(updateStatus),
    restarting: restarting || updateStatus.status === 'applying',
    restartError,
    restartToUpdate,
  };
}
