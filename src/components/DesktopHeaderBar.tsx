import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AGENT_MODEL_TIER_ORDER, agentModelTierLook } from '../features/code/codeCommands';
import { securitySettingsUrl } from '../lib/panelLinks';
import { lookupDeviceCode } from '../features/verification/deviceLookup';
import { canReleaseOnThisDevice } from '../lib/deviceRelease';
import { useExclusivePopover } from '@imperal/ui-kit/work';
import { useAppVersionCheck } from './AppVersionChip';
import {
  ChevronDown,
  Coins,
  KeyRound,
  Sparkles,
  CreditCard,
  HelpCircle,
  Laptop,
  LogOut,
  Menu,
  Moon,
  Plus,
  RefreshCw,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  Sun,
  WifiOff,
} from 'lucide-react';
import { api, ApiRequestError, isAdminUser } from '../lib/api';
import { invokeCommand, isTauriEnvironment, listenEvent, openExternalUrl } from '../lib/bridge';
import { useConnectivity } from '../lib/connectivity';
import { useLocalWork } from '../lib/localJobs';
import { localRunningCount } from './LocalTasksPanel';
import { isPreviewRuntime, useI18n } from '../lib/ui-helpers';
import { useAppUpdater } from '../lib/updater';
import { buildCloudByollmModelsPayload, getProviderMeta, isOwnKeyActive, normalizeCloudByollmConfig } from '@imperal/ui-kit/work';
import { useLiveCenter } from '../features/verification/LiveCenter';
import { SIGN_IN_NOTIFICATION_KIND } from '../features/verification/useVerificationCenter';
import { WEBBEE_NOTIFICATION_CLICK_EVENT, type NotificationClickTarget } from '../lib/notifications';
import type { ByollmSlotKey, CloudByollmConfig, CloudByollmModelItem } from '@imperal/ui-kit/work';
import { WebbeeLogo } from '@imperal/ui-kit/shell';
import { type ByollmQuickChanges, type ByollmQuickTestResult } from '@imperal/ui-kit/work';
import { DESKTOP_NAV_ITEMS, useDesktopShell } from '@imperal/ui-kit/shell';
import { UnifiedSecurityCenter } from '@imperal/ui-kit/work';
import { IncomingSharesPanel } from './IncomingSharesPanel';
import { NotificationBell } from '@imperal/ui-kit/shell';
import { desktopBellSource } from '../lib/bellSource';
import { requestOpenAgentsTarget } from '../lib/agentsNavigation';
import { requestOpenAgentChat } from '../lib/openAgentRequest';
import { UnifiedSessionsHubDesktop } from './UnifiedSessionsHubDesktop';
import { buildTrayAgentsPayload, useLocalMachineContext } from '../lib/liveAgents';
import { useLocalAgentSessionIds } from '../features/conversations/agentSessionsStore';
import { HeaderBar } from '@imperal/ui-kit/shell';
import { ByollmQuickControlDesktop } from './ByollmQuickControlDesktop';
import { type SessionsHubBackgroundTask, type SessionsHubTab, type SessionsHubConnectedSession } from '@imperal/ui-kit/work';
import { currentLocale, tx } from '../lib/i18n';
import { Button, CountBadge, IconButton, Menu as KitMenu, type MenuEntry } from '@imperal/ui-kit/controls';

type OpenMenuKind = 'app' | 'byollm' | 'sessions' | 'security' | 'tray' | 'bell' | null;

const PREVIEW_CLOUD_BYOLLM: CloudByollmConfig = normalizeCloudByollmConfig({
  enabled: true,
  fallback_mode: 'platform',
  providers: {
    openrouter: {
      has_key: true,
      key_hint: 'sk-or-v1-...9f4a',
      auth_mode: 'oauth',
      base_url: 'https://openrouter.ai/api/v1',
      models_count: 214,
    },
    anthropic: {
      has_key: true,
      key_hint: 'sk-ant-...31c8',
      auth_mode: 'api_key',
      base_url: 'https://api.anthropic.com',
      models_count: 8,
    },
  },
  models: {
    main_model: {
      provider: 'openrouter',
      model: 'anthropic/claude-sonnet-4',
      reasoning_effort: 'auto',
      verified: true,
    },
    fast_model: {
      provider: 'openrouter',
      model: 'google/gemini-2.5-flash',
      reasoning_effort: 'off',
      verified: true,
    },
    reasoning_model: {
      provider: 'openrouter',
      model: 'openai/o3-mini',
      reasoning_effort: 'high',
      verified: true,
    },
    answer_checker: {
      mode: 'platform',
      provider: '',
      model: '',
      reasoning_effort: 'auto',
      verified_structured_output: true,
    },
  },
});

const PREVIEW_SLOT_MODELS: CloudByollmModelItem[] = [
  {
    id: 'anthropic/claude-sonnet-4',
    name: 'Claude Sonnet 4',
    provider: 'openrouter',
    context_length: 200000,
    capabilities: { tools: true, structured_output: true, reasoning: true, vision: true },
    pricing_per_1m: { prompt: 3, completion: 15 },
    eligible_slots: ['main_model', 'reasoning_model', 'answer_checker'],
    verified: true,
  },
  {
    id: 'google/gemini-2.5-flash',
    name: 'Gemini 2.5 Flash',
    provider: 'openrouter',
    context_length: 1000000,
    capabilities: { tools: true, structured_output: true, reasoning: false, vision: true },
    pricing_per_1m: { prompt: 0.15, completion: 0.6 },
    eligible_slots: ['main_model', 'fast_model', 'answer_checker'],
    verified: true,
  },
  {
    id: 'openai/o3-mini',
    name: 'OpenAI o3-mini',
    provider: 'openrouter',
    context_length: 200000,
    capabilities: { tools: true, structured_output: true, reasoning: true },
    pricing_per_1m: { prompt: 1.1, completion: 4.4 },
    eligible_slots: ['main_model', 'reasoning_model'],
    verified: true,
  },
];

const PREVIEW_CONNECTED_SESSIONS: SessionsHubConnectedSession[] = [
  {
    id: 'sess-term-1',
    slot_id: 'main',
    repo_key: 'webbee-code-desktop',
    title: 'Webbee Code CLI · main',
    kind: 'terminal',
    status: 'running',
    surface: 'terminal',
    terminal_online: true,
  },
  {
    id: 'sess-ios-1',
    slot_id: 'mobile',
    repo_key: 'imperal-cloud',
    title: 'Webbee iPhone · Voice',
    kind: 'mobile',
    status: 'active',
    surface: 'ios-phone',
    terminal_online: false,
  },
];

const PREVIEW_BACKGROUND_TASKS: SessionsHubBackgroundTask[] = [
  {
    id: 'task-preview-1',
    title: 'Design tokens audit & release check',
    status: 'running',
    kind: 'marathon',
    progress: 72,
    detail: 'Checking semantic tokens across Desktop, Panel & Mobile',
  },
];

function getInitialPreviewMenu(): OpenMenuKind {
  if (typeof window === 'undefined' || !isPreviewRuntime()) return null;
  const raw = (new URLSearchParams(window.location.search).get('menu') || '').trim().toLowerCase();
  if (raw === 'byollm') return 'byollm';
  if (raw === 'security') return 'security';
  if (raw === 'sessions' || raw === 'monitor' || raw === 'agents') return 'sessions';
  if (raw === 'app') return 'app';
  if (raw === 'tray') return 'tray';
  return null;
}

function extractByollmError(err: unknown, fallback: string): {
  message: string;
  hint: string | null;
} {
  if (err instanceof ApiRequestError) {
    return {
      message: err.detail || fallback,
      hint: err.hint?.trim() || null,
    };
  }
  if (err instanceof Error && err.message.trim()) {
    return { message: err.message.trim(), hint: null };
  }
  return { message: fallback, hint: null };
}

/** Imperal AI's edge: the Webbee models' own colours in a row - Auto, WebbeeSmart, SuperSmart, UltraSmart (owner 12-16) */
const WEBBEE_TIER_EDGE: React.CSSProperties = {
  backgroundImage: `linear-gradient(90deg, ${AGENT_MODEL_TIER_ORDER.map((t) => agentModelTierLook(t).color).join(', ')})`,
};

export const DesktopHeaderBar: React.FC = () => {
  const { t, locale } = useI18n();
  const {
    user,
    wallet,
    refreshWallet,
    resolvedTheme,
    activeNav,
    setActiveNav,
    agentStatus,
    settings,
    setMobileNavOpen,
    triggerNewChat,
    openBilling,
    openWizard,
    openSettingsSection,
    onToggleHint,
    onToggleTheme,
    onLogout,
    cloudByollm,
    setCloudByollm,
    onPatchSettings,
  } = useDesktopShell();

  // the app's version lives in the account menu (owner 12-18), with the very same click as the old header mark
  const versionCheck = useAppVersionCheck();

  const [openMenu, setOpenMenu] = useState<OpenMenuKind>(() => getInitialPreviewMenu());
  const connectivity = useConnectivity();
  const [activeTasks, setActiveTasks] = useState<SessionsHubBackgroundTask[]>(() =>
    isPreviewRuntime() ? PREVIEW_BACKGROUND_TASKS : []
  );
  const [connectedSessions, setConnectedSessions] = useState<SessionsHubConnectedSession[]>(() =>
    isPreviewRuntime() ? PREVIEW_CONNECTED_SESSIONS : []
  );
  const [tasksLoading, setTasksLoading] = useState(false);
  // which tab the Sessions & Agents window opens on (the tray's Tasks item opens it on Tasks)
  const [hubTab, setHubTab] = useState<SessionsHubTab>('agents');
  // the computer's tray "Control from afar…" opens the account control in this window
  const [remoteSignal, setRemoteSignal] = useState(0);
  const [byollmBusy, setByollmBusy] = useState(false);
  const [byollmError, setByollmError] = useState<string | null>(null);
  const [byollmErrorHint, setByollmErrorHint] = useState<string | null>(null);
  const [previewByollm, setPreviewByollm] = useState<CloudByollmConfig>(PREVIEW_CLOUD_BYOLLM);

  const {
    updateStatus,
    isReady: isUpdateReady,
    restarting: isRestartingToUpdate,
    restartError: updateRestartError,
    restartToUpdate,
  } = useAppUpdater();

  const [platformConn, setPlatformConn] = useState<{
    state: 'connecting' | 'connected' | 'degraded' | 'offline';
    latencyMs: number | null;
    lastCheckedAt: number | null;
    detail: string | null;
  }>(() => ({
    state: isPreviewRuntime() ? 'connected' : 'connecting',
    latencyMs: isPreviewRuntime() ? 24 : null,
    lastCheckedAt: isPreviewRuntime() ? Date.now() : null,
    detail: null,
  }));

  const rootRef = useRef<HTMLDivElement>(null);

  const effectiveCloudByollm = useMemo(() => {
    if (isPreviewRuntime()) {
      const hasRealProviders = Object.values(cloudByollm?.providers || {}).some((p) => p?.has_key);
      return hasRealProviders && cloudByollm ? cloudByollm : previewByollm;
    }
    return cloudByollm;
  }, [cloudByollm, previewByollm]);

  const probePlatformConnection = useCallback(async () => {
    if (isPreviewRuntime()) {
      setPlatformConn({
        state: 'connected',
        latencyMs: 24,
        lastCheckedAt: Date.now(),
        detail: null,
      });
      return;
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setPlatformConn({
        state: 'offline',
        latencyMs: null,
        lastCheckedAt: Date.now(),
        detail: tx('desktopHeaderBar.network_offline'),
      });
      return;
    }
    const started = performance.now();
    try {
      await api.getMe({ silent: true });
      const latencyMs = Math.max(1, Math.round(performance.now() - started));
      setPlatformConn({
        state: latencyMs > 3500 ? 'degraded' : 'connected',
        latencyMs,
        lastCheckedAt: Date.now(),
        detail: null,
      });
    } catch (err: unknown) {
      const status = err instanceof ApiRequestError ? err.status : 0;
      const msg =
        err instanceof ApiRequestError
          ? err.detail
          : err instanceof Error
            ? err.message
            : 'Connection error';
      setPlatformConn({
        state: status >= 500 || status === 429 ? 'degraded' : 'offline',
        latencyMs: null,
        lastCheckedAt: Date.now(),
        detail: status > 0 ? `HTTP ${status}: ${msg}` : msg,
      });
    }
  }, [locale]);

  useEffect(() => {
    if (isPreviewRuntime()) return;
    let sseConnected = false;
    let lastProbeAt = 0;
    const probeIfStale = (minGapMs: number) => {
      const now = Date.now();
      if (now - lastProbeAt < minGapMs) return;
      lastProbeAt = now;
      void probePlatformConnection();
    };
    probeIfStale(0);
    // Smart SSE-driven connection status: when live SSE is healthy, no blind 30s health polling.
    // Fallback probe runs every 120s only when SSE is disconnected and the window is visible.
    const timer = window.setInterval(() => {
      if (sseConnected) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      probeIfStale(30_000);
    }, 120_000);
    let unlistenStatus: (() => void) | undefined;
    void listenEvent<{ state?: string }>('hub_events_status', (payload) => {
      const st = String(payload?.state || '');
      if (st === 'connected') {
        sseConnected = true;
        setPlatformConn((prev) =>
          prev.state === 'connected'
            ? prev
            : {
                state: 'connected',
                latencyMs: prev.latencyMs,
                lastCheckedAt: Date.now(),
                detail: null,
              }
        );
      } else if (st === 'reconnecting' || st === 'revoked') {
        sseConnected = false;
        probeIfStale(5_000);
      }
    }).then((fn) => {
      unlistenStatus = fn;
    });
    const onOnline = () => probeIfStale(2_000);
    const onOffline = () => {
      sseConnected = false;
      setPlatformConn({
        state: 'offline',
        latencyMs: null,
        lastCheckedAt: Date.now(),
        detail: tx('desktopHeaderBar.network_offline'),
      });
    };
    const onFocus = () => {
      if (!sseConnected) probeIfStale(15_000);
    };
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    window.addEventListener('focus', onFocus);
    return () => {
      window.clearInterval(timer);
      unlistenStatus?.();
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('focus', onFocus);
    };
  }, [probePlatformConnection, locale, settings.gateway_url]);

  // the one live feed (features/verification/LiveCenter), shared with the home
  const verification = useLiveCenter();

  const canPollActiveTasks = isAdminUser(user);

  const loadBackgroundActivity = useCallback(async () => {
    if (isPreviewRuntime()) {
      setActiveTasks(PREVIEW_BACKGROUND_TASKS);
      setConnectedSessions(PREVIEW_CONNECTED_SESSIONS);
      return;
    }
    setTasksLoading(true);
    try {
      const [tasksRes, sessionsRes] = await Promise.allSettled([
        canPollActiveTasks ? api.getActiveTasks({ silent: true }) : Promise.resolve([]),
        api.getActiveSessions({ silent: true }),
      ]);
      if (tasksRes.status === 'fulfilled') {
        setActiveTasks(tasksRes.value);
      }
      if (sessionsRes.status === 'fulfilled') {
        setConnectedSessions(sessionsRes.value);
      }
    } finally {
      setTasksLoading(false);
    }
  }, [canPollActiveTasks]);

  useEffect(() => {
    if (isPreviewRuntime()) return;
    let sseConnected = false;
    let debounceTimer: number | null = null;
    const scheduleRefresh = (delayMs = 500) => {
      if (debounceTimer !== null) return;
      debounceTimer = window.setTimeout(() => {
        debounceTimer = null;
        void loadBackgroundActivity();
      }, delayMs);
    };
    void loadBackgroundActivity();
    let unlistenStatus: (() => void) | undefined;
    let unlistenReconnect: (() => void) | undefined;
    let unlistenAgent: (() => void) | undefined;
    void listenEvent<{ state?: string }>('hub_events_status', (payload) => {
      sseConnected = String(payload?.state || '') === 'connected';
    }).then((fn) => {
      unlistenStatus = fn;
    });
    void listenEvent<void>('hub_events_reconnect', () => {
      sseConnected = true;
      scheduleRefresh(300);
    }).then((fn) => {
      unlistenReconnect = fn;
    });
    void listenEvent<Record<string, unknown>>('hub_agent_event', (payload) => {
      const action = String(payload?.action || '');
      if (
        action === 'session_started' ||
        action === 'session_ended' ||
        action === 'session_removed' ||
        action === 'turn_started' ||
        action === 'turn_completed'
      ) {
        scheduleRefresh(600);
      }
    }).then((fn) => {
      unlistenAgent = fn;
    });
    const timer = window.setInterval(() => {
      if (sseConnected) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      void loadBackgroundActivity();
    }, 120_000);
    return () => {
      window.clearInterval(timer);
      if (debounceTimer !== null) window.clearTimeout(debounceTimer);
      unlistenStatus?.();
      unlistenReconnect?.();
      unlistenAgent?.();
    };
  }, [loadBackgroundActivity]);

  useEffect(() => {
    if (isPreviewRuntime()) return;
    let unlistenSecurity: (() => void) | undefined;
    let unlistenSessions: (() => void) | undefined;
    let unlistenTasks: (() => void) | undefined;
    let unlistenRemote: (() => void) | undefined;
    let unlistenByollmPopover: (() => void) | undefined;
    void listenEvent<void>('tray-open-security', () => {
      setOpenMenu('security');
      void verification.refresh();
    }).then((fn) => {
      unlistenSecurity = fn;
    });
    // a click on a sign-in request's system notification opens Security, where its card waits (owner 12-18)
    const openSecurityFromNotification = (ev: Event) => {
      const kind = (ev as CustomEvent<NotificationClickTarget>).detail?.kind;
      if (kind !== SIGN_IN_NOTIFICATION_KIND) return;
      setOpenMenu('security');
      void verification.refresh();
    };
    window.addEventListener(WEBBEE_NOTIFICATION_CLICK_EVENT, openSecurityFromNotification);
    void listenEvent<void>('tray-open-remote', () => {
      setHubTab('agents');
      setOpenMenu('sessions');
      setRemoteSignal((n) => n + 1);
    }).then((fn) => {
      unlistenRemote = fn;
    });
    void listenEvent<void>('tray-open-tasks', () => {
      setHubTab('tasks');
      setOpenMenu('sessions');
      void loadBackgroundActivity();
    }).then((fn) => {
      unlistenTasks = fn;
    });
    void listenEvent<void>('tray-open-sessions', () => {
      setHubTab('agents');
      setOpenMenu('sessions');
      void probePlatformConnection();
      void loadBackgroundActivity();
      void verification.refresh();
    }).then((fn) => {
      unlistenSessions = fn;
    });
    void listenEvent<void>('tray-open-byollm-popover', () => {
      setOpenMenu('byollm');
    }).then((fn) => {
      unlistenByollmPopover = fn;
    });
    return () => {
      window.removeEventListener(WEBBEE_NOTIFICATION_CLICK_EVENT, openSecurityFromNotification);
      unlistenSecurity?.();
      unlistenSessions?.();
      unlistenTasks?.();
      unlistenRemote?.();
      unlistenByollmPopover?.();
    };
  }, [probePlatformConnection, loadBackgroundActivity, verification.refresh]);

  const activeSessionsCount = useMemo(() => {
    const runningTasks = activeTasks.filter((task) => {
      const st = task.status.toLowerCase();
      return st === 'running' || st === 'active' || st === 'working' || st === 'pending' || st === 'queued';
    }).length;
    const activeAgents = verification.agents.filter(
      (a) => a.state === 'work' || a.state === 'wait'
    ).length;
    return runningTasks + activeAgents + (agentStatus.running ? 1 : 0);
  }, [activeTasks, verification.agents, agentStatus.running]);

  // the tray's Tasks line: everything that runs now - this computer (agent commands, tools, jobs) and the cloud
  const localWork = useLocalWork(!isPreviewRuntime());
  const localSessionIds = useLocalAgentSessionIds();
  const localMachineCtx = useLocalMachineContext(localSessionIds);
  useEffect(() => {
    if (isPreviewRuntime()) return;
    const cloudRunning = activeTasks.filter((task) =>
      ['running', 'active', 'working', 'pending', 'queued'].includes(task.status.toLowerCase())
    ).length;
    invokeCommand('tray_set_tasks_state', {
      running: localRunningCount(localWork) + cloudRunning,
      held: localWork.held.length,
    }).catch(() => {});
  }, [localWork, activeTasks]);

  // Sync canonical live agents (strictly split into local vs cloud/other machines) to the native OS system tray
  useEffect(() => {
    if (isPreviewRuntime() || !isTauriEnvironment()) return;
    if (!user) {
      invokeCommand('tray_set_agents_state', { agents: [], signed_out: true }).catch(() => {});
      return;
    }
    if (verification.loading && verification.agents.length === 0) return;
    const payload = buildTrayAgentsPayload(verification.agents, localMachineCtx);
    invokeCommand('tray_set_agents_state', { agents: payload, signed_out: false }).catch(() => {});
  }, [user, verification.loading, verification.agents, localMachineCtx]);

  const incomingSharesCount = verification.incomingShares.length;
  const securityPendingCount = verification.pendingConfirmations.length + incomingSharesCount;

  // The tray's Security Center line shows the same state in colour (owner 12-12): red - something to decide now
  // (a paid action or one only a person may release, or a high-level gate); yellow - something waiting; green -
  // all good. Sent after each refresh of the Security Center data; unchanged states are not re-sent.
  const securityLevel = useMemo(() => {
    if (verification.loading && verification.confirmations.length === 0 && incomingSharesCount === 0) return null;
    const pending = verification.pendingConfirmations;
    // a device asking for a new key is a sign-in to the account: red, like a gate only a person may release
    // (owner 12-17: a second Mac signing in must show on the open desktop's shield)
    const keyRequests = verification.sessions.filter((s) => Boolean(s.device_key?.pending_id)).length;
    // a new computer asking to sign in is the same kind of thing (gateway contract v1.1)
    const signIns = verification.signInRequests.length;
    const urgent =
      keyRequests +
      signIns +
      pending.filter((c) => c.requires_panel_release || c.human_only || (typeof c.level === 'number' && c.level >= 3))
        .length;
    if (urgent > 0) return { level: 'urgent', count: urgent };
    if (pending.length > 0 || incomingSharesCount > 0) {
      return { level: 'attention', count: pending.length + incomingSharesCount };
    }
    return { level: 'ok', count: 0 };
  }, [verification.loading, verification.confirmations.length, verification.pendingConfirmations, verification.sessions, verification.signInRequests, incomingSharesCount]);
  useEffect(() => {
    if (!securityLevel || !isTauriEnvironment()) return;
    invokeCommand('tray_set_security_state', { level: securityLevel.level, count: securityLevel.count }).catch(() => {});
  }, [securityLevel?.level, securityLevel?.count]);
  const hasWaitingAgent = useMemo(
    () => verification.agents.some((a) => a.state === 'wait' || a.state === 'fail'),
    [verification.agents]
  );

  // the header's menus and tray buttons follow the app's one popover rule (lib/popover)
  useExclusivePopover(`header-${openMenu ?? ''}`, Boolean(openMenu), () => setOpenMenu(null), rootRef);

  // the header's bottom edge, for what hangs under it (owner 12-17: the loading bar sits under the header, not at the
  // window's top edge)
  useLayoutEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const root = document.documentElement;
    const put = () => root.style.setProperty('--desktop-header-bottom', `${Math.round(el.getBoundingClientRect().bottom)}px`);
    put();
    const ro = new ResizeObserver(put);
    ro.observe(el);
    window.addEventListener('resize', put);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', put);
      root.style.removeProperty('--desktop-header-bottom');
    };
  }, []);

  const balance = wallet?.balance ?? user.balance_tokens ?? user.balance;
  const enabledModules = settings.enabled_modules;
  const visibleNavItems = DESKTOP_NAV_ITEMS.filter(
    (item) =>
      !item.moduleKey ||
      item.moduleKey === 'conversations' ||
      enabledModules?.[item.moduleKey] !== false
  );

  // Derive active AI / BYOLLM summary from Cloud BYOLLM config
  const connectedCloudProviders = Object.entries(effectiveCloudByollm?.providers || {}).filter(
    ([id, p]) => Boolean(p?.has_key || (id === 'openai_compatible' && p?.base_url))
  );
  const isByollmActive = isOwnKeyActive(effectiveCloudByollm);

  const activeProviderId = isByollmActive
    ? effectiveCloudByollm?.models?.main_model?.provider || connectedCloudProviders[0]?.[0] || ''
    : '';
  const activeProviderLabel = isByollmActive
    ? activeProviderId
      ? getProviderMeta(activeProviderId)?.label || activeProviderId
      : 'BYOLLM'
    : t('header.byollm_managed');

  const activeModelShort = isByollmActive
    ? (effectiveCloudByollm?.models?.main_model?.model || '').split('/').pop() || ''
    : '';

  const goToSettingsTab = useCallback(
    (tab: 'account' | 'ai' | 'devices' | 'appearance' | 'voice' | 'machine' | 'connection') => {
      setOpenMenu(null);
      if (openSettingsSection) openSettingsSection(tab);
      else setActiveNav('settings');
    },
    [openSettingsSection, setActiveNav]
  );

  const applyByollmConfig = useCallback(
    (next: CloudByollmConfig) => {
      const normalized = normalizeCloudByollmConfig(next);
      if (isPreviewRuntime()) {
        setPreviewByollm(normalized);
      }
      setCloudByollm?.(normalized);
      if (isTauriEnvironment()) {
        void invokeCommand('tray_refresh_byollm').catch(() => {});
      }
    },
    [setCloudByollm]
  );

  const handleLoadSlotModels = useCallback(
    async (slot: ByollmSlotKey, opts?: { refresh?: boolean }): Promise<CloudByollmModelItem[]> => {
      if (isPreviewRuntime()) {
        return PREVIEW_SLOT_MODELS.filter(
          (m) => !m.eligible_slots || m.eligible_slots.includes(slot)
        );
      }
      const res = await api.listMyLlmModels({ slot, refresh: opts?.refresh });
      return Array.isArray(res.models) ? res.models : [];
    },
    []
  );

  /** The quick control's ONE save (owner 12-13: choosing an option never stores it by itself): the engine, the
   *  fallback and every changed model slot go to the gateway in one PUT /v1/me/llm. */
  const handleSaveQuickChanges = useCallback(
    async (changes: ByollmQuickChanges): Promise<boolean> => {
      if (byollmBusy) return false;
      setByollmError(null);
      setByollmErrorHint(null);

      const baseConfig = normalizeCloudByollmConfig(effectiveCloudByollm);
      const nextModels = {
        ...baseConfig.models,
        main_model: { ...baseConfig.models.main_model },
        fast_model: { ...baseConfig.models.fast_model },
        reasoning_model: { ...baseConfig.models.reasoning_model },
        answer_checker: { ...baseConfig.models.answer_checker },
      };
      const slotKeys = Object.keys(changes.slots) as ByollmSlotKey[];
      for (const slot of slotKeys) {
        const next = changes.slots[slot];
        if (!next) continue;
        if (slot === 'answer_checker') {
          nextModels.answer_checker =
            next.checkerMode === 'platform' || (!next.provider && !next.model)
              ? { ...nextModels.answer_checker, mode: 'platform', provider: '', model: '' }
              : {
                  ...nextModels.answer_checker,
                  mode: 'custom',
                  provider: next.provider,
                  model: next.model,
                  reasoning_effort: next.reasoningEffort ?? 'auto',
                };
        } else {
          nextModels[slot] = { provider: next.provider, model: next.model, reasoning_effort: next.reasoningEffort ?? 'auto' };
        }
      }

      if (changes.enabled) {
        // the own key answers only with a connected key and a main model
        if (connectedCloudProviders.length === 0) {
          goToSettingsTab('ai');
          return false;
        }
        if (!nextModels.main_model.provider || !nextModels.main_model.model) {
          setByollmError(tx('desktopHeaderBar.choose_a_main_model_first'));
          setByollmErrorHint(null);
          return false;
        }
      }

      if (isPreviewRuntime()) {
        applyByollmConfig({
          ...baseConfig,
          ...(changes.enabled !== undefined ? { enabled: changes.enabled } : {}),
          ...(changes.fallback ? { fallback_mode: changes.fallback } : {}),
          models: nextModels,
        });
        return true;
      }

      const payload: Parameters<typeof api.updateMyLlmConfig>[0] = {};
      if (changes.enabled !== undefined) payload.enabled = changes.enabled;
      if (changes.fallback) payload.fallback_mode = changes.fallback;
      if (slotKeys.length > 0) {
        // gateway-safe models; no reasoning_effort where the chosen model does not reason
        const modelsPayload = buildCloudByollmModelsPayload(nextModels);
        for (const slot of slotKeys) {
          const next = changes.slots[slot];
          if (next && next.reasoningEffort === undefined && modelsPayload[slot]) {
            const slotObj = { ...(modelsPayload[slot] as unknown as Record<string, unknown>) };
            delete slotObj.reasoning_effort;
            (modelsPayload as Record<string, unknown>)[slot] = slotObj;
          }
        }
        payload.models = modelsPayload;
      }

      setByollmBusy(true);
      try {
        const updated = await api.updateMyLlmConfig(payload);
        applyByollmConfig(updated);
        return true;
      } catch (e: unknown) {
        const parsed = extractByollmError(e, tx('desktopHeaderBar.could_not_save_the_ai_settings'));
        setByollmError(parsed.message);
        setByollmErrorHint(parsed.hint);
        return false;
      } finally {
        setByollmBusy(false);
      }
    },
    [byollmBusy, connectedCloudProviders.length, effectiveCloudByollm, goToSettingsTab, applyByollmConfig]
  );

  const handleTestSlot = useCallback(
    async (
      slot: ByollmSlotKey,
      provider: string,
      model: string
    ): Promise<ByollmQuickTestResult> => {
      if (isPreviewRuntime()) {
        await new Promise((r) => window.setTimeout(r, 250));
        return {
          ok: true,
          latencyMs: 312,
          provider,
          model,
          detail: 'Tools & schema verified',
        };
      }
      try {
        const res = await api.testMyLlm({
          provider,
          model,
          slot,
          check_structured_output: slot === 'answer_checker',
        });
        return {
          ok: Boolean(res.ok),
          latencyMs: res.latency_ms ?? null,
          detail: res.message ?? null,
          hint: res.hint ?? null,
          provider: res.provider || provider,
          model: res.model || model,
        };
      } catch (e: unknown) {
        const parsed = extractByollmError(e, tx('desktopHeaderBar.live_probe_failed'));
        return {
          ok: false,
          detail: parsed.message,
          hint: parsed.hint,
          provider,
          model,
        };
      }
    },
    []
  );

  const statusDotClass =
    platformConn.state === 'offline'
      ? 'status-dot-fail'
      : platformConn.state === 'degraded' || platformConn.state === 'connecting'
        ? 'status-dot-wait'
        : agentStatus.waiting || hasWaitingAgent
          ? 'status-dot-wait'
          : 'status-dot-work';

  const statusLabel =
    platformConn.state === 'offline'
      ? tx('desktopHeaderBar.offline')
      : platformConn.state === 'degraded'
        ? tx('desktopHeaderBar.degraded')
        : platformConn.state === 'connecting'
          ? tx('desktopHeaderBar.connecting')
          : agentStatus.waiting || hasWaitingAgent
            ? t('app.status_waiting')
            : agentStatus.running
              ? t('app.status_working')
              : tx('desktopHeaderBar.connected');

  // the dot and the number say themselves what they are (owner 12-14: "what is this 5?")
  const workingLine =
    activeSessionsCount > 0
      ? tx('desktopHeaderBar.working_now_agents_and_tasks', { activeSessionsCount })
      : tx('desktopHeaderBar.nothing_is_working_now');
  const statusTitle =
    platformConn.state === 'connected'
      ? `${workingLine} · ${tx('desktopHeaderBar.press_to_see_them_all')}`
      : `${statusLabel}${platformConn.detail ? `: ${platformConn.detail}` : ''} · ${workingLine}`;

  return (
    <HeaderBar
      rootRef={rootRef}
      frameAttrs={{ 'data-macos-titlebar': 'true' }}
      dragAttrs={{ 'data-tauri-drag-region': 'true' }}
      noDragAttrs={{ 'data-macos-no-drag': 'true' }}
      left={
        <>
          <IconButton
            variant="secondary"
            size="xs"
            onClick={() => setMobileNavOpen((prev) => !prev)}
            className="md:hidden shrink-0"
            label={t('app.menu')}
            icon={<Menu className="h-3.5 w-3.5" />}
          />

          {/* Logical App Menu Dropdown: the kit's Menu (heading, current section, actions) */}
          <KitMenu
            open={openMenu === 'app'}
            onOpenChange={(o) => setOpenMenu(o ? 'app' : null)}
            label={t('header.app_menu')}
            className="w-60"
            trigger={(props) => (
              <Button
                {...props}
                variant="secondary"
                size="xs"
                data-testid="desktop-app-menu-btn"
                aria-label={t('header.app_menu')}
                className="font-semibold"
                leading={<WebbeeLogo className="h-4 w-4 rounded-md" alt="Webbee" />}
                trailing={<ChevronDown className="h-3 w-3 text-muted shrink-0" />}
              >
                <span className="hidden sm:inline tracking-tight whitespace-nowrap">{t('app.name')}</span>
              </Button>
            )}
            items={[
              { kind: 'heading', label: t('nav.section_space') },
              ...visibleNavItems.map((item) => ({
                label: t(item.labelKey),
                shortcut: item.shortcut,
                selected: activeNav === item.id,
                onSelect: () => setActiveNav(item.id),
              })),
              'separator',
              {
                label: t('cmd.new_chat'),
                icon: <Plus className="h-3.5 w-3.5" />,
                shortcut: '⌘N',
                onSelect: () => {
                  setActiveNav('conversation');
                  triggerNewChat();
                },
              },
              ...(openWizard
                ? [{ label: t('header.configure_modules'), icon: <SlidersHorizontal className="h-3.5 w-3.5" />, onSelect: () => openWizard() }]
                : []),
              ...(onToggleHint
                ? [{ label: t('header.toggle_hint'), icon: <HelpCircle className="h-3.5 w-3.5" />, onSelect: () => onToggleHint() }]
                : []),
            ] satisfies MenuEntry[]}
          />
        </>
      }
      right={
        <>
          {isUpdateReady && (
            <Button variant="primary"
              data-testid="desktop-restart-update-btn"
              disabled={isRestartingToUpdate}
              onClick={() => void restartToUpdate()}
              title={
                updateRestartError
                  ? updateRestartError
                  : t('header.restart_to_update_title').replace(
                      '{version}',
                      updateStatus.available_version ? `v${updateStatus.available_version}` : ''
                    )
              }
              size="xs" className="border transition-opacity whitespace-nowrap shrink-0"
            >
              <RefreshCw
                className={`h-3 w-3 shrink-0 ${isRestartingToUpdate ? 'animate-spin' : ''}`}
              />
              <span>
                {isRestartingToUpdate
                  ? t('header.restarting_to_update')
                  : t('header.restart_to_update')}
              </span>
            </Button>
          )}
          {/* a failed update says why, right there (owner 12-13: it only spun; the reason hid in a tooltip) */}
          {isUpdateReady && updateRestartError && !isRestartingToUpdate && (
            <span
              role="alert"
              data-testid="desktop-update-error"
              title={updateRestartError}
              className="hidden md:inline max-w-[280px] truncate text-2xs text-danger cursor-help"
            >
              {updateRestartError}
            </span>
          )}

          {/* Canonical System Tray Cluster (Panel-style right tray — zero duplicate triggers) */}
          <div
            data-testid="desktop-system-tray"
            className="surface inline-flex items-center gap-1 px-1.5 py-px"
          >
            {/* 1. Canonical Activity / Sessions & Agents Hub Entry Point (connection alert integrated here, never a separate pill) */}
            <div className="relative">
              {(() => {
                const isOffline = connectivity === 'offline' || platformConn.state === 'offline';
                const isReconnecting =
                  !isOffline && (connectivity === 'reconnecting' || platformConn.state === 'degraded');
                const effectiveDotClass = isOffline
                  ? 'status-dot-fail'
                  : isReconnecting
                    ? 'status-dot-wait'
                    : statusDotClass;
                const connLabel = isOffline
                  ? tx('connectionBadge.no_connection')
                  : isReconnecting
                    ? tx('connectionBadge.reconnecting')
                    : '';
                return (
                  <Button
                    variant="ghost"
                    size="xs"
                    data-testid="desktop-platform-status-btn"
                    data-connection-state={isOffline ? 'offline' : isReconnecting ? 'reconnecting' : platformConn.state}
                    aria-expanded={openMenu === 'sessions'}
                    onClick={() => {
                      const next = openMenu === 'sessions' ? null : 'sessions';
                      setOpenMenu(next);
                      if (next === 'sessions') {
                        void probePlatformConnection();
                        void loadBackgroundActivity();
                        void verification.refresh();
                      }
                    }}
                    className={
                      isOffline
                        ? 'text-danger'
                        : isReconnecting
                          ? 'text-warning'
                          : openMenu === 'sessions'
                            ? 'text-primary'
                            : 'text-muted'
                    }
                    title={connLabel ? `${connLabel} · ${statusTitle}` : statusTitle}
                    aria-label={connLabel ? `${connLabel} · ${statusTitle}` : statusTitle}
                  >
                    {isOffline || isReconnecting ? (
                      <WifiOff className="h-3 w-3 shrink-0" />
                    ) : (
                      <span className={`status-dot ${effectiveDotClass}`} />
                    )}
                    {connLabel && (
                      <span data-testid="activity-connection-label" className="hidden lg:inline text-2xs font-medium whitespace-nowrap">
                        {connLabel}
                      </span>
                    )}
                    <CountBadge count={activeSessionsCount} max={9} tone="primary" />
                  </Button>
                );
              })()}

              {openMenu === 'sessions' && (
                <div
                  role="dialog"
                  data-testid="desktop-sessions-hub-popover"
                  className="fixed sm:absolute right-2 sm:right-0 top-11 sm:top-full sm:mt-2 w-[min(420px,calc(100vw-16px))] max-h-[min(80vh,640px)] overflow-y-auto overflow-x-hidden surface-overlay border p-3 z-50"
                >
                  <UnifiedSessionsHubDesktop
                    agents={verification.agents}
                    rooms={verification.rooms}
                    localSessionIds={localSessionIds}
                    connectedSessions={connectedSessions}
                    backgroundTasks={activeTasks}
                    initialTab={hubTab}
                    openRemoteSignal={remoteSignal}
                    onManageServers={() => {
                      setOpenMenu(null);
                      if (openSettingsSection) openSettingsSection('servers');
                      else setActiveNav('settings');
                    }}
                    connection={{
                      state: platformConn.state,
                      gatewayUrl: settings.gateway_url,
                      latencyMs: platformConn.latencyMs,
                      detail: platformConn.detail,
                    }}
                    variant="popover"
                    refreshing={tasksLoading || verification.refreshing}
                    onRefresh={async () => {
                      await Promise.all([
                        probePlatformConnection(),
                        loadBackgroundActivity(),
                        verification.refresh(),
                      ]);
                    }}
                    onOpenAgentChat={(agent) => {
                      setOpenMenu(null);
                      setActiveNav('conversation');
                      if (agent?.id) requestOpenAgentChat(agent.id);
                    }}
                    onSelectAgent={(agent) => {
                      setOpenMenu(null);
                      setActiveNav('agents');
                      if (agent?.id) requestOpenAgentsTarget({ kind: 'agent', id: agent.id });
                    }}
                    onAttachConnectedSession={() => {
                      setOpenMenu(null);
                      setActiveNav('conversation');
                    }}
                    onOpenAgentsRoom={(roomId) => {
                      setOpenMenu(null);
                      setActiveNav('agents');
                      if (roomId) requestOpenAgentsTarget({ kind: 'room', id: roomId });
                    }}
                    pendingAttentionCount={securityPendingCount}
                    pendingConfirmations={verification.pendingConfirmations}
                    pendingGateId={verification.pendingGateId}
                    onDecideConfirmation={verification.decideConfirmation}
                    onOpenPendingControl={() => {
                      setOpenMenu(null);
                      setActiveNav('verify');
                    }}
                  />
                </div>
              )}
            </div>

            {/* 2. Notification bell as in the panel, with the sound switch in its header (owner 12-12) */}
            <NotificationBell
              source={desktopBellSource}
              soundOn={settings.notifications_sound !== false}
              onToggleSound={(next) => onPatchSettings({ notifications_sound: next })}
              open={openMenu === 'bell'}
              onOpenChange={(next) => setOpenMenu(next ? 'bell' : null)}
            />

            {/* 3. Canonical BYOLLM Quick Control Entry Point — inside the system tray (in place of No asking) */}
            <div className="relative">
              <div
                className={`rounded-[9px] p-px ${
                  isByollmActive ? 'bg-gradient-to-r from-success via-primary to-accent' : ''
                } ${openMenu === 'byollm' ? 'ring-[3px] ring-focus/20' : ''}`}
                style={isByollmActive ? undefined : WEBBEE_TIER_EDGE}
              >
                <button
                  type="button"
                  data-testid="header-byollm-btn"
                  onClick={() => setOpenMenu((m) => (m === 'byollm' ? null : 'byollm'))}
                  aria-expanded={openMenu === 'byollm'}
                  title={
                    isByollmActive
                      ? tx('desktopHeaderBar.your_own_key_answers', {
                          provider: activeProviderLabel,
                          model: activeModelShort ? tx('desktopHeaderBar.comma_model', { model: activeModelShort }) : '',
                        })
                      : tx('desktopHeaderBar.imperal_ai_answers_the_best')
                  }
                  className="h-[24px] px-2 rounded-[8px] pane-panel hover:bg-card inline-flex items-center gap-1.5 text-xs text-body whitespace-nowrap transition-colors"
                >
                  {isByollmActive ? (
                    <KeyRound className="h-3.5 w-3.5 shrink-0" />
                  ) : (
                    <Sparkles className="h-3.5 w-3.5 shrink-0" />
                  )}
                  <span className="hidden sm:inline-flex items-baseline gap-1 max-w-[180px] min-w-0">
                    <span className="font-semibold text-body truncate">
                      {isByollmActive ? activeProviderLabel : 'Imperal AI'}
                    </span>
                    <span className="hidden xl:inline text-2xs text-muted truncate">
                      {isByollmActive
                        ? activeModelShort || (tx('desktopHeaderBar.own_key'))
                        : tx('desktopHeaderBar.auto')}
                    </span>
                  </span>
                  <ChevronDown className="hidden sm:inline-block h-3 w-3 shrink-0 opacity-70" />
                </button>
              </div>

              {openMenu === 'byollm' && (
                <div
                  role="dialog"
                  data-testid="header-byollm-popover"
                  className="fixed sm:absolute right-2 sm:right-0 top-11 sm:top-full sm:mt-2 w-[min(370px,calc(100vw-16px))] max-h-[min(80vh,640px)] overflow-y-auto overflow-x-hidden surface-overlay border p-3 z-50"
                >
                  <ByollmQuickControlDesktop
                    config={effectiveCloudByollm}
                    variant="popover"
                    busy={byollmBusy}
                    error={byollmError}
                    errorHint={byollmErrorHint}
                    onSaveChanges={handleSaveQuickChanges}
                    onLoadSlotModels={handleLoadSlotModels}
                    onTestSlot={handleTestSlot}
                    onOpenFullSettings={() => goToSettingsTab('ai')}
                    onProviderUpdated={applyByollmConfig}
                  />
                </div>
              )}
            </div>

            {/* 4. Canonical Security Center Shield (Yellow/Amber Shield: Pending Approvals, Device Codes & Trusted Devices) */}
            <div className="relative">
              <Button
                variant="ghost"
                size="xs"
                data-testid="desktop-security-btn"
                onClick={() => {
                  const next = openMenu === 'security' ? null : 'security';
                  setOpenMenu(next);
                  if (next === 'security') void verification.refresh();
                }}
                aria-expanded={openMenu === 'security'}
                aria-label={tx('desktopHeaderBar.security_center_devices')}
                title={
                  securityPendingCount > 0
                    ? tx('desktopHeaderBar.security_center_awaiting_decision', { securityPendingCount })
                    : tx('desktopHeaderBar.security_center_approvals_device_codes')
                }
                className={
                  // one colour rule with the tray (owner 12-12): green all good, yellow waiting, red urgent, grey loading
                  securityLevel?.level === 'urgent'
                    ? 'text-danger'
                    : securityLevel?.level === 'attention'
                      ? 'text-warning'
                      : securityLevel?.level === 'ok'
                        ? 'text-success'
                        : 'text-muted'
                }
              >
                <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
                <CountBadge data-testid="desktop-security-badge" count={securityPendingCount} max={9} tone="danger" />
              </Button>

              {openMenu === 'security' && (
                <div
                  role="dialog"
                  data-testid="desktop-security-popover"
                  className="fixed sm:absolute right-2 sm:right-0 top-11 sm:top-full sm:mt-2 w-[min(420px,calc(100vw-16px))] max-h-[min(80vh,640px)] overflow-y-auto overflow-x-hidden surface-overlay border p-3 z-50 flex flex-col gap-3"
                >
                  {verification.incomingShares.length > 0 && (
                    <IncomingSharesPanel
                      shares={verification.incomingShares}
                      busyShareId={verification.pendingShareId}
                      compact
                      onAccept={verification.acceptIncomingShare}
                      onDecline={verification.declineIncomingShare}
                    />
                  )}
                  <UnifiedSecurityCenter
                    onLookupDeviceCode={lookupDeviceCode}
                    canReleaseHere={canReleaseOnThisDevice()}
                    confirmations={verification.confirmations}
                    sessions={verification.sessions}
                    locale={currentLocale()}
                    variant="popover"
                    panelUrl={settings.panel_url}
                    pendingGateId={verification.pendingGateId}
                    pendingSessionId={verification.pendingSessionId}
                    revokingOthers={verification.revokingOthers}
                    approvingDevice={verification.approvingDevice}
                    denyingDevice={verification.denyingDevice}
                    refreshing={verification.refreshing}
                    errors={verification.snapshot.errors}
                    onRefresh={verification.refresh}
                    onDecideConfirmation={verification.decideConfirmation}
                    onApproveDeviceCode={verification.approveDeviceCode}
                    onDenyDeviceCode={verification.denyDeviceCode}
                    onRevokeSession={verification.revokeSession}
                    onRevokeOtherSessions={verification.revokeOtherSessions}
                    onOpenExternalUrl={(url) => void openExternalUrl(url)}
                    onApproveDeviceKey={verification.approvePendingDeviceKey}
                    onDenyDeviceKey={verification.denyPendingDeviceKey}
                    approveDeviceKeyHref={securitySettingsUrl(settings.panel_url)}
                    signInRequests={verification.signInRequests}
                    onApproveSignInRequest={verification.approveSignInRequest}
                    onDenySignInRequest={verification.denySignInRequest}
                    onOpenDevicesSettings={() => goToSettingsTab('devices')}
                  />
                </div>
              )}
            </div>

            {/* Live Credits Balance Chip (clickable -> Billing, auto-synced with /v1/billing/wallet) */}
            {typeof balance === 'number' && (
              <Button
                variant="ghost"
                size="xs"
                data-testid="desktop-credits-balance-btn"
                onClick={() => {
                  void refreshWallet?.();
                  openBilling?.();
                }}
                className={`hidden lg:inline-flex font-mono whitespace-nowrap ${balance <= 0 ? 'text-danger' : ''}`}
                leading={<Coins className="h-3 w-3 shrink-0" />}
                title={`${tx('desktopHeaderBar.balance')}: ${balance.toLocaleString()} ${tx('desktopHeaderBar.credits')}${
                  wallet?.plan ? ` · ${wallet.plan}` : ''
                } · ${tx('desktopHeaderBar.press_to_top_up')}`}
              >
                {/* nothing left reads red at a glance, as in the panel (owner 12-18 sync) */}
                <span className="tabular-nums">{balance.toLocaleString()}</span>
                <span className="hidden lg:inline font-sans text-2xs text-muted">{tx('desktopHeaderBar.credits')}</span>
              </Button>
            )}

            {/* Account & System Tray: the kit's Menu with the account card on top */}
            <KitMenu
              open={openMenu === 'tray'}
              onOpenChange={(o) => {
                setOpenMenu(o ? 'tray' : null);
                if (o) void refreshWallet?.();
              }}
              label={t('header.tray_account')}
              align="end"
              className="w-64"
              trigger={(props) => (
                <Button
                  {...props}
                  variant="ghost"
                  size="xs"
                  data-testid="desktop-tray-account-btn"
                  aria-label={t('header.tray_account')}
                  title={`${user.nickname || user.email} (${user.plan})`}
                  trailing={<ChevronDown className="h-3 w-3 text-muted shrink-0" />}
                >
                  <span className="h-5 w-5 pill-shape bg-primary/18 border border-primary/40 inline-flex items-center justify-center text-2xs font-bold text-primary shrink-0">
                    {(user.nickname || user.email || 'U')[0].toUpperCase()}
                  </span>
                </Button>
              )}
              header={
                  <div className="text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-body truncate">
                        {user.nickname || user.email}
                      </span>
                      <span className="badge badge-primary font-mono uppercase shrink-0">
                        {user.plan || 'free'}
                      </span>
                    </div>
                    <div className="text-xs text-muted truncate mt-0.5">{user.email}</div>
                    {typeof balance === 'number' && (
                      <div className="mt-1.5 pt-1.5 border-t divide-hairline flex items-center justify-between text-xs">
                        <span className="text-muted">{t('app.tokens_balance')}</span>
                        <span className="font-mono font-semibold text-body">
                          {balance.toLocaleString()}
                        </span>
                      </div>
                    )}
                  </div>
              }
              items={[
                { label: t('header.tray_settings'), icon: <Settings className="h-3.5 w-3.5" />, onSelect: () => goToSettingsTab('account') },
                { label: t('settings.nav_devices'), icon: <Laptop className="h-3.5 w-3.5" />, onSelect: () => goToSettingsTab('devices') },
                { label: t('header.tray_billing'), icon: <CreditCard className="h-3.5 w-3.5" />, onSelect: () => openBilling?.() },
                // light or dark lives with the account menu, not as its own icon in the header (owner 12-18)
                {
                  label: resolvedTheme === 'dark' ? t('app.theme_toggle_light') : t('app.theme_toggle_dark'),
                  icon: resolvedTheme === 'dark' ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />,
                  onSelect: () => onToggleTheme(),
                },
                'separator',
                // the version with the same click as the old header mark (owner 12-18): installs a ready update,
                // otherwise checks now; the menu opens again so the answer is seen in this very line
                {
                  label: versionCheck.buttonLabel,
                  icon: <RefreshCw className={`h-3.5 w-3.5 ${versionCheck.busy ? 'animate-spin' : ''}`} />,
                  shortcut: versionCheck.downloading
                    ? `v${versionCheck.version} ↓${versionCheck.pct != null ? `${versionCheck.pct}%` : ''}`
                    : versionCheck.mark
                      ? `v${versionCheck.version} ${versionCheck.mark}`
                      : `v${versionCheck.version}`,
                  disabled: versionCheck.busy,
                  onSelect: () => {
                    void versionCheck.onClick();
                    if (!versionCheck.isReady) window.setTimeout(() => setOpenMenu('tray'), 0);
                  },
                },
                'separator',
                { label: t('header.tray_signout'), icon: <LogOut className="h-3.5 w-3.5" />, danger: true, onSelect: () => onLogout() },
              ] satisfies MenuEntry[]}
            />
          </div>
        </>
      }
    />
  );
};
