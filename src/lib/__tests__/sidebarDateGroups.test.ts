import { describe, expect, it } from 'vitest';
import {
  groupItemsByDateBucket,
  matchesDateRangeFilter,
  resolveDateBucket,
} from '../sidebarDateGroups';

describe('sidebarDateGroups', () => {
  // 2026-12-22 14:00:00 local time
  const now = new Date(2026, 11, 22, 14, 0, 0).getTime();
  const todayIso = new Date(2026, 11, 22, 9, 30, 0).toISOString();
  const yesterdayIso = new Date(2026, 11, 21, 18, 0, 0).toISOString();
  const threeDaysAgoIso = new Date(2026, 11, 19, 12, 0, 0).toISOString();
  const twoWeeksAgoIso = new Date(2026, 11, 5, 12, 0, 0).toISOString();
  const twoMonthsAgoIso = new Date(2026, 9, 10, 12, 0, 0).toISOString();

  it('classifies timestamps into today, yesterday, week, and earlier buckets', () => {
    expect(resolveDateBucket(todayIso, now)).toBe('today');
    expect(resolveDateBucket(yesterdayIso, now)).toBe('yesterday');
    expect(resolveDateBucket(threeDaysAgoIso, now)).toBe('week');
    expect(resolveDateBucket(twoWeeksAgoIso, now)).toBe('earlier');
    expect(resolveDateBucket(null, now)).toBe('earlier');
  });

  it('filters items by all, today, week (7 days), and month (30 days)', () => {
    expect(matchesDateRangeFilter(twoMonthsAgoIso, 'all', now)).toBe(true);
    expect(matchesDateRangeFilter(todayIso, 'today', now)).toBe(true);
    expect(matchesDateRangeFilter(yesterdayIso, 'today', now)).toBe(false);
    expect(matchesDateRangeFilter(threeDaysAgoIso, 'week', now)).toBe(true);
    expect(matchesDateRangeFilter(twoWeeksAgoIso, 'week', now)).toBe(false);
    expect(matchesDateRangeFilter(twoWeeksAgoIso, 'month', now)).toBe(true);
    expect(matchesDateRangeFilter(twoMonthsAgoIso, 'month', now)).toBe(false);
  });

  it('groups items with pinned first followed by chronological date buckets', () => {
    const items = [
      { id: 'old', updatedAt: twoWeeksAgoIso, pinned: false },
      { id: 'pinnedOld', updatedAt: twoMonthsAgoIso, pinned: true },
      { id: 'today', updatedAt: todayIso, pinned: false },
      { id: 'yesterday', updatedAt: yesterdayIso, pinned: false },
      { id: 'week', updatedAt: threeDaysAgoIso, pinned: false },
    ];
    const groups = groupItemsByDateBucket(items, {
      isPinned: (x) => x.pinned,
      getTimestamp: (x) => x.updatedAt,
      nowMs: now,
    });
    expect(groups.map((g) => g.bucket)).toEqual([
      'pinned',
      'today',
      'yesterday',
      'week',
      'earlier',
    ]);
    expect(groups[0].items.map((x) => x.id)).toEqual(['pinnedOld']);
    expect(groups[1].items.map((x) => x.id)).toEqual(['today']);
  });
});
