/**
 * Pure 60/120 FPS Chat Feed Window Virtualizer Engine (Master Spec v1.1 §8.3).
 *
 * Zero-dependency O(log N) prefix-sum virtualizer with:
 * - Dynamic measured height cache (keyed by stable item ID) + smart text-length height estimation
 * - Overscan window in pixels so rapid wheel/trackpad fling scrolling never flashes blank frames
 * - Forced-include anchor ID (pinned message / outline jump target) so jumping to a message
 *   1000 rows away always materializes it cleanly in the DOM
 * - Passthrough threshold (default 60 items) so short chats render natively with zero overhead
 * - Prepend scroll-anchor delta calculation for `loadOlder` upward pagination without viewport jump
 *
 * Designed to integrate 1:1 with Desktop's `ConversationsView` today and swap seamlessly to
 * `@imperal/ui-kit v0.24.0`'s `VirtualizedChatFeed` when published.
 */

export interface VirtualWindowInput {
  itemIds: readonly string[];
  /** Measured heights in px keyed by item ID. */
  measuredHeights: ReadonlyMap<string, number>;
  /** Fallback height estimator when an item has not been measured yet. */
  estimateHeight: (index: number, id: string) => number;
  /** Current container `scrollTop` in px. */
  scrollTop: number;
  /** Current container `clientHeight` in px. */
  viewportHeight: number;
  /** Extra px to keep mounted above and below the viewport (default 720px). */
  overscanPx?: number;
  /** Minimum item count before windowing activates (default 60). */
  virtualizeThreshold?: number;
  /** Vertical gap between items in px (Tailwind `gap-3` = 12px). */
  itemGapPx?: number;
  /** Optional item ID that MUST remain mounted (e.g. jump-to-pin / outline scroll target). */
  pinnedVisibleId?: string | null;
}

export interface VirtualWindowRange {
  virtualized: boolean;
  startIndex: number;
  endIndex: number;
  topSpacerPx: number;
  bottomSpacerPx: number;
  totalHeightPx: number;
  /** Ordered list of indices to mount (always contiguous except when pinnedVisibleId is far outside). */
  renderedIndices: number[];
}

export const DEFAULT_VIRTUALIZE_THRESHOLD = 60;
export const DEFAULT_OVERSCAN_PX = 720;
export const DEFAULT_ITEM_GAP_PX = 12;

/**
 * Estimates a chat message row height in px before first DOM measurement,
 * reducing scroll-bar drift and layout jump during initial render.
 */
export function estimateChatMessageHeight(opts: {
  textLength?: number;
  hasAttachments?: boolean;
  hasSteps?: boolean;
  technicalOnly?: boolean;
}): number {
  if (opts.technicalOnly) return 44;
  const len = Math.max(0, opts.textLength ?? 0);
  const approxLines = Math.max(1, Math.min(24, Math.ceil(len / 72)));
  let height = 42 + approxLines * 22;
  if (opts.hasAttachments) height += 180;
  if (opts.hasSteps) height += 36;
  return Math.max(48, Math.min(960, height));
}

/**
 * Builds cumulative top offsets (length `n + 1`) where `offsets[i]` is the top Y of item `i`
 * and `offsets[n]` is the total content height.
 */
export function buildVirtualOffsets(
  itemIds: readonly string[],
  measuredHeights: ReadonlyMap<string, number>,
  estimateHeight: (index: number, id: string) => number,
  itemGapPx = DEFAULT_ITEM_GAP_PX
): Float64Array {
  const n = itemIds.length;
  const offsets = new Float64Array(n + 1);
  let y = 0;
  for (let i = 0; i < n; i += 1) {
    offsets[i] = y;
    const id = itemIds[i];
    const measured = measuredHeights.get(id);
    const h =
      typeof measured === 'number' && Number.isFinite(measured) && measured > 0
        ? measured
        : Math.max(24, estimateHeight(i, id));
    y += h + (i < n - 1 ? itemGapPx : 0);
  }
  offsets[n] = y;
  return offsets;
}

function findFirstIndexAtOrAfter(offsets: Float64Array, n: number, targetY: number): number {
  if (n <= 0 || targetY <= 0) return 0;
  let lo = 0;
  let hi = n - 1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    // Item `mid` spans [offsets[mid], offsets[mid + 1]).
    if (offsets[mid + 1] <= targetY) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

/**
 * Computes the visible window of items plus overscan and spacers in O(log N) lookup time.
 */
export function computeVirtualWindow(input: VirtualWindowInput): VirtualWindowRange {
  const n = input.itemIds.length;
  const threshold = Math.max(1, input.virtualizeThreshold ?? DEFAULT_VIRTUALIZE_THRESHOLD);
  const gap = Math.max(0, input.itemGapPx ?? DEFAULT_ITEM_GAP_PX);

  if (n === 0) {
    return {
      virtualized: false,
      startIndex: 0,
      endIndex: -1,
      topSpacerPx: 0,
      bottomSpacerPx: 0,
      totalHeightPx: 0,
      renderedIndices: [],
    };
  }

  if (n <= threshold) {
    const renderedIndices = new Array<number>(n);
    for (let i = 0; i < n; i += 1) renderedIndices[i] = i;
    return {
      virtualized: false,
      startIndex: 0,
      endIndex: n - 1,
      topSpacerPx: 0,
      bottomSpacerPx: 0,
      totalHeightPx: 0,
      renderedIndices,
    };
  }

  const offsets = buildVirtualOffsets(input.itemIds, input.measuredHeights, input.estimateHeight, gap);
  const totalHeightPx = offsets[n];
  const viewportHeight = Math.max(200, input.viewportHeight || 720);
  const overscanPx = Math.max(0, input.overscanPx ?? DEFAULT_OVERSCAN_PX);
  const clampedScrollTop = Math.max(0, Math.min(input.scrollTop, Math.max(0, totalHeightPx - viewportHeight)));

  const minY = Math.max(0, clampedScrollTop - overscanPx);
  const maxY = Math.min(totalHeightPx, clampedScrollTop + viewportHeight + overscanPx);

  let startIndex = findFirstIndexAtOrAfter(offsets, n, minY);
  let endIndex = findFirstIndexAtOrAfter(offsets, n, maxY);

  // Always include the newest 4 items when near bottom so streaming/live turn never clips.
  if (clampedScrollTop + viewportHeight >= totalHeightPx - 160) {
    endIndex = n - 1;
  }

  startIndex = Math.max(0, Math.min(startIndex, n - 1));
  endIndex = Math.max(startIndex, Math.min(endIndex, n - 1));

  // If a jump target ID is requested, expand or materialize it so scrollToChatMessage succeeds.
  const pinnedId = (input.pinnedVisibleId || '').trim();
  let extraIndex = -1;
  if (pinnedId) {
    const foundIdx = input.itemIds.indexOf(pinnedId);
    if (foundIdx >= 0 && (foundIdx < startIndex || foundIdx > endIndex)) {
      if (Math.abs(foundIdx - startIndex) <= 10) {
        startIndex = Math.min(startIndex, foundIdx);
      } else if (Math.abs(foundIdx - endIndex) <= 10) {
        endIndex = Math.max(endIndex, foundIdx);
      } else {
        extraIndex = foundIdx;
      }
    }
  }

  const renderedIndices: number[] = [];
  if (extraIndex >= 0 && extraIndex < startIndex) {
    renderedIndices.push(extraIndex);
  }
  for (let i = startIndex; i <= endIndex; i += 1) {
    renderedIndices.push(i);
  }
  if (extraIndex >= 0 && extraIndex > endIndex) {
    renderedIndices.push(extraIndex);
  }

  const topSpacerPx = Math.max(0, Math.round(offsets[startIndex]));
  const bottomSpacerPx = Math.max(0, Math.round(totalHeightPx - offsets[endIndex + 1]));

  return {
    virtualized: true,
    startIndex,
    endIndex,
    topSpacerPx,
    bottomSpacerPx,
    totalHeightPx: Math.round(totalHeightPx),
    renderedIndices,
  };
}

/**
 * Computes the exact scroll offset Y of an item by ID using measured + estimated heights,
 * enabling instant jump-to-pin / jump-to-outline even for unmounted off-screen messages.
 */
export function computeItemScrollOffset(
  itemIds: readonly string[],
  targetId: string,
  measuredHeights: ReadonlyMap<string, number>,
  estimateHeight: (index: number, id: string) => number,
  itemGapPx = DEFAULT_ITEM_GAP_PX
): number | null {
  const idx = itemIds.indexOf(targetId);
  if (idx < 0) return null;
  const offsets = buildVirtualOffsets(itemIds, measuredHeights, estimateHeight, itemGapPx);
  return Math.round(offsets[idx]);
}

/**
 * Computes the `scrollTop` delta required after prepending older messages (`loadOlder`)
 * so the user's current reading position stays rock-solid without jumping.
 */
export function computePrependScrollDelta(
  prevScrollHeight: number,
  nextScrollHeight: number
): number {
  const delta = nextScrollHeight - prevScrollHeight;
  return Number.isFinite(delta) && delta > 0 ? delta : 0;
}
