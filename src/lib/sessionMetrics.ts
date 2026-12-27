/**
 * Real session metrics aggregation for the topbar Spent button/popover and right Summary drawer.
 * Reads exclusively from canonical kernel/runtime data:
 *  - Agent sessions: `totalsNow` (src/lib/sessionTotals.ts) + `session.usage.session_split` / `split`
 *  - Cloud chats: `readMessageMeta` (@imperal/ui-kit/work) + persisted tool steps
 *
 * No hardcoded mock metrics: returns 0 / formatted real values for whatever the session actually spent.
 */
import { readMessageMeta, type ConversationMessage } from '@imperal/ui-kit/work';
import type { AgentSessionRuntimeState } from '../features/conversations/agentSessionsStore';
import { extractPersistedMessageSteps } from '../features/conversations/chatStreamSteps';
import { feedWorkMs, totalsNow } from './sessionTotals';

export interface SessionMetricsSnapshot {
  workedMs: number;
  workedLabel: string;
  steps: number;
  tokensIn: number;
  cache: number;
  tokensOut: number;
  totalTokens: number;
  credits: number;
  creditsLabel: string;
  /** True when the session has any recorded activity, tokens, steps, or credits. */
  hasData: boolean;
}

/** Compact token formatting matching the UX spec: 0, 842, 6.2k, 142.8k, 1.2M. */
export function formatCompactTokens(value: number): string {
  const n = Number.isFinite(value) ? Math.max(0, value) : 0;
  if (n >= 1_000_000) {
    return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  }
  if (n >= 1_000) {
    return `${(n / 1_000).toFixed(1).replace(/\.0$/, '')}k`;
  }
  return String(Math.round(n));
}

/** Compact credits formatting: integer or 1 decimal when fractional (e.g. 0, 12.4, 184.6, 1.2k). */
export function formatCompactCredits(value: number): string {
  const n = Number.isFinite(value) ? Math.max(0, value) : 0;
  if (n >= 100_000) {
    return `${(n / 1_000).toFixed(1).replace(/\.0$/, '')}k`;
  }
  if (n >= 10_000) {
    return `${(n / 1_000).toFixed(1).replace(/\.0$/, '')}k`;
  }
  if (Math.abs(n - Math.round(n)) < 0.05) {
    return String(Math.round(n));
  }
  return n.toFixed(1);
}

/** Compact duration formatting matching the UX spec: 0s, 42s, 1m 42s, 3h 56m. */
export function formatWorkedDuration(ms: number): string {
  const totalSec = Math.max(0, Math.floor((Number.isFinite(ms) ? ms : 0) / 1000));
  if (totalSec < 60) return `${totalSec}s`;
  const totalMin = Math.floor(totalSec / 60);
  const remSec = totalSec % 60;
  if (totalMin < 60) {
    return remSec > 0 ? `${totalMin}m ${remSec}s` : `${totalMin}m`;
  }
  const hours = Math.floor(totalMin / 60);
  const remMin = totalMin % 60;
  return remMin > 0 ? `${hours}h ${remMin}m` : `${hours}h`;
}

export function computeAgentSessionMetrics(
  session: AgentSessionRuntimeState,
  nowMs: number = Date.now()
): SessionMetricsSnapshot {
  const totals = totalsNow(session, nowMs);
  const split = session.usage?.session_split ?? session.usage?.split;

  const fallbackSteps = session.timeline.filter((item) => item.kind === 'tool').length;
  const steps = Math.max(totals.steps, fallbackSteps);

  const fallbackWorkMs = totals.workMs > 0 ? totals.workMs : feedWorkMs(session.timeline);
  const workedMs = Math.max(totals.workMs, fallbackWorkMs);

  const tokensIn = Math.max(0, (split?.fresh_in ?? 0) + (split?.cache_write ?? 0));
  const cache = Math.max(0, split?.cache_read ?? 0);
  const tokensOut = Math.max(0, split?.out ?? 0);
  const splitSum = tokensIn + cache + tokensOut;
  const totalTokens = Math.max(totals.tokens, session.usage?.tokens ?? 0, splitSum);
  const credits = Math.max(totals.credits, session.usage?.credits ?? 0);

  return {
    workedMs,
    workedLabel: formatWorkedDuration(workedMs),
    steps,
    tokensIn,
    cache,
    tokensOut,
    totalTokens,
    credits,
    creditsLabel: formatCompactCredits(credits),
    hasData: steps > 0 || totalTokens > 0 || credits > 0 || workedMs > 0,
  };
}

export function toWorkspaceUsageMetrics(snapshot: SessionMetricsSnapshot): {
  worked: string;
  steps: number;
  tokensIn: string;
  cache: string;
  tokensOut: string;
  credits: string;
} {
  return {
    worked: snapshot.workedLabel,
    steps: snapshot.steps,
    tokensIn: formatCompactTokens(snapshot.tokensIn),
    cache: formatCompactTokens(snapshot.cache),
    tokensOut: formatCompactTokens(snapshot.tokensOut),
    credits: snapshot.creditsLabel,
  };
}

export interface SessionUsageFallback {
  credits?: number;
  tokens?: number;
  tokensIn?: number;
  cache?: number;
  tokensOut?: number;
  steps?: number;
  workedMs?: number;
}

function numVal(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim()) {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return undefined;
}

function readNestedUsageFields(m: ConversationMessage): {
  credits?: number;
  llmTokens?: number;
  freshIn?: number;
  cacheWrite?: number;
  cacheRead?: number;
  out?: number;
} {
  const rec = m as unknown as Record<string, unknown>;
  const raw = m.raw && typeof m.raw === 'object' ? (m.raw as Record<string, unknown>) : {};
  const meta = m.metadata && typeof m.metadata === 'object' ? (m.metadata as Record<string, unknown>) : {};
  const rawMeta = raw.metadata && typeof raw.metadata === 'object' ? (raw.metadata as Record<string, unknown>) : {};
  const rawUsage = raw.usage && typeof raw.usage === 'object' ? (raw.usage as Record<string, unknown>) : {};
  const metaUsage = meta.usage && typeof meta.usage === 'object' ? (meta.usage as Record<string, unknown>) : {};
  const rawMetaUsage =
    rawMeta.usage && typeof rawMeta.usage === 'object' ? (rawMeta.usage as Record<string, unknown>) : {};
  const recUsage = rec.usage && typeof rec.usage === 'object' ? (rec.usage as Record<string, unknown>) : {};
  const sources = [raw, rawMeta, rawUsage, rawMetaUsage, meta, metaUsage, recUsage, rec];

  const pick = (...keys: string[]): number | undefined => {
    for (const src of sources) {
      for (const k of keys) {
        const n = numVal(src[k]);
        if (n !== undefined) return n;
      }
    }
    return undefined;
  };

  let credits = pick('credits', 'tokens_charged', 'credits_used', 'cost_credits', 'total_credits', 'billed_credits');
  if (credits === undefined) {
    const parts = [
      pick('turn_credits'),
      pick('function_credits'),
      pick('kernel_credits'),
      pick('service_credits'),
    ].filter((x): x is number => x !== undefined && x > 0);
    if (parts.length > 0) {
      credits = parts.reduce((acc, v) => acc + v, 0);
    }
  }

  return {
    credits,
    llmTokens: pick('llm_tokens', 'total_tokens', 'tokens', 'tokens_used'),
    freshIn: pick('fresh_in', 'input_tokens', 'prompt_tokens', 'tokens_in'),
    cacheWrite: pick('cache_write', 'cache_creation_input_tokens', 'cache_write_tokens'),
    cacheRead: pick('cache_read', 'cache_read_input_tokens', 'cached_tokens', 'cache_tokens'),
    out: pick('out', 'output_tokens', 'completion_tokens', 'tokens_out'),
  };
}

export function computeChatSessionMetrics(
  messages: ConversationMessage[],
  liveStepsCount = 0,
  fallback?: SessionUsageFallback | null
): SessionMetricsSnapshot {
  let steps = Math.max(0, liveStepsCount);
  let tokensIn = 0;
  let cache = 0;
  let tokensOut = 0;
  let totalTokens = 0;
  let credits = 0;

  const timelineForDuration: Array<{ kind: string; timestamp?: string | number }> = [];

  for (const m of messages) {
    timelineForDuration.push({
      kind: m.role === 'user' ? 'user' : 'assistant',
      timestamp: m.created_at,
    });
    if (m.role === 'user') continue;

    const persistedSteps = extractPersistedMessageSteps(m);
    if (persistedSteps.length > 0) {
      steps += persistedSteps.filter((st) => st.kind !== 'guide').length || persistedSteps.length;
    } else {
      const rawObj = m.raw && typeof m.raw === 'object' ? (m.raw as Record<string, unknown>) : null;
      const fnList = Array.isArray(rawObj?._functions_called)
        ? rawObj._functions_called
        : Array.isArray(rawObj?.functions_called)
          ? rawObj.functions_called
          : [];
      if (fnList.length > 0) {
        steps += fnList.length;
      }
    }

    const meta = readMessageMeta(m.raw ?? (m as unknown as Record<string, unknown>), m.id);
    const nested = readNestedUsageFields(m);

    if (meta.split) {
      tokensIn += Math.max(0, (meta.split.fresh_in ?? 0) + (meta.split.cache_write ?? 0));
      cache += Math.max(0, meta.split.cache_read ?? 0);
      tokensOut += Math.max(0, meta.split.out ?? 0);
    } else if (
      nested.freshIn !== undefined ||
      nested.cacheWrite !== undefined ||
      nested.cacheRead !== undefined ||
      nested.out !== undefined
    ) {
      tokensIn += Math.max(0, (nested.freshIn ?? 0) + (nested.cacheWrite ?? 0));
      cache += Math.max(0, nested.cacheRead ?? 0);
      tokensOut += Math.max(0, nested.out ?? 0);
    }

    const msgTokens =
      typeof meta.llmTokens === 'number' && Number.isFinite(meta.llmTokens) && meta.llmTokens > 0
        ? meta.llmTokens
        : nested.llmTokens;
    if (typeof msgTokens === 'number' && Number.isFinite(msgTokens)) {
      totalTokens += Math.max(0, msgTokens);
    }

    const msgCredits =
      typeof meta.credits === 'number' && Number.isFinite(meta.credits) && meta.credits > 0
        ? meta.credits
        : nested.credits;
    if (typeof msgCredits === 'number' && Number.isFinite(msgCredits)) {
      credits += Math.max(0, msgCredits);
    }
  }

  if (fallback) {
    if (typeof fallback.tokensIn === 'number' && Number.isFinite(fallback.tokensIn)) {
      tokensIn = Math.max(tokensIn, Math.max(0, fallback.tokensIn));
    }
    if (typeof fallback.cache === 'number' && Number.isFinite(fallback.cache)) {
      cache = Math.max(cache, Math.max(0, fallback.cache));
    }
    if (typeof fallback.tokensOut === 'number' && Number.isFinite(fallback.tokensOut)) {
      tokensOut = Math.max(tokensOut, Math.max(0, fallback.tokensOut));
    }
    if (typeof fallback.tokens === 'number' && Number.isFinite(fallback.tokens)) {
      totalTokens = Math.max(totalTokens, Math.max(0, fallback.tokens));
    }
    if (typeof fallback.credits === 'number' && Number.isFinite(fallback.credits)) {
      credits = Math.max(credits, Math.max(0, fallback.credits));
    }
    if (typeof fallback.steps === 'number' && Number.isFinite(fallback.steps)) {
      steps = Math.max(steps, Math.max(0, fallback.steps));
    }
  }

  const splitSum = tokensIn + cache + tokensOut;
  totalTokens = Math.max(totalTokens, splitSum);
  // When gateway reports aggregate llm_tokens without a fresh/cache/out split, surface it in tokensIn
  // rather than showing 0 across every token row while credits > 0.
  if (totalTokens > 0 && splitSum === 0) {
    tokensIn = totalTokens;
  }
  const workedMs = Math.max(
    feedWorkMs(timelineForDuration),
    typeof fallback?.workedMs === 'number' && Number.isFinite(fallback.workedMs) ? Math.max(0, fallback.workedMs) : 0
  );

  return {
    workedMs,
    workedLabel: formatWorkedDuration(workedMs),
    steps,
    tokensIn,
    cache,
    tokensOut,
    totalTokens,
    credits,
    creditsLabel: formatCompactCredits(credits),
    hasData: steps > 0 || totalTokens > 0 || credits > 0 || workedMs > 0,
  };
}
