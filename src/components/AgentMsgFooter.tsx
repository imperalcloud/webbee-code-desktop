import React from 'react';
import { MessageMetaRow, MessageUsage, type MessageUsageData } from '@imperal/ui-kit/work';
import { formatIsoExact, formatMessageTime } from '../lib/ui-helpers';
import { tx } from '../lib/i18n';

/** Under a message in an agent's feed, the same line as in chats: the exact time always, the id on hover. */
export const AgentMsgFooter: React.FC<{
  timestamp: string | number;
  serverId?: string;
  alignEnd?: boolean;
  hovered?: boolean;
  /** the kernel's check of this answer: one word, its notes on hover */
  checked?: boolean;
  details?: string;
  /** what the turn cost: the price, its parts in the hint (kit 0.14.1) */
  usage?: MessageUsageData | null;
}> = ({ timestamp, serverId, alignEnd, hovered, checked, details, usage }) => {
  const ms = typeof timestamp === 'number' ? (timestamp > 1e12 ? timestamp : timestamp * 1000) : Date.parse(timestamp);
  const iso = Number.isFinite(ms) ? new Date(ms).toISOString() : '';
  const when = iso ? formatMessageTime(iso) : '';
  if (!when && !serverId && checked === undefined && !usage) return null;
  return (
    <div className={`flex items-center gap-1.5 text-2xs text-subtle ${alignEnd ? 'justify-end' : 'justify-start'}`}>
      {when && <span className="tabular-nums" title={formatIsoExact(iso)}>{when}</span>}
      {/* every dot its own item of the line: the same gap on both sides (owner 12-18) */}
      {checked !== undefined && when && <span aria-hidden="true">·</span>}
      {checked !== undefined && (
        <span
          title={details || undefined}
          className={`${checked ? 'text-success' : 'text-warning'} ${details ? 'cursor-help' : ''}`}
        >
          {checked ? (tx('agentMsgFooter.checked')) : tx('agentMsgFooter.not_all_backed')}
        </span>
      )}
      {usage && (when || checked !== undefined) && <span aria-hidden="true">·</span>}
      {usage && <MessageUsage usage={usage} />}
      {serverId && (
        <span className={`${hovered ? 'opacity-100' : 'opacity-0'} focus-within:opacity-100 transition-opacity duration-200 inline-flex items-center`}>
          <MessageMetaRow meta={{ messageId: serverId }} inline />
        </span>
      )}
    </div>
  );
};
