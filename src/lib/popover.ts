import { useEffect, useRef, type RefObject } from 'react';

/**
 * One rule for every popover in the app (owner 12-13): a click outside or Esc closes it; only one is open at a time -
 * opening another closes this one; the window losing focus (a click on the menu-bar icon, another app) closes it too.
 * Every popover calls useExclusivePopover; nothing else keeps its own outside-click code.
 */
type Listener = (openedId: string) => void;
const listeners = new Set<Listener>();
let seq = 0;

function announce(id: string) {
  for (const l of [...listeners]) l(id);
}

export function useExclusivePopover(
  name: string,
  open: boolean,
  close: () => void,
  rootRef: RefObject<HTMLElement | null> | Array<RefObject<HTMLElement | null>>,
  /** false: the popover keeps its own outside-click/keys (e.g. the Start launcher) and only joins the one-at-a-time rule */
  opts: { outside?: boolean } = {}
): void {
  const outside = opts.outside !== false;
  // a unique id per mounted popover, so two copies of one component do not see each other as "the same"
  const idRef = useRef<string>('');
  if (!idRef.current) idRef.current = `${name}#${++seq}`;
  const closeRef = useRef(close);
  closeRef.current = close;
  // only an open popover is told to close: a closed one must not touch state (owner 12-13: telling the closed Start
  // launcher to close re-rendered the app and shut the header menu that had just opened)
  const openRef = useRef(open);
  openRef.current = open;

  // another popover opened -> close this one
  useEffect(() => {
    const me = idRef.current;
    const l: Listener = (openedId) => {
      if (openedId !== me && openRef.current) closeRef.current();
    };
    listeners.add(l);
    return () => {
      listeners.delete(l);
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    announce(idRef.current);
    // a click in the title-bar strip blurs the window for a moment and gives focus back (owner 12-13: the top
    // buttons flashed and closed); close only when the focus really left - the menu-bar icon, another app
    let blurTimer: number | undefined;
    const onBlur = () => {
      window.clearTimeout(blurTimer);
      blurTimer = window.setTimeout(() => {
        if (!document.hasFocus()) closeRef.current();
      }, 250);
    };
    const onFocus = () => window.clearTimeout(blurTimer);
    window.addEventListener('blur', onBlur);
    window.addEventListener('focus', onFocus);
    const offBlur = () => {
      window.clearTimeout(blurTimer);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('focus', onFocus);
    };
    if (!outside) return offBlur;
    const onPointerDown = (e: MouseEvent) => {
      const roots = (Array.isArray(rootRef) ? rootRef : [rootRef]).map((r) => r.current).filter(Boolean) as HTMLElement[];
      if (roots.length && !roots.some((r) => r.contains(e.target as Node))) closeRef.current();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeRef.current();
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKey);
      offBlur();
    };
  }, [open, rootRef, outside]);
}
