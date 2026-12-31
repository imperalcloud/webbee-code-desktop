import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Blocks,
  Bot,
  Check,
  CheckSquare,
  CreditCard,
  FileText,
  GitBranch,
  Globe,
  Laptop,
  Layers,
  LogOut,
  Mail,
  Moon,
  Radio,
  RefreshCw,
  Settings,
  Shield,
  Sun,
  Volume2,
  VolumeX,
} from 'lucide-react';
import {
  WorkspaceActivityPulseIcon,
  WorkspaceBellIcon,
  WorkspacePopoverAction,
  WorkspacePopoverActions,
  WorkspacePopoverDivider,
  WorkspacePopoverHeader,
  WorkspacePopoverMeta,
  WorkspacePopoverMetaRow,
  WorkspaceRail,
  WorkspaceRailAvatar,
  WorkspaceRailButton,
  WorkspaceRailByoButton,
  WorkspaceRailCredits,
  WorkspaceRailPopover,
  WorkspaceShieldIcon,
  useWorkspaceHoverPopover,
} from '@imperal/ui-kit/workspace';
import {
  reconcileInstalledExtensions,
  useAppIconSvg,
  useDesktopShell,
  type BellNotification,
  type BellTarget,
} from '@imperal/ui-kit/shell';
import {
  UnifiedSecurityCenter,
  buildCloudByollmModelsPayload,
  isOwnKeyActive,
  normalizeCloudByollmConfig,
  type ByollmQuickChanges,
  type ByollmQuickTestResult,
  type ByollmSlotKey,
  type CloudByollmConfig,
  type CloudByollmModelItem,
  type InstalledExtensionItem,
  type SessionsHubBackgroundTask,
  type SessionsHubConnectedSession,
  type SessionsHubTab,
} from '@imperal/ui-kit/work';
import { Button, IconButton } from '@imperal/ui-kit/controls';
import { api, ApiRequestError, isAdminUser } from '../lib/api';
import { dispatchOpenBilling } from '../lib/billingPayments';
import { invokeCommand, isTauriEnvironment, listenEvent, openExternalUrl } from '../lib/bridge';
import { useConnectivity } from '../lib/connectivity';
import { prefetchExtensionApp } from '../lib/extensionPanels';
import { fetchInstalledExtensions } from '../lib/installedApps';
import { useLocalWork } from '../lib/localJobs';
import { localRunningCount } from './LocalTasksPanel';
import { RemoteControlModal } from './RemoteControlModal';
import { isPreviewRuntime, useI18n } from '../lib/ui-helpers';
import { useAppUpdater } from '../lib/updater';
import { useLiveCenter } from '../features/verification/LiveCenter';
import { SIGN_IN_NOTIFICATION_KIND } from '../features/verification/useVerificationCenter';
import { WEBBEE_NOTIFICATION_CLICK_EVENT, type NotificationClickTarget } from '../lib/notifications';
import {
  applyBellSyncEvent,
  desktopBellSource,
  markBellNotificationsSeen,
  subscribeBellSync,
} from '../lib/bellSource';
import { requestOpenAgentsTarget } from '../lib/agentsNavigation';
import { requestOpenAgentChat } from '../lib/openAgentRequest';
import { UnifiedSessionsHubDesktop } from './UnifiedSessionsHubDesktop';
import { buildTrayAgentsPayload, useLocalMachineContext } from '../lib/liveAgents';
import { useLocalAgentSessionIds } from '../features/conversations/agentSessionsStore';
import { ByollmQuickControlDesktop } from './ByollmQuickControlDesktop';
import { IncomingSharesPanel } from './IncomingSharesPanel';
import { useAppVersionCheck } from './AppVersionChip';
import { securitySettingsUrl } from '../lib/panelLinks';
import { lookupDeviceCode } from '../features/verification/deviceLookup';
import { canReleaseOnThisDevice } from '../lib/deviceRelease';
import { currentLocale, tx } from '../lib/i18n';
import { resolvePinned } from '../lib/pinnedApps';
import {
  getDesktopBrowserState,
  subscribeDesktopBrowser,
  toggleDesktopBrowser,
} from '../lib/desktopBrowser';

type TopRailPopoverKind = 'activity' | 'notifications' | 'security' | null;
type BottomRailPopoverKind = 'credits' | 'byollm' | 'account';

const BYO_QUICK_PROVIDERS: ReadonlyArray<{ id: string; label: string; providerKey: string; defaultModel: string }> = [
  { id: 'imperal', label: 'Imperal Cloud', providerKey: '', defaultModel: '' },
  { id: 'openai', label: 'OpenAI API', providerKey: 'openai', defaultModel: 'gpt-4.1' },
  { id: 'anthropic', label: 'Anthropic API', providerKey: 'anthropic', defaultModel: 'claude-sonnet-4' },
  { id: 'gemini', label: 'Google Gemini API', providerKey: 'gemini', defaultModel: 'gemini-2.5-pro' },
];

const RAIL_APPS_ORDER_KEY = 'webbee_rail_apps_order_v1';
const LOCKED_CORE_RAIL_APPS: ReadonlyArray<{ app_id: string; name: string; description: string }> = [
  { app_id: 'notes', name: 'Notes', description: 'Quick notes and scratchpad' },
  { app_id: 'mail', name: 'Email', description: 'Unified inbox & triage' },
];

function loadRailAppsOrder(): string[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(RAIL_APPS_ORDER_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string' && Boolean(v.trim())) : [];
  } catch {
    return [];
  }
}

function saveRailAppsOrder(ids: string[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(RAIL_APPS_ORDER_KEY, JSON.stringify(ids));
  } catch {
    // ignore storage quota errors
  }
}

const PREVIEW_CLOUD_BYOLLM: CloudByollmConfig = normalizeCloudByollmConfig({
  enabled: false,
  fallback_mode: 'platform',
  providers: {
    openrouter: {
      has_key: true,
      key_hint: 'sk-or-v1-...9f4a',
      auth_mode: 'oauth',
      base_url: 'https://openrouter.ai/api/v1',
      models_count: 214,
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
];

const PREVIEW_BACKGROUND_TASKS: SessionsHubBackgroundTask[] = [
  {
    id: 'task-preview-1',
    title: 'Workspace shell & tokens check',
    status: 'running',
    kind: 'marathon',
    progress: 78,
    detail: 'Verifying dark & light surfaces across Desktop',
  },
];

function formatCompactBalance(balance: number | null | undefined): string {
  if (typeof balance !== 'number' || !Number.isFinite(balance)) return '0';
  const abs = Math.abs(balance);
  if (abs >= 1_000_000) return `${(balance / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (abs >= 10_000) return `${Math.round(balance / 1_000)}k`;
  if (abs >= 1_000) return `${(balance / 1_000).toFixed(1).replace(/\.0$/, '')}k`;
  return String(Math.round(balance));
}

function extractByollmError(err: unknown, fallback: string): { message: string; hint: string | null } {
  if (err instanceof ApiRequestError) {
    return { message: err.detail || fallback, hint: err.hint?.trim() || null };
  }
  if (err instanceof Error && err.message.trim()) {
    return { message: err.message.trim(), hint: null };
  }
  return { message: fallback, hint: null };
}

const DISMISSED_NOTIFS_KEY = 'webbee_desktop_dismissed_notifs_v1';

function loadDismissedNotifKeys(): Set<string> {
  if (typeof window === 'undefined') return new Set();
  try {
    const raw = window.localStorage.getItem(DISMISSED_NOTIFS_KEY);
    if (!raw) return new Set();
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? new Set(arr.filter((v): v is string => typeof v === 'string')) : new Set();
  } catch {
    return new Set();
  }
}

function saveDismissedNotifKeys(keys: Set<string>): void {
  if (typeof window === 'undefined') return;
  try {
    const trimmed = Array.from(keys).slice(-200);
    window.localStorage.setItem(DISMISSED_NOTIFS_KEY, JSON.stringify(trimmed));
  } catch {
    // ignore storage quota errors
  }
}

function getBellItemKey(item: BellNotification): string {
  const id = typeof item.id === 'string' && item.id.trim() ? item.id.trim() : '';
  if (id) return `id:${id}`;
  const text = (item.title || item.message || '').trim();
  const ts = (item.timestamp || '').trim();
  return `ts:${ts}|${text.slice(0, 80)}`;
}

function getBellItemDisplay(item: BellNotification): { title: string; body: string } | null {
  const title = (item.title || item.message || '').trim();
  if (!title) return null;
  const rawBody = (item.body || '').trim();
  const body = rawBody && rawBody !== title ? rawBody : '';
  return { title, body };
}

function userInitials(nickname?: string | null, email?: string | null): string {
  const raw = (nickname || email || 'U').trim();
  const parts = raw.split(/[\s._@-]+/).filter(Boolean);
  if (parts.length >= 2) return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  return raw.slice(0, 2).toUpperCase() || 'U';
}

function RailAppVectorFallback({ appId }: { appId: string }) {
  const id = appId.toLowerCase();
  if (id.includes('note') || id.includes('doc') || id.includes('thought')) {
    return <FileText className="ws-rail-app-fallback-svg" aria-hidden="true" />;
  }
  if (id.includes('task')) {
    return <CheckSquare className="ws-rail-app-fallback-svg" aria-hidden="true" />;
  }
  if (id.includes('mail')) {
    return <Mail className="ws-rail-app-fallback-svg" aria-hidden="true" />;
  }
  if (id.includes('git')) {
    return <GitBranch className="ws-rail-app-fallback-svg" aria-hidden="true" />;
  }
  if (id.includes('auto') || id.includes('bot') || id.includes('gemini')) {
    return <Bot className="ws-rail-app-fallback-svg" aria-hidden="true" />;
  }
  if (id.includes('stripe') || id.includes('plaid') || id.includes('bill')) {
    return <CreditCard className="ws-rail-app-fallback-svg" aria-hidden="true" />;
  }
  if (id.includes('admin') || id.includes('sharelock')) {
    return <Shield className="ws-rail-app-fallback-svg" aria-hidden="true" />;
  }
  if (id.includes('web') || id.includes('wordpress') || id.includes('google') || id.includes('bing')) {
    return <Globe className="ws-rail-app-fallback-svg" aria-hidden="true" />;
  }
  return <Blocks className="ws-rail-app-fallback-svg" aria-hidden="true" />;
}

/**
 * Renders the real marketplace app icon in the monochrome left rail:
 * 1. Sanitized inline SVG (via Rust gateway proxy in Tauri or CORS-enabled gateway)
 * 2. Direct <img> tag in browser runtimes (bypasses fetch CORS cleanly, themed via CSS filter)
 * 3. Crisp vector Lucide glyph if offline / 404 — never falls back to initials letters.
 */
function RailAppIcon({ appId, name }: { appId: string; name: string }) {
  const icon = useAppIconSvg(appId);
  const [imgFailed, setImgFailed] = useState(false);
  const iconUrl = useMemo(() => api.getMarketplaceAppIconUrl(appId), [appId]);

  useEffect(() => {
    setImgFailed(false);
  }, [appId]);

  if (icon.status === 'svg') {
    return (
      <span
        role="img"
        aria-label={name}
        className="ws-rail-app-icon"
        dangerouslySetInnerHTML={{ __html: icon.svg }}
      />
    );
  }

  if (iconUrl && !imgFailed && (!isTauriEnvironment() || icon.status === 'missing')) {
    return (
      <img
        src={iconUrl}
        alt=""
        aria-hidden="true"
        draggable={false}
        loading="lazy"
        className="ws-rail-app-img"
        onError={() => setImgFailed(true)}
      />
    );
  }

  if (icon.status === 'loading') {
    return <span className="ws-rail-app-icon" aria-hidden="true" />;
  }

  return (
    <span className="ws-rail-app-icon" aria-hidden="true">
      <RailAppVectorFallback appId={appId} />
    </span>
  );
}

/**
 * Zone 1: Canonical 50px Left Icon Rail (Variant A) for Webbee Desktop.
 * Uses strictly `@imperal/ui-kit/workspace` primitives with zero local look classes,
 * while preserving live Activity, Notifications, Security Center, BYOLLM, Credits,
 * installed apps, account menu, updater status, and native OS tray sync.
 */
export const DesktopWorkspaceRail: React.FC = () => {
  const { t, locale } = useI18n();
  const {
    user,
    wallet,
    refreshWallet,
    resolvedTheme,
    activeNav,
    setActiveNav,
    activeExtAppId,
    openExtApp,
    agentStatus,
    settings,
    openBilling,
    openSettingsSection,
    onToggleTheme,
    onLogout,
    cloudByollm,
    setCloudByollm,
    onPatchSettings,
    apps,
    startLauncherOpen,
  } = useDesktopShell();
  const versionCheck = useAppVersionCheck();
  const connectivity = useConnectivity();
  const verification = useLiveCenter();
  const {
    updateStatus,
    isReady: isUpdateReady,
    restarting: isRestartingToUpdate,
    restartToUpdate,
  } = useAppUpdater();

  const [openPopover, setOpenPopover] = useState<TopRailPopoverKind>(null);
  const [remoteControlOpen, setRemoteControlOpen] = useState(false);
  const [selectedByoQuickLabel, setSelectedByoQuickLabel] = useState<string>('Imperal Cloud');
  const [byoManageMode, setByoManageMode] = useState(false);
  const bottomPopover = useWorkspaceHoverPopover<BottomRailPopoverKind>({
    openDelayMs: 90,
    closeDelayMs: 160,
    onOpen: (kind) => {
      setOpenPopover(null);
      if (kind !== 'byollm') setByoManageMode(false);
      if (kind === 'credits' || kind === 'account') {
        void refreshWallet?.();
      }
    },
  });
  const [railAppsOrder, setRailAppsOrder] = useState<string[]>(loadRailAppsOrder);
  const [draggingRailAppId, setDraggingRailAppId] = useState<string | null>(null);
  const [railAppDropTarget, setRailAppDropTarget] = useState<{ id: string; pos: 'before' | 'after' } | null>(null);

  const closeAnyPopover = useCallback(() => {
    setOpenPopover(null);
    setByoManageMode(false);
    bottomPopover.close();
  }, [bottomPopover]);

  const openTopPopover = useCallback(
    (next: TopRailPopoverKind) => {
      setByoManageMode(false);
      bottomPopover.close();
      setOpenPopover(next);
    },
    [bottomPopover]
  );
  const [hubTab, setHubTab] = useState<SessionsHubTab>('agents');
  const [remoteSignal, setRemoteSignal] = useState(0);
  const [activeTasks, setActiveTasks] = useState<SessionsHubBackgroundTask[]>(() =>
    isPreviewRuntime() ? PREVIEW_BACKGROUND_TASKS : []
  );
  const [connectedSessions, setConnectedSessions] = useState<SessionsHubConnectedSession[]>(() =>
    isPreviewRuntime() ? PREVIEW_CONNECTED_SESSIONS : []
  );
  const [tasksLoading, setTasksLoading] = useState(false);

  const [bellItems, setBellItems] = useState<BellNotification[]>([]);
  const [bellUnseen, setBellUnseen] = useState(() => (isPreviewRuntime() ? 2 : 0));
  const [bellLoading, setBellLoading] = useState(false);
  const [dismissedNotifKeys, setDismissedNotifKeys] = useState<Set<string>>(loadDismissedNotifKeys);
  const [showEarlierNotifs, setShowEarlierNotifs] = useState(false);
  const viewedInOpenRef = useRef<string[]>([]);

  const [byollmBusy, setByollmBusy] = useState(false);
  const [byollmError, setByollmError] = useState<string | null>(null);
  const [byollmErrorHint, setByollmErrorHint] = useState<string | null>(null);
  const [previewByollm, setPreviewByollm] = useState<CloudByollmConfig>(PREVIEW_CLOUD_BYOLLM);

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

  const [browserSnap, setBrowserSnap] = useState<{ open: boolean; agentActive: boolean }>(() => {
    const s = getDesktopBrowserState();
    return { open: s.open, agentActive: s.agentControl.active };
  });
  useEffect(() => {
    return subscribeDesktopBrowser(() => {
      const s = getDesktopBrowserState();
      setBrowserSnap((prev) =>
        prev.open === s.open && prev.agentActive === s.agentControl.active
          ? prev
          : { open: s.open, agentActive: s.agentControl.active }
      );
    });
  }, []);

  const effectiveCloudByollm = useMemo(() => {
    if (isPreviewRuntime()) {
      const hasReal = Object.values(cloudByollm?.providers || {}).some((p) => p?.has_key);
      return hasReal && cloudByollm ? cloudByollm : previewByollm;
    }
    return cloudByollm;
  }, [cloudByollm, previewByollm]);

  const probePlatformConnection = useCallback(async () => {
    if (isPreviewRuntime()) {
      setPlatformConn({ state: 'connected', latencyMs: 24, lastCheckedAt: Date.now(), detail: null });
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
      if (tasksRes.status === 'fulfilled') setActiveTasks(tasksRes.value);
      if (sessionsRes.status === 'fulfilled') setConnectedSessions(sessionsRes.value);
    } finally {
      setTasksLoading(false);
    }
  }, [canPollActiveTasks]);

  const refreshBell = useCallback(async (): Promise<{ items: BellNotification[]; unseen: number }> => {
    if (!desktopBellSource.enabled) return { items: [], unseen: 0 };
    setBellLoading(true);
    try {
      const res = await desktopBellSource.list(25);
      const rawList = Array.isArray(res?.items) ? res.items : [];
      const seenKeys = new Set<string>();
      const list = rawList.filter((item) => {
        if (!getBellItemDisplay(item)) return false;
        const key = getBellItemKey(item);
        if (seenKeys.has(key)) return false;
        seenKeys.add(key);
        return true;
      });
      const unseen = typeof res?.unseen === 'number' ? res.unseen : 0;
      setBellItems(list);
      setBellUnseen(unseen);
      desktopBellSource.onUnseenChange?.(unseen);
      return { items: list, unseen };
    } catch {
      return { items: [], unseen: 0 };
    } finally {
      setBellLoading(false);
    }
  }, []);

  const acknowledgeViewedNotifications = useCallback(() => {
    const keys = viewedInOpenRef.current;
    if (keys.length === 0) return;
    viewedInOpenRef.current = [];
    setDismissedNotifKeys((prev) => {
      let changed = false;
      const next = new Set(prev);
      for (const k of keys) {
        if (!next.has(k)) {
          next.add(k);
          changed = true;
        }
      }
      if (!changed) return prev;
      saveDismissedNotifKeys(next);
      return next;
    });
  }, []);

  const closeNotificationsPopover = useCallback(() => {
    acknowledgeViewedNotifications();
    setShowEarlierNotifs(false);
    setOpenPopover((cur) => (cur === 'notifications' ? null : cur));
  }, [acknowledgeViewedNotifications]);

  const activeBellItems = useMemo(
    () =>
      bellItems.filter((item) => {
        const key = getBellItemKey(item);
        if (dismissedNotifKeys.has(key)) return false;
        if (item.seen === true) {
          return openPopover === 'notifications' && viewedInOpenRef.current.includes(key);
        }
        return true;
      }),
    [bellItems, dismissedNotifKeys, openPopover]
  );

  const earlierBellItems = useMemo(
    () =>
      bellItems.filter((item) => {
        const key = getBellItemKey(item);
        if (dismissedNotifKeys.has(key)) return true;
        if (item.seen === true) {
          return !(openPopover === 'notifications' && viewedInOpenRef.current.includes(key));
        }
        return false;
      }),
    [bellItems, dismissedNotifKeys, openPopover]
  );

  const prevPopoverRef = useRef<TopRailPopoverKind>(null);
  const openPopoverRef = useRef<TopRailPopoverKind>(openPopover);
  openPopoverRef.current = openPopover;
  const notificationsSoundRef = useRef<boolean>(settings.notifications_sound !== false);
  notificationsSoundRef.current = settings.notifications_sound !== false;
  const bellItemsRef = useRef<BellNotification[]>(bellItems);
  bellItemsRef.current = bellItems;
  const bellUnseenRef = useRef<number>(bellUnseen);
  bellUnseenRef.current = bellUnseen;

  useEffect(() => {
    if (prevPopoverRef.current === 'notifications' && openPopover !== 'notifications') {
      acknowledgeViewedNotifications();
      setShowEarlierNotifs(false);
    }
    prevPopoverRef.current = openPopover;
  }, [openPopover, acknowledgeViewedNotifications]);

  useEffect(() => {
    if (openPopover !== 'notifications') return;
    for (const item of activeBellItems) {
      const key = getBellItemKey(item);
      if (!viewedInOpenRef.current.includes(key)) {
        viewedInOpenRef.current.push(key);
      }
    }
  }, [openPopover, activeBellItems]);

  const handleClearAllNotifications = useCallback(() => {
    setDismissedNotifKeys((prev) => {
      const next = new Set(prev);
      for (const item of bellItems) {
        next.add(getBellItemKey(item));
      }
      saveDismissedNotifKeys(next);
      return next;
    });
    viewedInOpenRef.current = [];
    setBellItems((prev) => prev.map((item) => ({ ...item, seen: true })));
    setBellUnseen(0);
    desktopBellSource.onUnseenChange?.(0);
    void markBellNotificationsSeen()
      .then((res) => {
        if (typeof res.unseen === 'number') {
          setBellUnseen(res.unseen);
          desktopBellSource.onUnseenChange?.(res.unseen);
        }
      })
      .catch(() => {});
  }, [bellItems]);

  useEffect(() => {
    if (isPreviewRuntime()) return;
    let sseConnected = false;
    let lastProbeAt = 0;
    let bgDebounce: number | null = null;
    const probeIfStale = (minGapMs: number) => {
      const now = Date.now();
      if (now - lastProbeAt < minGapMs) return;
      lastProbeAt = now;
      void probePlatformConnection();
    };
    const scheduleBgRefresh = (delayMs = 500) => {
      if (bgDebounce !== null) return;
      bgDebounce = window.setTimeout(() => {
        bgDebounce = null;
        void loadBackgroundActivity();
      }, delayMs);
    };

    probeIfStale(0);
    void loadBackgroundActivity();
    void refreshBell();

    // Smart SSE-driven updates: live SSE pushes notifications, agent lifecycle, and connection state.
    // Fallback interval runs only every 120s when SSE is not connected and the window is visible.
    const timer = window.setInterval(() => {
      if (sseConnected) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      probeIfStale(30_000);
      void loadBackgroundActivity();
    }, 120_000);

    let unlistenStatus: (() => void) | undefined;
    let unlistenReconnect: (() => void) | undefined;
    let unlistenAgent: (() => void) | undefined;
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

    void listenEvent<void>('hub_events_reconnect', () => {
      sseConnected = true;
      scheduleBgRefresh(300);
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
        scheduleBgRefresh(600);
      }
    }).then((fn) => {
      unlistenAgent = fn;
    });

    const unsubBell = subscribeBellSync({
      onEvent: (ev) => {
        const next = applyBellSyncEvent(
          { items: bellItemsRef.current, unseen: bellUnseenRef.current },
          ev
        );
        bellItemsRef.current = next.items;
        bellUnseenRef.current = next.unseen;
        setBellItems(next.items);
        setBellUnseen(next.unseen);
        desktopBellSource.onUnseenChange?.(next.unseen);

        if (ev.action === 'added') {
          if (notificationsSoundRef.current && ev.item && ev.item.seen !== true) {
            desktopBellSource.onNewArrived?.();
          }
          if (!ev.item) {
            void refreshBell();
          }
          return;
        }

        // Cross-device read sync (`action === "seen"`): never play sound, and if the popover is closed
        // move those server-seen records out of active list immediately.
        if (openPopoverRef.current !== 'notifications') {
          const seenIdSet = new Set(ev.ids);
          setDismissedNotifKeys((prev) => {
            let changed = false;
            const updated = new Set(prev);
            for (const item of next.items) {
              if (ev.all || (item.id && seenIdSet.has(item.id)) || item.seen === true) {
                const key = getBellItemKey(item);
                if (!updated.has(key)) {
                  updated.add(key);
                  changed = true;
                }
              }
            }
            if (!changed) return prev;
            saveDismissedNotifKeys(updated);
            return updated;
          });
        }
      },
      onReconnect: () => {
        void refreshBell();
      },
    });
    const onOnline = () => probeIfStale(2_000);
    const onFocus = () => {
      if (!sseConnected) probeIfStale(15_000);
    };
    window.addEventListener('online', onOnline);
    window.addEventListener('focus', onFocus);
    return () => {
      window.clearInterval(timer);
      if (bgDebounce !== null) window.clearTimeout(bgDebounce);
      unlistenStatus?.();
      unlistenReconnect?.();
      unlistenAgent?.();
      unsubBell?.();
      window.removeEventListener('online', onOnline);
      window.removeEventListener('focus', onFocus);
    };
  }, [probePlatformConnection, loadBackgroundActivity, refreshBell, settings.gateway_url]);

  // Preserve OS tray & notification click event wiring
  useEffect(() => {
    if (isPreviewRuntime()) return;
    let unlistenSecurity: (() => void) | undefined;
    let unlistenSessions: (() => void) | undefined;
    let unlistenTasks: (() => void) | undefined;
    let unlistenRemote: (() => void) | undefined;
    let unlistenByollm: (() => void) | undefined;

    void listenEvent<void>('tray-open-security', () => {
      setOpenPopover('security');
      void verification.refresh();
    }).then((fn) => {
      unlistenSecurity = fn;
    });

    const openSecurityFromNotification = (ev: Event) => {
      const kind = (ev as CustomEvent<NotificationClickTarget>).detail?.kind;
      if (kind !== SIGN_IN_NOTIFICATION_KIND) return;
      setOpenPopover('security');
      void verification.refresh();
    };
    window.addEventListener(WEBBEE_NOTIFICATION_CLICK_EVENT, openSecurityFromNotification);

    void listenEvent<void>('tray-open-remote', () => {
      setHubTab('agents');
      setOpenPopover('activity');
      setRemoteSignal((n) => n + 1);
    }).then((fn) => {
      unlistenRemote = fn;
    });
    void listenEvent<void>('tray-open-tasks', () => {
      setHubTab('tasks');
      setOpenPopover('activity');
      void loadBackgroundActivity();
    }).then((fn) => {
      unlistenTasks = fn;
    });
    void listenEvent<void>('tray-open-sessions', () => {
      setHubTab('agents');
      setOpenPopover('activity');
      void probePlatformConnection();
      void loadBackgroundActivity();
      void verification.refresh();
    }).then((fn) => {
      unlistenSessions = fn;
    });
    void listenEvent<void>('tray-open-byollm-popover', () => {
      setOpenPopover(null);
      bottomPopover.open('byollm', null, true);
    }).then((fn) => {
      unlistenByollm = fn;
    });

    return () => {
      window.removeEventListener(WEBBEE_NOTIFICATION_CLICK_EVENT, openSecurityFromNotification);
      unlistenSecurity?.();
      unlistenSessions?.();
      unlistenTasks?.();
      unlistenRemote?.();
      unlistenByollm?.();
    };
  }, [probePlatformConnection, loadBackgroundActivity, verification.refresh]);

  const activeSessionsCount = useMemo(() => {
    const runningTasks = activeTasks.filter((task) => {
      const st = task.status.toLowerCase();
      return st === 'running' || st === 'active' || st === 'working' || st === 'pending' || st === 'queued';
    }).length;
    const activeAgents = verification.agents.filter((a) => a.state === 'work' || a.state === 'wait').length;
    return runningTasks + activeAgents + (agentStatus.running ? 1 : 0);
  }, [activeTasks, verification.agents, agentStatus.running]);

  const localWork = useLocalWork(!isPreviewRuntime());
  const localSessionIds = useLocalAgentSessionIds();
  const localMachineCtx = useLocalMachineContext(localSessionIds);
  const cloudRunningTasksCount = useMemo(
    () =>
      activeTasks.filter((task) =>
        ['running', 'active', 'working', 'pending', 'queued'].includes(task.status.toLowerCase())
      ).length,
    [activeTasks]
  );
  const backgroundTasksBadgeCount = localRunningCount(localWork) + cloudRunningTasksCount;

  useEffect(() => {
    if (isPreviewRuntime()) return;
    invokeCommand('tray_set_tasks_state', {
      running: backgroundTasksBadgeCount,
      held: localWork.held.length,
    }).catch(() => {});
  }, [localWork, backgroundTasksBadgeCount]);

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
  const securityPendingCount =
    verification.pendingConfirmations.length + incomingSharesCount + verification.signInRequests.length;

  const securityLevel = useMemo(() => {
    if (verification.loading && verification.confirmations.length === 0 && incomingSharesCount === 0) return null;
    const pending = verification.pendingConfirmations;
    const keyRequests = verification.sessions.filter((s) => Boolean(s.device_key?.pending_id)).length;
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
  }, [
    verification.loading,
    verification.confirmations.length,
    verification.pendingConfirmations,
    verification.sessions,
    verification.signInRequests,
    incomingSharesCount,
  ]);

  useEffect(() => {
    if (!securityLevel || !isTauriEnvironment()) return;
    invokeCommand('tray_set_security_state', { level: securityLevel.level, count: securityLevel.count }).catch(
      () => {}
    );
  }, [securityLevel?.level, securityLevel?.count]);

  const goToSettingsTab = useCallback(
    (tab: 'account' | 'ai' | 'devices' | 'appearance' | 'voice' | 'machine' | 'connection' | 'servers') => {
      closeAnyPopover();
      if (openSettingsSection) openSettingsSection(tab);
      else setActiveNav('settings');
    },
    [closeAnyPopover, openSettingsSection, setActiveNav]
  );

  const applyByollmConfig = useCallback(
    (next: CloudByollmConfig) => {
      const normalized = normalizeCloudByollmConfig(next);
      if (isPreviewRuntime()) setPreviewByollm(normalized);
      setCloudByollm?.(normalized);
      if (isTauriEnvironment()) {
        void invokeCommand('tray_refresh_byollm').catch(() => {});
      }
    },
    [setCloudByollm]
  );

  const connectedCloudProviders = Object.entries(effectiveCloudByollm?.providers || {}).filter(
    ([id, p]) => Boolean(p?.has_key || (id === 'openai_compatible' && p?.base_url))
  );

  const handleLoadSlotModels = useCallback(
    async (slot: ByollmSlotKey, opts?: { refresh?: boolean }): Promise<CloudByollmModelItem[]> => {
      if (isPreviewRuntime()) {
        return PREVIEW_SLOT_MODELS.filter((m) => !m.eligible_slots || m.eligible_slots.includes(slot));
      }
      const res = await api.listMyLlmModels({ slot, refresh: opts?.refresh });
      return Array.isArray(res.models) ? res.models : [];
    },
    []
  );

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
          nextModels[slot] = {
            provider: next.provider,
            model: next.model,
            reasoning_effort: next.reasoningEffort ?? 'auto',
          };
        }
      }
      if (changes.enabled) {
        if (connectedCloudProviders.length === 0) {
          goToSettingsTab('ai');
          return false;
        }
        if (!nextModels.main_model.provider || !nextModels.main_model.model) {
          setByollmError(tx('desktopHeaderBar.choose_a_main_model_first'));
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
    async (slot: ByollmSlotKey, provider: string, model: string): Promise<ByollmQuickTestResult> => {
      if (isPreviewRuntime()) {
        return { ok: true, latencyMs: 280, provider, model, detail: 'Tools & schema verified' };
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
        return { ok: false, detail: parsed.message, hint: parsed.hint, provider, model };
      }
    },
    []
  );

  const handleOpenNotificationTarget = useCallback(
    (
      target?: (BellTarget & {
        kind?: string;
        agent_id?: string;
        session_id?: string;
        room_id?: string;
      }) | null
    ) => {
      setOpenPopover(null);
      bottomPopover.close();
      if (!target) return;
      if (target.url) {
        void openExternalUrl(target.url);
        return;
      }
      if (target.app_id === 'billing') {
        openBilling?.();
        return;
      }
      if (target.app_id) {
        if (openExtApp) openExtApp(target.app_id);
        else setActiveNav('apps');
        return;
      }
      if (typeof target.rule_id === 'number' || target.kind === 'automation') {
        setActiveNav('automations');
        return;
      }
      if (target.kind === SIGN_IN_NOTIFICATION_KIND) {
        setOpenPopover('security');
        void verification.refresh();
        return;
      }
      if (target.agent_id || target.session_id) {
        setActiveNav('conversation');
        requestOpenAgentChat(target.agent_id || target.session_id || '');
        return;
      }
      if (target.room_id) {
        setActiveNav('agents');
        requestOpenAgentsTarget({ kind: 'room', id: target.room_id });
      }
    },
    [openBilling, openExtApp, setActiveNav, verification]
  );

  const [installedExtensions, setInstalledExtensions] = useState<InstalledExtensionItem[]>(() =>
    isPreviewRuntime()
      ? [
          {
            app_id: 'notes',
            name: 'Notes',
            description: 'Quick notes and scratchpad',
            enabled: true,
            is_installed: true,
            installed: true,
          },
          {
            app_id: 'tasks',
            name: 'Tasks',
            description: 'Personal and team task tracker',
            enabled: true,
            is_installed: true,
            installed: true,
          },
          {
            app_id: 'mail',
            name: 'Mail',
            description: 'Unified inbox & triage',
            enabled: true,
            is_installed: true,
            installed: true,
          },
          {
            app_id: 'github-connector-extension',
            name: 'GitHub',
            description: 'Issues, PRs and repository sync',
            enabled: true,
            is_installed: true,
            installed: true,
          },
        ]
      : []
  );

  useEffect(() => {
    if (isPreviewRuntime()) return;
    if (startLauncherOpen) return;
    let cancelled = false;
    const load = () => {
      void fetchInstalledExtensions().then((list) => {
        if (!cancelled) setInstalledExtensions(list);
      });
    };
    load();
    window.addEventListener('focus', load);
    return () => {
      cancelled = true;
      window.removeEventListener('focus', load);
    };
  }, [apps.length, startLauncherOpen]);

  const railApps = useMemo(() => {
    const reconciled = reconcileInstalledExtensions(installedExtensions, apps || []).filter(
      (a) => a.enabled !== false && a.app_id !== 'billing'
    );
    const byId = new Map<string, InstalledExtensionItem>(reconciled.map((a) => [a.app_id, a]));
    // Always guarantee core marketplace apps Notes & Email in the rail (non-removable per owner spec)
    for (const core of LOCKED_CORE_RAIL_APPS) {
      if (!byId.has(core.app_id)) {
        byId.set(core.app_id, {
          app_id: core.app_id,
          name: core.name,
          description: core.description,
          enabled: true,
          is_installed: true,
          installed: true,
        });
      }
    }
    const pinnedIds = resolvePinned(user.pinned_apps ?? [], byId.keys());
    const mergedIds: string[] = [];
    for (const core of LOCKED_CORE_RAIL_APPS) {
      if (!mergedIds.includes(core.app_id)) mergedIds.push(core.app_id);
    }
    for (const id of pinnedIds) {
      if (byId.has(id) && !mergedIds.includes(id)) mergedIds.push(id);
    }
    // Apply user drag-and-drop order
    const orderedIds: string[] = [];
    for (const id of railAppsOrder) {
      if (mergedIds.includes(id) && !orderedIds.includes(id)) orderedIds.push(id);
    }
    for (const id of mergedIds) {
      if (!orderedIds.includes(id)) orderedIds.push(id);
    }
    return orderedIds
      .map((id) => byId.get(id))
      .filter((a): a is NonNullable<typeof a> => Boolean(a))
      .slice(0, 14);
  }, [installedExtensions, apps, user.pinned_apps, railAppsOrder]);

  const handleReorderRailApp = useCallback(
    (targetId: string, pos: 'before' | 'after') => {
      if (!draggingRailAppId || draggingRailAppId === targetId) return;
      const currentIds = railApps.map((a) => a.app_id);
      const next = currentIds.filter((id) => id !== draggingRailAppId);
      const targetIdx = next.indexOf(targetId);
      if (targetIdx === -1) return;
      next.splice(pos === 'before' ? targetIdx : targetIdx + 1, 0, draggingRailAppId);
      setRailAppsOrder(next);
      saveRailAppsOrder(next);
    },
    [draggingRailAppId, railApps]
  );

  const balance = wallet?.balance ?? user.balance_tokens ?? user.balance ?? 0;
  const isByollmActive = isOwnKeyActive(effectiveCloudByollm);
  const isOffline = connectivity === 'offline' || platformConn.state === 'offline';
  const activityTooltip = isOffline
    ? `${tx('connectionBadge.no_connection')} · ${tx('workspace.rail.activity')}`
    : activeSessionsCount > 0
      ? tx('desktopHeaderBar.working_now_agents_and_tasks', { activeSessionsCount })
      : tx('workspace.rail.activity');

  return (
    <div ref={rootRef} className="ws-rail-host" data-testid="desktop-workspace-rail">
      <WorkspaceRail
        ariaLabel={tx('workspace.rail.aria')}
        top={
          <>
            <span className="ws-4173-rail-btn-wrap">
              <WorkspaceRailButton
                data-testid="desktop-platform-status-btn"
                icon={<WorkspaceActivityPulseIcon active={activeSessionsCount > 0} />}
                label={tx('workspace.rail.activity')}
                tooltip={activityTooltip}
                active={openPopover === 'activity' && hubTab !== 'tasks'}
                badgeCount={activeSessionsCount > 0 ? activeSessionsCount : undefined}
                badgeVariant="activity"
                onClick={() => {
                  const next = openPopover === 'activity' && hubTab !== 'tasks' ? null : 'activity';
                  if (next === 'activity') setHubTab('agents');
                  openTopPopover(next);
                  if (next === 'activity') {
                    void probePlatformConnection();
                    void loadBackgroundActivity();
                    void verification.refresh();
                  }
                }}
              />
              {activeSessionsCount > 0 && (
                <span className="ws-4173-rail-dot is-green" aria-hidden="true" />
              )}
            </span>
            <span className="ws-4173-rail-btn-wrap">
              <WorkspaceRailButton
                data-testid="rail-background-tasks-btn"
                icon={<Layers className="h-4 w-4" />}
                label={tx('workspace.rail.tasks')}
                tooltip={
                  backgroundTasksBadgeCount > 0
                    ? `${tx('workspace.rail.tasks')} (${backgroundTasksBadgeCount})`
                    : tx('workspace.rail.tasks')
                }
                active={openPopover === 'activity' && hubTab === 'tasks'}
                badgeCount={backgroundTasksBadgeCount > 0 ? backgroundTasksBadgeCount : undefined}
                badgeVariant="activity"
                onClick={() => {
                  const next = openPopover === 'activity' && hubTab === 'tasks' ? null : 'activity';
                  if (next === 'activity') setHubTab('tasks');
                  openTopPopover(next);
                  if (next === 'activity') {
                    void probePlatformConnection();
                    void loadBackgroundActivity();
                    void verification.refresh();
                  }
                }}
              />
              {(localWork.held.length > 0 || backgroundTasksBadgeCount > 0) && (
                <span
                  className={`ws-4173-rail-dot ${localWork.held.length > 0 ? 'is-yellow' : 'is-green'}`}
                  aria-hidden="true"
                />
              )}
            </span>
            <span className={`ws-4173-rail-btn-wrap${bellUnseen > 0 ? ' is-bell-animated' : ''}`}>
              <WorkspaceRailButton
                data-testid="rail-notifications-btn"
                className={bellUnseen > 0 ? 'ws-4173-bell-animated' : undefined}
                icon={<WorkspaceBellIcon />}
                label={tx('workspace.rail.notifications')}
                tooltip={tx('workspace.rail.notifications')}
                active={openPopover === 'notifications'}
                bellRattle={bellUnseen > 0}
                onClick={() => {
                  if (openPopover === 'notifications') {
                    closeNotificationsPopover();
                    return;
                  }
                  setShowEarlierNotifs(false);
                  viewedInOpenRef.current = activeBellItems.map(getBellItemKey);
                  openTopPopover('notifications');
                  void refreshBell().then(({ items, unseen }) => {
                    for (const item of items) {
                      if (item.seen !== true) {
                        const k = getBellItemKey(item);
                        if (!viewedInOpenRef.current.includes(k)) {
                          viewedInOpenRef.current.push(k);
                        }
                      }
                    }
                    if (unseen > 0 || bellUnseen > 0) {
                      void markBellNotificationsSeen().then((res) => {
                        const nextUnseen = typeof res.unseen === 'number' ? res.unseen : 0;
                        setBellUnseen(nextUnseen);
                        desktopBellSource.onUnseenChange?.(nextUnseen);
                      }).catch(() => {});
                    }
                  });
                }}
              />
              {bellUnseen > 0 && (
                <span className="ws-4173-rail-dot is-yellow" aria-hidden="true" />
              )}
            </span>
            <span
              className={`ws-4173-rail-btn-wrap${securityPendingCount > 0 || isPreviewRuntime() ? ' is-shield-animated' : ''}`}
            >
              <WorkspaceRailButton
                data-testid="desktop-security-btn"
                className={securityPendingCount > 0 || isPreviewRuntime() ? 'ws-4173-shield-animated' : undefined}
                icon={<WorkspaceShieldIcon />}
                label={tx('workspace.rail.security')}
                tooltip={
                  securityPendingCount > 0
                    ? tx('desktopHeaderBar.security_center_awaiting_decision', { securityPendingCount })
                    : tx('workspace.rail.security')
                }
                active={openPopover === 'security' || activeNav === 'verify'}
                onClick={() => {
                  const next = openPopover === 'security' ? null : 'security';
                  openTopPopover(next);
                  if (next === 'security') void verification.refresh();
                }}
              />
              {(securityPendingCount > 0 || isPreviewRuntime()) && (
                <span className="ws-4173-rail-dot is-red" aria-hidden="true" />
              )}
            </span>
            <span className="ws-4173-rail-btn-wrap">
              <WorkspaceRailButton
                data-testid="rail-browser-btn"
                icon={<Globe className="h-4 w-4" />}
                label={tx('desktopBrowser.title')}
                tooltip={tx('desktopBrowser.title')}
                active={browserSnap.open}
                onClick={() => {
                  closeAnyPopover();
                  toggleDesktopBrowser();
                }}
              />
              {browserSnap.agentActive && (
                <span className="ws-4173-rail-dot is-yellow" aria-hidden="true" />
              )}
            </span>
          </>
        }
        apps={
          <>
            <button
              type="button"
              data-testid="rail-add-apps-btn"
              className="ws-4173-rail-add-btn"
              aria-label={t('workspace.rail.add_apps')}
              title={t('workspace.rail.add_apps')}
              onClick={() => {
                closeAnyPopover();
                setActiveNav('apps');
              }}
            >
              <svg aria-hidden="true" viewBox="0 0 24 24" className="ws-4173-svg">
                <path d="M12 5v14M5 12h14" />
              </svg>
            </button>
            {railApps.map((app) => {
              const appName = app.name || app.app_id;
              const isLockedCore = LOCKED_CORE_RAIL_APPS.some((c) => c.app_id === app.app_id);
              const isDragging = draggingRailAppId === app.app_id;
              const dropClass =
                railAppDropTarget?.id === app.app_id
                  ? railAppDropTarget.pos === 'before'
                    ? ' is-drag-before'
                    : ' is-drag-after'
                  : '';
              return (
                <div
                  key={app.app_id}
                  draggable
                  data-locked-core={isLockedCore ? 'true' : undefined}
                  className={`ws-4173-rail-app-wrap${isDragging ? ' is-dragging' : ''}${dropClass}`}
                  onMouseEnter={() => {
                    if (isPreviewRuntime()) return;
                    const uid = user.imperal_id || user.id;
                    void prefetchExtensionApp(app.app_id, apps, { userId: uid, ownerId: uid });
                  }}
                  onFocus={() => {
                    if (isPreviewRuntime()) return;
                    const uid = user.imperal_id || user.id;
                    void prefetchExtensionApp(app.app_id, apps, { userId: uid, ownerId: uid });
                  }}
                  onDragStart={(e) => {
                    e.dataTransfer.effectAllowed = 'move';
                    e.dataTransfer.setData('text/plain', `railapp:${app.app_id}`);
                    setDraggingRailAppId(app.app_id);
                  }}
                  onDragOver={(e) => {
                    if (!draggingRailAppId || draggingRailAppId === app.app_id) return;
                    e.preventDefault();
                    e.dataTransfer.dropEffect = 'move';
                    const rect = e.currentTarget.getBoundingClientRect();
                    const pos: 'before' | 'after' =
                      e.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
                    setRailAppDropTarget((cur) =>
                      cur?.id === app.app_id && cur.pos === pos ? cur : { id: app.app_id, pos }
                    );
                  }}
                  onDragLeave={() => {
                    setRailAppDropTarget((cur) => (cur?.id === app.app_id ? null : cur));
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    const rect = e.currentTarget.getBoundingClientRect();
                    const pos: 'before' | 'after' =
                      e.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
                    handleReorderRailApp(app.app_id, pos);
                    setDraggingRailAppId(null);
                    setRailAppDropTarget(null);
                  }}
                  onDragEnd={() => {
                    setDraggingRailAppId(null);
                    setRailAppDropTarget(null);
                  }}
                >
                  <WorkspaceRailButton
                    data-testid={`rail-app-${app.app_id}`}
                    icon={<RailAppIcon appId={app.app_id} name={appName} />}
                    label={appName}
                    tooltip={appName}
                    active={activeNav === 'ext_app' && activeExtAppId === app.app_id}
                    onClick={() => {
                      closeAnyPopover();
                      if (openExtApp) openExtApp(app.app_id);
                      else setActiveNav('apps');
                    }}
                  />
                </div>
              );
            })}
          </>
        }
        bottom={
          <>
            <span className="ws-4173-rail-btn-wrap">
              <WorkspaceRailCredits
                data-testid="desktop-credits-balance-btn"
                amount={formatCompactBalance(balance)}
                label={tx('workspace.rail.credits')}
                tooltip=""
                active={bottomPopover.openKind === 'credits' || activeNav === 'billing'}
                expanded={bottomPopover.openKind === 'credits'}
                hasPopup="dialog"
                {...bottomPopover.getTriggerProps('credits')}
                onClick={(e) => {
                  e.stopPropagation();
                  bottomPopover.togglePin('credits', e.currentTarget);
                }}
              />
            </span>
            <span className="ws-4173-rail-btn-wrap">
              <WorkspaceRailByoButton
                data-testid="header-byollm-btn"
                tooltip=""
                active={bottomPopover.openKind === 'byollm'}
                expanded={bottomPopover.openKind === 'byollm'}
                hasPopup="dialog"
                {...bottomPopover.getTriggerProps('byollm')}
                onClick={(e) => {
                  e.stopPropagation();
                  bottomPopover.togglePin('byollm', e.currentTarget);
                }}
              />
            </span>
            <span className="ws-4173-rail-btn-wrap">
              <WorkspaceRailAvatar
                data-testid="desktop-tray-account-btn"
                initials={userInitials(user.nickname, user.email)}
                label={t('header.tray_account')}
                tooltip=""
                active={bottomPopover.openKind === 'account'}
                expanded={bottomPopover.openKind === 'account'}
                hasPopup="dialog"
                {...bottomPopover.getTriggerProps('account')}
                onClick={(e) => {
                  e.stopPropagation();
                  bottomPopover.togglePin('account', e.currentTarget);
                }}
              />
            </span>
          </>
        }
      />

      {/* Rail Popovers (Activity, Notifications, Security Center, BYOLLM, Account) */}
      {openPopover === 'activity' && (
        <WorkspaceRailPopover
          open
          floating
          position="top"
          size="md"
          anchorRef={rootRef}
          exclusiveName="ws-rail-activity"
          onClose={() => setOpenPopover(null)}
          ariaLabel={tx('workspace.rail.activity')}
          data-testid="desktop-sessions-hub-popover"
        >
          <UnifiedSessionsHubDesktop
            agents={verification.agents}
            rooms={verification.rooms}
            localSessionIds={localSessionIds}
            connectedSessions={connectedSessions}
            backgroundTasks={activeTasks}
            initialTab={hubTab}
            openRemoteSignal={remoteSignal}
            onManageServers={() => goToSettingsTab('servers')}
            connection={{
              state: platformConn.state,
              gatewayUrl: settings.gateway_url,
              latencyMs: platformConn.latencyMs,
              detail: platformConn.detail,
            }}
            variant="popover"
            refreshing={tasksLoading || verification.refreshing}
            onRefresh={async () => {
              await Promise.all([probePlatformConnection(), loadBackgroundActivity(), verification.refresh()]);
            }}
            onOpenAgentChat={(agent) => {
              setOpenPopover(null);
              setActiveNav('conversation');
              if (agent?.id) requestOpenAgentChat(agent.id);
            }}
            onSelectAgent={(agent) => {
              setOpenPopover(null);
              setActiveNav('agents');
              if (agent?.id) requestOpenAgentsTarget({ kind: 'agent', id: agent.id });
            }}
            onAttachConnectedSession={() => {
              setOpenPopover(null);
              setActiveNav('conversation');
            }}
            onOpenAgentsRoom={(roomId) => {
              setOpenPopover(null);
              setActiveNav('agents');
              if (roomId) requestOpenAgentsTarget({ kind: 'room', id: roomId });
            }}
            pendingAttentionCount={securityPendingCount}
            pendingConfirmations={verification.pendingConfirmations}
            pendingGateId={verification.pendingGateId}
            onDecideConfirmation={verification.decideConfirmation}
            onOpenPendingControl={() => {
              setOpenPopover(null);
              setActiveNav('verify');
            }}
          />
        </WorkspaceRailPopover>
      )}

      {openPopover === 'notifications' && (
        <WorkspaceRailPopover
          open
          floating
          position="top"
          size="md"
          anchorRef={rootRef}
          exclusiveName="ws-rail-notifications"
          onClose={closeNotificationsPopover}
          title={tx('workspace.rail.notifications')}
          ariaLabel={tx('workspace.rail.notifications')}
          data-testid="desktop-notifications-popover"
          headerActions={
            <>
              {activeBellItems.length > 0 && (
                <Button
                  size="xs"
                  variant="ghost"
                  data-testid="notifications-clear-all-btn"
                  onClick={handleClearAllNotifications}
                >
                  {tx('workspace.rail.notifications_clear')}
                </Button>
              )}
              <IconButton
                size="xs"
                label={
                  settings.notifications_sound !== false
                    ? tx('workspace.rail.mute_sound')
                    : tx('workspace.rail.unmute_sound')
                }
                icon={
                  settings.notifications_sound !== false ? (
                    <Volume2 className="h-3.5 w-3.5" />
                  ) : (
                    <VolumeX className="h-3.5 w-3.5" />
                  )
                }
                onClick={() => onPatchSettings({ notifications_sound: settings.notifications_sound === false })}
              />
              <IconButton
                size="xs"
                label={t('chat.refresh')}
                icon={<RefreshCw className={`h-3.5 w-3.5 ${bellLoading ? 'animate-spin' : ''}`} />}
                onClick={() => void refreshBell()}
              />
            </>
          }
        >
          <div className="ws-popover-scroll-body flex flex-col gap-1.5">
            {activeBellItems.length === 0 ? (
              <p className="text-xs text-muted py-4 text-center">{tx('workspace.rail.notifications_empty')}</p>
            ) : (
              <div className="flex flex-col gap-1">
                {activeBellItems.map((item) => {
                  const key = getBellItemKey(item);
                  const displayTitle = (item.title || item.message || '').trim();
                  const displayBody =
                    item.body && item.body.trim() !== displayTitle ? item.body.trim() : '';
                  const isUnread = item.seen === false;
                  return (
                    <button
                      key={key}
                      type="button"
                      data-testid="ws-rail-notif-item"
                      className={`ws-rail-notif-row text-left ${isUnread ? 'is-unread' : ''}`}
                      onClick={() => {
                        setDismissedNotifKeys((prev) => {
                          if (prev.has(key)) return prev;
                          const next = new Set(prev);
                          next.add(key);
                          saveDismissedNotifKeys(next);
                          return next;
                        });
                        if (item.id && item.seen !== true) {
                          setBellItems((prev) =>
                            prev.map((x) => (x.id === item.id ? { ...x, seen: true } : x))
                          );
                          void markBellNotificationsSeen([item.id])
                            .then((res) => {
                              if (typeof res.unseen === 'number') {
                                setBellUnseen(res.unseen);
                                desktopBellSource.onUnseenChange?.(res.unseen);
                              }
                            })
                            .catch(() => {});
                        }
                        handleOpenNotificationTarget(item.target);
                      }}
                    >
                      <div className="text-xs font-medium text-body leading-snug break-words">
                        {displayTitle}
                      </div>
                      {displayBody && (
                        <div className="text-2xs text-muted leading-snug break-words line-clamp-3">
                          {displayBody}
                        </div>
                      )}
                    </button>
                  );
                })}
              </div>
            )}
            {earlierBellItems.length > 0 && (
              <div className="pt-1 border-t divide-hairline flex flex-col gap-1">
                <Button
                  size="xs"
                  variant="ghost"
                  fullWidth
                  data-testid="notifications-toggle-earlier-btn"
                  onClick={() => setShowEarlierNotifs((v) => !v)}
                >
                  {showEarlierNotifs
                    ? tx('workspace.rail.notifications_hide_earlier')
                    : tx('workspace.rail.notifications_show_earlier', { count: earlierBellItems.length })}
                </Button>
                {showEarlierNotifs && (
                  <div className="flex flex-col gap-1 opacity-80">
                    {earlierBellItems.map((item) => {
                      const key = getBellItemKey(item);
                      const displayTitle = (item.title || item.message || '').trim();
                      const displayBody =
                        item.body && item.body.trim() !== displayTitle ? item.body.trim() : '';
                      return (
                        <button
                          key={`earlier:${key}`}
                          type="button"
                          className="ws-rail-notif-row text-left"
                          onClick={() => handleOpenNotificationTarget(item.target)}
                        >
                          <div className="text-xs font-medium text-body leading-snug break-words">
                            {displayTitle}
                          </div>
                          {displayBody && (
                            <div className="text-2xs text-muted leading-snug break-words line-clamp-2">
                              {displayBody}
                            </div>
                          )}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        </WorkspaceRailPopover>
      )}

      {openPopover === 'security' && (
        <WorkspaceRailPopover
          open
          floating
          position="top"
          size="md"
          anchorRef={rootRef}
          exclusiveName="ws-rail-security"
          onClose={() => setOpenPopover(null)}
          ariaLabel={tx('workspace.rail.security')}
          data-testid="desktop-security-popover"
        >
          <div className="ws-popover-scroll-body">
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
        </WorkspaceRailPopover>
      )}

      {bottomPopover.openKind === 'credits' && (
        <WorkspaceRailPopover
          open
          floating
          variant="island"
          position="bottom"
          size="sm"
          alignToAnchor
          anchorEl={bottomPopover.anchorEl}
          anchorRef={rootRef}
          exclusiveName="ws-rail-credits"
          onClose={closeAnyPopover}
          ariaLabel={tx('workspace.rail.credits')}
          data-testid="desktop-credits-popover"
          {...bottomPopover.getPopoverProps('credits')}
        >
          <WorkspacePopoverHeader
            title={tx('workspace.rail.credits')}
            value={formatCompactBalance(balance)}
            valueTone="gold"
          />
          <WorkspacePopoverMeta>
            <WorkspacePopoverMetaRow
              label={t('app.tokens_balance')}
              value={`${Number(balance).toLocaleString()} cr`}
            />
            <WorkspacePopoverMetaRow
              label={t('workspace.rail.plan')}
              value={
                user.plan
                  ? `${user.plan.charAt(0).toUpperCase()}${user.plan.slice(1)} · ${t('workspace.rail.monthly')}`
                  : `Pro · ${t('workspace.rail.monthly')}`
              }
            />
            <WorkspacePopoverMetaRow
              label={t('workspace.rail.active_routing')}
              value={isByollmActive ? selectedByoQuickLabel : 'Imperal Cloud'}
            />
          </WorkspacePopoverMeta>
          <WorkspacePopoverDivider />
          <WorkspacePopoverActions>
            <WorkspacePopoverAction
              selected
              onClick={() => {
                closeAnyPopover();
                dispatchOpenBilling('topup');
                openBilling?.();
              }}
            >
              {t('workspace.rail.top_up_balance')}
            </WorkspacePopoverAction>
            <WorkspacePopoverAction
              onClick={() => {
                closeAnyPopover();
                dispatchOpenBilling('analytics');
                openBilling?.();
              }}
            >
              {t('workspace.rail.usage_breakdown')}
            </WorkspacePopoverAction>
            <WorkspacePopoverAction
              onClick={() => {
                closeAnyPopover();
                dispatchOpenBilling('topup');
                openBilling?.();
              }}
            >
              {t('header.tray_billing')}
            </WorkspacePopoverAction>
          </WorkspacePopoverActions>
        </WorkspaceRailPopover>
      )}

      {bottomPopover.openKind === 'byollm' && (
        <WorkspaceRailPopover
          open
          floating
          variant={byoManageMode ? 'default' : 'island'}
          position="bottom"
          size={byoManageMode ? 'md' : 'sm'}
          alignToAnchor={!byoManageMode}
          anchorEl={bottomPopover.anchorEl}
          anchorRef={rootRef}
          exclusiveName="ws-rail-byollm"
          onClose={closeAnyPopover}
          ariaLabel={t('workspace.rail.byollm_title')}
          data-testid="header-byollm-popover"
          {...bottomPopover.getPopoverProps('byollm')}
        >
          {byoManageMode ? (
            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2 pb-1">
                <Button size="xs" variant="ghost" onClick={() => setByoManageMode(false)}>
                  ← {t('workspace.rail.back')}
                </Button>
                <Button size="xs" variant="ghost" onClick={() => goToSettingsTab('ai')}>
                  {t('workspace.rail.full_ai_settings')}
                </Button>
              </div>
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
          ) : (
            <>
              <WorkspacePopoverHeader title={t('workspace.rail.byollm_title')} />
              <WorkspacePopoverMeta>
                <WorkspacePopoverMetaRow
                  label={t('workspace.rail.active_routing')}
                  value={isByollmActive ? selectedByoQuickLabel : selectedByoQuickLabel || 'Imperal Cloud'}
                />
              </WorkspacePopoverMeta>
              <WorkspacePopoverDivider />
              <WorkspacePopoverActions>
                {BYO_QUICK_PROVIDERS.map((prov) => {
                  const isSel = selectedByoQuickLabel === prov.label;
                  return (
                    <WorkspacePopoverAction
                      key={prov.id}
                      selected={isSel}
                      trailing={isSel ? <Check className="h-3.5 w-3.5" aria-hidden="true" /> : undefined}
                      onClick={() => {
                        setSelectedByoQuickLabel(prov.label);
                        bottomPopover.open('byollm', bottomPopover.anchorEl, true);
                        if (prov.id === 'imperal') {
                          if (isByollmActive) {
                            void handleSaveQuickChanges({ enabled: false, slots: {} });
                          }
                        } else if (effectiveCloudByollm?.providers?.[prov.providerKey]?.has_key) {
                          void handleSaveQuickChanges({
                            enabled: true,
                            slots: {
                              main_model: {
                                provider: prov.providerKey,
                                model: prov.defaultModel,
                              },
                            },
                          });
                        }
                      }}
                    >
                      {prov.label}
                    </WorkspacePopoverAction>
                  );
                })}
              </WorkspacePopoverActions>
              <WorkspacePopoverDivider />
              <WorkspacePopoverActions>
                <WorkspacePopoverAction
                  onClick={() => {
                    bottomPopover.open('byollm', bottomPopover.anchorEl, true);
                    setByoManageMode(true);
                  }}
                >
                  Manage API keys...
                </WorkspacePopoverAction>
              </WorkspacePopoverActions>
            </>
          )}
        </WorkspaceRailPopover>
      )}

      {bottomPopover.openKind === 'account' && (
        <WorkspaceRailPopover
          open
          floating
          variant="island"
          position="bottom"
          size="sm"
          alignToAnchor
          anchorEl={bottomPopover.anchorEl}
          anchorRef={rootRef}
          exclusiveName="ws-rail-account"
          onClose={closeAnyPopover}
          ariaLabel={user.nickname || user.email}
          data-testid="desktop-account-popover"
          {...bottomPopover.getPopoverProps('account')}
        >
          <WorkspacePopoverHeader title={user.nickname || user.email} />
          <WorkspacePopoverMeta>
            <div className="truncate">{user.email}</div>
          </WorkspacePopoverMeta>
          <WorkspacePopoverDivider />
          {isUpdateReady && (
            <>
              <WorkspacePopoverActions>
                <WorkspacePopoverAction
                  selected
                  data-testid="desktop-restart-update-btn"
                  disabled={isRestartingToUpdate}
                  leading={<RefreshCw className={`h-3.5 w-3.5 ${isRestartingToUpdate ? 'animate-spin' : ''}`} />}
                  onClick={() => void restartToUpdate()}
                >
                  {isRestartingToUpdate
                    ? t('header.restarting_to_update')
                    : `${t('header.restart_to_update')} ${updateStatus.available_version ? `v${updateStatus.available_version}` : ''}`.trim()}
                </WorkspacePopoverAction>
              </WorkspacePopoverActions>
              <WorkspacePopoverDivider />
            </>
          )}
          <WorkspacePopoverActions>
            <WorkspacePopoverAction
              leading={<Settings className="h-3.5 w-3.5" />}
              onClick={() => goToSettingsTab('account')}
            >
              Account settings
            </WorkspacePopoverAction>
            <WorkspacePopoverAction
              leading={<Laptop className="h-3.5 w-3.5" />}
              onClick={() => goToSettingsTab('devices')}
            >
              {t('settings.nav_devices')}
            </WorkspacePopoverAction>
            <WorkspacePopoverAction
              data-testid="desktop-rail-remote-control-btn"
              leading={<Radio className="h-3.5 w-3.5" />}
              onClick={() => {
                closeAnyPopover();
                setRemoteControlOpen(true);
              }}
            >
              {t('localAgentPane.remote_control')}
            </WorkspacePopoverAction>
            <WorkspacePopoverAction
              leading={resolvedTheme === 'dark' ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
              onClick={() => onToggleTheme()}
            >
              {resolvedTheme === 'dark' ? t('app.theme_toggle_light') : t('app.theme_toggle_dark')}
            </WorkspacePopoverAction>
            <WorkspacePopoverAction
              leading={<RefreshCw className={`h-3.5 w-3.5 ${versionCheck.busy ? 'animate-spin' : ''}`} />}
              trailing={`v${versionCheck.version}`}
              disabled={versionCheck.busy}
              onClick={() => void versionCheck.onClick()}
            >
              {versionCheck.buttonLabel}
            </WorkspacePopoverAction>
            <WorkspacePopoverAction
              danger
              leading={<LogOut className="h-3.5 w-3.5" />}
              onClick={() => {
                closeAnyPopover();
                onLogout();
              }}
            >
              {t('header.tray_signout')}
            </WorkspacePopoverAction>
          </WorkspacePopoverActions>
        </WorkspaceRailPopover>
      )}
      <RemoteControlModal
        open={remoteControlOpen}
        onClose={() => setRemoteControlOpen(false)}
        testId="rail-remote-control-modal"
      />
    </div>
  );
};
