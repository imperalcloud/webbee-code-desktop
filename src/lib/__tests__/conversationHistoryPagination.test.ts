import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  deriveHistoryPaginationState,
  loadOlderConversationMessagesPage,
  type ConversationMessagesPagePayload,
} from '../conversationHistoryPagination';
import {
  localDb,
  localMessageToUi,
  setLocalDbFallbackUserId,
  uiMessageToLocal,
  type HydratedConversationMessage,
} from '../localDb';

function makeMsg(seq: number, _convId = 'conv_long'): HydratedConversationMessage {
  return {
    id: `m_${seq}`,
    role: seq % 2 === 1 ? 'user' : 'assistant',
    content: `Message #${seq}`,
    created_at: new Date(Date.UTC(2026, 11, 20, 10, 0, seq)).toISOString(),
    surface: 'desktop',
    seq,
  };
}

describe('conversationHistoryPagination — Telegram-model local-first full history', () => {
  beforeEach(async () => {
    setLocalDbFallbackUserId('imp_u_history_test');
    await localDb.wipeCurrentUser();
  });

  it('derives hasMore=true on initial page when server signals older messages', () => {
    const msgs = Array.from({ length: 100 }, (_, i) => makeMsg(151 + i));
    const { state, reachedStartNow } = deriveHistoryPaginationState({
      messages: msgs,
      serverHasMore: true,
      serverNextBeforeSeq: 151,
      serverLastSeq: 250,
      wasIncrementalDelta: false,
      reachedHistoryStart: false,
      localBounds: { count: 100, min_seq: 151, max_seq: 250 },
    });

    expect(reachedStartNow).toBe(false);
    expect(state.hasMore).toBe(true);
    expect(state.nextBeforeSeq).toBe(151);
    expect(state.lastSeq).toBe(250);
  });

  it('preserves hasMore=true after incremental after_seq delta even though gateway returns has_more=false', () => {
    const msgs = Array.from({ length: 102 }, (_, i) => makeMsg(151 + i));
    const { state, reachedStartNow } = deriveHistoryPaginationState({
      messages: msgs,
      serverHasMore: false,
      serverNextBeforeSeq: null,
      serverLastSeq: 252,
      wasIncrementalDelta: true,
      reachedHistoryStart: false,
      localBounds: { count: 102, min_seq: 151, max_seq: 252 },
    });

    expect(reachedStartNow).toBe(false);
    expect(state.hasMore).toBe(true);
    expect(state.nextBeforeSeq).toBe(151);
    expect(state.lastSeq).toBe(252);
  });

  it('marks reachedStartNow=true once thread reaches seq 1 and no older local rows exist', () => {
    const msgs = Array.from({ length: 40 }, (_, i) => makeMsg(1 + i));
    const { state, reachedStartNow } = deriveHistoryPaginationState({
      messages: msgs,
      serverHasMore: false,
      serverNextBeforeSeq: null,
      serverLastSeq: 40,
      wasIncrementalDelta: false,
      reachedHistoryStart: false,
      localBounds: { count: 40, min_seq: 1, max_seq: 40 },
    });

    expect(reachedStartNow).toBe(true);
    expect(state.hasMore).toBe(false);
    expect(state.nextBeforeSeq).toBeNull();
  });

  it('fetches older pages from server, persists permanently into localDb, and later serves 100% locally with 0 network calls', async () => {
    const convId = 'conv_250';
    const all250 = Array.from({ length: 250 }, (_, i) => makeMsg(i + 1, convId));

    // Initial load gave newest 100 messages (seq 151..250) and saved them to localDb
    const newest100 = all250.slice(150);
    await localDb.upsertMessages(
      newest100.map((m) => uiMessageToLocal(m, convId, 'imp_u_history_test'))
    );

    const fetchServerPage = vi.fn(
      async (beforeSeq: number, limit: number): Promise<ConversationMessagesPagePayload> => {
        const older = all250.filter((m) => (m.seq ?? 0) < beforeSeq);
        const slice = older.slice(-limit);
        const firstSeq = slice[0]?.seq ?? null;
        const hasMore = Boolean(firstSeq && firstSeq > 1);
        return {
          messages: slice,
          has_more: hasMore,
          next_before_seq: hasMore ? firstSeq : null,
          last_seq: 250,
        };
      }
    );

    // Page 2: seq 51..150 fetched from server and persisted to localDb
    const page2 = await loadOlderConversationMessagesPage({
      conversationId: convId,
      beforeSeq: 151,
      existingMessages: newest100,
      defaultOwnerId: 'imp_u_history_test',
      pageSize: 100,
      db: localDb,
      fetchServerPage,
    });

    expect(page2.source).toBe('server');
    expect(page2.addedCount).toBe(100);
    expect(page2.mergedMessages).toHaveLength(200);
    expect(page2.mergedMessages[0].seq).toBe(51);
    expect(page2.pagination.hasMore).toBe(true);
    expect(page2.pagination.nextBeforeSeq).toBe(51);
    expect(fetchServerPage).toHaveBeenCalledTimes(1);

    // Page 3: seq 1..50 fetched from server and persisted to localDb
    const page3 = await loadOlderConversationMessagesPage({
      conversationId: convId,
      beforeSeq: 51,
      existingMessages: page2.mergedMessages,
      defaultOwnerId: 'imp_u_history_test',
      pageSize: 100,
      db: localDb,
      fetchServerPage,
    });

    expect(page3.source).toBe('server');
    expect(page3.addedCount).toBe(50);
    expect(page3.mergedMessages).toHaveLength(250);
    expect(page3.mergedMessages[0].seq).toBe(1);
    expect(page3.mergedMessages[249].seq).toBe(250);
    expect(page3.pagination.hasMore).toBe(false);
    expect(page3.reachedStart).toBe(true);
    expect(fetchServerPage).toHaveBeenCalledTimes(2);

    // Verify full persistence in localDb (bounds 1..250)
    const bounds = await localDb.messageBounds(convId);
    expect(bounds).toEqual({ count: 250, min_seq: 1, max_seq: 250 });

    // Simulate app restart: UI starts with only newest 100 in memory, scrolls up -> served 0 ms from SQLite!
    fetchServerPage.mockClear();
    const restartedPage2 = await loadOlderConversationMessagesPage({
      conversationId: convId,
      beforeSeq: 151,
      existingMessages: newest100,
      defaultOwnerId: 'imp_u_history_test',
      pageSize: 100,
      db: localDb,
      fetchServerPage,
    });

    expect(restartedPage2.source).toBe('local');
    expect(restartedPage2.mergedMessages).toHaveLength(200);
    expect(restartedPage2.mergedMessages[0].seq).toBe(51);
    expect(restartedPage2.pagination.hasMore).toBe(true);
    expect(restartedPage2.pagination.nextBeforeSeq).toBe(51);
    expect(fetchServerPage).not.toHaveBeenCalled();

    const restartedPage3 = await loadOlderConversationMessagesPage({
      conversationId: convId,
      beforeSeq: 51,
      existingMessages: restartedPage2.mergedMessages,
      defaultOwnerId: 'imp_u_history_test',
      pageSize: 100,
      db: localDb,
      fetchServerPage,
    });

    expect(restartedPage3.source).toBe('local');
    expect(restartedPage3.mergedMessages).toHaveLength(250);
    expect(restartedPage3.mergedMessages[0].seq).toBe(1);
    expect(restartedPage3.pagination.hasMore).toBe(false);
    expect(restartedPage3.reachedStart).toBe(true);
    expect(fetchServerPage).not.toHaveBeenCalled();
  });

  it('gracefully surfaces partial local rows if offline during older page fetch', async () => {
    const convId = 'conv_offline_partial';
    // Local DB has seq 120..150 (31 older messages) and 151..200 (current window)
    const cached = Array.from({ length: 81 }, (_, i) => makeMsg(120 + i, convId));
    await localDb.upsertMessages(
      cached.map((m) => uiMessageToLocal(m, convId, 'imp_u_history_test'))
    );
    const current = (await localDb.listMessages(convId, { limit: 50 })).map(localMessageToUi);
    expect(current[0].seq).toBe(151);

    const res = await loadOlderConversationMessagesPage({
      conversationId: convId,
      beforeSeq: 151,
      existingMessages: current,
      defaultOwnerId: 'imp_u_history_test',
      pageSize: 100,
      db: localDb,
      fetchServerPage: async () => {
        throw new Error('offline');
      },
    });

    expect(res.source).toBe('local');
    expect(res.addedCount).toBe(31);
    expect(res.mergedMessages[0].seq).toBe(120);
    expect(res.pagination.hasMore).toBe(true);
    expect(res.pagination.nextBeforeSeq).toBe(120);
  });

  it('guards against stalling cursor loops if server repeats the same next_before_seq', async () => {
    const convId = 'conv_loop_guard';
    const current = [makeMsg(50, convId), makeMsg(51, convId)];
    const res = await loadOlderConversationMessagesPage({
      conversationId: convId,
      beforeSeq: 50,
      existingMessages: current,
      defaultOwnerId: 'imp_u_history_test',
      pageSize: 100,
      db: localDb,
      fetchServerPage: async () => ({
        messages: [],
        has_more: true,
        next_before_seq: 50,
        last_seq: 51,
      }),
    });

    expect(res.pagination.hasMore).toBe(false);
    expect(res.pagination.nextBeforeSeq).toBeNull();
    expect(res.reachedStart).toBe(true);
  });

  it('preserves older loaded pages when a live refreshMessagesFromDb emits only the newest 200 rows', async () => {
    const convId = 'conv_live_merge_250';
    const all250 = Array.from({ length: 250 }, (_, i) => makeMsg(i + 1, convId));
    await localDb.upsertMessages(
      all250.map((m) => uiMessageToLocal(m, convId, 'imp_u_history_test'))
    );

    // User has scrolled all the way up so seq 1..250 are rendered in state.
    const renderedWithOldPages = all250;
    // A new live message arrives (seq 251) and refreshMessagesFromDb emits only the newest 200 rows (seq 52..251).
    const msg251 = makeMsg(251, convId);
    await localDb.upsertMessages([uiMessageToLocal(msg251, convId, 'imp_u_history_test')]);
    const latest200Window = (await localDb.listMessages(convId, { limit: 200 })).map(localMessageToUi);
    expect(latest200Window).toHaveLength(200);
    expect(latest200Window[0].seq).toBe(52);
    expect(latest200Window[latest200Window.length - 1].seq).toBe(251);

    // ConversationsView.onMessagesChanged merges rendered messages with the latest window.
    const { mergeMessagesDeduplicated } = await import('../localDb');
    const merged = mergeMessagesDeduplicated(renderedWithOldPages, latest200Window);
    expect(merged).toHaveLength(251);
    expect(merged[0].seq).toBe(1);
    expect(merged[merged.length - 1].seq).toBe(251);
  });
});
