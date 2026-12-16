import React from 'react';
import { tx } from '../lib/i18n';

/**
 * What kind of message this is, above its bubble - Imperal's mark on every surface (owner 12-12), the same icons,
 * names (in the language files, "messageKind.*") and colours as the panel (imperal-panel components/chat/types.ts TYPE_BADGES). A plain answer has none.
 */
export const MESSAGE_KINDS: Record<string, { icon: string; color: string }> = {
  function_call: {
    icon: '⚡',
    color: 'text-purple-400',
  },
  automation: {
    icon: '⚙',
    color: 'text-yellow-400',
  },
  notification: {
    icon: '🔔',
    color: 'text-cyan-400',
  },
  confirmation: {
    icon: '🛡',
    color: 'text-orange-400',
  },
  task_promoted: {
    icon: '📋',
    color: 'text-green-400',
  },
  // a turn the cloud could not finish (it marks it type "error"): said as an error, with a retry under it
  error: {
    icon: '⚠️',
    color: 'text-red-400',
  },
  task_failed: {
    icon: '⚠️',
    color: 'text-red-400',
  },
};

/** The kind from the message as the gateway sent it (type / message_type, top level or metadata). */
export function messageKind(raw: Record<string, unknown> | null | undefined): string | null {
  const r = raw ?? {};
  const md = (r.metadata && typeof r.metadata === 'object' ? r.metadata : {}) as Record<string, unknown>;
  const t = [r.type, r.message_type, md.type, md.message_type].find((v) => typeof v === 'string' && v) as string | undefined;
  return t && t !== 'response' && MESSAGE_KINDS[t] ? t : null;
}

/** A kind that means the turn failed: its bubble gets a retry. */
export const isFailedKind = (kind: string | null): boolean => kind === 'error' || kind === 'task_failed';

export const MessageKindChip: React.FC<{ kind: string | null; }> = ({ kind }) => {
  if (!kind) return null;
  const k = MESSAGE_KINDS[kind];
  if (!k) return null;
  return (
    <div data-testid="message-kind-chip" title={tx(`messageKind.${kind}.hint`)} className={`${k.color} text-2xs font-medium mb-0.5 ml-1 cursor-default select-none`}>
      <span>{k.icon}</span>
      <span className="ml-1">{tx(`messageKind.${kind}.label`)}</span>
    </div>
  );
};
