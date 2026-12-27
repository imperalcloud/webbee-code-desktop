import { useEffect, useRef } from 'react';
import Lenis from 'lenis';

export interface UseLenisScrollOptions {
  enabled?: boolean;
  lerp?: number;
  wheelMultiplier?: number;
  touchMultiplier?: number;
  overscroll?: boolean;
}

const LENIS_PREVENT_SELECTOR =
  'dialog, [role="dialog"], [role="menu"], [role="listbox"], .composerPopover, .imp-ws-rail-popover, .ws-4173-outline-panel, .chatOutlinePanel, .chatPinsPanel';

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
        prevent: (node: HTMLElement) => {
          if (!node || node === wrapperEl) return false;
          return Boolean(node.closest && node.closest(LENIS_PREVENT_SELECTOR));
        },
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
