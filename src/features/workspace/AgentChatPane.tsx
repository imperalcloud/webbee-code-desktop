import { planItemNote } from '../../lib/proofs';
import React, { useState, useRef, useEffect } from 'react';
import {
  Send,
  Square,
  Sparkles,
  Brain,
  Wrench,
  CheckCircle2,
  XCircle,
  ShieldAlert,
  ChevronDown,
  ChevronRight,
  ListChecks,
  Zap,
  ShieldCheck,
  Compass,
  RotateCcw,
} from 'lucide-react';
import type {
  AgentMode,
  AgentTimelineItem,
  AgentUsage,
  LiveTodoItem,
  ModelTier,
  PendingConfirm,
  WorkspaceProject,
} from '../../types';
import { UiMarkdown, useI18n } from '../../lib/ui-helpers';
import { usageChip } from '../../lib/usageSplit';

interface AgentChatPaneProps {
  project: WorkspaceProject | null;
  items: AgentTimelineItem[];
  todos: LiveTodoItem[];
  pendingConfirm: PendingConfirm | null;
  running: boolean;
  mode: AgentMode;
  modelTier: ModelTier;
  marathon: boolean;
  showThinking: boolean;
  usage: AgentUsage;
  onModeChange: (mode: AgentMode) => void;
  onTierChange: (tier: ModelTier) => void;
  onMarathonToggle: () => void;
  onSendTask: (task: string) => void;
  onStop: () => void;
  onRespondConfirm: (reply: string) => void;
  onClearTimeline: () => void;
  onInspectDiff?: (title: string, diff: string) => void;
}

const QUICK_PROMPT_KEYS = [
  'machine.quick_1',
  'machine.quick_2',
  'machine.quick_3',
  'machine.quick_4',
] as const;

export const AgentChatPane: React.FC<AgentChatPaneProps> = ({
  project,
  items,
  todos,
  pendingConfirm,
  running,
  mode,
  modelTier,
  marathon,
  showThinking,
  usage,
  onModeChange,
  onTierChange,
  onMarathonToggle,
  onSendTask,
  onStop,
  onRespondConfirm,
  onClearTimeline,
  onInspectDiff,
}) => {
  const { t } = useI18n();
  const [prompt, setPrompt] = useState('');
  const [expandedThinking, setExpandedThinking] = useState<Record<string, boolean>>({});
  const [expandedTools, setExpandedTools] = useState<Record<string, boolean>>({});
  const [todosOpen, setTodosOpen] = useState(true);
  const bottomRef = useRef<HTMLDivElement>(null);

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

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [items.length, pendingConfirm?.req_id]);

  const handleSubmit = () => {
    const text = prompt.trim();
    if (!text || running) return;
    setPrompt('');
    onSendTask(text);
  };

  const completedTodos = todos.filter((t) => t.status === 'completed').length;

  return (
    <div className="flex flex-col h-full bg-panel border-l border-hair overflow-hidden">
      {/* Header */}
      <div className="px-3.5 py-2.5 border-b border-hair flex items-center justify-between gap-2 shrink-0 bg-panel">
        <div className="flex items-center gap-2 min-w-0">
          <div className="h-7 w-7 rounded-lg bg-[var(--imp-color-primary)]/15 border border-[var(--imp-color-primary)]/30 flex items-center justify-center text-primary shrink-0">
            <Sparkles className="h-3.5 w-3.5" />
          </div>
          <div className="min-w-0">
            <div className="text-xs font-semibold text-body flex items-center gap-1.5">
              <span>Webbee Agent</span>
              <span
                className={`status-dot ${
                  pendingConfirm
                    ? 'status-dot-wait'
                    : running
                    ? 'status-dot-work'
                    : 'status-dot-idle'
                }`}
              />
              <span className="text-[11px] font-normal text-muted">
                {pendingConfirm ? t('app.status_waiting') : running ? t('app.status_working') : t('app.status_ready')}
              </span>
            </div>
            <div className="text-[10px] text-muted truncate font-mono">
              {project ? project.name : t('machine.no_folder')}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {(usage.tokens > 0 || usage.credits > 0) && (
            <span className="hidden xl:inline-flex items-center px-2 py-0.5 rounded-full bg-app border border-hair text-[10px] font-mono text-muted">
              {usageChip(usage, t)}
            </span>
          )}
          <button
            type="button"
            onClick={onClearTimeline}
            disabled={running || items.length === 0}
            className="p-1.5 rounded-md text-muted hover:text-body hover:bg-card disabled:opacity-40 transition-colors"
            title={t('machine.new_local_chat')}
          >
            <RotateCcw className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Mode + Model Tier + Marathon strip */}
      <div className="px-3 py-2 border-b border-hair bg-app/50 flex flex-wrap items-center justify-between gap-2 shrink-0">
        <div className="inline-flex rounded-lg bg-app border border-hair p-0.5">
          {(['default', 'plan', 'autopilot'] as AgentMode[]).map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => onModeChange(m)}
              title={modeMeta[m].desc}
              className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium transition-colors ${
                mode === m
                  ? 'bg-primary text-[var(--imp-color-text-on-primary)]'
                  : 'text-muted hover:text-body'
              }`}
            >
              {modeMeta[m].icon}
              <span>{modeMeta[m].label}</span>
            </button>
          ))}
        </div>

        <div className="flex items-center gap-1.5">
          <select
            value={modelTier}
            onChange={(e) => onTierChange(e.target.value as ModelTier)}
            aria-label={t('machine.model_tier')}
            className="bg-app border border-hair rounded-md px-2 py-1 text-[11px] text-body focus:outline-none focus:border-[var(--imp-color-primary)]"
          >
            <option value="">{t('machine.tier_auto')}</option>
            <option value="webbeesmart">WebbeeSmart</option>
            <option value="supersmart">SuperSmart</option>
            <option value="ultrasmart">UltraSmart</option>
          </select>

          <button
            type="button"
            onClick={onMarathonToggle}
            className={`px-2 py-1 rounded-md border text-[11px] font-medium transition-colors ${
              marathon
                ? 'border-[var(--imp-color-primary)] bg-[var(--imp-color-primary)]/12 text-body'
                : 'border-hair bg-app text-muted hover:text-body'
            }`}
            title={t('machine.marathon_title')}
          >
            Marathon {marathon ? 'ON' : 'OFF'}
          </button>
        </div>
      </div>

      {/* Live Todo Plan Panel */}
      {todos.length > 0 && (
        <div className="border-b border-hair bg-app/40 shrink-0">
          <button
            type="button"
            onClick={() => setTodosOpen((v) => !v)}
            className="w-full px-3.5 py-2 flex items-center justify-between text-xs hover:bg-card/50 transition-colors"
          >
            <span className="inline-flex items-center gap-1.5 font-medium text-body">
              <ListChecks className="h-3.5 w-3.5 text-primary" />
              <span>{t('machine.plan_title')}</span>
            </span>
            <span className="inline-flex items-center gap-2 text-[11px] font-mono text-muted">
              <span>
                {completedTodos}/{todos.length}
              </span>
              {todosOpen ? (
                <ChevronDown className="h-3.5 w-3.5" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5" />
              )}
            </span>
          </button>
          {todosOpen && (
            <div className="px-3.5 pb-2.5 flex flex-col gap-1 max-h-36 overflow-y-auto">
              {todos.map((item) => (
                <div
                  key={item.n}
                  className="flex items-start gap-2 text-[11px] leading-snug text-body"
                >
                  <span
                    className={`mt-1 status-dot ${
                      item.status === 'completed'
                        ? 'status-dot-work'
                        : item.status === 'in_progress'
                        ? 'status-dot-wait'
                        : item.status === 'blocked'
                        ? 'status-dot-fail'
                        : 'status-dot-idle'
                    }`}
                  />
                  <span
                    className={
                      item.status === 'completed'
                        ? 'line-through text-muted'
                        : item.status === 'in_progress'
                        ? 'text-body font-medium'
                        : 'text-muted'
                    }
                  >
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
      )}

      {/* Messages & Execution Timeline */}
      <div className="flex-1 overflow-y-auto p-3.5 flex flex-col gap-3">
        {items.length === 0 ? (
          <div className="flex-1 flex flex-col items-center justify-center text-center gap-4 py-6">
            <div className="h-11 w-11 rounded-2xl bg-[var(--imp-color-primary)]/12 border border-[var(--imp-color-primary)]/25 flex items-center justify-center text-primary">
              <Sparkles className="h-5 w-5" />
            </div>
            <div className="max-w-xs">
              <div className="text-sm font-semibold text-body">{t('machine.welcome_title')}</div>
              <p className="text-xs text-muted mt-1 leading-relaxed">
                {t('machine.welcome_desc')}
              </p>
            </div>
            <div className="w-full flex flex-col gap-1.5">
              {QUICK_PROMPT_KEYS.map((qKey) => {
                const qText = t(qKey);
                return (
                  <button
                    key={qKey}
                    type="button"
                    onClick={() => onSendTask(qText)}
                    disabled={!project || running}
                    className="text-left px-3 py-2 rounded-lg border border-hair bg-app hover:border-[var(--imp-color-primary)]/60 hover:bg-card/60 text-xs text-body transition-colors disabled:opacity-40"
                  >
                    {qText}
                  </button>
                );
              })}
            </div>
          </div>
        ) : (
          items.map((item) => {
            if (item.kind === 'user') {
              return (
                <div
                  key={item.id}
                  className="ml-6 rounded-xl px-3.5 py-2.5 bg-[var(--imp-color-primary)]/12 border border-[var(--imp-color-primary)]/30 text-xs text-body leading-relaxed"
                >
                  <div className="text-[10px] font-medium text-muted mb-1 flex items-center justify-between">
                    <span>{t('chat.you')}</span>
                    <span>{new Date(item.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                  </div>
                  <div className="whitespace-pre-wrap">{item.text}</div>
                </div>
              );
            }

            if (item.kind === 'thinking') {
              if (!showThinking) return null;
              const isOpen = !!expandedThinking[item.id];
              return (
                <div key={item.id} className="rounded-lg border border-hair bg-app/60 overflow-hidden">
                  <button
                    type="button"
                    onClick={() =>
                      setExpandedThinking((prev) => ({ ...prev, [item.id]: !prev[item.id] }))
                    }
                    className="w-full px-3 py-1.5 flex items-center justify-between text-[11px] text-muted hover:text-body"
                  >
                    <span className="inline-flex items-center gap-1.5">
                      <Brain className="h-3 w-3 text-primary" />
                      <span>{t('chat.thinking')}</span>
                    </span>
                    {isOpen ? (
                      <ChevronDown className="h-3 w-3" />
                    ) : (
                      <ChevronRight className="h-3 w-3" />
                    )}
                  </button>
                  {isOpen && (
                    <div className="px-3 pb-2.5 text-[11px] text-muted whitespace-pre-wrap border-t border-hair pt-2">
                      {item.text}
                    </div>
                  )}
                </div>
              );
            }

            if (item.kind === 'tool') {
              const isOpen = !!expandedTools[item.id];
              return (
                <div key={item.id} className="rounded-lg border border-hair bg-app overflow-hidden">
                  <button
                    type="button"
                    onClick={() =>
                      setExpandedTools((prev) => ({ ...prev, [item.id]: !prev[item.id] }))
                    }
                    className="w-full px-3 py-2 flex items-center justify-between gap-2 text-xs hover:bg-card/40 transition-colors"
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
                    <span className="text-[11px] text-muted truncate max-w-[140px]">
                      {item.summary || (item.ok === undefined ? t('machine.tool_running') : '')}
                    </span>
                  </button>
                  {isOpen && (
                    <div className="border-t border-hair px-3 py-2 bg-panel/40 flex flex-col gap-2">
                      {item.args && (
                        <pre className="text-[10px] font-mono text-muted overflow-x-auto whitespace-pre-wrap">
                          {JSON.stringify(item.args, null, 2)}
                        </pre>
                      )}
                      {item.text && (
                        <pre className="text-[11px] font-mono text-body overflow-x-auto whitespace-pre-wrap max-h-48 overflow-y-auto">
                          {item.text}
                        </pre>
                      )}
                      {item.diff && onInspectDiff && (
                        <button
                          type="button"
                          onClick={() => onInspectDiff(`Diff · ${item.tool}`, item.diff || '')}
                          className="self-start text-[11px] font-medium text-primary hover:underline"
                        >
                          {t('machine.open_diff')}
                        </button>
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
                  className="rounded-lg border border-[var(--imp-color-danger)]/40 bg-[var(--imp-color-danger)]/10 px-3 py-2 text-xs text-body"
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
                  className="rounded-lg border border-hair bg-app/70 px-3 py-2 text-[11px] text-muted"
                >
                  {item.text}
                </div>
              );
            }

            // assistant message rendered via @imperal/ui-kit Markdown
            return (
              <div
                key={item.id}
                className="rounded-xl border border-hair bg-app px-3.5 py-3 text-xs text-body leading-relaxed"
              >
                <div className="text-[10px] font-medium text-muted mb-1.5 flex items-center justify-between">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="font-semibold text-body">Webbee</span>
                    {item.streaming && (
                      <span className="inline-flex items-center gap-1 text-[10px] text-muted">
                        <span className="status-dot status-dot-work" />
                        {t('machine.typing')}
                      </span>
                    )}
                  </span>
                  <span>{new Date(item.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                </div>
                <UiMarkdown content={item.text ?? ''} />
              </div>
            );
          })
        )}

        {/* Interactive Consent Card */}
        {pendingConfirm && (
          <div className="rounded-xl border-2 border-[var(--imp-color-warning)]/60 bg-app p-3.5 flex flex-col gap-2.5 shadow-md">
            <div className="flex items-center gap-2">
              <ShieldAlert className="h-4 w-4 text-[var(--imp-color-warning)] shrink-0" />
              <div className="text-xs font-semibold text-body">
                {t('chat.confirm_title')} · <code className="font-mono">{pendingConfirm.tool}</code>
              </div>
            </div>
            <p className="text-xs text-muted leading-relaxed">
              {pendingConfirm.summary || t('machine.confirm_desc')}
            </p>
            {pendingConfirm.args && (
              <pre className="p-2 rounded-md bg-panel border border-hair text-[10px] font-mono text-body overflow-x-auto max-h-32">
                {JSON.stringify(pendingConfirm.args, null, 2)}
              </pre>
            )}
            <div className="flex items-center gap-2 pt-1">
              <button
                type="button"
                onClick={() => onRespondConfirm('yes')}
                className="flex-1 px-3 py-1.5 rounded-lg bg-primary text-[var(--imp-color-text-on-primary)] text-xs font-semibold hover:opacity-90 transition-opacity"
              >
                {t('chat.confirm_allow')}
              </button>
              <button
                type="button"
                onClick={() => onRespondConfirm('no')}
                className="flex-1 px-3 py-1.5 rounded-lg bg-panel border border-hair text-xs font-semibold text-body hover:border-[var(--imp-color-danger)] transition-colors"
              >
                {t('chat.confirm_deny')}
              </button>
            </div>
          </div>
        )}

        <div ref={bottomRef} />
      </div>

      {/* Composer */}
      <div className="p-3 border-t border-hair bg-panel shrink-0">
        <div className="rounded-xl border border-hair bg-app focus-within:border-[var(--imp-color-primary)] transition-colors p-2 flex flex-col gap-2">
          <textarea
            rows={2}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                handleSubmit();
              }
            }}
            placeholder={
              project
                ? `${t('machine.prompt_placeholder')} ${project.name}${t('machine.prompt_suffix')}`
                : t('machine.prompt_no_project')
            }
            disabled={!project}
            className="w-full bg-transparent text-xs text-body placeholder:text-subtle resize-none focus:outline-none leading-relaxed px-1"
          />
          <div className="flex items-center justify-between gap-2">
            <span className="text-[10px] text-muted truncate">
              {project ? `${t('machine.local_context')} ${project.path}` : t('machine.no_active_project')}
            </span>
            {running ? (
              <button
                type="button"
                onClick={onStop}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[var(--imp-color-danger)] text-[var(--imp-color-text-on-primary)] text-xs font-semibold hover:opacity-90 transition-opacity"
              >
                <Square className="h-3 w-3 fill-current" />
                <span>{t('chat.stop')}</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={handleSubmit}
                disabled={!project || !prompt.trim()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary text-[var(--imp-color-text-on-primary)] text-xs font-semibold hover:opacity-90 disabled:opacity-40 transition-opacity"
              >
                <Send className="h-3 w-3" />
                <span>{t('machine.run_task')}</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
