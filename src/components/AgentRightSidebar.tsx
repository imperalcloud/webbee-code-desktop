import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  CheckCircle2,
  Cloud,
  FileCode,
  FileDiff,
  FileImage,
  Files,
  FileText,
  FolderCode,
  FolderOpen,
  Globe,
  Laptop,
  ListChecks,
  MessageSquare,
  Network,
  PauseCircle,
  Radio,
  Search,
  Share2,
  Terminal as TerminalIcon,
  Users,
  X,
} from 'lucide-react';
import { Button, IconButton } from '@imperal/ui-kit/controls';
import {
  WorkspaceRightDrawer,
  WorkspaceSummaryCard,
  WorkspaceSummaryMetrics,
  WorkspaceSummarySection,
  type WorkspaceUsageMetrics,
} from '@imperal/ui-kit/workspace';
import { AttachedResourceRow } from './AttachedResourceRow';
import { DesktopEmbeddedBrowser } from './DesktopEmbeddedBrowser';
import { DesktopFileViewerModal } from './DesktopFileViewerModal';
import { OsFileAccessBanner } from './OsFileAccessBanner';
import type { ActivityGroupEntry, OrchestraRoom, WorkspaceProject } from '@imperal/ui-kit/work';
import {
  filterDesktopChatFiles,
  formatDesktopFileSize,
  type DesktopFileItem,
} from '../lib/chatFilesPanel';
import {
  ensureDesktopBrowserEventBridge,
  getDesktopBrowserState,
  subscribeDesktopBrowser,
} from '../lib/desktopBrowser';
import { planItemNote } from '../lib/proofs';
import type { ObservedRemoteAgent } from '../lib/remoteAgentSteering';
import { useOptionalWorkspaceLayout } from '../lib/workspaceLayoutContext';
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
  /** Canonical session usage metrics (worked, steps, tokens in/cache/out, credits) */
  usageMetrics?: WorkspaceUsageMetrics;
  /** Local workspace folder attached to this agent (null/undefined for whole-computer or cloud mode) */
  project?: WorkspaceProject | null;
  /** Effective access mode for this pane: `'computer'` (whole computer ~), `'folder'` (strictly confined), or `'cloud'` (cloud-only chat). */
  workspaceMode?: 'computer' | 'folder' | 'cloud';
  running?: boolean;
  /** Optional activity steps from the latest cloud turn when no todo plan exists */
  activities?: ActivityGroupEntry[];
  /** Rooms this agent currently participates in */
  inRooms?: Array<{ room: OrchestraRoom; role?: string }>;
  /** Collaborators who have access to this agent or chat */
  sharedWith?: Array<{ id: string; label: string; kind: string; right?: string | null }>;
  /** Observed remote / cloud / CLI agent metadata when steering an external agent */
  observedRemoteAgent?: ObservedRemoteAgent | null;
  /** Files associated with this chat/agent (generated PDFs/images, attachments, File Bus, local workspace) */
  files?: DesktopFileItem[];
  /** Optional custom handler when a file row is clicked (defaults to built-in DesktopFileViewerModal) */
  onOpenFile?: (file: DesktopFileItem) => void;
  /** Optional callback after saving edits to a local workspace file inside the built-in viewer */
  onFileSaved?: (file: DesktopFileItem, nextContent: string) => void;
  /** Optional quick action to ask Webbee to edit/regenerate a file from the viewer */
  onAskWebbeeToEditFile?: (file: DesktopFileItem) => void;
  /** Optional quick action to ask Webbee about the currently opened URL in the built-in browser */
  onAskWebbeeAboutPage?: (url: string) => void;
  /** Actions */
  onConnectComputer?: () => void;
  onPickFolder?: () => void;
  onDetachFolder?: () => void;
  onOpenChanges?: () => void;
  onToggleTerminal?: () => void;
  terminalOpen?: boolean;
  onOpenRooms?: () => void;
  onOpenShare?: () => void;
  onOpenAgentsRoom?: () => void;
}

function renderSidebarFileIcon(kind: DesktopFileItem['kind']): React.ReactNode {
  switch (kind) {
    case 'image':
      return <FileImage className="h-3.5 w-3.5 shrink-0" />;
    case 'code':
      return <FileCode className="h-3.5 w-3.5 shrink-0" />;
    default:
      return <FileText className="h-3.5 w-3.5 shrink-0" />;
  }
}

function fileSourceBadgeLabel(source: DesktopFileItem['source']): string {
  switch (source) {
    case 'generated':
      return tx('rightSidebar.files_source_generated');
    case 'attachment':
      return tx('rightSidebar.files_source_attachment');
    case 'bus':
      return tx('rightSidebar.files_source_bus');
    case 'workspace':
      return tx('rightSidebar.files_source_workspace');
  }
}

/**
 * Zone 4: Collapsible Right Summary / Inspector Drawer for Chats & Agents.
 * Closed by default - never hijacks vertical space above the messages.
 * When mounted inside WorkspaceLayoutProvider, portals cleanly into WorkspaceShell's
 * canonical 312px Zone 4 slot using WorkspaceRightDrawer + WorkspaceSummarySection.
 */
export const AgentRightSidebar: React.FC<AgentRightSidebarProps> = ({
  open,
  onClose,
  title,
  todos = [],
  usageMetrics,
  project,
  workspaceMode,
  running = false,
  activities = [],
  inRooms = [],
  sharedWith = [],
  observedRemoteAgent,
  files = [],
  onOpenFile,
  onFileSaved,
  onAskWebbeeToEditFile,
  onAskWebbeeAboutPage,
  onConnectComputer,
  onPickFolder,
  onDetachFolder,
  onOpenChanges,
  onToggleTerminal,
  terminalOpen = false,
  onOpenRooms,
  onOpenShare,
  onOpenAgentsRoom,
}) => {
  const layout = useOptionalWorkspaceLayout();
  const rightHostEl = layout?.rightHostEl ?? null;
  const [activeTab, setActiveTab] = useState<'overview' | 'browser'>('overview');
  const [browserAgentActive, setBrowserAgentActive] = useState<boolean>(
    () => getDesktopBrowserState().agentControl.active
  );
  const lastAutoOpenRevRef = useRef<number>(getDesktopBrowserState().autoOpenRevision);
  const [fileQuery, setFileQuery] = useState('');
  const [fileFilter, setFileFilter] = useState<'all' | 'generated' | 'workspace'>('all');
  const [internalViewerFile, setInternalViewerFile] = useState<DesktopFileItem | null>(null);

  useEffect(() => {
    ensureDesktopBrowserEventBridge();
    return subscribeDesktopBrowser(() => {
      const next = getDesktopBrowserState();
      setBrowserAgentActive(next.agentControl.active);
      if (next.autoOpenRevision > lastAutoOpenRevRef.current) {
        lastAutoOpenRevRef.current = next.autoOpenRevision;
        setActiveTab('browser');
      }
    });
  }, []);

  const hasWorkspaceFiles = useMemo(() => files.some((f) => f.source === 'workspace'), [files]);
  const hasGeneratedFiles = useMemo(() => files.some((f) => f.source !== 'workspace'), [files]);
  const visibleFiles = useMemo(
    () => filterDesktopChatFiles(files, fileQuery, fileFilter),
    [files, fileQuery, fileFilter]
  );

  const handleSelectFile = (item: DesktopFileItem) => {
    if (onOpenFile) {
      onOpenFile(item);
    } else {
      setInternalViewerFile(item);
    }
  };

  // Never mount drawer DOM or portal content while collapsed (avoids offscreen elements past right edge).
  if (!open) {
    return internalViewerFile ? (
      <DesktopFileViewerModal
        file={internalViewerFile}
        onClose={() => setInternalViewerFile(null)}
        onSaved={onFileSaved}
        onAskWebbeeToEdit={onAskWebbeeToEditFile}
      />
    ) : null;
  }

  const effectiveWorkspaceMode: 'computer' | 'folder' | 'cloud' =
    workspaceMode ?? (project ? 'folder' : 'cloud');

  const completedTodos = todos.filter((item) => item.status === 'completed').length;
  const progressPct = todos.length > 0 ? Math.round((completedTodos / todos.length) * 100) : 0;

  const sections = (
    <div className="flex flex-col gap-3">
      {/* 0. Canonical Session Usage Metrics (Worked, Steps, Tokens in, Cache, Tokens out, Credits) */}
      {usageMetrics && (
        <WorkspaceSummaryMetrics
          data-testid="right-sidebar-summary-metrics"
          metrics={usageMetrics}
          metricLabels={{
            worked: tx('workspace.metrics.worked'),
            steps: tx('workspace.metrics.steps'),
            tokensIn: tx('workspace.metrics.tokens_in'),
            cache: tx('workspace.metrics.cache'),
            tokensOut: tx('workspace.metrics.tokens_out'),
            credits: tx('workspace.metrics.credits'),
          }}
        />
      )}

      {/* 0.5. Chat, Generated & Local Project Files (#101) */}
      <WorkspaceSummarySection
        data-testid="right-sidebar-files-section"
        heading={
          <span className="flex items-center justify-between gap-2 w-full">
            <span className="inline-flex items-center gap-1.5 min-w-0">
              <Files className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">{tx('rightSidebar.files_heading')}</span>
            </span>
            {files.length > 0 && (
              <span className="plan-step-badge">{files.length}</span>
            )}
          </span>
        }
      >
        <WorkspaceSummaryCard>
          <div className="flex flex-col gap-2">
            {files.length > 3 && (
              <div className="ws-4173-files-search">
                <Search className="h-3 w-3 shrink-0 text-subtle" aria-hidden="true" />
                <input
                  type="text"
                  value={fileQuery}
                  onChange={(e) => setFileQuery(e.target.value)}
                  placeholder={tx('rightSidebar.files_search')}
                  aria-label={tx('rightSidebar.files_search')}
                  className="ws-4173-files-search-input"
                  data-testid="right-sidebar-files-search"
                />
              </div>
            )}

            {hasWorkspaceFiles && hasGeneratedFiles && (
              <div className="ws-4173-files-filters" role="tablist">
                {(['all', 'generated', 'workspace'] as const).map((tab) => (
                  <button
                    key={tab}
                    type="button"
                    role="tab"
                    aria-selected={fileFilter === tab}
                    data-testid={`right-sidebar-files-filter-${tab}`}
                    className={`ws-4173-files-filter-btn${fileFilter === tab ? ' is-active' : ''}`}
                    onClick={() => setFileFilter(tab)}
                  >
                    {tx(`rightSidebar.files_filter_${tab}`)}
                  </button>
                ))}
              </div>
            )}

            {visibleFiles.length === 0 ? (
              <p className="text-2xs text-muted leading-relaxed">
                {tx('rightSidebar.files_empty')}
              </p>
            ) : (
              <div className="ws-4173-files-list" data-testid="right-sidebar-files-list">
                {visibleFiles.slice(0, 60).map((item) => {
                  const metaParts = [
                    fileSourceBadgeLabel(item.source),
                    item.language || (item.kind === 'pdf' ? 'PDF' : ''),
                    formatDesktopFileSize(item.size),
                  ].filter(Boolean);
                  return (
                    <button
                      key={item.id}
                      type="button"
                      data-testid={`right-sidebar-file-row-${item.id}`}
                      className="ws-4173-files-row"
                      title={item.relPath || item.name}
                      onClick={() => handleSelectFile(item)}
                    >
                      <span className={`ws-4173-files-row-icon is-${item.kind}`} aria-hidden="true">
                        {renderSidebarFileIcon(item.kind)}
                      </span>
                      <span className="ws-4173-files-row-body">
                        <span className="ws-4173-files-row-name">{item.name}</span>
                        {metaParts.length > 0 && (
                          <span className="ws-4173-files-row-meta">{metaParts.join(' · ')}</span>
                        )}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </WorkspaceSummaryCard>
      </WorkspaceSummarySection>

      {/* 1. Execution Plan (never jumps above the chat; lives cleanly in Zone 4) */}
      <WorkspaceSummarySection
        data-testid="right-sidebar-execution-plan"
        heading={
          <span className="flex items-center justify-between gap-2 w-full">
            <span className="inline-flex items-center gap-1.5 min-w-0">
              <ListChecks className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">{tx('rightSidebar.plan_heading')}</span>
            </span>
            {todos.length > 0 && (
              <span className="plan-step-badge plan-step-badge-active">
                {completedTodos}/{todos.length}
              </span>
            )}
          </span>
        }
      >
        <WorkspaceSummaryCard>
          <div className="flex flex-col gap-2">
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
          </div>
        </WorkspaceSummaryCard>
      </WorkspaceSummarySection>

      {/* 2. Remote Observed Agent Context */}
      {observedRemoteAgent && (
        <WorkspaceSummarySection
          data-testid="right-sidebar-remote-context"
          heading={
            <span className="inline-flex items-center gap-1.5 min-w-0">
              <Cloud className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">{tx('rightSidebar.remote_agent_heading')}</span>
            </span>
          }
        >
          <WorkspaceSummaryCard>
            <div className="flex flex-col gap-2">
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
                    <span className="text-body truncate">
                      {observedRemoteAgent.step || observedRemoteAgent.task}
                    </span>
                  </div>
                )}
              </div>
              {onOpenAgentsRoom && (
                <Button size="xs" fullWidth onClick={onOpenAgentsRoom}>
                  <Network className="h-3 w-3" />
                  <span>{tx('localAgentPane.show_in_the_agents_room')}</span>
                </Button>
              )}
            </div>
          </WorkspaceSummaryCard>
        </WorkspaceSummarySection>
      )}

      {/* 3. Workspace & Local Tools */}
      {!observedRemoteAgent && (onPickFolder || onConnectComputer || project) && (
        <WorkspaceSummarySection
          data-testid="right-sidebar-workspace"
          heading={
            <span className="inline-flex items-center gap-1.5 min-w-0">
              {effectiveWorkspaceMode === 'folder' ? (
                <FolderCode className="h-3.5 w-3.5 shrink-0" />
              ) : effectiveWorkspaceMode === 'computer' ? (
                <Laptop className="h-3.5 w-3.5 shrink-0" />
              ) : (
                <Radio className="h-3.5 w-3.5 shrink-0" />
              )}
              <span className="truncate">
                {effectiveWorkspaceMode === 'folder'
                  ? tx('rightSidebar.workspace_local')
                  : effectiveWorkspaceMode === 'computer'
                    ? tx('osAccess.whole_computer')
                    : tx('osAccess.cloud_only_label')}
              </span>
            </span>
          }
        >
          <WorkspaceSummaryCard>
            <div className="flex flex-col gap-2">
              {project ? (
                <>
                  <AttachedResourceRow
                    size="md"
                    testId="right-sidebar-folder-row"
                    icon={<FolderCode className="h-3.5 w-3.5 shrink-0" />}
                    label={project.name}
                    sublabel={project.path}
                    title={onPickFolder ? tx('osAccess.change_folder') : project.path}
                    onSelect={onPickFolder}
                    onDetach={onDetachFolder}
                    detachDisabled={running}
                    detachLabel={tx('osAccess.remove_folder_limit')}
                    detachTestId="right-sidebar-detach-folder-btn"
                    confirmDetach={{
                      title: tx('osAccess.remove_folder_limit_title'),
                      body: tx('osAccess.remove_folder_limit_body'),
                      confirmLabel: tx('osAccess.remove_folder_limit_confirm'),
                      cancelLabel: tx('conversationsView.cancel'),
                      confirmTestId: 'right-sidebar-detach-confirm',
                      confirmYesTestId: 'right-sidebar-detach-confirm-yes',
                    }}
                  />
                  <p className="text-2xs text-muted leading-relaxed">
                    {tx('osAccess.folder_restricted_desc')}
                  </p>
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
                          <span>
                            {terminalOpen
                              ? tx('rightSidebar.hide_terminal')
                              : tx('localAgentPane.terminal')}
                          </span>
                        </Button>
                      )}
                    </div>
                  )}
                </>
              ) : effectiveWorkspaceMode === 'computer' ? (
                <>
                  <p className="text-2xs text-muted leading-relaxed">
                    {tx('osAccess.whole_computer_desc')}
                  </p>
                  <OsFileAccessBanner variant="compact" />
                  <div className="flex flex-wrap gap-1.5 pt-0.5">
                    {onPickFolder && (
                      <Button size="xs" variant="primary" fullWidth={!onToggleTerminal} onClick={onPickFolder}>
                        <FolderOpen className="h-3.5 w-3.5" />
                        <span>{tx('osAccess.restrict_to_folder')}</span>
                      </Button>
                    )}
                    {onToggleTerminal && (
                      <Button size="xs" onClick={onToggleTerminal}>
                        <TerminalIcon className="h-3 w-3" />
                        <span>
                          {terminalOpen
                            ? tx('rightSidebar.hide_terminal')
                            : tx('localAgentPane.terminal')}
                        </span>
                      </Button>
                    )}
                  </div>
                </>
              ) : (
                <>
                  <p className="text-2xs text-muted leading-relaxed">
                    {tx('osAccess.connect_this_computer_desc')}
                  </p>
                  <div className="flex flex-col gap-1.5">
                    {onConnectComputer && (
                      <Button
                        size="xs"
                        variant="primary"
                        fullWidth
                        data-testid="right-sidebar-connect-computer-btn"
                        onClick={onConnectComputer}
                      >
                        <Laptop className="h-3.5 w-3.5" />
                        <span>{tx('osAccess.connect_this_computer')}</span>
                      </Button>
                    )}
                    {onPickFolder && (
                      <Button size="xs" fullWidth onClick={onPickFolder}>
                        <FolderOpen className="h-3.5 w-3.5" />
                        <span>{tx('osAccess.restrict_to_folder')}</span>
                      </Button>
                    )}
                  </div>
                </>
              )}
            </div>
          </WorkspaceSummaryCard>
        </WorkspaceSummarySection>
      )}

      {/* 4. Collaboration: Rooms & Shared Access */}
      {(onOpenRooms || onOpenShare || inRooms.length > 0 || sharedWith.length > 0) && (
        <WorkspaceSummarySection
          data-testid="right-sidebar-collab"
          heading={
            <span className="flex items-center justify-between gap-2 w-full">
              <span className="inline-flex items-center gap-1.5 min-w-0">
                <Users className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">{tx('rightSidebar.collab_heading')}</span>
              </span>
              {sharedWith.length > 0 && (
                <span className="plan-step-badge">{sharedWith.length}</span>
              )}
            </span>
          }
        >
          <WorkspaceSummaryCard>
            <div className="flex flex-col gap-2">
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
                        {rightLabel && (
                          <span className="text-2xs text-subtle shrink-0">{rightLabel}</span>
                        )}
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
            </div>
          </WorkspaceSummaryCard>
        </WorkspaceSummarySection>
      )}

      {/* 5. Recent Steps (for cloud turns that emit live activity steps) */}
      {activities.length > 0 && (
        <WorkspaceSummarySection
          data-testid="right-sidebar-activity"
          heading={
            <span className="flex items-center justify-between gap-2 w-full">
              <span>{tx('rightSidebar.recent_steps')}</span>
              <span className="plan-step-badge">{activities.length}</span>
            </span>
          }
        >
          <WorkspaceSummaryCard>
            <div className="flex flex-col gap-1">
              {activities.slice(-8).map((act) => (
                <div key={act.id} className="text-2xs text-muted truncate">
                  {act.tool
                    ? `${act.tool}${act.summary ? ` · ${act.summary}` : ''}`
                    : act.text || act.phase || act.kind}
                </div>
              ))}
            </div>
          </WorkspaceSummaryCard>
        </WorkspaceSummarySection>
      )}
    </div>
  );

  const drawerContent = (
    <div className="flex flex-col h-full min-h-0">
      <div className="ws-4173-right-tabs" role="tablist" aria-label={tx('rightSidebar.title')}>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'overview'}
          data-testid="right-sidebar-tab-overview"
          className={`ws-4173-right-tab-btn${activeTab === 'overview' ? ' is-active' : ''}`}
          onClick={() => setActiveTab('overview')}
        >
          <ListChecks className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate">{tx('rightSidebar.tab_overview')}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'browser'}
          data-testid="right-sidebar-tab-browser"
          className={`ws-4173-right-tab-btn${activeTab === 'browser' ? ' is-active' : ''}`}
          onClick={() => setActiveTab('browser')}
        >
          <Globe className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate">{tx('rightSidebar.tab_browser')}</span>
          {browserAgentActive && (
            <span
              className="ws-4173-right-tab-live-dot"
              data-testid="right-sidebar-tab-browser-live"
              aria-hidden="true"
            />
          )}
        </button>
      </div>
      {activeTab === 'browser' ? (
        <div className="ws-4173-right-browser-pane" data-testid="right-sidebar-browser-pane">
          <DesktopEmbeddedBrowser onAskWebbeeAboutPage={onAskWebbeeAboutPage} />
        </div>
      ) : (
        sections
      )}
    </div>
  );

  // Inside 4-zone WorkspaceShell: portal directly into Zone 4 (312px) for smooth slide transitions.
  if (rightHostEl) {
    return (
      <>
        {createPortal(
          <WorkspaceRightDrawer
            title={title || tx('workspace.drawer.summary_title')}
            onClose={onClose}
            closeLabel={tx('localAgentPane.close')}
            data-testid="agent-right-sidebar"
          >
            {drawerContent}
          </WorkspaceRightDrawer>,
          rightHostEl
        )}
        {internalViewerFile && (
          <DesktopFileViewerModal
            file={internalViewerFile}
            onClose={() => setInternalViewerFile(null)}
            onSaved={onFileSaved}
            onAskWebbeeToEdit={onAskWebbeeToEditFile}
          />
        )}
      </>
    );
  }

  // Fallback for standalone mobile/test rendering outside WorkspaceShell
  const fallbackBody = (
    <div className="flex flex-col h-full min-h-0">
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
      <div className="flex-1 min-h-0 overflow-y-auto p-3">{drawerContent}</div>
    </div>
  );

  return (
    <>
      <aside
        data-testid="agent-right-sidebar"
        aria-label={tx('rightSidebar.title')}
        className="hidden lg:flex shrink-0 flex-col min-h-0 agent-right-sidebar"
      >
        {fallbackBody}
      </aside>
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
          {fallbackBody}
        </aside>
      </div>
      {internalViewerFile && (
        <DesktopFileViewerModal
          file={internalViewerFile}
          onClose={() => setInternalViewerFile(null)}
          onSaved={onFileSaved}
          onAskWebbeeToEdit={onAskWebbeeToEditFile}
        />
      )}
    </>
  );
};
