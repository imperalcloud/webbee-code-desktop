import { describe, expect, it } from 'vitest';
import type { ConversationSummary } from '@imperal/ui-kit/work';
import {
  buildSyntheticAgentConversation,
  findLiveRemoteAgent,
  resolveObservedRemoteAgent,
  shouldAutoUpgradeChatToNativeDesktop,
  shouldPreserveSelectedConversationOnListSync,
} from '../remoteAgentSteering';
import type { LocalMachineContext, RichLiveAgent } from '../liveAgents';
import { createLocalAgentSession } from '../../features/conversations/agentSessionsStore';

function makeLocalCtx(overrides: Partial<LocalMachineContext> = {}): LocalMachineContext {
  return {
    localSessionIds: new Set<string>(),
    localDeviceIds: new Set<string>(['dev-mac-1']),
    localHostname: 'val-mac',
    localDeviceName: 'Val Mac',
    localMachineIds: new Set<string>(['mach-mac-1']),
    ...overrides,
  };
}

function makeConv(
  overrides: Partial<ConversationSummary> & Record<string, unknown> = {}
): ConversationSummary {
  return {
    id: 'conv_default',
    title: 'General chat',
    room_id: '',
    room_name: '',
    surface: 'desktop',
    updated_at: '2026-12-22T08:00:00Z',
    message_count: 2,
    ...overrides,
  } as ConversationSummary;
}

describe('remoteAgentSteering SSoT', () => {
  it('returns null for a regular personal Webbee conversation', () => {
    const conv = makeConv({ id: 'conv_user_1', surface: 'desktop' });
    const live: RichLiveAgent[] = [
      {
        id: 'conv_user_1',
        name: 'Webbee',
        state: 'work',
        category: 'cloud',
        surface: 'web-panel',
      },
    ];
    expect(resolveObservedRemoteAgent(conv, live, makeLocalCtx(), [])).toBeNull();
  });

  it('detects a live remote cloud / terminal / MCP agent and exposes steering metadata', () => {
    const liveAgent: RichLiveAgent = {
      id: 'mcp-user-a1b2c3d4',
      name: 'Linux Worker Agent',
      state: 'wait',
      category: 'terminal',
      surface: 'terminal',
      device: {
        id: 'dev-linux-9',
        name: 'ubuntu-prod',
        host: 'ubuntu-prod',
        kind: 'terminal',
      },
      task: 'Checking nginx config',
      need: 'Approve restart of nginx?',
    };
    const conv = makeConv({ id: 'mcp-user-a1b2c3d4', title: 'Linux Worker Agent', surface: 'terminal' });
    const observed = resolveObservedRemoteAgent(conv, [liveAgent], makeLocalCtx(), []);

    expect(observed).not.toBeNull();
    expect(observed?.sessionId).toBe('mcp-user-a1b2c3d4');
    expect(observed?.name).toBe('Linux Worker Agent');
    expect(observed?.state).toBe('wait');
    expect(observed?.category).toBe('terminal');
    expect(observed?.location.isLocal).toBe(false);
    expect(observed?.need).toBe('Approve restart of nginx?');
    expect(observed?.isLive).toBe(true);
    expect(observed?.canReply).toBe(true);
    expect(observed?.canPoke).toBe(true);
  });

  it('returns null for a conversation owned by an open local Desktop agent tab', () => {
    const localTab = createLocalAgentSession(1, null, null, 'Desktop Agent', {
      conversationId: 'conv_local_12345678',
    });
    const liveAgent: RichLiveAgent = {
      id: 'conv_local_12345678',
      name: 'Desktop Agent',
      state: 'work',
      category: 'desktop',
      surface: 'desktop',
    };
    const conv = makeConv({ id: 'conv_local_12345678', surface: 'desktop' });
    expect(resolveObservedRemoteAgent(conv, [liveAgent], makeLocalCtx(), [localTab])).toBeNull();
  });

  it('falls back to historical external agent steering for offline terminal/MCP threads', () => {
    const mcpConv = makeConv({
      id: 'mcp-u1-99887766',
      title: 'Nightly MCP Agent',
      surface: 'mcp',
    });
    const observedMcp = resolveObservedRemoteAgent(mcpConv, [], makeLocalCtx(), []);

    expect(observedMcp).not.toBeNull();
    expect(observedMcp?.sessionId).toBe('mcp-u1-99887766');
    expect(observedMcp?.category).toBe('mcp');
    expect(observedMcp?.isLive).toBe(false);
    expect(observedMcp?.canReply).toBe(true);
    expect(observedMcp?.canPoke).toBe(true);

    const terminalConv = makeConv({
      id: 'cli-u1-77665544',
      title: 'Nightly CLI Agent',
      surface: 'terminal',
    });
    const observedCli = resolveObservedRemoteAgent(terminalConv, [], makeLocalCtx(), []);

    expect(observedCli).not.toBeNull();
    expect(observedCli?.sessionId).toBe('cli-u1-77665544');
    expect(observedCli?.category).toBe('terminal');
    expect(observedCli?.isLive).toBe(false);
    expect(observedCli?.canReply).toBe(true);
    expect(observedCli?.canPoke).toBe(true);
  });

  it('matches live agents by exact id or >=8-char tail and ignores personal chats', () => {
    const live: RichLiveAgent[] = [
      { id: 'marathon-u1-deadbeef1234', name: 'CLI Sister', state: 'work', category: 'terminal', surface: 'terminal' },
      { id: 'chat-personal-1', name: 'Webbee', state: 'idle', category: 'cloud', surface: 'telegram' },
    ];
    expect(findLiveRemoteAgent('deadbeef1234', live)?.id).toBe('marathon-u1-deadbeef1234');
    expect(findLiveRemoteAgent('chat-personal-1', live)).toBeNull();
  });

  it('builds a synthetic conversation summary so clicking a remote agent opens chat instead of Agent Room', () => {
    const liveAgent: RichLiveAgent = {
      id: 'mcp-u1-11223344',
      name: 'Remote Reviewer',
      state: 'work',
      category: 'mcp',
      surface: 'mcp',
      updatedAt: 1766380000,
    };
    const synthetic = buildSyntheticAgentConversation(liveAgent.id, liveAgent);
    expect(synthetic.id).toBe('mcp-u1-11223344');
    expect(synthetic.title).toBe('Remote Reviewer');
    expect(synthetic.surface).toBe('mcp');
    expect(synthetic.updated_at).toContain('2025-12-22');
  });

  it('handles cross-account shared agents, preserves ownerId/ownerLabel/right and forbids cross-account poke unless explicitly allowed', () => {
    const sharedAgent: RichLiveAgent = {
      id: 'ag_dmitrii_wpanel_9988',
      name: 'agent:ag_dmitrii_wpanel_9988',
      state: 'work',
      category: 'shared',
      surface: 'mcp',
      projectInfo: { name: 'wPanel', cwd: '/srv/wpanel' },
      device: { name: 'wpanel-node-1', client: 'Claude Code' },
      owner_id: 'imp_u_dmitrii',
      owner_label: 'dmitrii@example.com',
      share_id: 'sh_wpanel_1',
      access: { kind: 'shared', owner_id: 'imp_u_dmitrii', right: 'view' },
      task: 'Deploying wPanel hotfix',
      current_activity: 'Running smoke checks on nginx',
      usage: { credits: 420, tokens: 12800, steps: 9 },
    };
    const shares = [
      {
        id: 'sh_wpanel_1',
        resource_type: 'agent' as const,
        resource_id: 'ag_dmitrii_wpanel_9988',
        resource_label: 'Dmitrii wPanel Agent',
        grantee_kind: 'user' as const,
        grantee_id: 'imp_u_me',
        right: 'view' as const,
        status: 'active' as const,
        direction: 'incoming' as const,
        granted_by: 'imp_u_dmitrii',
        granted_by_label: 'dmitrii@example.com',
      },
    ];
    const conv = makeConv({
      id: 'ag_dmitrii_wpanel_9988',
      title: 'agent:ag_dmitrii_wpanel_9988',
      surface: 'mcp',
    });
    const observed = resolveObservedRemoteAgent(conv, [sharedAgent], makeLocalCtx(), [], [], shares);

    expect(observed).not.toBeNull();
    expect(observed?.name).toBe('Dmitrii wPanel Agent');
    expect(observed?.isSharedFromOther).toBe(true);
    expect(observed?.ownerId).toBe('imp_u_dmitrii');
    expect(observed?.ownerLabel).toBe('dmitrii@example.com');
    expect(observed?.shareRight).toBe('view');
    expect(observed?.projectName).toBe('wPanel');
    expect(observed?.machineName).toBe('wpanel-node-1');
    expect(observed?.clientName).toBe('Claude Code');
    expect(observed?.cwd).toBe('/srv/wpanel');
    expect(observed?.usage?.credits).toBe(420);
    expect(observed?.canReply).toBe(false);
    expect(observed?.canPoke).toBe(false);
  });

  it('ignores non-agent shared entries (project/conversation) in live sessions and matches pending confirmation gates with real options', () => {
    const projectShareLive: RichLiveAgent = {
      id: 'proj_shared_1234',
      name: 'Client Project',
      state: 'idle',
      category: 'shared',
      resource_type: 'project',
      access: { kind: 'shared', owner_id: 'imp_u_other', right: 'work' },
    };
    expect(findLiveRemoteAgent('proj_shared_1234', [projectShareLive])).toBeNull();

    const waitingAgent: RichLiveAgent = {
      id: 'cli-u1-deadbeef9999',
      name: 'Release Agent',
      state: 'wait',
      category: 'terminal',
      surface: 'terminal',
      task: 'Deploying release',
    };
    const gate = {
      confirmation_id: 'conf_123',
      action: 'deploy.release',
      user_id: 'imp_u_me',
      status: 'pending',
      requires_panel_release: false,
      human_only: false,
      summary: 'Deploy v0.2.31 to production?',
      params: {
        session_id: 'cli-u1-deadbeef9999',
        options: ['Deploy now', 'Hold'],
      },
    };
    const conv = makeConv({ id: 'cli-u1-deadbeef9999', surface: 'terminal' });
    const observed = resolveObservedRemoteAgent(conv, [waitingAgent], makeLocalCtx(), [], [gate]);

    expect(observed?.state).toBe('wait');
    expect(observed?.waitingFor).toBe('you');
    expect(observed?.pendingGate?.confirmation_id).toBe('conf_123');
    expect(observed?.question).toBe('Deploy v0.2.31 to production?');
    expect(observed?.options).toEqual(['Deploy now', 'Hold']);
  });

  it('never turns the user’s own regular project chat with access.kind="own" into a shared view-only Cloud Agent', () => {
    const conv = makeConv({
      id: 'conv_proj_chat_1',
      title: 'Imperal Cloud chat',
      surface: 'desktop',
    });
    const ownChatLive: RichLiveAgent = {
      id: 'conv_proj_chat_1',
      name: 'Webbee',
      state: 'work',
      category: 'cloud',
      surface: 'desktop',
      owner_id: 'imp_u_tE-J9c_NxX',
      access: {
        kind: 'own',
        owner_id: 'imp_u_tE-J9c_NxX',
        right: 'owner',
      },
      actions: {
        can_reply: true,
        can_poke: false,
      },
    };
    expect(findLiveRemoteAgent('conv_proj_chat_1', [ownChatLive])).toBeNull();
    expect(resolveObservedRemoteAgent(conv, [ownChatLive], makeLocalCtx(), [])).toBeNull();
  });

  it('never marks the user’s own live terminal/cloud agent with access.kind="own" as shared view-only', () => {
    const conv = makeConv({
      id: 'coding-imp_u_tE-J9c_NxX-abcd1234',
      title: 'My Own Worker',
      surface: 'terminal',
    });
    const ownAgent: RichLiveAgent = {
      id: 'coding-imp_u_tE-J9c_NxX-abcd1234',
      name: 'My Own Worker',
      state: 'work',
      category: 'terminal',
      surface: 'terminal',
      owner_id: 'imp_u_tE-J9c_NxX',
      access: {
        kind: 'own',
        owner_id: 'imp_u_tE-J9c_NxX',
        right: 'owner',
      },
    };
    const observed = resolveObservedRemoteAgent(conv, [ownAgent], makeLocalCtx(), []);
    expect(observed).not.toBeNull();
    expect(observed?.isSharedFromOther).toBeUndefined();
    expect(observed?.ownerId).toBeUndefined();
    expect(observed?.shareRight).toBeUndefined();
    expect(observed?.canReply).toBe(true);
    expect(observed?.canApprove).toBe(true);
  });

  it('enforces canonical Coworking v2 canApprove (only owner/manage/decide, never work/view) for shared agents', () => {
    const baseAgent: Omit<RichLiveAgent, 'access'> = {
      id: 'ag_shared_collab_1',
      name: 'Shared Deploy Agent',
      state: 'wait',
      category: 'shared',
      surface: 'mcp',
      owner_id: 'imp_u_owner',
      owner_label: 'owner@example.com',
      share_id: 'sh_collab_1',
      need: 'Approve migration?',
    };
    const conv = makeConv({ id: 'ag_shared_collab_1', surface: 'mcp' });

    const asView = resolveObservedRemoteAgent(
      conv,
      [{ ...baseAgent, access: { kind: 'shared_in', owner_id: 'imp_u_owner', right: 'view' } }],
      makeLocalCtx(),
      []
    );
    expect(asView?.canReply).toBe(false);
    expect(asView?.canPoke).toBe(false);
    expect(asView?.canApprove).toBe(false);

    const asWork = resolveObservedRemoteAgent(
      conv,
      [{ ...baseAgent, access: { kind: 'shared_in', owner_id: 'imp_u_owner', right: 'work' } }],
      makeLocalCtx(),
      []
    );
    expect(asWork?.canReply).toBe(true);
    expect(asWork?.canPoke).toBe(true);
    expect(asWork?.canApprove).toBe(false);

    const asDecide = resolveObservedRemoteAgent(
      conv,
      [{ ...baseAgent, access: { kind: 'shared_in', owner_id: 'imp_u_owner', right: 'decide' } }],
      makeLocalCtx(),
      []
    );
    expect(asDecide?.canReply).toBe(true);
    expect(asDecide?.canPoke).toBe(true);
    expect(asDecide?.canApprove).toBe(true);

    const asManage = resolveObservedRemoteAgent(
      conv,
      [{ ...baseAgent, access: { kind: 'shared_in', owner_id: 'imp_u_owner', right: 'manage' } }],
      makeLocalCtx(),
      []
    );
    expect(asManage?.canReply).toBe(true);
    expect(asManage?.canPoke).toBe(true);
    expect(asManage?.canApprove).toBe(true);
  });
});

describe('shouldAutoUpgradeChatToNativeDesktop', () => {
  it('enables native Desktop execution for own cloud/new chats when local coding is enabled and online', () => {
    expect(
      shouldAutoUpgradeChatToNativeDesktop({
        enableLocalCoding: true,
        isOnline: true,
      })
    ).toBe(true);
  });

  it('keeps offline, resend, non-desktop, observed remote agent, and shared-in threads on their existing routes', () => {
    expect(
      shouldAutoUpgradeChatToNativeDesktop({
        enableLocalCoding: false,
        isOnline: true,
      })
    ).toBe(false);
    expect(
      shouldAutoUpgradeChatToNativeDesktop({
        enableLocalCoding: true,
        isOnline: false,
      })
    ).toBe(false);
    expect(
      shouldAutoUpgradeChatToNativeDesktop({
        enableLocalCoding: true,
        isOnline: true,
        isResend: true,
      })
    ).toBe(false);
    expect(
      shouldAutoUpgradeChatToNativeDesktop({
        enableLocalCoding: true,
        isOnline: true,
        isSharedViewOnly: true,
      })
    ).toBe(false);
    expect(
      shouldAutoUpgradeChatToNativeDesktop({
        enableLocalCoding: true,
        isOnline: true,
        isSharedIn: true,
      })
    ).toBe(false);
    expect(
      shouldAutoUpgradeChatToNativeDesktop({
        enableLocalCoding: true,
        isOnline: true,
        observedRemoteAgent: {
          sessionId: 'mcp-remote-1',
        } as never,
      })
    ).toBe(false);
  });
});

describe('shouldPreserveSelectedConversationOnListSync', () => {
  it('preserves synthetic remote terminal/MCP/cloud agent conversations of the same owner when absent from /v1/conversations', () => {
    const remoteCli = makeConv({
      id: 'coding-imp_u_me-linux9999',
      title: 'Linux Agent',
      surface: 'terminal',
      owner_id: 'imp_u_me',
    });
    expect(
      shouldPreserveSelectedConversationOnListSync({
        selected: remoteCli,
        currentUserId: 'imp_u_me',
        liveAgents: [],
      })
    ).toBe(true);

    const remoteMcp = makeConv({
      id: 'mcp-imp_u_me-1234',
      title: 'MCP Session',
      surface: 'mcp',
      owner_id: 'imp_u_me',
    });
    expect(
      shouldPreserveSelectedConversationOnListSync({
        selected: remoteMcp,
        currentUserId: 'imp_u_me',
        liveAgents: [],
      })
    ).toBe(true);

    const matchedLiveOnly = makeConv({
      id: 'ag_remote_custom_1',
      title: 'Remote Worker',
      surface: 'desktop',
      owner_id: 'imp_u_me',
    });
    const liveAgent: RichLiveAgent = {
      id: 'ag_remote_custom_1',
      name: 'Remote Worker',
      state: 'work',
      category: 'terminal',
      surface: 'terminal',
      owner_id: 'imp_u_me',
    };
    expect(
      shouldPreserveSelectedConversationOnListSync({
        selected: matchedLiveOnly,
        currentUserId: 'imp_u_me',
        liveAgents: [liveAgent],
      })
    ).toBe(true);
  });

  it('preserves drafts, explicit agent rooms, and foreign-owner shared threads, but allows normal deleted own chats to clear', () => {
    const ownNormalChat = makeConv({
      id: 'conv_deleted_1',
      title: 'Old Chat',
      surface: 'desktop',
      owner_id: 'imp_u_me',
    });
    expect(
      shouldPreserveSelectedConversationOnListSync({
        selected: ownNormalChat,
        currentUserId: 'imp_u_me',
        liveAgents: [],
      })
    ).toBe(false);

    expect(
      shouldPreserveSelectedConversationOnListSync({
        selected: ownNormalChat,
        currentUserId: 'imp_u_me',
        liveAgents: [],
        isDraft: true,
      })
    ).toBe(true);

    const sharedFromOther = makeConv({
      id: 'conv_shared_9',
      title: 'Colleague Chat',
      surface: 'desktop',
      owner_id: 'imp_u_other',
    });
    expect(
      shouldPreserveSelectedConversationOnListSync({
        selected: sharedFromOther,
        currentUserId: 'imp_u_me',
        liveAgents: [],
      })
    ).toBe(true);
  });
});
