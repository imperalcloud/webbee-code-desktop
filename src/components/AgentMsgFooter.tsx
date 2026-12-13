import React from 'react';
import { MessageMetaRow } from './MessageMetaRow';
import { formatIsoExact } from '../lib/ui-helpers';

/** Under a message in an agent's feed, the same line as in chats: the exact time always, the id on hover. */
export const AgentMsgFooter: React.FC<{ timestamp: string | number; serverId?: string; isRu: boolean; alignEnd?: boolean; hovered?: boolean }> = ({
  timestamp,
  serverId,
  isRu,
  alignEnd,
  hovered,
}) => {
  const ms = typeof timestamp === 'number' ? (timestamp > 1e12 ? timestamp : timestamp * 1000) : Date.parse(timestamp);
  const when = Number.isFinite(ms) ? formatIsoExact(new Date(ms).toISOString()) : '';
  if (!when && !serverId) return null;
  return (
    <div className={`mt-1 flex items-center gap-1.5 text-[10px] text-subtle ${alignEnd ? 'justify-end pr-1' : 'justify-start pl-1'}`}>
      {when && <span className="tabular-nums">{when}</span>}
      {serverId && (
        <span className={`${hovered ? 'opacity-100' : 'opacity-0'} focus-within:opacity-100 transition-opacity duration-200 inline-flex items-center`}>
          <MessageMetaRow meta={{ messageId: serverId }} isRu={isRu} inline />
        </span>
      )}
    </div>
  );
};
