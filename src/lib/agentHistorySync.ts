/**
 * Full Agent & Conversation History Sync (Local-First Device Persistence).
 *
 * Guarantees:
 * 1. Startup hydration NEVER overwrites per-user SQLite with the compacted
 *    (up to 2-item) `localStorage` mirror.
 * 2. Full history for every agent/chat is downloaded once from the Gateway
 *    into the device's per-user SQLite DB (`before_seq` pagination down to seq 1)
 *    and thereafter only extended incrementally (`after_seq`).
 * 3. Local Desktop agent tabs backfill and merge their cloud history into their
 *    timeline without losing rich local tool/status items.
 */

import type { AgentTimelineItem, ConversationMessage } from '@imperal/ui-kit/work';
import {
  cloudMessagesToTimeline,
  type AgentSessionRuntimeState,
} from '../features/conversations/agentSessionsStore';
import {
  computeMaxLoadedSeq,
  computeMinLoadedSeq,
  type ConversationMessagesPagePayload,
} from './conversationHistoryPagination';
import {
  localMessageToUi,
  mergeMessagesDeduplicated,
  uiMessageToLocal,
  type HydratedConversationMessage,
  type LocalDbClient,
} from './localDb';

const MAX_TIMELINE_ITEMS = 5000;
const DEFAULT_BACKFILL_PAGE_SIZE = 200;
const DEFAULT_MAX_BACKFILL_PAGES = 50;

function normalizeTextKey(text: string | undefined): string {
  return (text || '').replace(/\s+/g, ' ').trim();
}

function toTimestampMs(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const asNum = Number(value);
    if (Number.isFinite(asNum)) return asNum;
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return 0;
}

function isTimelineItemTruncatedMirror(item: AgentTimelineItem): boolean {
  const txt = typeof item.text === 'string' ? item.text : '';
  return txt.endsWith('…') && txt.length >= 190;
}

/**
 * Merges two timelines for the same local agent session (e.g. full SQLite timeline
 * vs compacted `localStorage` mirror + live items) without losing history or replacing
 * full items with truncated copies.
 */
export function mergeAgentTimelines(
  sqliteTimeline: readonly AgentTimelineItem[],
  memoryTimeline: readonly AgentTimelineItem[]
): AgentTimelineItem[] {
  if (sqliteTimeline.length === 0) return [...memoryTimeline].slice(-MAX_TIMELINE_ITEMS);
  if (memoryTimeline.length === 0) return [...sqliteTimeline].slice(-MAX_TIMELINE_ITEMS);

  const byId = new Map<string, AgentTimelineItem>();
  const byServerId = new Map<string, string>();
  const orderedIds: string[] = [];

  const insert = (item: AgentTimelineItem, preferIncoming: boolean) => {
    const sid = typeof item.serverId === 'string' && item.serverId.trim() ? item.serverId.trim() : '';
    const existingKey = (sid && byServerId.get(sid)) || (byId.has(item.id) ? item.id : '');
    if (!existingKey) {
      byId.set(item.id, item);
      if (sid) byServerId.set(sid, item.id);
      orderedIds.push(item.id);
      return;
    }
    const prev = byId.get(existingKey)!;
    const prevTrunc = isTimelineItemTruncatedMirror(prev);
    const incTrunc = isTimelineItemTruncatedMirror(item);
    const prevLen = (prev.text || '').length;
    const incLen = (item.text || '').length;

    const takeIncoming =
      (prevTrunc && !incTrunc) ||
      (!incTrunc && incLen > prevLen) ||
      (preferIncoming && !incTrunc && incLen >= prevLen);

    if (takeIncoming) {
      byId.set(existingKey, {
        ...prev,
        ...item,
        id: existingKey,
        serverId: item.serverId || prev.serverId,
      });
    } else if (sid && !prev.serverId) {
      byId.set(existingKey, { ...prev, serverId: sid });
      byServerId.set(sid, existingKey);
    }
  };

  for (const item of sqliteTimeline) insert(item, false);
  for (const item of memoryTimeline) insert(item, true);

  const merged = orderedIds.map((id) => byId.get(id)!).filter(Boolean);
  merged.sort((a, b) => toTimestampMs(a.timestamp) - toTimestampMs(b.timestamp));
  return merged.slice(-MAX_TIMELINE_ITEMS);
}

/**
 * Merges hydrated SQLite agent sessions into current React state.
 * Never discards SQLite history when `memorySessions` was seeded from the
 * compacted `localStorage` mirror (which can shrink down to 2 items).
 */
export function mergeHydratedAgentSessions(
  sqliteSessions: readonly AgentSessionRuntimeState[],
  memorySessions: readonly AgentSessionRuntimeState[]
): AgentSessionRuntimeState[] {
  if (sqliteSessions.length === 0) return [...memorySessions];
  if (memorySessions.length === 0) return [...sqliteSessions];

  const byId = new Map<string, AgentSessionRuntimeState>();
  const order: string[] = [];

  for (const s of memorySessions) {
    byId.set(s.id, s);
    order.push(s.id);
  }

  for (const sql of sqliteSessions) {
    const mem = byId.get(sql.id);
    if (!mem) {
      byId.set(sql.id, sql);
      order.push(sql.id);
      continue;
    }
    const mergedTimeline = mergeAgentTimelines(sql.timeline, mem.timeline);
    const mergedTotals =
      (sql.totals?.steps ?? 0) > (mem.totals?.steps ?? 0) ||
      (sql.totals?.tokens ?? 0) > (mem.totals?.tokens ?? 0)
        ? sql.totals
        : mem.totals ?? sql.totals;
    byId.set(sql.id, {
      ...sql,
      ...mem,
      timeline: mergedTimeline,
      todos: mem.todos.length > 0 ? mem.todos : sql.todos,
      totals: mergedTotals,
      activeRunId: mem.activeRunId || sql.activeRunId,
      conversationId: mem.conversationId || sql.conversationId,
      remoteSessionId: mem.remoteSessionId || sql.remoteSessionId,
      joinProject: mem.joinProject ?? sql.joinProject,
      updatedAt:
        (mem.updatedAt || '') >= (sql.updatedAt || '')
          ? mem.updatedAt || sql.updatedAt
          : sql.updatedAt,
    });
  }

  return order.map((id) => byId.get(id)!).filter(Boolean);
}

/**
 * Merges cloud conversation/thread messages into an existing local Desktop agent timeline
 * without duplicating messages that already exist locally and without stripping rich
 * local tool/status/note items.
 */
export function mergeCloudMessagesIntoAgentTimeline(
  existingTimeline: readonly AgentTimelineItem[],
  cloudMessages: readonly ConversationMessage[]
): AgentTimelineItem[] {
  const cloudItems = cloudMessagesToTimeline([...cloudMessages]);
  if (cloudItems.length === 0) return [...existingTimeline].slice(-MAX_TIMELINE_ITEMS);
  if (existingTimeline.length === 0) return cloudItems.slice(-MAX_TIMELINE_ITEMS);

  const existingByServerId = new Map<string, number>();
  const existingByRoleText = new Map<string, number>();
  const result: AgentTimelineItem[] = [...existingTimeline];

  for (let i = 0; i < result.length; i += 1) {
    const item = result[i];
    if (item.serverId) existingByServerId.set(item.serverId, i);
    if (item.kind === 'user' || item.kind === 'assistant') {
      const key = `${item.kind}:${normalizeTextKey(item.text)}`;
      if (!existingByRoleText.has(key)) existingByRoleText.set(key, i);
    }
  }

  const additions: AgentTimelineItem[] = [];
  for (const c of cloudItems) {
    const sid = c.serverId || c.id;
    const matchedIdx =
      (sid ? existingByServerId.get(sid) : undefined) ??
      existingByRoleText.get(`${c.kind}:${normalizeTextKey(c.text)}`);

    if (matchedIdx !== undefined) {
      const prev = result[matchedIdx];
      if (
        isTimelineItemTruncatedMirror(prev) ||
        ((c.text || '').length > (prev.text || '').length && !prev.streaming)
      ) {
        result[matchedIdx] = {
          ...prev,
          text: c.text,
          serverId: prev.serverId || c.serverId,
        };
      } else if (c.serverId && !prev.serverId) {
        result[matchedIdx] = { ...prev, serverId: c.serverId };
      }
      continue;
    }

    // Check if an existing item is a truncated prefix of the full cloud message
    const cNorm = normalizeTextKey(c.text);
    const truncIdx = result.findIndex(
      (item) =>
        item.kind === c.kind &&
        isTimelineItemTruncatedMirror(item) &&
        cNorm.startsWith(normalizeTextKey((item.text || '').slice(0, -1)))
    );
    if (truncIdx >= 0) {
      result[truncIdx] = {
        ...result[truncIdx],
        text: c.text,
        serverId: result[truncIdx].serverId || c.serverId,
      };
      continue;
    }

    additions.push(c);
  }

  if (additions.length === 0) return result.slice(-MAX_TIMELINE_ITEMS);

  const combined = [...additions, ...result];
  combined.sort((a, b) => toTimestampMs(a.timestamp) - toTimestampMs(b.timestamp));
  return combined.slice(-MAX_TIMELINE_ITEMS);
}

export interface BackfillFullHistoryParams {
  conversationId: string;
  defaultOwnerId: string;
  db: Pick<LocalDbClient, 'listMessages' | 'upsertMessages' | 'messageBounds'>;
  fetchPage: (opts: {
    limit: number;
    after_seq?: number;
    before_seq?: number;
  }) => Promise<ConversationMessagesPagePayload>;
  filterVisible?: (messages: ConversationMessage[]) => ConversationMessage[];
  pageSize?: number;
  maxPages?: number;
  signal?: AbortSignal;
}

export interface BackfillFullHistoryResult {
  messages: HydratedConversationMessage[];
  pagesFetched: number;
  addedFromServer: number;
  reachedStart: boolean;
  lastSeq: number;
}

/**
 * Ensures the entire history of a conversation or agent session is downloaded to the
 * device's per-user SQLite DB once, and thereafter only extended incrementally (`after_seq`).
 *
 * Strategy:
 * 1. Read local SQLite bounds (`min_seq`, `max_seq`, `count`).
 * 2. If SQLite already has history (`max_seq > 0`):
 *    - Fetch only incremental delta (`after_seq = max_seq`) to append new messages.
 *    - If `min_seq > 1`, backfill older pages (`before_seq`) down to `seq === 1` (or `has_more === false`).
 * 3. If SQLite is empty (`max_seq === 0`):
 *    - Fetch latest page, persist to SQLite, then walk `before_seq` backwards down to `seq === 1`.
 */
export async function backfillFullConversationHistoryToLocalDb(
  params: BackfillFullHistoryParams
): Promise<BackfillFullHistoryResult> {
  const {
    conversationId,
    defaultOwnerId,
    db,
    fetchPage,
    filterVisible,
    signal,
  } = params;
  const pageSize = Math.max(
    1,
    Math.min(500, Math.floor(params.pageSize ?? DEFAULT_BACKFILL_PAGE_SIZE))
  );
  const maxPages = Math.max(1, Math.min(200, Math.floor(params.maxPages ?? DEFAULT_MAX_BACKFILL_PAGES)));

  const applyFilter = (items: ConversationMessage[]): HydratedConversationMessage[] =>
    (filterVisible ? filterVisible(items) : items) as HydratedConversationMessage[];

  const bounds = await db.messageBounds(conversationId).catch(() => ({
    count: 0,
    min_seq: 0,
    max_seq: 0,
  }));
  const existingRows = await db
    .listMessages(conversationId, { limit: 2000 })
    .catch(() => []);
  let combined: HydratedConversationMessage[] = existingRows.map(localMessageToUi);

  let pagesFetched = 0;
  let addedFromServer = 0;
  let cursorBeforeSeq: number | null =
    bounds.min_seq > 1 ? bounds.min_seq : computeMinLoadedSeq(combined);
  let serverHasOlder = false;

  if (bounds.max_seq === 0) {
    // Cold device: fetch the latest page first.
    if (!signal?.aborted) {
      const latestPage = await fetchPage({ limit: pageSize });
      pagesFetched += 1;
      const rawLatest = Array.isArray(latestPage?.messages) ? latestPage.messages : [];
      const visibleLatest = applyFilter(rawLatest);
      if (visibleLatest.length > 0) {
        await db
          .upsertMessages(
            visibleLatest.map((m) => uiMessageToLocal(m, conversationId, defaultOwnerId))
          )
          .catch(() => {});
        addedFromServer += visibleLatest.length;
        combined = mergeMessagesDeduplicated(combined, visibleLatest);
      }
      const latestMinSeq = computeMinLoadedSeq(rawLatest as HydratedConversationMessage[]);
      const nextBefore =
        typeof latestPage?.next_before_seq === 'number' && latestPage.next_before_seq > 0
          ? Math.floor(latestPage.next_before_seq)
          : latestMinSeq;
      serverHasOlder = Boolean(latestPage?.has_more && nextBefore && nextBefore > 1);
      cursorBeforeSeq = nextBefore;
    }
  } else {
    // Warm device: append strictly newer messages (`after_seq`) only.
    if (!signal?.aborted) {
      const deltaPage = await fetchPage({ limit: pageSize, after_seq: bounds.max_seq });
      pagesFetched += 1;
      const rawDelta = Array.isArray(deltaPage?.messages) ? deltaPage.messages : [];
      const visibleDelta = applyFilter(rawDelta);
      if (visibleDelta.length > 0) {
        await db
          .upsertMessages(
            visibleDelta.map((m) => uiMessageToLocal(m, conversationId, defaultOwnerId))
          )
          .catch(() => {});
        addedFromServer += visibleDelta.length;
        combined = mergeMessagesDeduplicated(combined, visibleDelta);
      }
      // `after_seq` always returns `has_more: false` on Gateway, so check local min_seq > 1.
      serverHasOlder = cursorBeforeSeq !== null && cursorBeforeSeq > 1;
    }
  }

  // Walk older pages (`before_seq`) down to seq 1 so the full thread is stored locally once.
  while (
    !signal?.aborted &&
    serverHasOlder &&
    cursorBeforeSeq !== null &&
    cursorBeforeSeq > 1 &&
    pagesFetched < maxPages
  ) {
    const before = cursorBeforeSeq;
    const olderPage = await fetchPage({ limit: pageSize, before_seq: before });
    pagesFetched += 1;
    const rawOlder = Array.isArray(olderPage?.messages) ? olderPage.messages : [];
    if (rawOlder.length === 0) {
      serverHasOlder = false;
      break;
    }
    const visibleOlder = applyFilter(rawOlder);
    if (visibleOlder.length > 0) {
      await db
        .upsertMessages(
          visibleOlder.map((m) => uiMessageToLocal(m, conversationId, defaultOwnerId))
        )
        .catch(() => {});
      addedFromServer += visibleOlder.length;
      combined = mergeMessagesDeduplicated(visibleOlder, combined);
    }

    const pageMinSeq = computeMinLoadedSeq(rawOlder as HydratedConversationMessage[]);
    const candidateNext =
      typeof olderPage?.next_before_seq === 'number' && olderPage.next_before_seq > 0
        ? Math.floor(olderPage.next_before_seq)
        : pageMinSeq;

    if (
      !olderPage?.has_more ||
      candidateNext === null ||
      candidateNext <= 1 ||
      candidateNext >= before
    ) {
      serverHasOlder = false;
      cursorBeforeSeq = candidateNext;
      break;
    }
    cursorBeforeSeq = candidateNext;
  }

  const finalMinSeq = computeMinLoadedSeq(combined);
  const reachedStart = !serverHasOlder || (finalMinSeq !== null && finalMinSeq <= 1);

  return {
    messages: combined,
    pagesFetched,
    addedFromServer,
    reachedStart,
    lastSeq: computeMaxLoadedSeq(combined),
  };
}
