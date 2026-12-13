import React, { useEffect, useMemo, useState } from 'react';
import { IdChip } from './IdChip';
import { LocalTasksPanel, localRunningCount } from './LocalTasksPanel';
import { ServersQuickList } from './ServersQuickList';
import { RemoteControlPanel, remoteSummary } from './RemoteControlPanel';
import { AgentReplyBox } from './AgentReplyBox';
import { routeForSession, useRemoteStatus } from '../lib/remoteControl';
import { useLocalWork } from '../lib/localJobs';
import { canReleaseOnThisDevice, needsDeviceRelease } from '../lib/deviceRelease';
import {
  Activity,
  Bot,
  Clock,
  Fingerprint,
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
import { formatUnixRelative, type ResolvedLocale } from '../lib/ui-helpers';
import type {
  ConfirmationGate,
  DecisionRequestOptions,
  GateDecision,
  OrchestraAgentSession,
  OrchestraRoomSummary,
} from '../features/verification/types';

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
  locale?: ResolvedLocale;
  /** 'popover' for Desktop/Panel tray, 'sheet' for Mobile bottom sheet, 'page' for full view. */
  variant?: 'popover' | 'sheet' | 'page';
  refreshing?: boolean;
  initialTab?: SessionsHubTab;
  onRefresh?: () => Promise<void> | void;
  onSelectAgent?: (agent: OrchestraAgentSession) => void;
  onAttachConnectedSession?: (session: SessionsHubConnectedSession) => void;
  onOpenAgentsRoom?: (roomId?: string) => void;
  onOpenPendingControl?: () => void;
  /** the Servers tab's "Manage servers" (Settings -> My servers); without it the tab is not shown */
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
}

interface SurfaceBadgeInfo {
  id: string;
  labelEn: string;
  labelRu: string;
  icon: React.ReactNode;
}

/**
 * Resolves any gateway surface string into a canonical ecosystem surface badge
 * (web-panel, desktop, ios-phone, ios-ipad, ios-watch, android-phone, telegram, terminal).
 */
/** The answers a question offers (kernel params options / choices / answers), at most six, as plain text. */
export function gateOptions(gate: ConfirmationGate): string[] {
  const p = (gate.params ?? {}) as Record<string, unknown>;
  const raw = p.options ?? p.choices ?? p.answers ?? p.suggestions;
  if (!Array.isArray(raw)) return [];
  return raw
    .map((o) => (typeof o === 'string' ? o : o && typeof o === 'object' ? String((o as Record<string, unknown>).label ?? (o as Record<string, unknown>).text ?? (o as Record<string, unknown>).value ?? '') : ''))
    .map((t) => t.trim())
    .filter(Boolean)
    .slice(0, 6);
}

export function resolveEcosystemSurface(raw?: string | null): SurfaceBadgeInfo {
  const s = (raw || '').toLowerCase().trim();
  // an AI agent working through imperal-mcp (Claude Code and other agent shells)
  if (s === 'mcp' || s.includes('mcp') || s.includes('external agent') || s.includes('claude')) {
    return {
      id: 'mcp',
      labelEn: 'AI agent',
      labelRu: 'ИИ-агент',
      icon: <Bot className="h-3 w-3 shrink-0" />,
    };
  }
  if (s.includes('watch')) {
    return {
      id: 'ios-watch',
      labelEn: 'Apple Watch',
      labelRu: 'Apple Watch',
      icon: <Watch className="h-3 w-3 shrink-0" />,
    };
  }
  if (s.includes('ipad')) {
    return {
      id: 'ios-ipad',
      labelEn: 'iPad',
      labelRu: 'iPad',
      icon: <Smartphone className="h-3 w-3 shrink-0" />,
    };
  }
  if (s.includes('ios') || s.includes('iphone')) {
    return {
      id: 'ios-phone',
      labelEn: 'iPhone',
      labelRu: 'iPhone',
      icon: <Smartphone className="h-3 w-3 shrink-0" />,
    };
  }
  if (s.includes('android')) {
    return {
      id: 'android-phone',
      labelEn: 'Android',
      labelRu: 'Android',
      icon: <Smartphone className="h-3 w-3 shrink-0" />,
    };
  }
  if (s.includes('automation') || s.includes('cron') || s.includes('schedule')) {
    return {
      id: 'automation',
      labelEn: 'Automations',
      labelRu: 'Автоматизации',
      icon: <Zap className="h-3 w-3 shrink-0" />,
    };
  }
  if (s.includes('background') || s === 'job' || s.includes('marathon')) {
    return {
      id: 'background',
      labelEn: 'Background',
      labelRu: 'Фоновые',
      icon: <Layers className="h-3 w-3 shrink-0" />,
    };
  }
  if (s.includes('telegram') || s === 'tg') {
    return {
      id: 'telegram',
      labelEn: 'Telegram',
      labelRu: 'Telegram',
      icon: <Send className="h-3 w-3 shrink-0" />,
    };
  }
  if (s.includes('terminal') || s.includes('cli') || s.includes('ssh') || s.includes('code')) {
    return {
      id: 'terminal',
      labelEn: 'Terminal',
      labelRu: 'Терминал',
      icon: <Terminal className="h-3 w-3 shrink-0" />,
    };
  }
  if (s.includes('panel') || s.includes('web') || s.includes('browser')) {
    return {
      id: 'web-panel',
      labelEn: 'Web Panel',
      labelRu: 'Веб-панель',
      icon: <Globe className="h-3 w-3 shrink-0" />,
    };
  }
  if (s.includes('desktop') || s.includes('mac') || s.includes('win') || s.includes('linux')) {
    return {
      id: 'desktop',
      labelEn: 'Desktop',
      labelRu: 'Десктоп',
      icon: <Monitor className="h-3 w-3 shrink-0" />,
    };
  }
  return {
    id: s || 'desktop',
    labelEn: raw ? raw : 'Cloud OS',
    labelRu: raw ? raw : 'Cloud OS',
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
  locale = 'en',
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
}) => {
  const isRu = locale === 'ru';
  const isSheet = variant === 'sheet';
  const [activeTab, setActiveTab] = useState<SessionsHubTab>(initialTab);
  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab]);
  // agent work on this computer: waited-for commands, running tools, background jobs (owner 12-12)
  const localWork = useLocalWork(variant !== 'sheet');
  const localRunning = localRunningCount(localWork);
  // control from afar for the account: summary from the free door only
  const [remoteOpen, setRemoteOpen] = useState(false);
  // the agent card that is open (answer / see in the room)
  const [expandedAgent, setExpandedAgent] = useState<string | null>(null);
  const { status: remoteStatus } = useRemoteStatus(Boolean(onManageServers), true);
  const remoteAccountOn = Boolean(remoteStatus?.account.enabled);
  useEffect(() => {
    if (openRemoteSignal) {
      setActiveTab('agents');
      setRemoteOpen(true);
    }
  }, [openRemoteSignal]);
  const [stateFilter, setStateFilter] = useState<'all' | 'work' | 'attention'>('all');
  // where the agent works: AI agents (MCP), terminal, desktop, panel, phone, Telegram - only places that are present
  const [surfaceFilter, setSurfaceFilter] = useState<string>('all');
  const [answerDrafts, setAnswerDrafts] = useState<Record<string, string>>({});
  const [gateFeedback, setGateFeedback] = useState<Record<string, string>>({});

  const handleGateDecision = async (
    gate: ConfirmationGate,
    decision: 'approve' | 'reject' | 'answer',
    answerOverride?: string
  ) => {
    if (!onDecideConfirmation) return;
    const answerText = (answerOverride ?? answerDrafts[gate.confirmation_id] ?? '').trim();
    if (decision === 'answer' && !answerText) return;
    const res = await onDecideConfirmation(gate.confirmation_id, decision, {
      actionId: gate.action_id,
      answer: decision === 'answer' ? answerText : undefined,
      isRu,
    });
    if (res.alreadyResolved) {
      setGateFeedback((prev) => ({
        ...prev,
        [gate.confirmation_id]: isRu ? 'Уже решено на другом устройстве' : 'Already decided on another device',
      }));
    } else if (res.panelOnly) {
      setGateFeedback((prev) => ({
        ...prev,
        [gate.confirmation_id]: canReleaseOnThisDevice()
          ? isRu
            ? 'Облако пока не принимает подтверждение с этого компьютера - разреши в веб-панели'
            : 'The cloud does not take a release from this computer yet - allow it in the web panel'
          : isRu
            ? 'Это разрешается только в веб-панели'
            : 'This is allowed only in the web panel',
      }));
    } else if (!res.ok && res.error) {
      setGateFeedback((prev) => ({
        ...prev,
        [gate.confirmation_id]: res.error || 'Error',
      }));
    } else {
      setAnswerDrafts((prev) => {
        const next = { ...prev };
        delete next[gate.confirmation_id];
        return next;
      });
    }
  };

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
    ? isRu
      ? 'Подключено'
      : 'Connected'
    : connection.state === 'offline'
      ? isRu
        ? 'Нет связи'
        : 'Offline'
      : connection.state === 'degraded'
        ? isRu
          ? 'Нестабильно'
          : 'Degraded'
        : connection.state === 'connecting'
          ? isRu
            ? 'Подключение…'
            : 'Connecting…'
          : isRu
            ? 'Подключено'
            : 'Connected';

  const getAgentStateMeta = (state: OrchestraAgentSession['state']) => {
    switch (state) {
      case 'work':
        return {
          label: isRu ? 'Работает' : 'Working',
          dot: 'status-dot-work',
          pill: 'bg-[var(--imp-color-success)]/12 text-[var(--imp-color-success)] border-[var(--imp-color-success)]/30',
        };
      case 'wait':
        return {
          label: isRu ? 'Ждёт вас' : 'Needs you',
          dot: 'status-dot-wait',
          pill: 'bg-[var(--imp-color-warning)]/14 text-[var(--imp-color-warning)] border-[var(--imp-color-warning)]/35',
        };
      case 'fail':
        return {
          label: isRu ? 'Ошибка' : 'Error',
          dot: 'status-dot-fail',
          pill: 'bg-[var(--imp-color-danger)]/14 text-[var(--imp-color-danger)] border-[var(--imp-color-danger)]/35',
        };
      default:
        return {
          label: isRu ? 'Ожидание' : 'Idle',
          dot: 'status-dot-idle',
          pill: 'bg-[var(--imp-color-surface-2)] text-[var(--imp-color-text-muted)] border-[var(--imp-color-border-subtle)]',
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
          <span className="h-8 w-8 rounded-[var(--imp-radius-md)] inline-flex items-center justify-center shrink-0 bg-[var(--imp-color-primary)]/14 text-[var(--imp-color-primary)]">
            <Activity className="h-4 w-4" />
          </span>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span className="font-semibold text-[13px] text-[var(--imp-color-text)] truncate">
                {isRu ? 'Активность' : 'Activity'}
              </span>
              {totalWorkingCount > 0 && (
                <span className="inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] font-semibold bg-[var(--imp-color-primary)]/14 text-[var(--imp-color-primary)] shrink-0">
                  <span className="status-dot status-dot-work" />
                  <span>{totalWorkingCount}</span>
                </span>
              )}
            </div>
            <div className="text-[11px] text-[var(--imp-color-text-muted)] truncate">
              {attentionAgentsCount > 0
                ? isRu
                  ? `${attentionAgentsCount} ждут вашего ответа`
                  : `${attentionAgentsCount} awaiting your input`
                : isRu
                  ? 'Живые агенты, комнаты и процессы'
                  : 'Live agents, tandem rooms & tasks'}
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
            } rounded-[var(--imp-radius-md)] border border-[var(--imp-color-border-subtle)] bg-[var(--imp-color-surface-0)] text-[var(--imp-color-text-muted)] hover:text-[var(--imp-color-text)] inline-flex items-center justify-center transition-colors shrink-0`}
            title={isRu ? 'Обновить статус' : 'Refresh status'}
            aria-label={isRu ? 'Обновить статус' : 'Refresh status'}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
          </button>
        )}
      </div>

      {/* Compact Imperal Cloud OS Connection Strip */}
      {connection && (
        <div
          data-testid="sessions-hub-connection-card"
          className="rounded-[var(--imp-radius-md)] border border-[var(--imp-color-border-subtle)] bg-[var(--imp-color-surface-0)] px-3 py-2 flex items-center justify-between gap-2 min-w-0"
        >
          <div className="flex items-center gap-2 min-w-0">
            {connection.state === 'offline' ? (
              <WifiOff className="h-3.5 w-3.5 text-[var(--imp-color-danger)] shrink-0" />
            ) : (
              <Wifi className="h-3.5 w-3.5 text-[var(--imp-color-success)] shrink-0" />
            )}
            <div className="min-w-0">
              <div className="text-[11px] font-medium text-[var(--imp-color-text)] truncate">
                Imperal Cloud OS
              </div>
              <div className="text-[10px] font-mono text-[var(--imp-color-text-subtle)] truncate">
                {connection.gatewayUrl}
              </div>
            </div>
          </div>
          <span
            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium shrink-0 ${
              connection.state === 'offline'
                ? 'bg-[var(--imp-color-danger)]/12 text-[var(--imp-color-danger)]'
                : connection.state === 'degraded' || connection.state === 'connecting'
                  ? 'bg-[var(--imp-color-warning)]/14 text-[var(--imp-color-warning)]'
                  : 'bg-[var(--imp-color-success)]/12 text-[var(--imp-color-success)]'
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
        aria-label={isRu ? 'Разделы сессий и активности' : 'Sessions and activity sections'}
        className={`grid ${onManageServers ? 'grid-cols-4' : 'grid-cols-3'} gap-1 rounded-[var(--imp-radius-md)] bg-[var(--imp-color-surface-0)] border border-[var(--imp-color-border-subtle)] p-1`}
      >
        {(
          [
            {
              id: 'agents' as const,
              icon: <Bot className="h-3.5 w-3.5 shrink-0" />,
              label: isRu ? 'Агенты' : 'Agents',
              badge: totalLiveSessions,
              alert: attentionAgentsCount > 0,
            },
            {
              id: 'rooms' as const,
              icon: <Users className="h-3.5 w-3.5 shrink-0" />,
              label: isRu ? 'Комнаты' : 'Rooms',
              badge: rooms.length,
              alert: rooms.some((r) => (r.attention ?? 0) > 0),
            },
            {
              id: 'tasks' as const,
              icon: <Layers className="h-3.5 w-3.5 shrink-0" />,
              label: isRu ? 'Задачи' : 'Tasks',
              badge: localRunning + (runningTasksCount || backgroundTasks.length),
              alert: localWork.held.length > 0,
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
              } rounded-[var(--imp-radius-sm)] ${onManageServers ? 'px-1 gap-0.5' : 'px-2 gap-1'} py-1 text-[11px] font-medium inline-flex items-center justify-center transition-colors min-w-0 ${
                active
                  ? 'bg-[var(--imp-color-surface-card)] text-[var(--imp-color-text)] shadow-xs border border-[var(--imp-color-border-subtle)]'
                  : 'text-[var(--imp-color-text-muted)] hover:text-[var(--imp-color-text)]'
              }`}
            >
              <span className={active ? 'text-[var(--imp-color-primary)]' : ''}>{tab.icon}</span>
              <span className="truncate">{tab.label}</span>
              {tab.badge > 0 && (
                <span
                  className={`min-w-[16px] h-[16px] px-1 rounded-full text-[9px] font-mono font-bold inline-flex items-center justify-center ${
                    tab.alert
                      ? 'bg-[var(--imp-color-warning)] text-[var(--imp-color-surface-0)]'
                      : active
                        ? 'bg-[var(--imp-color-primary)]/16 text-[var(--imp-color-primary)]'
                        : 'bg-[var(--imp-color-surface-2)] text-[var(--imp-color-text)]'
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
            <div className="rounded-[var(--imp-radius-md)] border border-[var(--imp-color-border-subtle)] bg-[var(--imp-color-surface-0)] px-3 py-2 flex flex-col gap-2 min-w-0">
              <div className="flex items-center gap-2 min-w-0">
                <Radio className={`h-3.5 w-3.5 shrink-0 ${remoteAccountOn ? 'text-emerald-500' : 'text-[var(--imp-color-text-muted)]'}`} />
                <span className="text-[11px] text-[var(--imp-color-text)] truncate flex-1">
                  {isRu ? 'Удалённое управление: ' : 'Remote control: '}
                  <span className="font-medium">{remoteStatus ? remoteSummary(remoteStatus.account, isRu) : isRu ? 'настроить' : 'set up'}</span>
                </span>
                <button
                  type="button"
                  onClick={() => setRemoteOpen((v) => !v)}
                  className="shrink-0 rounded-md border border-[var(--imp-color-border-subtle)] px-2 py-0.5 text-[10px] font-medium text-[var(--imp-color-text)] hover:border-[var(--imp-color-primary)]"
                  title={isRu ? 'Удалённое управление всеми сессиями: Telegram, веб-панель' : 'Remote control of every session: Telegram, web panel'}
                >
                  {remoteOpen ? (isRu ? 'Скрыть' : 'Hide') : isRu ? 'Настроить' : 'Set up'}
                </button>
              </div>
              {remoteOpen && <RemoteControlPanel isRu={isRu} compact onDone={() => setRemoteOpen(false)} />}
            </div>
          )}

          {/* Quick State Filter Strip */}
          {totalLiveSessions > 0 && (
            <div className="flex items-center gap-1 flex-wrap">
              {(
                [
                  ['all', isRu ? `Все (${totalLiveSessions})` : `All (${totalLiveSessions})`],
                  [
                    'work',
                    isRu ? `В работе (${totalWorkingCount})` : `Working (${totalWorkingCount})`,
                  ],
                  [
                    'attention',
                    isRu
                      ? `Внимание (${attentionAgentsCount})`
                      : `Attention (${attentionAgentsCount})`,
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
                    } rounded-full text-[10px] font-medium border transition-colors ${
                      active
                        ? 'border-[var(--imp-color-primary)] bg-[var(--imp-color-primary)]/14 text-[var(--imp-color-text)]'
                        : 'border-[var(--imp-color-border-subtle)] bg-[var(--imp-color-surface-0)] text-[var(--imp-color-text-muted)] hover:text-[var(--imp-color-text)]'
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
                className={`min-h-[22px] px-2 rounded-md text-[10px] font-medium border transition-colors ${
                  surfaceFilter === 'all'
                    ? 'border-[var(--imp-color-primary)] bg-[var(--imp-color-primary)]/14 text-[var(--imp-color-text)]'
                    : 'border-[var(--imp-color-border-subtle)] text-[var(--imp-color-text-muted)] hover:text-[var(--imp-color-text)]'
                }`}
                title={isRu ? 'Агенты на всех местах' : 'Agents everywhere'}
              >
                {isRu ? 'Везде' : 'Everywhere'}
              </button>
              {surfaceCounts.map(({ info, n }) => (
                <button
                  key={info.id}
                  type="button"
                  onClick={() => setSurfaceFilter(surfaceFilter === info.id ? 'all' : info.id)}
                  title={isRu ? `Только: ${info.labelRu}` : `Only: ${info.labelEn}`}
                  className={`min-h-[22px] px-1.5 rounded-md text-[10px] font-medium border inline-flex items-center gap-1 transition-colors ${
                    surfaceFilter === info.id
                      ? 'border-[var(--imp-color-primary)] bg-[var(--imp-color-primary)]/14 text-[var(--imp-color-text)]'
                      : 'border-[var(--imp-color-border-subtle)] text-[var(--imp-color-text-muted)] hover:text-[var(--imp-color-text)]'
                  }`}
                >
                  <span className="text-[var(--imp-color-primary)]">{info.icon}</span>
                  {isRu ? info.labelRu : info.labelEn}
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
              <div className="px-0.5 text-[10px] font-semibold uppercase tracking-wider text-[var(--imp-color-warning)] flex items-center justify-between gap-1">
                <span className="inline-flex items-center gap-1">
                  <AlertTriangle className="h-3 w-3 shrink-0" />
                  <span>{isRu ? 'Ожидают решения' : 'Pending decisions'}</span>
                </span>
                <span className="font-mono">{pendingConfirmations.length}</span>
              </div>
              {pendingConfirmations.slice(0, 4).map((gate) => {
                const isBusy = pendingGateId === gate.confirmation_id;
                const feedback = gateFeedback[gate.confirmation_id];
                const isQuestionGate =
                  gate.kind === 'question' ||
                  gate.kind === 'answer' ||
                  gate.kind === 'input';
                return (
                  <div
                    key={gate.confirmation_id}
                    data-testid={`sessions-hub-decision-card-${gate.confirmation_id}`}
                    className="rounded-[var(--imp-radius-md)] border border-[var(--imp-color-warning)]/40 bg-[var(--imp-color-warning)]/8 px-3 py-2 flex flex-col gap-1.5"
                  >
                    <div className="flex items-start justify-between gap-2 min-w-0">
                      <div className="min-w-0 flex-1">
                        <div className="text-[11px] font-semibold text-[var(--imp-color-text)] truncate">
                          {gate.action}
                        </div>
                        {gate.summary && (
                          <div className="text-[10px] text-[var(--imp-color-text-muted)] line-clamp-2 mt-0.5">
                            {gate.summary}
                          </div>
                        )}
                      </div>
                      {gate.app_id && (
                        <span className="shrink-0 rounded bg-[var(--imp-color-surface-card)] border border-[var(--imp-color-border-subtle)] px-1.5 py-0.5 text-[9px] font-mono text-[var(--imp-color-text-muted)]">
                          {gate.app_id}
                        </span>
                      )}
                    </div>

                    {feedback && (
                      <div className="text-[10px] text-[var(--imp-color-warning)]">
                        {feedback}
                      </div>
                    )}

                    {gate.human_only && gate.requires_panel_release && !canReleaseOnThisDevice() ? (
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[10px] text-[var(--imp-color-text-muted)]">
                          {isRu ? 'Подтверждается в веб-панели' : 'Web Panel release required'}
                        </span>
                        {onOpenPendingControl && (
                          <button
                            type="button"
                            onClick={onOpenPendingControl}
                            className="px-2 py-1 rounded-[var(--imp-radius-sm)] border border-[var(--imp-color-primary)]/40 bg-[var(--imp-color-primary)]/12 text-[var(--imp-color-primary)] text-[10px] font-semibold"
                          >
                            {isRu ? 'Открыть' : 'Open'}
                          </button>
                        )}
                      </div>
                    ) : (
                      <div className="flex flex-col gap-1.5">
                        {/* the answers the agent offered, as buttons (owner 12-13) */}
                        {isQuestionGate && gateOptions(gate).length > 0 && (
                          <div className="flex flex-wrap gap-1">
                            {gateOptions(gate).map((opt) => (
                              <button
                                key={opt}
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleGateDecision(gate, 'answer', opt)}
                                className="px-2 py-0.5 rounded-md border border-[var(--imp-color-primary)]/40 bg-[var(--imp-color-primary)]/10 text-[10px] font-medium text-[var(--imp-color-text)] hover:bg-[var(--imp-color-primary)]/20 disabled:opacity-50"
                                title={isRu ? `Ответить: «${opt}»` : `Answer: "${opt}"`}
                              >
                                {opt}
                              </button>
                            ))}
                          </div>
                        )}
                        {isQuestionGate && (
                          <div className="flex items-center gap-1">
                            <input
                              type="text"
                              value={answerDrafts[gate.confirmation_id] || ''}
                              onChange={(e) =>
                                setAnswerDrafts((prev) => ({
                                  ...prev,
                                  [gate.confirmation_id]: e.target.value,
                                }))
                              }
                              placeholder={isRu ? 'Введите ответ…' : 'Type answer…'}
                              className="flex-1 min-w-0 rounded-[var(--imp-radius-sm)] border border-[var(--imp-color-border-subtle)] bg-[var(--imp-color-surface-0)] px-2 py-1 text-[11px] text-[var(--imp-color-text)]"
                            />
                            <button
                              type="button"
                              disabled={isBusy || !(answerDrafts[gate.confirmation_id] || '').trim()}
                              onClick={() => void handleGateDecision(gate, 'answer')}
                              className="px-2 py-1 rounded-[var(--imp-radius-sm)] bg-[var(--imp-color-primary)] text-[var(--imp-color-text-on-primary)] text-[10px] font-semibold disabled:opacity-50"
                            >
                              {isRu ? 'Ответить' : 'Answer'}
                            </button>
                          </div>
                        )}
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            data-testid={`decision-approve-${gate.confirmation_id}`}
                            disabled={isBusy}
                            onClick={() => void handleGateDecision(gate, 'approve')}
                            className="flex-1 px-2 py-1 rounded-[var(--imp-radius-sm)] bg-[var(--imp-color-success)]/18 border border-[var(--imp-color-success)]/40 text-[var(--imp-color-success)] text-[10px] font-semibold hover:bg-[var(--imp-color-success)]/25 disabled:opacity-50"
                          >
                            {needsDeviceRelease(gate) && canReleaseOnThisDevice() ? (
                              <span className="inline-flex items-center gap-1" title={isRu ? 'Подтвердишь пальцем (Touch ID) или паролем Mac' : 'Confirm with Touch ID or the Mac password'}>
                                <Fingerprint className="h-3 w-3" />
                                {isRu ? 'Одобрить с Touch ID' : 'Allow with Touch ID'}
                              </span>
                            ) : isRu ? (
                              'Одобрить'
                            ) : (
                              'Approve'
                            )}
                          </button>
                          <button
                            type="button"
                            data-testid={`decision-reject-${gate.confirmation_id}`}
                            disabled={isBusy}
                            onClick={() => void handleGateDecision(gate, 'reject')}
                            className="flex-1 px-2 py-1 rounded-[var(--imp-radius-sm)] bg-[var(--imp-color-danger)]/14 border border-[var(--imp-color-danger)]/35 text-[var(--imp-color-danger)] text-[10px] font-semibold hover:bg-[var(--imp-color-danger)]/22 disabled:opacity-50"
                          >
                            {isRu ? 'Отклонить' : 'Reject'}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {/* Live Orchestra & Multi-Surface Agent Sessions */}
          {sortedAgents.length === 0 && visibleConnectedSessions.length === 0 ? (
            <div className="rounded-[var(--imp-radius-md)] border border-dashed border-[var(--imp-color-border-subtle)] bg-[var(--imp-color-surface-0)]/60 px-3 py-5 text-center flex flex-col items-center gap-1.5">
              <Sparkles className="h-5 w-5 text-[var(--imp-color-primary)]/80" />
              <div className="font-medium text-[var(--imp-color-text)]">
                {agents.length === 0
                  ? isRu ? 'Нет активных сессий агентов' : 'No live agent sessions'
                  : stateFilter === 'work'
                    ? isRu ? 'Сейчас никто не работает' : 'Nobody is working right now'
                    : stateFilter === 'attention'
                      ? isRu ? 'Никто не ждёт тебя' : 'Nobody is waiting on you'
                      : isRu ? 'Здесь по этому фильтру никого' : 'Nobody here for this filter'}
              </div>
              <div className="text-[11px] text-[var(--imp-color-text-muted)] max-w-[260px]">
                {agents.length === 0
                  ? isRu
                    ? 'Запущенные агенты в Desktop, Terminal, Web Panel, iPhone или Telegram появятся здесь в реальном времени.'
                    : 'Active agents running on Desktop, Terminal, Web Panel, iPhone, or Telegram appear here live.'
                  : isRu
                    ? `Всего агентов: ${agents.length}. Сними фильтр, чтобы увидеть всех.`
                    : `${agents.length} agents in all. Clear the filter to see everyone.`}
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
                    title={isRu ? 'Нажми, чтобы ответить агенту или открыть его в комнате' : 'Click to answer the agent or open it in the room'}
                    onClick={() => setExpandedAgent((cur) => (cur === agent.id ? null : agent.id))}
                    className={`w-full text-left rounded-[var(--imp-radius-md)] border border-[var(--imp-color-border-subtle)] bg-[var(--imp-color-surface-0)] hover:border-[var(--imp-color-primary)]/45 px-3 py-2.5 flex flex-col gap-1.5 transition-colors min-w-0 ${
                      isSheet ? 'min-h-[56px]' : ''
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2 min-w-0">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className={`status-dot shrink-0 ${st.dot}`} />
                          {isAiAgent && <Bot className="h-3.5 w-3.5 shrink-0 text-[var(--imp-color-primary)]" />}
                          <span className="font-semibold text-[var(--imp-color-text)] truncate text-[12px]">
                            {agent.title || agent.name || (isAiAgent ? (isRu ? `ИИ-агент …${agent.id.slice(-6)}` : `AI agent …${agent.id.slice(-6)}`) : agent.id)}
                          </span>
                        </div>
                        <IdChip id={agent.id} isRu={isRu} className="mt-1" />
                        {agent.task && (
                          <div className="text-[11px] text-[var(--imp-color-text-muted)] line-clamp-2 mt-0.5 leading-snug">
                            {agent.task}
                          </div>
                        )}
                      </div>
                      <span
                        className={`shrink-0 inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full border text-[10px] font-medium ${st.pill}`}
                      >
                        {st.label}
                      </span>
                    </div>

                    {/* Ecosystem Surface Badge + Room + Project + Relative Time */}
                    <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-[var(--imp-color-text-muted)]">
                      <span
                        data-testid={`agent-surface-badge-${surface.id}`}
                        className="inline-flex items-center gap-1 rounded-md border border-[var(--imp-color-border-subtle)] bg-[var(--imp-color-surface-card)] px-1.5 py-0.5 font-medium text-[var(--imp-color-text)]"
                      >
                        <span className="text-[var(--imp-color-primary)]">{surface.icon}</span>
                        <span>{isRu ? surface.labelRu : surface.labelEn}</span>
                      </span>

                      {(() => {
                        // remote control at a glance (owner 12-13): only for a coding session the gateway knows
                        if (!remoteStatus?.tabs.some((t) => t.session_id === agent.id)) return null;
                        const route = routeForSession(remoteStatus, agent.id);
                        if (!route?.enabled || !route.places.length) return null;
                        return (
                          <span
                            className="inline-flex items-center gap-1 rounded-md border border-emerald-500/40 bg-emerald-500/10 px-1.5 py-0.5 font-medium text-emerald-500"
                            title={isRu ? `Удалённое управление включено: ${remoteSummary(route, true)}` : `Remote control is on: ${remoteSummary(route, false)}`}
                          >
                            <Radio className="h-2.5 w-2.5" />
                            {remoteSummary(route, isRu)}
                          </span>
                        );
                      })()}

                      {agent.roomName && (
                        <span className="inline-flex items-center gap-1 rounded-md bg-[var(--imp-color-primary)]/10 text-[var(--imp-color-primary)] px-1.5 py-0.5 font-medium">
                          <Users className="h-2.5 w-2.5" />
                          <span className="truncate max-w-[110px]">{agent.roomName}</span>
                        </span>
                      )}

                      {agent.project && (
                        <span className="font-mono text-[var(--imp-color-text-subtle)] truncate max-w-[130px]">
                          {agent.project}
                        </span>
                      )}

                      {agent.updatedAt && (
                        <span className="ml-auto inline-flex items-center gap-0.5 text-[var(--imp-color-text-subtle)]">
                          <Clock className="h-2.5 w-2.5" />
                          <span>{formatUnixRelative(agent.updatedAt, locale)}</span>
                        </span>
                      )}
                    </div>

                    {/* Need Attention Prompt */}
                    {agent.need && (
                      <div className="rounded-lg border border-[var(--imp-color-warning)]/35 bg-[var(--imp-color-warning)]/10 px-2 py-1 text-[10px] text-[var(--imp-color-warning)] flex items-start gap-1.5">
                        <AlertTriangle className="h-3 w-3 shrink-0 mt-0.5" />
                        <span className="leading-snug">{agent.need}</span>
                      </div>
                    )}

                    {/* Progress Strip */}
                    {progressPct !== null && (
                      <div className="flex items-center gap-2 mt-0.5">
                        <div className="flex-1 h-1.5 rounded-full bg-[var(--imp-color-surface-2)] overflow-hidden">
                          <div
                            className="h-full bg-[var(--imp-color-primary)] transition-all"
                            style={{ width: `${progressPct}%` }}
                          />
                        </div>
                        <span className="text-[9px] font-mono tabular-nums text-[var(--imp-color-text-subtle)] shrink-0">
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
                          ? 'border-[var(--imp-color-warning)]/30 bg-[var(--imp-color-warning)]/5'
                          : 'border-[var(--imp-color-border-subtle)] bg-[var(--imp-color-surface-0)]'
                      }`}
                    >
                      <AgentReplyBox sessionId={agent.id} isRu={isRu} />
                      {onSelectAgent && (
                        <button
                          type="button"
                          onClick={() => onSelectAgent(agent)}
                          className="self-end inline-flex items-center gap-1 rounded-md border border-[var(--imp-color-border-subtle)] px-2 py-0.5 text-[10px] font-medium text-[var(--imp-color-text)] hover:border-[var(--imp-color-primary)]"
                          title={isRu ? 'Открыть этого агента в комнате агентов' : 'Open this agent in the Agents Room'}
                        >
                          <Users className="h-3 w-3 text-[var(--imp-color-primary)]" />
                          {isRu ? 'Открыть в комнате' : 'See in the room'}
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
                  <div className="px-0.5 text-[10px] font-semibold uppercase tracking-wider text-[var(--imp-color-text-subtle)] flex items-center gap-1">
                    <Radio className="h-3 w-3 text-[var(--imp-color-primary)]" />
                    <span>{isRu ? 'Подключённые CLI / Удалённые сессии' : 'Connected CLI & Remote Sessions'}</span>
                  </div>
                  {visibleConnectedSessions.map((sess) => {
                    const surf = resolveEcosystemSurface(sess.surface || sess.kind || 'terminal');
                    return (
                      <div
                        key={sess.id}
                        data-testid={`sessions-hub-connected-${sess.id}`}
                        className="rounded-[var(--imp-radius-md)] border border-[var(--imp-color-border-subtle)] bg-[var(--imp-color-surface-0)] px-3 py-2 flex items-center justify-between gap-2 min-w-0"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span
                              className={`status-dot shrink-0 ${
                                sess.terminal_online !== false ? 'status-dot-work' : 'status-dot-idle'
                              }`}
                            />
                            <span className="font-medium text-[var(--imp-color-text)] truncate">
                              {sess.title || sess.repo_key || sess.id}
                            </span>
                          </div>
                          <div className="mt-1 flex items-center gap-1.5 text-[10px] text-[var(--imp-color-text-muted)]">
                            <span className="inline-flex items-center gap-1 rounded bg-[var(--imp-color-surface-card)] border border-[var(--imp-color-border-subtle)] px-1.5 py-0.5 text-[var(--imp-color-text)]">
                              <span className="text-[var(--imp-color-primary)]">{surf.icon}</span>
                              <span>{isRu ? surf.labelRu : surf.labelEn}</span>
                            </span>
                            {sess.repo_key && (
                              <span className="font-mono text-[var(--imp-color-text-subtle)] truncate">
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
                            } rounded-[var(--imp-radius-sm)] border border-[var(--imp-color-primary)]/40 bg-[var(--imp-color-primary)]/10 text-[var(--imp-color-primary)] text-[11px] font-medium hover:bg-[var(--imp-color-primary)]/18 transition-colors shrink-0`}
                          >
                            {isRu ? 'Открыть' : 'Attach'}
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
            <div className="rounded-[var(--imp-radius-md)] border border-dashed border-[var(--imp-color-border-subtle)] bg-[var(--imp-color-surface-0)]/60 px-3 py-5 text-center flex flex-col items-center gap-1.5">
              <Users className="h-5 w-5 text-[var(--imp-color-primary)]/80" />
              <div className="font-medium text-[var(--imp-color-text)]">
                {isRu ? 'Комнаты Tandem пока пусты' : 'No active Tandem Rooms'}
              </div>
              <div className="text-[11px] text-[var(--imp-color-text-muted)] max-w-[260px]">
                {isRu
                  ? 'Объединяйте агентов в команды с ролями (Мастер, Ведущий, Проверяющий) в разделе Комната Агентов.'
                  : 'Group agents into coordinated rooms with Master, Lead, and Reviewer roles.'}
              </div>
            </div>
          ) : (
            <div className="flex flex-col gap-1.5 max-h-[280px] overflow-y-auto pr-0.5">
              {rooms.map((room) => {
                const stateDot = (st: string) =>
                  st === 'work' ? 'bg-emerald-400' : st === 'wait' ? 'bg-amber-400' : st === 'fail' ? 'bg-red-400' : 'bg-[var(--imp-color-text-subtle)]';
                const since = room.last_activity
                  ? (() => {
                      const sec = Math.max(0, Math.floor(Date.now() / 1000 - (room.last_activity > 1e12 ? room.last_activity / 1000 : room.last_activity)));
                      if (sec < 60) return isRu ? 'только что' : 'just now';
                      if (sec < 3600) return isRu ? `${Math.floor(sec / 60)} мин назад` : `${Math.floor(sec / 60)} min ago`;
                      if (sec < 86400) return isRu ? `${Math.floor(sec / 3600)} ч назад` : `${Math.floor(sec / 3600)} h ago`;
                      return isRu ? `${Math.floor(sec / 86400)} д назад` : `${Math.floor(sec / 86400)} d ago`;
                    })()
                  : '';
                return (
                  <button
                    key={room.id}
                    type="button"
                    onClick={() => onOpenAgentsRoom?.(room.id)}
                    title={isRu ? 'Открыть эту комнату в разделе агентов' : 'Open this room in Agents'}
                    className={`w-full text-left rounded-[var(--imp-radius-md)] border border-[var(--imp-color-border-subtle)] bg-[var(--imp-color-surface-0)] hover:border-[var(--imp-color-primary)]/45 px-3 py-2.5 flex flex-col gap-1.5 transition-colors ${
                      isSheet ? 'min-h-[52px]' : ''
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 min-w-0">
                      <div className="min-w-0">
                        <div className="font-semibold text-[var(--imp-color-text)] truncate">{room.name || room.id}</div>
                        {room.goal && <div className="text-[11px] text-[var(--imp-color-text-muted)] truncate mt-0.5">{room.goal}</div>}
                      </div>
                      <span className="shrink-0 inline-flex items-center gap-1 rounded-full bg-[var(--imp-color-surface-2)] px-2 py-0.5 text-[10px] font-mono text-[var(--imp-color-text)]">
                        <Users className="h-2.5 w-2.5 text-[var(--imp-color-primary)]" />
                        <span>{room.member_count ?? 0}</span>
                      </span>
                    </div>
                    {(room.members?.length ?? 0) > 0 && (
                      <div className="flex flex-col gap-0.5">
                        {room.members!.slice(0, 5).map((m) => (
                          <div key={m.session} className="flex items-center gap-1.5 text-[11px] min-w-0">
                            <span className={`h-1.5 w-1.5 rounded-full shrink-0 ${stateDot(m.state)}`} />
                            <span className="text-[var(--imp-color-text)] truncate max-w-[120px]">{m.name}</span>
                            <span className="text-[var(--imp-color-text-subtle)] shrink-0">· {m.role}</span>
                            {m.task && <span className="text-[var(--imp-color-text-muted)] truncate">· {m.task}</span>}
                          </div>
                        ))}
                        {(room.members!.length > 5) && (
                          <div className="text-[10px] text-[var(--imp-color-text-subtle)]">
                            {isRu ? `и ещё ${room.members!.length - 5}` : `and ${room.members!.length - 5} more`}
                          </div>
                        )}
                      </div>
                    )}
                    <div className="flex items-center gap-2 text-[10px] text-[var(--imp-color-text-muted)]">
                      {(room.working ?? 0) > 0 && <span className="text-emerald-400">{isRu ? `работают: ${room.working}` : `working: ${room.working}`}</span>}
                      {(room.attention ?? 0) > 0 && <span className="text-amber-400">{isRu ? `ждут тебя или упали: ${room.attention}` : `waiting or failed: ${room.attention}`}</span>}
                      {!room.working && !room.attention && <span>{isRu ? 'сейчас тихо' : 'quiet now'}</span>}
                      {since && <span className="ml-auto">{isRu ? `движение: ${since}` : `last move: ${since}`}</span>}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      {activeTab === 'servers' && onManageServers && <ServersQuickList isRu={isRu} onManage={onManageServers} />}

      {activeTab === 'tasks' && (
        <LocalTasksPanel
          work={localWork}
          cloud={backgroundTasks}
          agents={agents}
          isRu={isRu}
          onOpenAgent={onSelectAgent}
        />
      )}

      {/* Footer Quick Navigation - only where it belongs (agents and rooms) */}
      {(activeTab === 'agents' || activeTab === 'rooms') && (onOpenAgentsRoom || onOpenPendingControl) && (
        <div
          className={`grid gap-1.5 pt-1 border-t border-[var(--imp-color-border-subtle)] ${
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
              } rounded-[var(--imp-radius-md)] border border-[var(--imp-color-border-subtle)] bg-[var(--imp-color-surface-0)] hover:bg-[var(--imp-color-surface-2)] px-2 text-[11px] font-medium text-[var(--imp-color-text)] inline-flex items-center justify-center gap-1.5 transition-colors`}
            >
              <Bot className="h-3.5 w-3.5 text-[var(--imp-color-primary)] shrink-0" />
              <span className="truncate">{isRu ? 'Комната агентов' : 'Agents Room'}</span>
            </button>
          )}
          {onOpenPendingControl && (
            <button
              type="button"
              data-testid="sessions-hub-open-pending-btn"
              onClick={onOpenPendingControl}
              className={`${
                isSheet ? 'min-h-[44px]' : 'min-h-[32px]'
              } rounded-[var(--imp-radius-md)] border border-[var(--imp-color-border-subtle)] bg-[var(--imp-color-surface-0)] hover:bg-[var(--imp-color-surface-2)] px-2 text-[11px] font-medium text-[var(--imp-color-text)] inline-flex items-center justify-center gap-1.5 transition-colors`}
            >
              <AlertTriangle
                className={`h-3.5 w-3.5 shrink-0 ${
                  pendingAttentionCount > 0 || attentionAgentsCount > 0
                    ? 'text-[var(--imp-color-warning)]'
                    : 'text-[var(--imp-color-primary)]'
                }`}
              />
              <span className="truncate">
                {isRu ? 'Ждёт решения' : 'Action Queue'}
              </span>
              {pendingAttentionCount + attentionAgentsCount > 0 && (
                <span className="min-w-[16px] h-[16px] px-1 rounded-full bg-[var(--imp-color-warning)]/20 text-[var(--imp-color-warning)] text-[10px] font-mono font-bold inline-flex items-center justify-center leading-none shrink-0">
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
