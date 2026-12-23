export type DateRangeFilter = 'all' | 'today' | 'week' | 'month';

export type DateBucketKey = 'pinned' | 'today' | 'yesterday' | 'week' | 'earlier';

/**
 * Resolve a conversation/agent timestamp into a clean human date bucket
 * relative to `nowMs` (default: Date.now()).
 */
export function resolveDateBucket(
  isoOrMs: string | number | null | undefined,
  nowMs: number = Date.now()
): DateBucketKey {
  if (isoOrMs === null || isoOrMs === undefined || isoOrMs === '') return 'earlier';
  const ts = typeof isoOrMs === 'number' ? isoOrMs : Date.parse(isoOrMs);
  if (!Number.isFinite(ts)) return 'earlier';

  const now = new Date(nowMs);
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfYesterday = startOfToday - 86_400_000;
  const startOfWeek = startOfToday - 6 * 86_400_000;

  if (ts >= startOfToday) return 'today';
  if (ts >= startOfYesterday) return 'yesterday';
  if (ts >= startOfWeek) return 'week';
  return 'earlier';
}

/**
 * Check whether an ISO date or epoch ms falls inside the selected sidebar date filter.
 * Pinned items always pass 'all', and when a date filter is active we check their timestamp.
 */
export function matchesDateRangeFilter(
  isoOrMs: string | number | null | undefined,
  filter: DateRangeFilter,
  nowMs: number = Date.now()
): boolean {
  if (filter === 'all') return true;
  if (isoOrMs === null || isoOrMs === undefined || isoOrMs === '') return false;
  const ts = typeof isoOrMs === 'number' ? isoOrMs : Date.parse(isoOrMs);
  if (!Number.isFinite(ts)) return false;

  const now = new Date(nowMs);
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (filter === 'today') return ts >= startOfToday;
  if (filter === 'week') return ts >= startOfToday - 6 * 86_400_000;
  if (filter === 'month') return ts >= startOfToday - 29 * 86_400_000;
  return true;
}

export interface GroupedByDateBucket<T> {
  bucket: DateBucketKey;
  items: T[];
}

const BUCKET_ORDER: DateBucketKey[] = ['pinned', 'today', 'yesterday', 'week', 'earlier'];

/**
 * Group a list of sidebar items into clean date sections, keeping pinned items first.
 */
export function groupItemsByDateBucket<T>(
  items: T[],
  opts: {
    isPinned?: (item: T) => boolean;
    getTimestamp: (item: T) => string | number | null | undefined;
    nowMs?: number;
  }
): Array<GroupedByDateBucket<T>> {
  const nowMs = opts.nowMs ?? Date.now();
  const map = new Map<DateBucketKey, T[]>();
  for (const item of items) {
    const key: DateBucketKey = opts.isPinned?.(item)
      ? 'pinned'
      : resolveDateBucket(opts.getTimestamp(item), nowMs);
    const list = map.get(key);
    if (list) list.push(item);
    else map.set(key, [item]);
  }
  const result: Array<GroupedByDateBucket<T>> = [];
  for (const bucket of BUCKET_ORDER) {
    const list = map.get(bucket);
    if (list && list.length > 0) {
      result.push({ bucket, items: list });
    }
  }
  return result;
}
