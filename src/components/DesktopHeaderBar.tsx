import React, { useEffect, useRef, useState } from 'react';
import {
  ChevronDown,
  Coins,
  Cpu,
  CreditCard,
  ExternalLink,
  FolderOpen,
  GitBranch,
  HelpCircle,
  Laptop,
  LogOut,
  Menu,
  Moon,
  Plus,
  RefreshCw,
  Settings,
  Shield,
  ShieldCheck,
  SlidersHorizontal,
  Sun,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { api, ApiRequestError } from '../lib/api';
import { invokeCommand, isTauriEnvironment, openExternalUrl } from '../lib/bridge';
import { isPreviewRuntime, useI18n } from '../lib/ui-helpers';
import { useAppUpdater } from '../lib/updater';
import { getProviderMeta, normalizeCloudByollmConfig } from '../features/byollm/byollmMeta';
import {
  useVerificationCenter,
  VerificationCenterView,
} from '../features/verification';
import { WebbeeLogo } from './BrandIcons';
import { DESKTOP_NAV_ITEMS, useDesktopShell } from './DesktopShellContext';

type OpenMenuKind = 'app' | 'byollm' | 'security' | 'tray' | null;

export const DesktopHeaderBar: React.FC = () => {
  const { t, locale } = useI18n();
  const isRu = locale === 'ru';
  const {
    user,
    resolvedTheme,
    activeNav,
    setActiveNav,
    activeProject,
    agentStatus,
    settings,
    setMobileNavOpen,
    triggerNewChat,
    openBilling,
    openWizard,
    openSettingsSection,
    hintVisible,
    onToggleHint,
    onToggleTheme,
    onOpenCloudPanel,
    onLogout,
    byollm,
    cloudByollm,
    setCloudByollm,
  } = useDesktopShell();

  const [openMenu, setOpenMenu] = useState<OpenMenuKind>(null);
  const [byollmBusy, setByollmBusy] = useState(false);
  const [byollmError, setByollmError] = useState<string | null>(null);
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

  const probePlatformConnection = React.useCallback(async () => {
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

  // Derive active AI / BYOLLM summary from Cloud BYOLLM config (local endpoints are probe-only until local turn loop exists)
  const connectedCloudProviders = Object.entries(cloudByollm?.providers || {}).filter(
    ([id, p]) => Boolean(p?.has_key || (id === 'openai_compatible' && p?.base_url))
  );
  const isCloudByollmActive = Boolean(cloudByollm?.enabled && connectedCloudProviders.length > 0);
  const hasLocalConfigured = Boolean(byollm.enabled && byollm.is_local);
  const isByollmActive = isCloudByollmActive;

  const activeProviderId = isCloudByollmActive
    ? cloudByollm?.models?.main_model?.provider || connectedCloudProviders[0]?.[0] || ''
    : '';
  const activeProviderLabel = isCloudByollmActive
    ? (activeProviderId ? getProviderMeta(activeProviderId)?.label || activeProviderId : 'BYOLLM')
    : t('header.byollm_managed');

  const activeModelShort = isCloudByollmActive
    ? (cloudByollm?.models?.main_model?.model || '').split('/').pop() || ''
    : '';

  const fallbackMode = cloudByollm?.fallback_mode || 'platform';

  const handleQuickToggleByollm = async (nextEnabled: boolean) => {
    if (byollmBusy) return;
    setByollmError(null);
    if (nextEnabled && connectedCloudProviders.length === 0) {
      setOpenMenu(null);
      if (openSettingsSection) openSettingsSection('ai');
      else setActiveNav('settings');
      return;
    }
    if (
      nextEnabled &&
      (!cloudByollm?.models?.main_model?.provider || !cloudByollm?.models?.main_model?.model)
    ) {
      setOpenMenu(null);
      if (openSettingsSection) openSettingsSection('ai');
      else setActiveNav('settings');
      return;
    }
    if (isPreviewRuntime()) {
      setCloudByollm?.(
        normalizeCloudByollmConfig({
          ...(cloudByollm || {}),
          enabled: nextEnabled,
        })
      );
      return;
    }
    setByollmBusy(true);
    try {
      const updated = await api.updateMyLlmConfig({ enabled: nextEnabled });
      setCloudByollm?.(normalizeCloudByollmConfig(updated));
      if (isTauriEnvironment()) {
        void invokeCommand('tray_refresh_byollm').catch(() => {});
      }
    } catch (e: unknown) {
      setByollmError(
        e instanceof ApiRequestError
          ? e.detail
          : isRu
            ? 'Не удалось переключить BYOLLM'
            : 'Could not toggle BYOLLM'
      );
    } finally {
      setByollmBusy(false);
    }
  };

  const handleQuickToggleFailover = async () => {
    if (byollmBusy) return;
    setByollmError(null);
    const nextFallback = fallbackMode === 'platform' ? 'error' : 'platform';
    if (isPreviewRuntime()) {
      setCloudByollm?.(
        normalizeCloudByollmConfig({
          ...(cloudByollm || {}),
          fallback_mode: nextFallback,
        })
      );
      return;
    }
    setByollmBusy(true);
    try {
      const updated = await api.updateMyLlmConfig({ fallback_mode: nextFallback });
      setCloudByollm?.(normalizeCloudByollmConfig(updated));
      if (isTauriEnvironment()) {
        void invokeCommand('tray_refresh_byollm').catch(() => {});
      }
    } catch (e: unknown) {
      setByollmError(
        e instanceof ApiRequestError
          ? e.detail
          : isRu
            ? 'Не удалось обновить политику failover'
            : 'Could not update failover policy'
      );
    } finally {
      setByollmBusy(false);
    }
  };

  const goToSettingsTab = (
    tab: 'account' | 'ai' | 'devices' | 'appearance' | 'voice' | 'machine' | 'connection'
  ) => {
    setOpenMenu(null);
    if (openSettingsSection) openSettingsSection(tab);
    else setActiveNav('settings');
  };

  const statusDotClass =
    platformConn.state === 'offline'
      ? 'status-dot-fail'
      : platformConn.state === 'degraded' || platformConn.state === 'connecting'
        ? 'status-dot-wait'
        : agentStatus.waiting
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
          : agentStatus.waiting
            ? t('app.status_waiting')
            : agentStatus.running
              ? t('app.status_working')
              : isRu
                ? 'Подключено'
                : 'Connected';

  const statusTitle =
    platformConn.state === 'connected'
      ? `${isRu ? 'Платформа Imperal Cloud подключена' : 'Imperal Cloud connected'}${
          platformConn.latencyMs != null ? ` · ${platformConn.latencyMs} ms` : ''
        } (${settings.gateway_url})${
          isRu ? ' — нажмите для проверки' : ' — click to re-check'
        }`
      : `${statusLabel}${platformConn.detail ? `: ${platformConn.detail}` : ''} (${settings.gateway_url})${
          isRu ? ' — нажмите для проверки' : ' — click to retry'
        }`;

  return (
    <div
      ref={rootRef}
      data-macos-titlebar
      data-tauri-drag-region
      className="flex items-center justify-between gap-1 sm:gap-2 w-full max-w-full min-w-0 h-8"
    >
      {/* Left cluster: Mobile menu + Logical App Menu + Current Section + Hint toggle */}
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

        {/* Active Section Breadcrumb + Project Context */}
        <span className="hidden lg:inline-block text-subtle text-xs select-none">/</span>
        <span className="hidden lg:inline-block text-xs font-medium text-muted truncate max-w-[140px]">
          {t(`nav.${activeNav}`)}
        </span>

        {activeProject && (
          <div className="hidden xl:flex items-center gap-1.5 pl-2 ml-0.5 border-l border-hair text-[11px] min-w-0">
            <FolderOpen className="h-3 w-3 text-primary shrink-0" />
            <span className="font-medium text-body truncate max-w-[120px]">{activeProject.name}</span>
            {activeProject.git_branch && (
              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-app border border-hair text-[10px] font-mono text-muted">
                <GitBranch className="h-2.5 w-2.5 text-primary" />
                <span>{activeProject.git_branch}</span>
              </span>
            )}
          </div>
        )}

        {onToggleHint && (
          <button
            type="button"
            onClick={onToggleHint}
            data-testid="header-hint-toggle"
            className={`hidden sm:inline-flex h-7 w-7 items-center justify-center rounded-lg border transition-colors ${
              hintVisible
                ? 'bg-[var(--imp-color-primary)]/14 border-[var(--imp-color-primary)]/35 text-primary'
                : 'bg-transparent border-transparent text-muted hover:text-body hover:bg-card'
            }`}
            title={t('header.toggle_hint')}
            aria-label={t('header.toggle_hint')}
          >
            <HelpCircle className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      {/* Generous middle drag spacer so the user can always grab and drag the window cleanly */}
      <div
        data-tauri-drag-region
        className="flex-1 min-w-0 sm:min-w-[24px] h-full cursor-grab active:cursor-grabbing"
        aria-hidden="true"
      />

      {/* Right cluster: Restart to update (when staged) + BYOLLM Engine Pill + System Tray (Imperal Panel style) */}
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

        {/* Original BYOLLM Quick Control Pill */}
        <div className={isUpdateReady ? 'relative hidden sm:block' : 'relative'}>
          <button
            type="button"
            data-testid="header-byollm-btn"
            onClick={() => setOpenMenu((m) => (m === 'byollm' ? null : 'byollm'))}
            aria-expanded={openMenu === 'byollm'}
            title={t('header.byollm_title')}
            className={`h-7 px-1.5 sm:px-2.5 rounded-lg border inline-flex items-center gap-1 sm:gap-1.5 text-[11px] font-medium transition-colors whitespace-nowrap ${
              isByollmActive
                ? 'bg-[var(--imp-color-primary)]/14 border-[var(--imp-color-primary)]/40 text-body hover:border-[var(--imp-color-primary)]'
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
            <Cpu
              className={`${
                isUpdateReady ? 'inline-block' : 'hidden sm:inline-block'
              } h-3 w-3 text-primary shrink-0`}
            />
            <span
              className={`${
                isUpdateReady ? 'hidden lg:inline' : 'inline'
              } max-w-[78px] sm:max-w-[115px] truncate`}
            >
              {isByollmActive
                ? `${activeProviderLabel}${activeModelShort ? ` · ${activeModelShort}` : ''}`
                : t('header.byollm_managed')}
            </span>
            <ChevronDown
              className={`${isUpdateReady ? 'hidden sm:inline-block' : 'inline-block'} h-3 w-3 text-muted shrink-0`}
            />
          </button>

          {openMenu === 'byollm' && (
            <div
              role="menu"
              data-testid="header-byollm-popover"
              className="absolute right-0 top-full mt-1.5 w-72 rounded-xl border border-hair bg-panel shadow-2xl p-3 z-50 flex flex-col gap-2.5 text-xs"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-body flex items-center gap-1.5">
                  <Cpu className="h-3.5 w-3.5 text-primary" />
                  <span>{t('header.byollm_title')}</span>
                </span>
                {byollmBusy && <RefreshCw className="h-3 w-3 animate-spin text-primary" />}
              </div>

              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  disabled={byollmBusy}
                  onClick={() => void handleQuickToggleByollm(false)}
                  className={`px-2.5 py-2 rounded-lg border text-left transition-colors ${
                    !isByollmActive
                      ? 'border-[var(--imp-color-primary)] bg-[var(--imp-color-primary)]/12 text-body font-semibold'
                      : 'border-hair bg-app text-muted hover:text-body'
                  }`}
                >
                  <div className="text-[11px]">{t('header.byollm_managed')}</div>
                  <div className="text-[10px] text-muted mt-0.5">
                    {isRu ? 'Облако Imperal' : 'Managed routing'}
                  </div>
                </button>
                <button
                  type="button"
                  disabled={byollmBusy}
                  onClick={() => void handleQuickToggleByollm(true)}
                  className={`px-2.5 py-2 rounded-lg border text-left transition-colors ${
                    isByollmActive
                      ? 'border-[var(--imp-color-primary)] bg-[var(--imp-color-primary)]/12 text-body font-semibold'
                      : 'border-hair bg-app text-muted hover:text-body'
                  }`}
                >
                  <div className="text-[11px]">{t('header.byollm_active')}</div>
                  <div className="text-[10px] text-muted mt-0.5 truncate">
                    {connectedCloudProviders.length > 0
                      ? `${connectedCloudProviders.length} ${isRu ? 'подкл.' : 'connected'}`
                      : isRu
                        ? 'Подключить ключ'
                        : 'Connect key'}
                  </div>
                </button>
              </div>

              <div className="rounded-lg border border-hair bg-app px-2.5 py-2 flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-[10px] uppercase tracking-wider text-subtle font-semibold flex items-center gap-1">
                    <Shield className="h-2.5 w-2.5 text-primary" />
                    <span>{t('header.byollm_failover')}</span>
                  </div>
                  <div className="text-[11px] text-body truncate mt-0.5">
                    {fallbackMode === 'platform'
                      ? t('header.byollm_failover_platform')
                      : t('header.byollm_failover_error')}
                  </div>
                </div>
                <button
                  type="button"
                  disabled={byollmBusy}
                  onClick={() => void handleQuickToggleFailover()}
                  className="px-2 py-1 rounded-md border border-hair bg-panel text-[10px] font-medium text-primary hover:border-[var(--imp-color-primary)] transition-colors shrink-0"
                >
                  {isRu ? 'Сменить' : 'Switch'}
                </button>
              </div>

              {connectedCloudProviders.length === 0 ? (
                <div className="text-[11px] text-muted px-0.5">{t('header.byollm_no_providers')}</div>
              ) : (
                <div className="flex flex-wrap gap-1">
                  {connectedCloudProviders.map(([id, info]) => {
                    const label = getProviderMeta(id)?.label || id;
                    return (
                      <span
                        key={id}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-app border border-hair text-[10px] text-body"
                      >
                        <span className="h-1.5 w-1.5 rounded-full bg-[var(--imp-color-success)]" />
                        <span>{label}</span>
                        {info?.key_hint && (
                          <span className="text-subtle font-mono">· {info.key_hint.slice(-4)}</span>
                        )}
                      </span>
                    );
                  })}
                </div>
              )}

              {hasLocalConfigured && (
                <div className="rounded-lg border border-hair bg-app/70 px-2.5 py-1.5 text-[10px] text-muted flex items-center justify-between gap-2">
                  <span>
                    {isRu ? 'Local · только проверка соединения' : 'Local · connection test only'}
                  </span>
                  <span className="font-mono text-subtle truncate max-w-[110px]">
                    {byollm.provider}
                  </span>
                </div>
              )}

              {byollmError && (
                <div className="rounded-lg border border-[var(--imp-color-danger)]/40 bg-[var(--imp-color-danger)]/10 px-2.5 py-1.5 text-[11px] text-[var(--imp-color-danger)]">
                  {byollmError}
                </div>
              )}

              <button
                type="button"
                onClick={() => goToSettingsTab('ai')}
                className="w-full py-1.5 px-2.5 rounded-lg bg-primary text-[var(--imp-color-text-on-primary)] text-[11px] font-semibold hover:opacity-90 transition-opacity text-center"
              >
                {t('header.byollm_manage')}
              </button>
            </div>
          )}
        </div>

        {/* System Tray Cluster (Panel-style right tray) */}
        <div
          data-testid="desktop-system-tray"
          className="inline-flex items-center gap-1 rounded-xl border border-hair bg-app/90 px-1.5 py-0.5"
        >
          {/* Live Platform Connection Status Indicator */}
          <button
            type="button"
            data-testid="desktop-platform-status-btn"
            data-connection-state={platformConn.state}
            onClick={() => void probePlatformConnection()}
            className={`hidden sm:inline-flex items-center gap-1.5 px-1.5 py-1 rounded-lg hover:bg-card text-[11px] transition-colors whitespace-nowrap ${
              platformConn.state === 'offline'
                ? 'text-[var(--imp-color-danger)]'
                : platformConn.state === 'degraded'
                  ? 'text-[var(--imp-color-warning)]'
                  : 'text-muted hover:text-body'
            }`}
            title={statusTitle}
            aria-label={statusTitle}
          >
            <span className={`status-dot ${statusDotClass}`} />
            {platformConn.state === 'offline' ? (
              <WifiOff className="h-3 w-3 shrink-0" />
            ) : (
              <Wifi className="hidden lg:inline-block h-3 w-3 shrink-0 opacity-75" />
            )}
            <span className={isUpdateReady ? 'hidden lg:inline' : 'hidden md:inline'}>
              {statusLabel}
            </span>
            {platformConn.state === 'connected' && platformConn.latencyMs != null && (
              <span className="hidden xl:inline text-[10px] font-mono text-subtle">
                {platformConn.latencyMs}ms
              </span>
            )}
          </button>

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

          {/* Security & Activity Verification Popover Trigger */}
          <div className="relative">
            <button
              type="button"
              data-testid="desktop-security-btn"
              onClick={() => setOpenMenu((m) => (m === 'security' ? null : 'security'))}
              aria-expanded={openMenu === 'security'}
              aria-label={isRu ? 'Безопасность и подтверждения' : 'Security & Verification'}
              title={
                verification.attentionCount > 0
                  ? isRu
                    ? `Безопасность (${verification.attentionCount} ждут подтверждения)`
                    : `Security (${verification.attentionCount} pending)`
                  : isRu
                    ? 'Безопасность, устройства и сессии'
                    : 'Security, devices & sessions'
              }
              className={`h-6 inline-flex items-center justify-center gap-1 rounded-lg transition-colors ${
                verification.attentionCount > 0 ? 'px-1.5' : 'w-6'
              } ${
                openMenu === 'security'
                  ? 'bg-[var(--imp-color-primary)]/16 text-primary'
                  : verification.attentionCount > 0
                    ? 'text-[var(--imp-color-warning)] hover:bg-card'
                    : 'text-muted hover:text-body hover:bg-card'
              }`}
            >
              <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
              {verification.attentionCount > 0 && (
                <span
                  className={`min-w-[15px] h-[15px] px-1 rounded-full text-[10px] font-bold inline-flex items-center justify-center leading-none ${
                    resolvedTheme === 'dark'
                      ? 'bg-amber-400 text-[#09090b]'
                      : 'bg-amber-700 text-white'
                  }`}
                >
                  {verification.attentionCount > 9 ? '9+' : verification.attentionCount}
                </span>
              )}
            </button>

            {openMenu === 'security' && (
              <div
                role="dialog"
                data-testid="desktop-security-popover"
                className="fixed sm:absolute right-2 sm:right-0 top-11 sm:top-full sm:mt-2 w-[min(420px,calc(100vw-16px))] max-h-[min(76vh,620px)] overflow-y-auto rounded-2xl border border-hair bg-panel shadow-2xl p-3 z-50"
              >
                <VerificationCenterView
                  token={api.getToken()}
                  gatewayUrl={settings.gateway_url}
                  panelUrl={settings.panel_url}
                  language={settings.language}
                  previewMode={isPreviewRuntime()}
                  compact
                  hideHeader
                  controller={verification}
                  onOpenExternalUrl={(url) => void openExternalUrl(url)}
                />
              </div>
            )}
          </div>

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
