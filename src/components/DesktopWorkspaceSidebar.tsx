import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Bot,
  Folder,
  FolderMinus,
  LayoutDashboard,
  Pencil,
  Share2,
  Trash2,
  Users,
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
  type WorkspaceAccessMember,
  type WorkspaceAddExistingItem,
  type WorkspaceDropPosition,
  type WorkspaceItemKind as KitWorkspaceItemKind,
  type WorkspaceItemStatus,
  type WorkspaceSearchItem,
} from '@imperal/ui-kit/workspace';
import { Button } from '@imperal/ui-kit/controls';
import { PortalPopover } from './PortalPopover';
import {
  WORKSPACE_SIDEBAR_SECTIONS,
  canAddAnyOrchestra,
  ensureProjectAndGroupOpen,
  insertIdRelative,
  makeItemKey,
  makeOrderScopeKey,
  makeProjectGroupKey,
  matchesWorkspaceSelection,
  reorderIds,
  resolveWorkspaceDropPlan,
  toggleProjectClosed,
  toggleProjectGroupClosed,
  toggleSectionClosed,
  updateManualOrder,
  type WorkspaceDragPayload,
  type WorkspaceDropPlan,
  type WorkspaceItemKind,
  type WorkspaceSelection,
  type WorkspaceSidebarItem,
  type WorkspaceSidebarModel,
  type WorkspaceSidebarPrefs,
  type WorkspaceSidebarProject,
  type WorkspaceSidebarSectionKey,
} from '../lib/workspaceSidebarState';
import {
  listAssignableExistingItems,
  searchWorkspaceItems,
} from '../lib/workspaceSidebarAdapter';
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

type DropIndicatorState =
  | { target: 'project'; id: string; position: WorkspaceDropPosition }
  | { target: 'item'; scopeKey: string; id: string; position: WorkspaceDropPosition }
  | { target: 'section'; sectionKey: WorkspaceSidebarSectionKey }
  | null;

type SettingsMenuState =
  | { kind: 'project'; project: WorkspaceSidebarProject; anchorEl: HTMLElement }
  | { kind: 'item'; item: WorkspaceSidebarItem; anchorEl: HTMLElement }
  | null;

function mapItemStatus(item: WorkspaceSidebarItem): WorkspaceItemStatus {
  if (item.signal === 'error') return 'error';
  if (item.signal === 'unseen') return 'unseen';
  if (item.working) return 'working';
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
  onStartNew,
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
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [addToProjectId, setAddToProjectId] = useState<string | null>(null);
  const [accessProjectId, setAccessProjectId] = useState<string | null>(null);
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [settingsMenu, setSettingsMenu] = useState<SettingsMenuState>(null);
  const settingsAnchorRef = useRef<HTMLElement | null>(null);
  settingsAnchorRef.current = settingsMenu?.anchorEl ?? null;
  const [confirmDeleteKey, setConfirmDeleteKey] = useState<string | null>(null);
  const [orchestraHint, setOrchestraHint] = useState(false);

  // Drag-and-drop state: supports same-scope reorder, drop into project ('inside'),
  // cross-project/global move at exact position, and unassign by dropping onto global section.
  const [dragPayload, setDragPayload] = useState<WorkspaceDragPayload | null>(null);
  const [dropIndicator, setDropIndicator] = useState<DropIndicatorState>(null);

  const clearDragState = useCallback(() => {
    setDragPayload(null);
    setDropIndicator(null);
  }, []);

  useEffect(() => {
    if (openSearchSignal > 0) {
      setSearchOpen(true);
    }
  }, [openSearchSignal]);

  // Global Cmd/Ctrl+F or Cmd/Ctrl+Shift+K shortcut for workspace search when sidebar is mounted
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        setSearchOpen(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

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
      const match = allItems.find((entry) => entry.kind === rawKind && entry.id === rawId);
      if (match) onSelectItem(match);
    },
    [model, onOpenProjectBoard, onSelectItem]
  );

  // Add-to-project modal projection
  const addTargetProject = useMemo(
    () => (addToProjectId ? model.projects.find((p) => p.id === addToProjectId) ?? null : null),
    [addToProjectId, model.projects]
  );

  const addExistingItems: WorkspaceAddExistingItem[] = useMemo(() => {
    if (!addTargetProject) return [];
    return listAssignableExistingItems(addTargetProject.id, model, '').map((c) => ({
      id: c.id,
      name: c.title,
      kind: c.kind as KitWorkspaceItemKind,
      sourceProjectName: c.currentProjectName,
      sourceProjectId: c.currentProjectId,
    }));
  }, [addTargetProject, model]);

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

  // DnD helpers (same-scope reorder + intuitive cross-project/global move without visual noise)
  const computeDropPos = (e: React.DragEvent<HTMLDivElement>): 'before' | 'after' => {
    const rect = e.currentTarget.getBoundingClientRect();
    return e.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
  };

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
      onAssignItemToProject(plan.kind, plan.draggedId, plan.targetProjectId);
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

  const renderItemRow = (item: WorkspaceSidebarItem, scopeKey: string, scopeIds: string[]) => {
    const itemKey = makeItemKey(item.kind, item.id);
    const isActive = matchesWorkspaceSelection(item, selection);
    const isDragging =
      dragPayload?.type === 'item' &&
      dragPayload.kind === item.kind &&
      dragPayload.id === item.id;
    const rowDropPos: WorkspaceDropPosition =
      dropIndicator?.target === 'item' &&
      dropIndicator.scopeKey === scopeKey &&
      dropIndicator.id === item.id
        ? dropIndicator.position
        : null;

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

    const rowIcon =
      item.kind === 'agent' ? (
        <span
          className="relative inline-flex h-4 w-4 items-center justify-center"
          data-testid={`workspace-agent-badge-${item.id}`}
          data-agent-env={item.isShared ? 'shared' : item.isLocal ? 'local' : 'cloud'}
        >
          <Bot size={14} className="shrink-0" />
          <span
            className="ws-agent-env-badge absolute -bottom-0.5 -right-1 flex h-2.5 w-2.5 items-center justify-center"
            aria-hidden="true"
          >
            {item.isShared ? (
              <Users size={8} />
            ) : item.isLocal ? (
              <WorkspaceMonitorIcon size={8} />
            ) : (
              <WorkspaceCloudIcon size={8} />
            )}
          </span>
        </span>
      ) : undefined;
    const authorTooltipSuffix =
      item.kind === 'chat' && item.authorLabel ? item.authorLabel : '';
    const rowTypeTooltip =
      item.kind === 'agent'
        ? `${itemTypeTooltip('agent')} · ${
            item.isShared
              ? sharedTooltipSuffix
              : item.isLocal
                ? tx('workspace.sidebar.env_local')
                : tx('workspace.sidebar.env_cloud')
          }${item.waitingQuestion ? ` · ${tx('unifiedSessionsHub.needs_you')}` : ''}`
        : [itemTypeTooltip(item.kind), authorTooltipSuffix, sharedTooltipSuffix]
            .filter(Boolean)
            .join(' · ');
    const rowUnseenTooltip = item.waitingQuestion
      ? tx('unifiedSessionsHub.needs_you')
      : tx('workspace.sidebar.unseen');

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
        onSelect={() => onSelectItem(item)}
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
        typeTooltip={rowTypeTooltip}
        settingsLabel={tx('workspace.sidebar.settings')}
        workingLabel={tx('workspace.sidebar.working')}
        unseenTooltip={rowUnseenTooltip}
        errorTooltip={tx('workspace.sidebar.error')}
        renameLabel={tx('workspace.sidebar.rename')}
        draggable={canMoveItem}
        dragging={isDragging}
        dropPosition={rowDropPos}
        onDragStart={(e) => {
          e.stopPropagation();
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', itemKey);
          setDragPayload({
            type: 'item',
            kind: item.kind,
            id: item.id,
            sourceProjectId: item.projectId,
          });
        }}
        onDragOver={(e) => {
          const pos = computeDropPos(e);
          const plan = resolveWorkspaceDropPlan(dragPayload, {
            type: 'item-row',
            kind: item.kind,
            id: item.id,
            projectId: item.projectId,
            position: pos,
          });
          if (!plan) return;
          e.preventDefault();
          e.stopPropagation();
          e.dataTransfer.dropEffect = 'move';
          if (plan.action === 'move-item-to-project' && !plan.anchorItemId && plan.targetProjectId) {
            const targetPid = plan.targetProjectId;
            setDropIndicator((cur) =>
              cur?.target === 'project' && cur.id === targetPid && cur.position === 'inside'
                ? cur
                : { target: 'project', id: targetPid, position: 'inside' }
            );
            return;
          }
          setDropIndicator((cur) =>
            cur?.target === 'item' && cur.scopeKey === scopeKey && cur.id === item.id && cur.position === pos
              ? cur
              : { target: 'item', scopeKey, id: item.id, position: pos }
          );
        }}
        onDragLeave={() => {
          setDropIndicator((cur) => {
            if (cur?.target === 'item' && cur.scopeKey === scopeKey && cur.id === item.id) return null;
            if (cur?.target === 'project' && cur.position === 'inside' && cur.id === item.projectId) return null;
            return cur;
          });
        }}
        onDrop={(e) => {
          const pos = computeDropPos(e);
          const plan = resolveWorkspaceDropPlan(dragPayload, {
            type: 'item-row',
            kind: item.kind,
            id: item.id,
            projectId: item.projectId,
            position: pos,
          });
          if (plan) {
            e.preventDefault();
            e.stopPropagation();
            executeDropPlan(plan, scopeIds);
          }
          clearDragState();
        }}
        onDragEnd={clearDragState}
        data-testid={`ws-item-${item.kind}-${item.id}`}
      />
    );
  };

  return (
    <div className="flex flex-col h-full min-h-0 w-full" data-testid="desktop-workspace-sidebar">
      <WorkspaceSidebarHeader
        startLabel={tx('workspace.sidebar.start_new')}
        searchLabel={tx('workspace.sidebar.search')}
        searchTooltip={tx('workspace.sidebar.search')}
        onStartNew={onStartNew}
        onSearch={() => setSearchOpen(true)}
        data-testid="ws-sidebar-header"
      />

      {orchestraHint && (
        <div
          role="status"
          data-testid="ws-orchestra-needs-agent-hint"
          className="px-3 py-1.5 text-2xs text-muted"
        >
          {tx('workspace.sidebar.orchestra_needs_agent')}
        </div>
      )}

      <WorkspaceSidebarScroll data-testid="ws-sidebar-scroll">
        {(() => {
          const visibleSections = WORKSPACE_SIDEBAR_SECTIONS.filter((sectionKey) => {
            if (sectionKey === 'projects') return true;
            const items =
              sectionKey === 'chats'
                ? model.chats
                : sectionKey === 'automations'
                  ? model.automations
                  : model.orchestra;
            if (items.length > 0) return true;
            if (sectionKey === 'chats') {
              return Boolean(
                dragPayload?.type === 'item' &&
                  (dragPayload.kind === 'chat' || dragPayload.kind === 'agent') &&
                  dragPayload.sourceProjectId !== null
              );
            }
            const kind: WorkspaceItemKind =
              sectionKey === 'automations' ? 'automation' : 'orchestra';
            return Boolean(
              dragPayload?.type === 'item' &&
                dragPayload.kind === kind &&
                dragPayload.sourceProjectId !== null
            );
          });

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
                {model.projects.map((proj) => {
                  const projOpen = !prefs.closedProjects[proj.id];
                  const projKey = `project:${proj.id}`;
                  const boardActive =
                    selection?.kind === 'project_board' &&
                    (selection.id === proj.id || selection.projectId === proj.id);
                  const isDraggingProj =
                    dragPayload?.type === 'project' && dragPayload.id === proj.id;
                  const projDropPos: WorkspaceDropPosition =
                    dropIndicator?.target === 'project' && dropIndicator.id === proj.id
                      ? dropIndicator.position
                      : null;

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
                      draggable
                      dragging={isDraggingProj}
                      dropPosition={projDropPos}
                      onDragStart={(e) => {
                        e.stopPropagation();
                        e.dataTransfer.effectAllowed = 'move';
                        e.dataTransfer.setData('text/plain', projKey);
                        setDragPayload({ type: 'project', id: proj.id });
                      }}
                      onDragOver={(e) => {
                        if (!dragPayload) return;
                        const pos: 'before' | 'after' | 'inside' =
                          dragPayload.type === 'item' ? 'inside' : computeDropPos(e);
                        const plan = resolveWorkspaceDropPlan(dragPayload, {
                          type: 'project-row',
                          projectId: proj.id,
                          position: pos,
                        });
                        if (!plan) return;
                        e.preventDefault();
                        e.stopPropagation();
                        e.dataTransfer.dropEffect = 'move';
                        setDropIndicator((cur) =>
                          cur?.target === 'project' && cur.id === proj.id && cur.position === pos
                            ? cur
                            : { target: 'project', id: proj.id, position: pos }
                        );
                      }}
                      onDragLeave={() => {
                        setDropIndicator((cur) =>
                          cur?.target === 'project' && cur.id === proj.id ? null : cur
                        );
                      }}
                      onDrop={(e) => {
                        if (dragPayload) {
                          const pos: 'before' | 'after' | 'inside' =
                            dragPayload.type === 'item' ? 'inside' : computeDropPos(e);
                          const plan = resolveWorkspaceDropPlan(dragPayload, {
                            type: 'project-row',
                            projectId: proj.id,
                            position: pos,
                          });
                          if (plan) {
                            e.preventDefault();
                            e.stopPropagation();
                            executeDropPlan(plan);
                          }
                        }
                        clearDragState();
                      }}
                      onDragEnd={clearDragState}
                      data-testid={`ws-project-${proj.id}`}
                    >
                      {proj.groups.length === 1
                        ? (() => {
                            const group = proj.groups[0];
                            const scopeKey = makeOrderScopeKey({
                              type: 'project',
                              projectId: proj.id,
                              kind: group.kind,
                            });
                            const scopeIds = group.items.map((entry) => entry.id);
                            return group.items.map((item) => renderItemRow(item, scopeKey, scopeIds));
                          })()
                        : proj.groups.map((group) => {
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
                                  group.items.map((item) => renderItemRow(item, scopeKey, scopeIds))}
                              </React.Fragment>
                            );
                          })}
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

          const sectionDropActive =
            dropIndicator?.target === 'section' && dropIndicator.sectionKey === sectionKey;

          return (
            <WorkspaceSidebarSection
              key={sectionKey}
              id={sectionKey}
              title={sectionTitle(sectionKey)}
              open={isOpen}
              divider={showDivider}
              onToggle={() => onUpdatePrefs((prev) => toggleSectionClosed(prev, sectionKey))}
              onAdd={() => handleSectionAdd(sectionKey)}
              addLabel={sectionAddLabel(sectionKey)}
              emptyLabel={items.length === 0 ? tx('workspace.sidebar.empty_section') : undefined}
              dropActive={sectionDropActive}
              onDragOver={(e) => {
                const plan = resolveWorkspaceDropPlan(dragPayload, {
                  type: 'global-section',
                  kind,
                });
                if (!plan) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = 'move';
                setDropIndicator((cur) =>
                  cur?.target === 'section' && cur.sectionKey === sectionKey
                    ? cur
                    : { target: 'section', sectionKey }
                );
              }}
              onDragLeave={(e) => {
                if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
                setDropIndicator((cur) =>
                  cur?.target === 'section' && cur.sectionKey === sectionKey ? null : cur
                );
              }}
              onDrop={(e) => {
                const plan = resolveWorkspaceDropPlan(dragPayload, {
                  type: 'global-section',
                  kind,
                });
                if (plan) {
                  e.preventDefault();
                  executeDropPlan(plan);
                }
                clearDragState();
              }}
              data-testid={`ws-section-${sectionKey}`}
            >
              {items.map((item) => renderItemRow(item, scopeKey, scopeIds))}
            </WorkspaceSidebarSection>
          );
          });
        })()}
      </WorkspaceSidebarScroll>

      {/* Workspace Search Modal (all 5 sections + projects) */}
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
      />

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
          setAddToProjectId(null);
          onAssignItemToProject(item.kind as WorkspaceItemKind, item.id, pid);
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
                itemKind: item.kind,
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
                const shareDisabled = item.kind === 'agent' && item.cloudId === null;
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
                        onAssignItemToProject(item.kind, item.id, null);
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
                        onAssignItemToProject(item.kind, item.id, p.id);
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
    </div>
  );
};
