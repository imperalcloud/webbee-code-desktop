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
import type { NavSection } from '@imperal/ui-kit/work';
import { DesktopHeaderBar } from './DesktopHeaderBar';
import { DESKTOP_NAV_ITEMS, useDesktopShell } from '@imperal/ui-kit/shell';
import { NavRail } from '@imperal/ui-kit/shell';
import { IMPERAL_AI_LABEL, getProviderMeta, isOwnKeyActive } from '@imperal/ui-kit/work';
import { SectionHintBar } from './SectionHintBar';
import { StartLauncher } from '@imperal/ui-kit/shell';
import { desktopLauncherSource, fetchInstalledExtensions } from '../lib/installedApps';
import { resolvePinned } from '../lib/pinnedApps';
import type { InstalledExtensionItem } from '@imperal/ui-kit/work';
import { tx } from '../lib/i18n';

/**
 * The rail's pinned apps, as the Panel shows them (owner 12-16): the account's pins (attributes.pinned_apps, read
 * with the user in /v1/auth/me) in their order, only those installed (/v1/me/extensions) - an uninstalled app drops
 * off. The installed list is read again whenever the Start launcher closes, where apps are installed and removed.
 */
function usePinnedRailApps(pinned: string[] | undefined, startLauncherOpen: boolean | undefined) {
  const [installed, setInstalled] = React.useState<InstalledExtensionItem[] | null>(null);
  React.useEffect(() => {
    if (startLauncherOpen) return;
    let alive = true;
    void fetchInstalledExtensions().then((list) => {
      if (alive) setInstalled(list);
    });
    return () => {
      alive = false;
    };
  }, [startLauncherOpen]);
  if (!installed) return [];
  const byId = new Map(installed.map((a) => [a.app_id, a]));
  return resolvePinned(pinned ?? [], byId.keys()).map((id) => ({ id, name: byId.get(id)?.name || id }));
}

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
  const {
    activeNav,
    setActiveNav,
    startLauncherOpen,
    toggleStartLauncher,
    user,
    openExtApp,
    activeExtAppId,
    triggerNewChat,
  } = useDesktopShell();
  const pinnedApps = usePinnedRailApps(user?.pinned_apps, startLauncherOpen);

  // the rail as in the Panel (owner 12-16): Home on top, then only the apps pinned by hand, Start at the bottom.
  // The sections (Chats, Agents, Apps, Automations, Settings) live in the header's menu, not here.
  return (
    <NavRail
      pinnedApps={pinnedApps}
      activeAppId={activeNav === 'ext_app' || activeNav === 'billing' ? activeExtAppId : null}
      startOpen={Boolean(startLauncherOpen)}
      startShortcut={detectMacosPlatform() ? '⌘K' : 'Ctrl+K'}
      onHome={() => {
        setActiveNav('conversation');
        triggerNewChat();
      }}
      onOpenApp={(id) => (openExtApp ? openExtApp(id) : setActiveNav('apps'))}
      onToggleStart={() => toggleStartLauncher?.()}
    />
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
              <div className="flex items-center justify-between pb-2 mb-2 border-b divide-hairline">
                <span className="text-xs font-bold text-body">{t('app.name')}</span>
                <button
                  type="button"
                  onClick={() => setMobileNavOpen(false)}
                  data-size="xs" className="button-ghost icon-btn"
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
 ? 'bg-primary/14 text-body font-semibold border border-primary/30'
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
              <div className="pt-2 mt-2 border-t divide-hairline">{orchestraFooter}</div>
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
      <StartLauncher source={desktopLauncherSource} />
    </div>
  );
};

export const DesktopRightDockSlot: UIComponent = () => {
  const { t } = useI18n();
  const { activeNav, activeProject, agentStatus, user, cloudByollm, setActiveNav } = useDesktopShell();

  return (
    <div className="flex flex-col gap-3 text-xs">
      <div className="surface border p-3 flex flex-col gap-1.5">
        <div className="text-xs font-semibold text-body">{t(`nav.${activeNav}`)}</div>
        <div className="text-xs text-muted">
          {agentStatus.waiting
            ? t('app.status_waiting')
            : agentStatus.running
              ? t('app.status_working')
              : t('app.status_ready')}
        </div>
      </div>

      <div className="surface border p-3 flex flex-col gap-1.5">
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

      <div className="surface border p-3 flex flex-col gap-1">
        {/* the account's engine (gateway /v1/me/llm), not the old local-only config */}
        <div className="text-xs font-semibold text-body">{tx('desktopShellSlots.who_answers')}</div>
        <div className="text-xs text-muted truncate">
          {isOwnKeyActive(cloudByollm)
            ? `${tx('desktopShellSlots.own_key')}: ${getProviderMeta(cloudByollm?.models?.main_model?.provider || '')?.label || cloudByollm?.models?.main_model?.provider} · ${(cloudByollm?.models?.main_model?.model || '').split('/').pop()}`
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
