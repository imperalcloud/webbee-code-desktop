import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Brain,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Compass,
  FileDiff,
  FolderOpen,
  GitBranch,
  ListChecks,
  Plus,
  Radio,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Square,
  Terminal as TerminalIcon,
  Wrench,
  X,
  XCircle,
  Zap,
} from 'lucide-react';
import { api } from '../../lib/api';
import { invokeCommand, listenEvent } from '../../lib/bridge';
import { UiMarkdown, isPreviewRuntime, useI18n } from '../../lib/ui-helpers';
import { finalEndsRun, finalNotes, guideLine, parseMode, parseProof, proofLines, strictRaised, planItemNote } from '../../lib/proofs';
import { TerminalTab } from '../terminal/TerminalTab';
import {
  filterSlashSuggestions,
  formatCodeHelpMarkdown,
  parseCodeSlashCommand,
} from './codeCommands';
import type {
  AgentEventPayload,
  AgentMode,
  AgentSession,
  AgentTimelineItem,
  DesktopSettings,
  GitStatusInfo,
  LiveTodoItem,
  ModelTier,
  PendingConfirm,
  WorkspaceProject,
} from '../../types';

export interface WebbeeCodeViewProps {
  settings: DesktopSettings;
  resolvedTheme?: 'dark' | 'light';
  activeProject: WorkspaceProject | null;
  onSelectProject: (project: WorkspaceProject | null) => void;
  onUpdateSettings: (patch: Partial<DesktopSettings>) => void;
  onStatusChange?: (status: { running: boolean; waiting: boolean }) => void;
  onActiveSessionChange?: (sessionId: string | null) => void;
  onOpenDev?: () => void;
}

interface CodeSessionTab {
  id: string;
  title: string;
  kind: 'local' | 'remote';
  remoteSessionId?: string;
  repoKey?: string;
  project: WorkspaceProject | null;
  mode: AgentMode;
  modelTier: ModelTier;
  marathon: boolean;
  running: boolean;
  timeline: AgentTimelineItem[];
  todos: LiveTodoItem[];
  pendingConfirm: PendingConfirm | null;
  usage: { tokens: number; credits: number };
  activeRunId: string | null;
  /** This turn's proof mode as the Guide last set it (the strict line is said once per turn). */
  proofMode?: string;
}

const MODE_ORDER: AgentMode[] = ['default', 'plan', 'autopilot'];

const TIER_OPTIONS: Array<{ value: ModelTier; label: string; hintEn: string; hintRu: string }> = [
  { value: '', label: 'Auto', hintEn: 'Adaptive routing', hintRu: 'Автовыбор модели' },
  { value: 'webbeesmart', label: 'WebbeeSmart', hintEn: 'Fast & balanced', hintRu: 'Быстрая и точная' },
  { value: 'supersmart', label: 'SuperSmart', hintEn: 'Deep reasoning', hintRu: 'Глубокий анализ' },
  { value: 'ultrasmart', label: 'UltraSmart', hintEn: 'Max intelligence', hintRu: 'Максимум интеллекта' },
];

function createLocalTab(
  index: number,
  settings: DesktopSettings,
  project: WorkspaceProject | null
): CodeSessionTab {
  return {
    id: `code_tab_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    title: project ? project.name : `Session ${index}`,
    kind: 'local',
    project,
    mode: settings.default_agent_mode || 'default',
    modelTier: settings.default_model_tier || '',
    marathon: settings.marathon_mode ?? true,
    running: false,
    timeline: [],
    todos: [],
    pendingConfirm: null,
    usage: { tokens: 0, credits: 0 },
    activeRunId: null,
  };
}

export const WebbeeCodeView: React.FC<WebbeeCodeViewProps> = ({
  settings,
  resolvedTheme = 'dark',
  activeProject,
  onSelectProject,
  onUpdateSettings,
  onStatusChange,
  onActiveSessionChange,
  onOpenDev,
}) => {
  const { t, locale } = useI18n();
  const isRu = locale === 'ru';

  const [tabs, setTabs] = useState<CodeSessionTab[]>(() => [
    createLocalTab(1, settings, activeProject),
  ]);
  const [activeTabId, setActiveTabId] = useState<string>(() => tabs[0]?.id || '');
  const [prompt, setPrompt] = useState('');
  const [connectedSessions, setConnectedSessions] = useState<AgentSession[]>([]);
  const [loadingSessions, setLoadingSessions] = useState(false);
  const [sessionsMenuOpen, setSessionsMenuOpen] = useState(false);
  const [todosOpen, setTodosOpen] = useState(true);
  const [terminalOpen, setTerminalOpen] = useState(false);
  const [gitDiffPanel, setGitDiffPanel] = useState<{ status: GitStatusInfo | null; diff: string } | null>(null);
  const [loadingDiff, setLoadingDiff] = useState(false);
  const [expandedThinking, setExpandedThinking] = useState<Record<string, boolean>>({});
  const [expandedTools, setExpandedTools] = useState<Record<string, boolean>>({});

  const bottomRef = useRef<HTMLDivElement>(null);
  const sessionsMenuRef = useRef<HTMLDivElement>(null);
  const remoteAbortRef = useRef<Record<string, AbortController>>({});
  const activeTabRef = useRef<string>(activeTabId);
  activeTabRef.current = activeTabId;
  // the agent_event listener is set up once: it reads the tabs and the settings it needs through these
  const tabsRef = useRef<CodeSessionTab[]>(tabs);
  tabsRef.current = tabs;
  const showKernelNotesRef = useRef<boolean>(settings.show_kernel_notes);
  showKernelNotesRef.current = settings.show_kernel_notes;

  const activeTab = useMemo(
    () => tabs.find((item) => item.id === activeTabId) ?? tabs[0],
    [tabs, activeTabId]
  );

  useEffect(() => {
    if (!activeTab) return;
    const anyRunning = tabs.some((tab) => tab.running);
    const anyWaiting = tabs.some((tab) => Boolean(tab.pendingConfirm));
    onStatusChange?.({ running: anyRunning, waiting: anyWaiting });
    onActiveSessionChange?.(activeTab.remoteSessionId || activeTab.activeRunId || activeTab.id);
  }, [tabs, activeTab, onStatusChange, onActiveSessionChange]);

  useEffect(() => {
    if (!activeProject) return;
    setTabs((prev) =>
      prev.map((tab) =>
        tab.id === activeTabId && tab.kind === 'local' && !tab.project
          ? { ...tab, project: activeProject, title: activeProject.name }
          : tab
      )
    );
  }, [activeProject, activeTabId]);

  const loadConnectedSessions = useCallback(async () => {
    if (isPreviewRuntime()) {
      setConnectedSessions([]);
      return;
    }
    setLoadingSessions(true);
    try {
      const list = await api.getActiveSessions();
      if (Array.isArray(list)) {
        setConnectedSessions(
          list.map((s) => ({
            id: s.id,
            title: s.title || s.repo_key || s.id,
            slot_id: s.slot_id,
            repo_key: s.repo_key,
            status: 'active',
          }))
        );
      }
    } catch {
      setConnectedSessions([]);
    } finally {
      setLoadingSessions(false);
    }
  }, []);

  useEffect(() => {
    void loadConnectedSessions();
  }, [loadConnectedSessions]);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (sessionsMenuRef.current && !sessionsMenuRef.current.contains(e.target as Node)) {
        setSessionsMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [activeTab?.timeline.length, activeTab?.pendingConfirm?.req_id]);

  // Listen to native Rust agent_event stream and route to matching tab by run_id
  useEffect(() => {
    let unlisten: (() => void) | null = null;
    let disposed = false;

    listenEvent<AgentEventPayload>('agent_event', (evt) => {
      if (disposed || !evt) return;
      const now = Date.now();
      const makeId = (prefix: string) =>
        `${prefix}_${now}_${Math.random().toString(36).slice(2, 7)}`;

      // gap 3: a kernel turn of this idle session waits for this window (an open confirm or tool dispatch) -- open its
      // stream now, once; a running tab is already reading it (terminal: steer.py attach_turn)
      if (evt.kind === 'attach_hint') {
        const tab = tabsRef.current.find((item) => item.activeRunId && item.activeRunId === evt.run_id);
        if (!tab || tab.running || !evt.attach) return;
        setTabs((prev) => prev.map((item) => (item.id === tab.id
          ? { ...item, running: true, timeline: [...item.timeline, { id: makeId('attach'), kind: 'note', text: t('machine.attached'), timestamp: now }] }
          : item)));
        invokeCommand('attach_agent_session', {
          request: {
            session_id: tab.activeRunId,
            workspace_root: tab.project?.path || null,
            mode: tab.mode,
            marathon: tab.marathon,
            last_id: evt.attach.last_id || null,
            task_id: evt.attach.task_id || null,
          },
        }).catch((err) => {
          setTabs((prev) => prev.map((item) => (item.id === tab.id
            ? { ...item, running: false, timeline: [...item.timeline, { id: makeId('err'), kind: 'error', text: `${t('machine.err_start_task')} ${err instanceof Error ? err.message : String(err)}`, timestamp: Date.now() }] }
            : item)));
        });
        return;
      }

      setTabs((prev) => {
        const targetIdx = evt.run_id
          ? prev.findIndex((tItem) => tItem.activeRunId === evt.run_id)
          : prev.findIndex((tItem) => tItem.id === activeTabRef.current);
        if (targetIdx < 0) return prev;

        const target = prev[targetIdx];
        let next = target;

        switch (evt.kind) {
          case 'session_started':
            next = { ...target, running: true, proofMode: '' };
            break;
          case 'thinking':
            if (evt.text) {
              next = {
                ...target,
                timeline: [
                  ...target.timeline,
                  { id: makeId('think'), kind: 'thinking', text: evt.text, timestamp: now },
                ],
              };
            }
            break;
          case 'answer_delta':
            if (evt.text) {
              const last = target.timeline[target.timeline.length - 1];
              const timeline =
                last && last.kind === 'assistant'
                  ? [...target.timeline.slice(0, -1), { ...last, text: (last.text || '') + evt.text, streaming: true }]
                  : [...target.timeline, { id: makeId('asst'), kind: 'assistant' as const, text: evt.text, timestamp: now, streaming: true }];
              next = { ...target, timeline };
            }
            break;
          case 'final': {
            const last = target.timeline[target.timeline.length - 1];
            const answered = evt.text
              ? last && last.kind === 'assistant'
                ? [...target.timeline.slice(0, -1), { ...last, text: evt.text, streaming: false }]
                : [...target.timeline, { id: makeId('final'), kind: 'assistant' as const, text: evt.text, timestamp: now, streaming: false }]
              : target.timeline.map((m) => (m.streaming ? { ...m, streaming: false } : m));
            // gap 4: who answered, whether it waits for the person, the proof, the kernel's notes when turned on
            const notes = finalNotes(evt, showKernelNotesRef.current, {
              guide: t('machine.guide'), waiting: t('machine.waiting_reply'), kernel: t('machine.kernel_notes'),
            });
            const timeline = notes.length
              ? [...answered, { id: makeId('proof'), kind: 'note' as const, text: notes.join('\n'), timestamp: now }]
              : answered;
            // a milestone final of a long run keeps it running (spec v1 §D: one end rule, the Rust side's)
            next = finalEndsRun(evt as Record<string, unknown>)
              ? { ...target, timeline, running: false, pendingConfirm: null, proofMode: '' }
              : { ...target, timeline };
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
            // said once per turn, when it turns strict, with the Guide's reason (terminal: proof_mode_changed)
            const line = `· ${t('machine.proof_mode_strict')}${evt.reason ? ` -- ${evt.reason}` : ''}`;
            next = strictRaised(target.proofMode, evt.mode)
              ? { ...target, proofMode: parseMode(evt.mode), timeline: [...target.timeline, { id: makeId('pmode'), kind: 'note', text: line, timestamp: now }] }
              : { ...target, proofMode: parseMode(evt.mode) };
            break;
          }
          case 'confirm_dismissed':
            // gap 1: the confirm was answered on another surface -- the card goes, a quiet note says why
            if (target.pendingConfirm && (!evt.req_id || evt.req_id === target.pendingConfirm.req_id)) {
              next = {
                ...target,
                pendingConfirm: null,
                timeline: [...target.timeline, { id: makeId('dismiss'), kind: 'note', text: `· ${t('machine.confirm_dismissed')}`, timestamp: now }],
              };
            }
            break;
          case 'late_answer':
            if (evt.text) {
              const proof = proofLines(parseProof(evt.proof), evt.proof_mode);
              next = {
                ...target,
                timeline: [
                  ...target.timeline,
                  { id: makeId('late'), kind: 'note', text: `↺ ${t('machine.late_answer')}`, timestamp: now },
                  { id: makeId('late_a'), kind: 'assistant', text: evt.text, timestamp: now, streaming: false },
                  ...(proof.length ? [{ id: makeId('late_p'), kind: 'note' as const, text: proof.join('\n'), timestamp: now }] : []),
                ],
              };
            }
            break;
          case 'tool_start':
            next = {
              ...target,
              timeline: [
                ...target.timeline,
                {
                  id: evt.req_id || makeId('tool'),
                  kind: 'tool',
                  tool: evt.tool || 'tool',
                  args: evt.args,
                  timestamp: now,
                },
              ],
            };
            break;
          case 'tool_result': {
            const idx = evt.req_id ? target.timeline.findIndex((i) => i.id === evt.req_id) : -1;
            const timeline =
              idx >= 0
                ? target.timeline.map((item, i) =>
                    i === idx ? { ...item, ok: evt.ok, summary: evt.summary, diff: evt.diff } : item
                  )
                : [
                    ...target.timeline,
                    {
                      id: evt.req_id || makeId('tool_res'),
                      kind: 'tool' as const,
                      tool: evt.tool || 'tool',
                      ok: evt.ok,
                      summary: evt.summary,
                      diff: evt.diff,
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
              next = { ...target, todos: evt.todos };
            }
            break;
          case 'usage':
            next = {
              ...target,
              usage: { tokens: evt.tokens ?? target.usage.tokens, credits: evt.credits ?? target.usage.credits },
            };
            break;
          case 'note':
            if (evt.text) {
              next = {
                ...target,
                timeline: [...target.timeline, { id: makeId('note'), kind: 'note', text: evt.text, timestamp: now }],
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
  }, [t]);

  const updateTab = useCallback((tabId: string, updater: (tab: CodeSessionTab) => CodeSessionTab) => {
    setTabs((prev) => prev.map((item) => (item.id === tabId ? updater(item) : item)));
  }, []);

  const handleNewLocalTab = useCallback(() => {
    const nextTab = createLocalTab(tabs.length + 1, settings, activeProject);
    setTabs((prev) => [...prev, nextTab]);
    setActiveTabId(nextTab.id);
  }, [tabs.length, settings, activeProject]);

  const appendTabNote = useCallback(
    (tabId: string, text: string, kind: 'note' | 'assistant' | 'error' = 'note') => {
      updateTab(tabId, (tab) => ({
        ...tab,
        timeline: [
          ...tab.timeline,
          { id: `${kind}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, kind, text, timestamp: Date.now() },
        ],
      }));
    },
    [updateTab]
  );

  const handleLoadGitDiff = useCallback(
    async (projectOverride?: WorkspaceProject | null) => {
      const proj = projectOverride ?? activeTab?.project ?? activeProject;
      if (!proj?.path) {
        if (activeTab) {
          appendTabNote(
            activeTab.id,
            isRu
              ? 'Сначала выберите локальную папку проекта, чтобы посмотреть Git Diff.'
              : 'Pick a local project folder first to inspect Git Diff.',
            'note'
          );
        }
        return;
      }
      setLoadingDiff(true);
      try {
        const [status, diff] = await Promise.all([
          invokeCommand<GitStatusInfo>('git_status', { root: proj.path }).catch(() => null),
          invokeCommand<string>('git_diff', { root: proj.path }).catch(() => ''),
        ]);
        setGitDiffPanel({ status, diff: typeof diff === 'string' ? diff : '' });
      } catch (err) {
        if (activeTab) {
          appendTabNote(
            activeTab.id,
            `${t('machine.err_git_diff')} ${err instanceof Error ? err.message : String(err)}`,
            'error'
          );
        }
      } finally {
        setLoadingDiff(false);
      }
    },
    [activeTab, activeProject, appendTabNote, isRu, t]
  );

  const slashSuggestions = useMemo(() => filterSlashSuggestions(prompt), [prompt]);

  const handleAttachRemoteSession = (sess: AgentSession) => {
    setSessionsMenuOpen(false);
    const existing = tabs.find((item) => item.remoteSessionId === sess.id);
    if (existing) {
      setActiveTabId(existing.id);
      return;
    }
    const newTab: CodeSessionTab = {
      id: `remote_${sess.id}`,
      title: sess.title || sess.repo_key || sess.id,
      kind: 'remote',
      remoteSessionId: sess.id,
      repoKey: sess.repo_key,
      project: activeProject,
      mode: settings.default_agent_mode || 'default',
      modelTier: settings.default_model_tier || '',
      marathon: settings.marathon_mode ?? true,
      running: false,
      timeline: [
        {
          id: `note_${Date.now()}`,
          kind: 'note',
          text: isRu
            ? `Подключено к живой сессии ${sess.title || sess.id}${sess.repo_key ? ` · ${sess.repo_key}` : ''}`
            : `Attached to live session ${sess.title || sess.id}${sess.repo_key ? ` · ${sess.repo_key}` : ''}`,
          timestamp: Date.now(),
        },
      ],
      todos: [],
      pendingConfirm: null,
      usage: { tokens: 0, credits: 0 },
      activeRunId: null,
    };
    setTabs((prev) => [...prev, newTab]);
    setActiveTabId(newTab.id);
  };

  const handleCloseTab = (tabId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    remoteAbortRef.current[tabId]?.abort();
    delete remoteAbortRef.current[tabId];
    // gap 3: a closed tab stops listening for its session's late answers and attach hints
    const closing = tabs.find((item) => item.id === tabId);
    if (closing?.activeRunId) {
      invokeCommand('stop_idle_poller', { session_id: closing.activeRunId }).catch(() => undefined);
    }
    setTabs((prev) => {
      if (prev.length <= 1) {
        const fresh = createLocalTab(1, settings, activeProject);
        setActiveTabId(fresh.id);
        return [fresh];
      }
      const idx = prev.findIndex((item) => item.id === tabId);
      const remaining = prev.filter((item) => item.id !== tabId);
      if (activeTabId === tabId) {
        const fallback = remaining[Math.max(0, idx - 1)] ?? remaining[0];
        if (fallback) setActiveTabId(fallback.id);
      }
      return remaining;
    });
  };

  const handlePickFolderForTab = async () => {
    if (!activeTab) return;
    try {
      const picked = await invokeCommand<string | null>('workspace_pick_folder');
      if (!picked) return;
      const proj = await invokeCommand<WorkspaceProject>('workspace_open_project', { path: picked });
      onSelectProject(proj);
      updateTab(activeTab.id, (tab) => ({
        ...tab,
        project: proj,
        title: tab.kind === 'local' ? proj.name : tab.title,
      }));
    } catch (err) {
      updateTab(activeTab.id, (tab) => ({
        ...tab,
        timeline: [
          ...tab.timeline,
          {
            id: `err_folder_${Date.now()}`,
            kind: 'error',
            text: `${t('machine.err_open_folder')} ${err instanceof Error ? err.message : String(err)}`,
            timestamp: Date.now(),
          },
        ],
      }));
    }
  };

  const handleSend = async (customText?: string) => {
    if (!activeTab) return;
    const text = (customText ?? prompt).trim();
    if (!text) return;

    // Terminal-parity slash commands execute locally even before hitting the agent turn API
    const slashCmd = parseCodeSlashCommand(text);
    if (slashCmd) {
      if (!customText) setPrompt('');
      const tabId = activeTab.id;
      const curProj = activeTab.project || activeProject;
      switch (slashCmd.type) {
        case 'help':
          appendTabNote(tabId, formatCodeHelpMarkdown(isRu), 'assistant');
          return;
        case 'clear':
          updateTab(tabId, (tab) => ({
            ...tab,
            timeline: [],
            todos: [],
            usage: { tokens: 0, credits: 0 },
          }));
          return;
        case 'new':
          handleNewLocalTab();
          return;
        case 'terminal':
          setTerminalOpen((v) => !v);
          return;
        case 'diff':
          void handleLoadGitDiff(curProj);
          return;
        case 'mode':
          if (slashCmd.invalid) {
            appendTabNote(
              tabId,
              isRu
                ? `Неизвестный режим "${slashCmd.invalid}". Доступно: default, plan, autopilot.`
                : `Unknown mode "${slashCmd.invalid}". Valid: default, plan, autopilot.`,
              'error'
            );
          } else if (slashCmd.value) {
            await handleModeChange(slashCmd.value);
            appendTabNote(
              tabId,
              isRu ? `Режим переключён: ${slashCmd.value}` : `Mode switched to: ${slashCmd.value}`
            );
          } else {
            appendTabNote(
              tabId,
              isRu ? `Текущий режим: ${activeTab.mode}` : `Current mode: ${activeTab.mode}`
            );
          }
          return;
        case 'model':
          if (slashCmd.invalid) {
            appendTabNote(
              tabId,
              isRu
                ? `Неизвестный уровень модели "${slashCmd.invalid}". Доступно: auto, webbeesmart, supersmart, ultrasmart.`
                : `Unknown model tier "${slashCmd.invalid}". Valid: auto, webbeesmart, supersmart, ultrasmart.`,
              'error'
            );
          } else if (slashCmd.value !== undefined) {
            await handleTierChange(slashCmd.value);
            appendTabNote(
              tabId,
              isRu
                ? `Модель переключена: ${slashCmd.value || 'Auto'}`
                : `Model tier set to: ${slashCmd.value || 'Auto'}`
            );
          } else {
            appendTabNote(
              tabId,
              isRu
                ? `Текущий уровень модели: ${activeTab.modelTier || 'Auto'}`
                : `Current model tier: ${activeTab.modelTier || 'Auto'}`
            );
          }
          return;
        case 'facts':
          if (slashCmd.invalid) {
            appendTabNote(
              tabId,
              isRu ? 'Использование: /facts [on|off]' : 'Usage: /facts [on|off]',
              'error'
            );
          } else if (typeof slashCmd.value === 'boolean') {
            onUpdateSettings({ show_kernel_notes: slashCmd.value });
            appendTabNote(
              tabId,
              isRu
                ? `Строка фактов ядра: ${slashCmd.value ? 'ВКЛ' : 'ВЫКЛ'}`
                : `Kernel facts line: ${slashCmd.value ? 'ON' : 'OFF'}`
            );
          } else {
            appendTabNote(
              tabId,
              isRu
                ? `Строка фактов ядра сейчас: ${settings.show_kernel_notes ? 'ВКЛ' : 'ВЫКЛ'}`
                : `Kernel facts line is currently: ${settings.show_kernel_notes ? 'ON' : 'OFF'}`
            );
          }
          return;
        case 'marathon':
          if (slashCmd.invalid) {
            appendTabNote(
              tabId,
              isRu ? 'Использование: /marathon [on|off]' : 'Usage: /marathon [on|off]',
              'error'
            );
          } else if (typeof slashCmd.value === 'boolean') {
            updateTab(tabId, (tab) => ({ ...tab, marathon: slashCmd.value! }));
            onUpdateSettings({ marathon_mode: slashCmd.value });
            appendTabNote(
              tabId,
              `Marathon Mode: ${slashCmd.value ? 'ON' : 'OFF'}`
            );
          } else {
            appendTabNote(tabId, `Marathon Mode: ${activeTab.marathon ? 'ON' : 'OFF'}`);
          }
          return;
        case 'rename':
          if (!slashCmd.name) {
            appendTabNote(
              tabId,
              isRu ? 'Использование: /rename <название>' : 'Usage: /rename <name>',
              'error'
            );
          } else {
            updateTab(tabId, (tab) => ({ ...tab, title: slashCmd.name }));
            appendTabNote(
              tabId,
              isRu ? `Вкладка переименована в «${slashCmd.name}»` : `Tab renamed to "${slashCmd.name}"`
            );
          }
          return;
        case 'cost':
          appendTabNote(
            tabId,
            isRu
              ? `Расход этой вкладки: ${activeTab.usage.tokens.toLocaleString()} токенов · ${activeTab.usage.credits} кредитов.`
              : `This tab usage: ${activeTab.usage.tokens.toLocaleString()} tokens · ${activeTab.usage.credits} credits.`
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
            `**Webbee Code Status**`,
            `- **cwd:** \`${curProj?.path || (isRu ? 'не выбрана' : 'not selected')}\``,
            `- **git:** \`${curProj?.git_branch || '-'}\``,
            `- **mode:** \`${activeTab.mode}\` · **tier:** \`${activeTab.modelTier || 'auto'}\` · **marathon:** \`${activeTab.marathon ? 'on' : 'off'}\``,
            `- **facts:** \`${settings.show_kernel_notes ? 'on' : 'off'}\` · **RAM limit:** \`${ramTxt}\``,
            `- **usage:** ${activeTab.usage.tokens.toLocaleString()} tokens · ${activeTab.usage.credits} credits`,
          ];
          appendTabNote(tabId, lines.join('\n'), 'assistant');
          return;
        }
        case 'unknown':
          appendTabNote(
            tabId,
            isRu
              ? `Неизвестная команда ${slashCmd.raw}. Введите /help, чтобы увидеть список команд терминала.`
              : `Unknown command ${slashCmd.raw}. Type /help to see terminal commands.`,
            'error'
          );
          return;
      }
    }

    if (activeTab.running) return;
    if (!customText) setPrompt('');

    const tabId = activeTab.id;
    const now = Date.now();

    updateTab(tabId, (tab) => ({
      ...tab,
      running: true,
      pendingConfirm: null,
      timeline: [
        ...tab.timeline,
        { id: `user_${now}`, kind: 'user', text, timestamp: now },
      ],
    }));

    if (activeTab.kind === 'remote' && activeTab.remoteSessionId) {
      const ctrl = new AbortController();
      remoteAbortRef.current[tabId] = ctrl;
      try {
        await api.streamSessionMessage(activeTab.remoteSessionId, text, {
          signal: ctrl.signal,
          onChunk: (chunk) => {
            if (!chunk) return;
            updateTab(tabId, (tab) => {
              const last = tab.timeline[tab.timeline.length - 1];
              const timeline =
                last && last.kind === 'assistant'
                  ? [...tab.timeline.slice(0, -1), { ...last, text: (last.text || '') + chunk, streaming: true }]
                  : [...tab.timeline, { id: `asst_${Date.now()}`, kind: 'assistant' as const, text: chunk, timestamp: Date.now(), streaming: true }];
              return { ...tab, timeline };
            });
          },
          onDone: () => {
            updateTab(tabId, (tab) => ({
              ...tab,
              running: false,
              timeline: tab.timeline.map((m) => (m.streaming ? { ...m, streaming: false } : m)),
            }));
          },
          onError: (err) => {
            updateTab(tabId, (tab) => ({
              ...tab,
              running: false,
              timeline: [
                ...tab.timeline,
                { id: `err_${Date.now()}`, kind: 'error', text: err.message, timestamp: Date.now() },
              ],
            }));
          },
        });
      } catch {
        updateTab(tabId, (tab) => ({ ...tab, running: false }));
      }
      return;
    }

    const rootPath = activeTab.project?.path || activeProject?.path;
    if (!rootPath) {
      updateTab(tabId, (tab) => ({
        ...tab,
        running: false,
        timeline: [
          ...tab.timeline,
          {
            id: `note_no_folder_${Date.now()}`,
            kind: 'error',
            text: isRu
              ? 'Сначала выберите папку проекта для локальной сессии Webbee Code.'
              : 'Select a project folder first to run a local Webbee Code session.',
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
          mode: activeTab.mode,
          model_tier: activeTab.modelTier || null,
          marathon: activeTab.marathon,
          kernel_notes: settings.show_kernel_notes,
        },
      });
      const fullRunId = String(res.session_id || res.run_id || '').trim() || null;
      updateTab(tabId, (tab) => ({ ...tab, activeRunId: fullRunId }));
      if (fullRunId) onActiveSessionChange?.(fullRunId);
    } catch (err) {
      updateTab(tabId, (tab) => ({
        ...tab,
        running: false,
        timeline: [
          ...tab.timeline,
          {
            id: `err_turn_${Date.now()}`,
            kind: 'error',
            text: `${t('machine.err_start_task')} ${err instanceof Error ? err.message : String(err)}`,
            timestamp: Date.now(),
          },
        ],
      }));
    }
  };

  const handleStop = async () => {
    if (!activeTab) return;
    if (activeTab.kind === 'remote') {
      remoteAbortRef.current[activeTab.id]?.abort();
      updateTab(activeTab.id, (tab) => ({ ...tab, running: false }));
      return;
    }
    try {
      await invokeCommand('stop_agent_turn', { run_id: activeTab.activeRunId });
    } catch {
      // ignore
    } finally {
      updateTab(activeTab.id, (tab) => ({ ...tab, running: false, pendingConfirm: null }));
    }
  };

  const handleRespondConfirm = async (reply: 'yes' | 'no') => {
    if (!activeTab?.pendingConfirm) return;
    const reqId = activeTab.pendingConfirm.req_id;
    const runId = activeTab.activeRunId;
    updateTab(activeTab.id, (tab) => ({ ...tab, pendingConfirm: null }));
    try {
      await invokeCommand('respond_agent_confirm', {
        run_id: runId,
        req_id: reqId,
        reply,
      });
    } catch (err) {
      updateTab(activeTab.id, (tab) => ({
        ...tab,
        timeline: [
          ...tab.timeline,
          {
            id: `err_confirm_${Date.now()}`,
            kind: 'error',
            text: `${t('machine.err_confirm')} ${err instanceof Error ? err.message : String(err)}`,
            timestamp: Date.now(),
          },
        ],
      }));
    }
  };

  const handleModeChange = async (mode: AgentMode) => {
    if (!activeTab) return;
    updateTab(activeTab.id, (tab) => ({ ...tab, mode }));
    onUpdateSettings({ default_agent_mode: mode });
    if (activeTab.running && activeTab.activeRunId) {
      await invokeCommand('set_agent_mode', { run_id: activeTab.activeRunId, mode }).catch(() => {});
    }
  };

  const handleTierChange = async (tier: ModelTier) => {
    if (!activeTab) return;
    updateTab(activeTab.id, (tab) => ({ ...tab, modelTier: tier }));
    onUpdateSettings({ default_model_tier: tier });
    if (activeTab.running && activeTab.activeRunId) {
      await invokeCommand('set_agent_tier', { run_id: activeTab.activeRunId, tier }).catch(() => {});
    }
  };

  const handleMarathonToggle = () => {
    if (!activeTab) return;
    const next = !activeTab.marathon;
    updateTab(activeTab.id, (tab) => ({ ...tab, marathon: next }));
    onUpdateSettings({ marathon_mode: next });
  };

  // Terminal-parity keyboard shortcuts inside Webbee Code (Ctrl+T new tab, Ctrl+B cycle tier, Cmd/Ctrl+J toggle PTY)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'j') {
        e.preventDefault();
        setTerminalOpen((v) => !v);
        return;
      }
      if (e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 't') {
        e.preventDefault();
        handleNewLocalTab();
        return;
      }
      if (e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'b') {
        if (!activeTab) return;
        e.preventDefault();
        const tierOrder: ModelTier[] = ['', 'webbeesmart', 'supersmart', 'ultrasmart'];
        const nextTier = tierOrder[(tierOrder.indexOf(activeTab.modelTier) + 1) % tierOrder.length];
        void handleTierChange(nextTier);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeTab, handleNewLocalTab]);

  if (!activeTab) return null;

  const currentProject = activeTab.project || activeProject;
  const completedTodos = activeTab.todos.filter((item) => item.status === 'completed').length;

  const modeMeta: Record<AgentMode, { label: string; desc: string; icon: React.ReactNode }> = {
    default: {
      label: t('chat.mode_default'),
      desc: t('chat.mode_default_desc'),
      icon: <ShieldCheck className="h-3.5 w-3.5" />,
    },
    plan: {
      label: t('chat.mode_plan'),
      desc: t('chat.mode_plan_desc'),
      icon: <Compass className="h-3.5 w-3.5" />,
    },
    autopilot: {
      label: t('chat.mode_autopilot'),
      desc: t('chat.mode_autopilot_desc'),
      icon: <Zap className="h-3.5 w-3.5" />,
    },
  };

  return (
    <div className="flex flex-col h-full w-full bg-app overflow-hidden" data-testid="webbee-code-view">
      {/* Webbee Code Tab Bar */}
      <div className="px-3 sm:px-4 h-11 border-b border-hair bg-panel flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-1.5 min-w-0 overflow-x-auto no-scrollbar">
          {tabs.map((tab) => {
            const isActive = tab.id === activeTab.id;
            return (
              <div
                key={tab.id}
                role="tab"
                tabIndex={0}
                aria-selected={isActive}
                onClick={() => setActiveTabId(tab.id)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    setActiveTabId(tab.id);
                  }
                }}
                className={`group inline-flex items-center gap-2 px-2.5 py-1.5 rounded-lg border text-xs cursor-pointer transition-colors shrink-0 max-w-[210px] ${
                  isActive
                    ? 'bg-app border-[var(--imp-color-primary)]/45 text-body font-semibold shadow-xs'
                    : 'bg-transparent border-transparent text-muted hover:text-body hover:bg-card/60'
                }`}
              >
                <span
                  className={`status-dot ${
                    tab.pendingConfirm
                      ? 'status-dot-wait'
                      : tab.running
                        ? 'status-dot-work'
                        : 'status-dot-idle'
                  }`}
                />
                {tab.kind === 'remote' ? (
                  <Radio className="h-3 w-3 text-primary shrink-0" />
                ) : (
                  <TerminalIcon className="h-3 w-3 text-primary shrink-0" />
                )}
                <span className="truncate">{tab.title}</span>
                <button
                  type="button"
                  onClick={(e) => handleCloseTab(tab.id, e)}
                  aria-label={t('machine.close_tab')}
                  className="p-0.5 rounded text-muted hover:text-body hover:bg-card opacity-60 group-hover:opacity-100 transition-opacity"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            );
          })}

          <button
            type="button"
            onClick={handleNewLocalTab}
            className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg border border-hair bg-app hover:border-[var(--imp-color-primary)] text-[11px] font-medium text-body transition-colors shrink-0"
            title={isRu ? 'Новая вкладка сессии' : 'New session tab'}
          >
            <Plus className="h-3.5 w-3.5 text-primary" />
            <span className="hidden sm:inline">{isRu ? 'Сессия' : 'Session'}</span>
          </button>

          {/* Connected Sessions Dropdown */}
          <div className="relative shrink-0" ref={sessionsMenuRef}>
            <button
              type="button"
              onClick={() => {
                setSessionsMenuOpen((v) => !v);
                if (!sessionsMenuOpen) void loadConnectedSessions();
              }}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-hair bg-app hover:border-[var(--imp-color-primary)] text-[11px] font-medium text-muted hover:text-body transition-colors"
              title={isRu ? 'Подключённые сессии' : 'Connected sessions'}
            >
              <Radio className="h-3 w-3 text-primary" />
              <span className="hidden md:inline">{isRu ? 'Подключённые' : 'Connected'}</span>
              <span className="text-[10px] font-mono px-1 rounded bg-panel text-body">
                {connectedSessions.length}
              </span>
              <ChevronDown className="h-3 w-3" />
            </button>

            {sessionsMenuOpen && (
              <div className="absolute left-0 top-full mt-1.5 w-72 rounded-xl border border-hair bg-panel shadow-xl z-30 p-2 flex flex-col gap-1">
                <div className="flex items-center justify-between px-2 py-1 text-[11px] font-semibold text-body border-b border-hair">
                  <span>{isRu ? 'Активные сессии Webbee' : 'Active Webbee Sessions'}</span>
                  <button
                    type="button"
                    onClick={() => void loadConnectedSessions()}
                    disabled={loadingSessions}
                    className="p-1 rounded hover:bg-card text-muted hover:text-body"
                  >
                    <RefreshCw className={`h-3 w-3 ${loadingSessions ? 'animate-spin' : ''}`} />
                  </button>
                </div>
                {connectedSessions.length === 0 ? (
                  <div className="px-2 py-3 text-[11px] text-muted text-center">
                    {isRu ? 'Нет активных удалённых сессий' : 'No active remote sessions'}
                  </div>
                ) : (
                  connectedSessions.map((sess) => (
                    <button
                      key={sess.id}
                      type="button"
                      onClick={() => handleAttachRemoteSession(sess)}
                      className="w-full text-left px-2.5 py-2 rounded-lg hover:bg-card flex items-center justify-between gap-2 transition-colors"
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-medium text-body truncate">{sess.title}</div>
                        <div className="text-[10px] font-mono text-muted truncate">
                          {sess.repo_key || sess.id}
                        </div>
                      </div>
                      <span className="status-dot status-dot-work shrink-0" />
                    </button>
                  ))
                )}
              </div>
            )}
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {currentProject && (
            <button
              type="button"
              onClick={() => {
                if (gitDiffPanel) {
                  setGitDiffPanel(null);
                } else {
                  void handleLoadGitDiff();
                }
              }}
              disabled={loadingDiff}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-[11px] font-medium transition-colors ${
                gitDiffPanel
                  ? 'border-[var(--imp-color-primary)] bg-[var(--imp-color-primary)]/12 text-body'
                  : 'border-hair bg-app hover:border-[var(--imp-color-primary)] text-muted hover:text-body'
              }`}
              title={isRu ? 'Показать git status и diff (/diff)' : 'Inspect git status & diff (/diff)'}
            >
              <FileDiff className="h-3 w-3 text-primary" />
              <span className="hidden sm:inline">{loadingDiff ? '...' : 'Diff'}</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setTerminalOpen((v) => !v)}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-[11px] font-medium transition-colors ${
              terminalOpen
                ? 'border-[var(--imp-color-primary)] bg-[var(--imp-color-primary)]/12 text-body'
                : 'border-hair bg-app hover:border-[var(--imp-color-primary)] text-muted hover:text-body'
            }`}
            title={isRu ? 'Встроенный PTY-терминал (⌘J / /terminal)' : 'Toggle embedded PTY shell (⌘J / /terminal)'}
          >
            <TerminalIcon className="h-3 w-3 text-primary" />
            <span className="hidden sm:inline">{isRu ? 'Терминал' : 'Shell'}</span>
          </button>
          {onOpenDev && (
            <button
              type="button"
              onClick={onOpenDev}
              className="hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-hair bg-app hover:border-[var(--imp-color-primary)] text-[11px] font-medium text-muted hover:text-body transition-colors"
            >
              <FolderOpen className="h-3 w-3 text-primary" />
              <span>Dev</span>
            </button>
          )}
          <button
            type="button"
            onClick={() =>
              updateTab(activeTab.id, (tab) => ({
                ...tab,
                timeline: [],
                todos: [],
                usage: { tokens: 0, credits: 0 },
              }))
            }
            disabled={activeTab.running || activeTab.timeline.length === 0}
            className="p-1.5 rounded-lg text-muted hover:text-body hover:bg-card disabled:opacity-40 transition-colors"
            title={t('machine.new_local_chat')}
          >
            <RotateCcw className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Project & Session Info Strip */}
      <div className="px-4 py-2 border-b border-hair bg-app/70 flex flex-wrap items-center justify-between gap-2 shrink-0 text-[11px]">
        <div className="flex items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={handlePickFolderForTab}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-hair bg-panel hover:border-[var(--imp-color-primary)] text-body transition-colors min-w-0"
          >
            <FolderOpen className="h-3.5 w-3.5 text-primary shrink-0" />
            <span className="font-mono truncate max-w-[300px]">
              {currentProject ? currentProject.path : t('machine.pick_local_folder')}
            </span>
          </button>

          {currentProject?.git_branch && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-panel border border-hair font-mono text-[10px] text-muted">
              <GitBranch className="h-3 w-3 text-primary" />
              <span>{currentProject.git_branch}</span>
            </span>
          )}

          {activeTab.kind === 'remote' && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[var(--imp-color-primary)]/12 border border-[var(--imp-color-primary)]/30 font-mono text-[10px] text-primary">
              <Radio className="h-2.5 w-2.5" />
              <span>{activeTab.remoteSessionId}</span>
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 text-[11px] font-mono text-muted">
          {(activeTab.usage.tokens > 0 || activeTab.usage.credits > 0) && (
            <span className="px-2 py-0.5 rounded bg-panel border border-hair">
              {activeTab.usage.tokens.toLocaleString()} tok
            </span>
          )}
          <span className="inline-flex items-center gap-1.5">
            <span
              className={`status-dot ${
                activeTab.pendingConfirm
                  ? 'status-dot-wait'
                  : activeTab.running
                    ? 'status-dot-work'
                    : 'status-dot-idle'
              }`}
            />
            <span>
              {activeTab.pendingConfirm
                ? t('app.status_waiting')
                : activeTab.running
                  ? t('app.status_working')
                  : t('app.status_ready')}
            </span>
          </span>
        </div>
      </div>

      {/* Collapsible Git Status & Diff Panel (/diff) */}
      {gitDiffPanel && (
        <div className="border-b border-hair bg-panel/90 shrink-0 max-h-[260px] flex flex-col">
          <div className="px-4 py-1.5 border-b border-hair flex items-center justify-between gap-2 text-[11px]">
            <div className="flex items-center gap-2 min-w-0">
              <FileDiff className="h-3.5 w-3.5 text-primary shrink-0" />
              <span className="font-semibold text-body truncate">
                {gitDiffPanel.status?.branch ? `git diff · ${gitDiffPanel.status.branch}` : 'git diff'}
              </span>
              <span className="font-mono text-[10px] text-muted">
                {(gitDiffPanel.status?.entries?.length ?? 0) > 0
                  ? `${gitDiffPanel.status?.entries?.length ?? 0} ${isRu ? 'изм.' : 'changed'}`
                  : isRu
                    ? 'чисто'
                    : 'clean'}
              </span>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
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
          <pre className="p-3 text-[11px] font-mono leading-relaxed overflow-auto text-body whitespace-pre-wrap">
            {gitDiffPanel.diff.trim()
              ? gitDiffPanel.diff
              : (gitDiffPanel.status?.entries?.length ?? 0) > 0
                ? (gitDiffPanel.status?.entries ?? []).map((e) => `${e.code} ${e.path}`).join('\n')
                : isRu
                  ? 'Рабочее дерево чисто — незакоммиченных изменений нет.'
                  : 'Working tree clean — no uncommitted changes.'}
          </pre>
        </div>
      )}

      {/* Live Execution Plan (Todo List) */}
      {activeTab.todos.length > 0 && (
        <div className="border-b border-hair bg-panel/60 shrink-0">
          <div className="max-w-4xl mx-auto">
            <button
              type="button"
              onClick={() => setTodosOpen((v) => !v)}
              className="w-full px-4 py-2 flex items-center justify-between text-xs hover:bg-card/40 transition-colors"
            >
              <span className="inline-flex items-center gap-2 font-medium text-body">
                <ListChecks className="h-3.5 w-3.5 text-primary" />
                <span>{t('machine.plan_title')}</span>
              </span>
              <span className="inline-flex items-center gap-2 font-mono text-[11px] text-muted">
                <span>
                  {completedTodos}/{activeTab.todos.length}
                </span>
                {todosOpen ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
              </span>
            </button>
            {todosOpen && (
              <div className="px-4 pb-2.5 flex flex-col gap-1 max-h-36 overflow-y-auto">
                {activeTab.todos.map((item) => (
                  <div key={item.n} className="flex items-start gap-2 text-xs text-body">
                    <span
                      className={`mt-1.5 status-dot ${
                        item.status === 'completed'
                          ? 'status-dot-work'
                          : item.status === 'in_progress'
                            ? 'status-dot-wait'
                            : item.status === 'blocked'
                              ? 'status-dot-fail'
                              : 'status-dot-idle'
                      }`}
                    />
                    <span className={item.status === 'completed' ? 'line-through text-muted' : 'text-body'}>
                      {item.content}
                      {planItemNote(item) && (
                      <span className="text-muted"> · {planItemNote(item)}</span>
                    )}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Main Webbee Code Stream */}
      <div className="flex-1 overflow-y-auto px-3 sm:px-6 py-4">
        <div className="max-w-4xl mx-auto flex flex-col gap-3">
          {activeTab.timeline.length === 0 ? (
            <div className="py-12 flex flex-col items-center text-center gap-4">
              <div className="h-12 w-12 rounded-2xl bg-[var(--imp-color-primary)]/14 border border-[var(--imp-color-primary)]/30 flex items-center justify-center text-primary">
                <Sparkles className="h-6 w-6" />
              </div>
              <div className="max-w-md">
                <h2 className="text-base font-semibold text-body">Webbee Code</h2>
                <p className="text-xs text-muted mt-1.5 leading-relaxed">
                  {isRu
                    ? 'Единый экран кодинг-агента: открывайте несколько вкладок сессий, подключайтесь к активным сессиям, переключайте режим и модель прямо в панели управления.'
                    : 'Dedicated coding agent workspace: open session tabs, attach to connected sessions, switch execution mode and model tier.'}
                </p>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 w-full max-w-xl mt-2">
                {(['machine.quick_1', 'machine.quick_2', 'machine.quick_3', 'machine.quick_4'] as const).map(
                  (qKey) => {
                    const qText = t(qKey);
                    return (
                      <button
                        key={qKey}
                        type="button"
                        onClick={() => void handleSend(qText)}
                        disabled={activeTab.running}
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
            activeTab.timeline.map((item) => {
              if (item.kind === 'user') {
                return (
                  <div
                    key={item.id}
                    className="self-end max-w-[85%] rounded-2xl rounded-br-sm px-4 py-2.5 bg-[var(--imp-color-primary)]/14 border border-[var(--imp-color-primary)]/30 text-xs text-body leading-relaxed"
                  >
                    <div className="whitespace-pre-wrap">{item.text}</div>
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
                      {isOpen ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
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
                    <div className="font-semibold text-[var(--imp-color-danger)] mb-0.5">{t('machine.error')}</div>
                    <div className="whitespace-pre-wrap">{item.text}</div>
                  </div>
                );
              }
              if (item.kind === 'guide') {
                // the Guide's own voice: its star and the kit accent, plain text -- never a log's gray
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
                  className="rounded-2xl rounded-bl-sm border border-hair bg-panel px-4 py-3 text-xs text-body leading-relaxed"
                >
                  <UiMarkdown content={item.text ?? ''} />
                </div>
              );
            })
          )}

          {activeTab.pendingConfirm && (
            <div className="rounded-2xl border-2 border-[var(--imp-color-warning)]/60 bg-panel p-4 flex flex-col gap-3 shadow-lg">
              <div className="flex items-center gap-2">
                <ShieldAlert className="h-4 w-4 text-[var(--imp-color-warning)] shrink-0" />
                <div className="text-xs font-semibold text-body">
                  {t('chat.confirm_title')} · <code className="font-mono">{activeTab.pendingConfirm.tool}</code>
                </div>
              </div>
              <p className="text-xs text-muted leading-relaxed">
                {activeTab.pendingConfirm.summary || t('machine.confirm_desc')}
              </p>
              {activeTab.pendingConfirm.args && (
                <pre className="p-2.5 rounded-lg bg-app border border-hair text-[11px] font-mono text-body overflow-x-auto max-h-36">
                  {JSON.stringify(activeTab.pendingConfirm.args, null, 2)}
                </pre>
              )}
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleRespondConfirm('yes')}
                  className="flex-1 px-3 py-2 rounded-lg bg-primary text-[var(--imp-color-text-on-primary)] text-xs font-semibold hover:opacity-90"
                >
                  {t('chat.confirm_allow')}
                </button>
                <button
                  type="button"
                  onClick={() => void handleRespondConfirm('no')}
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

      {/* Webbee Code Composer + Slash Autocomplete + Mode & Model Bar */}
      <div className="px-3 sm:px-6 pb-3 pt-2 bg-app shrink-0">
        <div className="max-w-4xl mx-auto relative">
          {slashSuggestions.length > 0 && (
            <div className="absolute bottom-full left-0 right-0 mb-1.5 rounded-xl border border-hair bg-panel shadow-xl p-1.5 z-30 max-h-56 overflow-y-auto">
              <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-muted flex items-center gap-1.5">
                <SlidersHorizontal className="h-3 w-3 text-primary" />
                <span>{isRu ? 'Команды терминала Webbee Code' : 'Webbee Code Terminal Commands'}</span>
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

          <div className="rounded-2xl border border-hair bg-panel shadow-lg p-3 flex flex-col gap-2.5 focus-within:border-[var(--imp-color-primary)] transition-colors">
            <textarea
              rows={2}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Tab' && !e.shiftKey && slashSuggestions.length > 0) {
                  e.preventDefault();
                  const first = slashSuggestions[0];
                  setPrompt(first.usage.includes(' ') ? `${first.cmd} ` : first.cmd);
                  return;
                }
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void handleSend();
                } else if (e.key === 'Tab' && e.shiftKey) {
                  e.preventDefault();
                  const idx = MODE_ORDER.indexOf(activeTab.mode);
                  const nextMode = MODE_ORDER[(idx + 1) % MODE_ORDER.length];
                  void handleModeChange(nextMode);
                }
              }}
              placeholder={
                activeTab.kind === 'remote'
                  ? isRu
                    ? `Отправить сообщение в сессию ${activeTab.title}... (или /help)`
                    : `Send message to session ${activeTab.title}... (or /help)`
                  : currentProject
                    ? `${t('machine.prompt_placeholder')} ${currentProject.name}${t('machine.prompt_suffix')} · /help`
                    : isRu
                      ? 'Выберите папку проекта, введите задачу или /help для команд терминала...'
                      : 'Pick a project folder, enter a task, or type /help for terminal commands...'
              }
              className="w-full bg-transparent text-sm text-body placeholder:text-subtle resize-none focus:outline-none leading-relaxed px-1 max-h-40"
            />

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1.5 border-t border-hair">
              <div className="flex flex-wrap items-center gap-1.5">
                {/* Mode switcher (Shift+Tab) */}
                <div className="inline-flex rounded-lg bg-app border border-hair p-0.5">
                  {MODE_ORDER.map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => void handleModeChange(m)}
                      title={`${modeMeta[m].desc} (Shift+Tab)`}
                      className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium transition-colors ${
                        activeTab.mode === m
                          ? 'bg-primary text-[var(--imp-color-text-on-primary)]'
                          : 'text-muted hover:text-body'
                      }`}
                    >
                      {modeMeta[m].icon}
                      <span>{modeMeta[m].label}</span>
                    </button>
                  ))}
                </div>

                {/* Model tier selector */}
                <select
                  value={activeTab.modelTier}
                  onChange={(e) => void handleTierChange(e.target.value as ModelTier)}
                  aria-label={t('machine.model_tier')}
                  className="bg-app border border-hair rounded-lg px-2.5 py-1 text-[11px] text-body focus:outline-none focus:border-[var(--imp-color-primary)]"
                >
                  {TIER_OPTIONS.map((opt) => (
                    <option key={opt.value || 'auto'} value={opt.value}>
                      {opt.label} · {isRu ? opt.hintRu : opt.hintEn}
                    </option>
                  ))}
                </select>

                {/* Marathon toggle */}
                <button
                  type="button"
                  onClick={handleMarathonToggle}
                  title={t('machine.marathon_title')}
                  className={`px-2.5 py-1 rounded-lg border text-[11px] font-medium transition-colors ${
                    activeTab.marathon
                      ? 'border-[var(--imp-color-primary)] bg-[var(--imp-color-primary)]/12 text-body'
                      : 'border-hair bg-app text-muted hover:text-body'
                  }`}
                >
                  Marathon {activeTab.marathon ? 'ON' : 'OFF'}
                </button>

                {/* Kernel facts toggle (/facts parity) */}
                <button
                  type="button"
                  onClick={() => onUpdateSettings({ show_kernel_notes: !settings.show_kernel_notes })}
                  title={isRu ? 'Показывать строку фактов ядра (/facts)' : 'Show kernel facts line (/facts)'}
                  className={`px-2 py-1 rounded-lg border text-[11px] font-medium transition-colors ${
                    settings.show_kernel_notes
                      ? 'border-[var(--imp-color-primary)] bg-[var(--imp-color-primary)]/12 text-body'
                      : 'border-hair bg-app text-muted hover:text-body'
                  }`}
                >
                  Facts {settings.show_kernel_notes ? 'ON' : 'OFF'}
                </button>
              </div>

              <div className="flex items-center gap-2">
                {activeTab.running ? (
                  <button
                    type="button"
                    onClick={() => void handleStop()}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-[var(--imp-color-danger)] text-[var(--imp-color-text-on-primary)] text-xs font-semibold hover:opacity-90 transition-opacity"
                  >
                    <Square className="h-3 w-3 fill-current" />
                    <span>{t('chat.stop')}</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => void handleSend()}
                    disabled={!prompt.trim()}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-primary text-[var(--imp-color-text-on-primary)] text-xs font-semibold hover:opacity-90 disabled:opacity-40 transition-opacity"
                  >
                    <Send className="h-3.5 w-3.5" />
                    <span>{t('chat.send')}</span>
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Embedded Local PTY Terminal Drawer (⌘J / /terminal) */}
      {terminalOpen && (
        <div className="h-56 sm:h-64 border-t border-hair bg-panel flex flex-col shrink-0">
          <div className="px-3 py-1 border-b border-hair flex items-center justify-between text-[11px] bg-app">
            <div className="flex items-center gap-2 font-mono text-muted">
              <TerminalIcon className="h-3.5 w-3.5 text-primary" />
              <span className="text-body font-semibold">
                {isRu ? 'Встроенный терминал' : 'Embedded Shell'}
              </span>
              {currentProject?.path && (
                <span className="truncate max-w-[260px] text-[10px]">{currentProject.path}</span>
              )}
              {settings.memory_limit_mb && settings.memory_limit_mb > 0 ? (
                <span className="px-1.5 py-0.5 rounded bg-panel border border-hair text-[10px]">
                  RAM ≤ {settings.memory_limit_mb} MB
                </span>
              ) : null}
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
              key={currentProject?.path || 'default-pty'}
              activeSessionId={activeTab.id}
              cwd={currentProject?.path}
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
