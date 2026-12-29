import { afterEach, describe, expect, it } from 'vitest';
import type { ConversationMessage } from '@imperal/ui-kit/work';
import type { AgentSessionRuntimeState } from '../../features/conversations/agentSessionsStore';
import { localDb, setLocalDbFallbackUserId } from '../localDb';
import {
  computeAgentSessionMetrics,
  computeChatSessionMetrics,
  extractUsageFallbackFromObject,
  flushPersistedSessionMetrics,
  formatCompactCount,
  formatCompactCredits,
  formatCompactTokens,
  formatWorkedDuration,
  getPersistedSessionUsage,
  hydratePersistedSessionMetrics,
  mergeSessionUsageFallbacks,
  recordPersistedSessionUsage,
  resetPersistedSessionMetricsCache,
} from '../sessionMetrics';

describe('sessionMetrics formatting', () => {
  it('formats compact tokens cleanly without rollover artifacts', () => {
    expect(formatCompactTokens(0)).toBe('0');
    expect(formatCompactTokens(842)).toBe('842');
    expect(formatCompactTokens(6_200)).toBe('6.2k');
    expect(formatCompactTokens(142_800)).toBe('142.8k');
    expect(formatCompactTokens(999_950)).toBe('1M');
    expect(formatCompactTokens(1_200_000)).toBe('1.2M');
    expect(formatCompactTokens(2_000_000)).toBe('2M');
    expect(formatCompactTokens(4_683_100)).toBe('4.7M');
    expect(formatCompactTokens(1_250_000_000)).toBe('1.3B');
  });

  it('formats compact credits cleanly across k / M / B (never emits 4683.1k)', () => {
    expect(formatCompactCredits(0)).toBe('0');
    expect(formatCompactCredits(12.4)).toBe('12.4');
    expect(formatCompactCredits(184.6)).toBe('184.6');
    expect(formatCompactCredits(25)).toBe('25');
    expect(formatCompactCredits(12_500)).toBe('12.5k');
    expect(formatCompactCredits(999_950)).toBe('1M');
    expect(formatCompactCredits(4_683_100)).toBe('4.7M');
    expect(formatCompactCredits(2_500_000_000)).toBe('2.5B');
    expect(formatCompactCount(4_683_100)).toBe('4.7M');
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

  it('keeps lifetime totals identical across local agent, thread history, remote device and shared viewer via session_usage fallback', () => {
    const lifetimeGatewayUsage = {
      session_credits: 4_683_100,
      session_tokens: 18_420_000,
      tokens_in: 4_100_000,
      cache_read: 13_200_000,
      tokens_out: 1_120_000,
      steps: 87,
      worked_ms: 4_200_000,
    };

    // 1. Thread history / shared viewer receiving gateway metadata.session_usage on messages
    const historyMessages = [
      {
        id: 'm1',
        role: 'user',
        content: 'Start marathon',
        created_at: '2026-12-28T10:00:00Z',
        metadata: { session_usage: lifetimeGatewayUsage },
      },
      {
        id: 'm2',
        role: 'assistant',
        content: 'Finished',
        created_at: '2026-12-28T10:05:00Z',
        metadata: { session_usage: lifetimeGatewayUsage },
      },
    ] as unknown as ConversationMessage[];

    const chatView = computeChatSessionMetrics(historyMessages, 0);

    // 2. Local agent on another machine (partial local timeline, full serverUsageFallback)
    const partialLocalSession = {
      id: 'agent_sync_1',
      slotId: 'desk3',
      title: 'Synced Agent',
      kind: 'local',
      project: null,
      mode: 'autopilot',
      modelTier: 'supersmart',
      marathon: true,
      running: false,
      pendingConfirm: null,
      queuedMessages: [],
      activeRunId: null,
      createdAt: '2026-12-28T10:00:00Z',
      updatedAt: '2026-12-28T10:05:00Z',
      todos: [],
      timeline: [{ id: 't1', kind: 'tool', text: 'read_file', timestamp: 1000 }],
      usage: { tokens: 12_000, credits: 5 },
    } as unknown as AgentSessionRuntimeState;

    const extracted = extractUsageFallbackFromObject({ session_usage: lifetimeGatewayUsage });
    const merged = mergeSessionUsageFallbacks(extracted, { steps: 12, credits: 50 });
    const localView = computeAgentSessionMetrics(partialLocalSession, 1_700_000_000_000, merged);

    expect(chatView.steps).toBe(87);
    expect(chatView.totalTokens).toBe(18_420_000);
    expect(chatView.credits).toBe(4_683_100);
    expect(chatView.creditsLabel).toBe('4.7M');
    expect(chatView.workedMs).toBe(4_200_000);

    // Exact parity between chat/history/shared viewer and local agent view
    expect(localView.steps).toBe(chatView.steps);
    expect(localView.tokensIn).toBe(chatView.tokensIn);
    expect(localView.cache).toBe(chatView.cache);
    expect(localView.tokensOut).toBe(chatView.tokensOut);
    expect(localView.totalTokens).toBe(chatView.totalTokens);
    expect(localView.credits).toBe(chatView.credits);
    expect(localView.creditsLabel).toBe(chatView.creditsLabel);
    expect(localView.workedMs).toBe(chatView.workedMs);
  });
});

describe('persisted SQLite sessionMetrics store', () => {
  afterEach(async () => {
    resetPersistedSessionMetricsCache();
    await localDb.wipeCurrentUser().catch(() => false);
    setLocalDbFallbackUserId(null);
  });

  it('persists lifetime usage monotonically across alias keys and rehydrates from per-user localDb', async () => {
    setLocalDbFallbackUserId('imp_u_metrics_alice');
    resetPersistedSessionMetricsCache();

    recordPersistedSessionUsage(
      ['conv_shared_1', 'marathon-imp_u_metrics_alice-abc12345'],
      {
        steps: 14,
        tokensIn: 10_000,
        cache: 25_000,
        tokensOut: 3_000,
        tokens: 38_000,
        credits: 42.5,
        workedMs: 90_000,
      }
    );

    // Lower partial value from another view must never regress stored lifetime max
    recordPersistedSessionUsage('conv_shared_1', {
      steps: 3,
      tokens: 1_200,
      credits: 4.0,
      workedMs: 12_000,
    });

    const flushed = await flushPersistedSessionMetrics();
    expect(flushed).toBeGreaterThanOrEqual(2);

    // Simulate cold restart: clear in-memory cache and rehydrate from SQLite localDb
    resetPersistedSessionMetricsCache();
    expect(getPersistedSessionUsage('conv_shared_1')).toBeNull();

    await hydratePersistedSessionMetrics(true);
    const rehydrated = getPersistedSessionUsage('marathon-imp_u_metrics_alice-abc12345');
    expect(rehydrated).toMatchObject({
      steps: 14,
      tokensIn: 10_000,
      cache: 25_000,
      tokensOut: 3_000,
      tokens: 38_000,
      credits: 42.5,
      workedMs: 90_000,
    });

    // Zero-Trust isolation: switching user must not see Alice's counters
    resetPersistedSessionMetricsCache();
    setLocalDbFallbackUserId('imp_u_metrics_bob');
    await hydratePersistedSessionMetrics(true);
    expect(getPersistedSessionUsage('conv_shared_1')).toBeNull();
  });
});
