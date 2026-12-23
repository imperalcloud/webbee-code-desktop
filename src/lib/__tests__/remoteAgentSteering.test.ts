import { describe, expect, it } from 'vitest';
import type { ConversationSummary } from '@imperal/ui-kit/work';
import {
  buildSyntheticAgentConversation,
  findLiveRemoteAgent,
  resolveObservedRemoteAgent,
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

function makeConv(overrides: Partial<ConversationSummary> = {}): ConversationSummary {
  return {
    id: 'conv_default',
    title: 'General chat',
    room_id: '',
    room_name: '',
    surface: 'desktop',
    updated_at: '2026-12-22T08:00:00Z',
    message_count: 2,
    ...overrides,
  };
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
});
