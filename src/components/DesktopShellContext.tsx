import React, { createContext, useContext } from 'react';
import type {
  ByollmConfig,
  CloudByollmConfig,
  DesktopEnabledModules,
  DesktopSettings,
  ExtensionApp,
  McpServerConfig,
  NavSection,
  UserAccount,
  WorkspaceProject,
} from '../types';

export interface DesktopNavItem {
  id: NavSection;
  labelKey: string;
  shortcut: string;
  group: 'space' | 'ecosystem';
  moduleKey?: keyof DesktopEnabledModules;
}

export const DESKTOP_NAV_ITEMS: DesktopNavItem[] = [
  { id: 'conversation', labelKey: 'nav.conversation', shortcut: '⌘1', group: 'space', moduleKey: 'conversations' },
  { id: 'coworking', labelKey: 'nav.coworking', shortcut: '⌘2', group: 'space', moduleKey: 'coworking' },
  { id: 'agents', labelKey: 'nav.agents', shortcut: '⌘3', group: 'space', moduleKey: 'agents' },
  { id: 'apps', labelKey: 'nav.apps', shortcut: '⌘4', group: 'ecosystem', moduleKey: 'apps' },
  { id: 'automations', labelKey: 'nav.automations', shortcut: '⌘5', group: 'ecosystem', moduleKey: 'automations' },
  { id: 'settings', labelKey: 'nav.settings', shortcut: '⌘,', group: 'ecosystem' },
];

export interface DesktopWalletSummary {
  balance: number;
  plan: string;
  status: string;
  cap: number;
  included_tokens: number;
}

export interface DesktopShellContextValue {
  user: UserAccount;
  wallet?: DesktopWalletSummary | null;
  refreshWallet?: () => Promise<void>;
  settings: DesktopSettings;
  resolvedTheme: 'dark' | 'light';
  activeNav: NavSection;
  setActiveNav: (nav: NavSection) => void;
  activeExtAppId?: string | null;
  openExtApp?: (appId: string) => void;
  startLauncherOpen?: boolean;
  setStartLauncherOpen?: React.Dispatch<React.SetStateAction<boolean>>;
  toggleStartLauncher?: () => void;
  openBilling?: () => void;
  openWizard?: () => void;
  openSettingsSection?: (section: 'account' | 'ai' | 'devices' | 'appearance' | 'voice' | 'machine' | 'connection' | 'servers') => void;
  settingsSection?: 'account' | 'ai' | 'devices' | 'appearance' | 'voice' | 'machine' | 'connection' | 'servers';
  hintVisible?: boolean;
  onToggleHint?: () => void;
  onDismissHint?: () => void;
  mobileNavOpen: boolean;
  setMobileNavOpen: React.Dispatch<React.SetStateAction<boolean>>;
  activeProject: WorkspaceProject | null;
  setActiveProject: (project: WorkspaceProject | null) => void;
  agentStatus: { running: boolean; waiting: boolean };
  setAgentStatus: (status: { running: boolean; waiting: boolean }) => void;
  newChatSignal: number;
  triggerNewChat: () => void;
  onToggleTheme: () => void;
  onToggleSidebar: () => void;
  onOpenCloudPanel: () => void;
  onSaveSettings: (next: DesktopSettings) => Promise<void>;
  onPatchSettings: (patch: Partial<DesktopSettings>) => void;
  onResetSettings: () => Promise<void>;
  onLogout: () => void;
  byollm: ByollmConfig;
  setByollm: React.Dispatch<React.SetStateAction<ByollmConfig>>;
  cloudByollm?: CloudByollmConfig | null;
  setCloudByollm?: React.Dispatch<React.SetStateAction<CloudByollmConfig | null>>;
  mcpServers: McpServerConfig[];
  setMcpServers: React.Dispatch<React.SetStateAction<McpServerConfig[]>>;
  apps: ExtensionApp[];
  setApps: React.Dispatch<React.SetStateAction<ExtensionApp[]>>;
  activeSessionId?: string | null;
  setActiveSessionId?: (sessionId: string | null) => void;
  orchestraFooter?: React.ReactNode;
}

const DesktopShellContext = createContext<DesktopShellContextValue | null>(null);

export const DesktopShellProvider: React.FC<{
  value: DesktopShellContextValue;
  children: React.ReactNode;
}> = ({ value, children }) => (
  <DesktopShellContext.Provider value={value}>{children}</DesktopShellContext.Provider>
);

export function useDesktopShell(): DesktopShellContextValue {
  const ctx = useContext(DesktopShellContext);
  if (!ctx) {
    throw new Error('useDesktopShell must be used inside DesktopShellProvider');
  }
  return ctx;
}

export function useOptionalDesktopShell(): DesktopShellContextValue | null {
  return useContext(DesktopShellContext);
}
