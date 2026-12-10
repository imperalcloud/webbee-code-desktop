import React, { useState } from 'react';
import {
  Brain,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Compass,
  FileCode2,
  FolderSearch,
  Globe,
  Loader2,
  Search,
  Terminal as TerminalIcon,
  Wrench,
  XCircle,
} from 'lucide-react';

export interface UnifiedFunctionCall {
  id: string;
  tool: string;
  args?: Record<string, unknown>;
  ok?: boolean;
  summary?: string;
  output?: string;
  diff?: string;
  reasoning?: string;
  durationMs?: number;
}

export interface ActivityGroupEntry {
  id: string;
  kind: 'thinking' | 'tool' | 'guide';
  text?: string;
  tool?: string;
  args?: Record<string, unknown>;
  ok?: boolean;
  summary?: string;
  output?: string;
  diff?: string;
  reasoning?: string;
  durationMs?: number;
}

function getToolIcon(toolName: string): React.ReactNode {
  const lower = toolName.toLowerCase();
  if (lower.includes('bash') || lower.includes('shell') || lower.includes('exec') || lower.includes('terminal')) {
    return <TerminalIcon className="h-3.5 w-3.5 text-primary shrink-0" />;
  }
  if (lower.includes('read') || lower.includes('write') || lower.includes('edit') || lower.includes('file')) {
    return <FileCode2 className="h-3.5 w-3.5 text-primary shrink-0" />;
  }
  if (lower.includes('grep') || lower.includes('search') || lower.includes('orient')) {
    return <Search className="h-3.5 w-3.5 text-primary shrink-0" />;
  }
  if (lower.includes('list') || lower.includes('glob') || lower.includes('dir') || lower.includes('repo')) {
    return <FolderSearch className="h-3.5 w-3.5 text-primary shrink-0" />;
  }
  if (lower.includes('web') || lower.includes('http') || lower.includes('url') || lower.includes('fetch')) {
    return <Globe className="h-3.5 w-3.5 text-primary shrink-0" />;
  }
  return <Wrench className="h-3.5 w-3.5 text-primary shrink-0" />;
}

export function extractToolPreview(tool: string, args?: Record<string, unknown>, summary?: string): string {
  if (summary && summary.trim()) return summary.trim();
  if (!args) return '';
  const candidateKeys = ['path', 'command', 'pattern', 'query', 'url', 'file_path', 'title', 'name'];
  for (const key of candidateKeys) {
    const val = args[key];
    if (typeof val === 'string' && val.trim()) {
      const compact = val.trim().replace(/\s+/g, ' ');
      return compact.length > 90 ? `${compact.slice(0, 89)}…` : compact;
    }
  }
  if (tool === 'multi_edit' && Array.isArray(args.edits)) {
    return `${args.edits.length} edits`;
  }
  return '';
}

function formatDuration(ms?: number): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return '';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function sanitizeArgsForDisplay(args?: Record<string, unknown>): Record<string, unknown> | null {
  if (!args || typeof args !== 'object') return null;
  const entries = Object.entries(args).filter(([k]) => k !== 'reasoning');
  if (entries.length === 0) return null;
  return Object.fromEntries(entries);
}

/**
 * Panel-identical Function Call expandable card shared across Chats & Agents (Webbee Code).
 */
export const FunctionCallRow: React.FC<{
  call: UnifiedFunctionCall;
  isRu?: boolean;
  defaultOpen?: boolean;
}> = ({ call, isRu = false, defaultOpen = false }) => {
  const [open, setOpen] = useState(defaultOpen);
  const preview = extractToolPreview(call.tool, call.args, call.summary);
  const cleanArgs = sanitizeArgsForDisplay(call.args);
  const reasoning =
    call.reasoning ||
    (typeof call.args?.reasoning === 'string' ? call.args.reasoning.trim() : '');
  const hasDetails = Boolean(cleanArgs || call.output || call.diff || reasoning);
  const running = call.ok === undefined;
  const dur = formatDuration(call.durationMs);

  return (
    <div
      data-testid="function-call-card"
      className="rounded-xl border border-hair bg-panel/90 overflow-hidden select-text"
    >
      <button
        type="button"
        onClick={() => hasDetails && setOpen((v) => !v)}
        disabled={!hasDetails}
        className={`w-full px-3 py-2 flex items-center justify-between gap-2 text-left text-xs transition-colors ${
          hasDetails ? 'hover:bg-card/50 cursor-pointer' : 'cursor-default'
        }`}
      >
        <span className="inline-flex items-center gap-2 min-w-0 flex-1">
          {hasDetails ? (
            open ? (
              <ChevronDown className="h-3 w-3 text-muted shrink-0" />
            ) : (
              <ChevronRight className="h-3 w-3 text-muted shrink-0" />
            )
          ) : (
            <span className="w-3 shrink-0" />
          )}
          {getToolIcon(call.tool)}
          <span className="text-[10px] uppercase tracking-wider font-semibold text-subtle shrink-0 hidden sm:inline">
            {isRu ? 'Вызов' : 'Call'}
          </span>
          <span className="font-mono font-semibold text-body shrink-0">{call.tool}</span>
          {preview && (
            <span className="text-[11px] font-mono text-muted truncate min-w-0">
              {preview}
            </span>
          )}
        </span>

        <span className="inline-flex items-center gap-1.5 shrink-0">
          {dur && <span className="text-[10px] font-mono text-subtle tabular-nums">{dur}</span>}
          {running ? (
            <span className="inline-flex items-center gap-1 text-[10px] text-primary font-medium">
              <Loader2 className="h-3 w-3 animate-spin" />
              <span className="hidden sm:inline">{isRu ? 'Выполняется' : 'Running'}</span>
            </span>
          ) : call.ok ? (
            <CheckCircle2 className="h-3.5 w-3.5 text-[var(--imp-color-success)] shrink-0" />
          ) : (
            <XCircle className="h-3.5 w-3.5 text-[var(--imp-color-danger)] shrink-0" />
          )}
        </span>
      </button>

      {open && hasDetails && (
        <div className="border-t border-hair px-3 py-2.5 bg-app/75 flex flex-col gap-2 text-[11px] select-text">
          {reasoning && (
            <div className="rounded-lg border border-hair bg-panel/70 px-2.5 py-1.5 text-muted leading-relaxed whitespace-pre-wrap break-words">
              <span className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider text-primary mr-1.5">
                <Brain className="h-3 w-3" />
                {isRu ? 'Мысль' : 'Thought'}
              </span>
              {reasoning}
            </div>
          )}

          {cleanArgs && (
            <div className="flex flex-col gap-1">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-subtle">
                {isRu ? 'Аргументы' : 'Arguments'}
              </div>
              <pre className="p-2 rounded-lg bg-panel border border-hair font-mono text-[11px] text-body/90 overflow-x-auto whitespace-pre-wrap break-words max-h-44 overflow-y-auto">
                {JSON.stringify(cleanArgs, null, 2)}
              </pre>
            </div>
          )}

          {call.diff && (
            <div className="flex flex-col gap-1">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-subtle">
                Diff
              </div>
              <div className="rounded-lg bg-panel border border-hair py-1 font-mono text-[11px] max-h-56 overflow-y-auto overflow-x-auto">
                {call.diff.split('\n').map((line, i) => {
                  const cls = line.startsWith('+') && !line.startsWith('+++')
                    ? 'px-2.5 bg-emerald-500/12 text-emerald-400 whitespace-pre-wrap break-all'
                    : line.startsWith('-') && !line.startsWith('---')
                      ? 'px-2.5 bg-rose-500/12 text-rose-400 whitespace-pre-wrap break-all'
                      : line.startsWith('@@')
                        ? 'px-2.5 text-primary bg-[var(--imp-color-primary)]/10 whitespace-pre-wrap break-all'
                        : 'px-2.5 text-body/85 whitespace-pre-wrap break-all';
                  return (
                    <div key={i} className={cls}>
                      {line || ' '}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {call.output && (
            <div className="flex flex-col gap-1">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-subtle">
                {isRu ? 'Результат' : 'Output'}
              </div>
              <pre className="p-2 rounded-lg bg-panel border border-hair font-mono text-[11px] text-muted overflow-x-auto whitespace-pre-wrap break-words max-h-56 overflow-y-auto">
                {call.output}
              </pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

/**
 * Codex-style collapsible activity group for marathon steps, thoughts, Guide beats, and Function Calls.
 * Collapsed by default to keep the conversation clean and effortless, with one-click expand to inspect everything.
 */
export const AgentActivityGroup: React.FC<{
  entries: ActivityGroupEntry[];
  running?: boolean;
  isRu?: boolean;
  defaultOpen?: boolean;
  compact?: boolean;
}> = ({ entries, running = false, isRu = false, defaultOpen = false, compact = false }) => {
  const [open, setOpen] = useState(defaultOpen);

  if (entries.length === 0) return null;

  const toolEntries = entries.filter((e) => e.kind === 'tool');
  const thoughtEntries = entries.filter((e) => e.kind === 'thinking');
  const guideEntries = entries.filter((e) => e.kind === 'guide');
  const activeTool = [...toolEntries].reverse().find((e) => e.ok === undefined);
  const failedCount = toolEntries.filter((e) => e.ok === false).length;
  const lastGuide = guideEntries[guideEntries.length - 1];
  const lastThought = thoughtEntries[thoughtEntries.length - 1];

  const parts: string[] = [];
  if (toolEntries.length > 0) {
    parts.push(
      isRu
        ? `${toolEntries.length} ${toolEntries.length === 1 ? 'действие' : toolEntries.length < 5 ? 'действия' : 'действий'}`
        : `${toolEntries.length} ${toolEntries.length === 1 ? 'action' : 'actions'}`
    );
  }
  if (thoughtEntries.length > 0) {
    parts.push(
      isRu
        ? `${thoughtEntries.length} ${thoughtEntries.length === 1 ? 'мысль' : thoughtEntries.length < 5 ? 'мысли' : 'мыслей'}`
        : `${thoughtEntries.length} ${thoughtEntries.length === 1 ? 'thought' : 'thoughts'}`
    );
  }
  if (guideEntries.length > 0) {
    parts.push(isRu ? `Гид (${guideEntries.length})` : `Guide (${guideEntries.length})`);
  }

  const headline = activeTool
    ? `${isRu ? 'Выполняется' : 'Running'} ${activeTool.tool || 'tool'}${
        extractToolPreview(activeTool.tool || '', activeTool.args, activeTool.summary)
          ? ` · ${extractToolPreview(activeTool.tool || '', activeTool.args, activeTool.summary)}`
          : ''
      }`
    : running && lastGuide?.text
      ? lastGuide.text
      : running && lastThought?.text
        ? lastThought.text.split('\n')[0].slice(0, 88)
        : parts.join(' · ') || (isRu ? 'Действия агента' : 'Agent activity');

  return (
    <div
      data-testid="codex-activity-group"
      className={`rounded-xl border border-hair/85 bg-panel/60 overflow-hidden select-text ${
        compact ? 'text-[11px]' : 'text-xs'
      }`}
    >
      <button
        type="button"
        data-testid="codex-activity-toggle"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="w-full px-3 py-2 flex items-center justify-between gap-2 text-left hover:bg-card/45 transition-colors"
      >
        <span className="inline-flex items-center gap-2 min-w-0 flex-1">
          {open ? (
            <ChevronDown className="h-3.5 w-3.5 text-muted shrink-0" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 text-muted shrink-0" />
          )}
          {running || activeTool ? (
            <Loader2 className="h-3.5 w-3.5 text-primary animate-spin shrink-0" />
          ) : failedCount > 0 ? (
            <XCircle className="h-3.5 w-3.5 text-[var(--imp-color-warning)] shrink-0" />
          ) : (
            <CheckCircle2 className="h-3.5 w-3.5 text-[var(--imp-color-success)] shrink-0" />
          )}
          <span className="font-medium text-body truncate">{headline}</span>
        </span>

        <span className="inline-flex items-center gap-1.5 text-[10px] text-muted shrink-0">
          {(running || activeTool) && parts.length > 0 && (
            <span className="hidden sm:inline">{parts.join(' · ')}</span>
          )}
          <span className="px-1.5 py-0.5 rounded-md bg-app border border-hair font-mono text-[10px] text-subtle">
            {open ? (isRu ? 'Скрыть' : 'Hide') : (isRu ? 'Раскрыть' : 'Inspect')}
          </span>
        </span>
      </button>

      {open && (
        <div
          data-testid="codex-activity-body"
          className="border-t border-hair/70 px-3 py-2.5 bg-app/45 flex flex-col gap-2"
        >
          {entries.map((entry) => {
            if (entry.kind === 'thinking') {
              return (
                <div
                  key={entry.id}
                  data-testid="activity-thinking-item"
                  className="rounded-lg border border-hair/80 bg-panel/70 px-3 py-2 text-[11px] leading-relaxed select-text"
                >
                  <div className="inline-flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-primary mb-1">
                    <Brain className="h-3 w-3" />
                    <span>{isRu ? 'Мысли' : 'Thinking'}</span>
                  </div>
                  <div className="text-muted whitespace-pre-wrap break-words">{entry.text}</div>
                </div>
              );
            }

            if (entry.kind === 'guide') {
              return (
                <div
                  key={entry.id}
                  data-testid="activity-guide-item"
                  className="rounded-lg border border-[var(--imp-color-accent)]/30 bg-[var(--imp-color-accent)]/8 px-3 py-1.5 text-[11px] leading-relaxed select-text"
                >
                  <div className="inline-flex items-center gap-1.5 text-[10px] font-semibold text-[var(--imp-color-accent)]">
                    <Compass className="h-3 w-3" />
                    <span>✧ {isRu ? 'Гид' : 'Guide'}</span>
                  </div>
                  <div className="text-body mt-0.5 whitespace-pre-wrap break-words">{entry.text}</div>
                </div>
              );
            }

            return (
              <FunctionCallRow
                key={entry.id}
                call={{
                  id: entry.id,
                  tool: entry.tool || 'tool',
                  args: entry.args,
                  ok: entry.ok,
                  summary: entry.summary,
                  output: entry.output,
                  diff: entry.diff,
                  reasoning: entry.reasoning,
                  durationMs: entry.durationMs,
                }}
                isRu={isRu}
              />
            );
          })}
        </div>
      )}
    </div>
  );
};
