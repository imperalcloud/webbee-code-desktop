import { useEffect, useRef, type RefObject } from 'react';

/**
 * One rule for every feed (owner 12-13: chats opened in the middle or at the top): a feed opens on its last
 * message and stays there while its content grows (long answers, code, images that render late); scrolling up to
 * read lets you be - coming back near the bottom pins it again. `resetKey` = which conversation is open.
 */
const NEAR_BOTTOM_PX = 80;

export function useStickToBottom(scrollRef: RefObject<HTMLElement | null>, resetKey: unknown, enabled = true): void {
  const pinnedRef = useRef(true);

  // a different conversation: start at the bottom
  useEffect(() => {
    pinnedRef.current = true;
    const el = scrollRef.current;
    if (el && enabled) el.scrollTop = el.scrollHeight;
  }, [resetKey, enabled, scrollRef]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !enabled) return;
    const onScroll = () => {
      pinnedRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM_PX;
    };
    const pin = () => {
      if (pinnedRef.current) el.scrollTop = el.scrollHeight;
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    // the content grows in place (streaming, markdown, images): follow it while pinned
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(pin) : null;
    const observe = () => {
      ro?.disconnect();
      ro?.observe(el);
      for (const child of Array.from(el.children)) ro?.observe(child);
    };
    observe();
    const mo = typeof MutationObserver !== 'undefined' ? new MutationObserver(() => { observe(); pin(); }) : null;
    mo?.observe(el, { childList: true, subtree: true, characterData: true });
    pin();
    return () => {
      el.removeEventListener('scroll', onScroll);
      ro?.disconnect();
      mo?.disconnect();
    };
  }, [scrollRef, enabled, resetKey]);
}
