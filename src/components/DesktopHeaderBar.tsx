import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  Coins,
  Cpu,
  CreditCard,
  ExternalLink,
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
} from 'lucide-react';
import { api, ApiRequestError } from '../lib/api';
import { invokeCommand, isTauriEnvironment, listenEvent, openExternalUrl } from '../lib/bridge';
import { isPreviewRuntime, useI18n } from '../lib/ui-helpers';
import { useAppUpdater } from '../lib/updater';
import {
  buildCloudByollmModelsPayload,
  getProviderMeta,
  normalizeCloudByollmConfig,
} from '../features/byollm/byollmMeta';
import { useVerificationCenter } from '../features/verification';
import type {
  ByollmSlotKey,
  CloudByollmConfig,
  CloudByollmModelItem,
  FallbackMode,
} from '../types';
import { WebbeeLogo } from './BrandIcons';
import {
  ByollmQuickControl,
  type ByollmQuickSlotUpdate,
  type ByollmQuickTestResult,
} from './ByollmQuickControl';
import { DESKTOP_NAV_ITEMS, useDesktopShell } from './DesktopShellContext';
import { UnifiedSecurityCenter } from './UnifiedSecurityCenter';
import {
  UnifiedSessionsHub,
  type SessionsHubBackgroundTask,
  type SessionsHubConnectedSession,
} from './UnifiedSessionsHub';

type OpenMenuKind = 'app' | 'byollm' | 'sessions' | 'security' | 'tray' | null;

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
  if (raw === 'security' || raw === 'twostep') return 'security';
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
    byollm,
    cloudByollm,
    setCloudByollm,
  } = useDesktopShell();

  const [openMenu, setOpenMenu] = useState<OpenMenuKind>(() => getInitialPreviewMenu());
  const [activeTasks, setActiveTasks] = useState<SessionsHubBackgroundTask[]>(() =>
    isPreviewRuntime() ? PREVIEW_BACKGROUND_TASKS : []
  );
  const [connectedSessions, setConnectedSessions] = useState<SessionsHubConnectedSession[]>(() =>
    isPreviewRuntime() ? PREVIEW_CONNECTED_SESSIONS : []
  );
  const [tasksLoading, setTasksLoading] = useState(false);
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
      await api.getMe();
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

  const verification = useVerificationCenter({
    token: api.getToken(),
    gatewayUrl: settings.gateway_url,
    previewMode: isPreviewRuntime(),
    pollIntervalMs: 25_000,
    enabled: true,
  });

  const loadBackgroundActivity = useCallback(async () => {
    if (isPreviewRuntime()) {
      setActiveTasks(PREVIEW_BACKGROUND_TASKS);
      setConnectedSessions(PREVIEW_CONNECTED_SESSIONS);
      return;
    }
    setTasksLoading(true);
    try {
      const [tasksRes, sessionsRes] = await Promise.allSettled([
        api.getActiveTasks(),
        api.getActiveSessions(),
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
    let unlistenByollmPopover: (() => void) | undefined;
    void listenEvent<void>('tray-open-security', () => {
      setOpenMenu('security');
      void verification.refresh();
    }).then((fn) => {
      unlistenSecurity = fn;
    });
    void listenEvent<void>('tray-open-sessions', () => {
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

  const securityPendingCount = verification.pendingConfirmations.length;
  const hasWaitingAgent = useMemo(
    () => verification.agents.some((a) => a.state === 'wait' || a.state === 'fail'),
    [verification.agents]
  );

  useEffect(() => {
    if (!openMenu) return;
    const onPointerDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpenMenu(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenMenu(null);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [openMenu]);

  const balance = user.balance_tokens ?? user.balance;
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
  const isByollmActive = Boolean(
    effectiveCloudByollm?.enabled && connectedCloudProviders.length > 0
  );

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

  const handleQuickToggleByollm = useCallback(
    async (nextEnabled: boolean) => {
      if (byollmBusy) return;
      setByollmError(null);
      setByollmErrorHint(null);
      if (nextEnabled && connectedCloudProviders.length === 0) {
        goToSettingsTab('ai');
        return;
      }
      if (
        nextEnabled &&
        (!effectiveCloudByollm?.models?.main_model?.provider ||
          !effectiveCloudByollm?.models?.main_model?.model)
      ) {
        goToSettingsTab('ai');
        return;
      }
      if (isPreviewRuntime()) {
        applyByollmConfig({
          ...(effectiveCloudByollm || PREVIEW_CLOUD_BYOLLM),
          enabled: nextEnabled,
        });
        return;
      }
      setByollmBusy(true);
      try {
        const updated = await api.updateMyLlmConfig({ enabled: nextEnabled });
        applyByollmConfig(updated);
      } catch (e: unknown) {
        const parsed = extractByollmError(
          e,
          'Could not toggle BYOLLM',
          'Не удалось переключить BYOLLM',
          isRu
        );
        setByollmError(parsed.message);
        setByollmErrorHint(parsed.hint);
      } finally {
        setByollmBusy(false);
      }
    },
    [
      byollmBusy,
      connectedCloudProviders.length,
      effectiveCloudByollm,
      goToSettingsTab,
      applyByollmConfig,
      isRu,
    ]
  );

  const handleQuickToggleFailover = useCallback(
    async (nextFallback: FallbackMode) => {
      if (byollmBusy) return;
      setByollmError(null);
      setByollmErrorHint(null);
      if (isPreviewRuntime()) {
        applyByollmConfig({
          ...(effectiveCloudByollm || PREVIEW_CLOUD_BYOLLM),
          fallback_mode: nextFallback,
        });
        return;
      }
      setByollmBusy(true);
      try {
        const updated = await api.updateMyLlmConfig({ fallback_mode: nextFallback });
        applyByollmConfig(updated);
      } catch (e: unknown) {
        const parsed = extractByollmError(
          e,
          'Could not update failover policy',
          'Не удалось обновить политику failover',
          isRu
        );
        setByollmError(parsed.message);
        setByollmErrorHint(parsed.hint);
      } finally {
        setByollmBusy(false);
      }
    },
    [byollmBusy, effectiveCloudByollm, applyByollmConfig, isRu]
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

  const handleSelectSlotModel = useCallback(
    async (slot: ByollmSlotKey, next: ByollmQuickSlotUpdate) => {
      if (byollmBusy) return;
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

      if (slot === 'answer_checker') {
        if (next.checkerMode === 'platform' || (!next.provider && !next.model)) {
          nextModels.answer_checker = {
            ...nextModels.answer_checker,
            mode: 'platform',
            provider: '',
            model: '',
          };
        } else {
          nextModels.answer_checker = {
            ...nextModels.answer_checker,
            mode: 'custom',
            provider: next.provider,
            model: next.model,
            reasoning_effort: next.reasoningEffort ?? 'auto',
          };
        }
      } else {
        nextModels[slot] = {
          provider: next.provider,
          model: next.model,
          reasoning_effort: next.reasoningEffort ?? 'auto',
        };
      }

      if (isPreviewRuntime()) {
        applyByollmConfig({ ...baseConfig, models: nextModels });
        return;
      }

      // Build gateway-safe payload; strip reasoning_effort when model does not support reasoning
      const modelsPayload = buildCloudByollmModelsPayload(nextModels);
      if (slot !== 'answer_checker' && next.reasoningEffort === undefined && modelsPayload[slot]) {
        const slotObj = { ...(modelsPayload[slot] as unknown as Record<string, unknown>) };
        delete slotObj.reasoning_effort;
        (modelsPayload as Record<string, unknown>)[slot] = slotObj;
      }
      if (
        slot === 'answer_checker' &&
        next.reasoningEffort === undefined &&
        modelsPayload.answer_checker
      ) {
        const checkerObj = {
          ...(modelsPayload.answer_checker as unknown as Record<string, unknown>),
        };
        delete checkerObj.reasoning_effort;
        (modelsPayload as Record<string, unknown>).answer_checker = checkerObj;
      }

      setByollmBusy(true);
      try {
        const updated = await api.updateMyLlmConfig({ models: modelsPayload });
        applyByollmConfig(updated);
      } catch (e: unknown) {
        const parsed = extractByollmError(
          e,
          'Could not save model slot',
          'Не удалось сохранить модель слота',
          isRu
        );
        setByollmError(parsed.message);
        setByollmErrorHint(parsed.hint);
      } finally {
        setByollmBusy(false);
      }
    },
    [byollmBusy, effectiveCloudByollm, applyByollmConfig, isRu]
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

  const statusTitle =
    platformConn.state === 'connected'
      ? `${isRu ? 'Сессии и агенты Imperal Cloud' : 'Imperal Cloud Sessions & Agents'}${
          platformConn.latencyMs != null ? ` · ${platformConn.latencyMs} ms` : ''
        }`
      : `${statusLabel}${platformConn.detail ? `: ${platformConn.detail}` : ''}`;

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
              <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-subtle">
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
                    <span className="text-[10px] font-mono text-subtle">{item.shortcut}</span>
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
                <span className="text-[10px] font-mono text-subtle">⌘N</span>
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
            className="h-7 px-1.5 sm:px-2.5 rounded-lg bg-[var(--imp-color-primary)] text-[var(--imp-color-text-on-primary)] hover:opacity-90 disabled:opacity-70 inline-flex items-center gap-1 sm:gap-1.5 text-[11px] font-semibold shadow-sm transition-opacity whitespace-nowrap shrink-0 cursor-pointer"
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

        {/* 1. Canonical BYOLLM Quick Control Entry Point */}
        <div className={isUpdateReady ? 'relative hidden sm:block' : 'relative'}>
          <button
            type="button"
            data-testid="header-byollm-btn"
            onClick={() => setOpenMenu((m) => (m === 'byollm' ? null : 'byollm'))}
            aria-expanded={openMenu === 'byollm'}
            title={t('header.byollm_title')}
            className={`h-7 px-1.5 sm:px-2.5 rounded-lg border inline-flex items-center gap-1 sm:gap-1.5 text-[11px] font-medium transition-colors whitespace-nowrap ${
              openMenu === 'byollm'
                ? 'bg-[var(--imp-color-primary)]/16 border-[var(--imp-color-primary)] text-body'
                : isByollmActive
                  ? 'bg-[var(--imp-color-primary)]/12 border-[var(--imp-color-primary)]/40 text-body hover:border-[var(--imp-color-primary)]'
                  : 'bg-app border-hair text-body hover:border-[var(--imp-color-primary)]/50'
            }`}
          >
            <span
              className={`h-2 w-2 rounded-full shrink-0 ${
                isByollmActive
                  ? 'bg-[var(--imp-color-success)]'
                  : 'bg-[var(--imp-color-primary)]'
              }`}
            />
            <Cpu className="h-3 w-3 text-primary shrink-0" />
            <span
              className={`${
                isUpdateReady ? 'hidden lg:inline' : 'hidden sm:inline'
              } max-w-[82px] sm:max-w-[125px] truncate`}
            >
              {isByollmActive
                ? `${activeProviderLabel}${activeModelShort ? ` · ${activeModelShort}` : ''}`
                : t('header.byollm_managed')}
            </span>
            <ChevronDown className="hidden sm:inline-block h-3 w-3 text-muted shrink-0" />
          </button>

          {openMenu === 'byollm' && (
            <div
              role="dialog"
              data-testid="header-byollm-popover"
              className="fixed sm:absolute right-2 sm:right-0 top-11 sm:top-full sm:mt-2 w-[min(370px,calc(100vw-16px))] max-h-[min(80vh,640px)] overflow-y-auto overflow-x-hidden rounded-2xl border border-hair bg-panel shadow-2xl p-3 z-50"
            >
              <ByollmQuickControl
                config={effectiveCloudByollm}
                localByollm={byollm}
                locale={isRu ? 'ru' : 'en'}
                variant="popover"
                busy={byollmBusy}
                error={byollmError}
                errorHint={byollmErrorHint}
                onToggleEnabled={handleQuickToggleByollm}
                onToggleFallback={handleQuickToggleFailover}
                onSelectSlotModel={handleSelectSlotModel}
                onLoadSlotModels={handleLoadSlotModels}
                onTestSlot={handleTestSlot}
                onOpenFullSettings={() => goToSettingsTab('ai')}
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
                <span className="min-w-[14px] h-[14px] px-1 rounded-full bg-[var(--imp-color-primary)]/18 text-primary text-[9px] font-mono font-bold inline-flex items-center justify-center leading-none">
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
                  onSelectAgent={() => {
                    setOpenMenu(null);
                    setActiveNav('agents');
                  }}
                  onAttachConnectedSession={() => {
                    setOpenMenu(null);
                    setActiveNav('conversation');
                  }}
                  onOpenAgentsRoom={() => {
                    setOpenMenu(null);
                    setActiveNav('agents');
                  }}
                  onOpenAutomations={() => {
                    setOpenMenu(null);
                    setActiveNav('automations');
                  }}
                />
              </div>
            )}
          </div>

          {/* 3. Canonical Unified Security & Trust Shield (Approvals + Device Code + Trusted Devices) */}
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
              aria-label={isRu ? 'Безопасность, 2-Step и устройства' : 'Security, 2-Step & Devices'}
              title={
                securityPendingCount > 0
                  ? isRu
                    ? `Безопасность: ${securityPendingCount} ждут подтверждения`
                    : `Security: ${securityPendingCount} awaiting approval`
                  : isRu
                    ? 'Безопасность: 2-Step, коды и доверенные устройства'
                    : 'Security: 2-Step approvals, device codes & trusted devices'
              }
              className={`h-6 inline-flex items-center justify-center gap-1 rounded-lg transition-colors ${
                securityPendingCount > 0 ? 'px-1.5' : 'w-6'
              } ${
                openMenu === 'security'
                  ? 'bg-[var(--imp-color-primary)]/16 text-primary'
                  : securityPendingCount > 0
                    ? 'bg-[var(--imp-color-warning)]/14 text-[var(--imp-color-warning)] hover:bg-[var(--imp-color-warning)]/20'
                    : 'text-muted hover:text-body hover:bg-card'
              }`}
            >
              <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
              {securityPendingCount > 0 && (
                <span
                  data-testid="desktop-security-badge"
                  className="min-w-[15px] h-[15px] px-1 rounded-full bg-[var(--imp-color-danger)] text-[var(--imp-color-text-on-primary)] text-[10px] font-bold inline-flex items-center justify-center leading-none"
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

          {/* Credits Balance Chip (clickable -> Billing) */}
          {typeof balance === 'number' && (
            <button
              type="button"
              onClick={() => openBilling?.()}
              className="hidden sm:inline-flex items-center gap-1 px-2 py-1 rounded-lg hover:bg-card text-[11px] font-mono text-body transition-colors whitespace-nowrap"
              title={t('app.tokens_balance')}
            >
              <Coins className="h-3 w-3 text-primary shrink-0" />
              <span>{balance.toLocaleString()}</span>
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
              onClick={() => setOpenMenu((m) => (m === 'tray' ? null : 'tray'))}
              aria-expanded={openMenu === 'tray'}
              aria-label={t('header.tray_account')}
              title={`${user.nickname || user.email} (${user.plan})`}
              className="h-6 pl-0.5 pr-1.5 rounded-lg inline-flex items-center gap-1 hover:bg-card transition-colors"
            >
              <span className="h-5 w-5 rounded-full bg-[var(--imp-color-primary)]/18 border border-[var(--imp-color-primary)]/40 inline-flex items-center justify-center text-[10px] font-bold text-primary shrink-0">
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
                    <span className="px-1.5 py-0.5 rounded bg-[var(--imp-color-primary)]/15 text-primary text-[10px] font-mono uppercase shrink-0">
                      {user.plan || 'pro'}
                    </span>
                  </div>
                  <div className="text-[11px] text-muted truncate mt-0.5">{user.email}</div>
                  {typeof balance === 'number' && (
                    <div className="mt-1.5 pt-1.5 border-t border-hair flex items-center justify-between text-[11px]">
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
