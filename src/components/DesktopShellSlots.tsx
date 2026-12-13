import React from 'react';
import { requestDeployAgent } from '../lib/deployAgentRequest';
import {
  Bot,
  Clock,
  CreditCard,
  MessageSquare,
  Settings,
  ShoppingBag,
  Users,
  X,
} from 'lucide-react';
import {
  hasComponent,
  registerAllComponents,
  registerComponent,
  type UIComponent,
} from '@imperal/ui-kit';
import { ConversationsView } from '../features/conversations/ConversationsView';
import { CoworkingHubView } from '../features/coworking/CoworkingHubView';
import { AgentsRoomView } from '../features/agents/AgentsRoomView';
import { AppsView } from '../features/apps/AppsView';
import { ExtAppView } from '../features/apps/ExtAppView';
import { AutomationsView } from '../features/automations/AutomationsView';
import { SettingsTab } from '../features/settings/SettingsTab';
import { VerificationCenterView } from '../features/verification/VerificationCenterView';
import { api } from '../lib/api';
import { openExternalUrl } from '../lib/bridge';
import { detectMacosPlatform } from '../lib/macosIntegration';
import { useI18n } from '../lib/ui-helpers';
import type { NavSection } from '../types';
import { ImperalLogo } from './BrandIcons';
import { DesktopHeaderBar } from './DesktopHeaderBar';
import { DESKTOP_NAV_ITEMS, useDesktopShell } from './DesktopShellContext';
import { RailTooltip } from './RailTooltip';
import { IMPERAL_AI_LABEL, getProviderMeta, isOwnKeyActive } from '../features/byollm/byollmMeta';
import { SectionHintBar } from './SectionHintBar';
import { StartLauncher } from './StartLauncher';

const NAV_ICON: Partial<Record<NavSection, React.ReactNode>> = {
  conversation: <MessageSquare className="h-4 w-4 shrink-0" />,
  coworking: <Users className="h-4 w-4 shrink-0" />,
  agents: <Bot className="h-4 w-4 shrink-0" />,
  apps: <ShoppingBag className="h-4 w-4 shrink-0" />,
  automations: <Clock className="h-4 w-4 shrink-0" />,
  billing: <CreditCard className="h-4 w-4 shrink-0" />,
  settings: <Settings className="h-4 w-4 shrink-0" />,
};

export const DesktopHeaderSlot: UIComponent = () => {
  return <DesktopHeaderBar />;
};

export const DesktopNavRailSlot: UIComponent = () => {
  const { t, locale } = useI18n();
  const isRu = locale === 'ru';
  const {
    activeNav,
    setActiveNav,
    settings,
    startLauncherOpen,
    toggleStartLauncher,
  } = useDesktopShell();
  const enabledModules = settings.enabled_modules;

  const isItemEnabled = (item: (typeof DESKTOP_NAV_ITEMS)[number]) =>
    !item.moduleKey || item.moduleKey === 'conversations' || enabledModules?.[item.moduleKey] !== false;

  const spaceItems = DESKTOP_NAV_ITEMS.filter((i) => i.group === 'space' && isItemEnabled(i));
  // Settings are accessible from the top App Menu and Account Tray — keep the left rail clean.
  const ecosystemItems = DESKTOP_NAV_ITEMS.filter(
    (i) => i.group === 'ecosystem' && i.id !== 'settings' && isItemEnabled(i)
  );

  const getTooltipDesc = (id: NavSection): string | undefined => {
    switch (id) {
      case 'conversation':
        return isRu
          ? 'Чаты, каналы, папки и локальные сессии Webbee Code'
          : 'Chats, channels, folders & local Webbee Code sessions';
      case 'coworking':
        return isRu
          ? 'Команда, параллельные агенты и глобальный Share-доступ'
          : 'Team collaboration, parallel agents & global Share access';
      case 'agents':
        return isRu ? 'Живой флот агентов и доски' : 'Live agent fleet & boards';
      case 'apps':
        return isRu ? 'Установленные расширения и Маркетплейс' : 'Installed apps & Marketplace';
      case 'automations':
        return isRu ? 'Фоновые сценарии и триггеры' : 'Background workflows & triggers';
      case 'settings':
        return isRu ? 'Аккаунт, BYOLLM, устройства и тема' : 'Account, BYOLLM, devices & theme';
      default:
        return undefined;
    }
  };

  const renderNavBtn = (item: (typeof DESKTOP_NAV_ITEMS)[number]) => {
    const active = activeNav === item.id;
    const label = t(item.labelKey);
    return (
      <RailTooltip
        key={item.id}
        label={label}
        shortcut={item.shortcut}
        description={getTooltipDesc(item.id)}
        side="right"
      >
        <button
          type="button"
          onClick={() => setActiveNav(item.id)}
          aria-label={label}
          aria-current={active ? 'page' : undefined}
          data-testid={`rail-nav-${item.id}`}
          className={`flex items-center h-10 w-10 justify-center mx-auto rounded-xl text-xs transition-colors ${
            active
              ? 'bg-[var(--imp-color-primary)]/14 text-body font-semibold border border-[var(--imp-color-primary)]/35 shadow-xs'
              : 'text-muted hover:text-body hover:bg-card/80 border border-transparent'
          }`}
        >
          <span className={active ? 'text-primary' : 'text-muted'}>{NAV_ICON[item.id]}</span>
        </button>
      </RailTooltip>
    );
  };

  return (
    <nav
      aria-label={t('nav.section_space')}
      data-compact-sidebar="true"
      className="flex flex-col justify-between items-center h-full min-h-0 w-full gap-2 py-0.5"
    >
      <div className="flex flex-col items-center gap-2 w-full">
        <div className="flex flex-col items-center gap-1.5 w-full">
          {spaceItems.map(renderNavBtn)}
        </div>

        <div className="w-7 border-t border-hair my-0.5" />

        <div className="flex flex-col items-center gap-1.5 w-full">
          {ecosystemItems.map(renderNavBtn)}
        </div>
      </div>

      <div className="flex flex-col items-center gap-2 pt-2 border-t border-hair w-full">
        {/* Bottom-left START button (matches Imperal Panel with official Imperal logo; opens launcher on click or ⌘K / Ctrl+K) */}
        <RailTooltip
          label="Start"
          shortcut={detectMacosPlatform() ? '⌘K' : 'Ctrl+K'}
          description={
            isRu
              ? 'Установленные приложения и Маркетплейс'
              : 'Installed apps & Marketplace launcher'
          }
          side="right"
        >
          {/* the panel's Start key 1:1 (owner 12-12; imperal-panel src/components/shell/StartButton.tsx): a raised
              44 px keycap, diagonal primary gradient, lit top rim, gloss, glow on hover, lift on hover, press-in */}
          <button
            type="button"
            data-testid="sidebar-start-btn"
            onClick={() => toggleStartLauncher?.()}
            aria-expanded={Boolean(startLauncherOpen)}
            aria-haspopup="dialog"
            aria-label={isRu ? 'Start — все приложения' : 'Start — open all apps'}
            className={`group relative flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-[14px]
              transition-all duration-200 ease-out text-[var(--imp-color-text-on-primary)]
              focus:outline-none focus-visible:ring-2 focus-visible:ring-offset-2
              focus-visible:ring-[var(--imp-color-primary)] focus-visible:ring-offset-[var(--imp-color-surface-0)]
              hover:-translate-y-[1.5px] hover:shadow-lg active:translate-y-0 active:scale-[0.96]
              ${startLauncherOpen ? 'brightness-110 shadow-lg ring-2 ring-[var(--imp-color-primary)]/50' : ''}`}
            style={{
              backgroundImage:
                'linear-gradient(135deg, color-mix(in srgb, var(--imp-color-primary) 88%, white) 0%, var(--imp-color-primary) 50%, color-mix(in srgb, var(--imp-color-primary) 80%, black) 100%)',
              boxShadow: startLauncherOpen
                ? '0 0 20px color-mix(in srgb, var(--imp-color-primary) 50%, transparent), inset 0 1px 0 0 rgba(255,255,255,0.45)'
                : '0 4px 14px color-mix(in srgb, var(--imp-color-primary) 35%, transparent), inset 0 1px 0 0 rgba(255,255,255,0.3)',
              border: '1px solid rgba(255,255,255,0.18)',
            }}
          >
            <span
              aria-hidden
              className="pointer-events-none absolute -inset-1 opacity-0 blur-sm transition-opacity duration-300 group-hover:opacity-100"
              style={{ background: 'radial-gradient(circle, color-mix(in srgb, var(--imp-color-primary) 60%, white) 0%, transparent 70%)' }}
            />
            <span
              aria-hidden
              className="pointer-events-none absolute inset-0 opacity-75 transition-opacity duration-200 group-hover:opacity-100"
              style={{ background: 'radial-gradient(120% 90% at 50% -20%, rgba(255,255,255,0.45), transparent 60%)' }}
            />
            {/* the panel's mark 1:1 (imperal-panel components/brand/ImperalMark.tsx BrandLogo interactive): 28 px, a
                coin flip on hover - rotateY 180deg over 0.7 s with 3D preserved */}
            <span className="relative inline-flex transition-transform duration-700 hover:[transform:rotateY(180deg)]" style={{ transformStyle: 'preserve-3d' }}>
              <ImperalLogo className="h-7 w-7 shrink-0" title="Imperal" />
            </span>
          </button>
        </RailTooltip>
      </div>
    </nav>
  );
};

export const DesktopMainSurfaceSlot: UIComponent = () => {
  const { t } = useI18n();
  const {
    user,
    settings,
    resolvedTheme,
    activeNav,
    setActiveNav,
    activeExtAppId,
    openExtApp,
    openWizard,
    settingsSection,
    hintVisible,
    onDismissHint,
    mobileNavOpen,
    setMobileNavOpen,
    setActiveProject,
    activeProject,
    setAgentStatus,
    newChatSignal,
    onSaveSettings,
    onPatchSettings,
    onResetSettings,
    onLogout,
    onOpenCloudPanel,
    mcpServers,
    setMcpServers,
    apps,
    setApps,
    setActiveSessionId,
    orchestraFooter,
  } = useDesktopShell();

  const enabledModules = settings.enabled_modules;
  const visibleNavItems = DESKTOP_NAV_ITEMS.filter(
    (item) => !item.moduleKey || item.moduleKey === 'conversations' || enabledModules?.[item.moduleKey] !== false
  );

  return (
    <div className="relative h-full w-full min-h-0 flex flex-col overflow-hidden bg-app">
      {mobileNavOpen && (
        <div className="md:hidden fixed inset-0 z-40 flex">
          <div className="w-64 bg-panel border-r border-hair p-3 flex flex-col justify-between shadow-2xl">
            <div className="flex flex-col gap-1">
              <div className="flex items-center justify-between pb-2 mb-2 border-b border-hair">
                <span className="text-xs font-bold text-body">{t('app.name')}</span>
                <button
                  type="button"
                  onClick={() => setMobileNavOpen(false)}
                  className="p-1.5 rounded-lg text-muted hover:text-body"
                  aria-label="Close"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              {visibleNavItems.map((item) => {
                const active = activeNav === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setActiveNav(item.id);
                      setMobileNavOpen(false);
                    }}
                    className={`w-full flex items-center justify-between px-3 py-2.5 rounded-xl text-xs ${
                      active
                        ? 'bg-[var(--imp-color-primary)]/14 text-body font-semibold border border-[var(--imp-color-primary)]/30'
                        : 'text-muted hover:text-body'
                    }`}
                  >
                    <span className="flex items-center gap-2.5">
                      <span className={active ? 'text-primary' : 'text-muted'}>
                        {NAV_ICON[item.id]}
                      </span>
                      <span>{t(item.labelKey)}</span>
                    </span>
                  </button>
                );
              })}
            </div>
            {orchestraFooter && (
              <div className="pt-2 mt-2 border-t border-hair">{orchestraFooter}</div>
            )}
          </div>
          <div
            className="flex-1 bg-app/75 backdrop-blur-xs"
            onClick={() => setMobileNavOpen(false)}
            aria-hidden="true"
          />
        </div>
      )}

      <SectionHintBar
        nav={activeNav}
        visible={Boolean(hintVisible)}
        onDismiss={() => onDismissHint?.()}
      />

      <div className="flex-1 min-h-0 w-full overflow-hidden">
        {/* Chats stay mounted under every other screen (owner 12-13: going to Billing or Settings and back stopped a
            running marathon and lost "working" - the agents' runtime and their event listeners live in this view);
            another screen only hides it */}
        <div className={activeNav === 'conversation' ? 'h-full w-full' : 'hidden'} aria-hidden={activeNav !== 'conversation'}>
          <ConversationsView
            userBalance={user.balance_tokens ?? user.balance}
            settings={settings}
            resolvedTheme={resolvedTheme}
            activeProject={activeProject}
            onSelectProject={setActiveProject}
            onUpdateSettings={onPatchSettings}
            onStatusChange={setAgentStatus}
            onActiveSessionChange={setActiveSessionId}
            onNavigate={setActiveNav}
            newChatSignal={newChatSignal}
            enableLocalCoding={true}
          />
        </div>

        {activeNav === 'coworking' && enabledModules?.coworking !== false && (
          <CoworkingHubView
            ownerEmail={user.email}
            ownerNickname={user.nickname}
            ownerId={user.imperal_id || user.user_id || user.id}
            onSessionSelect={(sid) => setActiveSessionId?.(sid)}
            onNavigate={setActiveNav}
          />
        )}

        {activeNav === 'agents' && enabledModules?.agents !== false && (
          <AgentsRoomView
            // "New agent" in the Agents room runs the one folder-agent start of Chats (no second copy)
            onDeployLocal={() => {
              requestDeployAgent();
              setActiveNav('conversation');
            }}
          />
        )}

        {activeNav === 'verify' && (
          <div className="h-full w-full overflow-y-auto p-4 sm:p-6">
            <VerificationCenterView
              token={api.getToken()}
              gatewayUrl={settings.gateway_url}
              panelUrl={settings.panel_url}
              language={settings.language}
              onOpenExternalUrl={(url) => {
                void openExternalUrl(url);
              }}
            />
          </div>
        )}

        {activeNav === 'apps' && enabledModules?.apps !== false && (
          <AppsView
            apps={apps}
            setApps={setApps}
            mcpServers={mcpServers}
            setMcpServers={setMcpServers}
            userId={user.user_id || user.imperal_id}
            onOpenApp={openExtApp}
            onOpenCloudPanel={onOpenCloudPanel}
          />
        )}

        {(activeNav === 'ext_app' || activeNav === 'billing') && (activeExtAppId || activeNav === 'billing') && (
          <ExtAppView
            appId={activeExtAppId || 'billing'}
            apps={apps}
            userId={user.user_id || user.imperal_id}
            onBack={() => setActiveNav(enabledModules?.apps !== false ? 'apps' : 'conversation')}
            onSelectApp={(nextId) => openExtApp?.(nextId)}
            onOpenCloudPanel={onOpenCloudPanel}
          />
        )}

        {activeNav === 'automations' && enabledModules?.automations !== false && (
          <AutomationsView onOpenConversation={() => setActiveNav('conversation')} />
        )}

        {activeNav === 'settings' && (
          <SettingsTab
            user={user}
            settings={settings}
            resolvedTheme={resolvedTheme}
            initialSection={settingsSection}
            onSaveSettings={onSaveSettings}
            onResetSettings={onResetSettings}
            onLogout={onLogout}
            onOpenCloudPanel={onOpenCloudPanel}
            onOpenWizard={openWizard}
          />
        )}
      </div>
      <StartLauncher />
    </div>
  );
};

export const DesktopRightDockSlot: UIComponent = () => {
  const { t, locale } = useI18n();
  const isRu = locale === 'ru';
  const { activeNav, activeProject, agentStatus, user, cloudByollm, setActiveNav } = useDesktopShell();

  return (
    <div className="flex flex-col gap-3 text-xs">
      <div className="rounded-xl border border-hair bg-app p-3 flex flex-col gap-1.5">
        <div className="text-xs font-semibold text-body">{t(`nav.${activeNav}`)}</div>
        <div className="text-xs text-muted">
          {agentStatus.waiting
            ? t('app.status_waiting')
            : agentStatus.running
              ? t('app.status_working')
              : t('app.status_ready')}
        </div>
      </div>

      <div className="rounded-xl border border-hair bg-app p-3 flex flex-col gap-1.5">
        <div className="text-xs font-semibold text-body">{t('chat.context_folder')}</div>
        <div className="text-xs text-muted truncate">
          {activeProject ? activeProject.path : t('chat.no_folder')}
        </div>
        <button
          type="button"
          onClick={() => setActiveNav('conversation')}
          className="mt-1 text-left text-xs text-primary hover:underline"
        >
          {t('nav.conversation')} →
        </button>
      </div>

      <div className="rounded-xl border border-hair bg-app p-3 flex flex-col gap-1">
        {/* the account's engine (gateway /v1/me/llm), not the old local-only config */}
        <div className="text-xs font-semibold text-body">{isRu ? 'Кто отвечает' : 'Who answers'}</div>
        <div className="text-xs text-muted truncate">
          {isOwnKeyActive(cloudByollm)
            ? `${isRu ? 'Свой ключ' : 'Own key'}: ${getProviderMeta(cloudByollm?.models?.main_model?.provider || '')?.label || cloudByollm?.models?.main_model?.provider} · ${(cloudByollm?.models?.main_model?.model || '').split('/').pop()}`
            : IMPERAL_AI_LABEL}
        </div>
        <div className="text-2xs text-subtle truncate">{user.email}</div>
      </div>
    </div>
  );
};

let desktopSlotsRegistered = false;

export function registerDesktopShellComponents(): void {
  if (desktopSlotsRegistered) return;
  registerAllComponents();

  const entries: Array<[string, UIComponent]> = [
    ['desktop.header_bar', DesktopHeaderSlot],
    ['desktop.nav_rail', DesktopNavRailSlot],
    ['desktop.main_surface', DesktopMainSurfaceSlot],
    ['desktop.right_dock', DesktopRightDockSlot],
  ];

  for (const [name, component] of entries) {
    if (!hasComponent(name)) {
      registerComponent(name, component);
    }
  }
  desktopSlotsRegistered = true;
}
