/**
 * Isolated Data Plane Media Cache Bridge & Scroll Pause Guard (tdesktop pattern).
 *
 * Bridges TypeScript UI components to Rust's per-user LRU disk + SQLite `media_cache`
 * (`src-tauri/src/media_cache.rs`):
 * - `mediaCacheStats()` / `mediaCacheClear()` / `mediaCachePrefetch(fileIds)`
 * - `setMediaDataPlanePaused(paused)` -> suspends background prefetches (priority > 0)
 *   while the user is actively scrolling, dragging, or resizing, guaranteeing 60/120 FPS
 *   UI frames and zero starvation of Control Plane SSE / Stop / Consent cards.
 */

import { invokeCommand, isTauriEnvironment } from './bridge';

export interface MediaCacheStatus {
  entry_count: number;
  total_bytes: number;
  quota_bytes: number;
  paused: boolean;
}

export interface MediaPrefetchSummary {
  requested: number;
  cached_hits: number;
  fetched: number;
  skipped_paused: number;
  failed: number;
}

let fallbackPaused = false;
let lastSentPaused: boolean | null = null;

export async function getMediaCacheStats(): Promise<MediaCacheStatus> {
  if (!isTauriEnvironment()) {
    return {
      entry_count: 0,
      total_bytes: 0,
      quota_bytes: 2_048 * 1024 * 1024,
      paused: fallbackPaused,
    };
  }
  return invokeCommand<MediaCacheStatus>('media_cache_stats');
}

export async function clearMediaCache(): Promise<MediaCacheStatus> {
  if (!isTauriEnvironment()) {
    return {
      entry_count: 0,
      total_bytes: 0,
      quota_bytes: 2_048 * 1024 * 1024,
      paused: fallbackPaused,
    };
  }
  return invokeCommand<MediaCacheStatus>('media_cache_clear');
}

export async function setMediaDataPlanePaused(paused: boolean): Promise<boolean> {
  const next = Boolean(paused);
  fallbackPaused = next;
  if (!isTauriEnvironment()) {
    lastSentPaused = next;
    return next;
  }
  if (lastSentPaused === next) {
    return next;
  }
  lastSentPaused = next;
  try {
    return await invokeCommand<boolean>('media_cache_set_paused', { paused: next });
  } catch {
    return next;
  }
}

export async function prefetchMediaFiles(
  fileIds: readonly string[],
  gatewayUrl?: string
): Promise<MediaPrefetchSummary> {
  const cleanIds = Array.from(
    new Set(
      fileIds
        .map((id) => (typeof id === 'string' ? id.trim() : ''))
        .filter((id) => id.length > 0)
    )
  ).slice(0, 16);

  if (cleanIds.length === 0 || !isTauriEnvironment()) {
    return {
      requested: cleanIds.length,
      cached_hits: 0,
      fetched: 0,
      skipped_paused: fallbackPaused ? cleanIds.length : 0,
      failed: 0,
    };
  }

  return invokeCommand<MediaPrefetchSummary>('media_cache_prefetch', {
    file_ids: cleanIds,
    gateway_url: gatewayUrl || undefined,
  });
}

export interface DataPlaneScrollGuard {
  /** Call on every scroll / resize / drag tick. Pauses Data Plane immediately and schedules resume. */
  notifyActivity: () => void;
  /** Immediately resumes Data Plane and cancels any pending idle timer. */
  resumeNow: () => void;
  /** Cleans up timers and resumes Data Plane on component unmount. */
  dispose: () => void;
  /** Returns whether the guard currently holds Data Plane paused. */
  isPaused: () => boolean;
}

/**
 * Creates a debounced `tdesktop`-style Data Plane scroll guard:
 * - On the first scroll tick: invokes `onPauseChange(true)` immediately (0 ms).
 * - After `idleMs` (default 180 ms) with no scroll ticks: invokes `onPauseChange(false)`.
 */
export function createDataPlaneScrollGuard(options?: {
  idleMs?: number;
  onPauseChange?: (paused: boolean) => void | Promise<unknown>;
}): DataPlaneScrollGuard {
  const idleMs = Math.max(40, options?.idleMs ?? 180);
  const onPauseChange = options?.onPauseChange ?? ((paused: boolean) => setMediaDataPlanePaused(paused));
  let paused = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const setPausedState = (next: boolean) => {
    if (paused === next) return;
    paused = next;
    try {
      void onPauseChange(next);
    } catch {
      // non-fatal
    }
  };

  const notifyActivity = () => {
    setPausedState(true);
    if (timer !== null) {
      clearTimeout(timer);
    }
    timer = setTimeout(() => {
      timer = null;
      setPausedState(false);
    }, idleMs);
  };

  const resumeNow = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    setPausedState(false);
  };

  const dispose = () => {
    resumeNow();
  };

  return {
    notifyActivity,
    resumeNow,
    dispose,
    isPaused: () => paused,
  };
}

export function resetMediaCacheBridgeForTests(): void {
  fallbackPaused = false;
  lastSentPaused = null;
}
