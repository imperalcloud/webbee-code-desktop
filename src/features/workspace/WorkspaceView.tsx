import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  PanelLeft,
  Terminal as TerminalIcon,
  ChevronDown,
  ChevronUp,
  GitBranch,
  FolderOpen,
} from 'lucide-react';
import { invokeCommand, listenEvent } from '../../lib/bridge';
import { useI18n } from '../../lib/ui-helpers';
import { finalEndsRun, finalNotes, guideLine, parseMode, parseProof, proofLines, strictRaised } from '../../lib/proofs';
import { nextUsage, spendNote } from '../../lib/usageSplit';
import { FileExplorerPane } from './FileExplorerPane';
import { CodeDiffViewer, OpenFileTab } from './CodeDiffViewer';
import { AgentChatPane } from './AgentChatPane';
import { TerminalTab } from '../terminal/TerminalTab';
import type {
  AgentEventPayload,
  AgentMode,
  AgentTimelineItem,
  AgentUsage,
  DesktopSettings,
  FileReadResult,
  GitStatusInfo,
  LiveTodoItem,
  ModelTier,
  PendingConfirm,
  WorkspaceProject,
} from '../../types';

interface WorkspaceViewProps {
  settings: DesktopSettings;
  resolvedTheme: 'dark' | 'light';
  onUpdateSettings: (patch: Partial<DesktopSettings>) => void;
  onActiveProjectChange?: (project: WorkspaceProject | null) => void;
  onAgentStatusChange?: (status: { running: boolean; waiting: boolean }) => void;
  onActiveSessionChange?: (sessionId: string | null) => void;
}

export const WorkspaceView: React.FC<WorkspaceViewProps> = ({
  settings,
  resolvedTheme,
  onUpdateSettings,
  onActiveProjectChange,
  onAgentStatusChange,
  onActiveSessionChange,
}) => {
  const { t } = useI18n();
  const [projects, setProjects] = useState<WorkspaceProject[]>([]);
  const [activeProject, setActiveProject] = useState<WorkspaceProject | null>(null);
  const [gitStatus, setGitStatus] = useState<GitStatusInfo | null>(null);

  // Layout visibility toggles
  const [showExplorer, setShowExplorer] = useState(true);
  const [showTerminal, setShowTerminal] = useState(true);

  // Open files & diff view
  const [tabs, setTabs] = useState<OpenFileTab[]>([]);
  const [activeTabPath, setActiveTabPath] = useState<string | null>(null);
  const [highlightLine, setHighlightLine] = useState<number | null>(null);
  const [diffView, setDiffView] = useState<{ title: string; content: string; relPath?: string } | null>(null);

  // Native local coding agent state
  const [agentMode, setAgentMode] = useState<AgentMode>(settings.default_agent_mode || 'default');
  const [modelTier, setModelTier] = useState<ModelTier>(settings.default_model_tier || '');
  const [marathon, setMarathon] = useState<boolean>(settings.marathon_mode ?? true);
  const [running, setRunning] = useState(false);
  const [timeline, setTimeline] = useState<AgentTimelineItem[]>([]);
  const [todos, setTodos] = useState<LiveTodoItem[]>([]);
  const [pendingConfirm, setPendingConfirm] = useState<PendingConfirm | null>(null);
  const [usage, setUsage] = useState<AgentUsage>({ tokens: 0, credits: 0 });
  const activeRunIdRef = useRef<string | null>(null);
  // this turn's proof mode (the strict line is said once per turn); the kernel-notes switch as the listener reads it
  const proofModeRef = useRef<string>('');
  const pendingConfirmRef = useRef<PendingConfirm | null>(pendingConfirm);
  pendingConfirmRef.current = pendingConfirm;
  const showKernelNotesRef = useRef<boolean>(settings.show_kernel_notes);
  showKernelNotesRef.current = settings.show_kernel_notes;

  useEffect(() => {
    onActiveProjectChange?.(activeProject);
  }, [activeProject, onActiveProjectChange]);

  useEffect(() => {
    onAgentStatusChange?.({ running, waiting: Boolean(pendingConfirm) });
  }, [running, pendingConfirm, onAgentStatusChange]);

  // Load recent projects on mount
  const loadProjects = useCallback(async () => {
    try {
      const list = await invokeCommand<WorkspaceProject[]>('workspace_list_projects');
      setProjects(list || []);
      if (list && list.length > 0 && !activeProject) {
        setActiveProject(list[0]);
      }
    } catch (err) {
      console.error('Failed to list projects:', err);
    }
  }, [activeProject]);

  useEffect(() => {
    loadProjects();
  }, []);

  const refreshGit = useCallback(async () => {
    if (!activeProject) {
      setGitStatus(null);
      return;
    }
    try {
      const st = await invokeCommand<GitStatusInfo>('git_status', { root: activeProject.path });
      setGitStatus(st);
    } catch {
      setGitStatus(null);
    }
  }, [activeProject]);

  useEffect(() => {
    refreshGit();
  }, [refreshGit]);

  // Global workspace shortcuts (Ctrl/Cmd+B explorer, Ctrl/Cmd+J terminal)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey) {
        const k = e.key.toLowerCase();
        if (k === 'b') {
          e.preventDefault();
          setShowExplorer((v) => !v);
        } else if (k === 'j') {
          e.preventDefault();
          setShowTerminal((v) => !v);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Subscribe to native Rust agent_event stream
  useEffect(() => {
    let unlisten: (() => void) | null = null;
    let disposed = false;

    listenEvent<AgentEventPayload>('agent_event', (evt) => {
      if (disposed || !evt) return;
      if (activeRunIdRef.current && evt.run_id && evt.run_id !== activeRunIdRef.current) {
        return;
      }
      if (evt.session_id) {
        onActiveSessionChange?.(evt.session_id);
      }

      const now = Date.now();
      const makeId = (prefix: string) => `${prefix}_${now}_${Math.random().toString(36).slice(2, 7)}`;

      switch (evt.kind) {
        case 'session_started':
          setRunning(true);
          proofModeRef.current = '';
          break;

        case 'thinking':
          if (evt.text) {
            setTimeline((prev) => [
              ...prev,
              { id: makeId('think'), kind: 'thinking', text: evt.text, timestamp: now },
            ]);
          }
          break;

        case 'answer_delta':
          if (evt.text) {
            setTimeline((prev) => {
              const last = prev[prev.length - 1];
              if (last && last.kind === 'assistant') {
                return [
                  ...prev.slice(0, -1),
                  { ...last, text: (last.text || '') + evt.text },
                ];
              }
              return [
                ...prev,
                { id: makeId('asst'), kind: 'assistant', text: evt.text, timestamp: now },
              ];
            });
          }
          break;

        case 'final': {
          if (evt.text) {
            setTimeline((prev) => {
              const last = prev[prev.length - 1];
              if (last && last.kind === 'assistant') {
                return [...prev.slice(0, -1), { ...last, text: evt.text }];
              }
              return [
                ...prev,
                { id: makeId('final'), kind: 'assistant', text: evt.text, timestamp: now },
              ];
            });
          }
          // gap 4: who answered, whether it waits for the person, the proof, the kernel's notes when turned on
          const notes = finalNotes(evt, showKernelNotesRef.current, {
            guide: t('machine.guide'), waiting: t('machine.waiting_reply'), kernel: t('machine.kernel_notes'),
          });
          if (notes.length) {
            setTimeline((prev) => [...prev, { id: makeId('proof'), kind: 'note', text: notes.join('\n'), timestamp: now }]);
          }
          // a milestone final of a long run keeps it running (spec v1 §D: one end rule, the Rust side's)
          if (finalEndsRun(evt as Record<string, unknown>)) {
            setRunning(false);
            setPendingConfirm(null);
            proofModeRef.current = '';
            refreshGit();
          }
          break;
        }

        case 'superseded':
          setRunning(false);
          setPendingConfirm(null);
          setTimeline((prev) => [...prev, { id: makeId('sup'), kind: 'note', text: t('machine.superseded'), timestamp: now }]);
          break;

        case 'guide': {
          const line = guideLine(evt);
          if (line) {
            setTimeline((prev) => [...prev, { id: makeId('guide'), kind: 'guide', text: line, timestamp: now }]);
          }
          break;
        }

        case 'proof_mode': {
          // said once per turn, when it turns strict, with the Guide's reason (terminal: proof_mode_changed)
          const raised = strictRaised(proofModeRef.current, evt.mode);
          proofModeRef.current = parseMode(evt.mode);
          if (raised) {
            const line = `· ${t('machine.proof_mode_strict')}${evt.reason ? ` -- ${evt.reason}` : ''}`;
            setTimeline((prev) => [...prev, { id: makeId('pmode'), kind: 'note', text: line, timestamp: now }]);
          }
          break;
        }

        case 'confirm_dismissed':
          // gap 1: the confirm was answered on another surface -- the card goes, a quiet note says why
          if (pendingConfirmRef.current && (!evt.req_id || evt.req_id === pendingConfirmRef.current.req_id)) {
            setPendingConfirm(null);
            setTimeline((prev) => [...prev, { id: makeId('dismiss'), kind: 'note', text: `· ${t('machine.confirm_dismissed')}`, timestamp: now }]);
          }
          break;

        case 'late_answer':
          if (evt.text) {
            const lateProof = proofLines(parseProof(evt.proof), evt.proof_mode);
            setTimeline((prev) => [
              ...prev,
              { id: makeId('late'), kind: 'note', text: `↺ ${t('machine.late_answer')}`, timestamp: now },
              { id: makeId('late_a'), kind: 'assistant', text: evt.text, timestamp: now },
              ...(lateProof.length ? [{ id: makeId('late_p'), kind: 'note' as const, text: lateProof.join('\n'), timestamp: now }] : []),
            ]);
          }
          break;

        case 'tool_start':
          setTimeline((prev) => [
            ...prev,
            {
              id: evt.req_id || makeId('tool'),
              kind: 'tool',
              tool: evt.tool || 'tool',
              args: evt.args,
              timestamp: now,
            },
          ]);
          break;

        case 'tool_result':
          setTimeline((prev) => {
            const idx = evt.req_id ? prev.findIndex((i) => i.id === evt.req_id) : -1;
            if (idx >= 0) {
              const next = [...prev];
              next[idx] = {
                ...next[idx],
                ok: evt.ok,
                summary: evt.summary,
                diff: evt.diff,
              };
              return next;
            }
            return [
              ...prev,
              {
                id: evt.req_id || makeId('tool_res'),
                kind: 'tool',
                tool: evt.tool || 'tool',
                ok: evt.ok,
                summary: evt.summary,
                diff: evt.diff,
                timestamp: now,
              },
            ];
          });
          if (evt.diff) {
            refreshGit();
          }
          break;

        case 'confirm_request':
          if (evt.req_id) {
            setPendingConfirm({
              req_id: evt.req_id,
              tool: evt.tool || 'action',
              summary: evt.summary || evt.text || t('machine.confirm_local_action'),
              args: evt.args,
            });
          }
          break;

        case 'todo':
          if (Array.isArray(evt.todos)) {
            setTodos(evt.todos);
          }
          break;

        case 'usage':
          // billing spec K.3: a charged frame brings the turn's split (in / cache / write / out, service)
          setUsage((prev) => nextUsage(evt as Record<string, unknown>, prev));
          break;

        case 'spend_warning':
        case 'spend_limit': {
          // billing spec I.2: the kernel warns at 50 / 80% and pauses at 100% (the turn ends with its question)
          const line = spendNote(evt as Record<string, unknown>, t);
          if (line) {
            setTimeline((prev) => [...prev, { id: makeId('spend'), kind: 'note', text: line, timestamp: now }]);
          }
          break;
        }

        case 'note':
          if (evt.text) {
            setTimeline((prev) => [
              ...prev,
              { id: makeId('note'), kind: 'note', text: evt.text, timestamp: now },
            ]);
          }
          break;

        case 'error':
          setTimeline((prev) => [
            ...prev,
            {
              id: makeId('err'),
              kind: 'error',
              text: evt.text || t('machine.unknown_agent_error'),
              timestamp: now,
            },
          ]);
          setRunning(false);
          setPendingConfirm(null);
          break;

        case 'stopped':
          setTimeline((prev) => [
            ...prev,
            { id: makeId('stop'), kind: 'note', text: evt.text || t('machine.stopped_by_user'), timestamp: now },
          ]);
          setRunning(false);
          setPendingConfirm(null);
          break;
      }
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [refreshGit, onActiveSessionChange]);

  const handleOpenFolder = async () => {
    try {
      const picked = await invokeCommand<string | null>('workspace_pick_folder');
      if (picked) {
        await handleOpenPathManual(picked);
      }
    } catch (err) {
      console.error('Folder picker failed:', err);
    }
  };

  const handleOpenPathManual = async (path: string) => {
    try {
      const proj = await invokeCommand<WorkspaceProject>('workspace_open_project', { path });
      setActiveProject(proj);
      setTabs([]);
      setActiveTabPath(null);
      setDiffView(null);
      const list = await invokeCommand<WorkspaceProject[]>('workspace_list_projects');
      setProjects(list || [proj]);
    } catch (err) {
      setTimeline((prev) => [
        ...prev,
        {
          id: `err_open_${Date.now()}`,
          kind: 'error',
          text: `${t('machine.err_open_folder')}: ${err instanceof Error ? err.message : String(err)}`,
          timestamp: Date.now(),
        },
      ]);
    }
  };

  const handleRemoveProject = async (id: string) => {
    try {
      const list = await invokeCommand<WorkspaceProject[]>('workspace_remove_project', { id });
      setProjects(list || []);
      if (activeProject?.id === id) {
        setActiveProject(list && list.length > 0 ? list[0] : null);
        setTabs([]);
        setActiveTabPath(null);
        setDiffView(null);
      }
    } catch (err) {
      console.error('Remove project failed:', err);
    }
  };

  const handleSelectFile = async (relPath: string, line?: number) => {
    if (!activeProject) return;
    setDiffView(null);
    setHighlightLine(line ?? null);

    const existing = tabs.find((t) => t.rel_path === relPath);
    if (existing) {
      setActiveTabPath(relPath);
      return;
    }

    try {
      const res = await invokeCommand<FileReadResult>('fs_read_file', {
        root: activeProject.path,
        rel_path: relPath,
      });
      const nextTab: OpenFileTab = {
        rel_path: res.rel_path,
        data: res,
        draft: res.content,
        dirty: false,
      };
      setTabs((prev) => [...prev, nextTab]);
      setActiveTabPath(res.rel_path);
    } catch (err) {
      setTimeline((prev) => [
        ...prev,
        {
          id: `err_read_${Date.now()}`,
          kind: 'error',
          text: `${t('machine.err_read_file')} ${relPath}: ${err instanceof Error ? err.message : String(err)}`,
          timestamp: Date.now(),
        },
      ]);
    }
  };

  const handleChangeDraft = (relPath: string, nextContent: string) => {
    setTabs((prev) =>
      prev.map((t) =>
        t.rel_path === relPath
          ? { ...t, draft: nextContent, dirty: nextContent !== t.data.content }
          : t
      )
    );
  };

  const handleSaveFile = async (relPath: string) => {
    if (!activeProject) return;
    const tab = tabs.find((t) => t.rel_path === relPath);
    if (!tab) return;
    await invokeCommand('fs_write_file', {
      root: activeProject.path,
      rel_path: relPath,
      content: tab.draft,
    });
    setTabs((prev) =>
      prev.map((t) =>
        t.rel_path === relPath
          ? {
              ...t,
              data: {
                ...t.data,
                content: t.draft,
                line_count: t.draft.split('\n').length,
                size: t.draft.length,
              },
              dirty: false,
            }
          : t
      )
    );
    refreshGit();
  };

  const handleCloseTab = (relPath: string) => {
    setTabs((prev) => {
      const remaining = prev.filter((t) => t.rel_path !== relPath);
      if (activeTabPath === relPath) {
        setActiveTabPath(remaining.length > 0 ? remaining[remaining.length - 1].rel_path : null);
      }
      return remaining;
    });
  };

  const handleSelectGitDiff = async (relPath?: string) => {
    if (!activeProject) return;
    try {
      const diff = await invokeCommand<string>('git_diff', {
        root: activeProject.path,
        rel_path: relPath || null,
        staged: false,
      });
      setDiffView({
        title: relPath ? `Diff: ${relPath}` : `Git Diff (${activeProject.name})`,
        content: diff,
        relPath,
      });
    } catch (err) {
      setDiffView({
        title: relPath ? `Diff: ${relPath}` : 'Git Diff',
        content: `${t('machine.err_git_diff')} ${err instanceof Error ? err.message : String(err)}`,
        relPath,
      });
    }
  };

  const handleSendTask = async (task: string) => {
    if (!activeProject) return;
    setTimeline((prev) => [
      ...prev,
      { id: `user_${Date.now()}`, kind: 'user', text: task, timestamp: Date.now() },
    ]);
    setRunning(true);
    setPendingConfirm(null);
    try {
      const res = await invokeCommand<{ run_id: string; session_id?: string }>('start_agent_turn', {
        request: {
          workspace_root: activeProject.path,
          task,
          mode: agentMode,
          model_tier: modelTier || null,
          marathon,
        },
      });
      const fullSessionId = String(res.session_id || res.run_id || '').trim();
      activeRunIdRef.current = fullSessionId || null;
      if (fullSessionId) {
        onActiveSessionChange?.(fullSessionId);
      }
    } catch (err) {
      setRunning(false);
      setTimeline((prev) => [
        ...prev,
        {
          id: `err_turn_${Date.now()}`,
          kind: 'error',
          text: `${t('machine.err_start_task')}: ${err instanceof Error ? err.message : String(err)}`,
          timestamp: Date.now(),
        },
      ]);
    }
  };

  const handleStop = async () => {
    try {
      await invokeCommand('stop_agent_turn', { run_id: activeRunIdRef.current });
    } catch (err) {
      console.error('Failed to stop agent:', err);
    } finally {
      setRunning(false);
      setPendingConfirm(null);
    }
  };

  const handleRespondConfirm = async (reply: string) => {
    if (!pendingConfirm) return;
    const reqId = pendingConfirm.req_id;
    setPendingConfirm(null);
    try {
      await invokeCommand('respond_agent_confirm', {
        run_id: activeRunIdRef.current,
        req_id: reqId,
        reply,
      });
    } catch (err) {
      setTimeline((prev) => [
        ...prev,
        {
          id: `err_confirm_${Date.now()}`,
          kind: 'error',
          text: `${t('machine.err_confirm')}: ${err instanceof Error ? err.message : String(err)}`,
          timestamp: Date.now(),
        },
      ]);
    }
  };

  const handleModeChange = async (mode: AgentMode) => {
    setAgentMode(mode);
    onUpdateSettings({ default_agent_mode: mode });
    if (running) {
      await invokeCommand('set_agent_mode', { run_id: activeRunIdRef.current, mode }).catch(() => {});
    }
  };

  const handleTierChange = async (tier: ModelTier) => {
    setModelTier(tier);
    onUpdateSettings({ default_model_tier: tier });
    if (running) {
      await invokeCommand('set_agent_tier', { run_id: activeRunIdRef.current, tier }).catch(() => {});
    }
  };

  return (
    <div className="flex flex-col h-full w-full overflow-hidden bg-app">
      {/* Compact Workspace Toolbar */}
      <div className="h-9 px-3 border-b border-hair bg-panel flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={() => setShowExplorer((v) => !v)}
            className={`inline-flex items-center gap-1.5 px-2 py-1 rounded-md text-xs transition-colors ${
              showExplorer ? 'bg-card text-body' : 'text-muted hover:text-body hover:bg-card'
            }`}
            title={t('machine.toggle_files_title')}
          >
            <PanelLeft className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">{t('machine.files')}</span>
          </button>

          <button
            type="button"
            onClick={() => setShowTerminal((v) => !v)}
            className={`inline-flex items-center gap-1.5 px-2 py-1 rounded-md text-xs transition-colors ${
              showTerminal ? 'bg-card text-body' : 'text-muted hover:text-body hover:bg-card'
            }`}
            title={t('machine.toggle_terminal_title')}
          >
            <TerminalIcon className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">{t('machine.terminal')}</span>
          </button>

          {activeProject && (
            <div className="hidden md:flex items-center gap-2 pl-2 ml-1 border-l border-hair text-[11px] text-muted min-w-0">
              <FolderOpen className="h-3.5 w-3.5 text-primary shrink-0" />
              <span className="font-mono truncate max-w-[320px]">{activeProject.path}</span>
              {gitStatus?.is_repo && (
                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-app border border-hair font-mono text-[10px] text-body shrink-0">
                  <GitBranch className="h-2.5 w-2.5 text-primary" />
                  <span>{gitStatus.branch}</span>
                  {gitStatus.entries.length > 0 && (
                    <span className="text-muted">• {gitStatus.entries.length}</span>
                  )}
                </span>
              )}
            </div>
          )}
        </div>

        <button
          type="button"
          onClick={() => setShowTerminal((v) => !v)}
          className="inline-flex items-center gap-1 text-[11px] text-muted hover:text-body transition-colors shrink-0"
        >
          {showTerminal ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronUp className="h-3.5 w-3.5" />}
          <span>{showTerminal ? t('machine.collapse_pty') : t('machine.expand_pty')}</span>
        </button>
      </div>

      {/* Main 3-Pane IDE Grid */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        {/* Left: Local File Explorer / Search / Git */}
        {showExplorer && (
          <div className="w-[260px] lg:w-[280px] shrink-0 min-h-0">
            <FileExplorerPane
              projects={projects}
              activeProject={activeProject}
              selectedFilePath={activeTabPath}
              showHidden={settings.editor_show_hidden}
              onToggleHidden={() =>
                onUpdateSettings({ editor_show_hidden: !settings.editor_show_hidden })
              }
              onSelectProject={(proj) => {
                setActiveProject(proj);
                setTabs([]);
                setActiveTabPath(null);
                setDiffView(null);
              }}
              onOpenFolder={handleOpenFolder}
              onOpenPathManual={handleOpenPathManual}
              onRemoveProject={handleRemoveProject}
              onSelectFile={handleSelectFile}
              onSelectGitDiff={handleSelectGitDiff}
              gitStatus={gitStatus}
              onRefreshGit={refreshGit}
            />
          </div>
        )}

        {/* Center: Code Editor / Diff Viewer + Bottom PTY Terminal */}
        <div className="flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden">
          <div className="flex-1 min-h-0 overflow-hidden">
            <CodeDiffViewer
              tabs={tabs}
              activeTabPath={activeTabPath}
              diffView={diffView}
              wordWrap={settings.editor_word_wrap}
              fontSize={settings.editor_font_size}
              highlightLine={highlightLine}
              onSelectTab={(relPath) => {
                setDiffView(null);
                setActiveTabPath(relPath);
              }}
              onCloseTab={handleCloseTab}
              onChangeDraft={handleChangeDraft}
              onSaveFile={handleSaveFile}
              onCloseDiff={() => setDiffView(null)}
              onRefreshDiff={handleSelectGitDiff}
              onToggleWordWrap={() =>
                onUpdateSettings({ editor_word_wrap: !settings.editor_word_wrap })
              }
              onOpenFolder={handleOpenFolder}
            />
          </div>

          {showTerminal && (
            <div className="h-[230px] lg:h-[260px] border-t border-hair shrink-0 min-h-0">
              <TerminalTab
                activeSessionId={activeProject?.id || 'main'}
                cwd={activeProject?.path}
                fontSize={settings.terminal_font_size}
                theme={resolvedTheme}
                compact
              />
            </div>
          )}
        </div>

        {/* Right: Native Local Agent Chat, Live Plan & Consent */}
        <div className="w-[360px] xl:w-[410px] shrink-0 min-h-0">
          <AgentChatPane
            project={activeProject}
            items={timeline}
            todos={todos}
            pendingConfirm={pendingConfirm}
            running={running}
            mode={agentMode}
            modelTier={modelTier}
            marathon={marathon}
            showThinking={settings.show_thinking}
            usage={usage}
            onModeChange={handleModeChange}
            onTierChange={handleTierChange}
            onMarathonToggle={() => {
              const next = !marathon;
              setMarathon(next);
              onUpdateSettings({ marathon_mode: next });
            }}
            onSendTask={handleSendTask}
            onStop={handleStop}
            onRespondConfirm={handleRespondConfirm}
            onClearTimeline={() => {
              setTimeline([]);
              setTodos([]);
              setUsage({ tokens: 0, credits: 0 });
            }}
            onInspectDiff={(title, diff) => setDiffView({ title, content: diff })}
          />
        </div>
      </div>
    </div>
  );
};
