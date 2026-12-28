import React, { useEffect, useState } from 'react';
import { KitButton } from '@imperal/ui-kit/shell';
import { DBadge, DEmpty, DTabs, DText, Grid, type UIAction, type UINode } from '@imperal/ui-kit';
import { HiveCell, type AutomationItem } from '@imperal/ui-kit/work';
import { Button, IconButton } from '@imperal/ui-kit/controls';
import { WorkspaceTopbar } from '@imperal/ui-kit/workspace';
import {
  Bell,
  Clock,
  Folder,
  FolderOpen,
  Lightbulb,
  Mail,
  PanelLeftClose,
  PanelLeftOpen,
  Pause,
  Play,
  Plus,
  Sparkles,
  Trash2,
  UserPlus,
  Wand2,
} from 'lucide-react';
import { WorkspaceBreadcrumb } from '../../components/WorkspaceBreadcrumb';
import { ProjectFiles } from '../coworking/ProjectFiles';
import { roleLabel, useProjectMembers, type ProjectMember } from '../coworking/projectMembers';
import { hasAccessCapability } from '../../lib/accessContract';
import { formatIsoShort } from '../../lib/ui-helpers';
import { useOptionalWorkspaceLayout } from '../../lib/workspaceLayoutContext';
import {
  ROUTINE_PRESETS,
  getPresetCopy,
  parseRoutineDisplay,
  type RoutinePresetId,
} from '../../lib/projectRoutines';
import type { ChatProject } from './chatProjectsStore';
import { tx, txCount } from '../../lib/i18n';

export type ProjectHomeTab = 'overview' | 'chats' | 'routines' | 'members' | 'files';

interface ProjectChat {
  id: string;
  title?: string;
  updated_at?: string;
}

export interface ProjectAgentItem {
  id: string;
  name: string;
  state?: 'work' | 'wait' | 'fail' | 'idle';
  ownerLabel?: string | null;
  role?: string | null;
  isShared?: boolean;
  isLocal?: boolean;
  surface?: string | null;
}

function RoutinePresetGlyph({ id }: { id: RoutinePresetId }) {
  switch (id) {
    case 'hygiene':
      return <Sparkles className="h-3.5 w-3.5 shrink-0" />;
    case 'reminders':
      return <Bell className="h-3.5 w-3.5 shrink-0" />;
    case 'emails':
      return <Mail className="h-3.5 w-3.5 shrink-0" />;
    case 'ideas':
      return <Lightbulb className="h-3.5 w-3.5 shrink-0" />;
    case 'custom':
    default:
      return <Wand2 className="h-3.5 w-3.5 shrink-0" />;
  }
}

const QUICK_START_PRESETS: readonly RoutinePresetId[] = ['hygiene', 'reminders', 'emails', 'ideas'];

/**
 * A project opened from the Chats sidebar is a whole co-working space at once:
 * who is in it, its chats, its routines, its files, and the primary actions
 * (invite, start a chat, add an agent, create a routine).
 */
export const ProjectHome: React.FC<{
  project: ChatProject;
  chats: ProjectChat[];
  /** Routines (automations) attached to this project */
  routines?: AutomationItem[];
  /** Live and local agent sessions belonging to this project (own + shared_in via project_id) */
  projectAgents?: ProjectAgentItem[];
  onOpenAgent?: (agentId: string) => void;
  /** Optional tab to open initially (e.g. 'routines' when clicking a project routine in the sidebar) */
  initialTab?: ProjectHomeTab;
  /** Optional routine ID to visually highlight on the Routines tab */
  highlightedRoutineId?: string | null;
  /** changes when a share is added, so the member list follows */
  sharesVersion: unknown;
  onOpenChat: (chatId: string) => void;
  onNewChat: () => void;
  onInvite: () => void;
  onAddAgent: () => void;
  onCreateRoutine?: (presetId?: RoutinePresetId) => void;
  onToggleRoutinePause?: (automationId: string, currentlyPaused: boolean) => void | Promise<void>;
  onDeleteRoutine?: (automationId: string) => void | Promise<void>;
  /** close the project: back to all chats and agents */
  onClose: () => void;
  onOpenDrawer?: () => void;
  leftSidebarCollapsed?: boolean;
  onToggleLeftSidebar?: () => void;
  /** what can be added to the project: the chats and the agents in no project */
  addableChats: ProjectChat[];
  addableAgents: Array<{ id: string; name: string }>;
  onAddChat: (chatId: string) => void;
  onAddAgentById: (agentId: string) => void;
}> = ({
  project,
  chats,
  routines = [],
  projectAgents = [],
  onOpenAgent,
  initialTab = 'overview',
  highlightedRoutineId = null,
  sharesVersion,
  onOpenChat,
  onNewChat: _onNewChat,
  onInvite,
  onAddAgent,
  onCreateRoutine,
  onToggleRoutinePause,
  onDeleteRoutine,
  onClose,
  onOpenDrawer,
  leftSidebarCollapsed = false,
  onToggleLeftSidebar,
  addableChats,
  addableAgents,
  onAddChat,
  onAddAgentById,
}) => {
  const [tab, setTab] = useState<ProjectHomeTab>(initialTab);
  const [busyRoutineId, setBusyRoutineId] = useState<string | null>(null);
  const [confirmDeleteRoutineId, setConfirmDeleteRoutineId] = useState<string | null>(null);
  const wsLayout = useOptionalWorkspaceLayout();
  const roster = useProjectMembers(project.id, sharesVersion);
  const members = roster?.members ?? [];
  const people = members.filter((m) => m.kind !== 'agent');
  const agents = members.filter((m) => m.kind === 'agent');
  const effectiveAccess = roster?.access ?? project.access;
  const isSharedIn =
    effectiveAccess?.kind === 'shared_in' ||
    Boolean(project.shared && project.direction === 'incoming') ||
    Boolean(project.role && project.role !== 'owner');
  const sharedOwnerId = isSharedIn
    ? (effectiveAccess?.owner_id || roster?.ownerId || project.owner_id || null)
    : null;
  const sharedOwnerLabel = isSharedIn
    ? (effectiveAccess?.owner_label || roster?.ownerLabel || project.owner_label || '').trim() || null
    : null;
  const effectiveRole = (effectiveAccess?.role || roster?.myRole || project.my_role || project.role || '').trim();
  const canInvite =
    !project.pending_cloud &&
    hasAccessCapability(
      effectiveAccess,
      'manage_shares',
      !roster || roster.myRole === 'owner' || roster.myRole === 'manager'
    );
  const canInviteAgent =
    !project.pending_cloud &&
    hasAccessCapability(
      effectiveAccess,
      'invite_agent',
      canInvite || effectiveRole === 'editor' || effectiveRole === 'decider'
    );
  const canWrite =
    !project.pending_cloud &&
    hasAccessCapability(effectiveAccess, 'write', effectiveRole !== 'viewer' && effectiveRole !== 'view');
  const role = roleLabel;

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab, project.id, highlightedRoutineId]);

  const words = {
    overview: tx('projectHome.overview'),
    chats: tx('projectHome.chats'),
    routines: tx('projectHome.routines'),
    members: tx('projectHome.members'),
    files: tx('projectHome.files'),
  };

  const uniqueAgentCount = (() => {
    const keys = new Set<string>();
    for (const ag of projectAgents) {
      if (ag.id) keys.add(ag.id);
    }
    for (const m of agents) {
      const k = (m.id || m.label || '').trim();
      if (k) keys.add(k);
    }
    return Math.max(keys.size, agents.length, projectAgents.length);
  })();

  const summaryParts = [
    txCount('projectHome.count_people', people.length),
    txCount('projectHome.count_agents', uniqueAgentCount),
    txCount('projectHome.count_chats', chats.length),
  ];
  if (routines.length > 0) {
    summaryParts.push(txCount('projectHome.count_routines', routines.length));
  }
  const summary = summaryParts.join(' · ');

  const onAction = (a: UIAction) => {
    if (a.function === 'open_chat' && typeof a.params?.id === 'string') onOpenChat(a.params.id);
  };

  const chatCard = (c: ProjectChat): UINode => ({
    id: `project-chat-${c.id}`,
    type: 'card',
    props: {
      title: c.title?.trim() || tx('projectHome.untitled'),
      subtitle: c.updated_at ? formatIsoShort(c.updated_at) : undefined,
      on_click: { action: 'call', function: 'open_chat', params: { id: c.id } },
    },
  });

  const memberRow = (m: ProjectMember, i: number) => (
    <div key={`${m.share_id ?? 'owner'}:${i}`} className="flex items-center gap-3 py-1.5">
      <div className="relative shrink-0">
        <HiveCell
          resident={{
            id: `${m.kind}${i}${m.label}`,
            name: m.label,
            kind: m.kind === 'agent' ? 'agent' : 'person',
            state: m.online ? 'work' : 'idle',
          }}
          size={28}
        />
        {m.online && (
          <span
            data-testid={`member-online-dot-${i}`}
            title={tx('projectHome.online')}
            className="absolute -right-0.5 -bottom-0.5 h-2 w-2 status-dot-work member-online-dot"
          />
        )}
      </div>
      <div className="flex-1 min-w-0 flex flex-col">
        <span className="truncate text-sm text-body">
          {m.label}
          {m.is_you && <span className="ml-1.5 text-2xs text-subtle">{tx('projectHome.you')}</span>}
        </span>
        {m.surfaces && m.surfaces.length > 0 && (
          <div className="flex flex-wrap items-center gap-1 mt-0.5">
            {m.surfaces.slice(0, 4).map((surf) => (
              <span
                key={surf}
                className="text-2xs px-1 py-0.25 surface border text-subtle leading-none"
              >
                {surf}
              </span>
            ))}
          </div>
        )}
      </div>
      {m.status === 'pending' && (
        <DBadge
          node={{
            id: `m-pending-${i}`,
            type: 'badge',
            props: { label: tx('projectHome.invited'), color: 'yellow' },
          }}
        />
      )}
      <DBadge
        node={{
          id: `m-role-${i}`,
          type: 'badge',
          props: { label: role(m.role), color: m.kind === 'agent' ? 'purple' : 'gray' },
        }}
      />
    </div>
  );

  const membersBlock = (limit?: number) => {
    if (roster?.error) {
      return (
        <DEmpty
          node={{
            id: 'project-members-error',
            type: 'empty',
            props: {
              message: tx('projectHome.could_not_load_the_members') + roster.error,
              icon: 'Users',
            },
          }}
        />
      );
    }
    const shown = typeof limit === 'number' ? members.slice(0, limit) : members;
    return (
      <div className="flex flex-col divide-y divide-hair">
        {shown.map(memberRow)}
        {typeof limit === 'number' && members.length > limit && (
          <Button
            variant="link"
            size="xs"
            onClick={() => setTab('members')}
            className="mt-2 justify-start text-left"
          >
            {tx('projectHome.all_members', { membersCount: members.length })}
          </Button>
        )}
      </div>
    );
  };

  const chatsBlock = (limit?: number) =>
    chats.length === 0 ? (
      <DEmpty
        node={{
          id: 'project-chats-empty',
          type: 'empty',
          props: { message: tx('projectHome.no_chats_in_this_project'), icon: 'MessageSquare' },
        }}
      />
    ) : (
      <Grid
        node={{
          id: 'project-chats-grid',
          type: 'grid',
          props: {
            columns: '2',
            gap: '3',
            children: (typeof limit === 'number' ? chats.slice(0, limit) : chats).map(chatCard),
          },
        }}
        onAction={onAction}
      />
    );

  const renderRoutineCard = (auto: AutomationItem) => {
    const rec = auto as unknown as Record<string, unknown>;
    const id = String(rec.id || '');
    const parsed = parseRoutineDisplay(auto);
    const statusRaw = String(rec.status || 'active').toLowerCase();
    const isPaused = statusRaw === 'paused';
    const isError = statusRaw === 'error' || statusRaw === 'failed';
    const triggerCount = typeof rec.trigger_count === 'number' ? rec.trigger_count : 0;
    const isBusy = busyRoutineId === id;
    const isHighlighted = Boolean(highlightedRoutineId && highlightedRoutineId === id);
    const statusLabel = isError
      ? tx('routines.status.error')
      : isPaused
        ? tx('routines.status.paused')
        : tx('routines.status.active');
    const statusColor = isError ? 'red' : isPaused ? 'gray' : 'green';

    return (
      <div
        key={id}
        data-testid={`project-routine-card-${id}`}
        className={`ws-routine-card flex flex-col gap-2 ${isHighlighted ? 'is-highlighted' : ''}`}
      >
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-start gap-2 min-w-0">
            <span className="mt-0.5 text-muted">
              <RoutinePresetGlyph id={parsed.presetHint} />
            </span>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-medium text-body truncate">{parsed.title}</span>
                <DBadge
                  node={{
                    id: `routine-status-${id}`,
                    type: 'badge',
                    props: { label: statusLabel, color: statusColor },
                  }}
                />
              </div>
              <div className="mt-0.5 flex flex-wrap items-center gap-2 text-2xs text-muted">
                <span className="inline-flex items-center gap-1">
                  <Clock className="h-3 w-3 shrink-0" />
                  <span>{parsed.scheduleLabel}</span>
                </span>
                {triggerCount > 0 && (
                  <span>· {tx('routines.runs_count', { count: triggerCount })}</span>
                )}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            {onToggleRoutinePause && (
              <IconButton
                size="xs"
                disabled={isBusy}
                label={isPaused ? tx('routines.action.resume') : tx('routines.action.pause')}
                icon={isPaused ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}
                onClick={() => {
                  setBusyRoutineId(id);
                  Promise.resolve(onToggleRoutinePause(id, isPaused)).finally(() =>
                    setBusyRoutineId((cur) => (cur === id ? null : cur))
                  );
                }}
              />
            )}
            {onDeleteRoutine &&
              (confirmDeleteRoutineId === id ? (
                <Button
                  size="xs"
                  variant="danger"
                  disabled={isBusy}
                  onClick={() => {
                    setConfirmDeleteRoutineId(null);
                    setBusyRoutineId(id);
                    Promise.resolve(onDeleteRoutine(id)).finally(() =>
                      setBusyRoutineId((cur) => (cur === id ? null : cur))
                    );
                  }}
                >
                  {tx('routines.action.delete')}
                </Button>
              ) : (
                <IconButton
                  size="xs"
                  disabled={isBusy}
                  label={tx('routines.action.delete')}
                  icon={<Trash2 className="h-3.5 w-3.5" />}
                  onClick={() => setConfirmDeleteRoutineId(id)}
                />
              ))}
          </div>
        </div>

        {parsed.description && parsed.description !== parsed.title && (
          <p className="text-xs text-muted leading-relaxed line-clamp-2 pl-5.5">
            {parsed.description}
          </p>
        )}
      </div>
    );
  };

  const renderPresetGrid = (presets: readonly RoutinePresetId[]) => (
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
      {presets.map((pid) => {
        const copy = getPresetCopy(pid, project.name);
        return (
          <button
            key={pid}
            type="button"
            data-testid={`project-routine-quick-${pid}`}
            className="ws-routine-preset-card"
            onClick={() => onCreateRoutine?.(pid)}
          >
            <span className="flex items-center gap-1.5 text-xs font-semibold text-body">
              <RoutinePresetGlyph id={pid} />
              <span>{copy.label}</span>
            </span>
            <span className="text-2xs text-muted leading-snug">{copy.tagline}</span>
          </button>
        );
      })}
    </div>
  );

  return (
    <div data-testid="project-home" className="relative flex flex-col min-h-full">
      {wsLayout ? (
        <WorkspaceTopbar
          data-testid="project-home-topbar"
          sidebarCollapsed={wsLayout.sidebarCollapsed}
          onToggleSidebar={wsLayout.toggleSidebar}
          toggleSidebarLabel={tx('workspace.topbar.toggle_sidebar')}
          breadcrumbsAriaLabel={tx('workspace.topbar.breadcrumbs')}
          breadcrumbs={[
            {
              id: 'projects',
              label: tx('conversationsView.projects'),
              onClick: onClose,
            },
            {
              id: `project-${project.id}`,
              label: project.name,
              current: true,
            },
          ]}
          leftSlot={
            project.pending_cloud || isSharedIn ? (
              <div className="flex items-center gap-1.5 min-w-0">
                {project.pending_cloud && (
                  <DBadge
                    node={{
                      id: 'project-local',
                      type: 'badge',
                      props: { label: tx('projectHome.this_device_only'), color: 'yellow' },
                    }}
                  />
                )}
                {isSharedIn && (
                  <DBadge
                    node={{
                      id: 'project-shared-badge',
                      type: 'badge',
                      props: { label: tx('projectHome.shared_project_badge'), color: 'blue' },
                    }}
                  />
                )}
                {isSharedIn && effectiveRole && (
                  <DBadge
                    node={{
                      id: 'project-shared-role',
                      type: 'badge',
                      props: { label: role(effectiveRole), color: 'purple' },
                    }}
                  />
                )}
                {isSharedIn && sharedOwnerLabel && (
                  <span
                    data-testid="project-home-owner-label"
                    className="hidden sm:inline text-2xs text-muted truncate live-cap-200"
                    title={tx('projectHome.owner_label', { owner: sharedOwnerLabel })}
                  >
                    {tx('projectHome.owner_label', { owner: sharedOwnerLabel })}
                  </span>
                )}
              </div>
            ) : undefined
          }
          rightSlot={
            <>
              <span className="project-home-summary hidden md:inline text-2xs text-muted truncate">
                {summary}
              </span>
              {onCreateRoutine && canWrite && (
                <Button
                  size="xs"
                  variant="ghost"
                  data-testid="project-topbar-new-routine"
                  onClick={() => onCreateRoutine('hygiene')}
                  leading={<Plus className="h-3.5 w-3.5" />}
                >
                  <span>{tx('projectHome.routines_new')}</span>
                </Button>
              )}
              {canInvite && (
                <Button
                  size="xs"
                  data-testid="project-invite"
                  onClick={onInvite}
                  leading={<UserPlus className="h-3.5 w-3.5" />}
                >
                  <span>{tx('projectHome.invite')}</span>
                </Button>
              )}
            </>
          }
        />
      ) : (
        <div
          data-testid="project-home-topbar"
          className="sticky top-0 z-20 min-h-14 px-3 sm:px-4 py-2 chat-dynamic-header flex flex-wrap items-center justify-between gap-2 shrink-0"
        >
          <div className="flex items-center gap-2 min-w-0">
            {onOpenDrawer && (
              <Button
                onClick={onOpenDrawer}
                size="xs"
                className="lg:hidden"
                aria-label={tx('conversationsView.projects')}
              >
                <PanelLeftOpen className="h-4 w-4" />
              </Button>
            )}
            {onToggleLeftSidebar && (
              <Button
                size="xs"
                variant="ghost"
                data-testid="project-left-sidebar-toggle"
                aria-pressed={!leftSidebarCollapsed}
                onClick={onToggleLeftSidebar}
                className="hidden lg:inline-flex"
                title={
                  leftSidebarCollapsed ? tx('sidebar.expand_sidebar') : tx('sidebar.collapse_sidebar')
                }
                aria-label={
                  leftSidebarCollapsed ? tx('sidebar.expand_sidebar') : tx('sidebar.collapse_sidebar')
                }
              >
                {leftSidebarCollapsed ? (
                  <PanelLeftOpen className="h-3.5 w-3.5 shrink-0" />
                ) : (
                  <PanelLeftClose className="h-3.5 w-3.5 shrink-0" />
                )}
              </Button>
            )}
            <WorkspaceBreadcrumb
              testId="project-home-breadcrumb"
              ancestors={[
                {
                  id: 'projects',
                  label: tx('conversationsView.projects'),
                  icon: <Folder className="h-3 w-3" />,
                  onClick: onClose,
                },
              ]}
              currentLabel={project.name}
              currentIcon={<FolderOpen className="h-3.5 w-3.5" />}
            />
            {project.pending_cloud && (
              <DBadge
                node={{
                  id: 'project-local',
                  type: 'badge',
                  props: { label: tx('projectHome.this_device_only'), color: 'yellow' },
                }}
              />
            )}
            {isSharedIn && (
              <DBadge
                node={{
                  id: 'project-shared-badge-fallback',
                  type: 'badge',
                  props: { label: tx('projectHome.shared_project_badge'), color: 'blue' },
                }}
              />
            )}
            {isSharedIn && effectiveRole && (
              <DBadge
                node={{
                  id: 'project-shared-role-fallback',
                  type: 'badge',
                  props: { label: role(effectiveRole), color: 'purple' },
                }}
              />
            )}
            {isSharedIn && sharedOwnerLabel && (
              <span className="hidden sm:inline text-2xs text-muted truncate live-cap-200">
                {tx('projectHome.owner_label', { owner: sharedOwnerLabel })}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <span className="project-home-summary hidden md:inline text-2xs text-muted truncate">
              {summary}
            </span>
            {canInvite && (
              <Button
                size="xs"
                data-testid="project-invite"
                onClick={onInvite}
                leading={<UserPlus className="h-3.5 w-3.5" />}
              >
                <span>{tx('projectHome.invite')}</span>
              </Button>
            )}
          </div>
        </div>
      )}

      <div className="ws-project-home-body ws-project-home-tabs px-5 pt-3">
        <DTabs
          node={{
            id: `project-tabs-${project.id}`,
            type: 'tabs',
            props: {
              active_tab: tab,
              on_change: { action: 'call', function: 'project_tab' },
              tabs: [
                { id: 'overview', label: words.overview },
                { id: 'chats', label: words.chats, badge: chats.length || undefined },
                { id: 'routines', label: words.routines, badge: routines.length || undefined },
                { id: 'members', label: words.members, badge: members.length || undefined },
                { id: 'files', label: words.files },
              ],
            },
          }}
          onAction={(a: UIAction) => {
            const next = a.params?.tab_id;
            if (
              next === 'overview' ||
              next === 'chats' ||
              next === 'routines' ||
              next === 'members' ||
              next === 'files'
            ) {
              setTab(next);
            }
          }}
        />
      </div>

      <div className="flex-1 min-h-0 px-5 py-4">
        {tab === 'overview' && (
          <div className="mx-auto max-w-5xl grid gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
            <div className="flex flex-col gap-6 min-w-0">
              <section className="flex flex-col gap-3 min-w-0">
                <DText
                  node={{
                    id: 'project-overview-chats',
                    type: 'text',
                    props: { content: tx('projectHome.recent_chats'), variant: 'subheading' },
                  }}
                />
                {chatsBlock(6)}
              </section>

              <section
                data-testid="project-overview-agents"
                className="flex flex-col gap-3 min-w-0 pt-2 border-t divide-hairline"
              >
                <div className="flex items-center justify-between gap-2">
                  <DText
                    node={{
                      id: 'project-overview-agents-title',
                      type: 'text',
                      props: { content: tx('projectHome.agents_section'), variant: 'subheading' },
                    }}
                  />
                  {canInviteAgent && (
                    <Button
                      size="xs"
                      variant="ghost"
                      data-testid="project-overview-add-agent"
                      leading={<Plus className="h-3.5 w-3.5" />}
                      onClick={onAddAgent}
                    >
                      {tx('projectHome.add_an_agent')}
                    </Button>
                  )}
                </div>
                {projectAgents.length === 0 ? (
                  <p className="text-xs text-muted">{tx('projectHome.no_project_agents')}</p>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {projectAgents.map((ag) => (
                      <button
                        key={ag.id}
                        type="button"
                        data-testid={`project-agent-card-${ag.id}`}
                        onClick={() => onOpenAgent?.(ag.id)}
                        className="surface border px-3 py-2 text-left flex items-center gap-2.5 min-w-0 hover:state-hover cursor-pointer"
                      >
                        <HiveCell
                          resident={{
                            id: ag.id,
                            name: ag.name,
                            kind: 'agent',
                            state: ag.state ?? 'idle',
                          }}
                          size={26}
                        />
                        <div className="min-w-0 flex-1">
                          <div className="text-xs font-medium text-body truncate">{ag.name}</div>
                          <div className="text-2xs text-muted truncate flex items-center gap-1.5">
                            {ag.isShared && ag.ownerLabel && (
                              <span>{tx('liveAgents.shared_by', { owner: ag.ownerLabel })}</span>
                            )}
                            {ag.surface && <span>{ag.surface}</span>}
                            {ag.role && <span>· {role(ag.role)}</span>}
                          </div>
                        </div>
                      </button>
                    ))}
                  </div>
                )}
              </section>

              <section
                data-testid="project-overview-routines"
                className="flex flex-col gap-3 min-w-0 pt-2 border-t divide-hairline"
              >
                <div className="flex items-center justify-between gap-2">
                  <DText
                    node={{
                      id: 'project-overview-routines-title',
                      type: 'text',
                      props: { content: tx('projectHome.routines_heading'), variant: 'subheading' },
                    }}
                  />
                  {onCreateRoutine && canWrite && (
                    <Button
                      size="xs"
                      variant="ghost"
                      data-testid="project-overview-new-routine"
                      leading={<Plus className="h-3.5 w-3.5" />}
                      onClick={() => onCreateRoutine('hygiene')}
                    >
                      {tx('projectHome.routines_new')}
                    </Button>
                  )}
                </div>

                {routines.length === 0 ? (
                  <>
                    <p className="text-xs text-muted">{tx('projectHome.routines_empty')}</p>
                    {renderPresetGrid(QUICK_START_PRESETS)}
                  </>
                ) : (
                  <div className="flex flex-col gap-2">
                    {routines.slice(0, 3).map(renderRoutineCard)}
                    {routines.length > 3 && (
                      <Button
                        variant="link"
                        size="xs"
                        onClick={() => setTab('routines')}
                        className="justify-start text-left"
                      >
                        {tx('projectHome.routines_view_all', { count: routines.length })}
                      </Button>
                    )}
                  </div>
                )}
              </section>
            </div>

            <section className="flex flex-col gap-3 min-w-0">
              <DText
                node={{
                  id: 'project-overview-members',
                  type: 'text',
                  props: { content: tx('projectHome.who_is_in'), variant: 'subheading' },
                }}
              />
              {membersBlock(6)}
              {canInviteAgent && (
                <KitButton
                  id="project-add-agent"
                  label={tx('projectHome.add_an_agent')}
                  icon="Bot"
                  variant="ghost"
                  onPress={onAddAgent}
                />
              )}
            </section>

            {(canWrite || canInviteAgent) && (addableAgents.length > 0 || addableChats.length > 0) && (
              <section
                data-testid="project-addable"
                className="lg:col-span-2 flex flex-col gap-3 pt-2 border-t divide-hairline"
              >
                <DText
                  node={{
                    id: 'project-addable-title',
                    type: 'text',
                    props: { content: tx('projectHome.can_be_added_to_the'), variant: 'subheading' },
                  }}
                />
                <div className="grid gap-6 lg:grid-cols-2">
                  <div className="flex flex-col gap-1 min-w-0">
                    <DText
                      node={{
                        id: 'project-addable-agents',
                        type: 'text',
                        props: {
                          content: tx('projectHome.unassigned_agents', {
                            addableAgentsCount: addableAgents.length,
                          }),
                          variant: 'caption',
                        },
                      }}
                    />
                    {addableAgents.length === 0 ? (
                      <span className="text-xs text-subtle py-1">
                        {tx('projectHome.every_agent_is_in_a')}
                      </span>
                    ) : (
                      addableAgents.map((a) => (
                        <div key={a.id} className="flex items-center gap-2 py-1">
                          <HiveCell
                            resident={{ id: a.id, name: a.name, kind: 'agent', state: 'idle' }}
                            size={22}
                          />
                          <span className="flex-1 min-w-0 truncate text-sm text-body">{a.name}</span>
                          {canInviteAgent && (
                            <KitButton
                              id={`project-addable-agent-${a.id}`}
                              label={tx('projectHome.add')}
                              icon="Plus"
                              variant="ghost"
                              onPress={() => onAddAgentById(a.id)}
                            />
                          )}
                        </div>
                      ))
                    )}
                  </div>
                  <div className="flex flex-col gap-1 min-w-0">
                    <DText
                      node={{
                        id: 'project-addable-chats',
                        type: 'text',
                        props: {
                          content: tx('projectHome.unassigned_chats', {
                            addableChatsCount: addableChats.length,
                          }),
                          variant: 'caption',
                        },
                      }}
                    />
                    {addableChats.length === 0 ? (
                      <span className="text-xs text-subtle py-1">
                        {tx('projectHome.every_chat_is_in_a')}
                      </span>
                    ) : (
                      addableChats.slice(0, 12).map((c) => (
                        <div key={c.id} className="flex items-center gap-2 py-1">
                          <span className="flex-1 min-w-0 truncate text-sm text-body">
                            {c.title?.trim() || tx('projectHome.untitled')}
                          </span>
                          {c.updated_at && (
                            <span className="shrink-0 text-2xs text-subtle">
                              {formatIsoShort(c.updated_at)}
                            </span>
                          )}
                          {canWrite && (
                            <KitButton
                              id={`project-addable-chat-${c.id}`}
                              label={tx('projectHome.add')}
                              icon="Plus"
                              variant="ghost"
                              onPress={() => onAddChat(c.id)}
                            />
                          )}
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </section>
            )}
          </div>
        )}

        {tab === 'chats' && <div className="mx-auto max-w-5xl">{chatsBlock()}</div>}

        {tab === 'routines' && (
          <div data-testid="project-routines-tab" className="mx-auto max-w-4xl flex flex-col gap-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <DText
                  node={{
                    id: 'project-routines-heading',
                    type: 'text',
                    props: { content: tx('projectHome.routines_heading'), variant: 'subheading' },
                  }}
                />
                <p className="mt-1 text-xs text-muted">{tx('projectHome.routines_subtitle')}</p>
              </div>
              {onCreateRoutine && canWrite && (
                <Button
                  size="sm"
                  variant="primary"
                  data-testid="project-routines-create-btn"
                  leading={<Plus className="h-3.5 w-3.5" />}
                  onClick={() => onCreateRoutine('hygiene')}
                >
                  {tx('projectHome.routines_new')}
                </Button>
              )}
            </div>

            {routines.length > 0 && (
              <div className="flex flex-col gap-2.5">{routines.map(renderRoutineCard)}</div>
            )}

            <div className="flex flex-col gap-2.5 pt-2 border-t divide-hairline">
              <span className="text-xs font-medium text-muted">
                {routines.length === 0
                  ? tx('projectHome.routines_empty')
                  : tx('routines.modal.preset_heading')}
              </span>
              {renderPresetGrid(ROUTINE_PRESETS.map((p) => p.id))}
            </div>
          </div>
        )}

        {tab === 'members' && (
          <div className="mx-auto max-w-2xl flex flex-col gap-3">
            {membersBlock()}
            {(canInvite || canInviteAgent) && (
              <div className="flex gap-2">
                {canInvite && (
                  <KitButton
                    id="project-invite-person"
                    label={tx('projectHome.invite_a_person')}
                    icon="UserPlus"
                    variant="primary"
                    onPress={onInvite}
                  />
                )}
                {canInviteAgent && (
                  <KitButton
                    id="project-invite-agent"
                    label={tx('projectHome.add_an_agent')}
                    icon="Bot"
                    onPress={onAddAgent}
                  />
                )}
              </div>
            )}
          </div>
        )}

        {tab === 'files' && (
          <div className="flex min-h-[24rem]">
            <ProjectFiles
              projectId={project.id}
              projectName={project.name}
              ownerId={sharedOwnerId}
              readOnly={!canWrite}
              disabled={project.pending_cloud}
            />
          </div>
        )}
      </div>
    </div>
  );
};
