import { api, normalizeBellNotification } from './api';
import { listenEvent } from './bridge';
import { playWebbeeNotificationSound } from './notifications';
import { setBellUnseenForBadge } from './appBadge';
import { isPreviewRuntime } from './ui-helpers';
import type { BellNotification, BellSource } from '@imperal/ui-kit/shell';

export interface BellStateSnapshot {
  items: BellNotification[];
  unseen: number;
}

export type BellSyncEvent =
  | {
      action: 'added';
      item: BellNotification | null;
      unseen?: number;
    }
  | {
      action: 'seen';
      all: boolean;
      ids: string[];
      unseen?: number;
    };

function extractNumber(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.floor(v)) : undefined;
}

/**
 * Parse a `hub_notifications` payload emitted by Rust `hub_events.rs` from gateway SSE
 * `scope="notifications"` (`action="added" | "seen"`).
 */
export function parseBellSyncEvent(raw: unknown): BellSyncEvent | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const action = typeof r.action === 'string' ? r.action.trim().toLowerCase() : '';
  const data =
    r.data && typeof r.data === 'object' && !Array.isArray(r.data)
      ? (r.data as Record<string, unknown>)
      : r;
  const unseen = extractNumber(data.unseen);

  if (action === 'added') {
    const item = data.item ? normalizeBellNotification(data.item) : null;
    return { action: 'added', item, unseen };
  }
  if (action === 'seen') {
    const ids = Array.isArray(data.ids)
      ? data.ids
          .filter((x): x is string | number => typeof x === 'string' || typeof x === 'number')
          .map((x) => String(x).trim())
          .filter(Boolean)
      : [];
    const all = data.all === true || ids.length === 0;
    return { action: 'seen', all, ids, unseen };
  }
  return null;
}

function itemIdentityKey(item: BellNotification): string {
  const id = typeof item.id === 'string' ? item.id.trim() : '';
  if (id) return `id:${id}`;
  return `ts:${(item.timestamp || '').trim()}|${(item.title || item.message || '').trim().slice(0, 80)}`;
}

/**
 * Pure realtime reducer for centralized Notifications Bell cross-device sync.
 * Applies `added` and `seen` deltas immediately without requiring a full roundtrip.
 */
export function applyBellSyncEvent(
  prev: BellStateSnapshot,
  event: BellSyncEvent
): BellStateSnapshot {
  if (event.action === 'added') {
    let items = prev.items;
    if (event.item) {
      const incomingKey = itemIdentityKey(event.item);
      const filtered = prev.items.filter((existing) => itemIdentityKey(existing) !== incomingKey);
      items = [event.item, ...filtered];
    }
    const unseen =
      typeof event.unseen === 'number'
        ? event.unseen
        : event.item?.seen === false
          ? prev.unseen + 1
          : prev.unseen;
    return { items, unseen: Math.max(0, unseen) };
  }

  // action === 'seen'
  const idSet = new Set(event.ids);
  const items = prev.items.map((item) => {
    const matches =
      event.all || (typeof item.id === 'string' && item.id.trim().length > 0 && idSet.has(item.id.trim()));
    if (!matches || item.seen === true) return item;
    return { ...item, seen: true };
  });
  const computedUnseen = items.filter((item) => item.seen === false).length;
  const unseen =
    typeof event.unseen === 'number'
      ? event.unseen
      : event.all
        ? 0
        : computedUnseen;
  return { items, unseen: Math.max(0, unseen) };
}

/**
 * Subscribe directly to live gateway notification deltas (`added` / `seen`) and stream reconnects.
 * Keeps badge counts and read state synchronized across Desktop, Panel, Mobile and other devices.
 */
export function subscribeBellSync(handlers: {
  onEvent: (event: BellSyncEvent) => void;
  onReconnect?: () => void;
}): () => void {
  const off: Array<() => void> = [];
  let gone = false;

  const track = (p: Promise<() => void>) => {
    void p
      .then((fn) => {
        if (gone) fn();
        else off.push(fn);
      })
      .catch(() => {});
  };

  track(
    listenEvent<unknown>('hub_notifications', (payload) => {
      const parsed = parseBellSyncEvent(payload);
      if (parsed) {
        if (typeof parsed.unseen === 'number') {
          setBellUnseenForBadge(parsed.unseen);
        }
        handlers.onEvent(parsed);
      } else {
        handlers.onReconnect?.();
      }
    })
  );
  track(
    listenEvent<unknown>('hub_events_reconnect', () => {
      handlers.onReconnect?.();
    })
  );

  return () => {
    gone = true;
    off.forEach((fn) => fn());
    off.length = 0;
  };
}

/** Mark specific notification ids (or all notifications when omitted) as seen on gateway and sync OS badge. */
export async function markBellNotificationsSeen(ids?: string[]): Promise<{ ok: boolean; unseen?: number }> {
  const res = await api.markMyNotificationsSeen(ids);
  if (typeof res.unseen === 'number') {
    setBellUnseenForBadge(res.unseen);
  } else if (!ids || ids.length === 0) {
    setBellUnseenForBadge(0);
  }
  return res;
}

/** the bell on this desktop: the gateway's records (the panel's own), the Webbee sound, the count on the app's icon */
function subscribeBell(onChange: () => void): () => void {
  return subscribeBellSync({
    onEvent: () => onChange(),
    onReconnect: () => onChange(),
  });
}

export const desktopBellSource: BellSource = {
  list: (limit, options) => api.listMyNotifications(limit, options),
  markSeen: async () => {
    await markBellNotificationsSeen();
  },
  onNewArrived: () => void playWebbeeNotificationSound(),
  onUnseenChange: (n) => setBellUnseenForBadge(n),
  // the one bell (owner 12-18): a record added or seen on any device re-reads this bell at once (the stream reader's
  // hub_notifications); after a reconnect too, since frames may have been missed
  subscribe: subscribeBell,
  get enabled() {
    return !isPreviewRuntime();
  },
};

/** The home feed (kit 0.14.0): the same records as the bell, live, paged with before -- but quiet: no sound, no badge
 * and never marking anything seen (the bell does that). One object for the app's life, so the feed subscribes once. */
export const desktopFeedSource: BellSource = {
  list: (limit, options) => api.listMyNotifications(limit, options),
  markSeen: async () => undefined,
  subscribe: subscribeBell,
  get enabled() {
    return !isPreviewRuntime();
  },
};
