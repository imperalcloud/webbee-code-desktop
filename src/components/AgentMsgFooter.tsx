import React from 'react';
import { MessageMetaRow } from './MessageMetaRow';
import { formatIsoExact, formatMessageTime } from '../lib/ui-helpers';

/** Under a message in an agent's feed, the same line as in chats: the exact time always, the id on hover. */
export const AgentMsgFooter: React.FC<{
  timestamp: string | number;
  serverId?: string;
  isRu: boolean;
  alignEnd?: boolean;
  hovered?: boolean;
  /** the kernel's check of this answer: one word, its notes on hover */
  checked?: boolean;
  details?: string;
  /** the turn's cost, on hover */
  usageLine?: string;
}> = ({ timestamp, serverId, isRu, alignEnd, hovered, checked, details, usageLine }) => {
  const ms = typeof timestamp === 'number' ? (timestamp > 1e12 ? timestamp : timestamp * 1000) : Date.parse(timestamp);
  const iso = Number.isFinite(ms) ? new Date(ms).toISOString() : '';
  const when = iso ? formatMessageTime(iso) : '';
  if (!when && !serverId && checked === undefined && !usageLine) return null;
  return (
    <div className={`mt-1 flex items-center gap-1.5 text-2xs text-subtle ${alignEnd ? 'justify-end pr-1' : 'justify-start pl-1'}`}>
      {when && <span className="tabular-nums" title={formatIsoExact(iso)}>{when}</span>}
      {checked !== undefined && (
        <span
          title={details || undefined}
          className={`inline-flex items-center gap-1 ${checked ? 'text-emerald-500' : 'text-amber-500'} ${details ? 'cursor-help' : ''}`}
        >
          · {checked ? (isRu ? 'проверено' : 'checked') : isRu ? 'не всё подтверждено' : 'not all backed'}
        </span>
      )}
      {usageLine && (
        <span className={`${hovered ? 'opacity-100' : 'opacity-0'} transition-opacity duration-200 tabular-nums`}>· {usageLine}</span>
      )}
      {serverId && (
        <span className={`${hovered ? 'opacity-100' : 'opacity-0'} focus-within:opacity-100 transition-opacity duration-200 inline-flex items-center`}>
          <MessageMetaRow meta={{ messageId: serverId }} isRu={isRu} inline />
        </span>
      )}
    </div>
  );
};
