import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createDataPlanePauseController } from '@imperal/ui-kit/workspace';
import {
  computeItemScrollOffset,
  computeVirtualWindow,
  type VirtualWindowRange,
} from '../lib/chatVirtualWindow';

export interface VirtualizedChatFeedWindowProps<T> {
  items: readonly T[];
  getItemId: (item: T, index: number) => string;
  estimateItemHeight: (item: T, index: number) => number;
  renderItem: (item: T, index: number) => React.ReactNode;
  scrollEl: HTMLElement | null;
  /** Optional item ID forced into the mounted window (e.g. jump-to-pin / outline scroll target). */
  pinnedVisibleId?: string | null;
  /** Minimum item count before virtualization activates (default 60). */
  virtualizeThreshold?: number;
  /** Extra viewport overscan in px above and below visible band (default 720px). */
  overscanPx?: number;
  /** Vertical gap between rows in px (matches CHAT_FEED gap-3 = 12px). */
  itemGapPx?: number;
  /** Reset height measurements when switching conversations. */
  resetKey?: string | null;
  /** Optional imperative jump helper registered with parent view. */
  onRegisterJumpOffset?: (fn: ((targetId: string) => number | null) | null) => void;
  /** Fires true during active scroll and false once scroll settles (tdesktop Data Plane pause). */
  onPauseDataPlane?: (paused: boolean) => void;
  /** Fires with the currently visible item index range for prioritized File Bus media prefetching. */
  onVisibleRangeChange?: (range: { startIndex: number; endIndex: number }) => void;
}

/**
 * 60/120 FPS Chat Feed Window Virtualizer component for Desktop (`ConversationsView`).
 *
 * - Below `virtualizeThreshold` (60 items): passes through directly with zero extra DOM wrappers.
 * - Above threshold: renders only visible rows + overscan with `ResizeObserver` height caching
 *   and top/bottom spacer elements so 1,000+ message threads keep DOM node count bounded (< 40).
 * - Designed to swap 1:1 to `@imperal/ui-kit v0.24.0`'s `VirtualizedChatFeed` when published.
 */
export function VirtualizedChatFeedWindow<T>({
  items,
  getItemId,
  estimateItemHeight,
  renderItem,
  scrollEl,
  pinnedVisibleId = null,
  virtualizeThreshold = 60,
  overscanPx = 720,
  itemGapPx = 12,
  resetKey = null,
  onRegisterJumpOffset,
  onPauseDataPlane,
  onVisibleRangeChange,
}: VirtualizedChatFeedWindowProps<T>): React.ReactElement {
  const measuredHeightsRef = useRef<Map<string, number>>(new Map());
  const rowNodesRef = useRef<Map<string, HTMLElement>>(new Map());
  const resizeObserverRef = useRef<ResizeObserver | null>(null);
  const rafRef = useRef<number | null>(null);
  const onPauseDataPlaneRef = useRef(onPauseDataPlane);
  onPauseDataPlaneRef.current = onPauseDataPlane;
  const onVisibleRangeChangeRef = useRef(onVisibleRangeChange);
  onVisibleRangeChangeRef.current = onVisibleRangeChange;
  const lastRangeRef = useRef<{ startIndex: number; endIndex: number } | null>(null);
  const [measureRev, setMeasureRev] = useState(0);
  const [viewport, setViewport] = useState<{ scrollTop: number; height: number }>({
    scrollTop: 0,
    height: 800,
  });

  // Clear measured heights when switching conversations so stale IDs never accumulate.
  useEffect(() => {
    measuredHeightsRef.current.clear();
    rowNodesRef.current.clear();
    lastRangeRef.current = null;
    setMeasureRev((v) => v + 1);
  }, [resetKey]);

  // Track scroll container scrollTop & clientHeight via passive scroll listener + ResizeObserver,
  // and pause background Data Plane media fetches during active scroll via @imperal/ui-kit v0.24.0.
  useEffect(() => {
    if (!scrollEl) return;

    const pauseCtrl = createDataPlanePauseController((paused) => {
      onPauseDataPlaneRef.current?.(paused);
    }, 180);

    const syncViewport = () => {
      const nextTop = scrollEl.scrollTop;
      const nextH = scrollEl.clientHeight || 800;
      setViewport((prev) =>
        Math.abs(prev.scrollTop - nextTop) < 8 && Math.abs(prev.height - nextH) < 4
          ? prev
          : { scrollTop: nextTop, height: nextH }
      );
    };

    const scheduleSync = () => {
      if (rafRef.current !== null) return;
      rafRef.current = window.requestAnimationFrame(() => {
        rafRef.current = null;
        syncViewport();
      });
    };

    const handleScroll = () => {
      pauseCtrl.notifyActivity();
      scheduleSync();
    };

    syncViewport();
    scrollEl.addEventListener('scroll', handleScroll, { passive: true });

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(scheduleSync);
      ro.observe(scrollEl);
    }

    return () => {
      scrollEl.removeEventListener('scroll', handleScroll);
      ro?.disconnect();
      pauseCtrl.dispose();
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [scrollEl]);

  // Shared ResizeObserver for dynamic row height measurement (markdown, code blocks, images).
  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      let changed = false;
      for (const entry of entries) {
        const el = entry.target as HTMLElement;
        const id = el.dataset.virtualRowId;
        if (!id) continue;
        const h = Math.round(entry.contentRect.height || el.offsetHeight || 0);
        if (h > 0 && measuredHeightsRef.current.get(id) !== h) {
          measuredHeightsRef.current.set(id, h);
          changed = true;
        }
      }
      if (changed) {
        setMeasureRev((v) => v + 1);
      }
    });
    resizeObserverRef.current = ro;
    for (const el of rowNodesRef.current.values()) {
      ro.observe(el);
    }
    return () => {
      ro.disconnect();
      resizeObserverRef.current = null;
    };
  }, []);

  const itemIds = useMemo(
    () => items.map((item, idx) => getItemId(item, idx)),
    [items, getItemId]
  );

  const estimateByIndex = useCallback(
    (index: number) => {
      const item = items[index];
      if (!item) return 88;
      return estimateItemHeight(item, index);
    },
    [items, estimateItemHeight]
  );

  // Register exact offset resolver so parent jump-to-message can jump to off-screen virtual items.
  useEffect(() => {
    if (!onRegisterJumpOffset) return;
    onRegisterJumpOffset((targetId: string) =>
      computeItemScrollOffset(
        itemIds,
        targetId,
        measuredHeightsRef.current,
        estimateByIndex,
        itemGapPx
      )
    );
    return () => {
      onRegisterJumpOffset(null);
    };
  }, [onRegisterJumpOffset, itemIds, estimateByIndex, itemGapPx]);

  const windowRange: VirtualWindowRange = useMemo(
    () =>
      computeVirtualWindow({
        itemIds,
        measuredHeights: measuredHeightsRef.current,
        estimateHeight: estimateByIndex,
        scrollTop: viewport.scrollTop,
        viewportHeight: viewport.height,
        overscanPx,
        virtualizeThreshold,
        itemGapPx,
        pinnedVisibleId,
      }),
    // measureRev intentionally invalidates memo when ResizeObserver records refined heights
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      itemIds,
      estimateByIndex,
      viewport.scrollTop,
      viewport.height,
      overscanPx,
      virtualizeThreshold,
      itemGapPx,
      pinnedVisibleId,
      measureRev,
    ]
  );

  // Notify parent when visible index range changes so Data Plane can prefetch visible media.
  useEffect(() => {
    if (items.length === 0) return;
    const prev = lastRangeRef.current;
    if (
      prev &&
      prev.startIndex === windowRange.startIndex &&
      prev.endIndex === windowRange.endIndex
    ) {
      return;
    }
    const next = { startIndex: windowRange.startIndex, endIndex: windowRange.endIndex };
    lastRangeRef.current = next;
    onVisibleRangeChangeRef.current?.(next);
  }, [items.length, windowRange.startIndex, windowRange.endIndex]);

  const bindRowRef = useCallback((id: string) => {
    return (node: HTMLDivElement | null) => {
      const prev = rowNodesRef.current.get(id);
      if (prev && prev !== node) {
        resizeObserverRef.current?.unobserve(prev);
        rowNodesRef.current.delete(id);
      }
      if (node) {
        rowNodesRef.current.set(id, node);
        resizeObserverRef.current?.observe(node);
        const h = Math.round(node.offsetHeight || 0);
        if (h > 0 && measuredHeightsRef.current.get(id) !== h) {
          measuredHeightsRef.current.set(id, h);
        }
      }
    };
  }, []);

  // Fast passthrough for short conversations (< 60 messages) — zero layout/DOM change
  useLayoutEffect(() => {
    if (!windowRange.virtualized) return;
    let changed = false;
    for (const [id, el] of rowNodesRef.current.entries()) {
      const h = Math.round(el.offsetHeight || 0);
      if (h > 0 && measuredHeightsRef.current.get(id) !== h) {
        measuredHeightsRef.current.set(id, h);
        changed = true;
      }
    }
    if (changed) {
      setMeasureRev((v) => v + 1);
    }
  }, [windowRange.virtualized, windowRange.startIndex, windowRange.endIndex]);

  if (!windowRange.virtualized) {
    return (
      <>
        {items.map((item, idx) => (
          <React.Fragment key={itemIds[idx] || String(idx)}>
            {renderItem(item, idx)}
          </React.Fragment>
        ))}
      </>
    );
  }

  return (
    <>
      {windowRange.topSpacerPx > 0 && (
        <div
          aria-hidden="true"
          data-testid="chat-virtual-top-spacer"
          style={{ height: `${windowRange.topSpacerPx}px`, flexShrink: 0 }}
        />
      )}
      {windowRange.renderedIndices.map((idx) => {
        const item = items[idx];
        const id = itemIds[idx] || String(idx);
        return (
          <div
            key={id}
            ref={bindRowRef(id)}
            data-virtual-row-id={id}
            style={{ contain: 'layout style' }}
          >
            {renderItem(item, idx)}
          </div>
        );
      })}
      {windowRange.bottomSpacerPx > 0 && (
        <div
          aria-hidden="true"
          data-testid="chat-virtual-bottom-spacer"
          style={{ height: `${windowRange.bottomSpacerPx}px`, flexShrink: 0 }}
        />
      )}
    </>
  );
}
