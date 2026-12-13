import { AgentAccessPanel, rightWord, useAgentShares } from '../../components/AgentAccessPanel';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { sendToBackground, sinceText, useLocalWork } from '../../lib/localJobs';
import { KeyCaps } from '../../components/KeyCaps';
import { RemoteControlPanel, remoteSummary } from '../../components/RemoteControlPanel';
import { useRemoteStatus } from '../../lib/remoteControl';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Compass,
  Copy,
  Eye,
  FileDiff,
  FolderOpen,
  GitBranch,
  ListChecks,
  Lock,
  LogOut,
  MessageSquare,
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
  Square,
  Terminal as TerminalIcon,
  Users,
  Volume2,
  X,
  XCircle,
  Zap,
} from 'lucide-react';
import { AgentMessageCard } from '../../components/AgentMessageCard';
import { TierLabel } from '../../components/TierLabel';
import { IdChip } from '../../components/IdChip';
import { WebbeeAvatar } from '../../components/WebbeeAvatar';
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
import { compactCount, usageChip, usageReport } from '../../lib/usageSplit';
import { UiMarkdown, isPreviewRuntime, useI18n } from '../../lib/ui-helpers';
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
  GitStatusInfo,
  ModelTier,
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
  onSendTask: (task: string) => Promise<void>;
  onRemoveQueued?: (queueId: string) => void;
  onClearQueue?: () => void;
  onStop: () => Promise<void>;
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
  const [copiedItemId, setCopiedItemId] = useState<string | null>(null);

  const [prompt, setPrompt] = useState('');
  const [agentAttachments, setAgentAttachments] = useState<
    Array<UnifiedComposerAttachment & { textContent?: string; rawFile?: File }>
  >([]);
  const [tierPopoverOpen, setTierPopoverOpen] = useState(false);
  const [openRoleRoomId, setOpenRoleRoomId] = useState<string | null>(null);
  const tierPopoverRef = useRef<HTMLDivElement>(null);
  const [todosOpen, setTodosOpen] = useState(true);
  const [confirmingClear, setConfirmingClear] = useState(false);
  const [terminalOpen, setTerminalOpen] = useState(false);
  const [gitDiffPanel, setGitDiffPanel] = useState<{
    status: GitStatusInfo | null;
    diff: string;
    stagedDiff: string;
    tab: 'unstaged' | 'staged';
    selectedFile: string | null;
    fileDiff: string | null;
  } | null>(null);
  const [loadingDiff, setLoadingDiff] = useState(false);
  const [loadingFileDiff, setLoadingFileDiff] = useState(false);

  // Orchestra Room & Granular Share Access state for this specific agent session
  const orchestraSessionId = session.remoteSessionId || session.activeRunId || session.id;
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
  const [shareRecipient, setShareRecipient] = useState('');
  const [shareRights, setShareRights] = useState<{
    view: boolean;
    steer: boolean;
    approve: boolean;
    manage: boolean;
  }>({ view: true, steer: true, approve: false, manage: false });
  const [shareGrants, setShareGrants] = useState<
    Array<{ id: string; recipient: string; rights: string[]; createdAt: string }>
  >([]);
  const [shareCopied, setShareCopied] = useState(false);
  const [hoveredItemId, setHoveredItemId] = useState<string | null>(null);
  const roomPopoverRef = useRef<HTMLDivElement>(null);

  const bottomRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [session.timeline.length, session.pendingConfirm?.req_id]);

  // Reset transient panels when switching to another isolated agent session
  useEffect(() => {
    setGitDiffPanel(null);
    setRoomPopoverOpen(false);
    setTierPopoverOpen(false);
    setOpenRoleRoomId(null);
    setConfirmingClear(false);
  }, [session.id]);

  useEffect(() => {
    if (!tierPopoverOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (tierPopoverRef.current && !tierPopoverRef.current.contains(e.target as Node)) {
        setTierPopoverOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setTierPopoverOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [tierPopoverOpen]);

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

  useEffect(() => {
    if (!roomPopoverOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (roomPopoverRef.current && !roomPopoverRef.current.contains(e.target as Node)) {
        setRoomPopoverOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setRoomPopoverOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [roomPopoverOpen]);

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

  const handleLoadGitDiff = useCallback(
    async (projectOverride?: WorkspaceProject | null) => {
      const proj = projectOverride ?? session.project;
      if (!proj?.path) {
        appendNote(
          isRu
            ? 'Сначала выберите локальную папку для этой сессии, чтобы посмотреть Git Diff.'
            : 'Pick a local folder for this session first to inspect Git Diff.',
          'note'
        );
        return;
      }
      setLoadingDiff(true);
      try {
        const [status, unstagedDiff, stagedDiff] = await Promise.all([
          invokeCommand<GitStatusInfo>('git_status', { root: proj.path }).catch(() => null),
          invokeCommand<string>('git_diff', { root: proj.path, staged: false }).catch(() => ''),
          invokeCommand<string>('git_diff', { root: proj.path, staged: true }).catch(() => ''),
        ]);
        const cleanUnstaged = typeof unstagedDiff === 'string' ? unstagedDiff : '';
        const cleanStaged = typeof stagedDiff === 'string' ? stagedDiff : '';
        const defaultTab: 'unstaged' | 'staged' =
          !cleanUnstaged.trim() && cleanStaged.trim() ? 'staged' : 'unstaged';
        setGitDiffPanel({
          status,
          diff: cleanUnstaged,
          stagedDiff: cleanStaged,
          tab: defaultTab,
          selectedFile: null,
          fileDiff: null,
        });
      } catch (err) {
        appendNote(
          `${t('machine.err_git_diff')} ${err instanceof Error ? err.message : String(err)}`,
          'error'
        );
      } finally {
        setLoadingDiff(false);
      }
    },
    [session.project, appendNote, isRu, t]
  );

  const handleSelectDiffFile = useCallback(
    async (filePath: string | null, tabOverride?: 'unstaged' | 'staged') => {
      const proj = session.project;
      if (!filePath || !proj?.path) {
        setGitDiffPanel((prev) =>
          prev ? { ...prev, selectedFile: null, fileDiff: null } : prev
        );
        return;
      }
      setLoadingFileDiff(true);
      const useStaged = (tabOverride ?? gitDiffPanel?.tab ?? 'unstaged') === 'staged';
      try {
        let diffText = await invokeCommand<string>('git_diff', {
          root: proj.path,
          rel_path: filePath,
          staged: useStaged,
        }).catch(() => '');
        // If selected file has no diff in the active tab, fall back to the opposite tab so click always shows changes.
        if (!diffText.trim()) {
          const alt = await invokeCommand<string>('git_diff', {
            root: proj.path,
            rel_path: filePath,
            staged: !useStaged,
          }).catch(() => '');
          if (alt.trim()) {
            diffText = alt;
          }
        }
        setGitDiffPanel((prev) =>
          prev
            ? {
                ...prev,
                selectedFile: filePath,
                fileDiff: diffText,
              }
            : prev
        );
      } finally {
        setLoadingFileDiff(false);
      }
    },
    [session.project, gitDiffPanel?.tab]
  );

  const slashSuggestions = useMemo(() => filterSlashSuggestions(prompt), [prompt]);

  // control from afar: the button's colour from the free door only (no paid call until the person opens it)
  const [remoteOpen, setRemoteOpen] = useState(false);
  const [accessOpen, setAccessOpen] = useState(false);
  // every id this agent is known by - a share may be given to any of them
  const agentIdList = useMemo(
    () => [session.remoteSessionId, session.id, session.activeRunId].filter(Boolean) as string[],
    [session.remoteSessionId, session.id, session.activeRunId]
  );
  const { shares: agentShares } = useAgentShares(agentIdList);
  const { status: remoteStatus } = useRemoteStatus(true, false);
  const remoteRoute = useMemo(() => {
    if (!remoteStatus) return null;
    const tab = remoteStatus.tabs.find((t) => t.session_id === orchestraSessionId);
    return tab?.route ?? remoteStatus.account;
  }, [remoteStatus, orchestraSessionId]);
  const remoteOn = Boolean(remoteRoute?.enabled && remoteRoute.places.length);

  // Ctrl+Z (as in the terminal): the commands this agent waits for go to the background as jobs of its session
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
      if (!(e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'z')) return;
      const el = document.activeElement as HTMLElement | null;
      // the embedded terminal keeps its own Ctrl+Z; elsewhere (not Mac) Ctrl+Z in a filled field stays "undo"
      if (el?.closest('.xterm')) return;
      if (!isMacPlatform && el && (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') && (el as HTMLInputElement).value) return;
      e.preventDefault();
      void backgroundHeld();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [heldHere.length, backgroundHeld, isMacPlatform]);

  // Keyboard parity: Cmd/Ctrl+J toggle embedded PTY, Ctrl+T new agent session, Ctrl+B / Cmd+B cycle model tier
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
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
      handleAgentModelCycleShortcut(e, session.modelTier, onTierChange);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [session.modelTier, onCreateNewAgent, onTierChange]);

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
    if (agentAttachments.length > 0 && !customText) {
      const readyOnly = agentAttachments.filter((a) => a.status !== 'error');
      const blocks = readyOnly.map((att) => {
        const refTag = att.fileId ? ` · file_id=${att.fileId}` : '';
        if (att.textContent) {
          return `[Attached file: ${att.name}${refTag}]\n\`\`\`\n${att.textContent}\n\`\`\``;
        }
        return `[Attached file: ${att.name}${att.size ? ` (${Math.max(1, Math.round(att.size / 1024))} KB)` : ''}${refTag}]`;
      });
      outboundTask = [text, ...blocks].filter(Boolean).join('\n\n').trim();
      setAgentAttachments([]);
    }
    if (!outboundTask) return;
    await onSendTask(outboundTask);
  };

  const uploadSingleAgentFile = useCallback(
    async (attId: string, file: File) => {
      const updateItem = (patch: Partial<UnifiedComposerAttachment>) => {
        setAgentAttachments((prev) =>
          prev.map((item) => (item.id === attId ? { ...item, ...patch } : item))
        );
      };

      if (file.size > 29 * 1024 * 1024) {
        updateItem({
          status: 'error',
          progress: 0,
          error: isRu ? 'Превышен лимит 29 МБ' : 'Exceeds 29 MB limit',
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
      className="flex-1 min-w-0 min-h-0 flex flex-col bg-app overflow-hidden"
      data-testid="local-agent-pane"
      data-session-slot={session.slotId}
    >
      {/* Compact Session Header Bar */}
      <div className="px-3 sm:px-4 py-2 border-b border-hair bg-panel/60 flex flex-wrap items-center justify-between gap-2 shrink-0">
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

          <span className="text-xs font-semibold text-body truncate max-w-[180px]">
            {session.title}
          </span>
          {/* the agent's id, shown plainly and copied in one click for sharing (owner 12-12) */}
          <IdChip id={orchestraSessionId || session.id} isRu={isRu} />

          {/* Folder / cwd binding pill */}
          <button
            type="button"
            data-testid="agent-pick-folder-btn"
            onClick={() => void onPickFolder()}
            className="inline-flex items-center gap-1.5 px-2 py-1 rounded-lg border border-hair bg-app hover:border-[var(--imp-color-primary)] text-[11px] text-body transition-colors min-w-0 max-w-[240px]"
            title={
              session.project?.path ||
              (isRu ? 'Выбрать рабочую папку агента' : 'Pick isolated working folder for this agent')
            }
          >
            <FolderOpen className="h-3 w-3 text-primary shrink-0" />
            <span className="font-mono truncate">
              {session.project ? session.project.name : t('machine.pick_local_folder')}
            </span>
          </button>

          {session.project?.git_branch && (
            <span className="hidden md:inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-app border border-hair font-mono text-[10px] text-muted shrink-0">
              <GitBranch className="h-3 w-3 text-primary" />
              <span>{session.project.git_branch}</span>
            </span>
          )}

          {session.kind === 'remote' && session.remoteSessionId && (
            <span className="hidden sm:inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[var(--imp-color-primary)]/12 border border-[var(--imp-color-primary)]/30 font-mono text-[10px] text-primary shrink-0">
              <Radio className="h-2.5 w-2.5" />
              <span>{session.remoteSessionId.slice(0, 12)}</span>
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {connectedSessionsSlot}

          {/* what this agent may touch: shares given to it and its OSIIF passport (owner 12-13) */}
          <div className="relative">
            <button
              type="button"
              data-testid="agent-access-btn"
              onClick={() => setAccessOpen((v) => !v)}
              className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg border text-[11px] font-medium transition-colors ${
                accessOpen ? 'border-[var(--imp-color-primary)] bg-[var(--imp-color-primary)]/12 text-body' : 'border-hair bg-app hover:border-[var(--imp-color-primary)] text-muted hover:text-body'
              }`}
              title={
                agentShares && agentShares.length
                  ? (isRu ? 'Доступы агента: ' : 'Agent’s access: ') +
                    agentShares.map((sh) => `${sh.resource_label || sh.resource_id} - ${rightWord(sh.right, isRu)}`).join(', ')
                  : isRu ? 'Что расшарено этому агенту и его паспорт OSIIF' : 'What is shared with this agent and its OSIIF passport'
              }
            >
              <ShieldCheck className={`h-3 w-3 ${agentShares && agentShares.length ? 'text-emerald-500' : 'text-primary'}`} />
              <span className="hidden sm:inline">{isRu ? 'Доступ' : 'Access'}</span>
              {agentShares && agentShares.length > 0 && (
                <span className="min-w-[16px] h-4 px-1 rounded-full bg-emerald-500/15 text-emerald-500 text-[10px] font-semibold inline-flex items-center justify-center">
                  {agentShares.length}
                </span>
              )}
            </button>
            {accessOpen && (
              <div className="absolute right-0 top-full mt-2 z-50 w-[min(360px,calc(100vw-24px))] max-h-[70vh] overflow-y-auto rounded-2xl border border-hair bg-panel shadow-2xl p-3">
                <AgentAccessPanel agentId={orchestraSessionId} agentIds={agentIdList} isRu={isRu} />
              </div>
            )}
          </div>

          {/* control this session from afar: Telegram / web panel (owner 12-13) */}
          <div className="relative">
            <button
              type="button"
              data-testid="agent-remote-control-btn"
              onClick={() => setRemoteOpen((v) => !v)}
              className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg border text-[11px] font-medium transition-colors ${
                remoteOpen || remoteOn
                  ? 'border-[var(--imp-color-primary)] bg-[var(--imp-color-primary)]/12 text-body'
                  : 'border-hair bg-app hover:border-[var(--imp-color-primary)] text-muted hover:text-body'
              }`}
              title={
                isRu
                  ? `Удалённое управление этой сессией (Telegram, веб-панель). Сейчас: ${remoteSummary(remoteRoute, true)}`
                  : `Remote control of this session (Telegram, web panel). Now: ${remoteSummary(remoteRoute, false)}`
              }
            >
              <Radio className={`h-3 w-3 ${remoteOn ? 'text-emerald-500' : 'text-primary'}`} />
              <span className="hidden sm:inline">{isRu ? 'Удалённо' : 'Remote'}</span>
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
            className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg border text-[11px] font-medium transition-colors ${
              gitDiffPanel
                ? 'border-[var(--imp-color-primary)] bg-[var(--imp-color-primary)]/12 text-body'
                : 'border-hair bg-app hover:border-[var(--imp-color-primary)] text-muted hover:text-body'
            }`}
            title={isRu ? 'Git status и diff (/diff)' : 'Inspect git status & diff (/diff)'}
          >
            <FileDiff className="h-3 w-3 text-primary" />
            <span className="hidden sm:inline">{loadingDiff ? '...' : 'Diff'}</span>
          </button>

          <button
            type="button"
            onClick={() => setTerminalOpen((v) => !v)}
            className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg border text-[11px] font-medium transition-colors ${
              terminalOpen
                ? 'border-[var(--imp-color-primary)] bg-[var(--imp-color-primary)]/12 text-body'
                : 'border-hair bg-app hover:border-[var(--imp-color-primary)] text-muted hover:text-body'
            }`}
            title={isRu ? 'Встроенный PTY-терминал (⌘J / /terminal)' : 'Toggle embedded PTY shell (⌘J / /terminal)'}
          >
            <TerminalIcon className="h-3 w-3 text-primary" />
            <span className="hidden sm:inline">{isRu ? 'Терминал' : 'Shell'}</span>
          </button>

          {/* the session at a glance (owner 12-12): how many steps the agent made, and what it spent - visible at
              every width; the full split is in the tooltip */}
          {(() => {
            const steps = session.timeline.filter((it) => it.kind === 'tool').length;
            const tok = session.usage.session_tokens ?? session.usage.tokens;
            const cr = session.usage.session_credits ?? session.usage.credits;
            if (!steps && !tok && !cr) return null;
            return (
              <span
                data-testid="agent-session-glance"
                title={`${isRu ? 'За эту сессию' : 'This session'}: ${steps} ${isRu ? 'шагов' : 'steps'} · ${usageChip(session.usage, t)}`}
                className="inline-flex items-center gap-1.5 px-2 py-1 rounded-lg bg-app border border-hair text-[10px] text-muted tabular-nums"
              >
                {steps > 0 && (
                  <span className="inline-flex items-center gap-1">
                    <span className="text-body font-semibold">{steps}</span>
                    {isRu ? 'шагов' : steps === 1 ? 'step' : 'steps'}
                  </span>
                )}
                {steps > 0 && (tok > 0 || cr > 0) && <span aria-hidden="true">·</span>}
                {session.usage.session_split ? (
                  // the session's split, summed over its charged turns
                  <span title={isRu ? 'За сессию: новые на входе · из кэша · на выходе' : 'This session: fresh input · from cache · output'}>
                    {isRu ? 'вход' : 'in'} <span className="text-body font-semibold">{compactCount(session.usage.session_split.fresh_in)}</span>
                    {' · '}
                    {isRu ? 'кэш' : 'cache'} <span className="text-body font-semibold">{compactCount(session.usage.session_split.cache_read)}</span>
                    {' · '}
                    {isRu ? 'выход' : 'out'} <span className="text-body font-semibold">{compactCount(session.usage.session_split.out)}</span>
                  </span>
                ) : tok > 0 ? (
                  <span>
                    <span className="text-body font-semibold">{compactCount(tok)}</span> {isRu ? 'ток' : 'tok'}
                  </span>
                ) : null}
                {cr > 0 && (
                  <span>
                    · <span className="text-body font-semibold">{cr.toLocaleString()}</span> {isRu ? 'кр' : 'cr'}
                  </span>
                )}
              </span>
            );
          })()}

          {confirmingClear ? (
            <div
              data-testid="agent-clear-confirm"
              className="inline-flex items-center gap-1 rounded-lg border border-[var(--imp-color-danger)]/40 bg-[var(--imp-color-danger)]/10 px-2 py-0.5 text-[11px]"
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
          ) : (
            <button
              type="button"
              data-testid="agent-clear-btn"
              onClick={() => setConfirmingClear(true)}
              disabled={session.running || session.timeline.length === 0}
              className="p-1.5 rounded-lg text-muted hover:text-body hover:bg-card disabled:opacity-40 transition-colors"
              title={t('machine.new_local_chat')}
              aria-label={t('machine.new_local_chat')}
            >
              <RotateCcw className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* what this agent may touch, right under its header (owner 12-13: "I must see it when I open the agent") */}
      {agentShares && agentShares.length > 0 && (
        <button
          type="button"
          data-testid="agent-access-strip"
          onClick={() => setAccessOpen(true)}
          title={isRu ? 'Все доступы агента и его паспорт OSIIF' : 'All of the agent’s access and its OSIIF passport'}
          className="mx-3 sm:mx-4 mt-2 flex items-center gap-2 rounded-lg border border-hair bg-panel px-3 py-1.5 text-[11px] text-left hover:border-[var(--imp-color-primary)] min-w-0"
        >
          <ShieldCheck className="h-3.5 w-3.5 text-primary shrink-0" />
          <span className="font-medium text-body shrink-0">{isRu ? 'Доступы:' : 'Access:'}</span>
          <span className="truncate text-muted min-w-0">
            {agentShares
              .slice(0, 3)
              .map((sh) => `${sh.resource_label || sh.resource_id} - ${rightWord(sh.right, isRu)}`)
              .join(' · ')}
            {agentShares.length > 3 ? (isRu ? ` и ещё ${agentShares.length - 3}` : ` and ${agentShares.length - 3} more`) : ''}
          </span>
        </button>
      )}

      {/* Collapsible Enhanced Git Diff Panel (unstaged / staged / untracked + color-coded unified diff) */}
      {gitDiffPanel && (() => {
        const entries = gitDiffPanel.status?.entries ?? [];
        const rawDiff =
          gitDiffPanel.selectedFile !== null
            ? (gitDiffPanel.fileDiff ?? '')
            : gitDiffPanel.tab === 'staged'
              ? gitDiffPanel.stagedDiff
              : gitDiffPanel.diff;
        const diffLines = rawDiff ? rawDiff.split('\n') : [];
        let addedCount = 0;
        let removedCount = 0;
        for (const l of diffLines) {
          if (l.startsWith('+') && !l.startsWith('+++')) addedCount += 1;
          else if (l.startsWith('-') && !l.startsWith('---')) removedCount += 1;
        }
        return (
          <div
            data-testid="agent-git-diff-panel"
            className="border-b border-hair bg-panel/95 shrink-0 max-h-[340px] flex flex-col"
          >
            <div className="px-3.5 py-1.5 border-b border-hair flex flex-wrap items-center justify-between gap-2 text-[11px]">
              <div className="flex items-center gap-2 min-w-0">
                <FileDiff className="h-3.5 w-3.5 text-primary shrink-0" />
                <span className="font-semibold text-body truncate">
                  {gitDiffPanel.status?.branch ? `git diff · ${gitDiffPanel.status.branch}` : 'git diff'}
                </span>
                <span className="font-mono text-[10px] text-muted">
                  {entries.length > 0
                    ? `${entries.length} ${isRu ? 'файл.' : 'files'}`
                    : isRu
                      ? 'чисто'
                      : 'clean'}
                </span>
                {(addedCount > 0 || removedCount > 0) && (
                  <span className="inline-flex items-center gap-1 font-mono text-[10px]">
                    <span className="text-emerald-400">+{addedCount}</span>
                    <span className="text-rose-400">-{removedCount}</span>
                  </span>
                )}
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <div className="inline-flex rounded-md bg-app border border-hair p-0.5 text-[10px]">
                  <button
                    type="button"
                    onClick={() => {
                      setGitDiffPanel((prev) => (prev ? { ...prev, tab: 'unstaged' } : prev));
                      if (gitDiffPanel.selectedFile) {
                        void handleSelectDiffFile(gitDiffPanel.selectedFile, 'unstaged');
                      }
                    }}
                    className={`px-2 py-0.5 rounded transition-colors ${
                      gitDiffPanel.tab === 'unstaged'
                        ? 'bg-primary text-[var(--imp-color-text-on-primary)] font-semibold'
                        : 'text-muted hover:text-body'
                    }`}
                  >
                    {isRu ? 'Рабочие' : 'Unstaged'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setGitDiffPanel((prev) => (prev ? { ...prev, tab: 'staged' } : prev));
                      if (gitDiffPanel.selectedFile) {
                        void handleSelectDiffFile(gitDiffPanel.selectedFile, 'staged');
                      }
                    }}
                    className={`px-2 py-0.5 rounded transition-colors ${
                      gitDiffPanel.tab === 'staged'
                        ? 'bg-primary text-[var(--imp-color-text-on-primary)] font-semibold'
                        : 'text-muted hover:text-body'
                    }`}
                  >
                    {isRu ? 'Staged' : 'Staged'}
                  </button>
                </div>

                <button
                  type="button"
                  onClick={() => void handleLoadGitDiff()}
                  disabled={loadingDiff}
                  className="px-2 py-0.5 rounded border border-hair bg-app hover:bg-card text-[10px] text-muted hover:text-body"
                >
                  {isRu ? 'Обновить' : 'Refresh'}
                </button>
                <button
                  type="button"
                  onClick={() => setGitDiffPanel(null)}
                  className="p-1 rounded text-muted hover:text-body hover:bg-card"
                  aria-label={isRu ? 'Закрыть diff' : 'Close diff'}
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            <div className="flex-1 min-h-0 flex overflow-hidden">
              {entries.length > 0 && (
                <div className="w-[210px] shrink-0 border-r border-hair bg-app/50 overflow-y-auto p-1.5 flex flex-col gap-0.5">
                  <button
                    type="button"
                    onClick={() => void handleSelectDiffFile(null)}
                    className={`w-full text-left px-2 py-1 rounded-md text-[11px] truncate transition-colors ${
                      gitDiffPanel.selectedFile === null
                        ? 'bg-[var(--imp-color-primary)]/14 text-body font-semibold'
                        : 'text-muted hover:text-body hover:bg-card/60'
                    }`}
                  >
                    {isRu ? `Все файлы (${entries.length})` : `All files (${entries.length})`}
                  </button>
                  {entries.map((entry) => {
                    const active = gitDiffPanel.selectedFile === entry.path;
                    const code = (entry.code || '').trim();
                    const codeColor =
                      code === '??' || code.includes('A')
                        ? 'text-emerald-400'
                        : code.includes('D')
                          ? 'text-rose-400'
                          : 'text-amber-400';
                    return (
                      <button
                        key={`${entry.code}:${entry.path}`}
                        type="button"
                        onClick={() => void handleSelectDiffFile(entry.path)}
                        title={`${entry.code} ${entry.path}`}
                        className={`w-full text-left px-2 py-1 rounded-md text-[11px] flex items-center gap-1.5 transition-colors ${
                          active
                            ? 'bg-[var(--imp-color-primary)]/14 text-body font-semibold'
                            : 'text-muted hover:text-body hover:bg-card/60'
                        }`}
                      >
                        <span className={`font-mono text-[10px] shrink-0 w-4 ${codeColor}`}>
                          {code || 'M'}
                        </span>
                        <span className="truncate font-mono text-[10px]">{entry.path}</span>
                      </button>
                    );
                  })}
                </div>
              )}

              <div className="flex-1 min-w-0 overflow-auto bg-app/30">
                {loadingFileDiff ? (
                  <div className="p-4 text-xs text-muted flex items-center gap-2">
                    <RefreshCw className="h-3.5 w-3.5 animate-spin text-primary" />
                    <span>{isRu ? 'Загрузка diff...' : 'Loading diff...'}</span>
                  </div>
                ) : rawDiff.trim() ? (
                  <div className="py-1 font-mono text-[11px] leading-[1.5]">
                    {diffLines.map((line, idx) => {
                      let cls = 'px-3 whitespace-pre-wrap break-all text-body/90';
                      if (line.startsWith('diff --git') || line.startsWith('new file')) {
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
                ) : entries.length > 0 ? (
                  <div className="p-3 text-xs text-muted">
                    {isRu
                      ? 'В этой вкладке нет tracked diff — выберите файл слева (включая новые ??) или переключите вкладку Рабочие / Staged.'
                      : 'No tracked diff in this tab — click any file on the left (including new ?? files) or switch Unstaged / Staged.'}
                  </div>
                ) : (
                  <div className="p-3 text-xs text-muted">
                    {isRu
                      ? 'Рабочее дерево чисто — незакоммиченных изменений нет.'
                      : 'Working tree clean — no uncommitted changes.'}
                  </div>
                )}
              </div>
            </div>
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
                    <span className="text-[11px] font-normal text-muted truncate">
                      · {activeTodo.content}
                    </span>
                  )}
                </span>
                <span className="inline-flex items-center gap-2 font-mono text-[11px] text-muted shrink-0">
                  <span className="px-1.5 py-0.5 rounded bg-app border border-hair text-[10px]">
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
                          <span className="font-mono text-[10px] text-subtle mr-1">#{item.n}</span>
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
                <h2 className="text-base font-semibold text-body">
                  {session.project
                    ? `${session.title} · ${session.project.name}`
                    : isRu
                      ? 'Локальная сессия Webbee Code'
                      : 'Local Webbee Code Session'}
                </h2>
                <p className="text-xs text-muted mt-1.5 leading-relaxed">
                  {session.project
                    ? isRu
                      ? `Изолированный агент в папке ${session.project.path}. Вы можете запускать несколько таких сессий параллельно в разных папках.`
                      : `Isolated agent running in ${session.project.path}. Deploy multiple sessions in parallel across folders.`
                    : isRu
                      ? 'Выберите рабочую папку проекта выше, чтобы запустить изолированного агента с инструментами, режимами (Default / Plan / Autopilot) и встроенным терминалом.'
                      : 'Pick a local project folder above to run an isolated coding agent with modes (Default / Plan / Autopilot) and embedded shell.'}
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

              return blocks.map((block, blockIdx) => {
                if (block.kind === 'activity') {
                  return (
                    <AgentActivityGroup
                      key={block.id}
                      entries={block.entries}
                      running={session.running && block.isLast}
                      isRu={isRu}
                      defaultOpen={true}
                      variant="terminal"
                    />
                  );
                }

                const item = block.item;
                if (item.kind === 'guide') {
                  return (
                    <GuideDialogueMessage
                      key={item.id}
                      text={item.text || ''}
                      isRu={isRu}
                      live={session.running && blockIdx === blocks.length - 1}
                    />
                  );
                }
                if (item.kind === 'user' && isAgentMessage(item.text)) {
                  return <AgentMessageCard key={item.id} content={item.text || ''} isRu={isRu} />;
                }
                if (item.kind === 'user') {
                  const isSpeaking = speakingMsgId === item.id;
                  return (
                    <div
                      key={item.id}
                      className="group/msg self-end flex flex-col items-end max-w-[90%] sm:max-w-[82%] md:max-w-[75%]"
                      onMouseEnter={() => setHoveredItemId(item.id)}
                      onMouseLeave={() => setHoveredItemId((cur) => (cur === item.id ? null : cur))}
                    >
                    <div
                      className="group relative self-end rounded-2xl rounded-br-sm px-3.5 py-2.5 bg-blue-600 text-white text-[13.5px] leading-relaxed shadow-sm select-text"
                    >
                      <div
                        className={`${
                          isSpeaking
                            ? 'opacity-100'
                            : 'opacity-0 group-hover:opacity-100 focus-within:opacity-100'
                        } transition-opacity absolute -top-3 left-2 flex items-center gap-0.5 rounded-lg border border-hair bg-panel px-1 py-0.5 shadow-md select-none`}
                      >
                        <button
                          type="button"
                          onClick={() => {
                            navigator.clipboard?.writeText(item.text || '').catch(() => {});
                            setCopiedItemId(item.id);
                            window.setTimeout(() => setCopiedItemId(null), 1500);
                          }}
                          className="p-1 rounded text-muted hover:text-body"
                          title={isRu ? 'Копировать' : 'Copy'}
                          aria-label={isRu ? 'Копировать' : 'Copy'}
                        >
                          {copiedItemId === item.id ? (
                            <Check className="h-3 w-3 text-emerald-400" />
                          ) : (
                            <Copy className="h-3 w-3" />
                          )}
                        </button>
                        {onSpeakMessage && (
                          <button
                            type="button"
                            data-testid={`agent-msg-speak-${item.id}`}
                            onClick={() => void onSpeakMessage(item.id, item.text || '')}
                            className={`p-1 rounded transition-colors ${
                              isSpeaking
                                ? 'text-primary bg-[var(--imp-color-primary)]/12'
                                : 'text-muted hover:text-body'
                            }`}
                            title={
                              isSpeaking
                                ? isRu
                                  ? 'Остановить озвучку'
                                  : 'Stop playback'
                                : t('chat.voice_speak')
                            }
                            aria-label={
                              isSpeaking
                                ? isRu
                                  ? 'Остановить озвучку'
                                  : 'Stop playback'
                                : t('chat.voice_speak')
                            }
                          >
                            {isSpeaking ? (
                              <Square className="h-3 w-3 fill-current" />
                            ) : (
                              <Volume2 className="h-3 w-3" />
                            )}
                          </button>
                        )}
                      </div>
                      <div className="whitespace-pre-wrap break-words">{item.text}</div>
                    </div>
                      <AgentMsgFooter timestamp={item.timestamp} serverId={item.serverId} isRu={isRu} alignEnd hovered={hoveredItemId === item.id} />
                    </div>
                  );
                }
                if (item.kind === 'error') {
                  return (
                    <div
                      key={item.id}
                      className="rounded-xl border border-[var(--imp-color-danger)]/40 bg-[var(--imp-color-danger)]/10 px-3.5 py-2.5 text-xs text-body select-text"
                    >
                      <div className="font-semibold text-[var(--imp-color-danger)] mb-0.5">
                        {t('machine.error')}
                      </div>
                      <div className="whitespace-pre-wrap">{item.text}</div>
                    </div>
                  );
                }
                if (item.kind === 'note') {
                  return (
                    <div
                      key={item.id}
                      className="rounded-xl border border-hair bg-panel/70 px-3.5 py-2 text-[11px] text-muted select-text"
                    >
                      {item.text}
                    </div>
                  );
                }
                const isSpeaking = speakingMsgId === item.id;
                return (
                  <div
                    key={item.id}
                    className="group/msg flex flex-col max-w-[90%] sm:max-w-[82%] md:max-w-[75%]"
                    onMouseEnter={() => setHoveredItemId(item.id)}
                    onMouseLeave={() => setHoveredItemId((cur) => (cur === item.id ? null : cur))}
                  >
                  <div className="flex items-end gap-2">
                    <WebbeeAvatar size="sm" />
                  <div
                    className="group relative min-w-0 flex-1 rounded-2xl rounded-bl-sm border border-hair bg-panel px-4 py-3 text-[13.5px] text-body leading-relaxed select-text"
                  >
                    <div
                      className={`${
                        isSpeaking
                          ? 'opacity-100'
                          : 'opacity-0 group-hover:opacity-100 focus-within:opacity-100'
                      } transition-opacity absolute -top-3 right-2 flex items-center gap-0.5 rounded-lg border border-hair bg-panel px-1 py-0.5 shadow-md select-none`}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          navigator.clipboard?.writeText(item.text || '').catch(() => {});
                          setCopiedItemId(item.id);
                          window.setTimeout(() => setCopiedItemId(null), 1500);
                        }}
                        className="p-1 rounded text-muted hover:text-body"
                        title={isRu ? 'Копировать' : 'Copy'}
                        aria-label={isRu ? 'Копировать' : 'Copy'}
                      >
                        {copiedItemId === item.id ? (
                          <Check className="h-3 w-3 text-emerald-400" />
                        ) : (
                          <Copy className="h-3 w-3" />
                        )}
                      </button>
                      {onSpeakMessage && (
                        <button
                          type="button"
                          data-testid={`agent-msg-speak-${item.id}`}
                          onClick={() => void onSpeakMessage(item.id, item.text || '')}
                          className={`p-1 rounded transition-colors ${
                            isSpeaking
                              ? 'text-primary bg-[var(--imp-color-primary)]/12'
                              : 'text-muted hover:text-body'
                          }`}
                          title={
                            isSpeaking
                              ? isRu
                                ? 'Остановить озвучку'
                                : 'Stop playback'
                              : t('chat.voice_speak')
                          }
                          aria-label={
                            isSpeaking
                              ? isRu
                                ? 'Остановить озвучку'
                                : 'Stop playback'
                              : t('chat.voice_speak')
                          }
                        >
                          {isSpeaking ? (
                            <Square className="h-3 w-3 fill-current" />
                          ) : (
                            <Volume2 className="h-3 w-3" />
                          )}
                        </button>
                      )}
                    </div>
                    <UiMarkdown content={item.text ?? ''} />
                  </div>
                  </div>
                    <div className="pl-9">
                      <AgentMsgFooter timestamp={item.timestamp} serverId={item.serverId} isRu={isRu} hovered={hoveredItemId === item.id} />
                    </div>
                  </div>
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
                <pre className="p-2.5 rounded-lg bg-app border border-hair text-[11px] font-mono text-body overflow-x-auto max-h-36">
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

      {/* A command the agent waits for can go to the background (owner 12-12: Ctrl+Z, shown when possible) */}
      {(heldHere.length > 0 || backgroundNotes.length > 0) && (
        <div className="px-3 sm:px-4 pb-1.5 flex flex-col gap-1" data-testid="agent-held-bar">
          {heldHere.map((h) => (
            <div
              key={h.req_id}
              className="flex items-center gap-2 rounded-lg border border-amber-500/30 bg-amber-500/8 px-3 py-1.5 text-[11px] min-w-0"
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
                <KeyCaps shortcut={isMacPlatform ? '⌃Z' : 'Ctrl+Z'} />
              </button>
            </div>
          ))}
          {backgroundNotes.map((n) => (
            <div key={n} className="text-[11px] text-muted px-1">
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
        stopLabel={t('chat.stop')}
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
          if (e.key === 'Tab' && e.shiftKey) {
            e.preventDefault();
            const idx = MODE_ORDER.indexOf(session.mode);
            const nextMode = MODE_ORDER[(idx + 1) % MODE_ORDER.length];
            void onModeChange(nextMode);
          }
        }}
        queue={session.queuedMessages}
        onRemoveQueued={onRemoveQueued}
        onClearQueue={onClearQueue}
        aboveSlot={
          slashSuggestions.length > 0 ? (
            <div className="absolute bottom-full left-0 right-0 mb-1.5 rounded-xl border border-hair bg-panel shadow-xl p-1.5 z-30 max-h-56 overflow-y-auto">
              <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-muted flex items-center gap-1.5">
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
                  <span className="text-[11px] text-muted truncate">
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
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] transition-colors ${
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
                      title={`${t('machine.model_tier')} (Ctrl+B / ⌘B)`}
                      onClick={() => setTierPopoverOpen((v) => !v)}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-hair bg-app hover:border-[var(--imp-color-primary)]/50 text-[11px] font-medium text-body transition-colors"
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
                                <span className="block text-[10px] text-muted truncate">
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
              {/* owner 12-12: the access to this agent has its own plain button, not a second tab hidden in a chip */}
              <button
                type="button"
                data-testid="agent-share-access-btn"
                onClick={() => {
                  setTandemTab('share');
                  setRoomPopoverOpen(true);
                }}
                title={
                  isRu
                    ? 'Дать людям доступ к этому агенту: смотреть, писать ему, управлять'
                    : 'Give people access to this agent: watch, message it, manage it'
                }
                className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-lg border border-hair bg-app text-[11px] font-medium text-muted hover:text-body hover:border-[var(--imp-color-primary)]/40 transition-colors"
              >
                <Share2 className="h-3 w-3 text-primary shrink-0" />
                {/* on a narrow window or at a large zoom only the icon stays; the tooltip keeps the words */}
                <span className="hidden xl:inline">{isRu ? 'Поделиться доступом к этому агенту' : 'Share access to this agent'}</span>
                <span className="hidden md:inline xl:hidden">{isRu ? 'Доступ' : 'Access'}</span>
              </button>
              <button
                type="button"
                data-testid="agent-tandem-control-btn"
                onClick={() => {
                  const nextOpen = !roomPopoverOpen;
                  setRoomPopoverOpen(nextOpen);
                  if (nextOpen) void reloadOrchestraRooms();
                }}
                title={
                  roomChip.kind === 'active'
                    ? roomChip.text
                    : isRu
                      ? 'Комнаты, где этот агент работает вместе с другими, и его роль'
                      : 'Rooms where this agent works together with others, and its role'
                }
                className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-lg border text-[11px] font-medium transition-colors max-w-[220px] ${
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
                <span className="truncate">{roomChip.text}</span>
                {shareGrants.length > 0 && (
                  <span className="inline-flex items-center gap-0.5 px-1 rounded bg-[var(--imp-color-primary)]/15 text-[9px] font-mono text-primary shrink-0">
                    <Share2 className="h-2.5 w-2.5" />
                    {shareGrants.length}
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
                    <div className="inline-flex rounded-lg bg-app border border-hair p-0.5 text-[11px]">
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
                        <span>{isRu ? 'Работать вместе в комнате' : 'Work together in a room'}</span>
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
                        <span>{isRu ? 'Доступ к этому агенту' : 'Access to this agent'}</span>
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
                      <div className="text-[10px] text-muted flex items-center justify-between gap-2">
                        <span className="truncate font-mono">session: {orchestraSessionId}</span>
                        <button
                          type="button"
                          onClick={() => {
                            setRoomCreateMode((v) => !v);
                            setRoomError(null);
                          }}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-hair bg-app hover:border-[var(--imp-color-primary)] text-[10px] font-medium text-body shrink-0"
                        >
                          <Plus className="h-2.5 w-2.5 text-primary" />
                          <span>{roomStrings.newRoomBtn}</span>
                        </button>
                      </div>

                      {roomError && (
                        <div className="rounded-lg border border-[var(--imp-color-danger)]/40 bg-[var(--imp-color-danger)]/10 px-2.5 py-1.5 text-[11px] text-[var(--imp-color-danger)]">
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
                              className="px-2 py-1 rounded-md text-[11px] text-muted hover:text-body"
                            >
                              {isRu ? 'Отмена' : 'Cancel'}
                            </button>
                            <button
                              type="submit"
                              disabled={roomBusy === 'open'}
                              className="px-2.5 py-1 rounded-md bg-primary text-[var(--imp-color-text-on-primary)] text-[11px] font-semibold hover:opacity-90 disabled:opacity-50"
                            >
                              {roomStrings.createBtn}
                            </button>
                          </div>
                        </form>
                      )}

                      <div className="flex flex-col gap-1.5 max-h-56 overflow-y-auto">
                        {roomLoading && roomState.rooms.length === 0 ? (
                          <div className="py-4 text-center text-[11px] text-muted">
                            {isRu ? 'Загрузка комнат…' : 'Loading rooms…'}
                          </div>
                        ) : roomState.rooms.length === 0 ? (
                          <div className="py-4 text-center text-[11px] text-muted">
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
                                      <div className="text-[10px] text-muted truncate">
                                        {room.goal}
                                      </div>
                                    )}
                                  </div>
                                  <span className="text-[10px] font-mono text-subtle shrink-0">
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
                                      className="w-full inline-flex items-center justify-between gap-1.5 rounded-md border border-hair bg-panel px-2 py-1 text-[11px] text-body hover:border-[var(--imp-color-primary)]/50 focus:outline-none focus:border-[var(--imp-color-primary)] disabled:opacity-50"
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
                                              className={`w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-md text-left text-[11px] transition-colors ${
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
                                      className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-[var(--imp-color-danger)]/40 text-[var(--imp-color-danger)] hover:bg-[var(--imp-color-danger)]/10 text-[11px] font-medium shrink-0 disabled:opacity-50"
                                    >
                                      <LogOut className="h-3 w-3" />
                                      <span>{roomStrings.leaveBtn}</span>
                                    </button>
                                  ) : (
                                    <button
                                      type="button"
                                      disabled={isRoomBusy}
                                      onClick={() => void handleJoinOrchestraRoom(room)}
                                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-primary text-[var(--imp-color-text-on-primary)] text-[11px] font-semibold hover:opacity-90 shrink-0 disabled:opacity-50"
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
                    /* Granular Share Access for this Agent Session */
                    <div data-testid="agent-share-access-panel" className="flex flex-col gap-2.5">
                      <div className="text-[11px] text-muted leading-snug">
                        {isRu
                          ? 'Гранулярные права доступа к этому агенту (Passport / Tandem): выберите конкретные полномочия для участника.'
                          : 'Granular access permissions for this agent (Passport / Tandem): pick exact capabilities for a collaborator.'}
                      </div>

                      <div className="grid grid-cols-2 gap-1.5">
                        {(
                          [
                            {
                              key: 'view' as const,
                              icon: <Eye className="h-3 w-3 text-primary" />,
                              label: isRu ? 'Просмотр' : 'Observe',
                              desc: isRu ? 'Лента и статус' : 'Read timeline',
                            },
                            {
                              key: 'steer' as const,
                              icon: <MessageSquare className="h-3 w-3 text-primary" />,
                              label: isRu ? 'Управление' : 'Steer',
                              desc: isRu ? 'Слать задачи' : 'Send prompts',
                            },
                            {
                              key: 'approve' as const,
                              icon: <ShieldCheck className="h-3 w-3 text-primary" />,
                              label: isRu ? 'Подтверждения' : 'Approve',
                              desc: isRu ? 'Право на confirm' : 'Confirm tools',
                            },
                            {
                              key: 'manage' as const,
                              icon: <Lock className="h-3 w-3 text-primary" />,
                              label: isRu ? 'Контроль' : 'Control',
                              desc: isRu ? 'Стоп и роли' : 'Stop & roles',
                            },
                          ] as const
                        ).map((right) => {
                          const active = shareRights[right.key];
                          return (
                            <button
                              key={right.key}
                              type="button"
                              onClick={() =>
                                setShareRights((prev) => ({
                                  ...prev,
                                  [right.key]: !prev[right.key],
                                }))
                              }
                              className={`text-left rounded-lg border px-2 py-1.5 transition-colors ${
                                active
                                  ? 'border-[var(--imp-color-primary)] bg-[var(--imp-color-primary)]/12 text-body'
                                  : 'border-hair bg-app text-muted hover:text-body'
                              }`}
                            >
                              <div className="flex items-center justify-between gap-1">
                                <span className="inline-flex items-center gap-1 text-[11px] font-semibold">
                                  {right.icon}
                                  <span>{right.label}</span>
                                </span>
                                {active && <Check className="h-3 w-3 text-primary shrink-0" />}
                              </div>
                              <div className="text-[10px] text-muted mt-0.5 truncate">{right.desc}</div>
                            </button>
                          );
                        })}
                      </div>

                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          const target = shareRecipient.trim();
                          if (!target) return;
                          const activeRights = (
                            Object.entries(shareRights) as Array<[string, boolean]>
                          )
                            .filter(([, enabled]) => enabled)
                            .map(([k]) => k);
                          if (activeRights.length === 0) return;
                          setShareGrants((prev) => [
                            ...prev.filter((g) => g.recipient.toLowerCase() !== target.toLowerCase()),
                            {
                              id: `grant_${Date.now()}`,
                              recipient: target,
                              rights: activeRights,
                              createdAt: new Date().toISOString(),
                            },
                          ]);
                          setShareRecipient('');
                        }}
                        className="flex items-center gap-1.5"
                      >
                        <input
                          type="text"
                          value={shareRecipient}
                          onChange={(e) => setShareRecipient(e.target.value)}
                          placeholder={isRu ? 'Email или Imperal ID…' : 'Email or Imperal ID…'}
                          className="flex-1 min-w-0 rounded-lg border border-hair bg-app px-2.5 py-1.5 text-xs text-body focus:outline-none focus:border-[var(--imp-color-primary)]"
                        />
                        <button
                          type="submit"
                          disabled={
                            !shareRecipient.trim() ||
                            !Object.values(shareRights).some(Boolean)
                          }
                          className="px-2.5 py-1.5 rounded-lg bg-primary text-[var(--imp-color-text-on-primary)] text-[11px] font-semibold hover:opacity-90 disabled:opacity-45 shrink-0"
                        >
                          {isRu ? 'Выдать' : 'Grant'}
                        </button>
                      </form>

                      {shareGrants.length > 0 && (
                        <div className="flex flex-col gap-1 max-h-28 overflow-y-auto">
                          {shareGrants.map((grant) => (
                            <div
                              key={grant.id}
                              className="flex items-center justify-between gap-2 rounded-lg border border-hair bg-app/80 px-2 py-1"
                            >
                              <div className="min-w-0">
                                <div className="text-[11px] font-medium text-body truncate">
                                  {grant.recipient}
                                </div>
                                <div className="text-[10px] font-mono text-muted truncate">
                                  {grant.rights.join(' · ')}
                                </div>
                              </div>
                              <button
                                type="button"
                                onClick={() =>
                                  setShareGrants((prev) => prev.filter((g) => g.id !== grant.id))
                                }
                                className="p-1 rounded text-muted hover:text-[var(--imp-color-danger)] shrink-0"
                                title={isRu ? 'Отозвать доступ' : 'Revoke access'}
                              >
                                <X className="h-3 w-3" />
                              </button>
                            </div>
                          ))}
                        </div>
                      )}

                      <button
                        type="button"
                        onClick={() => {
                          const activeRights = (
                            Object.entries(shareRights) as Array<[string, boolean]>
                          )
                            .filter(([, enabled]) => enabled)
                            .map(([k]) => k);
                          const summary = `webbee://agent/${orchestraSessionId}?rights=${activeRights.join(',')}`;
                          void navigator.clipboard?.writeText(summary).catch(() => {});
                          setShareCopied(true);
                          window.setTimeout(() => setShareCopied(false), 1800);
                        }}
                        className="w-full inline-flex items-center justify-center gap-1.5 py-1.5 rounded-lg border border-hair bg-app hover:bg-card text-[11px] font-medium text-body transition-colors"
                      >
                        {shareCopied ? (
                          <>
                            <Check className="h-3 w-3 text-[var(--imp-color-success)]" />
                            <span>{isRu ? 'Ссылка доступа скопирована' : 'Access link copied'}</span>
                          </>
                        ) : (
                          <>
                            <Copy className="h-3 w-3 text-primary" />
                            <span>{isRu ? 'Скопировать ссылку с правами' : 'Copy scoped access link'}</span>
                          </>
                        )}
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          </>
        }
        bottomBarRight={
          <span className="hidden sm:inline-flex items-center gap-1 text-[10px] font-mono text-subtle">
            <span>slot:{session.slotId}</span>
          </span>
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
