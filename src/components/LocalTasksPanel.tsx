import React, { useMemo, useState } from 'react';
import { Bot, ChevronDown, ChevronRight, Cloud, Laptop, MoveDownRight, Square, Terminal, Trash2, Wrench } from 'lucide-react';
import { DangerButton } from './DangerButton';
import { KeyCaps } from '@imperal/ui-kit/shell';
import { api } from '../lib/api';
import { cancelJob, forgetJob, jobLog, sendToBackground, sinceText, stopHeld, type LocalWork } from '../lib/localJobs';
import type { OrchestraAgentSession } from '@imperal/ui-kit/work';
import {
  isSessionLocalToThisMachine,
  useLocalMachineContext,
  type LocalMachineContext,
  type RichLiveAgent,
} from '../lib/liveAgents';
import { tx } from '../lib/i18n';
import { useI18n } from '../lib/ui-helpers';
import { Button, SegmentedControl, Select } from '@imperal/ui-kit/controls';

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
  running: 'status-dot-wait animate-pulse',
  done: 'status-dot-work',
  failed: 'status-dot-fail',
  stopped: 'status-dot-idle',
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
function originText(kind: string | undefined): string {
  const k = (kind || '').toLowerCase();
  return ORIGIN_KINDS.includes(k) ? tx(`localTasksPanel.origin.${k}`) : kind || '';
}

const ORIGIN_KINDS = ['marathon', 'cron', 'automation', 'job', 'tool', 'ssh'];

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
  agents: RichLiveAgent[];
  localContext?: LocalMachineContext;
  onOpenAgent?: (agent: OrchestraAgentSession) => void;
}> = ({ work, cloud, agents, localContext, onOpenAgent }) => {
  const { locale } = useI18n();
  const fallbackLocalCtx = useLocalMachineContext();
  const effectiveLocalCtx = localContext ?? fallbackLocalCtx;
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
      const name = a.name || a.title || (tx('localTasksPanel.agent'));
      const label = a.project ? `${name} · ${a.project}` : name;
      byKey.set(a.id, { label, agent: a });
      byKey.set(sessionPart(a.id), { label, agent: a });
    }
    return byKey;
  }, [agents, locale]);

  const labelOf = (key: string, fallbackTerminal: boolean, given?: string) => {
    const known = sessionInfo.get(key);
    if (known) return known.label;
    if (given) return given;
    if (!key) return tx('localTasksPanel.no_session');
    return `${fallbackTerminal ? (tx('localTasksPanel.terminal')) : tx('localTasksPanel.session')} ${shortId(key)}`;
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
        stateText: tx('localTasksPanel.the_agent_waits_for_it'),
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
        stateText: tx('localTasksPanel.agent_tool'),
        started: t.started,
        sessionKey: t.session_id,
      });
    }
    for (const j of work.jobs) {
      const phase = jobPhase(j.state);
      const st =
        phase === 'running'
          ? tx('localTasksPanel.in_the_background')
          : phase === 'done'
            ? tx('localTasksPanel.done')
            : phase === 'failed'
              ? (tx('localTasksPanel.failed')) + (j.exit_code != null ? (tx('localTasksPanel.exit', { exit_code: j.exit_code })) : '')
              : tx('localTasksPanel.stopped');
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
    // an agent that works right now is work too: one row per working agent, classified via canonical SSoT
    // (owner 12-21: local desktop/terminal/mcp agents on THIS computer belong in "here", never under "cloud")
    for (const a of agents.filter((x) => x.state === 'work')) {
      const local = isSessionLocalToThisMachine(a, effectiveLocalCtx);
      out.push({
        key: `agent:${a.id}`,
        where: local ? 'here' : 'cloud',
        kind: local ? 'tool' : 'cloud',
        title: a.step || a.task || a.title || a.name || a.id,
        phase: 'running',
        stateText: tx('localTasksPanel.agent_at_work'),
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
        stateText: [originText(c.kind), c.detail].filter(Boolean).join(' · ') || c.status,
        started: epochSecs(c.started_at),
        sessionKey: c.session_id || `cloud:${c.kind || 'task'}`,
        cloudId: c.id,
        // whose: the session's name when the gateway gives it, else what kind of cloud work it is
        ownerLabel:
          [c.session_title, c.project].filter(Boolean).join(' · ') ||
          tx('localTasksPanel.cloud_origin', { origin: originText(c.kind) || tx('localTasksPanel.task') }),
      });
    }
    // running first, then the newest
    return out.sort((a, b) => (a.phase === 'running' ? 0 : 1) - (b.phase === 'running' ? 0 : 1) || (b.started ?? 0) - (a.started ?? 0));
  }, [work, cloud, agents, effectiveLocalCtx, locale]);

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
    setLogText(tx('localTasksPanel.loading'));
    try {
      const text = await jobLog(name);
      setLogText(text.trim() ? text : tx('localTasksPanel.nothing_yet'));
    } catch {
      setLogText(tx('localTasksPanel.could_not_read_the_output'));
    }
  };

  const stopCloud = async (id: string) => {
    if (!api.canCallAdminRoutes() || api.isAdminRouteLatched('tasks/active')) {
      setCloudCancelMissing(true);
      setNotes([tx('localTasksPanel.the_cloud_did_not_take')]);
      return;
    }
    try {
      await api.gateway(`/v1/tasks/${encodeURIComponent(id)}/cancel`, { method: 'POST', silent: true });
      setNotes([tx('localTasksPanel.stop_sent')]);
    } catch (err) {
      const status = (err as { status?: number })?.status;
      if (status === 403) {
        api.latchAdminRouteForbidden('tasks/active');
        setCloudCancelMissing(true);
      } else if (status === 404 || status === 405) {
        setCloudCancelMissing(true);
      }
      setNotes([tx('localTasksPanel.the_cloud_did_not_take')]);
    }
  };

  return (
    <div className="flex flex-col gap-2 min-w-0" data-testid="tasks-panel">
      {/* filters: what state, where, whose */}
      <div className="flex flex-wrap items-center gap-1.5">
        <SegmentedControl
          size="xs"
          value={phaseFilter}
          onValueChange={setPhaseFilter}
          options={[
            { value: 'all', label: `${tx('localTasksPanel.all')} ${shown.length}` },
            { value: 'running', label: `${tx('localTasksPanel.running')} ${runningN}` },
            { value: 'ended', label: `${tx('localTasksPanel.ended')} ${shown.length - runningN}` },
          ]}
        />
        <SegmentedControl
          size="xs"
          value={whereFilter}
          onValueChange={setWhereFilter}
          options={[
            { value: 'all', label: tx('localTasksPanel.all_places'), title: tx('localTasksPanel.everywhere') },
            { value: 'here', label: tx('localTasksPanel.here'), icon: <Laptop className="h-3 w-3" />, title: tx('localTasksPanel.only_on_this_computer') },
            { value: 'cloud', label: tx('localTasksPanel.cloud'), icon: <Cloud className="h-3 w-3" />, title: tx('localTasksPanel.only_in_the_imperal_cloud') },
          ]}
        />
        {sessions.length > 1 && (
          <Select
            value={sessionFilter}
            onChange={(e) => setSessionFilter(e.target.value)}
            title={tx('localTasksPanel.show_the_tasks_of_one')}
            size="sm" className="w-auto max-w-[180px] truncate"
          >
            <option value="all">{tx('localTasksPanel.all_sessions')}</option>
            {sessions.map(([key, s]) => (
              <option key={key || 'none'} value={key}>
                {s.label} ({s.n})
              </option>
            ))}
          </Select>
        )}
      </div>

      {visible.length === 0 ? (
        <div className="card-shape border-dashed divide-hairline px-3 py-5 text-center text-xs text-muted">
          {rows.length === 0
            ? tx('localTasksPanel.nothing_runs_now_agent_commands')
            : tx('localTasksPanel.nothing_matches_this_filter')}
        </div>
      ) : (
        <div className="flex flex-col gap-1.5 max-h-[360px] overflow-y-auto overflow-x-hidden pr-0.5 min-w-0">
          {visible.map((r) => {
            const owner = labelOf(r.sessionKey, r.ownerLabel === 'terminal', r.ownerLabel !== 'terminal' ? r.ownerLabel : undefined);
            const agent = sessionInfo.get(r.sessionKey)?.agent;
            return (
              <div
                key={r.key}
                className={`w-full min-w-0 shrink-0 overflow-hidden px-3 py-2 flex flex-col gap-1 ${
 r.kind === 'command' ? 'notice notice-warning' : 'surface-raised'
 }`}
              >
                {/* 1: what it is and how long */}
                <div className="flex items-center gap-2 min-w-0">
                  <span className={`status-dot shrink-0 ${DOT[r.phase]}`} />
                  {r.kind === 'tool' ? (
                    <Wrench className="h-3 w-3 text-muted shrink-0" />
                  ) : r.kind === 'cloud' ? (
                    <Cloud className="h-3 w-3 text-muted shrink-0" />
                  ) : (
                    <Terminal className="h-3 w-3 text-muted shrink-0" />
                  )}
                  <span
                    className={`min-w-0 flex-1 truncate text-xs text-body ${r.kind === 'cloud' ? 'font-medium' : 'font-mono'}`}
                    title={r.command || r.title}
                  >
                    {r.title}
                  </span>
                  {r.started && r.phase === 'running' && (
                    <span className="text-2xs text-subtle shrink-0">{sinceText(r.started)}</span>
                  )}
                </div>
                {/* 2: whose, where, state */}
                <div className="flex items-center gap-1.5 text-2xs text-muted min-w-0">
                  <Button
                    variant="ghost"
                    size="xs"
                    disabled={!agent || !onOpenAgent}
                    onClick={() => agent && onOpenAgent?.(agent)}
                    title={agent ? (tx('localTasksPanel.open_the_session', { owner })) : owner}
                    leading={<Bot className="h-2.5 w-2.5 shrink-0" />}
                    className="min-w-0 max-w-1/2 -mx-1 text-body"
                  >
                    <span className="truncate">{owner}</span>
                  </Button>
                  <span className="shrink-0">·</span>
                  <span className="inline-flex items-center gap-0.5 shrink-0" title={r.where === 'here' ? (tx('localTasksPanel.runs_on_this_computer')) : tx('localTasksPanel.runs_in_the_imperal_cloud')}>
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
                      <Button
                        onClick={async () => setNotes(await sendToBackground(r.sessionId!))}
                        title={tx('localTasksPanel.the_command_runs_on_in')}
                        size="xs"
                      >
                        <MoveDownRight className="h-3 w-3" />
                        {tx('localTasksPanel.background')}
                        <KeyCaps shortcut={isMac ? '⌘⇧B' : 'Ctrl+Shift+B'} />
                      </Button>
                    )}
                    {r.jobName && (
                      <Button
                        variant="ghost"
                        size="xs"
                        onClick={() => void toggleLog(r.jobName!)}
                        title={tx('localTasksPanel.show_this_job_s_output')}
                        aria-expanded={openLog === r.jobName}
                        leading={openLog === r.jobName ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
                      >
                        {tx('localTasksPanel.output')}
                      </Button>
                    )}
                    {r.phase === 'running' && r.kind === 'command' && r.reqId && (
                      <DangerButton
                        onConfirm={() => void stopHeld(r.reqId!)}
                        title={tx('localTasksPanel.stop_this_command_the_agent')}
                        question={tx('localTasksPanel.stop_it')}
                        confirmLabel={tx('localTasksPanel.stop')}
                        icon={<Square className="h-3 w-3" />}
                      />
                    )}
                    {r.phase === 'running' && r.kind === 'job' && r.jobName && (
                      <DangerButton
                        onConfirm={() => void cancelJob(r.jobName!)}
                        title={tx('localTasksPanel.stop_this_background_job')}
                        question={tx('localTasksPanel.stop_it')}
                        confirmLabel={tx('localTasksPanel.stop')}
                        icon={<Square className="h-3 w-3" />}
                      />
                    )}
                    {r.phase !== 'running' && r.kind === 'job' && r.jobName && (
                      <DangerButton
                        onConfirm={() => void forgetJob(r.jobName!)}
                        title={tx('localTasksPanel.take_off_the_list_its')}
                        question={tx('localTasksPanel.remove_with_its_output')}
                        confirmLabel={tx('localTasksPanel.remove')}
                        icon={<Trash2 className="h-3 w-3" />}
                      />
                    )}
                    {r.phase === 'running' && r.kind === 'cloud' && r.cloudId && !cloudCancelMissing && (
                      <DangerButton
                        onConfirm={() => void stopCloud(r.cloudId!)}
                        title={tx('localTasksPanel.stop_this_cloud_task')}
                        question={tx('localTasksPanel.stop_it_in_the_cloud')}
                        confirmLabel={tx('localTasksPanel.stop')}
                        icon={<Square className="h-3 w-3" />}
                      />
                    )}
                  </div>
                )}
                {r.jobName && openLog === r.jobName && (
                  <pre className="mt-1 max-h-[180px] overflow-auto surface-raised p-2 text-2xs leading-snug font-mono text-body whitespace-pre-wrap break-all">
                    {logText}
                  </pre>
                )}
              </div>
            );
          })}
        </div>
      )}

      {(notes.length > 0 || endedLocal.length > 1 || oldN > 0) && (
        <div className="flex flex-wrap items-center gap-2 text-2xs text-muted px-0.5 min-w-0">
          <div className="flex-1 min-w-0">
            {notes.map((n) => (
              <div key={n} className="truncate">
                {n}
              </div>
            ))}
          </div>
          {oldN > 0 && (
            <Button
              variant="ghost"
              size="xs"
              onClick={() => setShowOld((v) => !v)}
              title={tx('localTasksPanel.jobs_that_ended_over_a')}
            >
              {showOld ? (tx('localTasksPanel.hide_old_ones')) : tx('localTasksPanel.show_old_ones', { oldN })}
            </Button>
          )}
          {endedLocal.length > 1 && (
            <DangerButton
              onConfirm={() => void Promise.all(endedLocal.map((r) => forgetJob(r.jobName!)))}
              title={tx('localTasksPanel.remove_all_shown_ended_jobs')}
              question={tx('localTasksPanel.remove_2', { endedLocalCount: endedLocal.length })}
              confirmLabel={tx('localTasksPanel.remove')}
              icon={
                <span className="inline-flex items-center gap-1 text-2xs px-0.5">
                  <Trash2 className="h-3 w-3" />
                  {tx('localTasksPanel.remove_ended', { endedLocalCount: endedLocal.length })}
                </span>
              }
            />
          )}
        </div>
      )}
    </div>
  );
};
