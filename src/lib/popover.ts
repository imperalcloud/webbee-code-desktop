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
  rootRef: RefObject<HTMLElement | null>,
  /** false: the popover keeps its own outside-click/keys (e.g. the Start launcher) and only joins the one-at-a-time rule */
  opts: { outside?: boolean } = {}
): void {
  const outside = opts.outside !== false;
  // a unique id per mounted popover, so two copies of one component do not see each other as "the same"
  const idRef = useRef<string>('');
  if (!idRef.current) idRef.current = `${name}#${++seq}`;
  const closeRef = useRef(close);
  closeRef.current = close;

  // another popover opened -> close this one
  useEffect(() => {
    const me = idRef.current;
    const l: Listener = (openedId) => {
      if (openedId !== me) closeRef.current();
    };
    listeners.add(l);
    return () => {
      listeners.delete(l);
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    announce(idRef.current);
    const onBlur = () => closeRef.current();
    window.addEventListener('blur', onBlur);
    if (!outside) return () => window.removeEventListener('blur', onBlur);
    const onPointerDown = (e: MouseEvent) => {
      const root = rootRef.current;
      if (root && !root.contains(e.target as Node)) closeRef.current();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeRef.current();
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('blur', onBlur);
    };
  }, [open, rootRef, outside]);
}
