import { MAX_FILE_BUS_UPLOAD_BYTES, MAX_FILE_MB } from '../../lib/fileLimits';
import { saveAccountVoice, type VoiceReplyMode } from '../../lib/voicePrefs';
import { useStickToBottom } from '../../lib/stickToBottom';
import { agentCloudId, sameAnswerIndex, sameTextIndex, turnAnswerIndex, type AgentFileRef, type QueuedMessageItem } from './agentSessionsStore';

/** the person's own line shows the names of the files that went with it */
function withFileNames(text: string, files?: AgentFileRef[]): string {
  if (!files || !files.length) return text;
  return [text, ...files.map((f) => `📎 ${f.name}`)].filter(Boolean).join('\n');
}
import { useExclusivePopover } from '../../lib/popover';
import { DEPLOY_AGENT_EVENT, takeDeployAgentRequest } from '../../lib/deployAgentRequest';
import { SidebarSectionHeader, sidebarSectionClass, useSectionOpen } from '../../components/SidebarSection';
import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  DButton,
  DFileUpload,
  type UIAction,
} from '@imperal/ui-kit';
import {
  RefreshCw,
  Search,
  MessageSquare,
  Terminal,
  Globe,
  Send as SendIcon,
  FolderGit2,
  Volume2,
  VolumeX,
  Trash2,
  Pencil,
  Check,
  X,
  FolderOpen,
  PanelLeftOpen,
  Paperclip,
  Hash,
  Copy,
  Plus,
  Bot,
  Smartphone,
  Clock,
  Folder,
  FolderPlus,
  Pin,
  GripVertical,
  Share2,
  Users,
  ShieldCheck,
  ChevronDown,
  Network,
} from 'lucide-react';
import type {
  CloudAgency,
  CloudRole,
  CloudShareRecord,
  FilePlace,
} from '../../types';
import {
  buildPreviewAgencies,
  buildPreviewRoles,
  buildPreviewShares,
  computeShareSummaryForResource,
  getDefaultCentralShareTransport,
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
import { api } from '../../lib/api';
import { uploadFileToBus, uploadLocalPathToBus } from '../../lib/files';
import {
  consumePendingNotificationTarget,
  notifyWebbeeAttention,
  WEBBEE_NOTIFICATION_CLICK_EVENT,
  type NotificationClickTarget,
} from '../../lib/notifications';
import { useI18n, formatIsoShort, formatIsoExact, formatMessageTime, isPreviewRuntime, UiMarkdown } from '../../lib/ui-helpers';
import { ChatErrorLine } from '../../components/ChatErrorLine';
import { EmptyActions } from '../../components/EmptyActions';
import { AddAgentToProjectDialog } from '../../components/AddAgentToProjectDialog';
import { HiveCell, type Resident } from '../../components/HiveResidents';
import { accountTotals } from '../../lib/sessionTotals';

/** steps the cloud asks for itself, not the agent's work: refreshing the code index */
const isCloudBookkeeping = (tool: string) => /^intel_sync_(local|remote)$/.test(tool);
import { agentDisplayName, agentStateWord, agentWhere, isPersonChat } from '../../lib/agentDirectory';
import { HiveHome } from '../../components/HiveHome';
import { useLiveCenterOptional } from '../verification/LiveCenter';
import { requestOpenAgent } from '../../lib/openAgentRequest';
import { createProject, projectShareTarget, removeProject, renameProject } from './projectActions';
import { ANSWER_COLUMN } from '../../components/chatLayout';
import { AgentMessageCard } from '../../components/AgentMessageCard';
import { ChatBubble } from '../../components/ChatBubble';
import { CloudSyncBadge } from '../../components/CloudSyncBadge';
import { ProjectRow } from '../../components/ProjectRow';
import { WebbeeAvatar } from '../../components/WebbeeAvatar';
import { ChatLoadingPlaceholder } from '../../components/ChatLoadingPlaceholder';
import { MessageMetaRow, readMessageMeta } from '../../components/MessageMetaRow';
import { MessageKindChip, messageKind } from '../../components/MessageKindChip';
import { checkNow as checkConnectivityNow, getConnectivity } from '../../lib/connectivity';
import { OUTBOX_SENT_EVENT, enqueueOutbox, isNetworkFailure, listOutbox } from '../../lib/outbox';
import { isAgentMessage, splitLocalFolderNote } from '../../lib/agentMessage';
import {
  finalEndsRun,
  finalNotes,
  guideLine,
  parseMode,
  parseProof,
  proofLines,
  strictRaised,
} from '../../lib/proofs';
import { nextUsage, spendNote, turnFooterLine } from '../../lib/usageSplit';
import { friendlyChatError, runFrame } from '../../lib/runFrames';
import { clampHistoryWidth } from '../../lib/uiLayout';
import { SidebarResizeHandle } from '../../components/SidebarResizeHandle';
import {
  buildChannelGroups,
  classifyConversationChannel,
  messageOriginPhrase,
  originHint,
  originPhrase,
} from '../../lib/channelGroups';

function getChannelLabel(
  conv: Partial<ConversationSummary> & Record<string, unknown>,
  isRu: boolean
): string {
  const ch = classifyConversationChannel(conv);
  return isRu ? ch.nameRu : ch.nameEn;
}
import { useOptionalDesktopShell } from '../../components/DesktopShellContext';
import {
  createLocalAgentSession,
  loadPersistedAgentSessions,
  savePersistedAgentSessions,
  type AgentSessionRuntimeState,
} from './agentSessionsStore';
import { LocalAgentPane } from './LocalAgentPane';
import { toolDurationMs } from './toolDuration';
import {
  UnifiedPromptComposer,
  type UnifiedTtsReplyMode,
} from '../../components/UnifiedPromptComposer';
import { createAttachmentPreviewUrl } from '../../components/FileAttachmentStrip';
import { useVoiceDictation } from '../../hooks/useVoiceDictation';
import {
  AgentActivityGroup,
  GuideDialogueMessage,
  type ActivityGroupEntry,
} from '../../components/FunctionCallBlock';
import {
  appendChatStreamStep,
  completePendingSteps,
  extractPersistedMessageSteps,
  formatChatPhaseLabel,
  mergeFunctionsCalled,
  splitActivitySegments,
} from './chatStreamSteps';
import {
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
  mobileAudioPlayer,
  sanitizeSpeakText,
} from '../mobile/mobileVoice';
import { getClientSurface } from '../mobile/platform';
import type {
  AgentEventPayload,
  AgentMode,
  AgentTimelineItem,
  ChatAttachmentRef,
  ChatSendResponse,
  ConversationMessage,
  ConversationSummary,
  DesktopSettings,
  ModelTier,
  NavSection,
  RoomGroup,
  RoomsSnapshot,
  VoiceReplyPref,
  WorkspaceProject,
} from '../../types';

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

type UploadStatusMap = Record<string, { status: 'uploading' | 'ready' | 'error'; error?: string }>;

function getBubbleRadius(role: string, pos: 'first' | 'middle' | 'last' | 'single'): string {
  if (pos === 'single') {
    return role === 'user' ? 'rounded-2xl rounded-br-sm' : 'rounded-2xl rounded-bl-sm';
  }
  if (role === 'user') {
    switch (pos) {
      case 'first':
        return 'rounded-2xl rounded-br-sm';
      case 'middle':
        return 'rounded-2xl rounded-r-sm';
      case 'last':
        return 'rounded-2xl rounded-tr-sm';
    }
  } else {
    switch (pos) {
      case 'first':
        return 'rounded-2xl rounded-bl-sm';
      case 'middle':
        return 'rounded-2xl rounded-l-sm';
      case 'last':
        return 'rounded-2xl rounded-tl-sm';
    }
  }
  return 'rounded-2xl';
}

function getGroupPosition(
  list: ConversationMessage[],
  index: number
): 'first' | 'middle' | 'last' | 'single' {
  const cur = list[index];
  const prev = index > 0 ? list[index - 1] : null;
  const next = index < list.length - 1 ? list[index + 1] : null;
  const samePrev = prev && prev.role === cur.role;
  const sameNext = next && next.role === cur.role;
  if (!samePrev && !sameNext) return 'single';
  if (!samePrev && sameNext) return 'first';
  if (samePrev && sameNext) return 'middle';
  return 'last';
}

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
  gateway_url: 'https://auth.imperal.io',
  panel_url: 'https://panel.imperal.io',
  theme: 'dark',
  language: 'auto',
  default_agent_mode: 'default',
  default_model_tier: '',
  marathon_mode: true,
  show_thinking: true,
  show_kernel_notes: false,
  auto_approve_reads: true,
  terminal_shell: '',
  terminal_font_size: 13,
  editor_font_size: 13,
  editor_word_wrap: true,
  editor_show_hidden: false,
  notifications_desktop: true,
  notifications_sound: true,
  coding_remote_sync: true,
  compact_sidebar: true,
};

function buildPreviewConversations(isRu: boolean): ConversationSummary[] {
  const now = Date.now();
  return [
    {
      id: 'preview_desktop_1',
      title: isRu ? 'Архитектура Webbee Desktop' : 'Webbee Desktop Architecture',
      room_id: '',
      room_name: '',
      surface: 'desktop',
      updated_at: new Date(now - 2 * 60_000).toISOString(),
      message_count: 14,
      last_message_preview: isRu ? 'Обновили Conversations и START-меню' : 'Unified Conversations & START launcher',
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
      title: isRu ? 'Аналитика биллинга' : 'Billing Analytics',
      room_id: '',
      room_name: '',
      surface: 'web-panel',
      updated_at: new Date(now - 45 * 60_000).toISOString(),
      message_count: 6,
    },
    {
      id: 'preview_tg_1',
      title: isRu ? 'Быстрый статус из Telegram' : 'Quick Telegram Status',
      room_id: '',
      room_name: '',
      surface: 'telegram',
      updated_at: new Date(now - 90 * 60_000).toISOString(),
      message_count: 4,
    },
    {
      id: 'preview_ios_1',
      title: isRu ? 'Голосовая заметка с iPhone' : 'iPhone Voice Note',
      room_id: '',
      room_name: '',
      surface: 'ios',
      updated_at: new Date(now - 140 * 60_000).toISOString(),
      message_count: 3,
    },
    {
      id: 'preview_auto_1',
      title: isRu ? 'Ночной аудит серверов' : 'Nightly Server Audit',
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

/** "Today", "Yesterday" or the date - the line between days in a chat */
function dayLabel(iso: string | undefined | null, isRu: boolean): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const now = new Date();
  const y = new Date(now);
  y.setDate(now.getDate() - 1);
  if (d.toDateString() === now.toDateString()) return isRu ? 'Сегодня' : 'Today';
  if (d.toDateString() === y.toDateString()) return isRu ? 'Вчера' : 'Yesterday';
  return new Intl.DateTimeFormat(undefined, {
    day: 'numeric',
    month: 'long',
    ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' as const } : {}),
  }).format(d);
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
  const isRu = locale === 'ru';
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
  const [drawerOpen, setDrawerOpen] = useState(false);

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
    isRu,
  });
  notificationSettingsRef.current = {
    notifications_desktop: effectiveSettings.notifications_desktop,
    notifications_sound: effectiveSettings.notifications_sound,
    language: effectiveSettings.language,
    isRu,
  };
  const remoteAgentAbortRef = useRef<Record<string, AbortController>>({});

  const activeAgent = useMemo(
    () => (enableLocalCoding && activeAgentId ? agentSessions.find((s) => s.id === activeAgentId) ?? null : null),
    [enableLocalCoding, activeAgentId, agentSessions]
  );

  // Persist local/remote coding agent sessions across desktop restarts
  useEffect(() => {
    if (!enableLocalCoding || isPreviewRuntime()) return;
    savePersistedAgentSessions(agentSessions);
  }, [enableLocalCoding, agentSessions]);

  const [loadingList, setLoadingList] = useState(true);
  const [loadingMessages, setLoadingMessages] = useState(false);
  // switching chats (owner 12-12): a chat seen before shows its messages at once from memory and refreshes quietly;
  // a new one shows a loading placeholder; a late answer of a chat left behind never overwrites the current one
  const messageCacheRef = useRef<Map<string, ConversationMessage[]>>(new Map());
  const latestConvIdRef = useRef<string | null>(null);
  const [hoveredMsgId, setHoveredMsgId] = useState<string | null>(null);
  useEffect(() => {
    const id = latestConvIdRef.current;
    if (id && messages.length > 0) messageCacheRef.current.set(id, messages);
  }, [messages]);
  const [error, setErrorRaw] = useState<string | null>(null);
  // every chat error passes one door: out of credits (402) reads as the top-up message, not raw gateway text
  const setError = useCallback(
    (v: string | null) => setErrorRaw(v ? friendlyChatError(v, t) : v),
    [t]
  );

  // Live streaming turn state
  const [sending, setSending] = useState(false);
  const [chatQueue, setChatQueue] = useState<Array<{ id: string; text: string; createdAt: number }>>([]);
  const drainingAgentQueuesRef = useRef<Set<string>>(new Set());
  const drainingChatQueueRef = useRef(false);
  const [typingPhase, setTypingPhase] = useState<string | null>(null);
  const [streamingText, setStreamingText] = useState<string>('');
  const [activeAssistantMsgId, setActiveAssistantMsgId] = useState<string | null>(null);
  const [activeWorkflowId, setActiveWorkflowId] = useState<string | null>(null);
  const [liveActivities, setLiveActivities] = useState<ActivityGroupEntry[]>([]);
  const [lastTurnActivities, setLastTurnActivities] = useState<ActivityGroupEntry[]>([]);
  const [turnActivitiesByMsgId, setTurnActivitiesByMsgId] = useState<Record<string, ActivityGroupEntry[]>>({});
  const [lastTurnChips, setLastTurnChips] = useState<NextStepChip[]>([]);
  const [, setTurnCreditsUsed] = useState<number | null>(null);

  // Rename / edit / delete / projects / pin state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [deletingConvId, setDeletingConvId] = useState<string | null>(null);
  const [, setDeletingProjectId] = useState<string | null>(null);
  const [deletingAgentId, setDeletingAgentId] = useState<string | null>(null);
  const [assigningProjectConvId, setAssigningProjectConvId] = useState<string | null>(null);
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
  const [newProjectName, setNewProjectName] = useState('');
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
    isPreviewRuntime() ? buildPreviewShares(isRu) : loadLocalShares()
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
  const [dragOver, setDragOver] = useState(false);
  const clientSurface = useMemo(() => getClientSurface(), []);
  const isMobileSurface = clientSurface === 'ios' || clientSurface === 'android-phone';
  const [telegramModalOpen, setTelegramModalOpen] = useState(false);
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
          isRu: notifCfg.isRu,
        });
      } else if (evt.kind === 'final' && finalEndsRun(evt as Record<string, unknown>)) {
        const notifCfg = notificationSettingsRef.current;
        void notifyWebbeeAttention({
          kind: 'reply',
          preview: evt.text,
          agentId: notifAgentId,
          settings: notifCfg,
          isRu: notifCfg.isRu,
        });
      } else if (evt.kind === 'late_answer' && evt.text) {
        const notifCfg = notificationSettingsRef.current;
        void notifyWebbeeAttention({
          kind: 'reply',
          preview: evt.text,
          agentId: notifAgentId,
          settings: notifCfg,
          isRu: notifCfg.isRu,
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
                  text: formatChatPhaseLabel('context', notificationSettingsRef.current.isRu),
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
              formatChatPhaseLabel(phase, notificationSettingsRef.current.isRu);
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
            const answered = evt.text
              ? ai >= 0
                ? target.timeline.map((m, i) => (i === ai ? { ...m, text: evt.text as string, streaming: false, ...(serverId ? { serverId } : {}) } : m))
                : [...target.timeline, { id: makeId('final'), kind: 'assistant' as const, text: evt.text, timestamp: now, streaming: false, ...(serverId ? { serverId } : {}) }]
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
            const footer = turnFooterLine(evt as Record<string, unknown>, usage, t);
            // the turn's cost sits under its answer, seen on hover (not a line of its own)
            const lastAnswer = target.timeline.map((m) => m.kind).lastIndexOf('assistant');
            next =
              footer && lastAnswer >= 0
                ? { ...target, usage, timeline: target.timeline.map((m, i) => (i === lastAnswer ? { ...m, usageLine: footer } : m)) }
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
                  ? isRu
                    ? 'Облако больше не ждёт этот шаг агента - похоже, ход уже закончился. Напиши агенту ещё раз, чтобы продолжить.'
                    : 'The cloud no longer waits for this step of the agent - the turn seems to have ended. Write to the agent again to go on.'
                  : code === 'cancel_unconfirmed'
                    ? isRu
                      ? 'Остановлено здесь. Облако пока не подтвердило остановку - ход может доработать там.'
                      : 'Stopped here. The cloud has not confirmed the stop yet - the turn may still finish there.'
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

  const pickProjectFromOs = useCallback(async (): Promise<WorkspaceProject | null> => {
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
    } catch {
      return null;
    }
  }, [onSelectProject]);

  const [showDeployAgentModal, setShowDeployAgentModal] = useState(false);
  const [deployModalFolder, setDeployModalFolder] = useState<WorkspaceProject | null>(null);
  const [deployModalTitle, setDeployModalTitle] = useState('');
  const [deployModalMode, setDeployModalMode] = useState<AgentMode>('default');

  const handleOpenDeployModal = useCallback((preselectedProject?: WorkspaceProject | null) => {
    setDeployModalFolder(preselectedProject !== undefined ? preselectedProject : activeProject ?? null);
    setDeployModalTitle('');
    setDeployModalMode((effectiveSettings?.default_agent_mode as AgentMode) || 'default');
    setShowDeployAgentModal(true);
  }, [activeProject, effectiveSettings]);

  const handleConfirmDeployAgent = useCallback(() => {
    if (!enableLocalCoding) return;
    const nextSession = createLocalAgentSession(
      agentSessionsRef.current.length + 1,
      { ...effectiveSettings, default_agent_mode: deployModalMode },
      deployModalFolder,
      deployModalTitle.trim() || undefined
    );
    setAgentSessions((prev) => [nextSession, ...prev]);
    setActiveAgentId(nextSession.id);
    setShowDeployAgentModal(false);
    setDrawerOpen(false);
  }, [enableLocalCoding, effectiveSettings, deployModalMode, deployModalFolder, deployModalTitle]);

  const handleDeployNewAgent = useCallback(
    (projectOverride?: WorkspaceProject | null) => {
      handleOpenDeployModal(projectOverride);
    },
    [handleOpenDeployModal]
  );

  const handleDeployAgentInPickedFolder = useCallback(async () => {
    handleOpenDeployModal();
  }, [handleOpenDeployModal]);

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
        title: s.kind === 'local' ? proj.name : s.title,
        updatedAt: new Date().toISOString(),
      }));
    },
    [pickProjectFromOs, updateAgentSession]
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
    async (sessionId: string, text: string, files?: AgentFileRef[]) => {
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
                isRu: notifCfg.isRu,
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
      const rootPath = boundProject?.path;
      if (!rootPath) {
        updateAgentSession(sessionId, (s) => ({
          ...s,
          running: false,
          timeline: [
            ...s.timeline,
            {
              id: `note_no_folder_${Date.now()}`,
              kind: 'error',
              text: isRu
                ? 'Сначала выберите папку проекта для этой сессии агента, чтобы он работал строго изолированно в своём каталоге.'
                : 'Select a project folder for this agent session first so it runs strictly isolated in its own directory.',
              timestamp: Date.now(),
            },
          ],
        }));
        return;
      }

      try {
        const res = await invokeCommand<{ run_id: string; session_id?: string }>('start_agent_turn', {
          request: {
            workspace_root: rootPath,
            task: text,
            mode: session.mode,
            model_tier: session.modelTier || null,
            marathon: session.marathon,
            slot_id: session.slotId,
            kernel_notes: effectiveSettings.show_kernel_notes,
            file_refs: files && files.length ? files : null,
          },
        });
        const fullRunId = String(res.session_id || res.run_id || '').trim() || null;
        updateAgentSession(sessionId, (s) => ({
          ...s,
          activeRunId: fullRunId,
          updatedAt: new Date().toISOString(),
        }));
        if (fullRunId) onActiveSessionChange?.(fullRunId);
      } catch (err) {
        updateAgentSession(sessionId, (s) => ({
          ...s,
          running: false,
          timeline: [
            ...s.timeline,
            {
              id: `err_turn_${Date.now()}`,
              kind: 'error',
              text: `${t('machine.err_start_task')} ${err instanceof Error ? err.message : String(err)}`,
              timestamp: Date.now(),
            },
          ],
        }));
      }
    },
    [updateAgentSession, isRu, effectiveSettings.show_kernel_notes, onActiveSessionChange, t]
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
        void handleAgentSendTask(sess.id, nextItem.text).finally(() => {
          drainingAgentQueuesRef.current.delete(sess.id);
        });
      }
    }
  }, [agentSessions, updateAgentSession, handleAgentSendTask]);

  // the list syncs by itself; "refresh" is offered only when loading it failed (owner 12-14)
  const [listFailed, setListFailed] = useState(false);
  const loadConversations = useCallback(async (selectId?: string) => {
    if (isPreviewRuntime()) {
      const previewList = buildPreviewConversations(isRu);
      setRooms([]);
      setConversations(previewList);
      setSelectedConv((prev) => prev || previewList[0] || null);
      setError(null);
      setLoadingList(false);
      return;
    }
    setLoadingList(true);
    setError(null);
    try {
      const raw = await invokeCommand<RoomGroup[] | RoomsSnapshot>('list_rooms_and_conversations');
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
      setConversations(sorted);
      setConvProjectMap((prev) => {
        let changed = false;
        const next = { ...prev };
        for (const item of sorted) {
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
        if (changed) {
          saveConversationProjectMap(next);
          return next;
        }
        return prev;
      });
      const targetSelectId = selectId || pendingNotificationConvIdRef.current || undefined;
      // inside a project only its own chats can be opened (owner 12-14: an empty project showed another project's chat)
      const localProjectMap = lockedChatProjectId ? loadConversationProjectMap() : {};
      const pool = lockedChatProjectId
        ? sorted.filter((c) => c.project_id === lockedChatProjectId || localProjectMap[c.id] === lockedChatProjectId)
        : sorted;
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
          return pool.find((c) => c.id === prev.id) || pool[0] || null;
        }
        const preferredKind = clientSurface === 'ios' ? 'ios' : clientSurface === 'android-phone' ? 'mobile' : 'desktop';
        return pool.find((c) => classifyConversationChannel(c as Partial<ConversationSummary> & Record<string, unknown>).kind === preferredKind) || pool[0] || null;
      });
    } catch (err) {
      setListFailed(true);
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingList(false);
    }
  }, [isRu]);

  const loadMessages = useCallback(
    async (convId: string): Promise<ConversationMessage[]> => {
      if (isPreviewRuntime()) {
        const now = Date.now();
        const previewMsgs: ConversationMessage[] = [
          {
            id: `${convId}_u1`,
            role: 'user',
            content: isRu
              ? 'Проверь состояние панели, баланса и активных задач в облаке.'
              : 'Check panel status, credits balance, and active cloud tasks.',
            created_at: new Date(now - 90_000).toISOString(),
            surface: 'desktop',
          },
          {
            id: `${convId}_a1`,
            role: 'assistant',
            content: isRu
              ? 'Проверила шлюз, кошелёк и очередь подтверждений — всё работает штатно, кредиты синхронизируются в реальном времени.'
              : 'Checked the gateway, wallet, and action queue — everything is healthy and credits stay synced live.',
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
              text: isRu
                ? 'Проверяю состояние облачного шлюза, баланс кредитов и очередь подтверждений — сейчас покажу актуальную картину.'
                : 'Checking the cloud gateway, live credits wallet, and pending approvals now — I will share the exact status in a moment.',
              ok: true,
            },
            {
              id: 'prev_c_1',
              kind: 'status',
              phase: 'context',
              text: isRu ? 'Загрузка контекста беседы' : 'Loading conversation context',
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
              summary: isRu ? '2 действия ждут решения' : '2 actions awaiting decision',
              durationMs: 160,
            },
            {
              id: 'prev_c_4',
              kind: 'status',
              phase: 'verifying',
              text: isRu ? 'Проверка результата' : 'Verifying result',
              ok: true,
              durationMs: 95,
            },
          ],
        }));
        setLoadingMessages(false);
        return previewMsgs;
      }
      latestConvIdRef.current = convId;
      const cached = messageCacheRef.current.get(convId);
      if (cached) {
        setMessages(cached);
        setLoadingMessages(false);
      } else {
        setMessages([]);
        setLoadingMessages(true);
      }
      setError(null);
      try {
        const list = await invokeCommand<ConversationMessage[]>('get_conversation_messages', {
          conversation_id: convId,
          limit: 100,
        });
        const safeList = Array.isArray(list) ? list : [];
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
        if (latestConvIdRef.current === convId) setMessages(waiting.length ? [...safeList, ...waiting] : safeList);
        return safeList;
      } catch (err) {
        if (latestConvIdRef.current === convId) {
          if (!cached) setMessages([]);
          setError(err instanceof Error ? err.message : String(err));
        }
        return cached ?? [];
      } finally {
        if (latestConvIdRef.current === convId) setLoadingMessages(false);
      }
    },
    [isRu]
  );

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
              try {
                const stored = window.localStorage.getItem('webbee_voice_reply_mode_pref');
                if (stored === 'always' || stored === 'when_spoken') {
                  savedGranular = stored;
                }
              } catch {
                // ignore storage errors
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

  useEffect(() => {
    if (selectedConv?.id) {
      loadMessages(selectedConv.id);
    } else {
      setMessages([]);
    }
  }, [selectedConv?.id, loadMessages]);

  // the one start of a new chat (owner 12-14: every button one function): the sidebar button, ⌘N, the menus and an
  // empty list's button all come here - an empty draft that becomes a chat on the first message
  const startNewChat = useCallback(() => {
    setActiveAgentId(null);
    setSelectedConv(null);
    setMessages([]);
    setStreamingText('');
    setLiveActivities([]);
    setLastTurnActivities([]);
    setLastTurnChips([]);
    setError(null);
    setDrawerOpen(false);
  }, []);
  useEffect(() => {
    if (newChatSignal > 0) startNewChat();
  }, [newChatSignal, startNewChat]);

  useEffect(() => {
    if (openThreadsSignal > 0) {
      setDrawerOpen(true);
    }
  }, [openThreadsSignal]);

  useEffect(() => {
    onActiveTitleChange?.(selectedConv?.title?.trim() || null);
  }, [onActiveTitleChange, selectedConv?.title]);

  // every feed opens on its last message and stays there while it grows (lib/stickToBottom)
  const feedScrollRef = useRef<HTMLDivElement>(null);
  useStickToBottom(feedScrollRef, selectedConv?.id ?? activeAgentId ?? null);

  useEffect(() => {
    return () => {
      streamAbortRef.current?.abort();
      if (pollTimerRef.current) clearTimeout(pollTimerRef.current);
      audioElRef.current?.pause();
      mobileAudioPlayer.stop();
    };
  }, []);

  const handleCreateNewChat = useCallback(
    async (initialTitle?: string, overrideProjectId?: string | null): Promise<ConversationSummary | null> => {
      const targetProjectId = overrideProjectId !== undefined ? overrideProjectId : selectedProjectId;
      const brandTitle = isMobileSurface ? 'Webbee Mobile' : 'Webbee Desktop';
      const title = (initialTitle || '').trim() || `${brandTitle} · ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
      const attachSelectedProject = (convId: string) => {
        if (!targetProjectId || !convId) return;
        setConvProjectMap((prev) => {
          const next = { ...prev, [convId]: targetProjectId };
          if (!isPreviewRuntime()) saveConversationProjectMap(next);
          return next;
        });
        if (isPreviewRuntime()) return;
        if (isTauriEnvironment()) {
          void invokeCommand('update_conversation', {
            conversation_id: convId,
            project_id: targetProjectId,
          }).catch(() => {});
        } else {
          void api.updateConversation(convId, { project_id: targetProjectId }).catch(() => {});
        }
      };

      if (isTauriEnvironment()) {
        const created = await invokeCommand<ConversationSummary>('create_conversation', {
          title,
          project_id: targetProjectId ?? undefined,
        });
        attachSelectedProject(created.id);
        await loadConversations(created.id);
        setSelectedConv(created);
        return created;
      }
      const raw = await api.createConversation(title, undefined, targetProjectId);
      const created: ConversationSummary = {
        id: String(raw.id || raw.conversation_id || ''),
        title: String(raw.title || title),
        room_id: '',
        room_name: '',
        surface: String(raw.primary_surface || raw.surface || clientSurface),
        updated_at: new Date().toISOString(),
        message_count: 0,
        project_id: targetProjectId,
      };
      if (!created.id) throw new Error('Server did not return conversation id');
      attachSelectedProject(created.id);
      await loadConversations(created.id);
      setSelectedConv(created);
      return created;
    },
    [loadConversations, selectedProjectId]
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
      if (conv.id in convProjectMap) return convProjectMap[conv.id] || null;
      return conv.project_id || null;
    },
    [convProjectMap]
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
      setConvProjectMap(res.convProjectMap);
      if (res.migratedCount > 0) {
        void loadConversations();
      }
    }
  }, [loadConversations]);

  const syncSharesFromCloud = useCallback(async () => {
    if (isPreviewRuntime()) {
      setSharesSyncMode('cloud');
      return;
    }
    const transport = getDefaultCentralShareTransport();
    const [shareRes, agenciesRes, rolesRes] = await Promise.all([
      syncCloudShares(transport),
      transport.listAgencies().catch(() => [] as CloudAgency[]),
      transport.listRoles().catch(() => [] as CloudRole[]),
    ]);
    setSharesSyncMode(shareRes.mode);
    setCloudShares(shareRes.shares);
    setShareAgencies(agenciesRes);
    setShareRoles(rolesRes);
  }, []);

  const [surfaceMenuOpen, setSurfaceMenuOpen] = useState(false);
  const surfaceMenuRef = useRef<HTMLDivElement>(null);
  useExclusivePopover('chats-source-filter', surfaceMenuOpen, () => setSurfaceMenuOpen(false), surfaceMenuRef);
  const [projectsOpen, toggleProjects] = useSectionOpen('chats.projects');
  const [agentsOpen, toggleAgents] = useSectionOpen('chats.agents');
  const [chatsOpen, toggleChats] = useSectionOpen('chats.loose');

  const availableShareAgents = useMemo<ShareAgentOption[]>(() => {
    const out: ShareAgentOption[] = [];
    const seen = new Set<string>();
    for (const sess of agentSessions) {
      const id = agentCloudId(sess);
      if (!id || seen.has(id)) continue;
      seen.add(id);
      out.push({
        id,
        label: sess.title || sess.project?.name || id,
        detail: sess.project?.name || sess.kind,
      });
    }
    return out;
  }, [agentSessions]);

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
    window.addEventListener('focus', onFocus);
    return () => {
      window.removeEventListener('focus', onFocus);
    };
  }, [syncProjectsFromCloud, syncSharesFromCloud, loadConversations]);

  // create / rename / remove go through the one project module (projectActions), the same as Coworking
  const handleCreateChatProject = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const trimmed = newProjectName.trim();
    if (!trimmed) return;
    setNewProjectName('');
    setCreatingProject(false);
    const result = await createProject(trimmed, setChatProjects);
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
    setAssigningProjectConvId(null);
    if (isPreviewRuntime()) return;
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
      // the local grouping stays; the person sees that the cloud did not take it
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleRenameConversation = async (convId: string) => {
    const nextTitle = editTitle.trim();
    if (!nextTitle) {
      setEditingId(null);
      return;
    }
    try {
      if (!isPreviewRuntime()) {
        if (isTauriEnvironment()) {
          await invokeCommand('rename_conversation', {
            conversation_id: convId,
            title: nextTitle,
          });
        } else {
          await api.renameConversation(convId, nextTitle);
        }
      }
      setConversations((prev) =>
        prev.map((c) => (c.id === convId ? { ...c, title: nextTitle } : c))
      );
      if (selectedConv?.id === convId) {
        setSelectedConv((prev) => (prev ? { ...prev, title: nextTitle } : null));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setEditingId(null);
    }
  };

  const handleDeleteConversation = async (convId: string) => {
    try {
      if (!isPreviewRuntime()) {
        if (isTauriEnvironment()) {
          await invokeCommand('delete_conversation', { conversation_id: convId });
        } else {
          await api.deleteConversation(convId);
        }
      }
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
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setDeletingConvId(null);
    }
  };

  const handleSpeakMessage = useCallback(
    async (msgId: string, text: string) => {
      // Unlock iOS WKWebView AudioContext synchronously on user gesture before awaiting TTS
      mobileAudioPlayer.unlock();
      if (speakingMsgId === msgId) {
        mobileAudioPlayer.stop();
        audioElRef.current?.pause();
        setSpeakingMsgId(null);
        return;
      }
      mobileAudioPlayer.stop();
      audioElRef.current?.pause();
      const speakable = sanitizeSpeakText(text);
      if (!speakable) {
        setSpeakingMsgId(null);
        return;
      }
      try {
        setSpeakingMsgId(msgId);

        if (isTauriEnvironment()) {
          const res = await invokeCommand<{ audio_base64?: string; content_type?: string }>(
            'voice_speak',
            {
              message_id: msgId.startsWith('local_') ? undefined : msgId,
              text: speakable,
              voice: voicePref.voice,
            }
          );
          if (!res?.audio_base64) {
            setSpeakingMsgId(null);
            return;
          }
          const mime = res.content_type || 'audio/mpeg';
          await mobileAudioPlayer.playBase64(res.audio_base64, mime);
          setSpeakingMsgId(null);
          return;
        }

        const res = await api.speakText({
          message_id: msgId.startsWith('local_') ? undefined : msgId,
          text: speakable,
          voice: voicePref.voice,
        });
        const b64 = await blobToBase64(res.audio_blob);
        if (!b64) {
          setSpeakingMsgId(null);
          return;
        }
        await mobileAudioPlayer.playBase64(b64, res.content_type || 'audio/mpeg');
        setSpeakingMsgId(null);
      } catch (err) {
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
      if (typeof window !== 'undefined') {
        try {
          window.localStorage.setItem('webbee_voice_reply_mode_pref', nextMode);
          window.dispatchEvent(
            new CustomEvent('webbee-voice-reply-pref-changed', { detail: nextPref })
          );
        } catch {
          // ignore storage errors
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

  const handleCycleVoicePref = async () => {
    const order: UnifiedTtsReplyMode[] = ['off', 'when_spoken', 'always'];
    const idx = order.indexOf(voicePref.reply_mode as UnifiedTtsReplyMode);
    const nextMode = order[(idx + 1) % order.length];
    await handleSetVoiceReplyMode(nextMode);
  };

  const handleSendText = useCallback(
    async (
      rawText: string,
      attachments?: Array<{ name: string; size?: number; type?: string }>,
      usedVoiceInput = false,
      resend?: { key: string }
    ) => {
      const text = rawText.trim();
      // one key per message, kept across every retry and the outbox (network spec 10c)
      const sendKey =
        resend?.key ??
        (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `m_${Date.now()}_${Math.random().toString(36).slice(2)}`);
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

      setError(null);
      setSending(true);
      setTypingPhase('context');
      setStreamingText('');
      const initialStep: ActivityGroupEntry = {
        id: `init_${Date.now()}`,
        kind: 'status',
        phase: 'context',
        text: formatChatPhaseLabel('context', isRu),
        timestamp: Date.now(),
      };
      setLiveActivities([initialStep]);
      setLastTurnChips([]);
      setTurnCreditsUsed(null);

      const folderContext = activeProject
        ? `[Active local folder: ${activeProject.name} (${activeProject.path})]\n`
        : '';
      const fallbackAttachNames = readyAttachments.length > 0
        ? readyAttachments.map((a) => a.name).join(', ')
        : attachments?.map((a) => a.name).join(', ') ?? '';
      const outboundText = `${folderContext}${text || (readyAttachments.length > 0 ? `[Attached: ${fallbackAttachNames}]` : '')}`.trim();

      const displayAttachments = readyAttachments.length > 0
        ? `\n\n📎 ${readyAttachments.map((a) => a.name).join(', ')}`
        : '';
      const optimisticUserMsg: ConversationMessage = {
        id: `local_u_${Date.now()}`,
        role: 'user',
        content: `${text}${displayAttachments}`.trim() || fallbackAttachNames,
        created_at: new Date().toISOString(),
        surface: clientSurface,
      };
      setMessages((prev) => [...prev, optimisticUserMsg]);

      let unlisten: (() => void) | null = null;

      try {
        let conv = selectedConv;
        if (!conv) {
          conv = await handleCreateNewChat(text.slice(0, 48) || fallbackAttachNames.slice(0, 48) || (isMobileSurface ? 'Webbee Mobile Chat' : 'Webbee Desktop Chat'));
        }
        if (!conv?.id) {
          throw new Error('Could not resolve active conversation');
        }
        sendConvId = conv.id;

        const sendAttachments = readyAttachments.length > 0 ? readyAttachments.slice(0, 20) : undefined;
        const sendRes = isTauriEnvironment()
          ? await invokeCommand<ChatSendResponse>('chat_send_message', {
              text: outboundText,
              conversation_id: conv.id,
              attachments: sendAttachments,
              // one key per message for every retry (network spec 10c): the gateway runs it once
              idempotency_key: sendKey,
            })
          : await api.sendChatMessage({
              text: outboundText,
              conversation_id: conv.id,
              attachments: sendAttachments,
            });

        if (!sendRes.ok || !sendRes.assistant_message_id) {
          throw new Error((sendRes as { error?: string }).error || 'Failed to send message');
        }

        if (readyAttachments.length > 0) {
          setUploadedAttachments((prev) => prev.filter((a) => a.status === 'error'));
          setUploadStatuses({});
          setAttachOpen(false);
          setUploadRevision((r) => r + 1);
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
            setMessages((prev) => [
              ...prev,
              {
                id: asstId,
                role: 'assistant',
                content: finalText,
                created_at: new Date().toISOString(),
                surface: clientSurface,
              },
            ]);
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

          const reloaded = await loadMessages(conv!.id);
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
              isRu: notifCfg.isRu,
            });
          }

          if (willAutoSpeak) {
            handleSpeakMessage(asstId, finalText).catch(() => {});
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
                const res = appendChatStreamStep(turnSteps, 'status', { phase: 'streaming' }, isRu);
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
          const stepResult = appendChatStreamStep(turnSteps, eventName, data, isRu);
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
          setMessages((prev) =>
            prev.map((m) =>
              m.id === optimisticUserMsg.id ? { ...m, metadata: { ...(m.metadata ?? {}), outbox_key: sendKey } } : m
            )
          );
          checkConnectivityNow();
        } else {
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
      handleCreateNewChat,
      loadMessages,
      voicePref.reply_mode,
      handleSpeakMessage,
      t,
    ]
  );

  // network spec 10c: waiting messages are sent by the app-wide outbox worker (App.tsx), whatever screen is open;
  // when one of this chat's messages went out, the chat reloads to show it and its answer
  useEffect(() => {
    const onSent = (e: Event) => {
      const convId = (e as CustomEvent<{ convId?: string }>).detail?.convId;
      if (convId && convId === selectedConv?.id) void loadMessages(convId);
    };
    window.addEventListener(OUTBOX_SENT_EVENT, onSent);
    return () => window.removeEventListener(OUTBOX_SENT_EVENT, onSent);
  }, [selectedConv?.id, loadMessages]);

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
        throw new Error(isRu ? 'Шлюз не вернул ссылку Telegram' : 'Gateway did not return Telegram link');
      }
      setTelegramDeepLink(link);
      await openExternalUrl(link);
    } catch (err) {
      setTelegramError(err instanceof Error ? err.message : String(err));
    } finally {
      setTelegramBusy(false);
    }
  }, [isRu]);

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
  const handlePickFolder = async () => {
    await pickProjectFromOs();
  };

  const effectiveRooms = useMemo<RoomGroup[]>(() => {
    return buildChannelGroups(conversations, rooms, isRu);
  }, [rooms, conversations, isRu]);

  // the hive's residents (owner 12-14): Webbee, the agents on this computer, the agents the cloud sees - one list,
  // each with its state; a click opens it (a local agent here, a cloud one in the Agents room)
  const residents = useMemo<Resident[]>(() => {
    const out: Resident[] = [
      { id: 'webbee', name: 'Webbee', kind: 'webbee', state: sending ? 'work' : 'idle', onOpen: () => setActiveAgentId(null) },
    ];
    const localCloudIds = new Set<string>();
    for (const a of enableLocalCoding ? agentSessions : []) {
      const cid = agentCloudId(a);
      if (cid) localCloudIds.add(cid);
      const lastStatus = [...a.timeline].reverse().find((i) => i.kind === 'status')?.text;
      out.push({
        id: a.id,
        name: a.title,
        kind: 'agent',
        state: a.pendingConfirm ? 'wait' : a.running ? 'work' : 'idle',
        line: a.pendingConfirm ? (isRu ? `ждёт разрешения: ${a.pendingConfirm.tool}` : `waits for a yes: ${a.pendingConfirm.tool}`) : a.running ? lastStatus : undefined,
        onOpen: () => setActiveAgentId(a.id),
      });
    }
    // the person's own chats with Webbee (desktop, panel, Telegram, iPhone...) are Webbee herself, not separate
    // residents (owner 12-14: every chat showed as an "agent"); she works when any of them works. Separate cells are
    // only real agents (this computer's, terminal and MCP agents), and only the ones that work, wait or failed.
    for (const g of live?.agents ?? []) {
      if (localCloudIds.has(g.id)) continue;
      const st = g.state === 'work' || g.state === 'wait' || g.state === 'fail' ? g.state : 'idle';
      if (isPersonChat(g)) {
        if (st === 'work') out[0] = { ...out[0], state: 'work', line: g.task || out[0].line };
        continue;
      }
      if (st === 'idle') continue;
      out.push({
        id: `cloud_${g.id}`,
        // a generic name ("Agent (imperal-mcp)" five times) says nothing: such an agent is called by what it does
        name: agentDisplayName(g, isRu),
        where: agentWhere(g),
        movedAt: g.moved_at || g.updatedAt,
        fullName: [g.name, g.task].filter(Boolean).join(' - '),
        sessionId: st === 'wait' ? g.id : undefined,
        kind: 'agent',
        state: st,
        line: st === 'wait' ? g.need || g.task : g.task,
        // opens THIS agent: its own chat when it has one (an MCP session's conversation has the session's id), else
        // the Agents room with it selected (owner 12-14: "when I press its cell I want to get into its chat")
        onOpen: () => {
          const tail = g.id.split('-').pop() || g.id;
          const chat = conversations.find((c) => c.id === g.id || (tail.length >= 8 && c.id.endsWith(tail)));
          if (chat) {
            setActiveAgentId(null);
            setSelectedConv(chat);
            setDrawerOpen(false);
            return;
          }
          requestOpenAgent(g.id);
          if (onNavigate) onNavigate('agents');
          else shell?.setActiveNav?.('agents');
        },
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
  }, [sending, enableLocalCoding, agentSessions, live?.agents, isRu, shell, onNavigate, conversations, activeAgentId, selectedConv]);
  const hiveUserName = useMemo(() => {
    const nick = (shell?.user?.nickname || '').trim();
    const fromMail = (shell?.user?.email || '').split('@')[0];
    // a service account name is not a person's name: "Good morning, Admin" is said as "Good morning"
    const raw = [nick, fromMail].find((n) => n && !/^(admin|root|user|test|info|support|owner)$/i.test(n)) || '';
    return raw ? raw.charAt(0).toUpperCase() + raw.slice(1) : '';
  }, [shell?.user?.nickname, shell?.user?.email]);

  // inside a project only its agents: the ones given access to it (owner 12-14: "agents not from this project")
  const projectAgentShares = useMemo(
    () =>
      selectedProjectId
        ? cloudShares.filter(
            (sh) =>
              sh.resource_type === 'project' &&
              sh.resource_id === selectedProjectId &&
              sh.grantee_kind === 'agent' &&
              !['revoked', 'declined', 'expired'].includes(String(sh.status || ''))
          )
        : [],
    [cloudShares, selectedProjectId]
  );
  const filteredAgentSessions = useMemo(() => {
    if (!enableLocalCoding) return [];
    const q = search.trim().toLowerCase();
    const inProject = selectedProjectId
      ? agentSessions.filter((a) => {
          const ids = [a.remoteSessionId, a.id, a.activeRunId, agentCloudId(a)].filter(Boolean) as string[];
          return projectAgentShares.some((sh) => ids.includes(sh.grantee_id));
        })
      : agentSessions;
    if (!q) return inProject;
    return inProject.filter(
      (s) =>
        s.title.toLowerCase().includes(q) ||
        (s.project?.name || '').toLowerCase().includes(q) ||
        (s.project?.path || '').toLowerCase().includes(q) ||
        s.mode.toLowerCase().includes(q) ||
        s.slotId.toLowerCase().includes(q)
    );
  }, [enableLocalCoding, agentSessions, search, selectedProjectId, projectAgentShares]);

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
    const q = search.trim().toLowerCase();
    const matched = !q
      ? roomList
      : roomList.filter(
          (c) =>
            (c.title || '').toLowerCase().includes(q) ||
            (c.last_message_preview || '').toLowerCase().includes(q) ||
            getChannelLabel(c as Partial<ConversationSummary> & Record<string, unknown>, isRu)
              .toLowerCase()
              .includes(q) ||
            (c.room_name || '').toLowerCase().includes(q)
        );
    return [...matched].sort((a, b) => {
      const pinDiff = Number(isConvPinned(b)) - Number(isConvPinned(a));
      if (pinDiff !== 0) return pinDiff;
      return (b.updated_at || '').localeCompare(a.updated_at || '');
    });
  }, [conversations, effectiveRooms, selectedRoomId, search, isRu, isConvPinned]);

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

  const filteredConversations = useMemo(() => {
    if (selectedRoomId === 'agents') return [];
    if (selectedProjectId) {
      return visibleChannelConversations.filter((c) => getConvProjectId(c) === selectedProjectId);
    }
    return unassignedConversations;
  }, [selectedRoomId, selectedProjectId, visibleChannelConversations, unassignedConversations, getConvProjectId]);

  const upsertAttachmentEntry = useCallback(
    (clientId: string, patch: Partial<UploadedAttachmentEntry> & { name?: string }) => {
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
          onProgress: (pct) =>
            upsertAttachmentEntry(file.client_id, { status: 'uploading', progress: pct }),
        });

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
    [selectedConv?.id, t, upsertAttachmentEntry]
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
    setUploadedAttachments((prev) =>
      prev.filter((item) => item.file_id !== idOrFileId && item.client_id !== idOrFileId)
    );
  }, []);

  const uploadSingleBrowserFile = useCallback(
    async (clientId: string, file: File) => {
      const MAX_BROWSER_UPLOAD_BYTES = MAX_FILE_BUS_UPLOAD_BYTES;
      if (file.size > MAX_BROWSER_UPLOAD_BYTES) {
        const msg = isRu
          ? `Файл превышает лимит ${MAX_FILE_MB} МБ: ${file.name || 'file'}`
          : `File exceeds ${MAX_FILE_MB} MB limit: ${file.name || 'file'}`;
        upsertAttachmentEntry(clientId, {
          status: 'error',
          progress: undefined,
          error: isRu ? `Превышен лимит ${MAX_FILE_MB} МБ` : `Exceeds ${MAX_FILE_MB} MB limit`,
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
    [isRu, uploadSingleBase64Attachment, upsertAttachmentEntry]
  );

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

      setUploadingFiles(true);
      for (const item of prepared) {
        await uploadSingleBrowserFile(item.clientId, item.file);
      }
      setUploadingFiles(false);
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
          onProgress: (pct) =>
            upsertAttachmentEntry(clientId, { status: 'uploading', progress: pct }),
        });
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
    [selectedConv?.id, t, upsertAttachmentEntry]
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
    isRu,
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
      if (!trimmed && uploadedAttachments.length === 0) return;
      if (chatVoice.transcribing || uploadingFiles) return;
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
    [draftText, uploadedAttachments.length, sending, chatVoice.transcribing, uploadingFiles, handleSendText]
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


  const voiceModeLabel =
    voicePref.reply_mode === 'always'
      ? t('chat.voice_always')
      : voicePref.reply_mode === 'when_spoken'
        ? t('chat.voice_only')
        : t('chat.voice_off');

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
        if (target) {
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

  const renderConversationRow = (
    conv: ConversationSummary,
    opts?: { nested?: boolean }
  ) => {
    const nested = Boolean(opts?.nested);
    const active = !activeAgent && selectedConv?.id === conv.id;
    const isEditing = editingId === conv.id;
    const isPinned = isConvPinned(conv);
    const convProjectId = getConvProjectId(conv);
    const convProject = convProjectId
      ? chatProjects.find((p) => p.id === convProjectId) || null
      : null;
    const isAssigningProject = assigningProjectConvId === conv.id;
    const isConfirmingDelete = deletingConvId === conv.id;
    const isDragging = draggingConvId === conv.id;
    const shareSummary = computeShareSummaryForResource(
      'conversation',
      conv.id,
      cloudShares,
      conv.share_summary
    );
    // a person by name, never by address in the list (owner 12-14: others' emails showed in screenshots)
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
    return (
      <div
        key={conv.id}
        data-testid={`conversation-row-${conv.id}`}
        data-nested={nested ? 'true' : 'false'}
        draggable={false}
        onDragStart={(e) => e.preventDefault()}
        onPointerDown={(e) => {
          if (isEditing) return;
          startThreadPointerDrag(e, conv);
        }}
        className={`group rounded-xl border transition-all select-none ${
          nested ? 'px-2 py-1.5' : 'px-2.5 py-2'
        } ${
          isDragging
            ? 'opacity-50 border-[var(--imp-color-primary)]/50 bg-[var(--imp-color-primary)]/8'
            : active
              ? 'bg-[var(--imp-color-primary)]/12 border-[var(--imp-color-primary)]/35'
              : 'border-transparent hover:bg-card/70'
        }`}
      >
        {isEditing ? (
          <div className="flex items-center gap-1">
            <input
              type="text"
              value={editTitle}
              onChange={(e) => setEditTitle(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void handleRenameConversation(conv.id);
                if (e.key === 'Escape') setEditingId(null);
              }}
              autoFocus
              className="flex-1 min-w-0 bg-app border border-hair rounded px-1.5 py-1 text-xs text-body"
            />
            <button
              type="button"
              onClick={() => void handleRenameConversation(conv.id)}
              className="p-1 text-primary hover:bg-card rounded"
              aria-label={isRu ? 'Сохранить' : 'Save'}
            >
              <Check className="h-3.5 w-3.5" />
            </button>
          </div>
        ) : (
          <>
            <div className="flex items-start justify-between gap-1">
              <div className="flex items-start gap-1 flex-1 min-w-0">
                <span
                  className="mt-0.5 opacity-0 group-hover:opacity-70 transition-opacity cursor-grab active:cursor-grabbing text-subtle shrink-0"
                  title={isRu ? 'Перетащите чат в проект' : 'Drag chat to a project'}
                  aria-hidden="true"
                >
                  <GripVertical className="h-3 w-3" />
                </span>
                <button
                  type="button"
                  onClick={() => {
                    if (Date.now() < suppressConvClickUntilRef.current) return;
                    setActiveAgentId(null);
                    setSelectedConv(conv);
                    setDrawerOpen(false);
                  }}
                  className="flex-1 min-w-0 text-left"
                >
                  {/* one line (owner 12-14): where it came from as its icon, the name, and when - the rest on hover */}
                  <div
                    className="flex items-center gap-1.5 min-w-0"
                    title={[
                      originPhrase(chInfo.kind, isRu, chInfo.nameEn),
                      conv.updated_at ? formatIsoShort(conv.updated_at) : '',
                      convProject && !nested && !selectedProjectId ? `${isRu ? 'проект' : 'project'} ${convProject.name}` : '',
                      shareSummary?.shared
                        ? `${isRu ? 'общий' : 'shared'}${shareRecipientsText ? `: ${shareRecipientsText}${shareExtraCount > 0 ? ` +${shareExtraCount}` : ''}` : ''}`
                        : '',
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  >
                    {isPinned && (
                      <Pin className="h-3 w-3 text-primary shrink-0 fill-current" aria-label={isRu ? 'Закреплён' : 'Pinned'} />
                    )}
                    {SURFACE_ICON[chInfo.kind] || <MessageSquare className="h-3.5 w-3.5 text-muted shrink-0" />}
                    <span className="flex-1 min-w-0 text-xs font-medium text-body truncate">{conv.title}</span>
                    {shareSummary?.shared && (
                      <Users data-testid={`conv-shared-badge-${conv.id}`} className="h-3 w-3 text-primary shrink-0" aria-label={isRu ? 'Общий' : 'Shared'} />
                    )}
                    {conv.updated_at && (
                      <span className="shrink-0 text-2xs text-subtle tabular-nums group-hover:hidden">{formatIsoShort(conv.updated_at)}</span>
                    )}
                  </div>
                </button>
              </div>
              <div
                data-no-thread-drag="true"
                className={`${
                  isAssigningProject || isConfirmingDelete
                    ? 'flex'
                    : 'hidden group-hover:flex group-focus-within:flex'
                } items-center gap-0.5 shrink-0`}
              >
                <button
                  type="button"
                  data-testid={`conv-pin-btn-${conv.id}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    void handleTogglePinConversation(conv);
                  }}
                  className={`p-1 rounded transition-colors ${
                    isPinned
                      ? 'text-primary bg-[var(--imp-color-primary)]/12'
                      : 'text-muted hover:text-body hover:bg-card'
                  }`}
                  title={
                    isPinned
                      ? isRu
                        ? 'Открепить тред'
                        : 'Unpin thread'
                      : isRu
                        ? 'Закрепить тред'
                        : 'Pin thread'
                  }
                  aria-label={isPinned ? 'Unpin' : 'Pin'}
                >
                  <Pin className={`h-3 w-3 ${isPinned ? 'fill-current' : ''}`} />
                </button>
                <button
                  type="button"
                  data-testid={`conv-project-btn-${conv.id}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    setDeletingConvId(null);
                    setAssigningProjectConvId((prev) =>
                      prev === conv.id ? null : conv.id
                    );
                  }}
                  className={`p-1 rounded transition-colors ${
                    isAssigningProject || convProject
                      ? 'text-primary hover:bg-card'
                      : 'text-muted hover:text-body hover:bg-card'
                  }`}
                  title={isRu ? 'Переместить в проект' : 'Move to project'}
                  aria-label={isRu ? 'Переместить в проект' : 'Move to project'}
                >
                  <Folder className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  data-testid={`conv-share-btn-${conv.id}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    setAssigningProjectConvId(null);
                    setDeletingConvId(null);
                    setShareModalTarget({
                      resource_type: 'conversation',
                      resource_id: conv.id,
                      resource_label: conv.title,
                      subtitle: isRu ? 'История чата' : 'Chat history',
                    });
                  }}
                  className={`p-1 rounded transition-colors ${
                    shareSummary?.shared
                      ? 'text-primary bg-[var(--imp-color-primary)]/12'
                      : 'text-muted hover:text-primary hover:bg-card'
                  }`}
                  title={isRu ? 'Поделиться историей чата' : 'Share chat history'}
                  aria-label={isRu ? 'Поделиться чатом' : 'Share chat'}
                >
                  <Share2 className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setAssigningProjectConvId(null);
                    setDeletingConvId(null);
                    setEditingId(conv.id);
                    setEditTitle(conv.title);
                  }}
                  className="p-1 rounded text-muted hover:text-body hover:bg-card"
                  title={t('chat.rename')}
                  aria-label={t('chat.rename')}
                >
                  <Pencil className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  data-testid={`conv-delete-btn-${conv.id}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    setAssigningProjectConvId(null);
                    setDeletingConvId((prev) =>
                      prev === conv.id ? null : conv.id
                    );
                  }}
                  className="p-1 rounded text-muted hover:text-[var(--imp-color-danger)] hover:bg-card"
                  title={t('chat.delete')}
                  aria-label={t('chat.delete')}
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              </div>
            </div>

            {/* Inline Project Picker */}
            {isAssigningProject && (
              <div
                data-testid={`conv-project-picker-${conv.id}`}
                className="mt-1.5 pt-1.5 border-t border-hair flex flex-wrap items-center gap-1"
              >
                <button
                  type="button"
                  onClick={() => void handleAssignConversationProject(conv.id, null)}
                  className={`px-1.5 py-0.5 rounded text-2xs border transition-colors ${
                    !convProjectId
                      ? 'border-[var(--imp-color-primary)] bg-[var(--imp-color-primary)]/12 text-body font-medium'
                      : 'border-hair bg-app text-muted hover:text-body'
                  }`}
                >
                  {isRu ? 'Без проекта' : 'No project'}
                </button>
                {chatProjects.map((proj) => (
                  <button
                    key={proj.id}
                    type="button"
                    onClick={() =>
                      void handleAssignConversationProject(conv.id, proj.id)
                    }
                    className={`px-1.5 py-0.5 rounded text-2xs border transition-colors truncate max-w-[120px] ${
                      convProjectId === proj.id
                        ? 'border-[var(--imp-color-primary)] bg-[var(--imp-color-primary)]/12 text-body font-medium'
                        : 'border-hair bg-app text-muted hover:text-body'
                    }`}
                  >
                    {proj.name}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => {
                    setAssigningProjectConvId(null);
                    setCreatingProject(true);
                  }}
                  className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-2xs text-primary hover:bg-card"
                >
                  <Plus className="h-2.5 w-2.5" />
                  <span>{isRu ? 'Проект' : 'New'}</span>
                </button>
              </div>
            )}

            {/* Inline Non-Blocking Delete Confirmation */}
            {isConfirmingDelete && (
              <div
                data-testid={`conv-delete-confirm-${conv.id}`}
                className="mt-1.5 pt-1.5 border-t border-[var(--imp-color-danger)]/30 flex items-center justify-between gap-1.5 text-xs"
              >
                <span className="text-[var(--imp-color-danger)] font-medium truncate">
                  {isRu ? 'Удалить чат?' : 'Delete chat?'}
                </span>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => setDeletingConvId(null)}
                    className="px-2 py-0.5 rounded border border-hair bg-app text-muted hover:text-body"
                  >
                    {isRu ? 'Отмена' : 'Cancel'}
                  </button>
                  <button
                    type="button"
                    data-testid={`conv-delete-confirm-yes-${conv.id}`}
                    onClick={() => void handleDeleteConversation(conv.id)}
                    className="px-2 py-0.5 rounded bg-[var(--imp-color-danger)] text-white font-semibold hover:opacity-90"
                  >
                    {isRu ? 'Удалить' : 'Delete'}
                  </button>
                </div>
              </div>
            )}
          </>
        )}
      </div>
    );
  };

  return (
    <div className="flex h-full min-h-0 w-full bg-app overflow-hidden relative">
      {/* Floating ghost pill when dragging a conversation thread across sidebar projects */}
      {threadDragGhost && (
        <div
          data-testid="thread-drag-ghost"
          className="pointer-events-none fixed z-[90] flex items-center gap-2 max-w-[230px] rounded-xl border border-[var(--imp-color-primary)]/70 bg-panel/95 px-2.5 py-1.5 shadow-xl backdrop-blur-xs text-xs text-body"
          style={{
            left: `${threadDragGhost.x + 14}px`,
            top: `${threadDragGhost.y - 16}px`,
          }}
        >
          <GripVertical className="h-3.5 w-3.5 text-primary shrink-0" />
          <span className="truncate font-medium">{threadDragGhost.title}</span>
          {dragTargetProjectId && (
            <span className="shrink-0 rounded-md bg-[var(--imp-color-primary)]/15 px-1.5 py-0.5 text-2xs font-medium text-primary max-w-[96px] truncate">
              {dragTargetProjectId === '__unassigned__'
                ? isRu
                  ? 'Без проекта'
                  : 'Unassigned'
                : chatProjects.find((p) => p.id === dragTargetProjectId)?.name || ''}
            </span>
          )}
        </div>
      )}
      {/* Mobile Drawer Backdrop */}
      {drawerOpen && (
        <div
          className="fixed inset-0 z-30 bg-black/45 backdrop-blur-[2px] lg:hidden"
          aria-hidden="true"
          onClick={() => setDrawerOpen(false)}
        />
      )}
      {/* Left Conversation History Rail (always accessible on desktop, safe-area slide-over on mobile) */}
      <aside
        data-testid="conversations-sidebar-drawer"
        className={`${
          lockedChatProjectId
            ? 'hidden'
            : drawerOpen
              ? 'fixed inset-y-0 left-0 z-40 flex w-[min(84vw,18.5rem)] max-w-full shadow-2xl imp-mobile-drawer'
              : 'hidden lg:flex relative'
        } shrink-0 flex-col border-r border-hair bg-panel min-h-0 overflow-x-hidden`}
        style={drawerOpen ? undefined : { width: historyWidth }}
        aria-label={t('nav.conversation')}
      >
        <div className="h-14 px-3 border-b border-hair flex items-center justify-between gap-1.5 shrink-0">
          <div className="flex-1 min-w-0">
            <DButton
              node={{
                id: 'conversations-new-chat-btn',
                type: 'Button',
                props: {
                  label: t('chat.new'),
                  variant: 'primary',
                  size: 'sm',
                  icon: 'Plus',
                  full_width: true,
                  on_click: { action: 'call', function: 'new_chat' },
                },
              }}
              onAction={startNewChat}
            />
          </div>
          {enableLocalCoding && (
            <button
              type="button"
              data-testid="deploy-local-agent-btn"
              onClick={() => void handleDeployAgentInPickedFolder()}
              className="min-h-[36px] px-2.5 inline-flex items-center justify-center gap-1 rounded-lg border border-[var(--imp-color-primary)]/40 bg-[var(--imp-color-primary)]/10 text-primary hover:bg-[var(--imp-color-primary)]/18 text-xs font-semibold transition-colors shrink-0"
              title={isRu ? 'Новый агент в папке на этом компьютере' : 'New agent in a folder on this computer'}
              aria-label={isRu ? 'Новый агент' : 'New agent'}
            >
              <Bot className="h-3.5 w-3.5" />
              <span>{isRu ? 'Агент' : 'Agent'}</span>
            </button>
          )}
          {listFailed && <button
            type="button"
            onClick={() => loadConversations()}
            disabled={loadingList}
            className="min-h-[36px] min-w-[36px] inline-flex items-center justify-center rounded-lg border border-hair bg-app text-muted hover:text-body transition-colors shrink-0"
            title={t('chat.refresh')}
            aria-label={t('chat.refresh')}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loadingList ? 'animate-spin' : ''}`} />
          </button>}
          {drawerOpen && (
            <button
              type="button"
              onClick={() => setDrawerOpen(false)}
              className="lg:hidden min-h-[36px] min-w-[36px] inline-flex items-center justify-center rounded-lg border border-hair bg-app text-muted hover:text-body shrink-0"
              aria-label="Close"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        <div className="px-3 py-2 border-b border-hair flex flex-col gap-2">
          <div className="flex items-center gap-2 px-2.5 py-1.5 rounded-lg bg-app border border-hair focus-within:border-[var(--imp-color-primary)]">
            <Search className="h-3.5 w-3.5 text-muted shrink-0" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t('chat.search')}
              className="w-full bg-transparent text-xs text-body placeholder:text-subtle focus:outline-none"
            />
          </div>

          <div className={`${lockedChatProjectId ? 'hidden' : 'flex'} flex-col gap-1`} aria-label={t('chat.rooms')} data-testid="channels-filter-bar">
            <div ref={surfaceMenuRef} className="relative">
            <button
              type="button"
              data-testid="surface-filter-btn"
              onClick={() => setSurfaceMenuOpen((v) => !v)}
              title={isRu ? 'Показать чаты только из одного места: агенты, десктоп, панель, Telegram…' : 'Show chats from one place only: agents, desktop, panel, Telegram…'}
              className="w-full flex items-center gap-2 h-8 px-2.5 rounded-lg border border-hair bg-app text-xs text-muted hover:text-body transition-colors"
            >
              <span className="font-medium text-body truncate">
                {selectedRoomId === 'all'
                  ? t('chat.all_rooms')
                  : selectedRoomId === 'agents'
                    ? isRu ? 'Агенты' : 'Agents'
                    : effectiveRooms.find((r) => r.id === selectedRoomId)?.name || t('chat.all_rooms')}
              </span>
              <ChevronDown className={`h-3.5 w-3.5 ml-auto shrink-0 transition-transform ${surfaceMenuOpen ? 'rotate-180' : ''}`} />
            </button>
            {surfaceMenuOpen && (
            <div
              className="absolute left-0 right-0 top-full mt-1 z-30 rounded-xl border border-hair bg-panel shadow-xl p-1 flex flex-col gap-0.5 [&>button]:w-full [&>button]:justify-start [&>button]:border-transparent [&>button]:py-1.5 [&>button>span:last-child]:ml-auto"
              onClick={() => setSurfaceMenuOpen(false)}
            >
              <button
                type="button"
                onClick={() => setSelectedRoomId('all')}
                className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg text-xs border transition-colors ${
                  selectedRoomId === 'all'
                    ? 'bg-[var(--imp-color-primary)]/14 text-body font-semibold border-[var(--imp-color-primary)]/35'
                    : 'bg-app text-muted border-hair hover:text-body'
                }`}
              >
                <Hash className="h-3 w-3 text-primary shrink-0" />
                <span>{t('chat.all_rooms')}</span>
                <span className="text-2xs font-mono opacity-80">
                  {conversations.length + (enableLocalCoding ? agentSessions.length : 0)}
                </span>
              </button>
              {enableLocalCoding && agentSessions.length > 0 && (
                <button
                  type="button"
                  data-testid="channel-chip-agents"
                  onClick={() => setSelectedRoomId('agents')}
                  className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg text-xs border transition-colors ${
                    selectedRoomId === 'agents'
                      ? 'bg-[var(--imp-color-primary)]/14 text-body font-semibold border-[var(--imp-color-primary)]/35'
                      : 'bg-app text-muted border-hair hover:text-body'
                  }`}
                >
                  {SURFACE_ICON.agents}
                  <span>{isRu ? 'Агенты' : 'Agents'}</span>
                  <span className="text-2xs font-mono opacity-80">{agentSessions.length}</span>
                </button>
              )}
              {effectiveRooms.map((room) => {
                const activeRoom = selectedRoomId === room.id;
                return (
                  <button
                    key={room.id}
                    type="button"
                    data-testid={`channel-chip-${room.kind}`}
                    onClick={() => setSelectedRoomId(room.id)}
                    className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg text-xs border transition-colors max-w-full ${
                      activeRoom
                        ? 'bg-[var(--imp-color-primary)]/14 text-body font-semibold border-[var(--imp-color-primary)]/35'
                        : 'bg-app text-muted border-hair hover:text-body'
                    }`}
                  >
                    {SURFACE_ICON[room.kind] || <MessageSquare className="h-3 w-3 text-muted shrink-0" />}
                    <span className="truncate">{room.name}</span>
                    <span className="text-2xs font-mono opacity-80">{room.conversation_count}</span>
                  </button>
                );
              })}
            </div>
            )}
            </div>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto px-2 pb-2 flex flex-col">
          {/* Chat Projects (create, work in, group conversations) */}
          <div className={`${lockedChatProjectId ? 'hidden' : ''} ${sidebarSectionClass}`} data-testid="chat-projects-section">
            <SidebarSectionHeader
              isRu={isRu}
              icon={<Folder />}
              title={isRu ? 'Проекты' : 'Projects'}
              count={chatProjects.length}
              open={projectsOpen}
              onToggle={toggleProjects}
              // healthy = quiet: the badge shows only when projects are not in the cloud (owner 12-13: no noise)
              badge={
                projectsSyncMode && projectsSyncMode !== 'cloud' ? (
                  <CloudSyncBadge
                    mode={projectsSyncMode}
                    error={projectsSyncError}
                    isRu={isRu}
                    compact
                    what={{ ru: 'Проекты', en: 'Projects' }}
                    onRetry={() => void syncProjectsFromCloud()}
                    testId="chat-projects-local-badge"
                  />
                ) : undefined
              }
              action={{
                label: isRu ? 'Новый' : 'New',
                icon: <FolderPlus />,
                title: isRu ? 'Создать проект, чтобы собрать в нём чаты' : 'Create a project to group chats',
                testId: 'chat-new-project-btn',
                onClick: () => {
                  setCreatingProject((v) => !v);
                  setNewProjectName('');
                },
              }}
            />
            {projectsOpen && (<>
            {creatingProject && (
              <form
                onSubmit={(e) => handleCreateChatProject(e)}
                data-testid="chat-create-project-form"
                className="px-1 py-1 rounded-lg border border-[var(--imp-color-primary)]/40 bg-app flex items-center gap-1"
              >
                <input
                  type="text"
                  data-testid="chat-project-name-input"
                  value={newProjectName}
                  onChange={(e) => setNewProjectName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      setCreatingProject(false);
                      setNewProjectName('');
                    }
                  }}
                  placeholder={isRu ? 'Название проекта...' : 'Project name...'}
                  autoFocus
                  className="flex-1 min-w-0 bg-transparent px-1.5 py-0.5 text-xs text-body placeholder:text-subtle focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={!newProjectName.trim()}
                  className="p-1 rounded text-primary hover:bg-card disabled:opacity-40"
                  title={isRu ? 'Создать' : 'Create'}
                  aria-label={isRu ? 'Создать проект' : 'Create project'}
                >
                  <Check className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setCreatingProject(false);
                    setNewProjectName('');
                  }}
                  className="p-1 rounded text-muted hover:text-body hover:bg-card"
                  title={isRu ? 'Отмена' : 'Cancel'}
                  aria-label={isRu ? 'Отмена' : 'Cancel'}
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </form>
            )}

            {chatProjects.length === 0 && !creatingProject && (
              <EmptyActions
                compact
                testId="chat-projects-empty"
                hint={isRu ? 'Проект собирает чаты, агентов, людей и файлы' : 'A project brings chats, agents, people and files together'}
                actions={[
                  {
                    label: isRu ? 'Создать проект' : 'Create project',
                    icon: <FolderPlus />,
                    onClick: () => {
                      setCreatingProject(true);
                      setNewProjectName('');
                    },
                  },
                ]}
              />
            )}
            {chatProjects.length > 0 && (
              <div className="flex flex-col gap-1" data-testid="chat-projects-tree">
                {chatProjects.map((proj) => {
                  const projectConvs = conversationsByProject[proj.id] || [];
                  const isProjActive = selectedProjectId === proj.id;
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
                      className={`rounded-xl border transition-colors ${
                        isDropTarget
                          ? 'border-[var(--imp-color-primary)] bg-[var(--imp-color-primary)]/12 shadow-sm ring-1 ring-[var(--imp-color-primary)]/40'
                          : isProjActive
                            ? 'border-[var(--imp-color-primary)]/35 bg-[var(--imp-color-primary)]/8'
                            : 'border-hair/60 bg-app/40'
                      }`}
                    >
                      {/* the one project row of the app (components/ProjectRow, the same in Coworking) */}
                      <ProjectRow
                        id={proj.id}
                        name={proj.name}
                        isRu={isRu}
                        active={isProjActive}
                        expanded={isExpanded}
                        dropTarget={isDropTarget}
                        count={projectConvs.length}
                        shared={isProjShared}
                        sharedCount={projShareCount}
                        sharedTitle={
                          projShareSummary?.recipients?.length
                            ? `${isRu ? 'Общий проект' : 'Shared project'}: ${projShareSummary.recipients.map((r) => r.label).join(', ')}`
                            : undefined
                        }
                        pendingCloud={proj.pending_cloud}
                        onToggle={() => setExpandedProjects((prev) => ({ ...prev, [proj.id]: !isExpanded }))}
                        onSelect={() => {
                          setExpandedProjects((prev) => ({ ...prev, [proj.id]: true }));
                          setSelectedProjectId((prev) => (prev === proj.id ? null : proj.id));
                          if (selectedRoomId === 'agents') setSelectedRoomId('all');
                        }}
                        onNewChat={() => {
                          setExpandedProjects((prev) => ({ ...prev, [proj.id]: true }));
                          setSelectedProjectId(proj.id);
                          setActiveAgentId(null);
                          // handleCreateNewChat already puts the chat into the project (no second assign)
                          void handleCreateNewChat(isRu ? `Чат · ${proj.name}` : `${proj.name} chat`, proj.id);
                        }}
                        onShare={() => setShareModalTarget(projectShareTarget(proj, isRu))}
                        onRename={(name) => void handleRenameChatProject(proj.id, name)}
                        onDelete={() => handleDeleteChatProject(proj.id)}
                      />

                      {/* Tree Branch: Nested Conversations inside this Project */}
                      {isExpanded && (
                        <div
                          data-testid={`chat-project-branch-${proj.id}`}
                          className="ml-3.5 mr-1.5 mb-1.5 pl-2 border-l-2 border-hair/80 flex flex-col gap-0.5"
                        >
                          {projectConvs.length === 0 ? (
                            isDropTarget ? (
                              <div className="px-2 py-1.5 text-2xs text-primary">
                                {isRu ? 'Отпусти чат, чтобы добавить его сюда' : 'Drop the chat to add it here'}
                              </div>
                            ) : (
                              <EmptyActions
                                compact
                                testId={`chat-project-empty-${proj.id}`}
                                actions={[
                                  {
                                    label: isRu ? 'Новый чат в этом проекте' : 'New chat in this project',
                                    icon: <Plus />,
                                    onClick: () => {
                                      setSelectedProjectId(proj.id);
                                      setActiveAgentId(null);
                                      void handleCreateNewChat(isRu ? `Чат · ${proj.name}` : `${proj.name} chat`, proj.id);
                                    },
                                  },
                                ]}
                              />
                            )
                          ) : (
                            projectConvs.map((conv) => renderConversationRow(conv, { nested: true }))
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

          {/* Isolated Webbee Code Local / Remote Agent Sessions */}
          {/* the agents' own section only when there are agents: making one is the "Agent" button and "+ agent" in
              "Who is with you now" (owner 12-14: three ways to start an agent were on screen at once) */}
          {(() => {
            // every agent outside a project; inside one, only the agents given access to it (owner 12-14)
            const selectedProject = selectedProjectId ? chatProjects.find((p) => p.id === selectedProjectId) || null : null;
            const localIds = new Set(
              filteredAgentSessions.flatMap((a) => [a.remoteSessionId, a.id, a.activeRunId, agentCloudId(a)].filter(Boolean) as string[])
            );
            const others: Array<{ id: string; name: string; resident?: Resident }> = selectedProject
              ? projectAgentShares
                  .filter((sh) => !localIds.has(sh.grantee_id))
                  .map((sh) => {
                    const found = residents.find((r) => r.sessionId === sh.grantee_id || r.id === `cloud_${sh.grantee_id}`);
                    return {
                      id: sh.grantee_id,
                      name: (sh.grantee_label || sh.grantee_id).replace(/@.*/, ''),
                      resident: found || {
                        id: `cloud_${sh.grantee_id}`,
                        name: (sh.grantee_label || sh.grantee_id).replace(/@.*/, ''),
                        kind: 'agent' as const,
                        state: 'idle' as const,
                        where: sh.grantee_id.startsWith('mcp-') ? ('mcp' as const) : ('cloud' as const),
                      },
                    };
                  })
              : residents.filter((r) => r.id.startsWith('cloud_')).map((r) => ({ id: r.id.replace(/^cloud_/, ''), name: r.name, resident: r }));
            const total = filteredAgentSessions.length + others.length;
            if (!(selectedProject || total > 0) || !(selectedRoomId === 'all' || selectedRoomId === 'agents')) return null;
            return (
            <div className={sidebarSectionClass} data-testid="agent-sessions-rail-section">
              <SidebarSectionHeader
                isRu={isRu}
                icon={<Bot />}
                title={selectedProject ? (isRu ? `Агенты проекта` : 'Project agents') : isRu ? 'Агенты' : 'Agents'}
                hint={
                  selectedProject
                    ? isRu ? `Агенты, которым дан доступ к проекту «${selectedProject.name}»` : `Agents given access to the project “${selectedProject.name}”`
                    : isRu ? 'Все твои агенты: на этом компьютере и в облаке' : 'All your agents: on this computer and in the cloud'
                }
                count={total}
                open={agentsOpen}
                onToggle={toggleAgents}
                action={
                  selectedProject
                    ? {
                        label: isRu ? 'Добавить' : 'Add',
                        icon: <Plus />,
                        title: isRu ? 'Дать агенту доступ к этому проекту' : 'Give an agent access to this project',
                        onClick: () => setAddAgentProject(selectedProject),
                      }
                    : {
                        label: isRu ? 'Новый' : 'New',
                        icon: <Plus />,
                        title: isRu ? 'Новый агент в папке на этом компьютере' : 'New agent in a folder on this computer',
                        onClick: () => void handleDeployAgentInPickedFolder(),
                      }
                }
              />
              {agentsOpen && (<>
              {selectedProject && total === 0 && (
                <EmptyActions
                  compact
                  testId="project-agents-empty"
                  hint={isRu ? 'В этом проекте пока нет агентов' : 'No agents in this project yet'}
                  actions={[{ label: isRu ? 'Добавить агента в проект' : 'Add an agent to the project', icon: <Plus />, onClick: () => setAddAgentProject(selectedProject) }]}
                />
              )}
              {filteredAgentSessions.length > 0 && others.length > 0 && (
                <div className="mb-0.5 px-2.5 text-2xs text-subtle">{isRu ? 'На этом компьютере' : 'On this computer'}</div>
              )}
              {filteredAgentSessions.length === 0 ? (selectedProject || others.length > 0 ? null :
                <button
                  type="button"
                  onClick={() => void handleDeployAgentInPickedFolder()}
                  className="mx-0.5 rounded-xl border border-dashed border-hair bg-app/50 hover:border-[var(--imp-color-primary)]/50 px-2.5 py-2 text-left transition-colors"
                >
                  <div className="text-xs font-medium text-body flex items-center gap-1.5">
                    <FolderOpen className="h-3.5 w-3.5 text-primary shrink-0" />
                    <span>{isRu ? 'Новый агент в папке' : 'New agent in a folder'}</span>
                  </div>
                  <div className="text-2xs text-muted mt-0.5 leading-snug">
                    {isRu
                      ? 'Выбери папку - Webbee будет работать в ней на этом компьютере'
                      : 'Choose a folder - Webbee works in it on this computer'}
                  </div>
                </button>
              ) : (
                filteredAgentSessions.map((sess) => {
                  const isActive = activeAgentId === sess.id;
                  const isConfirmingAgentClose = deletingAgentId === sess.id;
                  const agentResourceId = agentCloudId(sess) || sess.id;
                  const agentShareSummary = computeShareSummaryForResource(
                    'agent',
                    agentResourceId,
                    cloudShares
                  );
                  // what this agent may touch: shares given TO it, by any of its ids (owner 12-13)
                  const agentIds = new Set([sess.remoteSessionId, sess.id, sess.activeRunId].filter(Boolean) as string[]);
                  const agentAccess = cloudShares.filter(
                    (sh) =>
                      sh.grantee_kind === 'agent' &&
                      agentIds.has(sh.grantee_id) &&
                      !['revoked', 'declined', 'expired'].includes(String(sh.status || ''))
                  );
                  return (
                    <div
                      key={sess.id}
                      data-testid={`agent-session-item-${sess.id}`}
                      className={`group rounded-xl border px-2.5 py-2 transition-colors ${
                        isActive
                          ? 'bg-[var(--imp-color-primary)]/12 border-[var(--imp-color-primary)]/35'
                          : 'border-transparent hover:bg-card/70'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            setActiveAgentId(sess.id);
                            if (sess.project) onSelectProject?.(sess.project);
                            setDrawerOpen(false);
                          }}
                          title={[
                            sess.project ? `${isRu ? 'папка' : 'folder'} ${sess.project.name}` : isRu ? 'без папки' : 'no folder',
                            sess.mode === 'autopilot' ? (isRu ? 'автопилот' : 'autopilot') : sess.mode === 'plan' ? (isRu ? 'план' : 'plan') : isRu ? 'обычный режим' : 'default mode',
                            agentShareSummary?.shared ? `${isRu ? 'общий' : 'shared'}: ${agentShareSummary.recipients.map((r) => r.label).join(', ')}` : '',
                            agentAccess.length ? `${isRu ? 'доступы' : 'access'}: ${agentAccess.map((sh) => sh.resource_label || sh.resource_id).join(', ')}` : '',
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                          className="flex-1 min-w-0 text-left flex items-center gap-1.5"
                        >
                          {/* one line, the same grid as a chat row (owner 12-14: "everything aligned"); its state is its cell */}
                          <HiveCell
                            resident={{
                              id: sess.id,
                              name: sess.title,
                              kind: 'agent',
                              state: sess.pendingConfirm ? 'wait' : sess.running ? 'work' : 'idle',
                            }}
                            size={16}
                          />
                          <span className="flex-1 min-w-0 truncate text-xs font-medium text-body">{sess.title}</span>
                          {/* what it IS (quiet, not buttons): shared with N people, has N accesses; on hover the place
                              goes to what you can DO (owner 12-14: status and actions were mixed in one row of icons) */}
                          {(agentShareSummary?.shared || agentAccess.length > 0) && !isConfirmingAgentClose && (
                            <span className="shrink-0 inline-flex items-center gap-1.5 text-2xs text-subtle tabular-nums group-hover:hidden group-focus-within:hidden">
                              {agentShareSummary?.shared && (
                                <span className="inline-flex items-center gap-0.5" aria-label={isRu ? 'общий' : 'shared'}>
                                  <Users className="h-3 w-3" />
                                  {agentShareSummary.recipients.length}
                                </span>
                              )}
                              {agentAccess.length > 0 && (
                                <span className="inline-flex items-center gap-0.5" aria-label={isRu ? 'доступы' : 'access'}>
                                  <ShieldCheck className="h-3 w-3" />
                                  {agentAccess.length}
                                </span>
                              )}
                            </span>
                          )}
                        </button>
                        <div className={`${isConfirmingAgentClose ? 'flex' : 'hidden group-hover:flex group-focus-within:flex'} items-center gap-0.5 shrink-0`}>
                          <button
                            type="button"
                            data-testid={`agent-share-btn-${sess.id}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              setDeletingAgentId(null);
                              setShareModalTarget({
                                resource_type: 'agent',
                                resource_id: agentResourceId,
                                resource_label: sess.title,
                                subtitle: sess.project?.name || (isRu ? 'Агент Webbee Code' : 'Webbee Code Agent'),
                              });
                            }}
                            className="inline-flex p-1 rounded text-muted hover:text-primary hover:bg-card shrink-0"
                            title={isRu ? 'Поделиться агентом с командой' : 'Share agent with team'}
                            aria-label={isRu ? 'Поделиться агентом' : 'Share agent'}
                          >
                            <Share2 className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            data-testid={`agent-delete-btn-${sess.id}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              setDeletingAgentId((prev) => (prev === sess.id ? null : sess.id));
                            }}
                            className="inline-flex p-1 rounded text-muted hover:text-[var(--imp-color-danger)] hover:bg-card shrink-0"
                            title={t('machine.close_tab')}
                            aria-label={t('machine.close_tab')}
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        </div>
                      </div>
                      {isConfirmingAgentClose && (
                        <div
                          data-testid={`agent-delete-confirm-${sess.id}`}
                          className="mt-1.5 pt-1.5 border-t border-[var(--imp-color-danger)]/30 flex items-center justify-between gap-1.5 text-xs"
                        >
                          <span className="text-[var(--imp-color-danger)] font-medium truncate">
                            {isRu ? 'Удалить агента?' : 'Close agent?'}
                          </span>
                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              onClick={() => setDeletingAgentId(null)}
                              className="px-1.5 py-0.5 rounded border border-hair bg-app text-muted hover:text-body"
                            >
                              {isRu ? 'Отмена' : 'Cancel'}
                            </button>
                            <button
                              type="button"
                              data-testid={`agent-delete-confirm-yes-${sess.id}`}
                              onClick={() => {
                                handleCloseAgentSession(sess.id);
                                setDeletingAgentId(null);
                              }}
                              className="px-1.5 py-0.5 rounded bg-[var(--imp-color-danger)] text-white font-semibold hover:opacity-90"
                            >
                              {isRu ? 'Удалить' : 'Remove'}
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })
              )}
              {/* where each agent lives, said once per group (owner 12-14: local, cloud and MCP agents told apart) */}
              {(['cloud', 'mcp'] as const).map((where) => {
                const rows = others.filter((o) => (o.resident?.where || 'cloud') === where);
                if (!rows.length) return null;
                return (
                  <React.Fragment key={where}>
                    <div className="mt-2 mb-0.5 px-2.5 text-2xs text-subtle">
                      {where === 'mcp' ? (isRu ? 'Внешние (MCP)' : 'Outside agents (MCP)') : isRu ? 'В облаке' : 'In the cloud'}
                    </div>
                    {rows.map((o) => (
                      <button
                        key={`other_${o.id}`}
                        type="button"
                        data-testid={`agent-other-${o.id}`}
                        onClick={() => (o.resident?.onOpen ? o.resident.onOpen() : (requestOpenAgent(o.id), onNavigate ? onNavigate('agents') : shell?.setActiveNav?.('agents')))}
                        title={o.resident?.fullName || o.name}
                        className={`w-full flex items-center gap-1.5 rounded-xl border px-2.5 py-2 text-left transition-colors ${
                          o.resident?.active ? 'bg-[var(--imp-color-primary)]/12 border-[var(--imp-color-primary)]/35' : 'border-transparent hover:bg-card/70'
                        }`}
                      >
                        <HiveCell resident={o.resident || { id: o.id, name: o.name, kind: 'agent', state: 'idle' }} size={16} />
                        <span className="flex-1 min-w-0 truncate text-xs font-medium text-body">{o.name}</span>
                        <span
                          className={`shrink-0 text-2xs tabular-nums ${
                            o.resident?.state === 'work' ? 'text-[var(--imp-status-work-ink)]' : o.resident?.state === 'wait' ? 'text-[var(--imp-status-wait-ink)]' : 'text-subtle'
                          }`}
                        >
                          {agentStateWord(o.resident?.state, o.resident?.movedAt, isRu)}
                        </span>
                      </button>
                    ))}
                  </React.Fragment>
                );
              })}
              </>)}
            </div>
            );
          })()}

          {/* Cloud & Channel Conversations (drop target to remove a thread from a project) */}
          {selectedRoomId !== 'agents' && (
            <div
              data-testid="unassigned-conversations-dropzone"
              data-thread-drop-target="__unassigned__"
              className={`${sidebarSectionClass} transition-colors ${
                dragTargetProjectId === '__unassigned__'
                  ? 'rounded-xl ring-1 ring-[var(--imp-color-primary)] bg-[var(--imp-color-primary)]/8 px-1'
                  : ''
              }`}
            >
              <SidebarSectionHeader
                isRu={isRu}
                icon={<MessageSquare />}
                title={
                  selectedProjectId
                    ? chatProjects.find((p) => p.id === selectedProjectId)?.name || t('chat.history')
                    : t('chat.history')
                }
                count={filteredConversations.length}
                open={chatsOpen}
                onToggle={toggleChats}
                extra={
                  selectedProjectId && !lockedChatProjectId ? (
                    <button
                      type="button"
                      onClick={() => setSelectedProjectId(null)}
                      className="shrink-0 inline-flex items-center gap-1 h-6 px-2 rounded-md bg-app border border-hair text-2xs font-medium text-muted hover:text-body"
                      title={isRu ? 'Показать все чаты' : 'Show all chats'}
                    >
                      <span>{isRu ? 'Все чаты' : 'All chats'}</span>
                      <X className="h-3 w-3" />
                    </button>
                  ) : undefined
                }
              />
              {chatsOpen && (<>
              {dragTargetProjectId === '__unassigned__' && (
                <div className="px-2 py-1 rounded-lg border border-dashed border-[var(--imp-color-primary)]/60 text-2xs text-primary text-center">
                  {isRu ? 'Отпустите, чтобы убрать чат из проекта' : 'Drop to move chat out of project'}
                </div>
              )}
              {filteredConversations.length === 0 ? (
                loadingList ? (
                  <div className="px-3 py-4 text-center text-xs text-subtle">…</div>
                ) : chatProjects.length > 0 && conversations.length > 0 && !selectedProjectId ? (
                  <div className="px-3 py-3 text-center text-2xs text-subtle">
                    {isRu ? 'Все чаты разложены по проектам' : 'All chats are in projects'}
                  </div>
                ) : (
                  <EmptyActions
                    testId="chats-empty"
                    hint={
                      selectedProjectId
                        ? isRu ? 'В этом проекте пока нет чатов' : 'No chats in this project yet'
                        : isRu ? 'Здесь будут твои чаты со всех устройств' : 'Your chats from every device show here'
                    }
                    actions={[{ label: isRu ? 'Новый чат' : 'New chat', icon: <Plus />, primary: true, onClick: startNewChat }]}
                  />
                )
              ) : (
                (() => {
                  // the person's chats first, the agents' own chats in a group of their own (owner 12-14)
                  const isAgentChat = (c: ConversationSummary) =>
                    classifyConversationChannel(c as Partial<ConversationSummary> & Record<string, unknown>).kind === 'agents';
                  const mine = filteredConversations.filter((c) => !isAgentChat(c));
                  const agentChats = filteredConversations.filter(isAgentChat);
                  return (
                    <>
                      {mine.map((conv) => renderConversationRow(conv, { nested: false }))}
                      {agentChats.length > 0 && (
                        <>
                          <div data-testid="agent-chats-group" className="mt-3 mb-1 px-2 flex items-center gap-1.5 text-2xs text-subtle">
                            <Bot className="h-3 w-3 text-primary" />
                            <span>{isRu ? 'Чаты агентов' : "Agents' chats"}</span>
                            <span className="tabular-nums">{agentChats.length}</span>
                          </div>
                          {agentChats.map((conv) => renderConversationRow(conv, { nested: false }))}
                        </>
                      )}
                    </>
                  );
                })()
              )}
              </>)}
            </div>
          )}
        </div>
        {!drawerOpen && (
          <SidebarResizeHandle
            width={historyWidth}
            onPreview={setHistoryWidth}
            onCommit={(w) => effectiveUpdateSettings({ history_sidebar_width: w })}
          />
        )}
      </aside>

      {/* Center Canvas: Isolated Local/Remote Agent Pane OR Panel Hub Cloud Chat */}
      {activeAgent ? (
        <LocalAgentPane
          // one pane per agent: its unsent text, attachments and open menus never show in another agent
          key={activeAgent.id}
          session={activeAgent}
          onOpenAgentsRoom={() => (onNavigate ? onNavigate('agents') : shell?.setActiveNav?.('agents'))}
          // "Who may work with it" opens the one share window, the same as the agent row's share button
          onShareAgent={() =>
            setShareModalTarget({
              resource_type: 'agent',
              resource_id: agentCloudId(activeAgent) || activeAgent.id,
              resource_label: activeAgent.title,
              subtitle: activeAgent.project?.name || (isRu ? 'Агент Webbee Code' : 'Webbee Code Agent'),
            })
          }
          sharedCount={computeShareSummaryForResource('agent', agentCloudId(activeAgent) || activeAgent.id, cloudShares)?.count ?? 0}
          sharedWith={computeShareSummaryForResource('agent', agentCloudId(activeAgent) || activeAgent.id, cloudShares)?.recipients ?? []}
          settings={effectiveSettings}
          resolvedTheme={effectiveTheme}
          onUpdateSession={(updater) => updateAgentSession(activeAgent.id, updater)}
          onUpdateSettings={effectiveUpdateSettings}
          onPickFolder={() => handlePickFolderForAgent(activeAgent.id)}
          onCreateNewAgent={() => handleDeployNewAgent()}
          onSendTask={(text, files) => handleAgentSendTask(activeAgent.id, text, files)}
          onRemoveQueued={(queueId) => handleAgentRemoveQueued(activeAgent.id, queueId)}
          onClearQueue={() => handleAgentClearQueue(activeAgent.id)}
          onStop={() => handleAgentStop(activeAgent.id)}
          onRespondConfirm={(reply) => handleAgentRespondConfirm(activeAgent.id, reply)}
          onModeChange={(mode) => handleAgentModeChange(activeAgent.id, mode)}
          onTierChange={(tier) => handleAgentTierChange(activeAgent.id, tier)}
          onMarathonToggle={() => handleAgentMarathonToggle(activeAgent.id)}
          onOpenDrawer={() => setDrawerOpen(true)}
          speakingMsgId={speakingMsgId}
          onSpeakMessage={handleSpeakMessage}
          voiceReplyMode={(voicePref.reply_mode as UnifiedTtsReplyMode) || 'off'}
          onChangeVoiceReplyMode={(nextMode) => void handleSetVoiceReplyMode(nextMode)}
          onOpenLiveVoice={onOpenLiveVoice}
        />
      ) : (
      <div
        ref={chatCanvasRef}
        data-testid="chat-canvas-section"
        className="flex-1 min-w-0 min-h-0 flex flex-col bg-app relative"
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
          <div data-testid="project-chat-strip" className="shrink-0 h-11 px-4 border-b border-hair flex items-center gap-1.5 overflow-x-auto">
            {(conversationsByProject[lockedChatProjectId] || []).map((c) => (
              <button
                key={c.id}
                type="button"
                onClick={() => {
                  setActiveAgentId(null);
                  setSelectedConv(c);
                }}
                title={c.title || ''}
                className={`shrink-0 max-w-[220px] truncate rounded-lg px-2.5 py-1 text-xs transition-colors ${
                  selectedConv?.id === c.id ? 'bg-[var(--imp-color-primary)]/14 text-body font-semibold' : 'text-muted hover:text-body hover:bg-card/60'
                }`}
              >
                {c.title || (isRu ? 'Чат' : 'Chat')}
              </button>
            ))}
            <button
              type="button"
              data-testid="project-new-chat"
              onClick={startNewChat}
              className="shrink-0 inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs text-primary hover:bg-[var(--imp-color-primary)]/10"
            >
              <Plus className="h-3 w-3" />
              {isRu ? 'Новый чат' : 'New chat'}
            </button>
          </div>
        )}
        {dragOver && (
          <div
            data-testid="chat-drop-overlay"
            className="pointer-events-none absolute inset-3 z-50 rounded-2xl border-2 border-dashed border-[var(--imp-color-primary)] bg-app/88 backdrop-blur-xs flex flex-col items-center justify-center gap-2 text-center shadow-2xl"
          >
            <div className="h-12 w-12 rounded-2xl bg-[var(--imp-color-primary)]/15 border border-[var(--imp-color-primary)]/40 flex items-center justify-center text-primary">
              <Paperclip className="h-6 w-6" />
            </div>
            <div className="text-sm font-semibold text-body">{t('chat.attach_drop_title')}</div>
            <div className="text-xs text-muted">{t('chat.attach_drop_hint')}</div>
          </div>
        )}
        {/* Compact Chat Sub-bar with Connected Sessions (hidden on mobile where MobileUltraShell provides a single ultra-minimal top row) */}
        {!hideMobileSubBar && (
        <div className="min-h-14 px-4 py-2 border-b border-hair bg-panel flex flex-wrap items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={() => setDrawerOpen(true)}
              className="lg:hidden p-1.5 rounded-lg border border-hair bg-app text-muted hover:text-body"
              aria-label={t('nav.conversation')}
            >
              <PanelLeftOpen className="h-4 w-4" />
            </button>
            <span className="text-xs font-semibold text-body truncate max-w-[160px] sm:max-w-[240px]">
              {selectedConv?.title || t('chat.title')}
            </span>
            {/* when this chat was started, exactly, and from where (owner 12-12) */}
            {selectedConv && (() => {
              const ch = classifyConversationChannel(selectedConv as Partial<ConversationSummary> & Record<string, unknown>);
              const where = originPhrase(ch.kind, isRu, ch.nameEn);
              const raw = selectedConv as unknown as Record<string, unknown>;
              const created =
                (typeof raw.created_at === 'string' && raw.created_at) ||
                (messages.length > 0 && messageCacheRef.current.get(selectedConv.id) === messages ? messages[0]?.created_at : '') ||
                '';
              const when = created ? formatIsoExact(created) : '';
              if (!when && !where) return null;
              return (
                <span data-testid="chat-surface-badge" className="shrink-0 text-xs text-muted" title={originHint(ch.kind, isRu)}>
                  {when ? (isRu ? `создан ${when}` : `created ${when}`) : ''}
                  {when && where ? ' · ' : ''}
                  {where}
                </span>
              );
            })()}
          </div>

          <div className="flex items-center gap-1.5 flex-wrap">
            {/* an agent's chat: one way to see it among the others, on the canvas (owner 12-14) */}
            {selectedConv &&
              classifyConversationChannel(selectedConv as Partial<ConversationSummary> & Record<string, unknown>).kind === 'agents' && (
                <button
                  type="button"
                  data-testid="chat-open-in-agents-room"
                  onClick={() => {
                    requestOpenAgent(selectedConv.id);
                    if (onNavigate) onNavigate('agents');
                    else shell?.setActiveNav?.('agents');
                  }}
                  title={isRu ? 'Показать этого агента в комнате агентов - кто с кем работает' : 'Show this agent in the Agents room - who works with whom'}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-app border border-hair hover:border-[var(--imp-color-primary)] text-xs text-body transition-colors"
                >
                  <Network className="h-3 w-3 text-primary" />
                  <span>{isRu ? 'В комнате агентов' : 'In the Agents room'}</span>
                </button>
              )}
            {selectedConv && (() => {
              const headerShare = computeShareSummaryForResource(
                'conversation',
                selectedConv.id,
                cloudShares,
                selectedConv.share_summary
              );
              // names, never addresses (owner 12-14)
              const names = headerShare?.recipients?.slice(0, 2).map((r) => (r.label.includes('@') ? r.label.split('@')[0] : r.label)).join(', ');
              return (
                <button
                  type="button"
                  data-testid="chat-header-share-btn"
                  onClick={() =>
                    setShareModalTarget({
                      resource_type: 'conversation',
                      resource_id: selectedConv.id,
                      resource_label: selectedConv.title,
                      subtitle: isRu ? 'История чата' : 'Chat history',
                    })
                  }
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-xs font-medium transition-colors max-w-[220px] ${
                    headerShare?.shared
                      ? 'bg-[var(--imp-color-primary)]/12 border-[var(--imp-color-primary)]/40 text-primary hover:bg-[var(--imp-color-primary)]/18'
                      : 'bg-app border-hair text-muted hover:text-body hover:border-[var(--imp-color-primary)]'
                  }`}
                  title={
                    headerShare?.recipients?.length
                      ? `${isRu ? 'Этот чат открыт для' : 'This chat is shared with'}: ${headerShare.recipients
                          .map((r) => `${r.label}${r.right ? ` (${r.right})` : ''}`)
                          .join(', ')}`
                      : isRu
                        ? 'Дать людям или агентам доступ только к этому чату - не к проекту и не к другим чатам'
                        : 'Give people or agents access to this chat only - not to the project or other chats'
                  }
                >
                  {headerShare?.shared ? (
                    <Users className="h-3 w-3 shrink-0" />
                  ) : (
                    <Share2 className="h-3 w-3 shrink-0" />
                  )}
                  <span className="truncate">
                    {/* short words (owner 12-14), the full sentence is in the tooltip */}
                    {headerShare?.shared
                      ? `${isRu ? 'Открыт' : 'Shared'}: ${names || headerShare.count}`
                      : isRu
                        ? 'Поделиться'
                        : 'Share'}
                  </span>
                </button>
              );
            })()}
            {enableLocalCoding && (
              <button
                type="button"
                onClick={handlePickFolder}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-app border border-hair hover:border-[var(--imp-color-primary)] text-xs text-body transition-colors"
                title={activeProject?.path || t('chat.no_folder')}
              >
                <FolderOpen className="h-3 w-3 text-primary" />
                <span className="truncate max-w-[120px]">
                  {activeProject ? activeProject.name : t('chat.pick_folder')}
                </span>
              </button>
            )}

            <button
              type="button"
              onClick={handleCycleVoicePref}
              // the mode in words stays (owner 12-14: it has several modes - off, always, when spoken)
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-app border border-hair hover:border-[var(--imp-color-primary)] text-xs text-muted hover:text-body transition-colors"
              title={voiceModeLabel}
            >
              {voicePref.reply_mode === 'off' ? (
                <VolumeX className="h-3 w-3" />
              ) : (
                <Volume2 className="h-3 w-3 text-primary" />
              )}
              <span className="hidden sm:inline">{voiceModeLabel}</span>
            </button>
          </div>
        </div>
        )}

        {error && (
          <div className="mx-4 mt-2 shrink-0">
            <ChatErrorLine
              text={error}
              isRu={isRu}
              inFeed={false}
              onDismiss={() => setError(null)}
              action={listFailed ? { label: isRu ? 'Повторить' : 'Retry', onClick: () => void loadConversations() } : undefined}
            />
          </div>
        )}

        {/* Message Feed Area — Panel Hub Bubbles & Chips */}
        <div ref={feedScrollRef} className="flex-1 min-h-0 overflow-y-auto px-3 sm:px-4 md:px-6 py-4">
          {/* the messages use the whole width of the chat window (owner 12-12), not the prompt's narrow column */}
          <div className="w-full min-h-full flex flex-col gap-1.5">
            {loadingMessages && messages.length === 0 ? (
              <ChatLoadingPlaceholder isRu={isRu} />
            ) : messages.length === 0 && !sending && !loadingMessages ? (
              (() => {
                // inside a project its own start (owner 12-14: the project's empty chat showed every waiting thing of the
                // person): its agents' questions only, no general greeting
                const projId = lockedChatProjectId || selectedProjectId;
                const proj = projId ? chatProjects.find((p) => p.id === projId) || null : null;
                if (!proj) {
                  return (
                    <HiveHome
                      isRu={isRu}
                      userName={hiveUserName}
                      residents={residents}
                      gates={live?.pendingConfirmations ?? []}
                      busyGateId={live?.pendingGateId ?? null}
                      onDecide={live?.decideConfirmation}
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
                    isRu={isRu}
                    userName={hiveUserName}
                    residents={projResidents}
                    gates={[]}
                    project={{ name: proj.name, agents: agentIds.size, people: memberShares.filter((sh) => sh.grantee_kind !== 'agent').length + 1 }}
                  />
                );
              })()
            ) : (
              <div data-testid="hub-message-feed" className="flex flex-col gap-3 select-text">
                {messages.map((m, idx) => {
                  // a day line where the day changes: the date once, the time under each message (owner 12-14)
                  const day = dayLabel(m.created_at, isRu);
                  const prevDay = idx > 0 ? dayLabel(messages[idx - 1].created_at, isRu) : '';
                  const node = ((): React.ReactNode => {
                  const isUser = m.role === 'user';
                  const isAssistant = !isUser;
                  const pos = getGroupPosition(messages, idx);
                  const showAvatar = isAssistant && (pos === 'last' || pos === 'single');
                  const radius = getBubbleRadius(isUser ? 'user' : 'assistant', pos);
                  // more air between bubbles (owner 12-12): a new speaker starts further away, the same speaker too
                  const gap = pos === 'first' || pos === 'single' ? 'mt-4' : 'mt-1.5';
                  // the exact date and time of every message (owner 12-12)
                  const time = m.created_at ? formatMessageTime(m.created_at) : '';
                  const isLastMessage = m.id === lastUserOrAsstId && isAssistant && !sending;

                  if (isAgentMessage(m.content, m.surface)) {
                    return (
                      <div key={m.id || `msg_${idx}`} className="flex justify-start mt-2">
                        <AgentMessageCard content={m.content || ''} time={time} isRu={isRu} />
                      </div>
                    );
                  }

                  return (
                    <ChatBubble
                      key={m.id || `msg_${idx}`}
                      role={isUser ? 'user' : 'assistant'}
                      content={m.content || ''}
                      radiusClass={radius}
                      showAvatar={showAvatar}
                      gapClass={gap}
                      isRu={isRu}
                      speaking={speakingMsgId === m.id}
                      onSpeak={() => void handleSpeakMessage(m.id, m.content || '')}
                      speakLabel={t('chat.voice_speak')}
                      // the hover line is driven by the app itself (a CSS-only group hover proved unreliable)
                      onHoverChange={(h) => setHoveredMsgId((cur) => (h ? m.id : cur === m.id ? null : cur))}
                      above={
                        <>
                        {/* the kind of message above its bubble, as in the panel: function call, cloud agent... */}
                        {isAssistant && (
                          <MessageKindChip kind={messageKind(m.raw ?? (m as unknown as Record<string, unknown>))} isRu={isRu} />
                        )}
                        {(() => {
                          if (!isAssistant) return null;
                          const persistedSteps = extractPersistedMessageSteps(m);
                          const msgSteps =
                            turnActivitiesByMsgId[m.id] ||
                            (persistedSteps.length > 0
                              ? persistedSteps
                              : isLastMessage
                                ? lastTurnActivities
                                : []);
                          const segments = splitActivitySegments(msgSteps);
                          if (segments.length === 0) return null;
                          return (
                            <div className="flex flex-col gap-1.5" data-testid={`msg-activity-segments-${m.id}`}>
                              {segments.map((seg) =>
                                seg.kind === 'guide' ? (
                                  <GuideDialogueMessage
                                    key={seg.id}
                                    text={seg.text}
                                    isRu={isRu}
                                    compact
                                  />
                                ) : (
                                  <AgentActivityGroup
                                    key={seg.id}
                                    entries={seg.entries}
                                    running={false}
                                    isRu={isRu}
                                    defaultOpen={false}
                                    variant="terminal"
                                    compact
                                  />
                                )
                              )}
                            </div>
                          );
                        })()}
                        </>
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
                        <>
                          {Array.isArray(m.attachments) && m.attachments.length > 0 && (
                            <div className="mt-2 flex flex-wrap gap-1.5">
                              {m.attachments.map((att, aIdx) => (
                                <span
                                  key={`${att.file_id || att.name}_${aIdx}`}
                                  className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-xs ${
                                    isUser
                                      ? 'bg-white/15 text-white'
                                      : 'bg-app border border-hair text-muted'
                                  }`}
                                >
                                  <Paperclip className="h-3 w-3 shrink-0" />
                                  <span className="truncate max-w-[160px]">{att.name}</span>
                                </span>
                              ))}
                            </div>
                          )}
                        </>
                      }
                      footer={
                        <>
                        {(time || m.surface) && (() => {
                          // the source only where it changes (started in Telegram, went on here), in words
                          // every message says from which device and when (as the panel does, owner 12-12)
                          const where = m.surface ? messageOriginPhrase(m.surface, null, isRu) : '';
                          return (
                          <div
                            className={`mt-1 flex items-center gap-1.5 text-2xs text-subtle ${
                              isUser ? 'justify-end pr-1' : 'justify-start pl-1'
                            }`}
                          >
                            {Boolean((m.metadata as Record<string, unknown> | null | undefined)?.outbox_key) && (
                              <span className="text-amber-500" title={isRu ? 'Нет связи - сообщение отправится само, когда она вернётся' : 'No connection - the message goes out by itself when it is back'}>
                                {isRu ? 'ждёт отправки ·' : 'waiting to send ·'}
                              </span>
                            )}
                            {where && <span>{where}</span>}
                            {where && time && <span>·</span>}
                            {time && <span className="tabular-nums">{time}</span>}
                            {/* the details (model, tokens, credits, message id) join this line on hover, as in the panel */}
                            <span
                              className={`${hoveredMsgId === m.id ? 'opacity-100' : 'opacity-0'} focus-within:opacity-100 transition-opacity duration-200 inline-flex items-center gap-1.5`}
                            >
                              <MessageMetaRow meta={readMessageMeta(m.raw ?? (m as unknown as Record<string, unknown>), m.id)} isRu={isRu} inline />
                            </span>
                          </div>
                          );
                        })()}

                        {isLastMessage && latestChips.length > 0 && (
                          <div
                            data-testid="hub-suggested-chips"
                            className="mt-2 flex flex-wrap gap-1.5"
                            role="group"
                            aria-label={isRu ? 'Быстрые ответы' : 'Suggested replies'}
                          >
                            {latestChips.map((chip, cIdx) => (
                              <button
                                key={`${chip.label}-${cIdx}`}
                                type="button"
                                onClick={() => void handleSendText(chip.send)}
                                className="inline-flex items-center gap-1.5 rounded-full border border-hair bg-panel px-3 py-1 text-xs text-body transition-all hover:border-blue-500/70 hover:bg-card active:scale-95"
                              >
                                {chip.n !== null && (
                                  <span
                                    data-step-badge
                                    aria-hidden="true"
                                    className="inline-flex items-center justify-center w-[18px] h-[18px] rounded-full text-xs font-semibold bg-blue-500/15 text-blue-400 border border-blue-500/30"
                                  >
                                    {chip.n}
                                  </span>
                                )}
                                <span>{chip.label}</span>
                              </button>
                            ))}
                          </div>
                        )}
                        </>
                      }
                    />
                  );
                  })();
                  return day && day !== prevDay ? (
                    <React.Fragment key={`day_${m.id || idx}`}>
                      <div className="my-2 flex items-center gap-3 text-2xs text-subtle select-none" data-testid="chat-day-line">
                        <span className="h-px flex-1 bg-hair" />
                        <span>{day}</span>
                        <span className="h-px flex-1 bg-hair" />
                      </div>
                      {node}
                    </React.Fragment>
                  ) : (
                    node
                  );
                })}

                {/* Live Streaming Assistant Turn: conversational Guide messages + collapsible live steps + streaming reply */}
                {sending && (() => {
                  const liveSegments = splitActivitySegments(liveActivities);
                  return (
                    <div className="flex justify-start mt-2">
                      <div className="w-8 shrink-0 hidden sm:flex items-end justify-center mr-1">
                        <div className="mb-0.5">
                          <WebbeeAvatar size="sm" pulsing />
                        </div>
                      </div>
                      <div className={`flex flex-col gap-1.5 ${ANSWER_COLUMN}`}>
                        {liveSegments.map((seg, segIdx) => {
                          const isLatestSeg = segIdx === liveSegments.length - 1;
                          if (seg.kind === 'guide') {
                            return (
                              <GuideDialogueMessage
                                key={seg.id}
                                text={seg.text}
                                isRu={isRu}
                                live={isLatestSeg && !streamingText.trim()}
                                compact
                              />
                            );
                          }
                          return (
                            <AgentActivityGroup
                              key={seg.id}
                              entries={seg.entries}
                              running={isLatestSeg && !streamingText.trim()}
                              isRu={isRu}
                              defaultOpen={true}
                              variant="terminal"
                              compact
                            />
                          );
                        })}
                        {streamingText.trim() ? (
                          <div className="rounded-2xl rounded-bl-sm bg-panel border border-hair px-3.5 py-2.5 text-[13.5px] text-body">
                            <UiMarkdown content={streamingText} />
                          </div>
                        ) : (
                          liveSegments.length === 0 && (
                            <div className="rounded-2xl rounded-bl-sm bg-panel border border-hair px-3.5 py-2.5 text-sm text-body">
                              <div className="flex items-center gap-2 text-xs text-muted py-0.5">
                                <span className="flex items-center gap-1" aria-hidden="true">
                                  <span className="typing-dot" />
                                  <span className="typing-dot" />
                                  <span className="typing-dot" />
                                </span>
                                <span>{typingPhase ? formatChatPhaseLabel(typingPhase, isRu) : t('chat.typing')}</span>
                              </div>
                            </div>
                          )
                        )}
                      </div>
                    </div>
                  );
                })()}
              </div>
            )}

            <div ref={feedEndRef} />
          </div>
        </div>

        {/* Unified Prompt Composer shared across Chats & Agents (Webbee Code) */}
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
          isRu={isRu}
          testIdPrefix="composer"
          fieldTestId="hub-composer-field"
          queueTestId="chat-message-queue"
          sendLabel={t('chat.send')}
          stopLabel={t('chat.stop')}
          placeholder={isRu ? 'Спроси о чём угодно...' : 'Ask anything...'}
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
              <div className="mb-2.5 rounded-2xl border border-hair bg-panel p-2.5">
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
              <button
                type="button"
                data-testid="composer-menu-telegram"
                onClick={() => void handleOpenTelegramModal()}
                className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-left text-xs text-body hover:bg-card transition-colors min-h-[36px]"
              >
                <span className="flex items-center gap-2 min-w-0">
                  <SendIcon className="h-3.5 w-3.5 text-primary shrink-0" />
                  <span className="truncate">
                    {telegramLinked
                      ? (isRu ? 'Telegram подключён' : 'Telegram connected')
                      : (isRu ? 'Подключить Telegram' : 'Connect Telegram')}
                  </span>
                </span>
                {telegramLinked && (
                  <span className="h-2 w-2 rounded-full bg-[var(--imp-color-success)] shrink-0" />
                )}
              </button>
              {enableLocalCoding && (
                <button
                  type="button"
                  onClick={() => void handlePickFolder()}
                  className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-left text-xs text-body hover:bg-card transition-colors min-h-[36px]"
                >
                  <FolderOpen className="h-3.5 w-3.5 text-primary shrink-0" />
                  <span className="truncate">
                    {activeProject
                      ? `${isRu ? 'Папка' : 'Folder'}: ${activeProject.name}`
                      : (isRu ? 'Выбрать папку контекста' : 'Attach workspace folder')}
                  </span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setAttachOpen((v) => !v)}
                className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-left text-xs text-body hover:bg-card transition-colors min-h-[36px]"
              >
                <Paperclip className="h-3.5 w-3.5 text-primary shrink-0" />
                <span className="truncate">
                  {attachOpen
                    ? (isRu ? 'Скрыть панель загрузки' : 'Hide file dropzone')
                    : (isRu ? 'Панель загрузки файлов' : 'Open file dropzone')}
                </span>
              </button>
            </div>
          }
        />
      </div>
      )}

      {/* Telegram Quick Connect Modal (1-to-1 with Panel /v1/connectors/telegram/*) */}
      {telegramModalOpen && (
        <div
          data-testid="telegram-connect-modal"
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/55 backdrop-blur-xs p-3 sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Telegram"
          onClick={(e) => {
            if (e.target === e.currentTarget) setTelegramModalOpen(false);
          }}
        >
          <div className="w-full max-w-sm rounded-2xl border border-hair bg-panel p-4 shadow-2xl space-y-3.5 overflow-x-hidden">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2.5 min-w-0">
                <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--imp-color-primary)]/14 text-primary">
                  <SendIcon className="h-4 w-4" />
                </span>
                <div className="min-w-0">
                  <h3 className="text-sm font-semibold text-body truncate">Telegram</h3>
                  <p className="text-xs text-muted truncate">
                    {telegramLinked
                      ? (isRu ? 'Бот Webbee привязан к аккаунту' : 'Webbee bot linked to your account')
                      : (isRu ? 'Быстрый доступ к чату из Telegram' : 'Chat with Webbee from Telegram')}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setTelegramModalOpen(false)}
                className="min-h-[36px] min-w-[36px] inline-flex items-center justify-center rounded-lg text-muted hover:text-body hover:bg-card"
                aria-label="Close"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {telegramError && (
              <div className="rounded-xl border border-[var(--imp-color-danger)]/30 bg-[var(--imp-color-danger)]/10 px-3 py-2 text-xs text-[var(--imp-color-danger)] break-words">
                {telegramError}
              </div>
            )}

            <div className="flex flex-col gap-2">
              {telegramLinked ? (
                <>
                  <div className="flex items-center gap-2 rounded-xl border border-hair bg-app px-3 py-2.5 text-xs text-body">
                    <span className="h-2 w-2 rounded-full bg-[var(--imp-color-success)] shrink-0" />
                    <span>{isRu ? 'Telegram активно подключён' : 'Telegram is connected'}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => void openExternalUrl('https://t.me/webbee_tg_bot')}
                    className="w-full min-h-[42px] rounded-xl bg-[var(--imp-color-primary)] text-white text-xs font-semibold flex items-center justify-center gap-2 hover:opacity-95 transition-opacity"
                  >
                    <SendIcon className="h-3.5 w-3.5" />
                    <span>{isRu ? 'Открыть @webbee_tg_bot' : 'Open @webbee_tg_bot'}</span>
                  </button>
                  <button
                    type="button"
                    disabled={telegramBusy}
                    onClick={() => void handleUnlinkTelegram()}
                    className="w-full min-h-[40px] rounded-xl border border-[var(--imp-color-danger)]/35 bg-[var(--imp-color-danger)]/8 text-[var(--imp-color-danger)] text-xs font-medium hover:bg-[var(--imp-color-danger)]/15 transition-colors disabled:opacity-50"
                  >
                    {isRu ? 'Отвязать Telegram' : 'Disconnect Telegram'}
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    disabled={telegramBusy}
                    onClick={() => void handleConnectTelegram()}
                    className="w-full min-h-[42px] rounded-xl bg-[var(--imp-color-primary)] text-white text-xs font-semibold flex items-center justify-center gap-2 hover:opacity-95 transition-opacity disabled:opacity-50"
                  >
                    <SendIcon className="h-3.5 w-3.5" />
                    <span>
                      {telegramBusy
                        ? (isRu ? 'Создаём ссылку…' : 'Creating link…')
                        : (isRu ? 'Открыть в Telegram' : 'Open in Telegram')}
                    </span>
                  </button>
                  {telegramDeepLink && (
                    <button
                      type="button"
                      onClick={() => {
                        void navigator.clipboard?.writeText(telegramDeepLink).catch(() => {});
                        setTelegramCopied(true);
                      }}
                      className="w-full min-h-[38px] rounded-xl border border-hair bg-app text-xs text-body flex items-center justify-center gap-1.5 hover:bg-card transition-colors"
                    >
                      {telegramCopied ? <Check className="h-3.5 w-3.5 text-primary" /> : <Copy className="h-3.5 w-3.5 text-muted" />}
                      <span>{telegramCopied ? (isRu ? 'Ссылка скопирована' : 'Link copied') : (isRu ? 'Скопировать ссылку привязки' : 'Copy link URL')}</span>
                    </button>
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
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="deploy-agent-modal-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowDeployAgentModal(false);
          }}
        >
          <div className="w-full max-w-md rounded-2xl border border-hair bg-panel p-5 shadow-2xl space-y-4 overflow-hidden">
            <div className="flex items-center justify-between gap-3 pb-1 border-b border-hair">
              <div className="flex items-center gap-2.5 min-w-0">
                <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--imp-color-primary)]/15 text-primary">
                  <Bot className="h-5 w-5" />
                </span>
                <div className="min-w-0">
                  <h3 id="deploy-agent-modal-title" className="text-sm font-semibold text-body truncate">
                    {isRu ? 'Новый агент Webbee Code' : 'New Webbee Code Agent'}
                  </h3>
                  <p className="text-xs text-muted truncate">
                    {isRu ? 'Локальный автономный агент на твоём компьютере' : 'Local autonomous agent on your machine'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowDeployAgentModal(false)}
                className="min-h-[32px] min-w-[32px] inline-flex items-center justify-center rounded-lg text-muted hover:text-body hover:bg-card transition-colors"
                aria-label="Close"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="rounded-xl border border-hair bg-app/80 p-3 text-xs text-body leading-relaxed space-y-1.5">
              <div className="font-medium text-body flex items-center gap-1.5">
                <Bot className="h-3.5 w-3.5 text-primary shrink-0" />
                <span>{isRu ? 'Что такое агент и как он работает?' : 'What is an agent and how does it work?'}</span>
              </div>
              <p className="text-muted text-2xs sm:text-xs">
                {isRu
                  ? 'Агент запускается в изолированной сессии и работает прямо в выбранной локальной папке проекта. Он может анализировать кодовую базу, писать код, запускать тесты и сборку, отчитываясь о каждом шаге в реальном времени.'
                  : 'An agent runs in an isolated session directly within your chosen local project folder. It inspects the codebase, writes code, runs builds and tests, reporting progress step by step.'}
              </p>
            </div>

            <div className="space-y-1.5">
              <label className="text-2xs font-semibold uppercase tracking-wider text-muted block">
                {isRu ? 'Рабочая папка проекта' : 'Project Folder'}
              </label>
              {deployModalFolder ? (
                <div className="flex items-center justify-between gap-2 p-2.5 rounded-xl border border-[var(--imp-color-primary)]/35 bg-[var(--imp-color-primary)]/8">
                  <div className="flex items-center gap-2 min-w-0">
                    <Folder className="h-4 w-4 text-primary shrink-0" />
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-body truncate">{deployModalFolder.name}</div>
                      <div className="text-2xs text-muted font-mono truncate" title={deployModalFolder.path}>
                        {deployModalFolder.path}
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={async () => {
                      const p = await pickProjectFromOs();
                      if (p) setDeployModalFolder(p);
                    }}
                    className="px-2.5 py-1 text-2xs rounded-lg border border-hair bg-panel text-body hover:border-primary transition-colors shrink-0"
                  >
                    {isRu ? 'Сменить папку' : 'Change folder'}
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={async () => {
                    const p = await pickProjectFromOs();
                    if (p) setDeployModalFolder(p);
                  }}
                  className="w-full flex items-center justify-center gap-2 p-3 rounded-xl border border-dashed border-[var(--imp-color-primary)]/40 hover:border-primary bg-[var(--imp-color-primary)]/5 text-primary text-xs font-medium transition-colors"
                >
                  <FolderOpen className="h-4 w-4" />
                  <span>{isRu ? 'Выбрать папку на компьютере…' : 'Choose folder on computer…'}</span>
                </button>
              )}
            </div>

            <div className="space-y-1.5">
              <label className="text-2xs font-semibold uppercase tracking-wider text-muted block">
                {isRu ? 'Название агента (опционально)' : 'Agent Name (optional)'}
              </label>
              <input
                type="text"
                value={deployModalTitle}
                onChange={(e) => setDeployModalTitle(e.target.value)}
                placeholder={
                  deployModalFolder
                    ? deployModalFolder.name
                    : (isRu ? 'Например: Рефакторинг API' : 'e.g. API Refactor')
                }
                className="w-full px-3 py-2 rounded-xl border border-hair bg-app text-xs text-body focus:outline-none focus:border-primary"
              />
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-hair">
              <button
                type="button"
                onClick={() => setShowDeployAgentModal(false)}
                className="px-3.5 py-2 text-xs font-medium rounded-xl border border-hair bg-app text-muted hover:text-body transition-colors"
              >
                {isRu ? 'Отмена' : 'Cancel'}
              </button>
              <button
                type="button"
                disabled={!deployModalFolder}
                onClick={handleConfirmDeployAgent}
                className="px-4 py-2 text-xs font-semibold rounded-xl bg-primary text-[var(--imp-color-text-on-primary)] hover:opacity-95 transition-opacity disabled:opacity-40 disabled:cursor-not-allowed flex items-center gap-1.5 shadow-sm"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>{isRu ? 'Создать агента' : 'Create Agent'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* "Add an agent to this project": the simple window; exact rights open the Share window (one door) */}
      <AddAgentToProjectDialog
        open={Boolean(addAgentProject)}
        project={addAgentProject}
        alreadyIn={new Set(projectAgentShares.map((sh) => sh.grantee_id))}
        isRu={isRu}
        onClose={() => setAddAgentProject(null)}
        onAdded={handleCloudShareCreated}
        onAdvanced={() => {
          const proj = addAgentProject;
          setAddAgentProject(null);
          if (proj) setShareModalTarget(projectShareTarget(proj, isRu, 'agent'));
        }}
      />
      <ShareModal
        open={Boolean(shareModalTarget)}
        target={shareModalTarget}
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
    </div>
  );
};
