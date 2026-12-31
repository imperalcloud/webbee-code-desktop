import type { ActivityGroupEntry } from '@imperal/ui-kit/work';
import { guideLine } from '../../lib/proofs';
import type { ConversationMessage } from '@imperal/ui-kit/work';
import { tx } from '../../lib/i18n';

// the phases with a label of their own: chatStreamSteps.phase.<phase> in the language files
const PHASES_WITH_LABEL = new Set([
  'context', 'brain', 'render', 'memory', 'routing', 'planning', 'plan', 'thinking', 'reasoning', 'progress', 'tool_call', 'tools', 'executing', 'generating', 'streaming', 'verifying', 'checking', 'working',
]);

export function formatChatPhaseLabel(phase: string): string {
  const key = phase.trim().toLowerCase();
  if (PHASES_WITH_LABEL.has(key)) return tx(`chatStreamSteps.phase.${key}`);
  return phase.trim() || (tx('chatStreamSteps.working'));
}

/**
 * The one calm line under the avatar while Webbee works (owner 12-18: "a beautiful line, whole and clear, not a box").
 * The newest step in plain words: what she is doing now, a tool by its own short summary, never a step log.
 */
export function liveTurnLine(steps: ActivityGroupEntry[], phase?: string | null): string {
  for (let i = steps.length - 1; i >= 0; i--) {
    const st = steps[i];
    if (st.kind === 'guide') continue;
    if (st.kind === 'tool') {
      const what = (st.summary || '').trim();
      return what && what.length <= 90 ? what : tx('chatStreamSteps.live.tool');
    }
    if (st.kind === 'thinking') return tx('chatStreamSteps.live.thinking');
    const key = (st.phase || '').trim().toLowerCase();
    if (key && LIVE_PHASES.has(key)) return tx(`chatStreamSteps.live.${key}`);
    // the gateway's own status words ("Processing...") are English and say nothing: her own calm word instead
    return tx('chatStreamSteps.live.thinking');
  }
  const key = (phase || '').trim().toLowerCase();
  return key && LIVE_PHASES.has(key) ? tx(`chatStreamSteps.live.${key}`) : '';
}

const LIVE_PHASES = new Set(['context', 'memory', 'thinking', 'planning', 'routing', 'executing', 'generating', 'streaming', 'render', 'verifying', 'checking']);

type ActivityEntryWithAttachments = ActivityGroupEntry & {
  attachments?: Array<Record<string, unknown>>;
};

export function completePendingSteps(
  steps: ActivityGroupEntry[],
  nowMs: number,
  includeTools = false
): void {
  for (let i = 0; i < steps.length; i++) {
    const item = steps[i];
    if (
      (item.kind === 'status' || (includeTools && item.kind === 'tool')) &&
      item.ok === undefined
    ) {
      steps[i] = {
        ...item,
        ok: true,
        durationMs:
          item.durationMs ??
          (typeof item.timestamp === 'number' ? Math.max(0, nowMs - item.timestamp) : undefined),
      };
    }
  }
}

function formatSummaryFacts(raw: unknown): string | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const facts = raw as Record<string, unknown>;
  const parts: string[] = [];
  if (typeof facts.entity_kind === 'string' && facts.entity_kind.trim()) {
    parts.push(facts.entity_kind.trim());
  }
  if (typeof facts.count === 'number' && Number.isFinite(facts.count)) {
    parts.push(`${facts.count}`);
  }
  if (Array.isArray(facts.ids) && facts.ids.length > 0) {
    const previewIds = facts.ids
      .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
      .slice(0, 3);
    if (previewIds.length > 0) {
      parts.push(previewIds.join(', '));
    }
  }
  return parts.length > 0 ? parts.join(' · ') : undefined;
}

function findMatchingToolIndex(
  steps: ActivityGroupEntry[],
  opts: { id?: string; toolName?: string; preferOpen?: boolean }
): number {
  const { id, toolName, preferOpen = true } = opts;
  if (id) {
    const exact = steps.findIndex((s) => s.id === id);
    if (exact >= 0) return exact;
  }
  if (toolName) {
    // Search from the newest entry backward so repeated calls to the same tool match the latest one.
    for (let i = steps.length - 1; i >= 0; i--) {
      const s = steps[i];
      if (s.kind === 'tool' && s.tool === toolName && (!preferOpen || s.ok === undefined)) {
        return i;
      }
    }
  }
  if (preferOpen) {
    for (let i = steps.length - 1; i >= 0; i--) {
      const s = steps[i];
      if (s.kind === 'tool' && s.ok === undefined) return i;
    }
  }
  return -1;
}

/**
 * Pure reducer for Imperal Gateway `/v1/chat/turn/{assistant_message_id}/stream` SSE events.
 * Supports the canonical gateway EVENT_TYPES whitelist:
 * - status: { phase, label? }
 * - thinking: { delta }
 * - guide: { phase: "opening" | "beat", text }
 * - progress: { llm_text, step_id }
 * - tool_call (v1): { call_id, app_id, tool, intent }
 * - tool_result (v1): { call_id, ok, duration_ms, summary, price }
 * - step_started (v2 dual-emit): { step_id, kind, ts, app_id?, tool?, intent?, args? }
 * - step_finished (v2 dual-emit): { step_id, ok, duration_ms, summary_facts, ts, tokens? }
 * Plus backward-compatible aliases for legacy/local events.
 */
export function appendChatStreamStep(
  steps: ActivityGroupEntry[],
  eventName: string,
  data: Record<string, unknown>,
  nowMs = Date.now()
): { phase?: string; changed: boolean } {
  const ev = eventName.trim().toLowerCase();

  if (ev === 'status') {
    const phase = String(data.phase || data.step || 'working');
    if (data.tool) {
      completePendingSteps(steps, nowMs, false);
      const toolName = String(data.tool);
      const rawArgs =
        data.args && typeof data.args === 'object'
          ? (data.args as Record<string, unknown>)
          : undefined;
      const okVal = typeof data.ok === 'boolean' ? data.ok : undefined;
      const summaryVal = data.summary ? String(data.summary) : undefined;
      const outputVal =
        typeof data.output === 'string'
          ? data.output
          : typeof data.result === 'string'
            ? data.result
            : undefined;
      const reasoningVal =
        typeof data.reasoning === 'string'
          ? data.reasoning
          : typeof data.intent === 'string'
            ? data.intent
            : undefined;
      const existingIdx =
        okVal !== undefined
          ? findMatchingToolIndex(steps, { toolName, preferOpen: true })
          : -1;
      if (existingIdx >= 0) {
        const prevAct = steps[existingIdx];
        steps[existingIdx] = {
          ...prevAct,
          ok: okVal,
          args: rawArgs ?? prevAct.args,
          summary: summaryVal ?? prevAct.summary,
          output: outputVal ?? prevAct.output,
          reasoning: reasoningVal ?? prevAct.reasoning,
          durationMs:
            typeof data.duration_ms === 'number'
              ? data.duration_ms
              : typeof prevAct.timestamp === 'number'
                ? Math.max(0, nowMs - prevAct.timestamp)
                : prevAct.durationMs,
        };
      } else {
        steps.push({
          id: `tool_${nowMs}_${steps.length}`,
          kind: 'tool',
          tool: toolName,
          args: rawArgs,
          ok: okVal,
          summary: summaryVal,
          output: outputVal,
          reasoning: reasoningVal,
          durationMs: typeof data.duration_ms === 'number' ? data.duration_ms : undefined,
          timestamp: nowMs,
        });
      }
      return { phase, changed: true };
    }

    const label =
      String(data.label || data.message || data.text || data.detail || '').trim() ||
      formatChatPhaseLabel(phase);
    const last = steps[steps.length - 1];
    if (last && last.kind === 'status' && last.phase === phase && last.text === label) {
      return { phase, changed: false };
    }
    completePendingSteps(steps, nowMs, false);
    steps.push({
      id: `status_${nowMs}_${steps.length}`,
      kind: 'status',
      phase,
      text: label,
      timestamp: nowMs,
    });
    return { phase, changed: true };
  }

  if (ev === 'progress') {
    const stepId = typeof data.step_id === 'string' && data.step_id.trim() ? data.step_id.trim() : '';
    const progressText = String(data.llm_text || data.text || data.message || '').trim();
    if (!progressText) return { changed: false };
    const existingIdx = stepId ? steps.findIndex((s) => s.id === `progress_${stepId}`) : -1;
    if (existingIdx >= 0) {
      const prev = steps[existingIdx];
      if (prev.text === progressText) return { phase: 'progress', changed: false };
      steps[existingIdx] = { ...prev, text: progressText };
      return { phase: 'progress', changed: true };
    }
    completePendingSteps(steps, nowMs, false);
    steps.push({
      id: stepId ? `progress_${stepId}` : `progress_${nowMs}_${steps.length}`,
      kind: 'status',
      phase: 'progress',
      text: progressText,
      timestamp: nowMs,
    });
    return { phase: 'progress', changed: true };
  }

  if (
    ev === 'thinking' ||
    ev === 'thought' ||
    ev === 'reasoning' ||
    ev === 'thinking_delta' ||
    ev === 'reasoning_delta'
  ) {
    const hasDeltaField = typeof data.delta === 'string' && data.delta.length > 0;
    const thoughtText = String(
      data.delta || data.text || data.thought || data.reasoning || data.content || ''
    );
    if (!thoughtText) return { changed: false };
    completePendingSteps(steps, nowMs, false);
    const isDelta = hasDeltaField || ev === 'thinking_delta' || ev === 'reasoning_delta';
    const last = steps[steps.length - 1];
    if (isDelta && last && last.kind === 'thinking') {
      steps[steps.length - 1] = { ...last, text: `${last.text || ''}${thoughtText}` };
    } else {
      steps.push({
        id: `think_${nowMs}_${steps.length}`,
        kind: 'thinking',
        text: thoughtText,
        timestamp: nowMs,
      });
    }
    return { phase: 'thinking', changed: true };
  }

  if (
    ev === 'tool_call' ||
    ev === 'step_started' ||
    ev === 'tool_start' ||
    ev === 'tool_request' ||
    ev === 'function_call' ||
    ev === 'tool_activity'
  ) {
    if (ev === 'tool_activity') {
      const statusStr = String(data.status || data.state || '').trim().toLowerCase();
      const hasFinishedStatus =
        typeof data.ok === 'boolean' ||
        statusStr === 'done' ||
        statusStr === 'completed' ||
        statusStr === 'ok' ||
        statusStr === 'error' ||
        statusStr === 'failed';
      const toolName = String(data.tool || data.name || data.function || '').trim();
      if (!toolName) {
        const label = String(data.summary || data.label || data.text || data.message || '').trim();
        if (!label) return { changed: false };
        completePendingSteps(steps, nowMs, false);
        steps.push({
          id: String(data.call_id || data.step_id || `tool_act_${nowMs}_${steps.length}`),
          kind: 'status',
          phase: 'tool_call',
          text: label,
          ok: hasFinishedStatus ? (typeof data.ok === 'boolean' ? data.ok : statusStr !== 'error' && statusStr !== 'failed') : undefined,
          timestamp: nowMs,
        });
        return { phase: 'tool_call', changed: true };
      }
      if (hasFinishedStatus) {
        return appendChatStreamStep(steps, 'tool_result', {
          ...data,
          ok: typeof data.ok === 'boolean' ? data.ok : statusStr !== 'error' && statusStr !== 'failed',
        }, nowMs);
      }
    }
    completePendingSteps(steps, nowMs, false);
    const rawId = String(data.call_id || data.step_id || data.req_id || '').trim();
    const rawTool = String(data.tool || data.name || data.function || '').trim();
    const appId = typeof data.app_id === 'string' && data.app_id.trim() ? data.app_id.trim() : '';
    const stepKind = typeof data.kind === 'string' && data.kind.trim() ? data.kind.trim() : '';

    // Non-tool v2 step_started (e.g. phase/llm step without tool name) renders as compact status
    if (ev === 'step_started' && !rawTool) {
      const label =
        (typeof data.intent === 'string' && data.intent.trim()) ||
        formatChatPhaseLabel(stepKind || 'working');
      const id = rawId || `step_${nowMs}_${steps.length}`;
      const existing = steps.findIndex((s) => s.id === id);
      if (existing >= 0) {
        steps[existing] = { ...steps[existing], text: label };
      } else {
        steps.push({
          id,
          kind: 'status',
          phase: stepKind || 'working',
          text: label,
          timestamp: nowMs,
        });
      }
      return { phase: stepKind || 'working', changed: true };
    }

    const toolName = rawTool || 'tool';
    const displayTool = appId && !toolName.includes('.') ? `${appId}.${toolName}` : toolName;
    const rawArgs =
      (data.args && typeof data.args === 'object' ? (data.args as Record<string, unknown>) : undefined) ||
      (data.arguments && typeof data.arguments === 'object'
        ? (data.arguments as Record<string, unknown>)
        : undefined);
    const reasoningVal =
      (typeof data.intent === 'string' && data.intent.trim()) ||
      (typeof data.reasoning === 'string' && data.reasoning.trim()) ||
      (rawArgs && typeof rawArgs.reasoning === 'string' && rawArgs.reasoning.trim()) ||
      undefined;

    // Dual-emit: the gateway sends every call twice - tool_call (v1, call_id) and step_started (v2, step_id).
    // The two events of ONE call meet on an open step of the same tool whose slot for this version is still
    // free; a second call of the same tool (owner 12-13: extension calls were lost) finds no free slot -> its own row.
    const isV2 = ev === 'step_started';
    const myId = rawId || undefined;
    let existingIdx = myId
      ? steps.findIndex((s) => s.id === myId || (isV2 ? s.stepId === myId : s.callId === myId))
      : -1;
    if (existingIdx < 0) {
      for (let i = steps.length - 1; i >= 0; i--) {
        const s = steps[i];
        const sameTool = s.tool === displayTool || s.tool === rawTool || Boolean(rawTool && s.tool?.endsWith(`.${rawTool}`));
        const slotFree = isV2 ? !s.stepId : !s.callId;
        if (s.kind === 'tool' && s.ok === undefined && sameTool && slotFree && (isV2 ? Boolean(s.callId) : Boolean(s.stepId))) {
          existingIdx = i;
          break;
        }
      }
    }

    if (existingIdx >= 0) {
      const prev = steps[existingIdx];
      steps[existingIdx] = {
        ...prev,
        tool: displayTool || prev.tool,
        args: rawArgs ?? prev.args,
        reasoning: reasoningVal ?? prev.reasoning,
        ...(myId ? (isV2 ? { stepId: myId } : { callId: myId }) : {}),
      };
      return { phase: 'tool_call', changed: true };
    }

    steps.push({
      id: rawId || `tool_${nowMs}_${steps.length}`,
      kind: 'tool',
      tool: displayTool,
      args: rawArgs,
      reasoning: reasoningVal,
      timestamp: nowMs,
      ...(myId ? (isV2 ? { stepId: myId } : { callId: myId }) : {}),
    });
    return { phase: 'tool_call', changed: true };
  }

  if (
    ev === 'tool_result' ||
    ev === 'step_finished' ||
    ev === 'tool_done' ||
    ev === 'function_result'
  ) {
    const resObj =
      data.result && typeof data.result === 'object'
        ? (data.result as Record<string, unknown>)
        : null;
    const rawId = String(data.call_id || data.step_id || data.req_id || '').trim();
    const rawTool = String(data.tool || data.name || '').trim();
    const okVal =
      typeof data.ok === 'boolean'
        ? data.ok
        : typeof resObj?.ok === 'boolean'
          ? resObj.ok
          : true;
    const outputVal =
      typeof data.output === 'string'
        ? data.output
        : typeof resObj?.content === 'string'
          ? resObj.content
          : typeof resObj?.output === 'string'
            ? resObj.output
            : typeof data.content === 'string'
              ? data.content
              : undefined;
    const factsSummary = formatSummaryFacts(data.summary_facts);
    const summaryVal =
      (typeof data.summary === 'string' && data.summary.trim() ? data.summary.trim() : undefined) ||
      (typeof resObj?.summary === 'string' && resObj.summary.trim()
        ? resObj.summary.trim()
        : undefined) ||
      factsSummary;

    // Try exact id match first, then open matching tool, then latest tool if dual-emit already closed it.
    let idx = rawId ? steps.findIndex((a) => a.id === rawId || a.callId === rawId || a.stepId === rawId) : -1;
    if (idx < 0) {
      idx = findMatchingToolIndex(steps, { toolName: rawTool || undefined, preferOpen: true });
    }
    if (idx < 0 && ev === 'step_finished') {
      // Gateway dual-emits tool_result (v1) + step_finished (v2) with different ids (call_id vs step_id).
      // If the latest tool entry was just completed within 2s, enrich it instead of pushing a duplicate.
      for (let i = steps.length - 1; i >= 0; i--) {
        const s = steps[i];
        if (s.kind === 'tool' && typeof s.timestamp === 'number' && nowMs - s.timestamp < 15_000) {
          idx = i;
          break;
        }
      }
    }

    const rawAttachments = Array.isArray(data.attachments)
      ? (data.attachments.filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object')))
      : Array.isArray(resObj?.attachments)
        ? (resObj.attachments.filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object')))
        : undefined;
    const attachmentsVal = rawAttachments && rawAttachments.length > 0 ? rawAttachments : undefined;

    if (idx >= 0) {
      const prev = steps[idx] as ActivityEntryWithAttachments;
      const updated: ActivityEntryWithAttachments = {
        ...prev,
        ok: okVal,
        summary: prev.summary || summaryVal,
        output: outputVal ?? prev.output,
        attachments: attachmentsVal ?? prev.attachments,
        durationMs:
          typeof data.duration_ms === 'number'
            ? data.duration_ms
            : prev.durationMs ??
              (typeof prev.timestamp === 'number' ? Math.max(0, nowMs - prev.timestamp) : undefined),
      };
      steps[idx] = updated;
      return { phase: 'working', changed: true };
    }

    if (ev === 'step_finished' && !rawTool) {
      // Non-tool finished event with no matching step: ignore gracefully.
      return { phase: 'working', changed: false };
    }

    const created: ActivityEntryWithAttachments = {
      id: rawId || `tool_res_${nowMs}_${steps.length}`,
      kind: 'tool',
      tool: rawTool || 'tool',
      ok: okVal,
      summary: summaryVal,
      output: outputVal,
      attachments: attachmentsVal,
      durationMs: typeof data.duration_ms === 'number' ? data.duration_ms : undefined,
      timestamp: nowMs,
    };
    steps.push(created);
    return { phase: 'working', changed: true };
  }

  if (ev === 'guide') {
    const line = guideLine(data) || String(data.text || data.message || '').trim();
    if (!line) return { changed: false };
    completePendingSteps(steps, nowMs, false);
    steps.push({
      id: `guide_${nowMs}_${steps.length}`,
      kind: 'guide',
      text: line,
      ok: true,
      timestamp: nowMs,
    });
    return { changed: true };
  }

  if (ev === 'plan' || ev === 'todo' || ev === 'todos') {
    const todos = Array.isArray(data.todos) ? (data.todos as Array<Record<string, unknown>>) : [];
    const activeTodo = todos.find((x) => x.status === 'in_progress') || todos[0];
    const doneCount = todos.filter((x) => x.status === 'completed').length;
    const planText =
      String(data.text || data.summary || '').trim() ||
      (activeTodo
        ? `${doneCount}/${todos.length} · ${String(activeTodo.content || '')}`
        : '');
    if (!planText) return { changed: false };
    completePendingSteps(steps, nowMs, false);
    steps.push({
      id: `plan_${nowMs}_${steps.length}`,
      kind: 'plan',
      text: planText,
      ok: true,
      timestamp: nowMs,
    });
    return { phase: 'planning', changed: true };
  }

  return { changed: false };
}

/**
 * Extracts persisted steps & guide beats from `GET /v1/conversations/{id}/messages` metadata.
 * Gateway persists tool steps under `metadata.steps` and guide beats under `metadata.guide` (`string[]`).
 */
export function extractPersistedMessageSteps(msg: ConversationMessage): ActivityGroupEntry[] {
  // Gateway `to_bubble` flattens turn metadata onto the root of the message (`steps`, `actions`, `tool_calls`,
  // `activity`, `tools`, `guide`, `thinking`, `_functions_called`, `_action_meta`); older payloads nest them under
  // `metadata` — read both canonically so every surface (Desktop, Panel, Mobile, CLI/MCP) renders identical turns.
  const top = msg.raw && typeof msg.raw === 'object' ? (msg.raw as Record<string, unknown>) : {};
  const nested = msg.metadata && typeof msg.metadata === 'object' ? (msg.metadata as Record<string, unknown>) : {};
  const actionMeta =
    nested._action_meta && typeof nested._action_meta === 'object'
      ? (nested._action_meta as Record<string, unknown>)
      : top._action_meta && typeof top._action_meta === 'object'
        ? (top._action_meta as Record<string, unknown>)
        : {};
  const pickArr = (k: string) =>
    Array.isArray(nested[k])
      ? nested[k]
      : Array.isArray(top[k])
        ? top[k]
        : Array.isArray(actionMeta[k])
          ? actionMeta[k]
          : undefined;
  const pickText = (k: string) =>
    typeof nested[k] === 'string' && nested[k].trim()
      ? nested[k].trim()
      : typeof top[k] === 'string' && top[k].trim()
        ? top[k].trim()
        : undefined;
  const meta: Record<string, unknown> = {
    ...actionMeta,
    ...nested,
    ...(pickArr('guide') ? { guide: pickArr('guide') } : {}),
    ...(pickArr('steps') ? { steps: pickArr('steps') } : {}),
    ...(pickArr('actions') ? { actions: pickArr('actions') } : {}),
    ...(pickArr('tool_calls') ? { tool_calls: pickArr('tool_calls') } : {}),
    ...(pickArr('activity') ? { activity: pickArr('activity') } : {}),
    ...(pickArr('tools') ? { tools: pickArr('tools') } : {}),
    ...(pickArr('_functions_called') ? { _functions_called: pickArr('_functions_called') } : {}),
    ...(pickArr('thinking')
      ? { thinking: pickArr('thinking') }
      : pickText('thinking')
        ? { thinking: pickText('thinking') }
        : pickText('reasoning')
          ? { thinking: pickText('reasoning') }
          : {}),
  };
  if (!Object.keys(meta).length) return [];
  const entries: ActivityGroupEntry[] = [];

  if (Array.isArray(meta.guide)) {
    for (let i = 0; i < meta.guide.length; i++) {
      const g = meta.guide[i];
      const text =
        typeof g === 'string'
          ? g.trim()
          : g && typeof g === 'object'
            ? String((g as Record<string, unknown>).text || (g as Record<string, unknown>).message || '').trim()
            : '';
      if (text) {
        entries.push({
          id: `${msg.id}_guide_${i}`,
          kind: 'guide',
          text,
          ok: true,
        });
      }
    }
  }

  if (typeof meta.thinking === 'string' && meta.thinking.trim()) {
    entries.push({
      id: `${msg.id}_thinking_0`,
      kind: 'thinking',
      text: meta.thinking.trim(),
      ok: true,
    });
  } else if (Array.isArray(meta.thinking)) {
    for (let i = 0; i < meta.thinking.length; i++) {
      const th = meta.thinking[i];
      const text =
        typeof th === 'string'
          ? th.trim()
          : th && typeof th === 'object'
            ? String((th as Record<string, unknown>).text || (th as Record<string, unknown>).thought || '').trim()
            : '';
      if (text) {
        entries.push({
          id: `${msg.id}_thinking_${i}`,
          kind: 'thinking',
          text,
          ok: true,
        });
      }
    }
  }

  const rawSteps = Array.isArray(meta.steps)
    ? meta.steps
    : Array.isArray(meta.activity)
      ? meta.activity
      : Array.isArray(meta.actions)
        ? meta.actions
        : Array.isArray(meta.tool_calls)
          ? meta.tool_calls
          : Array.isArray(meta.tools)
            ? meta.tools
            : [];

  for (let i = 0; i < rawSteps.length; i++) {
    const item = rawSteps[i];
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const rawTool =
      typeof rec.tool === 'string'
        ? rec.tool
        : typeof rec.tool_name === 'string'
          ? rec.tool_name
          : typeof rec.name === 'string'
            ? rec.name
            : typeof rec.function === 'string'
              ? rec.function
              : '';
    const appId = typeof rec.app_id === 'string' ? rec.app_id.trim() : '';
    const tool = appId && rawTool && !rawTool.includes('.') ? `${appId}.${rawTool}` : rawTool;
    const rawKind = typeof rec.kind === 'string' ? rec.kind : typeof rec.type === 'string' ? rec.type : '';
    if (
      rawKind === 'status' ||
      rawKind === 'plan' ||
      rawKind === 'thinking' ||
      rawKind === 'guide'
    ) {
      const text = String(rec.text || rec.summary || rec.intent || rec.message || rec.title || rec.label || '').trim();
      if (text) {
        entries.push({
          id: String(rec.id || `${msg.id}_step_${i}`),
          kind: rawKind,
          text,
          phase: typeof rec.phase === 'string' ? rec.phase : undefined,
          ok: typeof rec.ok === 'boolean' ? rec.ok : true,
          durationMs: typeof rec.duration_ms === 'number' ? rec.duration_ms : undefined,
        });
      }
    } else if (tool) {
      const rawArgs =
        (rec.args && typeof rec.args === 'object' ? (rec.args as Record<string, unknown>) : undefined) ||
        (rec.arguments && typeof rec.arguments === 'object'
          ? (rec.arguments as Record<string, unknown>)
          : undefined) ||
        (rec.input && typeof rec.input === 'object' ? (rec.input as Record<string, unknown>) : undefined);
      const outputVal =
        typeof rec.output === 'string'
          ? rec.output
          : typeof rec.result === 'string'
            ? rec.result
            : typeof rec.content === 'string'
              ? rec.content
              : undefined;
      entries.push({
        id: String(rec.id || rec.call_id || rec.step_id || `${msg.id}_tool_${i}`),
        kind: 'tool',
        tool,
        args: rawArgs,
        ok: typeof rec.ok === 'boolean' ? rec.ok : rec.is_error === true ? false : true,
        summary:
          (typeof rec.summary === 'string' && rec.summary) ||
          formatSummaryFacts(rec.summary_facts),
        output: outputVal,
        reasoning:
          (typeof rec.reasoning === 'string' && rec.reasoning) ||
          (typeof rec.intent === 'string' && rec.intent) ||
          undefined,
        durationMs: typeof rec.duration_ms === 'number' ? rec.duration_ms : undefined,
      });
    }
  }

  if (Array.isArray(meta._functions_called) && meta._functions_called.length > 0) {
    mergeFunctionsCalled(entries, meta._functions_called);
  }
  return entries;
}

export type ActivityTimelineSegment =
  | { kind: 'guide'; id: string; text: string; timestamp?: number }
  | { kind: 'activity'; id: string; entries: ActivityGroupEntry[] };

/**
 * Splits an interleaved stream of steps into conversational Guide dialogue messages
 * and collapsible activity/thought groups while preserving exact chronological order.
 */
export function splitActivitySegments(entries: ActivityGroupEntry[]): ActivityTimelineSegment[] {
  const segments: ActivityTimelineSegment[] = [];
  let pendingActivity: ActivityGroupEntry[] = [];

  const flushActivity = () => {
    if (pendingActivity.length === 0) return;
    segments.push({
      kind: 'activity',
      id: `act_${pendingActivity[0].id}`,
      entries: pendingActivity,
    });
    pendingActivity = [];
  };

  for (const entry of entries) {
    if (entry.kind === 'guide') {
      const clean = (entry.text || '').trim();
      if (!clean) continue;
      flushActivity();
      const prev = segments[segments.length - 1];
      if (prev && prev.kind === 'guide' && prev.text === clean) {
        continue;
      }
      segments.push({
        kind: 'guide',
        id: entry.id,
        text: clean,
        timestamp: entry.timestamp,
      });
    } else {
      pendingActivity.push(entry);
    }
  }

  flushActivity();
  return segments;
}


/**
 * The turn's "functions called" list at the end, merged into the steps by count (owner 12-13: extension calls were
 * missing): a tool called twice appears twice; "notes.create" and "create" are the same call.
 */
export function mergeFunctionsCalled(steps: ActivityGroupEntry[], called: unknown[]): boolean {
  const same = (a: string, b: string) => a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`);
  const want = new Map<string, number>();
  for (const fn of called) {
    const name = typeof fn === 'string' ? fn : String((fn as { name?: string })?.name || '').trim();
    if (!name) continue;
    want.set(name, (want.get(name) || 0) + 1);
  }
  let changed = false;
  for (const [name, n] of want) {
    const have = steps.filter((s) => s.kind === 'tool' && s.tool && same(s.tool, name)).length;
    for (let k = have; k < n; k += 1) {
      steps.push({ id: `fn_${name}_${k}_${steps.length}`, kind: 'tool', tool: name, ok: true });
      changed = true;
    }
  }
  return changed;
}
