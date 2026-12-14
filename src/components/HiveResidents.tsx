import React from 'react';
import { Bot, Plus } from 'lucide-react';
import { WebbeeAvatar } from './WebbeeAvatar';

/** What a resident is doing - the kit's four canonical states (work / wait / fail / idle) */
export type ResidentState = 'work' | 'wait' | 'fail' | 'idle';

export interface Resident {
  id: string;
  name: string;
  kind: 'webbee' | 'agent' | 'person';
  state: ResidentState;
  /** what it does now, or what it waits for - the hover line */
  line?: string;
  onOpen?: () => void;
  /** a cloud agent's session: it can be answered right on its card (/v1/agent/sessions/{id}/inject) */
  sessionId?: string;
  /** the full name, when the shown one is shortened */
  fullName?: string;
  /** its conversation is the one open now */
  active?: boolean;
  /** where it lives: this computer, the cloud, or an outside agent through MCP */
  where?: 'local' | 'cloud' | 'mcp';
  /** when it last moved (seconds or ms) */
  movedAt?: number;
}

const RING: Record<ResidentState, string> = {
  work: 'var(--imp-status-work-ink)',
  wait: 'var(--imp-status-wait-ink)',
  fail: 'var(--imp-status-fail-ink)',
  idle: 'var(--imp-color-border-subtle)',
};

export function stateWord(state: ResidentState, isRu: boolean): string {
  return state === 'work'
    ? isRu ? 'работает' : 'working'
    : state === 'wait'
      ? isRu ? 'ждёт тебя' : 'waiting for you'
      : state === 'fail'
        ? isRu ? 'ошибка' : 'failed'
        : isRu ? 'отдыхает' : 'resting';
}

const HEX = 'polygon(50% 0, 100% 25%, 100% 75%, 50% 100%, 0 75%, 0 25%)';

/** a person's face in a cell: initials on a colour of their own */
function initialsOf(name: string): string {
  const base = name.includes('@') ? name.split('@')[0] : name;
  const parts = base.split(/[\s._-]+/).filter(Boolean);
  return ((parts[0]?.[0] || '') + (parts[1]?.[0] || '')).toUpperCase() || '?';
}
function hueOf(name: string): string {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) % 360;
  return `hsl(${h} 45% 38%)`;
}

/** A resident as a hive cell: the ring is its state, the face is who it is */
export const HiveCell: React.FC<{ resident: Resident; size?: number }> = ({ resident, size = 40 }) => (
  <div style={{ width: size, height: size * 1.12, clipPath: HEX, background: RING[resident.state], padding: 2 }}>
    <div
      style={resident.kind === 'person' ? { clipPath: HEX, background: hueOf(resident.name) } : { clipPath: HEX }}
      className={`h-full w-full flex items-center justify-center bg-[var(--imp-color-surface-2)] ${resident.state === 'work' ? 'animate-pulse' : ''}`}
    >
      {resident.kind === 'webbee' ? (
        <WebbeeAvatar size="sm" />
      ) : resident.kind === 'agent' ? (
        <Bot className="h-4 w-4 text-body" />
      ) : (
        <span className="font-semibold text-white" style={{ fontSize: Math.max(9, size * 0.3) }}>
          {initialsOf(resident.name)}
        </span>
      )}
    </div>
  </div>
);

/**
 * "Who is with you now" (owner 12-14, the hive: people, Webbee and agents live together) - every resident as a
 * cell, its colour says what it does; a click opens it. The first thing in the sidebar.
 */
export const HiveResidents: React.FC<{
  residents: Resident[];
  isRu: boolean;
  onInvite?: () => void;
  max?: number;
}> = ({ residents, isRu, onInvite, max = 8 }) => {
  const shown = residents.slice(0, max);
  const more = residents.length - shown.length;
  return (
    <div data-testid="hive-residents" className="px-1">
      <div className="flex items-center mb-1.5">
        <span className="text-2xs text-subtle">{isRu ? 'Кто с тобой сейчас' : 'Who is with you now'}</span>
        {onInvite && (
          <button
            type="button"
            onClick={onInvite}
            className="ml-auto inline-flex items-center gap-0.5 text-2xs text-primary hover:underline"
            title={isRu ? 'Новый агент' : 'New agent'}
          >
            <Plus className="h-3 w-3" />
            {isRu ? 'агент' : 'agent'}
          </button>
        )}
      </div>
      <div className="flex flex-wrap gap-1.5">
        {shown.map((r) => (
          <button
            key={r.id}
            type="button"
            onClick={r.onOpen}
            disabled={!r.onOpen}
            aria-current={r.active ? 'true' : undefined}
            title={`${r.name} - ${stateWord(r.state, isRu)}${r.line ? `: ${r.line}` : ''}`}
            // the one whose conversation is open now stands out, like the chosen chat in the list (owner 12-14)
            className={`w-[54px] flex flex-col items-center gap-1 rounded-lg py-1 transition-colors disabled:cursor-default ${
              r.active ? 'bg-[var(--imp-color-primary)]/15 ring-1 ring-[var(--imp-color-primary)]/45' : 'hover:bg-card/60'
            }`}
          >
            <HiveCell resident={r} />
            <span className={`max-w-[52px] truncate text-[11px] ${r.active ? 'text-body font-semibold' : 'text-muted'}`}>{r.name}</span>
          </button>
        ))}
        {more > 0 && (
          <div className="w-[54px] flex flex-col items-center justify-center text-2xs text-subtle">+{more}</div>
        )}
      </div>
    </div>
  );
};


export { cleanAgentName } from '../lib/agentDirectory';
