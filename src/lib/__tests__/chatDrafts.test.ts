import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearAllChatDrafts,
  clearChatDraft,
  getChatDraft,
  getChatDraftSummary,
  hasAnyChatDraft,
  listChatDraftIds,
  moveChatDraft,
  saveChatDraft,
  setChatDraftOwner,
  subscribeChatDrafts,
} from '../chatDrafts';
import { buildWorkspaceSidebarModel } from '../workspaceSidebarAdapter';
import { createDefaultWorkspaceSidebarPrefs } from '../workspaceSidebarState';
import { createLocalAgentSession } from '../../features/conversations/agentSessionsStore';

describe('chatDrafts (per-chat & per-agent unsent drafts with attachments)', () => {
  let backingStore: Map<string, string>;

  beforeEach(() => {
    backingStore = new Map<string, string>();
    (globalThis as unknown as { window: Record<string, unknown> }).window = {
      localStorage: {
        getItem: (k: string) => backingStore.get(k) ?? null,
        setItem: (k: string, v: string) => {
          backingStore.set(k, String(v));
        },
        removeItem: (k: string) => {
          backingStore.delete(k);
        },
      },
    };
    setChatDraftOwner('imp_u_reset');
    clearAllChatDrafts();
    setChatDraftOwner('imp_u_alice');
    clearAllChatDrafts();
  });

  it('preserves unsent text AND attached files per chat when switching between chats', () => {
    const mockFileA = {
      id: 'att_a1',
      name: 'invoice.pdf',
      mimeType: 'application/pdf',
      size: 4096,
      status: 'ready' as const,
      file_id: 'file_bus_101',
      progress: 100,
    };
    const mockFileB = {
      id: 'att_b1',
      name: 'screenshot.png',
      mimeType: 'image/png',
      size: 12000,
      status: 'ready' as const,
      fileId: 'file_bus_202',
      progress: 100,
    };

    saveChatDraft('conv_alpha', {
      text: 'Please review the attached invoice',
      attachments: [mockFileA],
    });
    saveChatDraft('conv_beta', {
      text: '',
      attachments: [mockFileB],
    });

    const draftA = getChatDraft<typeof mockFileA>('conv_alpha');
    expect(draftA?.text).toBe('Please review the attached invoice');
    expect(draftA?.runtimeAttachments).toEqual([mockFileA]);
    expect(draftA?.attachments).toHaveLength(1);
    expect(draftA?.attachments[0]).toMatchObject({
      file_id: 'file_bus_101',
      name: 'invoice.pdf',
      mime_type: 'application/pdf',
      status: 'ready',
    });

    const draftB = getChatDraft<typeof mockFileB>('conv_beta');
    expect(draftB?.text).toBe('');
    expect(draftB?.runtimeAttachments).toEqual([mockFileB]);
    expect(draftB?.attachments[0]).toMatchObject({
      file_id: 'file_bus_202',
      name: 'screenshot.png',
    });

    expect(Array.from(listChatDraftIds()).sort()).toEqual(['conv_alpha', 'conv_beta']);
    expect(getChatDraftSummary('conv_alpha')).toMatchObject({
      hasText: true,
      attachmentCount: 1,
      preview: 'Please review the attached invoice',
    });
    expect(getChatDraftSummary('conv_beta')).toMatchObject({
      hasText: false,
      attachmentCount: 1,
    });
  });

  it('persists serializable drafts (text + file_id refs) across desktop restart and isolates owners (Zero-Trust)', () => {
    saveChatDraft('conv_persist', {
      text: 'Draft before app restart',
      attachments: [
        {
          id: 'att_p1',
          name: 'report.md',
          mime_type: 'text/markdown',
          size: 512,
          status: 'ready',
          file_id: 'file_bus_999',
        },
      ],
    });

    // Switch to another user -> Alice's drafts must not leak
    setChatDraftOwner('imp_u_bob');
    expect(getChatDraft('conv_persist')).toBeNull();
    expect(listChatDraftIds().size).toBe(0);

    // Switch back to Alice -> reloads from localStorage (simulating fresh app launch)
    setChatDraftOwner('imp_u_alice');
    const restored = getChatDraft('conv_persist');
    expect(restored?.text).toBe('Draft before app restart');
    expect(restored?.attachments).toHaveLength(1);
    expect(restored?.attachments[0]).toMatchObject({
      file_id: 'file_bus_999',
      name: 'report.md',
      status: 'ready',
    });
  });

  it('moves draft on draft-id promotion and clears draft on send with reactive listener notifications', () => {
    const listener = vi.fn();
    const unsub = subscribeChatDrafts(listener);

    saveChatDraft('draft-local-1', { text: 'Hello cloud', attachments: [] });
    expect(listener).toHaveBeenCalledTimes(1);

    moveChatDraft('draft-local-1', 'conv_srv_42');
    expect(getChatDraft('draft-local-1')).toBeNull();
    expect(getChatDraft('conv_srv_42')?.text).toBe('Hello cloud');
    expect(hasAnyChatDraft(['draft-local-1', 'conv_srv_42'])).toBe(true);

    clearChatDraft('conv_srv_42');
    expect(getChatDraft('conv_srv_42')).toBeNull();
    expect(listChatDraftIds().size).toBe(0);
    expect(listener.mock.calls.length).toBeGreaterThanOrEqual(3);

    unsub();
  });

  it('marks sidebar conversations and local agents with hasDraft when present in draftItemIds', () => {
    const localAgent = createLocalAgentSession(1);
    localAgent.id = 'local_agent_draft_1';
    localAgent.title = 'Repo Helper';
    localAgent.conversationId = 'conv_linked_1';

    saveChatDraft('conv_1', { text: 'Unfinished message', attachments: [] });
    saveChatDraft(localAgent.id, {
      text: '',
      attachments: [
        { id: 'f1', name: 'spec.pdf', status: 'ready', fileId: 'file_77' },
      ],
    });

    const model = buildWorkspaceSidebarModel({
      projects: [],
      conversations: [
        {
          id: 'conv_1',
          room_id: 'desktop',
          room_name: 'Desktop',
          surface: 'desktop',
          title: 'Billing chat',
          updated_at: '2026-12-30T19:00:00Z',
          message_count: 2,
        },
        {
          id: 'conv_2',
          room_id: 'desktop',
          room_name: 'Desktop',
          surface: 'desktop',
          title: 'Clean chat',
          updated_at: '2026-12-30T19:01:00Z',
          message_count: 2,
        },
      ],
      localAgents: [localAgent],
      draftItemIds: listChatDraftIds(),
      prefs: createDefaultWorkspaceSidebarPrefs(),
      currentUserId: 'imp_u_alice',
    });

    const allChats = model.chats;
    const conv1Row = allChats.find((i) => i.id === 'conv_1');
    const conv2Row = allChats.find((i) => i.id === 'conv_2');
    const agentRow = allChats.find((i) => i.id === localAgent.id);

    expect(conv1Row?.hasDraft).toBe(true);
    expect(conv2Row?.hasDraft).toBe(false);
    expect(agentRow?.hasDraft).toBe(true);
  });
});
