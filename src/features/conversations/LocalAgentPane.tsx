import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowUp,
  Brain,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Compass,
  FileDiff,
  FolderOpen,
  GitBranch,
  Layers,
  ListChecks,
  LogOut,
  PanelLeftOpen,
  Plus,
  Radio,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Square,
  Terminal as TerminalIcon,
  Users,
  Wrench,
  X,
  XCircle,
  Zap,
} from 'lucide-react';
import { invokeCommand } from '../../lib/bridge';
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
import { UiMarkdown, isPreviewRuntime, useI18n } from '../../lib/ui-helpers';
import {
  filterSlashSuggestions,
  formatCodeHelpMarkdown,
  parseCodeSlashCommand,
} from '../code/codeCommands';
import { TerminalTab } from '../terminal/TerminalTab';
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
  onMarathonToggle,
  onOpenDrawer,
  connectedSessionsSlot,
}) => {
  const { t, locale } = useI18n();
  const isRu = locale === 'ru';

  const [prompt, setPrompt] = useState('');
  const [todosOpen, setTodosOpen] = useState(true);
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
  const [expandedThinking, setExpandedThinking] = useState<Record<string, boolean>>({});
  const [expandedTools, setExpandedTools] = useState<Record<string, boolean>>({});

  // Orchestra Room state for this specific agent session
  const orchestraSessionId = session.remoteSessionId || session.activeRunId || session.id;
  const roomStrings = orchestraStrings(settings.language);
  const [roomState, setRoomState] = useState<OrchestraRoomState>(() =>
    createInitialOrchestraRoomState(orchestraSessionId)
  );
  const [roomLoading, setRoomLoading] = useState(false);
  const [roomPopoverOpen, setRoomPopoverOpen] = useState(false);
  const [roomCreateMode, setRoomCreateMode] = useState(false);
  const [newRoomName, setNewRoomName] = useState('');
  const [newRoomGoal, setNewRoomGoal] = useState('');
  const [selectedRoomRoles, setSelectedRoomRoles] = useState<Record<string, OrchestraRole>>({});
  const [roomBusy, setRoomBusy] = useState<string | null>(null);
  const [roomError, setRoomError] = useState<string | null>(null);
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

  // Keyboard parity: Cmd/Ctrl+J toggle embedded PTY, Ctrl+T new agent session, Ctrl+B cycle model tier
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
      if (e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        const tierOrder: ModelTier[] = ['', 'webbeesmart', 'supersmart', 'ultrasmart'];
        const nextTier = tierOrder[(tierOrder.indexOf(session.modelTier) + 1) % tierOrder.length];
        void onTierChange(nextTier);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [session.modelTier, onCreateNewAgent, onTierChange]);

  const handleSubmit = async (customText?: string) => {
    const text = (customText ?? prompt).trim();
    if (!text) return;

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
          appendNote(
            isRu
              ? `Расход этой сессии: ${session.usage.tokens.toLocaleString()} токенов · ${session.usage.credits} кредитов.`
              : `This session usage: ${session.usage.tokens.toLocaleString()} tokens · ${session.usage.credits} credits.`
          );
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
            `- **usage:** ${session.usage.tokens.toLocaleString()} tokens · ${session.usage.credits} credits`,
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
    await onSendTask(text);
  };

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
          {/* Orchestra Room Chip & Role Selector Popover for this Agent */}
          <div ref={roomPopoverRef} className="relative">
            <button
              type="button"
              data-testid="agent-orchestra-room-btn"
              data-room-kind={roomChip.kind}
              onClick={() => {
                setRoomPopoverOpen((v) => {
                  const next = !v;
                  if (next) {
                    setRoomCreateMode(false);
                    void reloadOrchestraRooms();
                  }
                  return next;
                });
              }}
              className={`inline-flex items-center gap-1.5 px-2 py-1 rounded-lg border text-[11px] font-medium transition-colors max-w-[200px] ${
                roomChip.kind === 'active'
                  ? 'bg-emerald-500/14 border-emerald-400/45 text-emerald-300 hover:border-emerald-300/70'
                  : roomChip.kind === 'unavailable'
                    ? 'bg-amber-500/14 border-amber-400/45 text-amber-300 hover:border-amber-300/70'
                    : 'border-hair bg-app text-muted hover:text-body hover:border-[var(--imp-color-primary)]'
              }`}
              title={
                roomChip.kind === 'unavailable' && roomState.error
                  ? `${roomChip.text}: ${roomState.error}`
                  : `${roomStrings.modalTitle}: ${roomChip.text}`
              }
            >
              {roomChip.kind === 'unavailable' ? (
                <AlertTriangle className="h-3 w-3 shrink-0" />
              ) : (
                <Layers className="h-3 w-3 text-primary shrink-0" />
              )}
              <span className="truncate">{roomChip.text}</span>
              <ChevronDown className="h-3 w-3 shrink-0 opacity-70" />
            </button>

            {roomPopoverOpen && (
              <div
                role="dialog"
                data-testid="agent-orchestra-room-popover"
                className="absolute right-0 top-full mt-1.5 w-[min(360px,calc(100vw-24px))] rounded-2xl border border-hair bg-panel shadow-2xl z-50 overflow-hidden flex flex-col max-h-[70vh]"
              >
                <div className="px-3.5 py-2.5 border-b border-hair flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-body flex items-center gap-1.5">
                      <Users className="h-3.5 w-3.5 text-primary shrink-0" />
                      <span className="truncate">{roomStrings.modalTitle}</span>
                    </div>
                    <div className="text-[10px] font-mono text-subtle truncate mt-0.5">
                      {orchestraSessionId}
                    </div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => void reloadOrchestraRooms()}
                      disabled={roomLoading}
                      className="p-1.5 rounded-lg text-muted hover:text-body hover:bg-card"
                      title={roomStrings.refreshBtn}
                    >
                      <RefreshCw className={`h-3.5 w-3.5 ${roomLoading ? 'animate-spin' : ''}`} />
                    </button>
                    <button
                      type="button"
                      onClick={() => setRoomCreateMode((v) => !v)}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-[var(--imp-color-primary)]/14 text-primary text-[11px] font-medium hover:bg-[var(--imp-color-primary)]/22"
                    >
                      <Plus className="h-3 w-3" />
                      <span>{isRu ? 'Комната' : 'New'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setRoomPopoverOpen(false)}
                      className="p-1 rounded-lg text-muted hover:text-body hover:bg-card"
                      aria-label={roomStrings.closeBtn}
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                {roomError && (
                  <div className="mx-3 mt-2.5 rounded-lg border border-amber-400/40 bg-amber-500/12 px-2.5 py-1.5 text-[11px] text-amber-200 flex items-center gap-1.5">
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                    <span className="break-words">{roomError}</span>
                  </div>
                )}

                {roomCreateMode && (
                  <form
                    onSubmit={handleCreateOrchestraRoom}
                    className="p-3 border-b border-hair bg-app/70 flex flex-col gap-2"
                  >
                    <input
                      type="text"
                      value={newRoomName}
                      onChange={(e) => setNewRoomName(e.target.value)}
                      placeholder={isRu ? 'Название комнаты (напр. frontend-team)' : 'Room name (e.g. frontend-team)'}
                      className="bg-panel border border-hair rounded-lg px-2.5 py-1.5 text-xs text-body focus:outline-none focus:border-primary"
                      autoFocus
                    />
                    <input
                      type="text"
                      value={newRoomGoal}
                      onChange={(e) => setNewRoomGoal(e.target.value)}
                      placeholder={roomStrings.goalLabel}
                      className="bg-panel border border-hair rounded-lg px-2.5 py-1.5 text-xs text-body focus:outline-none focus:border-primary"
                    />
                    <div className="flex justify-end gap-1.5">
                      <button
                        type="button"
                        onClick={() => setRoomCreateMode(false)}
                        className="px-2.5 py-1 rounded-lg text-[11px] text-muted hover:text-body"
                      >
                        {roomStrings.backBtn}
                      </button>
                      <button
                        type="submit"
                        disabled={roomBusy === 'open' || !newRoomName.trim()}
                        className="px-3 py-1 rounded-lg bg-primary text-[var(--imp-color-text-on-primary)] text-[11px] font-semibold disabled:opacity-50"
                      >
                        {roomStrings.createBtn}
                      </button>
                    </div>
                  </form>
                )}

                <div className="flex-1 overflow-y-auto p-3 flex flex-col gap-2">
                  {roomState.rooms.length === 0 ? (
                    <div className="py-4 text-center text-xs text-muted">
                      {roomLoading
                        ? isRu
                          ? 'Загрузка комнат...'
                          : 'Loading rooms...'
                        : roomStrings.emptyRooms}
                    </div>
                  ) : (
                    roomState.rooms.map((room) => {
                      const membership = roomMembershipMap.get(room.id);
                      const chosenRole: OrchestraRole =
                        selectedRoomRoles[room.id] ||
                        (membership && ORCHESTRA_ROLES.includes(membership.role as OrchestraRole)
                          ? (membership.role as OrchestraRole)
                          : 'leads');
                      const busyJoin = roomBusy === `join:${room.id}`;
                      const busyLeave = roomBusy === `leave:${room.id}`;
                      const memberCount = Array.isArray(room.members) ? room.members.length : 0;

                      return (
                        <div
                          key={room.id}
                          className={`rounded-xl border p-2.5 flex flex-col gap-2 ${
                            membership
                              ? 'border-emerald-400/45 bg-emerald-500/8'
                              : 'border-hair bg-app/70'
                          }`}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="text-xs font-semibold text-body truncate">
                                {room.name || room.id}
                              </div>
                              {room.goal && (
                                <div className="text-[11px] text-muted line-clamp-2 mt-0.5">
                                  {room.goal}
                                </div>
                              )}
                            </div>
                            <span className="px-1.5 py-0.5 rounded bg-panel border border-hair text-[10px] font-mono text-muted shrink-0">
                              {memberCount} {isRu ? 'уч.' : 'mem.'}
                            </span>
                          </div>

                          <div className="flex items-center gap-1.5 flex-wrap">
                            <select
                              value={chosenRole}
                              onChange={(e) =>
                                setSelectedRoomRoles((prev) => ({
                                  ...prev,
                                  [room.id]: e.target.value as OrchestraRole,
                                }))
                              }
                              aria-label={isRu ? 'Роль в комнате' : 'Role in room'}
                              className="flex-1 min-w-[110px] bg-panel border border-hair rounded-lg px-2 py-1 text-[11px] text-body focus:outline-none focus:border-primary"
                            >
                              {ORCHESTRA_ROLES.map((r) => (
                                <option key={r} value={r}>
                                  {orchestraRoleLabel(r, settings.language)} ({r})
                                </option>
                              ))}
                            </select>

                            {membership ? (
                              <>
                                {chosenRole !== membership.role && (
                                  <button
                                    type="button"
                                    disabled={busyJoin || busyLeave}
                                    onClick={() => void handleJoinOrchestraRoom(room, chosenRole)}
                                    className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-primary text-[var(--imp-color-text-on-primary)] text-[11px] font-semibold disabled:opacity-50"
                                  >
                                    <Check className="h-3 w-3" />
                                    <span>{isRu ? 'Роль' : 'Set'}</span>
                                  </button>
                                )}
                                <button
                                  type="button"
                                  disabled={busyJoin || busyLeave}
                                  onClick={() => void handleLeaveOrchestraRoom(room.id)}
                                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-hair bg-panel text-[11px] text-[var(--imp-color-danger)] hover:border-[var(--imp-color-danger)]/60 disabled:opacity-50"
                                >
                                  <LogOut className="h-3 w-3" />
                                  <span>{roomStrings.leaveBtn}</span>
                                </button>
                              </>
                            ) : (
                              <button
                                type="button"
                                disabled={busyJoin}
                                onClick={() => void handleJoinOrchestraRoom(room, chosenRole)}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-primary text-[var(--imp-color-text-on-primary)] text-[11px] font-semibold hover:opacity-90 disabled:opacity-50"
                              >
                                <Plus className="h-3 w-3" />
                                <span>{busyJoin ? '...' : roomStrings.joinBtn}</span>
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            )}
          </div>

          {connectedSessionsSlot}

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

          {(session.usage.tokens > 0 || session.usage.credits > 0) && (
            <span className="hidden xl:inline-flex items-center px-2 py-1 rounded-lg bg-app border border-hair font-mono text-[10px] text-muted">
              {session.usage.tokens.toLocaleString()} tok
            </span>
          )}

          <button
            type="button"
            onClick={() =>
              onUpdateSession((prev) => ({
                ...prev,
                timeline: [],
                todos: [],
                usage: { tokens: 0, credits: 0 },
                updatedAt: new Date().toISOString(),
              }))
            }
            disabled={session.running || session.timeline.length === 0}
            className="p-1.5 rounded-lg text-muted hover:text-body hover:bg-card disabled:opacity-40 transition-colors"
            title={t('machine.new_local_chat')}
          >
            <RotateCcw className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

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
      <div className="flex-1 min-h-0 overflow-y-auto px-3 sm:px-6 py-4">
        <div className="max-w-3xl mx-auto flex flex-col gap-3">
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
            session.timeline.map((item) => {
              if (item.kind === 'user') {
                return (
                  <div
                    key={item.id}
                    className="self-end max-w-[85%] rounded-2xl rounded-br-sm px-3.5 py-2.5 bg-blue-600 text-white text-[13.5px] leading-relaxed shadow-sm"
                  >
                    <div className="whitespace-pre-wrap break-words">{item.text}</div>
                  </div>
                );
              }
              if (item.kind === 'thinking') {
                if (!settings.show_thinking) return null;
                const isOpen = !!expandedThinking[item.id];
                return (
                  <div key={item.id} className="rounded-xl border border-hair bg-panel/60 overflow-hidden">
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedThinking((prev) => ({ ...prev, [item.id]: !prev[item.id] }))
                      }
                      className="w-full px-3.5 py-2 flex items-center justify-between text-[11px] text-muted hover:text-body"
                    >
                      <span className="inline-flex items-center gap-1.5">
                        <Brain className="h-3.5 w-3.5 text-primary" />
                        <span>{t('chat.thinking')}</span>
                      </span>
                      {isOpen ? (
                        <ChevronDown className="h-3.5 w-3.5" />
                      ) : (
                        <ChevronRight className="h-3.5 w-3.5" />
                      )}
                    </button>
                    {isOpen && (
                      <div className="px-3.5 pb-3 pt-2 border-t border-hair text-[11px] text-muted whitespace-pre-wrap">
                        {item.text}
                      </div>
                    )}
                  </div>
                );
              }
              if (item.kind === 'tool') {
                const isOpen = !!expandedTools[item.id];
                return (
                  <div key={item.id} className="rounded-xl border border-hair bg-panel overflow-hidden">
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedTools((prev) => ({ ...prev, [item.id]: !prev[item.id] }))
                      }
                      className="w-full px-3.5 py-2 flex items-center justify-between gap-2 text-xs hover:bg-card/40 transition-colors"
                    >
                      <span className="inline-flex items-center gap-2 min-w-0">
                        <Wrench className="h-3.5 w-3.5 text-primary shrink-0" />
                        <span className="font-mono font-medium text-body truncate">
                          {item.tool || 'tool'}
                        </span>
                        {item.ok === true && (
                          <CheckCircle2 className="h-3.5 w-3.5 text-[var(--imp-color-success)] shrink-0" />
                        )}
                        {item.ok === false && (
                          <XCircle className="h-3.5 w-3.5 text-[var(--imp-color-danger)] shrink-0" />
                        )}
                      </span>
                      <span className="text-[11px] text-muted truncate max-w-[240px]">
                        {item.summary || (item.ok === undefined ? t('machine.tool_running') : '')}
                      </span>
                    </button>
                    {isOpen && (
                      <div className="border-t border-hair px-3.5 py-2.5 bg-app/60 flex flex-col gap-2">
                        {item.args && (
                          <pre className="text-[11px] font-mono text-muted overflow-x-auto whitespace-pre-wrap">
                            {JSON.stringify(item.args, null, 2)}
                          </pre>
                        )}
                        {item.diff && (
                          <pre className="text-[11px] font-mono text-body overflow-x-auto whitespace-pre-wrap max-h-56 overflow-y-auto p-2 rounded-lg bg-panel border border-hair">
                            {item.diff}
                          </pre>
                        )}
                      </div>
                    )}
                  </div>
                );
              }
              if (item.kind === 'error') {
                return (
                  <div
                    key={item.id}
                    className="rounded-xl border border-[var(--imp-color-danger)]/40 bg-[var(--imp-color-danger)]/10 px-3.5 py-2.5 text-xs text-body"
                  >
                    <div className="font-semibold text-[var(--imp-color-danger)] mb-0.5">
                      {t('machine.error')}
                    </div>
                    <div className="whitespace-pre-wrap">{item.text}</div>
                  </div>
                );
              }
              if (item.kind === 'guide') {
                return (
                  <div key={item.id} className="px-1 py-1 text-xs leading-relaxed">
                    <div className="font-semibold text-[var(--imp-color-accent)]">✧ {t('machine.guide')}</div>
                    <div className="text-body">{item.text}</div>
                  </div>
                );
              }
              if (item.kind === 'note') {
                return (
                  <div
                    key={item.id}
                    className="rounded-xl border border-hair bg-panel/70 px-3.5 py-2 text-[11px] text-muted"
                  >
                    {item.text}
                  </div>
                );
              }
              return (
                <div
                  key={item.id}
                  className="rounded-2xl rounded-bl-sm border border-hair bg-panel px-4 py-3 text-[13.5px] text-body leading-relaxed"
                >
                  <UiMarkdown content={item.text ?? ''} />
                </div>
              );
            })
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

      {/* Unified Panel-Style Composer + Execution Mode Controls */}
      <div
        className="relative shrink-0 bg-app px-3 pt-2.5 pb-3 sm:px-4 sm:pt-3 sm:pb-4 md:px-6
          before:pointer-events-none before:absolute before:inset-x-0 before:bottom-full before:h-6
          before:bg-gradient-to-t before:from-[var(--imp-color-surface-0)] before:to-transparent"
      >
        <div className="max-w-3xl mx-auto relative">
          {slashSuggestions.length > 0 && (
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
          )}

          {/* Queued Follow-Up Messages Strip (terminal parity) */}
          {session.queuedMessages && session.queuedMessages.length > 0 && (
            <div
              data-testid="agent-message-queue"
              className="mb-2 rounded-xl border border-hair bg-panel/90 px-3 py-2 flex flex-col gap-1.5"
            >
              <div className="flex items-center justify-between gap-2 text-[11px]">
                <span className="font-semibold text-body inline-flex items-center gap-1.5">
                  <span className="status-dot status-dot-wait" />
                  <span>
                    {isRu
                      ? `Очередь сообщений (${session.queuedMessages.length})`
                      : `Queued messages (${session.queuedMessages.length})`}
                  </span>
                </span>
                {session.queuedMessages.length > 1 && onClearQueue && (
                  <button
                    type="button"
                    onClick={onClearQueue}
                    className="text-[10px] text-muted hover:text-[var(--imp-color-danger)] transition-colors"
                  >
                    {isRu ? 'Очистить всё' : 'Clear all'}
                  </button>
                )}
              </div>
              <div className="flex flex-col gap-1 max-h-28 overflow-y-auto">
                {session.queuedMessages.map((q, idx) => (
                  <div
                    key={q.id}
                    className="flex items-center justify-between gap-2 rounded-lg bg-app border border-hair px-2.5 py-1 text-xs"
                  >
                    <span className="min-w-0 truncate text-body">
                      <span className="font-mono text-[10px] text-primary mr-1.5">#{idx + 1}</span>
                      {q.text}
                    </span>
                    {onRemoveQueued && (
                      <button
                        type="button"
                        onClick={() => onRemoveQueued(q.id)}
                        className="p-0.5 rounded text-muted hover:text-[var(--imp-color-danger)] shrink-0"
                        aria-label={isRu ? 'Убрать из очереди' : 'Remove from queue'}
                      >
                        <X className="h-3 w-3" />
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="composer-field rounded-[1.25rem] border px-3.5 py-2.5 flex flex-col gap-2">
            <div className="flex items-end gap-2">
              <textarea
                ref={textareaRef}
                data-testid="agent-composer-textarea"
                rows={1}
                value={prompt}
                onChange={(e) => {
                  setPrompt(e.target.value);
                  const el = e.currentTarget;
                  el.style.height = 'auto';
                  el.style.height = `${Math.min(el.scrollHeight, 144)}px`;
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Tab' && !e.shiftKey && slashSuggestions.length > 0) {
                    e.preventDefault();
                    const first = slashSuggestions[0];
                    setPrompt(first.usage.includes(' ') ? `${first.cmd} ` : first.cmd);
                    return;
                  }
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    void handleSubmit();
                  } else if (e.key === 'Tab' && e.shiftKey) {
                    e.preventDefault();
                    const idx = MODE_ORDER.indexOf(session.mode);
                    const nextMode = MODE_ORDER[(idx + 1) % MODE_ORDER.length];
                    void onModeChange(nextMode);
                  }
                }}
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
                className="flex-1 min-w-0 bg-transparent text-sm text-body placeholder:text-subtle resize-none focus:outline-none leading-relaxed py-1 min-h-[32px] max-h-[144px]"
              />

              {session.running && (
                <button
                  type="button"
                  data-testid="agent-composer-stop"
                  onClick={() => void onStop()}
                  aria-label={t('chat.stop')}
                  title={t('chat.stop')}
                  className="shrink-0 w-8 h-8 rounded-lg flex items-center justify-center bg-[var(--imp-color-danger)] hover:opacity-90 text-white transition-all active:scale-95"
                >
                  <Square className="h-3.5 w-3.5 fill-current" />
                </button>
              )}

              <button
                type="button"
                data-testid="agent-composer-send"
                onClick={() => void handleSubmit()}
                disabled={!prompt.trim()}
                aria-label={
                  session.running
                    ? isRu
                      ? 'Добавить в очередь'
                      : 'Queue message'
                    : t('chat.send')
                }
                title={
                  session.running
                    ? isRu
                      ? 'Добавить в очередь (Enter)'
                      : 'Queue follow-up (Enter)'
                    : t('chat.send')
                }
                className="shrink-0 w-8 h-8 rounded-lg flex items-center justify-center bg-blue-600 hover:bg-blue-500 text-white transition-all active:scale-95 disabled:opacity-45 disabled:cursor-not-allowed"
              >
                <ArrowUp className="h-4 w-4" />
              </button>
            </div>

            {/* Compact Mode / Model / Marathon / Facts Control Strip */}
            <div className="flex flex-wrap items-center justify-between gap-1.5 pt-1.5 border-t border-hair/70">
              <div className="flex flex-wrap items-center gap-1.5">
                <div className="inline-flex rounded-lg bg-app border border-hair p-0.5">
                  {MODE_ORDER.map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => void onModeChange(m)}
                      title={`${modeMeta[m].desc} (Shift+Tab)`}
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium transition-colors ${
                        session.mode === m
                          ? 'bg-primary text-[var(--imp-color-text-on-primary)]'
                          : 'text-muted hover:text-body'
                      }`}
                    >
                      {modeMeta[m].icon}
                      <span>{modeMeta[m].label}</span>
                    </button>
                  ))}
                </div>

                <select
                  value={session.modelTier}
                  onChange={(e) => void onTierChange(e.target.value as ModelTier)}
                  aria-label={t('machine.model_tier')}
                  className="bg-app border border-hair rounded-lg px-2 py-0.5 text-[11px] text-body focus:outline-none focus:border-[var(--imp-color-primary)]"
                >
                  {TIER_OPTIONS.map((opt) => (
                    <option key={opt.value || 'auto'} value={opt.value}>
                      {opt.label} · {isRu ? opt.hintRu : opt.hintEn}
                    </option>
                  ))}
                </select>

                <button
                  type="button"
                  onClick={onMarathonToggle}
                  title={t('machine.marathon_title')}
                  className={`px-2 py-0.5 rounded-lg border text-[11px] font-medium transition-colors ${
                    session.marathon
                      ? 'border-[var(--imp-color-primary)] bg-[var(--imp-color-primary)]/12 text-body'
                      : 'border-hair bg-app text-muted hover:text-body'
                  }`}
                >
                  Marathon {session.marathon ? 'ON' : 'OFF'}
                </button>

                <button
                  type="button"
                  onClick={() => onUpdateSettings({ show_kernel_notes: !settings.show_kernel_notes })}
                  title={isRu ? 'Показывать строку фактов ядра (/facts)' : 'Show kernel facts line (/facts)'}
                  className={`px-2 py-0.5 rounded-lg border text-[11px] font-medium transition-colors ${
                    settings.show_kernel_notes
                      ? 'border-[var(--imp-color-primary)] bg-[var(--imp-color-primary)]/12 text-body'
                      : 'border-hair bg-app text-muted hover:text-body'
                  }`}
                >
                  Facts {settings.show_kernel_notes ? 'ON' : 'OFF'}
                </button>
              </div>

              <span className="hidden sm:inline-flex items-center gap-1 text-[10px] font-mono text-subtle">
                <span>slot:{session.slotId}</span>
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* Embedded Local PTY Terminal Drawer (⌘J / /terminal) */}
      {terminalOpen && (
        <div className="h-56 sm:h-64 border-t border-hair bg-panel flex flex-col shrink-0">
          <div className="px-3 py-1 border-b border-hair flex items-center justify-between text-[11px] bg-app">
            <div className="flex items-center gap-2 font-mono text-muted min-w-0">
              <TerminalIcon className="h-3.5 w-3.5 text-primary shrink-0" />
              <span className="text-body font-semibold shrink-0">
                {isRu ? 'Терминал сессии' : 'Session Shell'}
              </span>
              {session.project?.path && (
                <span className="truncate max-w-[280px] text-[10px]">{session.project.path}</span>
              )}
            </div>
            <button
              type="button"
              onClick={() => setTerminalOpen(false)}
              className="p-1 rounded hover:bg-card text-muted hover:text-body"
              title={isRu ? 'Скрыть терминал (⌘J)' : 'Hide terminal (⌘J)'}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="flex-1 min-h-0">
            <TerminalTab
              key={`${session.id}:${session.project?.path || 'default-pty'}`}
              activeSessionId={session.id}
              cwd={session.project?.path}
              fontSize={settings.terminal_font_size}
              scrollback={settings.terminal_scrollback}
              theme={resolvedTheme}
              compact
            />
          </div>
        </div>
      )}
    </div>
  );
};
