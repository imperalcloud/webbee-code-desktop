import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, ApiRequestError } from '../api';
import { localConversationToUi, localDb, setLocalDbFallbackUserId, uiConversationToLocal } from '../localDb';
import {
  computeSafeAfterSeq,
  isExplicitRevocationApiError,
  isValidSyncCursorId,
  realtimeSync,
  unwrapChannelBPayload,
} from '../realtimeSync';
import { appendChatStreamStep } from '../../features/conversations/chatStreamSteps';
import type { ActivityGroupEntry } from '@imperal/ui-kit/work';

describe('realtimeSync — Realtime Chat Sync v1 controller (Channels A/B/C)', () => {
  beforeEach(async () => {
    vi.restoreAllMocks();
    await realtimeSync.handleLogoutOrSwitchUser();
    setLocalDbFallbackUserId('imp_u_val');
    await localDb.wipeCurrentUser();
    await realtimeSync.bootstrapForUser('imp_u_val');
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await realtimeSync.handleLogoutOrSwitchUser();
  });

  it('handles Channel A conversation lifecycle with strict data.patch and unread badge updates', async () => {
    const snapshots: Array<Array<{ id: string; title: string; pinned?: boolean; unread_count?: number }>> = [];
    const unsub = realtimeSync.subscribe({
      onConversationsChanged: (list) => {
        snapshots.push(
          list.map((c) => ({
            id: c.id,
            title: c.title,
            pinned: c.pinned,
            unread_count: c.unread_count,
          }))
        );
      },
    });

    await realtimeSync.handleChannelAConversationEvent({
      action: 'conversation.created',
      event_id: '1766725700000-0',
      data: {
        conversation_id: 'conv_sync_1',
        owner_id: 'imp_u_val',
        actor_id: 'imp_u_val',
        conversation: {
          id: 'conv_sync_1',
          owner_id: 'imp_u_val',
          title: 'Initial Sync Chat',
          primary_surface: 'desktop',
          pinned: false,
          archived: false,
          message_count: 0,
          updated_at: '2026-12-26T05:10:00Z',
          created_at: '2026-12-26T05:10:00Z',
        },
      },
    });

    await realtimeSync.handleChannelAConversationEvent({
      action: 'conversation.updated',
      event_id: '1766725700001-0',
      data: {
        conversation_id: 'conv_sync_1',
        owner_id: 'imp_u_val',
        actor_id: 'imp_u_val',
        patch: {
          title: 'Renamed via Patch',
          pinned: true,
          updated_at: '2026-12-26T05:11:00Z',
        },
      },
    });

    await realtimeSync.handleChannelAConversationEvent({
      action: 'conversation.message_created',
      event_id: '1766725700002-0',
      data: {
        conversation_id: 'conv_sync_1',
        owner_id: 'imp_u_val',
        turn_id: 'turn_1',
        sender_id: 'imp_u_other',
        user_message_id: 'msg_srv_10',
        user_seq: 1,
        text: 'Ping from panel',
        preview: 'Ping from panel',
        surface: 'web-panel',
        ts: '2026-12-26T05:12:00Z',
        updated_at: '2026-12-26T05:12:00Z',
      },
    });

    const latest = snapshots[snapshots.length - 1];
    expect(latest).toHaveLength(1);
    expect(latest[0]).toEqual({
      id: 'conv_sync_1',
      title: 'Renamed via Patch',
      pinned: true,
      unread_count: 1,
    });

    await realtimeSync.activateConversation('conv_sync_1', 'imp_u_val');
    const afterActivate = snapshots[snapshots.length - 1];
    expect(afterActivate[0].unread_count).toBe(0);
    unsub();
  });

  it('supports instant draft creation, optimistic send, atomic promotion, and Channel C after_seq catch-up', async () => {
    const draft = await realtimeSync.createInstantDraft({
      title: 'Instant Chat',
      project_id: 'proj_sync',
    });
    expect(draft.id.startsWith('draft-')).toBe(true);
    await realtimeSync.activateConversation(draft.id, 'imp_u_val');

    const opt = await realtimeSync.recordOptimisticSend({
      clientMsgId: 'cm-sync-1',
      conversationId: draft.id,
      ownerId: 'imp_u_val',
      text: 'Hello instant',
      optimisticState: 'sending',
    });
    expect(opt.client_msg_id).toBe('cm-sync-1');

    const promoted = await realtimeSync.promoteDraftToReal(draft.id, 'conv_real_99', 'Promoted Chat');
    expect(promoted?.id).toBe('conv_real_99');
    expect(realtimeSync.getActiveConversationId()).toBe('conv_real_99');

    await realtimeSync.reconcileSendResponse({
      clientMsgId: 'cm-sync-1',
      conversationId: 'conv_real_99',
      serverMessageId: 'msg_u_1',
      userSeq: 1,
      ts: '2026-12-26T05:14:00Z',
    });

    const spy = vi.spyOn(api, 'getConversationMessages').mockResolvedValueOnce([
      {
        id: 'msg_a_2',
        role: 'assistant',
        content: 'Catch-up reply',
        seq: 2,
        ts: '2026-12-26T05:14:05Z',
        surface: 'desktop',
      },
    ]);

    const caught = await realtimeSync.catchUpConversation('conv_real_99', 'imp_u_val');
    expect(spy).toHaveBeenCalledWith('conv_real_99', {
      after_seq: 1,
      limit: 200,
      owner_id: 'imp_u_val',
      silent: true,
    });
    expect(caught.map((m) => m.id)).toEqual(['msg_u_1', 'msg_a_2']);
  });

  it('purges local data immediately on Channel B access_revoked and Channel C 403', async () => {
    await localDb.upsertConversations([
      {
        id: 'conv_shared_9',
        owner_id: 'imp_u_owner',
        project_id: null,
        title: 'Shared Chat',
        title_generated: false,
        kind: 'chat',
        primary_surface: 'web-panel',
        pinned: false,
        archived: false,
        message_count: 1,
        preview: 'Secret',
        last_seq: 1,
        local_read_seq: 0,
        unread_count: 1,
        updated_at: '2026-12-26T05:15:00Z',
        created_at: '2026-12-26T05:15:00Z',
        is_draft: false,
        access_json: null,
        raw_json: null,
      },
    ]);
    await localDb.upsertMessages([
      {
        id: 'msg_shared_1',
        client_msg_id: null,
        conversation_id: 'conv_shared_9',
        owner_id: 'imp_u_owner',
        seq: 1,
        role: 'user',
        content: 'Shared secret',
        status: 'delivered',
        type: 'text',
        surface: 'web-panel',
        actor_id: 'imp_u_owner',
        attachments_json: null,
        meta_json: null,
        ts: '2026-12-26T05:15:00Z',
        optimistic_state: null,
        raw_json: null,
      },
    ]);
    await realtimeSync.activateConversation('conv_shared_9', 'imp_u_owner');

    const revokedEvents: Array<{ conversationId: string; reason: string }> = [];
    const unsub = realtimeSync.subscribe({
      onConversationRevoked: (conversationId, reason) => {
        revokedEvents.push({ conversationId, reason });
      },
    });

    await realtimeSync.handleChannelBEvent({
      conversation_id: 'conv_shared_9',
      owner_id: 'imp_u_owner',
      id: '1766725900000-0',
      event: 'access_revoked',
      data: {
        conversation_id: 'conv_shared_9',
        owner_id: 'imp_u_owner',
        reason: 'access_revoked',
      },
    });

    expect(revokedEvents).toEqual([{ conversationId: 'conv_shared_9', reason: 'access_revoked' }]);
    expect(realtimeSync.getActiveConversationId()).toBeNull();
    expect(await localDb.listConversations()).toEqual([]);
    expect(await localDb.listMessages('conv_shared_9')).toEqual([]);

    await localDb.upsertConversations([
      {
        id: 'conv_shared_10',
        owner_id: 'imp_u_owner',
        project_id: null,
        title: 'Shared Chat 10',
        title_generated: false,
        kind: 'chat',
        primary_surface: 'web-panel',
        pinned: false,
        archived: false,
        message_count: 0,
        preview: '',
        last_seq: 0,
        local_read_seq: 0,
        unread_count: 0,
        updated_at: '2026-12-26T05:16:00Z',
        created_at: '2026-12-26T05:16:00Z',
        is_draft: false,
        access_json: null,
        raw_json: null,
      },
    ]);
    vi.spyOn(api, 'getConversationMessages').mockRejectedValueOnce(
      new ApiRequestError(403, 'Forbidden', 'access_revoked')
    );
    const res403 = await realtimeSync.catchUpConversation('conv_shared_10', 'imp_u_owner');
    expect(res403).toEqual([]);
    expect(await localDb.listConversations()).toEqual([]);
    expect(revokedEvents[1]).toEqual({ conversationId: 'conv_shared_10', reason: 'access_revoked' });

    unsub();
  });

  it('normalizes unnamed marathon Channel B frames via data.type and does NOT purge SQLite on HTTP 404', async () => {
    await localDb.upsertConversations([
      {
        id: 'conv_marathon_1',
        owner_id: 'imp_u_owner',
        project_id: 'proj_shared_1',
        title: 'Shared Marathon',
        title_generated: false,
        kind: 'terminal',
        primary_surface: 'terminal',
        pinned: false,
        archived: false,
        message_count: 1,
        preview: 'Working',
        last_seq: 1,
        local_read_seq: 1,
        unread_count: 0,
        updated_at: '2026-12-26T05:20:00Z',
        created_at: '2026-12-26T05:20:00Z',
        is_draft: false,
        access_json: null,
        raw_json: null,
      },
    ]);
    await localDb.upsertMessages([
      {
        id: 'msg_m_1',
        client_msg_id: null,
        conversation_id: 'conv_marathon_1',
        owner_id: 'imp_u_owner',
        seq: 1,
        role: 'assistant',
        content: 'Cached marathon step',
        status: 'delivered',
        type: 'text',
        surface: 'terminal',
        actor_id: 'imp_u_owner',
        attachments_json: null,
        meta_json: null,
        ts: '2026-12-26T05:20:00Z',
        optimistic_state: null,
        raw_json: null,
      },
    ]);
    await realtimeSync.activateConversation('conv_marathon_1', 'imp_u_owner');

    const seenEvents: string[] = [];
    const unsub = realtimeSync.subscribe({
      onChannelBEvent: (payload) => {
        seenEvents.push(payload.event);
      },
    });

    // Unnamed SSE frame (`event: ""` or `"message"`) carrying canonical terminal_events `data.type`
    await realtimeSync.handleChannelBEvent({
      conversation_id: 'conv_marathon_1',
      owner_id: 'imp_u_owner',
      id: 'eyJhIjoiMTc2NjcyNjAwMDAwMC0wIn0',
      event: 'message',
      data: { type: 'tool_call', call_id: 'c_m1', tool: 'read_file' },
    });
    expect(seenEvents).toEqual(['tool_call']);

    // HTTP 404 (e.g. ProtectedPrincipalMiddleware) must keep cached SQLite conversation & messages intact
    vi.spyOn(api, 'getConversationMessages').mockRejectedValueOnce(
      new ApiRequestError(404, 'Not Found', 'not_found')
    );
    const cachedAfter404 = await realtimeSync.catchUpConversation('conv_marathon_1', 'imp_u_owner');
    expect(cachedAfter404.map((m) => m.id)).toEqual(['msg_m_1']);
    expect((await localDb.listConversations()).map((c) => c.id)).toEqual(['conv_marathon_1']);

    // Zero-Trust stream_revoked & session_revoked stop the stream without wiping SQLite on non-access_revoked frames
    const revocations: Array<{ cid: string; reason: string }> = [];
    const unsubRev = realtimeSync.subscribe({
      onConversationRevoked: (cid, reason) => revocations.push({ cid, reason }),
    });
    await realtimeSync.handleChannelBEvent({
      conversation_id: 'conv_marathon_1',
      owner_id: 'imp_u_owner',
      id: '1766726000001-0',
      event: 'stream_revoked',
      data: { reason: 'stream_closed' },
    });
    expect(revocations).toEqual([{ cid: 'conv_marathon_1', reason: 'stream_closed' }]);
    expect((await localDb.listConversations()).map((c) => c.id)).toEqual(['conv_marathon_1']);

    unsubRev();
    unsub();
  });

  it('unwraps canonical Gateway Channel B {id, type, data} envelopes, preserves _seq, and handles tool_activity', async () => {
    const unwrapped = unwrapChannelBPayload({
      conversation_id: 'conv_shared_proj_2',
      owner_id: 'imp_u_owner',
      id: '',
      event: 'message',
      data: {
        id: '1766726100000-0',
        type: 'user_message',
        conversation_id: 'conv_shared_proj_2',
        owner_id: 'imp_u_owner',
        data: {
          user_message_id: 'msg_u_91',
          text: 'Live message in shared project',
          sender_id: 'imp_u_owner',
          _seq: 7,
        },
      },
    });
    expect(unwrapped.event).toBe('user_message');
    expect(unwrapped.id).toBe('1766726100000-0');
    expect(unwrapped.data.user_message_id).toBe('msg_u_91');
    expect(unwrapped.data.text).toBe('Live message in shared project');
    expect(unwrapped.data.owner_id).toBe('imp_u_owner');
    expect(unwrapped.data.seq).toBe(7);

    const steps: ActivityGroupEntry[] = [];
    const r1 = appendChatStreamStep(steps, 'tool_activity', {
      call_id: 'c_ta_1',
      tool: 'files.search',
      status: 'running',
      intent: 'Searching project docs',
    });
    expect(r1.changed).toBe(true);
    expect(steps).toHaveLength(1);
    expect(steps[0].kind).toBe('tool');
    expect(steps[0].ok).toBeUndefined();

    const r2 = appendChatStreamStep(steps, 'tool_activity', {
      call_id: 'c_ta_1',
      tool: 'files.search',
      status: 'completed',
      summary: '3 docs matched',
    });
    expect(r2.changed).toBe(true);
    expect(steps[0].ok).toBe(true);
    expect(steps[0].summary).toBe('3 docs matched');
  });

  it('guards sparse history via computeSafeAfterSeq, preserves owner_id precedence in localDb, and does not evict on non-revocation 403', async () => {
    // Sparse live message (seq=12 only) must NOT skip seqs 1..11 before full history is loaded
    expect(computeSafeAfterSeq([{ seq: 12 }], false)).toBe(0);
    expect(computeSafeAfterSeq([{ seq: 12 }], true)).toBe(12);
    expect(computeSafeAfterSeq([{ seq: 1 }, { seq: 2 }, { seq: 3 }], false)).toBe(3);

    // Explicit vs non-revocation 403
    expect(isExplicitRevocationApiError(new ApiRequestError(403, 'Forbidden', 'access_revoked'))).toBe(true);
    expect(isExplicitRevocationApiError(new ApiRequestError(403, 'access_revoked by owner'))).toBe(true);
    expect(isExplicitRevocationApiError(new ApiRequestError(403, 'Forbidden'))).toBe(false);

    // Owner precedence: access.owner_id > conv.owner_id > defaultOwnerId
    const localRow = uiConversationToLocal(
      {
        id: 'conv_proj_owner_1',
        title: 'Shared Project Thread',
        room_id: 'general',
        room_name: 'General',
        surface: 'desktop',
        updated_at: '2026-12-26T06:00:00Z',
        message_count: 2,
        owner_id: 'imp_u_wrong',
        access: { kind: 'shared_in', owner_id: 'imp_u_owner', right: 'view', role: 'viewer', via: 'project' },
      },
      'imp_u_val'
    );
    expect(localRow.owner_id).toBe('imp_u_owner');
    const uiRow = localConversationToUi(localRow);
    expect(uiRow.owner_id).toBe('imp_u_owner');

    // Transient/non-revocation HTTP 403 keeps cached SQLite conversation intact (no Hub bounce)
    await localDb.upsertConversations([localRow]);
    await localDb.upsertMessages([
      {
        id: 'msg_keep_1',
        client_msg_id: null,
        conversation_id: 'conv_proj_owner_1',
        owner_id: 'imp_u_owner',
        seq: 1,
        role: 'user',
        content: 'Visible in shared project',
        status: 'delivered',
        type: 'message',
        surface: 'desktop',
        actor_id: 'imp_u_owner',
        attachments_json: null,
        meta_json: null,
        ts: '2026-12-26T06:00:00Z',
        optimistic_state: null,
        raw_json: null,
      },
    ]);
    vi.spyOn(api, 'getConversationMessages').mockRejectedValueOnce(new ApiRequestError(403, 'Forbidden'));
    const kept = await realtimeSync.catchUpConversation('conv_proj_owner_1', 'imp_u_owner');
    expect(kept.map((m) => m.id)).toEqual(['msg_keep_1']);
    expect((await localDb.listConversations()).map((c) => c.id)).toEqual(['conv_proj_owner_1']);
  });

  it('rejects poisoned control/entity cursor IDs (e.g. "revoked", "app/...") in Channel B unwrap and sync_cursors', async () => {
    expect(isValidSyncCursorId('1766726000123-0')).toBe(true);
    expect(isValidSyncCursorId('42')).toBe(true);
    expect(isValidSyncCursorId('v2.eyJkIjp7fX0.vhFPOUgtvVvZ-VdUnLB9cg')).toBe(true);
    expect(isValidSyncCursorId('revoked')).toBe(false);
    expect(isValidSyncCursorId('REVOKED')).toBe(false);
    expect(isValidSyncCursorId('app/github-connector-extension')).toBe(false);
    expect(isValidSyncCursorId('')).toBe(false);

    const tokenExpired = unwrapChannelBPayload({
      conversation_id: 'conv_empty_1',
      id: 'revoked',
      event: 'message',
      data: { id: 'revoked', type: 'token_expired', data: { reason: 'token_expired' } },
    });
    expect(tokenExpired.event).toBe('token_expired');
    expect(tokenExpired.id).toBe('');

    const validMsg = unwrapChannelBPayload({
      conversation_id: 'conv_empty_1',
      id: 'v2.eyJkIjp7fX0.sig_ok-1',
      event: 'message',
      data: { type: 'user_message', data: { text: 'привет', _seq: 1 } },
    });
    expect(validMsg.event).toBe('user_message');
    expect(validMsg.id).toBe('v2.eyJkIjp7fX0.sig_ok-1');
    expect(validMsg.data.seq).toBe(1);

    // Existing poisoned cursor in DB must not be re-persisted during Channel C catch-up.
    await localDb.setSyncCursor('conv:conv_poison_1', 0, 'revoked');
    vi.spyOn(api, 'getConversationMessages').mockResolvedValueOnce([
      {
        id: 'msg_u_1',
        conversation_id: 'conv_poison_1',
        owner_id: 'imp_u_val',
        seq: 1,
        role: 'user',
        content: 'привет',
        surface: 'desktop',
        created_at: '2026-12-27T02:38:11Z',
      },
    ]);
    await realtimeSync.catchUpConversation('conv_poison_1', null);
    const cur = await localDb.getSyncCursor('conv:conv_poison_1');
    expect(cur?.last_seq).toBe(1);
    expect(cur?.last_event_id).toBe('');
  });

  it('ignores stale activation hydration when switching conversations rapidly (activationSeq)', async () => {
    await localDb.upsertConversations([
      {
        id: 'conv_fast_a',
        owner_id: 'imp_u_val',
        title: 'Chat A',
        title_generated: false,
        kind: 'chat',
        primary_surface: 'desktop',
        pinned: false,
        archived: false,
        unread_count: 0,
        message_count: 1,
        preview: 'Msg A',
        last_seq: 1,
        local_read_seq: 1,
        project_id: null,
        updated_at: '2026-12-28T10:00:00Z',
        created_at: '2026-12-28T10:00:00Z',
        is_draft: false,
      },
      {
        id: 'conv_fast_b',
        owner_id: 'imp_u_val',
        title: 'Chat B',
        title_generated: false,
        kind: 'chat',
        primary_surface: 'desktop',
        pinned: false,
        archived: false,
        unread_count: 0,
        message_count: 1,
        preview: 'Msg B',
        last_seq: 1,
        local_read_seq: 1,
        project_id: null,
        updated_at: '2026-12-28T10:01:00Z',
        created_at: '2026-12-28T10:01:00Z',
        is_draft: false,
      },
    ]);
    await localDb.upsertMessages([
      {
        id: 'msg_a_1',
        client_msg_id: null,
        conversation_id: 'conv_fast_a',
        owner_id: 'imp_u_val',
        seq: 1,
        role: 'user',
        content: 'Message from Chat A',
        status: 'delivered',
        type: 'message',
        surface: 'desktop',
        actor_id: 'imp_u_val',
        attachments_json: null,
        meta_json: null,
        ts: '2026-12-28T10:00:01Z',
        optimistic_state: null,
        raw_json: null,
      },
      {
        id: 'msg_b_1',
        client_msg_id: null,
        conversation_id: 'conv_fast_b',
        owner_id: 'imp_u_val',
        seq: 1,
        role: 'user',
        content: 'Message from Chat B',
        status: 'delivered',
        type: 'message',
        surface: 'desktop',
        actor_id: 'imp_u_val',
        attachments_json: null,
        meta_json: null,
        ts: '2026-12-28T10:01:01Z',
        optimistic_state: null,
        raw_json: null,
      },
    ]);

    const origListMessages = localDb.listMessages.bind(localDb);
    let releaseA: () => void = () => {};
    const gateA = new Promise<void>((resolve) => {
      releaseA = resolve;
    });
    vi.spyOn(localDb, 'listMessages').mockImplementation(async (convId: string) => {
      if (convId === 'conv_fast_a') {
        await gateA;
      }
      return origListMessages(convId);
    });

    const emitted: Array<{ convId: string; ids: string[] }> = [];
    const unsub = realtimeSync.subscribe({
      onMessagesChanged: (convId, msgs) => {
        emitted.push({ convId, ids: msgs.map((m) => m.id) });
      },
    });

    const pA = realtimeSync.activateConversation('conv_fast_a', 'imp_u_val');
    const pB = realtimeSync.activateConversation('conv_fast_b', 'imp_u_val');
    await pB;
    releaseA();
    const resA = await pA;

    expect(resA).toEqual([]);
    expect(realtimeSync.getActiveConversationId()).toBe('conv_fast_b');
    expect(emitted.some((e) => e.convId === 'conv_fast_a')).toBe(false);
    expect(emitted.some((e) => e.convId === 'conv_fast_b' && e.ids.includes('msg_b_1'))).toBe(true);
    unsub();
  });

  it('exports canonical Gateway SSE control_events and stream_reconnect_reasons matching /v1/events/contract', async () => {
    const mod = await import('../realtimeSync');
    expect([...mod.SSE_CONTROL_EVENTS]).toEqual([
      'access_revoked',
      'session_revoked',
      'stream_revoked',
      'token_expired',
      'stream_reconnect',
    ]);
    expect([...mod.STREAM_RECONNECT_REASONS]).toEqual([
      'revocation_check_failed',
      'cursor_expired',
      'queue_overflow',
    ]);

    // Control frames on Channel B must never produce a persisted sync cursor ID
    const ctrl = unwrapChannelBPayload({
      conversation_id: 'conv_ctrl_1',
      owner_id: 'imp_u_val',
      id: 'v2.eyJhIjoiMTc2NjcyNjAwMDAwMC0wIn0.sig123',
      event: 'stream_reconnect',
      data: { reason: 'queue_overflow' },
    });
    expect(ctrl.event).toBe('stream_reconnect');
    expect(ctrl.id).toBe('');
    expect(ctrl.data.reason).toBe('queue_overflow');

    const tok = unwrapChannelBPayload({
      conversation_id: 'conv_ctrl_1',
      owner_id: 'imp_u_val',
      id: '1766726000002-0',
      event: 'token_expired',
      data: { reason: 'token_expired' },
    });
    expect(tok.event).toBe('token_expired');
    expect(tok.id).toBe('');
  });
});
