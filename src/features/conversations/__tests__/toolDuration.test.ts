import { describe, expect, it } from 'vitest';
import { toolDurationMs } from '../toolDuration';

describe('toolDurationMs (owner 12-15: a step is shown with its call time)', () => {
  it('takes the time the executor measured, not the gap between two frames', () => {
    // the request frame came 1560 s before the done frame; the call itself ran 40 ms
    const started = 1_000_000;
    expect(toolDurationMs(40, started, started + 1_560_000)).toBe(40);
  });

  it('a zero-length call is 0, not the gap', () => {
    expect(toolDurationMs(0, 5, 100_000)).toBe(0);
  });

  it('falls back to the gap only when the executor sent no time', () => {
    expect(toolDurationMs(undefined, 1_000, 3_500)).toBe(2_500);
    expect(toolDurationMs(null, 1_000, 3_500)).toBe(2_500);
  });

  it('a bad reported value is not taken', () => {
    expect(toolDurationMs(-5, 1_000, 2_000)).toBe(1_000);
    expect(toolDurationMs(Number.NaN, 1_000, 2_000)).toBe(1_000);
  });

  it('no time at all is no time', () => {
    expect(toolDurationMs(undefined, undefined, 2_000)).toBeUndefined();
  });
});
