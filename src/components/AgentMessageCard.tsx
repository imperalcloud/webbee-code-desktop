import React, { useState } from 'react';
import { ArrowUpRight, Bot, Cog } from 'lucide-react';
import { UiMarkdown } from '../lib/ui-helpers';
import { parseAgentMessage } from '../lib/agentMessage';
import { ANSWER_COLUMN, AVATAR_GUTTER, MESSAGE_TEXT } from './chatLayout';
import { IdChip } from './IdChip';

/**
 * A message between agents, in Webbee's column like her answers (owner 12-13: incoming ones were heavy blue cards,
 * outgoing ones a grey line with the delivery receipt). Incoming: who, topic, the body. Outgoing (direction "out"):
 * Webbee's own message to `to`. Never the person's bubble. The person sees every agent's message (owner 12-14) - in
 * the answer column, a long one folded to its start; the session id only on hover, the models' own reminder that
 * agent words approve nothing is not shown (it is for the models, not for people).
 */
export const AgentMessageCard: React.FC<{
  content: string;
  time?: string;
  isRu: boolean;
  direction?: 'in' | 'out';
  to?: string;
}> = ({ content, time, isRu, direction = 'in', to }) => {
  const out = direction === 'out';
  const m = out ? { kind: 'agent', who: to || '', session: '', about: '', body: content } : parseAgentMessage(content);
  const isJob = m.kind === 'job';
  const Icon = out ? ArrowUpRight : isJob ? Cog : Bot;
  const label = out
    ? isRu ? 'Webbee → агенту' : 'Webbee → agent'
    : isJob ? (isRu ? 'Задача' : 'Job') : isRu ? 'Агент' : 'Agent';
  const long = (m.body || '').length > 700;
  const [open, setOpen] = useState(false);
  return (
    <div className="flex justify-start">
      <div className={AVATAR_GUTTER} aria-hidden="true" />
      <div
        data-testid={out ? 'agent-message-out' : 'agent-message-card'}
        className={`${ANSWER_COLUMN} rounded-2xl rounded-bl-sm border border-hair bg-panel/70 px-3.5 py-2.5 select-text`}
      >
        <div className="flex items-center gap-1.5 text-2xs min-w-0 text-muted">
          <Icon className="h-3.5 w-3.5 shrink-0 text-[var(--imp-color-primary)]" aria-hidden="true" />
          <span className="font-semibold text-body shrink-0">{label}</span>
          {(isJob || m.who) && <span className="truncate">· {isJob ? (isRu ? 'ядро' : 'kernel') : m.who}</span>}
          {/* the agent's id in plain sight, copied in one click - to paste into a share (owner 12-12, 12-14) */}
          {m.session && <IdChip id={m.session} isRu={isRu} className="shrink-0" />}
          {time && <span className="text-subtle shrink-0 ml-auto">{time}</span>}
        </div>
        {m.about && <div className="mt-0.5 text-2xs text-subtle truncate" title={m.about}>{m.about}</div>}
        <div className={`mt-1 ${MESSAGE_TEXT} text-body ${long && !open ? 'max-h-40 overflow-hidden [mask-image:linear-gradient(to_bottom,black_70%,transparent)]' : ''}`}>
          {m.body ? (
            <UiMarkdown content={m.body} />
          ) : (
            <span className="text-subtle">{isRu ? '(пустое сообщение)' : '(empty message)'}</span>
          )}
        </div>
        {long && (
          <button type="button" onClick={() => setOpen((v) => !v)} className="mt-1 text-2xs font-medium text-primary hover:underline">
            {open ? (isRu ? 'Свернуть' : 'Show less') : isRu ? 'Показать полностью' : 'Show all'}
          </button>
        )}
      </div>
    </div>
  );
};
