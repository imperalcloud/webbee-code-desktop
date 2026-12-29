import React, { useMemo, useState } from 'react';
import { MoveDownRight } from 'lucide-react';
import {
  LocalTasksPanel as KitLocalTasksPanel,
  type LocalTaskItem,
  type OrchestraAgentSession,
} from '@imperal/ui-kit/work';
import { KeyCaps } from '@imperal/ui-kit/shell';
import { Button, Select } from '@imperal/ui-kit/controls';
import { api } from '../lib/api';
import {
  cancelJob,
  forgetJob,
  jobLog,
  sendToBackground,
  stopHeld,
  type LocalWork,
} from '../lib/localJobs';
import {
  isSessionLocalToThisMachine,
  useLocalMachineContext,
  type LocalMachineContext,
  type RichLiveAgent,
} from '../lib/liveAgents';
import { tx } from '../lib/i18n';
import { useI18n } from '../lib/ui-helpers';

/**
 * The Tasks tab (owner 12-12): ONE list of all work - agent commands and tools on this computer,
 * background jobs (this app's and the terminal's), and cloud tasks - rendered through canonical
 * `@imperal/ui-kit/work` `LocalTasksPanel` with Desktop-specific session filter, 24h folding,
 * and held-command backgrounding.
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

interface RowMeta {
  id: string;
  kind: 'command' | 'tool' | 'job' | 'cloud';
  phase: Phase;
  started?: number;
  sessionKey: string;
  ownerLabel?: string;
  jobName?: string;
  reqId?: string;
  sessionId?: string;
  cloudId?: string;
  item: LocalTaskItem;
}

const ORIGIN_KINDS = ['marathon', 'cron', 'automation', 'job', 'tool', 'ssh'];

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

function originText(kind: string | undefined): string {
  const k = (kind || '').toLowerCase();
  return ORIGIN_KINDS.includes(k) ? tx(`localTasksPanel.origin.${k}`) : kind || '';
}

function epochSecs(v: string | number | undefined): number | undefined {
  if (v == null) return undefined;
  if (typeof v === 'number') return v > 1e12 ? v / 1000 : v;
  const t = Date.parse(v);
  return Number.isFinite(t) ? t / 1000 : undefined;
}

export function localRunningCount(work: LocalWork): number {
  return (
    work.held.length +
    work.tools.filter((t) => t.tool !== 'bash').length +
    work.jobs.filter((j) => j.state === 'running').length
  );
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
  const [sessionFilter, setSessionFilter] = useState<string>('all');
  const [notes, setNotes] = useState<string[]>([]);
  const [cloudCancelMissing, setCloudCancelMissing] = useState(false);
  const [showOld, setShowOld] = useState(false);
  const isMac = typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform || navigator.userAgent);

  const sessionInfo = useMemo(() => {
    const byKey = new Map<string, { label: string; agent?: OrchestraAgentSession }>();
    for (const a of agents) {
      const name = a.name || a.title || tx('localTasksPanel.agent');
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
    return `${fallbackTerminal ? tx('localTasksPanel.terminal') : tx('localTasksPanel.session')} ${shortId(key)}`;
  };

  const rows: RowMeta[] = useMemo(() => {
    const out: RowMeta[] = [];

    for (const h of work.held) {
      const owner = labelOf(h.session_id, false);
      const id = `held:${h.req_id}`;
      out.push({
        id,
        kind: 'command',
        phase: 'running',
        started: h.started,
        sessionKey: h.session_id,
        reqId: h.req_id,
        sessionId: h.session_id,
        item: {
          id,
          title: h.title,
          status: 'running',
          statusLabel: tx('localTasksPanel.the_agent_waits_for_it'),
          detail: h.command,
          source: 'local',
          kind: 'command',
          sessionId: h.session_id,
          sessionLabel: owner,
          startedAt: h.started,
          canStop: true,
          canViewLog: false,
          canRemove: false,
        },
      });
    }

    for (const t of work.tools.filter((x) => x.tool !== 'bash')) {
      const owner = labelOf(t.session_id, false);
      const id = `tool:${t.req_id}`;
      out.push({
        id,
        kind: 'tool',
        phase: 'running',
        started: t.started,
        sessionKey: t.session_id,
        item: {
          id,
          title: t.what ? `${t.tool}: ${t.what}` : t.tool,
          status: 'running',
          statusLabel: tx('localTasksPanel.agent_tool'),
          source: 'local',
          kind: 'tool',
          sessionId: t.session_id,
          sessionLabel: owner,
          startedAt: t.started,
          canStop: false,
          canViewLog: false,
          canRemove: false,
        },
      });
    }

    for (const j of work.jobs) {
      const phase = jobPhase(j.state);
      const sessionKey = j.session_id || j.session_part;
      const owner = labelOf(sessionKey, !j.session_id);
      const st =
        phase === 'running'
          ? tx('localTasksPanel.in_the_background')
          : phase === 'done'
            ? tx('localTasksPanel.done')
            : phase === 'failed'
              ? tx('localTasksPanel.failed') +
                (j.exit_code != null ? tx('localTasksPanel.exit', { exit_code: j.exit_code }) : '')
              : tx('localTasksPanel.stopped');
      const id = `job:${j.name}`;
      out.push({
        id,
        kind: 'job',
        phase,
        started: j.started,
        sessionKey,
        ownerLabel: j.session_id ? undefined : 'terminal',
        jobName: j.name,
        item: {
          id,
          title: j.title || j.command,
          status: j.state,
          statusLabel: `${j.id} · ${st}`,
          detail: j.command,
          source: 'local',
          kind: 'job',
          sessionId: sessionKey,
          sessionLabel: owner,
          startedAt: j.started,
          exitCode: j.exit_code,
          canStop: phase === 'running',
          canViewLog: true,
          canRemove: phase !== 'running',
        },
      });
    }

    for (const a of agents.filter((x) => x.state === 'work')) {
      const local = isSessionLocalToThisMachine(a, effectiveLocalCtx);
      const owner = labelOf(a.id, false);
      const id = `agent:${a.id}`;
      out.push({
        id,
        kind: local ? 'tool' : 'cloud',
        phase: 'running',
        started: a.moved_at ?? a.updatedAt,
        sessionKey: a.id,
        item: {
          id,
          title: a.step || a.task || a.title || a.name || a.id,
          status: 'running',
          statusLabel: tx('localTasksPanel.agent_at_work'),
          source: local ? 'local' : 'cloud',
          kind: 'agent',
          sessionId: a.id,
          sessionLabel: owner,
          startedAt: a.moved_at ?? a.updatedAt,
          canStop: false,
          canViewLog: false,
          canRemove: false,
        },
      });
    }

    for (const c of cloud) {
      const phase = cloudPhase(c.status);
      const sessionKey = c.session_id || `cloud:${c.kind || 'task'}`;
      const ownerLabel =
        [c.session_title, c.project].filter(Boolean).join(' · ') ||
        tx('localTasksPanel.cloud_origin', { origin: originText(c.kind) || tx('localTasksPanel.task') });
      const owner = labelOf(sessionKey, false, ownerLabel);
      const id = `cloud:${c.id}`;
      const started = epochSecs(c.started_at);
      out.push({
        id,
        kind: 'cloud',
        phase,
        started,
        sessionKey,
        ownerLabel,
        cloudId: c.id,
        item: {
          id,
          title: c.title,
          status: c.status,
          stage: originText(c.kind) || null,
          detail: c.detail || null,
          source: 'cloud',
          kind: c.kind || 'cloud',
          sessionId: sessionKey,
          sessionLabel: owner,
          startedAt: started,
          canStop: phase === 'running' && !cloudCancelMissing,
          canViewLog: false,
          canRemove: false,
        },
      });
    }

    return out.sort(
      (a, b) =>
        (a.phase === 'running' ? 0 : 1) - (b.phase === 'running' ? 0 : 1) ||
        (b.started ?? 0) - (a.started ?? 0)
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [work, cloud, agents, effectiveLocalCtx, sessionInfo, cloudCancelMissing, locale]);

  const rowById = useMemo(() => {
    const map = new Map<string, RowMeta>();
    for (const r of rows) map.set(r.id, r);
    return map;
  }, [rows]);

  const sessions = useMemo(() => {
    const m = new Map<string, { label: string; n: number }>();
    for (const r of rows) {
      const label = labelOf(
        r.sessionKey,
        r.ownerLabel === 'terminal',
        r.ownerLabel !== 'terminal' ? r.ownerLabel : undefined
      );
      const cur = m.get(r.sessionKey);
      m.set(r.sessionKey, { label, n: (cur?.n ?? 0) + 1 });
    }
    return Array.from(m.entries());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, sessionInfo]);

  const dayAgo = Date.now() / 1000 - 24 * 3600;
  const isOld = (r: RowMeta) => r.phase !== 'running' && (r.started ?? 0) < dayAgo;
  const inScope = rows.filter((r) => sessionFilter === 'all' || r.sessionKey === sessionFilter);
  const oldN = inScope.filter(isOld).length;
  const shownRows = showOld ? inScope : inScope.filter((r) => !isOld(r));
  const kitItems = useMemo(() => shownRows.map((r) => r.item), [shownRows]);

  const stopCloud = async (id: string) => {
    if (!api.canCallAdminRoutes() || api.isAdminRouteLatched('tasks/active')) {
      setCloudCancelMissing(true);
      return { ok: false, error: tx('localTasksPanel.the_cloud_did_not_take') };
    }
    try {
      await api.gateway(`/v1/tasks/${encodeURIComponent(id)}/cancel`, { method: 'POST', silent: true });
      return { ok: true, message: tx('localTasksPanel.stop_sent') };
    } catch (err) {
      const status = (err as { status?: number })?.status;
      if (status === 403) {
        api.latchAdminRouteForbidden('tasks/active');
        setCloudCancelMissing(true);
      } else if (status === 404 || status === 405) {
        setCloudCancelMissing(true);
      }
      return { ok: false, error: tx('localTasksPanel.the_cloud_did_not_take') };
    }
  };

  const handleStop = async (item: LocalTaskItem) => {
    const meta = rowById.get(item.id);
    if (!meta) return { ok: false };
    if (meta.kind === 'command' && meta.reqId) {
      await stopHeld(meta.reqId);
      return { ok: true };
    }
    if (meta.kind === 'job' && meta.jobName) {
      await cancelJob(meta.jobName);
      return { ok: true };
    }
    if (meta.kind === 'cloud' && meta.cloudId) {
      return stopCloud(meta.cloudId);
    }
    return { ok: false };
  };

  const handleRemove = async (item: LocalTaskItem) => {
    const meta = rowById.get(item.id);
    if (!meta || meta.kind !== 'job' || !meta.jobName) return { ok: false };
    await forgetJob(meta.jobName);
    return { ok: true };
  };

  const handleClearEnded = async (endedItems: LocalTaskItem[]) => {
    const jobs = endedItems
      .map((i) => rowById.get(i.id))
      .filter((m): m is RowMeta => Boolean(m && m.kind === 'job' && m.jobName));
    await Promise.all(jobs.map((m) => forgetJob(m.jobName!)));
    return { ok: true };
  };

  const handleLoadLog = async (item: LocalTaskItem) => {
    const meta = rowById.get(item.id);
    if (!meta?.jobName) return '';
    const text = await jobLog(meta.jobName);
    return text.trim() ? text : tx('localTasksPanel.nothing_yet');
  };

  const handleSelectSession = (sessionId: string) => {
    const agent = sessionInfo.get(sessionId)?.agent;
    if (agent && onOpenAgent) onOpenAgent(agent);
  };

  return (
    <div className="flex flex-col gap-2 min-w-0" data-testid="tasks-panel">
      {(sessions.length > 1 || work.held.length > 0) && (
        <div className="flex flex-wrap items-center gap-1.5 min-w-0">
          {sessions.length > 1 && (
            <Select
              value={sessionFilter}
              onChange={(e) => setSessionFilter(e.target.value)}
              title={tx('localTasksPanel.show_the_tasks_of_one')}
              size="sm"
              className="w-auto max-w-44 truncate"
            >
              <option value="all">{tx('localTasksPanel.all_sessions')}</option>
              {sessions.map(([key, s]) => (
                <option key={key || 'none'} value={key}>
                  {s.label} ({s.n})
                </option>
              ))}
            </Select>
          )}
          {work.held.map((h) => (
            <Button
              key={h.req_id}
              onClick={async () => setNotes(await sendToBackground(h.session_id))}
              title={tx('localTasksPanel.the_command_runs_on_in')}
              size="xs"
            >
              <MoveDownRight className="h-3 w-3" />
              {tx('localTasksPanel.background')}
              <KeyCaps shortcut={isMac ? '⌘⇧B' : 'Ctrl+Shift+B'} />
            </Button>
          ))}
        </div>
      )}

      <KitLocalTasksPanel
        items={kitItems}
        onStop={handleStop}
        onRemove={handleRemove}
        onClearEnded={handleClearEnded}
        onLoadLog={handleLoadLog}
        onSelectSession={onOpenAgent ? handleSelectSession : undefined}
        emptyTitle={
          rows.length === 0
            ? tx('localTasksPanel.nothing_runs_now_agent_commands')
            : tx('localTasksPanel.nothing_matches_this_filter')
        }
        testId="local-tasks-panel"
      />

      {(notes.length > 0 || oldN > 0) && (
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
              {showOld
                ? tx('localTasksPanel.hide_old_ones')
                : tx('localTasksPanel.show_old_ones', { oldN })}
            </Button>
          )}
        </div>
      )}
    </div>
  );
};
