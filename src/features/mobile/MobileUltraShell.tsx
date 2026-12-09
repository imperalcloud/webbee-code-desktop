import React, { useMemo, useState } from 'react';
import {
  Activity,
  AudioLines,
  ChevronDown,
  ChevronRight,
  Cpu,
  Grid2x2,
  LogOut,
  Menu,
  Moon,
  RefreshCw,
  Settings,
  ShieldCheck,
  Sun,
} from 'lucide-react';
import type { ResolvedLocale } from '../../lib/ui-helpers';
import { VerificationCenterView } from '../verification/VerificationCenterView';
import { useVerificationCenter } from '../verification/useVerificationCenter';
import { MobileSheet } from './MobileSheet';
import { MobileVoiceOverlay } from './MobileVoiceOverlay';
import { mobileAudioPlayer } from './mobileVoice';
import './mobile.css';

export type MobileSheetKind =
  | null
  | 'security'
  | 'activity'
  | 'menu'
  | 'byollm'
  | 'apps'
  | 'settings';

export interface MobileUltraShellProps {
  /** Bearer JWT for auth.imperal.io (used for single shared Verification Center controller). */
  token: string | null;
  gatewayUrl?: string;
  panelUrl?: string;
  locale?: ResolvedLocale;
  resolvedTheme: 'dark' | 'light';
  onToggleTheme: () => void;
  onOpenExternalUrl?: (url: string) => void | Promise<void>;
  onLogout?: () => void;
  /** Short badge label for the active model/BYOLLM mode (e.g. "Imperal" or "OpenRouter"). */
  activeModelLabel?: string;
  /** User display email or name shown subtly in the menu sheet. */
  userLabel?: string;
  /** Voice turn callback for MobileVoiceOverlay (returns assistant reply text). */
  onVoiceTurn?: (transcript: string) => Promise<string>;
  /** Optional preferred TTS voice id. */
  voiceName?: string;
  /** Primary full-screen canvas — Conversations (1-to-1 with Panel). */
  children: React.ReactNode;
  /** Renderers for compact on-demand sheets (no heavy desktop chrome). */
  renderByollm?: () => React.ReactNode;
  renderApps?: () => React.ReactNode;
  renderSettings?: () => React.ReactNode;
}

const COPY = {
  en: {
    security: 'Security Center',
    securitySub: 'Approvals, device codes & active sessions',
    activity: 'Activity Center',
    activitySub: 'Live agents & orchestra rooms',
    voice: 'Live Voice',
    menu: 'Webbee Mobile',
    menuSub: 'Account, model & preferences',
    byollm: 'Models & BYOLLM',
    byollmSub: 'Switch between Imperal LLM and your own provider',
    apps: 'Apps & Extensions',
    appsSub: 'Connected tools and workspace extensions',
    settings: 'Settings',
    settingsSub: 'Language, voice & account',
    themeLight: 'Light appearance',
    themeDark: 'Dark appearance',
    signOut: 'Sign out',
    refresh: 'Refresh',
    back: 'Menu',
  },
  ru: {
    security: 'Центр безопасности',
    securitySub: 'Подтверждения, коды устройств и сессии',
    activity: 'Активность',
    activitySub: 'Живые агенты и комнаты оркестра',
    voice: 'Голосовой режим',
    menu: 'Webbee Mobile',
    menuSub: 'Модель, расширения и настройки',
    byollm: 'Модели и BYOLLM',
    byollmSub: 'Imperal LLM или свой провайдер на весь аккаунт',
    apps: 'Приложения',
    appsSub: 'Установленные расширения и инструменты',
    settings: 'Настройки',
    settingsSub: 'Язык, голос и профиль',
    themeLight: 'Светлая тема',
    themeDark: 'Тёмная тема',
    signOut: 'Выйти',
    refresh: 'Обновить',
    back: 'Меню',
  },
} as const;

/**
 * Ultra-minimalist mobile shell for Webbee iOS & Android.
 *
 * Design principles:
 * - Conversations (1-to-1 with Imperal Panel) owns the entire screen — zero bottom tab clutter.
 * - Top slim bar gives 1-tap access to:
 *   1. Live Voice (hold-free live conversation + push-to-talk)
 *   2. Security Center sheet (approvals, device verification, active sessions)
 *   3. Activity Center sheet (live agents & rooms)
 *   4. Compact Menu sheet (account-wide BYOLLM, Apps, Settings, Theme)
 * - Single shared `useVerificationCenter` controller prevents duplicate gateway polling.
 */
export const MobileUltraShell: React.FC<MobileUltraShellProps> = ({
  token,
  gatewayUrl,
  panelUrl,
  locale = 'en',
  resolvedTheme,
  onToggleTheme,
  onOpenExternalUrl,
  onLogout,
  activeModelLabel,
  userLabel,
  onVoiceTurn,
  voiceName,
  children,
  renderByollm,
  renderApps,
  renderSettings,
}) => {
  const c = COPY[locale] ?? COPY.en;
  const [activeSheet, setActiveSheet] = useState<MobileSheetKind>(null);
  const [voiceOpen, setVoiceOpen] = useState(false);

  const vc = useVerificationCenter({
    token,
    gatewayUrl,
    enabled: Boolean(token),
    pollIntervalMs: 15_000,
  });

  const securityBadge = vc.pendingConfirmations.length;
  const activityBadge = useMemo(
    () => vc.agents.filter((a) => a.state === 'wait' || a.state === 'work').length,
    [vc.agents]
  );

  return (
    <div className="imp-mobile-shell" data-testid="mobile-ultra-shell">
      {/* Ultra-clean slim top header */}
      <header className="imp-mobile-header">
        <div className="imp-mobile-header-inner">
          {activeModelLabel && renderByollm ? (
            <button
              type="button"
              onClick={() => setActiveSheet('byollm')}
              data-testid="mobile-model-pill"
              title={c.byollm}
              className="flex min-h-[44px] min-w-0 items-center gap-2.5 rounded-xl px-1.5 py-1 text-left transition-colors active:opacity-80"
            >
              <img
                src="/icons/webbee.png"
                alt="Webbee"
                className="h-8 w-8 shrink-0 rounded-full border border-[var(--imp-color-border-subtle)] object-cover"
              />
              <span className="flex min-w-0 flex-col leading-tight">
                <span className="truncate max-w-[132px] whitespace-nowrap text-[15px] font-semibold tracking-tight text-[var(--imp-color-text)]">
                  Webbee Mobile
                </span>
                <span className="inline-flex min-w-0 items-center gap-1 text-[11px] font-medium text-[var(--imp-color-text-muted)]">
                  <Cpu className="h-2.5 w-2.5 shrink-0 text-[var(--imp-color-primary)]" />
                  <span className="truncate max-w-[116px]">{activeModelLabel}</span>
                  <ChevronDown className="h-2.5 w-2.5 shrink-0 opacity-70" />
                </span>
              </span>
            </button>
          ) : (
            <div className="flex min-h-[44px] min-w-0 items-center gap-2.5 px-1">
              <img
                src="/icons/webbee.png"
                alt="Webbee"
                className="h-8 w-8 shrink-0 rounded-full border border-[var(--imp-color-border-subtle)] object-cover"
              />
              <span className="truncate max-w-[150px] whitespace-nowrap text-[15px] font-semibold tracking-tight text-[var(--imp-color-text)]">
                Webbee Mobile
              </span>
            </div>
          )}

          <div className="flex shrink-0 items-center gap-1">
            {onVoiceTurn && (
              <button
                type="button"
                onClick={() => {
                  mobileAudioPlayer.unlock();
                  setVoiceOpen(true);
                }}
                aria-label={c.voice}
                title={c.voice}
                data-testid="mobile-header-voice-btn"
                className="imp-mobile-icon-btn imp-mobile-icon-btn--accent"
              >
                <AudioLines className="h-[18px] w-[18px]" />
              </button>
            )}

            <button
              type="button"
              onClick={() => setActiveSheet('security')}
              aria-label={c.security}
              title={c.security}
              data-testid="mobile-header-security-btn"
              className="imp-mobile-icon-btn relative"
            >
              <ShieldCheck className="h-[18px] w-[18px]" />
              {securityBadge > 0 && (
                <span
                  data-testid="mobile-security-badge"
                  className="imp-mobile-header-badge imp-mobile-header-badge--danger"
                >
                  {securityBadge > 99 ? '99+' : securityBadge}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => setActiveSheet('activity')}
              aria-label={c.activity}
              title={c.activity}
              data-testid="mobile-header-activity-btn"
              className="imp-mobile-icon-btn relative"
            >
              <Activity className="h-[18px] w-[18px]" />
              {activityBadge > 0 && (
                <span
                  data-testid="mobile-activity-badge"
                  className="imp-mobile-header-badge imp-mobile-header-badge--primary"
                >
                  {activityBadge > 99 ? '99+' : activityBadge}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => setActiveSheet('menu')}
              aria-label={c.menu}
              title={c.menu}
              data-testid="mobile-header-menu-btn"
              className="imp-mobile-icon-btn"
            >
              <Menu className="h-[18px] w-[18px]" />
            </button>
          </div>
        </div>
      </header>

      {/* Primary full-bleed Conversations canvas (1-to-1 with Imperal Panel) */}
      <main className="imp-mobile-main imp-mobile-main--chat">{children}</main>

      {/* Security Center Sheet */}
      <MobileSheet
        open={activeSheet === 'security'}
        title={c.security}
        subtitle={c.securitySub}
        onClose={() => setActiveSheet(null)}
        testId="mobile-sheet-security"
        headerAction={
          <button
            type="button"
            onClick={() => void vc.refresh()}
            disabled={vc.refreshing}
            aria-label={c.refresh}
            className="imp-mobile-icon-btn"
          >
            <RefreshCw className={`h-4 w-4 ${vc.refreshing ? 'animate-spin' : ''}`} />
          </button>
        }
      >
        <VerificationCenterView
          token={token}
          gatewayUrl={gatewayUrl}
          panelUrl={panelUrl}
          language={locale}
          compact
          hideHeader
          controller={vc}
          sections={['approvals', 'device', 'sessions']}
          initialSection="all"
          onOpenExternalUrl={onOpenExternalUrl}
        />
      </MobileSheet>

      {/* Activity Center Sheet */}
      <MobileSheet
        open={activeSheet === 'activity'}
        title={c.activity}
        subtitle={c.activitySub}
        onClose={() => setActiveSheet(null)}
        testId="mobile-sheet-activity"
        headerAction={
          <button
            type="button"
            onClick={() => void vc.refresh()}
            disabled={vc.refreshing}
            aria-label={c.refresh}
            className="imp-mobile-icon-btn"
          >
            <RefreshCw className={`h-4 w-4 ${vc.refreshing ? 'animate-spin' : ''}`} />
          </button>
        }
      >
        <VerificationCenterView
          token={token}
          gatewayUrl={gatewayUrl}
          panelUrl={panelUrl}
          language={locale}
          compact
          hideHeader
          controller={vc}
          sections={['agents']}
          initialSection="agents"
          onOpenExternalUrl={onOpenExternalUrl}
        />
      </MobileSheet>

      {/* Compact Menu Sheet */}
      <MobileSheet
        open={activeSheet === 'menu'}
        title={c.menu}
        subtitle={userLabel || c.menuSub}
        height="auto"
        onClose={() => setActiveSheet(null)}
        testId="mobile-sheet-menu"
      >
        <div className="space-y-1.5 p-3">
          {renderByollm && (
            <button
              type="button"
              onClick={() => setActiveSheet('byollm')}
              data-testid="mobile-menu-byollm"
              className="imp-mobile-menu-row"
            >
              <span className="imp-mobile-menu-icon">
                <Cpu className="h-4 w-4 text-[var(--imp-color-primary)]" />
              </span>
              <span className="min-w-0 flex-1 text-left">
                <span className="block text-[13px] font-medium text-[var(--imp-color-text)]">
                  {c.byollm}
                </span>
                <span className="block truncate text-[11px] text-[var(--imp-color-text-muted)]">
                  {activeModelLabel ? `${activeModelLabel} · ${c.byollmSub}` : c.byollmSub}
                </span>
              </span>
              <ChevronRight className="h-4 w-4 shrink-0 text-[var(--imp-color-text-muted)]" />
            </button>
          )}

          {renderApps && (
            <button
              type="button"
              onClick={() => setActiveSheet('apps')}
              data-testid="mobile-menu-apps"
              className="imp-mobile-menu-row"
            >
              <span className="imp-mobile-menu-icon">
                <Grid2x2 className="h-4 w-4 text-[var(--imp-color-text)]" />
              </span>
              <span className="min-w-0 flex-1 text-left">
                <span className="block text-[13px] font-medium text-[var(--imp-color-text)]">
                  {c.apps}
                </span>
                <span className="block truncate text-[11px] text-[var(--imp-color-text-muted)]">
                  {c.appsSub}
                </span>
              </span>
              <ChevronRight className="h-4 w-4 shrink-0 text-[var(--imp-color-text-muted)]" />
            </button>
          )}

          {renderSettings && (
            <button
              type="button"
              onClick={() => setActiveSheet('settings')}
              data-testid="mobile-menu-settings"
              className="imp-mobile-menu-row"
            >
              <span className="imp-mobile-menu-icon">
                <Settings className="h-4 w-4 text-[var(--imp-color-text)]" />
              </span>
              <span className="min-w-0 flex-1 text-left">
                <span className="block text-[13px] font-medium text-[var(--imp-color-text)]">
                  {c.settings}
                </span>
                <span className="block truncate text-[11px] text-[var(--imp-color-text-muted)]">
                  {c.settingsSub}
                </span>
              </span>
              <ChevronRight className="h-4 w-4 shrink-0 text-[var(--imp-color-text-muted)]" />
            </button>
          )}

          <div className="my-2 border-t border-[var(--imp-color-border-subtle)]" />

          <button
            type="button"
            onClick={onToggleTheme}
            data-testid="mobile-menu-theme"
            className="imp-mobile-menu-row"
          >
            <span className="imp-mobile-menu-icon">
              {resolvedTheme === 'dark' ? (
                <Sun className="h-4 w-4 text-[var(--imp-color-primary)]" />
              ) : (
                <Moon className="h-4 w-4 text-[var(--imp-color-primary)]" />
              )}
            </span>
            <span className="min-w-0 flex-1 text-left text-[13px] font-medium text-[var(--imp-color-text)]">
              {resolvedTheme === 'dark' ? c.themeLight : c.themeDark}
            </span>
          </button>

          {onLogout && (
            <button
              type="button"
              onClick={() => {
                setActiveSheet(null);
                onLogout();
              }}
              data-testid="mobile-menu-logout"
              className="imp-mobile-menu-row text-[var(--imp-color-danger)]"
            >
              <span className="imp-mobile-menu-icon">
                <LogOut className="h-4 w-4 text-[var(--imp-color-danger)]" />
              </span>
              <span className="min-w-0 flex-1 text-left text-[13px] font-medium">
                {c.signOut}
              </span>
            </button>
          )}
        </div>
      </MobileSheet>

      {/* Account-wide BYOLLM Sheet */}
      {renderByollm && (
        <MobileSheet
          open={activeSheet === 'byollm'}
          title={c.byollm}
          subtitle={c.byollmSub}
          onClose={() => setActiveSheet(null)}
          testId="mobile-sheet-byollm"
        >
          <div className="p-3">{renderByollm()}</div>
        </MobileSheet>
      )}

      {/* Apps Sheet */}
      {renderApps && (
        <MobileSheet
          open={activeSheet === 'apps'}
          title={c.apps}
          subtitle={c.appsSub}
          onClose={() => setActiveSheet(null)}
          testId="mobile-sheet-apps"
        >
          <div className="p-2">{renderApps()}</div>
        </MobileSheet>
      )}

      {/* Settings Sheet */}
      {renderSettings && (
        <MobileSheet
          open={activeSheet === 'settings'}
          title={c.settings}
          subtitle={c.settingsSub}
          onClose={() => setActiveSheet(null)}
          testId="mobile-sheet-settings"
        >
          <div className="p-2">{renderSettings()}</div>
        </MobileSheet>
      )}

      {/* Live Voice Overlay */}
      {onVoiceTurn && (
        <MobileVoiceOverlay
          open={voiceOpen}
          locale={locale}
          voiceId={voiceName}
          onClose={() => setVoiceOpen(false)}
          onSendVoiceMessage={onVoiceTurn}
        />
      )}
    </div>
  );
};
