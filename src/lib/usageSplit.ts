/**
 * What an agent session has spent, as the kernel says it (billing spec K.3, 2026-12-12).
 *
 * Every kernel `usage` frame carries the running turn's totals (`tokens`, `credits`) and the whole session's
 * (`session_tokens`, `session_credits` -- the kernel keeps them across turns). A charged frame (`charged: true`,
 * after the money door) adds the turn's split: fresh input, cache read, cache write, output, and the service part
 * (judges, checks, memory) apart. An older kernel sends only `tokens` and `credits`; the views then show those.
 *
 * One reader and two formatters for every view (code tab, local agent pane, workspace chat), so they never differ.
 * Words come from the app's messages (machine.usage_*); numbers are formatted here.
 */
import type { AgentUsage, UsageSplit } from '../types';

type T = (key: string, fallback?: string) => string;

const SPLIT_KEYS = ['fresh_in', 'cache_read', 'cache_write', 'out'] as const;

function num(v: unknown): number {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

/** The usage after one `usage` frame. The session totals are the kernel's own; a charged frame brings the turn's
 * split, and a live step counter of the next turn drops the last one (never one turn's split under another). */
export function nextUsage(evt: Record<string, unknown>, prev: AgentUsage): AgentUsage {
  const out: AgentUsage = {
    tokens: evt.tokens != null ? num(evt.tokens) : prev.tokens,
    credits: evt.credits != null ? num(evt.credits) : prev.credits,
  };
  const sTok = evt.session_tokens != null ? num(evt.session_tokens) : prev.session_tokens;
  const sCr = evt.session_credits != null ? num(evt.session_credits) : prev.session_credits;
  if (sTok != null) out.session_tokens = sTok;
  if (sCr != null) out.session_credits = sCr;
  if (prev.session_split) out.session_split = prev.session_split;
  if (Boolean(evt.charged) && SPLIT_KEYS.some((k) => k in evt)) {
    out.split = {
      fresh_in: num(evt.fresh_in),
      cache_read: num(evt.cache_read),
      cache_write: num(evt.cache_write),
      out: num(evt.out),
      service_credits: num(evt.service_credits),
    };
    // each charged turn adds to the session's split (owner 12-12: in / cache / out for the whole session)
    const base = prev.session_split ?? { fresh_in: 0, cache_read: 0, cache_write: 0, out: 0, service_credits: 0 };
    out.session_split = {
      fresh_in: base.fresh_in + out.split.fresh_in,
      cache_read: base.cache_read + out.split.cache_read,
      cache_write: base.cache_write + out.split.cache_write,
      out: base.out + out.split.out,
      service_credits: base.service_credits + out.split.service_credits,
    };
  }
  return out;
}

/** 3100 -> "3.1k", 12000 -> "12k", 2_400_000 -> "2.4M". */
export function compactCount(n: number): string {
  const one = (x: number) => x.toFixed(1).replace(/\.0$/, '');
  if (n >= 1_000_000) return `${one(n / 1_000_000)}M`;
  if (n >= 1_000) return `${one(n / 1_000)}k`;
  return String(n);
}

/** "in 3.1k · cache 12k · write 0 · out 100 · service 71 cr" */
export function splitText(s: UsageSplit, t: T): string {
  const parts = [
    `${t('machine.usage_in')} ${compactCount(s.fresh_in)}`,
    `${t('machine.usage_cache')} ${compactCount(s.cache_read)}`,
    `${t('machine.usage_write')} ${compactCount(s.cache_write)}`,
    `${t('machine.usage_out')} ${compactCount(s.out)}`,
  ];
  if (s.service_credits > 0) {
    parts.push(`${t('machine.usage_service')} ${s.service_credits.toLocaleString()} ${t('machine.usage_credits')}`);
  }
  return parts.join(' · ');
}

function hasSession(u: AgentUsage): boolean {
  return u.session_tokens != null || u.session_credits != null;
}

/** The chip: the session total ("session 48.2k tok · 612 cr"), then the last charged turn's split when there is
 * one. An older kernel without session totals: the one token count as before. */
export function usageChip(u: AgentUsage, t: T): string {
  const head = hasSession(u)
    ? `${t('machine.usage_session')} ${compactCount(u.session_tokens ?? 0)} ${t('machine.usage_tokens')} · ` +
      `${(u.session_credits ?? 0).toLocaleString()} ${t('machine.usage_credits')}`
    : `${u.tokens.toLocaleString()} ${t('machine.usage_tokens')}`;
  return u.split ? `${head} │ ${splitText(u.split, t)}` : head;
}

/** A spend-limit frame of the kernel (billing spec I.2) as one line for the timeline, or null for any other frame:
 * `spend_warning` at 50 / 80% ("Spend limit (day): 80% - 4,000 of 5,000 cr"), `spend_limit` at 100%. */
export function spendNote(evt: Record<string, unknown>, t: T): string | null {
  const type = String(evt.type || '');
  if (type !== 'spend_warning' && type !== 'spend_limit') return null;
  const scope = String(evt.scope || '');
  const scopeWord = ['turn', 'task', 'day'].includes(scope) ? t(`machine.spend_scope_${scope}`) : scope;
  const used = num(evt.used).toLocaleString();
  const limit = num(evt.limit).toLocaleString();
  const head = t(type === 'spend_limit' ? 'machine.spend_limit_reached' : 'machine.spend_warning');
  const pct = type === 'spend_limit' ? 100 : num(evt.pct);
  return `${head} (${scopeWord}): ${pct}% - ${used} / ${limit} ${t('machine.usage_credits')}`;
}

/** The /cost and /status line: "This session: 48,210 tokens · 612 credits. Last turn: in 3.1k · ..." */
export function usageReport(u: AgentUsage, t: T): string {
  const tok = hasSession(u) ? (u.session_tokens ?? 0) : u.tokens;
  const cr = hasSession(u) ? (u.session_credits ?? 0) : u.credits;
  const head = `${t('machine.usage_this_session')}: ${tok.toLocaleString()} ${t('machine.usage_tokens_word')} · ` +
    `${cr.toLocaleString()} ${t('machine.usage_credits_word')}.`;
  return u.split ? `${head} ${t('machine.usage_turn')}: ${splitText(u.split, t)}.` : head;
}

/** The turn's footer line once the money door has charged it (a `usage` frame with `charged: true`), like the
 * terminal's (webbee render.py footer_breakdown): "in 3.1k · cache 12k · write 0 · out 100 · 42 cr · service 7 cr ·
 * session 48.2k tok". Null for an uncharged frame, so live step counters never add a line. */
export function turnFooterLine(evt: Record<string, unknown>, u: AgentUsage, t: T): string | null {
  if (!evt.charged || !u.split) return null;
  const parts = [
    `${t('machine.usage_in')} ${compactCount(u.split.fresh_in)}`,
    `${t('machine.usage_cache')} ${compactCount(u.split.cache_read)}`,
    `${t('machine.usage_write')} ${compactCount(u.split.cache_write)}`,
    `${t('machine.usage_out')} ${compactCount(u.split.out)}`,
  ];
  if (u.credits > 0) parts.push(`${u.credits.toLocaleString()} ${t('machine.usage_credits')}`);
  if (u.split.service_credits > 0) {
    parts.push(`${t('machine.usage_service')} ${u.split.service_credits.toLocaleString()} ${t('machine.usage_credits')}`);
  }
  if (u.session_tokens != null && u.session_tokens > 0) {
    parts.push(`${t('machine.usage_session')} ${compactCount(u.session_tokens)} ${t('machine.usage_tokens')}`);
  }
  return parts.join(' · ');
}
