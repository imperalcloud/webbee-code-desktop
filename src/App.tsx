import { useState, useEffect, useCallback, useMemo } from 'react';
import { PortalDots, PortalLoader } from './components/PortalLoader';
import { HiveAtmosphere } from '@imperal/ui-kit';
import {
  Cpu,
  Database,
  Settings,
  ShoppingBag,
  Sparkles,
  Terminal as TerminalIcon,
  ShieldCheck,
  Network,
  Lock,
  Code2,
} from 'lucide-react';
import {
  DWorkspaceShell,
  ImperalUIProvider,
  type AppIconRenderProps,
  type UIAction,
  type WorkspaceViewDef,
  type WorkspaceViewId,
} from '@imperal/ui-kit';
import { LoginScreen } from './features/auth/LoginScreen';
import { SettingsTab, type SettingsSection } from './features/settings/SettingsTab';
import { ConversationsView } from './features/conversations/ConversationsView';
import { AppsView } from './features/apps/AppsView';
import { ExtAppView } from './features/apps/ExtAppView';
import { MobileUltraShell } from './features/mobile/MobileUltraShell';
import { streamBrowserLiveVoiceTurn, type LiveVoiceTurnHooks } from './features/mobile/liveVoicePipeline';
import { usePlatformCapabilities } from './features/mobile/platform';
import { TerminalTab } from './features/terminal/TerminalTab';
import { ByollmTab } from './features/byollm/ByollmTab';
import {
  IMPERAL_AI_LABEL,
  isOwnKeyActive, normalizeCloudByollmConfig } from './features/byollm/byollmMeta';
import { McpTab } from './features/mcp/McpTab';
import { MarketplaceTab } from './features/marketplace/MarketplaceTab';
import {
  DEFAULT_ENABLED_MODULES,
  OnboardingWizard,
} from './features/onboarding/OnboardingWizard';
import {
  DesktopShellProvider,
  type DesktopWalletSummary,
} from './components/DesktopShellContext';
import { registerDesktopShellComponents } from './components/DesktopShellSlots';
import { OrchestraRoomFooter } from './components/OrchestraRoomFooter';
import { GlobalLoadingBar } from './components/GlobalLoadingBar';
import { TierChangeNotice } from './components/TierChangeNotice';
import { listServerConnections, queueServerTrayAction } from './lib/serverConnections';
import { startJobReporter } from './lib/localJobs';
import { loadAccountVoice } from './lib/voicePrefs';
import { normalizeVoiceSpeed, saveVoiceSpeed } from './features/mobile/mobileVoice';
import { QuitGuard } from './components/QuitGuard';
import { getRemoteStatus, setRemoteOwner, turnOffEverywhere } from './lib/remoteControl';
import { SERVER_CONNECTIONS_CHANGED } from './components/ServerConnections';
import { clearOutbox, isNetworkFailure, setOutboxOwner, startOutboxWorker } from './lib/outbox';
import { getConnectivity, subscribeConnectivity, startConnectivity } from './lib/connectivity';
import { getNextAgentModelTier } from './features/code/codeCommands';
import { useSectionHints } from './components/SectionHintBar';
import { api } from './lib/api';
import { resolveBootAuthSession, verifyStoredSession } from './lib/authBootstrap';
import { invokeCommand, isTauriEnvironment, listenEvent, openExternalUrl } from './lib/bridge';
import {
  dispatchWebbeeNotificationClick,
  WEBBEE_NOTIFICATION_CLICK_EVENT,
  type NotificationClickTarget,
} from './lib/notifications';
import { resolveDesktopOrchestraSessionId } from './lib/orchestraRooms';
import { applyUiScale, stepUiScale, zoomKeyDirection } from './lib/uiLayout';
import { I18nProvider, resolveLocale } from './lib/ui-helpers';
import {
  applyDocumentTheme,
  useMacosIntegration,
  type MacosNavView,
} from './lib/macosIntegration';
import type {
  ByollmConfig,
  CloudByollmConfig,
  DesktopEnabledModules,
  DesktopSettings,
  ExtensionApp,
  McpServerConfig,
  ModelTier,
  NavSection,
  UserAccount,
  WorkspaceProject,
} from './types';

registerDesktopShellComponents();

// the key store (4 s) + the shared file lock (2 s) + a profile request on a slow line fit well inside it
const BOOT_AUTH_DEADLINE_MS = 20_000;

const DEFAULT_SETTINGS: DesktopSettings = {
  gateway_url: 'https://auth.imperal.io',
  panel_url: 'https://panel.imperal.io',
  theme: 'system',
  language: 'en',
  default_agent_mode: 'default',
  default_model_tier: '',
  marathon_mode: true,
  show_thinking: true,
  show_kernel_notes: false,
  auto_approve_reads: true,
  terminal_shell: '',
  terminal_font_size: 13,
  terminal_scrollback: 5000,
  memory_limit_mb: 0,
  cache_dir: '',
  cache_max_mb: 2048,
  notify_mirror: 'off',
  editor_font_size: 13,
  editor_word_wrap: false,
  editor_show_hidden: false,
  notifications_desktop: true,
  notifications_sound: true,
  coding_remote_sync: true,
  compact_sidebar: true,
  onboarding_completed: false,
  coworking_module_migrated_v1: true,
  enabled_modules: { ...DEFAULT_ENABLED_MODULES },
};

function normalizeNavSection(raw?: string | null): NavSection {
  switch ((raw || '').trim().toLowerCase()) {
    case 'conversation':
    case 'conversations':
    case 'rooms':
    case 'code':
    case 'webbee-code':
    case 'webbee_code':
    case 'ops':
    case 'dev':
    case 'machine':
    case 'workspace':
      return 'conversation';
    case 'coworking':
    case 'team':
    case 'shares':
      return 'coworking';
    case 'agents':
      return 'agents';
    case 'verify':
    case 'verification':
    case 'approvals':
      return 'verify';
    case 'apps':
    case 'ecosystem':
    case 'marketplace':
    case 'mcp':
      return 'apps';
    case 'automations':
      return 'automations';
    case 'billing':
      return 'billing';
    case 'ext_app':
      return 'ext_app';
    case 'settings':
    case 'byollm':
      return 'settings';
    default:
      return 'conversation';
  }
}

function resolveEnabledModules(
  raw?: Partial<DesktopEnabledModules>,
  coworkingMigrated = true
): DesktopEnabledModules {
  return {
    ...DEFAULT_ENABLED_MODULES,
    ...(raw || {}),
    conversations: true,
    code: false,
    dev: false,
    ops: false,
    coworking: coworkingMigrated ? raw?.coworking !== false : true,
  };
}

function isNavSectionEnabled(nav: NavSection, modules: DesktopEnabledModules): boolean {
  switch (nav) {
    case 'conversation':
      return true;
    case 'code':
    case 'dev':
    case 'machine':
    case 'ops':
      return false;
    case 'coworking':
      return modules.coworking;
    case 'agents':
      return modules.agents;
    case 'verify':
      return true;
    case 'apps':
    case 'ext_app':
      return modules.apps;
    case 'automations':
      return modules.automations;
    case 'billing':
    case 'settings':
      return true;
    default:
      return true;
  }
}

function mapMacosViewToNav(view: MacosNavView): NavSection {
  return view === 'conversations' ? 'conversation' : view;
}

function mapNavToWorkspaceView(nav: NavSection): WorkspaceViewId {
  switch (nav) {
    case 'agents':
      return 'canvas';
    case 'ops':
      return 'timeline';
    case 'dev':
    case 'machine':
      return 'files';
    default:
      return 'talk';
  }
}

function mapWorkspaceViewToNav(view: string): NavSection {
  switch (view) {
    case 'canvas':
      return 'agents';
    case 'timeline':
      return 'ops';
    case 'files':
      return 'dev';
    default:
      return 'conversation';
  }
}

function isLoopbackPreviewAllowed(): boolean {
  if (typeof window === 'undefined' || isTauriEnvironment()) return false;
  const host = (window.location.hostname || '').toLowerCase();
  return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]';
}

function getInitialQueryParams(): {
  mode: string;
  tab: string;
  nav: NavSection;
  preview: string;
  themeOverride: 'dark' | 'light' | null;
  openLauncher: boolean;
} {
  if (typeof window === 'undefined') {
    return { mode: 'native', tab: 'terminal', nav: 'conversation', preview: '', themeOverride: null, openLauncher: false };
  }
  const params = new URLSearchParams(window.location.search);
  const rawPreview = isLoopbackPreviewAllowed() ? (params.get('preview') || '').trim().toLowerCase() : '';
  const rawTheme = rawPreview ? (params.get('theme') || '').trim().toLowerCase() : '';
  const themeOverride = rawTheme === 'dark' || rawTheme === 'light' ? rawTheme : null;
  const rawTab = params.get('tab') || 'terminal';
  const rawNav = params.get('nav') || (rawPreview ? rawTab : null);
  const openLauncher = Boolean(rawPreview) && (params.get('launcher') === '1' || params.get('palette') === '1');
  return {
    mode: params.get('mode') || 'native',
    tab: rawTab,
    nav: normalizeNavSection(rawNav),
    preview: rawPreview,
    themeOverride,
    openLauncher,
  };
}

function MarketplaceAppIcon({ appId, displayName, className }: AppIconRenderProps) {
  const [failed, setFailed] = useState(false);
  const src = appId ? api.getMarketplaceAppIconUrl(appId) : '';

  if (!src || failed) {
    const initials =
      (displayName || appId || '?')
        .trim()
        .split(/\s+/)
        .filter(Boolean)
        .slice(0, 2)
        .map((part) => part[0]?.toUpperCase() ?? '')
        .join('') || '?';
    return (
      <span className="text-xs font-semibold text-primary" aria-hidden="true">
        {initials}
      </span>
    );
  }

  return (
    <img
      src={src}
      alt={displayName || appId}
      className={className || 'w-6 h-6 rounded-lg object-contain'}
      loading="lazy"
      onError={() => setFailed(true)}
    />
  );
}

interface ShellWorkspaceProps {
  activeNav: NavSection;
  setActiveNav: (nav: NavSection) => void;
  enabledModules: DesktopEnabledModules;
  onToggleTheme: () => void;
  triggerNewChat: () => void;
  openBilling: () => void;
  openWizard: () => void;
}

function DesktopWorkspaceFrame({
  activeNav,
  setActiveNav,
  enabledModules,
  onToggleTheme,
  triggerNewChat,
  openBilling,
  openWizard,
}: ShellWorkspaceProps) {
  const workspaceViews: WorkspaceViewDef[] = useMemo(() => [], []);

  const handleShellAction = useCallback(
    (action: UIAction) => {
      const fn = action.function;
      const params = action.params || {};

      if (fn === 'switch_workspace_view' && typeof params.view === 'string') {
        const next = mapWorkspaceViewToNav(params.view);
        setActiveNav(isNavSectionEnabled(next, enabledModules) ? next : 'conversation');
        return;
      }
      if (fn === 'new_conversation') {
        setActiveNav('conversation');
        triggerNewChat();
        return;
      }
      if (fn === 'open_billing') {
        openBilling();
        return;
      }
      if (fn === 'open_wizard') {
        openWizard();
        return;
      }
      if (fn === 'toggle_theme') {
        onToggleTheme();
        return;
      }
      if (action.action === 'navigate' && typeof params.nav === 'string') {
        const next = normalizeNavSection(params.nav);
        setActiveNav(isNavSectionEnabled(next, enabledModules) ? next : 'conversation');
      }
    },
    [setActiveNav, enabledModules, triggerNewChat, openBilling, openWizard, onToggleTheme]
  );

  return (
    <div
      className="desktop-window-frame bg-app text-body"
      data-shell-compact="true"
    >
      <DWorkspaceShell
        node={{
          id: 'webbee-desktop-shell',
          type: 'workspace_shell',
          props: {
            active_view: mapNavToWorkspaceView(activeNav),
            views: workspaceViews,
            header: {
              id: 'desktop-header-bar',
              type: 'desktop.header_bar',
              props: {},
            },
            left_rail: {
              id: 'desktop-nav-rail',
              type: 'desktop.nav_rail',
              props: {},
            },
            center: {
              id: 'desktop-main-surface',
              type: 'desktop.main_surface',
              props: {},
            },
            on_view_change: {
              action: 'navigate',
              function: 'switch_workspace_view',
              params: {},
            },
          },
        }}
        onAction={handleShellAction}
      />
    </div>
  );
}

export function App() {
  const initialQuery = useMemo(() => getInitialQueryParams(), []);
  const isToolsWindow = initialQuery.mode === 'tools';
  const isPreviewLoading = initialQuery.preview === 'loading';
  const isPreviewAuthenticated =
    initialQuery.preview !== '' && initialQuery.preview !== 'login' && !isPreviewLoading;
  const isPreviewLogin = initialQuery.preview === 'login';

  const [user, setUser] = useState<UserAccount | null>(() =>
    isPreviewAuthenticated
      ? {
          signed_in: true,
          user_id: 'imp_u_preview',
          imperal_id: 'imp_u_preview',
          email: 'preview@imperal.io',
          nickname: 'Webbee Preview',
          plan: 'pro',
          plan_status: 'active',
          balance_tokens: 1250000,
        }
      : null
  );
  const [authChecking, setAuthChecking] = useState(!isPreviewAuthenticated && !isPreviewLogin);
  // the start opens the app already updated (owner 12-13): 'checking' -> 'downloading' / 'installing' -> restart,
  // or 'open' when up to date, offline or the release list is slow (the one-button update stays for later)
  const [updateGate, setUpdateGate] = useState<{ phase: 'checking' | 'downloading' | 'installing' | 'open'; version?: string; pct?: number }>(
    () => ({ phase: isTauriEnvironment() && !isPreviewAuthenticated && !isPreviewLogin ? 'checking' : 'open' })
  );
  useEffect(() => {
    if (updateGate.phase !== 'checking') return;
    let done = false;
    let off: (() => void) | undefined;
    const open = () => {
      if (done) return;
      done = true;
      setUpdateGate({ phase: 'open' });
    };
    const install = (version?: string) => {
      setUpdateGate({ phase: 'installing', version });
      // the app ends and the new version starts; a refusal (a password window closed) opens this version instead
      void invokeCommand('restart_to_update').catch(open);
    };
    const quick = window.setTimeout(open, 10_000);
    const ceiling = window.setTimeout(open, 5 * 60_000);
    void invokeCommand<{ action: string; version?: string | null }>('launch_update_plan')
      .then((plan) => {
        window.clearTimeout(quick);
        if (done) return;
        const version = plan?.version ?? undefined;
        if (plan?.action === 'install') return install(version);
        if (plan?.action !== 'download') return open();
        setUpdateGate({ phase: 'downloading', version, pct: 0 });
        type St = { status: string; available_version?: string | null; downloaded_bytes: number; total_bytes?: number | null };
        const follow = (st: St | null | undefined) => {
          if (done || !st) return;
          if (st.status === 'ready') install(st.available_version ?? version);
          else if (st.status === 'error') open();
          else if (st.status === 'downloading' && st.total_bytes)
            setUpdateGate({ phase: 'downloading', version, pct: Math.round((st.downloaded_bytes / st.total_bytes) * 100) });
        };
        void listenEvent<St>('app-update-status', follow).then((fn) => {
          off = fn;
          // the download may have finished before the listener was there
          void invokeCommand<St>('get_update_status').then(follow).catch(() => {});
        });
      })
      .catch(open);
    return () => {
      window.clearTimeout(quick);
      window.clearTimeout(ceiling);
      off?.();
    };
    // once, at the start
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const [settings, setSettings] = useState<DesktopSettings>(() =>
    initialQuery.themeOverride
      ? { ...DEFAULT_SETTINGS, theme: initialQuery.themeOverride }
      : DEFAULT_SETTINGS
  );
  const [systemPrefersDark, setSystemPrefersDark] = useState<boolean>(() =>
    typeof window !== 'undefined' && window.matchMedia
      ? window.matchMedia('(prefers-color-scheme: dark)').matches
      : true
  );

  const [activeNav, setActiveNav] = useState<NavSection>(initialQuery.nav);
  const [activeExtAppId, setActiveExtAppId] = useState<string | null>(
    initialQuery.nav === 'billing' ? 'billing' : null
  );
  const [settingsLoaded, setSettingsLoaded] = useState(
    isPreviewAuthenticated || isPreviewLogin
  );
  const [wizardOpen, setWizardOpen] = useState(false);
  const [startLauncherOpen, setStartLauncherOpen] = useState(initialQuery.openLauncher);
  const platformCaps = usePlatformCapabilities();
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [newChatSignal, setNewChatSignal] = useState(0);
  const [toolsTab, setToolsTab] = useState<string>(initialQuery.tab || 'terminal');
  const [settingsSection, setSettingsSection] = useState<SettingsSection>(() => {
    const tab = (initialQuery.tab || '').toLowerCase();
    if (tab === 'byollm' || tab === 'ai') return 'ai';
    if (tab === 'devices' || tab === 'sessions') return 'devices';
    if (tab === 'voice') return 'voice';
    if (tab === 'appearance') return 'appearance';
    if (tab === 'machine' || tab === 'ram' || tab === 'terminal') return 'machine';
    if (tab === 'connection') return 'connection';
    return 'account';
  });
  const [wallet, setWallet] = useState<DesktopWalletSummary | null>(() =>
    isPreviewAuthenticated
      ? {
          balance: 1250000,
          plan: 'pro',
          status: 'active',
          cap: 2000000,
          included_tokens: 1000000,
        }
      : null
  );
  const [cloudByollm, setCloudByollm] = useState<CloudByollmConfig | null>(null);
  const hints = useSectionHints();

  const enabledModules = useMemo(
    () =>
      resolveEnabledModules(
        settings.enabled_modules,
        settings.coworking_module_migrated_v1 !== false
      ),
    [settings.enabled_modules, settings.coworking_module_migrated_v1]
  );

  const [activeProject, setActiveProject] = useState<WorkspaceProject | null>(null);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [agentStatus, setAgentStatus] = useState<{ running: boolean; waiting: boolean }>({
    running: false,
    waiting: false,
  });

  const [byollm, setByollm] = useState<ByollmConfig>({
    provider: 'imperal_cloud',
    model: '',
    status: 'ready',
    is_local: false,
  });
  const [mcpServers, setMcpServers] = useState<McpServerConfig[]>([]);
  const [apps, setApps] = useState<ExtensionApp[]>([]);

  const resolvedLocale = useMemo(
    () => resolveLocale(settings.language),
    [settings.language]
  );

  const resolvedTheme: 'dark' | 'light' =
    settings.theme === 'system'
      ? systemPrefersDark
        ? 'dark'
        : 'light'
      : settings.theme === 'light'
        ? 'light'
        : 'dark';

  useEffect(() => {
    applyDocumentTheme(resolvedTheme);
  }, [resolvedTheme]);

  // Listen for desktop-tools tab switches and native system tray BYOLLM events
  useEffect(() => {
    let unlistenTools: (() => void) | undefined;
    let unlistenTrayOpen: (() => void) | undefined;
    let unlistenTraySettings: (() => void) | undefined;
    let unlistenTrayConfig: (() => void) | undefined;
    let unlistenNotificationClick: (() => void) | undefined;
    listenEvent<string>('desktop-tools-select-tab', (tab) => {
      if (tab) setToolsTab(tab);
    }).then((fn) => {
      unlistenTools = fn;
    });
    // the menu-bar icon's Settings… (owner 12-12): the main window on Settings, on a section when one is named
    listenEvent<string>('tray-open-settings', (sec) => {
      const known: SettingsSection[] = ['account', 'ai', 'devices', 'appearance', 'voice', 'machine', 'connection', 'servers'];
      if (sec && (known as string[]).includes(sec)) setSettingsSection(sec as SettingsSection);
      setActiveNav('settings');
    }).then((fn) => {
      unlistenTraySettings = fn;
    });
    listenEvent<void>('tray-open-byollm', () => {
      setSettingsSection('ai');
      setActiveNav('settings');
    }).then((fn) => {
      unlistenTrayOpen = fn;
    });
    listenEvent<unknown>('byollm-config-changed', (payload) => {
      if (payload && typeof payload === 'object') {
        setCloudByollm(normalizeCloudByollmConfig(payload as Partial<CloudByollmConfig>));
      }
    }).then((fn) => {
      unlistenTrayConfig = fn;
    });
    listenEvent<NotificationClickTarget>('notification-clicked', (payload) => {
      if (payload && typeof payload === 'object') {
        setActiveNav('conversation');
        dispatchWebbeeNotificationClick(payload);
      }
    }).then((fn) => {
      unlistenNotificationClick = fn;
    });

    const onWindowNotificationClick = () => {
      setActiveNav('conversation');
    };
    window.addEventListener(WEBBEE_NOTIFICATION_CLICK_EVENT, onWindowNotificationClick);

    if (isTauriEnvironment()) {
      void invokeCommand<NotificationClickTarget | null>('take_pending_notification_click')
        .then((pending) => {
          if (pending && (pending.conversation_id || pending.agent_id)) {
            setActiveNav('conversation');
            dispatchWebbeeNotificationClick(pending);
          }
        })
        .catch(() => {});
    }

    return () => {
      unlistenTools?.();
      unlistenTrayOpen?.();
      unlistenTraySettings?.();
      unlistenTrayConfig?.();
      unlistenNotificationClick?.();
      window.removeEventListener(WEBBEE_NOTIFICATION_CLICK_EVENT, onWindowNotificationClick);
    };
  }, []);

  // Load persisted desktop settings on boot
  useEffect(() => {
    invokeCommand<DesktopSettings>('get_desktop_settings')
      .then((loaded) => {
        if (loaded && typeof loaded === 'object') {
          setSettings({
            ...DEFAULT_SETTINGS,
            ...loaded,
            coworking_module_migrated_v1: true,
            enabled_modules: resolveEnabledModules(
              loaded.enabled_modules,
              loaded.coworking_module_migrated_v1 === true
            ),
            ...(initialQuery.themeOverride ? { theme: initialQuery.themeOverride } : {}),
          });
          if (loaded.gateway_url) {
            api.setBaseUrl(loaded.gateway_url);
          }
        }
      })
      .catch(() => {
        const storedGw = localStorage.getItem('imp_gateway_url');
        if (storedGw) api.setBaseUrl(storedGw);
      })
      .finally(() => {
        setSettingsLoaded(true);
      });
  }, [initialQuery.themeOverride]);

  // Shown on the login screen when the app itself asked for a fresh sign-in (old unmarked session, 2026-12-12).
  const [loginNotice, setLoginNotice] = useState<string | null>(null);
  // the OS key store asks the person before the saved sign-in opens (the macOS "allow access" window)
  const [keychainWaiting, setKeychainWaiting] = useState(false);
  const [authAttempt, setAuthAttempt] = useState(0);

  // Check stored credentials on startup
  useEffect(() => {
    if (isPreviewLoading) {
      setAuthChecking(true);
      return;
    }
    if (isPreviewAuthenticated || isPreviewLogin) {
      setAuthChecking(false);
      return;
    }
    let cancelled = false;
    // the start screen never waits for ever (owner 12-13: it hung on some computers): past BOOT_AUTH_DEADLINE_MS
    // the sign-in screen opens and says why; a late answer is dropped
    const deadline = window.setTimeout(() => {
      if (cancelled) return;
      cancelled = true;
      setLoginNotice('Your saved sign-in could not be checked in time. Please sign in again.');
      setAuthChecking(false);
    }, BOOT_AUTH_DEADLINE_MS);
    async function checkAuth() {
      try {
        const { user: bootUser, wallet: bootWallet, reauthReason, unverified, keychain } = await resolveBootAuthSession(api);
        if (cancelled) return;
        if (keychain === 'waiting') {
          // the start screen says what the system is asking and stays until the answer (no silent wait)
          window.clearTimeout(deadline);
          cancelled = true;
          setKeychainWaiting(true);
          return;
        }
        setKeychainWaiting(false);
        if (keychain === 'refused') {
          setLoginNotice('Webbee Desktop was not allowed to use the keychain, so your saved sign-in stays locked. Please sign in again.');
        }
        if (reauthReason === 'unmarked_token') {
          setLoginNotice(
            'Please sign in once more. This version names your device in the Security Center and keeps payments safe.'
          );
        }
        if (bootWallet) {
          setWallet(bootWallet);
        }
        if (bootUser) {
          setUser(bootUser);
        }
        // opened from the saved sign-in: the server confirms it in the background; only its refusal signs out
        if (bootUser && unverified) {
          void verifyStoredSession(api, bootUser).then((checked) => {
            if (checked.rejected) {
              setUser(null);
              setLoginNotice('Your sign-in has ended. Please sign in again.');
              return;
            }
            if (checked.user && !checked.unverified) {
              setUser(checked.user);
              if (checked.wallet) setWallet(checked.wallet);
            }
          });
        }
      } catch {
        // Not signed in
      } finally {
        window.clearTimeout(deadline);
        if (!cancelled) setAuthChecking(false);
      }
    }
    checkAuth();
    return () => {
      cancelled = true;
      window.clearTimeout(deadline);
    };
  }, [authAttempt]);

  // while the key store asks: the answer opens the app by itself (event), a check every 3 s covers a missed event
  useEffect(() => {
    if (!keychainWaiting) return;
    let off: (() => void) | undefined;
    const retry = () => setAuthAttempt((n) => n + 1);
    void listenEvent<boolean>('session-store-ready', retry).then((fn) => {
      off = fn;
    });
    const timer = window.setInterval(retry, 3000);
    return () => {
      off?.();
      window.clearInterval(timer);
    };
  }, [keychainWaiting]);

  const hasSignedInUser = Boolean(user);

  const refreshWallet = useCallback(async () => {
    if (!hasSignedInUser || isPreviewAuthenticated) return;
    try {
      const liveWallet = await api.getWallet({ silent: true });
      setWallet((prev) =>
        prev &&
        prev.balance === liveWallet.balance &&
        prev.plan === liveWallet.plan &&
        prev.status === liveWallet.status &&
        prev.cap === liveWallet.cap &&
        prev.included_tokens === liveWallet.included_tokens
          ? prev
          : liveWallet
      );
      setUser((prev) => {
        if (!prev) return prev;
        const nextPlan = liveWallet.plan || prev.plan;
        const nextStatus = liveWallet.status || prev.plan_status;
        if (
          prev.balance === liveWallet.balance &&
          prev.balance_tokens === liveWallet.balance &&
          prev.plan === nextPlan &&
          prev.plan_status === nextStatus
        ) {
          return prev;
        }
        return {
          ...prev,
          balance: liveWallet.balance,
          balance_tokens: liveWallet.balance,
          plan: nextPlan,
          plan_status: nextStatus,
        };
      });
    } catch {
      // keep last known balance on transient network errors
    }
  }, [hasSignedInUser, isPreviewAuthenticated]);

  // Keep credits balance live like the Web Panel (poll + focus + visibility + post-turn refresh)
  const prevAgentRunningRef = useCallback(
    (() => {
      let wasRunning = false;
      return (isRunning: boolean) => {
        const finished = wasRunning && !isRunning;
        wasRunning = isRunning;
        return finished;
      };
    })(),
    []
  );

  useEffect(() => {
    if (!user || isPreviewAuthenticated) return;
    void refreshWallet();
    const timer = window.setInterval(() => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') {
        void refreshWallet();
      }
    }, 20_000);
    const onFocus = () => void refreshWallet();
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void refreshWallet();
      }
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [user?.user_id, user?.imperal_id, isPreviewAuthenticated, refreshWallet]);

  useEffect(() => {
    if (prevAgentRunningRef(agentStatus.running)) {
      void refreshWallet();
    }
  }, [agentStatus.running, prevAgentRunningRef, refreshWallet]);

  // Load ecosystem configs once signed in (skip disabled apps module until enabled)
  useEffect(() => {
    if (!user) return;
    invokeCommand<ByollmConfig>('get_byollm_config')
      .then((cfg) => {
        if (cfg) setByollm((prev) => ({ ...prev, ...cfg }));
      })
      .catch(() => {});

    if (!isPreviewAuthenticated) {
      api
        .getMyLlmConfig()
        .then((cfg) => {
          if (cfg) setCloudByollm(normalizeCloudByollmConfig(cfg));
        })
        .catch(() => {});
    }

    if (!enabledModules.apps) return;

    invokeCommand<McpServerConfig[]>('get_mcp_servers')
      .then((list) => {
        if (Array.isArray(list)) setMcpServers(list);
      })
      .catch(() => {});

    api
      .getMarketplaceApps()
      .then((list) => {
        if (Array.isArray(list)) setApps(list);
      })
      .catch(() => {});
  }, [user, enabledModules.apps]);

  // Redirect away from a module if it gets disabled in onboarding or settings
  useEffect(() => {
    if (!isNavSectionEnabled(activeNav, enabledModules)) {
      setActiveNav('conversation');
    }
  }, [activeNav, enabledModules]);

  // the tray's "Cloud SSH" item: how many and whether one cannot be reached - after sign-in, every
  // 5 minutes and whenever the list changes in Settings
  useEffect(() => {
    if (!isTauriEnvironment()) return;
    if (!user) {
      // signed out: the tray forgets the account's servers and tasks
      invokeCommand('tray_set_servers_state', { total: 0, unreachable: 0, servers: [], signed_out: true }).catch(() => {});
      return;
    }
    let stop = false;
    const refresh = async () => {
      try {
        const res = await listServerConnections();
        if (stop) return;
        const items = res.state === 'ok' ? res.items : [];
        await invokeCommand('tray_set_servers_state', {
          total: items.length,
          unreachable: items.filter((c) => c.status === 'error').length,
          // every server for the tray's submenu: colour, name, where
          servers: items.map((c) => ({
            id: c.id,
            label: c.label || '',
            address: `${c.username ? `${c.username}@` : ''}${c.endpoint}`,
            status: c.status,
          })),
        });
      } catch {
        // the tray keeps its last state
      }
    };
    void refresh();
    const timer = setInterval(() => void refresh(), 5 * 60_000);
    window.addEventListener(SERVER_CONNECTIONS_CHANGED, refresh);
    // the tray's servers submenu: check one, check all, add one - done by the servers section
    const unlisteners: Array<Promise<() => void>> = [
      listenEvent<string>('tray-server-check', (id) => id && queueServerTrayAction({ kind: 'check', id })),
      listenEvent<void>('tray-servers-check-all', () => queueServerTrayAction({ kind: 'check-all' })),
      listenEvent<void>('tray-server-add', () => queueServerTrayAction({ kind: 'add' })),
    ];
    return () => {
      stop = true;
      clearInterval(timer);
      window.removeEventListener(SERVER_CONNECTIONS_CHANGED, refresh);
      unlisteners.forEach((u) => void u.then((fn) => fn()));
    };
  }, [user]);

  // control from afar: the tray learns the account's state (free door only) and its "Turn off everywhere" acts here
  useEffect(() => {
    if (!user || !isTauriEnvironment()) return;
    getRemoteStatus(false)
      .then((s) => invokeCommand('tray_set_remote_state', { enabled: s.account.enabled, places: s.account.places }))
      .catch(() => {});
    const off = listenEvent<void>('tray-remote-off', () => {
      void turnOffEverywhere()
        .then(() => invokeCommand('tray_set_remote_state', { enabled: false, places: [] }))
        .catch(() => {});
    });
    return () => {
      void off.then((fn) => fn());
    };
  }, [user]);

  // the account's voice settings come to this device at sign-in (spec section 9: one truth for every device)
  useEffect(() => {
    if (!user) return;
    void loadAccountVoice().then((v) => {
      if (typeof v.speed === 'number') {
        saveVoiceSpeed(normalizeVoiceSpeed(v.speed), { fromAccount: true });
        window.dispatchEvent(new CustomEvent('webbee-voice-speed-changed', { detail: normalizeVoiceSpeed(v.speed) }));
      }
      if (v.reply_mode) {
        try {
          window.localStorage.setItem('webbee_voice_reply_mode_pref', v.reply_mode);
        } catch {
          // storage full: the views read the account on their own load
        }
        window.dispatchEvent(new CustomEvent('webbee-voice-reply-pref-changed', { detail: { reply_mode: v.reply_mode, voice: v.voice } }));
      }
    });
  }, [user]);

  // the jobs this app sent to the background are reported to the kernel while someone is signed in
  useEffect(() => {
    if (!user) return;
    return startJobReporter();
  }, [user]);

  // this Mac's key is linked to the session at the first decision that needs it (lib/deviceRelease.signDecision),
  // never at start: reading the keychain at every launch asked for the macOS password for nothing

  // the outbox and the remembered remote-control state belong to the signed-in account only
  useEffect(() => {
    setOutboxOwner(user?.user_id || user?.imperal_id || null);
    setRemoteOwner(user?.user_id || user?.imperal_id || null);
  }, [user?.user_id, user?.imperal_id]);

  // network spec 10c: one sender of waiting messages for all chats, independent of the open screen
  useEffect(() => {
    startConnectivity();
    return startOutboxWorker(
      async (entry) => {
        try {
          const res = isTauriEnvironment()
            ? await invokeCommand<{ ok?: boolean; status?: number }>('chat_send_message', {
                text: entry.text,
                conversation_id: entry.convId,
                idempotency_key: entry.key,
              })
            : await api.sendChatMessage({ text: entry.text, conversation_id: entry.convId });
          return res && (res as { ok?: boolean }).ok !== false ? 'sent' : 'drop';
        } catch (err) {
          // the network again: keep it; the gateway said no (4xx, a closed chat): drop it, never block the queue
          return isNetworkFailure(err instanceof Error ? err.message : String(err)) ? 'retry' : 'drop';
        }
      },
      subscribeConnectivity,
      getConnectivity
    );
  }, []);

  const handleSaveSettings = useCallback(async (next: DesktopSettings) => {
    const saved = await invokeCommand<DesktopSettings>('save_desktop_settings', {
      settings: next,
    });
    setSettings(saved || next);
  }, []);

  const handlePatchSettings = useCallback((patch: Partial<DesktopSettings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...patch };
      invokeCommand<DesktopSettings>('save_desktop_settings', { settings: next }).catch(
        () => {}
      );
      return next;
    });
  }, []);

  const handleResetSettings = useCallback(async () => {
    const defaults = await invokeCommand<DesktopSettings>('reset_desktop_settings');
    setSettings(defaults || DEFAULT_SETTINGS);
  }, []);

  // Interface scale: the stored value drives the window's zoom; ⌘+ / ⌘- / ⌘0 (and the macOS menu) step it and
  // store it, so the settings screen, the keys and the next launch all show the same scale (src/lib/uiLayout.ts).
  useEffect(() => {
    void applyUiScale(settings.ui_scale);
  }, [settings.ui_scale]);

  const handleZoom = useCallback(
    (direction: 1 | -1 | 0) => {
      setSettings((prev) => {
        const ui_scale = stepUiScale(prev.ui_scale, direction);
        if (ui_scale === prev.ui_scale) return prev;
        const next = { ...prev, ui_scale };
        invokeCommand<DesktopSettings>('save_desktop_settings', { settings: next }).catch(() => {});
        return next;
      });
    },
    []
  );

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const direction = zoomKeyDirection(e);
      if (direction === null) return;
      e.preventDefault();
      handleZoom(direction);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleZoom]);

  const handleToggleTheme = useCallback(() => {
    const nextTheme = resolvedTheme === 'dark' ? 'light' : 'dark';
    handlePatchSettings({ theme: nextTheme });
  }, [resolvedTheme, handlePatchSettings]);

  // ⌘B / Ctrl+B (and the menu event of the same name): the left rail stays narrow, so the key cycles the default
  // model tier like the terminal; an open agent pane catches the key first and cycles its own session's tier.
  const [tierNotice, setTierNotice] = useState<{ tier: ModelTier | null; stamp: number }>({ tier: null, stamp: 0 });
  const handleToggleSidebar = useCallback(() => {
    setSettings((prev) => {
      const default_model_tier = getNextAgentModelTier(prev.default_model_tier);
      const next = { ...prev, default_model_tier };
      invokeCommand<DesktopSettings>('save_desktop_settings', { settings: next }).catch(() => {});
      setTierNotice({ tier: default_model_tier, stamp: Date.now() });
      return next;
    });
  }, []);

  const toggleStartLauncher = useCallback(() => {
    setStartLauncherOpen((prev) => !prev);
  }, []);

  const triggerNewChat = useCallback(() => {
    setNewChatSignal((s) => s + 1);
  }, []);

  const handleLogout = useCallback(async () => {
    // this account's waiting messages never stay on the computer after sign-out
    clearOutbox();
    setOutboxOwner(null);
    setRemoteOwner(null);
    await api.logout();
    setActiveSessionId(null);
    setActiveProject(null);
    setAgentStatus({ running: false, waiting: false });
    setActiveExtAppId(null);
    setActiveNav('conversation');
    setApps([]);
    setMcpServers([]);
    setWallet(null);
    setCloudByollm(null);
    setNewChatSignal(0);
    setUser(null);
  }, []);

  const handleOpenCloudPanel = useCallback(() => {
    invokeCommand('open_cloud_panel').catch(() => {
      window.open(settings.panel_url || 'https://panel.imperal.io', '_blank');
    });
  }, [settings.panel_url]);

  const openExtApp = useCallback((appId: string) => {
    setActiveExtAppId(appId);
    setActiveNav(appId === 'billing' ? 'billing' : 'ext_app');
  }, []);

  const openBilling = useCallback(() => {
    setActiveExtAppId('billing');
    setActiveNav('billing');
  }, []);

  const openWizard = useCallback(() => {
    setWizardOpen(true);
  }, []);

  const openSettingsSection = useCallback((sec: SettingsSection) => {
    setSettingsSection(sec);
    setActiveNav('settings');
  }, []);

  const handleCompleteOnboarding = useCallback(
    async (nextModules: DesktopEnabledModules, patch?: Partial<DesktopSettings>) => {
      const normalized = resolveEnabledModules(nextModules, true);
      const nextSettings: DesktopSettings = {
        ...settings,
        ...(patch || {}),
        onboarding_completed: true,
        coworking_module_migrated_v1: true,
        enabled_modules: normalized,
      };
      await handleSaveSettings(nextSettings);
      setWizardOpen(false);
    },
    [settings, handleSaveSettings]
  );

  // Native macOS menu events, traffic-light safe attributes, live theme & shortcut integration
  useMacosIntegration(
    {
      onOpenSettings: () => setActiveNav('settings'),
      onNewConversation: () => {
        setActiveNav('conversation');
        triggerNewChat();
      },
      onToggleSidebar: handleToggleSidebar,
      onZoomIn: () => handleZoom(1),
      onZoomOut: () => handleZoom(-1),
      onZoomReset: () => handleZoom(0),
      onOpenCommandPalette: toggleStartLauncher,
      onSwitchView: (view) => {
        const next = mapMacosViewToNav(view);
        setActiveNav(isNavSectionEnabled(next, enabledModules) ? next : 'conversation');
      },
      onSystemThemeChange: (theme) => setSystemPrefersDark(theme === 'dark'),
    },
    { themeMode: settings.theme }
  );

  // Legacy Alt+1..5 quick navigation compatibility
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!e.altKey) return;
      const map: Record<string, NavSection> = {
        '1': 'conversation',
        '2': 'coworking',
        '3': 'agents',
        '4': 'apps',
        '5': 'automations',
        '6': 'settings',
      };
      const target = map[e.key];
      if (target && isNavSectionEnabled(target, enabledModules)) {
        e.preventDefault();
        setActiveNav(target);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [enabledModules]);

  const mobileActiveModelLabel = useMemo(() => {
    if (cloudByollm && isOwnKeyActive(cloudByollm)) {
      const m = (cloudByollm.models?.main_model?.model || '').split('/').pop()?.trim();
      if (m) return m;
      const p = cloudByollm.models?.main_model?.provider;
      if (p) return p;
    }
    return IMPERAL_AI_LABEL;
  }, [cloudByollm]);

  const [mobileVoiceOpen, setMobileVoiceOpen] = useState(false);
  const [mobileThreadsSignal, setMobileThreadsSignal] = useState(0);
  const [mobileThreadTitle, setMobileThreadTitle] = useState<string | null>(null);

  const handleMobileVoiceTurn = useCallback(async (
    transcript: string,
    hooks?: LiveVoiceTurnHooks
  ): Promise<string> => {
    const clean = transcript.trim();
    if (!clean || hooks?.signal?.aborted) return '';

    const sendRes = isTauriEnvironment()
      ? await invokeCommand<{
          ok?: boolean;
          conversation_id?: string;
          assistant_message_id?: string;
          error?: string;
        }>('chat_send_message', {
          text: clean,
          conversation_id: activeSessionId || undefined,
          voice_mode: 'live',
        })
      : await api.sendChatMessage({
          text: clean,
          conversation_id: activeSessionId || undefined,
          voice_mode: 'live',
        });

    if (!sendRes?.ok || !sendRes.assistant_message_id) {
      throw new Error(
        (sendRes as { error?: string })?.error || 'Failed to send voice message'
      );
    }

    const nextConvId =
      'conversation_id' in sendRes && typeof sendRes.conversation_id === 'string'
        ? sendRes.conversation_id
        : undefined;
    if (nextConvId && nextConvId !== activeSessionId) {
      setActiveSessionId(nextConvId);
    }

    const assistantId = sendRes.assistant_message_id;
    hooks?.onTurnId?.(assistantId);

    // Fast path in Tauri (iOS / Desktop): true SSE token streaming via pooled Rust client
    if (isTauriEnvironment()) {
      let accumulated = '';
      let cursor = '0-0';
      let finished = false;
      const streamCleanup: { unlisten: (() => void) | null } = { unlisten: null };
      let abortWatcher: number | null = null;

      try {
        const streamedText = await new Promise<string>((resolve, reject) => {
          const finish = (value: string) => {
            if (finished) return;
            finished = true;
            resolve(value);
          };
          const fail = (err: Error) => {
            if (finished) return;
            finished = true;
            reject(err);
          };

          const timeoutId = window.setTimeout(() => {
            finish(accumulated.trim());
          }, 90_000);

          abortWatcher = window.setInterval(() => {
            if (hooks?.signal?.aborted) {
              window.clearTimeout(timeoutId);
              void invokeCommand('chat_stop_turn_stream', {
                assistant_message_id: assistantId,
              }).catch(() => {});
              void invokeCommand('chat_stop_turn', {
                assistant_message_id: assistantId,
              }).catch(() => {});
              finish('');
            }
          }, 120);

          void (async () => {
            try {
              streamCleanup.unlisten = await listenEvent<{
                assistant_message_id?: string;
                id?: string;
                event?: string;
                data?: Record<string, unknown>;
              }>('chat_stream_event', (evt) => {
                if (finished) return;
                if (evt.assistant_message_id && evt.assistant_message_id !== assistantId) return;
                if (hooks?.signal?.aborted) {
                  window.clearTimeout(timeoutId);
                  finish('');
                  return;
                }
                if (evt.id && /^[0-9]+-[0-9]+$/.test(evt.id)) {
                  cursor = evt.id;
                }
                const data = evt.data || {};
                if (evt.event === 'status') {
                  hooks?.onPhase?.(String(data.phase || 'working'));
                } else if (evt.event === 'token') {
                  const delta = String(data.delta || data.text || '');
                  if (delta) {
                    accumulated += delta;
                    hooks?.onDelta?.(delta, accumulated);
                  }
                } else if (evt.event === 'done') {
                  window.clearTimeout(timeoutId);
                  const finalContent = String(data.content || data.text || accumulated || '');
                  if (finalContent.length > accumulated.length && finalContent.startsWith(accumulated)) {
                    const tail = finalContent.slice(accumulated.length);
                    accumulated = finalContent;
                    hooks?.onDelta?.(tail, accumulated);
                  } else if (!accumulated && finalContent) {
                    accumulated = finalContent;
                    hooks?.onDelta?.(finalContent, accumulated);
                  }
                  finish(finalContent.trim());
                } else if (evt.event === 'error') {
                  window.clearTimeout(timeoutId);
                  fail(new Error(String(data.error || 'Voice stream error')));
                } else if (evt.event === 'stream_closed') {
                  // Stream ended without explicit done frame -> break to fallback poll
                  window.clearTimeout(timeoutId);
                  finish('__STREAM_CLOSED_NEEDS_POLL__');
                }
              });

              await invokeCommand('chat_start_turn_stream', {
                assistant_message_id: assistantId,
                after: cursor,
              });
            } catch (streamErr) {
              window.clearTimeout(timeoutId);
              fail(streamErr instanceof Error ? streamErr : new Error(String(streamErr)));
            }
          })();
        });

        if (streamedText !== '__STREAM_CLOSED_NEEDS_POLL__') {
          return streamedText;
        }
      } finally {
        if (abortWatcher !== null) window.clearInterval(abortWatcher);
        streamCleanup.unlisten?.();
        void invokeCommand('chat_stop_turn_stream', {
          assistant_message_id: assistantId,
        }).catch(() => {});
      }

      // Fallback poll only if SSE closed prematurely before done
      const fallbackDeadline = Date.now() + 30_000;
      while (Date.now() < fallbackDeadline && !hooks?.signal?.aborted) {
        const poll = await invokeCommand<{
          text?: string;
          content?: string;
          delta?: string;
          done?: boolean;
          error?: string | null;
          cursor?: string;
        }>('chat_poll_turn_live', {
          assistant_message_id: assistantId,
          after: cursor,
        });
        if (poll?.cursor) cursor = poll.cursor;
        const full = poll?.text || poll?.content;
        if (typeof full === 'string' && full.length > accumulated.length) {
          const delta = full.startsWith(accumulated) ? full.slice(accumulated.length) : full;
          accumulated = full;
          hooks?.onDelta?.(delta, accumulated);
        } else if (typeof poll?.delta === 'string' && poll.delta.length > 0) {
          accumulated += poll.delta;
          hooks?.onDelta?.(poll.delta, accumulated);
        }
        if (poll?.error) throw new Error(String(poll.error));
        if (poll?.done) return accumulated.trim();
        await new Promise((r) => setTimeout(r, 250));
      }
      return accumulated.trim();
    }

    // Browser / PWA path: primary SSE /stream (reads token + done.content), fallback /live + history recovery
    return streamBrowserLiveVoiceTurn(assistantId, api, hooks);
  }, [activeSessionId]);

  // Loading Splash
  if (authChecking || updateGate.phase !== 'open') {
    return (
      <I18nProvider language={settings.language}>
        <ImperalUIProvider theme={resolvedTheme} locale={resolvedLocale} appIconRenderer={(props) => <MarketplaceAppIcon {...props} />}>
          <GlobalLoadingBar active />
          {/* the same portal as the sign-in (owner 12-13): the living hive from the UI kit, the mark in its light */}
          <div data-testid="app-loading-splash" className="relative h-screen w-screen flex flex-col text-body overflow-hidden">
            <HiveAtmosphere density="rich" />
            <div data-macos-titlebar data-tauri-drag-region className="relative z-10 h-11 w-full shrink-0" />
            <div className="relative z-10 flex-1 flex flex-col items-center justify-center gap-5 pb-11 px-4 text-center">
              <PortalLoader />
              <div className="flex flex-col items-center gap-1.5">
                <div className="text-lg font-semibold tracking-tight text-white">
                  {platformCaps.isMobile ? 'Webbee Mobile' : 'Webbee Desktop'}
                </div>
                <div className="text-xs font-medium uppercase tracking-[0.28em] text-white/50">Imperal Cloud OS</div>
                {/* what Imperal is (owner 12-13): ICNLI-compliant, decentralized, post-quantum keys (Sovereign Wire and the
                    Vault CA), open protocol and open-source apps (the kernel is not open) */}
                <div className="mt-1 text-sm text-white/80">
                  {resolvedLocale === 'ru' ? 'Экосистема для ИИ, агентов и людей' : 'The ecosystem for AI, agents and people'}
                </div>
                <div className="mt-3 flex flex-wrap items-center justify-center gap-1.5 max-w-[520px]">
                  {(resolvedLocale === 'ru'
                    ? [['shield', 'ICNLI-compliant'], ['net', 'Полностью децентрализована'], ['lock', 'Постквантовая защита'], ['code', 'Часть open-source сообщества']]
                    : [['shield', 'ICNLI-compliant'], ['net', 'Fully decentralized'], ['lock', 'Post-quantum protection'], ['code', 'Part of the open-source community']]
                  ).map(([icon, label], i) => (
                    <span
                      key={label}
                      className="portal-chip inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.04] px-2.5 py-1 text-2xs text-white/75 backdrop-blur"
                      style={{ animationDelay: `${0.25 + i * 0.18}s` }}
                    >
                      {icon === 'shield' ? (
                        <ShieldCheck className="h-3 w-3 text-emerald-400" />
                      ) : icon === 'net' ? (
                        <Network className="h-3 w-3 text-sky-400" />
                      ) : icon === 'lock' ? (
                        <Lock className="h-3 w-3 text-amber-400" />
                      ) : (
                        <Code2 className="h-3 w-3 text-fuchsia-400" />
                      )}
                      <span>{label}</span>
                    </span>
                  ))}
                </div>
              </div>
              {updateGate.phase === 'downloading' || updateGate.phase === 'installing' ? (
                <div data-testid="launch-update" className="text-xs text-white/80 flex items-center gap-2.5">
                  <span>
                    {updateGate.phase === 'downloading'
                      ? resolvedLocale === 'ru'
                        ? `Обновляю Webbee Desktop до ${updateGate.version ?? ''} · ${updateGate.pct ?? 0}%`
                        : `Updating Webbee Desktop to ${updateGate.version ?? ''} · ${updateGate.pct ?? 0}%`
                      : resolvedLocale === 'ru'
                        ? `Устанавливаю ${updateGate.version ?? ''} - Webbee Desktop перезапустится сам`
                        : `Installing ${updateGate.version ?? ''} - Webbee Desktop restarts by itself`}
                  </span>
                  <PortalDots />
                </div>
              ) : keychainWaiting ? (
                <div data-testid="keychain-waiting" className="flex max-w-[440px] flex-col items-center gap-2">
                  <span className="text-xs leading-relaxed text-white/80">
                    {resolvedLocale === 'ru'
                      ? 'Система спрашивает разрешение открыть твой сохранённый вход (на Mac - окно «Связка ключей»). Нажми «Всегда разрешать» - Webbee Desktop откроется сам.'
                      : 'Your system is asking to open your saved sign-in (on a Mac: the Keychain window). Choose "Always Allow" - Webbee Desktop opens by itself.'}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setKeychainWaiting(false);
                      setAuthChecking(false);
                    }}
                    className="text-xs text-white/60 underline underline-offset-2 hover:text-white"
                  >
                    {resolvedLocale === 'ru' ? 'Войти заново вместо этого' : 'Sign in again instead'}
                  </button>
                </div>
              ) : (
                <div className="text-xs text-white/70 flex items-center gap-2.5">
                  <span>{resolvedLocale === 'ru' ? 'Подключаем твой аккаунт' : 'Connecting your account'}</span>
                  <PortalDots />
                </div>
              )}
            </div>
          </div>
        </ImperalUIProvider>
      </I18nProvider>
    );
  }

  // Secondary Desktop Tools Window Mode (?mode=tools)
  if (isToolsWindow) {
    return (
      <I18nProvider language={settings.language}>
        <ImperalUIProvider theme={resolvedTheme} locale={resolvedLocale} appIconRenderer={(props) => <MarketplaceAppIcon {...props} />}>
          <div className="h-screen w-screen flex flex-col bg-app text-body overflow-hidden">
            <header
              data-macos-titlebar
              className="h-12 px-4 border-b border-hair bg-panel flex items-center justify-between gap-3 shrink-0"
            >
              <div className="flex items-center gap-2">
                <Sparkles className="h-4 w-4 text-primary" />
                <span className="text-xs font-semibold">Webbee Desktop Tools</span>
              </div>
              <div className="flex items-center gap-1 rounded-lg bg-app p-1 border border-hair">
                {(
                  [
                    ['terminal', resolvedLocale === 'ru' ? 'Терминал' : 'Terminal', TerminalIcon],
                    ['byollm', 'BYOLLM', Cpu],
                    ['mcp', 'MCP', Database],
                    ['marketplace', 'Marketplace', ShoppingBag],
                    ['settings', resolvedLocale === 'ru' ? 'Настройки' : 'Settings', Settings],
                  ] as const
                ).map(([id, label, Icon]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setToolsTab(id)}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs transition-colors ${
                      toolsTab === id
                        ? 'bg-card text-body font-semibold'
                        : 'text-muted hover:text-body'
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5 text-primary" />
                    <span>{label}</span>
                  </button>
                ))}
              </div>
            </header>
            <div className="flex-1 overflow-auto p-4">
              {toolsTab === 'terminal' && (
                <TerminalTab
                  cwd={activeProject?.path}
                  fontSize={settings.terminal_font_size}
                  theme={resolvedTheme}
                />
              )}
              {toolsTab === 'byollm' && <ByollmTab byollm={byollm} setByollm={setByollm} />}
              {toolsTab === 'mcp' && <McpTab servers={mcpServers} setServers={setMcpServers} />}
              {toolsTab === 'marketplace' && (
                <MarketplaceTab apps={apps} setApps={setApps} userId={user?.user_id} />
              )}
              {toolsTab === 'settings' && (
                <SettingsTab
                  user={user}
                  settings={settings}
                  resolvedTheme={resolvedTheme}
                  byollm={byollm}
                  setByollm={setByollm}
                  onSaveSettings={handleSaveSettings}
                  onResetSettings={handleResetSettings}
                  onLogout={handleLogout}
                  onOpenCloudPanel={handleOpenCloudPanel}
                />
              )}
            </div>
          </div>
        </ImperalUIProvider>
      </I18nProvider>
    );
  }

  // Authentication Screen
  if (!user) {
    return (
      <I18nProvider language={settings.language}>
        <ImperalUIProvider theme={resolvedTheme} locale={resolvedLocale} appIconRenderer={(props) => <MarketplaceAppIcon {...props} />}>
          <GlobalLoadingBar />
          <LoginScreen
            notice={loginNotice}
            onSuccess={(account) => {
              setLoginNotice(null);
              setUser(account);
            }}
          />
        </ImperalUIProvider>
      </I18nProvider>
    );
  }

  const orchestraFooterNode = (
    <OrchestraRoomFooter
      variant="slot"
      compact
      sessionId={resolveDesktopOrchestraSessionId(
        activeSessionId,
        user.user_id || user.imperal_id || user.id
      )}
      language={settings.language}
      modelTier={settings.default_model_tier}
      agentMode={settings.default_agent_mode}
      projectName={activeProject?.name ?? null}
      disableAutoLoad={isPreviewAuthenticated}
      onOpenModels={() => setActiveNav('settings')}
    />
  );

  const showFirstRunWizard =
    !platformCaps.isMobile &&
    !isPreviewAuthenticated &&
    !isPreviewLogin &&
    settingsLoaded &&
    settings.onboarding_completed === false;

  return (
    <I18nProvider language={settings.language}>
      <ImperalUIProvider theme={resolvedTheme} locale={resolvedLocale} appIconRenderer={(props) => <MarketplaceAppIcon {...props} />}>
        <GlobalLoadingBar />
        <TierChangeNotice tier={tierNotice.tier} stamp={tierNotice.stamp} isRu={resolvedLocale === 'ru'} />
        {/* closing hides, quitting asks what runs first (owner 12-13) */}
        <QuitGuard isRu={resolvedLocale === 'ru'} />
        <DesktopShellProvider
          key={user.user_id || user.imperal_id || user.id || 'anon'}
          value={{
            user,
            wallet,
            refreshWallet,
            settings,
            resolvedTheme,
            activeNav,
            setActiveNav,
            activeExtAppId,
            openExtApp,
            startLauncherOpen,
            setStartLauncherOpen,
            toggleStartLauncher,
            openBilling,
            openWizard,
            openSettingsSection,
            settingsSection,
            hintVisible: !hints.isDismissed(activeNav),
            onToggleHint: () => hints.toggle(activeNav),
            onDismissHint: () => hints.dismiss(activeNav),
            mobileNavOpen,
            setMobileNavOpen,
            activeProject,
            setActiveProject,
            activeSessionId,
            setActiveSessionId,
            agentStatus,
            setAgentStatus,
            newChatSignal,
            triggerNewChat,
            onToggleTheme: handleToggleTheme,
            onToggleSidebar: handleToggleSidebar,
            onOpenCloudPanel: handleOpenCloudPanel,
            onSaveSettings: handleSaveSettings,
            onPatchSettings: handlePatchSettings,
            onResetSettings: handleResetSettings,
            onLogout: handleLogout,
            byollm,
            setByollm,
            cloudByollm,
            setCloudByollm,
            mcpServers,
            setMcpServers,
            apps,
            setApps,
            orchestraFooter: orchestraFooterNode,
          }}
        >
          {platformCaps.isMobile ? (
            <MobileUltraShell
              token={api.getToken()}
              gatewayUrl={settings.gateway_url}
              panelUrl={settings.panel_url}
              locale={resolvedLocale}
              resolvedTheme={resolvedTheme}
              onToggleTheme={handleToggleTheme}
              onOpenExternalUrl={(url) => {
                void openExternalUrl(url);
              }}
              onLogout={handleLogout}
              activeModelLabel={mobileActiveModelLabel}
              userLabel={user.email || user.nickname || undefined}
              activeThreadTitle={mobileThreadTitle || undefined}
              onOpenThreads={() => setMobileThreadsSignal((n) => n + 1)}
              onNewChat={() => setNewChatSignal((n) => n + 1)}
              onVoiceTurn={handleMobileVoiceTurn}
              voiceOpen={mobileVoiceOpen}
              onVoiceOpenChange={setMobileVoiceOpen}
              renderByollm={() => (
                <ByollmTab byollm={byollm} setByollm={setByollm} cloudOnly />
              )}
              renderApps={() =>
                (activeNav === 'ext_app' || activeNav === 'billing') &&
                (activeExtAppId || activeNav === 'billing') ? (
                  <ExtAppView
                    appId={activeExtAppId || 'billing'}
                    apps={apps}
                    userId={user.user_id || user.imperal_id}
                    onBack={() => setActiveNav('apps')}
                    onSelectApp={(nextId) => openExtApp(nextId)}
                    onOpenCloudPanel={handleOpenCloudPanel}
                  />
                ) : (
                  <AppsView
                    apps={apps}
                    setApps={setApps}
                    mcpServers={mcpServers}
                    setMcpServers={setMcpServers}
                    userId={user.user_id || user.imperal_id}
                    onOpenCloudPanel={handleOpenCloudPanel}
                  />
                )
              }
              renderSettings={() => (
                <SettingsTab
                  user={user}
                  settings={settings}
                  resolvedTheme={resolvedTheme}
                  byollm={byollm}
                  setByollm={setByollm}
                  initialSection={settingsSection === 'machine' ? 'account' : settingsSection}
                  mobileCompact
                  onSaveSettings={handleSaveSettings}
                  onResetSettings={handleResetSettings}
                  onLogout={handleLogout}
                  onOpenCloudPanel={handleOpenCloudPanel}
                />
              )}
            >
              <ConversationsView
                userBalance={user.balance_tokens ?? user.balance}
                settings={settings}
                resolvedTheme={resolvedTheme}
                onUpdateSettings={handlePatchSettings}
                onStatusChange={setAgentStatus}
                onActiveSessionChange={setActiveSessionId}
                newChatSignal={newChatSignal}
                enableLocalCoding={false}
                onOpenLiveVoice={() => setMobileVoiceOpen(true)}
                hideMobileSubBar
                openThreadsSignal={mobileThreadsSignal}
                onActiveTitleChange={setMobileThreadTitle}
              />
            </MobileUltraShell>
          ) : (
            <DesktopWorkspaceFrame
              activeNav={activeNav}
              setActiveNav={setActiveNav}
              enabledModules={enabledModules}
              onToggleTheme={handleToggleTheme}
              triggerNewChat={triggerNewChat}
              openBilling={openBilling}
              openWizard={openWizard}
            />
          )}
          {(showFirstRunWizard || wizardOpen) && (
            <OnboardingWizard
              settings={settings}
              isFirstRun={showFirstRunWizard}
              onComplete={handleCompleteOnboarding}
              onClose={showFirstRunWizard ? undefined : () => setWizardOpen(false)}
            />
          )}
        </DesktopShellProvider>
      </ImperalUIProvider>
    </I18nProvider>
  );
}

export default App;
