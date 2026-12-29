import React, { useCallback, useEffect, useState } from 'react';
import { useDesktopShell } from '@imperal/ui-kit/shell';
import { useWorkspaceLayout, type WorkspaceAppMode } from '../lib/workspaceLayoutContext';
import { tx } from '../lib/i18n';

const TOP_NAV_PATHS = {
  home: 'M3 10.5L12 3l9 7.5M5.5 9.5V20h13V9.5',
  search: 'M10 3a7 7 0 1 1-.01 0M15 15l6 6',
  chats: 'M5 4h14q3 0 3 3v9q0 3-3 3H9l-6 3V7q0-3 2-3Z',
  automations: 'M12 2a10 10 0 1 1-.01 0M12 6v6l4 2',
  routines: 'M13 2L4 14h7l-1 8 9-12h-7l1-8Z',
  myspace: 'M6.5 19h11a4.5 4.5 0 0 0 .9-8.9A6 6 0 0 0 6.8 8.3 4.5 4.5 0 0 0 6.5 19ZM9 15.2h6M10.5 12.2h3',
} as const;

type TopNavTabId = 'search' | WorkspaceAppMode;

const TOP_NAV_ORDER_KEY = 'webbee_top_nav_order_v2';
const DEFAULT_TOP_NAV_ORDER: readonly TopNavTabId[] = [
  'search',
  'chats',
  'automations',
  'routines',
  'myspace',
];

const TAB_META: Record<TopNavTabId, { labelKey: string; path: string; isMode: boolean }> = {
  search: { labelKey: 'workspace.topNav.search', path: TOP_NAV_PATHS.search, isMode: false },
  chats: { labelKey: 'workspace.topNav.chats', path: TOP_NAV_PATHS.chats, isMode: true },
  automations: { labelKey: 'workspace.topNav.automations', path: TOP_NAV_PATHS.automations, isMode: true },
  routines: { labelKey: 'workspace.topNav.routines', path: TOP_NAV_PATHS.routines, isMode: true },
  myspace: { labelKey: 'workspace.topNav.space', path: TOP_NAV_PATHS.myspace, isMode: true },
};

function loadTopNavOrder(): TopNavTabId[] {
  if (typeof window === 'undefined') return [...DEFAULT_TOP_NAV_ORDER];
  try {
    const raw = window.localStorage.getItem(TOP_NAV_ORDER_KEY);
    if (!raw) return [...DEFAULT_TOP_NAV_ORDER];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [...DEFAULT_TOP_NAV_ORDER];
    const valid = parsed.filter((id): id is TopNavTabId =>
      (DEFAULT_TOP_NAV_ORDER as readonly string[]).includes(String(id))
    );
    const merged = [...valid];
    for (const id of DEFAULT_TOP_NAV_ORDER) {
      if (!merged.includes(id)) merged.push(id);
    }
    return merged;
  } catch {
    return [...DEFAULT_TOP_NAV_ORDER];
  }
}

function saveTopNavOrder(order: TopNavTabId[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(TOP_NAV_ORDER_KEY, JSON.stringify(order));
  } catch {
    // ignore storage quota errors
  }
}

function NavSvg({ path }: { path: string }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" className="ws-4173-svg">
      <path d={path} />
    </svg>
  );
}

/**
 * Exact 4173 Left Top Navigation Bar (54px tall, spanning rail + sidebar).
 * Left 50px cell: Home. Right strip: Search (first), Chats (second), Automations, Routines, Space —
 * with drag-and-drop reordering persisted in localStorage.
 * Stacks vertically into 50px column when the sidebar is collapsed or on Home.
 */
export const DesktopLeftTopBar: React.FC = () => {
  const { activeNav, setActiveNav } = useDesktopShell();
  const {
    appMode,
    setAppMode,
    isAtHome,
    triggerHome,
    triggerChats,
    triggerSearch,
    sidebarCollapsed,
    setSidebarCollapsed,
  } = useWorkspaceLayout();

  const [tabOrder, setTabOrder] = useState<TopNavTabId[]>(loadTopNavOrder);
  const [draggingId, setDraggingId] = useState<TopNavTabId | null>(null);
  const [dropTarget, setDropTarget] = useState<{ id: TopNavTabId; pos: 'before' | 'after' } | null>(null);

  useEffect(() => {
    saveTopNavOrder(tabOrder);
  }, [tabOrder]);

  const [isCompactViewport, setIsCompactViewport] = useState<boolean>(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(max-width: 980px)').matches
      : false
  );

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mql = window.matchMedia('(max-width: 980px)');
    const onChange = (e: MediaQueryListEvent) => setIsCompactViewport(e.matches);
    setIsCompactViewport(mql.matches);
    mql.addEventListener('change', onChange);
    return () => mql.removeEventListener('change', onChange);
  }, []);

  const homeActive = activeNav === 'conversation' && isAtHome;
  const isStacked = activeNav !== 'conversation' || isAtHome || sidebarCollapsed || isCompactViewport;

  const handleTabClick = useCallback(
    (id: TopNavTabId) => {
      if (id === 'search') {
        setActiveNav('conversation');
        triggerSearch();
        return;
      }
      setAppMode(id);
      setActiveNav('conversation');
      if (sidebarCollapsed) {
        setSidebarCollapsed(false);
      }
      if (isAtHome) {
        triggerChats();
      }
    },
    [isAtHome, setActiveNav, setAppMode, setSidebarCollapsed, sidebarCollapsed, triggerChats, triggerSearch]
  );

  const computeDropPos = useCallback(
    (e: React.DragEvent<HTMLButtonElement>): 'before' | 'after' => {
      const rect = e.currentTarget.getBoundingClientRect();
      if (isStacked) {
        return e.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
      }
      return e.clientX < rect.left + rect.width / 2 ? 'before' : 'after';
    },
    [isStacked]
  );

  const handleDropOnTab = useCallback(
    (targetId: TopNavTabId, pos: 'before' | 'after') => {
      if (!draggingId || draggingId === targetId) return;
      setTabOrder((prev) => {
        const without = prev.filter((id) => id !== draggingId);
        const idx = without.indexOf(targetId);
        if (idx === -1) return prev;
        const insertAt = pos === 'before' ? idx : idx + 1;
        return [...without.slice(0, insertAt), draggingId, ...without.slice(insertAt)];
      });
    },
    [draggingId]
  );

  return (
    <nav
      className="ws-4173-left-top-bar"
      aria-label={tx('workspace.topNav.primaryNavigation')}
      data-testid="desktop-left-top-bar"
    >
      <div className="ws-4173-top-nav-home-cell">
        <button
          type="button"
          data-testid="rail-home-btn"
          className={`ws-4173-top-nav-btn${homeActive ? ' is-active' : ''}`}
          aria-label={tx('workspace.rail.home')}
          aria-current={homeActive ? 'page' : undefined}
          title={tx('workspace.rail.home')}
          onClick={() => {
            setActiveNav('conversation');
            triggerHome();
          }}
        >
          <NavSvg path={TOP_NAV_PATHS.home} />
        </button>
      </div>

      <div className="ws-4173-top-nav-tabs">
        {tabOrder.map((tabId) => {
          const meta = TAB_META[tabId];
          const label = tx(meta.labelKey);
          const active = meta.isMode && activeNav === 'conversation' && !isAtHome && appMode === tabId;
          const isDragging = draggingId === tabId;
          const dropClass =
            dropTarget?.id === tabId
              ? dropTarget.pos === 'before'
                ? ' is-drag-before'
                : ' is-drag-after'
              : '';
          return (
            <button
              key={tabId}
              type="button"
              draggable
              data-testid={`top-nav-btn-${tabId}`}
              className={`ws-4173-top-nav-btn${meta.isMode ? ' is-mode' : ''}${active ? ' is-active' : ''}${isDragging ? ' is-dragging' : ''}${dropClass}`}
              aria-label={label}
              aria-current={active ? 'page' : undefined}
              title={label}
              onClick={() => handleTabClick(tabId)}
              onDragStart={(e) => {
                e.dataTransfer.effectAllowed = 'move';
                e.dataTransfer.setData('text/plain', `topnav:${tabId}`);
                setDraggingId(tabId);
              }}
              onDragOver={(e) => {
                if (!draggingId || draggingId === tabId) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = 'move';
                const pos = computeDropPos(e);
                setDropTarget((cur) =>
                  cur?.id === tabId && cur.pos === pos ? cur : { id: tabId, pos }
                );
              }}
              onDragLeave={() => {
                setDropTarget((cur) => (cur?.id === tabId ? null : cur));
              }}
              onDrop={(e) => {
                e.preventDefault();
                const pos = computeDropPos(e);
                handleDropOnTab(tabId, pos);
                setDraggingId(null);
                setDropTarget(null);
              }}
              onDragEnd={() => {
                setDraggingId(null);
                setDropTarget(null);
              }}
            >
              <NavSvg path={meta.path} />
            </button>
          );
        })}
      </div>
    </nav>
  );
};
