import React, { useEffect, useMemo, useState } from 'react';
import { IdChip } from './IdChip';
import { DecisionCard } from './DecisionCard';
import {
  Activity,
  Bot,
  Clock,
  Zap,
  Server,
  Globe,
  Laptop,
  Layers,
  Monitor,
  Radio,
  RefreshCw,
  Send,
  Smartphone,
  Sparkles,
  Terminal,
  Users,
  Watch,
  Wifi,
  WifiOff,
  AlertTriangle,
} from 'lucide-react';
import { formatUnixRelative } from '../lib/ui-helpers';
import type {
  ConfirmationGate,
  DecisionRequestOptions,
  GateDecision,
  OrchestraAgentSession,
  OrchestraRoomSummary,
} from '../features/verification/types';
import { tx } from '../lib/i18n';

export type SessionsHubTab = 'agents' | 'rooms' | 'tasks' | 'servers';

export interface SessionsHubConnectionStatus {
  state: 'connecting' | 'connected' | 'degraded' | 'offline';
  gatewayUrl: string;
  latencyMs: number | null;
  detail?: string | null;
}

export interface SessionsHubBackgroundTask {
  id: string;
  title: string;
  status: string;
  kind?: string;
  progress?: number | null;
  started_at?: string | number;
  detail?: string;
  session_id?: string;
  session_title?: string;
  project?: string;
}

export interface SessionsHubConnectedSession {
  id: string;
  slot_id?: string;
  repo_key?: string;
  title: string;
  kind?: string;
  status?: string;
  surface?: string;
  terminal_online?: boolean;
}

export interface UnifiedSessionsHubProps {
  agents: OrchestraAgentSession[];
  rooms: OrchestraRoomSummary[];
  connectedSessions?: SessionsHubConnectedSession[];
  backgroundTasks?: SessionsHubBackgroundTask[];
  connection?: SessionsHubConnectionStatus;
  /** 'popover' for Desktop/Panel tray, 'sheet' for Mobile bottom sheet, 'page' for full view. */
  variant?: 'popover' | 'sheet' | 'page';
  refreshing?: boolean;
  initialTab?: SessionsHubTab;
  onRefresh?: () => Promise<void> | void;
  onSelectAgent?: (agent: OrchestraAgentSession) => void;
  onAttachConnectedSession?: (session: SessionsHubConnectedSession) => void;
  onOpenAgentsRoom?: (roomId?: string) => void;
  onOpenPendingControl?: () => void;
  /** the Servers tab's "Manage servers" (Settings -> Cloud SSH); without it the tab is not shown */
  onManageServers?: () => void;
  /** changes when the computer's tray asks to open "control from afar" */
  openRemoteSignal?: number;
  pendingAttentionCount?: number;
  pendingConfirmations?: ConfirmationGate[];
  pendingGateId?: string | null;
  onDecideConfirmation?: (
    confirmationId: string,
    decision: GateDecision,
    options?: DecisionRequestOptions
  ) => Promise<{ ok: boolean; panelOnly?: boolean; alreadyResolved?: boolean; error?: string }>;
  className?: string;
  /* --- what the host feeds in (the hub itself never calls the desktop, the cloud or a store: kit-ready) --- */
  /** work on this computer: how much runs, how much waits for the person (the Tasks tab's badge and alert) */
  localWork?: { running: number; held: number };
  /** control from afar: is it on for the account, its one-line summary (null: not set up), a session's own route */
  remote?: { accountOn: boolean; accountSummary: string | null; routeFor: (sessionId: string) => string | null };
  /** the control-from-afar panel, opened from the Agents tab */
  renderRemotePanel?: (onDone: () => void) => React.ReactNode;
  /** the Servers tab's content */
  serversPanel?: React.ReactNode;
  /** the Tasks tab's content */
  tasksPanel?: React.ReactNode;
  /** the answer box in an open agent card */
  renderReplyBox?: (sessionId: string) => React.ReactNode;
  /** this device can release a person-only decision itself */
  canReleaseHere?: boolean;
}

interface SurfaceBadgeInfo {
  id: string;
  /** the source's name on screen */
  label: string;
  icon: React.ReactNode;
}

/**
 * Resolves any gateway surface string into a canonical ecosystem surface badge
 * (web-panel, desktop, ios-phone, ios-ipad, ios-watch, android-phone, telegram, terminal).
 */
/** The answers a question offers (kernel params options / choices / answers), at most six, as plain text. */
export { gateOptions } from './DecisionCard';

export function resolveEcosystemSurface(raw?: string | null): SurfaceBadgeInfo {
  const s = (raw || '').toLowerCase().trim();
  // an AI agent working through imperal-mcp (Claude Code and other agent shells)
  if (s === 'mcp' || s.includes('mcp') || s.includes('external agent') || s.includes('claude')) {
    return {
      id: 'mcp',
      label: tx('unifiedSessionsHub.surface.mcp'),
      icon: <Bot className="h-3 w-3 shrink-0" />,
    };
  }
  if (s.includes('watch')) {
    return {
      id: 'ios-watch',
      label: 'Apple Watch',
      icon: <Watch className="h-3 w-3 shrink-0" />,
    };
  }
  if (s.includes('ipad')) {
    return {
      id: 'ios-ipad',
      label: 'iPad',
      icon: <Smartphone className="h-3 w-3 shrink-0" />,
    };
  }
  if (s.includes('ios') || s.includes('iphone')) {
    return {
      id: 'ios-phone',
      label: 'iPhone',
      icon: <Smartphone className="h-3 w-3 shrink-0" />,
    };
  }
  if (s.includes('android')) {
    return {
      id: 'android-phone',
      label: 'Android',
      icon: <Smartphone className="h-3 w-3 shrink-0" />,
    };
  }
  if (s.includes('automation') || s.includes('cron') || s.includes('schedule')) {
    return {
      id: 'automation',
      label: tx('unifiedSessionsHub.surface.automation'),
      icon: <Zap className="h-3 w-3 shrink-0" />,
    };
  }
  if (s.includes('background') || s === 'job' || s.includes('marathon')) {
    return {
      id: 'background',
      label: tx('unifiedSessionsHub.surface.background'),
      icon: <Layers className="h-3 w-3 shrink-0" />,
    };
  }
  if (s.includes('telegram') || s === 'tg') {
    return {
      id: 'telegram',
      label: 'Telegram',
      icon: <Send className="h-3 w-3 shrink-0" />,
    };
  }
  if (s.includes('terminal') || s.includes('cli') || s.includes('ssh') || s.includes('code')) {
    return {
      id: 'terminal',
      label: tx('unifiedSessionsHub.surface.terminal'),
      icon: <Terminal className="h-3 w-3 shrink-0" />,
    };
  }
  if (s.includes('panel') || s.includes('web') || s.includes('browser')) {
    return {
      id: 'web-panel',
      label: tx('unifiedSessionsHub.surface.web_panel'),
      icon: <Globe className="h-3 w-3 shrink-0" />,
    };
  }
  if (s.includes('desktop') || s.includes('mac') || s.includes('win') || s.includes('linux')) {
    return {
      id: 'desktop',
      label: tx('unifiedSessionsHub.surface.desktop'),
      icon: <Monitor className="h-3 w-3 shrink-0" />,
    };
  }
  return {
    id: s || 'desktop',
    label: raw ? raw : 'Cloud OS',
    icon: <Laptop className="h-3 w-3 shrink-0" />,
  };
}

const STATE_ORDER: Record<OrchestraAgentSession['state'], number> = {
  wait: 0,
  fail: 1,
  work: 2,
  idle: 3,
};

/**
 * UnifiedSessionsHub — Canonical, purely presentational Live Agents, Sessions,
 * Tandem Rooms, Background Tasks, and Cloud OS Connection Hub (`@imperal/ui-kit`-ready).
 *
 * Shared across Desktop System Tray Popover, Imperal Panel, and Mobile Bottom Sheet.
 * Strictly uses semantic `--imp-*` tokens, zero native `<select>`, zero direct Tauri calls,
 * and shows ecosystem surface badges on every active session.
 */
export const UnifiedSessionsHub: React.FC<UnifiedSessionsHubProps> = ({
  agents,
  rooms,
  connectedSessions = [],
  backgroundTasks = [],
  connection,
  variant = 'popover',
  refreshing = false,
  initialTab = 'agents',
  onRefresh,
  onSelectAgent,
  onAttachConnectedSession,
  onOpenAgentsRoom,
  onOpenPendingControl,
  onManageServers,
  openRemoteSignal = 0,
  pendingAttentionCount = 0,
  pendingConfirmations = [],
  pendingGateId = null,
  onDecideConfirmation,
  className = '',
  localWork,
  remote,
  renderRemotePanel,
  serversPanel,
  tasksPanel,
  renderReplyBox,
  canReleaseHere = false,
}) => {
  const isSheet = variant === 'sheet';
  const [activeTab, setActiveTab] = useState<SessionsHubTab>(initialTab);
  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab]);
  // agent work on this computer: waited-for commands, running tools, background jobs (owner 12-12)
  const localRunning = localWork?.running ?? 0;
  // control from afar for the account: summary from the free door only
  const [remoteOpen, setRemoteOpen] = useState(false);
  // the agent card that is open (answer / see in the room)
  const [expandedAgent, setExpandedAgent] = useState<string | null>(null);
  const remoteAccountOn = Boolean(remote?.accountOn);
  useEffect(() => {
    if (openRemoteSignal) {
      setActiveTab('agents');
      setRemoteOpen(true);
    }
  }, [openRemoteSignal]);
  const [stateFilter, setStateFilter] = useState<'all' | 'work' | 'attention'>('all');
  // where the agent works: AI agents (MCP), terminal, desktop, panel, phone, Telegram - only places that are present
  const [surfaceFilter, setSurfaceFilter] = useState<string>('all');
  const sortedAgents = useMemo(() => {
    const base = [...agents].sort((a, b) => {
      const diff = (STATE_ORDER[a.state] ?? 3) - (STATE_ORDER[b.state] ?? 3);
      if (diff !== 0) return diff;
      return (a.title || a.name || a.id).localeCompare(b.title || b.name || b.id);
    });
    const bySurface = surfaceFilter === 'all' ? base : base.filter((a) => resolveEcosystemSurface(a.surface || a.source).id === surfaceFilter);
    if (stateFilter === 'work') {
      return bySurface.filter((a) => a.state === 'work');
    }
    if (stateFilter === 'attention') {
      return bySurface.filter((a) => a.state === 'wait' || a.state === 'fail');
    }
    return bySurface;
  }, [agents, stateFilter, surfaceFilter]);

  const surfaceCounts = useMemo(() => {
    const m = new Map<string, { info: SurfaceBadgeInfo; n: number }>();
    for (const a of agents) {
      const info = resolveEcosystemSurface(a.surface || a.source);
      const cur = m.get(info.id);
      m.set(info.id, { info, n: (cur?.n ?? 0) + 1 });
    }
    // AI agents first, then by how many
    return Array.from(m.values()).sort((x, y) => (x.info.id === 'mcp' ? -1 : y.info.id === 'mcp' ? 1 : y.n - x.n));
  }, [agents]);

  const workingAgentsCount = useMemo(
    () => agents.filter((a) => a.state === 'work').length,
    [agents]
  );

  const onlineConnectedSessions = useMemo(
    () =>
      connectedSessions.filter((s) => {
        const st = (s.status || '').toLowerCase();
        return s.terminal_online !== false && st !== 'idle' && st !== 'stopped' && st !== 'completed';
      }),
    [connectedSessions]
  );

  const visibleConnectedSessions = useMemo(() => {
    if (stateFilter === 'attention') return [];
    if (stateFilter === 'work') return onlineConnectedSessions;
    return connectedSessions;
  }, [connectedSessions, onlineConnectedSessions, stateFilter]);

  const attentionAgentsCount = useMemo(
    () => agents.filter((a) => a.state === 'wait' || a.state === 'fail').length,
    [agents]
  );

  const totalWorkingCount = workingAgentsCount + onlineConnectedSessions.length;

  const runningTasksCount = useMemo(
    () =>
      backgroundTasks.filter((task) =>
        ['running', 'active', 'working', 'pending', 'queued'].includes(
          (task.status || '').toLowerCase()
        )
      ).length,
    [backgroundTasks]
  );

  const totalLiveSessions = agents.length + connectedSessions.length;

  const connDotClass =
    !connection || connection.state === 'connected'
      ? 'status-dot-work'
      : connection.state === 'offline'
        ? 'status-dot-fail'
        : 'status-dot-wait';

  const connLabel = !connection
    ? tx('unifiedSessionsHub.connected')
    : connection.state === 'offline'
      ? tx('unifiedSessionsHub.offline')
      : connection.state === 'degraded'
        ? tx('unifiedSessionsHub.degraded')
        : connection.state === 'connecting'
          ? tx('unifiedSessionsHub.connecting')
          : tx('unifiedSessionsHub.connected');

  const getAgentStateMeta = (state: OrchestraAgentSession['state']) => {
    switch (state) {
      case 'work':
        return {
          label: tx('unifiedSessionsHub.working'),
          dot: 'status-dot-work',
          pill: 'bg-success/12 text-success border-success/30',
        };
      case 'wait':
        return {
          label: tx('unifiedSessionsHub.needs_you'),
          dot: 'status-dot-wait',
          pill: 'bg-warning/14 text-warning border-warning/35',
        };
      case 'fail':
        return {
          label: tx('unifiedSessionsHub.error'),
          dot: 'status-dot-fail',
          pill: 'bg-danger/14 text-danger border-danger/35',
        };
      default:
        return {
          label: tx('unifiedSessionsHub.idle'),
          dot: 'status-dot-idle',
          pill: 'bg-card text-muted border-hair',
        };
    }
  };

  return (
    <div
      data-testid="unified-sessions-hub"
      className={`flex flex-col gap-3 min-w-0 max-w-full text-xs ${className}`}
    >
      {/* Header: Sessions & Agents Hub + Live Cloud OS Status Pill */}
      <div className="flex items-center justify-between gap-2 min-w-0">
        <div className="flex items-center gap-2 min-w-0">
          <span className="h-8 w-8 rounded-[var(--imp-radius-md)] inline-flex items-center justify-center shrink-0 bg-primary/14 text-primary">
            <Activity className="h-4 w-4" />
          </span>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span className="font-semibold text-[13px] text-body truncate">
                {tx('unifiedSessionsHub.activity')}
              </span>
              {totalWorkingCount > 0 && (
                <span className="inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-2xs font-semibold bg-primary/14 text-primary shrink-0">
                  <span className="status-dot status-dot-work" />
                  <span>{totalWorkingCount}</span>
                </span>
              )}
            </div>
            <div className="text-xs text-muted truncate">
              {attentionAgentsCount > 0
                ? tx('unifiedSessionsHub.awaiting_your_input', { attentionAgentsCount })
                : tx('unifiedSessionsHub.live_agents_tandem_rooms_tasks')}
            </div>
          </div>
        </div>

        {onRefresh && (
          <button
            type="button"
            data-testid="sessions-hub-refresh-btn"
            onClick={() => void onRefresh()}
            disabled={refreshing}
            className={`${
 isSheet ? 'min-h-[44px] min-w-[44px]' : 'h-8 w-8'
 } rounded-[var(--imp-radius-md)] border border-hair bg-app text-muted hover:text-body inline-flex items-center justify-center transition-colors shrink-0`}
            title={tx('unifiedSessionsHub.refresh_status')}
            aria-label={tx('unifiedSessionsHub.refresh_status')}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
          </button>
        )}
      </div>

      {/* Compact Imperal Cloud OS Connection Strip */}
      {connection && (
        <div
          data-testid="sessions-hub-connection-card"
          className="button-base button-secondary text-sm justify-between min-w-0"
        >
          <div className="flex items-center gap-2 min-w-0">
            {connection.state === 'offline' ? (
              <WifiOff className="h-3.5 w-3.5 text-danger shrink-0" />
            ) : (
              <Wifi className="h-3.5 w-3.5 text-success shrink-0" />
            )}
            <div className="min-w-0">
              <div className="text-xs font-medium text-body truncate">
                Imperal Cloud OS
              </div>
              <div className="text-2xs font-mono text-subtle truncate">
                {connection.gatewayUrl}
              </div>
            </div>
          </div>
          <span
            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-2xs font-medium shrink-0 ${
 connection.state === 'offline'
 ? 'bg-danger/12 text-danger'
 : connection.state === 'degraded' || connection.state === 'connecting'
 ? 'bg-warning/14 text-warning'
 : 'bg-success/12 text-success'
 }`}
          >
            <span className={`status-dot ${connDotClass}`} />
            <span>{connLabel}</span>
            {connection.latencyMs != null && (
              <span className="font-mono opacity-85">· {connection.latencyMs}ms</span>
            )}
          </span>
        </div>
      )}

      {/* Segmented Tabs: Live Agents | Tandem Rooms | Background Tasks */}
      <div
        role="tablist"
        aria-label={tx('unifiedSessionsHub.sessions_and_activity_sections')}
        className={`grid ${onManageServers ? 'grid-cols-4' : 'grid-cols-3'} gap-1 rounded-[var(--imp-radius-md)] bg-app border border-hair p-1`}
      >
        {(
          [
            {
              id: 'agents' as const,
              icon: <Bot className="h-3.5 w-3.5 shrink-0" />,
              label: tx('unifiedSessionsHub.agents'),
              badge: totalLiveSessions,
              alert: attentionAgentsCount > 0,
            },
            {
              id: 'rooms' as const,
              icon: <Users className="h-3.5 w-3.5 shrink-0" />,
              label: tx('unifiedSessionsHub.rooms'),
              badge: rooms.length,
              alert: rooms.some((r) => (r.attention ?? 0) > 0),
            },
            {
              id: 'tasks' as const,
              icon: <Layers className="h-3.5 w-3.5 shrink-0" />,
              label: tx('unifiedSessionsHub.tasks'),
              badge: localRunning + (runningTasksCount || backgroundTasks.length),
              alert: (localWork?.held ?? 0) > 0,
            },
            ...(onManageServers
              ? [
                  {
                    id: 'servers' as const,
                    icon: <Server className="h-3.5 w-3.5 shrink-0" />,
                    label: 'Cloud SSH',
                    badge: 0,
                    alert: false,
                  },
                ]
              : []),
          ] as const
        ).map((tab) => {
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              data-testid={`sessions-hub-tab-${tab.id}`}
              onClick={() => setActiveTab(tab.id)}
              className={`${
 isSheet ? 'min-h-[44px]' : 'min-h-[32px]'
 } rounded-[var(--imp-radius-sm)] ${onManageServers ? 'px-1 gap-0.5' : 'px-2 gap-1'} py-1 text-xs font-medium inline-flex items-center justify-center transition-colors min-w-0 ${
 active
 ? 'bg-surface-card text-body shadow-xs border border-hair'
 : 'text-muted hover:text-body'
 }`}
            >
              <span className={active ? 'text-primary' : ''}>{tab.icon}</span>
              <span className="truncate">{tab.label}</span>
              {tab.badge > 0 && (
                <span
                  className={`min-w-[16px] h-[16px] px-1 rounded-full text-2xs font-mono font-bold inline-flex items-center justify-center ${
 tab.alert
 ? 'bg-warning text-app'
 : active
 ? 'bg-primary/16 text-primary'
 : 'bg-card text-body'
 }`}
                >
                  {tab.badge > 99 ? '99+' : tab.badge}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* Tab Content */}
      {activeTab === 'agents' && (
        <div className="flex flex-col gap-2 min-w-0">
          {/* control from afar for the whole account (owner 12-13): one line, opens the control */}
          {onManageServers && (
            <div className="surface border px-3 py-2 flex flex-col gap-2 min-w-0">
              <div className="flex items-center gap-2 min-w-0">
                <Radio className={`h-3.5 w-3.5 shrink-0 ${remoteAccountOn ? 'text-success' : 'text-muted'}`} />
                <span className="text-xs text-body truncate flex-1">
                  {tx('unifiedSessionsHub.remote_control')}
                  <span className="font-medium">{remote?.accountSummary ?? tx('unifiedSessionsHub.set_up')}</span>
                </span>
                <button
                  type="button"
                  onClick={() => setRemoteOpen((v) => !v)}
                  data-size="xs" className="button-base button-secondary shrink-0"
                  title={tx('unifiedSessionsHub.remote_control_of_every_session')}
                >
                  {remoteOpen ? (tx('unifiedSessionsHub.hide')) : tx('unifiedSessionsHub.set_up_2')}
                </button>
              </div>
              {remoteOpen && renderRemotePanel?.(() => setRemoteOpen(false))}
            </div>
          )}

          {/* Quick State Filter Strip */}
          {totalLiveSessions > 0 && (
            <div className="flex items-center gap-1 flex-wrap">
              {(
                [
                  ['all', tx('unifiedSessionsHub.all', { totalLiveSessions })],
                  [
                    'work',
                    tx('unifiedSessionsHub.working_2', { totalWorkingCount }),
                  ],
                  [
                    'attention',
                    tx('unifiedSessionsHub.attention', { attentionAgentsCount }),
                  ],
                ] as const
              ).map(([id, label]) => {
                const active = stateFilter === id;
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setStateFilter(id)}
                    className={`${
 isSheet ? 'min-h-[36px] px-3' : 'min-h-[26px] px-2.5'
 } rounded-full text-2xs font-medium border transition-colors ${
 active
 ? 'state-selected text-body'
 : 'border-hair bg-app text-muted hover:text-body'
 }`}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          )}

          {/* Where they work - only the places present, AI agents first */}
          {surfaceCounts.length > 1 && (
            <div className="flex items-center gap-1 flex-wrap" data-testid="sessions-hub-surface-filter">
              <button
                type="button"
                onClick={() => setSurfaceFilter('all')}
                className={`min-h-[22px] px-2 rounded-md text-2xs font-medium border transition-colors ${
 surfaceFilter === 'all'
 ? 'state-selected text-body'
 : 'divide-hairline text-muted hover:text-body'
 }`}
                title={tx('unifiedSessionsHub.agents_everywhere')}
              >
                {tx('unifiedSessionsHub.everywhere')}
              </button>
              {surfaceCounts.map(({ info, n }) => (
                <button
                  key={info.id}
                  type="button"
                  onClick={() => setSurfaceFilter(surfaceFilter === info.id ? 'all' : info.id)}
                  title={tx('unifiedSessionsHub.only_surface', { label: info.label })}
                  className={`min-h-[22px] px-1.5 rounded-md text-2xs font-medium border inline-flex items-center gap-1 transition-colors ${
 surfaceFilter === info.id
 ? 'state-selected text-body'
 : 'divide-hairline text-muted hover:text-body'
 }`}
                >
                  <span className="text-primary">{info.icon}</span>
                  {info.label}
                  <span className="tabular-nums opacity-70">{n}</span>
                </button>
              ))}
            </div>
          )}

          {/* Decision v1 Pending Action Cards (approve / reject / answer via /v1/confirmations/{id}/decide) */}
          {pendingConfirmations.length > 0 && onDecideConfirmation && (
            <div
              data-testid="sessions-hub-pending-decisions"
              className="flex flex-col gap-1.5"
            >
              <div className="px-0.5 text-2xs font-semibold uppercase tracking-wider text-warning flex items-center justify-between gap-1">
                <span className="inline-flex items-center gap-1">
                  <AlertTriangle className="h-3 w-3 shrink-0" />
                  <span>{tx('unifiedSessionsHub.pending_decisions')}</span>
                </span>
                <span className="font-mono">{pendingConfirmations.length}</span>
              </div>
              {pendingConfirmations.slice(0, 4).map((gate) => (
                <DecisionCard
                  canReleaseHere={canReleaseHere}
                  key={gate.confirmation_id}
                  gate={gate}
                  busy={pendingGateId === gate.confirmation_id}
                  onDecide={onDecideConfirmation}
                  onOpenPendingControl={onOpenPendingControl}
                />
              ))}
            </div>
          )}

          {/* Live Orchestra & Multi-Surface Agent Sessions */}
          {sortedAgents.length === 0 && visibleConnectedSessions.length === 0 ? (
            <div className="rounded-[var(--imp-radius-md)] border border-dashed border-hair bg-app/60 px-3 py-5 text-center flex flex-col items-center gap-1.5">
              <Sparkles className="h-5 w-5 text-primary/80" />
              <div className="font-medium text-body">
                {agents.length === 0
                  ? tx('unifiedSessionsHub.no_live_agent_sessions')
                  : stateFilter === 'work'
                    ? tx('unifiedSessionsHub.nobody_is_working_right_now')
                    : stateFilter === 'attention'
                      ? tx('unifiedSessionsHub.nobody_is_waiting_on_you')
                      : tx('unifiedSessionsHub.nobody_here_for_this_filter')}
              </div>
              <div className="text-xs text-muted max-w-[260px]">
                {agents.length === 0
                  ? tx('unifiedSessionsHub.active_agents_running_on_desktop')
                  : tx('unifiedSessionsHub.agents_in_all_clear_the', { agentsCount: agents.length })}
              </div>
            </div>
          ) : (
            <div className="flex flex-col gap-1.5 max-h-[300px] overflow-y-auto pr-0.5 min-w-0">
              {sortedAgents.map((agent) => {
                const st = getAgentStateMeta(agent.state);
                const surface = resolveEcosystemSurface(agent.surface || agent.source);
                const isAiAgent = surface.id === 'mcp';
                const progressPct =
                  typeof agent.progress === 'number'
                    ? Math.min(100, Math.max(0, Math.round(agent.progress)))
                    : typeof agent.done === 'number' &&
                        typeof agent.all === 'number' &&
                        agent.all > 0
                      ? Math.min(100, Math.max(0, Math.round((agent.done / agent.all) * 100)))
                      : null;

                return (
                  <div key={agent.id} className="flex flex-col gap-1 min-w-0 shrink-0">
                  <button
                    type="button"
                    data-testid={`sessions-hub-agent-${agent.id}`}
                    aria-expanded={expandedAgent === agent.id}
                    title={tx('unifiedSessionsHub.click_to_answer_the_agent')}
                    onClick={() => setExpandedAgent((cur) => (cur === agent.id ? null : agent.id))}
                    className={`w-full text-left rounded-[var(--imp-radius-md)] border border-hair bg-app hover:border-primary/45 px-3 py-2.5 flex flex-col gap-1.5 transition-colors min-w-0 ${
 isSheet ? 'min-h-[56px]' : ''
 }`}
                  >
                    <div className="flex items-start justify-between gap-2 min-w-0">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className={`status-dot shrink-0 ${st.dot}`} />
                          {isAiAgent && <Bot className="h-3.5 w-3.5 shrink-0 text-primary" />}
                          <span className="font-semibold text-body truncate text-[12px]">
                            {agent.title || agent.name || (isAiAgent ? (tx('unifiedSessionsHub.ai_agent', { p: agent.id.slice(-6) })) : agent.id)}
                          </span>
                        </div>
                        <IdChip id={agent.id} className="mt-1" />
                        {agent.task && (
                          <div className="text-xs text-muted line-clamp-2 mt-0.5 leading-snug">
                            {agent.task}
                          </div>
                        )}
                      </div>
                      <span
                        className={`shrink-0 inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full border text-2xs font-medium ${st.pill}`}
                      >
                        {st.label}
                      </span>
                    </div>

                    {/* Ecosystem Surface Badge + Room + Project + Relative Time */}
                    <div className="flex flex-wrap items-center gap-1.5 text-2xs text-muted">
                      <span
                        data-testid={`agent-surface-badge-${surface.id}`}
                        className="inline-flex items-center gap-1 surface border px-1.5 py-0.5 font-medium text-body"
                      >
                        <span className="text-primary">{surface.icon}</span>
                        <span>{surface.label}</span>
                      </span>

                      {(() => {
                        // remote control at a glance (owner 12-13): only for a coding session the gateway knows
                        const route = remote?.routeFor(agent.id);
                        if (!route) return null;
                        return (
                          <span
                            className="inline-flex items-center gap-1 rounded-md border border-success/40 bg-success/10 px-1.5 py-0.5 font-medium text-success"
                            title={tx('unifiedSessionsHub.remote_control_is_on', { places: route })}
                          >
                            <Radio className="h-2.5 w-2.5" />
                            {route}
                          </span>
                        );
                      })()}

                      {agent.roomName && (
                        <span className="inline-flex items-center gap-1 rounded-md bg-primary/10 text-primary px-1.5 py-0.5 font-medium">
                          <Users className="h-2.5 w-2.5" />
                          <span className="truncate max-w-[110px]">{agent.roomName}</span>
                        </span>
                      )}

                      {agent.project && (
                        <span className="font-mono text-subtle truncate max-w-[130px]">
                          {agent.project}
                        </span>
                      )}

                      {agent.updatedAt && (
                        <span className="ml-auto inline-flex items-center gap-0.5 text-subtle">
                          <Clock className="h-2.5 w-2.5" />
                          <span>{formatUnixRelative(agent.updatedAt)}</span>
                        </span>
                      )}
                    </div>

                    {/* Need Attention Prompt */}
                    {agent.need && (
                      <div className="rounded-lg border border-warning/35 bg-warning/10 px-2 py-1 text-2xs text-warning flex items-start gap-1.5">
                        <AlertTriangle className="h-3 w-3 shrink-0 mt-0.5" />
                        <span className="leading-snug">{agent.need}</span>
                      </div>
                    )}

                    {/* Progress Strip */}
                    {progressPct !== null && (
                      <div className="flex items-center gap-2 mt-0.5">
                        <div className="flex-1 h-1.5 rounded-full bg-card overflow-hidden">
                          <div
                            className="h-full bg-primary transition-all"
                            style={{ width: `${progressPct}%` }}
                          />
                        </div>
                        <span className="text-2xs font-mono tabular-nums text-subtle shrink-0">
                          {typeof agent.done === 'number' && typeof agent.all === 'number'
                            ? `${agent.done}/${agent.all}`
                            : `${progressPct}%`}
                        </span>
                      </div>
                    )}
                  </button>
                  {/* a click opens the card: answer the agent right here, or see it in the room (owner 12-13) */}
                  {expandedAgent === agent.id && (
                    <div
                      className={`rounded-[var(--imp-radius-md)] border px-3 py-2 flex flex-col gap-2 ${
 agent.need || agent.state === 'wait'
 ? 'border-warning/30 bg-warning/5'
 : 'border-hair bg-app'
 }`}
                    >
                      {renderReplyBox?.(agent.id)}
                      {onSelectAgent && (
                        <button
                          type="button"
                          onClick={() => onSelectAgent(agent)}
                          data-size="xs" className="button-base button-secondary self-end"
                          title={tx('unifiedSessionsHub.open_this_agent_in_the')}
                        >
                          <Users className="h-3 w-3 text-primary" />
                          {tx('unifiedSessionsHub.see_in_the_room')}
                        </button>
                      )}
                    </div>
                  )}
                  </div>
                );
              })}

              {/* Directly Attached Remote/CLI Code Sessions (from /v1/agent/sessions/active) */}
              {visibleConnectedSessions.length > 0 && (
                <div className="mt-1 flex flex-col gap-1.5">
                  <div className="px-0.5 text-2xs font-semibold uppercase tracking-wider text-subtle flex items-center gap-1">
                    <Radio className="h-3 w-3 text-primary" />
                    <span>{tx('unifiedSessionsHub.connected_cli_remote_sessions')}</span>
                  </div>
                  {visibleConnectedSessions.map((sess) => {
                    const surf = resolveEcosystemSurface(sess.surface || sess.kind || 'terminal');
                    return (
                      <div
                        key={sess.id}
                        data-testid={`sessions-hub-connected-${sess.id}`}
                        className="surface border px-3 py-2 flex items-center justify-between gap-2 min-w-0"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span
                              className={`status-dot shrink-0 ${
 sess.terminal_online !== false ? 'status-dot-work' : 'status-dot-idle'
 }`}
                            />
                            <span className="font-medium text-body truncate">
                              {sess.title || sess.repo_key || sess.id}
                            </span>
                          </div>
                          <div className="mt-1 flex items-center gap-1.5 text-2xs text-muted">
                            <span className="inline-flex items-center gap-1 surface border px-1.5 py-0.5 text-body">
                              <span className="text-primary">{surf.icon}</span>
                              <span>{surf.label}</span>
                            </span>
                            {sess.repo_key && (
                              <span className="font-mono text-subtle truncate">
                                {sess.repo_key}
                              </span>
                            )}
                          </div>
                        </div>
                        {onAttachConnectedSession && (
                          <button
                            type="button"
                            onClick={() => onAttachConnectedSession(sess)}
                            className={`${
 isSheet ? 'min-h-[38px] px-3' : 'min-h-[28px] px-2.5'
 } rounded-[var(--imp-radius-sm)] border border-primary/40 bg-primary/10 text-primary text-xs font-medium hover:bg-primary/18 transition-colors shrink-0`}
                          >
                            {tx('unifiedSessionsHub.attach')}
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {activeTab === 'rooms' && (
        <div className="flex flex-col gap-2 min-w-0">
          {rooms.length === 0 ? (
            <div className="rounded-[var(--imp-radius-md)] border border-dashed border-hair bg-app/60 px-3 py-5 text-center flex flex-col items-center gap-1.5">
              <Users className="h-5 w-5 text-primary/80" />
              <div className="font-medium text-body">
                {tx('unifiedSessionsHub.no_active_tandem_rooms')}
              </div>
              <div className="text-xs text-muted max-w-[260px]">
                {tx('unifiedSessionsHub.group_agents_into_coordinated_rooms')}
              </div>
            </div>
          ) : (
            <div className="flex flex-col gap-1.5 max-h-[280px] overflow-y-auto pr-0.5">
              {rooms.map((room) => {
                const stateDot = (st: string) =>
                  st === 'work' ? 'bg-success' : st === 'wait' ? 'bg-warning' : st === 'fail' ? 'bg-danger-fill' : 'bg-subtle';
                const since = room.last_activity
                  ? (() => {
                      const sec = Math.max(0, Math.floor(Date.now() / 1000 - (room.last_activity > 1e12 ? room.last_activity / 1000 : room.last_activity)));
                      if (sec < 60) return tx('unifiedSessionsHub.just_now');
                      if (sec < 3600) return tx('unifiedSessionsHub.min_ago', { p: Math.floor(sec / 60) });
                      if (sec < 86400) return tx('unifiedSessionsHub.h_ago', { p: Math.floor(sec / 3600) });
                      return tx('unifiedSessionsHub.d_ago', { p: Math.floor(sec / 86400) });
                    })()
                  : '';
                return (
                  <button
                    key={room.id}
                    type="button"
                    onClick={() => onOpenAgentsRoom?.(room.id)}
                    title={tx('unifiedSessionsHub.open_this_room_in_agents')}
                    className={`w-full text-left rounded-[var(--imp-radius-md)] border border-hair bg-app hover:border-primary/45 px-3 py-2.5 flex flex-col gap-1.5 transition-colors ${
 isSheet ? 'min-h-[52px]' : ''
 }`}
                  >
                    <div className="flex items-center justify-between gap-2 min-w-0">
                      <div className="min-w-0">
                        <div className="font-semibold text-body truncate">{room.name || room.id}</div>
                        {room.goal && <div className="text-xs text-muted truncate mt-0.5">{room.goal}</div>}
                      </div>
                      <span className="shrink-0 inline-flex items-center gap-1 rounded-full bg-card px-2 py-0.5 text-2xs font-mono text-body">
                        <Users className="h-2.5 w-2.5 text-primary" />
                        <span>{room.member_count ?? 0}</span>
                      </span>
                    </div>
                    {(room.members?.length ?? 0) > 0 && (
                      <div className="flex flex-col gap-0.5">
                        {room.members!.slice(0, 5).map((m) => (
                          <div key={m.session} className="flex items-center gap-1.5 text-xs min-w-0">
                            <span className={`h-1.5 w-1.5 rounded-full shrink-0 ${stateDot(m.state)}`} />
                            <span className="text-body truncate max-w-[120px]">{m.name}</span>
                            <span className="text-subtle shrink-0">· {m.role}</span>
                            {m.task && <span className="text-muted truncate">· {m.task}</span>}
                          </div>
                        ))}
                        {(room.members!.length > 5) && (
                          <div className="text-2xs text-subtle">
                            {tx('unifiedSessionsHub.and_more', { p: room.members!.length - 5 })}
                          </div>
                        )}
                      </div>
                    )}
                    <div className="flex items-center gap-2 text-2xs text-muted">
                      {(room.working ?? 0) > 0 && <span className="text-success">{tx('unifiedSessionsHub.working_3', { working: room.working })}</span>}
                      {(room.attention ?? 0) > 0 && <span className="text-warning">{tx('unifiedSessionsHub.waiting_or_failed', { attention: room.attention })}</span>}
                      {!room.working && !room.attention && <span>{tx('unifiedSessionsHub.quiet_now')}</span>}
                      {since && <span className="ml-auto">{tx('unifiedSessionsHub.last_move', { since })}</span>}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      {activeTab === 'servers' && onManageServers && serversPanel}

      {activeTab === 'tasks' && tasksPanel}

      {/* Footer Quick Navigation - only where it belongs (agents and rooms) */}
      {(activeTab === 'agents' || activeTab === 'rooms') && (onOpenAgentsRoom || onOpenPendingControl) && (
        <div
          className={`grid gap-1.5 pt-1 border-t border-hair ${
 onOpenAgentsRoom && onOpenPendingControl ? 'grid-cols-2' : 'grid-cols-1'
 }`}
        >
          {onOpenAgentsRoom && (
            <button
              type="button"
              data-testid="sessions-hub-open-agents-btn"
              onClick={() => onOpenAgentsRoom?.()}
              className={`${
 isSheet ? 'min-h-[44px]' : 'min-h-[32px]'
 } rounded-[var(--imp-radius-md)] border border-hair bg-app hover:bg-card px-2 text-xs font-medium text-body inline-flex items-center justify-center gap-1.5 transition-colors`}
            >
              <Bot className="h-3.5 w-3.5 text-primary shrink-0" />
              <span className="truncate">{tx('unifiedSessionsHub.agents_room')}</span>
            </button>
          )}
          {onOpenPendingControl && (
            <button
              type="button"
              data-testid="sessions-hub-open-pending-btn"
              onClick={onOpenPendingControl}
              className={`${
 isSheet ? 'min-h-[44px]' : 'min-h-[32px]'
 } rounded-[var(--imp-radius-md)] border border-hair bg-app hover:bg-card px-2 text-xs font-medium text-body inline-flex items-center justify-center gap-1.5 transition-colors`}
            >
              <AlertTriangle
                className={`h-3.5 w-3.5 shrink-0 ${
 pendingAttentionCount > 0 || attentionAgentsCount > 0
 ? 'text-warning'
 : 'text-primary'
 }`}
              />
              <span className="truncate">
                {tx('unifiedSessionsHub.action_queue')}
              </span>
              {pendingAttentionCount + attentionAgentsCount > 0 && (
                <span className="min-w-[16px] h-[16px] px-1 rounded-full bg-warning/20 text-warning text-2xs font-mono font-bold inline-flex items-center justify-center leading-none shrink-0">
                  {pendingAttentionCount + attentionAgentsCount > 99
                    ? '99+'
                    : pendingAttentionCount + attentionAgentsCount}
                </span>
              )}
            </button>
          )}
        </div>
      )}
    </div>
  );
};
