import { AgentToolsBanner } from '../../components/AgentToolsBanner';
import { AgentRightSidebar } from '../../components/AgentRightSidebar';
import { AttachedResourceRow } from '../../components/AttachedResourceRow';
import { DesktopComposerIsland } from '../../components/DesktopComposerIsland';
import {
  DesktopChatOutline,
  type ChatOutlineSection,
  type ChatPinnedItem,
} from '../../components/DesktopChatOutline';
import { ChatSelectionToolbar, type ChatSelectionPayload } from '../../components/ChatSelectionToolbar';
import { buildAgentTimelineOutlineSections } from '../../lib/chatOutline';
import type { PairableAgentOption } from '../../components/ComposerPairAgentControl';
import { OsFileAccessBanner } from '../../components/OsFileAccessBanner';
import { PortalPopover } from '../../components/PortalPopover';
import { TwoStepGateControl } from '../../components/TwoStepGateControl';
import { WorkspaceBreadcrumb } from '../../components/WorkspaceBreadcrumb';
import { MAX_FILE_BUS_UPLOAD_BYTES, MAX_FILE_MB } from '../../lib/fileLimits';
import { AgentAccessPanel } from '../../components/AgentAccessPanel';
import { useOptionalWorkspaceLayout } from '../../lib/workspaceLayoutContext';
import { WorkspaceSpentControl, WorkspaceTopbar } from '@imperal/ui-kit/workspace';
import { SocialShareCardModal } from '../../components/SocialShareCardModal';
import {
  computeAgentSessionMetrics,
  getPersistedSessionUsage,
  hydratePersistedSessionMetrics,
  mergeSessionUsageFallbacks,
  recordPersistedSessionUsage,
  snapshotToUsageFallback,
  subscribeSessionMetrics,
  toWorkspaceUsageMetrics,
  type SessionUsageFallback,
} from '../../lib/sessionMetrics';
import { agentCloudId } from './agentSessionsStore';
import {
  clearChatDraft,
  getChatDraft,
  saveChatDraft,
  type ChatDraftEntry,
} from '../../lib/chatDrafts';
import {
  addPinnedExcerpt,
  getChatPinsRevision,
  getPinnedExcerpts,
  getPinnedMessageIds,
  subscribeChatPins,
  togglePinnedMessage,
} from '../../lib/chatPins';
import { enqueueLocalMutation, getLocalMutationOwner } from '../../lib/localFirstSync';
import {
  applyComposerModeChange,
  applyComposerModelChange,
  hydrateComposerPrefsFromLocalDb,
  resolveComposerSessionSettings,
  subscribeComposerPrefs,
  syncComposerTandemWithRooms,
  type CloudComposerSnapshot,
} from '../../lib/composerSync';
import { useExclusivePopover } from '@imperal/ui-kit/work';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  cancelJob,
  filterHeldForSession,
  filterJobsForSession,
  sendToBackground,
  sinceText,
  useLocalWork,
} from '../../lib/localJobs';
import { KeyCaps } from '@imperal/ui-kit/shell';
import { requestOpenAgent } from '../../lib/openAgentRequest';
import { RemoteControlModal } from '../../components/RemoteControlModal';
import { useRemoteStatus } from '../../lib/remoteControl';
import {
  MoreHorizontal,
  Check,
  ChevronDown,
  Cloud,
  FileDiff,
  Folder,
  FolderCode,
  FolderOpen,
  Laptop,
  LogOut,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  Pin,
  Plus,
  RefreshCw,
  RotateCcw,
  Share2,
  ShieldAlert,
  SlidersHorizontal,
  Sparkles,
  Terminal as TerminalIcon,
  Users,
  X,
  Network,
  GitCommitHorizontal,
  MonitorSmartphone,
  Bot,
} from 'lucide-react';
import { AgentMessageCard } from '@imperal/ui-kit/work';
import { ChatBubble, ChatFeed } from '@imperal/ui-kit/work';
import { AgentStopNotice } from '../../components/AgentStopNotice';
import { ChatErrorLine } from '@imperal/ui-kit/work';
import { AgentMsgFooter } from '../../components/AgentMsgFooter';
import {
  AnswerColumnRow,
  CHAT_FEED,
  ChatLiveTurn,
  LIVE_STEPS_ID,
  StepsToggle,
  bubbleRadius,
  dayLabel,
  groupPosition,
  liveLineOf,
  showsAvatar,
  speakerGap,
  turnSteps,
  withDayLine,
} from './chatFeed';
import { isAgentMessage } from '@imperal/ui-kit/work';
import { invokeCommand, isTauriEnvironment } from '../../lib/bridge';
import { listBusFiles, uploadFileToBus, type FileRef } from '../../lib/files';
import {
  collectDesktopChatFiles,
  type DesktopFileItem,
  type LocalWorkspaceDirEntry,
} from '../../lib/chatFilesPanel';
import {
  ensureDesktopBrowserEventBridge,
  getDesktopBrowserState,
  subscribeDesktopBrowser,
  syncAgentBrowserFromActivities,
} from '../../lib/desktopBrowser';
import {
  buildImageRevisePrompt,
  extractChatInlineImages,
  type ChatInlineImageItem,
} from '../../lib/chatImages';
import { ChatInlineImages } from '../../components/ChatInlineImages';
import { extractChatInlineAudio } from '../../lib/chatAudio';
import { ChatInlineAudio } from '../../components/ChatInlineAudio';
import { DesktopFileViewerModal } from '../../components/DesktopFileViewerModal';
import {
  ORCHESTRA_ROLES,
  OrchestraRoomError,
  actOrchestraRoomWithRetry,
  createInitialOrchestraRoomState,
  formatOrchestraRoomChip,
  orchestraRoleLabel,
  orchestraStrings,
  refreshOrchestraRoomState,
  sanitizeOrchestraRoomId,
} from '../../lib/orchestraRooms';
import { usageReport } from '@imperal/ui-kit/work';
import { isPreviewRuntime, useI18n } from '../../lib/ui-helpers';
import {
  filterSlashSuggestions,
  formatCodeHelpMarkdown,
  handleAgentModelCycleShortcut,
  parseCodeSlashCommand,
  slashCommandDesc,
} from '../code/codeCommands';
import { TerminalTab } from '../terminal/TerminalTab';
import { type UnifiedComposerAttachment, type UnifiedTtsReplyMode } from '@imperal/ui-kit/work';
import { type MessageUsageData } from '@imperal/ui-kit/work';
import { createAttachmentPreviewUrl } from '@imperal/ui-kit/work';
import { useVoiceDictation } from '../../hooks/useVoiceDictation';
import { mobileAudioPlayer } from '../mobile/mobileVoice';
import { AgentActivityGroup, type ActivityGroupEntry } from '@imperal/ui-kit/work';
import type { AgentMode, DesktopSettings, ModelTier, RepoChanges, OrchestraRole, OrchestraRoom, OrchestraRoomState, WorkspaceProject } from '@imperal/ui-kit/work';
import type { AgentSessionRuntimeState } from './agentSessionsStore';
import { tx, txOr } from '../../lib/i18n';
import { Button, IconButton, Input, ListRow, Menu as KitMenu, Select } from '@imperal/ui-kit/controls';

export interface LocalAgentPaneProps {
  session: AgentSessionRuntimeState;
  settings: DesktopSettings;
  resolvedTheme?: 'dark' | 'light';
  onUpdateSession: (updater: (session: AgentSessionRuntimeState) => AgentSessionRuntimeState) => void;
  onUpdateSettings: (patch: Partial<DesktopSettings>) => void;
  onPickFolder: () => Promise<void>;
  /** Detach the local folder and switch this agent back to lightweight cloud mode (progressive disclosure). */
  onDetachFolder?: () => void;
  onCreateNewAgent: () => void;
  onSendTask: (task: string, files?: Array<{ file_id: string; name: string }>) => Promise<void>;
  onRemoveQueued?: (queueId: string) => void;
  onClearQueue?: () => void;
  onStop: () => Promise<void>;
  /** opens the one share window for this agent (POST /v1/shares) */
  onShareAgent?: () => void;
  /** Tooltip/hint shown when this agent cannot be shared yet (e.g., local-only without a cloud id). */
  shareDisabledReason?: string;
  /** opens the Agents room (the agent is selected there by requestOpenAgent) */
  onOpenAgentsRoom?: () => void;
  /** how many real shares this agent has (the cloud's /v1/shares) */
  sharedCount?: number;
  /** who this agent is already shared with (people and agents, with their rights) */
  sharedWith?: Array<{ id: string; label: string; kind: string; right?: string | null }>;
  onRespondConfirm: (reply: 'yes' | 'no') => Promise<void>;
  onModeChange: (mode: AgentMode) => Promise<void>;
  onTierChange: (tier: ModelTier) => Promise<void>;
  onMarathonToggle: () => void;
  onOpenDrawer: () => void;
  leftSidebarCollapsed?: boolean;
  onToggleLeftSidebar?: () => void;
  projectBreadcrumb?: { id: string; name: string; onOpenProject: () => void } | null;
  onBackToHome?: () => void;
  connectedSessionsSlot?: React.ReactNode;
  speakingMsgId?: string | null;
  onSpeakMessage?: (msgId: string, text: string) => void | Promise<void>;
  voiceReplyMode?: UnifiedTtsReplyMode;
  onChangeVoiceReplyMode?: (mode: UnifiedTtsReplyMode) => void;
  onOpenLiveVoice?: () => void;
  pairableAgents?: readonly PairableAgentOption[];
  /** Optional gateway/conversation lifetime usage fallback so totals stay unified across devices and history. */
  serverUsageFallback?: SessionUsageFallback | null;
  /** Optional authoritative cloud composer snapshot (mode, model tier, tandem room, access) for cross-device sync. */
  cloudComposerSnapshot?: CloudComposerSnapshot | null;
}

const MODE_ORDER: AgentMode[] = ['default', 'plan', 'autopilot'];

type LocalAgentAttachmentDraft = UnifiedComposerAttachment & { textContent?: string; rawFile?: File };

function restoreAgentAttachmentsFromDraft(
  entry: ChatDraftEntry<LocalAgentAttachmentDraft> | null
): LocalAgentAttachmentDraft[] {
  if (!entry) return [];
  if (Array.isArray(entry.runtimeAttachments) && entry.runtimeAttachments.length > 0) {
    return entry.runtimeAttachments;
  }
  return entry.attachments
    .filter((a) => Boolean(a.file_id || a.textContent || a.status === 'ready'))
    .map((a) => ({
      id: a.id,
      name: a.name,
      size: a.size ?? 0,
      mimeType: a.mime_type,
      status: a.file_id || a.textContent ? 'ready' : a.status === 'ready' ? 'ready' : 'error',
      progress: a.file_id || a.textContent ? 100 : 0,
      fileId: a.file_id,
      error: a.error,
      textContent: a.textContent,
    }));
}

export const LocalAgentPane: React.FC<LocalAgentPaneProps> = ({
  session,
  settings,
  resolvedTheme = 'dark',
  onUpdateSession,
  onUpdateSettings,
  onPickFolder,
  onDetachFolder,
  onCreateNewAgent,
  onSendTask,
  onRemoveQueued,
  onClearQueue,
  onStop,
  onShareAgent,
  shareDisabledReason,
  onOpenAgentsRoom,
  sharedCount = 0,
  sharedWith = [],
  onRespondConfirm,
  onModeChange,
  onTierChange,
  onMarathonToggle: _onMarathonToggle,
  onOpenDrawer,
  leftSidebarCollapsed = false,
  onToggleLeftSidebar,
  projectBreadcrumb = null,
  onBackToHome,
  connectedSessionsSlot,
  speakingMsgId,
  onSpeakMessage,
  voiceReplyMode = 'off',
  onChangeVoiceReplyMode,
  onOpenLiveVoice,
  pairableAgents,
  serverUsageFallback = null,
  cloudComposerSnapshot = null,
}) => {
  const { t, locale } = useI18n();
  const wsLayout = useOptionalWorkspaceLayout();

  const [prompt, setPrompt] = useState(
    () => getChatDraft<LocalAgentAttachmentDraft>(session.id)?.text ?? ''
  );
  const [agentAttachments, setAgentAttachments] = useState<LocalAgentAttachmentDraft[]>(() =>
    restoreAgentAttachmentsFromDraft(getChatDraft<LocalAgentAttachmentDraft>(session.id))
  );
  const hydratedDraftSessionIdRef = useRef<string>(session.id);
  const latestPromptRef = useRef(prompt);
  const latestAgentAttachmentsRef = useRef(agentAttachments);
  latestPromptRef.current = prompt;
  latestAgentAttachmentsRef.current = agentAttachments;

  useEffect(() => {
    const prevId = hydratedDraftSessionIdRef.current;
    if (prevId !== session.id) {
      if (prevId) {
        saveChatDraft(prevId, {
          text: latestPromptRef.current,
          attachments: latestAgentAttachmentsRef.current,
        });
      }
      const nextDraft = getChatDraft<LocalAgentAttachmentDraft>(session.id);
      hydratedDraftSessionIdRef.current = session.id;
      setPrompt(nextDraft?.text ?? '');
      setAgentAttachments(restoreAgentAttachmentsFromDraft(nextDraft));
    }
  }, [session.id]);

  useEffect(() => {
    if (hydratedDraftSessionIdRef.current !== session.id) return;
    saveChatDraft(session.id, {
      text: prompt,
      attachments: agentAttachments,
    });
  }, [session.id, prompt, agentAttachments]);
  const [agentAttachmentsPreparing, setAgentAttachmentsPreparing] = useState(false);
  const agentAttachPrepCountRef = useRef(0);
  const [rightSidebarOpen, setRightSidebarOpen] = useState(false);
  const [composerNoAsking, setComposerNoAsking] = useState(false);
  const [composerPrefsRev, setComposerPrefsRev] = useState(0);
  const effectiveRightOpen = wsLayout ? !wsLayout.rightCollapsed : rightSidebarOpen;
  const toggleRightSidebar = useCallback(() => {
    if (wsLayout) wsLayout.toggleRight();
    else setRightSidebarOpen((v) => !v);
  }, [wsLayout]);
  const closeRightSidebar = useCallback(() => {
    if (wsLayout) wsLayout.setRightCollapsed(true);
    else setRightSidebarOpen(false);
  }, [wsLayout]);
  const openRightSidebar = useCallback(() => {
    if (wsLayout) wsLayout.setRightCollapsed(false);
    else setRightSidebarOpen(true);
  }, [wsLayout]);
  const lastBrowserAutoOpenRevRef = useRef<number>(getDesktopBrowserState().autoOpenRevision);
  useEffect(() => {
    ensureDesktopBrowserEventBridge();
    return subscribeDesktopBrowser(() => {
      const rev = getDesktopBrowserState().autoOpenRevision;
      if (rev > lastBrowserAutoOpenRevRef.current) {
        lastBrowserAutoOpenRevRef.current = rev;
        openRightSidebar();
      }
    });
  }, [openRightSidebar]);
  const [renamingTitle, setRenamingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState(session.title);
  const [folderPopoverOpen, setFolderPopoverOpen] = useState(false);
  const folderBtnRef = useRef<HTMLButtonElement | null>(null);
  const roomsBtnRef = useRef<HTMLButtonElement | null>(null);
  const [accessPopoverOpen, setAccessPopoverOpen] = useState(false);
  const accessBtnRef = useRef<HTMLButtonElement | null>(null);
  const [confirmingClear, setConfirmingClear] = useState(false);
  const [terminalOpen, setTerminalOpen] = useState(false);
  // what the agent changed: every repository/worktree of its folder with uncommitted files or commits since it began
  const [gitDiffPanel, setGitDiffPanel] = useState<{
    repos: RepoChanges[];
    pick: { repo: string; kind: 'file' | 'commit'; key: string; untracked?: boolean } | null;
    diff: string;
  } | null>(null);
  const [loadingDiff, setLoadingDiff] = useState(false);
  const [loadingFileDiff, setLoadingFileDiff] = useState(false);

  // Orchestra Room & Granular Share Access state for this specific agent session
  const orchestraSessionId = agentCloudId(session) || session.id;
  const roomStrings = orchestraStrings(settings.language);
  const [roomState, setRoomState] = useState<OrchestraRoomState>(() =>
    createInitialOrchestraRoomState(orchestraSessionId)
  );
  const composerScopeKey = `agent:${orchestraSessionId}`;
  useEffect(() => {
    void hydrateComposerPrefsFromLocalDb(composerScopeKey);
    return subscribeComposerPrefs((changedKey) => {
      if (changedKey === composerScopeKey) {
        setComposerPrefsRev((v) => v + 1);
      }
    });
  }, [composerScopeKey]);

  const primaryRoomEntry = roomState.inRooms[0] ?? null;
  const resolvedAgentComposer = useMemo(
    () =>
      resolveComposerSessionSettings({
        scopeKey: composerScopeKey,
        cloud: {
          sessionIds: [
            agentCloudId(session),
            session.remoteSessionId,
            session.id,
            ...(cloudComposerSnapshot?.sessionIds ?? []),
          ],
          mode: cloudComposerSnapshot?.mode ?? null,
          modelTier: cloudComposerSnapshot?.modelTier ?? null,
          workingModel: cloudComposerSnapshot?.workingModel ?? null,
          roomId: primaryRoomEntry?.room ?? cloudComposerSnapshot?.roomId ?? null,
          roomName: cloudComposerSnapshot?.roomName ?? null,
          roomRole: primaryRoomEntry?.role ?? cloudComposerSnapshot?.roomRole ?? null,
          access: cloudComposerSnapshot?.access ?? null,
          isSharedFromOther: cloudComposerSnapshot?.isSharedFromOther,
        },
        rooms: roomState.rooms,
        defaults: {
          agentMode: session.mode,
          noAsking: composerNoAsking,
          modelTier: session.modelTier,
        },
      }),
    [
      composerScopeKey,
      composerPrefsRev,
      session.id,
      session.remoteSessionId,
      session.activeRunId,
      session.conversationId,
      session.mode,
      session.modelTier,
      composerNoAsking,
      primaryRoomEntry?.room,
      primaryRoomEntry?.role,
      roomState.rooms,
      cloudComposerSnapshot,
    ]
  );
  const [roomLoading, setRoomLoading] = useState(false);
  const [roomPopoverOpen, setRoomPopoverOpen] = useState(false);
  const [roomCreateMode, setRoomCreateMode] = useState(false);
  const [newRoomName, setNewRoomName] = useState('');
  const [newRoomGoal, setNewRoomGoal] = useState('');
  const [selectedRoomRoles, setSelectedRoomRoles] = useState<Record<string, OrchestraRole>>({});
  const [roomBusy, setRoomBusy] = useState<string | null>(null);
  const [roomError, setRoomError] = useState<string | null>(null);
  const [hoveredItemId, setHoveredItemId] = useState<string | null>(null);
  // the answer whose "N steps" are open, as in every chat
  const [openStepsId, setOpenStepsId] = useState<string | null>(null);
  const [headerScrolled, setHeaderScrolled] = useState(false);

  const bottomRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [timelineScrollEl, setTimelineScrollEl] = useState<HTMLDivElement | null>(null);
  const [outlineExpanded, setOutlineExpanded] = useState(false);
  const [flashedMsgId, setFlashedMsgId] = useState<string | null>(null);
  const [pinsRevision, setPinsRevision] = useState<number>(() => getChatPinsRevision());
  useEffect(() => subscribeChatPins(() => setPinsRevision(getChatPinsRevision())), []);
  const activeAgentPinKey = orchestraSessionId || session.id;
  const pinnedMsgIds = useMemo(
    () => (activeAgentPinKey ? getPinnedMessageIds(activeAgentPinKey) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [activeAgentPinKey, pinsRevision]
  );
  const pinnedExcerpts = useMemo(
    () => (activeAgentPinKey ? getPinnedExcerpts(activeAgentPinKey) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [activeAgentPinKey, pinsRevision]
  );
  const togglePinMessage = useCallback(
    (pinId: string) => {
      if (!activeAgentPinKey || !pinId) return;
      togglePinnedMessage(activeAgentPinKey, pinId);
    },
    [activeAgentPinKey]
  );
  const handlePinSelectionExcerpt = useCallback(
    (payload: ChatSelectionPayload) => {
      if (!activeAgentPinKey || !payload.text.trim()) return;
      addPinnedExcerpt(activeAgentPinKey, {
        messageId: payload.messageId,
        author: payload.author,
        text: payload.text,
      });
    },
    [activeAgentPinKey]
  );
  const formatTimelineTime = useCallback((ts: number | string): string | undefined => {
    const d = typeof ts === 'number' ? new Date(ts) : new Date(ts);
    if (Number.isNaN(d.getTime())) return undefined;
    try {
      return d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
    } catch {
      return undefined;
    }
  }, []);
  const agentOutlineSections = useMemo<ChatOutlineSection[]>(
    () =>
      buildAgentTimelineOutlineSections(session.timeline, {
        isAgentMessage,
        formatTime: formatTimelineTime,
      }),
    [session.timeline, formatTimelineTime]
  );
  const agentPinnedItems = useMemo<ChatPinnedItem[]>(() => {
    if (pinnedMsgIds.length === 0 && pinnedExcerpts.length === 0) return [];
    const byId = new Map(session.timeline.map((item) => [item.id, item]));
    const items: ChatPinnedItem[] = [];
    for (const id of pinnedMsgIds) {
      const item = byId.get(id);
      if (!item) continue;
      items.push({
        id,
        messageId: id,
        author: item.kind === 'user' ? 'You' : 'Webbee',
        ...(item.timestamp !== undefined ? { time: formatTimelineTime(item.timestamp) } : {}),
        text: (item.text || '').replace(/\s+/g, ' ').trim().slice(0, 180),
      });
    }
    for (const ex of pinnedExcerpts) {
      items.push({
        id: ex.id,
        messageId: ex.messageId,
        author: ex.author,
        text: ex.text,
      });
    }
    return items;
  }, [session.timeline, pinnedMsgIds, pinnedExcerpts, formatTimelineTime]);
  const handleJumpToMessage = useCallback((msgId: string) => {
    const container = timelineScrollRef.current;
    if (!container) return;
    const target = container.querySelector<HTMLElement>(
      `[data-chat-msg-id="${CSS.escape(msgId)}"]`
    );
    if (target) {
      const topClearance = 76;
      const containerRect = container.getBoundingClientRect();
      const targetRect = target.getBoundingClientRect();
      const nextTop = Math.max(
        0,
        container.scrollTop + (targetRect.top - containerRect.top) - topClearance
      );
      container.scrollTo({ top: nextTop, behavior: 'auto' });
      setFlashedMsgId(msgId);
      window.setTimeout(() => {
        setFlashedMsgId((cur) => (cur === msgId ? null : cur));
      }, 1450);
    }
  }, []);
  useEffect(() => {
    if (timelineScrollRef.current && timelineScrollRef.current !== timelineScrollEl) {
      setTimelineScrollEl(timelineScrollRef.current);
    }
  }, [session.id, wsLayout, session.timeline.length, timelineScrollEl]);
  const handleQuoteSelection = useCallback(
    (payload: ChatSelectionPayload) => {
      const clean = String(payload.text || '').replace(/\s+/g, ' ').trim();
      if (!clean) return;
      const formatted = `«${clean}»\n`;
      setPrompt((prev) => {
        if (!prev) return formatted;
        return prev.endsWith('\n') ? `${prev}${formatted}` : `${prev}\n${formatted}`;
      });
      window.requestAnimationFrame(() => {
        const ta = textareaRef.current;
        if (!ta) return;
        ta.focus();
        const len = ta.value.length;
        try {
          ta.setSelectionRange(len, len);
        } catch {
          // ignore selection range errors
        }
        ta.scrollTop = ta.scrollHeight;
      });
    },
    [setPrompt]
  );

  const timelineScrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setTitleDraft(session.title);
  }, [session.title]);

  const commitTitleRename = useCallback(() => {
    const trimmed = titleDraft.trim();
    setRenamingTitle(false);
    if (trimmed && trimmed !== session.title) {
      onUpdateSession((prev) => ({
        ...prev,
        title: trimmed,
        updatedAt: new Date().toISOString(),
      }));
      const cloudSid = agentCloudId(session);
      if (cloudSid) {
        if (getLocalMutationOwner()) {
          enqueueLocalMutation({
            kind: 'agent_rename',
            sessionId: cloudSid,
            label: trimmed,
          });
        } else {
          void invokeCommand('set_agent_session_label', {
            session_id: cloudSid,
            label: trimmed,
          }).catch(() => {});
        }
      }
    } else {
      setTitleDraft(session.title);
    }
  }, [titleDraft, session, onUpdateSession]);

  const cancelTitleRename = useCallback(() => {
    setTitleDraft(session.title);
    setRenamingTitle(false);
  }, [session.title]);

  // Reset transient panels when switching to another isolated agent session and focus prompt field
  useEffect(() => {
    setGitDiffPanel(null);
    setRoomPopoverOpen(false);
    setAccessPopoverOpen(false);
    setFolderPopoverOpen(false);
    setRenamingTitle(false);
    setConfirmingClear(false);
    setHeaderScrolled(false);
    const raf = window.requestAnimationFrame(() => {
      const active = document.activeElement;
      if (active && active.tagName === 'INPUT') return;
      textareaRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [session.id]);


  const reloadOrchestraRooms = useCallback(async () => {
    if (isPreviewRuntime()) {
      setRoomState({
        sessionId: orchestraSessionId,
        available: true,
        version: 1,
        inRooms: [],
        rooms: [],
        error: '',
      });
      return;
    }
    setRoomLoading(true);
    try {
      const next = await refreshOrchestraRoomState(orchestraSessionId);
      setRoomState(next);
      setRoomError(next.available === false && next.error ? next.error : null);
    } finally {
      setRoomLoading(false);
    }
  }, [orchestraSessionId]);

  useEffect(() => {
    void reloadOrchestraRooms();
  }, [reloadOrchestraRooms]);

  const roomChip = formatOrchestraRoomChip(roomState, settings.language);
  const roomMembershipMap = useMemo(
    () => new Map(roomState.inRooms.map((entry) => [entry.room, entry])),
    [roomState.inRooms]
  );

  const handleJoinOrchestraRoom = async (room: OrchestraRoom, roleOverride?: OrchestraRole) => {
    const role: OrchestraRole = roleOverride || selectedRoomRoles[room.id] || 'leads';
    setRoomBusy(`join:${room.id}`);
    setRoomError(null);
    try {
      await actOrchestraRoomWithRetry({
        op: 'join',
        room: room.id,
        version: roomState.version,
        session: orchestraSessionId,
        role,
      });
      await reloadOrchestraRooms();
    } catch (err) {
      setRoomError(err instanceof OrchestraRoomError ? err.message : String(err));
    } finally {
      setRoomBusy(null);
    }
  };

  const handleLeaveOrchestraRoom = async (roomId: string) => {
    setRoomBusy(`leave:${roomId}`);
    setRoomError(null);
    try {
      await actOrchestraRoomWithRetry({
        op: 'leave',
        room: roomId,
        version: roomState.version,
        session: orchestraSessionId,
      });
      await reloadOrchestraRooms();
    } catch (err) {
      setRoomError(err instanceof OrchestraRoomError ? err.message : String(err));
    } finally {
      setRoomBusy(null);
    }
  };

  const handleCreateOrchestraRoom = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newRoomName.trim();
    const roomId = sanitizeOrchestraRoomId(trimmed);
    if (!trimmed || !roomId) {
      setRoomError(
        tx('localAgentPane.enter_a_valid_room_name')
      );
      return;
    }
    setRoomBusy('open');
    setRoomError(null);
    try {
      await actOrchestraRoomWithRetry({
        op: 'open',
        room: roomId,
        version: roomState.version,
        name: trimmed,
        goal: newRoomGoal.trim() || undefined,
      });
      setNewRoomName('');
      setNewRoomGoal('');
      setRoomCreateMode(false);
      await reloadOrchestraRooms();
    } catch (err) {
      setRoomError(err instanceof OrchestraRoomError ? err.message : String(err));
    } finally {
      setRoomBusy(null);
    }
  };

  const appendNote = useCallback(
    (text: string, kind: 'note' | 'assistant' | 'error' = 'note') => {
      onUpdateSession((prev) => ({
        ...prev,
        updatedAt: new Date().toISOString(),
        timeline: [
          ...prev.timeline,
          {
            id: `${kind}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            kind,
            text,
            timestamp: Date.now(),
          },
        ],
      }));
    },
    [onUpdateSession]
  );

  /** One diff for one pick: a file (uncommitted, staged or new - git_diff synthesizes new files) or a commit */
  const loadPickDiff = useCallback(async (pick: NonNullable<typeof gitDiffPanel>['pick']): Promise<string> => {
    if (!pick) return '';
    if (pick.kind === 'commit') return invokeCommand<string>('git_show_commit', { root: pick.repo, hash: pick.key }).catch(() => '');
    const unstaged = await invokeCommand<string>('git_diff', { root: pick.repo, rel_path: pick.key, staged: false }).catch(() => '');
    if (unstaged.trim()) return unstaged;
    return invokeCommand<string>('git_diff', { root: pick.repo, rel_path: pick.key, staged: true }).catch(() => '');
  }, []);

  const handleLoadGitDiff = useCallback(
    async (projectOverride?: WorkspaceProject | null) => {
      const proj = projectOverride ?? session.project;
      if (!proj?.path) {
        appendNote(tx('localAgentPane.pick_a_folder_for_this'), 'note');
        return;
      }
      setLoadingDiff(true);
      try {
        const since = Math.floor(new Date(session.createdAt).getTime() / 1000) - 60;
        const repos = await invokeCommand<RepoChanges[]>('agent_changes', { root: proj.path, since_secs: Number.isFinite(since) ? since : 0 });
        // open on the first thing there is, so the panel is never an empty page with "pick something"
        const r0 = repos[0];
        const pick = r0
          ? r0.files[0]
            ? { repo: r0.path, kind: 'file' as const, key: r0.files[0].path, untracked: r0.files[0].untracked }
            : r0.commits[0]
              ? { repo: r0.path, kind: 'commit' as const, key: r0.commits[0].hash }
              : null
          : null;
        setGitDiffPanel({ repos, pick, diff: '' });
        if (pick) {
          setLoadingFileDiff(true);
          const diff = await loadPickDiff(pick);
          setGitDiffPanel((prev) => (prev ? { ...prev, diff } : prev));
          setLoadingFileDiff(false);
        }
      } catch (err) {
        appendNote(`${t('machine.err_git_diff')} ${err instanceof Error ? err.message : String(err)}`, 'error');
      } finally {
        setLoadingDiff(false);
      }
    },
    [session.project, session.createdAt, appendNote, locale, t, loadPickDiff]
  );

  const handleSelectDiffFile = useCallback(
    async (pick: NonNullable<typeof gitDiffPanel>['pick']) => {
      setGitDiffPanel((prev) => (prev ? { ...prev, pick, diff: '' } : prev));
      setLoadingFileDiff(true);
      try {
        const diff = await loadPickDiff(pick);
        setGitDiffPanel((prev) => (prev && prev.pick === pick ? { ...prev, diff } : prev));
      } finally {
        setLoadingFileDiff(false);
      }
    },
    [loadPickDiff]
  );

  const slashSuggestions = useMemo(() => filterSlashSuggestions(prompt), [prompt]);

  // control from afar: the button's colour from the free door only (no paid call until the person opens it)
  const [remoteOpen, setRemoteOpen] = useState(false);
  const moreRootRef = useRef<HTMLDivElement | null>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  // the "more" menu and the remote control popover anchor to the same button container
  const setMoreRoot = useCallback((el: HTMLDivElement | null) => {
    moreRootRef.current = el;
  }, []);
  useExclusivePopover('agent-more', moreOpen, () => setMoreOpen(false), moreRootRef);
  const headerRowRef = useRef<HTMLDivElement>(null);
  const diffBtnRef = useRef<HTMLButtonElement>(null);
  const diffPanelRef = useRef<HTMLDivElement>(null);
  useExclusivePopover('agent-diff', Boolean(gitDiffPanel), () => setGitDiffPanel(null), [diffBtnRef, diffPanelRef]);
  // every id this agent is known by - a share may be given to any of them
  const agentIdList = useMemo(
    () => [session.remoteSessionId, session.id, session.activeRunId].filter(Boolean) as string[],
    [session.remoteSessionId, session.id, session.activeRunId]
  );
  const { status: remoteStatus } = useRemoteStatus(true, false);
  const remoteRoute = useMemo(() => {
    if (!remoteStatus) return null;
    const tab = remoteStatus.tabs.find((t) => t.session_id === orchestraSessionId);
    return tab?.route ?? remoteStatus.account;
  }, [remoteStatus, orchestraSessionId]);
  const remoteOn = Boolean(remoteRoute?.enabled && remoteRoute.places.length);

  // Ctrl+Shift+B / ⌘⇧B: the commands this agent waits for go to the background as jobs of its session (owner 12-13:
  // Ctrl+Z is the field's undo as in every app, Ctrl+B / ⌘B stays the model key)
  const localWork = useLocalWork(true);
  const sessionIds = useMemo(
    () => new Set([session.remoteSessionId, session.activeRunId, session.id].filter(Boolean) as string[]),
    [session.remoteSessionId, session.activeRunId, session.id]
  );
  const heldHere = useMemo(
    () => filterHeldForSession(localWork.held, sessionIds),
    [localWork.held, sessionIds]
  );
  const runningJobsHere = useMemo(
    () => filterJobsForSession(localWork.jobs, sessionIds).filter((j) => j.state === 'running'),
    [localWork.jobs, sessionIds]
  );
  const [backgroundNotes, setBackgroundNotes] = useState<string[]>([]);
  const isMacPlatform = typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform || navigator.userAgent);
  const backgroundHeld = useCallback(async () => {
    const sids = Array.from(new Set(heldHere.map((h) => h.session_id)));
    const lines: string[] = [];
    for (const sid of sids) lines.push(...(await sendToBackground(sid)));
    if (lines.length) {
      setBackgroundNotes(lines);
      window.setTimeout(() => setBackgroundNotes([]), 12_000);
    }
  }, [heldHere, locale]);
  useEffect(() => {
    if (heldHere.length === 0) return;
    const onKey = (e: KeyboardEvent) => {
      if (!paneVisible()) return;
      const mod = (e.ctrlKey || e.metaKey) && !(e.ctrlKey && e.metaKey);
      if (!(mod && !e.altKey && e.shiftKey && e.key.toLowerCase() === 'b')) return;
      const el = document.activeElement as HTMLElement | null;
      // the embedded terminal keeps its own keys
      if (el?.closest('.xterm')) return;
      e.preventDefault();
      e.stopPropagation();
      void backgroundHeld();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [heldHere.length, backgroundHeld]);

  const paneRootRef = useRef<HTMLDivElement>(null);
  /** The chats stay mounted under other screens (owner 12-13): this agent's keys act only while its pane is seen. */
  const paneVisible = (): boolean => Boolean(paneRootRef.current && paneRootRef.current.offsetParent !== null);
  /** In this agent: nothing focused, the pane's prompt, or a non-typing element of the pane (not the terminal). */
  const inAgentScope = (el: Element | null): boolean => {
    if (!el || el === document.body) return true;
    const pane = paneRootRef.current;
    if (!pane || !pane.contains(el)) return false;
    if (el.closest('.xterm')) return false;
    const h = el as HTMLElement;
    const typing = h.tagName === 'INPUT' || h.tagName === 'TEXTAREA' || h.tagName === 'SELECT' || h.isContentEditable;
    return !typing || h.getAttribute('data-prompt-field') === 'true';
  };

  // Keyboard parity: Cmd/Ctrl+J toggle embedded PTY (works in both Whole computer and folder-scoped local modes), Ctrl+T new agent session, Ctrl+B / Cmd+B model tier
  const hasLocalFolder = Boolean(session.project?.path);
  const hasLocalAccess = session.kind === 'local' || hasLocalFolder;
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!paneVisible()) return;
      if (hasLocalAccess && (e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'j') {
        e.preventDefault();
        setTerminalOpen((v) => !v);
        return;
      }
      if (e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 't') {
        e.preventDefault();
        onCreateNewAgent();
        return;
      }
      // Ctrl+D (⌘D on a Mac too) stops the running turn (owner 12-13: Ctrl+C is copy, Ctrl+Z a step back in the text);
      // only while a turn runs - otherwise the key does what it always does
      if ((e.ctrlKey || e.metaKey) && !(e.ctrlKey && e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'd' && session.running) {
        const el = document.activeElement as HTMLElement | null;
        if (!el?.closest('.xterm')) {
          e.preventDefault();
          void onStop();
          return;
        }
      }
      // the model key and Shift+Tab (mode) follow one rule (owner 12-13): they act while you are in this agent -
      // its prompt or its feed - and never while you type somewhere else (search, share, terminal)
      if (!inAgentScope(document.activeElement)) return;
      if (e.key === 'Tab' && e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        const idx = MODE_ORDER.indexOf(session.mode);
        void onModeChange(MODE_ORDER[(idx + 1) % MODE_ORDER.length]);
        return;
      }
      handleAgentModelCycleShortcut(e, session.modelTier, onTierChange);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [hasLocalAccess, session.modelTier, session.mode, session.running, onModeChange, onCreateNewAgent, onTierChange, onStop]);

  const handleSubmit = async (customText?: string) => {
    const text = (customText ?? prompt).trim();
    const hasPendingAttachments = !customText && agentAttachments.length > 0;
    if (!text && !hasPendingAttachments && !agentAttachmentsPreparing) return;
    if (
      agentAttachmentsPreparing ||
      (hasPendingAttachments &&
        agentAttachments.some((a) => a.status === 'uploading' || a.status === 'queued'))
    ) {
      appendNote(t('chat.attach_waiting'), 'note');
      return;
    }

    const slashCmd = parseCodeSlashCommand(text);
    if (slashCmd) {
      if (!customText) setPrompt('');
      switch (slashCmd.type) {
        case 'help':
          appendNote(formatCodeHelpMarkdown(), 'assistant');
          return;
        case 'clear':
          onUpdateSession((prev) => ({
            ...prev,
            timeline: [],
            todos: [],
            usage: { tokens: 0, credits: 0 },
            updatedAt: new Date().toISOString(),
          }));
          return;
        case 'new':
          onCreateNewAgent();
          return;
        case 'terminal':
          setTerminalOpen((v) => !v);
          return;
        case 'diff':
          void handleLoadGitDiff(session.project);
          return;
        case 'mode':
          if (slashCmd.invalid) {
            appendNote(
              tx('localAgentPane.unknown_mode_valid_default_plan', { invalid: slashCmd.invalid }),
              'error'
            );
          } else if (slashCmd.value) {
            await onModeChange(slashCmd.value);
            appendNote(
              tx('localAgentPane.mode_switched_to', { value: slashCmd.value })
            );
          } else {
            appendNote(
              tx('localAgentPane.current_mode', { mode: session.mode })
            );
          }
          return;
        case 'model':
          if (slashCmd.invalid) {
            appendNote(
              tx('localAgentPane.unknown_model_tier_valid_auto', { invalid: slashCmd.invalid }),
              'error'
            );
          } else if (slashCmd.value !== undefined) {
            await onTierChange(slashCmd.value);
            appendNote(
              tx('localAgentPane.model_tier_set_to', { p: slashCmd.value || 'Auto' })
            );
          } else {
            appendNote(
              tx('localAgentPane.current_model_tier', { p: session.modelTier || 'Auto' })
            );
          }
          return;
        case 'facts':
          if (slashCmd.invalid) {
            appendNote(
              tx('localAgentPane.usage_facts_on_off'),
              'error'
            );
          } else if (typeof slashCmd.value === 'boolean') {
            onUpdateSettings({ show_kernel_notes: slashCmd.value });
            appendNote(
              tx('localAgentPane.kernel_facts_line', { state: tx(slashCmd.value ? 'localAgentPane.on' : 'localAgentPane.off') })
            );
          } else {
            appendNote(
              tx('localAgentPane.kernel_facts_line_now', { state: tx(settings.show_kernel_notes ? 'localAgentPane.on' : 'localAgentPane.off') })
            );
          }
          return;
        case 'marathon':
          if (slashCmd.invalid) {
            appendNote(
              tx('localAgentPane.usage_marathon_on_off'),
              'error'
            );
          } else if (typeof slashCmd.value === 'boolean') {
            onUpdateSession((prev) => ({ ...prev, marathon: slashCmd.value! }));
            onUpdateSettings({ marathon_mode: slashCmd.value });
            appendNote(`Marathon Mode: ${slashCmd.value ? 'ON' : 'OFF'}`);
          } else {
            appendNote(`Marathon Mode: ${session.marathon ? 'ON' : 'OFF'}`);
          }
          return;
        case 'rename':
          if (!slashCmd.name) {
            appendNote(
              tx('localAgentPane.usage_rename_name'),
              'error'
            );
          } else {
            onUpdateSession((prev) => ({
              ...prev,
              title: slashCmd.name,
              updatedAt: new Date().toISOString(),
            }));
            const cloudSid = agentCloudId(session);
            if (cloudSid) {
              if (getLocalMutationOwner()) {
                enqueueLocalMutation({
                  kind: 'agent_rename',
                  sessionId: cloudSid,
                  label: slashCmd.name,
                });
              } else {
                void invokeCommand('set_agent_session_label', {
                  session_id: cloudSid,
                  label: slashCmd.name,
                }).catch(() => {});
              }
            }
            appendNote(
              tx('localAgentPane.session_renamed_to', { name: slashCmd.name })
            );
          }
          return;
        case 'cost':
          appendNote(usageReport(session.usage, t));
          return;
        case 'status': {
          const ramTxt =
            settings.memory_limit_mb && settings.memory_limit_mb > 0
              ? `${settings.memory_limit_mb} MB`
              : tx('localAgentPane.auto');
          const scopeTxt = session.project?.path
            ? `folder (${session.project.path})`
            : `computer (~)`;
          const lines = [
            `**Webbee Code Session Status**`,
            `- **slot:** \`${session.slotId}\``,
            `- **scope:** \`${scopeTxt}\``,
            `- **cwd:** \`${session.project?.path || '~'}\``,
            `- **git:** \`${session.project?.git_branch || '-'}\``,
            `- **mode:** \`${session.mode}\` · **tier:** \`${session.modelTier || 'auto'}\` · **marathon:** \`${session.marathon ? 'on' : 'off'}\``,
            `- **facts:** \`${settings.show_kernel_notes ? 'on' : 'off'}\` · **RAM limit:** \`${ramTxt}\``,
            `- **usage:** ${usageReport(session.usage, t)}`,
          ];
          appendNote(lines.join('\n'), 'assistant');
          return;
        }
        case 'unknown':
          appendNote(
            tx('localAgentPane.unknown_command_type_help_for', { raw: slashCmd.raw }),
            'error'
          );
          return;
      }
    }

    if (!customText) {
      setPrompt('');
      if (textareaRef.current) {
        textareaRef.current.style.height = 'auto';
      }
    }

    let outboundTask = text;
    let files: Array<{ file_id: string; name: string }> = [];
    if (agentAttachments.length > 0 && !customText) {
      const readyOnly = agentAttachments.filter((a) => a.status !== 'error');
      // a file on the bus goes as the attachments field, one path with the chat (gateway 2761d1a); only a file that
      // never reached the bus is written into the words, as before
      files = readyOnly.filter((a) => a.fileId).map((a) => ({ file_id: String(a.fileId), name: a.name }));
      const blocks = readyOnly
        .filter((a) => !a.fileId)
        .map((att) =>
          att.textContent
            ? `[Attached file: ${att.name}]\n\`\`\`\n${att.textContent}\n\`\`\``
            : `[Attached file: ${att.name}${att.size ? ` (${Math.max(1, Math.round(att.size / 1024))} KB)` : ''}]`
        );
      outboundTask = [text, ...blocks].filter(Boolean).join('\n\n').trim();
      setAgentAttachments([]);
    }
    if (!customText) {
      clearChatDraft(session.id);
    }
    if (!outboundTask && files.length === 0) return;
    await onSendTask(outboundTask, files);
  };

  const uploadSingleAgentFile = useCallback(
    async (attId: string, file: File) => {
      const updateItem = (patch: Partial<UnifiedComposerAttachment>) => {
        setAgentAttachments((prev) =>
          prev.map((item) => (item.id === attId ? { ...item, ...patch } : item))
        );
      };

      if (file.size > MAX_FILE_BUS_UPLOAD_BYTES) {
        updateItem({
          status: 'error',
          progress: 0,
          error: tx('localAgentPane.exceeds_mb_limit', { MAX_FILE_MB }),
        });
        return;
      }

      updateItem({ status: 'uploading', progress: 10, error: undefined });

      if (isPreviewRuntime()) {
        updateItem({ status: 'uploading', progress: 65 });
        await new Promise((r) => setTimeout(r, 120));
        updateItem({
          status: 'ready',
          progress: 100,
          fileId: `preview_${attId}`,
        });
        return;
      }

      try {
        const dataBase64 = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onloadend = () => {
            const raw = typeof reader.result === 'string' ? reader.result : '';
            const idx = raw.indexOf(',');
            resolve(idx >= 0 ? raw.slice(idx + 1) : raw);
          };
          reader.onerror = () => reject(new Error('Failed to read file'));
          reader.readAsDataURL(file);
        });

        const res = await uploadFileToBus({
          name: file.name || 'attachment',
          mime_type: file.type || 'application/octet-stream',
          size: file.size,
          data_base64: dataBase64,
          scope: 'chat',
          conversation_id: session.remoteSessionId ?? null,
          project_id: projectBreadcrumb?.id || session.joinProject?.id || null,
          onProgress: (pct) => updateItem({ status: 'uploading', progress: pct }),
        });

        if (res.ok && res.file?.file_id) {
          updateItem({
            status: 'ready',
            progress: 100,
            fileId: res.file.file_id,
            error: undefined,
          });
        } else {
          updateItem({
            status: 'error',
            error: res.error || t('chat.attach_failed'),
          });
        }
      } catch (err) {
        updateItem({
          status: 'error',
          error: err instanceof Error ? err.message : String(err),
        });
      }
    },
    [locale, session.remoteSessionId, t]
  );

  const handleAttachAgentFiles = useCallback(
    async (files: FileList | File[]) => {
      const incoming = Array.from(files).slice(0, 10);
      if (incoming.length === 0) return;
      agentAttachPrepCountRef.current += 1;
      setAgentAttachmentsPreparing(true);
      try {
        const prepared = await Promise.all(
          incoming.map(async (file) => {
            let textContent: string | undefined;
            const isTextLike =
              file.type.startsWith('text/') ||
              /\.(ts|tsx|js|jsx|json|md|txt|rs|py|css|html|yml|yaml|toml|sh|sql|csv|xml|svg)$/i.test(
                file.name
              );
            if (isTextLike && file.size <= 32 * 1024) {
              try {
                textContent = await file.text();
              } catch {
                textContent = undefined;
              }
            }
            const previewUrl = await createAttachmentPreviewUrl(file);
            return {
              id: `att_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
              name: file.name,
              size: file.size,
              mimeType: file.type || undefined,
              status: 'queued' as const,
              progress: 0,
              previewUrl,
              textContent,
              rawFile: file,
            };
          })
        );
        setAgentAttachments((prev) => [...prev, ...prepared].slice(0, 20));
        for (const item of prepared) {
          void uploadSingleAgentFile(item.id, item.rawFile);
        }
      } finally {
        agentAttachPrepCountRef.current = Math.max(0, agentAttachPrepCountRef.current - 1);
        if (agentAttachPrepCountRef.current === 0) {
          setAgentAttachmentsPreparing(false);
        }
      }
    },
    [uploadSingleAgentFile]
  );

  const handleRetryAgentAttachment = useCallback(
    (id: string) => {
      const target = agentAttachments.find((item) => item.id === id);
      if (!target?.rawFile) return;
      void uploadSingleAgentFile(id, target.rawFile);
    },
    [agentAttachments, uploadSingleAgentFile]
  );

  const agentVoice = useVoiceDictation({
    onAutoSend: (spoken) => handleSubmit(spoken),
    onInsertText: (spoken) => {
      setPrompt((prev) => (prev.trim() ? `${prev.trim()} ${spoken}` : spoken));
      window.requestAnimationFrame(() => {
        const el = textareaRef.current;
        if (el) {
          el.style.height = 'auto';
          el.style.height = `${Math.min(el.scrollHeight, 152)}px`;
          el.focus();
        }
      });
    },
    onError: (msg) => appendNote(msg, 'error'),
  });

  const completedTodos = session.todos.filter((item) => item.status === 'completed').length;
  const hasActiveTodo = session.todos.some((item) => item.status === 'in_progress');
  const rightSidebarRooms = useMemo(() => {
    const byId = new Map(roomState.rooms.map((r) => [r.id, r]));
    return roomState.inRooms.map((entry) => ({
      room: byId.get(entry.room) ?? ({ id: entry.room, name: entry.room } as OrchestraRoom),
      role: entry.role,
    }));
  }, [roomState.rooms, roomState.inRooms]);

  const [metricsNow, setMetricsNow] = useState(() => Date.now());
  const [metricsRev, setMetricsRev] = useState(0);
  const [socialShareOpen, setSocialShareOpen] = useState(false);
  useEffect(() => {
    void hydratePersistedSessionMetrics();
    return subscribeSessionMetrics(() => setMetricsRev((v) => v + 1));
  }, []);
  useEffect(() => {
    setMetricsNow(Date.now());
    if (!session.running) return;
    const id = window.setInterval(() => setMetricsNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [session.running, session.updatedAt]);

  const agentMetricKeys = useMemo(
    () =>
      [
        agentCloudId(session),
        session.remoteSessionId,
        session.activeRunId,
        session.conversationId,
        session.id,
      ].filter((v): v is string => Boolean(v && v.trim())),
    [session]
  );

  const effectiveAgentUsageFallback = useMemo(
    () =>
      mergeSessionUsageFallbacks(
        serverUsageFallback,
        getPersistedSessionUsage(...agentMetricKeys)
      ),
    [serverUsageFallback, agentMetricKeys, metricsRev]
  );

  const agentMetrics = useMemo(
    () => computeAgentSessionMetrics(session, metricsNow, effectiveAgentUsageFallback),
    [session, metricsNow, effectiveAgentUsageFallback]
  );
  useEffect(() => {
    if (!agentMetrics.hasData || agentMetricKeys.length === 0) return;
    recordPersistedSessionUsage(agentMetricKeys, snapshotToUsageFallback(agentMetrics));
  }, [agentMetricKeys, agentMetrics]);
  const agentUsageMetrics = useMemo(
    () => toWorkspaceUsageMetrics(agentMetrics),
    [agentMetrics]
  );
  const metricLabels = useMemo(
    () => ({
      worked: tx('workspace.metrics.worked'),
      steps: tx('workspace.metrics.steps'),
      tokensIn: tx('workspace.metrics.tokens_in'),
      cache: tx('workspace.metrics.cache'),
      tokensOut: tx('workspace.metrics.tokens_out'),
      credits: tx('workspace.metrics.credits'),
    }),
    [locale]
  );

  // Built-in File Viewer & Right Sidebar Files list (#101):
  // aggregates generated Webbee files, Unified File Bus items (chat + project), and local project folder files.
  const [agentBusFiles, setAgentBusFiles] = useState<FileRef[]>([]);
  const [agentProjectBusFiles, setAgentProjectBusFiles] = useState<FileRef[]>([]);
  const [workspaceDirEntries, setWorkspaceDirEntries] = useState<LocalWorkspaceDirEntry[]>([]);
  const [workspaceFilesRev, setWorkspaceFilesRev] = useState(0);
  const [activeFileViewer, setActiveFileViewer] = useState<DesktopFileItem | null>(null);

  const agentConvIdForFiles = (session.conversationId || '').trim();
  const agentProjectIdForFiles = (projectBreadcrumb?.id || session.joinProject?.id || '').trim();
  useEffect(() => {
    let cancelled = false;
    if (!agentConvIdForFiles || isPreviewRuntime()) {
      setAgentBusFiles([]);
      return;
    }
    void listBusFiles({ conversation_id: agentConvIdForFiles, limit: 100 })
      .then((res) => {
        if (!cancelled) {
          setAgentBusFiles(res.ok && Array.isArray(res.files) ? res.files : []);
        }
      })
      .catch(() => {
        if (!cancelled) setAgentBusFiles([]);
      });
    return () => {
      cancelled = true;
    };
  }, [agentConvIdForFiles, session.timeline.length]);

  useEffect(() => {
    let cancelled = false;
    if (!agentProjectIdForFiles || isPreviewRuntime()) {
      setAgentProjectBusFiles([]);
      return;
    }
    void listBusFiles({ project_id: agentProjectIdForFiles, limit: 100 })
      .then((res) => {
        if (!cancelled) {
          setAgentProjectBusFiles(res.ok && Array.isArray(res.files) ? res.files : []);
        }
      })
      .catch(() => {
        if (!cancelled) setAgentProjectBusFiles([]);
      });
    return () => {
      cancelled = true;
    };
  }, [agentProjectIdForFiles, session.timeline.length]);

  const workspacePathForFiles = session.project?.path?.trim() || '';
  useEffect(() => {
    let cancelled = false;
    if (!workspacePathForFiles || !isTauriEnvironment() || isPreviewRuntime()) {
      setWorkspaceDirEntries([]);
      return;
    }
    void invokeCommand<LocalWorkspaceDirEntry[]>('fs_list_dir', {
      workspace_root: workspacePathForFiles,
      show_hidden: false,
    })
      .then((entries) => {
        if (!cancelled) {
          setWorkspaceDirEntries(Array.isArray(entries) ? entries : []);
        }
      })
      .catch(() => {
        if (!cancelled) setWorkspaceDirEntries([]);
      });
    return () => {
      cancelled = true;
    };
  }, [workspacePathForFiles, workspaceFilesRev, session.timeline.length]);

  const agentSidebarFiles = useMemo(() => {
    const timelineMessages = session.timeline.map((item) => {
      const rec = item as unknown as Record<string, unknown>;
      const kind = typeof rec.kind === 'string' ? rec.kind : '';
      const role: 'user' | 'assistant' | 'system' =
        kind === 'user' ? 'user' : kind === 'assistant' || kind === 'result' ? 'assistant' : 'system';
      const content =
        (typeof rec.text === 'string' && rec.text) ||
        (typeof rec.content === 'string' && rec.content) ||
        (typeof rec.summary === 'string' && rec.summary) ||
        '';
      return {
        id: item.id,
        role,
        content,
        created_at:
          (typeof rec.createdAt === 'string' && rec.createdAt) ||
          (typeof rec.ts === 'string' && rec.ts) ||
          undefined,
        attachments: Array.isArray(rec.attachments) ? rec.attachments : undefined,
        raw: rec,
      };
    });
    return collectDesktopChatFiles({
      messages: timelineMessages as Parameters<typeof collectDesktopChatFiles>[0]['messages'],
      busFiles: agentBusFiles,
      projectFiles: agentProjectBusFiles,
      workspaceRoot: workspacePathForFiles || null,
      workspaceEntries: workspaceDirEntries,
    });
  }, [session.timeline, agentBusFiles, agentProjectBusFiles, workspacePathForFiles, workspaceDirEntries]);

  const handleAskWebbeeToEditFile = useCallback((file: DesktopFileItem) => {
    setActiveFileViewer(null);
    const promptPrefix =
      file.kind === 'image'
        ? `Edit or regenerate the image "${file.name}"`
        : `Update the file "${file.relPath || file.name}"`;
    setPrompt((prev) => (prev.trim() ? `${prev.trim()}\n${promptPrefix}: ` : `${promptPrefix}: `));
  }, []);

  const handleEditOrRegenerateImage = useCallback((img: ChatInlineImageItem) => {
    const promptPrefix = buildImageRevisePrompt(img);
    setPrompt((prev) => (prev.trim() ? `${prev.trim()}\n${promptPrefix}` : promptPrefix));
  }, []);

  const handleAskWebbeeAboutPage = useCallback((url: string) => {
    const clean = url.trim();
    if (!clean) return;
    const promptPrefix = `Inspect and help with this page: ${clean}`;
    setPrompt((prev) => (prev.trim() ? `${prev.trim()}\n${promptPrefix}\n` : `${promptPrefix}\n`));
  }, []);

  useEffect(() => {
    const recent = session.timeline.slice(-16).map((item) => ({
      kind: item.kind,
      tool: item.kind === 'tool' ? item.text : undefined,
      text: item.text,
      details: item.details,
    }));
    syncAgentBrowserFromActivities({
      sessionId: session.id,
      running: session.running,
      activities: recent,
      agentName: session.title || 'Webbee',
    });
  }, [session.id, session.running, session.timeline, session.title]);

  return (
    <div
      ref={paneRootRef}
      className="relative flex-1 min-w-0 min-h-0 flex flex-row pane-app overflow-hidden"
      data-testid="local-agent-pane"
      data-session-slot={session.slotId}
    >
      <div className={`relative flex-1 min-w-0 min-h-0 flex flex-col ws-4173-chat-stage-wrap${outlineExpanded ? ' is-outline-open' : ''}`}>
      {/* Dynamic Translucent Session Header Bar (4-zone WorkspaceTopbar or legacy fallback) */}
      {(() => {
        const renameInputSlot = renamingTitle ? (
          <div className="sidebar-inline-rename flex items-center gap-1 px-1 py-0.5 max-w-[280px]">
            <Input
              type="text"
              size="sm"
              value={titleDraft}
              onChange={(e) => setTitleDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  commitTitleRename();
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  cancelTitleRename();
                }
              }}
              autoFocus
              data-testid="agent-title-rename-input"
              className="flex-1 min-w-0"
            />
            <IconButton
              size="xs"
              label={tx('conversationsView.save')}
              icon={<Check className="h-3.5 w-3.5" />}
              className="text-primary"
              data-testid="agent-title-rename-save"
              onClick={commitTitleRename}
            />
            <IconButton
              size="xs"
              label={tx('conversationsView.cancel')}
              icon={<X className="h-3.5 w-3.5" />}
              data-testid="agent-title-rename-cancel"
              onClick={cancelTitleRename}
            />
          </div>
        ) : undefined;

        const rightControls = (
          <>
            {connectedSessionsSlot}

            <Button
              ref={folderBtnRef}
              size="xs"
              data-testid="agent-pick-folder-btn"
              aria-expanded={folderPopoverOpen}
              className={folderPopoverOpen ? 'state-selected' : ''}
              onClick={() => {
                setFolderPopoverOpen((v) => !v);
              }}
              title={
                session.project?.path
                  ? `${session.project.path} · ${tx('osAccess.folder_restricted_desc')}`
                  : tx('osAccess.whole_computer_desc')
              }
            >
              {hasLocalFolder ? (
                <FolderCode className="h-3.5 w-3.5 shrink-0" />
              ) : (
                <Laptop className="h-3.5 w-3.5 shrink-0" />
              )}
              <span className="hidden sm:inline truncate max-w-[140px]">
                {session.project ? session.project.name : tx('osAccess.whole_computer')}
              </span>
              <ChevronDown className="hidden sm:inline h-3 w-3 opacity-60 shrink-0" />
            </Button>

            <PortalPopover
              open={folderPopoverOpen}
              onOpenChange={(open) => {
                setFolderPopoverOpen(open);
              }}
              anchorRef={folderBtnRef}
              side="bottom"
              align="end"
              widthClass="imp-portal-popover-md"
              label={tx('rightSidebar.workspace_heading')}
              testId="agent-folder-popover"
            >
              {hasLocalFolder && session.project ? (
                <div className="p-2 flex flex-col gap-2">
                  <AttachedResourceRow
                    size="md"
                    testId="agent-folder-attached-row"
                    icon={<FolderCode className="h-3.5 w-3.5 shrink-0" />}
                    label={session.project.name}
                    sublabel={session.project.path}
                    title={tx('osAccess.change_folder')}
                    onSelect={() => {
                      setFolderPopoverOpen(false);
                      void onPickFolder();
                    }}
                    onDetach={
                      onDetachFolder
                        ? () => {
                            setFolderPopoverOpen(false);
                            setGitDiffPanel(null);
                            onDetachFolder();
                          }
                        : undefined
                    }
                    detachDisabled={session.running}
                    detachLabel={tx('osAccess.remove_folder_limit')}
                    detachTestId="agent-detach-folder-btn"
                    confirmDetach={{
                      title: tx('osAccess.remove_folder_limit_title'),
                      body: tx('osAccess.remove_folder_limit_body'),
                      confirmLabel: tx('osAccess.remove_folder_limit_confirm'),
                      cancelLabel: tx('conversationsView.cancel'),
                      confirmTestId: 'agent-detach-folder-confirm',
                      confirmYesTestId: 'agent-detach-folder-confirm-yes',
                    }}
                  />
                  <p className="px-1.5 text-2xs text-muted leading-relaxed">
                    {tx('osAccess.folder_restricted_desc')}
                  </p>
                </div>
              ) : (
                <div className="p-2 flex flex-col gap-2.5">
                  <div className="folder-guide-box p-2.5 flex flex-col gap-1">
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-body">
                      <Laptop className="h-3.5 w-3.5 shrink-0 text-primary" />
                      <span>{tx('osAccess.new_agent_computer_title')}</span>
                    </div>
                    <p className="text-2xs text-muted leading-relaxed">
                      {tx('osAccess.whole_computer_desc')}
                    </p>
                  </div>
                  <OsFileAccessBanner variant="compact" />
                  <Button
                    size="xs"
                    variant="primary"
                    className="w-full"
                    data-testid="agent-attach-folder-confirm-btn"
                    onClick={() => {
                      setFolderPopoverOpen(false);
                      void onPickFolder();
                    }}
                  >
                    <FolderOpen className="h-3.5 w-3.5 shrink-0" />
                    <span>{tx('osAccess.restrict_to_folder')}</span>
                  </Button>
                </div>
              )}
            </PortalPopover>

            {hasLocalFolder && (
              <Button
                ref={diffBtnRef}
                size="xs"
                data-testid="agent-diff-toggle-btn"
                onClick={() => {
                  if (gitDiffPanel) {
                    setGitDiffPanel(null);
                  } else {
                    void handleLoadGitDiff();
                  }
                }}
                loading={loadingDiff}
                aria-pressed={Boolean(gitDiffPanel)}
                className={gitDiffPanel ? 'state-selected' : ''}
                title={tx('localAgentPane.what_the_agent_changed_files')}
                leading={<FileDiff className="h-3 w-3" />}
              >
                <span className="hidden sm:inline">{tx('localAgentPane.changes')}</span>
              </Button>
            )}

            <div ref={setMoreRoot} className="relative">
              <KitMenu
                open={moreOpen}
                onOpenChange={setMoreOpen}
                label={tx('localAgentPane.more_the_agents_room_terminal')}
                align="end"
                className="w-64"
                trigger={(props) => (
                  <IconButton
                    {...props}
                    variant="secondary"
                    size="xs"
                    data-testid="agent-more-btn"
                    label={tx('localAgentPane.more_the_agents_room_terminal')}
                    icon={<MoreHorizontal className="h-3.5 w-3.5" />}
                    className={moreOpen || remoteOpen ? 'state-selected' : ''}
                  />
                )}
                items={[
                  ...(hasLocalAccess
                    ? [{ label: tx('localAgentPane.terminal'), icon: <TerminalIcon className="h-3.5 w-3.5" />, shortcut: '⌘J', onSelect: () => setTerminalOpen((v) => !v) }]
                    : []),
                  ...(orchestraSessionId
                    ? [{
                        label: tx('localAgentPane.show_in_the_agents_room'),
                        icon: <Network className="h-3.5 w-3.5" />,
                        onSelect: () => { requestOpenAgent(orchestraSessionId); onOpenAgentsRoom?.(); },
                      }]
                    : []),
                  {
                    label: `${tx('unifiedSessionsHub.remote_control').replace(/:\s*$/, '')}${remoteOn ? tx('localAgentPane.remote_control_on_now') : ''}`,
                    icon: <MonitorSmartphone className="h-3.5 w-3.5" />,
                    onSelect: () => setRemoteOpen(true),
                  },
                  {
                    label: tx('localAgentPane.start_over'),
                    icon: <RotateCcw className="h-3.5 w-3.5" />,
                    onSelect: () => setConfirmingClear(true),
                    disabled: session.running || session.timeline.length === 0,
                  },
                ]}
              />
              <RemoteControlModal
                open={remoteOpen}
                onClose={() => setRemoteOpen(false)}
                sessionId={orchestraSessionId}
                sessionTitle={session.title || session.project?.name}
                testId="agent-remote-control-modal"
              />
            </div>

            {confirmingClear && (
              <div
                data-testid="agent-clear-confirm"
                className="notice notice-danger inline-flex items-center gap-1 px-2 py-0.5 text-xs"
              >
                <span className="text-danger font-medium hidden sm:inline">
                  {tx('localAgentPane.clear')}
                </span>
                <Button variant="danger"
                  data-testid="agent-clear-confirm-yes"
                  onClick={() => {
                    onUpdateSession((prev) => ({
                      ...prev,
                      timeline: [],
                      todos: [],
                      usage: { tokens: 0, credits: 0 },
                      updatedAt: new Date().toISOString(),
                    }));
                    setConfirmingClear(false);
                  }}
                  size="xs" className="transition-opacity"
                >
                  {tx('localAgentPane.yes')}
                </Button>
                <Button
                  data-testid="agent-clear-confirm-no"
                  onClick={() => setConfirmingClear(false)}
                  size="xs"
                >
                  {tx('localAgentPane.cancel')}
                </Button>
              </div>
            )}
          </>
        );

        if (wsLayout) {
          const breadcrumbs = projectBreadcrumb
            ? [
                {
                  id: `project-${projectBreadcrumb.id}`,
                  label: projectBreadcrumb.name,
                  icon: <Folder className="h-3.5 w-3.5" />,
                  onClick: projectBreadcrumb.onOpenProject,
                },
              ]
            : [
                {
                  id: 'chats',
                  label: tx('workspace.sidebar.section.chats'),
                  onClick: onBackToHome,
                },
              ];

          const editableAgentTitleSlot = renamingTitle ? (
            <div className="inline-flex items-center gap-1.5 min-w-0" data-macos-no-drag="true">
              <span className="imp-ws-crumb-sep" aria-hidden="true">›</span>
              {renameInputSlot}
            </div>
          ) : (
            <div className="inline-flex items-center gap-1.5 min-w-0 flex-1 overflow-hidden">
              <span className="imp-ws-crumb-sep" aria-hidden="true">›</span>
              <span
                role="button"
                tabIndex={0}
                data-testid="agent-topbar-title"
                data-macos-no-drag="true"
                className="ws-topbar-editable-title macos-titlebar-no-drag"
                title={session.title}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  setTitleDraft(session.title);
                  setRenamingTitle(true);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'F2') {
                    e.preventDefault();
                    setTitleDraft(session.title);
                    setRenamingTitle(true);
                  }
                }}
              >
                <span className="truncate">{session.title}</span>
              </span>
            </div>
          );

          return (
            <div ref={headerRowRef} className="shrink-0">
              <WorkspaceTopbar
                data-testid="agent-workspace-topbar"
                sidebarCollapsed={wsLayout.sidebarCollapsed}
                onToggleSidebar={wsLayout.toggleSidebar}
                toggleSidebarLabel={tx('workspace.topbar.toggle_sidebar')}
                rightCollapsed={wsLayout.rightCollapsed}
                onToggleRight={toggleRightSidebar}
                toggleRightLabel={tx('workspace.topbar.toggle_summary')}
                breadcrumbsAriaLabel={tx('workspace.topbar.breadcrumbs')}
                breadcrumbs={breadcrumbs}
                leftSlot={
                  <>
                    {(session.running || session.pendingConfirm) && (
                      <span
                        className={`status-dot shrink-0 ${
                          session.pendingConfirm ? 'status-dot-wait' : 'status-dot-work'
                        }`}
                      />
                    )}
                    {editableAgentTitleSlot}
                  </>
                }
                rightSlot={
                  <>
                    <WorkspaceSpentControl
                      data-testid="agent-topbar-spent"
                      creditsShort={agentMetrics.creditsLabel}
                      label={tx('workspace.metrics.spent')}
                      metrics={agentUsageMetrics}
                      metricLabels={metricLabels}
                      ariaLabel={`${agentMetrics.creditsLabel} ${tx('workspace.metrics.spent')}`}
                      popoverAriaLabel={tx('workspace.metrics.details')}
                      footer={
                        <Button
                          variant="ghost"
                          size="xs"
                          fullWidth
                          data-testid="agent-spent-share-social"
                          className="justify-start"
                          onClick={() => setSocialShareOpen(true)}
                        >
                          <Share2 className="h-3.5 w-3.5 shrink-0" />
                          <span>{tx('workspace.metrics.share_social')}</span>
                        </Button>
                      }
                    />
                    {rightControls}
                    {session.todos.length > 0 && (
                      <button
                        type="button"
                        data-testid="agent-right-sidebar-plan-badge"
                        onClick={toggleRightSidebar}
                        className={`plan-step-badge cursor-pointer ${hasActiveTodo ? 'plan-step-badge-active' : ''}`}
                        title={tx('rightSidebar.title')}
                      >
                        {completedTodos}/{session.todos.length}
                      </button>
                    )}
                  </>
                }
              />
            </div>
          );
        }

        return (
          <div
            ref={headerRowRef}
            className={`relative z-20 min-h-14 px-3 sm:px-4 py-2 chat-dynamic-header ${
              headerScrolled ? 'chat-dynamic-header-scrolled' : ''
            } flex flex-wrap items-center justify-between gap-2 shrink-0`}
          >
            <div className="flex items-center gap-2 min-w-0">
              <Button
                onClick={onOpenDrawer}
                size="xs" className="lg:hidden"
                aria-label={t('nav.conversation')}
              >
                <PanelLeftOpen className="h-4 w-4" />
              </Button>
              {onToggleLeftSidebar && (
                <Button
                  size="xs"
                  variant="ghost"
                  data-testid="agent-left-sidebar-toggle"
                  aria-pressed={!leftSidebarCollapsed}
                  onClick={onToggleLeftSidebar}
                  className="hidden lg:inline-flex"
                  title={leftSidebarCollapsed ? tx('sidebar.expand_sidebar') : tx('sidebar.collapse_sidebar')}
                  aria-label={leftSidebarCollapsed ? tx('sidebar.expand_sidebar') : tx('sidebar.collapse_sidebar')}
                >
                  {leftSidebarCollapsed ? (
                    <PanelLeftOpen className="h-3.5 w-3.5 shrink-0" />
                  ) : (
                    <PanelLeftClose className="h-3.5 w-3.5 shrink-0" />
                  )}
                </Button>
              )}

              {(session.running || session.pendingConfirm) && (
                <span
                  className={`status-dot shrink-0 ${
                    session.pendingConfirm ? 'status-dot-wait' : 'status-dot-work'
                  }`}
                />
              )}

              <WorkspaceBreadcrumb
                testId="agent-header-breadcrumb"
                ancestors={
                  projectBreadcrumb
                    ? [
                        {
                          id: `project-${projectBreadcrumb.id}`,
                          label: projectBreadcrumb.name,
                          icon: <Folder className="h-3.5 w-3.5" />,
                          onClick: projectBreadcrumb.onOpenProject,
                        },
                      ]
                    : [
                        {
                          id: 'recent',
                          label: tx('conversationsView.recent'),
                          icon: hasLocalFolder ? (
                            <FolderCode className="h-3 w-3" />
                          ) : (
                            <Cloud className="h-3 w-3" />
                          ),
                          onClick: onBackToHome,
                        },
                      ]
                }
                currentLabel={session.title}
                currentTitle={[session.title, session.project?.path, tx('sidebar.rename_inline')].filter(Boolean).join(' · ')}
                onCurrentDoubleClick={() => {
                  setTitleDraft(session.title);
                  setRenamingTitle(true);
                }}
                currentSlot={renameInputSlot}
              />
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {rightControls}
              <Button
                size="xs"
                data-testid="agent-right-sidebar-toggle"
                aria-pressed={effectiveRightOpen}
                className={effectiveRightOpen ? 'state-selected' : ''}
                onClick={toggleRightSidebar}
                title={effectiveRightOpen ? tx('rightSidebar.close') : tx('rightSidebar.open')}
              >
                {effectiveRightOpen ? (
                  <PanelRightClose className="h-3.5 w-3.5 shrink-0" />
                ) : (
                  <PanelRightOpen className="h-3.5 w-3.5 shrink-0" />
                )}
                {session.todos.length > 0 && (
                  <span className={`plan-step-badge ${hasActiveTodo ? 'plan-step-badge-active' : ''}`}>
                    {completedTodos}/{session.todos.length}
                  </span>
                )}
              </Button>
            </div>
          </div>
        );
      })()}

      {/* Collapsible Enhanced Git Diff Panel (unstaged / staged / untracked + color-coded unified diff) */}
      <div className={wsLayout ? 'shrink-0 relative z-20 ws-4173-error-banner-slot' : 'shrink-0 relative z-20'}>
        <AgentToolsBanner />
      </div>
      {gitDiffPanel && (() => {
        const { repos, pick, diff } = gitDiffPanel;
        const diffLines = diff ? diff.split('\n') : [];
        let addedCount = 0;
        let removedCount = 0;
        for (const l of diffLines) {
          if (l.startsWith('+') && !l.startsWith('+++')) addedCount += 1;
          else if (l.startsWith('-') && !l.startsWith('---')) removedCount += 1;
        }
        const fileCount = repos.reduce((n, r) => n + r.files.length, 0);
        const commitCount = repos.reduce((n, r) => n + (r.before_agent ? 0 : r.commits.length), 0);
        const repoName = (r: RepoChanges) => (r.rel === '.' ? session.project?.name || r.path.split('/').pop() : r.rel);
        return (
          <div
            ref={diffPanelRef}
            data-testid="agent-git-diff-panel"
            // over the chat, under the header (owner 12-13: it pushed the chat down); one popover at a time
            style={{ top: (headerRowRef.current?.offsetHeight ?? 56) + 6 }}
            className="absolute left-3 right-3 z-30 surface-overlay border max-h-[60vh] flex flex-col overflow-hidden"
          >
            <div className="px-3.5 py-1.5 border-b divide-hairline flex items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2 min-w-0">
                <FileDiff className="h-3.5 w-3.5 shrink-0" />
                <span className="font-semibold text-body truncate">{tx('localAgentPane.what_the_agent_changed')}</span>
                <span className="text-2xs text-muted truncate">
                  {repos.length === 0
                    ? tx('localAgentPane.nothing_yet')
                    : tx('localAgentPane.uncommitted_files_commits_since_it', { fileCount, commitCount })}
                </span>
                {(addedCount > 0 || removedCount > 0) && (
                  <span className="inline-flex items-center gap-1 font-mono text-2xs">
                    <span className="text-success">+{addedCount}</span>
                    <span className="text-danger">-{removedCount}</span>
                  </span>
                )}
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <Button
                  onClick={() => void handleLoadGitDiff()}
                  disabled={loadingDiff}
                  size="xs"
                >
                  {tx('localAgentPane.refresh')}
                </Button>
                <IconButton label={tx('localAgentPane.close')} icon={<X className="h-3.5 w-3.5" />} onClick={() => setGitDiffPanel(null)} size="xs" />
              </div>
            </div>

            {repos.length === 0 ? (
              <div className="p-4 text-xs text-muted">
                {tx('localAgentPane.no_uncommitted_files_and_no', { p: session.project?.name || '' })}
              </div>
            ) : (
              <div className="flex-1 min-h-0 flex overflow-hidden">
                {/* where: repository and branch, then its files and its commits (owner 12-14: where and on which branch) */}
                <div className="w-[240px] shrink-0 border-r divide-hairline bg-app/50 overflow-y-auto p-1.5 flex flex-col gap-0.5">
                  {repos.map((r) => (
                    <div key={r.path} className="mb-1.5">
                      <div className="px-2 pt-1 pb-0.5 flex items-center gap-1 text-2xs" title={r.path}>
                        <span className="font-semibold text-body truncate">{repoName(r)}</span>
                        {r.branch && <span className="font-mono text-subtle truncate">· {r.branch}</span>}
                      </div>
                      {r.files.length === 0 && (
                        <div className="px-2 pb-0.5 text-2xs text-subtle">{tx('localAgentPane.no_uncommitted_changes')}</div>
                      )}
                      {r.commits.length > 0 && (
                        <div className="px-2 pt-1 text-2xs text-subtle">
                          {r.before_agent ? (tx('localAgentPane.latest_commits_before_the_agent')) : tx('localAgentPane.commits_since_the_agent_began')}
                        </div>
                      )}
                      {r.files.map((f) => {
                        const code = (f.code || '').trim();
                        const color = code === '??' || code.includes('A') ? 'text-success' : code.includes('D') ? 'text-danger' : 'text-warning';
                        const on = pick?.repo === r.path && pick.kind === 'file' && pick.key === f.path;
                        return (
                          <ListRow
                            key={`f:${f.path}`}
                            size="sm"
                            selected={on}
                            title={<span className="font-mono text-2xs">{f.path}</span>}
                            leading={<span className={`font-mono text-2xs w-4 ${color}`}>{code === '??' ? 'N' : code || 'M'}</span>}
                            onClick={() => void handleSelectDiffFile({ repo: r.path, kind: 'file', key: f.path, untracked: f.untracked })}
                          />
                        );
                      })}
                      {r.commits.map((c) => {
                        const on = pick?.repo === r.path && pick.kind === 'commit' && pick.key === c.hash;
                        return (
                          <ListRow
                            key={`c:${c.hash}`}
                            size="sm"
                            selected={on}
                            title={<span className="text-2xs">{c.subject || c.hash}</span>}
                            leading={<GitCommitHorizontal className="h-3 w-3" />}
                            onClick={() => void handleSelectDiffFile({ repo: r.path, kind: 'commit', key: c.hash })}
                          />
                        );
                      })}
                    </div>
                  ))}
                </div>

                <div className="flex-1 min-w-0 overflow-auto bg-app/30">
                  {loadingFileDiff ? (
                    <div className="p-4 text-xs text-muted flex items-center gap-2">
                      <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                      <span>{tx('localAgentPane.loading')}</span>
                    </div>
                  ) : diff.trim() ? (
                    <div className="py-1 font-mono text-xs leading-[1.5]">
                      {diffLines.map((line, idx) => {
                        let cls = 'px-3 whitespace-pre-wrap break-all text-body/90';
                        if (line.startsWith('diff --git') || line.startsWith('new file') || line.startsWith('commit ')) {
                          cls = 'px-3 py-0.5 whitespace-pre-wrap break-all font-semibold text-body bg-panel/90 border-y border-hair/60 mt-1 first:mt-0';
                        } else if (line.startsWith('@@')) {
                          cls = 'px-3 whitespace-pre-wrap break-all text-primary bg-primary/10';
                        } else if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('index ')) {
                          cls = 'px-3 whitespace-pre-wrap break-all text-subtle';
                        } else if (line.startsWith('+')) {
                          cls = 'px-3 whitespace-pre-wrap break-all bg-success/12 text-success';
                        } else if (line.startsWith('-')) {
                          cls = 'px-3 whitespace-pre-wrap break-all bg-danger/12 text-danger';
                        }
                        return (
                          <div key={idx} className={cls}>
                            {line || ' '}
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="p-3 text-xs text-muted">{tx('localAgentPane.pick_a_file_or_a')}</div>
                  )}
                </div>
              </div>
            )}
          </div>
        );
      })()}

      {/* Agent Execution Timeline */}
      <div className={`ws-4173-feed-region${wsLayout && agentOutlineSections.length > 0 ? ' has-outline' : ''}`}>
      {wsLayout && session.timeline.length > 0 && (
        <>
          <DesktopChatOutline
            sections={agentOutlineSections}
            pins={agentPinnedItems}
            scrollEl={timelineScrollEl}
            onJumpToMessage={handleJumpToMessage}
            onRemovePin={togglePinMessage}
            onExpandedChange={setOutlineExpanded}
          />
          <ChatSelectionToolbar
            containerEl={timelineScrollEl}
            onQuote={handleQuoteSelection}
            onPinExcerpt={handlePinSelectionExcerpt}
            onUnpinExcerpt={togglePinMessage}
            pinnedExcerpts={pinnedExcerpts}
          />
        </>
      )}
      <ChatFeed
        testId="local-agent-timeline"
        layout={wsLayout ? 'workspace' : 'standard'}
        insetTop={Boolean(wsLayout)}
        insetBottom={false}
        scrollRef={timelineScrollRef}
        scrollClassName={wsLayout ? 'ws-chat-feed-scroll' : undefined}
        resetKey={session.id}
        stickToBottom
        showJumpToBottom={session.timeline.length > 0}
        onScroll={(e) => {
          const next = e.currentTarget.scrollTop > 8;
          setHeaderScrolled((prev) => (prev === next ? prev : next));
        }}
        className="select-text"
        emptyState={
          <div className="py-10 flex flex-col items-center text-center gap-4">
            <div className="icon-tile icon-tile-primary icon-tile-lg">
              <Sparkles className="h-6 w-6" />
            </div>
            <div className="max-w-md">
              {/* who it is and where it works, said once (owner 12-14: "opensiif.org · opensiif.org", "Isolated agent…") */}
              <h2 className="text-base font-semibold text-body">
                {session.project ? session.title : session.title || tx('osAccess.new_agent_computer_title')}
              </h2>
              <p className="text-xs text-muted mt-1.5 leading-relaxed" title={session.project?.path || '~'}>
                {session.project
                  ? tx('localAgentPane.works_in_the_folder_on', { name: session.project.name })
                  : tx('osAccess.whole_computer_desc')}
              </p>
            </div>
            {!session.project && (
              <Button
                onClick={() => void onPickFolder()}
                className="border text-sm transition-opacity"
              >
                <FolderOpen className="h-4 w-4" />
                <span>{tx('osAccess.restrict_to_folder')}</span>
              </Button>
            )}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 w-full max-w-xl mt-1">
              {(['machine.quick_1', 'machine.quick_2', 'machine.quick_3', 'machine.quick_4'] as const).map(
                (qKey) => {
                  const qText = t(qKey);
                  return (
                    <Button
                      key={qKey}
                      onClick={() => void handleSubmit(qText)}
                      disabled={session.running}
                      className="text-sm text-left"
                    >
                      {qText}
                    </Button>
                  );
                }
              )}
            </div>
          </div>
        }
        footerSlot={
          <>
            {session.pendingConfirm && (
              <div className="notice notice-warning p-4 flex flex-col gap-3">
                <div className="flex items-center gap-2">
                  <ShieldAlert className="h-4 w-4 text-warning shrink-0" />
                  <div className="text-xs font-semibold text-body">
                    {t('chat.confirm_title')} · <code className="font-mono">{session.pendingConfirm.tool}</code>
                  </div>
                </div>
                <p className="text-xs text-muted leading-relaxed">
                  {session.pendingConfirm.summary || t('machine.confirm_desc')}
                </p>
                {session.pendingConfirm.args && (
                  <pre className="p-2.5 surface border text-xs font-mono text-body overflow-x-auto max-h-36">
                    {JSON.stringify(session.pendingConfirm.args, null, 2)}
                  </pre>
                )}
                <div className="flex items-center gap-2">
                  <Button variant="primary"
                    onClick={() => void onRespondConfirm('yes')}
                    className="border text-sm flex-1"
                  >
                    {t('chat.confirm_allow')}
                  </Button>
                  <Button
                    onClick={() => void onRespondConfirm('no')}
                    className="text-sm flex-1"
                  >
                    {t('chat.confirm_deny')}
                  </Button>
                </div>
              </div>
            )}
            <div ref={bottomRef} />
          </>
        }
      >
        {session.timeline.length > 0
          ? (() => {
              // the agent's chat is the chat (owner 12-18: "exactly the same, no duplicated logic"): one feed from
              // chatFeed - her words and steps before an answer fold into that answer (her words above it, "N steps"
              // under it), and while she works the live turn stands where the answer will land
              type FeedItem = (typeof session.timeline)[number];
              type FeedBlock =
                | { kind: 'answer'; item: FeedItem; steps: ActivityGroupEntry[] }
                | { kind: 'steps'; id: string; steps: ActivityGroupEntry[] }
                | { kind: 'item'; item: FeedItem };
              const blocks: FeedBlock[] = [];
              let currentActivity: ActivityGroupEntry[] = [];
              const flushActivity = () => {
                if (currentActivity.length === 0) return;
                blocks.push({ kind: 'steps', id: `act_${currentActivity[0].id}`, steps: currentActivity });
                currentActivity = [];
              };

              for (const item of session.timeline) {
                if (item.kind === 'guide') {
                  if ((item.text || '').trim()) {
                    currentActivity.push({
                      id: item.id,
                      kind: 'guide',
                      text: item.text,
                      timestamp: typeof item.timestamp === 'number' ? item.timestamp : undefined,
                    });
                  }
                } else if (item.kind === 'thinking') {
                  if (!settings.show_thinking) continue;
                  currentActivity.push({
                    id: item.id,
                    kind: 'thinking',
                    text: item.text,
                    timestamp: typeof item.timestamp === 'number' ? item.timestamp : undefined,
                  });
                } else if (item.kind === 'tool') {
                  currentActivity.push({
                    id: item.id,
                    kind: 'tool',
                    tool: item.tool,
                    args: item.args,
                    ok: item.ok,
                    summary: item.summary,
                    output: item.output,
                    diff: item.diff,
                    place: item.place,
                    places: item.places,
                    reasoning: item.reasoning,
                    durationMs: item.durationMs,
                    timestamp: typeof item.timestamp === 'number' ? item.timestamp : undefined,
                  });
                } else if (item.kind === 'status' || item.kind === 'plan') {
                  currentActivity.push({
                    id: item.id,
                    kind: item.kind,
                    text: item.text,
                    phase: item.phase,
                    ok: item.ok,
                    durationMs: item.durationMs,
                    timestamp: typeof item.timestamp === 'number' ? item.timestamp : undefined,
                  });
                } else if (item.stopReason || ['user', 'error', 'note', 'agent_out'].includes(item.kind)) {
                  flushActivity();
                  blocks.push({ kind: 'item', item });
                } else {
                  // an answer: what she did and said before it is its own
                  blocks.push({ kind: 'answer', item, steps: currentActivity });
                  currentActivity = [];
                }
              }
              // while she works, what she does now is the live turn, not a block of its own
              const liveSteps = session.running ? currentActivity : [];
              if (!session.running) flushActivity();
              const lastBlock = blocks[blocks.length - 1];
              const answerBeingWritten =
                liveSteps.length === 0 && lastBlock?.kind === 'answer' && Boolean(lastBlock.item.streaming);

              const speakerOf = (b: FeedBlock): string | null =>
                b.kind === 'answer'
                  ? 'assistant'
                  : b.kind === 'item' && b.item.kind === 'user' && !isAgentMessage(b.item.text)
                    ? 'user'
                    : null;
              const whenOf = (b: FeedBlock) => (b.kind === 'steps' ? b.steps[0]?.timestamp : b.item.timestamp);
              const toggleSteps = (id: string) => setOpenStepsId((cur) => (cur === id ? null : id));

              const feed = blocks.map((block, blockIdx) => {
                const pos = groupPosition(blocks, blockIdx, speakerOf);
                const node = ((): React.ReactNode => {
                if (block.kind === 'steps') {
                  // steps with no answer after them (stopped, failed): the same folded "N steps", in the answer's column
                  const work = turnSteps(block.steps);
                  const open = openStepsId === block.id;
                  return (
                    <AnswerColumnRow key={block.id} className="mt-1.5">
                      {work.length > 0 && (
                        <div className="flex items-center gap-1.5 text-2xs text-subtle">
                          <StepsToggle
                            count={work.length}
                            open={open}
                            onToggle={() => toggleSteps(block.id)}
                            testId={`msg-steps-toggle-${block.id}`}
                          />
                        </div>
                      )}
                      {open && work.length > 0 && (
                        <div className="mt-3">
                          <AgentActivityGroup entries={work} running={false} defaultOpen variant="terminal" compact />
                        </div>
                      )}
                    </AnswerColumnRow>
                  );
                }

                const item = block.item;
                if (block.kind === 'answer') {
                  // her words while she worked are among the steps, never a paragraph above the answer (owner 12-18)
                  const work = turnSteps(block.steps);
                  const open = openStepsId === item.id;
                  const isPinnedMsg = pinnedMsgIds.includes(item.id);
                  return (
                    <div
                      key={item.id}
                      data-chat-msg-id={item.id}
                      className={`ws-4173-msg-anchor${flashedMsgId === item.id ? ' ws-4173-msg-flash' : ''}`}
                    >
                    <ChatBubble
                      role="assistant"
                      content={item.text ?? ''}
                      radiusClass={bubbleRadius('assistant', pos)}
                      showAvatar={showsAvatar(pos)}
                      gapClass={speakerGap(pos)}
                      // In 4173 desktop mode, message actions & meta footer appear strictly on message hover (both user & assistant)
                      isLast={!wsLayout}
                      speaking={speakingMsgId === item.id}
                      onSpeak={onSpeakMessage ? () => void onSpeakMessage(item.id, item.text || '') : undefined}
                      speakLabel={t('chat.voice_speak')}
                      actionsExtra={
                        wsLayout ? (
                          <button
                            type="button"
                            data-testid={`msg-pin-btn-${item.id}`}
                            data-action="pin"
                            className={`ws-4173-msg-pin-btn${isPinnedMsg ? ' is-pinned' : ''}`}
                            aria-label={isPinnedMsg ? tx('workspace.outline.remove_pin') : tx('workspace.outline.pinned_title')}
                            aria-pressed={isPinnedMsg}
                            title={isPinnedMsg ? tx('workspace.outline.remove_pin') : tx('workspace.outline.pinned_title')}
                            onClick={() => togglePinMessage(item.id)}
                          >
                            <Pin className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        ) : undefined
                      }
                      onHoverChange={(h) => setHoveredItemId((cur) => (h ? item.id : cur === item.id ? null : cur))}
                      extra={
                        (() => {
                          const itemRec = item as unknown as Record<string, unknown>;
                          const inlineImages = extractChatInlineImages({
                            id: item.id,
                            role: 'assistant',
                            content: item.text || '',
                            created_at:
                              typeof item.timestamp === 'number'
                                ? new Date(item.timestamp).toISOString()
                                : undefined,
                            attachments: itemRec.attachments,
                            metadata: itemRec.metadata,
                          });
                          const inlineAudio = extractChatInlineAudio({
                            id: item.id,
                            role: 'assistant',
                            content: item.text || '',
                            created_at:
                              typeof item.timestamp === 'number'
                                ? new Date(item.timestamp).toISOString()
                                : undefined,
                            attachments: itemRec.attachments,
                            metadata: itemRec.metadata,
                          });
                          if (!(open && work.length > 0) && inlineImages.length === 0 && inlineAudio.length === 0) return undefined;
                          return (
                            <>
                              {open && work.length > 0 && (
                                <div className="mt-3" data-testid={`msg-activity-segments-${item.id}`}>
                                  <AgentActivityGroup entries={work} running={false} defaultOpen variant="terminal" compact />
                                </div>
                              )}
                              {inlineImages.length > 0 && (
                                <ChatInlineImages
                                  images={inlineImages}
                                  onOpenViewer={setActiveFileViewer}
                                  onEditOrRegenerate={handleEditOrRegenerateImage}
                                />
                              )}
                              {inlineAudio.length > 0 && <ChatInlineAudio items={inlineAudio} />}
                            </>
                          );
                        })()
                      }
                      footer={
                        <AgentMsgFooter
                          timestamp={item.timestamp}
                          serverId={item.serverId}
                          hovered={hoveredItemId === item.id}
                          checked={item.checked}
                          details={item.details}
                          usage={(item as { turnUsage?: MessageUsageData | null }).turnUsage ?? null}
                          steps={
                            work.length > 0
                              ? {
                                  count: work.length,
                                  open,
                                  onToggle: () => toggleSteps(item.id),
                                  testId: `msg-steps-toggle-${item.id}`,
                                }
                              : null
                          }
                        />
                      }
                    />
                    </div>
                  );
                }
                if (item.stopReason) {
                  return (
                    <AgentStopNotice
                      key={item.id}
                      reason={item.stopReason}
                      words={item.text || ''}
                      gatewayWords={item.summary}
                      canContinue={!session.running}
                      onTopUp={() => window.dispatchEvent(new Event('webbee-open-billing'))}
                      onContinue={() =>
                        void handleSubmit(tx('localAgentPane.go_on_from_where_you'))
                      }
                    />
                  );
                }
                if (item.kind === 'agent_out') {
                  return <AgentMessageCard key={item.id} direction="out" to={item.to} content={item.text || ''} />;
                }
                if (item.kind === 'user' && isAgentMessage(item.text)) {
                  return <AgentMessageCard key={item.id} content={item.text || ''} />;
                }
                if (item.kind === 'user') {
                  // the same bubble as every chat (components/ChatBubble)
                  const isPinnedMsg = pinnedMsgIds.includes(item.id);
                  return (
                    <div
                      key={item.id}
                      data-chat-msg-id={item.id}
                      className={`ws-4173-msg-anchor${flashedMsgId === item.id ? ' ws-4173-msg-flash' : ''}`}
                    >
                    <ChatBubble
                      role="user"
                      content={item.text || ''}
                      radiusClass={bubbleRadius('user', pos)}
                      gapClass={speakerGap(pos)}
                      speaking={speakingMsgId === item.id}
                      onSpeak={onSpeakMessage ? () => void onSpeakMessage(item.id, item.text || '') : undefined}
                      speakLabel={t('chat.voice_speak')}
                      actionsExtra={
                        wsLayout ? (
                          <button
                            type="button"
                            data-testid={`msg-pin-btn-${item.id}`}
                            data-action="pin"
                            className={`ws-4173-msg-pin-btn${isPinnedMsg ? ' is-pinned' : ''}`}
                            aria-label={isPinnedMsg ? tx('workspace.outline.remove_pin') : tx('workspace.outline.pinned_title')}
                            aria-pressed={isPinnedMsg}
                            title={isPinnedMsg ? tx('workspace.outline.remove_pin') : tx('workspace.outline.pinned_title')}
                            onClick={() => togglePinMessage(item.id)}
                          >
                            <Pin className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        ) : undefined
                      }
                      onHoverChange={(h) => setHoveredItemId((cur) => (h ? item.id : cur === item.id ? null : cur))}
                      extra={
                        (() => {
                          const itemRec = item as unknown as Record<string, unknown>;
                          const inlineImages = extractChatInlineImages({
                            id: item.id,
                            role: 'user',
                            content: item.text || '',
                            created_at:
                              typeof item.timestamp === 'number'
                                ? new Date(item.timestamp).toISOString()
                                : undefined,
                            attachments: itemRec.attachments,
                            metadata: itemRec.metadata,
                          });
                          const inlineAudio = extractChatInlineAudio({
                            id: item.id,
                            role: 'user',
                            content: item.text || '',
                            created_at:
                              typeof item.timestamp === 'number'
                                ? new Date(item.timestamp).toISOString()
                                : undefined,
                            attachments: itemRec.attachments,
                            metadata: itemRec.metadata,
                          });
                          if (inlineImages.length === 0 && inlineAudio.length === 0) return undefined;
                          return (
                            <>
                              {inlineImages.length > 0 && (
                                <ChatInlineImages
                                  images={inlineImages}
                                  onOpenViewer={setActiveFileViewer}
                                  onEditOrRegenerate={handleEditOrRegenerateImage}
                                />
                              )}
                              {inlineAudio.length > 0 && <ChatInlineAudio items={inlineAudio} />}
                            </>
                          );
                        })()
                      }
                      footer={
                        <div className="flex flex-col items-end">
                          {item.midTurn && (
                            <span className="text-2xs text-subtle pr-1">
                              {tx('localAgentPane.handed_over_during_the_work')}
                            </span>
                          )}
                          <AgentMsgFooter timestamp={item.timestamp} serverId={item.serverId} alignEnd hovered={hoveredItemId === item.id} />
                        </div>
                      }
                    />
                    </div>
                  );
                }
                if (item.kind === 'error') {
                  return <ChatErrorLine key={item.id} text={item.text || t('machine.error')} />;
                }
                if (item.kind === 'note') {
                  // a quiet line; its technical details (if any) on hover
                  return (
                    <div key={item.id} title={item.details || undefined} className="px-10 text-2xs text-subtle whitespace-pre-wrap break-words select-text">
                      {item.text}
                    </div>
                  );
                }
                return null;
                })();
                // a day line where the day changes, as in every chat
                const day = dayLabel(whenOf(block));
                const prevDay = blockIdx > 0 ? dayLabel(whenOf(blocks[blockIdx - 1])) : '';
                return withDayLine(block.kind === 'steps' ? block.id : block.item.id, day, prevDay, node);
              });
              return (
                <div className={CHAT_FEED}>
                  {feed}
                  {session.running && !answerBeingWritten && (
                    <ChatLiveTurn
                      line={liveLineOf(liveSteps) || t('chat.typing')}
                      steps={liveSteps}
                      stepsOpen={openStepsId === LIVE_STEPS_ID}
                      onToggleSteps={() => toggleSteps(LIVE_STEPS_ID)}
                    />
                  )}
                </div>
              );
            })()
          : null}
      </ChatFeed>
      </div>

      {/* A command the agent waits for can go to the background (Ctrl+Shift+B / ⌘⇧B, shown when possible) + active background jobs */}
      {(heldHere.length > 0 || runningJobsHere.length > 0 || backgroundNotes.length > 0) && (
        <div className="px-3 sm:px-4 pb-1.5 flex flex-col gap-1" data-testid="agent-held-bar">
          {heldHere.map((h) => (
            <div
              key={h.req_id}
              className="notice notice-warning flex items-center gap-2 px-3 py-1.5 text-xs min-w-0"
            >
              <span className="status-dot status-dot-wait animate-pulse" />
              <span className="text-muted shrink-0">{tx('localAgentPane.running')}</span>
              <code className="font-mono text-body truncate" title={h.command}>
                {h.title}
              </code>
              <span className="text-muted shrink-0">· {sinceText(h.started)}</span>
              <Button
                onClick={() => void backgroundHeld()}
                title={tx('localAgentPane.the_command_runs_on_in')}
                size="xs" className="ml-auto shrink-0"
              >
                {tx('localAgentPane.to_background')}
                <KeyCaps shortcut={isMacPlatform ? '⌘⇧B' : 'Ctrl+Shift+B'} />
              </Button>
            </div>
          ))}
          {runningJobsHere.map((j) => (
            <div
              key={j.name}
              data-testid={`agent-bg-job-${j.id}`}
              className="notice flex items-center gap-2 px-3 py-1.5 text-xs min-w-0"
            >
              <span className="status-dot status-dot-work animate-pulse" />
              <span className="text-muted shrink-0">
                {j.id} · {tx('localTasksPanel.in_the_background')}
              </span>
              <code className="font-mono text-body truncate" title={j.command}>
                {j.title || j.command}
              </code>
              <span className="text-muted shrink-0">· {sinceText(j.started)}</span>
              <Button
                variant="ghost"
                size="xs"
                className="ml-auto shrink-0"
                onClick={() => void cancelJob(j.name)}
                title={tx('localTasksPanel.stopped')}
              >
                {t('chat.stop')}
              </Button>
            </div>
          ))}
          {backgroundNotes.map((n) => (
            <div key={n} className="text-xs text-muted px-1">
              {n}
            </div>
          ))}
        </div>
      )}

      {/* Floating Composer Island (Variant A) — shared across Chats & Agents */}
      <DesktopComposerIsland
        testId="agent-composer"
        value={prompt}
        onChange={setPrompt}
        onSubmit={() => void handleSubmit()}
        textareaRef={textareaRef}
        running={session.running}
        onStop={() => void onStop()}
        sendLabel={t('chat.send')}
        stopLabel={`${t('chat.stop')} (${isMacPlatform ? '⌘D' : 'Ctrl+D'})`}
        placeholder={
          session.running
            ? tx('localAgentPane.type_a_follow_up_arrow')
            : tx('conversationsView.ask_anything')
        }
        composerMode={hasLocalAccess ? resolvedAgentComposer.mode : undefined}
        onComposerModeChange={
          hasLocalAccess && resolvedAgentComposer.permissions.canChangeMode
            ? (nextMode) => {
                const res = applyComposerModeChange({
                  scopeKey: composerScopeKey,
                  mode: nextMode,
                  cloudSessionId: agentCloudId(session),
                  access: cloudComposerSnapshot?.access ?? null,
                  isSharedFromOther: cloudComposerSnapshot?.isSharedFromOther,
                });
                setComposerNoAsking(res.noAsking);
                void onModeChange(res.agentMode);
              }
            : undefined
        }
        composerModel={resolvedAgentComposer.model}
        onComposerModelChange={
          resolvedAgentComposer.permissions.canChangeModel
            ? (nextModel) => {
                const res = applyComposerModelChange({
                  scopeKey: composerScopeKey,
                  model: nextModel,
                  cloudSessionId: agentCloudId(session),
                  access: cloudComposerSnapshot?.access ?? null,
                  isSharedFromOther: cloudComposerSnapshot?.isSharedFromOther,
                });
                void onTierChange(res.modelTier);
              }
            : undefined
        }
        pairChatKey={composerScopeKey}
        pairChatName={session.title || session.project?.name || 'Agent'}
        pairableAgents={pairableAgents}
        tandem={resolvedAgentComposer.tandem}
        canEditTandem={resolvedAgentComposer.permissions.canEditRoom}
        onSaveTandem={(cfg) => {
          void syncComposerTandemWithRooms({
            scopeKey: composerScopeKey,
            tandem: cfg,
            primarySessionId: agentCloudId(session),
            previousRoomId: resolvedAgentComposer.tandem?.roomId ?? primaryRoomEntry?.room ?? null,
            access: cloudComposerSnapshot?.access ?? null,
            isSharedFromOther: cloudComposerSnapshot?.isSharedFromOther,
          }).then((r) => {
            if (r.syncedToCloud) void reloadOrchestraRooms();
          });
        }}
        onClearTandem={() => {
          void syncComposerTandemWithRooms({
            scopeKey: composerScopeKey,
            tandem: null,
            primarySessionId: agentCloudId(session),
            previousRoomId: resolvedAgentComposer.tandem?.roomId ?? primaryRoomEntry?.room ?? null,
            access: cloudComposerSnapshot?.access ?? null,
            isSharedFromOther: cloudComposerSnapshot?.isSharedFromOther,
          }).then((r) => {
            if (r.syncedToCloud) void reloadOrchestraRooms();
          });
        }}
        attachments={agentAttachments}
        attachmentsUploading={agentAttachmentsPreparing}
        onRemoveAttachment={(id) =>
          setAgentAttachments((prev) => prev.filter((item) => item.id !== id))
        }
        onRetryAttachment={handleRetryAgentAttachment}
        onAttachFiles={(files) => void handleAttachAgentFiles(files)}
        attachTitle={t('chat.attach_file')}
        removeAttachmentTitle={t('chat.attach_remove')}
        voice={{
          recording: agentVoice.recording,
          transcribing: agentVoice.transcribing,
          elapsedSec: agentVoice.elapsedSec,
          bands: agentVoice.bands,
          autoSend: agentVoice.autoSend,
          onToggleRecord: () => void agentVoice.toggleRecord(),
          onFinishAndSend: () => void agentVoice.finishAndSend(),
          onCancelRecord: agentVoice.cancelRecord,
          onToggleAutoSend: agentVoice.toggleAutoSend,
          recordTitle: t('chat.voice_record'),
          stopTitle: t('chat.voice_stop'),
          transcribingTitle: t('chat.voice_transcribing'),
        }}
        preferences={{
          sendShortcut: agentVoice.sendShortcut,
          onChangeSendShortcut: agentVoice.setSendShortcut,
          ttsMode: voiceReplyMode,
          onChangeTtsMode: onChangeVoiceReplyMode,
          ttsSpeed: agentVoice.ttsSpeed,
          onChangeTtsSpeed: agentVoice.setTtsSpeed,
        }}
        settingsModeBadge={tx('unifiedPromptComposer.agent')}
        onOpenLiveVoice={
          onOpenLiveVoice
            ? () => {
                mobileAudioPlayer.unlock();
                onOpenLiveVoice();
              }
            : undefined
        }
        settingsExtraSlot={
          <div className="flex flex-col gap-1">
            {hasLocalFolder && session.project ? (
              <AttachedResourceRow
                size="sm"
                testId="composer-settings-folder-row"
                icon={<FolderCode className="h-3.5 w-3.5 shrink-0" />}
                label={`${tx('localAgentPane.folder')}: ${session.project.name}`}
                title={`${session.project.path} · ${tx('osAccess.change_folder')}`}
                onSelect={() => void onPickFolder()}
                onDetach={
                  onDetachFolder
                    ? () => {
                        setGitDiffPanel(null);
                        onDetachFolder();
                      }
                    : undefined
                }
                detachDisabled={session.running}
                detachLabel={tx('osAccess.remove_folder_limit')}
                detachTestId="composer-settings-detach-folder-btn"
                confirmDetach={{
                  title: tx('osAccess.remove_folder_limit_title'),
                  body: tx('osAccess.remove_folder_limit_body'),
                  confirmLabel: tx('osAccess.remove_folder_limit_confirm'),
                  cancelLabel: tx('conversationsView.cancel'),
                  confirmTestId: 'composer-settings-detach-confirm',
                  confirmYesTestId: 'composer-settings-detach-confirm-yes',
                }}
              />
            ) : (
              <Button variant="ghost" size="sm" fullWidth className="justify-between text-left" onClick={() => void onPickFolder()}>
                <span className="inline-flex items-center gap-2 min-w-0">
                  <FolderOpen className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">{tx('osAccess.restrict_to_folder')}</span>
                </span>
              </Button>
            )}
            {hasLocalAccess && (
              <Button variant="ghost" size="sm" fullWidth className="justify-between text-left" onClick={() => setTerminalOpen((v) => !v)}>
                <span className="inline-flex items-center gap-2 min-w-0">
                  <TerminalIcon className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">
                    {terminalOpen
                      ? tx('localAgentPane.hide_embedded_terminal')
                      : tx('localAgentPane.open_embedded_terminal')}
                  </span>
                </span>
                <kbd className="kbd-chip">⌘J</kbd>
              </Button>
            )}
            <Button
              variant="ghost"
              size="sm"
              fullWidth
              data-testid="composer-settings-remote-control-btn"
              className="justify-between text-left"
              onClick={() => setRemoteOpen(true)}
            >
              <span className="inline-flex items-center gap-2 min-w-0">
                <MonitorSmartphone className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">
                  {`${tx('unifiedSessionsHub.remote_control').replace(/:\s*$/, '')}${remoteOn ? tx('localAgentPane.remote_control_on_now') : ''}`}
                </span>
              </span>
              {remoteOn && <span className="status-dot status-dot-work shrink-0" />}
            </Button>
          </div>
        }
        onKeyDown={(e) => {
          if (e.key === 'Tab' && !e.shiftKey && slashSuggestions.length > 0) {
            e.preventDefault();
            const first = slashSuggestions[0];
            setPrompt(first.usage.includes(' ') ? `${first.cmd} ` : first.cmd);
            return;
          }
        }}
        queue={session.queuedMessages}
        onRemoveQueued={onRemoveQueued}
        onClearQueue={onClearQueue}
        aboveSlot={
          slashSuggestions.length > 0 ? (
            <div className="absolute bottom-full left-0 right-0 mb-1.5 surface-overlay border p-1.5 z-30 max-h-56 overflow-y-auto">
              <div className="px-2 py-1 text-2xs font-semibold uppercase tracking-wider text-muted flex items-center gap-1.5">
                <SlidersHorizontal className="h-3 w-3" />
                <span>{tx('localAgentPane.webbee_code_commands')}</span>
              </div>
              {slashSuggestions.map((s) => (
                <ListRow
                  key={s.cmd}
                  size="sm"
                  title={<code className="font-mono text-primary font-semibold">{s.usage}</code>}
                  description={slashCommandDesc(s)}
                  onClick={() => {
                    const needsArg = s.usage.includes(' ');
                    setPrompt(needsArg ? `${s.cmd} ` : s.cmd);
                  }}
                />
              ))}
            </div>
          ) : null
        }
        leftExtras={
          hasLocalAccess ? (
            <div className="flex flex-wrap items-center gap-1.5 min-w-0 agent-composer-toolbar-enter">
              {/* Visible dedicated Rooms & Roles trigger */}
              <Button
                ref={roomsBtnRef}
                size="xs"
                variant="ghost"
                data-testid="agent-tandem-control-btn"
                aria-expanded={roomPopoverOpen}
                className={roomPopoverOpen || roomState.inRooms.length > 0 ? 'state-selected' : ''}
                onClick={() => {
                  setAccessPopoverOpen(false);
                  const nextOpen = !roomPopoverOpen;
                  setRoomPopoverOpen(nextOpen);
                  if (nextOpen) void reloadOrchestraRooms();
                }}
                title={tx('localAgentPane.the_agent_works_with_others')}
              >
                <Users className="h-3 w-3 shrink-0" />
                <span>{tx('agentControl.rooms_btn')}</span>
                {roomState.inRooms.length > 0 && (
                  <span className="truncate max-w-[100px] text-muted">· {roomChip.text}</span>
                )}
                <ChevronDown className="h-3 w-3 opacity-65 shrink-0" />
              </Button>

              <PortalPopover
                open={roomPopoverOpen}
                onOpenChange={setRoomPopoverOpen}
                anchorRef={roomsBtnRef}
                side="top"
                align="start"
                widthClass="imp-portal-popover-wide"
                label={tx('localAgentPane.rooms')}
                testId="agent-tandem-popover"
              >
                <div className="p-2 flex flex-col gap-2.5 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-body truncate">{tx('localAgentPane.rooms')}</span>
                    <div className="flex items-center gap-1 shrink-0">
                      <Button
                        onClick={() => {
                          setRoomCreateMode((v) => !v);
                          setRoomError(null);
                        }}
                        size="xs"
                      >
                        <Plus className="h-2.5 w-2.5" />
                        <span>{roomStrings.newRoomBtn}</span>
                      </Button>
                      <IconButton
                        label={roomStrings.refreshBtn}
                        icon={<RefreshCw className={`h-3 w-3 ${roomLoading ? 'animate-spin' : ''}`} />}
                        onClick={() => void reloadOrchestraRooms()}
                        disabled={roomLoading}
                        size="xs"
                      />
                    </div>
                  </div>

                  {roomError && (
                    <div className="notice notice-danger px-2.5 py-1.5 text-xs text-danger">
                      {roomError}
                    </div>
                  )}

                  {roomCreateMode && (
                    <form
                      onSubmit={(e) => void handleCreateOrchestraRoom(e)}
                      className="surface border p-2.5 flex flex-col gap-2"
                    >
                      <Input
                        type="text"
                        value={newRoomName}
                        onChange={(e) => setNewRoomName(e.target.value)}
                        placeholder={roomStrings.nameLabel}
                        size="sm"
                        className="w-full"
                        autoFocus
                      />
                      <Input
                        type="text"
                        value={newRoomGoal}
                        onChange={(e) => setNewRoomGoal(e.target.value)}
                        placeholder={roomStrings.goalLabel}
                        size="sm"
                        className="w-full"
                      />
                      <div className="flex items-center justify-end gap-1.5">
                        <Button variant="ghost" size="xs" onClick={() => setRoomCreateMode(false)}>
                          {tx('localAgentPane.cancel')}
                        </Button>
                        <Button variant="primary" type="submit" disabled={roomBusy === 'open'} size="xs" className="border">
                          {roomStrings.createBtn}
                        </Button>
                      </div>
                    </form>
                  )}

                  <div className="flex flex-col gap-1.5 max-h-56 overflow-y-auto">
                    {roomLoading && roomState.rooms.length === 0 ? (
                      <div className="py-4 text-center text-xs text-muted">
                        {tx('localAgentPane.loading_rooms')}
                      </div>
                    ) : roomState.rooms.length === 0 ? (
                      <div className="py-4 text-center text-xs text-muted">
                        {roomStrings.emptyRooms}
                      </div>
                    ) : (
                      roomState.rooms.map((room) => {
                        const membership = roomMembershipMap.get(room.id);
                        const currentRole: OrchestraRole =
                          ((membership?.role &&
                          (ORCHESTRA_ROLES as readonly string[]).includes(membership.role)
                            ? membership.role
                            : undefined) as OrchestraRole | undefined) ||
                          selectedRoomRoles[room.id] ||
                          'leads';
                        const isRoomBusy =
                          roomBusy === `join:${room.id}` || roomBusy === `leave:${room.id}`;
                        return (
                          <div
                            key={room.id}
                            className={`card-shape p-2 flex flex-col gap-1.5 ${
                              membership ? 'state-selected' : 'surface-raised'
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <div className="min-w-0">
                                <div className="font-semibold text-body truncate text-xs">
                                  {room.name || room.id}
                                </div>
                                {room.goal && (
                                  <div className="text-2xs text-muted truncate">
                                    {room.goal}
                                  </div>
                                )}
                              </div>
                              <span className="text-2xs font-mono text-subtle shrink-0">
                                {room.members?.length ?? 0}
                              </span>
                            </div>
                            <div className="flex items-center gap-1.5">
                              <Select
                                size="sm"
                                className="flex-1 min-w-0"
                                disabled={isRoomBusy}
                                aria-label={tx('localAgentPane.room_role')}
                                value={currentRole}
                                options={ORCHESTRA_ROLES.map((r) => ({
                                  value: r,
                                  label: orchestraRoleLabel(r, settings.language),
                                }))}
                                onValueChange={(v) => {
                                  const r = v as OrchestraRole;
                                  setSelectedRoomRoles((prev) => ({ ...prev, [room.id]: r }));
                                  if (membership) void handleJoinOrchestraRoom(room, r);
                                }}
                              />
                              {membership ? (
                                <Button
                                  variant="danger"
                                  disabled={isRoomBusy}
                                  onClick={() => void handleLeaveOrchestraRoom(room.id)}
                                  size="xs"
                                  className="shrink-0"
                                >
                                  <LogOut className="h-3 w-3" />
                                  <span>{roomStrings.leaveBtn}</span>
                                </Button>
                              ) : (
                                <Button
                                  variant="primary"
                                  disabled={isRoomBusy}
                                  onClick={() => void handleJoinOrchestraRoom(room)}
                                  size="xs"
                                  className="border shrink-0"
                                >
                                  <Check className="h-3 w-3" />
                                  <span>{roomStrings.joinBtn}</span>
                                </Button>
                              )}
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>
                </div>
              </PortalPopover>

              {/* Visible dedicated Access & Share trigger */}
              <Button
                ref={accessBtnRef}
                size="xs"
                variant="ghost"
                data-testid="agent-access-control-btn"
                aria-expanded={accessPopoverOpen}
                className={accessPopoverOpen || sharedCount > 0 ? 'state-selected' : ''}
                onClick={() => {
                  setRoomPopoverOpen(false);
                  setAccessPopoverOpen((v) => !v);
                }}
                title={tx('localAgentPane.who_may_work_with_it')}
              >
                <Share2 className="h-3 w-3 shrink-0" />
                <span>{tx('agentControl.access_btn')}</span>
                {sharedCount > 0 && (
                  <span className="plan-step-badge plan-step-badge-active">{sharedCount}</span>
                )}
              </Button>

              <PortalPopover
                open={accessPopoverOpen}
                onOpenChange={setAccessPopoverOpen}
                anchorRef={accessBtnRef}
                side="top"
                align="start"
                widthClass="imp-portal-popover-wide"
                label={tx('localAgentPane.tab_access')}
                testId="agent-access-popover"
              >
                <div className="p-2 flex flex-col gap-2.5 max-h-[55vh] overflow-y-auto text-xs">
                  <div className="flex flex-col gap-1">
                    <div className="text-2xs font-semibold uppercase tracking-wider text-muted">
                      {tx('localAgentPane.already_work_with_it', { sharedWithCount: sharedWith.length })}
                    </div>
                    {sharedWith.length === 0 ? (
                      <div className="card-shape border-dashed divide-hairline px-2.5 py-2 text-muted">
                        {tx('localAgentPane.only_you_so_far')}
                      </div>
                    ) : (
                      sharedWith.map((r) => {
                        const rw = r.right ? txOr(`access.right.${String(r.right)}`, String(r.right)) : undefined;
                        return (
                          <div key={`${r.kind}:${r.id}`} className="surface-raised flex items-center gap-2 px-2 py-1" title={r.id}>
                            {r.kind === 'agent' ? (
                              <Bot className="h-3.5 w-3.5 shrink-0" />
                            ) : (
                              <Users className="h-3.5 w-3.5 shrink-0" />
                            )}
                            <span className="flex-1 min-w-0 truncate text-body">{r.label}</span>
                            {rw && <span className="text-2xs text-subtle shrink-0">{rw}</span>}
                          </div>
                        );
                      })
                    )}
                  </div>
                  {(onShareAgent || shareDisabledReason) && (
                    <Button
                      variant="primary"
                      data-testid="agent-share-open"
                      disabled={!onShareAgent}
                      title={!onShareAgent ? shareDisabledReason : undefined}
                      onClick={() => {
                        if (!onShareAgent) return;
                        setAccessPopoverOpen(false);
                        onShareAgent();
                      }}
                      size="xs"
                      className="border w-full"
                    >
                      <Share2 className="h-3 w-3" />
                      <span>{tx('localAgentPane.give_access_to_someone_else')}</span>
                    </Button>
                  )}
                  {!onShareAgent && shareDisabledReason && (
                    <p className="text-2xs text-muted leading-snug">{shareDisabledReason}</p>
                  )}
                  <div className="pt-2 border-t divide-hairline">
                    <AgentAccessPanel agentId={orchestraSessionId} agentIds={agentIdList} />
                  </div>
                </div>
              </PortalPopover>
            </div>
          ) : (
            <TwoStepGateControl />
          )
        }
      />

      {/* Embedded Local PTY Terminal Drawer (⌘J / /terminal) — single unified toolbar */}
      {terminalOpen && (
        <div className="h-56 sm:h-64 border-t divide-hairline pane-panel flex flex-col shrink-0">
          <div className="flex-1 min-h-0">
            <TerminalTab
              key={`${session.id}:${session.project?.path || 'default-pty'}`}
              activeSessionId={session.id}
              cwd={session.project?.path}
              fontSize={settings.terminal_font_size}
              scrollback={settings.terminal_scrollback}
              theme={resolvedTheme}
              compact
              onClose={() => setTerminalOpen(false)}
            />
          </div>
        </div>
      )}
      </div>

      {/* Collapsible Right Inspector Sidebar (closed by default; houses Execution Plan, Workspace, Rooms & Access) */}
      <AgentRightSidebar
        open={effectiveRightOpen}
        onClose={closeRightSidebar}
        title={session.title}
        todos={session.todos}
        usageMetrics={agentUsageMetrics}
        project={session.project}
        workspaceMode={hasLocalFolder ? 'folder' : 'computer'}
        running={session.running}
        inRooms={rightSidebarRooms}
        sharedWith={sharedWith}
        files={agentSidebarFiles}
        onOpenFile={setActiveFileViewer}
        onFileSaved={() => setWorkspaceFilesRev((v) => v + 1)}
        onAskWebbeeToEditFile={handleAskWebbeeToEditFile}
        onAskWebbeeAboutPage={handleAskWebbeeAboutPage}
        onPickFolder={() => void onPickFolder()}
        onDetachFolder={
          hasLocalFolder && onDetachFolder
            ? () => {
                setGitDiffPanel(null);
                onDetachFolder();
              }
            : undefined
        }
        onOpenChanges={hasLocalFolder ? () => void handleLoadGitDiff() : undefined}
        onToggleTerminal={hasLocalAccess ? () => setTerminalOpen((v) => !v) : undefined}
        terminalOpen={terminalOpen}
        onOpenRooms={() => {
          setRoomPopoverOpen(true);
          void reloadOrchestraRooms();
        }}
        onOpenShare={onShareAgent}
        onOpenAgentsRoom={
          orchestraSessionId
            ? () => {
                requestOpenAgent(orchestraSessionId);
                onOpenAgentsRoom?.();
              }
            : undefined
        }
      />
      {activeFileViewer && (
        <DesktopFileViewerModal
          file={activeFileViewer}
          onClose={() => setActiveFileViewer(null)}
          onSaved={() => setWorkspaceFilesRev((v) => v + 1)}
          onAskWebbeeToEdit={handleAskWebbeeToEditFile}
        />
      )}
      <SocialShareCardModal
        open={socialShareOpen}
        onClose={() => setSocialShareOpen(false)}
        kind="agent"
        title={session.title}
        projectName={projectBreadcrumb?.name ?? null}
        metrics={agentMetrics}
      />
    </div>
  );
};
