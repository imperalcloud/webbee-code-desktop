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
import { localDb, type LocalAppCacheRow } from './localDb';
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

/**
 * Single source of truth for compact numeric formatting across every Desktop surface
 * (topbar Spent, right Summary drawer, Home agent cards, RemoteAgentSteeringBar).
 * Guarantees consistent k / M / B scaling and clean rollover (never emits "1000k" or "4683.1k").
 */
export function formatCompactCount(
  value: number,
  opts?: { decimalsBelowThousand?: boolean }
): string {
  const n = Number.isFinite(value) ? Math.max(0, value) : 0;
  if (n >= 999_950_000) {
    return `${(n / 1_000_000_000).toFixed(1).replace(/\.0$/, '')}B`;
  }
  if (n >= 999_950) {
    return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  }
  if (n >= 1_000) {
    return `${(n / 1_000).toFixed(1).replace(/\.0$/, '')}k`;
  }
  if (opts?.decimalsBelowThousand) {
    if (Math.abs(n - Math.round(n)) < 0.05) {
      return String(Math.round(n));
    }
    return n.toFixed(1);
  }
  return String(Math.round(n));
}

/** Compact token formatting matching the UX spec: 0, 842, 6.2k, 142.8k, 4.7M, 1.2B. */
export function formatCompactTokens(value: number): string {
  return formatCompactCount(value, { decimalsBelowThousand: false });
}

/** Compact credits formatting: 0, 12.4, 184.6, 25, 4.7k, 12.5k, 4.7M, 1.2B. */
export function formatCompactCredits(value: number): string {
  return formatCompactCount(value, { decimalsBelowThousand: true });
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
  nowMs: number = Date.now(),
  fallback?: SessionUsageFallback | null
): SessionMetricsSnapshot {
  const totals = totalsNow(session, nowMs);
  const split = session.usage?.session_split ?? session.usage?.split;

  const fallbackSteps = session.timeline.filter((item) => item.kind === 'tool').length;
  let steps = Math.max(totals.steps, fallbackSteps);

  const fallbackWorkMs = totals.workMs > 0 ? totals.workMs : feedWorkMs(session.timeline);
  let workedMs = Math.max(totals.workMs, fallbackWorkMs);

  let tokensIn = Math.max(0, (split?.fresh_in ?? 0) + (split?.cache_write ?? 0));
  let cache = Math.max(0, split?.cache_read ?? 0);
  let tokensOut = Math.max(0, split?.out ?? 0);
  let totalTokens = Math.max(totals.tokens, session.usage?.tokens ?? 0, tokensIn + cache + tokensOut);
  let credits = Math.max(totals.credits, session.usage?.credits ?? 0);

  if (fallback) {
    const applied = applyUsageFallbackToTotals(
      { steps, workedMs, tokensIn, cache, tokensOut, totalTokens, credits },
      fallback,
      nowMs
    );
    steps = applied.steps;
    workedMs = applied.workedMs;
    tokensIn = applied.tokensIn;
    cache = applied.cache;
    tokensOut = applied.tokensOut;
    totalTokens = applied.totalTokens;
    credits = applied.credits;
  }

  const splitSum = tokensIn + cache + tokensOut;
  totalTokens = Math.max(totalTokens, splitSum);
  if (totalTokens > 0 && splitSum === 0) {
    tokensIn = totalTokens;
  }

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
  cacheWrite?: number;
  tokensOut?: number;
  steps?: number;
  toolCalls?: number;
  turns?: number;
  workedMs?: number;
  startedAt?: string | number;
  costUsd?: number;
  byollm?: boolean;
  source?: string;
  /** Optional clock override (ms) for deterministic live workedMs calculation from startedAt. */
  nowMs?: number;
}

function parseEpochMs(raw: string | number | undefined): number | undefined {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return raw > 1e12 ? raw : raw * 1000;
  }
  if (typeof raw === 'string' && raw.trim()) {
    const asNum = Number(raw.trim());
    if (Number.isFinite(asNum) && asNum > 0) {
      return asNum > 1e12 ? asNum : asNum * 1000;
    }
    const parsed = Date.parse(raw.trim());
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return undefined;
}

function numVal(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim()) {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return undefined;
}

function asRec(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function pickNumFromList(sources: Array<Record<string, unknown> | null>, ...keys: string[]): number | undefined {
  for (const src of sources) {
    if (!src) continue;
    for (const k of keys) {
      const n = numVal(src[k]);
      if (n !== undefined) return n;
    }
  }
  return undefined;
}

/**
 * Extracts a canonical lifetime `SessionUsageFallback` from any gateway/conversation/thread/live-agent
 * payload object (handles nested `session_usage`, `usage`, `metrics`, `totals`, `session_split`, `split`).
 */
export function extractUsageFallbackFromObject(obj: unknown): SessionUsageFallback | null {
  const rec = asRec(obj);
  if (!rec) return null;
  const sessionUsage = asRec(rec.session_usage);
  const usage = asRec(rec.usage);
  const metrics = asRec(rec.metrics);
  const totals = asRec(rec.totals);
  const meta = asRec(rec.metadata);
  const metaSessionUsage = meta ? asRec(meta.session_usage) : null;
  const metaUsage = meta ? asRec(meta.usage) : null;
  const split =
    asRec(sessionUsage?.session_split) ??
    asRec(sessionUsage?.split) ??
    asRec(usage?.session_split) ??
    asRec(usage?.split) ??
    asRec(rec.session_split) ??
    asRec(rec.split);

  const sources = [sessionUsage, metaSessionUsage, usage, metaUsage, metrics, totals, split, rec];

  const credits = pickNumFromList(
    sources,
    'session_credits',
    'total_credits',
    'credits',
    'credits_used',
    'tokens_charged',
    'billed_credits'
  );
  const tokens = pickNumFromList(
    sources,
    'session_tokens',
    'total_tokens',
    'tokens',
    'llm_tokens',
    'tokens_used'
  );
  const tokensIn = pickNumFromList(
    sources,
    'tokens_in',
    'input_tokens',
    'fresh_in',
    'prompt_tokens'
  );
  const cacheWrite = pickNumFromList(
    sources,
    'cache_write',
    'cache_creation_input_tokens',
    'cache_write_tokens'
  );
  const cache = pickNumFromList(
    sources,
    'cache',
    'cache_read',
    'cached_tokens',
    'cache_read_input_tokens',
    'cache_tokens'
  );
  const tokensOut = pickNumFromList(
    sources,
    'tokens_out',
    'output_tokens',
    'out',
    'completion_tokens'
  );
  const steps = pickNumFromList(sources, 'total_steps', 'steps', 'step_count');
  const toolCalls = pickNumFromList(sources, 'tool_calls', 'tools_count');
  const turns = pickNumFromList(sources, 'turns', 'turn_count', 'turn_seq');
  const workedMs = pickNumFromList(sources, 'worked_ms', 'total_work_ms', 'work_ms', 'duration_ms', 'elapsed_ms');
  const rawStartedAt =
    sessionUsage?.started_at ??
    usage?.started_at ??
    rec.started_at ??
    rec.started;
  const startedAt =
    (typeof rawStartedAt === 'number' && Number.isFinite(rawStartedAt) && rawStartedAt > 0) ||
    (typeof rawStartedAt === 'string' && rawStartedAt.trim().length > 0)
      ? (rawStartedAt as string | number)
      : undefined;
  const costUsd = pickNumFromList(sources, 'cost_usd');
  const byollm =
    typeof sessionUsage?.byollm === 'boolean'
      ? sessionUsage.byollm
      : typeof usage?.byollm === 'boolean'
        ? usage.byollm
        : typeof rec.byollm === 'boolean'
          ? rec.byollm
          : undefined;
  const source =
    typeof sessionUsage?.source === 'string'
      ? sessionUsage.source
      : typeof usage?.source === 'string'
        ? usage.source
        : typeof rec.source === 'string'
          ? rec.source
          : undefined;

  if (
    credits === undefined &&
    tokens === undefined &&
    tokensIn === undefined &&
    cacheWrite === undefined &&
    cache === undefined &&
    tokensOut === undefined &&
    steps === undefined &&
    toolCalls === undefined &&
    turns === undefined &&
    workedMs === undefined &&
    startedAt === undefined &&
    costUsd === undefined
  ) {
    return null;
  }

  return {
    ...(credits !== undefined ? { credits } : {}),
    ...(tokens !== undefined ? { tokens } : {}),
    ...(tokensIn !== undefined ? { tokensIn } : {}),
    ...(cacheWrite !== undefined ? { cacheWrite } : {}),
    ...(cache !== undefined ? { cache } : {}),
    ...(tokensOut !== undefined ? { tokensOut } : {}),
    ...(steps !== undefined ? { steps } : {}),
    ...(toolCalls !== undefined ? { toolCalls } : {}),
    ...(turns !== undefined ? { turns } : {}),
    ...(workedMs !== undefined ? { workedMs } : {}),
    ...(startedAt !== undefined ? { startedAt } : {}),
    ...(costUsd !== undefined ? { costUsd } : {}),
    ...(byollm !== undefined ? { byollm } : {}),
    ...(source !== undefined ? { source } : {}),
  };
}

/**
 * Merges multiple lifetime usage fallbacks monotonically (Math.max per counter, earliest startedAt)
 * so every window (local agent, history, project chat, another computer, shared user) shows the exact same lifetime totals.
 */
export function mergeSessionUsageFallbacks(
  ...fallbacks: Array<SessionUsageFallback | null | undefined>
): SessionUsageFallback | null {
  let out: SessionUsageFallback | null = null;
  const maxOpt = (a: number | undefined, b: number | undefined): number | undefined => {
    const va = typeof a === 'number' && Number.isFinite(a) ? Math.max(0, a) : undefined;
    const vb = typeof b === 'number' && Number.isFinite(b) ? Math.max(0, b) : undefined;
    if (va === undefined) return vb;
    if (vb === undefined) return va;
    return Math.max(va, vb);
  };
  for (const fb of fallbacks) {
    if (!fb) continue;
    if (!out) {
      out = { ...fb };
      continue;
    }
    const prevStartedMs = parseEpochMs(out.startedAt);
    const nextStartedMs = parseEpochMs(fb.startedAt);
    const startedAt: string | number | undefined =
      prevStartedMs !== undefined && nextStartedMs !== undefined
        ? nextStartedMs < prevStartedMs
          ? fb.startedAt
          : out.startedAt
        : out.startedAt ?? fb.startedAt;
    out = {
      ...out,
      credits: maxOpt(out.credits, fb.credits),
      tokens: maxOpt(out.tokens, fb.tokens),
      tokensIn: maxOpt(out.tokensIn, fb.tokensIn),
      cache: maxOpt(out.cache, fb.cache),
      cacheWrite: maxOpt(out.cacheWrite, fb.cacheWrite),
      tokensOut: maxOpt(out.tokensOut, fb.tokensOut),
      steps: maxOpt(out.steps, fb.steps),
      toolCalls: maxOpt(out.toolCalls, fb.toolCalls),
      turns: maxOpt(out.turns, fb.turns),
      workedMs: maxOpt(out.workedMs, fb.workedMs),
      costUsd: maxOpt(out.costUsd, fb.costUsd),
      startedAt,
      byollm: out.byollm ?? fb.byollm,
      source: out.source ?? fb.source,
      nowMs: out.nowMs ?? fb.nowMs,
    };
  }
  return out;
}

function applyUsageFallbackToTotals(
  current: {
    steps: number;
    workedMs: number;
    tokensIn: number;
    cache: number;
    tokensOut: number;
    totalTokens: number;
    credits: number;
  },
  fallback: SessionUsageFallback,
  defaultNowMs?: number
): {
  steps: number;
  workedMs: number;
  tokensIn: number;
  cache: number;
  tokensOut: number;
  totalTokens: number;
  credits: number;
} {
  let { steps, workedMs, tokensIn, cache, tokensOut, totalTokens, credits } = current;
  const fbCache =
    typeof fallback.cache === 'number' && Number.isFinite(fallback.cache)
      ? Math.max(0, fallback.cache)
      : 0;
  const fbOut =
    typeof fallback.tokensOut === 'number' && Number.isFinite(fallback.tokensOut)
      ? Math.max(0, fallback.tokensOut)
      : 0;
  const fbRawIn =
    typeof fallback.tokensIn === 'number' && Number.isFinite(fallback.tokensIn)
      ? Math.max(0, fallback.tokensIn)
      : 0;
  const fbCacheWrite =
    typeof fallback.cacheWrite === 'number' && Number.isFinite(fallback.cacheWrite)
      ? Math.max(0, fallback.cacheWrite)
      : 0;
  const fbTotal =
    typeof fallback.tokens === 'number' && Number.isFinite(fallback.tokens)
      ? Math.max(0, fallback.tokens)
      : 0;
  // Include cache_write in tokensIn unless input_tokens + cache + output_tokens already accounts for total tokens
  const fbTokensIn =
    fbTotal > 0 && fbRawIn + fbCache + fbOut >= fbTotal ? fbRawIn : fbRawIn + fbCacheWrite;

  if (fbTokensIn > 0 || typeof fallback.tokensIn === 'number') {
    tokensIn = Math.max(tokensIn, fbTokensIn);
  }
  if (typeof fallback.cache === 'number' && Number.isFinite(fallback.cache)) {
    cache = Math.max(cache, fbCache);
  }
  if (typeof fallback.tokensOut === 'number' && Number.isFinite(fallback.tokensOut)) {
    tokensOut = Math.max(tokensOut, fbOut);
  }
  if (typeof fallback.tokens === 'number' && Number.isFinite(fallback.tokens)) {
    totalTokens = Math.max(totalTokens, fbTotal);
  }
  if (typeof fallback.credits === 'number' && Number.isFinite(fallback.credits)) {
    credits = Math.max(credits, Math.max(0, fallback.credits));
  }
  const fbSteps = Math.max(
    typeof fallback.steps === 'number' && Number.isFinite(fallback.steps) ? Math.max(0, fallback.steps) : 0,
    typeof fallback.toolCalls === 'number' && Number.isFinite(fallback.toolCalls) ? Math.max(0, fallback.toolCalls) : 0
  );
  if (fbSteps > 0) {
    steps = Math.max(steps, fbSteps);
  }
  const startedAtMs = parseEpochMs(fallback.startedAt);
  const rawClockMs =
    typeof fallback.nowMs === 'number' && Number.isFinite(fallback.nowMs)
      ? fallback.nowMs
      : typeof defaultNowMs === 'number' && Number.isFinite(defaultNowMs)
        ? defaultNowMs
        : Math.floor(Date.now() / 1000) * 1000;
  const fbWorkedMs =
    typeof fallback.workedMs === 'number' && Number.isFinite(fallback.workedMs)
      ? Math.max(0, fallback.workedMs)
      : 0;
  // Only derive elapsed time from startedAt when a live clock was explicitly supplied or no recorded workedMs exists.
  // Quantizing the fallback clock to whole seconds prevents sub-second Date.now() churn across renders.
  const elapsedFromStartedMs =
    startedAtMs !== undefined &&
    rawClockMs > startedAtMs &&
    (fbWorkedMs === 0 || fallback.nowMs !== undefined || defaultNowMs !== undefined)
      ? Math.max(0, rawClockMs - startedAtMs)
      : 0;
  workedMs = Math.max(workedMs, fbWorkedMs, elapsedFromStartedMs);

  return { steps, workedMs, tokensIn, cache, tokensOut, totalTokens, credits };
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
  let threadSessionFallback: SessionUsageFallback | null = null;

  const timelineForDuration: Array<{ kind: string; timestamp?: string | number }> = [];

  for (const m of messages) {
    const rawObj = m.raw && typeof m.raw === 'object' ? (m.raw as Record<string, unknown>) : null;
    const metaObj =
      m.metadata && typeof m.metadata === 'object' ? (m.metadata as Record<string, unknown>) : null;
    const rawMetaObj =
      rawObj?.metadata && typeof rawObj.metadata === 'object'
        ? (rawObj.metadata as Record<string, unknown>)
        : null;

    // Extract session-level lifetime usage attached by gateway (/v1/agent/sessions/{id}/thread or /messages)
    // and fold monotonically (never multiplied by message count).
    const msgSessionUsage =
      metaObj?.session_usage ?? rawMetaObj?.session_usage ?? rawObj?.session_usage ?? null;
    if (msgSessionUsage && typeof msgSessionUsage === 'object') {
      threadSessionFallback = mergeSessionUsageFallbacks(
        threadSessionFallback,
        extractUsageFallbackFromObject(msgSessionUsage)
      );
    }

    timelineForDuration.push({
      kind: m.role === 'user' ? 'user' : 'assistant',
      timestamp: m.created_at,
    });
    if (m.role === 'user') continue;

    const persistedSteps = extractPersistedMessageSteps(m);
    if (persistedSteps.length > 0) {
      steps += persistedSteps.filter((st) => st.kind !== 'guide').length || persistedSteps.length;
    } else {
      const fnList = Array.isArray(rawObj?._functions_called)
        ? rawObj._functions_called
        : Array.isArray(rawObj?.functions_called)
          ? rawObj.functions_called
          : Array.isArray(rawObj?.tool_calls)
            ? rawObj.tool_calls
            : Array.isArray(metaObj?.tool_calls)
              ? metaObj.tool_calls
              : [];
      if (fnList.length > 0) {
        steps += fnList.length;
      } else {
        const numericStepCount =
          numVal(rawObj?.steps) ??
          numVal(rawObj?.step_count) ??
          numVal(metaObj?.steps) ??
          numVal(metaObj?.step_count);
        if (numericStepCount !== undefined && numericStepCount > 0) {
          steps += Math.floor(numericStepCount);
        } else {
          const msgType = typeof (m as unknown as { type?: unknown }).type === 'string'
            ? String((m as unknown as { type?: unknown }).type).toLowerCase()
            : '';
          const msgKind = String(metaObj?.kind ?? rawObj?.kind ?? '').toLowerCase();
          if (m.role === 'tool' || msgType === 'tool' || msgKind === 'tool') {
            steps += 1;
          }
        }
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

  let workedMs = feedWorkMs(timelineForDuration);
  const effectiveFallback = mergeSessionUsageFallbacks(threadSessionFallback, fallback);
  if (effectiveFallback) {
    const applied = applyUsageFallbackToTotals(
      { steps, workedMs, tokensIn, cache, tokensOut, totalTokens, credits },
      effectiveFallback
    );
    steps = applied.steps;
    workedMs = applied.workedMs;
    tokensIn = applied.tokensIn;
    cache = applied.cache;
    tokensOut = applied.tokensOut;
    totalTokens = applied.totalTokens;
    credits = applied.credits;
  }

  const splitSum = tokensIn + cache + tokensOut;
  totalTokens = Math.max(totalTokens, splitSum);
  // When gateway reports aggregate llm_tokens without a fresh/cache/out split, surface it in tokensIn
  // rather than showing 0 across every token row while credits > 0.
  if (totalTokens > 0 && splitSum === 0) {
    tokensIn = totalTokens;
  }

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

// ---------------------------------------------------------------------------
// Persistent per-user SQLite session metrics store (Local-First + Cross-Window SSOT)
// ---------------------------------------------------------------------------

const SESSION_METRICS_BUCKET = 'session_metrics';
const SESSION_METRICS_ID_PREFIX = 'session_metrics:';
const MAX_PERSISTED_SESSION_METRICS = 400;

interface PersistedSessionMetricsRecord {
  key: string;
  usage: SessionUsageFallback;
  updatedAt: string;
}

const persistedSessionMetrics = new Map<string, PersistedSessionMetricsRecord>();
const sessionMetricsListeners = new Set<() => void>();
let sessionMetricsHydrated = false;
let sessionMetricsFlushTimer: ReturnType<typeof setTimeout> | null = null;

function notifySessionMetricsListeners(): void {
  for (const listener of sessionMetricsListeners) {
    try {
      listener();
    } catch {
      // isolate subscriber errors
    }
  }
}

export function subscribeSessionMetrics(listener: () => void): () => void {
  sessionMetricsListeners.add(listener);
  return () => {
    sessionMetricsListeners.delete(listener);
  };
}

export function snapshotToUsageFallback(snapshot: SessionMetricsSnapshot): SessionUsageFallback | null {
  if (!snapshot.hasData) return null;
  return {
    ...(snapshot.credits > 0 ? { credits: snapshot.credits } : {}),
    ...(snapshot.totalTokens > 0 ? { tokens: snapshot.totalTokens } : {}),
    ...(snapshot.tokensIn > 0 ? { tokensIn: snapshot.tokensIn } : {}),
    ...(snapshot.cache > 0 ? { cache: snapshot.cache } : {}),
    ...(snapshot.tokensOut > 0 ? { tokensOut: snapshot.tokensOut } : {}),
    ...(snapshot.steps > 0 ? { steps: snapshot.steps } : {}),
    ...(snapshot.workedMs > 0 ? { workedMs: snapshot.workedMs } : {}),
  };
}

function hasAnyUsageMetric(u: SessionUsageFallback | null | undefined): boolean {
  if (!u) return false;
  return (
    (u.credits ?? 0) > 0 ||
    (u.tokens ?? 0) > 0 ||
    (u.tokensIn ?? 0) > 0 ||
    (u.cache ?? 0) > 0 ||
    (u.tokensOut ?? 0) > 0 ||
    (u.steps ?? 0) > 0 ||
    (u.workedMs ?? 0) > 0
  );
}

function sameUsageFallback(
  a: SessionUsageFallback | null | undefined,
  b: SessionUsageFallback | null | undefined
): boolean {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return (
    (a.credits ?? 0) === (b.credits ?? 0) &&
    (a.tokens ?? 0) === (b.tokens ?? 0) &&
    (a.tokensIn ?? 0) === (b.tokensIn ?? 0) &&
    (a.cache ?? 0) === (b.cache ?? 0) &&
    (a.tokensOut ?? 0) === (b.tokensOut ?? 0) &&
    (a.steps ?? 0) === (b.steps ?? 0) &&
    Math.floor((a.workedMs ?? 0) / 1000) === Math.floor((b.workedMs ?? 0) / 1000)
  );
}

function normalizeMetricKeys(keys: string | Array<string | null | undefined>): string[] {
  const arr = Array.isArray(keys) ? keys : [keys];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of arr) {
    const k = typeof raw === 'string' ? raw.trim() : '';
    if (!k || seen.has(k)) continue;
    seen.add(k);
    out.push(k);
  }
  return out;
}

export async function flushPersistedSessionMetrics(): Promise<number> {
  if (sessionMetricsFlushTimer) {
    clearTimeout(sessionMetricsFlushTimer);
    sessionMetricsFlushTimer = null;
  }
  const entries = Array.from(persistedSessionMetrics.values())
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, MAX_PERSISTED_SESSION_METRICS);
  if (entries.length < persistedSessionMetrics.size) {
    persistedSessionMetrics.clear();
    for (const e of entries) persistedSessionMetrics.set(e.key, e);
  }
  const rows: LocalAppCacheRow[] = entries.map((entry) => ({
    id: `${SESSION_METRICS_ID_PREFIX}${entry.key}`,
    bucket: SESSION_METRICS_BUCKET,
    updated_at: entry.updatedAt,
    data_json: JSON.stringify(entry),
  }));
  return localDb.putAppsCache(SESSION_METRICS_BUCKET, rows).catch(() => 0);
}

function scheduleSessionMetricsFlush(): void {
  if (sessionMetricsFlushTimer) return;
  sessionMetricsFlushTimer = setTimeout(() => {
    sessionMetricsFlushTimer = null;
    void flushPersistedSessionMetrics();
  }, 150);
}

/** Hydrate all per-user lifetime session metrics from SQLite (`apps_cache` bucket `session_metrics`). */
export async function hydratePersistedSessionMetrics(force = false): Promise<number> {
  if (sessionMetricsHydrated && !force) return persistedSessionMetrics.size;
  sessionMetricsHydrated = true;
  const rows = await localDb.getAppsCache(SESSION_METRICS_BUCKET).catch(() => []);
  let changed = false;
  for (const row of rows) {
    try {
      const parsed = JSON.parse(row.data_json) as Partial<PersistedSessionMetricsRecord>;
      const key =
        typeof parsed?.key === 'string' && parsed.key.trim()
          ? parsed.key.trim()
          : row.id.startsWith(SESSION_METRICS_ID_PREFIX)
            ? row.id.slice(SESSION_METRICS_ID_PREFIX.length).trim()
            : '';
      if (!key || !parsed?.usage || !hasAnyUsageMetric(parsed.usage)) continue;
      const prev = persistedSessionMetrics.get(key);
      const merged = mergeSessionUsageFallbacks(prev?.usage, parsed.usage);
      if (!merged || !hasAnyUsageMetric(merged)) continue;
      if (!prev || !sameUsageFallback(prev.usage, merged)) {
        persistedSessionMetrics.set(key, {
          key,
          usage: merged,
          updatedAt: parsed.updatedAt || row.updated_at || new Date().toISOString(),
        });
        changed = true;
      }
    } catch {
      // skip malformed cache row
    }
  }
  if (changed) notifySessionMetricsListeners();
  return persistedSessionMetrics.size;
}

/** Read monotonically merged lifetime usage across one or more session/conversation aliases. */
export function getPersistedSessionUsage(
  ...keys: Array<string | null | undefined>
): SessionUsageFallback | null {
  const normalized = normalizeMetricKeys(keys);
  if (normalized.length === 0) return null;
  const parts: Array<SessionUsageFallback | null> = [];
  for (const key of normalized) {
    const rec = persistedSessionMetrics.get(key);
    if (rec) parts.push(rec.usage);
  }
  return parts.length > 0 ? mergeSessionUsageFallbacks(...parts) : null;
}

/**
 * Monotonically merges and persists lifetime usage counters for one or more session aliases
 * into per-user SQLite (`apps_cache` bucket `session_metrics`).
 * No-ops cleanly when counters did not advance (safe inside React effects).
 */
export function recordPersistedSessionUsage(
  keys: string | Array<string | null | undefined>,
  usage: SessionUsageFallback | null | undefined
): SessionUsageFallback | null {
  const normalized = normalizeMetricKeys(keys);
  if (normalized.length === 0 || !hasAnyUsageMetric(usage)) return null;

  const existingMerged = getPersistedSessionUsage(...normalized);
  const nextMerged = mergeSessionUsageFallbacks(existingMerged, usage);
  if (!nextMerged || !hasAnyUsageMetric(nextMerged)) return null;

  const now = new Date().toISOString();
  let changed = false;
  for (const key of normalized) {
    const prev = persistedSessionMetrics.get(key);
    if (!prev || !sameUsageFallback(prev.usage, nextMerged)) {
      persistedSessionMetrics.set(key, {
        key,
        usage: nextMerged,
        updatedAt: now,
      });
      changed = true;
    }
  }

  if (changed) {
    scheduleSessionMetricsFlush();
    notifySessionMetricsListeners();
  }
  return nextMerged;
}

/** Zero-Trust in-memory cache reset on logout or account switch. */
export function resetPersistedSessionMetricsCache(): void {
  if (sessionMetricsFlushTimer) {
    clearTimeout(sessionMetricsFlushTimer);
    sessionMetricsFlushTimer = null;
  }
  persistedSessionMetrics.clear();
  sessionMetricsHydrated = false;
  notifySessionMetricsListeners();
}
