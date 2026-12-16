import React from 'react';
import { WebbeeAvatar } from './WebbeeAvatar';
import { DecisionCard } from './DecisionCard';
import { AgentReplyBox } from './AgentReplyBox';
import { IdChip } from './IdChip';
import { HiveCell, stateWord, type Resident } from './HiveResidents';
import type { ConfirmationGate, DecisionRequestOptions, GateDecision } from '../features/verification/types';
import { tx, txCount } from '../lib/i18n';

function greeting(name: string, now = new Date()): string {
  const h = now.getHours();
  const part = tx(
    h < 5 ? 'hiveHome.good_night' : h < 12 ? 'hiveHome.good_morning' : h < 18 ? 'hiveHome.good_afternoon' : 'hiveHome.good_evening'
  );
  return name ? `${part}, ${name}` : part;
}

/** One line of what is going on now, said plainly (who waits first, then who works) */
export function hiveStatusLine(residents: Resident[], gates: number): string {
  const waiting = residents.filter((r) => r.state === 'wait').length + gates;
  const working = residents.filter((r) => r.state === 'work');
  if (waiting > 0) {
    return waiting === 1 ? tx('hiveHome.one_thing_waits_for_your_answer') : txCount('hiveHome.things_wait_for_your_answer', waiting);
  }
  if (working.length > 0) {
    const w = working[0];
    const more = working.length > 1 ? tx('hiveHome.and_n_more', { n: working.length - 1 }) : '';
    return w.line
      ? tx('hiveHome.name_is_working_on', { name: w.name, line: w.line, more })
      : tx('hiveHome.name_is_working', { name: w.name, more });
  }
  return tx('hiveHome.everyone_is_resting_tell_me');
}

/**
 * The home of the hive (owner 12-14): Webbee in the centre - a greeting and what is going on now - and right under
 * it what waits for the person's yes. The person's field to talk to her stays where it always is, at the bottom.
 */
export const HiveHome: React.FC<{
  userName: string;
  /** this device can release a person-only decision itself */
  canReleaseHere?: boolean;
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
}> = ({ userName, residents, gates, busyGateId, onDecide, project, canReleaseHere = false }) => {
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
          {project ? (tx('hiveHome.where_do_we_start_in', { name: project.name })) : greeting(userName)}
        </div>
        <div className="text-[13px] text-muted">
          {project
            ? tx('hiveHome.everyone_in_the_project_sees', { people: project.people, agents: project.agents })
            : hiveStatusLine(residents, gates.length)}
        </div>
      </div>

      {count > 0 && (
        <div data-testid="hive-waiting" className="flex flex-col gap-2">
          <div className="text-2xs text-subtle px-0.5">
            {tx('hiveHome.waiting_for_you')} · {count}
          </div>
          {gates.map((g) => (
            <DecisionCard key={g.confirmation_id} gate={g} busy={busyGateId === g.confirmation_id} onDecide={onDecide} size="large" canReleaseHere={canReleaseHere} />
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
                      title={`${r.fullName || r.name} - ${tx('hiveHome.open_this_agent')}`}
                    >
                      {r.name}
                    </button>
                  ) : (
                    <span className="text-[13px] font-semibold text-body truncate" title={r.fullName || r.name}>{r.name}</span>
                  )}
                  {r.sessionId && <IdChip id={r.sessionId} className="shrink-0" />}
                </div>
                <div className="text-xs text-muted line-clamp-3">{r.line || stateWord(r.state)}</div>
                {/* answered right here, the same box as the top bar's (owner 12-14: no trip to another room) */}
                {r.sessionId && (
                  <div className="mt-2">
                    <AgentReplyBox sessionId={r.sessionId} />
                  </div>
                )}
              </div>
              {!r.sessionId && r.onOpen && (
                <button
                  type="button"
                  onClick={r.onOpen}
                  data-size="xs" className="button-base button-primary border shrink-0"
                >
                  {tx('hiveHome.answer')}
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
