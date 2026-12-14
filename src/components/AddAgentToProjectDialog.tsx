import React, { useEffect, useMemo, useState } from 'react';
import { Check, Eye, Loader2, SlidersHorizontal, Wrench, X } from 'lucide-react';
import { HiveCell, type Resident } from './HiveResidents';
import { agentDisplayName, agentStateWord, agentWhatLine, agentWhere, isPersonChat } from '../lib/agentDirectory';
import { IdChip } from './IdChip';
import { createCloudShare } from '../features/coworking/centralShareStore';
import type { CloudShareRecord, ShareRight } from '../types';
import type { CloudSharesSyncMode } from '../features/coworking/centralShareStore';
import { agentCloudId, loadPersistedAgentSessions } from '../features/conversations/agentSessionsStore';
import { useLiveCenterOptional } from '../features/verification/LiveCenter';

/** Every agent of the person, one list for every screen: this computer's agents and the cloud's (MCP ones apart).
 * Who counts as an agent and how it is named comes from the one directory (lib/agentDirectory). */
export function useAllAgents(isRu: boolean): AgentChoice[] {
  const live = useLiveCenterOptional();
  return useMemo(() => {
    const out: AgentChoice[] = [];
    const seen = new Set<string>();
    for (const a of loadPersistedAgentSessions()) {
      const id = agentCloudId(a) || a.id;
      seen.add(id);
      const st = a.pendingConfirm ? 'wait' : a.running ? 'work' : 'idle';
      out.push({
        id,
        name: a.title || (isRu ? 'Агент' : 'Agent'),
        where: 'local',
        state: st,
        line: [a.project?.path ? `${isRu ? 'папка' : 'folder'} ${a.project.path.replace(/^\/Users\/[^/]+/, '~')}` : '', isRu ? 'на этом компьютере' : 'on this computer'].filter(Boolean).join(' · '),
        stateWord: agentStateWord(st, undefined, isRu),
      });
    }
    const cloud: AgentChoice[] = [];
    for (const g of live?.agents ?? []) {
      if (seen.has(g.id) || isPersonChat(g)) continue;
      seen.add(g.id);
      const st = g.state === 'work' || g.state === 'wait' || g.state === 'fail' ? g.state : 'idle';
      cloud.push({
        id: g.id,
        name: agentDisplayName(g, isRu),
        where: agentWhere(g),
        state: st,
        line: agentWhatLine(g, isRu),
        stateWord: agentStateWord(st, g.moved_at || g.updatedAt, isRu),
        movedAt: g.moved_at || g.updatedAt || 0,
      });
    }
    // the ones at work and the freshest first
    const rank: Record<string, number> = { wait: 0, work: 1, fail: 2, idle: 3 };
    cloud.sort((x, y) => rank[x.state] - rank[y.state] || (y.movedAt || 0) - (x.movedAt || 0));
    return [...out, ...cloud];
  }, [live?.agents, isRu]);
}

export interface AgentChoice {
  id: string;
  name: string;
  where: 'local' | 'cloud' | 'mcp';
  state: Resident['state'];
  /** what it does and where - one line under the name */
  line?: string;
  /** its state in a word: working / waits for you / seen 3 h */
  stateWord?: string;
  movedAt?: number;
}

/**
 * "Add an agent to this project" (owner 12-14: a popup that is logical and obvious): pick one of YOUR agents - every
 * one of them, grouped by where it lives - choose what it may do (sees / works) and add. The grant is written by the
 * one share door (createCloudShare -> POST /v1/shares), the same as the Share window; exact rights and an expiry are
 * that window's job, one link away - no second logic.
 */
export const AddAgentToProjectDialog: React.FC<{
  open: boolean;
  project: { id: string; name: string } | null;
  alreadyIn: Set<string>;
  isRu: boolean;
  onClose: () => void;
  onAdded: (share: CloudShareRecord, mode: CloudSharesSyncMode) => void;
  onAdvanced: () => void;
}> = ({ open, project, alreadyIn, isRu, onClose, onAdded, onAdvanced }) => {
  const agents = useAllAgents(isRu);
  const [picked, setPicked] = useState<string | null>(null);
  const [showOld, setShowOld] = useState(false);
  const [right, setRight] = useState<ShareRight>('work');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setPicked(null);
      setRight('work');
      setError(null);
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open || !project) return null;

  const groups: Array<{ where: AgentChoice['where']; label: string }> = [
    { where: 'local', label: isRu ? 'На этом компьютере' : 'On this computer' },
    { where: 'cloud', label: isRu ? 'В облаке' : 'In the cloud' },
    { where: 'mcp', label: isRu ? 'Внешние (MCP)' : 'Outside agents (MCP)' },
  ];

  // an idle cloud or MCP session not seen for a day is history, not a teammate to pick (owner 12-14: "Тут?",
  // "CONFIRM ...", "дальше" in the list) - it waits behind "show older"
  const DAY_MS = 24 * 3600 * 1000;
  const isOld = (a: AgentChoice) => {
    if (a.where === 'local' || a.state !== 'idle') return false;
    const ms = (a.movedAt || 0) > 1e12 ? a.movedAt || 0 : (a.movedAt || 0) * 1000;
    return !ms || Date.now() - ms > DAY_MS;
  };
  const oldCount = agents.filter(isOld).length;
  const shown = agents.filter((a) => showOld || !isOld(a));
  const pickedAgent = agents.find((a) => a.id === picked) || null;

  const add = async () => {
    const agent = agents.find((a) => a.id === picked);
    if (!agent || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await createCloudShare({
        resource_type: 'project',
        resource_id: project.id,
        resource_label: project.name,
        grantee_kind: 'agent',
        grantee_id: agent.id,
        grantee_label: agent.name,
        right,
      });
      if (res.mode === 'error') {
        setError(res.error || (isRu ? 'Облако не приняло доступ' : 'The cloud did not take the access'));
        return;
      }
      onAdded(res.share, res.mode);
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/60 p-4" onMouseDown={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        data-testid="add-agent-to-project"
        onMouseDown={(e) => e.stopPropagation()}
        className="w-full max-w-md rounded-2xl border border-hair bg-panel shadow-2xl flex flex-col max-h-[80vh]"
      >
        <div className="px-5 pt-4 pb-3 flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <div className="text-[15px] font-semibold text-body">
              {isRu ? `Добавить агента в «${project.name}»` : `Add an agent to “${project.name}”`}
            </div>
            <div className="mt-0.5 text-xs text-muted">
              {isRu
                ? 'Агент увидит чаты и файлы проекта и будет работать в нём вместе с людьми.'
                : "The agent sees the project's chats and files and works in it together with people."}
            </div>
          </div>
          <button type="button" onClick={onClose} aria-label={isRu ? 'Закрыть' : 'Close'} className="p-1 text-muted hover:text-body">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="px-5 pb-1 text-xs font-semibold text-body">{isRu ? '1. Какого агента добавить' : '1. Which agent to add'}</div>
        <div className="px-3 pb-2 overflow-y-auto flex flex-col gap-0.5">
          {agents.length === 0 && (
            <div className="px-2 py-4 text-center text-xs text-muted">
              {isRu ? 'У тебя пока нет агентов. Создай агента кнопкой «Агент».' : 'You have no agents yet. Make one with the "Agent" button.'}
            </div>
          )}
          {groups.map((g) => {
            const rows = shown.filter((a) => a.where === g.where);
            if (!rows.length) return null;
            return (
              <React.Fragment key={g.where}>
                <div className="mt-2 mb-0.5 px-2 text-2xs text-subtle">{g.label}</div>
                {rows.map((a) => {
                  const inAlready = alreadyIn.has(a.id);
                  const on = picked === a.id;
                  return (
                    <button
                      key={a.id}
                      type="button"
                      disabled={inAlready}
                      onClick={() => setPicked(a.id)}
                      title={a.id}
                      className={`w-full flex items-center gap-2.5 rounded-xl border px-2.5 py-1.5 text-left transition-colors disabled:opacity-50 ${
                        on ? 'border-[var(--imp-color-primary)]/50 bg-[var(--imp-color-primary)]/12' : 'border-transparent hover:bg-card/70'
                      }`}
                    >
                      <HiveCell resident={{ id: a.id, name: a.name, kind: 'agent', state: a.state }} size={22} />
                      {/* who it is: its name, what it does and where; its state on the right */}
                      <span className="flex-1 min-w-0">
                        <span className="block truncate text-xs font-medium text-body">{a.name}</span>
                        {a.line && <span className="block truncate text-2xs text-muted">{a.line}</span>}
                      </span>
                      <span className="shrink-0 flex flex-col items-end gap-0.5">
                        {inAlready ? (
                          <span className="text-2xs text-subtle">{isRu ? 'уже в проекте' : 'already in'}</span>
                        ) : on ? (
                          <Check className="h-3.5 w-3.5 text-primary" />
                        ) : (
                          <span className={`text-2xs ${a.state === 'work' ? 'text-[var(--imp-status-work-ink)]' : a.state === 'wait' ? 'text-[var(--imp-status-wait-ink)]' : 'text-subtle'}`}>{a.stateWord}</span>
                        )}
                        {on && <IdChip id={a.id} isRu={isRu} />}
                      </span>
                    </button>
                  );
                })}
              </React.Fragment>
            );
          })}
          {oldCount > 0 && (
            <button type="button" onClick={() => setShowOld((v) => !v)} className="mt-1 px-2 py-1 text-left text-2xs text-muted hover:text-body">
              {showOld
                ? isRu ? 'Скрыть давние сессии' : 'Hide older sessions'
                : isRu ? `Показать давние сессии (${oldCount}) - не появлялись больше суток` : `Show older sessions (${oldCount}) - not seen for over a day`}
            </button>
          )}
        </div>

        <div className="px-5 pt-3 pb-4 border-t border-hair flex flex-col gap-2.5">
          <div className="text-xs font-semibold text-body">
            {pickedAgent
              ? isRu ? `2. Что «${pickedAgent.name}» сможет в проекте` : `2. What “${pickedAgent.name}” may do in the project`
              : isRu ? '2. Что агент сможет в проекте' : '2. What the agent may do in the project'}
          </div>
          {/* two plain choices, as radio rows: an icon, what it means in full words */}
          <div role="radiogroup" className="flex flex-col gap-1.5">
            {(
              [
                ['view', Eye, isRu ? 'Только смотреть' : 'Only look', isRu ? 'Читает чаты и файлы проекта, ничего не меняет.' : "Reads the project's chats and files, changes nothing."],
                ['work', Wrench, isRu ? 'Работать вместе со всеми' : 'Work together with everyone', isRu ? 'Пишет в чатах проекта, создаёт и меняет файлы.' : "Writes in the project's chats, makes and changes files."],
              ] as const
            ).map(([key, Icon, label, hint]) => (
              <button
                key={key}
                type="button"
                role="radio"
                aria-checked={right === key}
                onClick={() => setRight(key)}
                className={`flex items-center gap-2.5 rounded-xl border px-3 py-2 text-left transition-colors ${
                  right === key ? 'border-[var(--imp-color-primary)]/60 bg-[var(--imp-color-primary)]/10' : 'border-hair hover:border-[var(--imp-color-primary)]/40'
                }`}
              >
                <span className={`h-3.5 w-3.5 shrink-0 rounded-full border-2 ${right === key ? 'border-[var(--imp-color-primary)] bg-[var(--imp-color-primary)] shadow-[inset_0_0_0_2px_var(--imp-color-panel,#111)]' : 'border-hair'}`} />
                <Icon className="h-3.5 w-3.5 shrink-0 text-primary" />
                <span className="min-w-0">
                  <span className="block text-xs font-semibold text-body">{label}</span>
                  <span className="block text-2xs text-muted">{hint}</span>
                </span>
              </button>
            ))}
          </div>
          {error && <div className="text-xs text-[var(--imp-color-danger)]">{error}</div>}
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onAdvanced}
              title={isRu ? 'Права «принимает решения» и «управляет проектом», срок доступа' : 'The "decides" and "manages" rights, and an expiry'}
              className="inline-flex items-center gap-1 text-2xs text-muted hover:text-body"
            >
              <SlidersHorizontal className="h-3 w-3" />
              {isRu ? 'Другие права и срок доступа' : 'Other rights and expiry'}
            </button>
            <span className="flex-1" />
            <button
              type="button"
              data-testid="add-agent-confirm"
              disabled={!picked || busy}
              onClick={() => void add()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-4 py-1.5 text-xs font-semibold text-[var(--imp-color-text-on-primary)] hover:opacity-90 disabled:opacity-50"
            >
              {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {pickedAgent ? (isRu ? 'Добавить в проект' : 'Add to the project') : isRu ? 'Выбери агента' : 'Pick an agent'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
