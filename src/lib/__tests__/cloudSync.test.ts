import { describe, expect, it } from 'vitest';
import { combineSync } from '../../components/CloudSyncBadge';

describe('one cloud sync state for Coworking (owner 12-12)', () => {
  it('is synced only when every store is, and shows the first reason otherwise', () => {
    expect(combineSync([{ mode: 'cloud' }, { mode: 'cloud' }])).toEqual({ mode: 'cloud', error: null });
    expect(
      combineSync([{ mode: 'cloud' }, { mode: 'error', error: 'Projects and sharing are not reachable right now' }])
    ).toEqual({ mode: 'error', error: 'Projects and sharing are not reachable right now' });
    expect(combineSync([{ mode: null }, { mode: 'cloud' }])).toEqual({ mode: null, error: null });
  });
});
