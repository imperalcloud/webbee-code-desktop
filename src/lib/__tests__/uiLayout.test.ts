import { describe, expect, it } from 'vitest';
import { HISTORY_WIDTH, UI_SCALE, clampHistoryWidth, clampUiScale, stepUiScale, zoomKeyDirection } from '../uiLayout';

describe('interface scale and sidebar width', () => {
  it('scale stays within bounds on the 0.05 grid', () => {
    expect([clampUiScale(1.2345), clampUiScale(9), clampUiScale(0.1), clampUiScale('x'), clampUiScale(undefined)])
      .toEqual([1.25, UI_SCALE.max, UI_SCALE.min, 1, 1]);
  });

  it('⌘+ / ⌘- step by 5%, ⌘0 resets, the ends hold', () => {
    expect([stepUiScale(1, 1), stepUiScale(1, -1), stepUiScale(1.3, 0)]).toEqual([1.05, 0.95, 1]);
    expect([stepUiScale(UI_SCALE.max, 1), stepUiScale(UI_SCALE.min, -1)]).toEqual([UI_SCALE.max, UI_SCALE.min]);
  });

  it('sidebar width stays within bounds on the 8 px grid', () => {
    expect([clampHistoryWidth(300), clampHistoryWidth(1000), clampHistoryWidth(10), clampHistoryWidth(NaN)])
      .toEqual([304, HISTORY_WIDTH.max, HISTORY_WIDTH.min, HISTORY_WIDTH.default]);
  });

  it('only ⌘ or Ctrl with = + - 0 are zoom keys', () => {
    const k = (key: string, mod: Partial<{ metaKey: boolean; ctrlKey: boolean; altKey: boolean }> = { metaKey: true }) =>
      zoomKeyDirection({ key, metaKey: false, ctrlKey: false, altKey: false, ...mod });
    expect([k('='), k('+'), k('-'), k('0'), k('b'), k('=', {}), k('=', { metaKey: true, altKey: true }), k('-', { ctrlKey: true })])
      .toEqual([1, 1, -1, 0, null, null, null, -1]);
  });
});
