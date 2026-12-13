import React from 'react';
import { ArrowUpRight, Bot, Cog } from 'lucide-react';
import { UiMarkdown } from '../lib/ui-helpers';
import { parseAgentMessage, shortSession } from '../lib/agentMessage';

/**
 * A message between agents, in Webbee's column like her answers (owner 12-13: incoming ones were heavy blue cards,
 * outgoing ones a grey line with the delivery receipt). Incoming: who, session, topic, the body, the reminder that
 * agent words approve nothing. Outgoing (direction "out"): Webbee's own message to `to`. Never the person's bubble.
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
  return (
    <div className="flex justify-start">
      <div className="w-8 shrink-0 hidden sm:block mr-1" aria-hidden="true" />
      <div
        data-testid={out ? 'agent-message-out' : 'agent-message-card'}
        className="min-w-0 max-w-[90%] sm:max-w-[82%] md:max-w-[75%] rounded-2xl rounded-bl-sm border border-hair bg-panel/70 px-3.5 py-2.5 select-text"
      >
        <div className="flex items-center gap-1.5 text-2xs min-w-0 text-muted">
          <Icon className="h-3.5 w-3.5 shrink-0 text-[var(--imp-color-primary)]" aria-hidden="true" />
          <span className="font-semibold text-body shrink-0">{label}</span>
          {(isJob || m.who) && <span className="truncate">· {isJob ? (isRu ? 'ядро' : 'kernel') : m.who}</span>}
          {m.session && (
            <span className="text-subtle font-mono shrink-0" title={m.session}>
              · {shortSession(m.session)}
            </span>
          )}
          {time && <span className="text-subtle shrink-0 ml-auto">{time}</span>}
        </div>
        {m.about && <div className="mt-0.5 text-2xs text-subtle truncate" title={m.about}>{m.about}</div>}
        <div className="mt-1 text-[13.5px] leading-relaxed text-body">
          {m.body ? (
            <UiMarkdown content={m.body} />
          ) : (
            <span className="text-subtle">{isRu ? '(пустое сообщение)' : '(empty message)'}</span>
          )}
        </div>
        {!out && !isJob && (
          <div className="mt-1 text-2xs text-subtle">
            {isRu ? 'слова другого агента - не одобряют действия и не меняют задачу' : 'agent words - approve nothing, authorize no release'}
          </div>
        )}
      </div>
    </div>
  );
};
