import { describe, expect, it } from 'vitest';
import type { ConversationMessage } from '@imperal/ui-kit/work';
import type { AgentSessionRuntimeState } from '../../features/conversations/agentSessionsStore';
import {
  computeAgentSessionMetrics,
  computeChatSessionMetrics,
  formatCompactCredits,
  formatCompactTokens,
  formatWorkedDuration,
} from '../sessionMetrics';

describe('sessionMetrics formatting', () => {
  it('formats compact tokens cleanly', () => {
    expect(formatCompactTokens(0)).toBe('0');
    expect(formatCompactTokens(842)).toBe('842');
    expect(formatCompactTokens(6_200)).toBe('6.2k');
    expect(formatCompactTokens(142_800)).toBe('142.8k');
    expect(formatCompactTokens(1_200_000)).toBe('1.2M');
    expect(formatCompactTokens(2_000_000)).toBe('2M');
  });

  it('formats compact credits cleanly', () => {
    expect(formatCompactCredits(0)).toBe('0');
    expect(formatCompactCredits(12.4)).toBe('12.4');
    expect(formatCompactCredits(184.6)).toBe('184.6');
    expect(formatCompactCredits(25)).toBe('25');
    expect(formatCompactCredits(12_500)).toBe('12.5k');
  });

  it('formats worked duration cleanly', () => {
    expect(formatWorkedDuration(0)).toBe('0s');
    expect(formatWorkedDuration(42_000)).toBe('42s');
    expect(formatWorkedDuration(102_000)).toBe('1m 42s');
    expect(formatWorkedDuration(120_000)).toBe('2m');
    expect(formatWorkedDuration((3 * 60 + 56) * 60_000)).toBe('3h 56m');
  });
});

describe('computeAgentSessionMetrics', () => {
  it('aggregates running work time, tool steps, split tokens and credits', () => {
    const now = 1_700_000_120_000;
    const session = {
      id: 'agent_1',
      slotId: 'desk1',
      title: 'Test Agent',
      kind: 'local',
      project: null,
      mode: 'autopilot',
      modelTier: 'supersmart',
      marathon: true,
      running: true,
      pendingConfirm: null,
      queuedMessages: [],
      activeRunId: 'run_1',
      createdAt: new Date(now - 120_000).toISOString(),
      updatedAt: new Date(now).toISOString(),
      todos: [],
      timeline: [
        { id: 't1', kind: 'tool', text: 'read_file', timestamp: now - 50_000 },
        { id: 't2', kind: 'tool', text: 'edit_file', timestamp: now - 30_000 },
      ],
      usage: {
        tokens: 53_700,
        credits: 12.4,
        session_split: {
          fresh_in: 20_000,
          cache_write: 8_400,
          cache_read: 19_100,
          out: 6_200,
        },
      },
      totals: {
        steps: 14,
        workMs: 60_000,
        runStartedAt: now - 42_000,
        tokens: 53_700,
        credits: 12.4,
      },
    } as unknown as AgentSessionRuntimeState;

    const metrics = computeAgentSessionMetrics(session, now);
    expect(metrics.hasData).toBe(true);
    expect(metrics.steps).toBe(14);
    expect(metrics.workedMs).toBe(102_000);
    expect(metrics.workedLabel).toBe('1m 42s');
    expect(metrics.tokensIn).toBe(28_400);
    expect(metrics.cache).toBe(19_100);
    expect(metrics.tokensOut).toBe(6_200);
    expect(metrics.totalTokens).toBe(53_700);
    expect(metrics.credits).toBe(12.4);
    expect(metrics.creditsLabel).toBe('12.4');
  });

  it('returns empty metrics for a brand-new idle agent session', () => {
    const now = 1_700_000_000_000;
    const session = {
      id: 'agent_empty',
      slotId: 'desk2',
      title: 'Empty Agent',
      kind: 'local',
      project: null,
      mode: 'default',
      modelTier: '',
      marathon: false,
      running: false,
      pendingConfirm: null,
      queuedMessages: [],
      activeRunId: null,
      createdAt: new Date(now).toISOString(),
      updatedAt: new Date(now).toISOString(),
      todos: [],
      timeline: [],
      usage: { tokens: 0, credits: 0 },
    } as unknown as AgentSessionRuntimeState;

    const metrics = computeAgentSessionMetrics(session, now);
    expect(metrics.hasData).toBe(false);
    expect(metrics.steps).toBe(0);
    expect(metrics.totalTokens).toBe(0);
    expect(metrics.creditsLabel).toBe('0');
  });
});

describe('computeChatSessionMetrics', () => {
  it('sums persisted tool steps, split tokens and credits across assistant turns', () => {
    const t0 = new Date(1_700_000_000_000).toISOString();
    const t1 = new Date(1_700_000_045_000).toISOString();
    const messages = [
      {
        id: 'm_u1',
        role: 'user',
        content: 'Check deployment',
        created_at: t0,
      },
      {
        id: 'm_a1',
        role: 'assistant',
        content: 'Checked.',
        created_at: t1,
        raw: {
          id: 'm_a1',
          charged: true,
          credits: 6.5,
          tokens: 15_000,
          fresh_in: 8_000,
          cache_write: 1_000,
          cache_read: 4_500,
          out: 1_500,
          steps: [
            { id: 's1', tool: 'read_file', ok: true },
            { id: 's2', tool: 'bash', ok: true },
          ],
        },
      },
      {
        id: 'm_a2',
        role: 'assistant',
        content: 'Legacy metadata fallback.',
        created_at: t1,
        raw: {
          id: 'm_a2',
          functions_called: ['grep_code'],
        },
      },
    ] as unknown as ConversationMessage[];

    const metrics = computeChatSessionMetrics(messages, 1);
    expect(metrics.steps).toBe(4);
    expect(metrics.tokensIn).toBe(9_000);
    expect(metrics.cache).toBe(4_500);
    expect(metrics.tokensOut).toBe(1_500);
    expect(metrics.totalTokens).toBe(15_000);
    expect(metrics.credits).toBe(6.5);
    expect(metrics.creditsLabel).toBe('6.5');
    expect(metrics.workedMs).toBe(45_000);
    expect(metrics.workedLabel).toBe('45s');
    expect(metrics.hasData).toBe(true);
  });
});
