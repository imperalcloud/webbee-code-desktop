import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useExclusivePopover } from '../lib/popover';
import { AppVersionChip } from './AppVersionChip';
import {
  ChevronDown,
  Coins,
  KeyRound,
  Sparkles,
  CreditCard,
  ExternalLink,
  HelpCircle,
  Laptop,
  Lock,
  LogOut,
  Menu,
  Moon,
  Plus,
  RefreshCw,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  Sun,
  Zap,
} from 'lucide-react';
import { api, ApiRequestError } from '../lib/api';
import { invokeCommand, isTauriEnvironment, listenEvent, openExternalUrl } from '../lib/bridge';
import { useLocalWork } from '../lib/localJobs';
import { localRunningCount } from './LocalTasksPanel';
import { isPreviewRuntime, useI18n } from '../lib/ui-helpers';
import { useAppUpdater } from '../lib/updater';
import {
  buildCloudByollmModelsPayload,
  getProviderMeta,
  isOwnKeyActive,
  normalizeCloudByollmConfig,
} from '../features/byollm/byollmMeta';
import { useLiveCenter } from '../features/verification/LiveCenter';
import type {
  ByollmSlotKey,
  CloudByollmConfig,
  CloudByollmModelItem,
} from '../types';
import { WebbeeLogo } from './BrandIcons';
import {
  ByollmQuickControl,
  type ByollmQuickChanges,
  type ByollmQuickTestResult,
} from './ByollmQuickControl';
import { DESKTOP_NAV_ITEMS, useDesktopShell } from './DesktopShellContext';
import { UnifiedSecurityCenter } from './UnifiedSecurityCenter';
import { NotificationBell } from './NotificationBell';
import { ConnectionBadge } from './ConnectionBadge';
import { requestOpenAgentsTarget } from '../lib/agentsNavigation';
import {
  UnifiedSessionsHub,
  type SessionsHubBackgroundTask,
  type SessionsHubTab,
  type SessionsHubConnectedSession,
} from './UnifiedSessionsHub';

type OpenMenuKind = 'app' | 'byollm' | 'sessions' | 'twostep' | 'security' | 'tray' | 'bell' | null;

interface TwoStepGateState {
  enabled: boolean;
  destructive: boolean;
  write: boolean;
  loaded: boolean;
}

const DEFAULT_TWO_STEP_STATE: TwoStepGateState = {
  enabled: true,
  destructive: true,
  write: false,
  loaded: false,
};

function parseTwoStepSettings(raw: unknown): TwoStepGateState {
  const root = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const settings =
    root.settings && typeof root.settings === 'object'
      ? (root.settings as Record<string, unknown>)
      : root;
  const actions =
    settings.confirmation_actions && typeof settings.confirmation_actions === 'object'
      ? (settings.confirmation_actions as Record<string, unknown>)
      : {};
  return {
    enabled:
      typeof settings.confirmation_enabled === 'boolean' ? settings.confirmation_enabled : true,
    destructive: typeof actions.destructive === 'boolean' ? actions.destructive : true,
    write: typeof actions.write === 'boolean' ? actions.write : false,
    loaded: true,
  };
}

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
  if (raw === 'twostep' || raw === '2step') return 'twostep';
  if (raw === 'sessions' || raw === 'monitor' || raw === 'agents') return 'sessions';
  if (raw === 'app') return 'app';
  if (raw === 'tray') return 'tray';
  return null;
}

function extractByollmError(err: unknown, fallbackEn: string, fallbackRu: string, isRu: boolean): {
  message: string;
  hint: string | null;
} {
  if (err instanceof ApiRequestError) {
    return {
      message: err.detail || (isRu ? fallbackRu : fallbackEn),
      hint: err.hint?.trim() || null,
    };
  }
  if (err instanceof Error && err.message.trim()) {
    return { message: err.message.trim(), hint: null };
  }
  return { message: isRu ? fallbackRu : fallbackEn, hint: null };
}

export const DesktopHeaderBar: React.FC = () => {
  const { t, locale } = useI18n();
  const isRu = locale === 'ru';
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
    onOpenCloudPanel,
    onLogout,
    cloudByollm,
    setCloudByollm,
    onPatchSettings,
  } = useDesktopShell();

  const [openMenu, setOpenMenu] = useState<OpenMenuKind>(() => getInitialPreviewMenu());
  const [twoStep, setTwoStep] = useState<TwoStepGateState>(() =>
    isPreviewRuntime()
      ? { enabled: true, destructive: true, write: true, loaded: true }
      : DEFAULT_TWO_STEP_STATE
  );
  const [twoStepBusy, setTwoStepBusy] = useState(false);
  const [twoStepError, setTwoStepError] = useState<string | null>(null);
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
        detail: isRu ? 'Нет сети' : 'Network offline',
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
  }, [isRu]);

  useEffect(() => {
    if (isPreviewRuntime()) return;
    void probePlatformConnection();
    const timer = window.setInterval(() => {
      void probePlatformConnection();
    }, 30_000);
    const onOnline = () => void probePlatformConnection();
    const onOffline = () => {
      setPlatformConn({
        state: 'offline',
        latencyMs: null,
        lastCheckedAt: Date.now(),
        detail: isRu ? 'Нет сети' : 'Network offline',
      });
    };
    const onFocus = () => void probePlatformConnection();
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    window.addEventListener('focus', onFocus);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('focus', onFocus);
    };
  }, [probePlatformConnection, isRu, settings.gateway_url]);

  // the one live feed (features/verification/LiveCenter), shared with the home
  const verification = useLiveCenter();

  const loadTwoStepSettings = useCallback(async () => {
    if (isPreviewRuntime()) {
      setTwoStep((prev) => ({ ...prev, loaded: true }));
      return;
    }
    try {
      const raw = isTauriEnvironment()
        ? await invokeCommand<unknown>('get_cloud_user_settings')
        : await api.getMySettings();
      setTwoStep(parseTwoStepSettings(raw));
      setTwoStepError(null);
    } catch (err) {
      setTwoStep((prev) => ({ ...prev, loaded: true }));
      setTwoStepError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  const updateTwoStepSettings = useCallback(
    async (next: Partial<Pick<TwoStepGateState, 'enabled' | 'destructive' | 'write'>>) => {
      if (twoStepBusy) return;
      const merged: TwoStepGateState = {
        enabled: next.enabled ?? twoStep.enabled,
        destructive: next.destructive ?? twoStep.destructive,
        write: next.write ?? twoStep.write,
        loaded: true,
      };
      setTwoStep(merged);
      setTwoStepError(null);
      if (isPreviewRuntime()) return;
      setTwoStepBusy(true);
      try {
        const patch = {
          confirmation_enabled: merged.enabled,
          confirmation_actions: {
            destructive: merged.destructive,
            write: merged.write,
          },
        };
        const updated = isTauriEnvironment()
          ? await invokeCommand<unknown>('update_cloud_user_settings', { patch })
          : await api.updateMySettings(patch);
        const parsed = parseTwoStepSettings(updated);
        setTwoStep(parsed);
        window.dispatchEvent(new CustomEvent('webbee-cloud-settings-updated', { detail: parsed }));
      } catch (err) {
        const isPolicy403 =
          (err instanceof ApiRequestError && err.status === 403) ||
          (err instanceof Error && /\b403\b|enforced|policy/i.test(err.message));
        setTwoStepError(
          isPolicy403
            ? isRu
              ? 'Переключение 2-Step Gate ограничено политикой роли в организации.'
              : '2-Step Gate is locked by your role policy.'
            : err instanceof Error
              ? err.message
              : String(err)
        );
        void loadTwoStepSettings();
      } finally {
        setTwoStepBusy(false);
      }
    },
    [twoStepBusy, twoStep.enabled, twoStep.destructive, twoStep.write, loadTwoStepSettings, isRu]
  );

  useEffect(() => {
    void loadTwoStepSettings();
    const onExternalSync = (e: Event) => {
      const detail = (e as CustomEvent<Partial<TwoStepGateState>>).detail;
      if (detail && typeof detail.enabled === 'boolean') {
        setTwoStep((prev) => ({
          enabled: detail.enabled ?? prev.enabled,
          destructive: detail.destructive ?? prev.destructive,
          write: detail.write ?? prev.write,
          loaded: true,
        }));
      } else {
        void loadTwoStepSettings();
      }
    };
    window.addEventListener('webbee-cloud-settings-updated', onExternalSync);
    return () => window.removeEventListener('webbee-cloud-settings-updated', onExternalSync);
  }, [loadTwoStepSettings]);

  const loadBackgroundActivity = useCallback(async () => {
    if (isPreviewRuntime()) {
      setActiveTasks(PREVIEW_BACKGROUND_TASKS);
      setConnectedSessions(PREVIEW_CONNECTED_SESSIONS);
      return;
    }
    setTasksLoading(true);
    try {
      const [tasksRes, sessionsRes] = await Promise.allSettled([
        api.getActiveTasks({ silent: true }),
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
  }, []);

  useEffect(() => {
    if (isPreviewRuntime()) return;
    void loadBackgroundActivity();
    const timer = window.setInterval(() => {
      void loadBackgroundActivity();
    }, 30_000);
    return () => window.clearInterval(timer);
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

  const securityPendingCount = verification.pendingConfirmations.length;

  // The tray's Security Center line shows the same state in colour (owner 12-12): red - something to decide now
  // (a paid action or one only a person may release, or a high-level gate); yellow - something waiting; green -
  // all good. Sent after each refresh of the Security Center data; unchanged states are not re-sent.
  const securityLevel = useMemo(() => {
    if (verification.loading && verification.confirmations.length === 0) return null;
    const pending = verification.pendingConfirmations;
    const urgent = pending.filter(
      (c) => c.requires_panel_release || c.human_only || (typeof c.level === 'number' && c.level >= 3)
    ).length;
    if (urgent > 0) return { level: 'urgent', count: urgent };
    if (pending.length > 0) return { level: 'attention', count: pending.length };
    return { level: 'ok', count: 0 };
  }, [verification.loading, verification.confirmations.length, verification.pendingConfirmations]);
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
          setByollmError(isRu ? 'Сначала выбери основную модель.' : 'Choose a main model first.');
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
        const parsed = extractByollmError(e, 'Could not save the AI settings', 'Не удалось сохранить настройки ИИ', isRu);
        setByollmError(parsed.message);
        setByollmErrorHint(parsed.hint);
        return false;
      } finally {
        setByollmBusy(false);
      }
    },
    [byollmBusy, connectedCloudProviders.length, effectiveCloudByollm, goToSettingsTab, applyByollmConfig, isRu]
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
        const parsed = extractByollmError(
          e,
          'Live probe failed',
          'Ошибка проверки модели',
          isRu
        );
        return {
          ok: false,
          detail: parsed.message,
          hint: parsed.hint,
          provider,
          model,
        };
      }
    },
    [isRu]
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
      ? isRu
        ? 'Нет связи'
        : 'Offline'
      : platformConn.state === 'degraded'
        ? isRu
          ? 'Нестабильно'
          : 'Degraded'
        : platformConn.state === 'connecting'
          ? isRu
            ? 'Подключение…'
            : 'Connecting…'
          : agentStatus.waiting || hasWaitingAgent
            ? t('app.status_waiting')
            : agentStatus.running
              ? t('app.status_working')
              : isRu
                ? 'Подключено'
                : 'Connected';

  // the dot and the number say themselves what they are (owner 12-14: "what is this 5?")
  const workingLine =
    activeSessionsCount > 0
      ? isRu
        ? `Сейчас в работе: ${activeSessionsCount} (агенты и задачи)`
        : `Working now: ${activeSessionsCount} (agents and tasks)`
      : isRu
        ? 'Сейчас ничего не работает'
        : 'Nothing is working now';
  const statusTitle =
    platformConn.state === 'connected'
      ? `${workingLine} · ${isRu ? 'нажми, чтобы увидеть всех' : 'press to see them all'}`
      : `${statusLabel}${platformConn.detail ? `: ${platformConn.detail}` : ''} · ${workingLine}`;

  return (
    <div
      ref={rootRef}
      data-macos-titlebar
      data-tauri-drag-region
      className="flex items-center justify-between gap-1 sm:gap-2 w-full max-w-full min-w-0 h-8"
    >
      {/* Left cluster: Mobile menu + Logical App Menu + Current Section */}
      <div className="flex items-center gap-1 sm:gap-1.5 min-w-0 shrink-0" data-macos-no-drag>
        <button
          type="button"
          onClick={() => setMobileNavOpen((prev) => !prev)}
          className="md:hidden h-7 w-7 inline-flex items-center justify-center rounded-lg border border-hair bg-app text-muted hover:text-body shrink-0"
          aria-label={t('app.menu')}
        >
          <Menu className="h-3.5 w-3.5" />
        </button>

        {/* Logical App Menu Dropdown */}
        <div className="relative">
          <button
            type="button"
            data-testid="desktop-app-menu-btn"
            onClick={() => setOpenMenu((m) => (m === 'app' ? null : 'app'))}
            aria-expanded={openMenu === 'app'}
            aria-label={t('header.app_menu')}
            className={`h-7 px-1.5 sm:px-2 rounded-lg border inline-flex items-center gap-1 sm:gap-1.5 text-xs font-semibold transition-colors ${
              openMenu === 'app'
                ? 'bg-raised border-[var(--imp-color-primary)]/45 text-body'
                : 'bg-app/80 border-hair text-body hover:bg-card hover:border-[var(--imp-color-border-strong)]'
            }`}
          >
            <WebbeeLogo className="h-4 w-4 rounded-md" alt="Webbee" />
            <span className="hidden sm:inline tracking-tight whitespace-nowrap">{t('app.name')}</span>
            <ChevronDown className="h-3 w-3 text-muted shrink-0" />
          </button>

          {openMenu === 'app' && (
            <div
              role="menu"
              data-testid="desktop-app-menu-popover"
              className="absolute left-0 top-full mt-1.5 w-60 rounded-xl border border-hair bg-panel shadow-2xl p-1.5 z-50 flex flex-col gap-0.5 text-xs"
            >
              <div className="px-2 py-1 text-2xs font-semibold uppercase tracking-wider text-subtle">
                {t('nav.section_space')}
              </div>
              {visibleNavItems.map((item) => {
                const active = activeNav === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setActiveNav(item.id);
                      setOpenMenu(null);
                    }}
                    className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-left transition-colors ${
                      active
                        ? 'bg-[var(--imp-color-primary)]/14 text-body font-semibold'
                        : 'text-muted hover:text-body hover:bg-card'
                    }`}
                  >
                    <span>{t(item.labelKey)}</span>
                    <span className="text-2xs font-mono text-subtle">{item.shortcut}</span>
                  </button>
                );
              })}

              <div className="my-1 border-t border-hair" />

              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setActiveNav('conversation');
                  triggerNewChat();
                  setOpenMenu(null);
                }}
                className="w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-left text-body hover:bg-card transition-colors"
              >
                <span className="inline-flex items-center gap-2">
                  <Plus className="h-3.5 w-3.5 text-primary" />
                  <span>{t('cmd.new_chat')}</span>
                </span>
                <span className="text-2xs font-mono text-subtle">⌘N</span>
              </button>

              {openWizard && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    openWizard();
                    setOpenMenu(null);
                  }}
                  className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-left text-muted hover:text-body hover:bg-card transition-colors"
                >
                  <SlidersHorizontal className="h-3.5 w-3.5 text-primary" />
                  <span>{t('header.configure_modules')}</span>
                </button>
              )}

              {onToggleHint && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    onToggleHint();
                    setOpenMenu(null);
                  }}
                  className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-left text-muted hover:text-body hover:bg-card transition-colors"
                >
                  <HelpCircle className="h-3.5 w-3.5 text-primary" />
                  <span>{t('header.toggle_hint')}</span>
                </button>
              )}

              <div className="my-1 border-t border-hair" />

              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  onOpenCloudPanel();
                  setOpenMenu(null);
                }}
                className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-left text-muted hover:text-body hover:bg-card transition-colors"
              >
                <ExternalLink className="h-3.5 w-3.5 text-primary" />
                <span>{t('header.tray_panel')}</span>
              </button>
            </div>
          )}
        </div>

        {/* the app's version, right by its name (owner 12-13); click checks for updates or installs a ready one */}
        <AppVersionChip variant="header" />

        {/* Active Section Breadcrumb */}
        <span className="hidden lg:inline-block text-subtle text-xs select-none">/</span>
        <span className="hidden lg:inline-block text-xs font-medium text-muted truncate max-w-[140px]">
          {t(`nav.${activeNav}`)}
        </span>
      </div>

      {/* Generous middle drag spacer so the user can always grab and drag the window cleanly */}
      <div
        data-tauri-drag-region
        className="flex-1 min-w-0 sm:min-w-[24px] h-full cursor-grab active:cursor-grabbing"
        aria-hidden="true"
      />

      {/* Right cluster: Update Ready + Unified BYOLLM Pill + Canonical System Tray (Sessions · Security · Credits · Theme · Account) */}
      <div className="flex items-center gap-1 sm:gap-1.5 min-w-0 shrink-0" data-macos-no-drag>
        {isUpdateReady && (
          <button
            type="button"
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
            className="h-7 px-1.5 sm:px-2.5 rounded-lg bg-[var(--imp-color-primary)] text-[var(--imp-color-text-on-primary)] hover:opacity-90 disabled:opacity-70 inline-flex items-center gap-1 sm:gap-1.5 text-xs font-semibold shadow-sm transition-opacity whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RefreshCw
              className={`h-3 w-3 shrink-0 ${isRestartingToUpdate ? 'animate-spin' : ''}`}
            />
            <span>
              {isRestartingToUpdate
                ? t('header.restarting_to_update')
                : t('header.restart_to_update')}
            </span>
          </button>
        )}
        {/* a failed update says why, right there (owner 12-13: it only spun; the reason hid in a tooltip) */}
        {isUpdateReady && updateRestartError && !isRestartingToUpdate && (
          <span
            role="alert"
            data-testid="desktop-update-error"
            title={updateRestartError}
            className="hidden md:inline max-w-[280px] truncate text-2xs text-[var(--imp-color-danger)] cursor-help"
          >
            {updateRestartError}
          </span>
        )}

        {/* 1. Canonical BYOLLM Quick Control Entry Point */}
        <div className={isUpdateReady ? 'relative hidden sm:block' : 'relative'}>
          {/* who answers - Imperal AI or the person's own key (owner 12-14: "one of our most important selling points"):
              a pill of its own, with the brand's edge; it says plainly what runs now and opens the one switch */}
          <div
            className={`rounded-[9px] p-px ${
              isByollmActive
                ? 'bg-gradient-to-r from-[var(--imp-color-success)] via-[var(--imp-color-primary)] to-violet-500'
                : 'bg-gradient-to-r from-[var(--imp-color-primary)] via-violet-500 to-fuchsia-500'
            } ${openMenu === 'byollm' ? 'shadow-[0_0_0_3px_rgba(99,102,241,0.18)]' : ''}`}
          >
            <button
              type="button"
              data-testid="header-byollm-btn"
              onClick={() => setOpenMenu((m) => (m === 'byollm' ? null : 'byollm'))}
              aria-expanded={openMenu === 'byollm'}
              title={
                isByollmActive
                  ? isRu
                    ? `Отвечает твой ключ: ${activeProviderLabel}${activeModelShort ? `, модель ${activeModelShort}` : ''}. Нажми, чтобы сменить`
                    : `Your own key answers: ${activeProviderLabel}${activeModelShort ? `, model ${activeModelShort}` : ''}. Press to change`
                  : isRu
                    ? 'Отвечает Imperal AI - лучшие модели под каждую задачу. Нажми, чтобы подключить свой ключ'
                    : 'Imperal AI answers - the best model for each task. Press to connect your own key'
              }
              className="h-[26px] px-2 sm:px-2.5 rounded-[8px] bg-[var(--imp-color-surface-1,#141419)] hover:bg-[var(--imp-color-surface-2,#1d1d24)] inline-flex items-center gap-1.5 text-xs whitespace-nowrap transition-colors"
            >
              {isByollmActive ? (
                <KeyRound className="h-3.5 w-3.5 text-[var(--imp-color-success)] shrink-0" />
              ) : (
                <Sparkles className="h-3.5 w-3.5 text-violet-400 shrink-0" />
              )}
              <span className={`${isUpdateReady ? 'hidden lg:inline-flex' : 'hidden sm:inline-flex'} items-baseline gap-1 max-w-[220px] min-w-0`}>
                <span className="font-semibold text-body truncate">
                  {isByollmActive ? activeProviderLabel : 'Imperal AI'}
                </span>
                <span className="text-2xs text-muted truncate">
                  {isByollmActive
                    ? activeModelShort || (isRu ? 'свой ключ' : 'own key')
                    : isRu ? 'авто' : 'auto'}
                </span>
              </span>
              <ChevronDown className="hidden sm:inline-block h-3 w-3 text-muted shrink-0" />
            </button>
          </div>

          {openMenu === 'byollm' && (
            <div
              role="dialog"
              data-testid="header-byollm-popover"
              className="fixed sm:absolute right-2 sm:right-0 top-11 sm:top-full sm:mt-2 w-[min(370px,calc(100vw-16px))] max-h-[min(80vh,640px)] overflow-y-auto overflow-x-hidden rounded-2xl border border-hair bg-panel shadow-2xl p-3 z-50"
            >
              <ByollmQuickControl
                config={effectiveCloudByollm}
                locale={isRu ? 'ru' : 'en'}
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

        {/* Canonical System Tray Cluster (Panel-style right tray — zero duplicate triggers) */}
        <div
          data-testid="desktop-system-tray"
          className="inline-flex items-center gap-1 rounded-xl border border-hair bg-app/90 px-1.5 py-0.5"
        >
          {/* 2. Canonical Sessions & Agents Hub Entry Point */}
          <div className="relative">
            <button
              type="button"
              data-testid="desktop-platform-status-btn"
              data-connection-state={platformConn.state}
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
              className={`h-6 inline-flex items-center justify-center gap-1 rounded-lg transition-colors ${
                activeSessionsCount > 0 ? 'px-1.5' : 'w-6'
              } ${
                openMenu === 'sessions'
                  ? 'bg-[var(--imp-color-primary)]/16 text-primary'
                  : 'hover:bg-card text-muted hover:text-body'
              }`}
              title={statusTitle}
              aria-label={statusTitle}
            >
              <span className={`status-dot ${statusDotClass}`} />
              {activeSessionsCount > 0 && (
                <span className="min-w-[14px] h-[14px] px-1 rounded-full bg-[var(--imp-color-primary)]/18 text-primary text-2xs font-mono font-bold inline-flex items-center justify-center leading-none">
                  {activeSessionsCount > 9 ? '9+' : activeSessionsCount}
                </span>
              )}
            </button>

            {openMenu === 'sessions' && (
              <div
                role="dialog"
                data-testid="desktop-sessions-hub-popover"
                className="fixed sm:absolute right-2 sm:right-0 top-11 sm:top-full sm:mt-2 w-[min(420px,calc(100vw-16px))] max-h-[min(80vh,640px)] overflow-y-auto overflow-x-hidden rounded-2xl border border-hair bg-panel shadow-2xl p-3 z-50"
              >
                <UnifiedSessionsHub
                  agents={verification.agents}
                  rooms={verification.rooms}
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
                  locale={isRu ? 'ru' : 'en'}
                  variant="popover"
                  refreshing={tasksLoading || verification.refreshing}
                  onRefresh={async () => {
                    await Promise.all([
                      probePlatformConnection(),
                      loadBackgroundActivity(),
                      verification.refresh(),
                    ]);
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

          {/* the connection, only when something is wrong (network spec 10c) */}
          <ConnectionBadge isRu={isRu} />

          {/* Notification bell as in the panel, with the sound switch in its header (owner 12-12) */}
          <NotificationBell
            isRu={isRu}
            soundOn={settings.notifications_sound !== false}
            onToggleSound={(next) => onPatchSettings({ notifications_sound: next })}
            open={openMenu === 'bell'}
            onOpenChange={(next) => setOpenMenu(next ? 'bell' : null)}
          />

          {/* 3. Canonical 2-Step Confirmation Gate Toggle (Global Autopilot vs Ask-Before-Act, synced with /v1/me/settings) */}
          <div className="relative">
            <button
              type="button"
              data-testid="desktop-twostep-btn"
              data-twostep-enabled={twoStep.enabled ? 'true' : 'false'}
              onClick={() => {
                const next = openMenu === 'twostep' ? null : 'twostep';
                setOpenMenu(next);
                if (next === 'twostep') void loadTwoStepSettings();
              }}
              aria-expanded={openMenu === 'twostep'}
              aria-label={
                twoStep.enabled
                  ? isRu
                    ? '2-Step Gate включён: требуется подтверждение действий'
                    : '2-Step Confirmation Gate ON: approvals required'
                  : isRu
                    ? '2-Step Gate выключен: режим автопилота (действовать автоматически)'
                    : '2-Step Confirmation Gate OFF: Auto-execute mode'
              }
              title={
                twoStep.enabled
                  ? isRu
                    ? 'Webbee спрашивает твоё «да» перед важными действиями. Нажми, чтобы изменить'
                    : 'Webbee asks for your yes before important actions. Press to change'
                  : isRu
                    ? 'Webbee действует сама, не спрашивая подтверждения. Нажми, чтобы изменить'
                    : 'Webbee acts on her own, without asking. Press to change'
              }
              className={`h-6 px-1.5 inline-flex items-center justify-center gap-1 rounded-lg border text-2xs font-semibold transition-colors whitespace-nowrap ${
                openMenu === 'twostep'
                  ? 'border-[var(--imp-color-primary)]/30 bg-[var(--imp-color-primary)]/16 text-primary'
                  : twoStep.enabled
                    ? 'border-transparent bg-[var(--imp-color-primary)]/12 text-primary hover:bg-[var(--imp-color-primary)]/20'
                    : 'border-[var(--imp-status-work-border)] bg-[var(--imp-status-work-bg)] text-[var(--imp-status-work-ink)] hover:brightness-105'
              }`}
            >
              {twoStep.enabled ? (
                <Lock className="h-3 w-3 shrink-0" />
              ) : (
                <Zap className="h-3 w-3 shrink-0" />
              )}
              <span className="hidden md:inline">
                {twoStep.enabled ? (isRu ? 'Спрашивает' : 'Asks first') : isRu ? 'Без вопросов' : 'No asking'}
              </span>
            </button>

            {openMenu === 'twostep' && (
              <div
                role="dialog"
                data-testid="desktop-twostep-popover"
                className="fixed sm:absolute right-2 sm:right-0 top-11 sm:top-full sm:mt-2 w-[min(340px,calc(100vw-16px))] rounded-2xl border border-hair bg-panel shadow-2xl p-3 z-50 flex flex-col gap-2.5 text-xs"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <div
                      className={`h-8 w-8 rounded-lg inline-flex items-center justify-center shrink-0 ${
                        twoStep.enabled
                          ? 'bg-[var(--imp-color-primary)]/14 text-primary'
                          : 'border border-[var(--imp-status-work-border)] bg-[var(--imp-status-work-bg)] text-[var(--imp-status-work-ink)]'
                      }`}
                    >
                      {twoStep.enabled ? (
                        <Lock className="h-4 w-4" />
                      ) : (
                        <Zap className="h-4 w-4" />
                      )}
                    </div>
                    <div className="min-w-0">
                      <div className="font-semibold text-body truncate">
                        {isRu ? '2-Step Confirmation Gate' : '2-Step Confirmation Gate'}
                      </div>
                      <div className="text-xs text-muted leading-snug">
                        {twoStep.enabled
                          ? isRu
                            ? 'Webbee запрашивает подтверждение перед действиями'
                            : 'Webbee asks your approval before acting'
                          : isRu
                            ? 'Автопилот: Webbee действует автоматически'
                            : 'Auto mode: Webbee executes without asking'}
                      </div>
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-app border border-hair">
                  <button
                    type="button"
                    data-testid="twostep-mode-on-btn"
                    disabled={twoStepBusy}
                    onClick={() => void updateTwoStepSettings({ enabled: true })}
                    className={`min-h-[34px] px-2.5 py-1.5 rounded-lg border inline-flex items-center justify-center gap-1.5 text-xs font-semibold transition-colors ${
                      twoStep.enabled
                        ? 'border-transparent bg-[var(--imp-color-primary)] text-[var(--imp-color-text-on-primary)] shadow-xs'
                        : 'border-transparent text-muted hover:text-body hover:bg-card'
                    }`}
                  >
                    <Lock className="h-3.5 w-3.5 shrink-0" />
                    <span>{isRu ? '2-Step (Вкл)' : '2-Step ON'}</span>
                  </button>
                  <button
                    type="button"
                    data-testid="twostep-mode-off-btn"
                    disabled={twoStepBusy}
                    onClick={() => void updateTwoStepSettings({ enabled: false })}
                    className={`min-h-[34px] px-2.5 py-1.5 rounded-lg border inline-flex items-center justify-center gap-1.5 text-xs font-semibold transition-colors ${
                      !twoStep.enabled
                        ? 'border-[var(--imp-status-work-border)] bg-[var(--imp-status-work-bg)] text-[var(--imp-status-work-ink)] shadow-xs'
                        : 'border-transparent text-muted hover:text-body hover:bg-card'
                    }`}
                  >
                    <Zap className="h-3.5 w-3.5 shrink-0" />
                    <span>{isRu ? 'На автомате' : 'Auto Mode'}</span>
                  </button>
                </div>

                <div className="flex flex-col gap-1.5">
                  <label
                    className={`flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl border border-hair bg-app cursor-pointer ${
                      !twoStep.enabled ? 'opacity-55' : ''
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-body">
                        {isRu ? 'Опасные операции (destructive)' : 'Destructive actions'}
                      </div>
                      <div className="text-2xs text-muted">
                        {isRu ? 'Удаление, сброс, необратимые команды' : 'Deletes, purges, irreversible actions'}
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      data-testid="twostep-destructive-toggle"
                      disabled={twoStepBusy || !twoStep.enabled}
                      checked={twoStep.destructive}
                      onChange={(e) =>
                        void updateTwoStepSettings({ destructive: e.target.checked })
                      }
                      className="h-4 w-4 accent-[var(--imp-color-primary)] shrink-0"
                    />
                  </label>

                  <label
                    className={`flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl border border-hair bg-app cursor-pointer ${
                      !twoStep.enabled ? 'opacity-55' : ''
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-body">
                        {isRu ? 'Операции записи (write)' : 'Write & state changes'}
                      </div>
                      <div className="text-2xs text-muted">
                        {isRu ? 'Отправка писем, правки, изменения настроек' : 'Sending messages, edits & updates'}
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      data-testid="twostep-write-toggle"
                      disabled={twoStepBusy || !twoStep.enabled}
                      checked={twoStep.write}
                      onChange={(e) => void updateTwoStepSettings({ write: e.target.checked })}
                      className="h-4 w-4 accent-[var(--imp-color-primary)] shrink-0"
                    />
                  </label>
                </div>

                {twoStepError && (
                  <div className="text-xs text-[var(--imp-color-danger)] px-1">
                    {twoStepError}
                  </div>
                )}

                <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-hair text-xs text-muted">
                  <span className="truncate">
                    {isRu ? 'Синхронизировано с Imperal Cloud' : 'Synced across Imperal Cloud'}
                  </span>
                  <button
                    type="button"
                    onClick={() => goToSettingsTab('ai')}
                    className="shrink-0 px-2 py-0.5 rounded-md border border-hair bg-app text-body hover:bg-card font-medium transition-colors"
                  >
                    {isRu ? 'Все настройки' : 'Full settings'}
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* 4. Canonical Security Center Shield (Yellow/Amber Shield: Pending Approvals, Device Codes & Trusted Devices) */}
          <div className="relative">
            <button
              type="button"
              data-testid="desktop-security-btn"
              onClick={() => {
                const next = openMenu === 'security' ? null : 'security';
                setOpenMenu(next);
                if (next === 'security') void verification.refresh();
              }}
              aria-expanded={openMenu === 'security'}
              aria-label={isRu ? 'Центр безопасности и устройства' : 'Security Center & Devices'}
              title={
                securityPendingCount > 0
                  ? isRu
                    ? `Центр безопасности: ${securityPendingCount} ждут решения`
                    : `Security Center: ${securityPendingCount} awaiting decision`
                  : isRu
                    ? 'Центр безопасности: запросы, коды входа и доверенные устройства'
                    : 'Security Center: approvals, device codes & trusted devices'
              }
              className={`h-6 inline-flex items-center justify-center gap-1 rounded-lg transition-colors ${
                securityPendingCount > 0 ? 'px-1.5' : 'w-6'
              } ${
                // one colour rule with the tray (owner 12-12): green all good, yellow waiting, red urgent, grey loading
                // fixed status colours, the same on every theme (owner 12-12), like the tray's coloured marks
                securityLevel?.level === 'urgent'
                  ? 'bg-red-500/15 text-red-500 hover:bg-red-500/25'
                  : securityLevel?.level === 'attention'
                    ? 'bg-amber-500/15 text-amber-500 hover:bg-amber-500/25'
                    : securityLevel?.level === 'ok'
                      ? `text-emerald-500 hover:bg-emerald-500/15 ${openMenu === 'security' ? 'bg-emerald-500/15' : ''}`
                      : 'text-muted hover:bg-card'
              }`}
            >
              <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
              {securityPendingCount > 0 && (
                <span
                  data-testid="desktop-security-badge"
                  className="min-w-[15px] h-[15px] px-1 rounded-full bg-[var(--imp-color-danger)] text-[var(--imp-color-text-on-primary)] text-2xs font-bold inline-flex items-center justify-center leading-none"
                >
                  {securityPendingCount > 9 ? '9+' : securityPendingCount}
                </span>
              )}
            </button>

            {openMenu === 'security' && (
              <div
                role="dialog"
                data-testid="desktop-security-popover"
                className="fixed sm:absolute right-2 sm:right-0 top-11 sm:top-full sm:mt-2 w-[min(420px,calc(100vw-16px))] max-h-[min(80vh,640px)] overflow-y-auto overflow-x-hidden rounded-2xl border border-hair bg-panel shadow-2xl p-3 z-50"
              >
                <UnifiedSecurityCenter
                  confirmations={verification.confirmations}
                  sessions={verification.sessions}
                  locale={isRu ? 'ru' : 'en'}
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
                  onOpenDevicesSettings={() => goToSettingsTab('devices')}
                />
              </div>
            )}
          </div>

          {/* Live Credits Balance Chip (clickable -> Billing, auto-synced with /v1/billing/wallet) */}
          {typeof balance === 'number' && (
            <button
              type="button"
              data-testid="desktop-credits-balance-btn"
              onClick={() => {
                void refreshWallet?.();
                openBilling?.();
              }}
              className="hidden sm:inline-flex items-center gap-1 px-2 py-1 rounded-lg hover:bg-card text-xs font-mono text-body transition-colors whitespace-nowrap"
              title={`${isRu ? 'Баланс' : 'Balance'}: ${balance.toLocaleString()} ${isRu ? 'кредитов' : 'credits'}${
                wallet?.plan ? ` · ${wallet.plan}` : ''
              } · ${isRu ? 'нажми, чтобы пополнить' : 'press to top up'}`}
            >
              <Coins className="h-3 w-3 text-primary shrink-0" />
              <span className="tabular-nums">{balance.toLocaleString()}</span>
              <span className="hidden lg:inline font-sans text-2xs text-muted">{isRu ? 'кредитов' : 'credits'}</span>
            </button>
          )}

          {/* Theme Toggle */}
          <button
            type="button"
            onClick={onToggleTheme}
            className="h-6 w-6 inline-flex items-center justify-center rounded-lg text-muted hover:text-body hover:bg-card transition-colors"
            title={
              resolvedTheme === 'dark' ? t('app.theme_toggle_light') : t('app.theme_toggle_dark')
            }
            aria-label={
              resolvedTheme === 'dark' ? t('app.theme_toggle_light') : t('app.theme_toggle_dark')
            }
          >
            {resolvedTheme === 'dark' ? (
              <Sun className="h-3.5 w-3.5" />
            ) : (
              <Moon className="h-3.5 w-3.5" />
            )}
          </button>

          {/* Account & System Tray Popover Trigger */}
          <div className="relative">
            <button
              type="button"
              data-testid="desktop-tray-account-btn"
              onClick={() => {
                const next = openMenu === 'tray' ? null : 'tray';
                setOpenMenu(next);
                if (next === 'tray') void refreshWallet?.();
              }}
              aria-expanded={openMenu === 'tray'}
              aria-label={t('header.tray_account')}
              title={`${user.nickname || user.email} (${user.plan})`}
              className="h-6 pl-0.5 pr-1.5 rounded-lg inline-flex items-center gap-1 hover:bg-card transition-colors"
            >
              <span className="h-5 w-5 rounded-full bg-[var(--imp-color-primary)]/18 border border-[var(--imp-color-primary)]/40 inline-flex items-center justify-center text-2xs font-bold text-primary shrink-0">
                {(user.nickname || user.email || 'U')[0].toUpperCase()}
              </span>
              <ChevronDown className="h-3 w-3 text-muted shrink-0" />
            </button>

            {openMenu === 'tray' && (
              <div
                role="menu"
                data-testid="desktop-tray-popover"
                className="absolute right-0 top-full mt-2 w-64 rounded-xl border border-hair bg-panel shadow-2xl p-2 z-50 flex flex-col gap-1 text-xs"
              >
                <div className="px-2.5 py-2 rounded-lg bg-app border border-hair">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-body truncate">
                      {user.nickname || user.email}
                    </span>
                    <span className="px-1.5 py-0.5 rounded bg-[var(--imp-color-primary)]/15 text-primary text-2xs font-mono uppercase shrink-0">
                      {user.plan || 'pro'}
                    </span>
                  </div>
                  <div className="text-xs text-muted truncate mt-0.5">{user.email}</div>
                  {typeof balance === 'number' && (
                    <div className="mt-1.5 pt-1.5 border-t border-hair flex items-center justify-between text-xs">
                      <span className="text-muted">{t('app.tokens_balance')}</span>
                      <span className="font-mono font-semibold text-body">
                        {balance.toLocaleString()}
                      </span>
                    </div>
                  )}
                </div>

                <button
                  type="button"
                  role="menuitem"
                  onClick={() => goToSettingsTab('account')}
                  className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-left text-body hover:bg-card transition-colors"
                >
                  <Settings className="h-3.5 w-3.5 text-primary" />
                  <span>{t('header.tray_settings')}</span>
                </button>

                <button
                  type="button"
                  role="menuitem"
                  onClick={() => goToSettingsTab('devices')}
                  className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-left text-body hover:bg-card transition-colors"
                >
                  <Laptop className="h-3.5 w-3.5 text-primary" />
                  <span>{t('settings.nav_devices')}</span>
                </button>

                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    openBilling?.();
                    setOpenMenu(null);
                  }}
                  className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-left text-body hover:bg-card transition-colors"
                >
                  <CreditCard className="h-3.5 w-3.5 text-primary" />
                  <span>{t('header.tray_billing')}</span>
                </button>

                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    onOpenCloudPanel();
                    setOpenMenu(null);
                  }}
                  className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-left text-body hover:bg-card transition-colors"
                >
                  <ExternalLink className="h-3.5 w-3.5 text-primary" />
                  <span>{t('header.tray_panel')}</span>
                </button>

                <div className="my-1 border-t border-hair" />

                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setOpenMenu(null);
                    onLogout();
                  }}
                  className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-left text-[var(--imp-color-danger)] hover:bg-[var(--imp-color-danger)]/10 transition-colors"
                >
                  <LogOut className="h-3.5 w-3.5" />
                  <span>{t('header.tray_signout')}</span>
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
