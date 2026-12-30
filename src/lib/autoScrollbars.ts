/**
 * Global Imperal auto-scrollbar visibility controller.
 *
 * Keeps 100% native OS scrolling untouched (passive capture listener only) while
 * toggling `data-imp-scrolling="true"` on any scrolling element so custom thin
 * macOS-like Imperal scrollbars appear automatically during scroll and fade out
 * cleanly when idle across every scrollable surface (macOS, Windows, Linux).
 */

const ACTIVE_ATTR = 'data-imp-scrolling';
const IDLE_HIDE_DELAY_MS = 900;

let initialized = false;

export function initAutoScrollbars(doc?: Document | null): () => void {
  const targetDoc = doc ?? (typeof document !== 'undefined' ? document : null);
  if (!targetDoc) return () => {};
  if (!doc && initialized) return () => {};
  if (!doc) initialized = true;

  const timers = new WeakMap<Element, ReturnType<typeof setTimeout>>();

  const markScrolling = (el: Element) => {
    if (el.getAttribute(ACTIVE_ATTR) !== 'true') {
      el.setAttribute(ACTIVE_ATTR, 'true');
    }
    const prev = timers.get(el);
    if (prev !== undefined) {
      clearTimeout(prev);
    }
    const next = setTimeout(() => {
      timers.delete(el);
      if (el.isConnected) {
        el.removeAttribute(ACTIVE_ATTR);
      }
    }, IDLE_HIDE_DELAY_MS);
    timers.set(el, next);
  };

  const onScroll = (event: Event) => {
    const raw = event.target;
    let el: Element | null = null;
    if (raw === targetDoc || raw === targetDoc.defaultView) {
      el = targetDoc.documentElement;
    } else if (
      raw &&
      typeof raw === 'object' &&
      typeof (raw as Element).setAttribute === 'function' &&
      typeof (raw as Element).removeAttribute === 'function'
    ) {
      el = raw as Element;
    }
    if (!el) return;
    markScrolling(el);
  };

  targetDoc.addEventListener('scroll', onScroll, { capture: true, passive: true });

  return () => {
    targetDoc.removeEventListener('scroll', onScroll, { capture: true });
    if (!doc) initialized = false;
  };
}
