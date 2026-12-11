import { describe, expect, it, vi } from 'vitest';
import {
  beginGlobalLoading,
  getGlobalLoadingCount,
  trackGlobalLoading,
} from '../globalLoading';

describe('globalLoading dynamic progress tracker', () => {
  it('tracks concurrent foreground requests and returns to zero cleanly', async () => {
    expect(getGlobalLoadingCount()).toBe(0);

    const endA = beginGlobalLoading();
    expect(getGlobalLoadingCount()).toBe(1);

    const endB = beginGlobalLoading();
    expect(getGlobalLoadingCount()).toBe(2);

    // Calling finish twice must be idempotent
    endA();
    endA();
    expect(getGlobalLoadingCount()).toBe(1);

    endB();
    expect(getGlobalLoadingCount()).toBe(0);

    const result = await trackGlobalLoading(Promise.resolve('ok'));
    expect(result).toBe('ok');
    expect(getGlobalLoadingCount()).toBe(0);
  });

  it('auto-releases stuck loading tokens after the safety timeout so the bar never spins forever', () => {
    vi.useFakeTimers();
    try {
      const endStuck = beginGlobalLoading();
      expect(getGlobalLoadingCount()).toBe(1);

      vi.advanceTimersByTime(21_000);
      expect(getGlobalLoadingCount()).toBe(0);

      // Late manual release after auto-timeout stays clamped at 0
      endStuck();
      expect(getGlobalLoadingCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
