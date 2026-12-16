import React from 'react';
import { Check, Copy } from 'lucide-react';
import { compactCount } from '../lib/usageSplit';
import { tx } from '../lib/i18n';

/** What one answer cost and which one it is, read from the message as the gateway sent it (top level or metadata). */
export interface MessageMeta {
  model?: string;
  byollm?: boolean;
  llmTokens?: number;
  credits?: number;
  approx?: boolean;
  serviceCredits?: number;
  split?: { fresh_in: number; cache_read: number; cache_write: number; out: number };
  messageId?: string;
}

const num = (v: unknown): number | undefined => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN;
  return Number.isFinite(n) && n >= 0 ? n : undefined;
};

export function readMessageMeta(raw: Record<string, unknown> | null | undefined, fallbackId?: string): MessageMeta {
  const r = raw ?? {};
  const md = (r.metadata && typeof r.metadata === 'object' ? r.metadata : {}) as Record<string, unknown>;
  const pick = (k: string) => (r[k] !== undefined ? r[k] : md[k]);
  const charged = pick('charged') === true;
  const fresh = num(pick('fresh_in'));
  const meta: MessageMeta = {
    model: typeof pick('model') === 'string' ? (pick('model') as string) : undefined,
    byollm: pick('byollm') === true || pick('is_byollm') === true,
    llmTokens: num(pick('llm_tokens')) ?? num(pick('tokens')),
    credits: charged ? num(pick('credits')) : num(pick('tokens_charged')) ?? num(pick('credits')),
    approx: pick('approx') === true,
    serviceCredits: num(pick('service_credits')),
    messageId:
      (typeof r.id === 'string' && r.id) || (typeof r.id === 'number' && String(r.id)) || (typeof r.message_id === 'string' && r.message_id) || fallbackId,
  };
  if (charged && fresh !== undefined) {
    meta.split = {
      fresh_in: fresh,
      cache_read: num(pick('cache_read')) ?? 0,
      cache_write: num(pick('cache_write')) ?? 0,
      out: num(pick('out')) ?? 0,
    };
  }
  return meta;
}

/**
 * Under an answer, as in the panel (owner 12-12, "всё как в панели"): model (own key marked), tokens of the turn
 * or its split, the credits it was charged (≈ when estimated), the service part, and the message id to copy.
 * Every item says what it is on hover.
 */
export const MessageMetaRow: React.FC<{ meta: MessageMeta; inline?: boolean }> = ({ meta, inline }) => {
  const items: React.ReactNode[] = [];
  if (meta.model) {
    items.push(
      <span key="m" title={tx('messageMetaRow.the_model_that_answered')}>
        {meta.model.split('/').pop()}
        {meta.byollm ? (tx('messageMetaRow.own_key')) : ''}
      </span>
    );
  }
  if (meta.split) {
    items.push(
      <span key="s" title={tx('messageMetaRow.tokens_of_this_turn_fresh')}>
        {tx('messageMetaRow.in')} {compactCount(meta.split.fresh_in)} · {tx('messageMetaRow.cache')} {compactCount(meta.split.cache_read)} ·{' '}
        {tx('messageMetaRow.write')} {compactCount(meta.split.cache_write)} · {tx('messageMetaRow.out')} {compactCount(meta.split.out)}
      </span>
    );
  } else if (meta.llmTokens) {
    items.push(
      <span key="t" title={tx('messageMetaRow.llm_tokens_used_this_turn')}>
        {compactCount(meta.llmTokens)} {tx('messageMetaRow.tok')}
      </span>
    );
  }
  if (meta.credits !== undefined && meta.credits > 0) {
    items.push(
      <span key="c" className="text-muted" title={tx('messageMetaRow.credits_this_turn_was_charged')}>
        {meta.approx ? '≈' : ''}
        {meta.credits.toLocaleString()} {tx('messageMetaRow.cr')}
      </span>
    );
  }
  if (meta.serviceCredits && meta.serviceCredits > 0) {
    items.push(
      <span key="sv" title={tx('messageMetaRow.service_part_checks_memory_routing')}>
        {tx('messageMetaRow.service')} {meta.serviceCredits.toLocaleString()} {tx('messageMetaRow.cr')}
      </span>
    );
  }
  if (items.length === 0 && !meta.messageId) return null;
  return (
    <span data-testid="message-meta-row" className={`${inline ? 'inline-flex' : 'flex'} flex-wrap items-center gap-x-1.5 gap-y-0.5 text-2xs leading-4 text-subtle tabular-nums`}>
      {items.map((it, i) => (
        <React.Fragment key={i}>
          {(i > 0 || inline) && <span aria-hidden="true">·</span>}
          {it}
        </React.Fragment>
      ))}
      {meta.messageId && !meta.messageId.startsWith('msg_') && <QuietId id={meta.messageId} />}
    </span>
  );
};

/** The message id, quiet: "#…a3f9", copied on click with a tick for a moment (the whole id on hover). */
const QuietId: React.FC<{ id: string; }> = ({ id }) => {
  const [done, setDone] = React.useState(false);
  const tail = id.length > 8 ? id.slice(-6) : id;
  return (
    <>
      <span aria-hidden="true">·</span>
      <span
        role="button"
        tabIndex={0}
        data-testid="message-id"
        title={tx('messageMetaRow.message_id_click_to_copy', { id })}
        onClick={(e) => {
          e.stopPropagation();
          navigator.clipboard?.writeText(id).then(() => {
            setDone(true);
            window.setTimeout(() => setDone(false), 1200);
          }, () => {});
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.currentTarget as HTMLElement).click();
        }}
        className="inline-flex items-center gap-0.5 cursor-pointer font-mono hover:text-body transition-colors"
      >
        #{tail}
        {done ? <Check className="h-2.5 w-2.5 text-success" /> : <Copy className="h-2.5 w-2.5 opacity-60" />}
      </span>
    </>
  );
};
