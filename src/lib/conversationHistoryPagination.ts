import type { ConversationMessage } from '@imperal/ui-kit/work';
import {
  localMessageToUi,
  mergeMessagesDeduplicated,
  uiMessageToLocal,
  type HydratedConversationMessage,
  type LocalDbClient,
  type LocalMessageBounds,
} from './localDb';

export interface ConversationMessagesPagePayload {
  messages: ConversationMessage[];
  count?: number;
  has_more: boolean;
  next_before_seq: number | null;
  last_seq?: number | null;
  pins?: Array<Record<string, unknown>>;
}

export interface HistoryPaginationState {
  hasMore: boolean;
  nextBeforeSeq: number | null;
  loadingOlder: boolean;
  lastSeq: number;
}

export const EMPTY_HISTORY_PAGINATION: HistoryPaginationState = {
  hasMore: false,
  nextBeforeSeq: null,
  loadingOlder: false,
  lastSeq: 0,
};

export const HISTORY_PAGE_SIZE = 100;

/**
 * Returns the smallest positive server sequence number (`seq > 0`) in a list of messages,
 * or `null` if no message has a positive `seq`.
 */
export function computeMinLoadedSeq(
  messages: ReadonlyArray<{ seq?: number | null; raw?: Record<string, unknown> | null }>
): number | null {
  let minSeq = Number.MAX_SAFE_INTEGER;
  for (const m of messages) {
    const rawSeq =
      typeof m.seq === 'number' && Number.isFinite(m.seq)
        ? m.seq
        : m.raw && typeof m.raw.seq === 'number' && Number.isFinite(m.raw.seq)
          ? m.raw.seq
          : 0;
    const seq = rawSeq > 0 ? Math.floor(rawSeq) : 0;
    if (seq > 0 && seq < minSeq) {
      minSeq = seq;
    }
  }
  return minSeq === Number.MAX_SAFE_INTEGER ? null : minSeq;
}

/**
 * Computes the largest positive server sequence number (`seq > 0`) in a list of messages,
 * or `0` if none exist.
 */
export function computeMaxLoadedSeq(
  messages: ReadonlyArray<{ seq?: number | null; raw?: Record<string, unknown> | null }>
): number {
  let maxSeq = 0;
  for (const m of messages) {
    const rawSeq =
      typeof m.seq === 'number' && Number.isFinite(m.seq)
        ? m.seq
        : m.raw && typeof m.raw.seq === 'number' && Number.isFinite(m.raw.seq)
          ? m.raw.seq
          : 0;
    const seq = rawSeq > 0 ? Math.floor(rawSeq) : 0;
    if (seq > maxSeq) {
      maxSeq = seq;
    }
  }
  return maxSeq;
}

/**
 * Derives canonical pagination state after an initial or incremental (`after_seq`) load.
 *
 * Important gateway contract detail:
 * `GET /v1/conversations/{id}/messages?after_seq=N` intentionally returns `has_more: false`
 * because it only checks newer messages (`seq > N`). Therefore, when `wasIncrementalDelta` is true,
 * we preserve `hasMore = true` whenever `minLoadedSeq > 1` (or SQLite holds older rows) unless
 * we have already proven the beginning of the thread was reached (`reachedHistoryStart`).
 */
export function deriveHistoryPaginationState(params: {
  messages: ReadonlyArray<HydratedConversationMessage>;
  serverHasMore?: boolean;
  serverNextBeforeSeq?: number | null;
  serverLastSeq?: number;
  wasIncrementalDelta: boolean;
  reachedHistoryStart: boolean;
  localBounds?: LocalMessageBounds | null;
}): { state: HistoryPaginationState; reachedStartNow: boolean } {
  const minSeq = computeMinLoadedSeq(params.messages);
  const maxSeq = Math.max(
    computeMaxLoadedSeq(params.messages),
    typeof params.serverLastSeq === 'number' && Number.isFinite(params.serverLastSeq)
      ? Math.max(0, Math.floor(params.serverLastSeq))
      : 0
  );

  if (minSeq === null) {
    return {
      state: {
        hasMore: Boolean(params.serverHasMore && params.serverNextBeforeSeq && params.serverNextBeforeSeq > 1),
        nextBeforeSeq:
          params.serverHasMore && params.serverNextBeforeSeq && params.serverNextBeforeSeq > 1
            ? Math.floor(params.serverNextBeforeSeq)
            : null,
        loadingOlder: false,
        lastSeq: maxSeq,
      },
      reachedStartNow: !params.wasIncrementalDelta && !params.serverHasMore,
    };
  }

  const hasLocalOlder = Boolean(
    params.localBounds && params.localBounds.min_seq > 0 && params.localBounds.min_seq < minSeq
  );

  if (!params.wasIncrementalDelta) {
    if (params.serverHasMore) {
      const cursor =
        typeof params.serverNextBeforeSeq === 'number' && params.serverNextBeforeSeq > 0
          ? Math.min(minSeq, Math.floor(params.serverNextBeforeSeq))
          : minSeq;
      return {
        state: {
          hasMore: cursor > 1,
          nextBeforeSeq: cursor > 1 ? cursor : null,
          loadingOlder: false,
          lastSeq: maxSeq,
        },
        reachedStartNow: cursor <= 1,
      };
    }
    if (hasLocalOlder) {
      return {
        state: {
          hasMore: true,
          nextBeforeSeq: minSeq,
          loadingOlder: false,
          lastSeq: maxSeq,
        },
        reachedStartNow: false,
      };
    }
    return {
      state: {
        hasMore: false,
        nextBeforeSeq: null,
        loadingOlder: false,
        lastSeq: maxSeq,
      },
      reachedStartNow: true,
    };
  }

  // Incremental delta load (`after_seq > 0`): do not clobber older-history awareness.
  if (params.reachedHistoryStart && !hasLocalOlder) {
    return {
      state: {
        hasMore: false,
        nextBeforeSeq: null,
        loadingOlder: false,
        lastSeq: maxSeq,
      },
      reachedStartNow: true,
    };
  }

  const hasMore = hasLocalOlder || minSeq > 1;
  return {
    state: {
      hasMore,
      nextBeforeSeq: hasMore ? minSeq : null,
      loadingOlder: false,
      lastSeq: maxSeq,
    },
    reachedStartNow: !hasMore,
  };
}

export interface LoadOlderMessagesPageParams {
  conversationId: string;
  beforeSeq: number;
  existingMessages: HydratedConversationMessage[];
  defaultOwnerId: string;
  pageSize?: number;
  db: Pick<LocalDbClient, 'listMessages' | 'upsertMessages' | 'messageBounds'>;
  fetchServerPage: (beforeSeq: number, limit: number) => Promise<ConversationMessagesPagePayload>;
  filterVisible?: (messages: ConversationMessage[]) => ConversationMessage[];
}

export interface LoadOlderMessagesPageResult {
  mergedMessages: HydratedConversationMessage[];
  addedCount: number;
  source: 'local' | 'server';
  pagination: HistoryPaginationState;
  reachedStart: boolean;
}

/**
 * Loads one older page (`seq < beforeSeq`) using a Telegram-model Local-First strategy:
 * 1. First reads from per-user SQLite (`before_seq`). If a full local page exists (or local
 *    reaches `seq == 1`), returns at 0 ms with zero network wait.
 * 2. Otherwise fetches the older page from Gateway (`GET /v1/conversations/{id}/messages?before_seq=...`),
 *    persists every received message permanently into SQLite, and merges into the visible list.
 * 3. If offline / network error occurs while partial local rows exist, gracefully surfaces the local rows.
 */
export async function loadOlderConversationMessagesPage(
  params: LoadOlderMessagesPageParams
): Promise<LoadOlderMessagesPageResult> {
  const {
    conversationId,
    beforeSeq,
    existingMessages,
    defaultOwnerId,
    db,
    fetchServerPage,
    filterVisible,
  } = params;
  const pageSize = Math.max(1, Math.min(500, Math.floor(params.pageSize ?? HISTORY_PAGE_SIZE)));
  const cleanBefore = Math.floor(beforeSeq);
  if (!Number.isFinite(cleanBefore) || cleanBefore <= 1) {
    return {
      mergedMessages: existingMessages,
      addedCount: 0,
      source: 'local',
      pagination: {
        hasMore: false,
        nextBeforeSeq: null,
        loadingOlder: false,
        lastSeq: computeMaxLoadedSeq(existingMessages),
      },
      reachedStart: true,
    };
  }

  const localOlderRows = await db
    .listMessages(conversationId, { before_seq: cleanBefore, limit: pageSize })
    .catch(() => []);
  const localOlderUi = localOlderRows.map(localMessageToUi);
  const localBounds = await db.messageBounds(conversationId).catch(() => null);

  // Check if local SQLite already has a contiguous/sufficient page (either full pageSize or reaches seq 1).
  const localMinSeq = computeMinLoadedSeq(localOlderUi);
  const localMaxSeq = computeMaxLoadedSeq(localOlderUi);
  const localIsDirectlyAdjacent =
    localOlderUi.length > 0 &&
    (localMaxSeq === cleanBefore - 1 || localOlderUi.length >= pageSize);
  const localSatisfiesPage =
    localOlderUi.length >= pageSize ||
    (localOlderUi.length > 0 && localMinSeq === 1 && localIsDirectlyAdjacent);

  if (localSatisfiesPage) {
    const visibleLocal = filterVisible
      ? (filterVisible(localOlderUi as ConversationMessage[]) as HydratedConversationMessage[])
      : localOlderUi;
    const merged = mergeMessagesDeduplicated(visibleLocal, existingMessages);
    const nextMin = computeMinLoadedSeq(merged);
    const hasMore = Boolean(nextMin && nextMin > 1);
    return {
      mergedMessages: merged,
      addedCount: Math.max(0, merged.length - existingMessages.length),
      source: 'local',
      pagination: {
        hasMore,
        nextBeforeSeq: hasMore ? nextMin : null,
        loadingOlder: false,
        lastSeq: computeMaxLoadedSeq(merged),
      },
      reachedStart: !hasMore,
    };
  }

  // Fetch older page from Gateway and persist permanently into local SQLite.
  let serverPage: ConversationMessagesPagePayload;
  try {
    serverPage = await fetchServerPage(cleanBefore, pageSize);
  } catch (err) {
    if (localOlderUi.length > 0) {
      const visibleLocal = filterVisible
        ? (filterVisible(localOlderUi as ConversationMessage[]) as HydratedConversationMessage[])
        : localOlderUi;
      const merged = mergeMessagesDeduplicated(visibleLocal, existingMessages);
      const nextMin = computeMinLoadedSeq(merged);
      const hasMore = Boolean(
        nextMin && nextMin > 1 && (localBounds ? localBounds.min_seq < nextMin || nextMin > 1 : true)
      );
      return {
        mergedMessages: merged,
        addedCount: Math.max(0, merged.length - existingMessages.length),
        source: 'local',
        pagination: {
          hasMore,
          nextBeforeSeq: hasMore ? nextMin : null,
          loadingOlder: false,
          lastSeq: computeMaxLoadedSeq(merged),
        },
        reachedStart: !hasMore,
      };
    }
    throw err;
  }

  const rawServerMsgs = Array.isArray(serverPage.messages) ? serverPage.messages : [];
  if (rawServerMsgs.length > 0) {
    await db
      .upsertMessages(
        rawServerMsgs.map((m) =>
          uiMessageToLocal(m as HydratedConversationMessage, conversationId, defaultOwnerId)
        )
      )
      .catch(() => {});
  }

  const visibleServer = filterVisible
    ? (filterVisible(rawServerMsgs) as HydratedConversationMessage[])
    : (rawServerMsgs as HydratedConversationMessage[]);
  const combinedOlder =
    localOlderUi.length > 0
      ? mergeMessagesDeduplicated(localOlderUi, visibleServer)
      : visibleServer;
  const merged = mergeMessagesDeduplicated(combinedOlder, existingMessages);
  const nextMin = computeMinLoadedSeq(merged);

  const serverHasMore = Boolean(serverPage.has_more);
  const candidateCursor =
    typeof serverPage.next_before_seq === 'number' && serverPage.next_before_seq > 0
      ? Math.floor(serverPage.next_before_seq)
      : nextMin;
  // Guard against stalling cursor loops if server ever repeats the same beforeSeq.
  const validNextCursor =
    serverHasMore && candidateCursor !== null && candidateCursor > 1 && candidateCursor < cleanBefore
      ? candidateCursor
      : null;

  return {
    mergedMessages: merged,
    addedCount: Math.max(0, merged.length - existingMessages.length),
    source: 'server',
    pagination: {
      hasMore: validNextCursor !== null,
      nextBeforeSeq: validNextCursor,
      loadingOlder: false,
      lastSeq: Math.max(computeMaxLoadedSeq(merged), serverPage.last_seq || 0),
    },
    reachedStart: validNextCursor === null,
  };
}
