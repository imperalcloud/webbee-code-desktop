import React from 'react';
import { WebbeeAvatar } from './WebbeeAvatar';
import { DecisionCard } from './DecisionCard';
import { AgentReplyBox } from './AgentReplyBox';
import { IdChip } from './IdChip';
import { HiveCell, stateWord, type Resident } from './HiveResidents';
import type { ConfirmationGate, DecisionRequestOptions, GateDecision } from '../features/verification/types';

function greeting(isRu: boolean, name: string, now = new Date()): string {
  const h = now.getHours();
  const part = isRu
    ? h < 5 ? 'Доброй ночи' : h < 12 ? 'Доброе утро' : h < 18 ? 'Добрый день' : 'Добрый вечер'
    : h < 5 ? 'Good night' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
  return name ? `${part}, ${name}` : part;
}

/** One line of what is going on now, said plainly (who waits first, then who works) */
export function hiveStatusLine(residents: Resident[], gates: number, isRu: boolean): string {
  const waiting = residents.filter((r) => r.state === 'wait').length + gates;
  const working = residents.filter((r) => r.state === 'work');
  if (waiting > 0) {
    return isRu
      ? `${waiting === 1 ? 'Одно дело ждёт' : `${waiting} ${waiting % 10 >= 2 && waiting % 10 <= 4 && (waiting % 100 < 10 || waiting % 100 >= 20) ? 'дела ждут' : 'дел ждут'}`} твоего ответа.`
      : `${waiting === 1 ? 'One thing waits' : `${waiting} things wait`} for your answer.`;
  }
  if (working.length > 0) {
    const w = working[0];
    return isRu
      ? `${w.name} ${w.line ? `работает: ${w.line}` : 'работает'}${working.length > 1 ? ` и ещё ${working.length - 1}` : ''}.`
      : `${w.name} ${w.line ? `is working: ${w.line}` : 'is working'}${working.length > 1 ? ` and ${working.length - 1} more` : ''}.`;
  }
  return isRu ? 'Все отдыхают. Скажи, что сделать.' : 'Everyone is resting. Tell me what to do.';
}

/**
 * The home of the hive (owner 12-14): Webbee in the centre - a greeting and what is going on now - and right under
 * it what waits for the person's yes. The person's field to talk to her stays where it always is, at the bottom.
 */
export const HiveHome: React.FC<{
  isRu: boolean;
  userName: string;
  residents: Resident[];
  gates: ConfirmationGate[];
  busyGateId?: string | null;
  onDecide?: (
    confirmationId: string,
    decision: GateDecision,
    options?: DecisionRequestOptions
  ) => Promise<{ ok: boolean; panelOnly?: boolean; alreadyResolved?: boolean; error?: string }>;
  /** inside a project: the project's own start - its name, who works in it, only its agents' questions */
  project?: { name: string; agents: number; people: number } | null;
}> = ({ isRu, userName, residents, gates, busyGateId, onDecide, project }) => {
  const waiting = residents.filter((r) => r.state === 'wait');
  const webbeeWorks = residents.some((r) => r.kind === 'webbee' && r.state === 'work');
  const count = gates.length + waiting.length;
  return (
    <div data-testid="hive-home" className="mx-auto w-full max-w-2xl px-3 sm:px-4 py-6 sm:py-10 flex flex-col gap-5">
      <div className="flex flex-col items-center text-center gap-2.5">
        <div
          className="rounded-full p-1"
          style={{ boxShadow: `0 0 0 2px ${webbeeWorks ? 'var(--imp-status-work-ink)' : 'var(--imp-color-border-subtle)'}` }}
        >
          <WebbeeAvatar size="lg" pulsing={webbeeWorks} />
        </div>
        <div className="text-[21px] font-semibold text-body">
          {project ? (isRu ? `С чего начнём в «${project.name}»?` : `Where do we start in “${project.name}”?`) : greeting(isRu, userName)}
        </div>
        <div className="text-[13px] text-muted">
          {project
            ? isRu
              ? `Этот чат видят все в проекте: ${project.people} чел. и ${project.agents} агент.`
              : `Everyone in the project sees this chat: ${project.people} people and ${project.agents} agents.`
            : hiveStatusLine(residents, gates.length, isRu)}
        </div>
      </div>

      {count > 0 && (
        <div data-testid="hive-waiting" className="flex flex-col gap-2">
          <div className="text-2xs text-subtle px-0.5">
            {isRu ? 'Ждут тебя' : 'Waiting for you'} · {count}
          </div>
          {gates.map((g) => (
            <DecisionCard key={g.confirmation_id} gate={g} isRu={isRu} busy={busyGateId === g.confirmation_id} onDecide={onDecide} size="large" />
          ))}
          {waiting.map((r) => (
            <div
              key={r.id}
              className="flex flex-wrap items-start gap-3 rounded-xl border border-[var(--imp-status-wait-border)] bg-[var(--imp-status-wait-bg)] px-3 py-2.5"
            >
              <HiveCell resident={r} size={30} />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5 min-w-0">
                  {r.onOpen ? (
                    <button
                      type="button"
                      onClick={r.onOpen}
                      className="text-[13px] font-semibold text-body truncate hover:text-primary hover:underline text-left"
                      title={`${r.fullName || r.name} - ${isRu ? 'открыть этого агента' : 'open this agent'}`}
                    >
                      {r.name}
                    </button>
                  ) : (
                    <span className="text-[13px] font-semibold text-body truncate" title={r.fullName || r.name}>{r.name}</span>
                  )}
                  {r.sessionId && <IdChip id={r.sessionId} isRu={isRu} className="shrink-0" />}
                </div>
                <div className="text-xs text-muted line-clamp-3">{r.line || stateWord(r.state, isRu)}</div>
                {/* answered right here, the same box as the top bar's (owner 12-14: no trip to another room) */}
                {r.sessionId && (
                  <div className="mt-2">
                    <AgentReplyBox sessionId={r.sessionId} isRu={isRu} />
                  </div>
                )}
              </div>
              {!r.sessionId && r.onOpen && (
                <button
                  type="button"
                  onClick={r.onOpen}
                  className="shrink-0 rounded-lg bg-primary px-3 py-1 text-xs font-semibold text-[var(--imp-color-text-on-primary)] hover:opacity-90"
                >
                  {isRu ? 'Ответить' : 'Answer'}
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
