import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentTimelineItem, ConversationMessage } from '@imperal/ui-kit/work';
import {
  backfillFullConversationHistoryToLocalDb,
  mergeAgentTimelines,
  mergeCloudMessagesIntoAgentTimeline,
  mergeHydratedAgentSessions,
} from '../agentHistorySync';
import {
  createLocalAgentSession,
  hydrateCachedAgentSessions,
  loadPersistedAgentSessions,
  savePersistedAgentSessions,
} from '../../features/conversations/agentSessionsStore';
import { localDb, uiMessageToLocal } from '../localDb';
import type { ConversationMessagesPagePayload } from '../conversationHistoryPagination';

function makeTimeline(count: number, prefix = 'turn'): AgentTimelineItem[] {
  const out: AgentTimelineItem[] = [];
  for (let i = 1; i <= count; i += 1) {
    out.push({
      id: `${prefix}_u_${i}`,
      kind: 'user',
      text: `Question number ${i} with full details`,
      timestamp: 1_700_000_000_000 + i * 2000,
    });
    out.push({
      id: `${prefix}_a_${i}`,
      kind: 'assistant',
      text: `Detailed answer number ${i} `.repeat(15).trim(),
      timestamp: 1_700_000_000_000 + i * 2000 + 1000,
    });
  }
  return out;
}

function makeServerMessages(fromSeq: number, toSeq: number): ConversationMessage[] {
  const out: ConversationMessage[] = [];
  for (let seq = fromSeq; seq <= toSeq; seq += 1) {
    out.push({
      id: `srv_msg_${seq}`,
      role: seq % 2 === 1 ? 'user' : 'assistant',
      content: `Cloud message seq=${seq}`,
      created_at: new Date(1_700_000_000_000 + seq * 1000).toISOString(),
      raw: { seq, id: `srv_msg_${seq}` },
    });
  }
  return out;
}

describe('agentHistorySync — full local-first agent history persistence (#105)', () => {
  beforeEach(async () => {
    const store = new Map<string, string>();
    (globalThis as unknown as { window: Record<string, unknown> }).window = {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => {
          store.set(k, String(v));
        },
        removeItem: (k: string) => {
          store.delete(k);
        },
      },
      dispatchEvent: vi.fn(),
    };
    await localDb.wipeCurrentUser();
  });

  it('prevents compacted localStorage startup mirror from overwriting full SQLite agent history', async () => {
    const session = createLocalAgentSession(1);
    session.id = 'agent_full_1';
    session.activeRunId = 'coding-imp_u_history_test-r1-s1';
    session.timeline = makeTimeline(25); // 50 rich items

    // First save writes full 50-item timeline to SQLite and compacted mirror to localStorage
    savePersistedAgentSessions([session]);
    await Promise.resolve();

    // Simulate desktop restart: initial state loads compacted localStorage mirror
    const fromStorage = loadPersistedAgentSessions();
    expect(fromStorage).toHaveLength(1);

    // Mount save with skipLocalDb: true MUST NOT clobber SQLite
    savePersistedAgentSessions(fromStorage, { skipLocalDb: true });
    await Promise.resolve();

    // Hydrate from SQLite and merge into initial memory sessions
    const fromSqlite = await hydrateCachedAgentSessions();
    expect(fromSqlite).toHaveLength(1);
    expect(fromSqlite[0].timeline).toHaveLength(50);

    const merged = mergeHydratedAgentSessions(fromSqlite, fromStorage);
    expect(merged).toHaveLength(1);
    expect(merged[0].timeline).toHaveLength(50);
    // Ensure full text (not 200-char truncated mirror) is preserved
    const restoredText = merged[0].timeline[1].text ?? '';
    expect(restoredText.endsWith('…')).toBe(false);
    expect(restoredText.length).toBeGreaterThan(250);
  });

  it('mergeAgentTimelines preserves both SQLite history and newly added live items without duplicates', () => {
    const sqlite = makeTimeline(10);
    const liveItem: AgentTimelineItem = {
      id: 'live_new_1',
      kind: 'assistant',
      text: 'Brand new streamed answer',
      timestamp: 1_700_000_999_000,
    };
    const lastFullText = sqlite[sqlite.length - 1].text ?? '';
    const truncatedCopy: AgentTimelineItem = {
      ...sqlite[sqlite.length - 1],
      text: `${lastFullText.slice(0, 195)}…`,
    };

    const merged = mergeAgentTimelines(sqlite, [truncatedCopy, liveItem]);
    expect(merged).toHaveLength(sqlite.length + 1);
    const restoredLast = merged.find((i) => i.id === truncatedCopy.id);
    expect(restoredLast?.text).toBe(sqlite[sqlite.length - 1].text);
    expect(merged[merged.length - 1].id).toBe('live_new_1');
  });

  it('mergeCloudMessagesIntoAgentTimeline merges full cloud history without duplicating existing turns or dropping local tools', () => {
    const localTimeline: AgentTimelineItem[] = [
      {
        id: 'local_tool_1',
        kind: 'tool',
        tool: 'bash',
        text: 'pnpm test',
        timestamp: 1_700_000_005_500,
      },
      {
        id: 'local_a_6',
        kind: 'assistant',
        text: 'Cloud message seq=6',
        timestamp: 1_700_000_006_000,
      },
    ];
    const cloudMsgs = makeServerMessages(1, 6);
    const merged = mergeCloudMessagesIntoAgentTimeline(localTimeline, cloudMsgs);

    // 6 cloud messages + 1 local tool item, with seq=6 deduplicated
    expect(merged).toHaveLength(7);
    expect(merged.some((i) => i.id === 'local_tool_1' && i.kind === 'tool')).toBe(true);
    expect(merged.filter((i) => i.text === 'Cloud message seq=6')).toHaveLength(1);
    // Chronological order preserved
    expect(merged[0].text).toBe('Cloud message seq=1');
  });

  it('backfillFullConversationHistoryToLocalDb downloads all pages down to seq=1 on cold device, then only fetches after_seq deltas', async () => {
    const convId = 'marathon-imp_u_history_test-r1-s99';
    const allServer = makeServerMessages(1, 12);

    const fetchCalls: Array<{ limit: number; after_seq?: number; before_seq?: number }> = [];
    const fetchPage = vi.fn(
      async (opts: {
        limit: number;
        after_seq?: number;
        before_seq?: number;
      }): Promise<ConversationMessagesPagePayload> => {
        fetchCalls.push({ ...opts });
        if (opts.after_seq) {
          const newer = allServer.filter((m) => Number(m.raw?.seq) > opts.after_seq!);
          return {
            messages: newer,
            has_more: false,
            next_before_seq: null,
            last_seq: allServer.length,
          };
        }
        const upper = opts.before_seq ? opts.before_seq - 1 : allServer.length;
        const slice = allServer.filter((m) => Number(m.raw?.seq) <= upper).slice(-opts.limit);
        const firstSeq = slice.length > 0 ? Number(slice[0].raw?.seq) : 1;
        return {
          messages: slice,
          has_more: firstSeq > 1,
          next_before_seq: firstSeq > 1 ? firstSeq : null,
          last_seq: allServer.length,
        };
      }
    );

    // 1. Cold device: downloads 3 pages (limit=5: 8..12, 3..7, 1..2) into SQLite
    const cold = await backfillFullConversationHistoryToLocalDb({
      conversationId: convId,
      defaultOwnerId: 'imp_u_history_test',
      db: localDb,
      fetchPage,
      pageSize: 5,
    });
    expect(cold.reachedStart).toBe(true);
    expect(cold.pagesFetched).toBe(3);
    expect(cold.messages).toHaveLength(12);
    expect(cold.lastSeq).toBe(12);

    const boundsAfterCold = await localDb.messageBounds(convId);
    expect(boundsAfterCold).toEqual({ count: 12, min_seq: 1, max_seq: 12 });

    // 2. New messages arrive on server (seq 13..14)
    allServer.push(...makeServerMessages(13, 14));
    fetchCalls.length = 0;

    // Warm device: only makes ONE incremental `after_seq=12` request, zero `before_seq` requests!
    const warm = await backfillFullConversationHistoryToLocalDb({
      conversationId: convId,
      defaultOwnerId: 'imp_u_history_test',
      db: localDb,
      fetchPage,
      pageSize: 5,
    });
    expect(fetchCalls).toEqual([{ limit: 5, after_seq: 12 }]);
    expect(warm.pagesFetched).toBe(1);
    expect(warm.addedFromServer).toBe(2);
    expect(warm.messages).toHaveLength(14);
    expect(warm.reachedStart).toBe(true);
    expect(warm.lastSeq).toBe(14);
  });

  it('backfills missing older history when device SQLite only cached the latest 2 messages', async () => {
    const convId = 'coding-imp_u_history_test-r2-s2';
    const allServer = makeServerMessages(1, 10);

    // Seed SQLite with only the latest 2 messages (seq 9..10)
    await localDb.upsertMessages(
      allServer.slice(8).map((m) =>
        uiMessageToLocal(
          { ...m, seq: Number(m.raw?.seq) },
          convId,
          'imp_u_history_test'
        )
      )
    );

    const fetchPage = vi.fn(
      async (opts: {
        limit: number;
        after_seq?: number;
        before_seq?: number;
      }): Promise<ConversationMessagesPagePayload> => {
        if (opts.after_seq) {
          return { messages: [], has_more: false, next_before_seq: null, last_seq: 10 };
        }
        const upper = opts.before_seq ? opts.before_seq - 1 : 10;
        const slice = allServer.filter((m) => Number(m.raw?.seq) <= upper).slice(-opts.limit);
        const firstSeq = slice.length > 0 ? Number(slice[0].raw?.seq) : 1;
        return {
          messages: slice,
          has_more: firstSeq > 1,
          next_before_seq: firstSeq > 1 ? firstSeq : null,
          last_seq: 10,
        };
      }
    );

    const res = await backfillFullConversationHistoryToLocalDb({
      conversationId: convId,
      defaultOwnerId: 'imp_u_history_test',
      db: localDb,
      fetchPage,
      pageSize: 4,
    });

    expect(res.reachedStart).toBe(true);
    expect(res.messages).toHaveLength(10);
    expect(res.addedFromServer).toBe(8);
    expect((await localDb.messageBounds(convId)).min_seq).toBe(1);
    expect((await localDb.messageBounds(convId)).count).toBe(10);
  });
});
