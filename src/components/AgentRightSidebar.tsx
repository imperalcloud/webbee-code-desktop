import React from 'react';
import {
  CheckCircle2,
  Cloud,
  FileDiff,
  FolderCode,
  ListChecks,
  MessageSquare,
  Network,
  PauseCircle,
  Radio,
  Share2,
  Terminal as TerminalIcon,
  Users,
  X,
} from 'lucide-react';
import { Button, IconButton } from '@imperal/ui-kit/controls';
import { AttachedResourceRow } from './AttachedResourceRow';
import type { ActivityGroupEntry, OrchestraRoom, WorkspaceProject } from '@imperal/ui-kit/work';
import { planItemNote } from '../lib/proofs';
import type { ObservedRemoteAgent } from '../lib/remoteAgentSteering';
import { tx, txOr } from '../lib/i18n';

export interface RightSidebarTodoItem {
  n: number;
  content: string;
  status: 'pending' | 'in_progress' | 'completed' | 'cancelled' | 'blocked';
  blocked_on?: string;
  answered?: string;
  proof?: { kind?: string; paths?: string[]; check?: string };
}

export interface AgentRightSidebarProps {
  open: boolean;
  onClose: () => void;
  title?: string;
  /** Execution plan items (shown here instead of auto-expanding above the chat) */
  todos?: RightSidebarTodoItem[];
  /** Local workspace folder attached to this agent (null/undefined for cloud mode) */
  project?: WorkspaceProject | null;
  running?: boolean;
  /** Optional activity steps from the latest cloud turn when no todo plan exists */
  activities?: ActivityGroupEntry[];
  /** Rooms this agent currently participates in */
  inRooms?: Array<{ room: OrchestraRoom; role?: string }>;
  /** Collaborators who have access to this agent or chat */
  sharedWith?: Array<{ id: string; label: string; kind: string; right?: string | null }>;
  /** Observed remote / cloud / CLI agent metadata when steering an external agent */
  observedRemoteAgent?: ObservedRemoteAgent | null;
  /** Actions */
  onPickFolder?: () => void;
  onDetachFolder?: () => void;
  onOpenChanges?: () => void;
  onToggleTerminal?: () => void;
  terminalOpen?: boolean;
  onOpenRooms?: () => void;
  onOpenShare?: () => void;
  onOpenAgentsRoom?: () => void;
}

/**
 * Collapsible Right Inspector Sidebar for Chats & Agents.
 * Closed by default — never hijacks vertical space above the messages.
 * Houses the Execution Plan (todos), Workspace & Local Tools, Rooms & Access,
 * and live session context in one calm, toggleable drawer.
 */
export const AgentRightSidebar: React.FC<AgentRightSidebarProps> = ({
  open,
  onClose,
  title,
  todos = [],
  project,
  running = false,
  activities = [],
  inRooms = [],
  sharedWith = [],
  observedRemoteAgent,
  onPickFolder,
  onDetachFolder,
  onOpenChanges,
  onToggleTerminal,
  terminalOpen = false,
  onOpenRooms,
  onOpenShare,
  onOpenAgentsRoom,
}) => {
  if (!open) return null;

  const completedTodos = todos.filter((item) => item.status === 'completed').length;
  const progressPct = todos.length > 0 ? Math.round((completedTodos / todos.length) * 100) : 0;

  const body = (
    <div className="flex flex-col h-full min-h-0">
      {/* Header */}
      <div className="h-14 px-3.5 border-b divide-hairline flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <ListChecks className="h-4 w-4 shrink-0" />
          <span className="text-xs font-semibold text-body truncate">
            {title || tx('rightSidebar.title')}
          </span>
        </div>
        <IconButton
          data-testid="right-sidebar-close-btn"
          label={tx('localAgentPane.close')}
          icon={<X className="h-3.5 w-3.5" />}
          size="xs"
          onClick={onClose}
        />
      </div>

      {/* Scrollable Inspector Content */}
      <div className="flex-1 min-h-0 overflow-y-auto p-3 flex flex-col gap-3">
        {/* 1. Execution Plan (never jumps above the chat; lives cleanly here) */}
        <section
          data-testid="right-sidebar-execution-plan"
          className="agent-right-sidebar-section p-3 flex flex-col gap-2"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 min-w-0">
              <ListChecks className="h-3.5 w-3.5 shrink-0" />
              <span className="text-xs font-semibold text-body truncate">
                {tx('rightSidebar.plan_heading')}
              </span>
            </div>
            {todos.length > 0 && (
              <span className="plan-step-badge plan-step-badge-active">
                {completedTodos}/{todos.length}
              </span>
            )}
          </div>

          {todos.length > 0 && (
            <div className="agent-right-sidebar-progress-track">
              <div
                className="agent-right-sidebar-progress-fill"
                style={{ width: `${progressPct}%` }}
              />
            </div>
          )}

          {todos.length === 0 ? (
            <p className="text-2xs text-muted leading-relaxed">
              {tx('rightSidebar.plan_empty')}
            </p>
          ) : (
            <div className="flex flex-col gap-1">
              {todos.map((item) => {
                const isActive = item.status === 'in_progress';
                const isDone = item.status === 'completed';
                const isBlocked = item.status === 'blocked';
                const note = planItemNote(item);
                return (
                  <div
                    key={item.n}
                    data-testid={`right-sidebar-todo-${item.n}`}
                    className={`plan-step-row flex items-start gap-2 px-2 py-1.5 text-xs ${
                      isActive ? 'plan-step-row-active' : ''
                    }`}
                  >
                    {isDone ? (
                      <CheckCircle2 className="h-3.5 w-3.5 mt-0.5 shrink-0" />
                    ) : isBlocked ? (
                      item.answered ? (
                        <MessageSquare className="h-3.5 w-3.5 mt-0.5 shrink-0" />
                      ) : (
                        <PauseCircle className="h-3.5 w-3.5 mt-0.5 shrink-0" />
                      )
                    ) : (
                      <span
                        className={`mt-1.5 status-dot shrink-0 ${
                          isActive ? 'status-dot-work' : 'status-dot-idle'
                        }`}
                      />
                    )}
                    <div className="flex-1 min-w-0">
                      <div
                        className={
                          isDone
                            ? 'line-through text-muted'
                            : isActive
                              ? 'text-body font-medium'
                              : 'text-body'
                        }
                      >
                        <span className="font-mono text-2xs text-subtle mr-1">#{item.n}</span>
                        {item.content}
                      </div>
                      {note && (
                        <div className="text-2xs text-muted mt-0.5 break-words">{note}</div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* 2. Remote Observed Agent Context (when viewing an external/cloud/CLI agent) */}
        {observedRemoteAgent && (
          <section
            data-testid="right-sidebar-remote-context"
            className="agent-right-sidebar-section p-3 flex flex-col gap-2"
          >
            <div className="flex items-center gap-1.5">
              <Cloud className="h-3.5 w-3.5 shrink-0" />
              <span className="text-xs font-semibold text-body truncate">
                {tx('rightSidebar.remote_agent_heading')}
              </span>
            </div>
            <div className="flex flex-col gap-1 text-2xs text-muted">
              <div className="flex items-center justify-between gap-2">
                <span>{tx('rightSidebar.status_label')}</span>
                <span className="text-body font-medium">{observedRemoteAgent.state}</span>
              </div>
              {observedRemoteAgent.whereLabel && (
                <div className="flex items-center justify-between gap-2">
                  <span>{tx('rightSidebar.device_label')}</span>
                  <span className="text-body truncate">{observedRemoteAgent.whereLabel}</span>
                </div>
              )}
              {(observedRemoteAgent.task || observedRemoteAgent.step) && (
                <div className="flex items-center justify-between gap-2">
                  <span>{tx('rightSidebar.activity_label')}</span>
                  <span className="text-body truncate">{observedRemoteAgent.step || observedRemoteAgent.task}</span>
                </div>
              )}
            </div>
            {onOpenAgentsRoom && (
              <Button size="xs" fullWidth onClick={onOpenAgentsRoom}>
                <Network className="h-3 w-3" />
                <span>{tx('localAgentPane.show_in_the_agents_room')}</span>
              </Button>
            )}
          </section>
        )}

        {/* 3. Workspace & Local Tools */}
        {!observedRemoteAgent && (onPickFolder || project) && (
          <section
            data-testid="right-sidebar-workspace"
            className="agent-right-sidebar-section p-3 flex flex-col gap-2"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 min-w-0">
                {project ? (
                  <FolderCode className="h-3.5 w-3.5 shrink-0" />
                ) : (
                  <Radio className="h-3.5 w-3.5 shrink-0" />
                )}
                <span className="text-xs font-semibold text-body truncate">
                  {project ? tx('rightSidebar.workspace_local') : tx('rightSidebar.workspace_cloud')}
                </span>
              </div>
            </div>

            {project ? (
              <>
                <AttachedResourceRow
                  size="md"
                  testId="right-sidebar-folder-row"
                  icon={<FolderCode className="h-3.5 w-3.5 shrink-0" />}
                  label={project.name}
                  sublabel={project.path}
                  title={onPickFolder ? tx('rightSidebar.change_folder') : project.path}
                  onSelect={onPickFolder}
                  onDetach={onDetachFolder}
                  detachDisabled={running}
                  detachLabel={tx('rightSidebar.detach_folder')}
                  detachTestId="right-sidebar-detach-folder-btn"
                  confirmDetach={{
                    title: tx('rightSidebar.detach_warning_title'),
                    body: tx('rightSidebar.detach_warning_body'),
                    confirmLabel: tx('rightSidebar.detach_confirm'),
                    cancelLabel: tx('conversationsView.cancel'),
                    confirmTestId: 'right-sidebar-detach-confirm',
                    confirmYesTestId: 'right-sidebar-detach-confirm-yes',
                  }}
                />
                {(onOpenChanges || onToggleTerminal) && (
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    {onOpenChanges && (
                      <Button size="xs" onClick={onOpenChanges}>
                        <FileDiff className="h-3 w-3" />
                        <span>{tx('localAgentPane.changes')}</span>
                      </Button>
                    )}
                    {onToggleTerminal && (
                      <Button size="xs" onClick={onToggleTerminal}>
                        <TerminalIcon className="h-3 w-3" />
                        <span>{terminalOpen ? tx('rightSidebar.hide_terminal') : tx('localAgentPane.terminal')}</span>
                      </Button>
                    )}
                  </div>
                )}
              </>
            ) : (
              <>
                <p className="text-2xs text-muted leading-relaxed">
                  {tx('folderGuide.cloud_explain')}
                </p>
                {onPickFolder && (
                  <Button size="xs" variant="primary" fullWidth onClick={onPickFolder}>
                    <FolderCode className="h-3.5 w-3.5" />
                    <span>{tx('folderGuide.attach_btn')}</span>
                  </Button>
                )}
              </>
            )}
          </section>
        )}

        {/* 4. Collaboration: Rooms & Shared Access */}
        {(onOpenRooms || onOpenShare || inRooms.length > 0 || sharedWith.length > 0) && (
          <section
            data-testid="right-sidebar-collab"
            className="agent-right-sidebar-section p-3 flex flex-col gap-2"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 min-w-0">
                <Users className="h-3.5 w-3.5 shrink-0" />
                <span className="text-xs font-semibold text-body truncate">
                  {tx('rightSidebar.collab_heading')}
                </span>
              </div>
              {sharedWith.length > 0 && (
                <span className="plan-step-badge">{sharedWith.length}</span>
              )}
            </div>

            {inRooms.length > 0 && (
              <div className="flex flex-col gap-1">
                <span className="text-2xs text-subtle uppercase font-semibold">
                  {tx('localAgentPane.rooms')}
                </span>
                {inRooms.map(({ room, role }) => (
                  <div
                    key={room.id}
                    className="flex items-center justify-between gap-2 text-xs text-body py-0.5"
                  >
                    <span className="truncate">{room.name || room.id}</span>
                    {role && <span className="text-2xs text-primary shrink-0">{role}</span>}
                  </div>
                ))}
              </div>
            )}

            {sharedWith.length > 0 && (
              <div className="flex flex-col gap-1">
                <span className="text-2xs text-subtle uppercase font-semibold">
                  {tx('localAgentPane.tab_access')}
                </span>
                {sharedWith.slice(0, 6).map((member) => {
                  const rightLabel = member.right
                    ? txOr(`access.right.${String(member.right)}`, String(member.right))
                    : '';
                  return (
                    <div
                      key={`${member.kind}:${member.id}`}
                      className="flex items-center justify-between gap-2 text-xs text-body py-0.5"
                    >
                      <span className="truncate">{member.label}</span>
                      {rightLabel && <span className="text-2xs text-subtle shrink-0">{rightLabel}</span>}
                    </div>
                  );
                })}
              </div>
            )}

            {inRooms.length === 0 && sharedWith.length === 0 && (
              <p className="text-2xs text-muted leading-relaxed">
                {tx('rightSidebar.collab_empty')}
              </p>
            )}

            <div className="flex flex-wrap gap-1.5 pt-1">
              {onOpenRooms && (
                <Button size="xs" onClick={onOpenRooms}>
                  <Users className="h-3 w-3" />
                  <span>{tx('localAgentPane.rooms')}</span>
                </Button>
              )}
              {onOpenShare && (
                <Button size="xs" onClick={onOpenShare}>
                  <Share2 className="h-3 w-3" />
                  <span>{tx('conversationsView.share')}</span>
                </Button>
              )}
              {onOpenAgentsRoom && !observedRemoteAgent && (
                <Button size="xs" onClick={onOpenAgentsRoom}>
                  <Network className="h-3 w-3" />
                  <span>{tx('rightSidebar.agents_room_short')}</span>
                </Button>
              )}
            </div>
          </section>
        )}

        {/* 5. Recent Steps (for cloud turns that emit live activity steps) */}
        {activities.length > 0 && (
          <section
            data-testid="right-sidebar-activity"
            className="agent-right-sidebar-section p-3 flex flex-col gap-1.5"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-body">
                {tx('rightSidebar.recent_steps')}
              </span>
              <span className="plan-step-badge">{activities.length}</span>
            </div>
            <div className="flex flex-col gap-1">
              {activities.slice(-8).map((act) => (
                <div key={act.id} className="text-2xs text-muted truncate">
                  {act.tool ? `${act.tool}${act.summary ? ` · ${act.summary}` : ''}` : act.text || act.phase || act.kind}
                </div>
              ))}
            </div>
          </section>
        )}
      </div>
    </div>
  );

  return (
    <>
      {/* Desktop docked right inspector sidebar */}
      <aside
        data-testid="agent-right-sidebar"
        aria-label={tx('rightSidebar.title')}
        className="hidden lg:flex shrink-0 flex-col min-h-0 agent-right-sidebar"
      >
        {body}
      </aside>

      {/* Mobile / tablet slide-over sheet */}
      <div className="lg:hidden">
        <div
          className="agent-right-sidebar-mobile-backdrop"
          aria-hidden="true"
          onClick={onClose}
        />
        <aside
          data-testid="agent-right-sidebar-mobile"
          aria-label={tx('rightSidebar.title')}
          className="agent-right-sidebar-mobile-sheet flex flex-col min-h-0"
        >
          {body}
        </aside>
      </div>
    </>
  );
};
