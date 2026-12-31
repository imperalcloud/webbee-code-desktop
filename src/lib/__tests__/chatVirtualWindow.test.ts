import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  computeItemScrollOffset,
  computePrependScrollDelta,
  computeVirtualWindow,
  estimateChatMessageHeight,
} from '../chatVirtualWindow';
import {
  createDataPlaneScrollGuard,
  resetMediaCacheBridgeForTests,
  setMediaDataPlanePaused,
} from '../mediaCache';

describe('chatVirtualWindow (60/120 FPS O(log N) prefix-sum virtualizer)', () => {
  it('passes through short chats (< threshold) without virtualization overhead', () => {
    const ids = Array.from({ length: 25 }, (_, i) => `m_${i}`);
    const range = computeVirtualWindow({
      itemIds: ids,
      measuredHeights: new Map(),
      estimateHeight: () => 88,
      scrollTop: 0,
      viewportHeight: 800,
      virtualizeThreshold: 60,
    });

    expect(range.virtualized).toBe(false);
    expect(range.startIndex).toBe(0);
    expect(range.endIndex).toBe(24);
    expect(range.topSpacerPx).toBe(0);
    expect(range.bottomSpacerPx).toBe(0);
    expect(range.renderedIndices).toHaveLength(25);
  });

  it('windows a 1,000-message chat to a bounded DOM slice with accurate top/bottom spacers', () => {
    const ids = Array.from({ length: 1000 }, (_, i) => `m_${i}`);
    const measured = new Map<string, number>([
      ['m_500', 220],
      ['m_501', 140],
    ]);
    const range = computeVirtualWindow({
      itemIds: ids,
      measuredHeights: measured,
      estimateHeight: () => 100,
      scrollTop: 50_000,
      viewportHeight: 800,
      overscanPx: 400,
      virtualizeThreshold: 60,
      itemGapPx: 12,
    });

    expect(range.virtualized).toBe(true);
    expect(range.renderedIndices.length).toBeLessThan(30);
    expect(range.renderedIndices.length).toBeGreaterThan(8);
    expect(range.topSpacerPx).toBeGreaterThan(45_000);
    expect(range.bottomSpacerPx).toBeGreaterThan(45_000);
    expect(range.totalHeightPx).toBeGreaterThan(100_000);
  });

  it('always materializes a distant pinnedVisibleId target (jump-to-pin / outline)', () => {
    const ids = Array.from({ length: 400 }, (_, i) => `m_${i}`);
    const range = computeVirtualWindow({
      itemIds: ids,
      measuredHeights: new Map(),
      estimateHeight: () => 90,
      scrollTop: 30_000,
      viewportHeight: 700,
      overscanPx: 300,
      pinnedVisibleId: 'm_5',
    });

    expect(range.virtualized).toBe(true);
    expect(range.renderedIndices).toContain(5);
    expect(range.renderedIndices[0]).toBe(5);
  });

  it('computes exact jump offset and prepend scroll delta without NaN/negative values', () => {
    const ids = ['a', 'b', 'c', 'd'];
    const measured = new Map<string, number>([
      ['a', 100],
      ['b', 250],
    ]);
    const offC = computeItemScrollOffset(ids, 'c', measured, () => 80, 12);
    // a (100) + gap (12) + b (250) + gap (12) = 374
    expect(offC).toBe(374);
    expect(computeItemScrollOffset(ids, 'missing', measured, () => 80, 12)).toBeNull();

    expect(computePrependScrollDelta(2000, 3450)).toBe(1450);
    expect(computePrependScrollDelta(3000, 2900)).toBe(0);
    expect(
      estimateChatMessageHeight({ textLength: 120, hasAttachments: true, hasSteps: true })
    ).toBeGreaterThan(250);
  });
});

describe('mediaCache DataPlaneScrollGuard (tdesktop pause-on-scroll)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetMediaCacheBridgeForTests();
  });

  it('pauses Data Plane immediately on scroll tick and resumes after idleMs', async () => {
    const transitions: boolean[] = [];
    const guard = createDataPlaneScrollGuard({
      idleMs: 180,
      onPauseChange: (paused) => {
        transitions.push(paused);
      },
    });

    guard.notifyActivity();
    guard.notifyActivity();
    expect(guard.isPaused()).toBe(true);
    expect(transitions).toEqual([true]);

    vi.advanceTimersByTime(100);
    guard.notifyActivity();
    vi.advanceTimersByTime(100);
    expect(guard.isPaused()).toBe(true);

    vi.advanceTimersByTime(100);
    expect(guard.isPaused()).toBe(false);
    expect(transitions).toEqual([true, false]);

    guard.dispose();
    expect(await setMediaDataPlanePaused(true)).toBe(true);
    expect(await setMediaDataPlanePaused(false)).toBe(false);
    vi.useRealTimers();
  });
});
