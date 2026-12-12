/**
 * Interface scale and the history sidebar width: one place for their bounds and their rules.
 *
 * The settings screen, the keyboard (⌘+ / ⌘- / ⌘0), the macOS menu and the sidebar's drag handle all go through
 * these, and the Rust settings store clamps to the same bounds -- so no surface can store a value another refuses.
 *
 * Scale is applied with the webview's own zoom (Tauri `setZoom`), like a browser's zoom: the layout is recomputed at
 * the new size, so full-height panes stay full height (a CSS `zoom` on <html> would stretch `100vh` with it).
 */
import { getCurrentWebview } from '@tauri-apps/api/webview';

export const UI_SCALE = { min: 0.75, max: 1.5, step: 0.05, default: 1, presets: [0.8, 0.9, 1, 1.1, 1.25, 1.4] } as const;
export const HISTORY_WIDTH = { min: 240, max: 460, step: 8, default: 288 } as const;

/** A scale within bounds, on the 0.05 grid (1.2345 -> 1.25). */
export function clampUiScale(v: unknown): number {
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n) || n <= 0) return UI_SCALE.default;
  const onGrid = Math.round(n / UI_SCALE.step) * UI_SCALE.step;
  return Math.round(Math.min(UI_SCALE.max, Math.max(UI_SCALE.min, onGrid)) * 100) / 100;
}

/** The next scale for ⌘+ (+1), ⌘- (-1) or ⌘0 (0 = back to 100%). */
export function stepUiScale(current: unknown, direction: 1 | -1 | 0): number {
  if (direction === 0) return UI_SCALE.default;
  return clampUiScale(clampUiScale(current) + direction * UI_SCALE.step);
}

/** A sidebar width within bounds, on the 8 px grid. */
export function clampHistoryWidth(v: unknown): number {
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n) || n <= 0) return HISTORY_WIDTH.default;
  const onGrid = Math.round(n / HISTORY_WIDTH.step) * HISTORY_WIDTH.step;
  return Math.min(HISTORY_WIDTH.max, Math.max(HISTORY_WIDTH.min, onGrid));
}

/** Apply the scale to this window. Outside Tauri (tests, a browser preview) it does nothing. */
export async function applyUiScale(scale: unknown): Promise<void> {
  const s = clampUiScale(scale);
  if (typeof document !== 'undefined') document.documentElement.dataset.uiScale = String(s);
  try {
    await getCurrentWebview().setZoom(s);
  } catch {
    /* not inside a Tauri webview */
  }
}

/** ⌘= / ⌘+ / ⌘- / ⌘0 (Ctrl on Windows/Linux) -> the scale step, or null for any other key. */
export function zoomKeyDirection(e: Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'altKey'>): 1 | -1 | 0 | null {
  if (!(e.metaKey || e.ctrlKey) || e.altKey) return null;
  if (e.key === '=' || e.key === '+') return 1;
  if (e.key === '-' || e.key === '_') return -1;
  if (e.key === '0') return 0;
  return null;
}
