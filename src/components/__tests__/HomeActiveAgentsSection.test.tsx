import { describe, expect, it } from 'vitest';
import type { CloudShareRecord, ConfirmationGate } from '@imperal/ui-kit/work';
import {
  buildHomeActiveAgentCards,
  buildPreviewHomeActiveAgentCards,
} from '../HomeActiveAgentsSection';
import { createLocalAgentSession } from '../../features/conversations/agentSessionsStore';
import type { LocalMachineContext, RichLiveAgent } from '../../lib/liveAgents';

function makeLocalCtx(overrides: Partial<LocalMachineContext> = {}): LocalMachineContext {
  return {
    localSessionIds: new Set<string>(),
    localDeviceIds: new Set<string>(['dev-mac-1']),
    localHostname: 'val-mac',
    localDeviceName: 'Val MacBook Pro',
    localMachineIds: new Set<string>(['mach-mac-1']),
    ...overrides,
  };
}

describe('HomeActiveAgentsSection model builder (Home Screen under billing spend)', () => {
  it('builds a rich local Desktop agent card with device, thought, tool call, git status, reply, metrics, and consent question', () => {
    const localSession = createLocalAgentSession(
      1,
      null,
      {
        id: 'proj_desktop_1',
        path: '/Users/val-mac/Projects/webbee-code-desktop',
        name: 'webbee-code-desktop',
        repo_key: 'imperalcloud/webbee-code-desktop',
        git_branch: 'main',
        last_opened: 1798297200000,
      },
      'Desktop Release Agent',
      { conversationId: 'local-conv-1' }
    );
    localSession.running = true;
    localSession.usage = { tokens: 14200, credits: 84 };
    localSession.timeline = [
      { id: 't0', kind: 'user', text: 'Verify local-first SQLite sync', timestamp: 500 },
      { id: 't1', kind: 'thinking', text: 'Checking SQLite delta sync contract', timestamp: 1000 },
      { id: 't1b', kind: 'guide', text: 'Comparing WAL checkpoints before running tests', timestamp: 1500 },
      {
        id: 't2',
        kind: 'tool',
        text: 'bash',
        details: 'git status --short',
        durationMs: 120,
        timestamp: 2000,
      },
      {
        id: 't3',
        kind: 'assistant',
        text: 'Updated 3 files and verified unit tests.',
        timestamp: 3000,
      },
    ];
    localSession.pendingConfirm = {
      req_id: 'req_1',
      tool: 'bash',
      summary: 'Run cargo test in src-tauri?',
    };

    const cards = buildHomeActiveAgentCards({
      localSessions: [localSession],
      liveAgents: [],
      localMachineCtx: makeLocalCtx(),
    });

    expect(cards).toHaveLength(1);
    const card = cards[0];
    expect(card.source).toBe('local');
    expect(card.state).toBe('wait');
    expect(card.name).toBe('Desktop Release Agent');
    expect(card.deviceLabel).toBe('Val MacBook Pro');
    expect(card.projectName).toBe('webbee-code-desktop');
    expect(card.currentThought).toBe('Checking SQLite delta sync contract');
    expect(card.liveCommentary).toBe('Comparing WAL checkpoints before running tests');
    expect(card.currentTool).toBe('bash');
    expect(card.currentToolSummary).toBe('git status --short');
    expect(card.lastGit).toBe('git status --short');
    expect(card.lastReply).toBe('Updated 3 files and verified unit tests.');
    expect(card.pendingQuestion?.kind).toBe('consent');
    expect(card.pendingQuestion?.text).toBe('Run cargo test in src-tauri?');
    expect(card.usage?.tokens).toBe(14200);
    expect(card.usage?.credits).toBe(84);
    expect(card.canReply).toBe(true);
    expect(card.canApprove).toBe(true);
  });

  it('builds remote Terminal/MCP/Cloud/Shared cards with live_activity, real usage, direct question options, and scope-aware canReply', () => {
    const waitingTerminal: RichLiveAgent = {
      id: 'cli-u1-aabbccdd',
      name: 'Gateway Release Runner',
      surface: 'terminal',
      category: 'terminal',
      state: 'wait',
      needs_user: true,
      device: {
        name: 'whm-jump-prod',
        host: 'whm-jump-prod',
        client: 'Webbee CLI',
      },
      projectInfo: {
        name: 'imperal-auth-gateway',
        cwd: '/opt/imperal-auth-gateway',
      },
      live_activity: {
        current_thought: 'Preparing zero-downtime reload of gateway workers',
        current_tool: 'conn-ssh.run_command',
        current_tool_summary: 'bash scripts/deploy.sh check',
        last_git: 'master · clean',
        last_reply: 'Verified 42 bell sync tests on staging.',
        pending_question: {
          req_id: 'q_77',
          kind: 'question',
          question: 'Proceed with worker reload?',
          options: ['Restart now', 'Wait'],
        },
        updated_at: '2026-12-26T15:30:00Z',
      },
      usage: {
        steps: 14,
        tokens_in: 30000,
        cache: 12000,
        tokens_out: 6200,
        credits: 310,
        source: 'live',
      },
    };

    const sharedReadOnly: RichLiveAgent = {
      id: 'mcp-dmitrii-99887766',
      name: 'Claude Code MCP',
      surface: 'mcp',
      category: 'shared',
      state: 'work',
      busy: true,
      owner_id: 'imp_u_dmitrii',
      owner_label: 'dmitrii@example.com',
      access: {
        kind: 'shared_in',
        owner_id: 'imp_u_dmitrii',
        owner_label: 'dmitrii@example.com',
        right: 'view',
        capabilities: ['read'],
      },
      live_activity: {
        current_thought: 'Auditing API schema drift',
        current_tool: 'grep_code',
        current_tool_summary: 'search /v1/conversations',
        updated_at: '2026-12-26T15:29:00Z',
      },
      usage: {
        steps: 5,
        tokens: 9500,
        credits: 45,
        source: 'live',
      },
    };

    const personalWebbeeChat: RichLiveAgent = {
      id: 'conv_personal_1',
      name: 'Webbee',
      surface: 'telegram',
      state: 'work',
      busy: true,
    };

    const gate: ConfirmationGate = {
      confirmation_id: 'conf_77',
      user_id: 'imp_u_me',
      action: 'deploy.reload',
      summary: 'Reload gateway workers',
      status: 'pending',
      requires_panel_release: false,
      human_only: false,
      params: { session_id: 'cli-u1-aabbccdd' },
    };

    const shares: CloudShareRecord[] = [
      {
        id: 'sh_1',
        resource_type: 'agent',
        resource_id: 'mcp-dmitrii-99887766',
        resource_label: 'Dmitrii Claude MCP',
        grantee_kind: 'user',
        grantee_id: 'imp_u_me',
        right: 'view',
        status: 'active',
        direction: 'incoming',
        granted_by: 'imp_u_dmitrii',
        granted_by_label: 'dmitrii@example.com',
      } as CloudShareRecord,
    ];

    const cards = buildHomeActiveAgentCards({
      localSessions: [],
      liveAgents: [sharedReadOnly, personalWebbeeChat, waitingTerminal],
      pendingConfirmations: [gate],
      localMachineCtx: makeLocalCtx(),
      cloudShares: shares,
    });

    // Personal Webbee chat is excluded; waiting agent comes before working agent
    expect(cards).toHaveLength(2);
    expect(cards[0].sessionId).toBe('cli-u1-aabbccdd');
    expect(cards[0].state).toBe('wait');
    expect(cards[0].deviceLabel).toBe('whm-jump-prod');
    expect(cards[0].currentThought).toBe('Preparing zero-downtime reload of gateway workers');
    expect(cards[0].currentTool).toBe('conn-ssh.run_command');
    expect(cards[0].currentToolSummary).toBe('bash scripts/deploy.sh check');
    expect(cards[0].lastGit).toBe('master · clean');
    expect(cards[0].lastReply).toContain('42 bell sync tests');
    expect(cards[0].pendingQuestion?.options).toEqual(['Restart now', 'Wait']);
    expect(cards[0].pendingQuestion?.pendingGate?.confirmation_id).toBe('conf_77');
    expect(cards[0].usage).toEqual({ steps: 14, tokens: 48200, credits: 310 });
    expect(cards[0].canReply).toBe(true);

    expect(cards[1].sessionId).toBe('mcp-dmitrii-99887766');
    expect(cards[1].state).toBe('work');
    expect(cards[1].name).toBe('Dmitrii Claude MCP');
    expect(cards[1].ownerLabel).toBe('dmitrii@example.com');
    expect(cards[1].shareRight).toBe('view');
    expect(cards[1].canReply).toBe(false);
    expect(cards[1].canApprove).toBe(false);
    expect(cards[1].usage).toEqual({ steps: 5, tokens: 9500, credits: 45 });
  });

  it('provides rich preview cards for visual verification', () => {
    const previewCards = buildPreviewHomeActiveAgentCards();
    expect(previewCards.length).toBeGreaterThanOrEqual(2);
    expect(previewCards[0].state).toBe('wait');
    expect(previewCards[0].pendingQuestion?.options.length).toBeGreaterThan(0);
    expect(previewCards[0].lastGit).toBeTruthy();
    expect(previewCards[0].currentTool).toBeTruthy();
  });

  it('filters out checklist/plan bullets from live thoughts and keeps full multiline explicit questions (#97)', () => {
    const longQuestion = [
      'Before rolling out the gateway migration to production, please confirm:',
      '1. Should we run the online backfill first or pause background workers for 15 seconds?',
      '2. Should we keep the read replica attached during the schema swap? '.repeat(4).trim(),
    ].join('\n');

    const planningAgent: RichLiveAgent = {
      id: 'cli-u1-plan97',
      name: 'Gateway Migrator',
      surface: 'terminal',
      category: 'terminal',
      state: 'wait',
      needs_user: true,
      step: '1. Verify schema drift before deploy',
      current_activity: '[ ] Step 2/5: Check migration lock',
      live_activity: {
        current_thought: 'Analyzing lock contention on users_sessions table before running DDL',
        pending_question: {
          req_id: 'q_long_97',
          kind: 'question',
          question: longQuestion,
          options: ['Online backfill', 'Pause workers'],
        },
      },
    };

    const checklistOnlyAgent: RichLiveAgent = {
      id: 'cli-u1-checklist97',
      name: 'Checklist Agent',
      surface: 'terminal',
      category: 'terminal',
      state: 'work',
      busy: true,
      step: '[x] Update snapshot',
      current_activity: 'Plan: run cargo test',
      live_activity: {
        current_thought: 'Step 3/6: Run tests',
      },
    };

    const cards = buildHomeActiveAgentCards({
      localSessions: [],
      liveAgents: [planningAgent, checklistOnlyAgent],
      localMachineCtx: makeLocalCtx(),
    });

    expect(cards).toHaveLength(2);
    expect(cards[0].currentThought).toBe(
      'Analyzing lock contention on users_sessions table before running DDL'
    );
    expect(cards[0].pendingQuestion?.text).toBe(longQuestion);
    expect(cards[0].pendingQuestion?.text.length).toBeGreaterThan(280);
    expect(cards[0].pendingQuestion?.options).toEqual(['Online backfill', 'Pause workers']);

    // Plan/checklist lines must NEVER be displayed as live thoughts
    expect(cards[1].currentThought).toBeUndefined();
  });
});
