import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ChevronDown,
  ChevronRight,
  Folder,
  FolderMinus,
  Globe,
  LayoutDashboard,
  Monitor,
  Pencil,
  Send,
  Share2,
  Smartphone,
  Terminal,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import {
  WorkspaceAddToProjectModal,
  WorkspaceCloudIcon,
  WorkspaceItemRow,
  WorkspaceMonitorIcon,
  WorkspaceProjectAccessPopover,
  WorkspaceProjectRow,
  WorkspaceSearchModal,
  WorkspaceSidebarHeader,
  WorkspaceSidebarScroll,
  WorkspaceSidebarSection,
  WorkspaceSubgroupHeader,
  startWorkspacePointerDrag,
  type WorkspaceAccessMember,
  type WorkspaceAddExistingItem,
  type WorkspaceItemKind as KitWorkspaceItemKind,
  type WorkspaceItemStatus,
  type WorkspacePointerDropResult,
  type WorkspaceSearchItem,
} from '@imperal/ui-kit/workspace';
import { Button } from '@imperal/ui-kit/controls';
import { PortalPopover } from './PortalPopover';
import {
  applySidebarMultiSelect,
  canAddAnyOrchestra,
  ensureProjectAndGroupOpen,
  groupChatsBySurfaceSubgroup,
  insertIdRelative,
  makeItemKey,
  makeOrderScopeKey,
  makeProjectGroupKey,
  makeSurfaceSubgroupKey,
  matchesWorkspaceSelection,
  pruneSidebarMultiSelect,
  reorderIds,
  shouldShowSurfaceSubgroups,
  toggleProjectClosed,
  toggleProjectGroupClosed,
  toggleSectionClosed,
  toggleSurfaceSubgroupClosed,
  updateManualOrder,
  type WorkspaceChatCategory,
  type WorkspaceDropPlan,
  type WorkspaceItemKind,
  type WorkspaceSelection,
  type WorkspaceSidebarItem,
  type WorkspaceSidebarModel,
  type WorkspaceSidebarPrefs,
  type WorkspaceSidebarProject,
  type WorkspaceSidebarSectionKey,
  type WorkspaceSurfaceSubgroupKey,
} from '../lib/workspaceSidebarState';
import {
  listAssignableExistingItems,
  searchWorkspaceItems,
} from '../lib/workspaceSidebarAdapter';
import {
  useOptionalWorkspaceLayout,
  type WorkspaceAppMode,
} from '../lib/workspaceLayoutContext';
import { hasAccessCapability } from '../lib/accessContract';
import {
  canDeleteResource,
  canManageResourceShares,
  canMoveItemToProject,
  canRenameResource,
  canUnassignFromProject,
} from '../lib/scopedDeletion';
import { roleLabel as projectRoleLabel } from '../features/coworking/projectMembers';
import { tx } from '../lib/i18n';

export interface DesktopWorkspaceSidebarProps {
  model: WorkspaceSidebarModel;
  selection: WorkspaceSelection | null;
  prefs: WorkspaceSidebarPrefs;
  onUpdatePrefs: React.Dispatch<React.SetStateAction<WorkspaceSidebarPrefs>>;
  /** Header actions */
  onStartNew: () => void;
  /** Section '+' actions */
  onCreateChat: (projectId?: string | null) => void;
  onCreateAgent: (projectId?: string | null) => void;
  onCreateProject: () => void;
  onCreateAutomation: (projectId?: string | null) => void;
  onCreateOrchestra: (projectId?: string | null) => void;
  /** Selection & project board */
  onSelectItem: (item: WorkspaceSidebarItem) => void;
  onOpenProjectBoard: (projectId: string) => void;
  /** Inline rename */
  onRenameProject: (projectId: string, nextName: string) => void;
  onRenameItem: (item: WorkspaceSidebarItem, nextTitle: string) => void;
  /** Delete & share */
  onDeleteProject: (projectId: string) => void;
  onDeleteItem: (item: WorkspaceSidebarItem) => void;
  onShareProject?: (projectId: string) => void;
  onShareItem?: (item: WorkspaceSidebarItem) => void;
  /** Assign existing item to a project (or null to unassign) */
  onAssignItemToProject: (kind: WorkspaceItemKind, id: string, projectId: string | null) => void;
  /** Project access members resolver (for WorkspaceProjectAccessPopover) */
  getProjectMembers?: (projectId: string) => WorkspaceAccessMember[];
  /** Optional external signal to open Search modal (e.g. Cmd/Ctrl+K) */
  openSearchSignal?: number;
}

type SettingsMenuState =
  | { kind: 'project'; project: WorkspaceSidebarProject; anchorEl: HTMLElement }
  | { kind: 'item'; item: WorkspaceSidebarItem; anchorEl: HTMLElement }
  | null;

function sectionKeyForItemKind(kind: WorkspaceItemKind): WorkspaceSidebarSectionKey {
  if (kind === 'automation') return 'automations';
  if (kind === 'orchestra') return 'orchestra';
  return 'chats';
}

function mapItemStatus(item: WorkspaceSidebarItem): WorkspaceItemStatus {
  if (item.signal === 'error') return 'error';
  if (item.working) return 'working';
  if (item.signal === 'attention') return 'unseen';
  if (item.signal === 'unseen') return 'unseen';
  return 'idle';
}

function sectionTitle(key: WorkspaceSidebarSectionKey): string {
  return tx(`workspace.sidebar.section.${key}`);
}

function sectionAddLabel(key: WorkspaceSidebarSectionKey): string {
  switch (key) {
    case 'chats':
      return tx('workspace.sidebar.add_chat');
    case 'projects':
      return tx('workspace.sidebar.add_project');
    case 'automations':
      return tx('workspace.sidebar.add_automation');
    case 'orchestra':
      return tx('workspace.sidebar.add_orchestra');
  }
}

function subgroupLabel(kind: WorkspaceItemKind): string {
  return tx(`workspace.sidebar.subgroup.${kind}`);
}

function itemTypeTooltip(kind: WorkspaceItemKind): string {
  return tx(`workspace.sidebar.type_${kind}`);
}

function chatCategoryLabel(category: WorkspaceChatCategory): string {
  return tx(`workspace.sidebar.chatCategory.${category}`);
}

function surfaceSubgroupLabel(surface: WorkspaceSurfaceSubgroupKey): string {
  return tx(`workspace.sidebar.surfaceGroup.${surface}`);
}

function renderSurfaceSubgroupIcon(surface: WorkspaceSurfaceSubgroupKey): React.ReactNode {
  switch (surface) {
    case 'desktop':
      return <Monitor className="h-3 w-3" aria-hidden="true" />;
    case 'panel':
      return <Globe className="h-3 w-3" aria-hidden="true" />;
    case 'mobile':
      return <Smartphone className="h-3 w-3" aria-hidden="true" />;
    case 'telegram':
      return <Send className="h-3 w-3" aria-hidden="true" />;
    case 'terminal':
      return <Terminal className="h-3 w-3" aria-hidden="true" />;
    case 'shared':
      return <Users className="h-3 w-3" aria-hidden="true" />;
  }
}

/**
 * Zone 2: Canonical Sidebar Vlad v4 (5 sections without Files):
 *   1. Chats
 *   2. Agents
 *   3. Projects (with up to 4 non-empty subgroups: Agents, Automations, Chats, Orchestra)
 *   4. Automations
 *   5. Orchestra
 *
 * Built strictly from `@imperal/ui-kit/workspace` primitives with zero hand-coded CSS looks.
 */
export const DesktopWorkspaceSidebar: React.FC<DesktopWorkspaceSidebarProps> = ({
  model,
  selection,
  prefs,
  onUpdatePrefs,
  onStartNew: _onStartNew,
  onCreateChat,
  onCreateAgent,
  onCreateProject,
  onCreateAutomation,
  onCreateOrchestra,
  onSelectItem,
  onOpenProjectBoard,
  onRenameProject,
  onRenameItem,
  onDeleteProject,
  onDeleteItem,
  onShareProject,
  onShareItem,
  onAssignItemToProject,
  getProjectMembers,
  openSearchSignal = 0,
}) => {
  const wsLayout = useOptionalWorkspaceLayout();
  const activeAppMode: WorkspaceAppMode = wsLayout?.appMode ?? 'chats';
  const layoutSearchSignal = wsLayout?.searchSignal ?? 0;

  const [localSearchOpen, setLocalSearchOpen] = useState(false);
  const searchOpen = wsLayout ? wsLayout.searchOpen : localSearchOpen;
  const setSearchOpen = useCallback(
    (next: boolean) => {
      if (wsLayout) {
        wsLayout.setSearchOpen(next);
      } else {
        setLocalSearchOpen(next);
      }
    },
    [wsLayout]
  );
  const [searchQuery, setSearchQuery] = useState('');
  const [addToProjectId, setAddToProjectId] = useState<string | null>(null);
  const [accessProjectId, setAccessProjectId] = useState<string | null>(null);
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [settingsMenu, setSettingsMenu] = useState<SettingsMenuState>(null);
  const settingsAnchorRef = useRef<HTMLElement | null>(null);
  settingsAnchorRef.current = settingsMenu?.anchorEl ?? null;
  const [confirmDeleteKey, setConfirmDeleteKey] = useState<string | null>(null);
  const [multiSelectedKeys, setMultiSelectedKeys] = useState<string[]>([]);
  const [bulkMoveOpen, setBulkMoveOpen] = useState(false);
  const [confirmBulkDelete, setConfirmBulkDelete] = useState(false);
  const bulkMoveAnchorRef = useRef<HTMLButtonElement | null>(null);
  const multiSelectAnchorRef = useRef<string | null>(null);
  const pendingModifierClickRef = useRef<{
    key: string;
    shiftKey: boolean;
    toggleKey: boolean;
    at: number;
  } | null>(null);
  const [orchestraHint, setOrchestraHint] = useState(false);
  const sidebarHostRef = useRef<HTMLDivElement | null>(null);
  const [sidebarScrollEl, setSidebarScrollEl] = useState<HTMLElement | null>(null);
  const [statusTooltip, setStatusTooltip] = useState<{
    title: string;
    desc: string;
    anchorEl: HTMLElement;
    left: number;
    top: number;
  } | null>(null);
  const statusTooltipRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const host = sidebarHostRef.current;
    if (!host) return;
    const scrollNode = host.querySelector<HTMLElement>('[data-testid="ws-sidebar-scroll"]');
    setSidebarScrollEl(scrollNode);
  }, []);

  // Exact 4173 sidebar status hover tooltips (explain() parity: 110ms delay, right placement)
  useEffect(() => {
    const host = sidebarHostRef.current;
    if (!host) return;

    const resolveTip = (el: HTMLElement): { title: string; desc: string } | null => {
      if (el.classList.contains('imp-ws-working')) {
        return {
          title: tx('workspace.sidebar.statusTip.workingTitle'),
          desc: tx('workspace.sidebar.statusTip.workingDesc'),
        };
      }
      if (el.classList.contains('imp-ws-stopped')) {
        return {
          title: tx('workspace.sidebar.statusTip.stoppedTitle'),
          desc: tx('workspace.sidebar.statusTip.stoppedDesc'),
        };
      }
      if (el.classList.contains('imp-ws-unseen')) {
        const row = el.closest('.imp-ws-item');
        if (row && row.classList.contains('ws-4173-signal-attention')) {
          return {
            title: tx('workspace.sidebar.statusTip.attentionTitle'),
            desc: tx('workspace.sidebar.statusTip.attentionDesc'),
          };
        }
        return {
          title: tx('workspace.sidebar.statusTip.unseenTitle'),
          desc: tx('workspace.sidebar.statusTip.unseenDesc'),
        };
      }
      return null;
    };

    let timer = 0;
    let activeTarget: HTMLElement | null = null;

    const hide = () => {
      window.clearTimeout(timer);
      timer = 0;
      activeTarget = null;
      setStatusTooltip(null);
    };

    const scheduleShow = (target: HTMLElement) => {
      const tip = resolveTip(target);
      if (!tip) return;
      if (activeTarget === target) return;
      window.clearTimeout(timer);
      activeTarget = target;
      timer = window.setTimeout(() => {
        if (!target.isConnected) return;
        const r = target.getBoundingClientRect();
        setStatusTooltip({
          title: tip.title,
          desc: tip.desc,
          anchorEl: target,
          left: r.right + 10,
          top: Math.max(8, r.top + r.height / 2 - 24),
        });
      }, 110);
    };

    const findSignal = (node: EventTarget | null): HTMLElement | null => {
      if (!(node instanceof Element)) return null;
      return node.closest<HTMLElement>('.imp-ws-working, .imp-ws-stopped, .imp-ws-unseen');
    };

    const onMouseOver = (e: MouseEvent) => {
      const sig = findSignal(e.target);
      if (sig && host.contains(sig)) {
        scheduleShow(sig);
      }
    };

    const onMouseOut = (e: MouseEvent) => {
      if (!activeTarget) return;
      const related = e.relatedTarget instanceof Node ? e.relatedTarget : null;
      if (related && activeTarget.contains(related)) return;
      const sig = findSignal(e.target);
      if (sig === activeTarget) {
        hide();
      }
    };

    const onFocusIn = (e: FocusEvent) => {
      const sig = findSignal(e.target);
      if (sig && host.contains(sig) && sig.matches(':focus-visible')) {
        scheduleShow(sig);
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') hide();
    };

    host.addEventListener('mouseover', onMouseOver);
    host.addEventListener('mouseout', onMouseOut);
    host.addEventListener('focusin', onFocusIn);
    host.addEventListener('focusout', hide);
    host.addEventListener('click', hide);
    window.addEventListener('scroll', hide, true);
    window.addEventListener('resize', hide);
    window.addEventListener('keydown', onKeyDown);

    return () => {
      window.clearTimeout(timer);
      host.removeEventListener('mouseover', onMouseOver);
      host.removeEventListener('mouseout', onMouseOut);
      host.removeEventListener('focusin', onFocusIn);
      host.removeEventListener('focusout', hide);
      host.removeEventListener('click', hide);
      window.removeEventListener('scroll', hide, true);
      window.removeEventListener('resize', hide);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  useLayoutEffect(() => {
    if (!statusTooltip || !statusTooltipRef.current || !statusTooltip.anchorEl.isConnected) return;
    const tipEl = statusTooltipRef.current;
    const r = statusTooltip.anchorEl.getBoundingClientRect();
    const w = tipEl.offsetWidth || 240;
    const h = tipEl.offsetHeight || 56;
    let nextLeft: number;
    let nextTop: number;
    if (r.right + w + 14 < window.innerWidth) {
      nextLeft = r.right + 10;
      nextTop = Math.max(8, Math.min(window.innerHeight - h - 8, r.top + r.height / 2 - h / 2));
    } else {
      nextLeft = Math.max(8, Math.min(window.innerWidth - w - 8, r.left + r.width / 2 - w / 2));
      nextTop = r.top > h + 12 ? r.top - h - 7 : r.bottom + 7;
    }
    if (Math.abs(nextLeft - statusTooltip.left) > 0.5 || Math.abs(nextTop - statusTooltip.top) > 0.5) {
      setStatusTooltip((prev) => (prev ? { ...prev, left: nextLeft, top: nextTop } : prev));
    }
  }, [statusTooltip]);

  const prevOpenSearchSignalRef = useRef(openSearchSignal);
  const prevLayoutSearchSignalRef = useRef(layoutSearchSignal);

  useEffect(() => {
    const openInc = openSearchSignal > prevOpenSearchSignalRef.current;
    const layoutInc = layoutSearchSignal > prevLayoutSearchSignalRef.current;
    prevOpenSearchSignalRef.current = openSearchSignal;
    prevLayoutSearchSignalRef.current = layoutSearchSignal;
    if (openInc || layoutInc) {
      setSearchOpen(true);
    }
  }, [openSearchSignal, layoutSearchSignal, setSearchOpen]);

  // Global Cmd/Ctrl+K or Cmd/Ctrl+Shift+F shortcut (handled at shell level when wsLayout is active)
  useEffect(() => {
    if (wsLayout) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const key = e.key.toLowerCase();
      if ((e.metaKey || e.ctrlKey) && ((e.shiftKey && key === 'f') || (!e.shiftKey && key === 'k'))) {
        e.preventDefault();
        setSearchOpen(!searchOpen);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [wsLayout, searchOpen, setSearchOpen]);

  const anyProjectHasAgent = useMemo(() => canAddAnyOrchestra(model.projects), [model.projects]);

  const handleSectionAdd = useCallback(
    (key: WorkspaceSidebarSectionKey) => {
      switch (key) {
        case 'chats':
          onCreateChat(null);
          break;
        case 'projects':
          onCreateProject();
          break;
        case 'automations':
          onCreateAutomation(null);
          break;
        case 'orchestra':
          if (!anyProjectHasAgent) {
            setOrchestraHint(true);
            window.setTimeout(() => setOrchestraHint(false), 3200);
            return;
          }
          onCreateOrchestra(null);
          break;
      }
    },
    [
      anyProjectHasAgent,
      onCreateAutomation,
      onCreateChat,
      onCreateOrchestra,
      onCreateProject,
    ]
  );

  // Search modal projection
  const searchItems: WorkspaceSearchItem[] = useMemo(() => {
    if (!searchOpen) return [];
    return searchWorkspaceItems(searchQuery, model).map((hit) => ({
      id: `${hit.kind}:${hit.id}`,
      name: hit.title,
      kind: hit.kind,
      source: hit.sourceLabel,
    }));
  }, [model, searchOpen, searchQuery]);

  const handleSelectSearchItem = useCallback(
    (item: WorkspaceSearchItem) => {
      const idx = item.id.indexOf(':');
      const rawKind = idx >= 0 ? item.id.slice(0, idx) : item.kind;
      const rawId = idx >= 0 ? item.id.slice(idx + 1) : item.id;
      setSearchOpen(false);
      setSearchQuery('');
      wsLayout?.setIsAtHome(false);
      if (rawKind === 'project') {
        onOpenProjectBoard(rawId);
        return;
      }
      const allItems: WorkspaceSidebarItem[] = [
        ...model.chats,
        ...model.agents,
        ...model.automations,
        ...model.orchestra,
        ...model.projects.flatMap((p) => p.groups.flatMap((g) => g.items)),
      ];
      const match = allItems.find(
        (entry) =>
          entry.id === rawId &&
          (entry.kind === rawKind || Boolean(entry.backingKind && entry.backingKind === rawKind))
      );
      if (match) onSelectItem(match);
    },
    [model, onOpenProjectBoard, onSelectItem, setSearchOpen, wsLayout]
  );

  // Add-to-project modal projection
  const addTargetProject = useMemo(
    () => (addToProjectId ? model.projects.find((p) => p.id === addToProjectId) ?? null : null),
    [addToProjectId, model.projects]
  );

  const assignableExistingRaw = useMemo(() => {
    if (!addTargetProject) return [];
    return listAssignableExistingItems(addTargetProject.id, model, '');
  }, [addTargetProject, model]);

  const addExistingItems: WorkspaceAddExistingItem[] = useMemo(() => {
    return assignableExistingRaw.map((c) => ({
      id: c.id,
      name: c.title,
      kind: c.kind as KitWorkspaceItemKind,
      sourceProjectName: c.currentProjectName,
      sourceProjectId: c.currentProjectId,
    }));
  }, [assignableExistingRaw]);

  // Project access popover projection
  const accessProject = useMemo(
    () => (accessProjectId ? model.projects.find((p) => p.id === accessProjectId) ?? null : null),
    [accessProjectId, model.projects]
  );
  const accessMembers = useMemo<WorkspaceAccessMember[]>(() => {
    if (!accessProject) return [];
    return getProjectMembers ? getProjectMembers(accessProject.id) : [];
  }, [accessProject, getProjectMembers]);

  const projectIds = useMemo(() => model.projects.map((p) => p.id), [model.projects]);

  const allSidebarItemsById = useMemo(() => {
    const map = new Map<string, WorkspaceSidebarItem>();
    for (const item of model.chats) map.set(`${item.kind}:${item.id}`, item);
    for (const item of model.agents) map.set(`${item.kind}:${item.id}`, item);
    for (const item of model.automations) map.set(`${item.kind}:${item.id}`, item);
    for (const item of model.orchestra) map.set(`${item.kind}:${item.id}`, item);
    for (const proj of model.projects) {
      for (const grp of proj.groups) {
        for (const item of grp.items) map.set(`${item.kind}:${item.id}`, item);
      }
    }
    return map;
  }, [model]);

  const visibleItemKeys = useMemo(() => {
    const ordered: string[] = [];
    const sections: WorkspaceSidebarSectionKey[] =
      activeAppMode === 'automations'
        ? ['projects', 'orchestra']
        : activeAppMode === 'routines'
          ? ['projects', 'automations']
          : ['projects', 'chats'];

    for (const sec of sections) {
      if (prefs.closedSections[sec]) continue;
      if (sec === 'projects') {
        for (const proj of model.projects) {
          if (prefs.closedProjects[proj.id]) continue;
          const modeGroups = proj.groups.filter((g) => {
            if (activeAppMode === 'automations') return g.kind === 'orchestra';
            if (activeAppMode === 'routines') return g.kind === 'automation';
            return g.kind === 'chat';
          });
          for (const grp of modeGroups) {
            const grpOpen =
              modeGroups.length === 1 || !prefs.closedGroups[makeProjectGroupKey(proj.id, grp.kind)];
            if (!grpOpen) continue;
            const grpItems =
              grp.kind === 'chat'
                ? (() => {
                    const surfaceGroups = groupChatsBySurfaceSubgroup(grp.items);
                    if (!shouldShowSurfaceSubgroups(surfaceGroups)) return grp.items;
                    return surfaceGroups.flatMap((sg) =>
                      prefs.closedSurfaceSubgroups[makeSurfaceSubgroupKey(`proj-${proj.id}`, sg.surface)]
                        ? []
                        : sg.items
                    );
                  })()
                : grp.items;
            for (const item of grpItems) ordered.push(makeItemKey(item.kind, item.id));
          }
        }
        continue;
      }
      const list =
        sec === 'chats'
          ? (() => {
              const surfaceGroups = groupChatsBySurfaceSubgroup(model.chats);
              if (!shouldShowSurfaceSubgroups(surfaceGroups)) return model.chats;
              return surfaceGroups.flatMap((sg) =>
                prefs.closedSurfaceSubgroups[makeSurfaceSubgroupKey('global', sg.surface)]
                  ? []
                  : sg.items
              );
            })()
          : sec === 'automations'
            ? model.automations
            : model.orchestra;
      for (const item of list) ordered.push(makeItemKey(item.kind, item.id));
    }
    return ordered;
  }, [
    activeAppMode,
    model,
    prefs.closedGroups,
    prefs.closedProjects,
    prefs.closedSections,
    prefs.closedSurfaceSubgroups,
  ]);

  const activeVisibleKey = useMemo(() => {
    for (const key of visibleItemKeys) {
      const item = allSidebarItemsById.get(key);
      if (item && matchesWorkspaceSelection(item, selection)) return key;
    }
    return null;
  }, [allSidebarItemsById, selection, visibleItemKeys]);

  const multiSelectedSet = useMemo(() => new Set(multiSelectedKeys), [multiSelectedKeys]);

  const selectedBulkItems = useMemo(() => {
    const items: WorkspaceSidebarItem[] = [];
    for (const key of multiSelectedKeys) {
      const found = allSidebarItemsById.get(key);
      if (found) items.push(found);
    }
    return items;
  }, [allSidebarItemsById, multiSelectedKeys]);

  const clearMultiSelection = useCallback(() => {
    setMultiSelectedKeys([]);
    setBulkMoveOpen(false);
    setConfirmBulkDelete(false);
  }, []);

  useEffect(() => {
    setMultiSelectedKeys((prev) => pruneSidebarMultiSelect(prev, visibleItemKeys));
  }, [visibleItemKeys]);

  useEffect(() => {
    if (multiSelectedKeys.length === 0) {
      setBulkMoveOpen(false);
      setConfirmBulkDelete(false);
    }
  }, [multiSelectedKeys.length]);

  useEffect(() => {
    if (multiSelectedKeys.length === 0) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        clearMultiSelection();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [clearMultiSelection, multiSelectedKeys.length]);

  const bulkDeletableItems = useMemo(
    () =>
      selectedBulkItems.filter((item) =>
        canDeleteResource(item.access, { isSharedIn: item.isShared })
      ),
    [selectedBulkItems]
  );

  const bulkUnassignableItems = useMemo(
    () =>
      selectedBulkItems.filter((item) => {
        if (!item.projectId) return false;
        const parentProj = model.projects.find((p) => p.id === item.projectId);
        return canUnassignFromProject({
          itemAccess: item.access,
          itemIsShared: item.isShared,
          parentProjectAccess: parentProj?.access,
          parentProjectIsShared: parentProj?.isSharedIn,
        });
      }),
    [model.projects, selectedBulkItems]
  );

  const bulkTargetProjects = useMemo(
    () =>
      model.projects.filter((p) =>
        selectedBulkItems.some(
          (item) =>
            item.projectId !== p.id &&
            canMoveItemToProject({
              itemKind: item.backingKind ?? item.kind,
              itemAccess: item.access,
              itemIsShared: item.isShared,
              targetProjectAccess: p.access,
              targetProjectIsShared: p.isSharedIn,
            })
        )
      ),
    [model.projects, selectedBulkItems]
  );

  const handleBulkMoveToProject = useCallback(
    (targetProjectId: string | null) => {
      if (targetProjectId === null) {
        for (const item of bulkUnassignableItems) {
          onAssignItemToProject(item.backingKind ?? item.kind, item.id, null);
        }
        clearMultiSelection();
        return;
      }
      const targetProj = model.projects.find((p) => p.id === targetProjectId);
      if (!targetProj) return;
      const movedKinds = new Set<WorkspaceItemKind>();
      for (const item of selectedBulkItems) {
        if (item.projectId === targetProjectId) continue;
        const effectiveKind = item.backingKind ?? item.kind;
        const allowed = canMoveItemToProject({
          itemKind: effectiveKind,
          itemAccess: item.access,
          itemIsShared: item.isShared,
          targetProjectAccess: targetProj.access,
          targetProjectIsShared: targetProj.isSharedIn,
        });
        if (!allowed) continue;
        onAssignItemToProject(effectiveKind, item.id, targetProjectId);
        movedKinds.add(item.kind);
      }
      if (movedKinds.size > 0) {
        onUpdatePrefs((prev) => {
          let next = prev;
          for (const k of movedKinds) {
            next = ensureProjectAndGroupOpen(next, targetProjectId, k);
          }
          return next;
        });
      }
      clearMultiSelection();
    },
    [
      bulkUnassignableItems,
      clearMultiSelection,
      model.projects,
      onAssignItemToProject,
      onUpdatePrefs,
      selectedBulkItems,
    ]
  );

  const handleBulkDelete = useCallback(() => {
    for (const item of bulkDeletableItems) {
      onDeleteItem(item);
    }
    clearMultiSelection();
  }, [bulkDeletableItems, clearMultiSelection, onDeleteItem]);

  const executeDropPlan = useCallback(
    (plan: WorkspaceDropPlan | null, targetScopeIds?: readonly string[]) => {
      if (!plan) return;
      if (plan.action === 'reorder-project') {
        const next = reorderIds(projectIds, plan.draggedId, plan.targetId, plan.position);
        if (next) {
          onUpdatePrefs((prev) => updateManualOrder(prev, makeOrderScopeKey({ type: 'projects' }), next));
        }
        return;
      }
      if (plan.action === 'reorder-item') {
        if (!targetScopeIds) return;
        const scopeKey = plan.projectId
          ? makeOrderScopeKey({ type: 'project', projectId: plan.projectId, kind: plan.kind })
          : makeOrderScopeKey({ type: 'global', kind: plan.kind });
        const next = reorderIds(targetScopeIds, plan.draggedId, plan.targetId, plan.position);
        if (next) {
          onUpdatePrefs((prev) => updateManualOrder(prev, scopeKey, next));
        }
        return;
      }
      // move-item-to-project (including unassigning when targetProjectId === null)
      onAssignItemToProject(plan.backingKind ?? plan.kind, plan.draggedId, plan.targetProjectId);
      onUpdatePrefs((prev) => {
        let nextPrefs = plan.targetProjectId
          ? ensureProjectAndGroupOpen(prev, plan.targetProjectId, plan.kind)
          : prev;
        if (plan.anchorItemId && plan.position && targetScopeIds) {
          const targetScopeKey = plan.targetProjectId
            ? makeOrderScopeKey({ type: 'project', projectId: plan.targetProjectId, kind: plan.kind })
            : makeOrderScopeKey({ type: 'global', kind: plan.kind });
          const nextOrder = insertIdRelative(
            targetScopeIds,
            plan.draggedId,
            plan.anchorItemId,
            plan.position
          );
          if (nextOrder) {
            nextPrefs = updateManualOrder(nextPrefs, targetScopeKey, nextOrder);
          }
        }
        return nextPrefs;
      });
    },
    [onAssignItemToProject, onUpdatePrefs, projectIds]
  );

  const canDropInZone = useCallback(
    (targetZoneId: string, dragged: { type: 'item' | 'project'; kind?: string; originZoneId: string }) => {
      if (dragged.type === 'project') return false;
      if (!targetZoneId || targetZoneId === dragged.originZoneId) return false;
      if (targetZoneId.startsWith('project:')) return true;
      if (dragged.kind) {
        const expectedSection = `section:${sectionKeyForItemKind(dragged.kind as WorkspaceItemKind)}`;
        if (targetZoneId === expectedSection) return true;
      }
      return false;
    },
    []
  );

  const handlePointerDropCommit = useCallback(
    (result: WorkspacePointerDropResult) => {
      if (result.dragged.type === 'project') {
        if (result.targetSiblingId && result.targetSiblingId !== result.dragged.id) {
          executeDropPlan({
            action: 'reorder-project',
            draggedId: result.dragged.id,
            targetId: result.targetSiblingId,
            position: result.position,
          });
        }
        return;
      }

      const draggedKind = (result.dragged.kind ?? 'chat') as WorkspaceItemKind;
      const draggedItem = allSidebarItemsById.get(`${draggedKind}:${result.dragged.id}`);
      if (!draggedItem) return;

      if (result.targetZoneId) {
        if (result.targetZoneId.startsWith('project:')) {
          const targetProjectId = result.targetZoneId.slice('project:'.length);
          const targetProject = model.projects.find((p) => p.id === targetProjectId);
          const targetGroup = targetProject?.groups.find((g) => g.kind === draggedItem.kind);
          const targetScopeIds = targetGroup ? targetGroup.items.map((entry) => entry.id) : [];
          executeDropPlan(
            {
              action: 'move-item-to-project',
              kind: draggedItem.kind,
              backingKind: draggedItem.backingKind,
              draggedId: draggedItem.id,
              targetProjectId,
              anchorItemId: result.targetSiblingId ?? undefined,
              position: result.targetSiblingId ? result.position : undefined,
            },
            targetScopeIds
          );
          return;
        }
        if (result.targetZoneId.startsWith('section:')) {
          const secKey = result.targetZoneId.slice('section:'.length);
          const targetList =
            secKey === 'automations'
              ? model.automations
              : secKey === 'orchestra'
                ? model.orchestra
                : model.chats;
          const targetScopeIds = targetList.map((entry) => entry.id);
          executeDropPlan(
            {
              action: 'move-item-to-project',
              kind: draggedItem.kind,
              backingKind: draggedItem.backingKind,
              draggedId: draggedItem.id,
              targetProjectId: null,
              anchorItemId: result.targetSiblingId ?? undefined,
              position: result.targetSiblingId ? result.position : undefined,
            },
            targetScopeIds
          );
        }
        return;
      }

      if (result.targetSiblingId && result.targetSiblingId !== draggedItem.id) {
        const sourceProjectId = draggedItem.projectId ?? null;
        let scopeIds: string[] = [];
        if (sourceProjectId) {
          const proj = model.projects.find((p) => p.id === sourceProjectId);
          const grp = proj?.groups.find((g) => g.kind === draggedItem.kind);
          scopeIds = grp ? grp.items.map((entry) => entry.id) : [];
        } else {
          const list =
            draggedItem.kind === 'automation'
              ? model.automations
              : draggedItem.kind === 'orchestra'
                ? model.orchestra
                : model.chats;
          scopeIds = list.map((entry) => entry.id);
        }
        executeDropPlan(
          {
            action: 'reorder-item',
            kind: draggedItem.kind,
            draggedId: draggedItem.id,
            targetId: result.targetSiblingId,
            projectId: sourceProjectId,
            position: result.position,
          },
          scopeIds
        );
      }
    },
    [allSidebarItemsById, executeDropPlan, model]
  );

  const renderItemRow = (item: WorkspaceSidebarItem, _scopeKey: string, scopeIds: string[]) => {
    const itemKey = makeItemKey(item.kind, item.id);
    const isActive = matchesWorkspaceSelection(item, selection);
    const idxInScope = scopeIds.indexOf(item.id);
    const originZoneId = item.projectId
      ? `project:${item.projectId}`
      : `section:${sectionKeyForItemKind(item.kind)}`;

    const parentProj = item.projectId
      ? model.projects.find((p) => p.id === item.projectId)
      : undefined;
    const canRenameItem = canRenameResource(item.access, { isSharedIn: item.isShared });
    const canShareItem =
      Boolean(onShareItem) &&
      (item.kind === 'chat' || item.kind === 'agent') &&
      canManageResourceShares(item.access, { isSharedIn: item.isShared });
    const canUnassignItem = Boolean(
      item.projectId &&
        canUnassignFromProject({
          itemAccess: item.access,
          itemIsShared: item.isShared,
          parentProjectAccess: parentProj?.access,
          parentProjectIsShared: parentProj?.isSharedIn,
        })
    );
    const canMoveItem = !item.isShared && hasAccessCapability(item.access, 'write', true);
    const canDeleteItem = canDeleteResource(item.access, { isSharedIn: item.isShared });
    const hasAnyItemSetting =
      canRenameItem ||
      canShareItem ||
      canUnassignItem ||
      (canMoveItem && model.projects.length > 0) ||
      canDeleteItem;

    const sharedTooltipSuffix = item.isShared
      ? [
          tx('liveAgents.category.shared'),
          item.ownerLabel || '',
          item.roleBadge ? projectRoleLabel(item.roleBadge) : '',
        ]
          .filter(Boolean)
          .join(' · ')
      : '';

    const effectiveKind = item.backingKind ?? item.kind;
    const rowIcon =
      effectiveKind === 'agent'
        ? item.isLocal
          ? <WorkspaceMonitorIcon size={14} />
          : <WorkspaceCloudIcon size={14} />
        : item.chatCategory === 'cloud_chat'
          ? <WorkspaceCloudIcon size={14} />
          : undefined;
    const authorTooltipSuffix =
      item.kind === 'chat' && item.authorLabel ? item.authorLabel : '';
    const rowTypeTooltip =
      effectiveKind === 'agent'
        ? `${itemTypeTooltip('agent')} · ${
            item.isShared
              ? sharedTooltipSuffix
              : item.isLocal
                ? tx('workspace.sidebar.env_local')
                : tx('workspace.sidebar.env_cloud')
          }${item.waitingQuestion ? ` · ${tx('unifiedSessionsHub.needs_you')}` : ''}`
        : [
            item.chatCategory === 'cloud_chat'
              ? chatCategoryLabel('cloud_chat')
              : itemTypeTooltip(item.kind),
            authorTooltipSuffix,
            sharedTooltipSuffix,
          ]
            .filter(Boolean)
            .join(' · ');
    const rowUnseenTooltip =
      item.signal === 'attention' || item.waitingQuestion
        ? tx('unifiedSessionsHub.needs_you')
        : tx('workspace.sidebar.unseen');

    const isMultiSelected = multiSelectedSet.has(itemKey);
    const rowClassNames = [
      item.signal === 'attention' ? 'ws-4173-signal-attention' : '',
      item.hasDraft ? 'ws-4173-item-has-draft' : '',
      isMultiSelected ? 'ws-4173-item-multi-selected' : '',
    ]
      .filter(Boolean)
      .join(' ') || undefined;
    const rowTooltipWithDraft = item.hasDraft
      ? `${rowTypeTooltip} · ${tx('workspace.sidebar.draft')}`
      : rowTypeTooltip;

    return (
      <WorkspaceItemRow
        key={itemKey}
        id={item.id}
        kind={item.kind}
        icon={rowIcon}
        name={item.title}
        active={isActive}
        status={mapItemStatus(item)}
        working={item.working}
        className={rowClassNames}
        onSelect={() => {
          const pending = pendingModifierClickRef.current;
          pendingModifierClickRef.current = null;
          const isMod =
            Boolean(pending) &&
            pending!.key === itemKey &&
            Date.now() - pending!.at < 1500 &&
            (pending!.shiftKey || pending!.toggleKey);
          if (isMod && pending) {
            const res = applySidebarMultiSelect({
              currentSelected: multiSelectedKeys,
              anchorKey: multiSelectAnchorRef.current,
              activeKey: activeVisibleKey,
              clickedKey: itemKey,
              visibleOrder: visibleItemKeys,
              shiftKey: pending.shiftKey,
              toggleKey: pending.toggleKey,
            });
            setMultiSelectedKeys(res.selectedKeys);
            multiSelectAnchorRef.current = res.anchorKey;
            setConfirmBulkDelete(false);
            return;
          }
          if (multiSelectedKeys.length > 0) {
            clearMultiSelection();
          }
          multiSelectAnchorRef.current = itemKey;
          onSelectItem(item);
        }}
        onOpenSettings={
          hasAnyItemSetting
            ? (e) => {
                e.stopPropagation();
                const anchorEl = e.currentTarget;
                setConfirmDeleteKey(null);
                setSettingsMenu((prev) =>
                  prev?.kind === 'item' && prev.item.kind === item.kind && prev.item.id === item.id
                    ? null
                    : { kind: 'item', item, anchorEl }
                );
              }
            : undefined
        }
        editing={canRenameItem && editingKey === itemKey}
        onStartRename={canRenameItem ? () => setEditingKey(itemKey) : undefined}
        onCommitRename={(nextName) => {
          setEditingKey(null);
          if (!canRenameItem) return;
          const trimmed = nextName.trim();
          if (trimmed && trimmed !== item.title) {
            onRenameItem(item, trimmed);
          }
        }}
        onCancelRename={() => setEditingKey(null)}
        typeTooltip={rowTooltipWithDraft}
        settingsLabel={tx('workspace.sidebar.settings')}
        workingLabel={tx('workspace.sidebar.working')}
        unseenTooltip={rowUnseenTooltip}
        errorTooltip={tx('workspace.sidebar.error')}
        renameLabel={tx('workspace.sidebar.rename')}
        onPointerDown={(e) => {
          if (e.button === 0 && (e.shiftKey || e.metaKey || e.ctrlKey)) {
            if (e.shiftKey) {
              // Prevent accidental browser text-range highlighting during Shift multi-select
              e.preventDefault();
            }
            pendingModifierClickRef.current = {
              key: itemKey,
              shiftKey: e.shiftKey,
              toggleKey: e.metaKey || e.ctrlKey,
              at: Date.now(),
            };
            return;
          }
          pendingModifierClickRef.current = null;
          if (editingKey || !canMoveItem || multiSelectedKeys.length > 0) return;
          startWorkspacePointerDrag({
            event: e,
            rowEl: e.currentTarget,
            unitEl: e.currentTarget,
            scrollContainerEl: sidebarScrollEl,
            item: {
              type: 'item',
              id: item.id,
              kind: item.kind,
              originZoneId,
            },
            canDropInZone,
            onCommit: handlePointerDropCommit,
          });
        }}
        onMoveUp={
          idxInScope > 0
            ? () =>
                executeDropPlan(
                  {
                    action: 'reorder-item',
                    kind: item.kind,
                    draggedId: item.id,
                    targetId: scopeIds[idxInScope - 1],
                    projectId: item.projectId ?? null,
                    position: 'before',
                  },
                  scopeIds
                )
            : undefined
        }
        onMoveDown={
          idxInScope >= 0 && idxInScope < scopeIds.length - 1
            ? () =>
                executeDropPlan(
                  {
                    action: 'reorder-item',
                    kind: item.kind,
                    draggedId: item.id,
                    targetId: scopeIds[idxInScope + 1],
                    projectId: item.projectId ?? null,
                    position: 'after',
                  },
                  scopeIds
                )
            : undefined
        }
        data-testid={`ws-item-${item.kind}-${item.id}`}
      />
    );
  };

  const renderCategorizedChatItems = (
    items: readonly WorkspaceSidebarItem[],
    scopeKey: string,
    scopeIds: string[],
    testIdPrefix: string
  ): React.ReactNode => {
    const grouped = groupChatsBySurfaceSubgroup(items);
    if (!shouldShowSurfaceSubgroups(grouped)) {
      return items.map((item) => renderItemRow(item, scopeKey, scopeIds));
    }
    const orderedIds = grouped.flatMap((g) => g.items.map((entry) => entry.id));
    return grouped.map((group) => {
      const subKey = makeSurfaceSubgroupKey(testIdPrefix, group.surface);
      const isOpen = !prefs.closedSurfaceSubgroups[subKey];
      const label = surfaceSubgroupLabel(group.surface);
      return (
        <React.Fragment key={`${testIdPrefix}:${group.surface}`}>
          <button
            type="button"
            className="ws-4173-surface-group-btn"
            aria-expanded={isOpen}
            aria-label={`${label} (${group.items.length})`}
            data-testid={`ws-surface-group-${testIdPrefix}-${group.surface}`}
            data-open={isOpen ? 'true' : 'false'}
            onClick={() =>
              onUpdatePrefs((prev) => toggleSurfaceSubgroupClosed(prev, testIdPrefix, group.surface))
            }
          >
            <span className="ws-4173-surface-group-chevron" aria-hidden="true">
              {isOpen ? (
                <ChevronDown className="h-3 w-3" />
              ) : (
                <ChevronRight className="h-3 w-3" />
              )}
            </span>
            <span className="ws-4173-chat-cat-divider-icon">
              {renderSurfaceSubgroupIcon(group.surface)}
            </span>
            <span className="ws-4173-chat-cat-divider-label">{label}</span>
            <span className="ws-4173-surface-group-count">{group.items.length}</span>
            <span className="ws-4173-chat-cat-divider-line" aria-hidden="true" />
          </button>
          {isOpen && group.items.map((item) => renderItemRow(item, scopeKey, orderedIds))}
        </React.Fragment>
      );
    });
  };

  return (
    <div
      ref={sidebarHostRef}
      className="flex flex-col h-full min-h-0 w-full ws-4173-sidebar-root"
      style={
        {
          '--ws4173-draft-label': JSON.stringify(tx('workspace.sidebar.draft')),
        } as React.CSSProperties
      }
      data-app-mode={activeAppMode}
      data-testid="desktop-workspace-sidebar"
    >
      {!wsLayout && (
        <WorkspaceSidebarHeader
          searchLabel={tx('workspace.sidebar.search')}
          searchTooltip={tx('workspace.sidebar.search')}
          onSearch={() => setSearchOpen(true)}
          data-testid="ws-sidebar-header"
        />
      )}

      {orchestraHint && (
        <div
          role="status"
          data-testid="ws-orchestra-needs-agent-hint"
          className="px-3 py-1.5 text-2xs text-muted"
        >
          {tx('workspace.sidebar.orchestra_needs_agent')}
        </div>
      )}

      {selectedBulkItems.length > 0 && (
        <div
          role="toolbar"
          aria-label={tx('workspace.sidebar.bulk.toolbar_aria')}
          data-testid="ws-sidebar-bulk-bar"
          className="ws-4173-bulk-bar"
        >
          <div className="ws-4173-bulk-bar-top">
            <span className="ws-4173-bulk-count" data-testid="ws-bulk-selected-count">
              {tx('workspace.sidebar.bulk.selected', { count: selectedBulkItems.length })}
            </span>
            <Button
              variant="ghost"
              size="xs"
              data-testid="ws-bulk-clear-btn"
              aria-label={tx('workspace.sidebar.bulk.clear')}
              title={tx('workspace.sidebar.bulk.clear')}
              onClick={clearMultiSelection}
            >
              <X className="h-3.5 w-3.5 shrink-0" />
            </Button>
          </div>
          <div className="ws-4173-bulk-actions">
            {(bulkTargetProjects.length > 0 || bulkUnassignableItems.length > 0) && (
              <Button
                ref={bulkMoveAnchorRef}
                variant="secondary"
                size="xs"
                data-testid="ws-bulk-move-btn"
                onClick={() => {
                  setConfirmBulkDelete(false);
                  setBulkMoveOpen((v) => !v);
                }}
              >
                <Folder className="h-3.5 w-3.5 shrink-0" />
                <span>{tx('workspace.sidebar.bulk.move')}</span>
              </Button>
            )}
            {bulkDeletableItems.length > 0 &&
              (confirmBulkDelete ? (
                <>
                  <Button
                    variant="danger"
                    size="xs"
                    data-testid="ws-bulk-delete-confirm-btn"
                    onClick={handleBulkDelete}
                  >
                    <Trash2 className="h-3.5 w-3.5 shrink-0" />
                    <span>
                      {tx('workspace.sidebar.bulk.confirm_delete', {
                        count: bulkDeletableItems.length,
                      })}
                    </span>
                  </Button>
                  <Button
                    variant="ghost"
                    size="xs"
                    data-testid="ws-bulk-delete-cancel-btn"
                    onClick={() => setConfirmBulkDelete(false)}
                  >
                    {tx('conversationsView.cancel')}
                  </Button>
                </>
              ) : (
                <Button
                  variant="ghost"
                  size="xs"
                  className="text-danger"
                  data-testid="ws-bulk-delete-btn"
                  onClick={() => {
                    setBulkMoveOpen(false);
                    setConfirmBulkDelete(true);
                  }}
                >
                  <Trash2 className="h-3.5 w-3.5 shrink-0" />
                  <span>{tx('workspace.sidebar.bulk.delete')}</span>
                </Button>
              ))}
          </div>
          <PortalPopover
            open={bulkMoveOpen}
            anchorRef={bulkMoveAnchorRef}
            onOpenChange={setBulkMoveOpen}
            align="start"
            widthClass="w-56"
            testId="ws-bulk-move-popover"
          >
            <div className="p-1.5 flex flex-col gap-0.5">
              <div className="px-2 py-0.5 text-2xs font-medium text-muted">
                {tx('workspace.sidebar.bulk.move_title')}
              </div>
              {bulkUnassignableItems.length > 0 && (
                <Button
                  variant="ghost"
                  size="xs"
                  fullWidth
                  className="justify-start"
                  data-testid="ws-bulk-move-unassign"
                  onClick={() => handleBulkMoveToProject(null)}
                >
                  <FolderMinus className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">
                    {tx('workspace.sidebar.bulk.remove_from_project')}
                  </span>
                </Button>
              )}
              {bulkTargetProjects.map((p) => (
                <Button
                  key={p.id}
                  variant="ghost"
                  size="xs"
                  fullWidth
                  className="justify-start"
                  data-testid={`ws-bulk-move-project-${p.id}`}
                  onClick={() => handleBulkMoveToProject(p.id)}
                >
                  <Folder className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">{p.name}</span>
                </Button>
              ))}
              {bulkTargetProjects.length === 0 && bulkUnassignableItems.length === 0 && (
                <div className="px-2 py-1 text-2xs text-muted">
                  {tx('workspace.sidebar.bulk.no_projects')}
                </div>
              )}
            </div>
          </PortalPopover>
        </div>
      )}

      <WorkspaceSidebarScroll data-testid="ws-sidebar-scroll">
        <div className="ws-4173-sidebar-scroll-content">
        {(() => {
          const visibleSections: WorkspaceSidebarSectionKey[] =
            activeAppMode === 'automations'
              ? ['projects', 'orchestra']
              : activeAppMode === 'routines'
                ? ['projects', 'automations']
                : ['projects', 'chats'];

          return visibleSections.map((sectionKey, sectionIdx) => {
            const isOpen = !prefs.closedSections[sectionKey];
            const showDivider = sectionIdx > 0;

          if (sectionKey === 'projects') {
            return (
              <WorkspaceSidebarSection
                key="projects"
                id="projects"
                title={sectionTitle('projects')}
                open={isOpen}
                divider={showDivider}
                onToggle={() => onUpdatePrefs((prev) => toggleSectionClosed(prev, 'projects'))}
                onAdd={() => handleSectionAdd('projects')}
                addLabel={sectionAddLabel('projects')}
                emptyLabel={
                  model.projects.length === 0 ? tx('workspace.sidebar.empty_projects') : undefined
                }
                data-testid="ws-section-projects"
              >
                {model.projects.map((proj, projIdx) => {
                  const projOpen = !prefs.closedProjects[proj.id];
                  const projKey = `project:${proj.id}`;
                  const boardActive =
                    selection?.kind === 'project_board' &&
                    (selection.id === proj.id || selection.projectId === proj.id);

                  const canRenameProj = hasAccessCapability(proj.access, 'rename', true);
                  const canAddToProj =
                    hasAccessCapability(proj.access, 'write', true) ||
                    hasAccessCapability(proj.access, 'invite_agent', true);
                  const effectiveAccessCount =
                    proj.memberCount > 0 ? proj.memberCount : proj.isSharedIn ? 2 : undefined;
                  const projSharedMeta = proj.isSharedIn
                    ? [
                        tx('liveAgents.category.shared'),
                        proj.ownerLabel || '',
                        proj.role && proj.role !== 'owner' ? projectRoleLabel(proj.role) : '',
                      ]
                        .filter(Boolean)
                        .join(' · ')
                    : '';
                  const projAccessTooltip = projSharedMeta
                    ? proj.memberCount > 0
                      ? `${projSharedMeta} · ${tx('workspace.sidebar.access_shared', { count: proj.memberCount })}`
                      : projSharedMeta
                    : proj.memberCount > 0
                      ? tx('workspace.sidebar.access_shared', { count: proj.memberCount })
                      : undefined;

                  return (
                    <WorkspaceProjectRow
                      key={proj.id}
                      id={proj.id}
                      dropZoneId={`project:${proj.id}`}
                      name={proj.name}
                      open={projOpen}
                      onToggle={() => onUpdatePrefs((prev) => toggleProjectClosed(prev, proj.id))}
                      environment={proj.connection}
                      environmentTooltip={
                        proj.connection === 'local'
                          ? tx('workspace.sidebar.env_local')
                          : proj.connection === 'cloud'
                            ? tx('workspace.sidebar.env_cloud')
                            : undefined
                      }
                      accessCount={effectiveAccessCount}
                      accessTooltip={projAccessTooltip}
                      onOpenAccess={
                        effectiveAccessCount
                          ? (e) => {
                              e.stopPropagation();
                              setAccessProjectId(proj.id);
                            }
                          : undefined
                      }
                      boardActive={boardActive}
                      onOpenBoard={(e) => {
                        e.stopPropagation();
                        onOpenProjectBoard(proj.id);
                      }}
                      onOpenSettings={(e) => {
                        e.stopPropagation();
                        const anchorEl = e.currentTarget;
                        setConfirmDeleteKey(null);
                        setSettingsMenu((prev) =>
                          prev?.kind === 'project' && prev.project.id === proj.id
                            ? null
                            : { kind: 'project', project: proj, anchorEl }
                        );
                      }}
                      onAdd={
                        canAddToProj
                          ? (e) => {
                              e.stopPropagation();
                              setAddToProjectId(proj.id);
                            }
                          : undefined
                      }
                      editing={canRenameProj && editingKey === projKey}
                      onStartRename={canRenameProj ? () => setEditingKey(projKey) : undefined}
                      onCommitRename={(nextName) => {
                        setEditingKey(null);
                        if (!canRenameProj) return;
                        const trimmed = nextName.trim();
                        if (trimmed && trimmed !== proj.name) {
                          onRenameProject(proj.id, trimmed);
                        }
                      }}
                      onCancelRename={() => setEditingKey(null)}
                      boardLabel={tx('workspace.sidebar.board')}
                      settingsLabel={tx('workspace.sidebar.settings')}
                      addLabel={tx('workspace.sidebar.add_to_project')}
                      renameLabel={tx('workspace.sidebar.rename')}
                      onPointerDown={(e) => {
                        if (editingKey) return;
                        const rowEl = e.currentTarget;
                        const unitEl =
                          (rowEl.closest('.imp-ws-project-block') as HTMLElement | null) || rowEl;
                        startWorkspacePointerDrag({
                          event: e,
                          rowEl,
                          unitEl,
                          scrollContainerEl: sidebarScrollEl,
                          item: {
                            type: 'project',
                            id: proj.id,
                            originZoneId: 'projects-list',
                          },
                          canDropInZone,
                          onCommit: handlePointerDropCommit,
                        });
                      }}
                      onMoveUp={
                        projIdx > 0
                          ? () =>
                              executeDropPlan({
                                action: 'reorder-project',
                                draggedId: proj.id,
                                targetId: projectIds[projIdx - 1],
                                position: 'before',
                              })
                          : undefined
                      }
                      onMoveDown={
                        projIdx < projectIds.length - 1
                          ? () =>
                              executeDropPlan({
                                action: 'reorder-project',
                                draggedId: proj.id,
                                targetId: projectIds[projIdx + 1],
                                position: 'after',
                              })
                          : undefined
                      }
                      data-testid={`ws-project-${proj.id}`}
                    >
                      {(() => {
                        const modeGroups = proj.groups.filter((g) => {
                          if (activeAppMode === 'automations') return g.kind === 'orchestra';
                          if (activeAppMode === 'routines') return g.kind === 'automation';
                          return g.kind === 'chat';
                        });
                        if (modeGroups.length === 1) {
                          const group = modeGroups[0];
                          const scopeKey = makeOrderScopeKey({
                            type: 'project',
                            projectId: proj.id,
                            kind: group.kind,
                          });
                          const scopeIds = group.items.map((entry) => entry.id);
                          return group.kind === 'chat'
                            ? renderCategorizedChatItems(group.items, scopeKey, scopeIds, `proj-${proj.id}`)
                            : group.items.map((item) => renderItemRow(item, scopeKey, scopeIds));
                        }
                        return modeGroups.map((group) => {
                          const groupKey = makeProjectGroupKey(proj.id, group.kind);
                          const groupOpen = !prefs.closedGroups[groupKey];
                          const scopeKey = makeOrderScopeKey({
                            type: 'project',
                            projectId: proj.id,
                            kind: group.kind,
                          });
                          const scopeIds = group.items.map((entry) => entry.id);

                          return (
                            <React.Fragment key={groupKey}>
                              <WorkspaceSubgroupHeader
                                label={subgroupLabel(group.kind)}
                                open={groupOpen}
                                onClick={() =>
                                  onUpdatePrefs((prev) =>
                                    toggleProjectGroupClosed(prev, proj.id, group.kind)
                                  )
                                }
                                data-testid={`ws-subgroup-${proj.id}-${group.kind}`}
                              />
                              {groupOpen &&
                                (group.kind === 'chat'
                                  ? renderCategorizedChatItems(group.items, scopeKey, scopeIds, `proj-${proj.id}`)
                                  : group.items.map((item) => renderItemRow(item, scopeKey, scopeIds)))}
                            </React.Fragment>
                          );
                        });
                      })()}
                    </WorkspaceProjectRow>
                  );
                })}
              </WorkspaceSidebarSection>
            );
          }

          const items =
            sectionKey === 'chats'
              ? model.chats
              : sectionKey === 'automations'
                ? model.automations
                : model.orchestra;
          const kind: WorkspaceItemKind =
            sectionKey === 'chats'
              ? 'chat'
              : sectionKey === 'automations'
                ? 'automation'
                : 'orchestra';
          const scopeKey = makeOrderScopeKey({ type: 'global', kind });
          const scopeIds = items.map((entry) => entry.id);

          return (
            <WorkspaceSidebarSection
              key={sectionKey}
              id={sectionKey}
              dropZoneId={`section:${sectionKey}`}
              title={sectionTitle(sectionKey)}
              open={isOpen}
              divider={showDivider}
              onToggle={() => onUpdatePrefs((prev) => toggleSectionClosed(prev, sectionKey))}
              onAdd={() => handleSectionAdd(sectionKey)}
              addLabel={sectionAddLabel(sectionKey)}
              emptyLabel={items.length === 0 ? tx('workspace.sidebar.empty_section') : undefined}
              data-testid={`ws-section-${sectionKey}`}
            >
              {sectionKey === 'chats'
                ? renderCategorizedChatItems(items, scopeKey, scopeIds, 'global')
                : items.map((item) => renderItemRow(item, scopeKey, scopeIds))}
            </WorkspaceSidebarSection>
          );
          });
        })()}
        </div>
      </WorkspaceSidebarScroll>

      {/* Workspace Search Modal (portaled to document.body so it works from Home / collapsed sidebar too) */}
      {typeof document !== 'undefined'
        ? createPortal(
            <WorkspaceSearchModal
              open={searchOpen}
              onClose={() => {
                setSearchOpen(false);
                setSearchQuery('');
              }}
              title={tx('workspace.sidebar.search')}
              placeholder={tx('workspace.sidebar.search_placeholder')}
              query={searchQuery}
              onQueryChange={setSearchQuery}
              items={searchItems}
              onSelectItem={handleSelectSearchItem}
              emptyLabel={tx('workspace.sidebar.search_empty')}
              noMatchesLabel={tx('workspace.sidebar.search_no_matches')}
              closeLabel={tx('localAgentPane.close')}
              data-testid="ws-search-modal"
            />,
            document.body
          )
        : null}

      {/* Add to Project Modal (Create new + Add existing with Orchestra hasAgent gate) */}
      <WorkspaceAddToProjectModal
        open={Boolean(addTargetProject)}
        onClose={() => setAddToProjectId(null)}
        projectName={addTargetProject?.name || ''}
        canAddOrchestra={Boolean(addTargetProject?.hasAgent)}
        orchestraDisabledReason={tx('workspace.sidebar.orchestra_needs_agent')}
        onCreateNew={(kind) => {
          if (!addTargetProject) return;
          const pid = addTargetProject.id;
          setAddToProjectId(null);
          if (kind === 'chat') onCreateChat(pid);
          else if (kind === 'agent') onCreateAgent(pid);
          else if (kind === 'automation') onCreateAutomation(pid);
          else if (kind === 'orchestra') onCreateOrchestra(pid);
        }}
        existingItems={addExistingItems}
        onAssignExisting={(item) => {
          if (!addTargetProject) return;
          const pid = addTargetProject.id;
          const matched = assignableExistingRaw.find(
            (c) => c.id === item.id && c.kind === item.kind
          );
          setAddToProjectId(null);
          onAssignItemToProject(
            matched?.backingKind ?? (item.kind as WorkspaceItemKind),
            item.id,
            pid
          );
        }}
        title={tx('workspace.sidebar.add_to_project')}
        newChatLabel={tx('workspace.sidebar.add_chat')}
        newAgentLabel={tx('workspace.sidebar.add_agent')}
        newAutomationLabel={tx('workspace.sidebar.add_automation')}
        newOrchestraLabel={tx('workspace.sidebar.add_orchestra')}
        addExistingHeading={tx('workspace.sidebar.add_existing_heading')}
        searchPlaceholder={tx('workspace.sidebar.search_placeholder')}
        noMatchesLabel={tx('workspace.sidebar.search_no_matches')}
        noItemsLabel={tx('workspace.sidebar.empty_section')}
        unassignedLabel={tx('workspace.sidebar.unassigned')}
        confirmMoveTitle={tx('workspace.sidebar.move_confirm_title')}
        moveConfirmLabel={tx('workspace.sidebar.move_confirm_btn')}
        backLabel={tx('workspace.sidebar.back')}
        closeLabel={tx('localAgentPane.close')}
        data-testid="ws-add-to-project-modal"
      />

      {/* Project Access Popover */}
      <WorkspaceProjectAccessPopover
        open={Boolean(accessProject)}
        onClose={() => setAccessProjectId(null)}
        projectName={accessProject?.name || ''}
        members={accessMembers}
        title={tx('workspace.sidebar.project_access_title')}
        emptyLabel={tx('workspace.sidebar.project_access_empty')}
        closeLabel={tx('localAgentPane.close')}
        footer={
          accessProject &&
          onShareProject &&
          hasAccessCapability(accessProject.access, 'manage_shares', true) ? (
            <Button
              size="xs"
              variant="primary"
              fullWidth
              onClick={() => {
                const pid = accessProject.id;
                setAccessProjectId(null);
                onShareProject(pid);
              }}
            >
              <Share2 className="h-3.5 w-3.5" />
              <span>{tx('workspace.sidebar.manage_access')}</span>
            </Button>
          ) : undefined
        }
        data-testid="ws-project-access-popover"
      />

      {/* Contextual Settings Popover (Project or Item) */}
      <PortalPopover
        open={Boolean(settingsMenu)}
        anchorRef={settingsAnchorRef}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) {
            setSettingsMenu(null);
            setConfirmDeleteKey(null);
          }
        }}
        align="end"
        widthClass="w-56"
        testId="ws-sidebar-settings-popover"
      >
        <div className="p-1.5 flex flex-col gap-0.5">
        {settingsMenu?.kind === 'project' && (() => {
          const proj = settingsMenu.project;
          const canRename = canRenameResource(proj.access, { isSharedIn: proj.isSharedIn });
          const canManageShares = canManageResourceShares(proj.access, {
            isSharedIn: proj.isSharedIn,
          });
          const canDelete = canDeleteResource(proj.access, { isSharedIn: proj.isSharedIn });
          return (
          <>
            {proj.isSharedIn && (
              <div className="px-2 py-1 text-2xs text-muted border-b divide-hairline mb-0.5 flex flex-wrap items-center gap-1">
                <Users className="h-3 w-3 shrink-0" />
                <span className="font-medium text-body">{tx('liveAgents.category.shared')}</span>
                {proj.ownerLabel && <span className="truncate">· {proj.ownerLabel}</span>}
                {proj.role && proj.role !== 'owner' && (
                  <span className="text-subtle">· {projectRoleLabel(proj.role)}</span>
                )}
              </div>
            )}
            <Button
              variant="ghost"
              size="xs"
              fullWidth
              className="justify-start"
              onClick={() => {
                const pid = proj.id;
                setSettingsMenu(null);
                onOpenProjectBoard(pid);
              }}
            >
              <LayoutDashboard className="h-3.5 w-3.5 shrink-0" />
              <span>{tx('workspace.sidebar.board')}</span>
            </Button>
            {canRename && (
              <Button
                variant="ghost"
                size="xs"
                fullWidth
                className="justify-start"
                onClick={() => {
                  const pid = proj.id;
                  setSettingsMenu(null);
                  setEditingKey(`project:${pid}`);
                }}
              >
                <Pencil className="h-3.5 w-3.5 shrink-0" />
                <span>{tx('workspace.sidebar.rename')}</span>
              </Button>
            )}
            {onShareProject && canManageShares && (
              <Button
                variant="ghost"
                size="xs"
                fullWidth
                className="justify-start"
                onClick={() => {
                  const pid = proj.id;
                  setSettingsMenu(null);
                  onShareProject(pid);
                }}
              >
                <Share2 className="h-3.5 w-3.5 shrink-0" />
                <span>{tx('conversationsView.share')}</span>
              </Button>
            )}
            {canDelete && (confirmDeleteKey === `project:${proj.id}` ? (
              <div className="flex items-center gap-1 pt-1">
                <Button
                  variant="danger"
                  size="xs"
                  fullWidth
                  onClick={() => {
                    const pid = proj.id;
                    setSettingsMenu(null);
                    setConfirmDeleteKey(null);
                    onDeleteProject(pid);
                  }}
                >
                  {tx('auto.delete')}
                </Button>
                <Button
                  variant="ghost"
                  size="xs"
                  onClick={() => setConfirmDeleteKey(null)}
                >
                  {tx('conversationsView.cancel')}
                </Button>
              </div>
            ) : (
              <Button
                variant="ghost"
                size="xs"
                fullWidth
                className="justify-start text-danger"
                onClick={() => setConfirmDeleteKey(`project:${proj.id}`)}
              >
                <Trash2 className="h-3.5 w-3.5 shrink-0" />
                <span>{tx('auto.delete')}</span>
              </Button>
            ))}
          </>
          );
        })()}

        {settingsMenu?.kind === 'item' && (() => {
          const item = settingsMenu.item;
          const itemKey = makeItemKey(item.kind, item.id);
          const effectiveKind = item.backingKind ?? item.kind;
          const parentProj = item.projectId
            ? model.projects.find((p) => p.id === item.projectId)
            : undefined;
          const canRename = canRenameResource(item.access, { isSharedIn: item.isShared });
          const canManageShares = canManageResourceShares(item.access, {
            isSharedIn: item.isShared,
          });
          const canUnassign = Boolean(
            item.projectId &&
              canUnassignFromProject({
                itemAccess: item.access,
                itemIsShared: item.isShared,
                parentProjectAccess: parentProj?.access,
                parentProjectIsShared: parentProj?.isSharedIn,
              })
          );
          const canDelete = canDeleteResource(item.access, { isSharedIn: item.isShared });
          const movableProjects = model.projects.filter(
            (p) =>
              p.id !== item.projectId &&
              canMoveItemToProject({
                itemKind: effectiveKind,
                itemAccess: item.access,
                itemIsShared: item.isShared,
                targetProjectAccess: p.access,
                targetProjectIsShared: p.isSharedIn,
              })
          );
          return (
            <>
              {item.isShared && (
                <div className="px-2 py-1 text-2xs text-muted border-b divide-hairline mb-0.5 flex flex-wrap items-center gap-1">
                  <Users className="h-3 w-3 shrink-0" />
                  <span className="font-medium text-body">{tx('liveAgents.category.shared')}</span>
                  {item.ownerLabel && <span className="truncate">· {item.ownerLabel}</span>}
                  {item.roleBadge && (
                    <span className="text-subtle">· {projectRoleLabel(item.roleBadge)}</span>
                  )}
                </div>
              )}
              {canRename && (
                <Button
                  variant="ghost"
                  size="xs"
                  fullWidth
                  className="justify-start"
                  onClick={() => {
                    setSettingsMenu(null);
                    setEditingKey(itemKey);
                  }}
                >
                  <Pencil className="h-3.5 w-3.5 shrink-0" />
                  <span>{tx('workspace.sidebar.rename')}</span>
                </Button>
              )}
              {onShareItem && canManageShares && (item.kind === 'chat' || item.kind === 'agent') && (() => {
                const shareDisabled = effectiveKind === 'agent' && item.cloudId === null;
                const disabledHint = shareDisabled ? tx('conversationsView.agent_sync_required_for_share') : undefined;
                return (
                  <Button
                    variant="ghost"
                    size="xs"
                    fullWidth
                    disabled={shareDisabled}
                    title={disabledHint}
                    className="justify-start"
                    onClick={() => {
                      if (shareDisabled) return;
                      setSettingsMenu(null);
                      onShareItem(item);
                    }}
                  >
                    <Share2 className="h-3.5 w-3.5 shrink-0" />
                    <span>{tx('conversationsView.share')}</span>
                  </Button>
                );
              })()}
              {(canUnassign || movableProjects.length > 0) && (
                <div className="pt-1 mt-1 border-t divide-hairline flex flex-col gap-0.5">
                  <div className="px-2 py-0.5 text-2xs font-medium text-muted">
                    {tx('workspace.sidebar.move_to_project')}
                  </div>
                  {canUnassign && item.projectId && (
                    <Button
                      variant="ghost"
                      size="xs"
                      fullWidth
                      className="justify-start"
                      onClick={() => {
                        setSettingsMenu(null);
                        onAssignItemToProject(effectiveKind, item.id, null);
                      }}
                    >
                      <FolderMinus className="h-3.5 w-3.5 shrink-0" />
                      <span className="truncate">{tx('workspace.sidebar.remove_from_project')}</span>
                    </Button>
                  )}
                  {movableProjects.map((p) => (
                    <Button
                      key={p.id}
                      variant="ghost"
                      size="xs"
                      fullWidth
                      className="justify-start"
                      onClick={() => {
                        setSettingsMenu(null);
                        onAssignItemToProject(effectiveKind, item.id, p.id);
                      }}
                    >
                      <Folder className="h-3.5 w-3.5 shrink-0" />
                      <span className="truncate">{p.name}</span>
                    </Button>
                  ))}
                </div>
              )}
              {canDelete && (confirmDeleteKey === itemKey ? (
                <div className="flex items-center gap-1 pt-1 mt-1 border-t divide-hairline">
                  <Button
                    variant="danger"
                    size="xs"
                    fullWidth
                    onClick={() => {
                      setSettingsMenu(null);
                      setConfirmDeleteKey(null);
                      onDeleteItem(item);
                    }}
                  >
                    {tx('auto.delete')}
                  </Button>
                  <Button
                    variant="ghost"
                    size="xs"
                    onClick={() => setConfirmDeleteKey(null)}
                  >
                    {tx('conversationsView.cancel')}
                  </Button>
                </div>
              ) : (
                <Button
                  variant="ghost"
                  size="xs"
                  fullWidth
                  className="justify-start text-danger mt-1"
                  onClick={() => setConfirmDeleteKey(itemKey)}
                >
                  <Trash2 className="h-3.5 w-3.5 shrink-0" />
                  <span>{tx('auto.delete')}</span>
                </Button>
              ))}
            </>
          );
        })()}
        </div>
      </PortalPopover>

      {statusTooltip &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={statusTooltipRef}
            className="ws-4173-status-tooltip"
            role="tooltip"
            data-testid="ws-4173-status-tooltip"
            style={{ left: `${statusTooltip.left}px`, top: `${statusTooltip.top}px` }}
          >
            <span className="ws-4173-status-tooltip-title">{statusTooltip.title}</span>
            <span className="ws-4173-status-tooltip-desc">{statusTooltip.desc}</span>
          </div>,
          document.body
        )}
    </div>
  );
};
