import { useEffect, useRef } from 'react';
import Lenis from 'lenis';

export interface UseLenisScrollOptions {
  enabled?: boolean;
  lerp?: number;
  wheelMultiplier?: number;
  touchMultiplier?: number;
  overscroll?: boolean;
}

export const LENIS_PREVENT_SELECTOR =
  '[data-lenis-prevent], dialog, [role="dialog"], [role="menu"], [role="listbox"], .composerPopover, .imp-ws-rail-popover, .ws-4173-outline-panel, .chatOutlinePanel, .chatPinsPanel';

const SCROLLABLE_OVERFLOW_VALUES = new Set(['auto', 'scroll', 'overlay']);

/**
 * Determines whether Lenis should stand aside for a wheel/touch event starting at `node`
 * inside `wrapperEl`:
 * 1. Explicit opt-outs (dialogs, menus, popovers, outline panels, `[data-lenis-prevent]`).
 * 2. Any nested vertically scrollable container between `node` and `wrapperEl` (exclusive),
 *    such as the marathon/agent activity steps panel (`[data-testid="codex-activity-body"]`),
 *    tool output blocks, or diff views when their content actually overflows vertically.
 */
export function shouldPreventLenisScroll(
  node: HTMLElement | null | undefined,
  wrapperEl: HTMLElement | null | undefined
): boolean {
  if (!node || node === wrapperEl) return false;
  if (typeof node.closest === 'function' && node.closest(LENIS_PREVENT_SELECTOR)) {
    return true;
  }

  let cur: HTMLElement | null = node;
  while (cur && cur !== wrapperEl) {
    const scrollHeight = cur.scrollHeight ?? 0;
    const clientHeight = cur.clientHeight ?? 0;
    if (scrollHeight > clientHeight + 1) {
      let overflowY = '';
      if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
        try {
          overflowY = window.getComputedStyle(cur).overflowY || '';
        } catch {
          overflowY = cur.style?.overflowY || '';
        }
      } else {
        overflowY = cur.style?.overflowY || '';
      }
      if (SCROLLABLE_OVERFLOW_VALUES.has(overflowY.trim().toLowerCase())) {
        return true;
      }
    }
    cur = cur.parentElement;
  }
  return false;
}

/**
 * Attaches a Lenis smooth-scroll instance to a scrollable container element
 * matching port 4173 exact parameters (lerp 0.1, wheelMultiplier 0.95,
 * touchMultiplier 1.1, overscroll true, popover prevent, prefers-reduced-motion).
 */
export function useLenisScroll(
  wrapperEl: HTMLElement | null,
  options: UseLenisScrollOptions = {}
): React.MutableRefObject<Lenis | null> {
  const {
    enabled = true,
    lerp = 0.1,
    wheelMultiplier = 0.95,
    touchMultiplier = 1.1,
    overscroll = true,
  } = options;
  const lenisRef = useRef<Lenis | null>(null);

  useEffect(() => {
    if (!enabled || !wrapperEl || typeof window === 'undefined') {
      lenisRef.current = null;
      return;
    }

    const prefersReduced =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (prefersReduced) {
      lenisRef.current = null;
      return;
    }

    const contentEl = (wrapperEl.firstElementChild as HTMLElement | null) ?? wrapperEl;
    let instance: Lenis | null = null;
    try {
      instance = new Lenis({
        wrapper: wrapperEl,
        content: contentEl,
        lerp,
        orientation: 'vertical',
        gestureOrientation: 'vertical',
        smoothWheel: true,
        wheelMultiplier,
        touchMultiplier,
        overscroll,
        autoResize: true,
        prevent: (node: HTMLElement) => shouldPreventLenisScroll(node, wrapperEl),
      });
    } catch {
      lenisRef.current = null;
      return;
    }

    lenisRef.current = instance;
    wrapperEl.dataset.lenisActive = 'true';

    let rafId = 0;
    const raf = (time: number) => {
      instance?.raf(time);
      rafId = window.requestAnimationFrame(raf);
    };
    rafId = window.requestAnimationFrame(raf);

    return () => {
      window.cancelAnimationFrame(rafId);
      try {
        instance?.destroy();
      } catch {
        // ignore cleanup error
      }
      if (wrapperEl.dataset.lenisActive) {
        delete wrapperEl.dataset.lenisActive;
      }
      if (lenisRef.current === instance) {
        lenisRef.current = null;
      }
    };
  }, [wrapperEl, enabled, lerp, wheelMultiplier, touchMultiplier, overscroll]);

  return lenisRef;
}
