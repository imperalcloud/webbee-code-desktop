/**
 * The whole agent session's counter (owner 12-14: "count not by turn but by the whole marathon session - all the time
 * the agent works, summed right"). One accountant for every change of an agent session; what it keeps is saved with
 * the session, so a restart, a trimmed feed or a new cloud run underneath never lowers it.
 *
 *  - steps: every tool step that appeared in the feed, counted once by its id;
 *  - work time: every stretch the agent was running, summed; a running stretch ticks live from runStartedAt;
 *  - tokens / credits: the running turn's totals grow inside a turn and start again at the next one - the
 *    accountant adds what each frame added (a drop means a new turn: its own value is the new part).
 * The kernel's own session totals (session_tokens / session_credits) are a second lower bound - it may count what
 * this window missed while closed, this window counts across cloud runs; the view shows the larger.
 */
import type { AgentUsage } from '@imperal/ui-kit/work';
import { tx } from './i18n';

export interface SessionTotals {
  steps: number;
  workMs: number;
  tokens: number;
  credits: number;
  /** when the current running stretch began (ms), absent while idle */
  runStartedAt?: number;
  /** the work time was read back from the feed once */
  workSeeded?: boolean;
  /** the tool step ids already counted (the last ones only; ids are unique and only grow) */
  seenTools?: string[];
}

interface Accountable {
  running: boolean;
  usage: AgentUsage;
  timeline: Array<{ id: string; kind: string }>;
  totals?: SessionTotals;
}

export const EMPTY_TOTALS: SessionTotals = { steps: 0, workMs: 0, tokens: 0, credits: 0 };

function grew(prevTurn: number, nextTurn: number): number {
  if (nextTurn === prevTurn) return 0;
  return nextTurn > prevTurn ? nextTurn - prevTurn : nextTurn;
}

/** The session after a change, with its totals brought up to date */
export function accountTotals<T extends Accountable>(prev: T | undefined, next: T, nowMs: number): T {
  const base: SessionTotals = { ...EMPTY_TOTALS, ...(prev?.totals ?? next.totals ?? {}) };
  const t: SessionTotals = { ...base };
  const wasRunning = Boolean(prev?.running);
  if (!wasRunning && next.running) t.runStartedAt = nowMs;
  if (wasRunning && !next.running) {
    if (t.runStartedAt) t.workMs += Math.max(0, nowMs - t.runStartedAt);
    delete t.runStartedAt;
  }
  if (next.running && !t.runStartedAt) t.runStartedAt = nowMs;

  if (!prev || prev.timeline !== next.timeline) {
    const seen = new Set(t.seenTools ?? []);
    let added = 0;
    for (const it of next.timeline) {
      if (it.kind === 'tool' && !seen.has(it.id)) {
        seen.add(it.id);
        added += 1;
      }
    }
    if (added) {
      t.steps += added;
      t.seenTools = [...seen].slice(-400);
    }
  }

  if (prev && prev.usage !== next.usage) {
    t.tokens += grew(prev.usage.tokens || 0, next.usage.tokens || 0);
    t.credits += grew(prev.usage.credits || 0, next.usage.credits || 0);
  }

  const same =
    t.steps === base.steps && t.workMs === base.workMs && t.tokens === base.tokens && t.credits === base.credits &&
    t.runStartedAt === base.runStartedAt && t.seenTools === base.seenTools && next.totals === prev?.totals;
  return same && next.totals ? next : { ...next, totals: t };
}

/** Work time read back from a feed (for a session counted before the counter existed): from each person's message
 * to the last thing before the next one; a gap over 30 min inside a turn is not counted as work */
export function feedWorkMs(timeline: Array<{ kind: string; timestamp?: string | number }>): number {
  const ms = (t: string | number | undefined) => (typeof t === 'number' ? t : t ? Date.parse(t) : NaN);
  let total = 0;
  let prev = NaN;
  for (const it of timeline) {
    const at = ms(it.timestamp);
    if (!Number.isFinite(at)) continue;
    if (it.kind !== 'user' && Number.isFinite(prev)) {
      const gap = at - prev;
      if (gap > 0 && gap < 30 * 60 * 1000) total += gap;
    }
    prev = at;
  }
  return total;
}

/** What the counter shows now: work time ticking while it runs; tokens and credits the larger of ours and the kernel's */
export function totalsNow(s: Accountable, nowMs: number): { steps: number; workMs: number; tokens: number; credits: number } {
  const t = { ...EMPTY_TOTALS, ...(s.totals ?? {}) };
  const live = s.running && t.runStartedAt ? Math.max(0, nowMs - t.runStartedAt) : 0;
  return {
    steps: t.steps,
    workMs: t.workMs + live,
    tokens: Math.max(t.tokens, s.usage.session_tokens ?? 0),
    credits: Math.max(t.credits, s.usage.session_credits ?? 0),
  };
}

/** 45 s, 12 min, 3 h 05 min */
export function workTimeWords(ms: number): string {
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s} ${tx('sessionTotals.s')}`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} ${tx('sessionTotals.min')}`;
  const h = Math.floor(m / 60);
  return `${h} ${tx('sessionTotals.h')} ${String(m % 60).padStart(2, '0')} ${tx('sessionTotals.min')}`;
}
