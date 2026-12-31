import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Bot,
  Cloud,
  Laptop,
  Layers,
  Radio,
  RefreshCw,
  Server,
  Sparkles,
  Users,
  Wifi,
  WifiOff,
} from 'lucide-react';
import {
  DecisionCard,
  resolveEcosystemSurface,
  type SessionsHubTab,
  type UnifiedSessionsHubProps,
} from '@imperal/ui-kit/work';
import { LocalTasksPanel, localRunningCount } from './LocalTasksPanel';
import { ServersQuickList } from './ServersQuickList';
import { RemoteControlPanel, remoteSummary } from './RemoteControlPanel';
import { LiveAgentCard, categoryIcon, categoryLabel } from './LiveAgentCard';
import { routeForSession, useRemoteStatus } from '../lib/remoteControl';
import { useLocalWork } from '../lib/localJobs';
import { canReleaseOnThisDevice } from '../lib/deviceRelease';
import { filterUnhandledConfirmations } from '../lib/remoteAgentSteering';
import {
  LIVE_AGENT_CATEGORIES,
  classifyAgentLocation,
  deduplicateConnectedSessions,
  useLocalMachineContext,
  type LiveAgentCategory,
  type RichLiveAgent,
} from '../lib/liveAgents';
import { tx } from '../lib/i18n';

type HostFed = 'localWork' | 'remote' | 'renderRemotePanel' | 'serversPanel' | 'tasksPanel' | 'renderReplyBox';

export interface UnifiedSessionsHubDesktopProps
  extends Omit<UnifiedSessionsHubProps, HostFed | 'agents'> {
  agents: RichLiveAgent[];
  localSessionIds?: Iterable<string>;
  onOpenAgentChat?: (agent: RichLiveAgent) => void;
}

const STATE_ORDER: Record<RichLiveAgent['state'], number> = {
  wait: 0,
  fail: 1,
  work: 2,
  idle: 3,
};

/**
 * Canonical Desktop & Mobile Activity Hub (SSoT over GET /v1/agents/live-sessions).
 *
 * Splits live agents strictly into:
 * - "On this computer" (local Desktop / Terminal / MCP agents matching this machine's identity)
 * - "Cloud & other machines" (Cloud / Shared sessions and Desktop/Terminal/MCP agents on OTHER machines)
 * Zero duplicates between local and cloud, zero duplicates with connectedSessions,
 * 5 canonical categories, inline reply / wake / open-chat actions, Tandem Rooms, Tasks, and Cloud SSH.
 */
export const UnifiedSessionsHubDesktop: React.FC<UnifiedSessionsHubDesktopProps> = ({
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
  onOpenAgentChat,
  onAttachConnectedSession,
  onOpenAgentsRoom,
  onOpenPendingControl,
  onManageServers,
  openRemoteSignal = 0,
  pendingAttentionCount = 0,
  pendingConfirmations = [],
  pendingGateId = null,
  onDecideConfirmation,
  localSessionIds,
  className = '',
}) => {
  const isSheet = variant === 'sheet';
  const [activeTab, setActiveTab] = useState<SessionsHubTab>(initialTab);
  const [stateFilter, setStateFilter] = useState<'all' | 'work' | 'attention'>('all');
  const [categoryFilter, setCategoryFilter] = useState<'all' | LiveAgentCategory>('all');
  const [remoteOpen, setRemoteOpen] = useState(false);

  const work = useLocalWork(variant !== 'sheet');
  const { status: remoteStatus } = useRemoteStatus(Boolean(onManageServers), true);
  const localCtx = useLocalMachineContext(localSessionIds);
  const canReleaseHere = canReleaseOnThisDevice();

  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    if (openRemoteSignal > 0) {
      setActiveTab('agents');
      setRemoteOpen(true);
    }
  }, [openRemoteSignal]);

  const remoteAccountSummary = remoteStatus ? remoteSummary(remoteStatus.account) : null;
  const routeFor = (sessionId: string): string | null => {
    if (!remoteStatus?.tabs.some((t) => t.session_id === sessionId)) return null;
    const route = routeForSession(remoteStatus, sessionId);
    return route?.enabled && route.places.length ? remoteSummary(route) : null;
  };

  // Deduplicate connected CLI/remote sessions against live agents and local session IDs
  const uniqueConnectedSessions = useMemo(
    () => deduplicateConnectedSessions(agents, connectedSessions, localCtx.localSessionIds),
    [agents, connectedSessions, localCtx.localSessionIds]
  );

  // Classify every live agent once using the canonical machine identity SSoT
  const classifiedAgents = useMemo(() => {
    const seen = new Set<string>();
    const list: Array<{ agent: RichLiveAgent; location: ReturnType<typeof classifyAgentLocation> }> = [];
    for (const agent of agents) {
      if (!agent.id || seen.has(agent.id)) continue;
      seen.add(agent.id);
      list.push({ agent, location: classifyAgentLocation(agent, localCtx) });
    }
    list.sort((a, b) => {
      const sDiff = (STATE_ORDER[a.agent.state] ?? 3) - (STATE_ORDER[b.agent.state] ?? 3);
      if (sDiff !== 0) return sDiff;
      return (b.agent.updatedAt ?? 0) - (a.agent.updatedAt ?? 0);
    });
    return list;
  }, [agents, localCtx]);

  // Counts across the 5 canonical categories
  const categoryCounts = useMemo(() => {
    const counts = new Map<LiveAgentCategory, number>();
    for (const { location } of classifiedAgents) {
      counts.set(location.category, (counts.get(location.category) ?? 0) + 1);
    }
    return LIVE_AGENT_CATEGORIES.filter((c) => (counts.get(c) ?? 0) > 0).map((category) => ({
      category,
      n: counts.get(category) ?? 0,
    }));
  }, [classifiedAgents]);

  // Filter by state & category
  const filteredClassified = useMemo(() => {
    return classifiedAgents.filter(({ agent, location }) => {
      if (stateFilter === 'work' && agent.state !== 'work') return false;
      if (stateFilter === 'attention' && agent.state !== 'wait' && agent.state !== 'fail') return false;
      if (categoryFilter !== 'all' && location.category !== categoryFilter) return false;
      return true;
    });
  }, [classifiedAgents, stateFilter, categoryFilter]);

  const localGroup = useMemo(
    () => filteredClassified.filter((item) => item.location.group === 'local'),
    [filteredClassified]
  );
  const cloudGroup = useMemo(
    () => filteredClassified.filter((item) => item.location.group === 'cloud'),
    [filteredClassified]
  );
  const sharedGroup = useMemo(
    () => filteredClassified.filter((item) => item.location.group === 'shared'),
    [filteredClassified]
  );

  // Deduplicate: confirmations already rendered inside a visible agent card never repeat as standalone DecisionCards
  const remainingConfirmations = useMemo(
    () =>
      filterUnhandledConfirmations(
        filteredClassified.map((item) => item.agent),
        pendingConfirmations
      ),
    [filteredClassified, pendingConfirmations]
  );

  const visibleConnectedSessions = useMemo(() => {
    if (stateFilter === 'attention') return [];
    if (categoryFilter !== 'all' && categoryFilter !== 'terminal' && categoryFilter !== 'cloud') return [];
    return uniqueConnectedSessions;
  }, [uniqueConnectedSessions, stateFilter, categoryFilter]);

  const totalLiveSessions = classifiedAgents.length + uniqueConnectedSessions.length;
  const totalWorkingCount =
    classifiedAgents.filter((i) => i.agent.state === 'work').length +
    uniqueConnectedSessions.filter((s) => s.terminal_online !== false).length;
  const attentionAgentsCount = classifiedAgents.filter(
    (i) => i.agent.state === 'wait' || i.agent.state === 'fail'
  ).length;

  const localRunning = localRunningCount(work);
  const runningTasksCount = backgroundTasks.filter((t) =>
    ['running', 'active', 'working', 'pending', 'queued'].includes(t.status.toLowerCase())
  ).length;

  const connDotClass =
    connection?.state === 'connected'
      ? 'status-dot-work'
      : connection?.state === 'degraded'
        ? 'status-dot-wait'
        : connection?.state === 'offline'
          ? 'status-dot-fail'
          : 'status-dot-idle';
  const connLabel =
    connection?.state === 'connected'
      ? tx('unifiedSessionsHub.connected')
      : connection?.state === 'degraded'
        ? tx('unifiedSessionsHub.degraded')
        : connection?.state === 'offline'
          ? tx('unifiedSessionsHub.offline')
          : tx('unifiedSessionsHub.connecting');

  return (
    <div
      data-testid="unified-sessions-hub"
      className={`flex flex-col gap-2.5 min-w-0 text-xs ${className}`}
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-2 min-w-0">
        <div className="flex items-center gap-2 min-w-0">
          <div className="h-7 w-7 hub-icon-badge inline-flex items-center justify-center shrink-0">
            <Activity className="h-3.5 w-3.5" />
          </div>
          <div className="min-w-0">
            <div className="font-semibold text-body hub-title truncate">
              {tx('unifiedSessionsHub.activity')}
            </div>
            <div className="text-2xs text-muted truncate">
              {attentionAgentsCount > 0
                ? tx('unifiedSessionsHub.awaiting_your_input', { attentionAgentsCount })
                : tx('unifiedSessionsHub.live_agents_tandem_rooms_tasks')}
            </div>
          </div>
        </div>
        {onRefresh && (
          <button
            type="button"
            onClick={() => void onRefresh()}
            disabled={refreshing}
            title={tx('unifiedSessionsHub.refresh_status')}
            aria-label={tx('unifiedSessionsHub.refresh_status')}
            className="h-7 w-7 hub-icon-btn text-muted hover:text-body inline-flex items-center justify-center shrink-0 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
          </button>
        )}
      </div>

      {/* Cloud OS Connection Strip */}
      {connection && (
        <div className="flex items-center justify-between gap-2 hub-strip px-2.5 py-1.5 text-2xs min-w-0">
          <span className="inline-flex items-center gap-1.5 min-w-0 text-muted truncate">
            {connection.state === 'offline' ? (
              <WifiOff className="h-3 w-3 shrink-0" />
            ) : (
              <Wifi className="h-3 w-3 shrink-0" />
            )}
            <span className="font-mono truncate">
              {connection.gatewayUrl.replace(/^https?:\/\//, '')}
            </span>
          </span>
          <span className="inline-flex items-center gap-1.5 shrink-0 font-medium text-body">
            <span className={`status-dot ${connDotClass}`} />
            <span>{connLabel}</span>
            {connection.latencyMs != null && (
              <span className="font-mono opacity-85">· {connection.latencyMs}ms</span>
            )}
          </span>
        </div>
      )}

      {/* Segmented Tabs: Live Agents | Tandem Rooms | Background Tasks | Cloud SSH */}
      <div
        role="tablist"
        aria-label={tx('unifiedSessionsHub.sessions_and_activity_sections')}
        className={`grid ${onManageServers ? 'grid-cols-4' : 'grid-cols-3'} gap-1 hub-tablist p-1`}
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
              alert: work.held.length > 0,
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
              className={`hub-tab ${isSheet ? 'hub-tab-sheet' : ''} ${
                onManageServers ? 'px-1 gap-0.5' : 'px-2 gap-1'
              } py-1 text-xs font-medium inline-flex items-center justify-center min-w-0 ${
                active ? 'hub-tab-active text-body' : 'text-muted hover:text-body'
              }`}
            >
              <span className="shrink-0">{tab.icon}</span>
              <span className="truncate">{tab.label}</span>
              {tab.badge > 0 && (
                <span
                  className={`hub-badge px-1 text-2xs font-mono font-bold inline-flex items-center justify-center ${
                    tab.alert
                      ? 'hub-badge-alert'
                      : active
                        ? 'hub-badge-active'
                        : 'text-body'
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
          {/* Account-wide Remote Control row: always accessible from Activity Hub */}
          <div className="surface border px-2.5 py-2 flex flex-col gap-2 min-w-0" data-testid="hub-remote-control-card">
            <div className="flex items-center gap-2 min-w-0">
              <Radio className="h-3.5 w-3.5 shrink-0 text-primary" />
              <span className="text-xs text-body truncate flex-1">
                {tx('unifiedSessionsHub.remote_control')}
                <span className="font-medium">
                  {remoteAccountSummary ?? tx('unifiedSessionsHub.set_up')}
                </span>
              </span>
              <button
                type="button"
                data-testid="hub-remote-control-toggle"
                onClick={() => setRemoteOpen((v) => !v)}
                data-size="xs"
                className="button-base button-secondary shrink-0"
                title={tx('unifiedSessionsHub.remote_control_of_every_session')}
              >
                {remoteOpen
                  ? tx('unifiedSessionsHub.hide')
                  : tx('unifiedSessionsHub.configure')}
              </button>
            </div>
            {remoteOpen && (
              <RemoteControlPanel compact onDone={() => setRemoteOpen(false)} />
            )}
          </div>

          {/* Quick State Filter Strip */}
          {totalLiveSessions > 0 && (
            <div className="flex items-center gap-1 flex-wrap">
              {(
                [
                  ['all', tx('unifiedSessionsHub.all', { totalLiveSessions })],
                  ['work', tx('unifiedSessionsHub.working_2', { totalWorkingCount })],
                  ['attention', tx('unifiedSessionsHub.attention', { attentionAgentsCount })],
                ] as const
              ).map(([id, label]) => {
                const active = stateFilter === id;
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setStateFilter(id)}
                    className={`hub-filter-pill ${
                      isSheet ? 'hub-filter-pill-sheet px-3' : 'px-2.5'
                    } text-2xs font-medium ${
                      active ? 'state-selected text-body' : 'text-muted hover:text-body'
                    }`}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          )}

          {/* Canonical 5-category filter strip */}
          {categoryCounts.length > 1 && (
            <div className="flex items-center gap-1 flex-wrap" data-testid="sessions-hub-category-filter">
              <button
                type="button"
                onClick={() => setCategoryFilter('all')}
                className={`hub-cat-pill px-2 text-2xs font-medium ${
                  categoryFilter === 'all' ? 'state-selected text-body' : 'text-muted hover:text-body'
                }`}
                title={tx('unifiedSessionsHub.agents_everywhere')}
              >
                {tx('unifiedSessionsHub.everywhere')}
              </button>
              {categoryCounts.map(({ category, n }) => (
                <button
                  key={category}
                  type="button"
                  onClick={() => setCategoryFilter(categoryFilter === category ? 'all' : category)}
                  title={tx('unifiedSessionsHub.only_surface', { label: categoryLabel(category) })}
                  className={`hub-cat-pill px-1.5 text-2xs font-medium inline-flex items-center gap-1 ${
                    categoryFilter === category ? 'state-selected text-body' : 'text-muted hover:text-body'
                  }`}
                >
                  <span className="shrink-0">{categoryIcon(category, 'h-3 w-3 shrink-0')}</span>
                  <span>{categoryLabel(category)}</span>
                  <span className="tabular-nums opacity-70">{n}</span>
                </button>
              ))}
            </div>
          )}

          {/* Pending Decision Cards (only orphan gates not already shown inside an agent card) */}
          {remainingConfirmations.length > 0 && onDecideConfirmation && (
            <div data-testid="sessions-hub-pending-decisions" className="flex flex-col gap-1.5">
              <div className="px-0.5 text-2xs font-semibold uppercase tracking-wider text-warning flex items-center justify-between gap-1">
                <span className="inline-flex items-center gap-1">
                  <AlertTriangle className="h-3 w-3 shrink-0" />
                  <span>{tx('unifiedSessionsHub.pending_decisions')}</span>
                </span>
                <span className="font-mono">{remainingConfirmations.length}</span>
              </div>
              {remainingConfirmations.slice(0, 4).map((gate) => (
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

          {/* Grouped Live Agents: strictly separated into Local / Cloud & Other Machines / Shared Agents */}
          {localGroup.length === 0 &&
          cloudGroup.length === 0 &&
          sharedGroup.length === 0 &&
          visibleConnectedSessions.length === 0 ? (
            <div className="hub-empty-box px-3 py-5 text-center flex flex-col items-center gap-1.5">
              <Sparkles className="h-5 w-5 text-primary/80" />
              <div className="font-medium text-body">
                {classifiedAgents.length === 0
                  ? tx('unifiedSessionsHub.no_live_agent_sessions')
                  : stateFilter === 'work'
                    ? tx('unifiedSessionsHub.nobody_is_working_right_now')
                    : stateFilter === 'attention'
                      ? tx('unifiedSessionsHub.nobody_is_waiting_on_you')
                      : tx('unifiedSessionsHub.nobody_here_for_this_filter')}
              </div>
              <div className="text-xs text-muted live-cap-260">
                {classifiedAgents.length === 0
                  ? tx('unifiedSessionsHub.active_agents_running_on_desktop')
                  : tx('unifiedSessionsHub.agents_in_all_clear_the', {
                      agentsCount: classifiedAgents.length,
                    })}
              </div>
            </div>
          ) : (
            <div className="flex flex-col gap-2.5 hub-scroll-agents overflow-y-auto pr-0.5 min-w-0">
              {localGroup.length > 0 && (
                <div data-testid="sessions-hub-group-local" className="flex flex-col gap-1.5 min-w-0">
                  <div className="px-0.5 text-2xs font-semibold uppercase tracking-wider text-subtle flex items-center justify-between gap-1">
                    <span className="inline-flex items-center gap-1">
                      <Laptop className="h-3 w-3 shrink-0" />
                      <span>{tx('liveAgents.on_this_computer')}</span>
                    </span>
                    <span className="font-mono tabular-nums">{localGroup.length}</span>
                  </div>
                  {localGroup.map(({ agent, location }) => (
                    <LiveAgentCard
                      key={agent.id}
                      agent={agent}
                      location={location}
                      remoteRoute={routeFor(agent.id)}
                      compact={!isSheet}
                      onPrimaryClick={onOpenAgentChat}
                      onOpenChat={onOpenAgentChat}
                      onSelectAgent={onSelectAgent}
                      onAfterPoke={() => void onRefresh?.()}
                      pendingConfirmations={pendingConfirmations}
                      pendingGateId={pendingGateId}
                      canReleaseHere={canReleaseHere}
                      onDecideConfirmation={onDecideConfirmation}
                    />
                  ))}
                </div>
              )}

              {cloudGroup.length > 0 && (
                <div data-testid="sessions-hub-group-cloud" className="flex flex-col gap-1.5 min-w-0">
                  <div className="px-0.5 text-2xs font-semibold uppercase tracking-wider text-subtle flex items-center justify-between gap-1">
                    <span className="inline-flex items-center gap-1">
                      <Cloud className="h-3 w-3 shrink-0" />
                      <span>{tx('liveAgents.cloud_and_other_machines')}</span>
                    </span>
                    <span className="font-mono tabular-nums">{cloudGroup.length}</span>
                  </div>
                  {cloudGroup.map(({ agent, location }) => (
                    <LiveAgentCard
                      key={agent.id}
                      agent={agent}
                      location={location}
                      remoteRoute={routeFor(agent.id)}
                      compact={!isSheet}
                      onPrimaryClick={onOpenAgentChat}
                      onOpenChat={onOpenAgentChat}
                      onSelectAgent={onSelectAgent}
                      onAfterPoke={() => void onRefresh?.()}
                      pendingConfirmations={pendingConfirmations}
                      pendingGateId={pendingGateId}
                      canReleaseHere={canReleaseHere}
                      onDecideConfirmation={onDecideConfirmation}
                    />
                  ))}
                </div>
              )}

              {sharedGroup.length > 0 && (
                <div data-testid="sessions-hub-group-shared" className="flex flex-col gap-1.5 min-w-0">
                  <div className="px-0.5 text-2xs font-semibold uppercase tracking-wider text-subtle flex items-center justify-between gap-1">
                    <span className="inline-flex items-center gap-1">
                      <Users className="h-3 w-3 shrink-0" />
                      <span>{tx('liveAgents.shared_agents')}</span>
                    </span>
                    <span className="font-mono tabular-nums">{sharedGroup.length}</span>
                  </div>
                  {sharedGroup.map(({ agent, location }) => (
                    <LiveAgentCard
                      key={agent.id}
                      agent={agent}
                      location={location}
                      remoteRoute={routeFor(agent.id)}
                      compact={!isSheet}
                      onPrimaryClick={onOpenAgentChat}
                      onOpenChat={onOpenAgentChat}
                      onSelectAgent={onSelectAgent}
                      onAfterPoke={() => void onRefresh?.()}
                      pendingConfirmations={pendingConfirmations}
                      pendingGateId={pendingGateId}
                      canReleaseHere={canReleaseHere}
                      onDecideConfirmation={onDecideConfirmation}
                    />
                  ))}
                </div>
              )}

              {/* Deduplicated Directly Attached Remote/CLI Code Sessions */}
              {visibleConnectedSessions.length > 0 && (
                <div className="mt-0.5 flex flex-col gap-1.5">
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
                              <span className="font-mono text-subtle truncate">{sess.repo_key}</span>
                            )}
                          </div>
                        </div>
                        {onAttachConnectedSession && (
                          <button
                            type="button"
                            onClick={() => onAttachConnectedSession(sess)}
                            className={`hub-attach-btn ${
                              isSheet ? 'hub-attach-btn-sheet px-3' : 'px-2.5'
                            } text-xs font-medium shrink-0`}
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
            <div className="hub-empty-box px-3 py-5 text-center flex flex-col items-center gap-1.5">
              <Users className="h-5 w-5 text-primary/80" />
              <div className="font-medium text-body">
                {tx('unifiedSessionsHub.no_active_tandem_rooms')}
              </div>
              <div className="text-xs text-muted live-cap-260">
                {tx('unifiedSessionsHub.group_agents_into_coordinated_rooms')}
              </div>
            </div>
          ) : (
            <div className="flex flex-col gap-1.5 hub-scroll-rooms overflow-y-auto pr-0.5">
              {rooms.map((room) => {
                const stateDot = (st: string) =>
                  st === 'work'
                    ? 'live-dot-work'
                    : st === 'wait'
                      ? 'live-dot-wait'
                      : st === 'fail'
                        ? 'live-dot-fail'
                        : 'live-dot-idle';
                const since = room.last_activity
                  ? (() => {
                      const sec = Math.max(
                        0,
                        Math.floor(
                          Date.now() / 1000 -
                            (room.last_activity > 1e12 ? room.last_activity / 1000 : room.last_activity)
                        )
                      );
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
                    className={`w-full text-left hub-room-card px-3 py-2.5 flex flex-col gap-1.5 ${
                      isSheet ? 'hub-room-card-sheet' : ''
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 min-w-0">
                      <div className="min-w-0">
                        <div className="font-semibold text-body truncate">{room.name || room.id}</div>
                        {room.goal && (
                          <div className="text-xs text-muted truncate mt-0.5">{room.goal}</div>
                        )}
                      </div>
                      <span className="shrink-0 inline-flex items-center gap-1 hub-room-count px-2 py-0.5 text-2xs font-mono text-body">
                        <Users className="h-2.5 w-2.5 text-primary" />
                        <span>{room.member_count ?? 0}</span>
                      </span>
                    </div>
                    {(room.members?.length ?? 0) > 0 && (
                      <div className="flex flex-col gap-0.5">
                        {room.members!.slice(0, 5).map((m) => (
                          <div key={m.session} className="flex items-center gap-1.5 text-xs min-w-0">
                            <span className={`h-1.5 w-1.5 shrink-0 ${stateDot(m.state)}`} />
                            <span className="text-body truncate live-cap-120">{m.name}</span>
                            <span className="text-subtle shrink-0">· {m.role}</span>
                            {m.task && <span className="text-muted truncate">· {m.task}</span>}
                          </div>
                        ))}
                        {room.members!.length > 5 && (
                          <div className="text-2xs text-subtle">
                            {tx('unifiedSessionsHub.and_more', { p: room.members!.length - 5 })}
                          </div>
                        )}
                      </div>
                    )}
                    <div className="flex items-center gap-2 text-2xs text-muted">
                      {(room.working ?? 0) > 0 && (
                        <span className="text-success">
                          {tx('unifiedSessionsHub.working_3', { working: room.working })}
                        </span>
                      )}
                      {(room.attention ?? 0) > 0 && (
                        <span className="text-warning">
                          {tx('unifiedSessionsHub.waiting_or_failed', { attention: room.attention })}
                        </span>
                      )}
                      {!room.working && !room.attention && (
                        <span>{tx('unifiedSessionsHub.quiet_now')}</span>
                      )}
                      {since && (
                        <span className="ml-auto">
                          {tx('unifiedSessionsHub.last_move', { since })}
                        </span>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      {activeTab === 'servers' && onManageServers && <ServersQuickList onManage={onManageServers} />}

      {activeTab === 'tasks' && (
        <LocalTasksPanel
          work={work}
          cloud={backgroundTasks}
          agents={agents}
          localContext={localCtx}
          onOpenAgent={onOpenAgentChat ?? onSelectAgent}
        />
      )}

      {/* Footer Quick Navigation */}
      {(activeTab === 'agents' || activeTab === 'rooms') &&
        (onOpenAgentsRoom || onOpenPendingControl) && (
          <div
            className={`grid gap-1.5 pt-1 hub-footer ${
              onOpenAgentsRoom && onOpenPendingControl ? 'grid-cols-2' : 'grid-cols-1'
            }`}
          >
            {onOpenAgentsRoom && (
              <button
                type="button"
                data-testid="sessions-hub-open-agents-btn"
                onClick={() => onOpenAgentsRoom?.()}
                className={`hub-footer-btn ${
                  isSheet ? 'hub-footer-btn-sheet' : ''
                } px-2 text-xs font-medium text-body inline-flex items-center justify-center gap-1.5`}
              >
                <Bot className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">{tx('unifiedSessionsHub.agents_room')}</span>
              </button>
            )}
            {onOpenPendingControl && (
              <button
                type="button"
                data-testid="sessions-hub-open-pending-btn"
                onClick={onOpenPendingControl}
                className={`hub-footer-btn ${
                  isSheet ? 'hub-footer-btn-sheet' : ''
                } px-2 text-xs font-medium text-body inline-flex items-center justify-center gap-1.5`}
              >
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">{tx('unifiedSessionsHub.action_queue')}</span>
                {pendingAttentionCount + attentionAgentsCount > 0 && (
                  <span className="hub-badge hub-badge-warn px-1 text-2xs font-mono font-bold inline-flex items-center justify-center leading-none shrink-0">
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
