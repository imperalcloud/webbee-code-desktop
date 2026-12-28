import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import {
  WORKSPACE_SIDEBAR_DEFAULT_WIDTH,
  clampSidebarWidth,
  loadWorkspaceSidebarPrefs,
  saveWorkspaceSidebarPrefs,
  type WorkspaceSidebarPrefs,
} from './workspaceSidebarState';

export type WorkspaceAppMode = 'chats' | 'automations' | 'routines' | 'myspace';

export interface WorkspaceLayoutContextValue {
  prefs: WorkspaceSidebarPrefs;
  setPrefs: React.Dispatch<React.SetStateAction<WorkspaceSidebarPrefs>>;
  appMode: WorkspaceAppMode;
  setAppMode: (mode: WorkspaceAppMode) => void;
  searchSignal: number;
  triggerSearch: () => void;
  searchOpen: boolean;
  setSearchOpen: (open: boolean) => void;
  sidebarCollapsed: boolean;
  setSidebarCollapsed: (collapsed: boolean) => void;
  toggleSidebar: () => void;
  sidebarWidth: number;
  setSidebarWidth: (width: number) => void;
  rightCollapsed: boolean;
  setRightCollapsed: (collapsed: boolean) => void;
  toggleRight: () => void;
  /** DOM mount container inside WorkspaceShell Zone 2 (Sidebar) for zero-duplication portal mounting. */
  sidebarHostEl: HTMLDivElement | null;
  setSidebarHostEl: (el: HTMLDivElement | null) => void;
  /** DOM mount container inside WorkspaceShell Zone 4 (Right Summary Drawer). */
  rightHostEl: HTMLDivElement | null;
  setRightHostEl: (el: HTMLDivElement | null) => void;
  /** Trigger to return to Home (clears active chat/agent/project selection in ConversationsView). */
  homeSignal: number;
  triggerHome: () => void;
  /** Trigger to focus Chats view from the left rail Chats button. */
  chatsSignal: number;
  triggerChats: () => void;
  /** True while ConversationsView is displaying the Home hub (no active chat/agent/project). */
  isAtHome: boolean;
  setIsAtHome: (atHome: boolean) => void;
}

const WorkspaceLayoutContext = createContext<WorkspaceLayoutContextValue | null>(null);

const COMPACT_VIEWPORT_QUERY = '(max-width: 980px)';

function readIsCompactViewport(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia(COMPACT_VIEWPORT_QUERY).matches;
}

export const WorkspaceLayoutProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [prefs, setPrefs] = useState<WorkspaceSidebarPrefs>(() => loadWorkspaceSidebarPrefs());
  const [appMode, setAppMode] = useState<WorkspaceAppMode>('chats');
  const [searchSignal, setSearchSignal] = useState(0);
  const [searchOpen, setSearchOpen] = useState(false);
  const [sidebarHostEl, setSidebarHostEl] = useState<HTMLDivElement | null>(null);
  const [rightHostEl, setRightHostEl] = useState<HTMLDivElement | null>(null);
  const [homeSignal, setHomeSignal] = useState(0);
  const [chatsSignal, setChatsSignal] = useState(0);
  const [isAtHome, setIsAtHome] = useState<boolean>(() => {
    if (typeof window === 'undefined') return true;
    try {
      return !new URLSearchParams(window.location.search).get('chat');
    } catch {
      return true;
    }
  });
  const [isCompactViewport, setIsCompactViewport] = useState<boolean>(readIsCompactViewport);
  const [compactSidebarOpen, setCompactSidebarOpen] = useState<boolean>(false);

  // Right inspector starts collapsed on every fresh boot per Variant A / owner rule.
  const [rightCollapsed, setRightCollapsedState] = useState<boolean>(true);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mql = window.matchMedia(COMPACT_VIEWPORT_QUERY);
    const onChange = (e: MediaQueryListEvent) => {
      setIsCompactViewport(e.matches);
      if (e.matches) setCompactSidebarOpen(false);
    };
    setIsCompactViewport(mql.matches);
    mql.addEventListener('change', onChange);
    return () => mql.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    saveWorkspaceSidebarPrefs(prefs);
  }, [prefs]);

  const sidebarCollapsed = isCompactViewport ? !compactSidebarOpen : prefs.layout.leftSidebarCollapsed;
  const sidebarWidth = prefs.layout.leftSidebarWidth || WORKSPACE_SIDEBAR_DEFAULT_WIDTH;

  const setSidebarCollapsed = useCallback(
    (collapsed: boolean) => {
      if (isCompactViewport) {
        setCompactSidebarOpen(!collapsed);
        return;
      }
      setPrefs((prev) => {
        if (prev.layout.leftSidebarCollapsed === collapsed) return prev;
        return {
          ...prev,
          layout: { ...prev.layout, leftSidebarCollapsed: collapsed },
        };
      });
    },
    [isCompactViewport]
  );

  const toggleSidebar = useCallback(() => {
    if (isCompactViewport) {
      setCompactSidebarOpen((v) => !v);
      return;
    }
    setPrefs((prev) => ({
      ...prev,
      layout: { ...prev.layout, leftSidebarCollapsed: !prev.layout.leftSidebarCollapsed },
    }));
  }, [isCompactViewport]);

  const setSidebarWidth = useCallback((width: number) => {
    const clamped = clampSidebarWidth(width);
    setPrefs((prev) => {
      if (prev.layout.leftSidebarWidth === clamped) return prev;
      return {
        ...prev,
        layout: { ...prev.layout, leftSidebarWidth: clamped },
      };
    });
  }, []);

  const setRightCollapsed = useCallback((collapsed: boolean) => {
    setRightCollapsedState(collapsed);
  }, []);

  const toggleRight = useCallback(() => {
    setRightCollapsedState((prev) => !prev);
  }, []);

  const triggerHome = useCallback(() => {
    setHomeSignal((n) => n + 1);
  }, []);

  const triggerChats = useCallback(() => {
    setChatsSignal((n) => n + 1);
  }, []);

  const triggerSearch = useCallback(() => {
    setSearchOpen(true);
    setSearchSignal((n) => n + 1);
  }, []);

  const value = useMemo<WorkspaceLayoutContextValue>(
    () => ({
      prefs,
      setPrefs,
      appMode,
      setAppMode,
      searchSignal,
      triggerSearch,
      searchOpen,
      setSearchOpen,
      sidebarCollapsed,
      setSidebarCollapsed,
      toggleSidebar,
      sidebarWidth,
      setSidebarWidth,
      rightCollapsed,
      setRightCollapsed,
      toggleRight,
      sidebarHostEl,
      setSidebarHostEl,
      rightHostEl,
      setRightHostEl,
      homeSignal,
      triggerHome,
      chatsSignal,
      triggerChats,
      isAtHome,
      setIsAtHome,
    }),
    [
      prefs,
      appMode,
      searchSignal,
      triggerSearch,
      searchOpen,
      sidebarCollapsed,
      setSidebarCollapsed,
      toggleSidebar,
      sidebarWidth,
      setSidebarWidth,
      rightCollapsed,
      setRightCollapsed,
      toggleRight,
      sidebarHostEl,
      rightHostEl,
      homeSignal,
      triggerHome,
      chatsSignal,
      triggerChats,
      isAtHome,
    ]
  );

  return <WorkspaceLayoutContext.Provider value={value}>{children}</WorkspaceLayoutContext.Provider>;
};

export function useWorkspaceLayout(): WorkspaceLayoutContextValue {
  const ctx = useContext(WorkspaceLayoutContext);
  if (!ctx) throw new Error('useWorkspaceLayout must be used inside WorkspaceLayoutProvider');
  return ctx;
}

export function useOptionalWorkspaceLayout(): WorkspaceLayoutContextValue | null {
  return useContext(WorkspaceLayoutContext);
}
