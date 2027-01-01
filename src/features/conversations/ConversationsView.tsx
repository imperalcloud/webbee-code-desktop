import { MAX_FILE_BUS_UPLOAD_BYTES, MAX_FILE_MB } from '../../lib/fileLimits';
import { DEFAULT_DESKTOP_SETTINGS } from '../../lib/imperalConfig';
import { AgentReplyBox } from '../../components/AgentReplyBox';
import { TwoStepGateControl } from '../../components/TwoStepGateControl';
import {
  computeSaturatedConversationBuckets,
  createMonotonicLoadGuard,
  isHttpForbiddenError,
  isHttpNotFoundError,
  pruneDeletedConversationsFromLocalDb,
  unassignProjectInLocalDb,
} from '../../lib/scopedDeletion';
import {
  extractLiveAgentThought,
  isPlanOrChecklistLine,
} from '../verification/verificationApi';
import {
  canReleaseOnThisDevice,
} from '../../lib/deviceRelease';
import { saveAccountVoice, type VoiceReplyMode } from '../../lib/voicePrefs';
import { getKvStringSync, setKvStringSync } from '../../lib/kvState';
import { agentCloudId, hydrateCachedAgentSessions, isLocalOnlyAgentId, sameAnswerIndex, sameTextIndex, turnAnswerIndex, type AgentFileRef, type QueuedMessageItem } from './agentSessionsStore';

/** the person's own line shows the names of the files that went with it */
function withFileNames(text: string, files?: AgentFileRef[]): string {
  if (!files || !files.length) return text;
  return [text, ...files.map((f) => `📎 ${f.name}`)].filter(Boolean).join('\n');
}
import { useExclusivePopover } from '@imperal/ui-kit/work';
import { DEPLOY_AGENT_EVENT, takeDeployAgentRequest } from '../../lib/deployAgentRequest';
import { SidebarSectionHeader, sidebarSectionClass, useSectionOpen } from '@imperal/ui-kit/shell';
import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { createPortal } from 'react-dom';
import {
  WorkspaceSpentControl,
  WorkspaceTopbar,
  type WorkspaceAccessMember,
  type WorkspaceBreadcrumbItem,
} from '@imperal/ui-kit/workspace';
import {
  computeChatSessionMetrics,
  extractUsageFallbackFromObject,
  getPersistedSessionUsage,
  hydratePersistedSessionMetrics,
  mergeSessionUsageFallbacks,
  recordPersistedSessionUsage,
  snapshotToUsageFallback,
  subscribeSessionMetrics,
  toWorkspaceUsageMetrics,
} from '../../lib/sessionMetrics';
import { DesktopWorkspaceSidebar } from '../../components/DesktopWorkspaceSidebar';
import { DesktopComposerIsland } from '../../components/DesktopComposerIsland';
import {
  type ChatOutlineSection,
  type ChatPinnedItem,
} from '../../components/DesktopChatOutline';
import { buildChatOutlineSections } from '../../lib/chatOutline';
import {
  type ChatSelectionPayload,
} from '../../components/ChatSelectionToolbar';
import {
  ChatMessagePinButton,
  UnifiedChatFeedRegion,
  UnifiedChatStage,
  scrollToChatMessage,
} from '../../components/UnifiedChatStage';
import type { PairableAgentOption } from '../../components/ComposerPairAgentControl';
import { DesktopHomeScreen } from '../../components/DesktopHomeScreen';
import {
  buildHomeActiveAgentCards,
  buildPreviewHomeActiveAgentCards,
  type HomeActiveAgentCardModel,
} from '../../components/HomeActiveAgentsSection';
import { useOptionalWorkspaceLayout } from '../../lib/workspaceLayoutContext';
import {
  ensureProjectAndGroupOpen,
  markItemSignatureSeen,
  type WorkspaceItemKind,
  type WorkspaceSelection,
  type WorkspaceSidebarItem,
} from '../../lib/workspaceSidebarState';
import { buildWorkspaceSidebarModel } from '../../lib/workspaceSidebarAdapter';
import {
  clearChatDraft,
  getChatDraft,
  listChatDraftIds,
  moveChatDraft,
  saveChatDraft,
  setChatDraftOwner,
  subscribeChatDrafts,
  type ChatDraftEntry,
} from '../../lib/chatDrafts';
import {
  addPinnedExcerpt,
  getChatPinsRevision,
  getPinnedExcerpts,
  getPinnedMessageIds,
  mergeServerConversationPins,
  removePinnedExcerptByMatch,
  subscribeChatPins,
  togglePinnedMessage,
  type ServerConversationPin,
} from '../../lib/chatPins';
import { fetchOrchestraRooms, loadCachedOrchestraRooms } from '../../lib/orchestraRooms';
import {
  DFileUpload,
  type UIAction,
} from '@imperal/ui-kit';
import {
  RefreshCw,
  Search,
  ListFilter,
  MessageSquare,
  Terminal,
  Globe,
  Send as SendIcon,
  FolderGit2,
  Check,
  X,
  FolderOpen,
  FolderCode,
  Cloud,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightOpen,
  PanelRightClose,
  Paperclip,
  Hash,
  Copy,
  Plus,
  Bot,
  Smartphone,
  Clock,
  Folder,
  FolderPlus,
  Share2,
  Download,
  Eye,
  Laptop,
  ChevronDown,
  Users,
  MonitorSmartphone,
} from 'lucide-react';
import { PortalPopover } from '../../components/PortalPopover';
import { RemoteControlModal } from '../../components/RemoteControlModal';
import { OsFileAccessBanner } from '../../components/OsFileAccessBanner';
import { buildStartAgentTurnRequest, resolveSessionWorkspaceScope } from '../../lib/osAccess';
import type { CloudAgency, CloudRole, CloudShareRecord, FilePlace, ShareRight } from '@imperal/ui-kit/work';
import {
  buildPreviewAgencies,
  buildPreviewRoles,
  buildPreviewShares,
  computeShareSummaryForResource,
  createCloudShare,
  deleteCloudShare,
  getDefaultCentralShareTransport,
  hydrateCachedShares,
  loadLocalShares,
  saveLocalShares,
  syncCloudShares,
  type CloudSharesSyncMode,
} from '../coworking/centralShareStore';
import {
  ShareModal,
  type ShareAgentOption,
  type ShareTarget,
} from '../coworking/ShareModal';
import { invokeCommand, listenEvent, isTauriEnvironment, openExternalUrl } from '../../lib/bridge';
import { applyUsageCharged } from '../../lib/usageCharged';
import { api, isAdminUser, type SpendSummary } from '../../lib/api';
import { desktopFeedSource } from '../../lib/bellSource';
import type { BellTarget } from '@imperal/ui-kit/shell';
import {
  deleteBusFile,
  listBusFiles,
  uploadFileToBus,
  uploadLocalPathToBus,
  type FileRef,
} from '../../lib/files';
import {
  classifyDesktopFileKind,
  collectDesktopChatFiles,
  type DesktopFileItem,
} from '../../lib/chatFilesPanel';
import {
  ensureDesktopBrowserEventBridge,
  syncAgentBrowserFromActivities,
} from '../../lib/desktopBrowser';
import { ChatTopbarBrowserButton } from '../../components/DesktopEmbeddedBrowser';
import {
  buildImageRevisePrompt,
  extractChatInlineImages,
  isInlineImageAttachment,
  type ChatInlineImageItem,
} from '../../lib/chatImages';
import { ChatInlineImages } from '../../components/ChatInlineImages';
import { extractChatInlineAudio, isInlineAudioAttachment } from '../../lib/chatAudio';
import { ChatInlineAudio } from '../../components/ChatInlineAudio';
import { DesktopFileViewerModal } from '../../components/DesktopFileViewerModal';
import {
  consumePendingNotificationTarget,
  notifyWebbeeAttention,
  WEBBEE_NOTIFICATION_CLICK_EVENT,
  type NotificationClickTarget,
} from '../../lib/notifications';
import { useI18n, formatIsoShort, formatIsoExact, formatMessageTime, isPreviewRuntime } from '../../lib/ui-helpers';
import { ChatErrorLine } from '@imperal/ui-kit/work';
import { ProjectHome, type ProjectHomeTab } from './ProjectHome';
import {
  countSharedProjectParticipants,
  roleLabel as projectMemberRoleLabel,
  useProjectsMembersMap,
} from '../coworking/projectMembers';
import { ProjectRoutineModal } from '../../components/ProjectRoutineModal';
import { SocialShareCardModal } from '../../components/SocialShareCardModal';
import {
  deleteRoutineOnBackend,
  extractAutomationsList,
  loadCachedRoutines,
  parseRoutineDisplay,
  saveCachedRoutines,
  toggleRoutinePauseOnBackend,
  type CreateRoutineResult,
  type RoutinePresetId,
} from '../../lib/projectRoutines';
import { WorkspaceBreadcrumb } from '../../components/WorkspaceBreadcrumb';
import { KitButton } from '@imperal/ui-kit/shell';
import { EmptyActions } from '@imperal/ui-kit/work';
import { AddAgentToProjectDialog } from '../../components/AddAgentToProjectDialog';
import { AttachedResourceRow } from '../../components/AttachedResourceRow';
import { NewProjectDialog } from '../../components/NewProjectDialog';
import { getProjectFolder, setProjectFolder } from '../../lib/projectFolders';
import { type Resident } from '@imperal/ui-kit/work';
import { accountTotals } from '../../lib/sessionTotals';

/** steps the cloud asks for itself, not the agent's work: refreshing the code index */
const isCloudBookkeeping = (tool: string) => /^intel_sync_(local|remote)$/.test(tool);
import { agentDisplayName, agentWhere } from '@imperal/ui-kit/work';
import { HiveHome } from '@imperal/ui-kit/work';
import { useLiveCenterOptional } from '../verification/LiveCenter';
import {
  OPEN_AGENT_CHAT_EVENT,
  requestOpenAgent,
  takeOpenAgentChatRequest,
} from '../../lib/openAgentRequest';
import { RemoteAgentSteeringBar } from '../../components/RemoteAgentSteeringBar';
import {
  buildSyntheticAgentConversation,
  findLiveRemoteAgent,
  isNonAgentSharedLiveEntry,
  resolveObservedRemoteAgent,
  shouldAutoUpgradeChatToNativeDesktop,
  shouldPreserveSelectedConversationOnListSync,
} from '../../lib/remoteAgentSteering';
import { coalesceConversationFeedMessages } from '../../lib/remoteAgentMessages';
import {
  backfillFullConversationHistoryToLocalDb,
  mergeCloudMessagesIntoAgentTimeline,
  mergeHydratedAgentSessions,
} from '../../lib/agentHistorySync';
import {
  classifyAgentLocation,
  isPersonalWebbeeChat,
  isSharedLiveAgent,
  resolveCanonicalAgentName,
  resolveCanonicalConversationTitle,
  useLocalMachineContext,
  type RichLiveAgent,
  type SessionLocationInfo,
} from '../../lib/liveAgents';
import { createProject, projectShareTarget, removeProject, renameProject } from './projectActions';
import { CHAT_COLUMN } from '@imperal/ui-kit/work';
import { AgentMessageCard } from '@imperal/ui-kit/work';
import { ChatBubble, ChatFeed } from '@imperal/ui-kit/work';
import { CloudSyncBadge } from '@imperal/ui-kit/shell';
import { SidebarProjectRow } from '../../components/SidebarProjectRow';
import { SidebarItemRow, type SidebarItemStatus } from '../../components/SidebarItemRow';
import { AgentRightSidebar } from '../../components/AgentRightSidebar';
import {
  groupItemsByDateBucket,
  matchesDateRangeFilter,
  type DateBucketKey,
  type DateRangeFilter,
} from '../../lib/sidebarDateGroups';
import { MessageMetaRow, readMessageMeta } from '@imperal/ui-kit/work';
import { MessageKindChip, isFailedKind, messageKind } from '@imperal/ui-kit/work';
import { checkNow as checkConnectivityNow, getConnectivity } from '../../lib/connectivity';
import { OUTBOX_SENT_EVENT, enqueueOutbox, isNetworkFailure, listOutbox } from '../../lib/outbox';
import { isAgentMessage, splitLocalFolderNote } from '@imperal/ui-kit/work';
import {
  finalEndsRun,
  finalNotes,
  guideLine,
  parseMode,
  parseProof,
  proofLines,
  strictRaised,
} from '../../lib/proofs';
import { nextUsage, spendNote, usageOfTurn } from '@imperal/ui-kit/work';
import { friendlyChatError, readStartRefusal, runFrame } from '../../lib/runFrames';
import { clampHistoryWidth } from '../../lib/uiLayout';
import { SidebarResizeHandle } from '../../components/SidebarResizeHandle';

/** A sidebar section while something is dragged over it (chats out of a project, an agent out of its project). */
const DROP_ZONE_ON = 'drop-target rounded-xl px-1';
import {
  buildChannelGroups,
  classifyConversationChannel,
  messageOriginPhrase,
  originPhrase,
} from '../../lib/channelGroups';

function getChannelLabel(conv: Partial<ConversationSummary> & Record<string, unknown>): string {
  return classifyConversationChannel(conv).name;
}
import { useOptionalDesktopShell } from '@imperal/ui-kit/shell';
import {
  cloudMessagesToTimeline,
  createLocalAgentSession,
  findLocalAgentByConversationId,
  loadPersistedAgentSessions,
  savePersistedAgentSessions,
  type AgentSessionRuntimeState,
} from './agentSessionsStore';
import { LocalAgentPane } from './LocalAgentPane';
import { toolDurationMs } from './toolDuration';
import { UnifiedPromptComposer, type UnifiedTtsReplyMode } from '@imperal/ui-kit/work';
import { createAttachmentPreviewUrl } from '@imperal/ui-kit/work';
import { useVoiceDictation } from '../../hooks/useVoiceDictation';
import { AgentActivityGroup, type ActivityGroupEntry } from '@imperal/ui-kit/work';
import {
  appendChatStreamStep,
  completePendingSteps,
  extractPersistedMessageSteps,
  formatChatPhaseLabel,
  mergeFunctionsCalled,
} from './chatStreamSteps';
import {
  hydrateCachedChatProjects,
  loadChatProjects,
  loadConversationProjectMap,
  saveConversationProjectMap,
  loadPinnedConversationMap,
  savePinnedConversationMap,
  syncCloudChatProjects,
  OPEN_CHAT_PROJECT_EVENT,
  takePendingOpenProject,
  type ChatProject,
  type CloudProjectsSyncMode,
} from './chatProjectsStore';
import {
  isDraftConversationId,
  localConversationToUi,
  localDb,
  localMessageToUi,
  makeClientMsgId,
  mergeMessagesDeduplicated,
  uiConversationToLocal,
  uiMessageToLocal,
  type HydratedConversationMessage,
} from '../../lib/localDb';
import {
  hasAccessCapability,
  isAccessSharedIn,
  parseResourceAccess,
} from '../../lib/accessContract';
import { computeSafeAfterSeq, realtimeSync } from '../../lib/realtimeSync';
import {
  EMPTY_HISTORY_PAGINATION,
  HISTORY_PAGE_SIZE,
  deriveHistoryPaginationState,
  loadOlderConversationMessagesPage,
  type ConversationMessagesPagePayload,
  type HistoryPaginationState,
} from '../../lib/conversationHistoryPagination';
import {
  applyPendingConversationOverlays,
  applyPendingRoutineOverlays,
  enqueueLocalMutation,
  getDeletedConversationTombstones,
  getLocalMutationOwner,
  getPendingAgentRename,
  getPendingLocalConversationIds,
  pruneConfirmedAbsentTombstones,
  recordExternalPromotion,
  subscribeIdPromotions,
  subscribeLocalMutations,
  subscribeMutationRejections,
} from '../../lib/localFirstSync';
import {
  extractCreatedConversation,
  promoteDraftConversationOnce,
} from '../../lib/localFirstExecutor';
import {
  applyComposerModeChange,
  applyComposerModelChange,
  hydrateComposerPrefsFromLocalDb,
  resolveComposerSessionSettings,
  subscribeComposerPrefs,
  syncComposerTandemWithRooms,
  type CloudComposerSnapshot,
} from '../../lib/composerSync';
import {
  mobileAudioPlayer,
  sanitizeSpeakText,
} from '../mobile/mobileVoice';
import { getClientSurface } from '../mobile/platform';
import type { AgentEventPayload, AgentMode, AgentTimelineItem, AutomationItem, ChatAttachmentRef, ChatSendResponse, ConversationMessage, ConversationSummary, DesktopSettings, ModelTier, NavSection, OrchestraRoom, RoomGroup, RoomsSnapshot, VoiceReplyPref, WorkspaceProject } from '@imperal/ui-kit/work';
import { tx } from '../../lib/i18n';
import {
  CHAT_FEED,
  ChatLiveTurn,
  LIVE_STEPS_ID,
  StepsToggle,
  liveLineOf,
  turnSteps,
  bubbleRadius,
  dayLabel,
  groupPosition,
  resolveChatMessageAuthor,
  resolveSteeringAttribution,
  showsAvatar,
  speakerGap,
  toChatMessageSurface,
  withDayLine,
} from './chatFeed';
import { VirtualizedChatFeedWindow } from '../../components/VirtualizedChatFeedWindow';
import { estimateChatMessageHeight } from '../../lib/chatVirtualWindow';
import { prefetchMediaFiles, setMediaDataPlanePaused } from '../../lib/mediaCache';
import { Button, Chip, IconButton, Input, Menu as KitMenu } from '@imperal/ui-kit/controls';

export interface ConversationsViewProps {
  userBalance?: number;
  settings?: DesktopSettings;
  resolvedTheme?: 'dark' | 'light';
  activeProject?: WorkspaceProject | null;
  onSelectProject?: (project: WorkspaceProject | null) => void;
  onUpdateSettings?: (patch: Partial<DesktopSettings>) => void;
  onStatusChange?: (status: { running: boolean; waiting: boolean }) => void;
  onActiveSessionChange?: (sessionId: string | null) => void;
  onNavigate?: (nav: NavSection) => void;
  newChatSignal?: number;
  /** Enable integrated local Webbee Code agent sessions (true on Desktop, false on Mobile). */
  enableLocalCoding?: boolean;
  /** Opens full-screen Live Conversation voice overlay (mobile). */
  onOpenLiveVoice?: () => void;
  /** Hide the secondary chat sub-bar on mobile (MobileUltraShell hosts Threads + Title in its single top bar). */
  hideMobileSubBar?: boolean;
  /** Incrementing signal from MobileUltraShell's top-row Threads button to open the history drawer. */
  openThreadsSignal?: number;
  /** Reports the active conversation title back to MobileUltraShell's single top row. */
  onActiveTitleChange?: (title: string | null) => void;
  /** Shows one project only (Coworking's project space, owner 12-12): its chats, new chats go into it; the
   * channel and project pickers are hidden. The same chat view, not a copy. */
  lockedChatProjectId?: string | null;
}

interface SseStreamEventPayload {
  assistant_message_id?: string;
  id?: string;
  event?: string;
  data?: Record<string, unknown>;
}

interface PendingUploadFileParam {
  client_id: string;
  name: string;
  size: number;
  mime_type?: string;
  data_base64: string;
}

interface UploadedAttachmentEntry extends ChatAttachmentRef {
  client_id: string;
  status: 'queued' | 'uploading' | 'ready' | 'error';
  progress?: number;
  previewUrl?: string;
  error?: string;
  fileObj?: File;
  localPath?: string;
  dataBase64?: string;
}

function restoreUploadedAttachmentsFromDraft(
  entry: ChatDraftEntry<UploadedAttachmentEntry> | null
): UploadedAttachmentEntry[] {
  if (!entry) return [];
  if (Array.isArray(entry.runtimeAttachments) && entry.runtimeAttachments.length > 0) {
    return entry.runtimeAttachments;
  }
  return entry.attachments
    .filter((a) => Boolean(a.file_id || a.localPath || a.status === 'ready'))
    .map((a) => ({
      client_id: a.client_id || a.id,
      file_id: a.file_id || '',
      name: a.name,
      mime_type: a.mime_type,
      size: a.size,
      status: a.file_id ? 'ready' : a.status === 'ready' ? 'ready' : 'error',
      progress: a.file_id ? 100 : 0,
      localPath: a.localPath,
      error: a.error,
    }));
}

type UploadStatusMap = Record<string, { status: 'uploading' | 'ready' | 'error'; error?: string }>;

interface NextStepChip {
  n: number | null;
  label: string;
  send: string;
}

function normalizeStructuredChips(raw: unknown): NextStepChip[] {
  if (!Array.isArray(raw)) return [];
  const chips: NextStepChip[] = [];
  for (const item of raw) {
    if (chips.length >= 4) break;
    if (typeof item === 'string') {
      const label = item.trim();
      if (label) {
        chips.push({ n: null, label: label.slice(0, 64), send: label });
      }
      continue;
    }
    if (item && typeof item === 'object') {
      const obj = item as Record<string, unknown>;
      const rawLabel =
        (typeof obj.label === 'string' && obj.label.trim()) ||
        (typeof obj.title === 'string' && obj.title.trim()) ||
        (typeof obj.text === 'string' && obj.text.trim()) ||
        (typeof obj.send === 'string' && obj.send.trim()) ||
        '';
      if (!rawLabel) continue;
      const rawSend =
        (typeof obj.send === 'string' && obj.send.trim()) ||
        (typeof obj.text === 'string' && obj.text.trim()) ||
        rawLabel;
      const nVal = typeof obj.n === 'number' && Number.isFinite(obj.n) ? obj.n : null;
      chips.push({ n: nVal, label: rawLabel.slice(0, 64), send: rawSend });
    }
  }
  return chips;
}

function getMessageChips(msg?: ConversationMessage | null, fallbackChips?: NextStepChip[]): NextStepChip[] {
  if (!msg) return [];
  const meta = msg.metadata && typeof msg.metadata === 'object' ? msg.metadata : null;
  const candidates: unknown[] = [
    msg.next_steps,
    msg.suggestions,
    meta?.next_steps,
    meta?.suggestions,
    meta?.chips,
  ];
  for (const candidate of candidates) {
    const parsed = normalizeStructuredChips(candidate);
    if (parsed.length > 0) return parsed;
  }
  return fallbackChips && fallbackChips.length > 0 ? fallbackChips : [];
}


const SURFACE_ICON: Record<string, React.ReactNode> = {
  agents: <Bot className="h-3.5 w-3.5 text-primary shrink-0" />,
  terminal: <Terminal className="h-3.5 w-3.5 text-primary shrink-0" />,
  panel: <Globe className="h-3.5 w-3.5 text-primary shrink-0" />,
  telegram: <SendIcon className="h-3.5 w-3.5 text-primary shrink-0" />,
  desktop: <FolderGit2 className="h-3.5 w-3.5 text-primary shrink-0" />,
  ios: <Smartphone className="h-3.5 w-3.5 text-primary shrink-0" />,
  android: <Smartphone className="h-3.5 w-3.5 text-primary shrink-0" />,
  mobile: <Smartphone className="h-3.5 w-3.5 text-primary shrink-0" />,
  automation: <Clock className="h-3.5 w-3.5 text-primary shrink-0" />,
  room: <Hash className="h-3.5 w-3.5 text-primary shrink-0" />,
  general: <MessageSquare className="h-3.5 w-3.5 text-muted shrink-0" />,
};

const FALLBACK_SETTINGS: DesktopSettings = {
  ...DEFAULT_DESKTOP_SETTINGS,
  theme: 'dark',
  language: 'auto',
  editor_word_wrap: true,
};

function buildPreviewConversations(): ConversationSummary[] {
  const now = Date.now();
  return [
    {
      id: 'preview_desktop_1',
      title: tx('conversationsView.webbee_desktop_architecture'),
      room_id: '',
      room_name: '',
      surface: 'desktop',
      updated_at: new Date(now - 2 * 60_000).toISOString(),
      message_count: 14,
      last_message_preview: tx('conversationsView.unified_conversations_start_launcher'),
    },
    {
      id: 'preview_terminal_1',
      title: 'imperal-gateway deploy',
      room_id: '',
      room_name: '',
      surface: 'terminal',
      updated_at: new Date(now - 18 * 60_000).toISOString(),
      message_count: 8,
    },
    {
      id: 'preview_panel_1',
      title: tx('conversationsView.billing_analytics'),
      room_id: '',
      room_name: '',
      surface: 'web-panel',
      updated_at: new Date(now - 45 * 60_000).toISOString(),
      message_count: 6,
    },
    {
      id: 'preview_tg_1',
      title: tx('conversationsView.quick_telegram_status'),
      room_id: '',
      room_name: '',
      surface: 'telegram',
      updated_at: new Date(now - 90 * 60_000).toISOString(),
      message_count: 4,
    },
    {
      id: 'preview_ios_1',
      title: tx('conversationsView.iphone_voice_note'),
      room_id: '',
      room_name: '',
      surface: 'ios',
      updated_at: new Date(now - 140 * 60_000).toISOString(),
      message_count: 3,
    },
    {
      id: 'preview_auto_1',
      title: tx('conversationsView.nightly_server_audit'),
      room_id: '',
      room_name: '',
      surface: 'background',
      updated_at: new Date(now - 300 * 60_000).toISOString(),
      message_count: 2,
      status: 'automation',
    },
  ];
}

function buildPreviewAgentSessions(settings: DesktopSettings): AgentSessionRuntimeState[] {
  const nowIso = new Date().toISOString();
  return [
    {
      id: 'preview_agent_desktop',
      slotId: 'desk-ui01',
      title: 'webbee-code-desktop',
      kind: 'local',
      project: {
        id: 'proj_desktop',
        name: 'webbee-code-desktop',
        path: '/Users/dev/imperal/webbee-code-desktop',
        repo_key: 'imperal/webbee-code-desktop',
        git_branch: 'main',
        last_opened: Date.now(),
      },
      mode: settings.default_agent_mode || 'autopilot',
      modelTier: settings.default_model_tier || 'supersmart',
      marathon: true,
      timeline: [
        {
          id: 'prev_u1',
          kind: 'user',
          text: 'Inspect src/components/DesktopHeaderBar.tsx and verify adaptive frame alignment.',
          timestamp: Date.now() - 40_000,
        },
        {
          id: 'prev_guide1',
          kind: 'guide',
          text: 'Inspecting DesktopHeaderBar layout, 2-Step Gate popover, and live Credits wallet binding now — will share exact findings in a moment.',
          timestamp: Date.now() - 39_000,
        },
        {
          id: 'prev_st1',
          kind: 'status',
          phase: 'context',
          text: 'Loaded workspace graph and active layout tokens',
          ok: true,
          durationMs: 140,
          timestamp: Date.now() - 38_000,
        },
        {
          id: 'prev_th1',
          kind: 'thinking',
          text: 'Checking DesktopHeaderBar right tray spacing, 2-Step Gate popover, and live Credits wallet binding.',
          timestamp: Date.now() - 36_000,
        },
        {
          id: 'prev_tool1',
          kind: 'tool',
          tool: 'read_symbol',
          args: { path: 'src/components/DesktopHeaderBar.tsx', name: 'DesktopHeaderBar' },
          ok: true,
          summary: 'Verified BYOLLM, Sessions, 2-Step Gate, Security & Credits controls',
          durationMs: 210,
          timestamp: Date.now() - 32_000,
        },
        {
          id: 'prev_a1',
          kind: 'assistant',
          text: 'Header frame is unified with `@imperal/ui-kit` tokens, narrow rail tooltips are active, and `⌘K` opens the START launcher.',
          timestamp: Date.now() - 25_000,
        },
      ],
      todos: [
        { n: 1, content: 'Unify Webbee Code sessions inside Conversations', status: 'completed' },
        { n: 2, content: 'Isolate per-folder cwd and slot_id per agent', status: 'in_progress' },
      ],
      usage: { tokens: 12450, credits: 18 },
      activeRunId: null,
      createdAt: nowIso,
      updatedAt: nowIso,
      running: false,
      pendingConfirm: null,
      proofMode: '',
      queuedMessages: [],
    },
    {
      id: 'preview_agent_api',
      slotId: 'desk-api2',
      title: 'imperal-gateway',
      kind: 'local',
      project: {
        id: 'proj_api',
        name: 'imperal-gateway',
        path: '/Users/dev/imperal/imperal-gateway',
        repo_key: 'imperal/imperal-gateway',
        git_branch: 'main',
        last_opened: Date.now() - 120_000,
      },
      mode: 'plan',
      modelTier: 'webbeesmart',
      marathon: true,
      timeline: [],
      todos: [],
      usage: { tokens: 0, credits: 0 },
      activeRunId: null,
      createdAt: nowIso,
      updatedAt: nowIso,
      running: false,
      pendingConfirm: null,
      proofMode: '',
      queuedMessages: [],
    },
  ];
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const idx = result.indexOf(',');
      resolve(idx >= 0 ? result.slice(idx + 1) : result);
    };
    reader.onerror = () => reject(new Error('Failed to read audio blob'));
    reader.readAsDataURL(blob);
  });
}

export const ConversationsView: React.FC<ConversationsViewProps> = ({
  settings: propSettings,
  resolvedTheme: propResolvedTheme,
  activeProject,
  onSelectProject,
  onUpdateSettings: propOnUpdateSettings,
  onStatusChange,
  onActiveSessionChange,
  onNavigate,
  newChatSignal = 0,
  enableLocalCoding = true,
  onOpenLiveVoice,
  hideMobileSubBar = false,
  openThreadsSignal = 0,
  onActiveTitleChange,
  lockedChatProjectId = null,
}) => {
  const { t, locale } = useI18n();
  const shell = useOptionalDesktopShell();
  // the one live feed (who works, who waits, what needs a yes) - the same the top bar reads
  const live = useLiveCenterOptional();
  const effectiveSettings = propSettings ?? shell?.settings ?? FALLBACK_SETTINGS;
  const effectiveTheme = propResolvedTheme ?? shell?.resolvedTheme ?? 'dark';
  const effectiveUpdateSettings = useCallback(
    (patch: Partial<DesktopSettings>) => {
      if (propOnUpdateSettings) {
        propOnUpdateSettings(patch);
      } else {
        shell?.onPatchSettings(patch);
      }
    },
    [propOnUpdateSettings, shell]
  );

  // The history sidebar's width: the stored setting, followed live while its edge is dragged (src/lib/uiLayout.ts).
  const storedHistoryWidth = clampHistoryWidth(effectiveSettings.history_sidebar_width);
  const [historyWidth, setHistoryWidth] = useState(storedHistoryWidth);
  useEffect(() => setHistoryWidth(storedHistoryWidth), [storedHistoryWidth]);

  const [rooms, setRooms] = useState<RoomGroup[]>([]);
  const [selectedRoomId, setSelectedRoomId] = useState<string>('all');
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [selectedConv, setSelectedConv] = useState<ConversationSummary | null>(null);
  const conversationsRef = useRef<ConversationSummary[]>(conversations);
  conversationsRef.current = conversations;
  const pendingNotificationConvIdRef = useRef<string | null>(null);
  const [messages, setMessages] = useState<ConversationMessage[]>([]);
  const [search, setSearch] = useState('');
  const [dateFilter, setDateFilter] = useState<DateRangeFilter>('all');
  // the search sits folded as an icon by "Start new" (owner 12-16); it unfolds with its source filter
  const [searchOpen, setSearchOpen] = useState(false);
  const searchFieldRef = useRef<HTMLInputElement>(null);
  const searchActive = search.trim() !== '' || selectedRoomId !== 'all' || dateFilter !== 'all';
  const closeSearch = () => {
    setSearchOpen(false);
    setSearch('');
    setDateFilter('all');
    setSelectedRoomId('all');
    setSurfaceMenuOpen(false);
  };
  const [drawerOpen, setDrawerOpen] = useState(false);
  const wsLayout = useOptionalWorkspaceLayout();
  const [leftSidebarCollapsed, setLeftSidebarCollapsed] = useState(false);
  const [chatHeaderScrolled, setChatHeaderScrolled] = useState(false);
  const [chatRightSidebarOpen, setChatRightSidebarOpen] = useState(false);
  const effectiveLeftCollapsed = wsLayout ? wsLayout.sidebarCollapsed : leftSidebarCollapsed;
  const toggleLeftSidebar = useCallback(() => {
    if (wsLayout) wsLayout.toggleSidebar();
    else setLeftSidebarCollapsed((v) => !v);
  }, [wsLayout]);
  const effectiveRightOpen = wsLayout ? !wsLayout.rightCollapsed : chatRightSidebarOpen;
  const toggleRightSidebar = useCallback(() => {
    if (wsLayout) wsLayout.toggleRight();
    else setChatRightSidebarOpen((v) => !v);
  }, [wsLayout]);
  const closeRightSidebar = useCallback(() => {
    if (wsLayout) wsLayout.setRightCollapsed(true);
    else setChatRightSidebarOpen(false);
  }, [wsLayout]);
  useEffect(() => {
    ensureDesktopBrowserEventBridge();
  }, []);
  const [sidebarAutomations, setSidebarAutomations] = useState<AutomationItem[]>(() =>
    isPreviewRuntime()
      ? [
          {
            id: 'preview_auto_hygiene',
            name: 'Project hygiene check',
            prompt:
              '[Project: Product & UX] (Project hygiene check) — Audit stale chats, open loose ends, and prepare a concise weekly cleanup checklist.',
            schedule: '0 9 * * 1',
            status: 'active',
            trigger_count: 6,
            updated_at: new Date(Date.now() - 12 * 60_000).toISOString(),
          } as unknown as AutomationItem,
          {
            id: 'preview_auto_reminders',
            name: 'Team check-in & reminders',
            prompt:
              '[Project: Cloud Ops] (Team check-in & reminders) — Summarize active infra tasks and remind participants about upcoming deadlines.',
            schedule: '30 9 * * 1-5',
            status: 'active',
            trigger_count: 14,
            updated_at: new Date(Date.now() - 55 * 60_000).toISOString(),
          } as unknown as AutomationItem,
          {
            id: 'preview_auto_billing',
            name: 'Weekly billing anomaly check',
            prompt: '(Weekly billing anomaly check) — Inspect workspace spend and flag unusual credit spikes.',
            schedule: '0 10 * * 5',
            status: 'paused',
            trigger_count: 3,
            updated_at: new Date(Date.now() - 4 * 3600_000).toISOString(),
          } as unknown as AutomationItem,
        ]
      : []
  );
  const [projectHomeTab, setProjectHomeTab] = useState<ProjectHomeTab>('overview');
  const [highlightedRoutineId, setHighlightedRoutineId] = useState<string | null>(null);
  const [routineModalState, setRoutineModalState] = useState<{
    open: boolean;
    projectId: string | null;
    presetId?: RoutinePresetId;
  }>({ open: false, projectId: null });
  const [sidebarOrchestraRooms, setSidebarOrchestraRooms] = useState<OrchestraRoom[]>(() =>
    isPreviewRuntime()
      ? [
          {
            id: 'preview_orch_release',
            name: 'Desktop Release Squad',
            goal: 'Coordinate desktop & UI kit checks',
            members: [
              { session: 'preview_agent_desktop', role: 'master' },
              { session: 's_uikit', role: 'leads' },
            ],
          },
        ]
      : []
  );
  const [renamingHeaderConv, setRenamingHeaderConv] = useState(false);
  const [headerConvDraft, setHeaderConvDraft] = useState('');
  const [composerNoAsking, setComposerNoAsking] = useState(false);
  const [composerPrefsRev, setComposerPrefsRev] = useState(0);

  // Integrated Webbee Code local/remote isolated agent sessions (Desktop only when enableLocalCoding=true)
  const [agentSessions, setAgentSessionsRaw] = useState<AgentSessionRuntimeState[]>(() => {
    if (!enableLocalCoding) return [];
    if (isPreviewRuntime()) {
      return buildPreviewAgentSessions(effectiveSettings);
    }
    return loadPersistedAgentSessions();
  });
  const [activeAgentId, setActiveAgentId] = useState<string | null>(() => {
    if (!enableLocalCoding || typeof window === 'undefined') return null;
    const viewParam = new URLSearchParams(window.location.search).get('view')?.toLowerCase();
    if (viewParam === 'agent' || viewParam === 'code') {
      const initial = isPreviewRuntime()
        ? buildPreviewAgentSessions(effectiveSettings)
        : loadPersistedAgentSessions();
      return initial[0]?.id ?? null;
    }
    return null;
  });

  const agentSessionsRef = useRef<AgentSessionRuntimeState[]>(agentSessions);
  agentSessionsRef.current = agentSessions;
  const activeAgentIdRef = useRef<string | null>(activeAgentId);
  activeAgentIdRef.current = activeAgentId;
  const showKernelNotesRef = useRef<boolean>(Boolean(effectiveSettings.show_kernel_notes));
  showKernelNotesRef.current = Boolean(effectiveSettings.show_kernel_notes);
  const notificationSettingsRef = useRef({
    notifications_desktop: effectiveSettings.notifications_desktop,
    notifications_sound: effectiveSettings.notifications_sound,
    language: effectiveSettings.language,
  });
  notificationSettingsRef.current = {
    notifications_desktop: effectiveSettings.notifications_desktop,
    notifications_sound: effectiveSettings.notifications_sound,
    language: effectiveSettings.language,
  };
  const remoteAgentAbortRef = useRef<Record<string, AbortController>>({});

  const activeAgent = useMemo(
    () => (enableLocalCoding && activeAgentId ? agentSessions.find((s) => s.id === activeAgentId) ?? null : null),
    [enableLocalCoding, activeAgentId, agentSessions]
  );

  // Never overwrite per-user SQLite with the compacted localStorage mirror before SQLite hydration completes.
  const hydratedAgentSessionsRef = useRef(false);
  const backfilledHistoryIdsRef = useRef<Set<string>>(new Set());

  // Persist local/remote coding agent sessions across desktop restarts (debounced during live streaming)
  useEffect(() => {
    if (!enableLocalCoding || isPreviewRuntime()) return;
    savePersistedAgentSessions(agentSessions, {
      skipLocalDb: !hydratedAgentSessionsRef.current,
      debounceMs: 350,
    });
  }, [enableLocalCoding, agentSessions]);

  // Backfill full cloud history for the active local Desktop agent into device SQLite once,
  // then only extend incrementally (`after_seq`) and merge into the agent timeline without losing local steps.
  const activeAgentCloudId = useMemo(
    () => (activeAgent ? agentCloudId(activeAgent) : null),
    [activeAgent]
  );
  useEffect(() => {
    if (!enableLocalCoding || isPreviewRuntime()) return;
    if (!activeAgent?.id || !activeAgentCloudId) return;
    const targetSessionId = activeAgent.id;
    const cloudConvId = activeAgentCloudId;
    if (backfilledHistoryIdsRef.current.has(`agent:${cloudConvId}`)) return;
    backfilledHistoryIdsRef.current.add(`agent:${cloudConvId}`);

    const controller = new AbortController();
    const defaultOwner = shell?.user?.user_id || shell?.user?.imperal_id || '';
    void backfillFullConversationHistoryToLocalDb({
      conversationId: cloudConvId,
      defaultOwnerId: defaultOwner,
      db: localDb,
      signal: controller.signal,
      fetchPage: ({ limit, after_seq, before_seq }) =>
        invokeCommand<ConversationMessagesPagePayload>('get_conversation_messages_page', {
          conversation_id: cloudConvId,
          limit,
          ...(typeof after_seq === 'number' && after_seq > 0 ? { after_seq } : {}),
          ...(typeof before_seq === 'number' && before_seq > 0 ? { before_seq } : {}),
        }),
      filterVisible: (items) =>
        items.filter(
          (m) =>
            m.role === 'user' ||
            Boolean((m.content || '').trim()) ||
            (Array.isArray(m.attachments) && m.attachments.length > 0) ||
            isFailedKind(messageKind(m.raw ?? (m as unknown as Record<string, unknown>)))
        ),
    })
      .then((res) => {
        if (controller.signal.aborted || res.messages.length === 0) return;
        setAgentSessions((prev) =>
          prev.map((sess) => {
            if (sess.id !== targetSessionId) return sess;
            const mergedTimeline = mergeCloudMessagesIntoAgentTimeline(
              sess.timeline,
              res.messages as ConversationMessage[]
            );
            if (mergedTimeline.length === sess.timeline.length && res.addedFromServer === 0) {
              return sess;
            }
            return { ...sess, timeline: mergedTimeline };
          })
        );
      })
      .catch(() => {
        // Allow retry on next open if network failed
        backfilledHistoryIdsRef.current.delete(`agent:${cloudConvId}`);
      });

    return () => {
      controller.abort();
    };
  }, [enableLocalCoding, activeAgent?.id, activeAgentCloudId, shell?.user?.user_id, shell?.user?.imperal_id]);

  const [loadingList, setLoadingList] = useState(true);
  const [loadingMessages, setLoadingMessages] = useState(false);
  // switching chats (owner 12-12): a chat seen before shows its messages at once from memory and refreshes quietly;
  // a new one shows a loading placeholder; a late answer of a chat left behind never overwrites the current one
  const messageCacheRef = useRef<Map<string, ConversationMessage[]>>(new Map());
  const latestConvIdRef = useRef<string | null>(null);
  const renderedMessagesConvIdRef = useRef<string | null>(null);
  // the messages already on screen when a first message creates its chat: they move into the new chat and stay until
  // the server returns them (owner 12-18: "my first message disappears")
  // (kept a few seconds only: a chat that failed to be created never hands its message to another one)
  const carryIntoNewChatRef = useRef<{ at: number; messages: ConversationMessage[] } | null>(null);
  const [hoveredMsgId, setHoveredMsgId] = useState<string | null>(null);
  useEffect(() => {
    const id = renderedMessagesConvIdRef.current;
    if (id && id === latestConvIdRef.current && messages.length > 0) {
      messageCacheRef.current.set(id, messages);
    }
  }, [messages]);
  const [error, setErrorRaw] = useState<string | null>(null);
  // every chat error passes one door: out of credits (402) reads as the top-up message, not raw gateway text
  const setError = useCallback(
    (v: string | null) => setErrorRaw(v ? friendlyChatError(v, t) : v),
    [t]
  );

  // Live streaming turn state
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(sending);
  sendingRef.current = sending;
  const [chatQueue, setChatQueue] = useState<Array<{ id: string; text: string; createdAt: number }>>([]);
  const drainingAgentQueuesRef = useRef<Set<string>>(new Set());
  const drainingChatQueueRef = useRef(false);
  const [typingPhase, setTypingPhase] = useState<string | null>(null);
  const [streamingText, setStreamingText] = useState<string>('');
  const [activeAssistantMsgId, setActiveAssistantMsgId] = useState<string | null>(null);
  const [activeWorkflowId, setActiveWorkflowId] = useState<string | null>(null);
  const [liveActivities, setLiveActivities] = useState<ActivityGroupEntry[]>([]);
  const [lastTurnActivities, setLastTurnActivities] = useState<ActivityGroupEntry[]>([]);
  // Live Channel B streaming state for cross-device turns & observed remote/marathon agents
  const [remoteLiveStreaming, setRemoteLiveStreaming] = useState(false);
  const [remoteLivePhase, setRemoteLivePhase] = useState<string | null>(null);
  const [remoteStreamingText, setRemoteStreamingText] = useState<string>('');
  const [remoteLiveActivities, setRemoteLiveActivities] = useState<ActivityGroupEntry[]>([]);
  const remoteLiveActivitiesRef = useRef<ActivityGroupEntry[]>([]);
  const loadedFullHistoryIdsRef = useRef<Set<string>>(new Set());
  const reachedHistoryStartIdsRef = useRef<Set<string>>(new Set());
  const historyPaginationByConvRef = useRef<Map<string, HistoryPaginationState>>(new Map());
  const loadingOlderConvRef = useRef<Set<string>>(new Set());
  const [historyPagination, setHistoryPagination] = useState<HistoryPaginationState>(EMPTY_HISTORY_PAGINATION);
  // the one answer whose steps are unfolded under it (owner 12-18: no box of steps above an answer)
  const [openStepsMsgId, setOpenStepsMsgId] = useState<string | null>(null);
  const [turnActivitiesByMsgId, setTurnActivitiesByMsgId] = useState<Record<string, ActivityGroupEntry[]>>({});
  const [lastTurnChips, setLastTurnChips] = useState<NextStepChip[]>([]);
  const [turnCreditsUsed, setTurnCreditsUsed] = useState<number | null>(null);

  // Rename / edit / delete / projects / pin state
  const [, setDeletingProjectId] = useState<string | null>(null);
  const [expandedProjects, setExpandedProjects] = useState<Record<string, boolean>>((): Record<string, boolean> => {
    if (isPreviewRuntime()) {
      return { proj_preview_product: true, proj_preview_infra: true };
    }
    return {};
  });
  const [draggingConvId, setDraggingConvId] = useState<string | null>(null);
  const [dragTargetProjectId, setDragTargetProjectId] = useState<string | '__unassigned__' | null>(null);
  const [threadDragGhost, setThreadDragGhost] = useState<{
    convId: string;
    title: string;
    x: number;
    y: number;
  } | null>(null);
  const draggingConvIdRef = useRef<string | null>(null);
  const threadDragCandidateRef = useRef<{
    convId: string;
    title: string;
    /** an agent row carries the agent's id: dropped on a project it opens "add this agent" (one flow with chats) */
    agentId?: string;
    startX: number;
    startY: number;
    active: boolean;
  } | null>(null);
  const suppressConvClickUntilRef = useRef<number>(0);
  const chatCanvasRef = useRef<HTMLDivElement | null>(null);
  const nativeFileDragActiveRef = useRef<boolean>(false);
  const [chatProjects, setChatProjects] = useState<ChatProject[]>(() => {
    if (isPreviewRuntime()) {
      return [
        { id: 'proj_preview_product', name: 'Product & UX', createdAt: new Date().toISOString() },
        { id: 'proj_preview_infra', name: 'Cloud Ops', createdAt: new Date().toISOString() },
      ];
    }
    return loadChatProjects();
  });
  // the window-level drag handlers read the projects without re-subscribing on every change
  const chatProjectsRef = useRef<ChatProject[]>(chatProjects);
  chatProjectsRef.current = chatProjects;
  const [convProjectMap, setConvProjectMap] = useState<Record<string, string>>(() => {
    if (isPreviewRuntime()) {
      return { preview_desktop_1: 'proj_preview_product', preview_terminal_1: 'proj_preview_infra' };
    }
    return loadConversationProjectMap();
  });
  const [pinnedMap, setPinnedMap] = useState<Record<string, boolean>>(() => {
    if (isPreviewRuntime()) {
      return { preview_desktop_1: true };
    }
    return loadPinnedConversationMap();
  });
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(lockedChatProjectId ?? null);
  useEffect(() => {
    if (lockedChatProjectId) setSelectedProjectId(lockedChatProjectId);
  }, [lockedChatProjectId, selectedProjectId]);
  // the left rail opens a project here (now, or on mount when the chats view was not shown yet)
  useEffect(() => {
    const open = (projectId: string | null) => {
      if (!projectId) return;
      takePendingOpenProject();
      setSelectedProjectId(projectId);
      setExpandedProjects((prev) => ({ ...prev, [projectId]: true }));
      setSelectedRoomId('all');
    };
    open(takePendingOpenProject());
    const onOpen = (e: Event) => open((e as CustomEvent<{ projectId?: string }>).detail?.projectId ?? null);
    window.addEventListener(OPEN_CHAT_PROJECT_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_CHAT_PROJECT_EVENT, onOpen);
  }, []);
  const [creatingProject, setCreatingProject] = useState(false);
  const [projectsSyncMode, setProjectsSyncMode] = useState<CloudProjectsSyncMode | null>(() =>
    isPreviewRuntime() ? 'cloud' : null
  );
  const [projectsSyncError, setProjectsSyncError] = useState<string | null>(null);
  const projectsSyncModeRef = useRef<CloudProjectsSyncMode | null>(projectsSyncMode);
  projectsSyncModeRef.current = projectsSyncMode;
  const lastFocusSyncAtRef = useRef<number>(0);
  // the row edits its own name now (components/ProjectRow); the handler keeps its old signature
  const [, setEditingProjectId] = useState<string | null>(null);
  const [editingProjectName] = useState('');

  // Centralized Cloud Granular Share state (conversations, projects, agents)
  const [cloudShares, setCloudShares] = useState<CloudShareRecord[]>(() =>
    isPreviewRuntime() ? buildPreviewShares() : loadLocalShares()
  );
  const [sharesSyncMode, setSharesSyncMode] = useState<CloudSharesSyncMode | null>(() =>
    isPreviewRuntime() ? 'cloud' : null
  );
  const [shareAgencies, setShareAgencies] = useState<CloudAgency[]>(() =>
    isPreviewRuntime() ? buildPreviewAgencies() : []
  );
  const [shareRoles, setShareRoles] = useState<CloudRole[]>(() =>
    isPreviewRuntime() ? buildPreviewRoles() : []
  );
  const [shareModalTarget, setShareModalTarget] = useState<ShareTarget | null>(null);
  const [addAgentProject, setAddAgentProject] = useState<{ id: string; name: string } | null>(null);
  // the agent dragged onto a project: the add window opens with it already picked
  const [addAgentPreselect, setAddAgentPreselect] = useState<string | null>(null);
  // ref to handleSendText so a folder-less local agent seamlessly routes through the single cloud turn pipeline
  const sendCloudTextRef = useRef<((rawText: string) => Promise<void>) | null>(null);

  // Voice playback & reply preference state
  const [speakingMsgId, setSpeakingMsgId] = useState<string | null>(null);
  const [voicePref, setVoicePref] = useState<VoiceReplyPref>({ reply_mode: 'off' });

  // Attachments state (#7 File Reader + /v1/chat/send attachments)
  const [attachOpen, setAttachOpen] = useState(false);
  const [uploadRevision, setUploadRevision] = useState(0);
  const [uploadStatuses, setUploadStatuses] = useState<UploadStatusMap>({});
  const [uploadedAttachments, setUploadedAttachments] = useState<UploadedAttachmentEntry[]>([]);
  const [uploadingFiles, setUploadingFiles] = useState(false);

  // Panel Hub Composer state & Connected Sessions
  const [draftText, setDraftText] = useState('');
  const [chatDraftRev, setChatDraftRev] = useState(0);
  const activeChatDraftKey = selectedConv?.id ?? (activeAgentId ? null : '__new_chat__');
  const hydratedChatDraftKeyRef = useRef<string | null>(null);
  const latestDraftTextRef = useRef(draftText);
  const latestUploadedAttachmentsRef = useRef(uploadedAttachments);
  latestDraftTextRef.current = draftText;
  latestUploadedAttachmentsRef.current = uploadedAttachments;
  const chatDraftOwner = shell?.user?.user_id || shell?.user?.imperal_id || 'anon';

  useEffect(() => {
    setChatDraftOwner(chatDraftOwner);
    hydratedChatDraftKeyRef.current = null;
  }, [chatDraftOwner]);

  useEffect(() => {
    return subscribeChatDrafts(() => setChatDraftRev((v) => v + 1));
  }, []);

  const draftItemIds = useMemo(() => {
    void chatDraftRev;
    void chatDraftOwner;
    return listChatDraftIds();
  }, [chatDraftRev, chatDraftOwner]);

  useEffect(() => {
    const prevKey = hydratedChatDraftKeyRef.current;
    if (prevKey === activeChatDraftKey) return;
    if (prevKey) {
      saveChatDraft(prevKey, {
        text: latestDraftTextRef.current,
        attachments: latestUploadedAttachmentsRef.current,
      });
    }
    hydratedChatDraftKeyRef.current = activeChatDraftKey;
    if (!activeChatDraftKey) {
      setDraftText('');
      setUploadedAttachments([]);
      return;
    }
    const nextDraft = getChatDraft<UploadedAttachmentEntry>(activeChatDraftKey);
    const nextText = nextDraft?.text ?? '';
    const nextAtts = restoreUploadedAttachmentsFromDraft(nextDraft);
    setDraftText(nextText);
    setUploadedAttachments(nextAtts);
    if (composerTextareaRef.current) {
      composerTextareaRef.current.value = nextText;
      composerTextareaRef.current.style.height = 'auto';
    }
  }, [activeChatDraftKey, chatDraftOwner]);

  useEffect(() => {
    if (!activeChatDraftKey || hydratedChatDraftKeyRef.current !== activeChatDraftKey) return;
    saveChatDraft(activeChatDraftKey, {
      text: draftText,
      attachments: uploadedAttachments,
    });
  }, [activeChatDraftKey, draftText, uploadedAttachments]);
  const [dragOver, setDragOver] = useState(false);
  const clientSurface = useMemo(() => getClientSurface(), []);
  const isMobileSurface = clientSurface === 'ios' || clientSurface === 'android-phone';
  const autoOpenedChatRef = useRef(false);
  const [telegramModalOpen, setTelegramModalOpen] = useState(false);
  const [remoteControlModalOpen, setRemoteControlModalOpen] = useState(false);
  const [telegramLinked, setTelegramLinked] = useState<boolean | null>(null);
  const [telegramDeepLink, setTelegramDeepLink] = useState<string | null>(null);
  const [telegramBusy, setTelegramBusy] = useState(false);
  const [telegramError, setTelegramError] = useState<string | null>(null);
  const [telegramCopied, setTelegramCopied] = useState(false);

  const composerTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const audioElRef = useRef<HTMLAudioElement | null>(null);
  const streamAbortRef = useRef<AbortController | null>(null);
  const pollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const feedEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const anyAgentRunning = enableLocalCoding && agentSessions.some((s) => s.running);
    const anyAgentWaiting = enableLocalCoding && agentSessions.some((s) => Boolean(s.pendingConfirm));
    onStatusChange?.({ running: sending || anyAgentRunning, waiting: anyAgentWaiting });
  }, [sending, enableLocalCoding, agentSessions, onStatusChange]);

  useEffect(() => {
    if (!onActiveSessionChange) return;
    if (activeAgent) {
      onActiveSessionChange(activeAgent.remoteSessionId || activeAgent.activeRunId || activeAgent.id);
    } else if (selectedConv?.id) {
      onActiveSessionChange(selectedConv.id);
    } else {
      onActiveSessionChange(null);
    }
  }, [activeAgent, selectedConv?.id, onActiveSessionChange]);

  // every change of an agent session passes the one accountant: the whole session's counter (lib/sessionTotals)
  const setAgentSessions = useCallback(
    (update: AgentSessionRuntimeState[] | ((prev: AgentSessionRuntimeState[]) => AgentSessionRuntimeState[])) => {
      setAgentSessionsRaw((prev) => {
        const next = typeof update === 'function' ? update(prev) : update;
        if (next === prev) return prev;
        const byId = new Map(prev.map((s) => [s.id, s]));
        const now = Date.now();
        return next.map((s) => {
          const before = byId.get(s.id);
          return before === s ? s : accountTotals(before, s, now);
        });
      });
    },
    []
  );

  const updateAgentSession = useCallback(
    (sessionId: string, updater: (session: AgentSessionRuntimeState) => AgentSessionRuntimeState) => {
      setAgentSessions((prev) =>
        prev.map((item) => (item.id === sessionId ? updater(item) : item))
      );
    },
    []
  );

  // Listen to native Rust agent_event stream and route strictly by run_id to the matching isolated agent session
  useEffect(() => {
    if (!enableLocalCoding) return;
    let unlisten: (() => void) | null = null;
    let disposed = false;

    listenEvent<AgentEventPayload>('agent_event', (evt) => {
      if (disposed || !evt) return;
      const now = Date.now();
      const makeId = (prefix: string) =>
        `${prefix}_${now}_${Math.random().toString(36).slice(2, 7)}`;

      // Trigger Webbee notification chime + OS notification outside the React state updater
      const notifAgentId =
        (evt.run_id
          ? agentSessionsRef.current.find((item) => item.activeRunId === evt.run_id)?.id
          : activeAgentIdRef.current) || null;
      if (evt.kind === 'confirm_request' && evt.req_id) {
        const notifCfg = notificationSettingsRef.current;
        void notifyWebbeeAttention({
          kind: 'confirm',
          preview: evt.summary || evt.text || evt.tool,
          agentId: notifAgentId,
          settings: notifCfg,
        });
      } else if (evt.kind === 'final' && finalEndsRun(evt as Record<string, unknown>)) {
        const notifCfg = notificationSettingsRef.current;
        void notifyWebbeeAttention({
          kind: 'reply',
          preview: evt.text,
          agentId: notifAgentId,
          settings: notifCfg,
        });
      } else if (evt.kind === 'late_answer' && evt.text) {
        const notifCfg = notificationSettingsRef.current;
        void notifyWebbeeAttention({
          kind: 'reply',
          preview: evt.text,
          agentId: notifAgentId,
          settings: notifCfg,
        });
      }

      if (evt.kind === 'attach_hint') {
        const targetSession = agentSessionsRef.current.find(
          (item) => item.activeRunId && item.activeRunId === evt.run_id
        );
        if (!targetSession || targetSession.running || !evt.attach) return;
        setAgentSessions((prev) =>
          prev.map((item) =>
            item.id === targetSession.id
              ? {
                  ...item,
                  running: true,
                  updatedAt: new Date(now).toISOString(),
                  timeline: [
                    ...item.timeline,
                    { id: makeId('attach'), kind: 'note', text: t('machine.attached'), timestamp: now },
                  ],
                }
              : item
          )
        );
        invokeCommand('attach_agent_session', {
          request: {
            session_id: targetSession.activeRunId,
            workspace_root: targetSession.project?.path || null,
            workspace_scope: resolveSessionWorkspaceScope(targetSession),
            project_id: targetSession.joinProject?.id || null,
            mode: targetSession.mode,
            marathon: targetSession.marathon,
            last_id: evt.attach.last_id || null,
            task_id: evt.attach.task_id || null,
          },
        }).catch((err) => {
          setAgentSessions((prev) =>
            prev.map((item) =>
              item.id === targetSession.id
                ? {
                    ...item,
                    running: false,
                    timeline: [
                      ...item.timeline,
                      {
                        id: makeId('err'),
                        kind: 'error',
                        text: `${t('machine.err_start_task')} ${err instanceof Error ? err.message : String(err)}`,
                        timestamp: Date.now(),
                      },
                    ],
                  }
                : item
            )
          );
        });
        return;
      }

      if ((evt.kind as string) === 'label_updated') {
        const labelEvt = evt as AgentEventPayload & { label?: string };
        const nextLabel = typeof labelEvt.label === 'string' ? labelEvt.label.trim() : '';
        const sid = typeof evt.run_id === 'string' ? evt.run_id.trim() : '';
        if (!nextLabel || !sid) return;
        setAgentSessions((prev) =>
          prev.map((item) =>
            item.activeRunId === sid || agentCloudId(item) === sid
              ? item.title === nextLabel
                ? item
                : { ...item, title: nextLabel, updatedAt: new Date(now).toISOString() }
              : item
          )
        );
        return;
      }

      if ((evt.kind as string) === 'agent_inbox_item') {
        const inboxEvt = evt as AgentEventPayload & {
          inbox_kind?: string;
          iid?: string;
          surface?: string;
          message?: string;
          body?: string;
          from_session?: string;
          from_name?: string;
          from?: string;
          about?: string;
        };
        const targetSession = evt.run_id
          ? agentSessionsRef.current.find((item) => item.activeRunId === evt.run_id)
          : agentSessionsRef.current.find((item) => item.id === activeAgentIdRef.current);
        const rawText = String(inboxEvt.text || inboxEvt.message || inboxEvt.body || '').trim();
        if (!targetSession || !rawText) return;
        const iid = typeof inboxEvt.iid === 'string' ? inboxEvt.iid.trim() : '';
        const itemId = iid ? `inbox_${iid}` : makeId('inbox');
        const sender = String(inboxEvt.from_name || inboxEvt.from_session || inboxEvt.from || '').trim();
        const wakeSurface =
          inboxEvt.inbox_kind === 'agent'
            ? 'agent'
            : String(inboxEvt.surface || 'remote').trim() || 'remote';
        const wakeText =
          inboxEvt.inbox_kind === 'agent' && sender && !rawText.includes('[MESSAGE FROM ANOTHER AGENT')
            ? `[MESSAGE FROM ANOTHER AGENT: ${sender}${inboxEvt.about ? ` — ${inboxEvt.about}` : ''}]\n${rawText}`
            : rawText;
        const notifCfg = notificationSettingsRef.current;
        void notifyWebbeeAttention({
          kind: 'reply',
          preview: wakeText,
          agentId: targetSession.id,
          settings: notifCfg,
        });
        setAgentSessions((prev) =>
          prev.map((item) => {
            if (item.id !== targetSession.id) return item;
            const existing = item.queuedMessages || [];
            if (iid && existing.some((q) => q.steerIid === iid || q.id === itemId)) {
              return item;
            }
            return {
              ...item,
              updatedAt: new Date(now).toISOString(),
              queuedMessages: [
                ...existing,
                {
                  id: itemId,
                  text: wakeText,
                  createdAt: now,
                  surface: wakeSurface,
                  ...(iid ? { steerIid: iid } : {}),
                },
              ],
            };
          })
        );
        return;
      }

      setAgentSessions((prev) => {
        const targetIdx = evt.run_id
          ? prev.findIndex((item) => item.activeRunId === evt.run_id)
          : prev.findIndex((item) => item.id === activeAgentIdRef.current);
        if (targetIdx < 0) return prev;

        const target = prev[targetIdx];
        let next = target;

        const markOpenStatusesDone = (items: AgentTimelineItem[]): AgentTimelineItem[] =>
          items.map((item) =>
            item.kind === 'status' && item.ok === undefined
              ? {
                  ...item,
                  ok: true,
                  durationMs:
                    typeof item.timestamp === 'number'
                      ? Math.max(0, now - item.timestamp)
                      : item.durationMs,
                }
              : item
          );

        switch (evt.kind) {
          case 'session_started':
            next = {
              ...target,
              running: true,
              proofMode: '',
              timeline: [
                ...markOpenStatusesDone(target.timeline),
                {
                  id: makeId('status'),
                  kind: 'status',
                  phase: 'context',
                  text: formatChatPhaseLabel('context'),
                  timestamp: now,
                },
              ],
            };
            break;
          case 'status':
          case 'phase':
          case 'step': {
            const phase = String(evt.phase || evt.status || 'working');
            const label =
              String(evt.text || evt.message || evt.summary || '').trim() ||
              formatChatPhaseLabel(phase);
            next = {
              ...target,
              timeline: [
                ...markOpenStatusesDone(target.timeline),
                {
                  id: makeId('status'),
                  kind: 'status',
                  phase,
                  text: label,
                  timestamp: now,
                },
              ],
            };
            break;
          }
          case 'thinking':
          case 'thought':
          case 'reasoning':
          case 'thinking_delta':
          case 'reasoning_delta': {
            const thoughtText = String(
              evt.text || evt.thought || evt.reasoning || evt.delta || evt.content || ''
            );
            if (thoughtText) {
              const isDelta =
                evt.kind === 'thinking_delta' || evt.kind === 'reasoning_delta';
              const last = target.timeline[target.timeline.length - 1];
              const timeline =
                isDelta && last && last.kind === 'thinking'
                  ? [
                      ...target.timeline.slice(0, -1),
                      { ...last, text: `${last.text || ''}${thoughtText}` },
                    ]
                  : [
                      ...target.timeline,
                      {
                        id: makeId('think'),
                        kind: 'thinking' as const,
                        text: thoughtText,
                        timestamp: now,
                      },
                    ];
              next = { ...target, timeline };
            }
            break;
          }
          case 'answer_delta':
            if (evt.text) {
              // the answer of this turn is one bubble, even when a status line came in between (owner 12-13: duplicates)
              const ai = turnAnswerIndex(target.timeline);
              const timeline =
                ai >= 0
                  ? target.timeline.map((m, i) => (i === ai ? { ...m, text: (m.text || '') + evt.text, streaming: true } : m))
                  : [...target.timeline, { id: makeId('asst'), kind: 'assistant' as const, text: evt.text, timestamp: now, streaming: true }];
              next = { ...target, timeline };
            }
            break;
          case 'final': {
            const serverId =
              (typeof (evt as Record<string, unknown>).message_id === 'string' && ((evt as Record<string, unknown>).message_id as string)) ||
              (typeof evt.task_id === 'string' && evt.task_id) ||
              undefined;
            // a stopped turn (kernel c1a1df6b: stop_reason + code) is a notice with what to do, never an answer
            // (owner 12-13: "Stopped: coding credits exhausted" showed as Webbee's reply, twice)
            const stopReason = typeof (evt as Record<string, unknown>).stop_reason === 'string' ? String((evt as Record<string, unknown>).stop_reason) : '';
            if (stopReason) {
              const settled = target.timeline.map((m) => (m.streaming ? { ...m, streaming: false } : m));
              const words = String((evt as Record<string, unknown>).message || evt.text || '');
              next = {
                ...target,
                timeline: [...settled, { id: makeId('stop'), kind: stopReason === 'user_stop' ? 'note' : 'error', text: words, stopReason, timestamp: now }],
                running: false,
                pendingConfirm: null,
                proofMode: '',
                updatedAt: new Date(now).toISOString(),
              };
              break;
            }
            // the bubble being written, or the one that already holds this very answer; else a new one at the bottom
            const streamingAi = turnAnswerIndex(target.timeline);
            const byId = sameAnswerIndex(target.timeline, serverId);
            const ai = streamingAi >= 0 ? streamingAi : byId >= 0 ? byId : sameTextIndex(target.timeline, evt.text);
            // the final answer replaces this turn's streamed bubble instead of adding a second one
            const rawFinalAttachments = Array.isArray((evt as Record<string, unknown>).attachments)
              ? ((evt as Record<string, unknown>).attachments as unknown[])
              : undefined;
            const answered = evt.text
              ? ai >= 0
                ? target.timeline.map((m, i) => (i === ai ? { ...m, text: evt.text as string, streaming: false, ...(serverId ? { serverId } : {}), ...(rawFinalAttachments?.length ? { attachments: rawFinalAttachments } : {}) } : m))
                : [...target.timeline, { id: makeId('final'), kind: 'assistant' as const, text: evt.text, timestamp: now, streaming: false, ...(serverId ? { serverId } : {}), ...(rawFinalAttachments?.length ? { attachments: rawFinalAttachments } : {}) }]
              : target.timeline.map((m) => (m.streaming ? { ...m, streaming: false } : m));
            const notes = finalNotes(evt, showKernelNotesRef.current, {
              guide: t('machine.guide'),
              waiting: t('machine.waiting_reply'),
              kernel: t('machine.kernel_notes'),
            });
            // the check is one word under the answer, the kernel's notes only on hover (owner 12-06: no kernel debug
            // in the chat; 12-13: the "proof: L1 read ..." line was noise)
            const proof = parseProof((evt as Record<string, unknown>).proof);
            const meta = {
              ...(proof ? { checked: proof.wrong.length === 0 } : {}),
              ...(notes.length ? { details: notes.join('\n') } : {}),
            };
            const lastAnswer = answered.map((m) => m.kind).lastIndexOf('assistant');
            const timeline =
              lastAnswer >= 0 && Object.keys(meta).length ? answered.map((m, i) => (i === lastAnswer ? { ...m, ...meta } : m)) : answered;
            next = finalEndsRun(evt as Record<string, unknown>)
              ? { ...target, timeline, running: false, pendingConfirm: null, proofMode: '', updatedAt: new Date(now).toISOString() }
              : { ...target, timeline, updatedAt: new Date(now).toISOString() };
            break;
          }
          case 'superseded':
            next = {
              ...target,
              running: false,
              pendingConfirm: null,
              timeline: [...target.timeline, { id: makeId('sup'), kind: 'note', text: t('machine.superseded'), timestamp: now }],
            };
            break;
          case 'guide': {
            const line = guideLine(evt);
            if (line) {
              next = {
                ...target,
                timeline: [...target.timeline, { id: makeId('guide'), kind: 'guide', text: line, timestamp: now }],
              };
            }
            break;
          }
          case 'proof_mode': {
            const line = `· ${t('machine.proof_mode_strict')}${evt.reason ? ` -- ${evt.reason}` : ''}`;
            next = strictRaised(target.proofMode, evt.mode)
              ? { ...target, proofMode: parseMode(evt.mode), timeline: [...target.timeline, { id: makeId('pmode'), kind: 'note', text: line, timestamp: now }] }
              : { ...target, proofMode: parseMode(evt.mode) };
            break;
          }
          case 'confirm_dismissed':
            if (target.pendingConfirm && (!evt.req_id || evt.req_id === target.pendingConfirm.req_id)) {
              next = {
                ...target,
                pendingConfirm: null,
                timeline: [...target.timeline, { id: makeId('dismiss'), kind: 'note', text: `· ${t('machine.confirm_dismissed')}`, timestamp: now }],
              };
            }
            break;
          case 'late_answer':
            if (evt.text && sameTextIndex(target.timeline, evt.text) < 0) {
              const proof = proofLines(parseProof(evt.proof), evt.proof_mode);
              next = {
                ...target,
                updatedAt: new Date(now).toISOString(),
                timeline: [
                  ...target.timeline,
                  { id: makeId('late'), kind: 'note', text: `↺ ${t('machine.late_answer')}`, timestamp: now },
                  { id: makeId('late_a'), kind: 'assistant', text: evt.text, timestamp: now, streaming: false },
                  ...(proof.length ? [{ id: makeId('late_p'), kind: 'note' as const, text: proof.join('\n'), timestamp: now }] : []),
                ],
              };
            }
            break;
          case 'tool_request':
          case 'tool_start':
          case 'tool_call':
          case 'function_call': {
            const reqId = evt.req_id || makeId('tool');
            const toolName = evt.tool || evt.name || 'tool';
            // the cloud's own bookkeeping (it asks to refresh the code index before a code question) is not the agent's
            // step: it never shows in the feed (owner 12-14: "unsupported local tool: intel_sync_local")
            if (isCloudBookkeeping(toolName)) break;
            const rawArgs =
              evt.args && typeof evt.args === 'object' ? evt.args : undefined;
            const stepReasoning =
              (typeof evt.reasoning === 'string' && evt.reasoning.trim()) ||
              (rawArgs && typeof rawArgs.reasoning === 'string' && rawArgs.reasoning.trim()) ||
              undefined;
            const existingIdx = evt.req_id
              ? target.timeline.findIndex((i) => i.id === evt.req_id)
              : -1;
            const timeline =
              existingIdx >= 0
                ? target.timeline.map((item, i) =>
                    i === existingIdx
                      ? {
                          ...item,
                          tool: toolName || item.tool,
                          args: rawArgs ?? item.args,
                          reasoning: stepReasoning ?? item.reasoning,
                        }
                      : item
                  )
                : [
                    ...target.timeline,
                    {
                      id: reqId,
                      kind: 'tool' as const,
                      tool: toolName,
                      args: rawArgs,
                      reasoning: stepReasoning,
                      timestamp: now,
                    },
                  ];
            next = { ...target, timeline };
            break;
          }
          case 'local_tool_done':
          case 'tool_result':
          case 'tool_done':
          case 'function_result': {
            if (isCloudBookkeeping(evt.tool || evt.name || '')) break;
            const resObj =
              evt.result && typeof evt.result === 'object'
                ? (evt.result as Record<string, unknown>)
                : null;
            const okVal =
              typeof evt.ok === 'boolean'
                ? evt.ok
                : typeof resObj?.ok === 'boolean'
                  ? resObj.ok
                  : true;
            const outputVal =
              typeof evt.output === 'string'
                ? evt.output
                : typeof resObj?.content === 'string'
                  ? resObj.content
                  : typeof resObj?.output === 'string'
                    ? resObj.output
                    : typeof evt.content === 'string'
                      ? evt.content
                      : undefined;
            const summaryVal =
              evt.summary ||
              (typeof resObj?.summary === 'string' ? resObj.summary : undefined) ||
              (outputVal
                ? outputVal
                    .split('\n')
                    .map((l) => l.trim())
                    .find(Boolean)
                    ?.slice(0, 140)
                : undefined);
            const diffVal =
              evt.diff ||
              (typeof resObj?.diff === 'string' ? resObj.diff : undefined);
            const placeVal = resObj?.place && typeof resObj.place === 'object' ? (resObj.place as FilePlace) : undefined;
            const placesVal = Array.isArray(resObj?.places) ? (resObj.places as FilePlace[]) : undefined;
            const attachmentsVal = Array.isArray((evt as Record<string, unknown>).attachments)
              ? ((evt as Record<string, unknown>).attachments as unknown[])
              : Array.isArray(resObj?.attachments)
                ? (resObj.attachments as unknown[])
                : undefined;
            const idx = evt.req_id
              ? target.timeline.findIndex((i) => i.id === evt.req_id)
              : -1;
            const timeline =
              idx >= 0
                ? target.timeline.map((item, i) =>
                    i === idx
                      ? {
                          ...item,
                          ok: okVal,
                          summary: summaryVal ?? item.summary,
                          output: outputVal ?? item.output,
                          diff: diffVal ?? item.diff,
                          place: placeVal ?? item.place,
                          places: placesVal ?? item.places,
                          ...(attachmentsVal?.length ? { attachments: attachmentsVal } : {}),
                          durationMs: toolDurationMs(evt.duration_ms, item.timestamp, now),
                        }
                      : item
                  )
                : [
                    ...target.timeline,
                    {
                      id: evt.req_id || makeId('tool_res'),
                      kind: 'tool' as const,
                      tool: evt.tool || evt.name || 'tool',
                      args: evt.args,
                      ok: okVal,
                      summary: summaryVal,
                      output: outputVal,
                      diff: diffVal,
                      place: placeVal,
                      places: placesVal,
                      ...(attachmentsVal?.length ? { attachments: attachmentsVal } : {}),
                      timestamp: now,
                    },
                  ];
            next = { ...target, timeline };
            break;
          }
          case 'confirm_request':
            if (evt.req_id) {
              next = {
                ...target,
                pendingConfirm: {
                  req_id: evt.req_id,
                  tool: evt.tool || 'action',
                  summary: evt.summary || evt.text || t('machine.confirm_local_action'),
                  args: evt.args,
                },
              };
            }
            break;
          case 'todo':
            if (Array.isArray(evt.todos)) {
              const doneCnt = evt.todos.filter((item) => item.status === 'completed').length;
              const activeTodo =
                evt.todos.find((item) => item.status === 'in_progress') || evt.todos[0];
              const planSummary = activeTodo
                ? `${doneCnt}/${evt.todos.length} · ${activeTodo.content}`
                : '';
              const lastPlan = [...target.timeline].reverse().find((item) => item.kind === 'plan');
              const timeline =
                planSummary && lastPlan?.text !== planSummary
                  ? [
                      ...markOpenStatusesDone(target.timeline),
                      {
                        id: makeId('plan'),
                        kind: 'plan' as const,
                        text: planSummary,
                        ok: true,
                        timestamp: now,
                      },
                    ]
                  : target.timeline;
              next = { ...target, todos: evt.todos, timeline };
            }
            break;
          case 'usage': {
            // billing spec K.3: a charged frame brings the turn's split (in / cache / write / out, service); it also
            // closes the turn with its footer line in the feed, like the terminal (spec 2026-12-12 section 8)
            const usage = nextUsage(evt as Record<string, unknown>, target.usage);
            // what the turn cost, as one MessageUsage under its answer: the price, its parts in the hint (kit 0.14.1,
            // owner 12-18: "50K tokens" under a "hi" read as the price)
            const turnUsage = usageOfTurn(evt as Record<string, unknown>, usage);
            // the turn's cost sits under its answer, seen on hover (not a line of its own)
            const lastAnswer = target.timeline.map((m) => m.kind).lastIndexOf('assistant');
            next =
              turnUsage && lastAnswer >= 0
                ? { ...target, usage, timeline: target.timeline.map((m, i) => (i === lastAnswer ? { ...m, turnUsage } : m)) }
                : { ...target, usage };
            break;
          }
          case 'spend_warning':
          case 'spend_limit': {
            // billing spec I.2: the kernel warns at 50 / 80% and pauses at 100% (the turn ends with its question)
            const line = spendNote(evt as Record<string, unknown>, t);
            if (line) {
              next = { ...target, timeline: [...target.timeline, { id: makeId('spend'), kind: 'note', text: line, timestamp: now }] };
            }
            break;
          }
          case 'note':
            if (evt.text) {
              // the desktop's own technical notes are said in people's words by their code; the raw line is the details
              // (owner 12-14: "Could not deliver tool result to gateway after retries (req …: HTTP 404)")
              const code = String((evt as Record<string, unknown>).code || '');
              const human =
                code === 'result_undelivered'
                  ? tx('conversationsView.the_cloud_no_longer_waits')
                  : code === 'cancel_unconfirmed'
                    ? tx('conversationsView.stopped_here_the_cloud_has')
                    : '';
              next = {
                ...target,
                timeline: [
                  ...target.timeline,
                  code === 'result_undelivered'
                    ? { id: makeId('note'), kind: 'error', text: `${human}\n${evt.text}`, timestamp: now }
                    : human
                      ? { id: makeId('note'), kind: 'note', text: human, details: evt.text, timestamp: now }
                      : { id: makeId('note'), kind: 'note', text: evt.text, timestamp: now },
                ],
              };
            }
            break;
          case 'error':
            next = {
              ...target,
              running: false,
              pendingConfirm: null,
              timeline: [
                ...target.timeline,
                { id: makeId('err'), kind: 'error', text: evt.text || t('machine.unknown_agent_error'), timestamp: now },
              ],
            };
            break;
          case 'stopped':
            next = {
              ...target,
              running: false,
              pendingConfirm: null,
              timeline: [
                ...target.timeline,
                { id: makeId('stop'), kind: 'note', text: evt.text || t('machine.stopped_by_user'), timestamp: now },
              ],
            };
            break;
          default: {
            // spec 2026-12-12 section 7: pause / stop with reason, run end, paid action, decision, job, agent message,
            // progress, stream end, reconnecting -- shown as in the terminal; a run-ending frame stops the spinner
            const res = runFrame(evt as Record<string, unknown>, t);
            if (!res) break;
            const settled = res.endsRun ? target.timeline.map((m) => (m.streaming ? { ...m, streaming: false } : m)) : target.timeline;
            // an answer line this turn already shows (the same words) is not added twice
            const fresh = res.lines.filter((l) => l.kind !== 'assistant' || sameTextIndex(target.timeline, l.text) < 0);
            const lines = fresh.map((l, i) => ({
              id: makeId(`run${i}`),
              kind: l.kind,
              text: l.text,
              timestamp: now,
              ...(l.to ? { to: l.to } : {}),
              ...(l.kind === 'assistant' ? { streaming: false } : {}),
            }));
            if (!lines.length && !res.endsRun) break;
            next = res.endsRun
              ? { ...target, timeline: [...settled, ...lines], running: false, pendingConfirm: null, proofMode: '', updatedAt: new Date(now).toISOString() }
              : { ...target, timeline: [...settled, ...lines] };
            break;
          }
        }

        // a step of work means the agent works (owner 12-13: the chat showed steps while the dot was grey and the
        // prompt said nothing): running comes back on with it; only an ending frame turns it off
        const WORK_KINDS = ['status', 'phase', 'step', 'thinking', 'answer_delta', 'tool_call', 'tool_result', 'local_tool_done'];
        if (next !== target && !next.running && !target.running && WORK_KINDS.includes(String(evt.kind))) {
          next = { ...next, running: true };
        }
        if (next === target) return prev;
        const copy = [...prev];
        copy[targetIdx] = next;
        return copy;
      });
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [enableLocalCoding, t]);

  // why the system's folder window could not open (Linux without a picker program, a portable AppImage): said, never a
  // button that silently does nothing
  const [folderPickError, setFolderPickError] = useState<string | null>(null);
  const pickProjectFromOs = useCallback(async (): Promise<WorkspaceProject | null> => {
    setFolderPickError(null);
    try {
      const picked = await invokeCommand<string | WorkspaceProject | null>('workspace_pick_folder');
      if (!picked) return null;
      if (typeof picked === 'string') {
        const proj = await invokeCommand<WorkspaceProject>('workspace_open_project', { path: picked });
        if (proj) {
          onSelectProject?.(proj);
          return proj;
        }
        return null;
      }
      onSelectProject?.(picked);
      return picked;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setFolderPickError(msg);
      setError(msg);
      return null;
    }
  }, [onSelectProject]);

  const [showDeployAgentModal, setShowDeployAgentModal] = useState(false);
  const [deployModalFolder, setDeployModalFolder] = useState<WorkspaceProject | null>(null);
  const [deployModalTitle, setDeployModalTitle] = useState('');
  const [deployModalMode, setDeployModalMode] = useState<AgentMode>('default');
  // the project a new agent is being made for (its "+"); the agent keeps it (joinProject) until the cloud knows it
  const [deployChatProject, setDeployChatProject] = useState<{ id: string; name: string } | null>(null);
  const [chatScopePopoverOpen, setChatScopePopoverOpen] = useState(false);
  const chatScopeBtnRef = useRef<HTMLButtonElement | null>(null);

  const handleOpenDeployModal = useCallback((preselectedProject?: WorkspaceProject | null) => {
    setDeployModalFolder(preselectedProject !== undefined ? preselectedProject : activeProject ?? null);
    setDeployModalTitle('');
    setDeployModalMode((effectiveSettings?.default_agent_mode as AgentMode) || 'default');
    setDeployChatProject(null);
    setShowDeployAgentModal(true);
  }, [activeProject, effectiveSettings]);

  // "New agent in the project folder" (owner 12-18): the deploy window opens with the project's folder on this
  // computer already chosen, and the agent joins the project when made
  const handleDeployAgentInChatProject = useCallback(
    (proj: { id: string; name: string }) => {
      handleOpenDeployModal(getProjectFolder(proj.id));
      setDeployChatProject({ id: proj.id, name: proj.name });
    },
    [handleOpenDeployModal]
  );

  // Coworking & Sharing v2: pre-register a newly created local agent session on the gateway
  // BEFORE its first turn so `agentCloudId` is populated immediately and Share / AddAgentToProjectDialog see it right away.
  const registerLocalAgentInCloud = useCallback(
    (session: AgentSessionRuntimeState, projectId?: string | null) => {
      if (isPreviewRuntime()) return;
      const cleanPid = (projectId || session.joinProject?.id || '').trim() || null;
      const cleanLabel = (session.title || session.project?.name || '').trim() || null;
      const workspaceRoot = (session.project?.path || '').trim() || null;
      const workspaceScope = resolveSessionWorkspaceScope(session);
      const regPromise = isTauriEnvironment()
        ? invokeCommand<{
            session_id?: string;
            project_id?: string | null;
            label?: string | null;
            registered?: boolean;
          }>('register_agent_session', {
            request: {
              project_id: cleanPid,
              label: cleanLabel,
              surface: clientSurface,
              cwd: workspaceRoot,
              workspace_root: workspaceRoot,
              workspace_scope: workspaceScope,
              slot_id: session.slotId || null,
            },
          })
        : api.registerAgentSession({
            project_id: cleanPid,
            label: cleanLabel,
            surface: clientSurface,
            cwd: workspaceRoot,
          });
      void regPromise
        .then((res) => {
          const sid = String(res?.session_id || '').trim();
          if (!sid) return;
          updateAgentSession(session.id, (s) => {
            if (agentCloudId(s)) return s;
            return {
              ...s,
              remoteSessionId: s.remoteSessionId || sid,
              activeRunId: s.activeRunId || sid,
              updatedAt: new Date().toISOString(),
            };
          });
        })
        .catch(() => {
          // Non-fatal: if gateway does not yet support register_only on POST /v1/agent/sessions, first turn still assigns session_id.
        });
    },
    [clientSurface, updateAgentSession]
  );

  const handleConfirmDeployAgent = useCallback(() => {
    if (!enableLocalCoding) return;
    // Desktop Universal Agent: works immediately in Whole computer mode (~) by default,
    // or strictly confined inside `deployModalFolder` when a folder is selected.
    const nextSession = createLocalAgentSession(
      agentSessionsRef.current.length + 1,
      { ...effectiveSettings, default_agent_mode: deployModalMode },
      deployModalFolder,
      deployModalTitle.trim() || undefined,
      { workspaceScope: deployModalFolder ? 'folder' : 'computer' }
    );
    const targetProjectId = deployChatProject?.id ?? null;
    const targetProjectForReg = deployChatProject;
    if (targetProjectForReg) {
      nextSession.joinProject = { id: targetProjectForReg.id, name: targetProjectForReg.name, right: 'work' };
      setExpandedProjects((prev) => ({ ...prev, [targetProjectForReg.id]: true }));
      setDeployChatProject(null);
    }
    agentSessionsRef.current = [nextSession, ...agentSessionsRef.current];
    setAgentSessions((prev) => [nextSession, ...prev]);
    setActiveAgentId(nextSession.id);
    setShowDeployAgentModal(false);
    setDrawerOpen(false);
    registerLocalAgentInCloud(nextSession, targetProjectId);
  }, [enableLocalCoding, effectiveSettings, deployModalMode, deployModalFolder, deployModalTitle, deployChatProject, registerLocalAgentInCloud]);

  const handleDeployNewAgent = useCallback(
    (projectOverride?: WorkspaceProject | null) => {
      handleOpenDeployModal(projectOverride);
    },
    [handleOpenDeployModal]
  );

  // a request from another screen (Agents room "New agent") opens the deploy agent modal
  useEffect(() => {
    if (takeDeployAgentRequest()) handleOpenDeployModal();
    const onReq = () => {
      if (takeDeployAgentRequest()) handleOpenDeployModal();
    };
    window.addEventListener(DEPLOY_AGENT_EVENT, onReq);
    return () => window.removeEventListener(DEPLOY_AGENT_EVENT, onReq);
  }, [handleOpenDeployModal]);

  const handleCloseAgentSession = useCallback((sessionId: string, e?: React.MouseEvent) => {
    e?.stopPropagation();
    remoteAgentAbortRef.current[sessionId]?.abort();
    delete remoteAgentAbortRef.current[sessionId];
    const closing = agentSessionsRef.current.find((item) => item.id === sessionId);
    if (closing?.activeRunId) {
      invokeCommand('stop_idle_poller', { session_id: closing.activeRunId }).catch(() => undefined);
    }
    setAgentSessions((prev) => {
      const remaining = prev.filter((item) => item.id !== sessionId);
      if (activeAgentIdRef.current === sessionId) {
        setActiveAgentId(remaining[0]?.id ?? null);
      }
      return remaining;
    });
  }, []);

  const handlePickFolderForAgent = useCallback(
    async (sessionId: string) => {
      const proj = await pickProjectFromOs();
      if (!proj) return;
      updateAgentSession(sessionId, (s) => ({
        ...s,
        project: proj,
        workspaceScope: 'folder',
        title: s.kind === 'local' && (!s.title || s.title.startsWith('Agent #')) ? proj.name : s.title,
        updatedAt: new Date().toISOString(),
      }));
    },
    [pickProjectFromOs, updateAgentSession]
  );

  /** Remove folder restriction and return this Desktop agent to Whole computer (~) mode. */
  const handleDetachFolderFromAgent = useCallback(
    (sessionId: string) => {
      const target = agentSessionsRef.current.find((s) => s.id === sessionId);
      if (!target || target.running) return;
      onSelectProject?.(null);
      updateAgentSession(sessionId, (s) => ({
        ...s,
        project: null,
        workspaceScope: 'computer',
        updatedAt: new Date().toISOString(),
      }));
    },
    [onSelectProject, updateAgentSession]
  );

  const handleAgentRemoveQueued = useCallback(
    (sessionId: string, queueId: string) => {
      updateAgentSession(sessionId, (s) => ({
        ...s,
        queuedMessages: (s.queuedMessages || []).filter((q) => q.id !== queueId),
      }));
    },
    [updateAgentSession]
  );

  const handleAgentClearQueue = useCallback(
    (sessionId: string) => {
      updateAgentSession(sessionId, (s) => ({
        ...s,
        queuedMessages: [],
      }));
    },
    [updateAgentSession]
  );

  /** Hands a follow-up to the agent's running turn; true when the gateway took it - it is then shown in the chat
   *  as the person's message, marked as given during the work. */
  const injectIntoRunningAgent = useCallback(
    async (session: AgentSessionRuntimeState, item: QueuedMessageItem): Promise<boolean> => {
      const cloudId = agentCloudId(session);
      if (!cloudId || !item.steerIid) return false;
      const ok = await api.injectAgentMessage(cloudId, item.text, item.steerIid, item.files).catch(() => false);
      if (!ok) return false;
      updateAgentSession(session.id, (s) => ({
        ...s,
        queuedMessages: (s.queuedMessages || []).filter((q) => q.id !== item.id),
        timeline: [
          ...s.timeline,
          { id: `user_${item.steerIid}`, kind: 'user', text: withFileNames(item.text, item.files), timestamp: Date.now(), midTurn: true },
        ],
      }));
      return true;
    },
    [updateAgentSession]
  );

  const handleAgentSendTask = useCallback(
    async (
      sessionId: string,
      text: string,
      files?: AgentFileRef[],
      opts?: { steerIid?: string; surface?: string }
    ) => {
      const session = agentSessionsRef.current.find((s) => s.id === sessionId);
      if (!session) return;
      const now = Date.now();
      if (session.running) {
        const steerIid = `${now.toString(36)}${Math.random().toString(36).slice(2, 10)}`;
        const queuedItem = { id: `q_${steerIid}`, text, createdAt: now, steerIid, files };
        // the same path as the terminal webbee: the running turn takes it at its next step (owner 12-13: a
        // follow-up during a marathon used to wait for the turn's end - for hours)
        if (await injectIntoRunningAgent(session, queuedItem)) return;
        updateAgentSession(sessionId, (s) => ({
          ...s,
          queuedMessages: [...(s.queuedMessages || []), queuedItem],
        }));
        return;
      }

      updateAgentSession(sessionId, (s) => ({
        ...s,
        running: true,
        pendingConfirm: null,
        updatedAt: new Date(now).toISOString(),
        timeline: [...s.timeline, { id: `user_${now}`, kind: 'user', text: withFileNames(text, files), timestamp: now }],
      }));

      if (session.kind === 'remote' && session.remoteSessionId) {
        const ctrl = new AbortController();
        remoteAgentAbortRef.current[sessionId] = ctrl;
        try {
          await api.streamSessionMessage(session.remoteSessionId, text, {
            signal: ctrl.signal,
            onChunk: (chunk) => {
              if (!chunk) return;
              updateAgentSession(sessionId, (s) => {
                const last = s.timeline[s.timeline.length - 1];
                const timeline =
                  last && last.kind === 'assistant'
                    ? [...s.timeline.slice(0, -1), { ...last, text: (last.text || '') + chunk, streaming: true }]
                    : [...s.timeline, { id: `asst_${Date.now()}`, kind: 'assistant' as const, text: chunk, timestamp: Date.now(), streaming: true }];
                return { ...s, timeline };
              });
            },
            onFrame: (frame) => {
              // the remote session's whole stream, as for a local agent (spec section 7)
              const res = runFrame(frame, t);
              if (!res) return;
              const now = Date.now();
              updateAgentSession(sessionId, (s) => {
                const settled = res.endsRun ? s.timeline.map((m) => (m.streaming ? { ...m, streaming: false } : m)) : s.timeline;
                const fresh = res.lines.filter((l) => l.kind !== 'assistant' || sameTextIndex(s.timeline, l.text) < 0);
                const lines = fresh.map((l, i) => ({
                  id: `run${i}_${now}`,
                  kind: l.kind,
                  text: l.text,
                  timestamp: now,
                  ...(l.to ? { to: l.to } : {}),
                  ...(l.kind === 'assistant' ? { streaming: false } : {}),
                }));
                if (!lines.length && !res.endsRun) return s;
                return res.endsRun
                  ? { ...s, timeline: [...settled, ...lines], running: false, updatedAt: new Date(now).toISOString() }
                  : { ...s, timeline: [...settled, ...lines] };
              });
            },
            onDone: () => {
              let replyPreview = '';
              updateAgentSession(sessionId, (s) => {
                const lastAsst = [...s.timeline].reverse().find((m) => m.kind === 'assistant');
                if (lastAsst?.text) replyPreview = lastAsst.text;
                return {
                  ...s,
                  running: false,
                  updatedAt: new Date().toISOString(),
                  timeline: s.timeline.map((m) => (m.streaming ? { ...m, streaming: false } : m)),
                };
              });
              const notifCfg = notificationSettingsRef.current;
              void notifyWebbeeAttention({
                kind: 'reply',
                preview: replyPreview,
                agentId: sessionId,
                settings: notifCfg,
              });
            },
            onError: (err) => {
              updateAgentSession(sessionId, (s) => ({
                ...s,
                running: false,
                timeline: [...s.timeline, { id: `err_${Date.now()}`, kind: 'error', text: err.message, timestamp: Date.now() }],
              }));
            },
          });
        } catch {
          updateAgentSession(sessionId, (s) => ({ ...s, running: false }));
        }
        return;
      }

      const boundProject = session.project;
      const rootPath = boundProject?.path?.trim() || null;
      const workspaceScope = resolveSessionWorkspaceScope(session);
      if (!rootPath && !enableLocalCoding) {
        // Non-Desktop fallback (e.g. Mobile without local execution): route through cloud pipeline.
        updateAgentSession(sessionId, (s) => ({
          ...s,
          running: false,
          timeline: s.timeline.slice(0, -1),
        }));
        const linkedConv = session.conversationId
          ? conversationsRef.current.find((c) => c.id === session.conversationId) ?? null
          : null;
        if (session.joinProject?.id) {
          setSelectedProjectId(session.joinProject.id);
        }
        setActiveAgentId(null);
        if (linkedConv) {
          setSelectedConv(linkedConv);
        } else {
          setSelectedConv(null);
          setMessages([]);
        }
        if (sendCloudTextRef.current) {
          void sendCloudTextRef.current(text);
        }
        return;
      }

      try {
        const preRegisteredSessionId = agentCloudId(session);
        const targetAgentProjectId =
          session.joinProject?.id ||
          projectOfAgentRef.current(preRegisteredSessionId || session.id)?.id ||
          null;
        const res = await invokeCommand<{ run_id: string; session_id?: string }>('start_agent_turn', {
          request: buildStartAgentTurnRequest({
            workspace_root: rootPath,
            workspace_scope: workspaceScope,
            task: text,
            mode: session.mode,
            model_tier: session.modelTier || null,
            marathon: session.marathon,
            slot_id: session.slotId,
            session_id: preRegisteredSessionId || null,
            project_id: targetAgentProjectId,
            conversation_id: session.conversationId || null,
            kernel_notes: effectiveSettings.show_kernel_notes,
            file_refs: files && files.length ? files : null,
            surface: opts?.surface || null,
            steer_iid: opts?.steerIid || null,
            label: session.title?.trim() || null,
          }),
        });
        const fullRunId = String(res.session_id || res.run_id || '').trim() || null;
        updateAgentSession(sessionId, (s) => ({
          ...s,
          activeRunId: fullRunId,
          updatedAt: new Date().toISOString(),
        }));
        if (fullRunId) onActiveSessionChange?.(fullRunId);
      } catch (err) {
        const raw = err instanceof Error ? err.message : String(err);
        const refusal = readStartRefusal(raw);
        // out of credits (gateway 402 insufficient_credits, owner 12-18): the gateway's own words and a top-up,
        // as a stop notice - not a generic "could not start"
        const outOfCredits = refusal?.code === 'insufficient_credits';
        updateAgentSession(sessionId, (s) => ({
          ...s,
          running: false,
          timeline: [
            ...s.timeline,
            {
              id: `err_turn_${Date.now()}`,
              kind: 'error',
              text: outOfCredits
                ? refusal.message
                : `${t('machine.err_start_task')} ${refusal && refusal.status === 402 ? refusal.message : raw}`,
              ...(outOfCredits ? { stopReason: 'credits_exhausted', summary: refusal.message } : {}),
              timestamp: Date.now(),
            },
          ],
        }));
      }
    },
    [updateAgentSession, locale, effectiveSettings.show_kernel_notes, onActiveSessionChange, t]
  );

  const handleAgentStop = useCallback(
    async (sessionId: string) => {
      const session = agentSessionsRef.current.find((s) => s.id === sessionId);
      if (!session) return;
      if (session.kind === 'remote') {
        remoteAgentAbortRef.current[sessionId]?.abort();
        updateAgentSession(sessionId, (s) => ({ ...s, running: false }));
        return;
      }
      try {
        await invokeCommand('stop_agent_turn', { run_id: session.activeRunId });
      } catch {
        // ignore
      } finally {
        updateAgentSession(sessionId, (s) => ({ ...s, running: false, pendingConfirm: null }));
      }
    },
    [updateAgentSession]
  );

  const handleAgentRespondConfirm = useCallback(
    async (sessionId: string, reply: 'yes' | 'no') => {
      const session = agentSessionsRef.current.find((s) => s.id === sessionId);
      if (!session?.pendingConfirm) return;
      const reqId = session.pendingConfirm.req_id;
      const runId = session.activeRunId;
      updateAgentSession(sessionId, (s) => ({ ...s, pendingConfirm: null }));
      try {
        await invokeCommand('respond_agent_confirm', {
          run_id: runId,
          req_id: reqId,
          reply,
        });
      } catch (err) {
        updateAgentSession(sessionId, (s) => ({
          ...s,
          timeline: [
            ...s.timeline,
            {
              id: `err_confirm_${Date.now()}`,
              kind: 'error',
              text: `${t('machine.err_confirm')} ${err instanceof Error ? err.message : String(err)}`,
              timestamp: Date.now(),
            },
          ],
        }));
      }
    },
    [updateAgentSession, t]
  );

  const handleAgentModeChange = useCallback(
    async (sessionId: string, mode: AgentMode) => {
      const session = agentSessionsRef.current.find((s) => s.id === sessionId);
      updateAgentSession(sessionId, (s) => ({ ...s, mode }));
      effectiveUpdateSettings({ default_agent_mode: mode });
      if (session?.running && session.activeRunId) {
        await invokeCommand('set_agent_mode', { run_id: session.activeRunId, mode }).catch(() => {});
      }
    },
    [updateAgentSession, effectiveUpdateSettings]
  );

  const handleAgentTierChange = useCallback(
    async (sessionId: string, tier: ModelTier) => {
      const session = agentSessionsRef.current.find((s) => s.id === sessionId);
      updateAgentSession(sessionId, (s) => ({ ...s, modelTier: tier }));
      effectiveUpdateSettings({ default_model_tier: tier });
      if (session?.running && session.activeRunId) {
        await invokeCommand('set_agent_tier', { run_id: session.activeRunId, tier }).catch(() => {});
      }
    },
    [updateAgentSession, effectiveUpdateSettings]
  );

  const handleAgentMarathonToggle = useCallback(
    (sessionId: string) => {
      const session = agentSessionsRef.current.find((s) => s.id === sessionId);
      if (!session) return;
      const next = !session.marathon;
      updateAgentSession(sessionId, (s) => ({ ...s, marathon: next }));
      effectiveUpdateSettings({ marathon_mode: next });
    },
    [updateAgentSession, effectiveUpdateSettings]
  );

  // Queued follow-ups: while the agent works they are handed to its running turn (a retry every 10 s when the
  // gateway could not take one); when no turn runs, the next one starts with them (FIFO)
  useEffect(() => {
    const timer = window.setInterval(() => {
      for (const sess of agentSessionsRef.current) {
        const first = sess.queuedMessages?.[0];
        if (!sess.running || !first || drainingAgentQueuesRef.current.has(sess.id)) continue;
        drainingAgentQueuesRef.current.add(sess.id);
        const item = first.steerIid ? first : { ...first, steerIid: first.id.replace(/^q_/, '') };
        void injectIntoRunningAgent(sess, item).finally(() => drainingAgentQueuesRef.current.delete(sess.id));
      }
    }, 10_000);
    return () => window.clearInterval(timer);
  }, [injectIntoRunningAgent]);

  useEffect(() => {
    for (const sess of agentSessions) {
      if (
        !sess.running &&
        !sess.pendingConfirm &&
        sess.queuedMessages &&
        sess.queuedMessages.length > 0 &&
        !drainingAgentQueuesRef.current.has(sess.id)
      ) {
        const [nextItem, ...rest] = sess.queuedMessages;
        drainingAgentQueuesRef.current.add(sess.id);
        updateAgentSession(sess.id, (s) => ({
          ...s,
          queuedMessages: rest,
        }));
        void handleAgentSendTask(sess.id, nextItem.text, nextItem.files, {
          steerIid: nextItem.steerIid,
          surface: nextItem.surface,
        }).finally(() => {
          drainingAgentQueuesRef.current.delete(sess.id);
        });
      }
    }
  }, [agentSessions, updateAgentSession, handleAgentSendTask]);

  // the list syncs by itself; "refresh" is offered only when loading it failed (owner 12-14)
  const [listFailed, setListFailed] = useState(false);
  const loadConversationsGuardRef = useRef(createMonotonicLoadGuard());
  const loadConversations = useCallback(async (selectId?: string) => {
    const loadEpoch = loadConversationsGuardRef.current.begin();
    if (isPreviewRuntime()) {
      const previewList = buildPreviewConversations();
      setRooms([]);
      setConversations(previewList);
      const viewParam =
        typeof window !== 'undefined'
          ? new URLSearchParams(window.location.search).get('view')?.toLowerCase()
          : null;
      const initialConv =
        viewParam === 'home'
          ? null
          : viewParam === 'remote'
            ? previewList.find((c) => c.id === 'preview_terminal_1') || previewList[1] || previewList[0] || null
            : previewList[0] || null;
      setSelectedConv((prev) => (viewParam === 'home' ? null : prev || initialConv));
      setError(null);
      setLoadingList(false);
      return;
    }
    setLoadingList(true);
    setError(null);
    try {
      const raw = await invokeCommand<RoomGroup[] | RoomsSnapshot>('list_rooms_and_conversations');
      if (!loadConversationsGuardRef.current.isCurrent(loadEpoch)) {
        return;
      }
      setListFailed(false);
      const roomList = Array.isArray(raw) ? raw : raw?.rooms || [];
      setRooms(roomList);
      const list = Array.isArray(raw)
        ? raw.flatMap((r) => r.conversations || [])
        : raw?.conversations || [];

      const dedup = new Map<string, ConversationSummary>();
      for (const item of list) {
        if (item?.id && !dedup.has(item.id)) {
          dedup.set(item.id, item);
        }
      }
      const sorted = Array.from(dedup.values()).sort((a, b) =>
        (b.updated_at || '').localeCompare(a.updated_at || '')
      );
      const rawServerIds = new Set(sorted.map((c) => c.id));
      const overlaid = applyPendingConversationOverlays(sorted, {
        preserveFrom: conversationsRef.current,
      });
      setConversations(overlaid);
      const currentOwner = shell?.user?.user_id || shell?.user?.imperal_id || '';
      const deletedTombstones = getDeletedConversationTombstones();
      const pendingDraftIds = getPendingLocalConversationIds();
      const serverIdSet = new Set(overlaid.map((c) => c.id));
      for (const draftId of pendingDraftIds) serverIdSet.add(draftId);
      const persistable = overlaid.filter((c) => !deletedTombstones.has(c.id));
      const saturatedBuckets = computeSaturatedConversationBuckets(overlaid, 200);
      if (saturatedBuckets.size === 0) {
        pruneConfirmedAbsentTombstones('conversation', rawServerIds);
      }
      void localDb
        .upsertConversations(persistable.map((c) => uiConversationToLocal(c, currentOwner)))
        .then(() =>
          pruneDeletedConversationsFromLocalDb(serverIdSet, undefined, {
            saturatedBuckets,
            explicitDeletedIds: deletedTombstones,
          })
        )
        .catch(() => {});
      setConvProjectMap((prev) => {
        let changed = false;
        const next = { ...prev };
        for (const item of overlaid) {
          if (item.project_id) {
            if (next[item.id] !== item.project_id) {
              next[item.id] = item.project_id;
              changed = true;
            }
          } else if (projectsSyncModeRef.current === 'cloud' && item.id in next) {
            delete next[item.id];
            changed = true;
          }
        }
        for (const deadId of deletedTombstones) {
          if (deadId in next) {
            delete next[deadId];
            changed = true;
          }
        }
        if (changed) {
          saveConversationProjectMap(next);
          return next;
        }
        return prev;
      });
      const urlChatId =
        typeof window !== 'undefined'
          ? new URLSearchParams(window.location.search).get('chat') || undefined
          : undefined;
      const targetSelectId = selectId || urlChatId || pendingNotificationConvIdRef.current || undefined;
      // inside a project only its own chats can be opened (owner 12-14: an empty project showed another project's chat)
      const localProjectMap = lockedChatProjectId ? loadConversationProjectMap() : {};
      const pool = lockedChatProjectId
        ? overlaid.filter((c) => c.project_id === lockedChatProjectId || localProjectMap[c.id] === lockedChatProjectId)
        : overlaid;
      setSelectedConv((prev) => {
        if (targetSelectId) {
          const matched = pool.find((c) => c.id === targetSelectId);
          if (matched) {
            pendingNotificationConvIdRef.current = null;
            return matched;
          }
          return prev && pool.some((c) => c.id === prev.id) ? prev : null;
        }
        if (prev) {
          const matched = pool.find((c) => c.id === prev.id);
          if (matched) return matched;
          if (
            !lockedChatProjectId &&
            shouldPreserveSelectedConversationOnListSync({
              selected: prev,
              currentUserId: currentOwner,
              liveAgents: liveAgentsRef.current,
              isDraft: isDraftConversationId(prev.id),
            })
          ) {
            return prev;
          }
          return pool[0] || null;
        }
        // the hub is home on a computer (owner 12-18: "it takes me back to my last chat though I clicked nothing"):
        // a list that syncs never opens a chat by itself; only a phone opens its own chat, once, at the start
        if (!isMobileSurface || autoOpenedChatRef.current) return null;
        autoOpenedChatRef.current = true;
        const preferredKind = clientSurface === 'ios' ? 'ios' : clientSurface === 'android-phone' ? 'mobile' : 'desktop';
        return pool.find((c) => classifyConversationChannel(c as Partial<ConversationSummary> & Record<string, unknown>).kind === preferredKind) || pool[0] || null;
      });
    } catch (err) {
      if (!loadConversationsGuardRef.current.isCurrent(loadEpoch)) {
        return;
      }
      setListFailed(true);
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (loadConversationsGuardRef.current.isCurrent(loadEpoch)) {
        setLoadingList(false);
      }
    }
  }, [locale]);

  const loadMessages = useCallback(
    async (
      convId: string,
      opts?: { ownerId?: string | null; silent?: boolean }
    ): Promise<ConversationMessage[]> => {
      if (isPreviewRuntime()) {
        const now = Date.now();
        const previewMsgs: ConversationMessage[] = [
          {
            id: `${convId}_u1`,
            role: 'user',
            content: tx('conversationsView.check_panel_status_credits_balance'),
            created_at: new Date(now - 90_000).toISOString(),
            surface: 'desktop',
          },
          {
            id: `${convId}_a1`,
            role: 'assistant',
            content: tx('conversationsView.checked_the_gateway_wallet_and'),
            created_at: new Date(now - 60_000).toISOString(),
            surface: 'desktop',
          },
        ];
        setMessages(previewMsgs);
        setTurnActivitiesByMsgId((prev) => ({
          ...prev,
          [`${convId}_a1`]: [
            {
              id: 'prev_c_0',
              kind: 'guide',
              text: tx('conversationsView.checking_the_cloud_gateway_live'),
              ok: true,
            },
            {
              id: 'prev_c_1',
              kind: 'status',
              phase: 'context',
              text: tx('conversationsView.loading_conversation_context'),
              ok: true,
              durationMs: 120,
            },
            {
              id: 'prev_c_2',
              kind: 'tool',
              tool: 'billing.get_wallet',
              ok: true,
              summary: 'balance: 14,820 · plan: pro',
              durationMs: 185,
            },
            {
              id: 'prev_c_3',
              kind: 'tool',
              tool: 'verification.list_pending',
              ok: true,
              summary: tx('conversationsView.2_actions_awaiting_decision'),
              durationMs: 160,
            },
            {
              id: 'prev_c_4',
              kind: 'status',
              phase: 'verifying',
              text: tx('conversationsView.verifying_result'),
              ok: true,
              durationMs: 95,
            },
          ],
        }));
        setLoadingMessages(false);
        return previewMsgs;
      }
      if (isDraftConversationId(convId)) {
        latestConvIdRef.current = convId;
        const draftRows = await localDb.listMessages(convId).catch(() => []);
        const draftMsgs = draftRows.map(localMessageToUi) as ConversationMessage[];
        if (latestConvIdRef.current === convId) {
          renderedMessagesConvIdRef.current = convId;
          setMessages(draftMsgs);
          setLoadingMessages(false);
        }
        return draftMsgs;
      }
      // re-reading the chat already open keeps what is on screen until the fresh list comes (owner 12-18: an answer
      // vanished and came back -- the cache from before the turn replaced it for a moment)
      const sameChat = renderedMessagesConvIdRef.current === convId;
      latestConvIdRef.current = convId;
      const cached = messageCacheRef.current.get(convId);
      const carry = carryIntoNewChatRef.current;
      const carried = !sameChat && !cached && carry && Date.now() - carry.at < 15_000 ? carry.messages : null;
      if (!sameChat) carryIntoNewChatRef.current = null;
      let dbHydrated: HydratedConversationMessage[] = [];
      if (!sameChat && !carried && !cached) {
        dbHydrated = (await localDb.listMessages(convId).catch(() => [])).map(localMessageToUi);
        if (latestConvIdRef.current !== convId) {
          return [];
        }
      }
      if (sameChat || opts?.silent) {
        setLoadingMessages(false);
      } else if (carried) {
        renderedMessagesConvIdRef.current = convId;
        setMessages(carried);
        setLoadingMessages(false);
      } else if (cached) {
        renderedMessagesConvIdRef.current = convId;
        setMessages(cached);
        setLoadingMessages(false);
      } else if (dbHydrated.length > 0) {
        renderedMessagesConvIdRef.current = convId;
        setMessages(dbHydrated as ConversationMessage[]);
        setLoadingMessages(false);
      } else {
        renderedMessagesConvIdRef.current = convId;
        setMessages([]);
        setLoadingMessages(true);
      }
      if (!opts?.silent) setError(null);
      try {
        const cleanOwnerId =
          typeof opts?.ownerId === 'string' && opts.ownerId.trim()
            ? opts.ownerId.trim()
            : undefined;
        // Telegram-model Local-First + Delta Sync: if we already have local/cached messages with server seq,
        // pull ONLY strictly newer delta messages (`after_seq`) instead of re-fetching the whole history.
        const baselineRows: HydratedConversationMessage[] =
          dbHydrated.length > 0
            ? dbHydrated
            : (cached as HydratedConversationMessage[] | undefined) ||
              (sameChat ? (await localDb.listMessages(convId).catch(() => [])).map(localMessageToUi) : []);
        const localAfterSeq = computeSafeAfterSeq(
          baselineRows,
          loadedFullHistoryIdsRef.current.has(convId)
        );
        const page = await invokeCommand<ConversationMessagesPagePayload>('get_conversation_messages_page', {
          conversation_id: convId,
          limit: localAfterSeq > 0 ? 200 : HISTORY_PAGE_SIZE,
          ...(localAfterSeq > 0 ? { after_seq: localAfterSeq } : {}),
          ...(cleanOwnerId ? { owner_id: cleanOwnerId } : {}),
        });
        const list = Array.isArray(page?.messages) ? page.messages : [];
        if (Array.isArray(page?.pins) && page.pins.length > 0) {
          mergeServerConversationPins(convId, page.pins as ServerConversationPin[]);
        }
        if (localAfterSeq === 0) {
          loadedFullHistoryIdsRef.current.add(convId);
        }
        // an answer with no words and no files is the placeholder the server makes when a message is sent: it is never
        // shown - the live turn stands for it, and the answer appears in that one place (owner 12-18: an empty answer
        // with copy and time above "thinking", then the answer jumped up into it)
        const filterVisible = (items: ConversationMessage[]) =>
          items.filter(
            (m) =>
              m.role === 'user' ||
              Boolean((m.content || '').trim()) ||
              (Array.isArray(m.attachments) && m.attachments.length > 0) ||
              isFailedKind(messageKind(m.raw ?? (m as unknown as Record<string, unknown>)))
          );
        const deltaList = filterVisible(list);
        const defaultOwner = cleanOwnerId || shell?.user?.user_id || shell?.user?.imperal_id || '';
        if (deltaList.length > 0) {
          await localDb
            .upsertMessages(
              deltaList.map((m) => uiMessageToLocal(m as HydratedConversationMessage, convId, defaultOwner))
            )
            .catch(() => {});
        }
        const safeList: ConversationMessage[] =
          localAfterSeq > 0 && baselineRows.length > 0
            ? (mergeMessagesDeduplicated(
                baselineRows,
                deltaList as HydratedConversationMessage[]
              ) as ConversationMessage[])
            : deltaList;
        const localBounds = await localDb.messageBounds(convId).catch(() => null);
        const derivedPage = deriveHistoryPaginationState({
          messages: safeList as HydratedConversationMessage[],
          serverHasMore: Boolean(page?.has_more),
          serverNextBeforeSeq: typeof page?.next_before_seq === 'number' ? page.next_before_seq : null,
          serverLastSeq: typeof page?.last_seq === 'number' ? page.last_seq : undefined,
          wasIncrementalDelta: localAfterSeq > 0,
          reachedHistoryStart: reachedHistoryStartIdsRef.current.has(convId),
          localBounds,
        });
        if (derivedPage.reachedStartNow) {
          reachedHistoryStartIdsRef.current.add(convId);
        } else {
          reachedHistoryStartIdsRef.current.delete(convId);
        }
        historyPaginationByConvRef.current.set(convId, derivedPage.state);
        if (latestConvIdRef.current === convId) {
          setHistoryPagination(derivedPage.state);
        }
        messageCacheRef.current.set(convId, safeList);
        if (messageCacheRef.current.size > 40) {
          const oldest = messageCacheRef.current.keys().next().value;
          if (oldest) messageCacheRef.current.delete(oldest);
        }
        // the chat's messages still waiting in the outbox stay visible, marked, at the end (network spec 10c)
        const waiting = listOutbox(convId).map<ConversationMessage>((e) => ({
          id: `outbox_${e.key}`,
          role: 'user',
          content: e.text,
          created_at: e.created_at,
          surface: clientSurface,
          metadata: { outbox_key: e.key },
        }));
        if (latestConvIdRef.current === convId) {
          const prevBelongsToConv = renderedMessagesConvIdRef.current === convId;
          renderedMessagesConvIdRef.current = convId;
          setMessages((prev) => {
            const safePrev = prevBelongsToConv ? prev : [];
            // the answer just written stays while the server has not stored it yet (its list still ends on the question)
            const serverIds = new Set(safeList.map((m) => m.id));
            const lastServer = safeList[safeList.length - 1];
            const pending =
              sameChat && prevBelongsToConv && (!lastServer || lastServer.role === 'user')
                ? safePrev.filter((m) => m.role !== 'user' && !serverIds.has(m.id) && !m.id.startsWith('outbox_') &&
                    (!lastServer?.created_at || (m.created_at || '') >= lastServer.created_at))
                : [];
            // the person's message not stored yet stays where it is until the server has it too: the one carried into
            // a new chat, or one sent in this chat while it is re-read (owner 12-18: "my first message disappears")
            const serverAsked = new Set(
              safeList.filter((m) => m.role === 'user').map((m) => splitLocalFolderNote(m.content || '').text.trim())
            );
            const unsaved = (carried ?? (sameChat && prevBelongsToConv ? safePrev : [])).filter(
              (m) =>
                m.role === 'user' &&
                (m.id || '').startsWith('local_u_') &&
                // one waiting for the network is shown once, as the outbox's own entry
                !(m.metadata as Record<string, unknown> | null | undefined)?.outbox_key &&
                !serverAsked.has(splitLocalFolderNote(m.content || '').text.trim())
            );
            return [...safeList, ...unsaved, ...pending, ...waiting];
          });
        }
        return safeList;
      } catch (err) {
        if (latestConvIdRef.current === convId) {
          if (!cached && dbHydrated.length === 0 && !sameChat) {
            setMessages([]);
          }
          if (!opts?.silent) {
            setError(err instanceof Error ? err.message : String(err));
          }
        }
        return cached ?? (dbHydrated as ConversationMessage[]) ?? [];
      } finally {
        if (latestConvIdRef.current === convId) setLoadingMessages(false);
      }
    },
    [locale]
  );

  const loadOlderMessages = useCallback(
    async (convId: string, ownerId?: string | null) => {
      const cleanId = convId.trim();
      if (!cleanId || isPreviewRuntime() || isDraftConversationId(cleanId)) return;
      if (loadingOlderConvRef.current.has(cleanId)) return;
      const curState = historyPaginationByConvRef.current.get(cleanId);
      if (!curState?.hasMore || !curState.nextBeforeSeq || curState.nextBeforeSeq <= 1) return;

      loadingOlderConvRef.current.add(cleanId);
      const loadingState: HistoryPaginationState = { ...curState, loadingOlder: true };
      historyPaginationByConvRef.current.set(cleanId, loadingState);
      if (latestConvIdRef.current === cleanId) {
        setHistoryPagination(loadingState);
      }

      const scrollEl = feedScrollRef.current;
      const prevScrollHeight = scrollEl ? scrollEl.scrollHeight : 0;
      const prevScrollTop = scrollEl ? scrollEl.scrollTop : 0;

      const cleanOwnerId =
        typeof ownerId === 'string' && ownerId.trim() ? ownerId.trim() : undefined;
      const defaultOwner = cleanOwnerId || shell?.user?.user_id || shell?.user?.imperal_id || '';
      const existing = (messageCacheRef.current.get(cleanId) ?? []) as HydratedConversationMessage[];

      try {
        const result = await loadOlderConversationMessagesPage({
          conversationId: cleanId,
          beforeSeq: curState.nextBeforeSeq,
          existingMessages: existing,
          defaultOwnerId: defaultOwner,
          pageSize: HISTORY_PAGE_SIZE,
          db: localDb,
          fetchServerPage: (beforeSeq, limit) =>
            invokeCommand<ConversationMessagesPagePayload>('get_conversation_messages_page', {
              conversation_id: cleanId,
              before_seq: beforeSeq,
              limit,
              ...(cleanOwnerId ? { owner_id: cleanOwnerId } : {}),
            }),
          filterVisible: (items) =>
            items.filter(
              (m) =>
                m.role === 'user' ||
                Boolean((m.content || '').trim()) ||
                (Array.isArray(m.attachments) && m.attachments.length > 0) ||
                isFailedKind(messageKind(m.raw ?? (m as unknown as Record<string, unknown>)))
            ),
        });

        if (result.reachedStart) {
          reachedHistoryStartIdsRef.current.add(cleanId);
        }
        historyPaginationByConvRef.current.set(cleanId, result.pagination);
        const mergedVisible = result.mergedMessages as ConversationMessage[];
        messageCacheRef.current.set(cleanId, mergedVisible);

        if (latestConvIdRef.current === cleanId) {
          setHistoryPagination(result.pagination);
          setMessages((prev) => {
            const currentBelongs = renderedMessagesConvIdRef.current === cleanId;
            const prevHydrated = (currentBelongs ? prev : []) as HydratedConversationMessage[];
            return mergeMessagesDeduplicated(
              result.mergedMessages,
              prevHydrated
            ) as ConversationMessage[];
          });
          if (scrollEl && result.addedCount > 0) {
            requestAnimationFrame(() => {
              if (!scrollEl.isConnected || latestConvIdRef.current !== cleanId) return;
              const delta = scrollEl.scrollHeight - prevScrollHeight;
              if (delta > 0) {
                scrollEl.scrollTop = prevScrollTop + delta;
              }
            });
          }
        }
      } catch (err) {
        const restoredState: HistoryPaginationState = { ...curState, loadingOlder: false };
        historyPaginationByConvRef.current.set(cleanId, restoredState);
        if (latestConvIdRef.current === cleanId) {
          setHistoryPagination(restoredState);
          setError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        loadingOlderConvRef.current.delete(cleanId);
      }
    },
    [shell?.user?.imperal_id, shell?.user?.user_id, setError]
  );

  // Ensure every persisted/idle local agent session with a known cloud session id polls /pending-steer
  // so sister messages (message_session) and remote steers wake idle autopilot tabs even after restart.
  const startedIdlePollersRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!enableLocalCoding || !isTauriEnvironment() || isPreviewRuntime()) return;
    const activeIds = new Set<string>();
    for (const sess of agentSessions) {
      if (sess.kind !== 'local' || !sess.activeRunId) continue;
      activeIds.add(sess.activeRunId);
      if (!sess.running && !startedIdlePollersRef.current.has(sess.activeRunId)) {
        startedIdlePollersRef.current.add(sess.activeRunId);
        void invokeCommand('start_idle_poller', { session_id: sess.activeRunId }).catch(() => {
          startedIdlePollersRef.current.delete(sess.activeRunId!);
        });
      }
    }
    for (const tracked of Array.from(startedIdlePollersRef.current)) {
      if (!activeIds.has(tracked)) {
        startedIdlePollersRef.current.delete(tracked);
      }
    }
  }, [enableLocalCoding, agentSessions]);

  // what a turn was charged, live from the account's event stream (owner 12-17: the line is the whole charge, and a
  // late charge redraws it); after a reconnect the open chat is re-read, so a charge sent meanwhile is not lost
  useEffect(() => {
    if (!isTauriEnvironment() || isPreviewRuntime()) return;
    let disposed = false;
    const offs: Array<() => void> = [];
    const keep = (p: Promise<() => void>) => void p.then((off) => (disposed ? off() : offs.push(off))).catch(() => {});
    keep(listenEvent<Record<string, unknown>>('hub_usage_charged', (data) => setMessages((prev) => applyUsageCharged(prev, data || {}))));
    keep(
      listenEvent<{ session_id?: string }>('hub_agent_poke', (poke) => {
        if (!enableLocalCoding) return;
        const sid = typeof poke?.session_id === 'string' ? poke.session_id.trim() : '';
        if (!sid) return;
        const matched = agentSessionsRef.current.find(
          (item) => item.kind === 'local' && item.activeRunId === sid && !item.running
        );
        if (matched) {
          startedIdlePollersRef.current.add(sid);
          void invokeCommand('start_idle_poller', { session_id: sid }).catch(() => {});
        }
      })
    );
    keep(
      listenEvent<{ session_id?: string; label?: string }>('hub_agent_label_updated', (ev) => {
        const sid = typeof ev?.session_id === 'string' ? ev.session_id.trim() : '';
        const nextLabel = typeof ev?.label === 'string' ? ev.label.trim() : '';
        if (!sid || !nextLabel) return;
        setAgentSessions((prev) => {
          let changed = false;
          const next = prev.map((item) => {
            if (item.activeRunId === sid || agentCloudId(item) === sid) {
              if (item.title !== nextLabel) {
                changed = true;
                return { ...item, title: nextLabel, updatedAt: new Date().toISOString() };
              }
            }
            return item;
          });
          return changed ? next : prev;
        });
      })
    );
    keep(
      listenEvent('hub_events_reconnect', () => {
        void loadConversations();
        const convId = latestConvIdRef.current;
        if (convId) {
          const conv = conversationsRef.current.find((c) => c.id === convId);
          const convOwner =
            ((conv as unknown as { owner_id?: string } | undefined)?.owner_id || '').trim() ||
            (() => {
              const liveMatch = findLiveRemoteAgent(convId, liveAgentsRef.current);
              if (!liveMatch || !isSharedLiveAgent(liveMatch)) return '';
              return (liveMatch.owner_id || liveMatch.access?.owner_id || '').trim();
            })() ||
            undefined;
          void loadMessages(convId, { ownerId: convOwner, silent: true });
        }
        window.dispatchEvent(new CustomEvent('webbee:shares-changed', { detail: { reason: 'reconnect' } }));
      })
    );
    const unsubLocalMutations = subscribeLocalMutations(() => {
      if (disposed) return;
      loadConversationsGuardRef.current.invalidate();
      const deletedTombstones = getDeletedConversationTombstones();
      setConversations((prev) => applyPendingConversationOverlays(prev, { preserveFrom: prev }));
      if (deletedTombstones.size > 0) {
        setSelectedConv((prev) => (prev && deletedTombstones.has(prev.id) ? null : prev));
        for (const deadId of deletedTombstones) {
          messageCacheRef.current.delete(deadId);
          loadedFullHistoryIdsRef.current.delete(deadId);
          void localDb.deleteConversation(deadId).catch(() => {});
        }
      }
    });
    offs.push(unsubLocalMutations);
    // the stream itself runs for the signed-in account (App); the chat only listens
    return () => {
      disposed = true;
      offs.forEach((off) => off());
    };
  }, [loadConversations, loadMessages, enableLocalCoding]);

  useEffect(() => {
    loadConversations();
    if (!isPreviewRuntime()) {
      invokeCommand<VoiceReplyPref>('voice_get_reply_pref')
        .then((pref) => {
          if (pref && typeof pref === 'object' && pref.reply_mode) {
            const rawMode = String(pref.reply_mode).trim().toLowerCase();
            if (rawMode === 'off') {
              setVoicePref((prev) => ({ ...prev, reply_mode: 'off', voice: pref.voice ?? prev.voice }));
            } else {
              let savedGranular: UnifiedTtsReplyMode = 'when_spoken';
              const stored = getKvStringSync('webbee_voice_reply_mode_pref', [
                'webbee_voice_reply_mode_pref',
              ]);
              if (stored === 'always' || stored === 'when_spoken') {
                savedGranular = stored;
              }
              const resolvedMode: UnifiedTtsReplyMode =
                rawMode === 'always' || rawMode === 'when_spoken' ? rawMode : savedGranular;
              setVoicePref((prev) => ({
                ...prev,
                reply_mode: resolvedMode,
                voice: pref.voice ?? prev.voice,
              }));
            }
          }
        })
        .catch(() => {});
    }
  }, [loadConversations]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onVoicePrefChanged = (evt: Event) => {
      const detail = (evt as CustomEvent<VoiceReplyPref>).detail;
      if (detail && typeof detail.reply_mode === 'string') {
        setVoicePref((prev) => ({
          ...prev,
          reply_mode: detail.reply_mode,
          voice: detail.voice ?? prev.voice,
        }));
      }
    };
    window.addEventListener('webbee-voice-reply-pref-changed', onVoicePrefChanged);
    return () => {
      window.removeEventListener('webbee-voice-reply-pref-changed', onVoicePrefChanged);
    };
  }, []);

  const applyNotificationTarget = useCallback(
    (target: NotificationClickTarget | null | undefined) => {
      if (!target) return;
      const agentTargetId = target.agent_id?.trim() || '';
      if (agentTargetId && enableLocalCoding) {
        const matchedAgent = agentSessionsRef.current.find(
          (s) =>
            s.id === agentTargetId ||
            s.remoteSessionId === agentTargetId ||
            s.activeRunId === agentTargetId
        );
        if (matchedAgent) {
          setActiveAgentId(matchedAgent.id);
          if (matchedAgent.project) onSelectProject?.(matchedAgent.project);
          setDrawerOpen(false);
          return;
        }
      }
      const convTargetId = target.conversation_id?.trim() || '';
      if (convTargetId) {
        setActiveAgentId(null);
        setSelectedRoomId((prev) => (prev === 'agents' ? 'all' : prev));
        setDrawerOpen(false);
        const existing = conversationsRef.current.find((c) => c.id === convTargetId);
        if (existing) {
          pendingNotificationConvIdRef.current = null;
          setSelectedConv(existing);
        } else {
          pendingNotificationConvIdRef.current = convTargetId;
          void loadConversations(convTargetId);
        }
      }
    },
    [enableLocalCoding, loadConversations, onSelectProject]
  );

  useEffect(() => {
    const pending = consumePendingNotificationTarget();
    if (pending) {
      applyNotificationTarget(pending);
    }
    const onNotificationClick = (evt: Event) => {
      const detail = (evt as CustomEvent<NotificationClickTarget>).detail;
      consumePendingNotificationTarget();
      applyNotificationTarget(detail);
    };
    window.addEventListener(WEBBEE_NOTIFICATION_CLICK_EVENT, onNotificationClick);
    return () => {
      window.removeEventListener(WEBBEE_NOTIFICATION_CLICK_EVENT, onNotificationClick);
    };
  }, [applyNotificationTarget]);

  const liveAgentsRef = useRef<RichLiveAgent[]>(live?.agents ?? []);
  liveAgentsRef.current = live?.agents ?? [];

  // 1-click open of any live agent from OS tray, Activity Hub, or left sidebar:
  // NEVER auto-redirect to Agent Room — open matching local Desktop agent tab first,
  // else open its cloud conversation (existing or synthetic) right here with the RemoteAgentSteeringBar.
  const openLiveAgentById = useCallback(
    (agentId: string) => {
      const id = (agentId || '').trim();
      if (!id) return;
      const tail = id.split('-').pop() || id;
      if (enableLocalCoding) {
        const matchedLocal = agentSessionsRef.current.find((s) => {
          const cid = agentCloudId(s);
          return (
            s.id === id ||
            s.remoteSessionId === id ||
            s.activeRunId === id ||
            cid === id ||
            (tail.length >= 8 && (s.id.endsWith(tail) || (cid ? cid.endsWith(tail) : false)))
          );
        });
        if (matchedLocal) {
          setActiveAgentId(matchedLocal.id);
          if (matchedLocal.project) onSelectProject?.(matchedLocal.project);
          setDrawerOpen(false);
          return;
        }
      }
      const chat = conversationsRef.current.find(
        (c) => c.id === id || (tail.length >= 8 && c.id.endsWith(tail))
      );
      if (chat) {
        setActiveAgentId(null);
        setSelectedConv(chat);
        setDrawerOpen(false);
        return;
      }
      const liveAgent = findLiveRemoteAgent(id, liveAgentsRef.current);
      const synthetic = buildSyntheticAgentConversation(id, liveAgent);
      setActiveAgentId(null);
      if (!lockedChatProjectId) setSelectedProjectId(null);
      setSelectedConv(synthetic);
      setDrawerOpen(false);
    },
    [enableLocalCoding, lockedChatProjectId, onSelectProject]
  );

  useEffect(() => {
    const pendingAgentId = takeOpenAgentChatRequest();
    if (pendingAgentId) {
      openLiveAgentById(pendingAgentId);
    }
    const onOpenAgentChat = (evt: Event) => {
      const detail = (evt as CustomEvent<string>).detail;
      takeOpenAgentChatRequest();
      if (typeof detail === 'string' && detail.trim()) {
        openLiveAgentById(detail);
      }
    };
    window.addEventListener(OPEN_AGENT_CHAT_EVENT, onOpenAgentChat);
    return () => {
      window.removeEventListener(OPEN_AGENT_CHAT_EVENT, onOpenAgentChat);
    };
  }, [openLiveAgentById]);

  // Local-First 0 ms hydration & Realtime Chat Sync v1 subscription (Channels A/B/C)
  useEffect(() => {
    if (isPreviewRuntime()) return;
    let cancelled = false;

    void localDb
      .listConversations(false)
      .then((rows) => {
        if (cancelled || !rows.length) return;
        const hydrated = applyPendingConversationOverlays(
          rows.map((r) => localConversationToUi(r) as unknown as ConversationSummary),
          { preserveFrom: conversationsRef.current }
        );
        setConversations((prev) => (prev.length > 0 ? prev : hydrated));
        setLoadingList(false);
      })
      .catch(() => {});

    void hydrateCachedChatProjects()
      .then((rows) => {
        if (!cancelled && rows.length > 0) {
          setChatProjects((prev) => (prev.length > 0 ? prev : rows));
        }
      })
      .catch(() => {});

    void hydrateCachedShares()
      .then((rows) => {
        if (!cancelled && rows.length > 0) {
          setCloudShares((prev) => (prev.length > 0 ? prev : rows));
        }
      })
      .catch(() => {});

    if (enableLocalCoding) {
      void hydrateCachedAgentSessions()
        .then((rows) => {
          hydratedAgentSessionsRef.current = true;
          if (!cancelled && rows.length > 0) {
            setAgentSessions((prev) => mergeHydratedAgentSessions(rows, prev));
          }
        })
        .catch(() => {
          hydratedAgentSessionsRef.current = true;
        });
    }

    const unsubscribe = realtimeSync.subscribe({
      onConversationsChanged: (list) => {
        if (cancelled) return;
        const nextList = applyPendingConversationOverlays(
          list as unknown as ConversationSummary[],
          { preserveFrom: conversationsRef.current }
        );
        setConversations(nextList);
        setSelectedConv((prev) => {
          if (!prev) return prev;
          const updated = nextList.find((c) => c.id === prev.id);
          if (!updated) return prev;
          const merged: Record<string, unknown> = { ...prev };
          for (const [k, v] of Object.entries(updated as unknown as Record<string, unknown>)) {
            if (v !== undefined) merged[k] = v;
          }
          return merged as unknown as ConversationSummary;
        });
      },
      onMessagesChanged: (convId, hydratedMsgs) => {
        if (cancelled || latestConvIdRef.current !== convId) return;
        const sameRendered = renderedMessagesConvIdRef.current === convId;
        renderedMessagesConvIdRef.current = convId;
        if (hydratedMsgs.length > 0) {
          setLoadingMessages(false);
        }
        setMessages((prev) => {
          const base = sameRendered ? (prev as HydratedConversationMessage[]) : [];
          const merged = mergeMessagesDeduplicated(
            base,
            hydratedMsgs
          ) as ConversationMessage[];
          if (merged.length > 0) {
            messageCacheRef.current.set(convId, merged);
          }
          return merged;
        });
      },
      onChannelBEvent: (payload) => {
        if (cancelled) return;
        if (payload.conversation_id !== latestConvIdRef.current) return;
        if (sendingRef.current) return;
        const ev = String(payload.event || '').trim().toLowerCase();
        const data = payload.data && typeof payload.data === 'object' ? payload.data : {};
        if (
          !ev ||
          ev === 'ping' ||
          ev === 'heartbeat' ||
          ev === 'keepalive' ||
          ev === 'connected' ||
          ev === 'user_message' ||
          ev === 'token_expired' ||
          ev === 'stream_reconnect'
        ) {
          return;
        }
        if (ev === 'usage') {
          const credits =
            typeof data.tokens_charged === 'number'
              ? data.tokens_charged
              : typeof data.credits === 'number'
                ? data.credits
                : null;
          if (credits !== null) {
            setTurnCreditsUsed(credits);
          }
          return;
        }
        if (ev === 'token' || ev === 'delta' || ev === 'chunk' || ev === 'text_delta' || ev === 'text') {
          const delta =
            typeof data.delta === 'string'
              ? data.delta
              : typeof data.text === 'string'
                ? data.text
                : typeof data.content === 'string'
                  ? data.content
                  : '';
          if (delta) {
            setRemoteLiveStreaming(true);
            setRemoteStreamingText((prev) => `${prev}${delta}`);
          }
          return;
        }
        if (
          ev === 'done' ||
          ev === 'final' ||
          ev === 'turn_done' ||
          ev === 'assistant_message' ||
          ev === 'stream_closed' ||
          ev === 'stopped' ||
          ev === 'error'
        ) {
          setRemoteLiveStreaming(false);
          setRemoteLivePhase(null);
          setRemoteStreamingText('');
          const prevSteps = remoteLiveActivitiesRef.current;
          remoteLiveActivitiesRef.current = [];
          setRemoteLiveActivities([]);
          if (prevSteps.length > 0) {
            const finalized = [...prevSteps];
            completePendingSteps(finalized, Date.now(), true);
            if (Array.isArray(data.functions_called) && data.functions_called.length > 0) {
              mergeFunctionsCalled(finalized, data.functions_called);
            }
            setLastTurnActivities(finalized);
          }
          return;
        }
        const next = [...remoteLiveActivitiesRef.current];
        const res = appendChatStreamStep(next, ev, data);
        if (res.changed) {
          remoteLiveActivitiesRef.current = next;
          setRemoteLiveActivities(next);
        }
        if (res.changed || res.phase) {
          setRemoteLiveStreaming(true);
          if (res.phase) setRemoteLivePhase(res.phase);
        }
      },
      onConversationRevoked: (convId) => {
        if (cancelled) return;
        messageCacheRef.current.delete(convId);
        loadedFullHistoryIdsRef.current.delete(convId);
        setConversations((prev) => prev.filter((c) => c.id !== convId));
        if (latestConvIdRef.current === convId) {
          latestConvIdRef.current = null;
          renderedMessagesConvIdRef.current = null;
          setSelectedConv(null);
          setMessages([]);
          setStreamingText('');
          setLiveActivities([]);
          setRemoteLiveStreaming(false);
          setRemoteLivePhase(null);
          setRemoteStreamingText('');
          remoteLiveActivitiesRef.current = [];
          setRemoteLiveActivities([]);
        }
      },
      onCollabEvent: (payload) => {
        if (cancelled) return;
        if (payload.action === 'share.revoked' || payload.action === 'share.granted') {
          window.dispatchEvent(new CustomEvent('webbee:shares-changed', { detail: payload }));
        }
      },
    });

    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [enableLocalCoding]);

  const resolveSharedConversationOwnerId = useCallback(
    (conv: ConversationSummary | null | undefined): string | undefined => {
      if (!conv?.id) return undefined;
      const selfIds = new Set(
        [shell?.user?.user_id, shell?.user?.imperal_id]
          .map((x) => (typeof x === 'string' ? x.trim() : ''))
          .filter(Boolean)
      );
      const acceptForeign = (candidate: unknown): string | undefined => {
        const v = typeof candidate === 'string' ? candidate.trim() : '';
        if (!v || selfIds.has(v)) return undefined;
        return v;
      };

      const rawAccess = (conv as unknown as { access?: unknown }).access;
      const hasExplicitAccess = Boolean(
        rawAccess && typeof rawAccess === 'object' && !Array.isArray(rawAccess)
      );
      const access = parseResourceAccess(conv);
      if (access) {
        const foreignFromAccess = acceptForeign(access.owner_id);
        if (isAccessSharedIn(access) && foreignFromAccess) {
          return foreignFromAccess;
        }
        // Only short-circuit as own when the server explicitly attached access.kind === 'own'
        // AND owner_id is not a foreign user (never trust synthesized fallback kind='own' from flat fields).
        if (hasExplicitAccess && access.kind === 'own' && !foreignFromAccess) {
          return undefined;
        }
        if (foreignFromAccess) {
          return foreignFromAccess;
        }
      }

      const direct = acceptForeign((conv as unknown as { owner_id?: string }).owner_id);
      if (direct) return direct;

      const pid = (conv.project_id || convProjectMap[conv.id] || '').trim();
      if (pid) {
        const proj = chatProjects.find((p) => p.id === pid);
        if (proj) {
          const projAccess = parseResourceAccess(proj);
          if (!projAccess || isAccessSharedIn(projAccess)) {
            const fromProj = acceptForeign(projAccess?.owner_id) || acceptForeign(proj.owner_id);
            if (fromProj) return fromProj;
          }
        }
      }

      const matchingShare = cloudShares.find(
        (s) =>
          s.direction === 'incoming' &&
          !['revoked', 'declined', 'expired'].includes(String(s.status || '')) &&
          ((s.resource_type === 'conversation' && s.resource_id === conv.id) ||
            (pid && s.resource_type === 'project' && s.resource_id === pid)) &&
          Boolean(s.granted_by)
      );
      const fromShare = acceptForeign(matchingShare?.granted_by);
      if (fromShare) return fromShare;

      const liveMatch = findLiveRemoteAgent(conv.id, liveAgentsRef.current);
      if (liveMatch && isSharedLiveAgent(liveMatch)) {
        const fromLive =
          acceptForeign(liveMatch.owner_id) || acceptForeign(liveMatch.access?.owner_id);
        if (fromLive) return fromLive;
      }

      return undefined;
    },
    [shell?.user?.user_id, shell?.user?.imperal_id, convProjectMap, cloudShares, chatProjects]
  );

  const selectedConvOwnerId = useMemo(
    () => resolveSharedConversationOwnerId(selectedConv),
    [selectedConv, resolveSharedConversationOwnerId]
  );

  useEffect(() => {
    setTurnCreditsUsed(null);
    setRemoteLiveStreaming(false);
    setRemoteLivePhase(null);
    setRemoteStreamingText('');
    remoteLiveActivitiesRef.current = [];
    setRemoteLiveActivities([]);
    if (selectedConv?.id) {
      const targetId = selectedConv.id;
      const isSwitching = renderedMessagesConvIdRef.current !== targetId;
      latestConvIdRef.current = targetId;
      setHistoryPagination(historyPaginationByConvRef.current.get(targetId) ?? EMPTY_HISTORY_PAGINATION);
      if (isSwitching) {
        const cached = messageCacheRef.current.get(targetId);
        const carry = carryIntoNewChatRef.current;
        const carried = !cached && carry && Date.now() - carry.at < 15_000 ? carry.messages : null;
        if (cached && cached.length > 0) {
          renderedMessagesConvIdRef.current = targetId;
          setMessages(cached);
          setLoadingMessages(false);
        } else if (carried && carried.length > 0) {
          carryIntoNewChatRef.current = null;
          renderedMessagesConvIdRef.current = targetId;
          setMessages(carried);
          setLoadingMessages(false);
        } else {
          // Clear previous chat's messages immediately (0 ms) so old thread never lingers on screen
          renderedMessagesConvIdRef.current = null;
          setMessages([]);
          setLoadingMessages(!isDraftConversationId(targetId));
        }
      }
      if (!isPreviewRuntime()) {
        void realtimeSync.activateConversation(targetId, selectedConvOwnerId ?? null).catch(() => {});
      }
      void loadMessages(targetId, { ownerId: selectedConvOwnerId }).then(() => {
        if (
          isPreviewRuntime() ||
          isDraftConversationId(targetId) ||
          backfilledHistoryIdsRef.current.has(`conv:${targetId}`)
        ) {
          return;
        }
        backfilledHistoryIdsRef.current.add(`conv:${targetId}`);
        const cleanOwner =
          typeof selectedConvOwnerId === 'string' && selectedConvOwnerId.trim()
            ? selectedConvOwnerId.trim()
            : undefined;
        const defaultOwner = cleanOwner || shell?.user?.user_id || shell?.user?.imperal_id || '';
        void backfillFullConversationHistoryToLocalDb({
          conversationId: targetId,
          defaultOwnerId: defaultOwner,
          db: localDb,
          fetchPage: ({ limit, after_seq, before_seq }) =>
            invokeCommand<ConversationMessagesPagePayload>('get_conversation_messages_page', {
              conversation_id: targetId,
              limit,
              ...(typeof after_seq === 'number' && after_seq > 0 ? { after_seq } : {}),
              ...(typeof before_seq === 'number' && before_seq > 0 ? { before_seq } : {}),
              ...(cleanOwner ? { owner_id: cleanOwner } : {}),
            }),
          filterVisible: (items) =>
            items.filter(
              (m) =>
                m.role === 'user' ||
                Boolean((m.content || '').trim()) ||
                (Array.isArray(m.attachments) && m.attachments.length > 0) ||
                isFailedKind(messageKind(m.raw ?? (m as unknown as Record<string, unknown>)))
            ),
        })
          .then((res) => {
            if (res.reachedStart) {
              reachedHistoryStartIdsRef.current.add(targetId);
            }
            if (res.messages.length === 0) return;
            const fullList = res.messages as ConversationMessage[];
            messageCacheRef.current.set(targetId, fullList);
            if (latestConvIdRef.current === targetId) {
              renderedMessagesConvIdRef.current = targetId;
              setMessages((prev) => {
                const merged = mergeMessagesDeduplicated(
                  fullList as HydratedConversationMessage[],
                  prev as HydratedConversationMessage[]
                ) as ConversationMessage[];
                return merged;
              });
              if (res.reachedStart) {
                const donePage: HistoryPaginationState = {
                  hasMore: false,
                  nextBeforeSeq: null,
                  loadingOlder: false,
                  lastSeq: res.lastSeq,
                };
                historyPaginationByConvRef.current.set(targetId, donePage);
                setHistoryPagination(donePage);
              }
            }
          })
          .catch(() => {
            backfilledHistoryIdsRef.current.delete(`conv:${targetId}`);
          });
      });
    } else {
      latestConvIdRef.current = null;
      renderedMessagesConvIdRef.current = null;
      if (!isPreviewRuntime()) {
        void realtimeSync.activateConversation(null).catch(() => {});
      }
      setMessages([]);
      setLoadingMessages(false);
      setHistoryPagination(EMPTY_HISTORY_PAGINATION);
    }
  }, [selectedConv?.id, selectedConvOwnerId, loadMessages]);

  // Default prompt field autofocus whenever any chat (or fresh draft) opens
  useEffect(() => {
    if (activeAgentId || selectedProjectId && !selectedConv) return;
    if (renamingHeaderConv || creatingProject || showDeployAgentModal || Boolean(shareModalTarget) || telegramModalOpen) return;
    const raf = window.requestAnimationFrame(() => {
      const el = composerTextareaRef.current;
      if (!el || el.disabled) return;
      const activeEl = document.activeElement;
      if (activeEl && activeEl !== document.body && activeEl !== el && (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA')) {
        return;
      }
      el.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(raf);
  }, [selectedConv?.id, activeAgentId, selectedProjectId, renamingHeaderConv, creatingProject, showDeployAgentModal, shareModalTarget, telegramModalOpen]);

  // the one start of a new chat (owner 12-14: every button one function): the sidebar button, ⌘N, the menus and an
  // empty list's button all come here - an empty draft that becomes a chat on the first message
  const startNewChat = useCallback(() => {
    setActiveAgentId(null);
    // a fresh chat is not inside the chosen project (that one has its own "New chat"), and with a project chosen
    // and no chat the centre would show the project's space instead of the new draft
    if (!lockedChatProjectId) setSelectedProjectId(null);
    setSelectedConv(null);
    setMessages([]);
    setStreamingText('');
    setLiveActivities([]);
    setLastTurnActivities([]);
    setLastTurnChips([]);
    setError(null);
    setDrawerOpen(false);
  }, [lockedChatProjectId]);
  useEffect(() => {
    if (newChatSignal > 0) startNewChat();
  }, [newChatSignal, startNewChat]);

  const homeSignal = wsLayout?.homeSignal ?? 0;
  useEffect(() => {
    if (homeSignal > 0) startNewChat();
  }, [homeSignal, startNewChat]);

  const chatsSignal = wsLayout?.chatsSignal ?? 0;
  useEffect(() => {
    if (chatsSignal <= 0) return;
    if (!selectedConv && !activeAgentId) {
      const first = conversationsRef.current[0];
      if (first) {
        setSelectedProjectId(null);
        setSelectedConv(first);
      }
    }
  }, [chatsSignal]);

  const setWsIsAtHome = wsLayout?.setIsAtHome;
  useEffect(() => {
    setWsIsAtHome?.(!selectedConv && !activeAgentId && !selectedProjectId);
  }, [setWsIsAtHome, selectedConv, activeAgentId, selectedProjectId]);

  // Load Automations & Orchestra rooms for the 5-section Sidebar Vlad v4 (Desktop 4-zone shell)
  useEffect(() => {
    if (!wsLayout || isPreviewRuntime()) return;
    let cancelled = false;
    void loadCachedRoutines()
      .then((cached) => {
        if (!cancelled && cached.length > 0) {
          setSidebarAutomations((prev) =>
            prev.length > 0
              ? prev
              : (applyPendingRoutineOverlays(
                  cached as unknown as Record<string, unknown>[]
                ) as unknown as AutomationItem[])
          );
        }
      })
      .catch(() => {});
    void loadCachedOrchestraRooms()
      .then((cached) => {
        if (!cancelled && cached.rooms.length > 0) {
          setSidebarOrchestraRooms((prev) => (prev.length > 0 ? prev : cached.rooms));
        }
      })
      .catch(() => {});
    const loadExtraSidebarFeeds = async () => {
      try {
        const raw = isTauriEnvironment()
          ? await invokeCommand<unknown>('list_automations')
          : await api.listAutomations();
        if (!cancelled) {
          const incoming = extractAutomationsList(raw);
          void saveCachedRoutines(incoming).catch(() => 0);
          setSidebarAutomations((prev) =>
            applyPendingRoutineOverlays(
              incoming as unknown as Record<string, unknown>[],
              { preserveFrom: prev as unknown as Record<string, unknown>[] }
            ) as unknown as AutomationItem[]
          );
        }
      } catch {
        // non-fatal: keep SQLite-hydrated automations when offline
      }
      try {
        const res = await fetchOrchestraRooms();
        if (!cancelled && Array.isArray(res.rooms)) {
          setSidebarOrchestraRooms(res.rooms);
        }
      } catch {
        // non-fatal: keep SQLite-hydrated orchestra rooms when offline
      }
    };
    void loadExtraSidebarFeeds();
    return () => {
      cancelled = true;
    };
  }, [wsLayout]);

  useEffect(() => {
    if (openThreadsSignal > 0) {
      setDrawerOpen(true);
    }
  }, [openThreadsSignal]);

  useEffect(() => {
    onActiveTitleChange?.(selectedConv?.title?.trim() || null);
  }, [onActiveTitleChange, selectedConv?.title]);

  // every feed opens on its last message and stays there while it grows (managed by @imperal/ui-kit ChatFeed)
  const feedScrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    return () => {
      streamAbortRef.current?.abort();
      if (pollTimerRef.current) clearTimeout(pollTimerRef.current);
      audioElRef.current?.pause();
      mobileAudioPlayer.stop();
    };
  }, []);

  // Reconcile background local-first ID promotions (draft-* -> real conv id, local proj -> cloud proj, local routine -> real routine)
  // and roll back server-rejected (403) optimistic changes cleanly without blocking the UI.
  useEffect(() => {
    const unsubPromo = subscribeIdPromotions((ev) => {
      if (ev.entity === 'conversation') {
        const { tempId, realId } = ev;
        setConversations((prev) => {
          const tempItem = prev.find((c) => c.id === tempId);
          const realItem = prev.find((c) => c.id === realId);
          if (!tempItem && realItem) return prev;
          const merged: ConversationSummary = {
            ...(realItem || {}),
            ...(tempItem || {}),
            id: realId,
            title: tempItem?.title || realItem?.title || ev.title || '',
          } as ConversationSummary;
          const rest = prev.filter((c) => c.id !== tempId && c.id !== realId);
          return [merged, ...rest];
        });
        setSelectedConv((prev) => {
          if (!prev || prev.id !== tempId) return prev;
          if (latestConvIdRef.current === tempId) {
            latestConvIdRef.current = realId;
          }
          if (renderedMessagesConvIdRef.current === tempId) {
            renderedMessagesConvIdRef.current = realId;
          }
          return { ...prev, id: realId };
        });
        setConvProjectMap((prev) => {
          if (!(tempId in prev)) return prev;
          const next = { ...prev };
          const pid = next[tempId];
          delete next[tempId];
          if (pid && !next[realId]) next[realId] = pid;
          if (!isPreviewRuntime()) saveConversationProjectMap(next);
          return next;
        });
        setPinnedMap((prev) => {
          if (!(tempId in prev)) return prev;
          const next = { ...prev };
          const pinned = next[tempId];
          delete next[tempId];
          if (!(realId in next)) next[realId] = pinned;
          if (!isPreviewRuntime()) savePinnedConversationMap(next);
          return next;
        });
        const cachedMsgs = messageCacheRef.current.get(tempId);
        if (cachedMsgs) {
          messageCacheRef.current.delete(tempId);
          if (!messageCacheRef.current.has(realId)) {
            messageCacheRef.current.set(realId, cachedMsgs);
          }
        }
        return;
      }

      if (ev.entity === 'project') {
        const { tempId, realId, entityData } = ev;
        const promotedProj =
          entityData && typeof entityData === 'object' ? (entityData as ChatProject) : null;
        setChatProjects((prev) => {
          const tempItem = prev.find((p) => p.id === tempId);
          const realItem = prev.find((p) => p.id === realId);
          const nextProj: ChatProject = {
            ...(realItem || {}),
            ...(promotedProj || {}),
            ...(tempItem
              ? {
                  name: tempItem.name || promotedProj?.name || realItem?.name || '',
                }
              : {}),
            id: realId,
            pending_cloud: undefined,
          } as ChatProject;
          return [nextProj, ...prev.filter((p) => p.id !== tempId && p.id !== realId)];
        });
        setSelectedProjectId((prev) => (prev === tempId ? realId : prev));
        setExpandedProjects((prev) => {
          if (!(tempId in prev)) return prev;
          const next = { ...prev };
          next[realId] = next[tempId];
          delete next[tempId];
          return next;
        });
        setConvProjectMap((prev) => {
          let changed = false;
          const next = { ...prev };
          for (const [cid, pid] of Object.entries(next)) {
            if (pid === tempId) {
              next[cid] = realId;
              changed = true;
            }
          }
          if (changed && !isPreviewRuntime()) saveConversationProjectMap(next);
          return changed ? next : prev;
        });
        setConversations((prev) =>
          prev.map((c) => (c.project_id === tempId ? { ...c, project_id: realId } : c))
        );
        if (wsLayout) {
          wsLayout.setPrefs((prev) => {
            let changed = false;
            const nextAuto = { ...prev.automationProjectMap };
            for (const [aid, pid] of Object.entries(nextAuto)) {
              if (pid === tempId) {
                nextAuto[aid] = realId;
                changed = true;
              }
            }
            const nextOrch = { ...prev.orchestraProjectMap };
            for (const [oid, pid] of Object.entries(nextOrch)) {
              if (pid === tempId) {
                nextOrch[oid] = realId;
                changed = true;
              }
            }
            return changed
              ? { ...prev, automationProjectMap: nextAuto, orchestraProjectMap: nextOrch }
              : prev;
          });
        }
        return;
      }

      if (ev.entity === 'routine') {
        const { tempId, realId } = ev;
        setSidebarAutomations((prev) => {
          const tempItem = prev.find(
            (a) => String((a as unknown as Record<string, unknown>).id || '') === tempId
          );
          if (!tempItem) return prev;
          const updated = { ...tempItem, id: realId } as AutomationItem;
          return prev
            .filter((a) => String((a as unknown as Record<string, unknown>).id || '') !== realId)
            .map((a) =>
              String((a as unknown as Record<string, unknown>).id || '') === tempId ? updated : a
            );
        });
        setHighlightedRoutineId((prev) => (prev === tempId ? realId : prev));
        if (wsLayout) {
          wsLayout.setPrefs((prev) => {
            const pid = prev.automationProjectMap[tempId];
            if (!pid) return prev;
            const nextMap = { ...prev.automationProjectMap };
            delete nextMap[tempId];
            nextMap[realId] = pid;
            return { ...prev, automationProjectMap: nextMap };
          });
        }
      }
    });

    const unsubRej = subscribeMutationRejections((ev) => {
      const p = ev.entry.payload;
      if (p.kind === 'conv_assign_project' && ev.forbidden) {
        const prevProjectId = p.prevProjectId ?? null;
        setConvProjectMap((prev) => {
          const next = { ...prev };
          if (prevProjectId) next[p.convId] = prevProjectId;
          else delete next[p.convId];
          if (!isPreviewRuntime()) saveConversationProjectMap(next);
          return next;
        });
        setConversations((prev) =>
          prev.map((c) => (c.id === p.convId ? { ...c, project_id: prevProjectId } : c))
        );
        void localDb.patchConversation(p.convId, { project_id: prevProjectId }).catch(() => {});
      } else if (p.kind === 'project_rename' && ev.forbidden && p.prevName) {
        const rollbackName = p.prevName;
        setChatProjects((prev) =>
          prev.map((proj) => (proj.id === p.projectId ? { ...proj, name: rollbackName } : proj))
        );
      }
      if (ev.error) {
        setError(ev.error);
      }
    });

    return () => {
      unsubPromo();
      unsubRej();
    };
  }, [wsLayout]);

  const handleCreateNewChat = useCallback(
    async (
      initialTitle?: string,
      overrideProjectId?: string | null,
      opts?: { initialMessages?: ConversationMessage[] }
    ): Promise<ConversationSummary | null> => {
      const targetProjectId = overrideProjectId !== undefined ? overrideProjectId : selectedProjectId;
      const brandTitle = isMobileSurface ? 'Webbee Mobile' : 'Webbee Desktop';
      const title = (initialTitle || '').trim() || `${brandTitle} · ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
      const currentUserId = shell?.user?.user_id || shell?.user?.imperal_id || undefined;
      const currentUserLabel =
        (shell?.user?.nickname || shell?.user?.email || '').trim() || undefined;
      const withOptimisticAuthor = (c: ConversationSummary): ConversationSummary => {
        const rec = c as ConversationSummary & {
          created_by?: string;
          author_id?: string;
          author_label?: string;
        };
        return {
          ...c,
          ...(rec.created_by ? {} : currentUserId ? { created_by: currentUserId } : {}),
          ...(rec.author_id ? {} : currentUserId ? { author_id: currentUserId } : {}),
          ...(rec.author_label ? {} : currentUserLabel ? { author_label: currentUserLabel } : {}),
        } as ConversationSummary;
      };

      const nowIso = new Date().toISOString();
      const draftId = isPreviewRuntime()
        ? `preview_chat_${Date.now().toString(36)}`
        : `draft-${
            typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
              ? crypto.randomUUID()
              : `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`
          }`;

      const created: ConversationSummary = withOptimisticAuthor({
        id: draftId,
        title,
        room_id: '',
        room_name: '',
        surface: clientSurface,
        updated_at: nowIso,
        message_count: 0,
        project_id: targetProjectId ?? null,
      });

      // Local-first: appear immediately in sidebar & active view (0 ms), persist locally, sync in background
      if (targetProjectId) {
        setConvProjectMap((prev) => {
          const next = { ...prev, [created.id]: targetProjectId };
          if (!isPreviewRuntime()) saveConversationProjectMap(next);
          return next;
        });
      }
      const seedMessages = opts?.initialMessages ?? [];
      latestConvIdRef.current = created.id;
      renderedMessagesConvIdRef.current = created.id;
      if (!isPreviewRuntime() && seedMessages.length > 0) {
        const ownerId = currentUserId || '';
        await localDb
          .upsertMessages(
            seedMessages.map((m) =>
              uiMessageToLocal(m as HydratedConversationMessage, created.id, ownerId)
            )
          )
          .catch(() => {});
      }
      setConversations((prev) => [created, ...prev.filter((c) => c.id !== created.id)]);
      setSelectedConv(created);
      setMessages(seedMessages);
      setError(null);

      if (!isPreviewRuntime()) {
        const ownerId = currentUserId || '';
        void localDb
          .upsertConversations([uiConversationToLocal(created, ownerId)])
          .catch(() => {});

        if (getLocalMutationOwner()) {
          enqueueLocalMutation({
            kind: 'conv_create',
            tempId: created.id,
            title,
            projectId: targetProjectId ?? null,
            surface: clientSurface,
          });
        } else {
          // Fallback outside authenticated owner session (e.g. isolated tests)
          const createPromise = isTauriEnvironment()
            ? invokeCommand<unknown>('create_conversation', {
                title,
                project_id: targetProjectId ?? undefined,
              })
            : api.createConversation(title, undefined, targetProjectId);
          void Promise.resolve(createPromise)
            .then(async (rawResp) => {
              const extracted = extractCreatedConversation(rawResp);
              const realId = extracted.id;
              if (!realId) return;
              const resolvedTitle = extracted.title || title;
              await realtimeSync
                .promoteDraftToReal(created.id, realId, resolvedTitle)
                .catch(() => null);
              recordExternalPromotion('conversation', created.id, realId, resolvedTitle);
              const finalized = withOptimisticAuthor({
                ...created,
                ...(extracted.entity && typeof extracted.entity === 'object'
                  ? (extracted.entity as Partial<ConversationSummary>)
                  : {}),
                id: realId,
                title: resolvedTitle,
                surface: extracted.surface || created.surface,
                project_id: targetProjectId ?? extracted.projectId ?? null,
              });
              setConversations((prev) => [
                finalized,
                ...prev.filter((c) => c.id !== created.id && c.id !== realId),
              ]);
              setSelectedConv((prev) => (prev?.id === created.id ? finalized : prev));
            })
            .catch(() => {});
        }
      }

      return created;
    },
    [clientSurface, isMobileSurface, selectedProjectId, shell?.user?.email, shell?.user?.imperal_id, shell?.user?.nickname, shell?.user?.user_id]
  );

  const isConvPinned = useCallback(
    (conv: ConversationSummary): boolean => {
      if (conv.id in pinnedMap) return Boolean(pinnedMap[conv.id]);
      return Boolean(conv.pinned);
    },
    [pinnedMap]
  );

  const getConvProjectId = useCallback(
    (conv: ConversationSummary): string | null => {
      // In cloud mode the gateway's conv.project_id is authoritative so chats created/moved on another
      // machine or inside a shared project never get masked by a stale localStorage entry.
      if (projectsSyncMode === 'cloud') {
        if (conv.project_id) return conv.project_id;
        return convProjectMap[conv.id] || null;
      }
      if (conv.id in convProjectMap) return convProjectMap[conv.id] || null;
      return conv.project_id || null;
    },
    [convProjectMap, projectsSyncMode]
  );

  const syncProjectsFromCloud = useCallback(async () => {
    if (isPreviewRuntime()) {
      setProjectsSyncMode('cloud');
      return;
    }
    const res = await syncCloudChatProjects();
    setProjectsSyncMode(res.mode);
    setProjectsSyncError(res.error ?? null);
    if (res.mode === 'cloud' && res.error) setError(`${t('projects.cloud_not_saved')}: ${res.error}`);
    if (res.mode === 'cloud') {
      setChatProjects(res.projects);
      setConvProjectMap(() => {
        const merged: Record<string, string> = { ...res.convProjectMap };
        for (const c of conversationsRef.current) {
          if (c.project_id) {
            merged[c.id] = c.project_id;
          } else {
            delete merged[c.id];
          }
        }
        saveConversationProjectMap(merged);
        return merged;
      });
      if (res.migratedCount > 0) {
        void loadConversations();
      }
    }
  }, [loadConversations]);

  const isAdminAccount = isAdminUser(shell?.user);

  const syncSharesFromCloud = useCallback(async () => {
    if (isPreviewRuntime()) {
      setSharesSyncMode('cloud');
      return;
    }
    const transport = getDefaultCentralShareTransport();
    const [shareRes, agenciesRes, rolesRes] = await Promise.all([
      syncCloudShares(transport),
      isAdminAccount ? transport.listAgencies().catch(() => [] as CloudAgency[]) : Promise.resolve([] as CloudAgency[]),
      isAdminAccount ? transport.listRoles().catch(() => [] as CloudRole[]) : Promise.resolve([] as CloudRole[]),
    ]);
    setSharesSyncMode(shareRes.mode);
    setCloudShares(shareRes.shares);
    setShareAgencies(agenciesRes);
    setShareRoles(rolesRes);
  }, [isAdminAccount]);

  const [surfaceMenuOpen, setSurfaceMenuOpen] = useState(false);
  const surfaceMenuRef = useRef<HTMLDivElement>(null);
  useExclusivePopover('chats-source-filter', surfaceMenuOpen, () => setSurfaceMenuOpen(false), surfaceMenuRef);
  const [projectsOpen, toggleProjects] = useSectionOpen('chats.projects');
  const [agentsOpen, toggleAgents] = useSectionOpen('chats.agents');

  // Canonical machine identity SSoT for local-vs-cloud agent split (used by ShareModal picker & left sidebar)
  const localAgentIdsForCtx = useMemo(() => {
    const ids: string[] = [];
    for (const s of enableLocalCoding ? agentSessions : []) {
      if (s.id) ids.push(s.id);
      if (s.remoteSessionId) ids.push(s.remoteSessionId);
      if (s.activeRunId) ids.push(s.activeRunId);
      const cid = agentCloudId(s);
      if (cid) ids.push(cid);
    }
    return ids;
  }, [enableLocalCoding, agentSessions]);
  const localMachineCtx = useLocalMachineContext(localAgentIdsForCtx);

  const availableShareAgents = useMemo<ShareAgentOption[]>(() => {
    const out: ShareAgentOption[] = [];
    const seen = new Set<string>();
    for (const sess of agentSessions) {
      // Only include agents registered in the cloud; local-only sess.id would trigger 403 not_your_agent on POST /v1/shares.
      const id = agentCloudId(sess);
      if (!id || seen.has(id)) continue;
      seen.add(id);
      out.push({
        id,
        label: sess.title || sess.project?.name || id,
        detail: sess.project?.name || sess.kind,
        where: sess.project ? 'local' : 'cloud',
        project: sess.project?.name || undefined,
      });
    }
    for (const g of live?.agents ?? []) {
      if (!g.id || seen.has(g.id)) continue;
      if (isPersonalWebbeeChat(g)) continue;
      const loc = classifyAgentLocation(g, localMachineCtx);
      // Incoming shared agents belong to another owner and cannot be re-shared as your own agent.
      if (loc.isShared) continue;
      seen.add(g.id);
      out.push({
        id: g.id,
        label: g.name || g.title || agentDisplayName(g) || g.id,
        detail: g.projectInfo?.name || g.project || loc.machineLabel || loc.category,
        where: loc.isLocal ? 'local' : 'cloud',
        task: (g.current_activity || g.step || g.task || g.summary || '').trim() || undefined,
        project: g.projectInfo?.name || g.project || undefined,
      });
    }
    return out;
  }, [agentSessions, live?.agents, localMachineCtx]);

  const handleCloudShareCreated = useCallback(
    (created: CloudShareRecord, mode: CloudSharesSyncMode) => {
      setSharesSyncMode(mode);
      setCloudShares((prev) => {
        const next = [created, ...prev.filter((s) => s.id !== created.id)];
        if (!isPreviewRuntime()) saveLocalShares(next);
        return next;
      });
    },
    []
  );

  // an agent put in a project before the cloud knew it (joinProject) gets its grant the moment it has its cloud id -
  // at its first turn - through the one share door, the same as "Add an agent" (owner 12-18)
  const joiningRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    for (const sess of agentSessions) {
      const join = sess.joinProject;
      const cloudId = agentCloudId(sess);
      if (!join || !cloudId || joiningRef.current.has(sess.id)) continue;
      joiningRef.current.add(sess.id);
      const joinProj = chatProjectsRef.current.find((p) => p.id === join.id);
      const joinOwnerId = joinProj?.owner_id && joinProj.role && joinProj.role !== 'owner' ? joinProj.owner_id : undefined;
      void createCloudShare({
        resource_type: 'project',
        resource_id: join.id,
        resource_label: join.name,
        grantee_kind: 'agent',
        grantee_id: cloudId,
        grantee_label: sess.title,
        right: join.right,
        ...(joinOwnerId ? { owner_id: joinOwnerId } : {}),
      }).then((res) => {
        joiningRef.current.delete(sess.id);
        if (res.mode === 'error') setError(res.error || tx('addAgentToProjectDialog.the_cloud_did_not_take'));
        else handleCloudShareCreated(res.share, res.mode);
        // written or refused, it is not tried again on every change (a refusal is said once, in words)
        setAgentSessions((prev) => prev.map((s) => (s.id === sess.id ? { ...s, joinProject: null } : s)));
      });
    }
  }, [agentSessions, handleCloudShareCreated]);

  /** "Add an agent" / a drag for an agent of this computer the cloud does not know yet: it goes in the project now,
   *  its grant at its first turn. False for any other agent (the window writes that grant itself). */
  const joinProjectLater = useCallback(
    (project: { id: string; name: string }, agentId: string, right: ShareRight): boolean => {
      const sess = agentSessionsRef.current.find((s) => s.id === agentId && !agentCloudId(s));
      if (!sess) return false;
      setAgentSessions((prev) =>
        prev.map((s) => (s.id === sess.id ? { ...s, joinProject: { id: project.id, name: project.name, right } } : s))
      );
      setExpandedProjects((prev) => ({ ...prev, [project.id]: true }));
      return true;
    },
    []
  );

  const handleCloudShareUpdated = useCallback(
    (updated: CloudShareRecord, mode: CloudSharesSyncMode) => {
      setSharesSyncMode(mode);
      setCloudShares((prev) => {
        const next = prev.map((s) => (s.id === updated.id ? updated : s));
        if (!isPreviewRuntime()) saveLocalShares(next);
        return next;
      });
    },
    []
  );

  const handleCloudShareDeleted = useCallback(
    (shareId: string, mode: CloudSharesSyncMode) => {
      setSharesSyncMode(mode);
      setCloudShares((prev) => {
        const next = prev.filter((s) => s.id !== shareId);
        if (!isPreviewRuntime()) saveLocalShares(next);
        return next;
      });
    },
    []
  );

  useEffect(() => {
    if (isPreviewRuntime()) return;
    void syncProjectsFromCloud();
    void syncSharesFromCloud();
    const onFocus = () => {
      const now = Date.now();
      if (now - lastFocusSyncAtRef.current < 4000) return;
      lastFocusSyncAtRef.current = now;
      void syncProjectsFromCloud();
      void syncSharesFromCloud();
      void loadConversations();
    };
    const onSharesChanged = () => {
      void syncProjectsFromCloud();
      void syncSharesFromCloud();
      void loadConversations();
    };
    window.addEventListener('focus', onFocus);
    window.addEventListener('webbee:shares-changed', onSharesChanged);
    return () => {
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('webbee:shares-changed', onSharesChanged);
    };
  }, [syncProjectsFromCloud, syncSharesFromCloud, loadConversations]);

  // create / rename / remove go through the one project module (projectActions), the same as Coworking
  const handleCreateChatProject = async (name: string, folder: WorkspaceProject | null) => {
    const trimmed = name.trim();
    if (!trimmed) return;
    setCreatingProject(false);
    const result = await createProject(trimmed, setChatProjects);
    // the project's folder on this computer: everything made in the project works there (owner 12-18)
    if (result.project && folder) {
      setProjectFolder(result.project.id, folder);
      onSelectProject?.(folder);
    }
    setProjectsSyncMode(result.mode);
    if (result.mode === 'error') {
      // kept on this device and pushed up on the next sync; the person sees why the cloud did not take it now
      setError(`${t('projects.cloud_not_saved')}: ${result.error ?? ''}`.trim());
    }
    if (!result.project) return;
    const projectId = result.project.id;
    setExpandedProjects((prev) => ({ ...prev, [projectId]: true }));
    setSelectedProjectId(projectId);
    setSelectedRoomId('all');
  };

  const handleRenameChatProject = async (projectId: string, newName?: string) => {
    const trimmed = (newName ?? editingProjectName).trim();
    setEditingProjectId(null);
    if (!trimmed) return;
    const res = await renameProject(projectId, trimmed, setChatProjects);
    setProjectsSyncMode(res.mode);
  };

  const handleDeleteChatProject = async (projectId: string) => {
    setDeletingProjectId(null);
    // this screen's own view of the chats that were in it
    setConvProjectMap((prev) => {
      const next: Record<string, string> = {};
      for (const [cid, pid] of Object.entries(prev)) {
        if (pid !== projectId) next[cid] = pid;
      }
      if (!isPreviewRuntime()) saveConversationProjectMap(next);
      return next;
    });
    setConversations((prev) =>
      prev.map((c) => (c.project_id === projectId ? { ...c, project_id: null } : c))
    );
    setExpandedProjects((prev) => {
      if (!(projectId in prev)) return prev;
      const next = { ...prev };
      delete next[projectId];
      return next;
    });
    if (selectedProjectId === projectId) {
      setSelectedProjectId(null);
    }
    if (!isPreviewRuntime()) {
      void unassignProjectInLocalDb(projectId).catch(() => {});
    }
    const res = await removeProject(projectId, setChatProjects);
    setProjectsSyncMode(res.mode);
  };

  const handleTogglePinConversation = async (conv: ConversationSummary) => {
    const nextPinned = !isConvPinned(conv);
    setPinnedMap((prev) => {
      const next = { ...prev, [conv.id]: nextPinned };
      if (!isPreviewRuntime()) savePinnedConversationMap(next);
      return next;
    });
    setConversations((prev) =>
      prev.map((c) => (c.id === conv.id ? { ...c, pinned: nextPinned } : c))
    );
    if (selectedConv?.id === conv.id) {
      setSelectedConv((prev) => (prev ? { ...prev, pinned: nextPinned } : null));
    }
    if (isPreviewRuntime()) return;
    void localDb.patchConversation(conv.id, { pinned: nextPinned }).catch(() => {});
    if (getLocalMutationOwner()) {
      enqueueLocalMutation({
        kind: 'conv_pin',
        convId: conv.id,
        pinned: nextPinned,
      });
      return;
    }
    try {
      if (isTauriEnvironment()) {
        await invokeCommand('update_conversation', {
          conversation_id: conv.id,
          pinned: nextPinned,
        });
      } else {
        await api.updateConversation(conv.id, { pinned: nextPinned });
      }
    } catch {
      // Keep local pin state durable even if gateway PATCH is temporarily unreachable
    }
  };

  const handleAssignConversationProject = async (convId: string, projectId: string | null) => {
    const prevProjectId =
      conversations.find((c) => c.id === convId)?.project_id ?? convProjectMap[convId] ?? null;
    setConvProjectMap((prev) => {
      const next = { ...prev };
      if (projectId) next[convId] = projectId;
      else delete next[convId];
      if (!isPreviewRuntime()) saveConversationProjectMap(next);
      return next;
    });
    setConversations((prev) =>
      prev.map((c) => (c.id === convId ? { ...c, project_id: projectId } : c))
    );
    if (selectedConv?.id === convId) {
      setSelectedConv((prev) => (prev ? { ...prev, project_id: projectId } : null));
    }
    if (isPreviewRuntime()) return;
    // Local-First SQLite patch so unassign/re-assign NEVER resurrects the old project_id
    void localDb.patchConversation(convId, { project_id: projectId }).catch(() => {});
    if (getLocalMutationOwner()) {
      enqueueLocalMutation({
        kind: 'conv_assign_project',
        convId,
        projectId,
        prevProjectId,
      });
      return;
    }
    try {
      if (isTauriEnvironment()) {
        await invokeCommand('update_conversation', {
          conversation_id: convId,
          project_id: projectId,
          clear_project: projectId === null,
        });
      } else {
        await api.updateConversation(convId, { project_id: projectId ?? '' });
      }
    } catch (err) {
      if (isHttpForbiddenError(err)) {
        // Scope/permission denied on server: roll back optimistic local state cleanly
        setConvProjectMap((prev) => {
          const next = { ...prev };
          if (prevProjectId) next[convId] = prevProjectId;
          else delete next[convId];
          saveConversationProjectMap(next);
          return next;
        });
        setConversations((prev) =>
          prev.map((c) => (c.id === convId ? { ...c, project_id: prevProjectId } : c))
        );
        void localDb.patchConversation(convId, { project_id: prevProjectId }).catch(() => {});
      }
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleRenameConversation = async (convId: string, nextTitleOverride?: string) => {
    const nextTitle = (nextTitleOverride ?? '').trim();
    if (!nextTitle) {
      return;
    }
    // Local-first: update UI & local SQLite immediately (0 ms), sync to gateway asynchronously
    setConversations((prev) =>
      prev.map((c) => (c.id === convId ? { ...c, title: nextTitle } : c))
    );
    if (selectedConv?.id === convId) {
      setSelectedConv((prev) => (prev ? { ...prev, title: nextTitle } : null));
    }
    if (isPreviewRuntime()) return;
    void localDb.patchConversation(convId, { title: nextTitle }).catch(() => {});
    if (getLocalMutationOwner()) {
      enqueueLocalMutation({
        kind: 'conv_rename',
        convId,
        title: nextTitle,
      });
      return;
    }
    try {
      if (isTauriEnvironment()) {
        await invokeCommand('rename_conversation', {
          conversation_id: convId,
          title: nextTitle,
        });
      } else {
        await api.renameConversation(convId, nextTitle);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDeleteConversation = async (convId: string) => {
    // Local-first: remove immediately from UI, caches & SQLite (0 ms), sync DELETE in background
    setConversations((prev) => prev.filter((c) => c.id !== convId));
    setPinnedMap((prev) => {
      if (!(convId in prev)) return prev;
      const next = { ...prev };
      delete next[convId];
      if (!isPreviewRuntime()) savePinnedConversationMap(next);
      return next;
    });
    setConvProjectMap((prev) => {
      if (!(convId in prev)) return prev;
      const next = { ...prev };
      delete next[convId];
      if (!isPreviewRuntime()) saveConversationProjectMap(next);
      return next;
    });
    if (selectedConv?.id === convId) {
      setSelectedConv(null);
      setMessages([]);
    }
    if (isPreviewRuntime()) return;
    messageCacheRef.current.delete(convId);
    void localDb.deleteConversation(convId).catch(() => {});
    if (getLocalMutationOwner()) {
      enqueueLocalMutation({
        kind: 'conv_delete',
        convId,
      });
      return;
    }
    try {
      if (isTauriEnvironment()) {
        await invokeCommand('delete_conversation', { conversation_id: convId });
      } else {
        await api.deleteConversation(convId);
      }
    } catch (err) {
      if (!isHttpNotFoundError(err)) {
        setError(err instanceof Error ? err.message : String(err));
      }
    }
  };

  // every read-aloud has its number; a stop or a new one makes the old number stale, so a voice still being fetched or
  // decoded never starts after the person stopped it (owner 12-18: "once play is pressed, even stop does not save it")
  const speakRunRef = useRef(0);
  // what plays now, read fresh even by a handler kept from an earlier render (the automatic read-aloud's)
  const speakingIdRef = useRef<string | null>(null);
  speakingIdRef.current = speakingMsgId;
  const handleSpeakMessage = useCallback(
    async (msgId: string, text: string) => {
      const run = ++speakRunRef.current;
      const current = () => run === speakRunRef.current;
      // Unlock iOS WKWebView AudioContext synchronously on user gesture before awaiting TTS
      mobileAudioPlayer.unlock();
      mobileAudioPlayer.stop();
      audioElRef.current?.pause();
      if (speakingIdRef.current === msgId) {
        setSpeakingMsgId(null);
        return;
      }
      const speakable = sanitizeSpeakText(text);
      if (!speakable) {
        setSpeakingMsgId(null);
        return;
      }
      try {
        setSpeakingMsgId(msgId);
        let b64 = '';
        let mime = 'audio/mpeg';
        if (isTauriEnvironment()) {
          const res = await invokeCommand<{ audio_base64?: string; content_type?: string }>(
            'voice_speak',
            {
              message_id: msgId.startsWith('local_') ? undefined : msgId,
              text: speakable,
              voice: voicePref.voice,
            }
          );
          b64 = res?.audio_base64 || '';
          mime = res?.content_type || mime;
        } else {
          const res = await api.speakText({
            message_id: msgId.startsWith('local_') ? undefined : msgId,
            text: speakable,
            voice: voicePref.voice,
          });
          b64 = (await blobToBase64(res.audio_blob)) || '';
          mime = res.content_type || mime;
        }
        // stopped (or another started) while the voice was being made: it is not played
        if (!current()) return;
        if (!b64) {
          setSpeakingMsgId(null);
          return;
        }
        await mobileAudioPlayer.playBase64(b64, mime);
        if (current()) setSpeakingMsgId(null);
      } catch (err) {
        if (!current()) return;
        setSpeakingMsgId(null);
        setError(err instanceof Error ? err.message : String(err));
      }
    },
    [speakingMsgId, voicePref.voice]
  );

  const handleSetVoiceReplyMode = useCallback(
    async (nextMode: UnifiedTtsReplyMode) => {
      const nextPref: VoiceReplyPref = { ...voicePref, reply_mode: nextMode };
      setVoicePref(nextPref);
      setKvStringSync('webbee_voice_reply_mode_pref', nextMode, ['webbee_voice_reply_mode_pref']);
      if (typeof window !== 'undefined') {
        try {
          window.dispatchEvent(
            new CustomEvent('webbee-voice-reply-pref-changed', { detail: nextPref })
          );
        } catch {
          // ignore event errors
        }
      }
      try {
        // the account holds the mode for every device (off | always | when_spoken), the old door too
        await saveAccountVoice({ reply_mode: nextMode as VoiceReplyMode, voice: voicePref.voice });
      } catch {
        // Keep local toggle responsive even if offline
      }
    },
    [voicePref]
  );

  const handleSendText = useCallback(
    async (
      rawText: string,
      attachments?: Array<{ name: string; size?: number; type?: string }>,
      usedVoiceInput = false,
      resend?: { key: string }
    ) => {
      const text = rawText.trim();
      // one key per message (`client_msg_id`), kept across every retry and the outbox (network spec 10c + Realtime Chat Sync v1)
      const sendKey = resend?.key ?? makeClientMsgId();
      let sendConvId: string | null = selectedConv?.id ?? null;
      const readyEntries = uploadedAttachments.filter(
        (a) => a.status === 'ready' && Boolean(a.file_id)
      );
      const readyAttachments: ChatAttachmentRef[] = readyEntries.map((a) => ({
        file_id: a.file_id,
        name: a.name,
        mime_type: a.mime_type,
        size: a.size,
      }));
      const hasPendingUploads =
        uploadingFiles ||
        uploadedAttachments.some((a) => a.status === 'uploading' || a.status === 'queued');
      if (hasPendingUploads) {
        setError(t('chat.attach_waiting'));
        return;
      }
      if (!text && readyAttachments.length === 0 && (!attachments || attachments.length === 0)) return;
      if (sending) return;

      // Desktop Universal Agent: both new dialogs AND own existing cloud chats (from web-panel/mobile/Telegram)
      // seamlessly run natively through the local Desktop agent engine when online, while shared-in cross-account
      // threads and observed remote/MCP/terminal agents stay on their dedicated routes.
      const selectedObservedForSend = selectedConv
        ? resolveObservedRemoteAgent(
            selectedConv,
            live?.agents ?? [],
            localMachineCtx,
            enableLocalCoding ? agentSessionsRef.current : [],
            live?.pendingConfirmations ?? [],
            cloudShares
          )
        : null;
      const selectedAccessForSend = selectedConv ? parseResourceAccess(selectedConv) : null;
      const selectedIsSharedInForSend = Boolean(
        selectedConv &&
          (selectedConvOwnerId ||
            (selectedAccessForSend && isAccessSharedIn(selectedAccessForSend)) ||
            selectedConv.share_summary?.direction === 'incoming')
      );
      if (
        shouldAutoUpgradeChatToNativeDesktop({
          enableLocalCoding,
          isOnline: getConnectivity() === 'online',
          isResend: Boolean(resend),
          observedRemoteAgent: selectedObservedForSend,
          isSharedIn: selectedIsSharedInForSend,
        })
      ) {
        const targetPid =
          (selectedConv ? getConvProjectId(selectedConv) : null) ||
          selectedProjectId ||
          lockedChatProjectId ||
          null;
        const boundFolder = targetPid ? getProjectFolder(targetPid) : null;
        const fallbackAttach =
          readyAttachments.length > 0
            ? readyAttachments.map((a) => a.name).join(', ')
            : attachments?.map((a) => a.name).join(', ') ?? '';
        const outbound = (
          text || (readyAttachments.length > 0 ? `[Attached: ${fallbackAttach}]` : '')
        ).trim();
        const fileRefs: AgentFileRef[] = readyAttachments.map((a) => ({
          file_id: a.file_id,
          name: a.name,
        }));
        const existingLocalForConv = selectedConv?.id
          ? findLocalAgentByConversationId(agentSessionsRef.current, selectedConv.id)
          : null;
        if (existingLocalForConv) {
          setActiveAgentId(existingLocalForConv.id);
          setUploadedAttachments([]);
          if (activeChatDraftKey) clearChatDraft(activeChatDraftKey);
          setAttachOpen(false);
          setError(null);
          await handleAgentSendTask(
            existingLocalForConv.id,
            outbound,
            fileRefs.length > 0 ? fileRefs : undefined
          );
          return;
        }
        const autoTitle =
          selectedConv?.title?.trim() ||
          text.slice(0, 48) ||
          fallbackAttach.slice(0, 48) ||
          boundFolder?.name ||
          undefined;
        const freshSession = createLocalAgentSession(
          agentSessionsRef.current.length + 1,
          effectiveSettings,
          boundFolder,
          autoTitle,
          {
            conversationId: selectedConv?.id ?? null,
            timeline: selectedConv ? cloudMessagesToTimeline(messages) : [],
            workspaceScope: boundFolder ? 'folder' : 'computer',
          }
        );
        if (targetPid) {
          const projMeta = chatProjectsRef.current.find((p) => p.id === targetPid);
          if (projMeta) {
            freshSession.joinProject = { id: projMeta.id, name: projMeta.name, right: 'work' };
          }
        }
        agentSessionsRef.current = [freshSession, ...agentSessionsRef.current];
        setAgentSessions((prev) => [freshSession, ...prev]);
        setActiveAgentId(freshSession.id);
        setUploadedAttachments([]);
        if (activeChatDraftKey) clearChatDraft(activeChatDraftKey);
        setAttachOpen(false);
        setError(null);
        if (selectedConv?.id) {
          registerLocalAgentInCloud(freshSession, targetPid);
        }
        await handleAgentSendTask(
          freshSession.id,
          outbound,
          fileRefs.length > 0 ? fileRefs : undefined
        );
        return;
      }

      setError(null);
      setSending(true);
      setTypingPhase('context');
      setStreamingText('');
      const initialStep: ActivityGroupEntry = {
        id: `init_${Date.now()}`,
        kind: 'status',
        phase: 'context',
        text: formatChatPhaseLabel('context'),
        timestamp: Date.now(),
      };
      setLiveActivities([initialStep]);
      setLastTurnChips([]);
      setTurnCreditsUsed(null);

      const fallbackAttachNames = readyAttachments.length > 0
        ? readyAttachments.map((a) => a.name).join(', ')
        : attachments?.map((a) => a.name).join(', ') ?? '';
      const outboundText = (text || (readyAttachments.length > 0 ? `[Attached: ${fallbackAttachNames}]` : '')).trim();

      const displayAttachments = readyAttachments.length > 0
        ? `\n\n📎 ${readyAttachments.map((a) => a.name).join(', ')}`
        : '';
      const optimisticUserMsg: HydratedConversationMessage = {
        id: `local_u_${Date.now()}`,
        client_msg_id: sendKey,
        optimistic_state: 'sending',
        role: 'user',
        content: `${text}${displayAttachments}`.trim() || fallbackAttachNames,
        created_at: new Date().toISOString(),
        surface: clientSurface,
      };
      setMessages((prev) => [...prev, optimisticUserMsg]);

      let unlisten: (() => void) | null = null;

      try {
        let conv = selectedConv;
        const currentOwner = shell?.user?.user_id || shell?.user?.imperal_id || '';
        const newTitle = text.slice(0, 48) || fallbackAttachNames.slice(0, 48) || (isMobileSurface ? 'Webbee Mobile Chat' : 'Webbee Desktop Chat');
        if (!conv) {
          if (getConnectivity() !== 'online') {
            const draft = await realtimeSync.createInstantDraft({
              title: newTitle,
              project_id: selectedProjectId,
              surface: clientSurface,
            });
            conv = draft as unknown as ConversationSummary;
            sendConvId = draft.id;
            setSelectedConv(conv);
            await realtimeSync.recordOptimisticSend({
              clientMsgId: sendKey,
              conversationId: draft.id,
              ownerId: currentOwner,
              text: outboundText,
              surface: clientSurface,
              optimisticState: 'queued',
            });
            throw new Error('Failed to fetch: offline');
          }
          carryIntoNewChatRef.current = { at: Date.now(), messages: [optimisticUserMsg] };
          conv = await handleCreateNewChat(newTitle, undefined, {
            initialMessages: [optimisticUserMsg],
          });
        }
        if (conv && isDraftConversationId(conv.id)) {
          const draftId = conv.id;
          if (getConnectivity() !== 'online') {
            sendConvId = draftId;
            await realtimeSync.recordOptimisticSend({
              clientMsgId: sendKey,
              conversationId: draftId,
              ownerId: currentOwner,
              text: outboundText,
              surface: clientSurface,
              optimisticState: 'queued',
            });
            throw new Error('Failed to fetch: offline');
          }
          // Persist optimistic user message under draftId before promotion so localDb.promoteDraftConversation
          // atomically carries it into the canonical conversation ID without ever vanishing.
          await realtimeSync
            .recordOptimisticSend({
              clientMsgId: sendKey,
              conversationId: draftId,
              ownerId: currentOwner,
              text: outboundText,
              surface: clientSurface,
              attachments: readyAttachments,
              optimisticState: 'sending',
            })
            .catch(() => {});
          carryIntoNewChatRef.current = { at: Date.now(), messages: [optimisticUserMsg] };
          const promotedId = await promoteDraftConversationOnce(draftId, {
            title: conv.title || newTitle,
            projectId: conv.project_id ?? selectedProjectId ?? null,
            waitTimeoutMs: 20_000,
          });
          if (!promotedId) {
            throw new Error('Could not promote draft conversation');
          }
          conv = { ...conv, id: promotedId };
          moveChatDraft(draftId, promotedId);
          latestConvIdRef.current = promotedId;
          if (renderedMessagesConvIdRef.current === draftId) {
            renderedMessagesConvIdRef.current = promotedId;
          }
          setSelectedConv((prev) => (prev?.id === draftId ? { ...prev, id: promotedId } : prev));
        }
        if (!conv?.id) {
          throw new Error('Could not resolve active conversation');
        }
        sendConvId = conv.id;
        const convOwnerId = resolveSharedConversationOwnerId(conv);
        void realtimeSync
          .recordOptimisticSend({
            clientMsgId: sendKey,
            conversationId: conv.id,
            ownerId: convOwnerId || currentOwner,
            text: outboundText,
            surface: clientSurface,
            attachments: readyAttachments,
            optimisticState: 'sending',
          })
          .catch(() => {});

        const sendAttachments = readyAttachments.length > 0 ? readyAttachments.slice(0, 20) : undefined;
        const sendRes = isTauriEnvironment()
          ? await invokeCommand<ChatSendResponse & { user_message_id?: string; user_seq?: number }>('chat_send_message', {
              text: outboundText,
              conversation_id: conv.id,
              attachments: convOwnerId ? undefined : sendAttachments,
              ...(convOwnerId ? { owner_id: convOwnerId } : {}),
              client_msg_id: sendKey,
              // one key per message for every retry (network spec 10c): the gateway runs it once
              idempotency_key: sendKey,
            })
          : await api.sendChatMessage({
              text: outboundText,
              conversation_id: conv.id,
              attachments: convOwnerId ? undefined : sendAttachments,
              ...(convOwnerId ? { owner_id: convOwnerId } : {}),
              client_msg_id: sendKey,
            });

        if (!sendRes.ok || !sendRes.assistant_message_id) {
          throw new Error((sendRes as { error?: string }).error || 'Failed to send message');
        }

        const sendMeta = sendRes as ChatSendResponse & { user_message_id?: string; user_seq?: number };
        void realtimeSync
          .reconcileSendResponse({
            clientMsgId: sendKey,
            conversationId: conv.id,
            serverMessageId: sendMeta.user_message_id ?? null,
            userSeq: typeof sendMeta.user_seq === 'number' ? sendMeta.user_seq : null,
          })
          .catch(() => {});

        if (readyAttachments.length > 0) {
          setUploadedAttachments((prev) => prev.filter((a) => a.status === 'error'));
          setUploadStatuses({});
          setAttachOpen(false);
          setUploadRevision((r) => r + 1);
        }
        clearChatDraft(conv.id);
        if (activeChatDraftKey && activeChatDraftKey !== conv.id) {
          clearChatDraft(activeChatDraftKey);
        }

        const asstId = sendRes.assistant_message_id;
        setActiveAssistantMsgId(asstId);
        setActiveWorkflowId(sendRes.workflow_id || null);

        let accumulated = '';
        let resolved = false;
        let nextStepsCleanupTimer: ReturnType<typeof setTimeout> | null = null;
        const turnSteps: ActivityGroupEntry[] = [initialStep];

        const cleanupStreamListener = () => {
          if (nextStepsCleanupTimer) {
            clearTimeout(nextStepsCleanupTimer);
            nextStepsCleanupTimer = null;
          }
          unlisten?.();
          unlisten = null;
        };

        const finalizeTurn = async (
          finalContent?: string,
          credits?: number | null,
          opts?: { awaitPostDoneNextSteps?: boolean }
        ) => {
          if (resolved) return;
          resolved = true;
          if (opts?.awaitPostDoneNextSteps) {
            // Gateway may emit a post-done `next_steps` SSE frame up to 12s after `done`
            nextStepsCleanupTimer = setTimeout(() => {
              cleanupStreamListener();
            }, 15_000);
          } else {
            cleanupStreamListener();
          }
          if (pollTimerRef.current) {
            clearTimeout(pollTimerRef.current);
            pollTimerRef.current = null;
          }
          completePendingSteps(turnSteps, Date.now(), true);
          const finalStepsSnapshot = [...turnSteps];
          const finalText = (finalContent ?? accumulated).trim();
          if (finalText) {
            // one answer, once: if a re-read already brought it, it is replaced in place, never added again
            setMessages((prev) => {
              const done: ConversationMessage = {
                id: asstId,
                role: 'assistant',
                content: finalText,
                created_at: new Date().toISOString(),
                surface: clientSurface,
              };
              return prev.some((m) => m.id === asstId)
                ? prev.map((m) => (m.id === asstId ? { ...m, content: (m.content || '').trim() ? m.content : finalText } : m))
                : [...prev, done];
            });
          }
          if (finalStepsSnapshot.length > 0) {
            setLastTurnActivities(finalStepsSnapshot);
            setTurnActivitiesByMsgId((prev) => ({
              ...prev,
              [asstId]: finalStepsSnapshot,
            }));
          }
          if (typeof credits === 'number') {
            setTurnCreditsUsed(credits);
          }
          void shell?.refreshWallet?.();
          setStreamingText('');
          setLiveActivities([]);
          setTypingPhase(null);
          setSending(false);
          setActiveAssistantMsgId(null);
          setActiveWorkflowId(null);

          const reloaded = await loadMessages(conv!.id, { ownerId: convOwnerId });
          if (finalStepsSnapshot.length > 0 && reloaded.length > 0) {
            const latestAsst = [...reloaded].reverse().find((item) => item.role !== 'user');
            if (latestAsst?.id && latestAsst.id !== asstId) {
              setTurnActivitiesByMsgId((prev) => ({
                ...prev,
                [latestAsst.id]: finalStepsSnapshot,
              }));
            }
          }

          const willAutoSpeak = Boolean(
            finalText &&
              (voicePref.reply_mode === 'always' ||
                (voicePref.reply_mode === 'when_spoken' && usedVoiceInput))
          );

          if (finalText) {
            const notifCfg = notificationSettingsRef.current;
            void notifyWebbeeAttention({
              kind: 'reply',
              preview: finalText,
              conversationId: conv?.id || null,
              settings: {
                notifications_desktop: notifCfg.notifications_desktop,
                // Avoid playing the chime on top of automatic voice readout
                notifications_sound: willAutoSpeak ? false : notifCfg.notifications_sound,
                language: notifCfg.language,
              },
            });
          }

          if (willAutoSpeak) {
            // read aloud under the answer's own id as it stands on screen after the re-read (the server's id, not the
            // local one), so its bubble shows that it plays and can stop it (owner 12-18: no indicator, no stop)
            const shownId = [...reloaded].reverse().find((item) => item.role !== 'user')?.id || asstId;
            handleSpeakMessage(shownId, finalText).catch(() => {});
          }
        };

        const handleUnifiedStreamEvent = (eventName: string, data: Record<string, unknown>) => {
          if (eventName === 'next_steps') {
            const postDoneChips = normalizeStructuredChips(
              data.next_steps ?? data.suggestions ?? data.chips
            );
            if (postDoneChips.length > 0) {
              setLastTurnChips(postDoneChips);
            }
            if (resolved) {
              cleanupStreamListener();
            }
            return;
          }
          if (eventName === 'token') {
            const delta = String(data.delta || data.text || '');
            if (delta) {
              if (!accumulated) {
                const res = appendChatStreamStep(turnSteps, 'status', { phase: 'streaming' });
                if (res.changed) setLiveActivities([...turnSteps]);
              }
              accumulated += delta;
              setStreamingText(accumulated);
            }
            return;
          }
          if (eventName === 'done') {
            const fnList = Array.isArray(data._functions_called)
              ? (data._functions_called as unknown[])
              : [];
            // every call the turn made is in the card, by count - not only the ones streamed live
            mergeFunctionsCalled(turnSteps, fnList);
            const meta = (data._action_meta as Record<string, unknown>) || {};
            const credits =
              typeof meta.tokens_charged === 'number'
                ? meta.tokens_charged
                : typeof meta.credits === 'number'
                  ? meta.credits
                  : typeof data.credits === 'number'
                    ? data.credits
                    : null;
            const doneChips = normalizeStructuredChips(
              data.next_steps ?? data.suggestions ?? data.chips ?? meta.next_steps ?? meta.suggestions
            );
            if (doneChips.length > 0) {
              setLastTurnChips(doneChips);
            }
            const content = typeof data.content === 'string' ? data.content : accumulated;
            void finalizeTurn(content, credits, { awaitPostDoneNextSteps: true });
            return;
          }
          if (eventName === 'error') {
            setError(String(data.message || data.error || 'Stream error'));
            void finalizeTurn(accumulated);
            return;
          }
          const stepResult = appendChatStreamStep(turnSteps, eventName, data);
          if (stepResult.phase) {
            setTypingPhase(stepResult.phase);
          }
          if (stepResult.changed) {
            setLiveActivities([...turnSteps]);
          }
        };

        if (isTauriEnvironment()) {
          let cursor = '0-0';
          unlisten = await listenEvent<SseStreamEventPayload>('chat_stream_event', (evt) => {
            if (evt.assistant_message_id && evt.assistant_message_id !== asstId) return;
            if (evt.id && /^[0-9]+-[0-9]+$/.test(evt.id)) {
              cursor = evt.id;
            }
            const data = evt.data || {};
            if (evt.event === 'stream_closed') {
              if (resolved) {
                cleanupStreamListener();
                return;
              }
              // Fallback poll if stream closed without done
              invokeCommand<{ text?: string; content?: string; done?: boolean }>('chat_poll_turn_live', {
                assistant_message_id: asstId,
                after: cursor,
              })
                .then((p) => finalizeTurn(p?.text || p?.content || accumulated))
                .catch(() => finalizeTurn(accumulated));
              return;
            }
            if (evt.event) {
              handleUnifiedStreamEvent(evt.event, data);
            }
          });

          await invokeCommand('chat_start_turn_stream', {
            assistant_message_id: asstId,
            after: '0-0',
          });
        } else {
          const controller = new AbortController();
          streamAbortRef.current = controller;
          await api.streamChatTurn(asstId, {
            signal: controller.signal,
            onEvent: (evt) => {
              handleUnifiedStreamEvent(evt.event, evt.data || {});
            },
            onError: (err) => {
              setError(err.message);
              void finalizeTurn(accumulated);
            },
            onDone: () => {
              if (!resolved) void finalizeTurn(accumulated);
            },
          });
        }
      } catch (err) {
        unlisten?.();
        const msg = err instanceof Error ? err.message : String(err);
        if (sendConvId && text && (isNetworkFailure(msg) || getConnectivity() !== 'online')) {
          // the network, not the gateway: keep it, mark it, send it by itself when the connection is back
          enqueueOutbox({ key: sendKey, convId: sendConvId, text });
          void localDb.setMessageOptimisticState(sendKey, 'queued').catch(() => {});
          setMessages((prev) =>
            prev.map((m) =>
              m.id === optimisticUserMsg.id ? { ...m, metadata: { ...(m.metadata ?? {}), outbox_key: sendKey } } : m
            )
          );
          checkConnectivityNow();
        } else {
          void localDb.setMessageOptimisticState(sendKey, 'failed').catch(() => {});
          setError(msg);
        }
        setSending(false);
        setTypingPhase(null);
        setActiveAssistantMsgId(null);
        setActiveWorkflowId(null);
      }
    },
    [
      sending,
      uploadingFiles,
      uploadedAttachments,
      activeProject,
      selectedConv,
      selectedConvOwnerId,
      selectedProjectId,
      lockedChatProjectId,
      enableLocalCoding,
      effectiveSettings,
      messages,
      live?.agents,
      live?.pendingConfirmations,
      localMachineCtx,
      cloudShares,
      getConvProjectId,
      registerLocalAgentInCloud,
      handleAgentSendTask,
      handleCreateNewChat,
      loadMessages,
      voicePref.reply_mode,
      handleSpeakMessage,
      t,
    ]
  );
  sendCloudTextRef.current = handleSendText;

  // network spec 10c: waiting messages are sent by the app-wide outbox worker (App.tsx), whatever screen is open;
  // when one of this chat's messages went out, the chat reloads to show it and its answer
  useEffect(() => {
    const onSent = (e: Event) => {
      const convId = (e as CustomEvent<{ convId?: string }>).detail?.convId;
      if (convId && convId === selectedConv?.id) {
        void loadMessages(convId, { ownerId: selectedConvOwnerId });
      }
    };
    window.addEventListener(OUTBOX_SENT_EVENT, onSent);
    return () => window.removeEventListener(OUTBOX_SENT_EVENT, onSent);
  }, [selectedConv?.id, selectedConvOwnerId, loadMessages]);

  const handleStopTurn = async () => {
    streamAbortRef.current?.abort();
    try {
      await invokeCommand('chat_stop_turn_stream', {
        assistant_message_id: activeAssistantMsgId || undefined,
      });
      await invokeCommand('chat_stop_turn', {
        assistant_message_id: activeAssistantMsgId || undefined,
        workflow_id: activeWorkflowId || undefined,
        conversation_id: selectedConv?.id || undefined,
      });
    } catch {
      // ignore stop errors
    } finally {
      setSending(false);
      setTypingPhase(null);
    }
  };

  const loadTelegramStatus = useCallback(async () => {
    setTelegramError(null);
    if (isPreviewRuntime()) {
      setTelegramLinked(false);
      return;
    }
    try {
      const res = isTauriEnvironment()
        ? await invokeCommand<{ linked?: boolean }>('telegram_connector_status')
        : await api.getTelegramStatus();
      setTelegramLinked(Boolean(res?.linked));
    } catch (err) {
      setTelegramError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  const handleOpenTelegramModal = useCallback(async () => {
    setTelegramModalOpen(true);
    setTelegramError(null);
    setTelegramDeepLink(null);
    setTelegramCopied(false);
    await loadTelegramStatus();
  }, [loadTelegramStatus]);

  const handleConnectTelegram = useCallback(async () => {
    setTelegramBusy(true);
    setTelegramError(null);
    try {
      const res = isTauriEnvironment()
        ? await invokeCommand<{ deep_link?: string; url?: string }>('telegram_connector_link')
        : await api.linkTelegram();
      const link = res?.deep_link || res?.url || '';
      if (!link) {
        throw new Error(tx('conversationsView.gateway_did_not_return_telegram'));
      }
      setTelegramDeepLink(link);
      await openExternalUrl(link);
    } catch (err) {
      setTelegramError(err instanceof Error ? err.message : String(err));
    } finally {
      setTelegramBusy(false);
    }
  }, [locale]);

  const handleUnlinkTelegram = useCallback(async () => {
    setTelegramBusy(true);
    setTelegramError(null);
    try {
      if (isTauriEnvironment()) {
        await invokeCommand('telegram_connector_unlink');
      } else {
        await api.unlinkTelegram();
      }
      setTelegramLinked(false);
      setTelegramDeepLink(null);
    } catch (err) {
      setTelegramError(err instanceof Error ? err.message : String(err));
    } finally {
      setTelegramBusy(false);
    }
  }, []);

  // the header chip and the attach menu pick a folder through the one picker (no second copy of it)
  // the chat project the person is in now: the open chat's project, else the chosen project
  const currentChatProjectId = (selectedConv ? getConvProjectId(selectedConv) : null) || selectedProjectId || null;

  useEffect(() => {
    setChatScopePopoverOpen(false);
  }, [selectedConv?.id, activeAgentId]);

  /** Connect this Desktop computer (Whole computer mode starting at ~) to the current cloud chat or new dialog. */
  const handleConnectComputer = useCallback(() => {
    if (!enableLocalCoding) return;
    setChatScopePopoverOpen(false);
    const existing = findLocalAgentByConversationId(agentSessionsRef.current, selectedConv?.id);
    if (existing) {
      updateAgentSession(existing.id, (s) => ({
        ...s,
        project: null,
        workspaceScope: 'computer',
        updatedAt: new Date().toISOString(),
      }));
      setActiveAgentId(existing.id);
      setDrawerOpen(false);
      return;
    }
    const upgraded = createLocalAgentSession(
      agentSessionsRef.current.length + 1,
      effectiveSettings,
      null,
      selectedConv?.title?.trim() || undefined,
      {
        conversationId: selectedConv?.id ?? null,
        timeline: cloudMessagesToTimeline(messages),
        workspaceScope: 'computer',
      }
    );
    if (currentChatProjectId) {
      const projMeta = chatProjectsRef.current.find((p) => p.id === currentChatProjectId);
      if (projMeta) {
        upgraded.joinProject = { id: projMeta.id, name: projMeta.name, right: 'work' };
      }
    }
    agentSessionsRef.current = [upgraded, ...agentSessionsRef.current];
    setAgentSessions((prev) => [upgraded, ...prev]);
    setActiveAgentId(upgraded.id);
    setDrawerOpen(false);
    registerLocalAgentInCloud(upgraded, currentChatProjectId || null);
  }, [
    enableLocalCoding,
    selectedConv,
    effectiveSettings,
    messages,
    currentChatProjectId,
    updateAgentSession,
    registerLocalAgentInCloud,
  ]);

  const handlePickFolder = async () => {
    setChatScopePopoverOpen(false);
    const picked = await pickProjectFromOs();
    if (!picked) return;
    // picked inside a project: that becomes the project's folder on this computer (asked once per device)
    if (currentChatProjectId) setProjectFolder(currentChatProjectId, picked);
    if (!enableLocalCoding) return;
    // Universal Agent progressive disclosure: attaching a local folder strictly confines this agent to `picked`
    // while carrying over conversationId & history.
    const existing = findLocalAgentByConversationId(agentSessionsRef.current, selectedConv?.id);
    if (existing) {
      updateAgentSession(existing.id, (s) => ({
        ...s,
        project: picked,
        workspaceScope: 'folder',
        updatedAt: new Date().toISOString(),
      }));
      setActiveAgentId(existing.id);
      setDrawerOpen(false);
      return;
    }
    const upgraded = createLocalAgentSession(
      agentSessionsRef.current.length + 1,
      effectiveSettings,
      picked,
      selectedConv?.title?.trim() || picked.name,
      {
        conversationId: selectedConv?.id ?? null,
        timeline: cloudMessagesToTimeline(messages),
        workspaceScope: 'folder',
      }
    );
    if (currentChatProjectId) {
      const projMeta = chatProjectsRef.current.find((p) => p.id === currentChatProjectId);
      if (projMeta) {
        upgraded.joinProject = { id: projMeta.id, name: projMeta.name, right: 'work' };
      }
    }
    agentSessionsRef.current = [upgraded, ...agentSessionsRef.current];
    setAgentSessions((prev) => [upgraded, ...prev]);
    setActiveAgentId(upgraded.id);
    setDrawerOpen(false);
    registerLocalAgentInCloud(upgraded, currentChatProjectId || null);
  };

  // inside a project its folder is the working folder (owner 12-18): chats and agents made there start in it
  useEffect(() => {
    if (!enableLocalCoding || !currentChatProjectId) return;
    const folder = getProjectFolder(currentChatProjectId);
    if (folder && folder.path !== activeProject?.path) onSelectProject?.(folder);
    // only when the project changes, not on every folder change made by hand
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentChatProjectId, enableLocalCoding]);

  const effectiveRooms = useMemo<RoomGroup[]>(() => {
    return buildChannelGroups(conversations, rooms);
  }, [rooms, conversations, locale]);
  // the source filter's entries: one "Agents" entry for the agents of this computer and the cloud's agents room
  // (owner 12-16: "inside the filter I see Agents twice")
  const localAgentCount = enableLocalCoding ? agentSessions.length : 0;
  const filterRooms = useMemo<RoomGroup[]>(() => {
    const list = effectiveRooms.map((r) =>
      r.kind === 'agents' ? { ...r, conversation_count: r.conversation_count + localAgentCount } : r
    );
    if (localAgentCount > 0 && !list.some((r) => r.kind === 'agents')) {
      list.unshift({ id: 'agents', name: tx('conversationsView.agents'), kind: 'agents', conversation_count: localAgentCount, conversations: [] });
    }
    return list;
  }, [effectiveRooms, localAgentCount, locale]);
  const agentsFilterOn =
    selectedRoomId === 'agents' || effectiveRooms.some((r) => r.id === selectedRoomId && r.kind === 'agents');

  // the hive's residents (owner 12-14): Webbee, the agents on this computer, the agents the cloud sees - one list,
  // each with its state; a click opens it (a local agent here, a cloud one in the Agents room)
  type LiveResident = Resident & { thought?: string; commentary?: string };
  const residents = useMemo<LiveResident[]>(() => {
    const out: LiveResident[] = [
      { id: 'webbee', name: 'Webbee', kind: 'webbee', state: sending ? 'work' : 'idle', onOpen: () => setActiveAgentId(null) },
    ];
    const localCloudIds = new Set<string>();
    for (const a of enableLocalCoding ? agentSessions : []) {
      const cid = agentCloudId(a);
      if (cid) localCloudIds.add(cid);
      const revTimeline = [...a.timeline].reverse();
      const lastThought = revTimeline.find(
        (i) => i.kind === 'thinking' && (i.text || '').trim() && !isPlanOrChecklistLine(i.text)
      )?.text;
      const lastCommentary = revTimeline.find(
        (i) => (i.kind === 'guide' || i.kind === 'status') && (i.text || '').trim() && !isPlanOrChecklistLine(i.text)
      )?.text;
      out.push({
        id: a.id,
        name: a.title,
        kind: 'agent',
        state: a.pendingConfirm ? 'wait' : a.running ? 'work' : 'idle',
        thought: a.running ? lastThought : undefined,
        commentary: a.running ? lastCommentary : undefined,
        line: a.pendingConfirm ? (tx('conversationsView.waits_for_a_yes', { tool: a.pendingConfirm.tool })) : a.running ? (lastThought || lastCommentary) : undefined,
        onOpen: () => setActiveAgentId(a.id),
      });
    }
    // the person's own chats with Webbee (desktop, panel, Telegram, iPhone...) are Webbee herself, not separate
    // residents (owner 12-14: every chat showed as an "agent"); she works when any of them works. Separate cells are
    // only real agents (this computer's, terminal and MCP agents), and only the ones that work, wait or failed.
    for (const g of live?.agents ?? []) {
      if (localCloudIds.has(g.id)) continue;
      const st = g.state === 'work' || g.state === 'wait' || g.state === 'fail' ? g.state : 'idle';
      const liveThought = extractLiveAgentThought(g);
      const laRec = g.live_activity as Record<string, unknown> | undefined;
      const rawCommentary =
        (typeof laRec?.guide === 'string' && laRec.guide.trim()) ||
        (typeof laRec?.commentary === 'string' && laRec.commentary.trim()) ||
        (typeof laRec?.live_commentary === 'string' && laRec.live_commentary.trim()) ||
        (typeof laRec?.status_text === 'string' && laRec.status_text.trim()) ||
        '';
      const liveCommentary = rawCommentary && !isPlanOrChecklistLine(rawCommentary) ? rawCommentary : undefined;
      if (isPersonalWebbeeChat(g)) {
        if (st === 'work') {
          out[0] = {
            ...out[0],
            state: 'work',
            thought: liveThought || out[0].thought,
            commentary: liveCommentary || out[0].commentary,
            line: liveThought || liveCommentary || out[0].line,
          };
        }
        continue;
      }
      if (st === 'idle') continue;
      out.push({
        id: `cloud_${g.id}`,
        // a generic name ("Agent (imperal-mcp)" five times) says nothing: such an agent is called by what it does
        name: agentDisplayName(g),
        where: agentWhere(g),
        movedAt: g.moved_at || g.updatedAt,
        fullName: [g.name, g.task].filter(Boolean).join(' - '),
        sessionId: st === 'wait' ? g.id : undefined,
        kind: 'agent',
        state: st,
        thought: liveThought,
        commentary: liveCommentary,
        line: st === 'wait' ? (g.question || g.need || liveThought || liveCommentary) : (liveThought || liveCommentary),
        // opens THIS agent directly in ConversationsView (never auto-redirect to Agent Room)
        onOpen: () => openLiveAgentById(g.id),
      });
    }
    // whose conversation is open now: an agent's chat or a local agent - that agent; any other chat or the home - Webbee
    const openId = activeAgentId || selectedConv?.id || '';
    const openIsAgentChat =
      Boolean(activeAgentId) ||
      Boolean(selectedConv && classifyConversationChannel(selectedConv as Partial<ConversationSummary> & Record<string, unknown>).kind === 'agents');
    for (const r of out) {
      if (r.kind === 'webbee') r.active = !openIsAgentChat;
      else if (openId) {
        const tail = openId.split('-').pop() || openId;
        const rid = r.sessionId || r.id.replace(/^cloud_/, '');
        r.active = r.id === openId || rid === openId || (tail.length >= 8 && rid.endsWith(tail));
      }
    }
    // who waits for you first, then who works, then the rest
    const order: Record<string, number> = { wait: 0, fail: 1, work: 2, idle: 3 };
    return [out[0], ...out.slice(1).sort((x, y) => order[x.state] - order[y.state])];
  }, [sending, enableLocalCoding, agentSessions, live?.agents, locale, openLiveAgentById, activeAgentId, selectedConv]);
  const hiveUserName = useMemo(() => {
    const own = (shell?.user?.greet_name || '').trim();
    const nick = (shell?.user?.nickname || '').trim();
    const fromMail = (shell?.user?.email || '').split('@')[0];
    // a service account name is not a person's name: "Good morning, Admin" is said as "Good morning"
    const raw = [own, nick, fromMail].find((n) => n && !/^(admin|root|user|test|info|support|owner)$/i.test(n)) || '';
    return raw ? raw.charAt(0).toUpperCase() + raw.slice(1) : '';
  }, [shell?.user?.greet_name, shell?.user?.nickname, shell?.user?.email]);

  // the home feed's spend (kit 0.14.0, gateway /v1/billing/spend): read when the home shows, again after each charge
  const [homeSpend, setHomeSpend] = useState<SpendSummary | null>(null);
  const homeShown = !selectedConv && messages.length === 0;
  useEffect(() => {
    if (!homeShown || isPreviewRuntime()) return;
    let alive = true;
    const load = () =>
      void api
        .getSpend({ silent: true })
        .then((sp) => alive && setHomeSpend(sp))
        .catch(() => undefined);
    load();
    const offs: Array<Promise<() => void>> = [listenEvent('hub_usage_charged', load), listenEvent('hub_events_reconnect', load)];
    return () => {
      alive = false;
      offs.forEach((p) => void p.then((fn) => fn()));
    };
  }, [homeShown]);

  // a tap on a feed card opens what it is about: a link, an app, an automation, a payment, a device sign-in
  const openFeedTarget = useCallback(
    (target: BellTarget & { kind?: string }) => {
      const go = (nav: NavSection) => (onNavigate ? onNavigate(nav) : shell?.setActiveNav?.(nav));
      if (target.url) return void openExternalUrl(target.url);
      if (target.app_id && shell?.openExtApp) return shell.openExtApp(target.app_id);
      if (typeof target.rule_id === 'number' || target.kind === 'automation') return go('automations');
      if (target.kind === 'billing') return go('billing');
      if (target.kind === 'sign_in_request' || target.kind === 'device_key') return go('verify');
      if (target.app_id) return go('apps');
    },
    [onNavigate, shell]
  );

  // inside a project only its agents: the ones given access to it (owner 12-14: "agents not from this project")
  // the agents given access to a project: they live inside its folder in the sidebar (owner 12-16)
  const agentSharesOfProject = useCallback(
    (projectId: string) =>
      cloudShares.filter(
        (sh) =>
          sh.resource_type === 'project' &&
          sh.resource_id === projectId &&
          sh.grantee_kind === 'agent' &&
          !['revoked', 'declined', 'expired'].includes(String(sh.status || ''))
      ),
    [cloudShares]
  );

  /** The one project an agent is in (owner 12-18: one agent, one project at most), by any id it has - put there
   *  before the cloud knew it (joinProject) or granted by the cloud - or null. */
  const projectOfAgent = useCallback(
    (agentId: string): { id: string; name: string } | null => {
      if (!agentId) return null;
      const sess = agentSessions.find((s) => [s.id, s.remoteSessionId, s.activeRunId, agentCloudId(s)].includes(agentId));
      if (sess?.joinProject) {
        const p = chatProjects.find((x) => x.id === sess.joinProject?.id);
        if (p) return { id: p.id, name: p.name };
      }
      const ids = new Set(
        sess ? ([sess.id, sess.remoteSessionId, sess.activeRunId, agentCloudId(sess)].filter(Boolean) as string[]) : [agentId]
      );
      const p = chatProjects.find((x) => agentSharesOfProject(x.id).some((sh) => ids.has(sh.grantee_id)));
      return p ? { id: p.id, name: p.name } : null;
    },
    [agentSessions, chatProjects, agentSharesOfProject]
  );

  /** Takes an agent out of its project (dragged to "Agents"): the grant is revoked by the one share door. */
  const removeAgentFromProject = useCallback(
    (agentId: string) => {
      const sess = agentSessions.find((s) => [s.id, s.remoteSessionId, s.activeRunId, agentCloudId(s)].includes(agentId));
      const ids = new Set(
        sess ? ([sess.id, sess.remoteSessionId, sess.activeRunId, agentCloudId(sess)].filter(Boolean) as string[]) : [agentId]
      );
      if (sess?.joinProject) {
        setAgentSessions((prev) => prev.map((s) => (s.id === sess.id ? { ...s, joinProject: null } : s)));
      }
      for (const p of chatProjects) {
        for (const sh of agentSharesOfProject(p.id).filter((x) => ids.has(x.grantee_id))) {
          void deleteCloudShare(sh.id).then((res) => {
            if (res.mode === 'error') setError(res.error || tx('addAgentToProjectDialog.the_cloud_did_not_take'));
            else handleCloudShareDeleted(sh.id, res.mode);
          });
        }
      }
    },
    [agentSessions, chatProjects, agentSharesOfProject, handleCloudShareDeleted]
  );
  const projectOfAgentRef = useRef(projectOfAgent);
  projectOfAgentRef.current = projectOfAgent;
  const removeAgentFromProjectRef = useRef(removeAgentFromProject);
  removeAgentFromProjectRef.current = removeAgentFromProject;

  const filteredAgentSessions = useMemo(() => {
    if (!enableLocalCoding) return [];
    const q = search.trim().toLowerCase();
    // the Agents section always lists every agent: a project's agents live inside its folder (owner 12-16:
    // a "Project agents" section under the projects confused - the agents belong in the project itself)
    if (!q) return agentSessions;
    return agentSessions.filter(
      (s) =>
        s.title.toLowerCase().includes(q) ||
        (s.project?.name || '').toLowerCase().includes(q) ||
        (s.project?.path || '').toLowerCase().includes(q) ||
        s.mode.toLowerCase().includes(q) ||
        s.slotId.toLowerCase().includes(q)
    );
  }, [enableLocalCoding, agentSessions, search]);

  const linkedLocalConvIds = useMemo(
    () => new Set(agentSessions.map((s) => (s.conversationId || '').trim()).filter(Boolean)),
    [agentSessions]
  );

  const visibleChannelConversations = useMemo(() => {
    if (selectedRoomId === 'agents') return [];
    const roomList =
      selectedRoomId === 'all'
        ? conversations
        : effectiveRooms.find((r) => r.id === selectedRoomId)?.conversations ||
          conversations.filter(
            (c) =>
              classifyConversationChannel(c as Partial<ConversationSummary> & Record<string, unknown>).id ===
              selectedRoomId
          );
    const deduped = linkedLocalConvIds.size > 0
      ? roomList.filter((c) => !linkedLocalConvIds.has(c.id))
      : roomList;
    const q = search.trim().toLowerCase();
    const matched = !q
      ? deduped
      : deduped.filter(
          (c) =>
            (c.title || '').toLowerCase().includes(q) ||
            (c.last_message_preview || '').toLowerCase().includes(q) ||
            getChannelLabel(c as Partial<ConversationSummary> & Record<string, unknown>)
              .toLowerCase()
              .includes(q) ||
            (c.room_name || '').toLowerCase().includes(q)
        );
    return [...matched].sort((a, b) => {
      const pinDiff = Number(isConvPinned(b)) - Number(isConvPinned(a));
      if (pinDiff !== 0) return pinDiff;
      return (b.updated_at || '').localeCompare(a.updated_at || '');
    });
  }, [conversations, effectiveRooms, selectedRoomId, search, locale, isConvPinned, linkedLocalConvIds]);

  const validProjectIds = useMemo(() => new Set(chatProjects.map((p) => p.id)), [chatProjects]);

  const conversationsByProject = useMemo(() => {
    const grouped: Record<string, ConversationSummary[]> = {};
    for (const proj of chatProjects) {
      grouped[proj.id] = [];
    }
    for (const conv of visibleChannelConversations) {
      const pid = getConvProjectId(conv);
      if (pid && validProjectIds.has(pid)) {
        grouped[pid].push(conv);
      }
    }
    return grouped;
  }, [chatProjects, visibleChannelConversations, getConvProjectId, validProjectIds]);

  const unassignedConversations = useMemo(() => {
    return visibleChannelConversations.filter((c) => {
      const pid = getConvProjectId(c);
      return !pid || !validProjectIds.has(pid);
    });
  }, [visibleChannelConversations, getConvProjectId, validProjectIds]);

  // the chats list holds only the chats outside every project: a project's chats live in its card alone
  // (owner 12-16: a selected project showed its chats twice - in the card and again in this list)
  const filteredConversations = useMemo(() => {
    if (selectedRoomId === 'agents') return [];
    return unassignedConversations;
  }, [selectedRoomId, unassignedConversations]);

  // files the person cancelled: an upload that finishes after the cancel never puts them back (owner 12-18: "I
  // cancelled halfway, it vanished, then came back uploaded"); what reached the bus is taken off it again
  const cancelledUploadsRef = useRef<Set<string>>(new Set());
  const droppedAfterCancel = useCallback((clientId: string, res: { ok?: boolean; file?: { file_id?: string } | null }) => {
    if (!cancelledUploadsRef.current.has(clientId)) return false;
    if (res.ok && res.file?.file_id) void deleteBusFile(res.file.file_id).catch(() => undefined);
    return true;
  }, []);
  const upsertAttachmentEntry = useCallback(
    (clientId: string, patch: Partial<UploadedAttachmentEntry> & { name?: string }) => {
      if (cancelledUploadsRef.current.has(clientId)) return;
      setUploadedAttachments((prev) => {
        const idx = prev.findIndex((item) => item.client_id === clientId);
        if (idx >= 0) {
          const next = [...prev];
          next[idx] = { ...next[idx], ...patch };
          return next;
        }
        return [
          ...prev,
          {
            client_id: clientId,
            file_id: '',
            name: patch.name || 'attachment',
            status: patch.status || 'queued',
            ...patch,
          },
        ].slice(0, 20);
      });
    },
    []
  );

  const uploadSingleBase64Attachment = useCallback(
    async (file: PendingUploadFileParam & { previewUrl?: string }) => {
      upsertAttachmentEntry(file.client_id, {
        name: file.name,
        size: file.size,
        mime_type: file.mime_type,
        status: 'uploading',
        progress: 10,
        previewUrl: file.previewUrl,
        error: undefined,
        dataBase64: file.data_base64,
      });
      setUploadStatuses((prev) => ({
        ...prev,
        [file.client_id]: { status: 'uploading' },
      }));
      try {
        const res = await uploadFileToBus({
          name: file.name,
          mime_type: file.mime_type,
          size: file.size,
          data_base64: file.data_base64,
          scope: 'chat',
          conversation_id: selectedConv?.id ?? null,
          project_id: currentChatProjectId ?? null,
          onProgress: (pct) =>
            upsertAttachmentEntry(file.client_id, { status: 'uploading', progress: pct }),
        });
        if (droppedAfterCancel(file.client_id, res)) return;

        if (res.payment_required || res.status === 402) {
          const msg = res.error || t('chat.attach_402');
          setUploadStatuses((prev) => ({
            ...prev,
            [file.client_id]: { status: 'error', error: t('chat.attach_402') },
          }));
          upsertAttachmentEntry(file.client_id, {
            status: 'error',
            progress: undefined,
            error: t('chat.attach_402'),
          });
          setError(msg);
          return;
        }

        if (res.ok && res.file?.file_id) {
          const uploaded = res.file;
          setUploadStatuses((prev) => ({
            ...prev,
            [file.client_id]: { status: 'ready' },
          }));
          upsertAttachmentEntry(file.client_id, {
            file_id: uploaded.file_id,
            name: uploaded.name || file.name,
            mime_type: uploaded.mime || uploaded.mime_type || file.mime_type,
            size: uploaded.size ?? file.size,
            status: 'ready',
            progress: 100,
            error: undefined,
          });
        } else {
          const reason = res.error || t('chat.attach_failed');
          setUploadStatuses((prev) => ({
            ...prev,
            [file.client_id]: { status: 'error', error: reason },
          }));
          upsertAttachmentEntry(file.client_id, {
            status: 'error',
            progress: undefined,
            error: reason,
          });
          setError(reason);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setUploadStatuses((prev) => ({
          ...prev,
          [file.client_id]: { status: 'error', error: msg },
        }));
        upsertAttachmentEntry(file.client_id, {
          status: 'error',
          progress: undefined,
          error: msg,
        });
        setError(msg);
      }
    },
    [currentChatProjectId, selectedConv?.id, t, upsertAttachmentEntry]
  );

  const handleFileUploadAction = useCallback(
    async (action: UIAction) => {
      const rawFiles = Array.isArray(action.params?.files)
        ? (action.params.files as PendingUploadFileParam[])
        : [];
      if (rawFiles.length === 0) return;

      if (rawFiles.length > 10) {
        setError(t('chat.attach_limit_10'));
      }
      const batch = rawFiles.slice(0, 10);
      const remainingSlots = Math.max(0, 20 - uploadedAttachments.length);
      if (remainingSlots === 0) {
        setError(t('chat.attach_limit_20'));
        return;
      }
      const acceptedBatch = batch.slice(0, remainingSlots);
      if (batch.length > remainingSlots) {
        setError(t('chat.attach_limit_20'));
      }

      setUploadingFiles(true);
      for (const file of acceptedBatch) {
        await uploadSingleBase64Attachment(file);
      }
      setUploadingFiles(false);
    },
    [uploadedAttachments.length, t, uploadSingleBase64Attachment]
  );

  const handleRemoveUploadedAttachment = useCallback((idOrFileId: string) => {
    setUploadedAttachments((prev) => {
      for (const item of prev) {
        if (item.file_id !== idOrFileId && item.client_id !== idOrFileId) continue;
        // still on its way: remember the cancel, so the finished upload is dropped and taken off the bus
        if (item.status === 'uploading' || item.status === 'queued') cancelledUploadsRef.current.add(item.client_id);
      }
      return prev.filter((item) => item.file_id !== idOrFileId && item.client_id !== idOrFileId);
    });
  }, []);

  const uploadSingleBrowserFile = useCallback(
    async (clientId: string, file: File) => {
      const MAX_BROWSER_UPLOAD_BYTES = MAX_FILE_BUS_UPLOAD_BYTES;
      if (file.size > MAX_BROWSER_UPLOAD_BYTES) {
        const msg = tx('conversationsView.file_exceeds_mb_limit', { MAX_FILE_MB, p: file.name || 'file' });
        upsertAttachmentEntry(clientId, {
          status: 'error',
          progress: undefined,
          error: tx('conversationsView.exceeds_mb_limit', { MAX_FILE_MB }),
        });
        setError(msg);
        return;
      }

      upsertAttachmentEntry(clientId, { status: 'uploading', progress: 8, error: undefined });
      try {
        const b64 = await blobToBase64(file);
        await uploadSingleBase64Attachment({
          client_id: clientId,
          name: file.name || 'attachment',
          size: file.size,
          mime_type: file.type || 'application/octet-stream',
          data_base64: b64,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        upsertAttachmentEntry(clientId, {
          status: 'error',
          progress: undefined,
          error: msg,
        });
        setError(msg);
      }
    },
    [locale, uploadSingleBase64Attachment, upsertAttachmentEntry]
  );

  const activeBrowserUploadBatchesRef = useRef(0);

  const handleUploadBrowserFiles = useCallback(
    async (fileList: FileList | File[]) => {
      const files = Array.from(fileList);
      if (files.length === 0) return;
      if (files.length > 10) {
        setError(t('chat.attach_limit_10'));
      }
      const remainingSlots = Math.max(0, 20 - uploadedAttachments.length);
      if (remainingSlots === 0) {
        setError(t('chat.attach_limit_20'));
        return;
      }
      const batch = files.slice(0, Math.min(10, remainingSlots));
      // Mark uploading synchronously BEFORE awaiting preview generation so Enter cannot race ahead of files.
      activeBrowserUploadBatchesRef.current += 1;
      setUploadingFiles(true);
      try {
        const prepared = await Promise.all(
          batch.map(async (f) => {
            const clientId = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
            const previewUrl = await createAttachmentPreviewUrl(f);
            return { clientId, file: f, previewUrl };
          })
        );

        for (const item of prepared) {
          upsertAttachmentEntry(item.clientId, {
            file_id: '',
            name: item.file.name || 'attachment',
            size: item.file.size,
            mime_type: item.file.type || 'application/octet-stream',
            status: 'queued',
            progress: 0,
            previewUrl: item.previewUrl,
            fileObj: item.file,
          });
        }

        for (const item of prepared) {
          await uploadSingleBrowserFile(item.clientId, item.file);
        }
      } finally {
        activeBrowserUploadBatchesRef.current = Math.max(0, activeBrowserUploadBatchesRef.current - 1);
        if (activeBrowserUploadBatchesRef.current === 0) {
          setUploadingFiles(false);
        }
      }
    },
    [t, uploadedAttachments.length, uploadSingleBrowserFile, upsertAttachmentEntry]
  );

  const uploadSingleLocalPath = useCallback(
    async (clientId: string, filePath: string) => {
      const fileName = filePath.split(/[/\\]/).pop() || 'file';
      upsertAttachmentEntry(clientId, {
        name: fileName,
        status: 'uploading',
        progress: 12,
        error: undefined,
        localPath: filePath,
      });
      setUploadStatuses((prev) => ({
        ...prev,
        [clientId]: { status: 'uploading' },
      }));
      try {
        const res = await uploadLocalPathToBus(filePath, {
          scope: 'chat',
          conversation_id: selectedConv?.id ?? null,
          project_id: currentChatProjectId ?? null,
          onProgress: (pct) =>
            upsertAttachmentEntry(clientId, { status: 'uploading', progress: pct }),
        });
        if (droppedAfterCancel(clientId, res)) return;
        if (res.payment_required || res.status === 402) {
          const msg = res.error || t('chat.attach_402');
          setUploadStatuses((prev) => ({
            ...prev,
            [clientId]: { status: 'error', error: t('chat.attach_402') },
          }));
          upsertAttachmentEntry(clientId, {
            status: 'error',
            progress: undefined,
            error: t('chat.attach_402'),
          });
          setError(msg);
          return;
        }
        if (res.ok && res.file?.file_id) {
          const uploaded = res.file;
          setUploadStatuses((prev) => ({
            ...prev,
            [clientId]: { status: 'ready' },
          }));
          upsertAttachmentEntry(clientId, {
            file_id: uploaded.file_id,
            name: uploaded.name || fileName,
            mime_type: uploaded.mime || uploaded.mime_type,
            size: uploaded.size,
            status: 'ready',
            progress: 100,
            error: undefined,
          });
        } else {
          const reason = res.error || t('chat.attach_failed');
          setUploadStatuses((prev) => ({
            ...prev,
            [clientId]: { status: 'error', error: reason },
          }));
          upsertAttachmentEntry(clientId, {
            status: 'error',
            progress: undefined,
            error: reason,
          });
          setError(reason);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setUploadStatuses((prev) => ({
          ...prev,
          [clientId]: { status: 'error', error: msg },
        }));
        upsertAttachmentEntry(clientId, {
          status: 'error',
          progress: undefined,
          error: msg,
        });
        setError(msg);
      }
    },
    [currentChatProjectId, selectedConv?.id, t, upsertAttachmentEntry]
  );

  const handleUploadLocalPaths = useCallback(
    async (paths: string[]) => {
      const cleanPaths = paths.map((p) => p.trim()).filter(Boolean);
      if (cleanPaths.length === 0) return;
      if (cleanPaths.length > 10) {
        setError(t('chat.attach_limit_10'));
      }
      const remainingSlots = Math.max(0, 20 - uploadedAttachments.length);
      if (remainingSlots === 0) {
        setError(t('chat.attach_limit_20'));
        return;
      }
      const batch = cleanPaths.slice(0, Math.min(10, remainingSlots));
      const prepared = batch.map((filePath) => ({
        clientId: `local_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        filePath,
        name: filePath.split(/[/\\]/).pop() || 'file',
      }));
      for (const item of prepared) {
        upsertAttachmentEntry(item.clientId, {
          file_id: '',
          name: item.name,
          status: 'queued',
          progress: 0,
          localPath: item.filePath,
        });
      }
      setUploadingFiles(true);
      for (const item of prepared) {
        await uploadSingleLocalPath(item.clientId, item.filePath);
      }
      setUploadingFiles(false);
    },
    [uploadedAttachments.length, t, uploadSingleLocalPath, upsertAttachmentEntry]
  );

  const handleRetryAttachment = useCallback(
    async (idOrClientId: string) => {
      const target = uploadedAttachments.find(
        (a) => a.client_id === idOrClientId || a.file_id === idOrClientId
      );
      if (!target) return;
      setUploadingFiles(true);
      try {
        if (target.fileObj) {
          await uploadSingleBrowserFile(target.client_id, target.fileObj);
        } else if (target.localPath) {
          await uploadSingleLocalPath(target.client_id, target.localPath);
        } else if (target.dataBase64) {
          await uploadSingleBase64Attachment({
            client_id: target.client_id,
            name: target.name,
            size: target.size ?? 0,
            mime_type: target.mime_type,
            data_base64: target.dataBase64,
            previewUrl: target.previewUrl,
          });
        }
      } finally {
        setUploadingFiles(false);
      }
    },
    [
      uploadedAttachments,
      uploadSingleBase64Attachment,
      uploadSingleBrowserFile,
      uploadSingleLocalPath,
    ]
  );

  const isPhysicalPointInChatCanvas = useCallback((pos?: { x: number; y: number } | null): boolean => {
    const el = chatCanvasRef.current;
    if (!el || !pos) return false;
    const dpr = window.devicePixelRatio || 1;
    const lx = pos.x / dpr;
    const ly = pos.y / dpr;
    const rect = el.getBoundingClientRect();
    return lx >= rect.left && lx <= rect.right && ly >= rect.top && ly <= rect.bottom;
  }, []);

  useEffect(() => {
    if (!isTauriEnvironment()) return;
    let disposed = false;
    let unlistenDrop: (() => void) | null = null;
    void import('@tauri-apps/api/webview')
      .then(({ getCurrentWebview }) =>
        getCurrentWebview().onDragDropEvent((event) => {
          if (disposed) return;
          // Never show or trigger file drop while dragging a conversation thread in the sidebar
          if (draggingConvIdRef.current || threadDragCandidateRef.current?.active) {
            nativeFileDragActiveRef.current = false;
            setDragOver(false);
            return;
          }
          const payload = event.payload;
          if (payload.type === 'enter') {
            const hasRealFiles = Array.isArray(payload.paths) && payload.paths.length > 0;
            nativeFileDragActiveRef.current = hasRealFiles;
            setDragOver(hasRealFiles && isPhysicalPointInChatCanvas(payload.position));
          } else if (payload.type === 'over') {
            if (!nativeFileDragActiveRef.current) return;
            setDragOver(isPhysicalPointInChatCanvas(payload.position));
          } else if (payload.type === 'leave') {
            nativeFileDragActiveRef.current = false;
            setDragOver(false);
          } else if (payload.type === 'drop') {
            nativeFileDragActiveRef.current = false;
            setDragOver(false);
            if (
              Array.isArray(payload.paths) &&
              payload.paths.length > 0 &&
              isPhysicalPointInChatCanvas(payload.position)
            ) {
              void handleUploadLocalPaths(payload.paths);
            }
          }
        })
      )
      .then((unlisten) => {
        if (disposed) unlisten();
        else unlistenDrop = unlisten;
      })
      .catch(() => {
        // Fallback to HTML5 drop events when native drag-drop API is unavailable
      });

    return () => {
      disposed = true;
      unlistenDrop?.();
    };
  }, [handleUploadLocalPaths, isPhysicalPointInChatCanvas]);

  const resizeComposer = useCallback(() => {
    const el = composerTextareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const max = parseFloat(getComputedStyle(el).maxHeight);
    const cap = Number.isFinite(max) ? max : 144;
    el.style.height = `${Math.min(el.scrollHeight, cap)}px`;
  }, []);

  const chatVoice = useVoiceDictation({
    onAutoSend: (spoken) => handleSendText(spoken, undefined, true),
    onInsertText: (spoken) => {
      setDraftText((prev) => (prev.trim() ? `${prev.trim()} ${spoken}` : spoken));
      window.requestAnimationFrame(() => {
        resizeComposer();
        composerTextareaRef.current?.focus();
      });
    },
    onError: (msg) => setError(msg),
  });

  const submitDraft = useCallback(
    async (overrideText?: string) => {
      const raw = overrideText !== undefined ? overrideText : draftText;
      const trimmed = raw.trim();
      const hasPendingAttachments = uploadedAttachments.some(
        (a) => a.status === 'uploading' || a.status === 'queued'
      );
      const hasReadyAttachments = uploadedAttachments.some((a) => a.status === 'ready');
      // Strictly block sending while any attachment is still uploading or queued, preserving draftText.
      if (chatVoice.transcribing || uploadingFiles || hasPendingAttachments) return;
      if (!trimmed && !hasReadyAttachments) return;
      if (overrideText === undefined) {
        setDraftText('');
        if (composerTextareaRef.current) {
          composerTextareaRef.current.value = '';
          composerTextareaRef.current.style.height = 'auto';
        }
      }
      if (sending) {
        if (trimmed) {
          setChatQueue((prev) => [
            ...prev,
            {
              id: `cq_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
              text: trimmed,
              createdAt: Date.now(),
            },
          ]);
        }
        return;
      }
      await handleSendText(trimmed, undefined, false);
    },
    [draftText, uploadedAttachments, sending, chatVoice.transcribing, uploadingFiles, handleSendText]
  );

  // Auto-dispatch queued cloud chat messages FIFO as soon as the current turn completes
  useEffect(() => {
    if (sending || chatQueue.length === 0 || drainingChatQueueRef.current) return;
    const [nextItem, ...rest] = chatQueue;
    drainingChatQueueRef.current = true;
    setChatQueue(rest);
    void handleSendText(nextItem.text, undefined, false).finally(() => {
      drainingChatQueueRef.current = false;
    });
  }, [sending, chatQueue, handleSendText]);

  const lastAssistantMsg = [...messages].reverse().find((m) => m.role !== 'user' && m.content?.trim());
  const lastUserOrAsstId = messages.length > 0 ? messages[messages.length - 1].id : null;
  const latestChips = useMemo(() => {
    if (sending || !lastAssistantMsg) return [];
    return getMessageChips(lastAssistantMsg, lastTurnChips);
  }, [sending, lastAssistantMsg, lastTurnChips]);

  const dropConvIntoProject = useCallback(
    (convId: string, projectId: string | null) => {
      if (!convId) return;
      void handleAssignConversationProject(convId, projectId);
      if (projectId) {
        setExpandedProjects((prev) => ({ ...prev, [projectId]: true }));
      }
      draggingConvIdRef.current = null;
      threadDragCandidateRef.current = null;
      setDraggingConvId(null);
      setDragTargetProjectId(null);
      setThreadDragGhost(null);
    },
    [handleAssignConversationProject]
  );

  // Pointer-based thread drag-and-drop: completely decoupled from native WKWebView / HTML5 file drag-drop
  // so dragging a conversation thread in the sidebar NEVER triggers the full-screen file upload overlay.
  const resolveThreadDropTargetAt = useCallback(
    (clientX: number, clientY: number): string | '__unassigned__' | null => {
      if (typeof document === 'undefined') return null;
      const el = document.elementFromPoint(clientX, clientY);
      const dropEl = el?.closest?.('[data-thread-drop-target]') as HTMLElement | null;
      const raw = dropEl?.getAttribute('data-thread-drop-target');
      if (!raw) return null;
      return raw === '__unassigned__' ? '__unassigned__' : raw;
    },
    []
  );

  useEffect(() => {
    const cancelThreadDrag = () => {
      const wasActive = Boolean(threadDragCandidateRef.current?.active);
      threadDragCandidateRef.current = null;
      draggingConvIdRef.current = null;
      if (wasActive) {
        suppressConvClickUntilRef.current = Date.now() + 250;
      }
      setDraggingConvId(null);
      setDragTargetProjectId(null);
      setThreadDragGhost(null);
    };

    const handlePointerMove = (e: PointerEvent) => {
      const cand = threadDragCandidateRef.current;
      if (!cand) return;
      if (!cand.active) {
        const dx = e.clientX - cand.startX;
        const dy = e.clientY - cand.startY;
        if (Math.hypot(dx, dy) < 6) return;
        cand.active = true;
        draggingConvIdRef.current = cand.convId;
        setDraggingConvId(cand.convId);
        setDragOver(false);
        try {
          window.getSelection()?.removeAllRanges();
        } catch {
          // ignore selection clear errors
        }
      }
      setThreadDragGhost({
        convId: cand.convId,
        title: cand.title,
        x: e.clientX,
        y: e.clientY,
      });
      const target = resolveThreadDropTargetAt(e.clientX, e.clientY);
      setDragTargetProjectId((prev) => (prev === target ? prev : target));
    };

    const handlePointerUp = (e: PointerEvent) => {
      const cand = threadDragCandidateRef.current;
      if (!cand) return;
      if (cand.active) {
        const target = resolveThreadDropTargetAt(e.clientX, e.clientY);
        suppressConvClickUntilRef.current = Date.now() + 250;
        if (cand.agentId) {
          const current = projectOfAgentRef.current(cand.agentId);
          // dropped on "Agents": out of its project (owner 12-18: one agent, one project - this frees it)
          if (target === '__unassigned__' || target === '__agents__') {
            if (current) removeAgentFromProjectRef.current(cand.agentId);
            cancelThreadDrag();
            return;
          }
          // an agent dropped on a project: the same "add an agent" window, the agent already picked
          // (a grant of access is the person's choice of rights, so it is confirmed there, never silent)
          const proj = target ? chatProjectsRef.current.find((p) => p.id === target) : null;
          if (proj && current && current.id !== proj.id) {
            // already working in another project: said plainly, nothing is changed
            setError(tx('addAgentToProjectDialog.in_other_project_hint', { name: current.name }));
          } else if (proj && !current) {
            setAddAgentPreselect(cand.agentId);
            setAddAgentProject({ id: proj.id, name: proj.name });
          }
          cancelThreadDrag();
          return;
        }
        // a chat dropped on "Agents" is no move (that place is for agents only)
        if (target && target !== '__agents__') {
          dropConvIntoProject(cand.convId, target === '__unassigned__' ? null : target);
          return;
        }
      }
      cancelThreadDrag();
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && threadDragCandidateRef.current) {
        cancelThreadDrag();
      }
    };

    window.addEventListener('pointermove', handlePointerMove, { passive: true });
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', cancelThreadDrag);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', cancelThreadDrag);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [dropConvIntoProject, resolveThreadDropTargetAt]);

  const startThreadPointerDrag = useCallback(
    (e: React.PointerEvent, conv: ConversationSummary) => {
      if (e.button !== 0) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest('[data-no-thread-drag="true"], input, textarea')) return;
      threadDragCandidateRef.current = {
        convId: conv.id,
        title: conv.title,
        startX: e.clientX,
        startY: e.clientY,
        active: false,
      };
    },
    []
  );

  // an agent row drags the same way a chat row does (owner 12-16: agents like chats, dragged into projects)
  const startAgentPointerDrag = useCallback((e: React.PointerEvent, agentId: string, title: string) => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('[data-no-thread-drag="true"], input, textarea')) return;
    threadDragCandidateRef.current = {
      convId: `agent:${agentId}`,
      title,
      agentId,
      startX: e.clientX,
      startY: e.clientY,
      active: false,
    };
  }, []);

  const renderConversationRow = (
    conv: ConversationSummary,
    opts?: { nested?: boolean }
  ) => {
    const nested = Boolean(opts?.nested);
    const active = !activeAgent && selectedConv?.id === conv.id;
    const isPinned = isConvPinned(conv);
    const convProjectId = getConvProjectId(conv);
    const convProject = convProjectId
      ? chatProjects.find((p) => p.id === convProjectId) || null
      : null;
    const isDragging = draggingConvId === conv.id;
    const shareSummary = computeShareSummaryForResource(
      'conversation',
      conv.id,
      cloudShares,
      conv.share_summary
    );
    const shareRecipientsText = shareSummary?.recipients
      ?.slice(0, 2)
      .map((r) => (r.label.includes('@') ? r.label.split('@')[0] : r.label))
      .join(', ');
    const shareExtraCount =
      shareSummary && shareSummary.recipients.length > 2
        ? shareSummary.recipients.length - 2
        : 0;
    const chInfo = classifyConversationChannel(
      conv as Partial<ConversationSummary> & Record<string, unknown>
    );
    const tooltip = [
      originPhrase(chInfo.kind, chInfo.name),
      conv.updated_at ? formatIsoShort(conv.updated_at) : '',
      convProject && !nested && !selectedProjectId ? `${tx('conversationsView.project')} ${convProject.name}` : '',
      shareSummary?.shared
        ? `${tx('conversationsView.shared')}${shareRecipientsText ? `: ${shareRecipientsText}${shareExtraCount > 0 ? ` +${shareExtraCount}` : ''}` : ''}`
        : '',
    ]
      .filter(Boolean)
      .join(' · ');

    return (
      <SidebarItemRow
        key={conv.id}
        testId={`conversation-row-${conv.id}`}
        nested={nested}
        active={active}
        dragging={isDragging}
        title={conv.title}
        tooltip={tooltip}
        icon={SURFACE_ICON[chInfo.kind] || <MessageSquare className="h-3.5 w-3.5 text-muted shrink-0" />}
        hoverTime={conv.updated_at ? formatIsoShort(conv.updated_at) : undefined}
        pinned={isPinned}
        onTogglePin={() => void handleTogglePinConversation(conv)}
        shared={Boolean(shareSummary?.shared)}
        sharedTestId={`conv-shared-badge-${conv.id}`}
        onPointerDown={(e) => startThreadPointerDrag(e, conv)}
        onSelect={() => {
          if (Date.now() < suppressConvClickUntilRef.current) return;
          setActiveAgentId(null);
          setSelectedConv(conv);
          setDrawerOpen(false);
        }}
        onRename={(nextTitle) => void handleRenameConversation(conv.id, nextTitle)}
        onShare={() =>
          setShareModalTarget({
            resource_type: 'conversation',
            resource_id: conv.id,
            resource_label: conv.title,
            subtitle: tx('conversationsView.chat_history'),
          })
        }
        shareTestId={`conv-share-btn-${conv.id}`}
        projects={chatProjects.map((p) => ({ id: p.id, name: p.name }))}
        currentProjectId={convProjectId}
        onAssignProject={(pid) => void handleAssignConversationProject(conv.id, pid)}
        onCreateProject={() => setCreatingProject(true)}
        onDelete={() => void handleDeleteConversation(conv.id)}
        deleteLabel={t('chat.delete')}
        deleteConfirmText={tx('conversationsView.delete_chat')}
        deleteConfirmActionLabel={tx('conversationsView.delete')}
        deleteTestId={`conv-delete-btn-${conv.id}`}
      />
    );
  };

  // SSoT: when viewing an external / cloud / terminal / MCP agent (not a local Desktop tab),
  // stay right here in ConversationsView and replace the regular prompt composer with RemoteAgentSteeringBar.
  const observedRemoteAgent = useMemo(
    () =>
      activeAgent
        ? null
        : resolveObservedRemoteAgent(
            selectedConv,
            live?.agents ?? [],
            localMachineCtx,
            enableLocalCoding ? agentSessions : [],
            live?.pendingConfirmations ?? [],
            cloudShares
          ),
    [activeAgent, selectedConv, live?.agents, live?.pendingConfirmations, localMachineCtx, enableLocalCoding, agentSessions, cloudShares]
  );

  // SSoT: single canonical title for the currently open chat / remote agent across
  // left sidebar, chat topbar/breadcrumbs, right inspector sidebar, and shared-user views.
  const canonicalSelectedConvTitle = useMemo(() => {
    if (!selectedConv) return '';
    const liveRow = conversations.find((c) => c.id === selectedConv.id);
    const mergedConv = liveRow
      ? { ...selectedConv, title: liveRow.title || selectedConv.title }
      : selectedConv;
    const shareId = String((mergedConv as unknown as { share_id?: string }).share_id || '').trim();
    const incomingShare = cloudShares.find(
      (s) =>
        s.direction === 'incoming' &&
        !['revoked', 'declined', 'expired'].includes(String(s.status || '')) &&
        ((shareId && s.id === shareId) ||
          (s.resource_type === 'conversation' && s.resource_id === mergedConv.id))
    );
    return resolveCanonicalConversationTitle(mergedConv, {
      observedAgentName: observedRemoteAgent?.name ?? null,
      shareResourceLabel: incomingShare?.resource_label ?? null,
      fallbackTitle: '',
    });
  }, [selectedConv, conversations, cloudShares, observedRemoteAgent?.name]);

  // SSoT: single canonical title for the active local Desktop agent so LocalAgentPane's
  // topbar, breadcrumbs, right inspector sidebar, and share modal always match the left sidebar
  // and cross-device gateway labels (/v1/agents/live-sessions).
  const displayActiveAgent = useMemo(() => {
    if (!activeAgent) return null;
    const cloudId = agentCloudId(activeAgent);
    const keys = [
      cloudId,
      activeAgent.remoteSessionId,
      activeAgent.activeRunId,
      activeAgent.conversationId,
      activeAgent.id,
    ].filter((v): v is string => Boolean(v && v.trim()));
    const matchedLive = (live?.agents ?? []).find((a) => {
      const sid = (a.id || '').trim();
      const cid = ((a as { conversation_id?: string }).conversation_id || '').trim();
      return keys.some((k) => {
        if (k === sid || (cid && k === cid)) return true;
        const tail = k.split('-').pop() || '';
        return tail.length >= 8 && (sid.endsWith(tail) || (cid && cid.endsWith(tail)));
      });
    });
    const linkedConvTitle = activeAgent.conversationId
      ? conversations.find((c) => c.id === activeAgent.conversationId)?.title ?? null
      : null;
    const pendingLabel = getPendingAgentRename(
      cloudId,
      activeAgent.remoteSessionId,
      activeAgent.activeRunId,
      activeAgent.conversationId,
      activeAgent.id
    );
    const canonicalTitle = resolveCanonicalAgentName(matchedLive, {
      pendingLabel,
      localTitle: activeAgent.title || null,
      conversationTitle: linkedConvTitle || activeAgent.project?.name || null,
      fallbackId: activeAgent.title || activeAgent.project?.name || 'Agent',
    }).trim();
    if (!canonicalTitle || canonicalTitle === activeAgent.title) return activeAgent;
    return { ...activeAgent, title: canonicalTitle };
  }, [activeAgent, live?.agents, conversations]);

  const [sessionMetricsRev, setSessionMetricsRev] = useState(0);
  useEffect(() => {
    void hydratePersistedSessionMetrics();
    return subscribeSessionMetrics(() => setSessionMetricsRev((v) => v + 1));
  }, []);

  const activeAgentServerUsageFallback = useMemo(() => {
    if (!activeAgent) return null;
    const cloudId = agentCloudId(activeAgent);
    const keys = [
      cloudId,
      activeAgent.remoteSessionId,
      activeAgent.activeRunId,
      activeAgent.conversationId,
      activeAgent.id,
    ].filter((v): v is string => Boolean(v && v.trim()));
    const matchedLive = (live?.agents ?? []).find((a) => {
      const sid = (a.id || '').trim();
      const cid = ((a as { conversation_id?: string }).conversation_id || '').trim();
      return keys.some((k) => {
        if (k === sid || (cid && k === cid)) return true;
        const tail = k.split('-').pop() || '';
        return tail.length >= 8 && (sid.endsWith(tail) || (cid && cid.endsWith(tail)));
      });
    });
    const linkedConv = activeAgent.conversationId
      ? conversations.find((c) => c.id === activeAgent.conversationId) ?? null
      : null;
    return mergeSessionUsageFallbacks(
      extractUsageFallbackFromObject(matchedLive),
      extractUsageFallbackFromObject(linkedConv),
      getPersistedSessionUsage(...keys)
    );
  }, [activeAgent, live?.agents, conversations, sessionMetricsRev]);

  const activeAgentCloudComposer = useMemo<CloudComposerSnapshot | null>(() => {
    if (!activeAgent) return null;
    const cloudId = agentCloudId(activeAgent);
    const keys = [
      cloudId,
      activeAgent.remoteSessionId,
      activeAgent.activeRunId,
      activeAgent.conversationId,
      activeAgent.id,
    ].filter((v): v is string => Boolean(v && v.trim()));
    const matchedLive = (live?.agents ?? []).find((a) => {
      const sid = (a.id || '').trim();
      const cid = ((a as { conversation_id?: string }).conversation_id || '').trim();
      return keys.some((k) => {
        if (k === sid || (cid && k === cid)) return true;
        const tail = k.split('-').pop() || '';
        return tail.length >= 8 && (sid.endsWith(tail) || (cid && cid.endsWith(tail)));
      });
    });
    if (!matchedLive) return null;
    return {
      sessionIds: [matchedLive.id, ...keys],
      mode: matchedLive.mode ?? null,
      modelTier: matchedLive.model_tier ?? null,
      workingModel: matchedLive.working_model ?? null,
      roomId: matchedLive.tandem?.room_id ?? null,
      roomName: matchedLive.tandem?.room_name ?? matchedLive.roomName ?? null,
      roomRole: matchedLive.tandem?.role ?? null,
      access: matchedLive.access ?? null,
      isSharedFromOther: isSharedLiveAgent(matchedLive),
    };
  }, [activeAgent, live?.agents]);

  const activeChatComposerScopeKey = useMemo(() => {
    if (observedRemoteAgent?.sessionId) return `agent:${observedRemoteAgent.sessionId}`;
    if (selectedConv?.id) return `chat:${selectedConv.id}`;
    return 'chat:new';
  }, [observedRemoteAgent?.sessionId, selectedConv?.id]);

  useEffect(() => {
    void hydrateComposerPrefsFromLocalDb(activeChatComposerScopeKey);
    return subscribeComposerPrefs((changedKey) => {
      if (changedKey === activeChatComposerScopeKey) {
        setComposerPrefsRev((v) => v + 1);
      }
    });
  }, [activeChatComposerScopeKey]);

  const refreshSidebarOrchestraRooms = useCallback(async () => {
    if (isPreviewRuntime()) return;
    try {
      const res = await fetchOrchestraRooms();
      if (Array.isArray(res.rooms)) {
        setSidebarOrchestraRooms(res.rooms);
      }
    } catch {
      // non-fatal: keep existing rooms snapshot
    }
  }, []);

  const selectedConvAccess = useMemo(
    () => (selectedConv ? parseResourceAccess(selectedConv) : null),
    [selectedConv]
  );

  const resolvedChatComposer = useMemo(
    () =>
      resolveComposerSessionSettings({
        scopeKey: activeChatComposerScopeKey,
        cloud: observedRemoteAgent
          ? {
              sessionIds: [observedRemoteAgent.sessionId, selectedConv?.id],
              mode: observedRemoteAgent.mode ?? null,
              modelTier: observedRemoteAgent.modelTier ?? null,
              workingModel: observedRemoteAgent.workingModel ?? null,
              roomId: observedRemoteAgent.roomId ?? null,
              roomName: observedRemoteAgent.roomName ?? null,
              roomRole: observedRemoteAgent.roomRole ?? null,
              access: observedRemoteAgent.access ?? selectedConvAccess,
              isSharedFromOther: observedRemoteAgent.isSharedFromOther,
            }
          : {
              sessionIds: selectedConv?.id ? [selectedConv.id] : [],
              access: selectedConvAccess,
              isSharedFromOther: Boolean(selectedConvAccess && isAccessSharedIn(selectedConvAccess)),
            },
        rooms: sidebarOrchestraRooms,
        defaults: {
          agentMode: effectiveSettings.default_agent_mode,
          noAsking: composerNoAsking,
          modelTier: effectiveSettings.default_model_tier,
        },
      }),
    [
      activeChatComposerScopeKey,
      composerPrefsRev,
      observedRemoteAgent,
      selectedConv?.id,
      selectedConvAccess,
      sidebarOrchestraRooms,
      effectiveSettings.default_agent_mode,
      effectiveSettings.default_model_tier,
      composerNoAsking,
    ]
  );

  // Incoming shared chat with view-only right: honors canonical server `access` capabilities
  // (which already reconcile per-element scope overrides over parent project scope), with
  // fallback to element-level then project-level shares/access.
  const isSharedViewOnlyConv = useMemo(() => {
    if (!selectedConv?.id || observedRemoteAgent) return false;
    const rawAccess = (selectedConv as unknown as { access?: unknown }).access;
    const hasExplicitAccess = Boolean(
      rawAccess && typeof rawAccess === 'object' && !Array.isArray(rawAccess)
    );
    const convAccess = parseResourceAccess(selectedConv);
    if (convAccess) {
      if (isAccessSharedIn(convAccess)) {
        return !hasAccessCapability(convAccess, 'write', false);
      }
      if (hasExplicitAccess && convAccess.kind === 'own' && !selectedConvOwnerId) {
        return false;
      }
    }
    const rawConv = selectedConv as unknown as { owner_id?: string; my_role?: string; my_right?: string };
    const role = String(rawConv.my_right || rawConv.my_role || '').trim().toLowerCase();
    if (role === 'view' || role === 'viewer' || role === 'read') return true;
    if (role === 'work' || role === 'editor' || role === 'decide' || role === 'decider' || role === 'manage' || role === 'manager' || role === 'owner') {
      return false;
    }
    const convPid = getConvProjectId(selectedConv);
    const activeIncoming = cloudShares.filter(
      (s) =>
        s.direction === 'incoming' &&
        !['revoked', 'declined', 'expired'].includes(String(s.status || ''))
    );
    const elementShares = activeIncoming.filter(
      (s) => s.resource_type === 'conversation' && s.resource_id === selectedConv.id
    );
    if (elementShares.length > 0) {
      return !elementShares.some((s) => hasAccessCapability({ right: s.right }, 'write', false));
    }
    if (convPid) {
      const parentProj = chatProjects.find((p) => p.id === convPid);
      const projAccess = parentProj ? parseResourceAccess(parentProj) : undefined;
      if (projAccess && isAccessSharedIn(projAccess)) {
        return !hasAccessCapability(projAccess, 'write', false);
      }
      const projectShares = activeIncoming.filter(
        (s) => s.resource_type === 'project' && s.resource_id === convPid
      );
      if (projectShares.length > 0) {
        return !projectShares.some((s) => hasAccessCapability({ right: s.right }, 'write', false));
      }
    }
    return false;
  }, [selectedConv, selectedConvOwnerId, observedRemoteAgent, cloudShares, chatProjects, getConvProjectId]);

  // Live streaming/fallback polling for observed remote / CLI / cloud agents (#12):
  // when Realtime Chat Sync v1 SSE (Channel A + B) is healthy, skip aggressive 2.5s polling
  // and fall back to incremental catch-up only when SSE is disconnected/reconnecting.
  useEffect(() => {
    if (!observedRemoteAgent || !selectedConv?.id || isPreviewRuntime()) return;
    const convId = selectedConv.id;
    const ownerId = observedRemoteAgent.ownerId;
    const isActive = observedRemoteAgent.state === 'work' || observedRemoteAgent.state === 'wait';
    const intervalMs = isActive ? 2500 : observedRemoteAgent.isLive ? 7000 : 0;
    if (!intervalMs) return;
    const timer = window.setInterval(() => {
      if (latestConvIdRef.current !== convId) return;
      if (realtimeSync.isRealtimeHealthy() && realtimeSync.getChannelBState() === 'connected') {
        return;
      }
      void loadMessages(convId, { ownerId, silent: true });
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [
    observedRemoteAgent?.sessionId,
    observedRemoteAgent?.state,
    observedRemoteAgent?.isLive,
    observedRemoteAgent?.ownerId,
    selectedConv?.id,
    loadMessages,
  ]);

  useEffect(() => {
    if (!observedRemoteAgent || !selectedConv?.id || isPreviewRuntime()) return;
    if (!observedRemoteAgent.step && !observedRemoteAgent.task && !observedRemoteAgent.question) return;
    void loadMessages(selectedConv.id, { ownerId: observedRemoteAgent.ownerId, silent: true });
  }, [
    observedRemoteAgent?.sessionId,
    observedRemoteAgent?.state,
    observedRemoteAgent?.step,
    observedRemoteAgent?.question,
    selectedConv?.id,
    loadMessages,
  ]);

  // one agent card, the same in the Agents section and inside a project's folder (owner 12-16: the agents in a
  // project keep their card - its look and what it can do - and stand apart from the chats around them)
  type OtherAgent = {
    id: string;
    name: string;
    agent: RichLiveAgent;
    location: SessionLocationInfo;
    active?: boolean;
  };

  const renderAgentCard = (sess: AgentSessionRuntimeState, opts: { inProject?: boolean } = {}) => {
    const inProject = Boolean(opts.inProject);
    const isActive = activeAgentId === sess.id;
    const cloudId = agentCloudId(sess);
    const agentResourceId = cloudId || sess.id;
    const agentShareSummary = cloudId
      ? computeShareSummaryForResource('agent', cloudId, cloudShares)
      : null;
    const status: SidebarItemStatus = sess.pendingConfirm
      ? 'wait'
      : sess.running
        ? 'work'
        : 'idle';
    const tooltip = [
      sess.project
        ? `${tx('sidebar.local_folder_badge')}: ${sess.project.name}`
        : tx('sidebar.cloud_agent_badge'),
      agentShareSummary?.shared
        ? `${tx('conversationsView.shared')}: ${agentShareSummary.recipients.map((r) => r.label).join(', ')}`
        : '',
    ]
      .filter(Boolean)
      .join(' · ');

    return (
      <SidebarItemRow
        key={sess.id}
        testId={inProject ? `project-agent-item-${sess.id}` : `agent-session-item-${sess.id}`}
        nested={inProject}
        active={isActive}
        title={sess.title}
        tooltip={tooltip}
        icon={
          sess.project ? (
            <FolderCode className="h-3.5 w-3.5 text-primary shrink-0" />
          ) : (
            <Cloud className="h-3.5 w-3.5 text-primary shrink-0" />
          )
        }
        hoverTime={sess.updatedAt ? formatIsoShort(sess.updatedAt) : undefined}
        shared={Boolean(agentShareSummary?.shared)}
        status={status}
        onPointerDown={(e) => startAgentPointerDrag(e, agentResourceId, sess.title)}
        onSelect={() => {
          if (Date.now() < suppressConvClickUntilRef.current) return;
          setActiveAgentId(sess.id);
          if (sess.project) onSelectProject?.(sess.project);
          setDrawerOpen(false);
        }}
        onRename={(nextTitle) =>
          updateAgentSession(sess.id, (prev) => ({
            ...prev,
            title: nextTitle,
            updatedAt: new Date().toISOString(),
          }))
        }
        onShare={
          cloudId
            ? () =>
                setShareModalTarget({
                  resource_type: 'agent',
                  resource_id: cloudId,
                  resource_label: sess.title,
                  subtitle: sess.project?.name || tx('conversationsView.webbee_code_agent'),
                })
            : undefined
        }
        shareDisabledReason={
          !cloudId ? tx('conversationsView.agent_sync_required_for_share') : undefined
        }
        shareTestId={`agent-share-btn-${sess.id}`}
        onDelete={() => handleCloseAgentSession(sess.id)}
        deleteLabel={t('machine.close_tab')}
        deleteConfirmText={tx('conversationsView.close_agent')}
        deleteConfirmActionLabel={tx('conversationsView.remove')}
        deleteTestId={`agent-delete-btn-${sess.id}`}
      />
    );
  };

  const renderOtherAgentCard = (o: OtherAgent, opts: { inProject?: boolean } = {}) => {
    const isLocalMachine = Boolean(o.location.isLocal);
    const status: SidebarItemStatus =
      o.agent.state === 'work' || o.agent.state === 'wait' || o.agent.state === 'fail'
        ? o.agent.state
        : 'idle';
    const updatedIso =
      typeof o.agent.updatedAt === 'number' && Number.isFinite(o.agent.updatedAt)
        ? new Date(o.agent.updatedAt > 1e12 ? o.agent.updatedAt : o.agent.updatedAt * 1000).toISOString()
        : undefined;
    const tip = [
      isLocalMachine
        ? tx('sidebar.local_folder_badge')
        : tx('sidebar.cloud_agent_badge'),
      o.agent.projectInfo?.name || o.agent.project || '',
      o.agent.device?.name || o.agent.device?.host || '',
      o.agent.step || o.agent.task || o.agent.summary || '',
    ]
      .filter(Boolean)
      .join(' · ');

    return (
      <SidebarItemRow
        key={`other_${o.id}`}
        testId={opts.inProject ? `project-agent-other-${o.id}` : `agent-other-${o.id}`}
        nested={Boolean(opts.inProject)}
        active={Boolean(o.active)}
        title={o.name}
        tooltip={tip}
        icon={
          isLocalMachine ? (
            <FolderCode className="h-3.5 w-3.5 text-primary shrink-0" />
          ) : (
            <Cloud className="h-3.5 w-3.5 text-primary shrink-0" />
          )
        }
        hoverTime={updatedIso ? formatIsoShort(updatedIso) : undefined}
        status={status}
        onPointerDown={(e) => startAgentPointerDrag(e, o.id, o.name)}
        onSelect={() => {
          if (Date.now() < suppressConvClickUntilRef.current) return;
          openLiveAgentById(o.id);
        }}
      />
    );
  };

  // a project's agents for its folder: the ones on this computer as their full cards, the rest (local CLI/MCP, cloud, shared)
  // enriched from GET /v1/agents/live-sessions via LiveAgentCard — including live sessions bound by `project_id`
  // (critical for incoming shared projects where the recipient does not own the project's agent shares).
  const agentsOfProject = (projectId: string): { local: AgentSessionRuntimeState[]; others: OtherAgent[] } => {
    const shares = agentSharesOfProject(projectId);
    // an agent of this computer put here before the cloud knew it (joinProject) is in the project already
    const joining = (a: AgentSessionRuntimeState) => a.joinProject?.id === projectId;
    const liveInProject = (live?.agents ?? []).filter(
      (g) =>
        !isPersonalWebbeeChat(g) &&
        !isNonAgentSharedLiveEntry(g) &&
        g.project_id === projectId &&
        g.id !== projectId
    );
    if (!shares.length && !liveInProject.length && !(enableLocalCoding && agentSessions.some(joining))) {
      return { local: [], others: [] };
    }
    const granted = new Set<string>([
      ...shares.map((sh) => sh.grantee_id),
      ...liveInProject.map((g) => g.id),
    ]);
    const idsOf = (a: AgentSessionRuntimeState) => [a.remoteSessionId, a.id, a.activeRunId, agentCloudId(a)].filter(Boolean) as string[];
    const local = enableLocalCoding ? agentSessions.filter((a) => joining(a) || idsOf(a).some((id) => granted.has(id))) : [];
    const localIds = new Set(local.flatMap(idsOf));
    const openId = activeAgentId || selectedConv?.id || '';
    const openTail = openId ? openId.split('-').pop() || openId : '';
    const liveById = new Map((live?.agents ?? []).map((g) => [g.id, g]));
    const seenOtherIds = new Set<string>();
    const others: OtherAgent[] = [];
    for (const sh of shares) {
      if (localIds.has(sh.grantee_id) || seenOtherIds.has(sh.grantee_id)) continue;
      seenOtherIds.add(sh.grantee_id);
      const liveAgent = liveById.get(sh.grantee_id);
      const fallbackName = (sh.grantee_label || sh.grantee_id).replace(/@.*/, '');
      const agentRecord: RichLiveAgent = liveAgent || {
        id: sh.grantee_id,
        name: fallbackName,
        state: 'idle',
        category: sh.grantee_id.startsWith('mcp-') ? 'mcp' : 'cloud',
        surface: sh.grantee_id.startsWith('mcp-') ? 'mcp' : 'cloud',
      };
      const location = classifyAgentLocation(agentRecord, localMachineCtx);
      const active = Boolean(
        openId && (sh.grantee_id === openId || (openTail.length >= 8 && sh.grantee_id.endsWith(openTail)))
      );
      others.push({
        id: sh.grantee_id,
        name: agentRecord.name || agentRecord.title || fallbackName,
        agent: agentRecord,
        location,
        active,
      });
    }
    for (const g of liveInProject) {
      if (!g.id || localIds.has(g.id) || seenOtherIds.has(g.id)) continue;
      seenOtherIds.add(g.id);
      const location = classifyAgentLocation(g, localMachineCtx);
      const active = Boolean(
        openId && (g.id === openId || (openTail.length >= 8 && g.id.endsWith(openTail)))
      );
      others.push({
        id: g.id,
        name: g.name || g.title || agentDisplayName(g) || g.id,
        agent: g,
        location,
        active,
      });
    }
    return { local, others };
  };

  // the agents in no project - strictly split into local (on this computer) vs cloud/other machines via SSoT
  const unassignedAgents = (): {
    local: AgentSessionRuntimeState[];
    localOthers: OtherAgent[];
    cloudOthers: OtherAgent[];
    others: OtherAgent[];
    any: boolean;
  } => {
    const validProjectIds = new Set(chatProjects.map((p) => p.id));
    const inSomeProject = new Set(chatProjects.flatMap((p) => agentSharesOfProject(p.id).map((sh) => sh.grantee_id)));
    const localTabIds = new Set<string>();
    for (const a of enableLocalCoding ? agentSessions : []) {
      for (const id of [a.remoteSessionId, a.id, a.activeRunId, agentCloudId(a)]) {
        if (id) localTabIds.add(id);
      }
    }
    const q = search.trim().toLowerCase();
    const openId = activeAgentId || selectedConv?.id || '';
    const openTail = openId ? openId.split('-').pop() || openId : '';
    const stateRank: Record<string, number> = { wait: 0, fail: 1, work: 2, idle: 3 };

    const allOthers: OtherAgent[] = [];
    const seen = new Set<string>();
    for (const g of live?.agents ?? []) {
      if (!g.id || seen.has(g.id) || localTabIds.has(g.id)) continue;
      if (isNonAgentSharedLiveEntry(g) || validProjectIds.has(g.id)) continue;
      // Personal 1-on-1 Webbee chats (desktop/web/telegram/ios, even with access.kind='own') are not separate agents; real mcp/terminal/desktop/shared agents always stay
      if (isPersonalWebbeeChat(g)) continue;
      seen.add(g.id);
      const location = classifyAgentLocation(g, localMachineCtx);
      const displayName = (g.name || g.title || agentDisplayName(g) || g.id).trim();
      if (q) {
        const hay = [
          displayName,
          g.projectInfo?.name,
          g.project,
          g.task,
          g.step,
          g.summary,
          g.tandem?.room_name,
          g.roomName,
          g.device?.name,
          g.device?.host,
          location.category,
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) continue;
      }
      const active = Boolean(openId && (g.id === openId || (openTail.length >= 8 && g.id.endsWith(openTail))));
      allOthers.push({ id: g.id, name: displayName, agent: g, location, active });
    }
    allOthers.sort(
      (a, b) =>
        (stateRank[a.agent.state] ?? 3) - (stateRank[b.agent.state] ?? 3) ||
        (b.agent.updatedAt ?? 0) - (a.agent.updatedAt ?? 0)
    );

    const local = filteredAgentSessions.filter(
      (a) =>
        !(a.joinProject && chatProjects.some((p) => p.id === a.joinProject?.id)) &&
        ![a.remoteSessionId, a.id, a.activeRunId, agentCloudId(a)].some((id) => id && inSomeProject.has(id))
    );
    const unassignedOthers = allOthers.filter(
      (o) => !inSomeProject.has(o.id) && !(o.agent.project_id && validProjectIds.has(o.agent.project_id))
    );
    const localOthers = unassignedOthers.filter((o) => o.location.isLocal);
    const cloudOthers = unassignedOthers.filter((o) => !o.location.isLocal);
    return {
      local,
      localOthers,
      cloudOthers,
      others: unassignedOthers,
      any: filteredAgentSessions.length + allOthers.length > 0,
    };
  };

  // Opening a project's Dashboard shows ProjectHome on the right canvas without filtering or hiding the left sidebar.
  const closeProject = () => {
    setSelectedProjectId(null);
    setActiveAgentId(null);
    setSelectedConv(null);
    setProjectHomeTab('overview');
    setHighlightedRoutineId(null);
  };

  const routinesByProject = useMemo<Record<string, AutomationItem[]>>(() => {
    const map: Record<string, AutomationItem[]> = {};
    const validIds = new Set(chatProjects.map((p) => p.id));
    const byLowerName = new Map<string, string>();
    for (const p of chatProjects) {
      const norm = p.name.trim().toLowerCase();
      if (norm && !byLowerName.has(norm)) byLowerName.set(norm, p.id);
    }
    const assignedMap = wsLayout?.prefs.automationProjectMap ?? {};
    for (const auto of sidebarAutomations) {
      const id = String((auto as unknown as Record<string, unknown>).id || '').trim();
      if (!id) continue;
      const rec = auto as unknown as Record<string, unknown>;
      const rawPid = typeof rec.project_id === 'string' ? rec.project_id.trim() : '';
      const parsed = parseRoutineDisplay(auto);
      const embeddedPid = parsed.embeddedProjectName
        ? byLowerName.get(parsed.embeddedProjectName.trim().toLowerCase()) || ''
        : '';
      const candidate = assignedMap[id] || rawPid || embeddedPid;
      if (candidate && validIds.has(candidate)) {
        if (!map[candidate]) map[candidate] = [];
        map[candidate].push(auto);
      }
    }
    return map;
  }, [chatProjects, sidebarAutomations, wsLayout?.prefs.automationProjectMap]);

  const openRoutineCreator = useCallback((projectId?: string | null, presetId?: RoutinePresetId) => {
    setRoutineModalState({
      open: true,
      projectId: projectId ?? null,
      presetId,
    });
  }, []);

  const handleRoutineCreated = useCallback(
    (result: CreateRoutineResult) => {
      const createdId = String((result.item as unknown as Record<string, unknown>).id || '').trim();
      setSidebarAutomations((prev) => [
        result.item,
        ...prev.filter((a) => String((a as unknown as Record<string, unknown>).id || '') !== createdId),
      ]);
      if (wsLayout && createdId) {
        wsLayout.setPrefs((prev) => {
          const nextMap = { ...prev.automationProjectMap };
          if (result.projectId) {
            nextMap[createdId] = result.projectId;
          } else {
            delete nextMap[createdId];
          }
          const withMap = { ...prev, automationProjectMap: nextMap };
          return result.projectId
            ? ensureProjectAndGroupOpen(withMap, result.projectId, 'automation')
            : withMap;
        });
      }
      if (result.projectId) {
        setActiveAgentId(null);
        setSelectedConv(null);
        setSelectedProjectId(result.projectId);
        setProjectHomeTab('routines');
        setHighlightedRoutineId(createdId || null);
      }
    },
    [wsLayout]
  );

  const handleToggleRoutinePause = useCallback(
    async (automationId: string, currentlyPaused: boolean) => {
      const nextStatus: 'active' | 'paused' = currentlyPaused ? 'active' : 'paused';
      // Local-first: toggle status immediately in UI (0 ms), sync to gateway in background
      setSidebarAutomations((prev) =>
        prev.map((a) =>
          String((a as unknown as Record<string, unknown>).id || '') === automationId
            ? ({ ...a, status: nextStatus, updated_at: new Date().toISOString() } as AutomationItem)
            : a
        )
      );
      if (isPreviewRuntime()) return;
      if (getLocalMutationOwner()) {
        enqueueLocalMutation({
          kind: 'routine_pause',
          automationId,
          currentlyPaused,
          nextStatus,
        });
        return;
      }
      await toggleRoutinePauseOnBackend(automationId, currentlyPaused).catch(() => {});
    },
    []
  );

  const handleDeleteRoutine = useCallback(
    async (automationId: string) => {
      // Local-first: remove immediately in UI (0 ms), sync DELETE to gateway in background
      setSidebarAutomations((prev) =>
        prev.filter((a) => String((a as unknown as Record<string, unknown>).id || '') !== automationId)
      );
      if (wsLayout) {
        wsLayout.setPrefs((prev) => {
          if (!prev.automationProjectMap[automationId]) return prev;
          const nextMap = { ...prev.automationProjectMap };
          delete nextMap[automationId];
          return { ...prev, automationProjectMap: nextMap };
        });
      }
      setHighlightedRoutineId((prev) => (prev === automationId ? null : prev));
      if (isPreviewRuntime()) return;
      if (getLocalMutationOwner()) {
        enqueueLocalMutation({
          kind: 'routine_delete',
          automationId,
        });
        return;
      }
      await deleteRoutineOnBackend(automationId).catch(() => {});
    },
    [wsLayout]
  );

  // A project chosen in the sidebar with no chat and no agent open: its co-working dashboard fills the centre
  const projectHome =
    !lockedChatProjectId && !activeAgent && !selectedConv && selectedProjectId
      ? chatProjects.find((p) => p.id === selectedProjectId) || null
      : null;

  // Canonical 5-section Sidebar Vlad v4 projection (Chats, Agents, Projects, Automations, Orchestra — no Files)
  const workspaceSelection = useMemo<WorkspaceSelection | null>(() => {
    if (activeAgent) {
      const cloudId = agentCloudId(activeAgent);
      const pid = projectOfAgent(cloudId || activeAgent.id)?.id ?? null;
      const altIds = Array.from(
        new Set(
          [
            activeAgent.id,
            activeAgent.remoteSessionId,
            activeAgent.activeRunId,
            activeAgent.conversationId,
            cloudId,
          ]
            .map((v) => (typeof v === 'string' ? v.trim() : ''))
            .filter(Boolean)
        )
      );
      return { kind: 'agent', id: activeAgent.id, altIds, projectId: pid };
    }
    if (projectHome) {
      return { kind: 'project_board', id: projectHome.id, projectId: projectHome.id };
    }
    if (selectedConv) {
      if (observedRemoteAgent) {
        const pid = observedRemoteAgent.projectId || getConvProjectId(selectedConv) || null;
        const altIds = Array.from(
          new Set(
            [observedRemoteAgent.sessionId, selectedConv.id]
              .map((v) => (typeof v === 'string' ? v.trim() : ''))
              .filter(Boolean)
          )
        );
        return { kind: 'agent', id: observedRemoteAgent.sessionId, altIds, projectId: pid };
      }
      const pid = getConvProjectId(selectedConv) || null;
      return { kind: 'chat', id: selectedConv.id, projectId: pid };
    }
    return null;
  }, [activeAgent, projectHome, selectedConv, observedRemoteAgent, projectOfAgent, getConvProjectId]);

  const workspaceAgentProjectMap = useMemo<Record<string, string>>(() => {
    const map: Record<string, string> = {};
    for (const s of enableLocalCoding ? agentSessions : []) {
      const p = projectOfAgent(agentCloudId(s) || s.id);
      if (p) {
        map[s.id] = p.id;
        const cid = agentCloudId(s);
        if (cid) map[cid] = p.id;
      }
    }
    for (const proj of chatProjects) {
      for (const sh of agentSharesOfProject(proj.id)) {
        if (sh.grantee_id) map[sh.grantee_id] = proj.id;
      }
    }
    return map;
  }, [enableLocalCoding, agentSessions, chatProjects, projectOfAgent, agentSharesOfProject]);

  const chatProjectIds = useMemo(() => chatProjects.map((p) => p.id), [chatProjects]);
  const projectsMembersMap = useProjectsMembersMap(chatProjectIds, cloudShares.length);

  const workspaceProjectMemberCounts = useMemo<Record<string, number>>(() => {
    const counts: Record<string, number> = {};
    for (const proj of chatProjects) {
      const roster = projectsMembersMap[proj.id];
      if (roster) {
        const canonicalCount = countSharedProjectParticipants(roster);
        if (canonicalCount > 0) {
          counts[proj.id] = canonicalCount;
        }
        continue;
      }
      const shareSummary = computeShareSummaryForResource('project', proj.id, cloudShares);
      const allShares = (shareSummary?.recipients ?? []).length;
      const declared = proj.shared ? Math.max(1, proj.member_count || 1) : 0;
      const total = Math.max(allShares > 0 ? allShares + 1 : 0, declared);
      if (total > 0) counts[proj.id] = total;
    }
    return counts;
  }, [chatProjects, projectsMembersMap, cloudShares]);

  const workspaceSidebarModel = useMemo(() => {
    if (!wsLayout) return null;
    const streamingIds = sending && selectedConv?.id ? new Set([selectedConv.id]) : undefined;
    return buildWorkspaceSidebarModel({
      projects: chatProjects,
      conversations,
      localAgents: enableLocalCoding ? agentSessions : [],
      liveAgents: live?.agents ?? [],
      shares: cloudShares,
      automations: sidebarAutomations,
      orchestraRooms: sidebarOrchestraRooms,
      conversationProjectMap: convProjectMap,
      agentProjectMap: workspaceAgentProjectMap,
      projectMemberCounts: workspaceProjectMemberCounts,
      streamingConversationIds: streamingIds,
      draftItemIds,
      selection: workspaceSelection,
      prefs: wsLayout.prefs,
      localMachineContext: localMachineCtx,
      currentUserId: shell?.user?.user_id || shell?.user?.imperal_id || null,
    });
  }, [
    wsLayout,
    chatProjects,
    conversations,
    linkedLocalConvIds,
    enableLocalCoding,
    agentSessions,
    live?.agents,
    cloudShares,
    sidebarAutomations,
    sidebarOrchestraRooms,
    convProjectMap,
    workspaceAgentProjectMap,
    workspaceProjectMemberCounts,
    sending,
    selectedConv?.id,
    draftItemIds,
    workspaceSelection,
    localMachineCtx,
    shell?.user?.user_id,
    shell?.user?.imperal_id,
  ]);

  const pairableWorkspaceAgents = useMemo<PairableAgentOption[]>(() => {
    const seen = new Set<string>();
    const out: PairableAgentOption[] = [];
    for (const s of enableLocalCoding ? agentSessions : []) {
      const id = `local-agent-${s.id}`;
      if (seen.has(id)) continue;
      seen.add(id);
      const proj = projectOfAgent(agentCloudId(s) || s.id);
      out.push({
        id,
        name: s.title || s.project?.name || 'Workspace agent',
        role: `${proj ? proj.name : s.project?.name || 'Local'} · Workspace agent`,
        icon: 'agent',
      });
    }
    for (const ag of live?.agents ?? []) {
      const rec = ag as unknown as Record<string, unknown>;
      const rawId =
        (typeof ag.id === 'string' && ag.id) ||
        (typeof rec.session_id === 'string' && rec.session_id) ||
        (typeof rec.conversation_id === 'string' && rec.conversation_id) ||
        '';
      if (!rawId) continue;
      const id = `live-agent-${rawId}`;
      if (seen.has(id)) continue;
      seen.add(id);
      const projId = workspaceAgentProjectMap[rawId];
      const projName = projId ? chatProjects.find((p) => p.id === projId)?.name : null;
      const displayName =
        (typeof rec.label === 'string' && rec.label.trim()) ||
        (typeof rec.title === 'string' && rec.title.trim()) ||
        (typeof rec.name === 'string' && rec.name.trim()) ||
        rawId;
      out.push({
        id,
        name: displayName,
        role: `${projName || (ag.locality === 'local' ? 'Local' : 'Cloud')} · Workspace agent`,
        icon: 'agent',
      });
    }
    return out;
  }, [
    enableLocalCoding,
    agentSessions,
    live?.agents,
    projectOfAgent,
    workspaceAgentProjectMap,
    chatProjects,
  ]);

  const getWorkspaceProjectMembers = useCallback(
    (projectId: string): WorkspaceAccessMember[] => {
      const roster = projectsMembersMap[projectId];
      if (roster && roster.members.length > 0) {
        return roster.members.map((m, idx) => {
          const cleanLabel = m.label.trim() || (m.kind === 'agent' ? 'Agent' : 'Member');
          const roleText = m.kind === 'agent'
            ? `${tx('workspace.sidebar.kind_agent')} · ${projectMemberRoleLabel(m.role)}`
            : projectMemberRoleLabel(m.role);
          return {
            id: m.share_id || `${m.kind}:${cleanLabel}:${idx}`,
            name: m.is_you ? `${cleanLabel} (${tx('projectHome.you')})` : cleanLabel,
            role: roleText,
            initials: cleanLabel.slice(0, 2).toUpperCase(),
          };
        });
      }
      const summary = computeShareSummaryForResource('project', projectId, cloudShares);
      return (summary?.recipients ?? []).map((r) => ({
        id: r.id,
        name: r.label,
        role: r.kind === 'agent'
          ? `${tx('workspace.sidebar.kind_agent')} · ${projectMemberRoleLabel(r.right || 'member')}`
          : r.right ? projectMemberRoleLabel(r.right) : undefined,
        initials: r.label.slice(0, 2).toUpperCase(),
      }));
    },
    [projectsMembersMap, cloudShares]
  );

  const handleWorkspaceSelectItem = useCallback(
    (item: WorkspaceSidebarItem) => {
      const effectiveKind = item.backingKind ?? item.kind;
      if (wsLayout && item.resultSignature) {
        wsLayout.setPrefs((prev) =>
          markItemSignatureSeen(prev, item.kind, item.id, item.resultSignature)
        );
      }
      const goNav = (nav: NavSection) =>
        onNavigate ? onNavigate(nav) : shell?.setActiveNav?.(nav);
      if (effectiveKind === 'chat') {
        const targetId = item.entityId || item.id;
        const found = conversationsRef.current.find((c) => c.id === targetId);
        if (found) {
          setActiveAgentId(null);
          setSelectedConv(found);
          setDrawerOpen(false);
        }
        goNav('conversation');
        return;
      }
      if (effectiveKind === 'agent') {
        openLiveAgentById(item.entityId || item.id);
        goNav('conversation');
        return;
      }
      if (effectiveKind === 'automation') {
        if (item.projectId) {
          setActiveAgentId(null);
          setSelectedConv(null);
          setSelectedProjectId(item.projectId);
          setProjectHomeTab('routines');
          setHighlightedRoutineId(item.entityId || item.id);
          goNav('conversation');
          return;
        }
        goNav('automations');
        return;
      }
      if (effectiveKind === 'orchestra') {
        goNav('agents');
      }
    },
    [wsLayout, onNavigate, shell, openLiveAgentById]
  );

  const handleWorkspaceAssignItemToProject = useCallback(
    (kind: WorkspaceItemKind, id: string, projectId: string | null) => {
      if (kind === 'chat') {
        void handleAssignConversationProject(id, projectId);
        return;
      }
      if (kind === 'agent') {
        if (projectId) {
          const proj = chatProjectsRef.current.find((p) => p.id === projectId);
          if (proj) {
            setAddAgentPreselect(id);
            setAddAgentProject(proj);
          }
        } else {
          removeAgentFromProject(id);
        }
        return;
      }
      if (wsLayout && kind === 'automation') {
        wsLayout.setPrefs((prev) => {
          const next = { ...prev.automationProjectMap };
          if (projectId) next[id] = projectId;
          else delete next[id];
          return { ...prev, automationProjectMap: next };
        });
        return;
      }
      if (wsLayout && kind === 'orchestra') {
        wsLayout.setPrefs((prev) => {
          const next = { ...prev.orchestraProjectMap };
          if (projectId) next[id] = projectId;
          else delete next[id];
          return { ...prev, orchestraProjectMap: next };
        });
      }
    },
    [handleAssignConversationProject, removeAgentFromProject, wsLayout]
  );

  const [socialShareOpen, setSocialShareOpen] = useState(false);

  const chatMetricKeys = useMemo(() => {
    const selectedId = selectedConv?.id?.trim() || '';
    const matchedLiveForConv = selectedId
      ? (live?.agents ?? []).find((a) => {
          const sid = (a.id || '').trim();
          const cid = ((a as { conversation_id?: string }).conversation_id || '').trim();
          if (sid === selectedId || (cid && cid === selectedId)) return true;
          const tail = selectedId.split('-').pop() || '';
          return tail.length >= 8 && (sid.endsWith(tail) || (cid && cid.endsWith(tail)));
        }) ?? null
      : null;
    return [selectedId, matchedLiveForConv?.id, observedRemoteAgent?.sessionId].filter(
      (v): v is string => Boolean(v && v.trim())
    );
  }, [selectedConv?.id, live?.agents, observedRemoteAgent?.sessionId]);

  const chatMetrics = useMemo(() => {
    const selectedId = selectedConv?.id?.trim() || '';
    const liveConvRow = selectedId
      ? conversations.find((c) => c.id === selectedId) ?? null
      : null;
    const matchedLiveForConv = selectedId
      ? (live?.agents ?? []).find((a) => {
          const sid = (a.id || '').trim();
          const cid = ((a as { conversation_id?: string }).conversation_id || '').trim();
          if (sid === selectedId || (cid && cid === selectedId)) return true;
          const tail = selectedId.split('-').pop() || '';
          return tail.length >= 8 && (sid.endsWith(tail) || (cid && cid.endsWith(tail)));
        }) ?? null
      : null;
    const mergedFallback = mergeSessionUsageFallbacks(
      extractUsageFallbackFromObject(selectedConv),
      extractUsageFallbackFromObject(liveConvRow),
      extractUsageFallbackFromObject(matchedLiveForConv),
      observedRemoteAgent?.usage
        ? extractUsageFallbackFromObject({ usage: observedRemoteAgent.usage })
        : null,
      typeof turnCreditsUsed === 'number' && turnCreditsUsed > 0
        ? { credits: turnCreditsUsed }
        : null,
      getPersistedSessionUsage(...chatMetricKeys)
    );
    return computeChatSessionMetrics(messages, liveActivities.length, mergedFallback);
  }, [
    messages,
    liveActivities.length,
    turnCreditsUsed,
    observedRemoteAgent?.usage,
    selectedConv,
    conversations,
    live?.agents,
    chatMetricKeys,
    sessionMetricsRev,
  ]);
  useEffect(() => {
    if (!chatMetrics.hasData || chatMetricKeys.length === 0) return;
    recordPersistedSessionUsage(chatMetricKeys, snapshotToUsageFallback(chatMetrics));
  }, [chatMetricKeys, chatMetrics]);
  const chatUsageMetrics = useMemo(
    () => toWorkspaceUsageMetrics(chatMetrics),
    [chatMetrics]
  );
  const chatMetricLabels = useMemo(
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
  // aggregates generated Webbee PDFs/images/audio, message attachments, and Unified File Bus items (chat + project).
  const [chatBusFiles, setChatBusFiles] = useState<FileRef[]>([]);
  const [chatProjectBusFiles, setChatProjectBusFiles] = useState<FileRef[]>([]);
  const [activeFileViewer, setActiveFileViewer] = useState<DesktopFileItem | null>(null);
  const activeConvIdForFiles = selectedConv?.id?.trim() || '';
  const activeProjectIdForFiles = (currentChatProjectId || '').trim();
  useEffect(() => {
    let cancelled = false;
    if (!activeConvIdForFiles || isPreviewRuntime() || isDraftConversationId(activeConvIdForFiles)) {
      setChatBusFiles([]);
      return;
    }
    void listBusFiles({ conversation_id: activeConvIdForFiles, limit: 100 })
      .then((res) => {
        if (!cancelled) {
          setChatBusFiles(res.ok && Array.isArray(res.files) ? res.files : []);
        }
      })
      .catch(() => {
        if (!cancelled) setChatBusFiles([]);
      });
    return () => {
      cancelled = true;
    };
  }, [activeConvIdForFiles, messages.length]);

  useEffect(() => {
    let cancelled = false;
    if (!activeProjectIdForFiles || isPreviewRuntime()) {
      setChatProjectBusFiles([]);
      return;
    }
    void listBusFiles({ project_id: activeProjectIdForFiles, limit: 100 })
      .then((res) => {
        if (!cancelled) {
          setChatProjectBusFiles(res.ok && Array.isArray(res.files) ? res.files : []);
        }
      })
      .catch(() => {
        if (!cancelled) setChatProjectBusFiles([]);
      });
    return () => {
      cancelled = true;
    };
  }, [activeProjectIdForFiles, messages.length]);

  const chatSidebarFiles = useMemo(
    () =>
      collectDesktopChatFiles({
        messages,
        busFiles: chatBusFiles,
        projectFiles: chatProjectBusFiles,
      }),
    [messages, chatBusFiles, chatProjectBusFiles]
  );

  const handleAskWebbeeToEditFile = useCallback((file: DesktopFileItem) => {
    setActiveFileViewer(null);
    const promptPrefix =
      file.kind === 'image'
        ? `Edit or regenerate the image "${file.name}"`
        : `Update the file "${file.relPath || file.name}"`;
    setDraftText((prev) => (prev.trim() ? `${prev.trim()}\n${promptPrefix}: ` : `${promptPrefix}: `));
  }, []);

  const handleEditOrRegenerateImage = useCallback((img: ChatInlineImageItem) => {
    const promptPrefix = buildImageRevisePrompt(img);
    setDraftText((prev) => (prev.trim() ? `${prev.trim()}\n${promptPrefix}` : promptPrefix));
  }, []);

  const handleAskWebbeeAboutPage = useCallback((url: string) => {
    const clean = url.trim();
    if (!clean) return;
    const promptPrefix = `Inspect and help with this page: ${clean}`;
    setDraftText((prev) => (prev.trim() ? `${prev.trim()}\n${promptPrefix}\n` : `${promptPrefix}\n`));
  }, []);

  useEffect(() => {
    const recent = liveActivities.slice(-16).map((item) => {
      const rec = item as unknown as Record<string, unknown>;
      return {
        kind: typeof rec.kind === 'string' ? rec.kind : undefined,
        tool:
          typeof rec.tool === 'string'
            ? rec.tool
            : typeof rec.name === 'string'
              ? rec.name
              : undefined,
        summary: typeof rec.summary === 'string' ? rec.summary : undefined,
        text: typeof rec.text === 'string' ? rec.text : undefined,
        details: typeof rec.details === 'string' ? rec.details : undefined,
        status: typeof rec.status === 'string' ? rec.status : undefined,
      };
    });
    syncAgentBrowserFromActivities({
      sessionId: selectedConv?.id ?? null,
      running: sending,
      activities: recent,
      agentName: 'Webbee',
    });
  }, [selectedConv?.id, sending, liveActivities]);

  // Port 4173 Chat Outline, Cloud-Synced Pinned Messages/Excerpts & Selection Toolbar (100% native OS scroll)
  const [feedScrollEl, setFeedScrollEl] = useState<HTMLDivElement | null>(null);
  const [flashedMsgId, setFlashedMsgId] = useState<string | null>(null);
  const [pinsRevision, setPinsRevision] = useState<number>(() => getChatPinsRevision());
  useEffect(() => subscribeChatPins(() => setPinsRevision(getChatPinsRevision())), []);
  const activeConvIdForPins = selectedConv?.id || '';
  const pinnedMsgIds = useMemo(
    () => (activeConvIdForPins ? getPinnedMessageIds(activeConvIdForPins) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [activeConvIdForPins, pinsRevision]
  );
  const pinnedExcerpts = useMemo(
    () => (activeConvIdForPins ? getPinnedExcerpts(activeConvIdForPins) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [activeConvIdForPins, pinsRevision]
  );
  const togglePinMessage = useCallback(
    (pinId: string) => {
      if (!activeConvIdForPins || !pinId) return;
      togglePinnedMessage(activeConvIdForPins, pinId);
    },
    [activeConvIdForPins]
  );
  const handlePinSelectionExcerpt = useCallback(
    (payload: ChatSelectionPayload) => {
      if (!activeConvIdForPins || !payload.text.trim()) return;
      addPinnedExcerpt(activeConvIdForPins, {
        messageId: payload.messageId,
        author: payload.author,
        text: payload.text,
      });
    },
    [activeConvIdForPins]
  );
  useEffect(() => {
    if (!feedScrollEl || !activeConvIdForPins) return;
    const onPinCodeBlock = (ev: Event) => {
      const ce = ev as CustomEvent<{
        code?: string;
        lang?: string;
        filename?: string;
        pinned?: boolean;
      }>;
      const detail = ce.detail;
      if (!detail || !detail.code) return;
      const target = ev.target instanceof HTMLElement ? ev.target : null;
      const msgEl = target?.closest<HTMLElement>('[data-chat-msg-id]');
      const messageId = msgEl?.dataset.chatMsgId || '';
      const langPrefix = detail.filename
        ? `${detail.lang || 'Code'} · ${detail.filename}: `
        : detail.lang
          ? `${detail.lang}: `
          : '';
      const preview = `${langPrefix}${detail.code.replace(/\s+/g, ' ').trim()}`.slice(0, 240);
      if (detail.pinned) {
        addPinnedExcerpt(activeConvIdForPins, {
          id: `excerpt:code:${messageId || 'msg'}:${Date.now()}`,
          messageId,
          author: detail.lang || 'Code',
          text: preview,
        });
      } else {
        removePinnedExcerptByMatch(activeConvIdForPins, messageId, preview);
      }
    };
    feedScrollEl.addEventListener('webbee:pin-code-block', onPinCodeBlock);
    return () => feedScrollEl.removeEventListener('webbee:pin-code-block', onPinCodeBlock);
  }, [activeConvIdForPins, feedScrollEl]);

  const handleQuoteSelection = useCallback((payload: ChatSelectionPayload) => {
    const clean = String(payload.text || '').replace(/\s+/g, ' ').trim();
    if (!clean) return;
    const formatted = `«${clean}»\n`;
    setDraftText((prev) => {
      if (!prev) return formatted;
      return prev.endsWith('\n') ? `${prev}${formatted}` : `${prev}\n${formatted}`;
    });
    window.requestAnimationFrame(() => {
      const ta = composerTextareaRef.current;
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
  }, []);
  const chatOutlineSections = useMemo<ChatOutlineSection[]>(() => {
    if (messages.length === 0) return [];
    return buildChatOutlineSections(messages, (iso) => formatMessageTime(iso) || undefined);
  }, [messages]);
  const chatPinnedItems = useMemo<ChatPinnedItem[]>(() => {
    if (!selectedConv || (pinnedMsgIds.length === 0 && pinnedExcerpts.length === 0)) return [];
    const byId = new Map(messages.map((m, idx) => [m.id || `msg_${idx}`, m]));
    const items: ChatPinnedItem[] = [];
    for (const id of pinnedMsgIds) {
      const m = byId.get(id);
      if (!m) continue;
      items.push({
        id,
        messageId: id,
        author: m.role === 'user' ? 'You' : 'Webbee',
        ...(m.created_at ? { time: formatMessageTime(m.created_at) } : {}),
        text: (m.content || '').replace(/\s+/g, ' ').trim().slice(0, 180),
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
  }, [messages, pinnedExcerpts, pinnedMsgIds, selectedConv]);
  const virtualJumpOffsetRef = useRef<((targetId: string) => number | null) | null>(null);
  const [pinnedJumpMsgId, setPinnedJumpMsgId] = useState<string | null>(null);
  const prefetchedMediaIdsRef = useRef<Set<string>>(new Set());
  const handlePauseMediaDataPlane = useCallback((paused: boolean) => {
    void setMediaDataPlanePaused(paused);
  }, []);

  const handleJumpToMessage = useCallback(
    (msgId: string) => {
      const flash = () => {
        setFlashedMsgId(msgId);
        window.setTimeout(() => {
          setFlashedMsgId((cur) => (cur === msgId ? null : cur));
        }, 1450);
      };
      if (scrollToChatMessage(feedScrollRef.current, msgId, 76)) {
        flash();
        return;
      }
      // Virtualized off-screen message: force-mount it and scroll to its estimated offset, then refine.
      setPinnedJumpMsgId(msgId);
      const scrollEl = feedScrollRef.current;
      const offsetY = virtualJumpOffsetRef.current?.(msgId);
      if (scrollEl && typeof offsetY === 'number') {
        scrollEl.scrollTop = Math.max(0, offsetY - 76);
      }
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          if (scrollToChatMessage(feedScrollRef.current, msgId, 76)) {
            flash();
          }
          window.setTimeout(() => {
            setPinnedJumpMsgId((cur) => (cur === msgId ? null : cur));
          }, 1600);
        });
      });
    },
    []
  );
  useEffect(() => {
    if (feedScrollRef.current && feedScrollRef.current !== feedScrollEl) {
      setFeedScrollEl(feedScrollRef.current);
    }
  }, [selectedConv?.id, activeAgentId, wsLayout, messages.length, feedScrollEl]);

  return (
    <div className="flex h-full min-h-0 w-full pane-app overflow-hidden relative">
      {/* Desktop 4-Zone Shell: Portal canonical Sidebar Vlad v4 (5 sections without Files) into Zone 2 */}
      {wsLayout?.sidebarHostEl && !lockedChatProjectId && workspaceSidebarModel &&
        createPortal(
          <DesktopWorkspaceSidebar
            model={workspaceSidebarModel}
            selection={workspaceSelection}
            prefs={wsLayout.prefs}
            onUpdatePrefs={wsLayout.setPrefs}
            onStartNew={() => {
              if (onNavigate) onNavigate('conversation');
              else shell?.setActiveNav?.('conversation');
              startNewChat();
            }}
            onCreateChat={(projectId) => {
              if (onNavigate) onNavigate('conversation');
              else shell?.setActiveNav?.('conversation');
              if (projectId) {
                const proj = chatProjectsRef.current.find((p) => p.id === projectId);
                setSelectedProjectId(projectId);
                setActiveAgentId(null);
                void handleCreateNewChat(
                  proj ? tx('conversationsView.chat', { name: proj.name }) : undefined,
                  projectId
                );
              } else {
                startNewChat();
              }
            }}
            onCreateAgent={(projectId) => {
              if (onNavigate) onNavigate('conversation');
              else shell?.setActiveNav?.('conversation');
              if (projectId) {
                const proj = chatProjectsRef.current.find((p) => p.id === projectId);
                if (proj && enableLocalCoding) handleDeployAgentInChatProject(proj);
                else if (proj) setAddAgentProject(proj);
              } else {
                handleDeployNewAgent();
              }
            }}
            onCreateProject={() => setCreatingProject(true)}
            onCreateAutomation={(projectId) => openRoutineCreator(projectId ?? null)}
            onCreateOrchestra={() => {
              if (onNavigate) onNavigate('agents');
              else shell?.setActiveNav?.('agents');
            }}
            onSelectItem={handleWorkspaceSelectItem}
            onOpenProjectBoard={(projectId) => {
              if (onNavigate) onNavigate('conversation');
              else shell?.setActiveNav?.('conversation');
              setActiveAgentId(null);
              setSelectedConv(null);
              setSelectedProjectId(projectId);
              setProjectHomeTab('overview');
              setHighlightedRoutineId(null);
              if (selectedRoomId === 'agents') setSelectedRoomId('all');
            }}
            onRenameProject={(projectId, nextName) => void handleRenameChatProject(projectId, nextName)}
            onRenameItem={(item, nextTitle) => {
              const effectiveKind = item.backingKind ?? item.kind;
              if (effectiveKind === 'chat') {
                void handleRenameConversation(item.entityId || item.id, nextTitle);
              } else if (effectiveKind === 'agent') {
                const targetId = item.entityId || item.id;
                const existing = agentSessionsRef.current.find((s) => s.id === targetId);
                updateAgentSession(targetId, (s) => ({
                  ...s,
                  title: nextTitle,
                  updatedAt: new Date().toISOString(),
                }));
                const cloudSid = existing ? agentCloudId(existing) : (item.cloudId || null);
                if (cloudSid && !isPreviewRuntime()) {
                  if (getLocalMutationOwner()) {
                    enqueueLocalMutation({
                      kind: 'agent_rename',
                      sessionId: cloudSid,
                      label: nextTitle,
                    });
                  } else {
                    const syncPromise = isTauriEnvironment()
                      ? invokeCommand('set_agent_session_label', {
                          session_id: cloudSid,
                          label: nextTitle,
                        })
                      : api.setAgentSessionLabel(cloudSid, nextTitle);
                    void Promise.resolve(syncPromise)
                      .then(() => {
                        void live?.refresh?.();
                      })
                      .catch(() => {});
                  }
                }
              }
            }}
            onDeleteProject={(projectId) => void handleDeleteChatProject(projectId)}
            onDeleteItem={(item) => {
              const effectiveKind = item.backingKind ?? item.kind;
              if (effectiveKind === 'chat') {
                void handleDeleteConversation(item.entityId || item.id);
              } else if (effectiveKind === 'agent') {
                handleCloseAgentSession(item.entityId || item.id);
              } else if (effectiveKind === 'automation') {
                void handleDeleteRoutine(item.entityId || item.id);
              }
            }}
            onShareProject={(projectId) => {
              const proj = chatProjectsRef.current.find((p) => p.id === projectId);
              if (proj) setShareModalTarget(projectShareTarget(proj));
            }}
            onShareItem={(item) => {
              const effectiveKind = item.backingKind ?? item.kind;
              if (effectiveKind === 'chat') {
                setShareModalTarget({
                  resource_type: 'conversation',
                  resource_id: item.entityId || item.id,
                  resource_label: item.title,
                  subtitle: tx('conversationsView.chat_history'),
                });
              } else if (effectiveKind === 'agent') {
                const rawId = item.entityId || item.id;
                const localSess = agentSessionsRef.current.find((s) => s.id === rawId);
                const resolvedCloudId = localSess
                  ? agentCloudId(localSess)
                  : item.cloudId !== undefined
                    ? item.cloudId
                    : isLocalOnlyAgentId(rawId)
                      ? null
                      : rawId;
                if (!resolvedCloudId) {
                  setError(tx('conversationsView.agent_sync_required_for_share'));
                  return;
                }
                setShareModalTarget({
                  resource_type: 'agent',
                  resource_id: resolvedCloudId,
                  resource_label: item.title,
                  subtitle: tx('conversationsView.webbee_code_agent'),
                });
              }
            }}
            onAssignItemToProject={handleWorkspaceAssignItemToProject}
            getProjectMembers={getWorkspaceProjectMembers}
          />,
          wsLayout.sidebarHostEl
        )}
      {/* Floating ghost pill when dragging a conversation thread across sidebar projects */}
      {threadDragGhost && (
        <div
          data-testid="thread-drag-ghost"
          className="pointer-events-none fixed z-[90] flex items-center gap-2 max-w-[230px] rounded-xl border border-primary/70 pane-glass px-2.5 py-1.5 shadow-xl text-xs text-body"
          style={{
            left: `${threadDragGhost.x + 14}px`,
            top: `${threadDragGhost.y - 16}px`,
          }}
        >
          <MessageSquare className="h-3.5 w-3.5 text-primary shrink-0" />
          <span className="truncate font-medium">{threadDragGhost.title}</span>
          {dragTargetProjectId && (
            <span className="shrink-0 rounded-md bg-primary/15 px-1.5 py-0.5 text-2xs font-medium text-primary max-w-[96px] truncate">
              {dragTargetProjectId === '__unassigned__'
                ? tx('conversationsView.unassigned')
                : chatProjects.find((p) => p.id === dragTargetProjectId)?.name || ''}
            </span>
          )}
        </div>
      )}
      {/* Mobile Drawer Backdrop */}
      {drawerOpen && (
        <div
          className="fixed inset-0 z-30 scrim backdrop-blur-[2px] lg:hidden"
          aria-hidden="true"
          onClick={() => setDrawerOpen(false)}
        />
      )}
      {/* Left Conversation History Rail (mobile/standalone fallback; Desktop mounts into WorkspaceShell Zone 2) */}
      {!wsLayout && (
      <aside
        data-testid="conversations-sidebar-drawer"
        className={`${
 lockedChatProjectId
 ? 'hidden'
 : drawerOpen
 ? 'fixed inset-y-0 left-0 z-40 flex w-[min(84vw,18.5rem)] max-w-full shadow-2xl imp-mobile-drawer'
 : leftSidebarCollapsed
 ? 'hidden'
 : 'hidden lg:flex relative'
 } shrink-0 flex-col border-r border-hair pane-panel min-h-0 overflow-x-hidden`}
        style={drawerOpen ? undefined : { width: historyWidth }}
        aria-label={t('nav.conversation')}
      >
        <div className="h-14 px-3 border-b divide-hairline flex items-center justify-between gap-1.5 shrink-0">
          <div className="flex-1 min-w-0">
            {/* One universal entry: opens a lightweight cloud agent immediately; attaching a folder upgrades it to full local mode */}
            <span data-testid="conversations-start-new-btn" className="block">
              <KitButton
                id="conversations-start-new-btn"
                label={t('start.new')}
                icon="Plus"
                variant="primary"
                fullWidth
                onPress={startNewChat}
              />
            </span>
          </div>
          {!lockedChatProjectId && (
            <span className="shrink-0">
              <IconButton
                data-testid="chat-search-toggle"
                variant="secondary"
                label={searchOpen ? tx('conversationsView.close_search') : t('chat.search')}
                icon={<Search className="h-3.5 w-3.5" />}
                pressed={searchOpen}
                className={`field-soft-btn${!searchOpen && searchActive ? ' text-primary' : ''}`}
                aria-expanded={searchOpen}
                aria-controls="chat-search-panel"
                onClick={() => {
                  if (searchOpen) closeSearch();
                  else {
                    setSearchOpen(true);
                    requestAnimationFrame(() => searchFieldRef.current?.focus());
                  }
                }}
              />
            </span>
          )}
          {listFailed && <IconButton
            variant="secondary"
            size="sm"
            label={t('chat.refresh')}
            icon={<RefreshCw className={`h-3.5 w-3.5 ${loadingList ? 'animate-spin' : ''}`} />}
            onClick={() => loadConversations()}
            disabled={loadingList}
            className="shrink-0"
          />}
          {drawerOpen && (
            <IconButton
              variant="secondary"
              size="sm"
              label={t('apps.close')}
              icon={<X className="h-3.5 w-3.5" />}
              onClick={() => setDrawerOpen(false)}
              className="lg:hidden shrink-0"
            />
          )}
        </div>

        {(searchOpen || lockedChatProjectId) && (
        <div
          id="chat-search-panel"
          className="relative z-20"
        >
        <div className="px-3 py-2 border-b divide-hairline flex flex-col gap-2">
          {/* one field: the search, and the source filter inside it on the right (owner 12-16) */}
          <div ref={surfaceMenuRef} className="relative" data-testid="channels-filter-bar">
            <div data-size="sm" className="control-base field-soft flex items-center gap-2">
              <Search className="h-3.5 w-3.5 text-muted shrink-0" />
              <Input
                bare
                size="sm"
                type="text"
                ref={searchFieldRef}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape' && !lockedChatProjectId) closeSearch();
                }}
                placeholder={t('chat.search')}
                className="flex-1 min-w-0"
              />
              {!lockedChatProjectId && (
                <KitMenu
                  open={surfaceMenuOpen}
                  onOpenChange={setSurfaceMenuOpen}
                  label={t('chat.rooms')}
                  align="end"
                  className="w-64"
                  trigger={(props) => (
                    <Button
                      {...props}
                      variant="ghost"
                      size="xs"
                      data-testid="surface-filter-btn"
                      title={tx('conversationsView.show_chats_from_one_place')}
                      aria-label={t('chat.rooms')}
                      className={`shrink-0 max-w-[50%] ${selectedRoomId !== 'all' ? 'text-primary' : ''}`}
                      trailing={<ListFilter className="h-3.5 w-3.5 shrink-0" />}
                    >
                      {selectedRoomId !== 'all' && (
                        <span className="truncate text-2xs font-medium px-0.5">
                          {filterRooms.find((r) => r.id === selectedRoomId)?.name || t('chat.all_rooms')}
                        </span>
                      )}
                    </Button>
                  )}
                  items={[
                    {
                      label: t('chat.all_rooms'),
                      icon: <Hash className="h-3 w-3 text-primary shrink-0" />,
                      shortcut: String(conversations.length + localAgentCount),
                      selected: selectedRoomId === 'all',
                      onSelect: () => setSelectedRoomId('all'),
                    },
                    ...filterRooms.map((room) => ({
                      label: room.name,
                      icon: SURFACE_ICON[room.kind] || <MessageSquare className="h-3 w-3 text-muted shrink-0" />,
                      shortcut: String(room.conversation_count),
                      selected: selectedRoomId === room.id,
                      onSelect: () => setSelectedRoomId(room.id),
                    })),
                  ]}
                />
              )}
              {!lockedChatProjectId && (
                <IconButton
                  size="xs"
                  label={tx('conversationsView.close_search')}
                  icon={<X className="h-3.5 w-3.5" />}
                  onClick={closeSearch}
                  className="shrink-0"
                />
              )}
            </div>
          </div>
          {!lockedChatProjectId && (
            <div className="flex items-center gap-1 flex-wrap" data-testid="sidebar-date-filter-bar">
              {(['all', 'today', 'week', 'month'] as DateRangeFilter[]).map((key) => (
                <button
                  key={key}
                  type="button"
                  data-testid={`sidebar-date-filter-${key}`}
                  aria-pressed={dateFilter === key}
                  onClick={() => setDateFilter(key)}
                  className={`sidebar-date-pill ${dateFilter === key ? 'sidebar-date-pill-active' : ''}`}
                >
                  {tx(`sidebar.date_filter.${key}`)}
                </button>
              ))}
            </div>
          )}
        </div>
        </div>
        )}

        <div className="flex-1 overflow-y-auto px-2 pb-2 flex flex-col">
          {/* Chat Projects (create, work in, group conversations) */}
          <div className={`${lockedChatProjectId ? 'hidden' : ''} ${sidebarSectionClass}`} data-testid="chat-projects-section">
            <SidebarSectionHeader
              icon={<Folder />}
              title={tx('conversationsView.projects')}
              open={projectsOpen}
              onToggle={toggleProjects}
              // healthy = quiet: the badge shows only when projects are not in the cloud (owner 12-13: no noise)
              badge={
                projectsSyncMode && projectsSyncMode !== 'cloud' ? (
                  <CloudSyncBadge
                    mode={projectsSyncMode}
                    error={projectsSyncError}
                    compact
                    what={tx('cloudSyncBadge.what.projects')}
                    onRetry={() => void syncProjectsFromCloud()}
                    testId="chat-projects-local-badge"
                  />
                ) : undefined
              }
              action={{
                label: tx('conversationsView.new_2'),
                title: tx('conversationsView.create_a_project_to_group'),
                testId: 'chat-new-project-btn',
                onClick: () => setCreatingProject(true),
              }}
            />
            {projectsOpen && (<>
            {/* a new project is made in its own window with its folder (NewProjectDialog, owner 12-18) */}
            {chatProjects.length === 0 && !creatingProject && (
              <EmptyActions
                compact
                testId="chat-projects-empty"
                hint={tx('conversationsView.a_project_brings_chats_agents')}
                actions={[
                  {
                    label: tx('conversationsView.create_project'),
                    icon: <FolderPlus />,
                    onClick: () => setCreatingProject(true),
                  },
                ]}
              />
            )}
            {chatProjects.length > 0 && (
              <div className="flex flex-col gap-1" data-testid="chat-projects-tree">
                {chatProjects.map((proj) => {
                  const projectConvs = conversationsByProject[proj.id] || [];
                  const projAgents = agentsOfProject(proj.id);
                  const isProjActive = Boolean(projectHome && projectHome.id === proj.id);
                  const isExpanded =
                    search.trim().length > 0
                      ? projectConvs.length > 0 || Boolean(expandedProjects[proj.id])
                      : expandedProjects[proj.id] ?? true;
                  const isDropTarget = dragTargetProjectId === proj.id;
                  const projShareSummary = computeShareSummaryForResource(
                    'project',
                    proj.id,
                    cloudShares
                  );
                  const isProjShared = Boolean(proj.shared || projShareSummary?.shared);
                  const projShareCount = Math.max(
                    projShareSummary?.count || 0,
                    proj.shared ? Math.max(1, (proj.member_count || 1) - 1) : 0
                  );
                  return (
                    <div
                      key={proj.id}
                      data-testid={`chat-project-item-${proj.id}`}
                      data-thread-drop-target={proj.id}
                      // no box around a project (Vlad v4, owner 12-18): the row itself shows hover and choice
                      className={`rounded-lg transition-colors ${isDropTarget ? 'drop-target' : ''}`}
                    >
                      {/* Unified project row: single click only expands/collapses, Dashboard icon opens project space, double-click renames */}
                      <SidebarProjectRow
                        id={proj.id}
                        name={proj.name}
                        active={isProjActive}
                        expanded={isExpanded}
                        dropTarget={isDropTarget}
                        shared={isProjShared}
                        sharedCount={projShareCount}
                        sharedTitle={
                          projShareSummary?.recipients?.length
                            ? `${tx('conversationsView.shared_project')}: ${projShareSummary.recipients.map((r) => r.label).join(', ')}`
                            : undefined
                        }
                        pendingCloud={proj.pending_cloud}
                        cloudSynced={!proj.pending_cloud && projectsSyncMode === 'cloud'}
                        onToggle={() => setExpandedProjects((prev) => ({ ...prev, [proj.id]: !isExpanded }))}
                        onOpenDashboard={() => {
                          setExpandedProjects((prev) => ({ ...prev, [proj.id]: true }));
                          setActiveAgentId(null);
                          setSelectedConv(null);
                          setSelectedProjectId(proj.id);
                          if (selectedRoomId === 'agents') setSelectedRoomId('all');
                        }}
                        onNewChat={() => {
                          setExpandedProjects((prev) => ({ ...prev, [proj.id]: true }));
                          setSelectedProjectId(proj.id);
                          setActiveAgentId(null);
                          void handleCreateNewChat(tx('conversationsView.chat', { name: proj.name }), proj.id);
                        }}
                        onNewAgent={enableLocalCoding ? () => handleDeployAgentInChatProject(proj) : () => setAddAgentProject(proj)}
                        onAddExisting={() => setAddAgentProject(proj)}
                        onShare={() => setShareModalTarget(projectShareTarget(proj))}
                        onRename={(name) => void handleRenameChatProject(proj.id, name)}
                        onDelete={() => void handleDeleteChatProject(proj.id)}
                      />

                      {/* Tree Branch: Unified Agents (local folder + cloud) inside this Project */}
                      {isExpanded && (
                        <div
                          data-testid={`chat-project-branch-${proj.id}`}
                          className="pl-6 pb-1 flex flex-col gap-0.5"
                        >
                          {(projAgents.local.length > 0 || projAgents.others.length > 0 || projectConvs.length > 0) && (
                            <div data-testid={`chat-project-agents-${proj.id}`} className="flex flex-col gap-0.5 pt-1">
                              {projAgents.local.map((sess) => renderAgentCard(sess, { inProject: true }))}
                              {projAgents.others.map((o) => renderOtherAgentCard(o, { inProject: true }))}
                              {projectConvs.map((conv) => renderConversationRow(conv, { nested: true }))}
                            </div>
                          )}
                          {isDropTarget && projAgents.local.length === 0 && projAgents.others.length === 0 && projectConvs.length === 0 && (
                            <div className="px-2 py-1.5 text-2xs text-primary">
                              {tx('conversationsView.drop_the_chat_to_add')}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
            </>)}
          </div>

          {/* Single calm list of Recent conversations/agents — no local vs cloud subheaders, no second "+ New" */}
          {(() => {
            const { local: unassignedLocal, localOthers, cloudOthers, any: anySpecialAgents } = unassignedAgents();
            const showLocalGroup = selectedRoomId === 'all' || agentsFilterOn;
            const localDesktop = showLocalGroup ? unassignedLocal : [];
            const localCli = showLocalGroup ? localOthers : [];
            const remoteCloudAgents = showLocalGroup ? cloudOthers : [];
            type UnifiedSidebarItem =
              | { kind: 'local'; key: string; sess: AgentSessionRuntimeState; ts: string | number; pinned: boolean }
              | { kind: 'other'; key: string; other: OtherAgent; ts: string | number; pinned: boolean }
              | { kind: 'conv'; key: string; conv: ConversationSummary; ts: string | number; pinned: boolean };
            const unifiedItems: UnifiedSidebarItem[] = [
              ...localDesktop.map((sess) => ({
                kind: 'local' as const,
                key: `local_${sess.id}`,
                sess,
                ts: sess.updatedAt || sess.createdAt,
                pinned: false,
              })),
              ...localCli.map((other) => ({
                kind: 'other' as const,
                key: `other_l_${other.id}`,
                other,
                ts: other.agent.updatedAt
                  ? other.agent.updatedAt > 1e12
                    ? other.agent.updatedAt
                    : other.agent.updatedAt * 1000
                  : Date.now(),
                pinned: false,
              })),
              ...remoteCloudAgents.map((other) => ({
                kind: 'other' as const,
                key: `other_c_${other.id}`,
                other,
                ts: other.agent.updatedAt
                  ? other.agent.updatedAt > 1e12
                    ? other.agent.updatedAt
                    : other.agent.updatedAt * 1000
                  : Date.now(),
                pinned: false,
              })),
              ...filteredConversations.map((conv) => ({
                kind: 'conv' as const,
                key: `conv_${conv.id}`,
                conv,
                ts: conv.updated_at || '',
                pinned: isConvPinned(conv),
              })),
            ].filter((item) => matchesDateRangeFilter(item.ts, dateFilter));
            const dateGroups: Array<{ bucket: DateBucketKey; items: UnifiedSidebarItem[] }> =
              groupItemsByDateBucket(unifiedItems, {
                isPinned: (item) => item.pinned,
                getTimestamp: (item) => item.ts,
              });
            const totalShown = unifiedItems.length;
            const anyInAccount = anySpecialAgents || conversations.length > 0;
            const isDropTargetUnassigned = dragTargetProjectId === '__unassigned__' || dragTargetProjectId === '__agents__';
            return (
              <div
                data-testid="agent-sessions-rail-section"
                data-thread-drop-target="__unassigned__"
                className={`${sidebarSectionClass} transition-colors ${isDropTargetUnassigned ? DROP_ZONE_ON : ''}`}
              >
                <SidebarSectionHeader
                  icon={<MessageSquare />}
                  title={tx('conversationsView.recent')}
                  open={agentsOpen}
                  onToggle={toggleAgents}
                />
                {agentsOpen && (<>
                  {isDropTargetUnassigned && (
                    <div className="px-2 py-1 rounded-lg border border-dashed border-primary/60 text-2xs text-primary text-center">
                      {tx('conversationsView.drop_to_move_chat_out')}
                    </div>
                  )}
                  {totalShown === 0 ? (
                    loadingList ? (
                      <div className="px-3 py-4 text-center text-xs text-subtle">…</div>
                    ) : chatProjects.length > 0 && anyInAccount ? (
                      <div data-testid="unassigned-agents-empty" className="px-3 py-3 text-center text-2xs text-subtle">
                        {tx('conversationsView.every_agent_is_in_a')}
                      </div>
                    ) : (
                      <EmptyActions
                        testId="chats-empty"
                        hint={tx('conversationsView.your_chats_from_every_device')}
                        actions={[{ label: t('start.new'), icon: <Plus />, primary: true, onClick: startNewChat }]}
                      />
                    )
                  ) : (
                    <div className="flex flex-col gap-1">
                      {dateGroups.map((group) => (
                        <div key={group.bucket} className="flex flex-col gap-0.5">
                          <div
                            data-testid={`sidebar-date-bucket-${group.bucket}`}
                            className="sidebar-date-bucket-header"
                          >
                            {tx(`sidebar.date_bucket.${group.bucket}`)}
                          </div>
                          {group.items.map((item) => {
                            if (item.kind === 'local') return renderAgentCard(item.sess);
                            if (item.kind === 'other') return renderOtherAgentCard(item.other);
                            return renderConversationRow(item.conv, { nested: false });
                          })}
                        </div>
                      ))}
                    </div>
                  )}
                </>)}
              </div>
            );
          })()}
        </div>
        {!drawerOpen && (
          <SidebarResizeHandle
            width={historyWidth}
            onPreview={setHistoryWidth}
            onCommit={(w) => effectiveUpdateSettings({ history_sidebar_width: w })}
          />
        )}
      </aside>
      )}

      {/* Center Canvas: Isolated Local/Remote Agent Pane OR Panel Hub Cloud Chat */}
      {displayActiveAgent ? (
        <LocalAgentPane
          // one pane per agent: its unsent text, attachments and open menus never show in another agent
          key={displayActiveAgent.id}
          session={displayActiveAgent}
          serverUsageFallback={activeAgentServerUsageFallback}
          pairableAgents={pairableWorkspaceAgents}
          onOpenAgentsRoom={() => (onNavigate ? onNavigate('agents') : shell?.setActiveNav?.('agents'))}
          // "Who may work with it" opens the one share window, the same as the agent row's share button
          onShareAgent={
            agentCloudId(displayActiveAgent)
              ? () => {
                  const cid = agentCloudId(displayActiveAgent);
                  if (!cid) return;
                  setShareModalTarget({
                    resource_type: 'agent',
                    resource_id: cid,
                    resource_label: displayActiveAgent.title,
                    subtitle: displayActiveAgent.project?.name || tx('conversationsView.webbee_code_agent'),
                  });
                }
              : undefined
          }
          shareDisabledReason={
            !agentCloudId(displayActiveAgent) ? tx('conversationsView.agent_sync_required_for_share') : undefined
          }
          sharedCount={
            agentCloudId(displayActiveAgent)
              ? (computeShareSummaryForResource('agent', agentCloudId(displayActiveAgent)!, cloudShares)?.count ?? 0)
              : 0
          }
          sharedWith={
            agentCloudId(displayActiveAgent)
              ? (computeShareSummaryForResource('agent', agentCloudId(displayActiveAgent)!, cloudShares)?.recipients ?? [])
              : []
          }
          settings={effectiveSettings}
          resolvedTheme={effectiveTheme}
          onUpdateSession={(updater) => updateAgentSession(displayActiveAgent.id, updater)}
          onUpdateSettings={effectiveUpdateSettings}
          onPickFolder={() => handlePickFolderForAgent(displayActiveAgent.id)}
          onDetachFolder={() => handleDetachFolderFromAgent(displayActiveAgent.id)}
          onCreateNewAgent={() => handleDeployNewAgent()}
          onSendTask={(text, files) => handleAgentSendTask(displayActiveAgent.id, text, files)}
          onRemoveQueued={(queueId) => handleAgentRemoveQueued(displayActiveAgent.id, queueId)}
          onClearQueue={() => handleAgentClearQueue(displayActiveAgent.id)}
          onStop={() => handleAgentStop(displayActiveAgent.id)}
          onRespondConfirm={(reply) => handleAgentRespondConfirm(displayActiveAgent.id, reply)}
          onModeChange={(mode) => handleAgentModeChange(displayActiveAgent.id, mode)}
          onTierChange={(tier) => handleAgentTierChange(displayActiveAgent.id, tier)}
          onMarathonToggle={() => handleAgentMarathonToggle(displayActiveAgent.id)}
          onOpenDrawer={() => setDrawerOpen(true)}
          leftSidebarCollapsed={effectiveLeftCollapsed}
          onToggleLeftSidebar={toggleLeftSidebar}
          projectBreadcrumb={(() => {
            const ids = [
              displayActiveAgent.remoteSessionId,
              displayActiveAgent.id,
              displayActiveAgent.activeRunId,
              agentCloudId(displayActiveAgent),
            ].filter(Boolean) as string[];
            const linkedConvProjectId = displayActiveAgent.conversationId
              ? convProjectMap[displayActiveAgent.conversationId] ||
                conversations.find((c) => c.id === displayActiveAgent.conversationId)?.project_id ||
                null
              : null;
            const ownerProj =
              (displayActiveAgent.joinProject
                ? chatProjects.find((p) => p.id === displayActiveAgent.joinProject?.id)
                : null) ||
              (linkedConvProjectId
                ? chatProjects.find((p) => p.id === linkedConvProjectId)
                : null) ||
              chatProjects.find((p) =>
                agentSharesOfProject(p.id).some((sh) => ids.includes(sh.grantee_id))
              ) ||
              null;
            if (!ownerProj) return null;
            return {
              id: ownerProj.id,
              name: ownerProj.name,
              onOpenProject: () => {
                setActiveAgentId(null);
                setSelectedConv(null);
                setSelectedProjectId(ownerProj.id);
              },
            };
          })()}
          onBackToHome={closeProject}
          speakingMsgId={speakingMsgId}
          onSpeakMessage={handleSpeakMessage}
          voiceReplyMode={(voicePref.reply_mode as UnifiedTtsReplyMode) || 'off'}
          onChangeVoiceReplyMode={(nextMode) => void handleSetVoiceReplyMode(nextMode)}
          onOpenLiveVoice={onOpenLiveVoice}
          cloudComposerSnapshot={activeAgentCloudComposer}
        />
      ) : projectHome ? (
        // a project chosen and no chat open: the whole centre is the project's co-working space (owner 12-16)
        <div data-testid="project-home-canvas" className="flex-1 min-w-0 min-h-0 overflow-y-auto pane-app">
          <ProjectHome
            key={projectHome.id}
            project={projectHome}
            chats={conversationsByProject[projectHome.id] || []}
            routines={routinesByProject[projectHome.id] || []}
            projectAgents={(() => {
              const pa = agentsOfProject(projectHome.id);
              return [
                ...pa.local.map((s) => ({
                  id: agentCloudId(s) || s.id,
                  name: s.title,
                  state: (s.pendingConfirm ? 'wait' : s.running ? 'work' : 'idle') as 'work' | 'wait' | 'fail' | 'idle',
                  isLocal: true,
                  isShared: false,
                  surface: 'desktop',
                })),
                ...pa.others.map((o) => ({
                  id: o.id,
                  name: o.name,
                  state: (o.agent.state === 'work' || o.agent.state === 'wait' || o.agent.state === 'fail' ? o.agent.state : 'idle') as 'work' | 'wait' | 'fail' | 'idle',
                  ownerLabel: o.location.isShared ? (o.agent.owner_label || o.agent.access?.owner_label || null) : null,
                  role: o.agent.access?.role || null,
                  isShared: o.location.isShared,
                  isLocal: o.location.isLocal,
                  surface: o.agent.surface || o.location.category,
                })),
              ];
            })()}
            onOpenAgent={(agentId) => {
              const localMatch = agentSessions.find(
                (s) => s.id === agentId || s.remoteSessionId === agentId || s.activeRunId === agentId || agentCloudId(s) === agentId
              );
              if (localMatch) {
                setActiveAgentId(localMatch.id);
                if (localMatch.project) onSelectProject?.(localMatch.project);
                setDrawerOpen(false);
                return;
              }
              void openLiveAgentById(agentId);
            }}
            initialTab={projectHomeTab}
            highlightedRoutineId={highlightedRoutineId}
            sharesVersion={cloudShares.length}
            onOpenChat={(id) => {
              const c = (conversationsByProject[projectHome.id] || []).find((x) => x.id === id);
              if (c) {
                setActiveAgentId(null);
                setSelectedConv(c);
              }
            }}
            onNewChat={() => void handleCreateNewChat(tx('conversationsView.chat', { name: projectHome.name }), projectHome.id)}
            onInvite={() => setShareModalTarget(projectShareTarget(projectHome))}
            onAddAgent={() => setAddAgentProject(projectHome)}
            onCreateRoutine={(presetId) => openRoutineCreator(projectHome.id, presetId)}
            onToggleRoutinePause={handleToggleRoutinePause}
            onDeleteRoutine={handleDeleteRoutine}
            onClose={closeProject}
            onOpenDrawer={() => setDrawerOpen(true)}
            leftSidebarCollapsed={effectiveLeftCollapsed}
            onToggleLeftSidebar={toggleLeftSidebar}
            addableChats={unassignedConversations}
            addableAgents={(() => {
              const u = unassignedAgents();
              return [
                ...u.local.map((s) => ({ id: agentCloudId(s) || s.id, name: s.title })),
                ...u.others.map((o) => ({ id: o.id, name: o.name })),
              ];
            })()}
            onAddChat={(id) => dropConvIntoProject(id, projectHome.id)}
            onAddAgentById={(id) => {
              // the same simple window as a drag of the agent onto the folder, the agent already chosen
              setAddAgentPreselect(id);
              setAddAgentProject(projectHome);
            }}
          />
        </div>
      ) : (
      <div
        ref={chatCanvasRef}
        data-testid="chat-canvas-section"
        className="flex-1 min-w-0 min-h-0 flex flex-col pane-app relative"
        onDragOver={(e) => {
          if (draggingConvIdRef.current || threadDragCandidateRef.current?.active) return;
          if (e.dataTransfer?.types?.includes('Files')) {
            e.preventDefault();
            setDragOver(true);
          }
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
            setDragOver(false);
          }
        }}
        onDrop={(e) => {
          if (draggingConvIdRef.current || threadDragCandidateRef.current?.active) return;
          if (e.dataTransfer?.files?.length) {
            e.preventDefault();
            setDragOver(false);
            void handleUploadBrowserFiles(e.dataTransfer.files);
          }
        }}
      >
        {/* inside a project: its chats as one slim strip, not a second chat app with its own list and search
            (owner 12-14: "the project is where people and agents work together") */}
        {lockedChatProjectId && (
          <div data-testid="project-chat-strip" className="shrink-0 h-11 px-4 border-b divide-hairline flex items-center gap-1.5 overflow-x-auto">
            {(conversationsByProject[lockedChatProjectId] || []).map((c) => (
              <Chip
                key={c.id}
                selected={selectedConv?.id === c.id}
                title={c.title || ''}
                className="shrink-0 max-w-[220px]"
                onClick={() => {
                  setActiveAgentId(null);
                  setSelectedConv(c);
                }}
              >
                <span className="truncate">{c.title || (tx('conversationsView.chat_2'))}</span>
              </Chip>
            ))}
            <Button
              variant="ghost"
              size="xs"
              data-testid="project-new-chat"
              leading={<Plus className="h-3 w-3" />}
              className="shrink-0 text-primary"
              onClick={startNewChat}
            >
              {tx('conversationsView.new_chat')}
            </Button>
          </div>
        )}
        {dragOver && (
          <div
            data-testid="chat-drop-overlay"
            className="pointer-events-none absolute inset-3 z-50 rounded-2xl border-2 border-dashed border-primary bg-app/88 backdrop-blur-xs flex flex-col items-center justify-center gap-2 text-center shadow-2xl"
          >
            <div className="icon-tile icon-tile-primary icon-tile-lg">
              <Paperclip className="h-6 w-6" />
            </div>
            <div className="text-sm font-semibold text-body">{t('chat.attach_drop_title')}</div>
            <div className="text-xs text-muted">{t('chat.attach_drop_hint')}</div>
          </div>
        )}
        {/* Unified Dynamic Translucent Top Bar (WorkspaceTopbar in 4-zone shell, legacy fallback on mobile) */}
        {!hideMobileSubBar && (wsLayout ? (
          (() => {
            const convProjectId = selectedConv
              ? getConvProjectId(selectedConv) ||
                projectOfAgent(observedRemoteAgent?.sessionId || selectedConv.id)?.id ||
                null
              : selectedProjectId || null;
            const convProject = convProjectId
              ? chatProjects.find((p) => p.id === convProjectId) || null
              : null;
            const wsBreadcrumbs: WorkspaceBreadcrumbItem[] = [];
            if (convProject) {
              wsBreadcrumbs.push({
                id: `project-${convProject.id}`,
                label: convProject.name,
                icon: (
                  <svg viewBox="0 0 24 24" width={16} height={16} fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M2 6a2 2 0 012-2h5l3 3h8a2 2 0 012 2v9a2 2 0 01-2 2H4a2 2 0 01-2-2Z" />
                  </svg>
                ),
                current: !selectedConv,
                onClick: selectedConv
                  ? () => {
                      setActiveAgentId(null);
                      setSelectedConv(null);
                      setSelectedProjectId(convProject.id);
                    }
                  : undefined,
              });
            } else if (selectedConv) {
              wsBreadcrumbs.push({
                id: 'chats',
                label: tx('workspace.sidebar.section.chats'),
                icon: (
                  <svg viewBox="0 0 24 24" width={16} height={16} fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M5 4h14q3 0 3 3v9q0 3-3 3H9l-6 3V7q0-3 2-3Z" />
                  </svg>
                ),
                onClick: closeProject,
              });
            }
            if (!selectedConv && !convProject) {
              wsBreadcrumbs.push({
                id: 'home',
                label: tx('workspace.rail.home'),
                current: true,
              });
            }
            const isAgentConv =
              Boolean(observedRemoteAgent) || selectedConv?.surface === 'agent';
            const topbarConvIcon = isAgentConv ? (
              <svg viewBox="0 0 24 24" width={16} height={16} fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="shrink-0">
                <path d="M12 4v3M6 7h12q3 0 3 3v7q0 3-3 3H6q-3 0-3-3v-7q0-3 3-3ZM9 13v1m6-1v1" />
              </svg>
            ) : (
              <svg viewBox="0 0 24 24" width={16} height={16} fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="shrink-0">
                <path d="M5 4h14q3 0 3 3v9q0 3-3 3H9l-6 3V7q0-3 2-3Z" />
              </svg>
            );
            const topbarTitleSlot = selectedConv
              ? renamingHeaderConv
                ? (() => {
                    const commitHeaderRename = () => {
                      const trimmed = headerConvDraft.trim();
                      setRenamingHeaderConv(false);
                      const currentTitle = canonicalSelectedConvTitle || selectedConv.title || '';
                      if (trimmed && trimmed !== currentTitle) {
                        if (observedRemoteAgent?.sessionId) {
                          const sid = observedRemoteAgent.sessionId;
                          setSelectedConv((prev) => (prev ? { ...prev, title: trimmed } : null));
                          setConversations((prev) =>
                            prev.map((c) => (c.id === selectedConv.id ? { ...c, title: trimmed } : c))
                          );
                          if (!isPreviewRuntime()) {
                            if (getLocalMutationOwner()) {
                              enqueueLocalMutation({
                                kind: 'agent_rename',
                                sessionId: sid,
                                label: trimmed,
                              });
                            } else {
                              const syncPromise = isTauriEnvironment()
                                ? invokeCommand('set_agent_session_label', {
                                    session_id: sid,
                                    label: trimmed,
                                  })
                                : api.setAgentSessionLabel(sid, trimmed);
                              void Promise.resolve(syncPromise)
                                .then(() => {
                                  void live?.refresh?.();
                                })
                                .catch(() => {});
                            }
                          }
                        }
                        if (!selectedConv.id.startsWith('mcp-') && !observedRemoteAgent?.sessionId) {
                          void handleRenameConversation(selectedConv.id, trimmed);
                        } else if (!observedRemoteAgent?.sessionId) {
                          void handleRenameConversation(selectedConv.id, trimmed);
                        }
                      }
                    };
                    return (
                      <div className="inline-flex items-center gap-2 min-w-0">
                        {wsBreadcrumbs.length > 0 && (
                          <span className="imp-ws-crumb-sep" aria-hidden="true">/</span>
                        )}
                        <div className="sidebar-inline-rename flex items-center gap-1 px-1 py-0.5 min-w-0">
                          <Input
                            type="text"
                            size="sm"
                            data-testid="chat-header-rename-input"
                            value={headerConvDraft}
                            onChange={(e) => setHeaderConvDraft(e.target.value)}
                            onBlur={commitHeaderRename}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                commitHeaderRename();
                              } else if (e.key === 'Escape') {
                                e.preventDefault();
                                setRenamingHeaderConv(false);
                              }
                            }}
                            autoFocus
                            className="w-52 sm:w-64"
                          />
                          <IconButton
                            size="xs"
                            label={tx('conversationsView.save')}
                            icon={<Check className="h-3.5 w-3.5 text-primary" />}
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={commitHeaderRename}
                          />
                          <IconButton
                            size="xs"
                            label={tx('conversationsView.cancel')}
                            icon={<X className="h-3.5 w-3.5 text-muted" />}
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => setRenamingHeaderConv(false)}
                          />
                        </div>
                      </div>
                    );
                  })()
                : (
                    <div className="ws-4173-crumb-title-row inline-flex items-center gap-2 min-w-0 flex-1 overflow-hidden">
                      {wsBreadcrumbs.length > 0 && (
                        <span className="imp-ws-crumb-sep" aria-hidden="true">/</span>
                      )}
                      <span className="ws-4173-crumb-title-wrap inline-flex items-center gap-2 min-w-0">
                        {topbarConvIcon}
                        <span
                          role="button"
                          tabIndex={0}
                          data-testid="chat-topbar-title"
                          data-macos-no-drag="true"
                          className="ws-topbar-editable-title macos-titlebar-no-drag"
                          title={canonicalSelectedConvTitle || tx('workspace.sidebar.section.chats')}
                          onDoubleClick={(e) => {
                            e.stopPropagation();
                            setHeaderConvDraft(canonicalSelectedConvTitle || selectedConv.title || '');
                            setRenamingHeaderConv(true);
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'F2') {
                              e.preventDefault();
                              setHeaderConvDraft(canonicalSelectedConvTitle || selectedConv.title || '');
                              setRenamingHeaderConv(true);
                            }
                          }}
                        >
                          <span className="truncate">
                            {canonicalSelectedConvTitle || tx('workspace.sidebar.section.chats')}
                          </span>
                        </span>
                      </span>
                    </div>
                  )
              : undefined;
            const isHomeStage = Boolean(wsLayout?.isAtHome) || (!selectedConv && !convProject);
            return (
              <WorkspaceTopbar
                data-testid="chat-dynamic-topbar"
                breadcrumbs={wsBreadcrumbs}
                leftSlot={topbarTitleSlot}
                sidebarCollapsed={effectiveLeftCollapsed}
                onToggleSidebar={!lockedChatProjectId && !isHomeStage ? toggleLeftSidebar : undefined}
                toggleSidebarLabel={
                  effectiveLeftCollapsed
                    ? tx('sidebar.expand_sidebar')
                    : tx('sidebar.collapse_sidebar')
                }
                rightCollapsed={!effectiveRightOpen}
                onToggleRight={!isHomeStage ? toggleRightSidebar : undefined}
                toggleRightLabel={
                  effectiveRightOpen ? tx('rightSidebar.close') : tx('rightSidebar.open')
                }
                rightSlot={
                  <>
                    {(selectedConv || chatMetrics.hasData) && (
                      <WorkspaceSpentControl
                        data-testid="chat-topbar-spent"
                        creditsShort={chatMetrics.creditsLabel}
                        label={tx('workspace.metrics.spent')}
                        metrics={chatUsageMetrics}
                        metricLabels={chatMetricLabels}
                        ariaLabel={`${chatMetrics.creditsLabel} ${tx('workspace.metrics.spent')}`}
                        popoverAriaLabel={tx('workspace.metrics.details')}
                        footer={
                          <Button
                            size="xs"
                            variant="ghost"
                            fullWidth
                            data-testid="chat-spent-share-social"
                            className="justify-start"
                            onClick={() => setSocialShareOpen(true)}
                          >
                            <Share2 className="h-3.5 w-3.5 shrink-0" />
                            <span>{tx('workspace.metrics.share_social')}</span>
                          </Button>
                        }
                      />
                    )}
                    {enableLocalCoding && !observedRemoteAgent && (
                      <>
                        <Button
                          ref={chatScopeBtnRef}
                          data-testid="cloud-agent-attach-folder-btn"
                          variant="ghost"
                          aria-expanded={chatScopePopoverOpen}
                          className={chatScopePopoverOpen ? 'state-selected' : ''}
                          onClick={() => setChatScopePopoverOpen((v) => !v)}
                          size="xs"
                          title={
                            selectedConv
                              ? tx('osAccess.connect_this_computer_desc')
                              : tx('osAccess.whole_computer_desc')
                          }
                        >
                          {selectedConv ? (
                            <Cloud className="h-3.5 w-3.5 shrink-0" />
                          ) : (
                            <Laptop className="h-3.5 w-3.5 shrink-0" />
                          )}
                          <span className="truncate ws-topbar-folder-label">
                            {selectedConv
                              ? tx('osAccess.connect_this_computer')
                              : tx('osAccess.whole_computer')}
                          </span>
                          <ChevronDown className="hidden sm:inline h-3 w-3 opacity-60 shrink-0" />
                        </Button>
                        <PortalPopover
                          open={chatScopePopoverOpen}
                          onOpenChange={setChatScopePopoverOpen}
                          anchorRef={chatScopeBtnRef}
                          side="bottom"
                          align="end"
                          widthClass="imp-portal-popover-md"
                          label={
                            selectedConv
                              ? tx('osAccess.cloud_only_label')
                              : tx('osAccess.whole_computer')
                          }
                          testId="chat-scope-popover"
                        >
                          <div className="p-2 flex flex-col gap-2.5">
                            <div className="folder-guide-box p-2.5 flex flex-col gap-1">
                              <div className="flex items-center gap-1.5 text-xs font-semibold text-body">
                                {selectedConv ? (
                                  <Cloud className="h-3.5 w-3.5 shrink-0" />
                                ) : (
                                  <Laptop className="h-3.5 w-3.5 shrink-0" />
                                )}
                                <span>
                                  {selectedConv
                                    ? tx('osAccess.cloud_only_label')
                                    : tx('osAccess.new_agent_computer_title')}
                                </span>
                              </div>
                              <p className="text-2xs text-muted leading-relaxed">
                                {selectedConv
                                  ? tx('osAccess.connect_this_computer_desc')
                                  : tx('osAccess.whole_computer_desc')}
                              </p>
                            </div>
                            <OsFileAccessBanner variant="compact" />
                            <div className="flex flex-col gap-1.5">
                              {selectedConv && (
                                <Button
                                  size="xs"
                                  variant="primary"
                                  className="w-full"
                                  data-testid="chat-connect-computer-confirm-btn"
                                  onClick={handleConnectComputer}
                                >
                                  <Laptop className="h-3.5 w-3.5 shrink-0" />
                                  <span>{tx('osAccess.connect_this_computer')}</span>
                                </Button>
                              )}
                              <Button
                                size="xs"
                                variant={selectedConv ? 'secondary' : 'primary'}
                                className="w-full"
                                data-testid="chat-restrict-folder-confirm-btn"
                                onClick={() => void handlePickFolder()}
                              >
                                <FolderOpen className="h-3.5 w-3.5 shrink-0" />
                                <span>{tx('osAccess.restrict_to_folder')}</span>
                              </Button>
                            </div>
                          </div>
                        </PortalPopover>
                      </>
                    )}
                    <ChatTopbarBrowserButton />
                    {selectedConv && (() => {
                      const headerShare = computeShareSummaryForResource(
                        'conversation',
                        selectedConv.id,
                        cloudShares,
                        selectedConv.share_summary
                      );
                      const shareNames = headerShare?.recipients
                        ?.slice(0, 2)
                        .map((r) => (r.label.includes('@') ? r.label.split('@')[0] : r.label))
                        .join(', ');
                      return (
                        <Button
                          size="xs"
                          variant="ghost"
                          data-testid="chat-header-share-btn"
                          onClick={() =>
                            setShareModalTarget({
                              resource_type: 'conversation',
                              resource_id: selectedConv.id,
                              resource_label: selectedConv.title,
                              subtitle: tx('conversationsView.chat_history'),
                            })
                          }
                          className="ws-topbar-share-btn"
                          title={
                            headerShare?.recipients?.length
                              ? `${tx('conversationsView.this_chat_is_shared_with')}: ${headerShare.recipients
                                  .map((r) => `${r.label}${r.right ? ` (${r.right})` : ''}`)
                                  .join(', ')}`
                              : tx('conversationsView.give_people_or_agents_access')
                          }
                        >
                          {headerShare?.shared ? (
                            <Users className="h-3.5 w-3.5 shrink-0" />
                          ) : (
                            <Share2 className="h-3.5 w-3.5 shrink-0" />
                          )}
                          <span className="hidden sm:inline truncate">
                            {headerShare?.shared
                              ? `${tx('conversationsView.shared_3')}: ${shareNames || headerShare.count}`
                              : tx('conversationsView.share')}
                          </span>
                        </Button>
                      );
                    })()}
                  </>
                }
              />
            );
          })()
        ) : (
        <div
          data-testid="chat-dynamic-topbar"
          className={`relative z-20 min-h-14 px-3 sm:px-4 py-2 chat-dynamic-header ${chatHeaderScrolled ? 'chat-dynamic-header-scrolled' : ''} flex flex-wrap items-center justify-between gap-2 shrink-0`}
        >
          <div className="flex items-center gap-2 min-w-0">
            <Button
              onClick={() => setDrawerOpen(true)}
              size="xs" className="lg:hidden"
              aria-label={t('nav.conversation')}
            >
              <PanelLeftOpen className="h-4 w-4" />
            </Button>
            {!lockedChatProjectId && (Boolean(selectedConv) || leftSidebarCollapsed) && (
              <Button
                data-testid={leftSidebarCollapsed ? 'left-sidebar-expand-btn' : 'left-sidebar-collapse-btn'}
                variant="ghost"
                onClick={() => setLeftSidebarCollapsed((v) => !v)}
                size="xs"
                aria-pressed={!leftSidebarCollapsed}
                className="hidden lg:inline-flex"
                title={leftSidebarCollapsed ? tx('sidebar.expand_sidebar') : tx('sidebar.collapse_sidebar')}
                aria-label={leftSidebarCollapsed ? tx('sidebar.expand_sidebar') : tx('sidebar.collapse_sidebar')}
              >
                {leftSidebarCollapsed ? (
                  <PanelLeftOpen className="h-3.5 w-3.5" />
                ) : (
                  <PanelLeftClose className="h-3.5 w-3.5" />
                )}
              </Button>
            )}
            {(() => {
              const ch = selectedConv
                ? classifyConversationChannel(selectedConv as Partial<ConversationSummary> & Record<string, unknown>)
                : null;
              const where = ch ? originPhrase(ch.kind, ch.name) : '';
              const raw = selectedConv as unknown as Record<string, unknown> | null;
              const created =
                (typeof raw?.created_at === 'string' && raw.created_at) ||
                (selectedConv && messages.length > 0 && messageCacheRef.current.get(selectedConv.id) === messages
                  ? messages[0]?.created_at
                  : '') ||
                '';
              const when = created ? formatIsoExact(created) : '';
              const tooltip = [
                when ? tx('conversationsView.created', { when }) : '',
                where,
              ]
                .filter(Boolean)
                .join(' · ');
              const convProjectId = selectedConv
                ? getConvProjectId(selectedConv) ||
                  projectOfAgent(observedRemoteAgent?.sessionId || selectedConv.id)?.id ||
                  null
                : selectedProjectId || null;
              const convProject = convProjectId
                ? chatProjects.find((p) => p.id === convProjectId) || null
                : null;
              const ancestors = convProject
                ? [
                    {
                      id: 'projects',
                      label: tx('conversationsView.projects'),
                      icon: <Folder className="h-3 w-3" />,
                      onClick: closeProject,
                    },
                    {
                      id: `project-${convProject.id}`,
                      label: convProject.name,
                      icon: <FolderOpen className="h-3 w-3" />,
                      onClick: () => {
                        setActiveAgentId(null);
                        setSelectedConv(null);
                        setSelectedProjectId(convProject.id);
                      },
                    },
                  ]
                : selectedConv
                  ? [
                      {
                        id: 'recent',
                        label: tx('conversationsView.recent'),
                        icon: <MessageSquare className="h-3 w-3" />,
                        onClick: closeProject,
                      },
                    ]
                  : [];
              const renameSlot =
                selectedConv && renamingHeaderConv
                  ? (() => {
                      const commitHeaderRename = () => {
                        const trimmed = headerConvDraft.trim();
                        setRenamingHeaderConv(false);
                        if (trimmed && trimmed !== selectedConv.title) {
                          void handleRenameConversation(selectedConv.id, trimmed);
                        }
                      };
                      return (
                        <div className="sidebar-inline-rename flex items-center gap-1 px-1 py-0.5 min-w-0">
                          <Input
                            type="text"
                            size="sm"
                            value={headerConvDraft}
                            onChange={(e) => setHeaderConvDraft(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                commitHeaderRename();
                              } else if (e.key === 'Escape') {
                                e.preventDefault();
                                setRenamingHeaderConv(false);
                              }
                            }}
                            autoFocus
                            className="w-52 sm:w-64"
                          />
                          <IconButton
                            size="xs"
                            label={tx('conversationsView.save')}
                            icon={<Check className="h-3.5 w-3.5 text-primary" />}
                            onClick={commitHeaderRename}
                          />
                          <IconButton
                            size="xs"
                            label={tx('conversationsView.cancel')}
                            icon={<X className="h-3.5 w-3.5 text-muted" />}
                            onClick={() => setRenamingHeaderConv(false)}
                          />
                        </div>
                      );
                    })()
                  : undefined;
              return (
                <WorkspaceBreadcrumb
                  testId="chat-header-breadcrumb"
                  ancestors={ancestors}
                  currentLabel={canonicalSelectedConvTitle || t('chat.title')}
                  currentTitle={tooltip || undefined}
                  onCurrentDoubleClick={
                    selectedConv
                      ? () => {
                          setHeaderConvDraft(canonicalSelectedConvTitle || selectedConv.title || '');
                          setRenamingHeaderConv(true);
                        }
                      : undefined
                  }
                  currentSlot={renameSlot}
                />
              );
            })()}
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {enableLocalCoding && !observedRemoteAgent && (
              <Button
                data-testid="cloud-agent-attach-folder-btn"
                onClick={() => {
                  if (selectedConv) handleConnectComputer();
                  else void handlePickFolder();
                }}
                size="xs"
                title={
                  selectedConv
                    ? tx('osAccess.connect_this_computer_desc')
                    : tx('osAccess.whole_computer_desc')
                }
              >
                {selectedConv ? (
                  <Cloud className="h-3 w-3 shrink-0" />
                ) : (
                  <Laptop className="h-3 w-3 shrink-0" />
                )}
                <span className="truncate ws-topbar-folder-label">
                  {selectedConv
                    ? tx('osAccess.connect_this_computer')
                    : tx('osAccess.whole_computer')}
                </span>
              </Button>
            )}

            <ChatTopbarBrowserButton />

            {selectedConv && (() => {
              const headerShare = computeShareSummaryForResource(
                'conversation',
                selectedConv.id,
                cloudShares,
                selectedConv.share_summary
              );
              const names = headerShare?.recipients?.slice(0, 2).map((r) => (r.label.includes('@') ? r.label.split('@')[0] : r.label)).join(', ');
              return (
                <Button
                  size="xs"
                  data-testid="chat-header-share-btn"
                  onClick={() =>
                    setShareModalTarget({
                      resource_type: 'conversation',
                      resource_id: selectedConv.id,
                      resource_label: selectedConv.title,
                      subtitle: tx('conversationsView.chat_history'),
                    })
                  }
                  className={`max-w-[220px] ${headerShare?.shared ? 'text-primary' : ''}`}
                  title={
                    headerShare?.recipients?.length
                      ? `${tx('conversationsView.this_chat_is_shared_with')}: ${headerShare.recipients
                          .map((r) => `${r.label}${r.right ? ` (${r.right})` : ''}`)
                          .join(', ')}`
                      : tx('conversationsView.give_people_or_agents_access')
                  }
                >
                  {headerShare?.shared ? (
                    <Users className="h-3 w-3 shrink-0" />
                  ) : (
                    <Share2 className="h-3 w-3 shrink-0" />
                  )}
                  <span className="hidden sm:inline truncate">
                    {headerShare?.shared
                      ? `${tx('conversationsView.shared_3')}: ${names || headerShare.count}`
                      : tx('conversationsView.share')}
                  </span>
                </Button>
              );
            })()}

            <Button
              size="xs"
              data-testid="chat-right-sidebar-toggle"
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
            </Button>
          </div>
        </div>
        ))}

        <div className="flex-1 min-h-0 flex overflow-hidden">
        <UnifiedChatStage>

        <UnifiedChatFeedRegion
          showOutline={Boolean(wsLayout && messages.length > 0)}
          sections={chatOutlineSections}
          pins={chatPinnedItems}
          scrollEl={feedScrollEl}
          onJumpToMessage={handleJumpToMessage}
          onRemovePin={togglePinMessage}
          onQuoteSelection={handleQuoteSelection}
          onPinExcerpt={handlePinSelectionExcerpt}
          onUnpinExcerpt={togglePinMessage}
          pinnedExcerpts={pinnedExcerpts}
        >

        {error && (
          <div
            data-testid="chat-error-banner-slot"
            className={
              wsLayout
                ? 'mx-4 shrink-0 relative z-20 ws-4173-error-banner-slot'
                : 'mx-4 mt-2 shrink-0 relative z-20'
            }
          >
            <ChatErrorLine
              text={error}
              inFeed={false}
              onDismiss={() => setError(null)}
              action={
                selectedConv
                  ? {
                      label: tx('conversationsView.retry'),
                      onClick: () =>
                        void loadMessages(selectedConv.id, { ownerId: selectedConvOwnerId }),
                    }
                  : listFailed
                    ? { label: tx('conversationsView.retry'), onClick: () => void loadConversations() }
                    : undefined
              }
            />
          </div>
        )}

        {/* Message Feed Area — Canonical @imperal/ui-kit v0.19.0 ChatFeed */}
        <ChatFeed
          testId="hub-message-feed"
          layout={wsLayout ? 'workspace' : 'standard'}
          insetTop={Boolean(wsLayout)}
          insetBottom={false}
          safeArea={isMobileSurface}
          scrollRef={feedScrollRef}
          scrollClassName={wsLayout ? 'ws-chat-feed-scroll' : undefined}
          resetKey={selectedConv?.id ?? activeAgentId ?? null}
          stickToBottom={Boolean(selectedConv || activeAgentId || messages.length > 0)}
          showJumpToBottom={messages.length > 0}
          onScroll={(e) => {
            const top = e.currentTarget.scrollTop;
            setChatHeaderScrolled(top > 8);
            if (
              top <= 140 &&
              selectedConv?.id &&
              historyPagination.hasMore &&
              !historyPagination.loadingOlder &&
              !loadingMessages
            ) {
              void loadOlderMessages(selectedConv.id, selectedConvOwnerId);
            }
          }}
          loading={loadingMessages && messages.length === 0}
          emptyState={(() => {
            // Never bounce an opened conversation (including shared-project chats with 0 messages or a load error)
            // back to DesktopHomeScreen / Hub.
            if (selectedConv) {
              return (
                <div
                  data-testid="selected-conversation-empty"
                  className="flex flex-1 flex-col items-center justify-center gap-3 px-6 py-12 text-center"
                >
                  <div className="text-sm font-medium text-body truncate max-w-md">
                    {selectedConv.title || t('chat.title')}
                  </div>
                  {error && (
                    <Button
                      size="xs"
                      data-testid="selected-conversation-retry"
                      onClick={() =>
                        void loadMessages(selectedConv.id, { ownerId: selectedConvOwnerId })
                      }
                    >
                      {tx('conversationsView.retry')}
                    </Button>
                  )}
                </div>
              );
            }
            // Canonical waiting-agent reply box for Main Dashboard & Project Dashboard:
            // shows real question, who it waits on, real options/confirmations, plus custom reply.
            const renderDashboardReplyBox = (sessionId: string) => {
              const matched = resolveObservedRemoteAgent(
                { id: sessionId, title: sessionId, room_id: '', room_name: '', surface: 'agent', updated_at: '', message_count: 0 },
                live?.agents ?? [],
                localMachineCtx,
                [],
                live?.pendingConfirmations ?? [],
                cloudShares
              );
              return (
                <AgentReplyBox
                  sessionId={sessionId}
                  ownerId={matched?.ownerId}
                  projectId={matched?.projectId}
                  canPoke={matched ? matched.canPoke || matched.canReply : true}
                  question={matched?.question || matched?.need || undefined}
                  options={matched?.options}
                  pendingGate={matched?.pendingGate}
                  waitingFor={matched?.waitingFor}
                  onDecide={live?.decideConfirmation}
                  busyGateId={live?.pendingGateId}
                  canReleaseHere={canReleaseOnThisDevice()}
                  onAfterReply={() => void live?.refresh?.()}
                />
              );
            };
            // inside a project its own start (owner 12-14: the project's empty chat showed every waiting thing of the
            // person): its agents' questions only, no general greeting
            const projId = lockedChatProjectId || selectedProjectId;
            const proj = projId ? chatProjects.find((p) => p.id === projId) || null : null;
            if (!proj) {
              const activeAgentCards = isPreviewRuntime()
                ? buildPreviewHomeActiveAgentCards()
                : buildHomeActiveAgentCards({
                    localSessions: enableLocalCoding ? agentSessions : [],
                    liveAgents: live?.agents ?? [],
                    pendingConfirmations: live?.pendingConfirmations ?? [],
                    localMachineCtx,
                    cloudShares,
                  });
              return (
                <DesktopHomeScreen
                  canReleaseHere={canReleaseOnThisDevice()}
                  userName={hiveUserName}
                  greetingName={hiveUserName}
                  residents={residents}
                  activeAgentCards={activeAgentCards}
                  gates={live?.pendingConfirmations ?? []}
                  busyGateId={live?.pendingGateId ?? null}
                  onDecide={live?.decideConfirmation}
                  // the ecosystem's live feed (owner 12-18): spend, active agents right below it, and every record of the one bell as a card
                  spend={homeSpend ? { ...homeSpend, onOpen: () => openFeedTarget({ app_id: 'billing' }) } : null}
                  feed={desktopFeedSource}
                  onOpenTarget={openFeedTarget}
                  onOpenAgentCard={(card: HomeActiveAgentCardModel) => {
                    if (card.source === 'local' && card.localSessionId) {
                      setActiveAgentId(card.localSessionId);
                    } else {
                      openLiveAgentById(card.sessionId);
                    }
                  }}
                  onReplyLocalAgent={async (localSessionId, text) => {
                    await handleAgentSendTask(localSessionId, text);
                  }}
                  onRespondLocalConfirm={async (localSessionId, reply) => {
                    await handleAgentRespondConfirm(localSessionId, reply);
                  }}
                  onAfterAgentAction={() => void live?.refresh?.()}
                />
              );
            }
            const memberShares = cloudShares.filter(
              (sh) => sh.resource_type === 'project' && sh.resource_id === proj.id && !['revoked', 'declined', 'expired'].includes(String(sh.status || ''))
            );
            const agentIds = new Set(memberShares.filter((sh) => sh.grantee_kind === 'agent').map((sh) => sh.grantee_id));
            const projResidents = residents.filter((r) => r.sessionId ? agentIds.has(r.sessionId) : agentIds.has(r.id.replace(/^cloud_/, '')));
            return (
              <HiveHome
                canReleaseHere={canReleaseOnThisDevice()}
                userName={hiveUserName}
                renderReplyBox={renderDashboardReplyBox}
                residents={projResidents}
                gates={[]}
                project={{ name: proj.name, agents: agentIds.size, people: memberShares.filter((sh) => sh.grantee_kind !== 'agent').length + 1 }}
              />
            );
          })()}
          footerSlot={<div ref={feedEndRef} />}
        >
          {messages.length > 0 || sending || remoteLiveStreaming ? (() => {
            const convPid = selectedConv ? getConvProjectId(selectedConv) : null;
            const isSharedThread = Boolean(
              observedRemoteAgent?.isSharedFromOther ||
              observedRemoteAgent?.category === 'shared' ||
              observedRemoteAgent?.shareRight ||
              (selectedConv?.id &&
                (Boolean((selectedConv as unknown as { owner_id?: string }).owner_id) ||
                  cloudShares.some(
                    (s) =>
                      !['revoked', 'declined', 'expired'].includes(String(s.status || '')) &&
                      ((s.resource_type === 'conversation' && s.resource_id === selectedConv.id) ||
                        (convPid && s.resource_type === 'project' && s.resource_id === convPid))
                  )))
            );
            const feedItems = coalesceConversationFeedMessages(messages);
            return (
              <div className={CHAT_FEED}>
                {selectedConv?.id && (historyPagination.hasMore || historyPagination.loadingOlder) && (
                  <div className="flex justify-center py-2">
                    <Button
                      variant="ghost"
                      size="xs"
                      data-testid="load-older-messages-btn"
                      disabled={historyPagination.loadingOlder}
                      onClick={() => void loadOlderMessages(selectedConv.id, selectedConvOwnerId)}
                    >
                      {historyPagination.loadingOlder
                        ? tx('conversationsView.loading_older_messages')
                        : tx('conversationsView.load_older_messages')}
                    </Button>
                  </div>
                )}
                <VirtualizedChatFeedWindow
                  items={feedItems}
                  getItemId={(it, i) => it.message.id || it.id || `msg_${i}`}
                  estimateItemHeight={(it) =>
                    estimateChatMessageHeight({
                      textLength: (it.cleanText || it.message.content || '').length,
                      hasAttachments: Array.isArray(it.message.attachments) && it.message.attachments.length > 0,
                      hasSteps: it.precedingSteps.length > 0 || it.inlineSteps.length > 0,
                      technicalOnly: it.technicalOnly,
                    })
                  }
                  scrollEl={feedScrollEl}
                  pinnedVisibleId={pinnedJumpMsgId}
                  resetKey={selectedConv?.id ?? activeAgentId ?? null}
                  onPauseDataPlane={handlePauseMediaDataPlane}
                  onVisibleRangeChange={({ startIndex, endIndex }) => {
                    if (isPreviewRuntime()) return;
                    const toPrefetch: string[] = [];
                    const end = Math.min(feedItems.length - 1, endIndex + 2);
                    const start = Math.max(0, startIndex - 1);
                    for (let i = start; i <= end; i += 1) {
                      const atts = feedItems[i]?.message?.attachments;
                      if (!Array.isArray(atts)) continue;
                      for (const att of atts) {
                        const fid = typeof att?.file_id === 'string' ? att.file_id.trim() : '';
                        if (fid && !prefetchedMediaIdsRef.current.has(fid)) {
                          prefetchedMediaIdsRef.current.add(fid);
                          toPrefetch.push(fid);
                        }
                      }
                    }
                    if (toPrefetch.length > 0) {
                      void prefetchMediaFiles(toPrefetch).catch(() => {});
                    }
                  }}
                  onRegisterJumpOffset={(fn) => {
                    virtualJumpOffsetRef.current = fn;
                  }}
                  renderItem={(item, idx) => {
                  const m = item.message;
                  // a day line where the day changes: the date once, the time under each message (owner 12-14)
                  const day = dayLabel(m.created_at);
                  const prevDay = idx > 0 ? dayLabel(feedItems[idx - 1].message.created_at) : '';
                  const node = ((): React.ReactNode => {
                  const isUser = m.role === 'user';
                  const isAssistant = !isUser;
                  const displayContent = item.cleanText;
                  const pos = groupPosition(feedItems, idx, (x) => (x.technicalOnly ? '__tech__' : x.message.role));
                  const showAvatar = isAssistant && showsAvatar(pos);
                  const radius = bubbleRadius(isUser ? 'user' : 'assistant', pos);
                  const gap = speakerGap(pos);
                  // the exact date and time of every message (owner 12-12)
                  const time = m.created_at ? formatMessageTime(m.created_at) : '';
                  const isLastMessage = m.id === lastUserOrAsstId && isAssistant && !sending;
                  // what Webbee did for this answer: her own words before it (shown as hers, owner 12-18: "for people it is
                  // all just Webbee"), and the steps -- folded into one quiet "N steps" in the line under the answer
                  const baseSteps: ActivityGroupEntry[] = !isAssistant
                    ? []
                    : turnActivitiesByMsgId[m.id] ||
                      (() => {
                        const persisted = extractPersistedMessageSteps(m);
                        return persisted.length > 0 ? persisted : isLastMessage ? lastTurnActivities : [];
                      })();
                  const msgSteps: ActivityGroupEntry[] =
                    item.precedingSteps.length > 0 || item.inlineSteps.length > 0
                      ? [...item.precedingSteps, ...baseSteps, ...item.inlineSteps]
                      : baseSteps;
                  // her words while she worked are among the steps, never a paragraph above the answer (owner 12-18)
                  const workSteps = turnSteps(msgSteps);
                  const stepsOpen = openStepsMsgId === m.id;

                  // coalesced technical-only tool-call transcript entries render as a single compact
                  // collapsible activity block instead of fragmented raw JSON/code chat bubbles (#11)
                  if (item.technicalOnly) {
                    if (workSteps.length === 0) return null;
                    return (
                      <div key={item.id || `msg_${idx}`} className="mt-1.5 pl-9 ws-remote-steps-only" data-testid={`remote-tech-steps-${item.id}`}>
                        <AgentActivityGroup entries={workSteps} running={false} defaultOpen={false} variant="terminal" compact />
                      </div>
                    );
                  }

                  // never an empty answer on screen (the server's placeholder while she works)
                  if (
                    isAssistant &&
                    !displayContent.trim() &&
                    !(Array.isArray(m.attachments) && m.attachments.length > 0) &&
                    !isFailedKind(messageKind(m.raw ?? (m as unknown as Record<string, unknown>)))
                  ) {
                    return null;
                  }
                  if (isAgentMessage(displayContent, m.surface)) {
                    return (
                      <div
                        key={m.id || `msg_${idx}`}
                        data-chat-msg-id={m.id || `msg_${idx}`}
                        className="flex justify-start mt-2"
                      >
                        <AgentMessageCard content={displayContent} time={time} />
                      </div>
                    );
                  }

                  const msgAnchorId = m.id || `msg_${idx}`;
                  const isPinnedMsg = pinnedMsgIds.includes(msgAnchorId);
                  const msgWhere = m.surface ? messageOriginPhrase(m.surface, null) : '';
                  const convCh = selectedConv
                    ? classifyConversationChannel(selectedConv as Partial<ConversationSummary> & Record<string, unknown>)
                    : null;
                  const convWhere = convCh ? originPhrase(convCh.kind, convCh.name) : '';
                  const where = msgWhere && msgWhere !== convWhere ? msgWhere : '';
                  const steeringAttr = isUser
                    ? resolveSteeringAttribution(m as unknown as Record<string, unknown>)
                    : null;
                  const surfaceBadge = steeringAttr?.surface
                    ? steeringAttr.surface
                    : where
                      ? toChatMessageSurface(m.surface)
                      : undefined;
                  const authorLabel = steeringAttr
                    ? [
                        tx(steeringAttr.kind === 'poke' ? 'steering.badge.poke' : 'steering.badge.steer'),
                        steeringAttr.actorLabel,
                      ]
                        .filter(Boolean)
                        .join(' · ')
                    : resolveChatMessageAuthor(m as unknown as Record<string, unknown>, isSharedThread);

                  return (
                    <div
                      key={msgAnchorId}
                      data-chat-msg-id={msgAnchorId}
                      className={`ws-4173-msg-anchor${flashedMsgId === msgAnchorId ? ' ws-4173-msg-flash' : ''}`}
                    >
                    <ChatBubble
                      role={isUser ? 'user' : 'assistant'}
                      content={displayContent}
                      radiusClass={radius}
                      showAvatar={showAvatar}
                      gapClass={gap}
                      authorLabel={authorLabel}
                      surfaceBadge={surfaceBadge}
                      speaking={speakingMsgId === m.id}
                      onSpeak={() => void handleSpeakMessage(m.id, displayContent)}
                      speakLabel={t('chat.voice_speak')}
                      actionsExtra={
                        wsLayout && selectedConv ? (
                          <ChatMessagePinButton
                            messageId={msgAnchorId}
                            pinned={isPinnedMsg}
                            onToggle={togglePinMessage}
                          />
                        ) : undefined
                      }
                      // In 4173 desktop mode, message actions & meta footer appear strictly on message hover (both user & assistant)
                      isLast={wsLayout ? false : isAssistant}
                      // the hover line is driven by the app itself (a CSS-only group hover proved unreliable)
                      onHoverChange={(h) => setHoveredMsgId((cur) => (h ? m.id : cur === m.id ? null : cur))}
                      above={
                        <>
                        {/* the kind of message above its bubble, as in the panel: function call, cloud agent... */}
                        {isAssistant && (
                          <MessageKindChip kind={messageKind(m.raw ?? (m as unknown as Record<string, unknown>))} />
                        )}                        </>
                      }
                      userContent={isUser ? (() => {
                              const { folder, text } = splitLocalFolderNote(m.content);
                              return (
                                <>
                                  {folder && (
                                    <div className="mb-1 inline-flex items-center gap-1 rounded bg-white/15 px-1.5 py-0.5 text-[10.5px] opacity-90">
                                      📁 {folder}
                                    </div>
                                  )}
                                  <div className="whitespace-pre-wrap break-words text-[13.5px]">{text}</div>
                                </>
                              );
                            })() : undefined}
                      extra={
                        (() => {
                          const inlineImages = extractChatInlineImages({
                            id: m.id,
                            role: m.role,
                            content: m.content,
                            created_at: m.created_at,
                            attachments: m.attachments,
                            metadata: m.metadata,
                            raw: m.raw,
                          });
                          const inlineAudio = extractChatInlineAudio({
                            id: m.id,
                            role: m.role,
                            content: m.content,
                            created_at: m.created_at,
                            attachments: m.attachments,
                            metadata: m.metadata,
                            raw: m.raw,
                          });
                          const visibleAttachments = Array.isArray(m.attachments)
                            ? m.attachments.filter(
                                (att) =>
                                  !(inlineImages.length > 0 && isInlineImageAttachment(att)) &&
                                  !(inlineAudio.length > 0 && isInlineAudioAttachment(att))
                              )
                            : [];
                          return (
                            <>
                              {stepsOpen && workSteps.length > 0 && (
                                <div className="mt-3" data-testid={`msg-activity-segments-${m.id}`}>
                                  <AgentActivityGroup entries={workSteps} running={false} defaultOpen variant="terminal" compact />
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
                              {visibleAttachments.length > 0 && (
                                <div className="mt-2 flex flex-wrap gap-1.5">
                                  {visibleAttachments.map((att, aIdx) => {
                                const fileName = 'truncate max-w-[160px]';
                                const chip = `inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-xs ${
 isUser ? 'bg-white/15 text-white' : 'pane-app border border-hair text-muted'
 }`;
                                // a file Webbee made is downloaded by a tap: a one-time link from the file bus, opened
                                // by the system, which saves it (owner 12-18: "she makes the PDF, nothing can be downloaded")
                                if (isAssistant && att.file_id) {
                                  return (
                                    <button
                                      type="button"
                                      key={`${att.file_id}_${aIdx}`}
                                      data-testid="message-file-download"
                                      title={tx('rightSidebar.files_open')}
                                      onClick={() =>
                                        setActiveFileViewer({
                                          id: `bus:${att.file_id}`,
                                          name: att.name || 'file',
                                          kind: classifyDesktopFileKind(att.name || 'file', att.mime_type),
                                          source: 'generated',
                                          mime: att.mime_type,
                                          size: att.size,
                                          fileId: att.file_id as string,
                                          messageId: m.id,
                                          role: 'assistant',
                                          createdAt: m.created_at,
                                        })
                                      }
                                      className={`${chip} hover:text-body transition-colors`}
                                    >
                                      <Download className="h-3 w-3 shrink-0" />
                                      <span className={fileName}>{att.name}</span>
                                    </button>
                                  );
                                }
                                return (
                                  <span key={`${att.file_id || att.name}_${aIdx}`} className={chip}>
                                    <Paperclip className="h-3 w-3 shrink-0" />
                                    <span className={fileName}>{att.name}</span>
                                  </span>
                                );
                                })}
                              </div>
                            )}
                          </>
                          );
                        })()
                      }
                      footer={
                        <>
                        {(time || (!surfaceBadge && where)) && (() => {
                          const footerWhere = surfaceBadge ? '' : where;
                          return (
                          <div
                            className={`flex items-center gap-1.5 text-2xs text-subtle ${
 isUser ? 'justify-end' : 'justify-start'
 }`}
                          >
                            {Boolean((m.metadata as Record<string, unknown> | null | undefined)?.outbox_key) && (
                              <span className="text-warning" title={tx('conversationsView.no_connection_the_message_goes')}>
                                {tx('conversationsView.waiting_to_send')}
                              </span>
                            )}
                            {footerWhere && <span>{footerWhere}</span>}
                            {footerWhere && time && <span aria-hidden="true">·</span>}
                            {time && <span className="tabular-nums">{time}</span>}
                            {/* every dot its own item of the line: the same gap on both sides (owner 12-18) */}
                            {workSteps.length > 0 && (footerWhere || time) && <span aria-hidden="true">·</span>}
                            {workSteps.length > 0 && (
                              <StepsToggle
                                count={workSteps.length}
                                open={stepsOpen}
                                onToggle={() => setOpenStepsMsgId((cur) => (cur === m.id ? null : m.id))}
                                testId={`msg-steps-toggle-${m.id}`}
                              />
                            )}
                            {/* the details (model, tokens, credits, message id) join this line on hover, as in the panel;
                                a message not stored yet has no id of its own, so no hidden place that would push its
                                time aside until the stored copy comes (owner 12-18: nothing jumps) */}
                            {!/^(local_|outbox_)/.test(m.id || '') && <span
                              className={`${hoveredMsgId === m.id ? 'opacity-100' : 'opacity-0'} focus-within:opacity-100 transition-opacity duration-200 inline-flex items-center gap-1.5`}
                            >
                              <MessageMetaRow meta={readMessageMeta(m.raw ?? (m as unknown as Record<string, unknown>), m.id)} inline />
                            </span>}
                          </div>
                          );
                        })()}

                        {/* a failed turn says so and offers to send the question again (owner 12-16) */}
                        {isAssistant && isLastMessage && !sending && isFailedKind(messageKind(m.raw ?? (m as unknown as Record<string, unknown>))) && (() => {
                          const lastAsk = [...messages.slice(0, idx)].reverse().find((x) => x.role === 'user' && x.content?.trim());
                          if (!lastAsk) return null;
                          return (
                            <div className="mt-2 pl-1" data-testid="message-retry">
                              <KitButton
                                id={`retry_${m.id}`}
                                label={tx('conversationsView.retry')}
                                icon="RotateCcw"
                                onPress={() => void handleSendText(lastAsk.content || '')}
                              />
                            </div>
                          );
                        })()}

                        {isLastMessage && latestChips.length > 0 && (
                          <div
                            data-testid="hub-suggested-chips"
                            className="mt-2 flex flex-wrap gap-1.5"
                            role="group"
                            aria-label={tx('conversationsView.suggested_replies')}
                          >
                            {latestChips.map((chip, cIdx) => (
                              <Button
                                key={`${chip.label}-${cIdx}`}
                                onClick={() => void handleSendText(chip.send)}
                                size="xs"
                              >
                                {chip.n !== null && (
                                  <span
                                    data-step-badge
                                    aria-hidden="true"
                                    className="inline-flex items-center justify-center w-[18px] h-[18px] rounded-full text-xs font-semibold bg-info/15 text-info border border-info/30"
                                  >
                                    {chip.n}
                                  </span>
                                )}
                                <span>{chip.label}</span>
                              </Button>
                            ))}
                          </div>
                        )}
                        </>
                      }
                    />
                    </div>
                  );
                  })();
                  return withDayLine(m.id || String(idx), day, prevDay, node);
                  }}
                />

                {/* Live Streaming Assistant Turn: conversational Guide messages + collapsible live steps + streaming reply */}
                {/* the turn while Webbee works: one calm line - her latest words or what she does now - where the
                    answer lands; the steps folded under it, to be opened and watched while she works (owner 12-18) */}
                {sending && (
                  <ChatLiveTurn
                    streamingText={streamingText}
                    line={liveLineOf(liveActivities, typingPhase) || t('chat.typing')}
                    steps={liveActivities}
                    stepsOpen={openStepsMsgId === LIVE_STEPS_ID}
                    onToggleSteps={() => setOpenStepsMsgId((cur) => (cur === LIVE_STEPS_ID ? null : LIVE_STEPS_ID))}
                    onOpenFileViewer={setActiveFileViewer}
                    onEditOrRegenerateImage={handleEditOrRegenerateImage}
                  />
                )}
                {!sending && remoteLiveStreaming && (
                  <ChatLiveTurn
                    streamingText={remoteStreamingText}
                    line={liveLineOf(remoteLiveActivities, remoteLivePhase) || t('chat.typing')}
                    steps={remoteLiveActivities}
                    stepsOpen={openStepsMsgId === LIVE_STEPS_ID}
                    onToggleSteps={() => setOpenStepsMsgId((cur) => (cur === LIVE_STEPS_ID ? null : LIVE_STEPS_ID))}
                    onOpenFileViewer={setActiveFileViewer}
                    onEditOrRegenerateImage={handleEditOrRegenerateImage}
                  />
                )}
              </div>
            );
          })() : null}
        </ChatFeed>
        </UnifiedChatFeedRegion>

        {/* Remote / external agent: explicit observation & steering bar; otherwise Floating Composer Island (Desktop) or Unified Prompt Composer (mobile) */}
        {observedRemoteAgent ? (
          <RemoteAgentSteeringBar
            agent={observedRemoteAgent}
            onDecideConfirmation={live?.decideConfirmation}
            busyGateId={live?.pendingGateId}
            canReleaseHere={canReleaseOnThisDevice()}
            unifiedComposer={
              wsLayout
                ? {
                    testId: 'composer',
                    composerMode: resolvedChatComposer.mode,
                    onComposerModeChange: resolvedChatComposer.permissions.canChangeMode
                      ? (nextMode) => {
                          const res = applyComposerModeChange({
                            scopeKey: activeChatComposerScopeKey,
                            mode: nextMode,
                            cloudSessionId: observedRemoteAgent.sessionId,
                            access: observedRemoteAgent.access ?? selectedConvAccess,
                            isSharedFromOther: observedRemoteAgent.isSharedFromOther,
                          });
                          setComposerNoAsking(res.noAsking);
                          effectiveUpdateSettings({ default_agent_mode: res.agentMode });
                        }
                      : undefined,
                    composerModel: resolvedChatComposer.model,
                    onComposerModelChange: resolvedChatComposer.permissions.canChangeModel
                      ? (nextModel) => {
                          const res = applyComposerModelChange({
                            scopeKey: activeChatComposerScopeKey,
                            model: nextModel,
                            cloudSessionId: observedRemoteAgent.sessionId,
                            access: observedRemoteAgent.access ?? selectedConvAccess,
                            isSharedFromOther: observedRemoteAgent.isSharedFromOther,
                          });
                          effectiveUpdateSettings({
                            default_model_tier: res.modelTier,
                          });
                        }
                      : undefined,
                    pairChatKey: activeChatComposerScopeKey,
                    pairChatName:
                      observedRemoteAgent.name ||
                      selectedConv?.title ||
                      tx('conversationsView.new_chat'),
                    pairableAgents: pairableWorkspaceAgents,
                    tandem: resolvedChatComposer.tandem,
                    canEditTandem: resolvedChatComposer.permissions.canEditRoom,
                    onSaveTandem: (cfg) => {
                      void syncComposerTandemWithRooms({
                        scopeKey: activeChatComposerScopeKey,
                        tandem: cfg,
                        primarySessionId: observedRemoteAgent.sessionId,
                        previousRoomId:
                          resolvedChatComposer.tandem?.roomId ?? observedRemoteAgent.roomId ?? null,
                        access: observedRemoteAgent.access ?? selectedConvAccess,
                        isSharedFromOther: observedRemoteAgent.isSharedFromOther,
                      }).then((r) => {
                        if (r.syncedToCloud) {
                          void refreshSidebarOrchestraRooms();
                          void live?.refresh?.();
                        }
                      });
                    },
                    onClearTandem: () => {
                      void syncComposerTandemWithRooms({
                        scopeKey: activeChatComposerScopeKey,
                        tandem: null,
                        primarySessionId: observedRemoteAgent.sessionId,
                        previousRoomId:
                          resolvedChatComposer.tandem?.roomId ?? observedRemoteAgent.roomId ?? null,
                        access: observedRemoteAgent.access ?? selectedConvAccess,
                        isSharedFromOther: observedRemoteAgent.isSharedFromOther,
                      }).then((r) => {
                        if (r.syncedToCloud) {
                          void refreshSidebarOrchestraRooms();
                          void live?.refresh?.();
                        }
                      });
                    },
                    voice: {
                      recording: chatVoice.recording,
                      transcribing: chatVoice.transcribing,
                      elapsedSec: chatVoice.elapsedSec,
                      bands: chatVoice.bands,
                      autoSend: chatVoice.autoSend,
                      onToggleRecord: () => void chatVoice.toggleRecord(),
                      onFinishAndSend: () => void chatVoice.finishAndSend(),
                      onCancelRecord: chatVoice.cancelRecord,
                      onToggleAutoSend: chatVoice.toggleAutoSend,
                      recordTitle: t('chat.voice_record'),
                      stopTitle: t('chat.voice_stop'),
                      transcribingTitle: t('chat.voice_transcribing'),
                    },
                    preferences: {
                      sendShortcut: chatVoice.sendShortcut,
                      onChangeSendShortcut: chatVoice.setSendShortcut,
                      ttsMode: (voicePref.reply_mode as UnifiedTtsReplyMode) || 'off',
                      onChangeTtsMode: (nextMode) => void handleSetVoiceReplyMode(nextMode),
                      ttsSpeed: chatVoice.ttsSpeed,
                      onChangeTtsSpeed: (speed) =>
                        chatVoice.setTtsSpeed(speed as 1 | 1.2 | 1.5 | 2 | 2.5),
                    },
                    onOpenLiveVoice: onOpenLiveVoice
                      ? () => {
                          mobileAudioPlayer.unlock();
                          onOpenLiveVoice();
                        }
                      : undefined,
                  }
                : undefined
            }
            onAfterSteer={() => {
              void live?.refresh?.();
              if (selectedConv?.id) {
                window.setTimeout(
                  () =>
                    void loadMessages(selectedConv.id, {
                      ownerId: observedRemoteAgent.ownerId,
                      silent: true,
                    }),
                  900
                );
              }
            }}
            onOpenAgentRoom={() => {
              requestOpenAgent(observedRemoteAgent.sessionId);
              if (onNavigate) onNavigate('agents');
              else shell?.setActiveNav?.('agents');
            }}
          />
        ) : isSharedViewOnlyConv ? (
          <div
            data-testid="shared-view-only-bar"
            className="shrink-0 px-3 sm:px-4 md:px-6 pb-3 pt-1"
          >
            <div className={`${CHAT_COLUMN} surface border px-3.5 py-2.5 flex items-center gap-2.5 text-xs text-muted`}>
              <Eye className="h-4 w-4 shrink-0 text-subtle" />
              <span className="leading-snug">{tx('remoteSteering.shared_view_only_chat')}</span>
            </div>
          </div>
        ) : wsLayout ? (
          <DesktopComposerIsland
            testId="composer"
            value={draftText}
            onChange={setDraftText}
            onSubmit={() => void submitDraft()}
            textareaRef={composerTextareaRef}
            running={sending}
            onStop={() => void handleStopTurn()}
            sendLabel={t('chat.send')}
            stopLabel={t('chat.stop')}
            placeholder={tx('conversationsView.ask_anything')}
            composerMode={resolvedChatComposer.mode}
            onComposerModeChange={
              resolvedChatComposer.permissions.canChangeMode
                ? (nextMode) => {
                    const res = applyComposerModeChange({
                      scopeKey: activeChatComposerScopeKey,
                      mode: nextMode,
                      access: selectedConvAccess,
                      isSharedFromOther: Boolean(
                        selectedConvAccess && isAccessSharedIn(selectedConvAccess)
                      ),
                    });
                    setComposerNoAsking(res.noAsking);
                    effectiveUpdateSettings({ default_agent_mode: res.agentMode });
                  }
                : undefined
            }
            composerModel={resolvedChatComposer.model}
            onComposerModelChange={
              resolvedChatComposer.permissions.canChangeModel
                ? (nextModel) => {
                    const res = applyComposerModelChange({
                      scopeKey: activeChatComposerScopeKey,
                      model: nextModel,
                      access: selectedConvAccess,
                      isSharedFromOther: Boolean(
                        selectedConvAccess && isAccessSharedIn(selectedConvAccess)
                      ),
                    });
                    effectiveUpdateSettings({
                      default_model_tier: res.modelTier,
                    });
                  }
                : undefined
            }
            pairChatKey={activeChatComposerScopeKey}
            pairChatName={selectedConv?.title || tx('conversationsView.new_chat')}
            pairableAgents={pairableWorkspaceAgents}
            tandem={resolvedChatComposer.tandem}
            canEditTandem={resolvedChatComposer.permissions.canEditRoom}
            onSaveTandem={(cfg) => {
              void syncComposerTandemWithRooms({
                scopeKey: activeChatComposerScopeKey,
                tandem: cfg,
                primarySessionId: selectedConv?.id ?? null,
                previousRoomId: resolvedChatComposer.tandem?.roomId ?? null,
                access: selectedConvAccess,
                isSharedFromOther: Boolean(
                  selectedConvAccess && isAccessSharedIn(selectedConvAccess)
                ),
              }).then((r) => {
                if (r.syncedToCloud) void refreshSidebarOrchestraRooms();
              });
            }}
            onClearTandem={() => {
              void syncComposerTandemWithRooms({
                scopeKey: activeChatComposerScopeKey,
                tandem: null,
                primarySessionId: selectedConv?.id ?? null,
                previousRoomId: resolvedChatComposer.tandem?.roomId ?? null,
                access: selectedConvAccess,
                isSharedFromOther: Boolean(
                  selectedConvAccess && isAccessSharedIn(selectedConvAccess)
                ),
              }).then((r) => {
                if (r.syncedToCloud) void refreshSidebarOrchestraRooms();
              });
            }}
            attachments={uploadedAttachments.map((att) => ({
              id: att.file_id || att.client_id,
              fileId: att.file_id || undefined,
              name: att.name,
              size: att.size,
              mimeType: att.mime_type,
              status: att.status,
              progress: att.progress,
              previewUrl: att.previewUrl,
              error: att.error,
            }))}
            attachmentsUploading={uploadingFiles}
            onRemoveAttachment={handleRemoveUploadedAttachment}
            onRetryAttachment={(id) => void handleRetryAttachment(id)}
            onAttachFiles={(files) => void handleUploadBrowserFiles(files)}
            attachDisabled={sending}
            attachTitle={t('chat.attach_file')}
            removeAttachmentTitle={t('chat.attach_remove')}
            queue={chatQueue.map((item) => ({
              id: item.id,
              text: item.text,
            }))}
            onRemoveQueued={(id) => setChatQueue((prev) => prev.filter((item) => item.id !== id))}
            onClearQueue={() => setChatQueue([])}
            voice={{
              recording: chatVoice.recording,
              transcribing: chatVoice.transcribing,
              elapsedSec: chatVoice.elapsedSec,
              bands: chatVoice.bands,
              autoSend: chatVoice.autoSend,
              onToggleRecord: () => void chatVoice.toggleRecord(),
              onFinishAndSend: () => void chatVoice.finishAndSend(),
              onCancelRecord: chatVoice.cancelRecord,
              onToggleAutoSend: chatVoice.toggleAutoSend,
              recordTitle: t('chat.voice_record'),
              stopTitle: t('chat.voice_stop'),
              transcribingTitle: t('chat.voice_transcribing'),
            }}
            preferences={{
              sendShortcut: chatVoice.sendShortcut,
              onChangeSendShortcut: chatVoice.setSendShortcut,
              ttsMode: (voicePref.reply_mode as UnifiedTtsReplyMode) || 'off',
              onChangeTtsMode: (nextMode) => void handleSetVoiceReplyMode(nextMode),
              ttsSpeed: chatVoice.ttsSpeed,
              onChangeTtsSpeed: (speed) => chatVoice.setTtsSpeed(speed as 1 | 1.2 | 1.5 | 2 | 2.5),
            }}
            settingsModeBadge={tx('unifiedPromptComposer.chat')}
            onOpenLiveVoice={
              onOpenLiveVoice
                ? () => {
                    mobileAudioPlayer.unlock();
                    onOpenLiveVoice();
                  }
                : undefined
            }
            aboveSlot={
              attachOpen ? (
                <div className="mb-2.5 surface border p-2.5">
                  <DFileUpload
                    node={{
                      id: 'desktop-chat-file-upload',
                      type: 'file_upload',
                      revision: uploadRevision,
                      props: {
                        accept: '*',
                        multiple: true,
                        max_size_mb: MAX_FILE_MB,
                        max_files: 10,
                        variant: 'compact',
                        show_previews: true,
                        title: t('chat.attach_drop_title'),
                        hint: t('chat.attach_drop_hint'),
                        statuses: uploadStatuses,
                        param_name: 'files',
                        on_upload: {
                          action: 'upload',
                          function: 'chat_upload_file',
                          params: {},
                        },
                      },
                    }}
                    onAction={handleFileUploadAction}
                  />
                </div>
              ) : null
            }
            settingsExtraSlot={
              <div className="flex flex-col gap-0.5">
                <Button variant="ghost" size="sm" fullWidth data-testid="composer-menu-telegram" className="justify-between text-left" onClick={() => void handleOpenTelegramModal()}>
                  <span className="flex items-center gap-2 min-w-0">
                    <SendIcon className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">
                      {telegramLinked
                        ? (tx('conversationsView.telegram_connected'))
                        : (tx('conversationsView.connect_telegram'))}
                    </span>
                  </span>
                  {telegramLinked && (
                    <span className="status-dot status-dot-work shrink-0" />
                  )}
                </Button>
                {enableLocalCoding && selectedConv && (
                  <Button variant="ghost" size="sm" fullWidth className="justify-start text-left" onClick={handleConnectComputer}>
                    <Laptop className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">
                      {tx('osAccess.connect_this_computer')}
                    </span>
                  </Button>
                )}
                {enableLocalCoding && (
                  <Button variant="ghost" size="sm" fullWidth className="justify-start text-left" onClick={() => void handlePickFolder()}>
                    <FolderOpen className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">
                      {tx('osAccess.restrict_to_folder')}
                    </span>
                  </Button>
                )}
                <Button
                  variant="ghost"
                  size="sm"
                  fullWidth
                  data-testid="composer-settings-remote-control-btn"
                  className="justify-between text-left"
                  onClick={() => setRemoteControlModalOpen(true)}
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <MonitorSmartphone className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">
                      {tx('unifiedSessionsHub.remote_control').replace(/:\s*$/, '')}
                    </span>
                  </span>
                </Button>
                <Button variant="ghost" size="sm" fullWidth className="justify-start text-left" onClick={() => setAttachOpen((v) => !v)}>
                  <Paperclip className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">
                    {attachOpen
                      ? (tx('conversationsView.hide_file_dropzone'))
                      : (tx('conversationsView.open_file_dropzone'))}
                  </span>
                </Button>
              </div>
            }
          />
        ) : (
        <UnifiedPromptComposer
          mode="chat"
          features={{
            voice: true,
            liveVoice: Boolean(onOpenLiveVoice),
            attachments: true,
            queueWhileRunning: true,
            settingsPopover: true,
          }}
          value={draftText}
          onChange={setDraftText}
          onSubmit={() => void submitDraft()}
          textareaRef={composerTextareaRef}
          running={sending}
          onStop={() => void handleStopTurn()}
          testIdPrefix="composer"
          fieldTestId="hub-composer-field"
          queueTestId="chat-message-queue"
          sendLabel={t('chat.send')}
          stopLabel={t('chat.stop')}
          placeholder={tx('conversationsView.ask_anything')}
          hideSendWhenEmpty={Boolean(onOpenLiveVoice)}
          attachments={uploadedAttachments.map((att) => ({
            id: att.file_id || att.client_id,
            fileId: att.file_id || undefined,
            name: att.name,
            size: att.size,
            mimeType: att.mime_type,
            status: att.status,
            progress: att.progress,
            previewUrl: att.previewUrl,
            error: att.error,
          }))}
          onRemoveAttachment={handleRemoveUploadedAttachment}
          onRetryAttachment={(id) => void handleRetryAttachment(id)}
          onAttachFiles={(files) => void handleUploadBrowserFiles(files)}
          attachActive={attachOpen}
          attachDisabled={sending}
          attachTitle={t('chat.attach_file')}
          removeAttachmentTitle={t('chat.attach_remove')}
          queue={chatQueue}
          onRemoveQueued={(id) => setChatQueue((prev) => prev.filter((item) => item.id !== id))}
          onClearQueue={() => setChatQueue([])}
          voice={{
            recording: chatVoice.recording,
            transcribing: chatVoice.transcribing,
            elapsedSec: chatVoice.elapsedSec,
            bands: chatVoice.bands,
            autoSend: chatVoice.autoSend,
            onToggleRecord: () => void chatVoice.toggleRecord(),
            onFinishAndSend: () => void chatVoice.finishAndSend(),
            onCancelRecord: chatVoice.cancelRecord,
            onToggleAutoSend: chatVoice.toggleAutoSend,
            recordTitle: t('chat.voice_record'),
            stopTitle: t('chat.voice_stop'),
            transcribingTitle: t('chat.voice_transcribing'),
          }}
          preferences={{
            sendShortcut: chatVoice.sendShortcut,
            onChangeSendShortcut: chatVoice.setSendShortcut,
            ttsMode: (voicePref.reply_mode as UnifiedTtsReplyMode) || 'off',
            onChangeTtsMode: (nextMode) => void handleSetVoiceReplyMode(nextMode),
            ttsSpeed: chatVoice.ttsSpeed,
            onChangeTtsSpeed: chatVoice.setTtsSpeed,
          }}
          onOpenLiveVoice={
            onOpenLiveVoice
              ? () => {
                  mobileAudioPlayer.unlock();
                  onOpenLiveVoice();
                }
              : undefined
          }
          aboveSlot={
            attachOpen ? (
              <div className="mb-2.5 surface border p-2.5">
                <DFileUpload
                  node={{
                    id: 'desktop-chat-file-upload',
                    type: 'file_upload',
                    revision: uploadRevision,
                    props: {
                      accept: '*',
                      multiple: true,
                      max_size_mb: MAX_FILE_MB,
                      max_files: 10,
                      variant: 'compact',
                      show_previews: true,
                      title: t('chat.attach_drop_title'),
                      hint: t('chat.attach_drop_hint'),
                      statuses: uploadStatuses,
                      param_name: 'files',
                      on_upload: {
                        action: 'upload',
                        function: 'chat_upload_file',
                        params: {},
                      },
                    },
                  }}
                  onAction={handleFileUploadAction}
                />
              </div>
            ) : null
          }
          settingsExtraSlot={
            <div className="flex flex-col gap-0.5">
              <Button variant="ghost" size="sm" fullWidth data-testid="composer-menu-telegram" className="justify-between text-left" onClick={() => void handleOpenTelegramModal()}>
                <span className="flex items-center gap-2 min-w-0">
                  <SendIcon className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">
                    {telegramLinked
                      ? (tx('conversationsView.telegram_connected'))
                      : (tx('conversationsView.connect_telegram'))}
                  </span>
                </span>
                {telegramLinked && (
                  <span className="status-dot status-dot-work shrink-0" />
                )}
              </Button>
              {enableLocalCoding && (
                <Button variant="ghost" size="sm" fullWidth className="justify-start text-left" onClick={() => void handlePickFolder()}>
                  <FolderOpen className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">
                    {tx('conversationsView.attach_workspace_folder')}
                  </span>
                </Button>
              )}
              <Button variant="ghost" size="sm" fullWidth className="justify-start text-left" onClick={() => setAttachOpen((v) => !v)}>
                <Paperclip className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">
                  {attachOpen
                    ? (tx('conversationsView.hide_file_dropzone'))
                    : (tx('conversationsView.open_file_dropzone'))}
                </span>
              </Button>
            </div>
          }
          bottomBarLeft={
            <TwoStepGateControl
              onOpenFullSettings={() => {
                if (onNavigate) onNavigate('settings');
                else shell?.setActiveNav?.('settings');
              }}
            />
          }
        />
        )}
        </UnifiedChatStage>

        <AgentRightSidebar
          open={effectiveRightOpen}
          onClose={closeRightSidebar}
          title={canonicalSelectedConvTitle || t('chat.title')}
          workspaceMode={enableLocalCoding && !observedRemoteAgent ? (selectedConv ? 'cloud' : 'computer') : 'cloud'}
          running={sending}
          usageMetrics={chatMetrics.hasData ? chatUsageMetrics : undefined}
          activities={sending ? liveActivities : lastTurnActivities}
          observedRemoteAgent={observedRemoteAgent}
          files={chatSidebarFiles}
          onOpenFile={setActiveFileViewer}
          onAskWebbeeToEditFile={handleAskWebbeeToEditFile}
          onAskWebbeeAboutPage={handleAskWebbeeAboutPage}
          sharedWith={
            selectedConv
              ? (computeShareSummaryForResource(
                  'conversation',
                  selectedConv.id,
                  cloudShares,
                  selectedConv.share_summary
                )?.recipients ?? [])
              : []
          }
          onConnectComputer={enableLocalCoding && !observedRemoteAgent && selectedConv ? handleConnectComputer : undefined}
          onPickFolder={enableLocalCoding && !observedRemoteAgent ? () => void handlePickFolder() : undefined}
          onOpenShare={
            selectedConv
              ? () =>
                  setShareModalTarget({
                    resource_type: 'conversation',
                    resource_id: selectedConv.id,
                    resource_label: selectedConv.title,
                    subtitle: tx('conversationsView.chat_history'),
                  })
              : undefined
          }
          onOpenAgentsRoom={
            observedRemoteAgent
              ? () => {
                  requestOpenAgent(observedRemoteAgent.sessionId);
                  if (onNavigate) onNavigate('agents');
                  else shell?.setActiveNav?.('agents');
                }
              : undefined
          }
        />
        {activeFileViewer && (
          <DesktopFileViewerModal
            file={activeFileViewer}
            onClose={() => setActiveFileViewer(null)}
            onAskWebbeeToEdit={handleAskWebbeeToEditFile}
          />
        )}
        </div>
      </div>
      )}

      {/* Remote Control Modal (portal-mounted on z-70 modal layer) */}
      <RemoteControlModal
        open={remoteControlModalOpen}
        onClose={() => setRemoteControlModalOpen(false)}
        testId="chat-remote-control-modal"
      />

      {/* Telegram Quick Connect Modal (1-to-1 with Panel /v1/connectors/telegram/*) */}
      {telegramModalOpen && (
        <div
          data-testid="telegram-connect-modal"
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center scrim backdrop-blur-xs p-3 sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Telegram"
          onClick={(e) => {
            if (e.target === e.currentTarget) setTelegramModalOpen(false);
          }}
        >
          <div className="w-full max-w-sm surface-overlay p-4 space-y-3.5 overflow-x-hidden">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2.5 min-w-0">
                <span className="icon-tile icon-tile-primary">
                  <SendIcon className="h-4 w-4" />
                </span>
                <div className="min-w-0">
                  <h3 className="text-sm font-semibold text-body truncate">Telegram</h3>
                  <p className="text-xs text-muted truncate">
                    {telegramLinked
                      ? (tx('conversationsView.webbee_bot_linked_to_your'))
                      : (tx('conversationsView.chat_with_webbee_from_telegram'))}
                  </p>
                </div>
              </div>
              <IconButton label={t('apps.close')} icon={<X className="h-4 w-4" />} onClick={() => setTelegramModalOpen(false)} />
            </div>

            {telegramError && (
              <div className="notice notice-danger px-3 py-2 text-xs text-danger break-words">
                {telegramError}
              </div>
            )}

            <div className="flex flex-col gap-2">
              {telegramLinked ? (
                <>
                  <div className="flex items-center gap-2 surface px-3 py-2.5 text-xs text-body">
                    <span className="status-dot status-dot-work shrink-0" />
                    <span>{tx('conversationsView.telegram_is_connected')}</span>
                  </div>
                  <Button variant="primary"
                    onClick={() => void openExternalUrl('https://t.me/webbee_tg_bot')}
                    className="border text-sm w-full transition-opacity"
                  >
                    <SendIcon className="h-3.5 w-3.5" />
                    <span>{tx('conversationsView.open_webbee_tg_bot')}</span>
                  </Button>
                  <Button variant="danger"
                    disabled={telegramBusy}
                    onClick={() => void handleUnlinkTelegram()}
                    className="text-sm w-full"
                  >
                    {tx('conversationsView.disconnect_telegram')}
                  </Button>
                </>
              ) : (
                <>
                  <Button variant="primary"
                    disabled={telegramBusy}
                    onClick={() => void handleConnectTelegram()}
                    className="border text-sm w-full transition-opacity"
                  >
                    <SendIcon className="h-3.5 w-3.5" />
                    <span>
                      {telegramBusy
                        ? (tx('conversationsView.creating_link'))
                        : (tx('conversationsView.open_in_telegram'))}
                    </span>
                  </Button>
                  {telegramDeepLink && (
                    <Button
                      fullWidth
                      leading={telegramCopied ? <Check className="h-3.5 w-3.5 text-primary" /> : <Copy className="h-3.5 w-3.5 text-muted" />}
                      onClick={() => {
                        void navigator.clipboard?.writeText(telegramDeepLink).catch(() => {});
                        setTelegramCopied(true);
                      }}
                    >
                      {telegramCopied ? (tx('conversationsView.link_copied')) : (tx('conversationsView.copy_link_url'))}
                    </Button>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {showDeployAgentModal && (
        <div
          data-testid="deploy-agent-modal"
          className="fixed inset-0 z-50 flex items-center justify-center scrim backdrop-blur-xs p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="deploy-agent-modal-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowDeployAgentModal(false);
          }}
        >
          <div className="w-full max-w-md surface-overlay p-5 space-y-4 overflow-hidden">
            <div className="flex items-center justify-between gap-3 pb-1 border-b divide-hairline">
              <div className="flex items-center gap-2.5 min-w-0">
                <span className="icon-tile icon-tile-primary">
                  <Bot className="h-5 w-5" />
                </span>
                <div className="min-w-0">
                  <h3 id="deploy-agent-modal-title" className="text-sm font-semibold text-body truncate">
                    {tx('conversationsView.new_webbee_code_agent')}
                  </h3>
                  <p className="text-xs text-muted truncate">
                    {tx('conversationsView.local_autonomous_agent_on_your')}
                  </p>
                </div>
              </div>
              <IconButton label={t('apps.close')} icon={<X className="h-4 w-4" />} size="sm" onClick={() => setShowDeployAgentModal(false)} />
            </div>

            <div className="surface-raised p-3 text-xs text-body leading-relaxed space-y-1.5">
              <div className="font-medium text-body flex items-center gap-1.5">
                <Bot className="h-3.5 w-3.5 text-primary shrink-0" />
                <span>{tx('conversationsView.what_is_an_agent_and')}</span>
              </div>
              <p className="text-muted text-2xs sm:text-xs">
                {tx('conversationsView.an_agent_runs_in_an')}
              </p>
            </div>

            <div className="space-y-1.5">
              <label className="text-2xs font-semibold uppercase tracking-wider text-muted block">
                {tx('conversationsView.project_folder')}
              </label>
              {deployModalFolder ? (
                <AttachedResourceRow
                  size="md"
                  testId="deploy-modal-folder-row"
                  detachTestId="deploy-modal-detach-folder-btn"
                  icon={<Folder className="h-4 w-4 shrink-0" />}
                  label={deployModalFolder.name}
                  sublabel={deployModalFolder.path}
                  title={tx('osAccess.change_folder')}
                  onSelect={async () => {
                    const p = await pickProjectFromOs();
                    if (p) setDeployModalFolder(p);
                  }}
                  onDetach={() => setDeployModalFolder(null)}
                  detachLabel={tx('osAccess.remove_folder_limit')}
                />
              ) : (
                <div className="space-y-2">
                  <div
                    data-testid="deploy-modal-computer-scope-box"
                    className="surface-raised border p-2.5 flex items-start gap-2.5"
                  >
                    <Laptop className="h-4 w-4 text-primary shrink-0 mt-0.5" />
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="text-xs font-semibold text-body">
                        {tx('osAccess.new_agent_computer_title')}
                      </div>
                      <p className="text-2xs text-muted leading-relaxed">
                        {tx('osAccess.new_agent_computer_hint')}
                      </p>
                    </div>
                  </div>
                  <Button
                    fullWidth
                    size="sm"
                    className="border-dashed text-primary"
                    leading={<FolderOpen className="h-3.5 w-3.5" />}
                    onClick={async () => {
                      const p = await pickProjectFromOs();
                      if (p) setDeployModalFolder(p);
                    }}
                  >
                    {tx('osAccess.restrict_to_folder')}
                  </Button>
                </div>
              )}
            </div>

            <div className="space-y-1.5">
              <label className="text-2xs font-semibold uppercase tracking-wider text-muted block">
                {tx('conversationsView.agent_name_optional')}
              </label>
              <Input
                type="text"
                value={deployModalTitle}
                onChange={(e) => setDeployModalTitle(e.target.value)}
                placeholder={
                  deployModalFolder
                    ? deployModalFolder.name
                    : (tx('conversationsView.e_g_api_refactor'))
                }
                size="sm" className="w-full" />
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t divide-hairline">
              <Button
                onClick={() => setShowDeployAgentModal(false)}
                className="text-sm"
              >
                {tx('conversationsView.cancel')}
              </Button>
              <Button variant="primary"
                onClick={handleConfirmDeployAgent}
                className="border text-sm transition-opacity"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>{tx('conversationsView.create_agent')}</span>
              </Button>
            </div>
          </div>
        </div>
      )}

      <NewProjectDialog
        open={creatingProject}
        needsFolder={enableLocalCoding}
        onPickFolder={pickProjectFromOs}
        folderError={folderPickError}
        onClose={() => setCreatingProject(false)}
        onCreate={(name, folder) => void handleCreateChatProject(name, folder)}
      />

      {/* "Add an agent to this project": the simple window; exact rights open the Share window (one door) */}
      <AddAgentToProjectDialog
        open={Boolean(addAgentProject)}
        project={addAgentProject}
        localAgents={enableLocalCoding ? agentSessions : []}
        liveAgents={live?.agents ?? []}
        localMachineCtx={localMachineCtx}
        alreadyIn={
          new Set(
            addAgentProject
              ? [
                  ...agentSharesOfProject(addAgentProject.id).map((sh) => sh.grantee_id),
                  ...agentSessions.filter((s) => s.joinProject?.id === addAgentProject.id).map((s) => agentCloudId(s) || s.id),
                ]
              : []
          )
        }
        joinLater={addAgentProject ? (agentId, right) => joinProjectLater(addAgentProject, agentId, right) : undefined}
        projectOf={projectOfAgent}
        preselect={addAgentPreselect}
        onClose={() => {
          setAddAgentProject(null);
          setAddAgentPreselect(null);
        }}
        onAdded={handleCloudShareCreated}
        onNewAgent={enableLocalCoding && addAgentProject ? () => handleDeployAgentInChatProject(addAgentProject) : undefined}
        onAdvanced={() => {
          const proj = addAgentProject;
          setAddAgentProject(null);
          if (proj) setShareModalTarget(projectShareTarget(proj, 'agent'));
        }}
      />
      <ShareModal
        open={Boolean(shareModalTarget)}
        // the project a chat or an agent is in, said at the top (owner 12-18)
        target={
          shareModalTarget
            ? {
                ...shareModalTarget,
                inProject:
                  shareModalTarget.resource_type === 'agent'
                    ? projectOfAgent(shareModalTarget.resource_id)?.name ?? null
                    : shareModalTarget.resource_type === 'conversation'
                      ? (() => {
                          const conv = conversations.find((c) => c.id === shareModalTarget.resource_id);
                          const pid = conv ? getConvProjectId(conv) : null;
                          return chatProjects.find((p) => p.id === pid)?.name ?? null;
                        })()
                      : null,
              }
            : null
        }
        shares={cloudShares}
        syncMode={sharesSyncMode}
        agencies={shareAgencies}
        roles={shareRoles}
        availableAgents={availableShareAgents}
        onClose={() => setShareModalTarget(null)}
        onShareCreated={handleCloudShareCreated}
        onShareUpdated={handleCloudShareUpdated}
        onShareDeleted={handleCloudShareDeleted}
      />
      <ProjectRoutineModal
        open={routineModalState.open}
        projects={chatProjects.map((p) => ({ id: p.id, name: p.name }))}
        initialProjectId={routineModalState.projectId}
        initialPresetId={routineModalState.presetId}
        onClose={() => setRoutineModalState({ open: false, projectId: null })}
        onCreated={handleRoutineCreated}
      />
      <SocialShareCardModal
        open={socialShareOpen}
        onClose={() => setSocialShareOpen(false)}
        kind="chat"
        title={selectedConv?.title || tx('workspace.sidebar.new_chat')}
        projectName={
          selectedConv
            ? chatProjects.find((p) => p.id === getConvProjectId(selectedConv))?.name ?? null
            : null
        }
        metrics={chatMetrics}
      />
    </div>
  );
};
