import React, { useState, useRef } from 'react';
import { useStickToBottom } from '../lib/stickToBottom';
import type { FilePlace } from '../types';
import { fileChangesOf, stepKind } from '../lib/fileChanges';
import { ChangedFiles } from './ChangedFiles';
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
import { tx, txCount } from '../lib/i18n';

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
  /** the gateway's two ids of one call (v1 call_id, v2 step_id): events of one call meet by them, never by tool name */
  callId?: string;
  stepId?: string;
  id: string;
  kind: 'thinking' | 'tool' | 'guide' | 'status' | 'plan';
  text?: string;
  phase?: string;
  tool?: string;
  args?: Record<string, unknown>;
  ok?: boolean;
  summary?: string;
  output?: string;
  diff?: string;
  place?: FilePlace;
  places?: FilePlace[];
  reasoning?: string;
  durationMs?: number;
  timestamp?: number;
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

/** A call with one text argument shows that text as it is (the command itself, owner 12-16: not
 * `{"command": "..."}`); a call with several arguments keeps the structured view. */
function argsForDisplay(args: Record<string, unknown>): string {
  const values = Object.values(args);
  if (values.length === 1 && typeof values[0] === 'string') return values[0];
  return JSON.stringify(args, null, 2);
}

/**
 * Panel-identical Function Call expandable card shared across Chats & Agents (Webbee Code).
 */
export const FunctionCallRow: React.FC<{
  call: UnifiedFunctionCall;
  defaultOpen?: boolean;
  terminal?: boolean;
  stepIndex?: number;
}> = ({ call, defaultOpen = false, terminal = false, stepIndex }) => {
  const [open, setOpen] = useState(defaultOpen);
  const preview = extractToolPreview(call.tool, call.args, call.summary);
  const cleanArgs = sanitizeArgsForDisplay(call.args);
  const reasoning =
    call.reasoning ||
    (typeof call.args?.reasoning === 'string' ? call.args.reasoning.trim() : '');
  const hasDetails = Boolean(cleanArgs || call.output || call.diff || reasoning);
  const running = call.ok === undefined;
  const dur = formatDuration(call.durationMs);

  if (terminal) {
    return (
      <div
        data-testid="function-call-card"
        className="rounded-lg border border-transparent hover:border-hair/80 bg-transparent transition-colors select-text"
      >
        <button
          type="button"
          onClick={() => hasDetails && setOpen((v) => !v)}
          disabled={!hasDetails}
          className={`w-full px-2 py-1 flex items-center justify-between gap-2 text-left text-xs font-mono leading-snug rounded-lg transition-colors ${
 hasDetails ? 'hover:bg-card/55 cursor-pointer' : 'cursor-default'
 }`}
        >
          <span className="inline-flex items-center gap-1.5 min-w-0 flex-1">
            {typeof stepIndex === 'number' && (
              <span className="text-2xs text-subtle/80 tabular-nums w-4 shrink-0 select-none">
                {String(stepIndex).padStart(2, '0')}
              </span>
            )}
            {running ? (
              <Loader2 className="h-3 w-3 text-primary animate-spin shrink-0" />
            ) : call.ok ? (
              <CheckCircle2 className="h-3 w-3 text-success shrink-0" />
            ) : (
              <XCircle className="h-3 w-3 text-danger shrink-0" />
            )}
            <span className="font-semibold text-body shrink-0">{call.tool}</span>
            {preview && (
              <span className="text-muted truncate min-w-0">{preview}</span>
            )}
          </span>

          <span className="inline-flex items-center gap-1.5 shrink-0">
            {dur && <span className="text-2xs text-subtle tabular-nums">{dur}</span>}
            {hasDetails && (
              open ? (
                <ChevronDown className="h-3 w-3 text-subtle shrink-0" />
              ) : (
                <ChevronRight className="h-3 w-3 text-subtle shrink-0" />
              )
            )}
          </span>
        </button>

        {open && hasDetails && (
          <div className="mx-2 mb-1.5 mt-0.5 pl-3 border-l-2 border-hair/80 py-1.5 flex flex-col gap-1.5 text-xs select-text">
            {reasoning && (
              <div className="rounded-md border border-hair/70 bg-panel/70 px-2 py-1 text-muted leading-relaxed whitespace-pre-wrap break-words font-sans">
                <span className="inline-flex items-center gap-1 text-2xs font-semibold uppercase tracking-wider text-primary mr-1.5">
                  <Brain className="h-2.5 w-2.5" />
                  {tx('functionCallBlock.thought')}
                </span>
                {reasoning}
              </div>
            )}

            {cleanArgs && (
              <pre className="p-2 rounded-md bg-panel/90 border border-hair font-mono text-[10.5px] text-body/90 overflow-x-auto whitespace-pre-wrap break-words max-h-40 overflow-y-auto">
                {argsForDisplay(cleanArgs)}
              </pre>
            )}

            {call.diff && (
              <div className="rounded-md bg-panel/90 border border-hair py-1 font-mono text-[10.5px] max-h-52 overflow-y-auto overflow-x-auto">
                {call.diff.split('\n').map((line, i) => {
                  const cls = line.startsWith('+') && !line.startsWith('+++')
                    ? 'px-2 bg-success/12 text-success whitespace-pre-wrap break-all'
                    : line.startsWith('-') && !line.startsWith('---')
                      ? 'px-2 bg-danger/12 text-danger whitespace-pre-wrap break-all'
                      : line.startsWith('@@')
                        ? 'px-2 text-primary bg-primary/10 whitespace-pre-wrap break-all'
                        : 'px-2 text-body/85 whitespace-pre-wrap break-all';
                  return (
                    <div key={i} className={cls}>
                      {line || ' '}
                    </div>
                  );
                })}
              </div>
            )}

            {call.output && (
              <pre className="p-2 rounded-md bg-panel/90 border border-hair font-mono text-[10.5px] text-muted overflow-x-auto whitespace-pre-wrap break-words max-h-48 overflow-y-auto">
                {call.output}
              </pre>
            )}
          </div>
        )}
      </div>
    );
  }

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
          <span className="text-2xs uppercase tracking-wider font-semibold text-subtle shrink-0 hidden sm:inline">
            {tx('functionCallBlock.call')}
          </span>
          <span className="font-mono font-semibold text-body shrink-0">{call.tool}</span>
          {preview && (
            <span className="text-xs font-mono text-muted truncate min-w-0">
              {preview}
            </span>
          )}
        </span>

        <span className="inline-flex items-center gap-1.5 shrink-0">
          {dur && <span className="text-2xs font-mono text-subtle tabular-nums">{dur}</span>}
          {running ? (
            <span className="inline-flex items-center gap-1 text-2xs text-primary font-medium">
              <Loader2 className="h-3 w-3 animate-spin" />
              <span className="hidden sm:inline">{tx('functionCallBlock.running')}</span>
            </span>
          ) : call.ok ? (
            <CheckCircle2 className="h-3.5 w-3.5 text-success shrink-0" />
          ) : (
            <XCircle className="h-3.5 w-3.5 text-danger shrink-0" />
          )}
        </span>
      </button>

      {open && hasDetails && (
        <div className="border-t border-hair px-3 py-2.5 bg-app/75 flex flex-col gap-2 text-xs select-text">
          {reasoning && (
            <div className="rounded-lg border border-hair bg-panel/70 px-2.5 py-1.5 text-muted leading-relaxed whitespace-pre-wrap break-words">
              <span className="inline-flex items-center gap-1 text-2xs font-semibold uppercase tracking-wider text-primary mr-1.5">
                <Brain className="h-3 w-3" />
                {tx('functionCallBlock.thought')}
              </span>
              {reasoning}
            </div>
          )}

          {cleanArgs && (
            <div className="flex flex-col gap-1">
              <div className="text-2xs font-semibold uppercase tracking-wider text-subtle">
                {tx('functionCallBlock.arguments')}
              </div>
              <pre className="p-2 surface border font-mono text-xs text-body/90 overflow-x-auto whitespace-pre-wrap break-words max-h-44 overflow-y-auto">
                {argsForDisplay(cleanArgs)}
              </pre>
            </div>
          )}

          {call.diff && (
            <div className="flex flex-col gap-1">
              <div className="text-2xs font-semibold uppercase tracking-wider text-subtle">
                Diff
              </div>
              <div className="surface border py-1 font-mono text-xs max-h-56 overflow-y-auto overflow-x-auto">
                {call.diff.split('\n').map((line, i) => {
                  const cls = line.startsWith('+') && !line.startsWith('+++')
                    ? 'px-2.5 bg-success/12 text-success whitespace-pre-wrap break-all'
                    : line.startsWith('-') && !line.startsWith('---')
                      ? 'px-2.5 bg-danger/12 text-danger whitespace-pre-wrap break-all'
                      : line.startsWith('@@')
                        ? 'px-2.5 text-primary bg-primary/10 whitespace-pre-wrap break-all'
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
              <div className="text-2xs font-semibold uppercase tracking-wider text-subtle">
                {tx('functionCallBlock.output')}
              </div>
              <pre className="p-2 surface border font-mono text-xs text-muted overflow-x-auto whitespace-pre-wrap break-words max-h-56 overflow-y-auto">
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
 * Conversational Guide dialogue bubble rendered directly in the main chat/agent flow
 * (outside the collapsible actions/thoughts trace) so the user feels a live interactive
 * conversation while tools and reasoning run alongside it.
 */
export const GuideDialogueMessage: React.FC<{
  text: string;
  phase?: string;
  live?: boolean;
  compact?: boolean;
}> = ({ text, phase, live = false, compact = false }) => {
  const clean = text.trim();
  if (!clean) return null;

  // a quiet line in Webbee's column (owner 12-13: the bordered Guide card repeated several times a turn and
  // weighed the chat down); the compass says who speaks, the words stay readable
  return (
    <div
      data-testid="guide-dialogue-message"
      data-guide-phase={phase || undefined}
      title={tx('functionCallBlock.guide')}
      className={`flex items-start gap-2 pl-1 text-muted select-text ${compact ? 'text-[13px]' : 'text-[13.5px]'} leading-relaxed`}
    >
      <Compass className={`h-3.5 w-3.5 mt-[3px] shrink-0 text-accent ${live ? 'animate-pulse' : ''}`} aria-label={tx('functionCallBlock.guide')} />
      <div className="whitespace-pre-wrap break-words">{clean}</div>
    </div>
  );
};

/**
 * Codex-style / compact terminal-style collapsible activity group for all live steps:
 * status phases, thoughts, plan updates, and Function Calls.
 * Guide dialogue beats are rendered separately in the main conversation flow via GuideDialogueMessage.
 * Automatically stays open while running so the user sees every step live in real time,
 * while honoring explicit manual collapse/expand.
 */
export const AgentActivityGroup: React.FC<{
  entries: ActivityGroupEntry[];
  running?: boolean;
  defaultOpen?: boolean;
  compact?: boolean;
  variant?: 'cards' | 'terminal';
}> = ({
  entries,
  running = false,
  defaultOpen = false,
  compact = false,
  variant = 'terminal',
}) => {
  const [manualOpen, setManualOpen] = useState<boolean | null>(null);
  const open = manualOpen !== null ? manualOpen : running || defaultOpen;
  // the steps list follows its newest step (owner 12-13: had to scroll it by hand)
  const bodyScrollRef = useRef<HTMLDivElement>(null);
  useStickToBottom(bodyScrollRef, open ? 'open' : 'closed', open);

  // Guide messages belong to the conversational flow (GuideDialogueMessage), never hidden inside steps.
  const visibleEntries = entries.filter((e) => e.kind !== 'guide');
  if (visibleEntries.length === 0) return null;

  const isTerminal = variant === 'terminal';
  const toolEntries = visibleEntries.filter((e) => e.kind === 'tool');
  const thoughtEntries = visibleEntries.filter((e) => e.kind === 'thinking');
  const statusEntries = visibleEntries.filter((e) => e.kind === 'status' || e.kind === 'plan');
  const activeTool = [...toolEntries].reverse().find((e) => e.ok === undefined);
  const activeStatus = [...statusEntries].reverse().find((e) => e.ok === undefined);
  const failedCount = toolEntries.filter((e) => e.ok === false).length;
  const lastThought = thoughtEntries[thoughtEntries.length - 1];
  const lastStatus = statusEntries[statusEntries.length - 1];

  // what the steps were spent on (owner 12-13: "a heap of steps on who knows what"), not "37 actions"
  const changes = fileChangesOf(visibleEntries);
  const parts: string[] = [];
  const changedOk = changes.filter((c) => !c.failed).length;
  const reads = toolEntries.filter((e) => stepKind(e.tool) === 'read').length;
  const commands = toolEntries.filter((e) => stepKind(e.tool) === 'command').length;
  const others = toolEntries.filter((e) => stepKind(e.tool) === 'other').length;
  if (changedOk > 0) parts.push(txCount('functionCallBlock.files_changed', changedOk));
  if (reads > 0) parts.push(tx('functionCallBlock.read', { reads }));
  if (commands > 0) parts.push(txCount('functionCallBlock.commands', commands));
  // "1 other" alone said nothing (owner 12-16): alone it is "1 action", after other parts "+1 more"
  if (others > 0) {
    const alone = parts.length === 0;
    parts.push(alone ? txCount('functionCallBlock.actions', others) : txCount('functionCallBlock.plus_more', others));
  }
  if (thoughtEntries.length > 0) {
    parts.push(txCount('functionCallBlock.thoughts', thoughtEntries.length));
  }
  if (parts.length === 0 && statusEntries.length > 0) {
    parts.push(txCount('functionCallBlock.steps', statusEntries.length));
  }

  const stepCountLabel = txCount('functionCallBlock.steps', visibleEntries.length);

  const headline = activeTool
    ? `${tx('functionCallBlock.running')} ${activeTool.tool || 'tool'}${
        extractToolPreview(activeTool.tool || '', activeTool.args, activeTool.summary)
          ? ` · ${extractToolPreview(activeTool.tool || '', activeTool.args, activeTool.summary)}`
          : ''
      }`
    : running && activeStatus?.text
      ? activeStatus.text
      : running && lastThought?.text
        ? lastThought.text.split('\n')[0].slice(0, 88)
        : running && lastStatus?.text
          ? lastStatus.text
          : parts.join(' · ') || (tx('functionCallBlock.execution_trace'));

  return (
    <div
      data-testid="codex-activity-group"
      data-variant={variant}
      className={`rounded-xl border border-hair/85 bg-panel/70 overflow-hidden select-text ${
 compact ? 'text-xs' : 'text-xs'
 }`}
    >
      <button
        type="button"
        data-testid="codex-activity-toggle"
        onClick={() => setManualOpen(!open)}
        aria-expanded={open}
        className="w-full px-2.5 py-1.5 flex items-center justify-between gap-2 text-left hover:bg-card/45 transition-colors"
      >
        <span className="inline-flex items-center gap-1.5 min-w-0 flex-1">
          {open ? (
            <ChevronDown className="h-3 w-3 text-muted shrink-0" />
          ) : (
            <ChevronRight className="h-3 w-3 text-muted shrink-0" />
          )}
          {running || activeTool ? (
            <Loader2 className="h-3 w-3 text-primary animate-spin shrink-0" />
          ) : failedCount > 0 ? (
            <XCircle className="h-3 w-3 text-warning shrink-0" />
          ) : (
            <CheckCircle2 className="h-3 w-3 text-success shrink-0" />
          )}
          {/* the summary is words in the interface font; only a running command is code (owner 12-16) */}
          <span className={`${activeTool ? 'font-mono' : ''} text-xs font-medium text-body truncate`}>{headline}</span>
        </span>

        <span className="inline-flex items-center gap-1.5 text-2xs text-muted shrink-0">
          {/* the total only when it adds something: "1 step · 1 step" said the same twice */}
          {stepCountLabel !== headline && (
            <span className="hidden sm:inline text-subtle tabular-nums">{stepCountLabel}</span>
          )}
          <span className="px-1.5 py-0.5 surface border text-2xs text-subtle">
            {open ? (tx('functionCallBlock.hide')) : (tx('functionCallBlock.steps'))}
          </span>
        </span>
      </button>

      <ChangedFiles changes={changes} />

      {open && (
        <div
          ref={bodyScrollRef}
          data-testid="codex-activity-body"
          className={`border-t border-hair/70 bg-app/60 flex flex-col ${
 isTerminal
 ? 'px-1.5 py-1.5 gap-0.5 max-h-72 overflow-y-auto'
 : 'px-3 py-2.5 gap-2'
 }`}
        >
          {visibleEntries.map((entry, idx) => {
            const stepNum = idx + 1;
            const numPrefix = String(stepNum).padStart(2, '0');

            if (entry.kind === 'status' || entry.kind === 'plan') {
              const isEntryRunning = running && entry.ok === undefined && idx === visibleEntries.length - 1;
              const dur = formatDuration(entry.durationMs);
              return (
                <div
                  key={entry.id}
                  data-testid={entry.kind === 'plan' ? 'activity-plan-item' : 'activity-status-item'}
                  className="px-2 py-1 rounded-lg flex items-start justify-between gap-2 text-xs leading-snug select-text"
                >
                  <span className="inline-flex items-start gap-1.5 min-w-0 flex-1">
                    <span className="text-2xs text-subtle/80 tabular-nums w-4 shrink-0 pt-0.5 select-none">
                      {numPrefix}
                    </span>
                    {isEntryRunning ? (
                      <Loader2 className="h-3 w-3 text-primary animate-spin shrink-0 mt-0.5" />
                    ) : entry.ok === false ? (
                      <XCircle className="h-3 w-3 text-danger shrink-0 mt-0.5" />
                    ) : (
                      <TerminalIcon className="h-3 w-3 text-primary/80 shrink-0 mt-0.5" />
                    )}
                    <span className="text-body/90 break-words min-w-0">
                      {entry.phase && (
                        <span className="text-primary font-semibold mr-1.5">{entry.phase}</span>
                      )}
                      <span className={isEntryRunning ? 'text-body' : 'text-muted'}>
                        {entry.text || entry.summary}
                      </span>
                    </span>
                  </span>
                  {dur && (
                    <span className="text-2xs text-subtle tabular-nums shrink-0">{dur}</span>
                  )}
                </div>
              );
            }

            if (entry.kind === 'thinking') {
              if (isTerminal) {
                return (
                  <div
                    key={entry.id}
                    data-testid="activity-thinking-item"
                    className="px-2 py-1 rounded-lg flex items-start gap-1.5 text-xs leading-snug select-text"
                  >
                    <span className="font-mono text-2xs text-subtle/80 tabular-nums w-4 shrink-0 pt-0.5 select-none">
                      {numPrefix}
                    </span>
                    <Brain className="h-3 w-3 text-primary/85 shrink-0 mt-0.5" />
                    <div className="min-w-0 flex-1 text-muted whitespace-pre-wrap break-words">
                      <span className="font-mono text-2xs uppercase tracking-wider text-primary/90 font-semibold mr-1.5">
                        {tx('functionCallBlock.think')}
                      </span>
                      {entry.text}
                    </div>
                  </div>
                );
              }
              return (
                <div
                  key={entry.id}
                  data-testid="activity-thinking-item"
                  className="rounded-lg border border-hair/80 bg-panel/70 px-3 py-2 text-xs leading-relaxed select-text"
                >
                  <div className="inline-flex items-center gap-1.5 text-2xs font-semibold uppercase tracking-wider text-primary mb-1">
                    <Brain className="h-3 w-3" />
                    <span>{tx('functionCallBlock.thinking')}</span>
                  </div>
                  <div className="text-muted whitespace-pre-wrap break-words">{entry.text}</div>
                </div>
              );
            }

            if (entry.kind === 'guide') {
              if (isTerminal) {
                return (
                  <div
                    key={entry.id}
                    data-testid="activity-guide-item"
                    className="px-2 py-1 rounded-lg bg-accent/8 flex items-start gap-1.5 text-xs leading-snug select-text"
                  >
                    <span className="font-mono text-2xs text-subtle/80 tabular-nums w-4 shrink-0 pt-0.5 select-none">
                      {numPrefix}
                    </span>
                    <Compass className="h-3 w-3 text-accent shrink-0 mt-0.5" />
                    <div className="min-w-0 flex-1 text-body whitespace-pre-wrap break-words">
                      <span className="font-mono text-2xs font-semibold text-accent mr-1.5">
                        ✧ {tx('functionCallBlock.guide_2')}
                      </span>
                      {entry.text}
                    </div>
                  </div>
                );
              }
              return (
                <div
                  key={entry.id}
                  data-testid="activity-guide-item"
                  className="rounded-lg border border-accent/30 bg-accent/8 px-3 py-1.5 text-xs leading-relaxed select-text"
                >
                  <div className="inline-flex items-center gap-1.5 text-2xs font-semibold text-accent">
                    <Compass className="h-3 w-3" />
                    <span>✧ {tx('functionCallBlock.guide')}</span>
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
                terminal={isTerminal}
                stepIndex={stepNum}
              />
            );
          })}
        </div>
      )}
    </div>
  );
};
