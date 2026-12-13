import React, { useMemo, useState } from 'react';
import { Bot, ChevronDown, ChevronRight, Cloud, Laptop, MoveDownRight, Square, Terminal, Trash2, Wrench } from 'lucide-react';
import { DangerButton } from './DangerButton';
import { KeyCaps } from './KeyCaps';
import { api } from '../lib/api';
import { cancelJob, forgetJob, jobLog, sendToBackground, sinceText, stopHeld, type LocalWork } from '../lib/localJobs';
import type { OrchestraAgentSession } from '../features/verification/types';

/**
 * The Tasks tab (owner 12-12: "a person looking there never gets confused and sees everything"): ONE list of all
 * work - agent commands and tools on this computer, background jobs (this app's and the terminal's), cloud tasks.
 * Each row says WHAT it is, WHOSE it is (the agent session, its project) and WHERE it runs; filters by state, place
 * and session; almost every row can be stopped (running) or taken off the list (ended). Status colours are fixed on
 * every theme: amber running, green done, red failed, grey stopped.
 */

export interface CloudTask {
  id: string;
  title: string;
  status: string;
  kind?: string;
  started_at?: string | number;
  detail?: string;
  session_id?: string;
  session_title?: string;
  project?: string;
}

type Phase = 'running' | 'done' | 'failed' | 'stopped';
type Where = 'here' | 'cloud';

interface Row {
  key: string;
  where: Where;
  kind: 'command' | 'tool' | 'job' | 'cloud';
  title: string;
  command?: string;
  phase: Phase;
  stateText: string;
  started?: number;
  sessionKey: string;
  jobName?: string;
  reqId?: string;
  sessionId?: string;
  cloudId?: string;
  ownerLabel?: string;
}

const DOT: Record<Phase, string> = {
  running: 'bg-amber-500 animate-pulse',
  done: 'bg-emerald-500',
  failed: 'bg-red-500',
  stopped: 'bg-zinc-400',
};

/** sj.session_part: how a job folder carries a session id */
function sessionPart(id: string): string {
  let p = String(id).replace(/[^A-Za-z0-9_.-]/g, '_');
  if (!p || p.endsWith('.') || p.endsWith('-')) p += '_';
  return p;
}

function shortId(id: string): string {
  return id.length > 8 ? `…${id.slice(-6)}` : id;
}

function jobPhase(state: string): Phase {
  if (state === 'running') return 'running';
  if (state === 'done') return 'done';
  if (state === 'failed' || state === 'lost') return 'failed';
  return 'stopped';
}

function cloudPhase(status: string): Phase {
  const s = status.toLowerCase();
  if (['running', 'active', 'working', 'pending', 'queued'].includes(s)) return 'running';
  if (['done', 'completed', 'success', 'succeeded'].includes(s)) return 'done';
  if (['failed', 'error'].includes(s)) return 'failed';
  return 'stopped';
}

/** what kind of cloud work it is, in plain words */
function originText(kind: string | undefined, isRu: boolean): string {
  const k = (kind || '').toLowerCase();
  const ru: Record<string, string> = { marathon: 'марафон', cron: 'по расписанию', automation: 'автоматизация', job: 'фоновая задача', tool: 'инструмент', ssh: 'команда на сервере' };
  const en: Record<string, string> = { marathon: 'marathon', cron: 'scheduled', automation: 'automation', job: 'background job', tool: 'tool', ssh: 'command on a server' };
  return (isRu ? ru : en)[k] || kind || '';
}

function epochSecs(v: string | number | undefined): number | undefined {
  if (v == null) return undefined;
  if (typeof v === 'number') return v > 1e12 ? v / 1000 : v;
  const t = Date.parse(v);
  return Number.isFinite(t) ? t / 1000 : undefined;
}

export function localRunningCount(work: LocalWork): number {
  return work.held.length + work.tools.filter((t) => t.tool !== 'bash').length + work.jobs.filter((j) => j.state === 'running').length;
}

export const LocalTasksPanel: React.FC<{
  work: LocalWork;
  cloud: CloudTask[];
  agents: OrchestraAgentSession[];
  isRu: boolean;
  onOpenAgent?: (agent: OrchestraAgentSession) => void;
}> = ({ work, cloud, agents, isRu, onOpenAgent }) => {
  const [phaseFilter, setPhaseFilter] = useState<'all' | 'running' | 'ended'>('all');
  const [whereFilter, setWhereFilter] = useState<'all' | Where>('all');
  const [sessionFilter, setSessionFilter] = useState<string>('all');
  const [openLog, setOpenLog] = useState<string | null>(null);
  const [logText, setLogText] = useState('');
  const [notes, setNotes] = useState<string[]>([]);
  const [cloudCancelMissing, setCloudCancelMissing] = useState(false);
  const [showOld, setShowOld] = useState(false);
  const isMac = typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform || navigator.userAgent);

  // whose is it: the agent session by its id or by the reduced id a job folder carries
  const sessionInfo = useMemo(() => {
    const byKey = new Map<string, { label: string; agent?: OrchestraAgentSession }>();
    for (const a of agents) {
      const name = a.name || a.title || (isRu ? 'Агент' : 'Agent');
      const label = a.project ? `${name} · ${a.project}` : name;
      byKey.set(a.id, { label, agent: a });
      byKey.set(sessionPart(a.id), { label, agent: a });
    }
    return byKey;
  }, [agents, isRu]);

  const labelOf = (key: string, fallbackTerminal: boolean, given?: string) => {
    const known = sessionInfo.get(key);
    if (known) return known.label;
    if (given) return given;
    if (!key) return isRu ? 'Без сессии' : 'No session';
    return `${fallbackTerminal ? (isRu ? 'Терминал' : 'Terminal') : isRu ? 'Сессия' : 'Session'} ${shortId(key)}`;
  };

  const rows: Row[] = useMemo(() => {
    const out: Row[] = [];
    for (const h of work.held) {
      out.push({
        key: `held:${h.req_id}`,
        where: 'here',
        kind: 'command',
        title: h.title,
        command: h.command,
        phase: 'running',
        stateText: isRu ? 'агент ждёт эту команду' : 'the agent waits for it',
        started: h.started,
        sessionKey: h.session_id,
        reqId: h.req_id,
        sessionId: h.session_id,
      });
    }
    for (const t of work.tools.filter((x) => x.tool !== 'bash')) {
      out.push({
        key: `tool:${t.req_id}`,
        where: 'here',
        kind: 'tool',
        title: t.what ? `${t.tool}: ${t.what}` : t.tool,
        phase: 'running',
        stateText: isRu ? 'инструмент агента' : 'agent tool',
        started: t.started,
        sessionKey: t.session_id,
      });
    }
    for (const j of work.jobs) {
      const phase = jobPhase(j.state);
      const st =
        phase === 'running'
          ? isRu ? 'в фоне' : 'in the background'
          : phase === 'done'
            ? isRu ? 'готово' : 'done'
            : phase === 'failed'
              ? (isRu ? 'ошибка' : 'failed') + (j.exit_code != null ? (isRu ? ` (код ${j.exit_code})` : ` (exit ${j.exit_code})`) : '')
              : isRu ? 'остановлено' : 'stopped';
      out.push({
        key: `job:${j.name}`,
        where: 'here',
        kind: 'job',
        title: j.title || j.command,
        command: j.command,
        phase,
        stateText: `${j.id} · ${st}`,
        started: j.started,
        sessionKey: j.session_id || j.session_part,
        jobName: j.name,
        ownerLabel: j.session_id ? undefined : 'terminal',
      });
    }
    // an agent that works right now is work too: one row per working agent, with its current task
    for (const a of agents.filter((x) => x.state === 'work')) {
      out.push({
        key: `agent:${a.id}`,
        where: 'cloud',
        kind: 'cloud',
        title: a.task || a.title || a.name || a.id,
        phase: 'running',
        stateText: isRu ? 'агент работает' : 'agent at work',
        started: a.moved_at ?? a.updatedAt,
        sessionKey: a.id,
      });
    }
    for (const c of cloud) {
      out.push({
        key: `cloud:${c.id}`,
        where: 'cloud',
        kind: 'cloud',
        title: c.title,
        phase: cloudPhase(c.status),
        stateText: [originText(c.kind, isRu), c.detail].filter(Boolean).join(' · ') || c.status,
        started: epochSecs(c.started_at),
        sessionKey: c.session_id || `cloud:${c.kind || 'task'}`,
        cloudId: c.id,
        // whose: the session's name when the gateway gives it, else what kind of cloud work it is
        ownerLabel:
          [c.session_title, c.project].filter(Boolean).join(' · ') ||
          (isRu ? `Облако · ${originText(c.kind, isRu) || 'задача'}` : `Cloud · ${originText(c.kind, isRu) || 'task'}`),
      });
    }
    // running first, then the newest
    return out.sort((a, b) => (a.phase === 'running' ? 0 : 1) - (b.phase === 'running' ? 0 : 1) || (b.started ?? 0) - (a.started ?? 0));
  }, [work, cloud, agents, isRu]);

  const sessions = useMemo(() => {
    const m = new Map<string, { label: string; n: number }>();
    for (const r of rows) {
      const label = labelOf(r.sessionKey, r.ownerLabel === 'terminal', r.ownerLabel !== 'terminal' ? r.ownerLabel : undefined);
      const cur = m.get(r.sessionKey);
      m.set(r.sessionKey, { label, n: (cur?.n ?? 0) + 1 });
    }
    return Array.from(m.entries());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, sessionInfo]);

  // what ended more than a day ago is kept on the machine (14 days) but not shown until asked: the list shows what
  // matters now (owner 12-13: 276 old terminal jobs buried the one that runs)
  const dayAgo = Date.now() / 1000 - 24 * 3600;
  const isOld = (r: Row) => r.phase !== 'running' && (r.started ?? 0) < dayAgo;
  const inScope = rows.filter(
    (r) => (whereFilter === 'all' || r.where === whereFilter) && (sessionFilter === 'all' || r.sessionKey === sessionFilter)
  );
  const oldN = inScope.filter(isOld).length;
  const shown = showOld ? inScope : inScope.filter((r) => !isOld(r));
  const visible = shown.filter(
    (r) => phaseFilter === 'all' || (phaseFilter === 'running' ? r.phase === 'running' : r.phase !== 'running')
  );
  const runningN = shown.filter((r) => r.phase === 'running').length;
  const endedLocal = shown.filter((r) => r.kind === 'job' && r.phase !== 'running');

  const toggleLog = async (name: string) => {
    if (openLog === name) {
      setOpenLog(null);
      return;
    }
    setOpenLog(name);
    setLogText(isRu ? 'Загружаю…' : 'Loading…');
    try {
      const text = await jobLog(name);
      setLogText(text.trim() ? text : isRu ? '(пока пусто)' : '(nothing yet)');
    } catch {
      setLogText(isRu ? 'Не удалось прочитать вывод.' : 'Could not read the output.');
    }
  };

  const stopCloud = async (id: string) => {
    try {
      await api.gateway(`/v1/tasks/${encodeURIComponent(id)}/cancel`, { method: 'POST', silent: true });
      setNotes([isRu ? 'Остановка отправлена.' : 'Stop sent.']);
    } catch (err) {
      const status = (err as { status?: number })?.status;
      if (status === 404 || status === 405) setCloudCancelMissing(true);
      setNotes([isRu ? 'Облако не приняло остановку этой задачи.' : 'The cloud did not take the stop for this task.']);
    }
  };

  const seg = (active: boolean) =>
    `px-2 py-0.5 rounded-md text-[10px] font-medium transition-colors ${
      active ? 'bg-[var(--imp-color-surface-card)] text-[var(--imp-color-text)] shadow-xs' : 'text-[var(--imp-color-text-muted)] hover:text-[var(--imp-color-text)]'
    }`;

  return (
    <div className="flex flex-col gap-2 min-w-0" data-testid="tasks-panel">
      {/* filters: what state, where, whose */}
      <div className="flex flex-wrap items-center gap-1.5">
        <div className="inline-flex rounded-lg bg-[var(--imp-color-surface-0)] border border-[var(--imp-color-border-subtle)] p-0.5">
          <button type="button" className={seg(phaseFilter === 'all')} onClick={() => setPhaseFilter('all')}>
            {isRu ? 'Все' : 'All'} {shown.length}
          </button>
          <button type="button" className={seg(phaseFilter === 'running')} onClick={() => setPhaseFilter('running')}>
            {isRu ? 'Идут' : 'Running'} {runningN}
          </button>
          <button type="button" className={seg(phaseFilter === 'ended')} onClick={() => setPhaseFilter('ended')}>
            {isRu ? 'Завершены' : 'Ended'} {shown.length - runningN}
          </button>
        </div>
        <div className="inline-flex rounded-lg bg-[var(--imp-color-surface-0)] border border-[var(--imp-color-border-subtle)] p-0.5">
          <button type="button" className={seg(whereFilter === 'all')} onClick={() => setWhereFilter('all')} title={isRu ? 'Везде' : 'Everywhere'}>
            {isRu ? 'Везде' : 'All places'}
          </button>
          <button type="button" className={seg(whereFilter === 'here')} onClick={() => setWhereFilter('here')} title={isRu ? 'Только на этом компьютере' : 'Only on this computer'}>
            <Laptop className="h-3 w-3 inline -mt-0.5" /> {isRu ? 'Здесь' : 'Here'}
          </button>
          <button type="button" className={seg(whereFilter === 'cloud')} onClick={() => setWhereFilter('cloud')} title={isRu ? 'Только в облаке Imperal' : 'Only in the Imperal cloud'}>
            <Cloud className="h-3 w-3 inline -mt-0.5" /> {isRu ? 'Облако' : 'Cloud'}
          </button>
        </div>
        {sessions.length > 1 && (
          <select
            value={sessionFilter}
            onChange={(e) => setSessionFilter(e.target.value)}
            title={isRu ? 'Показать задачи одной сессии' : 'Show the tasks of one session'}
            className="max-w-[180px] truncate rounded-lg border border-[var(--imp-color-border-subtle)] bg-[var(--imp-color-surface-0)] px-1.5 py-0.5 text-[10px] text-[var(--imp-color-text)]"
          >
            <option value="all">{isRu ? 'Все сессии' : 'All sessions'}</option>
            {sessions.map(([key, s]) => (
              <option key={key || 'none'} value={key}>
                {s.label} ({s.n})
              </option>
            ))}
          </select>
        )}
      </div>

      {visible.length === 0 ? (
        <div className="rounded-[var(--imp-radius-md)] border border-dashed border-[var(--imp-color-border-subtle)] px-3 py-5 text-center text-[11px] text-[var(--imp-color-text-muted)]">
          {rows.length === 0
            ? isRu
              ? 'Сейчас ничего не выполняется. Здесь появятся команды агентов, фоновые задачи и облачная работа.'
              : 'Nothing runs now. Agent commands, background jobs and cloud work show up here.'
            : isRu
              ? 'По этому фильтру ничего нет.'
              : 'Nothing matches this filter.'}
        </div>
      ) : (
        <div className="flex flex-col gap-1.5 max-h-[360px] overflow-y-auto overflow-x-hidden pr-0.5 min-w-0">
          {visible.map((r) => {
            const owner = labelOf(r.sessionKey, r.ownerLabel === 'terminal', r.ownerLabel !== 'terminal' ? r.ownerLabel : undefined);
            const agent = sessionInfo.get(r.sessionKey)?.agent;
            return (
              <div
                key={r.key}
                className={`w-full min-w-0 shrink-0 overflow-hidden rounded-[var(--imp-radius-md)] border px-3 py-2 flex flex-col gap-1 ${
                  r.kind === 'command' ? 'border-amber-500/30 bg-amber-500/5' : 'border-[var(--imp-color-border-subtle)] bg-[var(--imp-color-surface-0)]'
                }`}
              >
                {/* 1: what it is and how long */}
                <div className="flex items-center gap-2 min-w-0">
                  <span className={`h-2 w-2 rounded-full shrink-0 ${DOT[r.phase]}`} />
                  {r.kind === 'tool' ? (
                    <Wrench className="h-3 w-3 text-[var(--imp-color-text-muted)] shrink-0" />
                  ) : r.kind === 'cloud' ? (
                    <Cloud className="h-3 w-3 text-[var(--imp-color-text-muted)] shrink-0" />
                  ) : (
                    <Terminal className="h-3 w-3 text-[var(--imp-color-text-muted)] shrink-0" />
                  )}
                  <span
                    className={`min-w-0 flex-1 truncate text-[11px] text-[var(--imp-color-text)] ${r.kind === 'cloud' ? 'font-medium' : 'font-mono'}`}
                    title={r.command || r.title}
                  >
                    {r.title}
                  </span>
                  {r.started && r.phase === 'running' && (
                    <span className="text-[10px] text-[var(--imp-color-text-subtle)] shrink-0">{sinceText(r.started, isRu)}</span>
                  )}
                </div>
                {/* 2: whose, where, state */}
                <div className="flex items-center gap-1.5 text-[10px] text-[var(--imp-color-text-muted)] min-w-0">
                  <button
                    type="button"
                    disabled={!agent || !onOpenAgent}
                    onClick={() => agent && onOpenAgent?.(agent)}
                    title={agent ? (isRu ? `Открыть сессию: ${owner}` : `Open the session: ${owner}`) : owner}
                    className="inline-flex items-center gap-1 min-w-0 max-w-[55%] rounded px-1 -mx-1 font-medium text-[var(--imp-color-text)] enabled:hover:bg-[var(--imp-color-surface-2)]"
                  >
                    <Bot className="h-2.5 w-2.5 shrink-0" />
                    <span className="truncate">{owner}</span>
                  </button>
                  <span className="shrink-0">·</span>
                  <span className="inline-flex items-center gap-0.5 shrink-0" title={r.where === 'here' ? (isRu ? 'Идёт на этом компьютере' : 'Runs on this computer') : isRu ? 'Идёт в облаке Imperal' : 'Runs in the Imperal cloud'}>
                    {r.where === 'here' ? <Laptop className="h-2.5 w-2.5" /> : <Cloud className="h-2.5 w-2.5" />}
                  </span>
                  <span className="truncate min-w-0" title={r.stateText}>
                    {r.stateText}
                  </span>
                </div>
                {/* 3: what can be done - its own line, wraps when a two-step question opens */}
                {(r.jobName || r.reqId || (r.kind === 'cloud' && r.phase === 'running' && !cloudCancelMissing)) && (
                  <div className="flex flex-wrap items-center justify-end gap-1 min-w-0">
                    {r.kind === 'command' && r.sessionId && (
                      <button
                        type="button"
                        onClick={async () => setNotes(await sendToBackground(r.sessionId!, isRu))}
                        title={isRu ? 'Команда продолжит работать в фоне, агент пойдёт дальше' : 'The command runs on in the background, the agent goes on'}
                        className="inline-flex items-center gap-1 rounded-md border border-[var(--imp-color-border-subtle)] px-1.5 py-0.5 text-[10px] text-[var(--imp-color-text)] hover:border-[var(--imp-color-primary)]"
                      >
                        <MoveDownRight className="h-3 w-3" />
                        {isRu ? 'В фон' : 'Background'}
                        <KeyCaps shortcut={isMac ? '⌃Z' : 'Ctrl+Z'} />
                      </button>
                    )}
                    {r.jobName && (
                      <button
                        type="button"
                        onClick={() => void toggleLog(r.jobName!)}
                        className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] hover:bg-[var(--imp-color-surface-2)] text-[var(--imp-color-text)]"
                        title={isRu ? 'Показать вывод этой задачи' : 'Show this job’s output'}
                      >
                        {openLog === r.jobName ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
                        {isRu ? 'Вывод' : 'Output'}
                      </button>
                    )}
                    {r.phase === 'running' && r.kind === 'command' && r.reqId && (
                      <DangerButton
                        onConfirm={() => void stopHeld(r.reqId!)}
                        title={isRu ? 'Остановить эту команду (агент узнает, что её остановил ты)' : 'Stop this command (the agent learns you stopped it)'}
                        question={isRu ? 'Остановить?' : 'Stop it?'}
                        confirmLabel={isRu ? 'Остановить' : 'Stop'}
                        icon={<Square className="h-3 w-3" />}
                      />
                    )}
                    {r.phase === 'running' && r.kind === 'job' && r.jobName && (
                      <DangerButton
                        onConfirm={() => void cancelJob(r.jobName!)}
                        title={isRu ? 'Остановить эту фоновую задачу' : 'Stop this background job'}
                        question={isRu ? 'Остановить?' : 'Stop it?'}
                        confirmLabel={isRu ? 'Остановить' : 'Stop'}
                        icon={<Square className="h-3 w-3" />}
                      />
                    )}
                    {r.phase !== 'running' && r.kind === 'job' && r.jobName && (
                      <DangerButton
                        onConfirm={() => void forgetJob(r.jobName!)}
                        title={isRu ? 'Убрать из списка (вывод удалится с компьютера)' : 'Take off the list (its output is deleted)'}
                        question={isRu ? 'Убрать с выводом?' : 'Remove with its output?'}
                        confirmLabel={isRu ? 'Убрать' : 'Remove'}
                        icon={<Trash2 className="h-3 w-3" />}
                      />
                    )}
                    {r.phase === 'running' && r.kind === 'cloud' && r.cloudId && !cloudCancelMissing && (
                      <DangerButton
                        onConfirm={() => void stopCloud(r.cloudId!)}
                        title={isRu ? 'Остановить эту облачную задачу' : 'Stop this cloud task'}
                        question={isRu ? 'Остановить в облаке?' : 'Stop it in the cloud?'}
                        confirmLabel={isRu ? 'Остановить' : 'Stop'}
                        icon={<Square className="h-3 w-3" />}
                      />
                    )}
                  </div>
                )}
                {r.jobName && openLog === r.jobName && (
                  <pre className="mt-1 max-h-[180px] overflow-auto rounded bg-[var(--imp-color-surface-2)] p-2 text-[10px] leading-snug font-mono text-[var(--imp-color-text)] whitespace-pre-wrap break-all">
                    {logText}
                  </pre>
                )}
              </div>
            );
          })}
        </div>
      )}

      {(notes.length > 0 || endedLocal.length > 1 || oldN > 0) && (
        <div className="flex flex-wrap items-center gap-2 text-[10px] text-[var(--imp-color-text-muted)] px-0.5 min-w-0">
          <div className="flex-1 min-w-0">
            {notes.map((n) => (
              <div key={n} className="truncate">
                {n}
              </div>
            ))}
          </div>
          {oldN > 0 && (
            <button
              type="button"
              onClick={() => setShowOld((v) => !v)}
              className="rounded-md px-1.5 py-0.5 hover:bg-[var(--imp-color-surface-2)] text-[var(--imp-color-text)]"
              title={isRu ? 'Задачи, завершённые больше суток назад (хранятся 14 дней)' : 'Jobs that ended over a day ago (kept 14 days)'}
            >
              {showOld ? (isRu ? 'Скрыть старые' : 'Hide old ones') : isRu ? `Показать старые (${oldN})` : `Show old ones (${oldN})`}
            </button>
          )}
          {endedLocal.length > 1 && (
            <DangerButton
              onConfirm={() => void Promise.all(endedLocal.map((r) => forgetJob(r.jobName!)))}
              title={isRu ? 'Убрать все показанные завершённые задачи этого компьютера' : 'Remove all shown ended jobs of this computer'}
              question={isRu ? `Убрать ${endedLocal.length}?` : `Remove ${endedLocal.length}?`}
              confirmLabel={isRu ? 'Убрать' : 'Remove'}
              icon={
                <span className="inline-flex items-center gap-1 text-[10px] px-0.5">
                  <Trash2 className="h-3 w-3" />
                  {isRu ? `Убрать завершённые (${endedLocal.length})` : `Remove ended (${endedLocal.length})`}
                </span>
              }
            />
          )}
        </div>
      )}
    </div>
  );
};
