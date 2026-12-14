import { totalsNow, workTimeWords } from '../../lib/sessionTotals';
import { AgentToolsBanner } from '../../components/AgentToolsBanner';
import { MAX_FILE_BUS_UPLOAD_BYTES, MAX_FILE_MB } from '../../lib/fileLimits';
import { AgentAccessPanel } from '../../components/AgentAccessPanel';
import { useStickToBottom } from '../../lib/stickToBottom';
import { agentCloudId } from './agentSessionsStore';
import { useExclusivePopover } from '../../lib/popover';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { sendToBackground, sinceText, useLocalWork } from '../../lib/localJobs';
import { KeyCaps } from '../../components/KeyCaps';
import { IdChip } from '../../components/IdChip';
import { requestOpenAgent } from '../../lib/openAgentRequest';
import { RemoteControlPanel } from '../../components/RemoteControlPanel';
import { useRemoteStatus } from '../../lib/remoteControl';
import {
  AlertTriangle,
  MoreHorizontal,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Compass,
  FileDiff,
  FolderOpen,
  GitBranch,
  ListChecks,
  LogOut,
  PanelLeftOpen,
  Plus,
  Radio,
  RefreshCw,
  RotateCcw,
  Share2,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Terminal as TerminalIcon,
  Users,
  X,
  XCircle,
  Zap,
  Network,
  GitCommitHorizontal,
  Clock,
  MonitorSmartphone,
  Bot,
  Footprints,
  ArrowDownToLine,
  ArrowUpFromLine,
  DatabaseZap,
  Coins,
} from 'lucide-react';
import { AgentMessageCard } from '../../components/AgentMessageCard';
import { TierLabel } from '../../components/TierLabel';
import { ChatBubble } from '../../components/ChatBubble';
import { AgentStopNotice } from '../../components/AgentStopNotice';
import { ChatErrorLine } from '../../components/ChatErrorLine';
import { ANSWER_COLUMN } from '../../components/chatLayout';
import { AgentMsgFooter } from '../../components/AgentMsgFooter';
import { isAgentMessage } from '../../lib/agentMessage';
import { invokeCommand } from '../../lib/bridge';
import { uploadFileToBus } from '../../lib/files';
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
import { planItemNote } from '../../lib/proofs';
import { compactCount, usageReport } from '../../lib/usageSplit';
import { isPreviewRuntime, useI18n } from '../../lib/ui-helpers';
import {
  AGENT_MODE_LOOK,
  agentModelTierLook,
  filterSlashSuggestions,
  formatCodeHelpMarkdown,
  handleAgentModelCycleShortcut,
  parseCodeSlashCommand,
} from '../code/codeCommands';
import { TerminalTab } from '../terminal/TerminalTab';
import {
  UnifiedPromptComposer,
  type UnifiedComposerAttachment,
  type UnifiedTtsReplyMode,
} from '../../components/UnifiedPromptComposer';
import { createAttachmentPreviewUrl } from '../../components/FileAttachmentStrip';
import { useVoiceDictation } from '../../hooks/useVoiceDictation';
import { mobileAudioPlayer } from '../mobile/mobileVoice';
import {
  AgentActivityGroup,
  GuideDialogueMessage,
  type ActivityGroupEntry,
} from '../../components/FunctionCallBlock';
import type {
  AgentMode,
  DesktopSettings,
  ModelTier,
  RepoChanges,
  OrchestraRole,
  OrchestraRoom,
  OrchestraRoomState,
  WorkspaceProject,
} from '../../types';
import type { AgentSessionRuntimeState } from './agentSessionsStore';

export interface LocalAgentPaneProps {
  session: AgentSessionRuntimeState;
  settings: DesktopSettings;
  resolvedTheme?: 'dark' | 'light';
  onUpdateSession: (updater: (session: AgentSessionRuntimeState) => AgentSessionRuntimeState) => void;
  onUpdateSettings: (patch: Partial<DesktopSettings>) => void;
  onPickFolder: () => Promise<void>;
  onCreateNewAgent: () => void;
  onSendTask: (task: string, files?: Array<{ file_id: string; name: string }>) => Promise<void>;
  onRemoveQueued?: (queueId: string) => void;
  onClearQueue?: () => void;
  onStop: () => Promise<void>;
  /** opens the one share window for this agent (POST /v1/shares) */
  onShareAgent?: () => void;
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
  connectedSessionsSlot?: React.ReactNode;
  speakingMsgId?: string | null;
  onSpeakMessage?: (msgId: string, text: string) => void | Promise<void>;
  voiceReplyMode?: UnifiedTtsReplyMode;
  onChangeVoiceReplyMode?: (mode: UnifiedTtsReplyMode) => void;
  onOpenLiveVoice?: () => void;
}

const MODE_ORDER: AgentMode[] = ['default', 'plan', 'autopilot'];

const TIER_OPTIONS: Array<{ value: ModelTier; label: string; hintEn: string; hintRu: string }> = [
  { value: '', label: 'Auto', hintEn: 'Adaptive', hintRu: 'Автовыбор' },
  { value: 'webbeesmart', label: 'WebbeeSmart', hintEn: 'Fast & balanced', hintRu: 'Быстрая' },
  { value: 'supersmart', label: 'SuperSmart', hintEn: 'Deep reasoning', hintRu: 'Глубокий анализ' },
  { value: 'ultrasmart', label: 'UltraSmart', hintEn: 'Max intelligence', hintRu: 'Максимум' },
];

/** Each agent keeps its own unsent text (owner 12-13: a line typed for one agent appeared in every other one). */
const agentDrafts = new Map<string, string>();

export const LocalAgentPane: React.FC<LocalAgentPaneProps> = ({
  session,
  settings,
  resolvedTheme = 'dark',
  onUpdateSession,
  onUpdateSettings,
  onPickFolder,
  onCreateNewAgent,
  onSendTask,
  onRemoveQueued,
  onClearQueue,
  onStop,
  onShareAgent,
  onOpenAgentsRoom,
  sharedCount = 0,
  sharedWith = [],
  onRespondConfirm,
  onModeChange,
  onTierChange,
  onMarathonToggle: _onMarathonToggle,
  onOpenDrawer,
  connectedSessionsSlot,
  speakingMsgId,
  onSpeakMessage,
  voiceReplyMode = 'off',
  onChangeVoiceReplyMode,
  onOpenLiveVoice,
}) => {
  const { t, locale } = useI18n();
  const isRu = locale === 'ru';

  const [prompt, setPromptState] = useState(() => agentDrafts.get(session.id) ?? '');
  const setPrompt = useCallback(
    (next: React.SetStateAction<string>) => {
      setPromptState((prev) => {
        const value = typeof next === 'function' ? (next as (p: string) => string)(prev) : next;
        if (value) agentDrafts.set(session.id, value);
        else agentDrafts.delete(session.id);
        return value;
      });
    },
    [session.id]
  );
  const [agentAttachments, setAgentAttachments] = useState<
    Array<UnifiedComposerAttachment & { textContent?: string; rawFile?: File }>
  >([]);
  const [tierPopoverOpen, setTierPopoverOpen] = useState(false);
  const [openRoleRoomId, setOpenRoleRoomId] = useState<string | null>(null);
  const tierPopoverRef = useRef<HTMLDivElement>(null);
  const [todosOpen, setTodosOpen] = useState(true);
  const [confirmingClear, setConfirmingClear] = useState(false);
  const [terminalOpen, setTerminalOpen] = useState(false);
  // what the agent changed: every repository/worktree of its folder with uncommitted files or commits since it began
  const [gitDiffPanel, setGitDiffPanel] = useState<{
    repos: RepoChanges[];
    pick: { repo: string; kind: 'file' | 'commit'; key: string; untracked?: boolean } | null;
    diff: string;
  } | null>(null);
  const [loadingDiff, setLoadingDiff] = useState(false);
  // the counter's clock: ticks each second while the agent runs, still otherwise
  const [nowTick, setNowTick] = useState(() => Date.now());
  useEffect(() => {
    if (!session.running) {
      setNowTick(Date.now());
      return;
    }
    const iv = window.setInterval(() => setNowTick(Date.now()), 1000);
    return () => window.clearInterval(iv);
  }, [session.running]);
  const [loadingFileDiff, setLoadingFileDiff] = useState(false);

  // Orchestra Room & Granular Share Access state for this specific agent session
  const orchestraSessionId = agentCloudId(session) || session.id;
  const roomStrings = orchestraStrings(settings.language);
  const [roomState, setRoomState] = useState<OrchestraRoomState>(() =>
    createInitialOrchestraRoomState(orchestraSessionId)
  );
  const [roomLoading, setRoomLoading] = useState(false);
  const [roomPopoverOpen, setRoomPopoverOpen] = useState(false);
  const [tandemTab, setTandemTab] = useState<'rooms' | 'share'>('rooms');
  const [roomCreateMode, setRoomCreateMode] = useState(false);
  const [newRoomName, setNewRoomName] = useState('');
  const [newRoomGoal, setNewRoomGoal] = useState('');
  const [selectedRoomRoles, setSelectedRoomRoles] = useState<Record<string, OrchestraRole>>({});
  const [roomBusy, setRoomBusy] = useState<string | null>(null);
  const [roomError, setRoomError] = useState<string | null>(null);
  const [hoveredItemId, setHoveredItemId] = useState<string | null>(null);
  const roomPopoverRef = useRef<HTMLDivElement>(null);

  const bottomRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const timelineScrollRef = useRef<HTMLDivElement>(null);
  useStickToBottom(timelineScrollRef, session.id);

  // Reset transient panels when switching to another isolated agent session
  useEffect(() => {
    setGitDiffPanel(null);
    setRoomPopoverOpen(false);
    setTierPopoverOpen(false);
    setOpenRoleRoomId(null);
    setConfirmingClear(false);
  }, [session.id]);

  useExclusivePopover('agent-tier', tierPopoverOpen, () => setTierPopoverOpen(false), tierPopoverRef);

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

  useExclusivePopover('agent-rooms', roomPopoverOpen, () => setRoomPopoverOpen(false), roomPopoverRef);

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
        isRu
          ? 'Введите название комнаты (латиница, цифры или дефис).'
          : 'Enter a valid room name (Latin letters, digits, or hyphens).'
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
        appendNote(isRu ? 'Сначала выберите папку для этого агента - тогда будет видно, что он изменил.' : 'Pick a folder for this agent first - then you can see what it changed.', 'note');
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
    [session.project, session.createdAt, appendNote, isRu, t, loadPickDiff]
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
  const [accessOpen, setAccessOpen] = useState(false);
  const remoteRootRef = useRef<HTMLDivElement | null>(null);
  const accessRootRef = useRef<HTMLDivElement | null>(null);
  const moreRootRef = useRef<HTMLDivElement | null>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  // the "more" menu and the two panels it opens share one place under the button
  const setMoreRoot = useCallback((el: HTMLDivElement | null) => {
    moreRootRef.current = el;
  }, []);
  useExclusivePopover('agent-more', moreOpen, () => setMoreOpen(false), moreRootRef);
  useExclusivePopover('agent-remote', remoteOpen, () => setRemoteOpen(false), remoteRootRef);
  useExclusivePopover('agent-access', accessOpen, () => setAccessOpen(false), accessRootRef);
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
  const localWork = useLocalWork(session.running);
  const sessionIds = useMemo(
    () => new Set([session.remoteSessionId, session.activeRunId, session.id].filter(Boolean) as string[]),
    [session.remoteSessionId, session.activeRunId, session.id]
  );
  const heldHere = useMemo(() => localWork.held.filter((h) => sessionIds.has(h.session_id)), [localWork.held, sessionIds]);
  const [backgroundNotes, setBackgroundNotes] = useState<string[]>([]);
  const isMacPlatform = typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform || navigator.userAgent);
  const backgroundHeld = useCallback(async () => {
    const sids = Array.from(new Set(heldHere.map((h) => h.session_id)));
    const lines: string[] = [];
    for (const sid of sids) lines.push(...(await sendToBackground(sid, isRu)));
    if (lines.length) {
      setBackgroundNotes(lines);
      window.setTimeout(() => setBackgroundNotes([]), 12_000);
    }
  }, [heldHere, isRu]);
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

  // Keyboard parity: Cmd/Ctrl+J toggle embedded PTY, Ctrl+T new agent session, Ctrl+B / Cmd+B model tier
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!paneVisible()) return;
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'j') {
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
  }, [session.modelTier, session.mode, session.running, onModeChange, onCreateNewAgent, onTierChange, onStop]);

  const handleSubmit = async (customText?: string) => {
    const text = (customText ?? prompt).trim();
    const hasPendingAttachments = !customText && agentAttachments.length > 0;
    if (!text && !hasPendingAttachments) return;
    if (
      hasPendingAttachments &&
      agentAttachments.some((a) => a.status === 'uploading' || a.status === 'queued')
    ) {
      appendNote(t('chat.attach_waiting'), 'note');
      return;
    }

    const slashCmd = parseCodeSlashCommand(text);
    if (slashCmd) {
      if (!customText) setPrompt('');
      switch (slashCmd.type) {
        case 'help':
          appendNote(formatCodeHelpMarkdown(isRu), 'assistant');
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
              isRu
                ? `Неизвестный режим "${slashCmd.invalid}". Доступно: default, plan, autopilot.`
                : `Unknown mode "${slashCmd.invalid}". Valid: default, plan, autopilot.`,
              'error'
            );
          } else if (slashCmd.value) {
            await onModeChange(slashCmd.value);
            appendNote(
              isRu ? `Режим переключён: ${slashCmd.value}` : `Mode switched to: ${slashCmd.value}`
            );
          } else {
            appendNote(
              isRu ? `Текущий режим: ${session.mode}` : `Current mode: ${session.mode}`
            );
          }
          return;
        case 'model':
          if (slashCmd.invalid) {
            appendNote(
              isRu
                ? `Неизвестный уровень модели "${slashCmd.invalid}". Доступно: auto, webbeesmart, supersmart, ultrasmart.`
                : `Unknown model tier "${slashCmd.invalid}". Valid: auto, webbeesmart, supersmart, ultrasmart.`,
              'error'
            );
          } else if (slashCmd.value !== undefined) {
            await onTierChange(slashCmd.value);
            appendNote(
              isRu
                ? `Модель переключена: ${slashCmd.value || 'Auto'}`
                : `Model tier set to: ${slashCmd.value || 'Auto'}`
            );
          } else {
            appendNote(
              isRu
                ? `Текущий уровень модели: ${session.modelTier || 'Auto'}`
                : `Current model tier: ${session.modelTier || 'Auto'}`
            );
          }
          return;
        case 'facts':
          if (slashCmd.invalid) {
            appendNote(
              isRu ? 'Использование: /facts [on|off]' : 'Usage: /facts [on|off]',
              'error'
            );
          } else if (typeof slashCmd.value === 'boolean') {
            onUpdateSettings({ show_kernel_notes: slashCmd.value });
            appendNote(
              isRu
                ? `Строка фактов ядра: ${slashCmd.value ? 'ВКЛ' : 'ВЫКЛ'}`
                : `Kernel facts line: ${slashCmd.value ? 'ON' : 'OFF'}`
            );
          } else {
            appendNote(
              isRu
                ? `Строка фактов ядра сейчас: ${settings.show_kernel_notes ? 'ВКЛ' : 'ВЫКЛ'}`
                : `Kernel facts line is currently: ${settings.show_kernel_notes ? 'ON' : 'OFF'}`
            );
          }
          return;
        case 'marathon':
          if (slashCmd.invalid) {
            appendNote(
              isRu ? 'Использование: /marathon [on|off]' : 'Usage: /marathon [on|off]',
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
              isRu ? 'Использование: /rename <название>' : 'Usage: /rename <name>',
              'error'
            );
          } else {
            onUpdateSession((prev) => ({
              ...prev,
              title: slashCmd.name,
              updatedAt: new Date().toISOString(),
            }));
            appendNote(
              isRu ? `Сессия переименована в «${slashCmd.name}»` : `Session renamed to "${slashCmd.name}"`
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
              : isRu
                ? 'Авто'
                : 'Auto';
          const lines = [
            `**Webbee Code Session Status**`,
            `- **slot:** \`${session.slotId}\``,
            `- **cwd:** \`${session.project?.path || (isRu ? 'не выбрана' : 'not selected')}\``,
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
            isRu
              ? `Неизвестная команда ${slashCmd.raw}. Введите /help для списка команд.`
              : `Unknown command ${slashCmd.raw}. Type /help for available commands.`,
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
          error: isRu ? `Превышен лимит ${MAX_FILE_MB} МБ` : `Exceeds ${MAX_FILE_MB} MB limit`,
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
    [isRu, session.remoteSessionId, t]
  );

  const handleAttachAgentFiles = useCallback(
    async (files: FileList) => {
      const incoming = Array.from(files).slice(0, 10);
      if (incoming.length === 0) return;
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
    isRu,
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

  const modeMeta: Record<AgentMode, { label: string; desc: string; icon: React.ReactNode }> = {
    default: {
      label: t('chat.mode_default'),
      desc: t('chat.mode_default_desc'),
      icon: <ShieldCheck className="h-3 w-3" />,
    },
    plan: {
      label: t('chat.mode_plan'),
      desc: t('chat.mode_plan_desc'),
      icon: <Compass className="h-3 w-3" />,
    },
    autopilot: {
      label: t('chat.mode_autopilot'),
      desc: t('chat.mode_autopilot_desc'),
      icon: <Zap className="h-3 w-3" />,
    },
  };

  return (
    <div
      ref={paneRootRef}
      className="relative flex-1 min-w-0 min-h-0 flex flex-col bg-app overflow-hidden"
      data-testid="local-agent-pane"
      data-session-slot={session.slotId}
    >
      {/* Compact Session Header Bar */}
      <div ref={headerRowRef} className="relative z-20 min-h-14 px-3 sm:px-4 py-2 border-b border-hair bg-panel flex flex-wrap items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={onOpenDrawer}
            className="lg:hidden p-1.5 rounded-lg border border-hair bg-app text-muted hover:text-body"
            aria-label={t('nav.conversation')}
          >
            <PanelLeftOpen className="h-4 w-4" />
          </button>

          <span
            className={`status-dot shrink-0 ${
              session.pendingConfirm
                ? 'status-dot-wait'
                : session.running
                  ? 'status-dot-work'
                  : 'status-dot-idle'
            }`}
          />

          {/* one line of identity (owner 12-13: the top was a mess of chips): the name, and under it the folder and
              branch; the id is copied by clicking the name */}
          <div className="min-w-0 flex flex-col">
            <div className="flex items-center gap-1.5 min-w-0">
              <span className="text-sm font-semibold text-body truncate max-w-[260px]">{session.title}</span>
              {/* the agent's id in plain sight, one click copies it - to paste into a share (owner 12-14) */}
              <IdChip id={orchestraSessionId || session.id} isRu={isRu} className="shrink-0" />
            </div>
            <button
              type="button"
              data-testid="agent-pick-folder-btn"
              onClick={() => void onPickFolder()}
              className="inline-flex items-center gap-1.5 text-xs text-muted hover:text-body transition-colors min-w-0 max-w-[320px] text-left"
              title={
                session.project?.path ||
                (isRu ? 'Выбрать рабочую папку агента' : 'Pick isolated working folder for this agent')
              }
            >
              <FolderOpen className="h-3 w-3 text-primary shrink-0" />
              <span className="truncate">{session.project ? session.project.name : t('machine.pick_local_folder')}</span>
              {session.project?.git_branch && (
                <>
                  <span aria-hidden="true">·</span>
                  <GitBranch className="h-3 w-3 text-primary shrink-0" />
                  <span className="truncate">{session.project.git_branch}</span>
                </>
              )}
              {session.kind === 'remote' && session.remoteSessionId && (
                <>
                  <span aria-hidden="true">·</span>
                  <Radio className="h-3 w-3 text-primary shrink-0" />
                  <span>{isRu ? 'в облаке' : 'in the cloud'}</span>
                </>
              )}
            </button>
          </div>
        </div>

        {/* the counter sits in the middle of the header, between who the agent is and what you can do (owner 12-14) */}
        <div className="flex-1 min-w-0 flex justify-center">
          {/* the whole session's counter, always in sight (owner 12-14: not hidden, not per turn - all the time the
              agent worked, every step, every token and credit of the marathon, summed); the split is in the tooltip */}
          {(() => {
            const tot = totalsNow(session, nowTick);
            const split = session.usage.session_split;
            // six numbers of the whole agent session, each with its word (owner 12-14): time, steps, tokens in,
            // from cache, out, credits; a part the provider did not report says so instead of a false zero
            const parts: Array<{ key: string; Icon: typeof Clock; value: string; word: string; tip: string; live?: boolean }> = [
              { key: 'time', Icon: Clock, value: workTimeWords(tot.workMs, isRu), word: isRu ? 'работы' : 'worked', tip: isRu ? 'Сколько агент работал за всю сессию (все ходы марафона)' : 'How long the agent worked over the whole session (every turn)', live: session.running },
              { key: 'steps', Icon: Footprints, value: String(tot.steps), word: isRu ? 'шагов' : 'steps', tip: isRu ? 'Шаги агента: чтения, правки, команды' : "The agent's steps: reads, edits, commands" },
              { key: 'in', Icon: ArrowDownToLine, value: split ? compactCount(split.fresh_in) : '—', word: isRu ? 'вход' : 'in', tip: isRu ? 'Новые токены на входе модели' : 'Fresh input tokens' },
              { key: 'cache', Icon: DatabaseZap, value: split ? compactCount(split.cache_read) : '—', word: isRu ? 'кэш' : 'cache', tip: isRu ? 'Токены из кэша - дешевле новых' : 'Tokens read from cache - cheaper than fresh ones' },
              { key: 'out', Icon: ArrowUpFromLine, value: split ? compactCount(split.out) : '—', word: isRu ? 'выход' : 'out', tip: isRu ? 'Токены, которые написала модель' : 'Tokens the model wrote' },
              { key: 'cr', Icon: Coins, value: tot.credits.toLocaleString(), word: isRu ? 'кредитов' : 'credits', tip: isRu ? 'Кредиты, потраченные за всю сессию' : 'Credits spent over the whole session' },
            ];
            const noSplit = isRu
              ? '\n\nВход, кэш и выход приходят от облака после оплаты хода; «—» - пока не приходили (например, свой ключ провайдера).'
              : '\n\nIn, cache and out come from the cloud after a turn is charged; "—" - none yet (for example, your own provider key).';
            return (
              <div
                data-testid="agent-session-glance"
                className="hidden md:flex items-stretch rounded-lg border border-hair bg-app divide-x divide-[var(--imp-color-hair,rgba(255,255,255,0.08))] overflow-hidden"
              >
                {parts.map(({ key, Icon, value, word, tip, live }) => (
                  <span
                    key={key}
                    title={tip + (key === 'in' || key === 'cache' || key === 'out' ? (split ? '' : noSplit) : '')}
                    className="flex flex-col items-center justify-center px-2 py-0.5 min-w-[46px] leading-tight"
                  >
                    <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-body tabular-nums">
                      <Icon className={`h-3 w-3 ${live ? 'text-[var(--imp-status-work-ink)] animate-pulse' : 'text-subtle'}`} />
                      {value}
                    </span>
                    <span className="text-[9px] uppercase tracking-wide text-subtle">{word}</span>
                  </span>
                ))}
              </div>
            );
          })()}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {connectedSessionsSlot}

          {/* in sight (owner 12-14): Remote Control - hand this agent to your other devices - and what changed;
              the rest (the room, terminal, start over) in "more" */}
          <div ref={remoteRootRef} className="relative">
            <button
              type="button"
              data-testid="agent-remote-btn"
              onClick={() => setRemoteOpen((v) => !v)}
              aria-expanded={remoteOpen}
              title={
                isRu
                  ? `Remote Control: управляй этим агентом с телефона, планшета или другого компьютера${remoteOn ? ' - сейчас включено' : ''}`
                  : `Remote Control: run this agent from your phone, tablet or another computer${remoteOn ? ' - on now' : ''}`
              }
              className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg border text-xs font-medium transition-colors ${
                remoteOpen
                  ? 'border-[var(--imp-color-primary)] bg-[var(--imp-color-primary)]/12 text-body'
                  : remoteOn
                    ? 'border-emerald-500/50 bg-emerald-500/10 text-body'
                    : 'border-hair bg-app text-muted hover:text-body hover:border-[var(--imp-color-primary)]'
              }`}
            >
              <MonitorSmartphone className={`h-3.5 w-3.5 ${remoteOn ? 'text-emerald-500' : 'text-primary'}`} />
              <span className="hidden sm:inline">Remote Control</span>
              {remoteOn && <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" aria-label={isRu ? 'включено' : 'on'} />}
            </button>
            {remoteOpen && (
              <div className="absolute right-0 top-full mt-2 z-50 w-[min(340px,calc(100vw-24px))] rounded-2xl border border-hair bg-panel shadow-2xl p-3">
                <RemoteControlPanel
                  isRu={isRu}
                  sessionId={orchestraSessionId}
                  sessionTitle={session.title || session.project?.name}
                  onDone={() => setRemoteOpen(false)}
                />
              </div>
            )}
          </div>

          <button
            ref={diffBtnRef}
            type="button"
            data-testid="agent-diff-toggle-btn"
            onClick={() => {
              if (gitDiffPanel) {
                setGitDiffPanel(null);
              } else {
                void handleLoadGitDiff();
              }
            }}
            disabled={loadingDiff}
            className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg border text-xs font-medium transition-colors ${
              gitDiffPanel
                ? 'border-[var(--imp-color-primary)] bg-[var(--imp-color-primary)]/12 text-body'
                : 'border-hair bg-app hover:border-[var(--imp-color-primary)] text-muted hover:text-body'
            }`}
            title={isRu ? 'Что изменил агент: файлы и коммиты по репозиториям и веткам (/diff)' : 'What the agent changed: files and commits by repository and branch (/diff)'}
          >
            <FileDiff className="h-3 w-3 text-primary" />
            <span className="hidden sm:inline">{loadingDiff ? '...' : isRu ? 'Изменения' : 'Changes'}</span>
          </button>

          <div ref={setMoreRoot} className="relative">
            <button
              type="button"
              data-testid="agent-more-btn"
              onClick={() => setMoreOpen((v) => !v)}
              aria-expanded={moreOpen}
              title={isRu ? 'Ещё: комната агентов, терминал, начать заново' : 'More: the Agents room, terminal, start over'}
              className={`inline-flex items-center px-2 py-1 rounded-lg border text-xs transition-colors ${
                moreOpen || accessOpen || remoteOpen ? 'border-[var(--imp-color-primary)] bg-[var(--imp-color-primary)]/12 text-body' : 'border-hair bg-app text-muted hover:text-body hover:border-[var(--imp-color-primary)]'
              }`}
            >
              <MoreHorizontal className="h-3.5 w-3.5" />
            </button>
            {moreOpen && (
              <div data-testid="agent-more-menu" className="absolute right-0 top-full mt-2 z-50 w-64 rounded-xl border border-hair bg-panel shadow-2xl p-1.5 text-xs">
                {(
                  [
                    ...(orchestraSessionId
                      ? [{ key: 'room', icon: <Network className="h-3.5 w-3.5 text-primary" />, label: isRu ? 'Показать в комнате агентов' : 'Show in the Agents room', hint: '', run: () => { requestOpenAgent(orchestraSessionId); onOpenAgentsRoom?.(); } }]
                      : []),
                    { key: 'shell', icon: <TerminalIcon className="h-3.5 w-3.5 text-primary" />, label: isRu ? 'Терминал' : 'Terminal', hint: '⌘J', run: () => setTerminalOpen((v) => !v) },
                    { key: 'clear', icon: <RotateCcw className="h-3.5 w-3.5 text-primary" />, label: isRu ? 'Начать заново' : 'Start over', hint: '', run: () => setConfirmingClear(true), disabled: session.running || session.timeline.length === 0 },
                  ] as Array<{ key: string; icon: React.ReactNode; label: string; hint: string; run: () => void; disabled?: boolean }>
                ).map((it) => (
                  <button
                    key={it.key}
                    type="button"
                    data-testid={`agent-more-${it.key}`}
                    disabled={it.disabled}
                    onClick={() => {
                      setMoreOpen(false);
                      it.run();
                    }}
                    className="w-full flex items-center gap-2 rounded-lg px-2 py-1.5 text-left text-body hover:bg-card disabled:opacity-40"
                  >
                    {it.icon}
                    <span className="flex-1">{it.label}</span>
                    {it.hint && <span className="text-2xs text-subtle">{it.hint}</span>}
                  </button>
                ))}
              </div>
            )}
          </div>

          {confirmingClear && (
            <div
              data-testid="agent-clear-confirm"
              className="inline-flex items-center gap-1 rounded-lg border border-[var(--imp-color-danger)]/40 bg-[var(--imp-color-danger)]/10 px-2 py-0.5 text-xs"
            >
              <span className="text-[var(--imp-color-danger)] font-medium hidden sm:inline">
                {isRu ? 'Очистить?' : 'Clear?'}
              </span>
              <button
                type="button"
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
                className="px-1.5 py-0.5 rounded bg-[var(--imp-color-danger)] text-white font-semibold hover:opacity-90 transition-opacity"
              >
                {isRu ? 'Да' : 'Yes'}
              </button>
              <button
                type="button"
                data-testid="agent-clear-confirm-no"
                onClick={() => setConfirmingClear(false)}
                className="px-1.5 py-0.5 rounded border border-hair bg-app text-muted hover:text-body transition-colors"
              >
                {isRu ? 'Отмена' : 'Cancel'}
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Collapsible Enhanced Git Diff Panel (unstaged / staged / untracked + color-coded unified diff) */}
      <AgentToolsBanner isRu={isRu} />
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
        const rowCls = (on: boolean) =>
          `w-full text-left px-2 py-1 rounded-md text-xs flex items-center gap-1.5 transition-colors ${
            on ? 'bg-[var(--imp-color-primary)]/14 text-body font-semibold' : 'text-muted hover:text-body hover:bg-card/60'
          }`;
        return (
          <div
            ref={diffPanelRef}
            data-testid="agent-git-diff-panel"
            // over the chat, under the header (owner 12-13: it pushed the chat down); one popover at a time
            style={{ top: (headerRowRef.current?.offsetHeight ?? 56) + 6 }}
            className="absolute left-3 right-3 z-30 rounded-2xl border border-hair bg-panel shadow-2xl max-h-[60vh] flex flex-col overflow-hidden"
          >
            <div className="px-3.5 py-1.5 border-b border-hair flex items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2 min-w-0">
                <FileDiff className="h-3.5 w-3.5 text-primary shrink-0" />
                <span className="font-semibold text-body truncate">{isRu ? 'Что изменил агент' : 'What the agent changed'}</span>
                <span className="text-2xs text-muted truncate">
                  {repos.length === 0
                    ? isRu ? 'пока ничего' : 'nothing yet'
                    : isRu
                      ? `${fileCount} файл. не закоммичено · ${commitCount} коммит. с начала работы`
                      : `${fileCount} uncommitted files · ${commitCount} commits since it began`}
                </span>
                {(addedCount > 0 || removedCount > 0) && (
                  <span className="inline-flex items-center gap-1 font-mono text-2xs">
                    <span className="text-emerald-400">+{addedCount}</span>
                    <span className="text-rose-400">-{removedCount}</span>
                  </span>
                )}
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => void handleLoadGitDiff()}
                  disabled={loadingDiff}
                  className="px-2 py-0.5 rounded border border-hair bg-app hover:bg-card text-2xs text-muted hover:text-body"
                >
                  {isRu ? 'Обновить' : 'Refresh'}
                </button>
                <button type="button" onClick={() => setGitDiffPanel(null)} className="p-1 rounded text-muted hover:text-body hover:bg-card" aria-label={isRu ? 'Закрыть' : 'Close'}>
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            {repos.length === 0 ? (
              <div className="p-4 text-xs text-muted">
                {isRu
                  ? `В папке «${session.project?.name || ''}» нет незакоммиченных файлов и новых коммитов с начала работы агента.`
                  : `No uncommitted files and no new commits in “${session.project?.name || ''}” since the agent began.`}
              </div>
            ) : (
              <div className="flex-1 min-h-0 flex overflow-hidden">
                {/* where: repository and branch, then its files and its commits (owner 12-14: where and on which branch) */}
                <div className="w-[240px] shrink-0 border-r border-hair bg-app/50 overflow-y-auto p-1.5 flex flex-col gap-0.5">
                  {repos.map((r) => (
                    <div key={r.path} className="mb-1.5">
                      <div className="px-2 pt-1 pb-0.5 flex items-center gap-1 text-2xs" title={r.path}>
                        <span className="font-semibold text-body truncate">{repoName(r)}</span>
                        {r.branch && <span className="font-mono text-subtle truncate">· {r.branch}</span>}
                      </div>
                      {r.files.length === 0 && (
                        <div className="px-2 pb-0.5 text-2xs text-subtle">{isRu ? 'Незакоммиченных изменений нет' : 'No uncommitted changes'}</div>
                      )}
                      {r.commits.length > 0 && (
                        <div className="px-2 pt-1 text-2xs text-subtle">
                          {r.before_agent ? (isRu ? 'Последние коммиты (до агента)' : 'Latest commits (before the agent)') : isRu ? 'Коммиты с начала работы агента' : 'Commits since the agent began'}
                        </div>
                      )}
                      {r.files.map((f) => {
                        const code = (f.code || '').trim();
                        const color = code === '??' || code.includes('A') ? 'text-emerald-400' : code.includes('D') ? 'text-rose-400' : 'text-amber-400';
                        const on = pick?.repo === r.path && pick.kind === 'file' && pick.key === f.path;
                        return (
                          <button
                            key={`f:${f.path}`}
                            type="button"
                            onClick={() => void handleSelectDiffFile({ repo: r.path, kind: 'file', key: f.path, untracked: f.untracked })}
                            title={`${f.untracked ? (isRu ? 'новый' : 'new') : code} ${f.path}`}
                            className={rowCls(on)}
                          >
                            <span className={`font-mono text-2xs shrink-0 w-4 ${color}`}>{code === '??' ? 'N' : code || 'M'}</span>
                            <span className="truncate font-mono text-2xs">{f.path}</span>
                          </button>
                        );
                      })}
                      {r.commits.map((c) => {
                        const on = pick?.repo === r.path && pick.kind === 'commit' && pick.key === c.hash;
                        return (
                          <button
                            key={`c:${c.hash}`}
                            type="button"
                            onClick={() => void handleSelectDiffFile({ repo: r.path, kind: 'commit', key: c.hash })}
                            title={`${c.hash} · ${new Date(c.when * 1000).toLocaleString()}`}
                            className={rowCls(on)}
                          >
                            <GitCommitHorizontal className="h-3 w-3 shrink-0 text-primary" />
                            <span className="truncate text-2xs">{c.subject || c.hash}</span>
                          </button>
                        );
                      })}
                    </div>
                  ))}
                </div>

                <div className="flex-1 min-w-0 overflow-auto bg-app/30">
                  {loadingFileDiff ? (
                    <div className="p-4 text-xs text-muted flex items-center gap-2">
                      <RefreshCw className="h-3.5 w-3.5 animate-spin text-primary" />
                      <span>{isRu ? 'Загрузка...' : 'Loading...'}</span>
                    </div>
                  ) : diff.trim() ? (
                    <div className="py-1 font-mono text-xs leading-[1.5]">
                      {diffLines.map((line, idx) => {
                        let cls = 'px-3 whitespace-pre-wrap break-all text-body/90';
                        if (line.startsWith('diff --git') || line.startsWith('new file') || line.startsWith('commit ')) {
                          cls = 'px-3 py-0.5 whitespace-pre-wrap break-all font-semibold text-body bg-panel/90 border-y border-hair/60 mt-1 first:mt-0';
                        } else if (line.startsWith('@@')) {
                          cls = 'px-3 whitespace-pre-wrap break-all text-primary bg-[var(--imp-color-primary)]/10';
                        } else if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('index ')) {
                          cls = 'px-3 whitespace-pre-wrap break-all text-subtle';
                        } else if (line.startsWith('+')) {
                          cls = 'px-3 whitespace-pre-wrap break-all bg-emerald-500/12 text-emerald-400';
                        } else if (line.startsWith('-')) {
                          cls = 'px-3 whitespace-pre-wrap break-all bg-rose-500/12 text-rose-400';
                        }
                        return (
                          <div key={idx} className={cls}>
                            {line || ' '}
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="p-3 text-xs text-muted">{isRu ? 'Выбери файл или коммит слева.' : 'Pick a file or a commit on the left.'}</div>
                  )}
                </div>
              </div>
            )}
          </div>
        );
      })()}

      {/* Live Execution Plan (Todo List — terminal parity) */}
      {session.todos.length > 0 && (() => {
        const activeTodo = session.todos.find((item) => item.status === 'in_progress');
        return (
          <div
            data-testid="agent-live-todolist"
            className="border-b border-hair bg-panel/75 shrink-0"
          >
            <div className="max-w-3xl mx-auto">
              <button
                type="button"
                onClick={() => setTodosOpen((v) => !v)}
                className="w-full px-4 py-2 flex items-center justify-between gap-2 text-xs hover:bg-card/40 transition-colors"
              >
                <span className="inline-flex items-center gap-2 font-medium text-body min-w-0">
                  <ListChecks className="h-3.5 w-3.5 text-primary shrink-0" />
                  <span className="shrink-0">{t('machine.plan_title')}</span>
                  {!todosOpen && activeTodo && (
                    <span className="text-xs font-normal text-muted truncate">
                      · {activeTodo.content}
                    </span>
                  )}
                </span>
                <span className="inline-flex items-center gap-2 font-mono text-xs text-muted shrink-0">
                  <span className="px-1.5 py-0.5 rounded bg-app border border-hair text-2xs">
                    {completedTodos}/{session.todos.length}
                  </span>
                  {todosOpen ? (
                    <ChevronDown className="h-3.5 w-3.5" />
                  ) : (
                    <ChevronRight className="h-3.5 w-3.5" />
                  )}
                </span>
              </button>
              {todosOpen && (
                <div className="px-4 pb-2.5 flex flex-col gap-1 max-h-40 overflow-y-auto">
                  {session.todos.map((item) => {
                    const isActive = item.status === 'in_progress';
                    const isDone = item.status === 'completed';
                    const isBlocked = item.status === 'blocked';
                    return (
                      <div
                        key={item.n}
                        className={`flex items-start gap-2 text-xs rounded-lg px-2 py-1 ${
                          isActive
                            ? 'bg-[var(--imp-color-primary)]/10 border border-[var(--imp-color-primary)]/25'
                            : ''
                        }`}
                      >
                        {isDone ? (
                          <CheckCircle2 className="h-3.5 w-3.5 mt-0.5 text-[var(--imp-color-success)] shrink-0" />
                        ) : isBlocked ? (
                          <XCircle className="h-3.5 w-3.5 mt-0.5 text-[var(--imp-color-danger)] shrink-0" />
                        ) : (
                          <span
                            className={`mt-1.5 status-dot shrink-0 ${
                              isActive ? 'status-dot-wait' : 'status-dot-idle'
                            }`}
                          />
                        )}
                        <span
                          className={
                            isDone
                              ? 'line-through text-muted'
                              : isActive
                                ? 'text-body font-medium'
                                : 'text-body/90'
                          }
                        >
                          <span className="font-mono text-2xs text-subtle mr-1">#{item.n}</span>
                          {item.content}
                          {planItemNote(item) && (
                            <span className="text-muted"> · {planItemNote(item)}</span>
                          )}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        );
      })()}

      {/* Agent Execution Timeline */}
      <div
        ref={timelineScrollRef}
        data-testid="local-agent-timeline"
        className="flex-1 min-h-0 overflow-y-auto px-3 sm:px-6 py-4 select-text"
      >
        {/* the agent's feed uses the whole window width, like every chat (owner 12-12) */}
        <div className="w-full flex flex-col gap-5">
          {session.timeline.length === 0 ? (
            <div className="py-10 flex flex-col items-center text-center gap-4">
              <div className="h-12 w-12 rounded-2xl bg-[var(--imp-color-primary)]/14 border border-[var(--imp-color-primary)]/30 flex items-center justify-center text-primary">
                <Sparkles className="h-6 w-6" />
              </div>
              <div className="max-w-md">
                {/* who it is and where it works, said once (owner 12-14: "opensiif.org · opensiif.org", "Isolated agent…") */}
                <h2 className="text-base font-semibold text-body">{session.project ? session.title : isRu ? 'Новый агент' : 'New agent'}</h2>
                <p className="text-xs text-muted mt-1.5 leading-relaxed" title={session.project?.path}>
                  {session.project
                    ? isRu
                      ? `Работает в папке ${session.project.name} на этом компьютере. Что ему сделать?`
                      : `Works in the folder ${session.project.name} on this computer. What should it do?`
                    : isRu
                      ? 'Выбери папку - агент будет работать в ней.'
                      : 'Choose a folder - the agent works in it.'}
                </p>
              </div>
              {!session.project && (
                <button
                  type="button"
                  onClick={() => void onPickFolder()}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-primary text-[var(--imp-color-text-on-primary)] text-xs font-semibold hover:opacity-90 transition-opacity"
                >
                  <FolderOpen className="h-4 w-4" />
                  <span>{t('machine.pick_local_folder')}</span>
                </button>
              )}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 w-full max-w-xl mt-1">
                {(['machine.quick_1', 'machine.quick_2', 'machine.quick_3', 'machine.quick_4'] as const).map(
                  (qKey) => {
                    const qText = t(qKey);
                    return (
                      <button
                        key={qKey}
                        type="button"
                        onClick={() => void handleSubmit(qText)}
                        disabled={session.running}
                        className="text-left px-3.5 py-2.5 rounded-xl border border-hair bg-panel hover:border-[var(--imp-color-primary)]/60 text-xs text-body transition-colors disabled:opacity-40"
                      >
                        {qText}
                      </button>
                    );
                  }
                )}
              </div>
            </div>
          ) : (
            (() => {
              // Group consecutive thinking / tool / guide items into Codex-style collapsible activity blocks
              type GroupedBlock =
                | { kind: 'activity'; id: string; entries: ActivityGroupEntry[]; isLast: boolean }
                | { kind: 'item'; item: (typeof session.timeline)[number] };
              const blocks: GroupedBlock[] = [];
              let currentActivity: ActivityGroupEntry[] = [];
              const flushActivity = (isLast: boolean) => {
                if (currentActivity.length === 0) return;
                blocks.push({
                  kind: 'activity',
                  id: `act_${currentActivity[0].id}`,
                  entries: currentActivity,
                  isLast,
                });
                currentActivity = [];
              };

              for (const item of session.timeline) {
                if (item.kind === 'thinking') {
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
                } else {
                  flushActivity(false);
                  blocks.push({ kind: 'item', item });
                }
              }
              flushActivity(true);

              // the agent's steps and guide sit in the answer's column, like in every chat (owner 12-13: agents and
              // chats looked like two different things): avatar slot on the left, the answer's width, compact steps
              const inAnswerColumn = (key: string, node: React.ReactNode) => (
                <div key={key} className="flex justify-start">
                  <div className="w-8 shrink-0 hidden sm:block mr-1" aria-hidden="true" />
                  <div className={`flex flex-col ${ANSWER_COLUMN}`}>{node}</div>
                </div>
              );
              return blocks.map((block, blockIdx) => {
                if (block.kind === 'activity') {
                  const live = session.running && block.isLast;
                  return inAnswerColumn(
                    block.id,
                    <AgentActivityGroup
                      entries={block.entries}
                      running={live}
                      isRu={isRu}
                      defaultOpen={live}
                      variant="terminal"
                      compact
                    />
                  );
                }

                const item = block.item;
                if (item.kind === 'guide') {
                  return inAnswerColumn(
                    item.id,
                    <GuideDialogueMessage
                      text={item.text || ''}
                      isRu={isRu}
                      compact
                      live={session.running && blockIdx === blocks.length - 1}
                    />
                  );
                }
                if (item.stopReason) {
                  return (
                    <AgentStopNotice
                      key={item.id}
                      reason={item.stopReason}
                      words={item.text || ''}
                      isRu={isRu}
                      canContinue={!session.running}
                      onTopUp={() => window.dispatchEvent(new Event('webbee-open-billing'))}
                      onContinue={() =>
                        void handleSubmit(isRu ? 'Продолжай с того места, где остановилась.' : 'Go on from where you stopped.')
                      }
                    />
                  );
                }
                if (item.kind === 'agent_out') {
                  return <AgentMessageCard key={item.id} direction="out" to={item.to} content={item.text || ''} isRu={isRu} />;
                }
                if (item.kind === 'user' && isAgentMessage(item.text)) {
                  return <AgentMessageCard key={item.id} content={item.text || ''} isRu={isRu} />;
                }
                if (item.kind === 'user') {
                  // the same bubble as every chat (components/ChatBubble)
                  return (
                    <ChatBubble
                      key={item.id}
                      role="user"
                      content={item.text || ''}
                      isRu={isRu}
                      speaking={speakingMsgId === item.id}
                      onSpeak={onSpeakMessage ? () => void onSpeakMessage(item.id, item.text || '') : undefined}
                      speakLabel={t('chat.voice_speak')}
                      onHoverChange={(h) => setHoveredItemId((cur) => (h ? item.id : cur === item.id ? null : cur))}
                      footer={
                        <div className="flex flex-col items-end">
                          {item.midTurn && (
                            <span className="text-2xs text-subtle pr-1">
                              {isRu ? 'передано во время работы - агент учтёт на следующем шаге' : 'handed over during the work - taken at the next step'}
                            </span>
                          )}
                          <AgentMsgFooter timestamp={item.timestamp} serverId={item.serverId} isRu={isRu} alignEnd hovered={hoveredItemId === item.id} />
                        </div>
                      }
                    />
                  );
                }
                if (item.kind === 'error') {
                  return <ChatErrorLine key={item.id} text={item.text || t('machine.error')} isRu={isRu} />;
                }
                if (item.kind === 'note') {
                  // a quiet line; its technical details (if any) on hover
                  return (
                    <div key={item.id} title={item.details || undefined} className="px-10 text-2xs text-subtle whitespace-pre-wrap break-words select-text">
                      {item.text}
                    </div>
                  );
                }
                return (
                  <ChatBubble
                    key={item.id}
                    role="assistant"
                    content={item.text ?? ''}
                    isRu={isRu}
                    speaking={speakingMsgId === item.id}
                    onSpeak={onSpeakMessage ? () => void onSpeakMessage(item.id, item.text || '') : undefined}
                    speakLabel={t('chat.voice_speak')}
                    onHoverChange={(h) => setHoveredItemId((cur) => (h ? item.id : cur === item.id ? null : cur))}
                    footer={
                      <AgentMsgFooter
                        timestamp={item.timestamp}
                        serverId={item.serverId}
                        isRu={isRu}
                        hovered={hoveredItemId === item.id}
                        checked={item.checked}
                        details={item.details}
                        usageLine={item.usageLine}
                      />
                    }
                  />
                );
              });
            })()
          )}

          {session.pendingConfirm && (
            <div className="rounded-2xl border-2 border-[var(--imp-color-warning)]/60 bg-panel p-4 flex flex-col gap-3 shadow-lg">
              <div className="flex items-center gap-2">
                <ShieldAlert className="h-4 w-4 text-[var(--imp-color-warning)] shrink-0" />
                <div className="text-xs font-semibold text-body">
                  {t('chat.confirm_title')} · <code className="font-mono">{session.pendingConfirm.tool}</code>
                </div>
              </div>
              <p className="text-xs text-muted leading-relaxed">
                {session.pendingConfirm.summary || t('machine.confirm_desc')}
              </p>
              {session.pendingConfirm.args && (
                <pre className="p-2.5 rounded-lg bg-app border border-hair text-xs font-mono text-body overflow-x-auto max-h-36">
                  {JSON.stringify(session.pendingConfirm.args, null, 2)}
                </pre>
              )}
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void onRespondConfirm('yes')}
                  className="flex-1 px-3 py-2 rounded-lg bg-primary text-[var(--imp-color-text-on-primary)] text-xs font-semibold hover:opacity-90"
                >
                  {t('chat.confirm_allow')}
                </button>
                <button
                  type="button"
                  onClick={() => void onRespondConfirm('no')}
                  className="flex-1 px-3 py-2 rounded-lg bg-app border border-hair text-xs font-semibold text-body hover:border-[var(--imp-color-danger)]"
                >
                  {t('chat.confirm_deny')}
                </button>
              </div>
            </div>
          )}

          <div ref={bottomRef} />
        </div>
      </div>

      {/* A command the agent waits for can go to the background (Ctrl+Shift+B / ⌘⇧B, shown when possible) */}
      {(heldHere.length > 0 || backgroundNotes.length > 0) && (
        <div className="px-3 sm:px-4 pb-1.5 flex flex-col gap-1" data-testid="agent-held-bar">
          {heldHere.map((h) => (
            <div
              key={h.req_id}
              className="flex items-center gap-2 rounded-lg border border-amber-500/30 bg-amber-500/8 px-3 py-1.5 text-xs min-w-0"
            >
              <span className="h-2 w-2 rounded-full bg-amber-500 animate-pulse shrink-0" />
              <span className="text-muted shrink-0">{isRu ? 'Выполняется' : 'Running'}</span>
              <code className="font-mono text-body truncate" title={h.command}>
                {h.title}
              </code>
              <span className="text-muted shrink-0">· {sinceText(h.started, isRu)}</span>
              <button
                type="button"
                onClick={() => void backgroundHeld()}
                title={isRu ? 'Команда продолжит работать в фоне, агент пойдёт дальше. Её видно в «Задачах».' : 'The command runs on in the background and the agent goes on. It shows in Tasks.'}
                className="ml-auto shrink-0 inline-flex items-center gap-1.5 rounded-md border border-hair bg-app px-2 py-0.5 text-body hover:border-[var(--imp-color-primary)]"
              >
                {isRu ? 'В фон' : 'To background'}
                <KeyCaps shortcut={isMacPlatform ? '⌘⇧B' : 'Ctrl+Shift+B'} />
              </button>
            </div>
          ))}
          {backgroundNotes.map((n) => (
            <div key={n} className="text-xs text-muted px-1">
              {n}
            </div>
          ))}
        </div>
      )}

      {/* Unified Prompt Composer shared across Chats & Agents (Webbee Code options in bottomBar) */}
      <UnifiedPromptComposer
        mode="agent"
        features={{
          voice: true,
          liveVoice: Boolean(onOpenLiveVoice),
          attachments: true,
          queueWhileRunning: true,
          settingsPopover: true,
        }}
        value={prompt}
        onChange={setPrompt}
        onSubmit={() => void handleSubmit()}
        textareaRef={textareaRef}
        running={session.running}
        onStop={() => void onStop()}
        isRu={isRu}
        testIdPrefix="agent-composer"
        fieldTestId="agent-composer-field"
        queueTestId="agent-message-queue"
        sendLabel={t('chat.send')}
        stopLabel={`${t('chat.stop')} (${isMacPlatform ? '⌘D' : 'Ctrl+D'})`}
        attachments={agentAttachments}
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
            <button
              type="button"
              onClick={() => void onPickFolder()}
              className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-left text-xs text-body hover:bg-card transition-colors min-h-[36px]"
            >
              <span className="inline-flex items-center gap-2 min-w-0">
                <FolderOpen className="h-3.5 w-3.5 text-primary shrink-0" />
                <span className="truncate">
                  {session.project
                    ? `${isRu ? 'Папка' : 'Folder'}: ${session.project.name}`
                    : isRu
                      ? 'Выбрать рабочую папку'
                      : 'Pick working folder'}
                </span>
              </span>
            </button>
            <button
              type="button"
              onClick={() => setTerminalOpen((v) => !v)}
              className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-left text-xs text-body hover:bg-card transition-colors min-h-[36px]"
            >
              <span className="inline-flex items-center gap-2 min-w-0">
                <TerminalIcon className="h-3.5 w-3.5 text-primary shrink-0" />
                <span className="truncate">
                  {terminalOpen
                    ? isRu
                      ? 'Скрыть встроенный терминал'
                      : 'Hide embedded terminal'
                    : isRu
                      ? 'Открыть встроенный терминал'
                      : 'Open embedded terminal'}
                </span>
              </span>
              <kbd className="kbd-chip">⌘J</kbd>
            </button>
          </div>
        }
        placeholder={
          session.running
            ? isRu
              ? 'Напишите следующее сообщение — стрелка или Enter добавит в очередь...'
              : 'Type a follow-up — arrow or Enter queues it right away...'
            : session.kind === 'remote'
              ? isRu
                ? `Сообщение в сессию ${session.title}... (или /help)`
                : `Send message to session ${session.title}... (or /help)`
              : session.project
                ? `${t('machine.prompt_placeholder')} ${session.project.name}${t('machine.prompt_suffix')} · /help`
                : isRu
                  ? 'Выберите папку проекта и опишите задачу, или /help...'
                  : 'Pick a project folder and enter a task, or /help...'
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
            <div className="absolute bottom-full left-0 right-0 mb-1.5 rounded-xl border border-hair bg-panel shadow-xl p-1.5 z-30 max-h-56 overflow-y-auto">
              <div className="px-2 py-1 text-2xs font-semibold uppercase tracking-wider text-muted flex items-center gap-1.5">
                <SlidersHorizontal className="h-3 w-3 text-primary" />
                <span>{isRu ? 'Команды Webbee Code' : 'Webbee Code Commands'}</span>
              </div>
              {slashSuggestions.map((s) => (
                <button
                  key={s.cmd}
                  type="button"
                  onClick={() => {
                    const needsArg = s.usage.includes(' ');
                    setPrompt(needsArg ? `${s.cmd} ` : s.cmd);
                  }}
                  className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-card flex items-center justify-between gap-3 text-xs transition-colors"
                >
                  <code className="font-mono text-primary font-semibold">{s.usage}</code>
                  <span className="text-xs text-muted truncate">
                    {isRu ? s.descRu : s.descEn}
                  </span>
                </button>
              ))}
            </div>
          ) : null
        }
        bottomBarLeft={
          <>
            <div className="inline-flex rounded-lg bg-app border border-hair p-0.5">
              {MODE_ORDER.map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => void onModeChange(m)}
                  title={`${modeMeta[m].desc} (Shift+Tab)`}
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs transition-colors ${
                    session.mode === m ? '' : 'text-muted hover:text-body font-medium'
                  }`}
                  style={
                    session.mode === m
                      ? {
                          // terminal parity: the active mode in its own colour (default cyan, plan violet, autopilot amber bold)
                          color: AGENT_MODE_LOOK[m].color,
                          background: `${AGENT_MODE_LOOK[m].color}24`,
                          boxShadow: `inset 0 0 0 1px ${AGENT_MODE_LOOK[m].color}66`,
                          fontWeight: AGENT_MODE_LOOK[m].bold ? 700 : 600,
                        }
                      : undefined
                  }
                >
                  {modeMeta[m].icon}
                  <span>{modeMeta[m].label}</span>
                </button>
              ))}
            </div>

            {/* Custom Model Tier Popover (zero native <select>, strictly --imp-* tokens) */}
            <div ref={tierPopoverRef} className="relative">
              {(() => {
                const activeTier =
                  TIER_OPTIONS.find((opt) => opt.value === session.modelTier) ?? TIER_OPTIONS[0];
                return (
                  <>
                    <button
                      type="button"
                      data-testid="agent-tier-trigger"
                      aria-label={t('machine.model_tier')}
                      aria-keyshortcuts="Control+B Meta+B"
                      aria-expanded={tierPopoverOpen}
                      aria-haspopup="listbox"
                      title={`${t('machine.model_tier')} (${isMacPlatform ? '⌘B' : 'Ctrl+B'})`}
                      onClick={() => setTierPopoverOpen((v) => !v)}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-hair bg-app hover:border-[var(--imp-color-primary)]/50 text-xs font-medium text-body transition-colors"
                    >
                      <Sparkles className="h-3 w-3 shrink-0" style={{ color: agentModelTierLook(activeTier.value).color }} />
                      <TierLabel tier={activeTier.value} label={activeTier.label} />
                      <ChevronDown className="h-3 w-3 opacity-70 shrink-0" />
                    </button>

                    {tierPopoverOpen && (
                      <div
                        role="listbox"
                        data-testid="agent-tier-popover"
                        aria-label={t('machine.model_tier')}
                        className="absolute left-0 bottom-full mb-2 w-56 max-w-[calc(100vw-24px)] rounded-xl border border-hair bg-panel shadow-2xl p-1.5 z-50 flex flex-col gap-0.5"
                      >
                        {TIER_OPTIONS.map((opt) => {
                          const selected = session.modelTier === opt.value;
                          return (
                            <button
                              key={opt.value || 'auto'}
                              type="button"
                              role="option"
                              aria-selected={selected}
                              onClick={() => {
                                setTierPopoverOpen(false);
                                void onTierChange(opt.value);
                              }}
                              className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-left text-xs transition-colors min-h-[36px] ${
                                selected
                                  ? 'bg-[var(--imp-color-primary)]/14 text-body font-semibold'
                                  : 'text-body hover:bg-card'
                              }`}
                            >
                              <span className="min-w-0">
                                <TierLabel tier={opt.value} label={opt.label} className="block truncate" />
                                <span className="block text-2xs text-muted truncate">
                                  {isRu ? opt.hintRu : opt.hintEn}
                                </span>
                              </span>
                              {selected && <Check className="h-3.5 w-3.5 text-primary shrink-0" />}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </>
                );
              })()}
            </div>

            {/* Tandem Room & Granular Share Access Control (replaces redundant Marathon & Facts buttons) */}
            <div ref={roomPopoverRef} className="relative flex flex-wrap items-center gap-1.5 min-w-0">
              {/* one control for the agent's team (owner 12-13: "share access" and "not in tandem" opened the same window):
                  who may work with this agent, and the rooms it works in; the header's Access is the other way round */}
              <button
                type="button"
                data-testid="agent-tandem-control-btn"
                onClick={() => {
                  const nextOpen = !roomPopoverOpen;
                  setRoomPopoverOpen(nextOpen);
                  if (nextOpen) void reloadOrchestraRooms();
                }}
                title={
                  isRu
                    ? `Команда агента: кто может с ним работать${sharedCount ? ` (${sharedCount})` : ''} и в каких комнатах он работает. ${roomChip.text}`
                    : `The agent's team: who may work with it${sharedCount ? ` (${sharedCount})` : ''} and the rooms it works in. ${roomChip.text}`
                }
                className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-lg border text-xs font-medium transition-colors max-w-[220px] ${
                  roomChip.kind === 'active'
                    ? 'border-[var(--imp-color-primary)]/45 bg-[var(--imp-color-primary)]/12 text-body'
                    : roomChip.kind === 'unavailable'
                      ? 'border-[var(--imp-color-warning)]/40 bg-[var(--imp-color-warning)]/10 text-[var(--imp-color-warning)]'
                      : 'border-hair bg-app text-muted hover:text-body hover:border-[var(--imp-color-primary)]/40'
                }`}
              >
                {roomChip.kind === 'unavailable' ? (
                  <AlertTriangle className="h-3 w-3 shrink-0" />
                ) : (
                  <Users className="h-3 w-3 text-primary shrink-0" />
                )}
                <span className="shrink-0">{isRu ? 'Команда' : 'Team'}</span>
                <span className="truncate text-muted">· {roomChip.text}</span>
                {sharedCount > 0 && (
                  <span className="inline-flex items-center gap-0.5 px-1 rounded bg-[var(--imp-color-primary)]/15 text-2xs font-mono text-primary shrink-0">
                    <Share2 className="h-2.5 w-2.5" />
                    {sharedCount}
                  </span>
                )}
                <ChevronDown className="h-3 w-3 opacity-70 shrink-0" />
              </button>

              {roomPopoverOpen && (
                <div
                  data-testid="agent-tandem-popover"
                  className="absolute left-0 bottom-full mb-2 w-[340px] max-w-[calc(100vw-24px)] rounded-xl border border-hair bg-panel shadow-2xl p-3 z-50 flex flex-col gap-2.5 text-xs"
                >
                  {/* Popover Header + Mode Switcher: Tandem Rooms / Share Access */}
                  <div className="flex items-center justify-between gap-2">
                    <div className="inline-flex rounded-lg bg-app border border-hair p-0.5 text-xs">
                      <button
                        type="button"
                        data-testid="tandem-tab-rooms"
                        onClick={() => setTandemTab('rooms')}
                        className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md font-medium transition-colors ${
                          tandemTab === 'rooms'
                            ? 'bg-primary text-[var(--imp-color-text-on-primary)]'
                            : 'text-muted hover:text-body'
                        }`}
                      >
                        <Users className="h-3 w-3" />
                        <span>{isRu ? 'Комнаты' : 'Rooms'}</span>
                      </button>
                      <button
                        type="button"
                        data-testid="tandem-tab-share"
                        onClick={() => setTandemTab('share')}
                        className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md font-medium transition-colors ${
                          tandemTab === 'share'
                            ? 'bg-primary text-[var(--imp-color-text-on-primary)]'
                            : 'text-muted hover:text-body'
                        }`}
                      >
                        <Share2 className="h-3 w-3" />
                        <span>{isRu ? 'Кто может работать с агентом' : 'Who may work with it'}</span>
                      </button>
                    </div>

                    <div className="flex items-center gap-1">
                      {tandemTab === 'rooms' && (
                        <button
                          type="button"
                          onClick={() => void reloadOrchestraRooms()}
                          disabled={roomLoading}
                          className="p-1 rounded-lg hover:bg-card text-muted hover:text-body disabled:opacity-50"
                          title={roomStrings.refreshBtn}
                          aria-label={roomStrings.refreshBtn}
                        >
                          <RefreshCw className={`h-3 w-3 ${roomLoading ? 'animate-spin' : ''}`} />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setRoomPopoverOpen(false)}
                        className="p-1 rounded-lg hover:bg-card text-muted hover:text-body"
                        aria-label={isRu ? 'Закрыть' : 'Close'}
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </div>
                  </div>

                  {tandemTab === 'rooms' ? (
                    <>
                      <div className="text-2xs text-muted flex items-center justify-between gap-2">
                        <span className="truncate">{isRu ? 'Агент работает вместе с другими в комнате' : 'The agent works with others in a room'}</span>
                        <button
                          type="button"
                          onClick={() => {
                            setRoomCreateMode((v) => !v);
                            setRoomError(null);
                          }}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-hair bg-app hover:border-[var(--imp-color-primary)] text-2xs font-medium text-body shrink-0"
                        >
                          <Plus className="h-2.5 w-2.5 text-primary" />
                          <span>{roomStrings.newRoomBtn}</span>
                        </button>
                      </div>

                      {roomError && (
                        <div className="rounded-lg border border-[var(--imp-color-danger)]/40 bg-[var(--imp-color-danger)]/10 px-2.5 py-1.5 text-xs text-[var(--imp-color-danger)]">
                          {roomError}
                        </div>
                      )}

                      {roomCreateMode && (
                        <form
                          onSubmit={(e) => void handleCreateOrchestraRoom(e)}
                          className="rounded-lg border border-hair bg-app p-2.5 flex flex-col gap-2"
                        >
                          <input
                            type="text"
                            value={newRoomName}
                            onChange={(e) => setNewRoomName(e.target.value)}
                            placeholder={roomStrings.nameLabel}
                            className="w-full rounded-md border border-hair bg-panel px-2 py-1.5 text-xs text-body focus:outline-none focus:border-[var(--imp-color-primary)]"
                            autoFocus
                          />
                          <input
                            type="text"
                            value={newRoomGoal}
                            onChange={(e) => setNewRoomGoal(e.target.value)}
                            placeholder={roomStrings.goalLabel}
                            className="w-full rounded-md border border-hair bg-panel px-2 py-1.5 text-xs text-body focus:outline-none focus:border-[var(--imp-color-primary)]"
                          />
                          <div className="flex items-center justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() => setRoomCreateMode(false)}
                              className="px-2 py-1 rounded-md text-xs text-muted hover:text-body"
                            >
                              {isRu ? 'Отмена' : 'Cancel'}
                            </button>
                            <button
                              type="submit"
                              disabled={roomBusy === 'open'}
                              className="px-2.5 py-1 rounded-md bg-primary text-[var(--imp-color-text-on-primary)] text-xs font-semibold hover:opacity-90 disabled:opacity-50"
                            >
                              {roomStrings.createBtn}
                            </button>
                          </div>
                        </form>
                      )}

                      <div className="flex flex-col gap-1.5 max-h-56 overflow-y-auto">
                        {roomLoading && roomState.rooms.length === 0 ? (
                          <div className="py-4 text-center text-xs text-muted">
                            {isRu ? 'Загрузка комнат…' : 'Loading rooms…'}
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
                                className={`rounded-lg border p-2 flex flex-col gap-1.5 ${
                                  membership
                                    ? 'border-[var(--imp-color-primary)]/45 bg-[var(--imp-color-primary)]/8'
                                    : 'border-hair bg-app/70'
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
                                  <div className="relative flex-1 min-w-0">
                                    <button
                                      type="button"
                                      disabled={isRoomBusy}
                                      onClick={() =>
                                        setOpenRoleRoomId((prev) =>
                                          prev === room.id ? null : room.id
                                        )
                                      }
                                      aria-label={isRu ? 'Роль в комнате' : 'Room role'}
                                      aria-expanded={openRoleRoomId === room.id}
                                      className="w-full inline-flex items-center justify-between gap-1.5 rounded-md border border-hair bg-panel px-2 py-1 text-xs text-body hover:border-[var(--imp-color-primary)]/50 focus:outline-none focus:border-[var(--imp-color-primary)] disabled:opacity-50"
                                    >
                                      <span className="truncate">
                                        {orchestraRoleLabel(currentRole, settings.language)}
                                      </span>
                                      <ChevronDown className="h-3 w-3 opacity-70 shrink-0" />
                                    </button>
                                    {openRoleRoomId === room.id && (
                                      <div
                                        role="listbox"
                                        className="absolute left-0 bottom-full mb-1 w-full min-w-[160px] rounded-lg border border-hair bg-panel shadow-xl p-1 z-50 flex flex-col gap-0.5"
                                      >
                                        {ORCHESTRA_ROLES.map((r) => {
                                          const activeRole = r === currentRole;
                                          return (
                                            <button
                                              key={r}
                                              type="button"
                                              role="option"
                                              aria-selected={activeRole}
                                              onClick={() => {
                                                setOpenRoleRoomId(null);
                                                setSelectedRoomRoles((prev) => ({
                                                  ...prev,
                                                  [room.id]: r,
                                                }));
                                                if (membership) {
                                                  void handleJoinOrchestraRoom(room, r);
                                                }
                                              }}
                                              className={`w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-md text-left text-xs transition-colors ${
                                                activeRole
                                                  ? 'bg-[var(--imp-color-primary)]/14 text-body font-semibold'
                                                  : 'text-body hover:bg-card'
                                              }`}
                                            >
                                              <span className="truncate">
                                                {orchestraRoleLabel(r, settings.language)}
                                              </span>
                                              {activeRole && (
                                                <Check className="h-3 w-3 text-primary shrink-0" />
                                              )}
                                            </button>
                                          );
                                        })}
                                      </div>
                                    )}
                                  </div>
                                  {membership ? (
                                    <button
                                      type="button"
                                      disabled={isRoomBusy}
                                      onClick={() => void handleLeaveOrchestraRoom(room.id)}
                                      className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-[var(--imp-color-danger)]/40 text-[var(--imp-color-danger)] hover:bg-[var(--imp-color-danger)]/10 text-xs font-medium shrink-0 disabled:opacity-50"
                                    >
                                      <LogOut className="h-3 w-3" />
                                      <span>{roomStrings.leaveBtn}</span>
                                    </button>
                                  ) : (
                                    <button
                                      type="button"
                                      disabled={isRoomBusy}
                                      onClick={() => void handleJoinOrchestraRoom(room)}
                                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-primary text-[var(--imp-color-text-on-primary)] text-xs font-semibold hover:opacity-90 shrink-0 disabled:opacity-50"
                                    >
                                      <Check className="h-3 w-3" />
                                      <span>{roomStrings.joinBtn}</span>
                                    </button>
                                  )}
                                </div>
                              </div>
                            );
                          })
                        )}
                      </div>
                    </>
                  ) : (
                    // who may work with the agent: the real share, the same window as everywhere (owner 12-14: the old
                    // form only changed this screen and sent nothing - a button that does what it says, or none)
                    <div className="flex flex-col gap-2.5 max-h-[55vh] overflow-y-auto">
                      {/* who already works with it (owner 12-14: see who it is shared with, right here) */}
                      <div className="flex flex-col gap-1">
                        <div className="text-2xs font-semibold uppercase tracking-wider text-muted">
                          {isRu ? `Уже работают с агентом (${sharedWith.length})` : `Already work with it (${sharedWith.length})`}
                        </div>
                        {sharedWith.length === 0 ? (
                          <div className="rounded-lg border border-dashed border-hair px-2.5 py-2 text-muted">
                            {isRu ? 'Пока только ты.' : 'Only you so far.'}
                          </div>
                        ) : (
                          sharedWith.map((r) => {
                            const rightWord: Record<string, [string, string]> = {
                              view: ['смотрит', 'views'],
                              work: ['работает', 'works'],
                              decide: ['решает', 'decides'],
                              manage: ['управляет', 'manages'],
                            };
                            const rw = r.right ? rightWord[String(r.right)] : undefined;
                            return (
                              <div key={`${r.kind}:${r.id}`} className="flex items-center gap-2 rounded-lg px-2 py-1 bg-app/60" title={r.id}>
                                {r.kind === 'agent' ? <Bot className="h-3.5 w-3.5 text-primary shrink-0" /> : <Users className="h-3.5 w-3.5 text-primary shrink-0" />}
                                <span className="flex-1 min-w-0 truncate text-body">{r.label}</span>
                                {rw && <span className="text-2xs text-subtle shrink-0">{isRu ? rw[0] : rw[1]}</span>}
                              </div>
                            );
                          })
                        )}
                      </div>
                      {onShareAgent && (
                        <button
                          type="button"
                          data-testid="agent-share-open"
                          onClick={() => {
                            setRoomPopoverOpen(false);
                            onShareAgent();
                          }}
                          className="w-full inline-flex items-center justify-center gap-1.5 py-1.5 rounded-lg bg-primary text-[var(--imp-color-text-on-primary)] text-xs font-semibold hover:opacity-90"
                        >
                          <Share2 className="h-3 w-3" />
                          <span>{isRu ? 'Дать доступ ещё кому-то' : 'Give access to someone else'}</span>
                        </button>
                      )}
                      {/* and what the agent itself may touch - moved here from the "more" menu */}
                      <div className="pt-2 border-t border-hair">
                        <AgentAccessPanel agentId={orchestraSessionId} agentIds={agentIdList} isRu={isRu} />
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          </>
        }
      />

      {/* Embedded Local PTY Terminal Drawer (⌘J / /terminal) — single unified toolbar */}
      {terminalOpen && (
        <div className="h-56 sm:h-64 border-t border-hair bg-panel flex flex-col shrink-0">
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
  );
};
