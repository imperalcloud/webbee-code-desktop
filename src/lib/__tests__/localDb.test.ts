import { beforeEach, describe, expect, it } from 'vitest';
import {
  isDraftConversationId,
  localConversationToUi,
  localDb,
  localMessageToUi,
  makeClientMsgId,
  makeDraftConversationId,
  setLocalDbFallbackUserId,
  uiConversationToLocal,
  type LocalConversation,
  type LocalMessage,
} from '../localDb';

function makeLocalConv(overrides: Partial<LocalConversation> = {}): LocalConversation {
  const now = '2026-12-26T05:00:00.000Z';
  return {
    id: 'conv_1',
    owner_id: 'imp_u_alice',
    project_id: null,
    title: 'Initial Chat',
    title_generated: false,
    kind: 'chat',
    primary_surface: 'desktop',
    pinned: false,
    archived: false,
    message_count: 0,
    preview: '',
    last_seq: 0,
    local_read_seq: 0,
    unread_count: 0,
    updated_at: now,
    created_at: now,
    is_draft: false,
    access_json: null,
    raw_json: null,
    ...overrides,
  };
}

function makeLocalMsg(overrides: Partial<LocalMessage> = {}): LocalMessage {
  return {
    id: 'msg_1',
    client_msg_id: null,
    conversation_id: 'conv_1',
    owner_id: 'imp_u_alice',
    seq: 1,
    role: 'user',
    content: 'Hello world',
    status: 'delivered',
    type: 'text',
    surface: 'desktop',
    actor_id: 'imp_u_alice',
    attachments_json: null,
    meta_json: null,
    ts: '2026-12-26T05:00:01.000Z',
    optimistic_state: null,
    raw_json: null,
    ...overrides,
  };
}

describe('localDb — Local-First SQLite Store TS client & Zero-Trust isolation', () => {
  beforeEach(async () => {
    setLocalDbFallbackUserId('imp_u_alice');
    await localDb.wipeCurrentUser();
    setLocalDbFallbackUserId('imp_u_bob');
    await localDb.wipeCurrentUser();
    setLocalDbFallbackUserId('imp_u_alice');
  });

  it('enforces Zero-Trust per-user isolation and wipeCurrentUser removes only the active user', async () => {
    setLocalDbFallbackUserId('imp_u_alice');
    await localDb.upsertConversations([makeLocalConv({ id: 'conv_alice', title: 'Alice Secret' })]);
    await localDb.upsertMessages([
      makeLocalMsg({ id: 'msg_alice', conversation_id: 'conv_alice', content: 'Top secret' }),
    ]);

    setLocalDbFallbackUserId('imp_u_bob');
    expect(await localDb.listConversations()).toEqual([]);
    await localDb.upsertConversations([
      makeLocalConv({ id: 'conv_bob', owner_id: 'imp_u_bob', title: 'Bob Thread' }),
    ]);

    setLocalDbFallbackUserId('imp_u_alice');
    expect((await localDb.listConversations()).map((c) => c.id)).toEqual(['conv_alice']);
    expect(await localDb.wipeCurrentUser()).toBe(true);
    expect(await localDb.listConversations()).toEqual([]);
    expect(await localDb.listMessages('conv_alice')).toEqual([]);

    setLocalDbFallbackUserId('imp_u_bob');
    expect((await localDb.listConversations()).map((c) => c.id)).toEqual(['conv_bob']);
  });

  it('creates instant draft-<uuid> chats, promotes them atomically, and deduplicates optimistic client_msg_id', async () => {
    const draftId = makeDraftConversationId();
    expect(isDraftConversationId(draftId)).toBe(true);
    const clientMsgId = makeClientMsgId();
    expect(clientMsgId.startsWith('cm-')).toBe(true);

    const draft = await localDb.createDraftConversation({
      draft_id: draftId,
      title: 'Draft Title',
      project_id: 'proj_1',
    });
    expect(draft.id).toBe(draftId);
    expect(draft.is_draft).toBe(true);

    await localDb.upsertMessages([
      makeLocalMsg({
        id: `local-${clientMsgId}`,
        client_msg_id: clientMsgId,
        conversation_id: draftId,
        seq: 0,
        content: 'First optimistic message',
        status: 'sending',
        optimistic_state: 'sending',
      }),
    ]);

    const promoted = await localDb.promoteDraftConversation(draftId, 'conv_real_42', 'Server Title');
    expect(promoted?.id).toBe('conv_real_42');
    expect(promoted?.is_draft).toBe(false);
    expect(promoted?.title).toBe('Server Title');

    const reconciled = await localDb.reconcileOptimisticMessage({
      client_msg_id: clientMsgId,
      server_id: 'msg_srv_1',
      conversation_id: 'conv_real_42',
      seq: 1,
      ts: '2026-12-26T05:00:05.000Z',
    });
    expect(reconciled).toBe(true);

    // Duplicate user_message echo with same client_msg_id must not create a second bubble
    await localDb.applyConversationEvent(
      'user_message',
      {
        id: 'msg_srv_1',
        client_msg_id: clientMsgId,
        conversation_id: 'conv_real_42',
        owner_id: 'imp_u_alice',
        sender_id: 'imp_u_alice',
        role: 'user',
        content: 'First optimistic message',
        text: 'First optimistic message',
        seq: 1,
        ts: '2026-12-26T05:00:05.000Z',
      },
      'conv_real_42'
    );

    const msgs = await localDb.listMessages('conv_real_42');
    expect(msgs).toHaveLength(1);
    expect(msgs[0].id).toBe('msg_srv_1');
    expect(msgs[0].seq).toBe(1);
    expect(msgs[0].optimistic_state).toBeNull();
  });

  it('applies strict data.patch reducers, share.revoked purge, and caches all entity tables for bootstrap', async () => {
    await localDb.upsertConversations([makeLocalConv({ id: 'conv_patch', title: 'Old Title' })]);
    await localDb.applyConversationEvent('conversation.updated', {
      conversation_id: 'conv_patch',
      owner_id: 'imp_u_alice',
      actor_id: 'imp_u_alice',
      patch: { title: 'Patched Title', pinned: true, updated_at: '2026-12-26T05:02:00Z' },
    });
    const afterPatch = await localDb.listConversations();
    expect(afterPatch[0].title).toBe('Patched Title');
    expect(afterPatch[0].pinned).toBe(true);

    await localDb.replaceProjects([
      {
        id: 'proj_1',
        owner_id: 'imp_u_alice',
        name: 'Imperal',
        is_shared: false,
        archived: false,
        updated_at: '2026-12-26T05:00:00Z',
        data_json: '{"name":"Imperal"}',
      },
    ]);
    await localDb.replaceSharedWithMe([
      {
        id: 'share_1',
        resource_type: 'conversation',
        resource_id: 'conv_patch',
        owner_id: 'imp_u_owner',
        status: 'accepted',
        updated_at: '2026-12-26T05:00:00Z',
        data_json: '{"role":"editor"}',
      },
    ]);
    await localDb.replaceAgents([
      {
        id: 'sess_1',
        session_id: 'sess_1',
        owner_id: 'imp_u_alice',
        project_id: 'proj_1',
        category: 'local',
        updated_at: '2026-12-26T05:00:00Z',
        data_json: '{"title":"Desktop Agent"}',
      },
    ]);
    await localDb.replaceFilesMeta('conv:conv_patch', [
      {
        id: 'file_1',
        scope_key: 'conv:conv_patch',
        project_id: 'proj_1',
        owner_id: 'imp_u_alice',
        name: 'spec.md',
        updated_at: '2026-12-26T05:00:00Z',
        data_json: '{"size":1024}',
      },
    ]);
    await localDb.putAppsCache('installed', [
      {
        id: 'github',
        bucket: 'installed',
        updated_at: '2026-12-26T05:00:00Z',
        data_json: '{"name":"GitHub"}',
      },
    ]);
    await localDb.setSyncCursor('hub:conversations', 0, '1766725500000-0');

    const boot = await localDb.bootstrap();
    expect(boot.projects).toHaveLength(1);
    expect(boot.shared_with_me).toHaveLength(1);
    expect(boot.agents).toHaveLength(1);
    expect(boot.files_meta).toHaveLength(1);
    expect(boot.installed_apps).toHaveLength(1);
    expect(boot.sync_cursors.find((c) => c.scope_key === 'hub:conversations')?.last_event_id).toBe(
      '1766725500000-0'
    );

    const removed = await localDb.applyShareRevoked('conversation', 'conv_patch', 'share_1');
    expect(removed).toBeGreaterThanOrEqual(2);
    expect(await localDb.listConversations()).toEqual([]);
    expect(await localDb.listSharedWithMe()).toEqual([]);

    const uiConv = localConversationToUi(
      makeLocalConv({
        id: 'conv_ui',
        title: 'UI Conv',
        pinned: true,
        last_seq: 4,
        local_read_seq: 2,
        unread_count: 2,
      })
    );
    expect(uiConv.unread_count).toBe(2);
    const roundTrip = uiConversationToLocal(uiConv, 'imp_u_alice');
    expect(roundTrip.id).toBe('conv_ui');
    expect(roundTrip.pinned).toBe(true);

    const uiMsg = localMessageToUi(
      makeLocalMsg({ id: 'm_ui', seq: 3, client_msg_id: 'cm-1', optimistic_state: 'queued' })
    );
    expect(uiMsg.seq).toBe(3);
    expect(uiMsg.client_msg_id).toBe('cm-1');
    expect(uiMsg.optimistic_state).toBe('queued');
  });
});
