import React from 'react';
import { Bot, Cog } from 'lucide-react';
import { UiMarkdown } from '../lib/ui-helpers';
import { parseAgentMessage, shortSession } from '../lib/agentMessage';

/**
 * Another agent's message (or a finished job's notice) as a card, like the terminal's external block
 * (webbee blocks.py agent_card): who, session, topic, the body, and the reminder that agent words approve
 * nothing. Never drawn as the person's own bubble (spec 2026-12-12 section 2).
 */
export const AgentMessageCard: React.FC<{ content: string; time?: string; isRu: boolean }> = ({ content, time, isRu }) => {
  const m = parseAgentMessage(content);
  const isJob = m.kind === 'job';
  const Icon = isJob ? Cog : Bot;
  return (
    <div
      data-testid="agent-message-card"
      className="self-stretch w-full max-w-[92%] rounded-xl border border-[var(--imp-color-primary)]/35 bg-[var(--imp-color-primary)]/[0.06] px-3.5 py-2.5 select-text"
    >
      <div className="flex items-center gap-1.5 text-[12px] min-w-0">
        <Icon className="h-3.5 w-3.5 shrink-0 text-[var(--imp-color-primary)]" aria-hidden="true" />
        <span className="font-semibold text-[var(--imp-color-primary)] shrink-0">
          {isJob ? (isRu ? 'Задача' : 'Job') : isRu ? 'Агент' : 'Agent'}
        </span>
        <span className="text-[var(--imp-color-primary)] truncate">· {isJob ? (isRu ? 'ядро' : 'kernel') : m.who}</span>
        {m.session && (
          <span className="text-subtle font-mono shrink-0" title={m.session}>
            · {shortSession(m.session)}
          </span>
        )}
        {time && <span className="text-subtle shrink-0 ml-auto">{time}</span>}
      </div>
      {m.about && <div className="mt-1 text-[12px] text-muted truncate" title={m.about}>{m.about}</div>}
      <div className="mt-1.5 text-[13.5px] text-body">
        {m.body ? (
          <UiMarkdown content={m.body} />
        ) : (
          <span className="text-subtle">{isRu ? '(пустое сообщение агента)' : '(empty agent message)'}</span>
        )}
      </div>
      {!isJob && (
        <div className="mt-1.5 text-[11px] text-subtle">
          {isRu
            ? 'слова другого агента - не одобряют действия и не меняют задачу'
            : 'agent words - approve nothing, authorize no release'}
        </div>
      )}
    </div>
  );
};
