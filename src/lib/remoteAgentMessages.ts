/**
 * Clean human-readable formatting for observed remote / CLI / cloud agent messages (#11).
 *
 * Terminal and MCP agents often persist raw tool-transcript markers (`[tool_use ...]`,
 * `[tool_result]`, JSON tool payloads, or `role: "tool"` / `role: "system"` entries)
 * inside conversation history. Rendering those verbatim as chat bubbles produces
 * walls of raw code/JSON. This module splits technical tool traffic into structured
 * ActivityGroupEntry steps while preserving clean human-readable prose for the bubble.
 */

import type { ActivityGroupEntry, ConversationMessage } from '@imperal/ui-kit/work';

export interface CleanedRemoteMessage {
  /** Human-readable prose to show in the chat bubble (empty if purely technical). */
  cleanText: string;
  /** Extracted tool/activity steps to show in the compact ActivityGroup. */
  steps: ActivityGroupEntry[];
  /** True when the message only carried technical tool I/O and no prose. */
  technicalOnly: boolean;
}

const TOOL_USE_LINE_RE = /^\[tool_use\s+([^\]]+)\](.*)$/i;
const TOOL_RESULT_LINE_RE = /^\[tool_result(?:\s+[^\]]*)?\](.*)$/i;
const TOOL_RESULT_XML_RE = /<tool_(?:use|call|result)[^>]*>[\s\S]*?<\/tool_(?:use|call|result)>/gi;

function summarizeJsonPayload(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const name =
          (typeof parsed.tool === 'string' && parsed.tool) ||
          (typeof parsed.name === 'string' && parsed.name) ||
          (typeof parsed.function === 'string' && parsed.function) ||
          '';
        const target =
          (typeof parsed.path === 'string' && parsed.path) ||
          (typeof parsed.command === 'string' && parsed.command.slice(0, 60)) ||
          (typeof parsed.query === 'string' && parsed.query.slice(0, 60)) ||
          (typeof parsed.url === 'string' && parsed.url.slice(0, 60)) ||
          (typeof parsed.error === 'string' && parsed.error.slice(0, 80)) ||
          (typeof parsed.message === 'string' && parsed.message.slice(0, 80)) ||
          '';
        if (name && target) return `${name}: ${target}`;
        if (name) return name;
        if (target) return target;
        const keys = Object.keys(parsed).slice(0, 4);
        if (keys.length > 0) return keys.join(', ');
      }
    } catch {
      // fall through to truncated text
    }
  }
  const oneLine = trimmed.replace(/\s+/g, ' ');
  return oneLine.length > 96 ? `${oneLine.slice(0, 93)}...` : oneLine;
}

function isPureTechnicalRole(role: string): boolean {
  const r = role.trim().toLowerCase();
  return r === 'tool' || r === 'function' || r === 'tool_result' || r === 'tool_call';
}

function looksLikeRawJsonBlob(text: string): boolean {
  const t = text.trim();
  if (t.length < 2) return false;
  if (!((t.startsWith('{') && t.endsWith('}')) || (t.startsWith('[') && t.endsWith(']')))) {
    return false;
  }
  try {
    const parsed = JSON.parse(t);
    if (Array.isArray(parsed)) return true;
    if (parsed && typeof parsed === 'object') {
      const obj = parsed as Record<string, unknown>;
      return (
        'tool' in obj ||
        'tool_call' in obj ||
        'tool_calls' in obj ||
        'function' in obj ||
        'exit_code' in obj ||
        'stdout' in obj ||
        'stderr' in obj ||
        'ok' in obj ||
        'status' in obj ||
        'result' in obj ||
        'path' in obj ||
        'command' in obj
      );
    }
  } catch {
    return false;
  }
  return false;
}

export function cleanRemoteAgentMessage(
  msg: ConversationMessage,
  isObservedRemote: boolean
): CleanedRemoteMessage {
  const rawContent = String(msg.content || '');
  const role = String(msg.role || 'assistant');

  if (!isObservedRemote && !isPureTechnicalRole(role)) {
    return { cleanText: rawContent, steps: [], technicalOnly: false };
  }

  const steps: ActivityGroupEntry[] = [];
  const rawObj = msg.raw && typeof msg.raw === 'object' ? (msg.raw as Record<string, unknown>) : null;
  const msgId = msg.id || 'remote_msg';

  // 1. Pure tool/function role messages become a single compact activity step
  if (isPureTechnicalRole(role)) {
    const toolName =
      (typeof rawObj?.name === 'string' && rawObj.name) ||
      (typeof rawObj?.tool === 'string' && rawObj.tool) ||
      (typeof rawObj?.tool_name === 'string' && rawObj.tool_name) ||
      'tool';
    const summary = summarizeJsonPayload(rawContent);
    const hasError =
      rawObj?.ok === false ||
      rawObj?.is_error === true ||
      /\b(error|failed|exception|exit [1-9])\b/i.test(summary);
    steps.push({
      id: `${msgId}_tool_0`,
      kind: 'tool',
      tool: toolName,
      summary: summary || toolName,
      ok: !hasError,
    });
    return { cleanText: '', steps, technicalOnly: true };
  }

  // 2. Pure JSON tool payload stored as an assistant message
  if (looksLikeRawJsonBlob(rawContent)) {
    const summary = summarizeJsonPayload(rawContent);
    steps.push({
      id: `${msgId}_json_0`,
      kind: 'tool',
      tool: 'step',
      summary: summary || 'Tool output',
      ok: !/\b(error|failed)\b/i.test(summary),
    });
    return { cleanText: '', steps, technicalOnly: true };
  }

  // 3. Strip inline XML-style <tool_use> / <tool_result> blocks into activity steps
  let working = rawContent.replace(TOOL_RESULT_XML_RE, (match) => {
    const isErr = /\b(error|failed)\b/i.test(match);
    const nameMatch = match.match(/name=["']([^"']+)["']/i);
    steps.push({
      id: `${msgId}_xml_${steps.length}`,
      kind: 'tool',
      tool: nameMatch?.[1] || 'tool',
      summary: summarizeJsonPayload(match.replace(/<[^>]+>/g, ' ').trim()) || 'Tool call',
      ok: !isErr,
    });
    return '';
  });

  // 4. Separate [tool_use ...] and [tool_result] transcript lines from prose
  const lines = working.split('\n');
  const proseLines: string[] = [];
  let inTranscriptResult = false;
  let resultBuf: string[] = [];

  const flushTranscriptResult = () => {
    if (!inTranscriptResult) return;
    const body = resultBuf.join('\n').trim();
    const lastStep = steps[steps.length - 1];
    if (lastStep && lastStep.kind === 'tool' && body) {
      const sum = summarizeJsonPayload(body);
      if (sum && (!lastStep.summary || lastStep.summary === lastStep.tool)) {
        lastStep.summary = sum;
      }
      if (/\b(error|failed|exit [1-9])\b/i.test(sum)) {
        lastStep.ok = false;
      }
    } else if (body) {
      steps.push({
        id: `${msgId}_res_${steps.length}`,
        kind: 'tool',
        tool: 'result',
        summary: summarizeJsonPayload(body),
        ok: true,
      });
    }
    inTranscriptResult = false;
    resultBuf = [];
  };

  for (const line of lines) {
    const useMatch = line.match(TOOL_USE_LINE_RE);
    if (useMatch) {
      flushTranscriptResult();
      const toolName = useMatch[1].trim().split(/\s+/)[0] || 'tool';
      const argsSummary = summarizeJsonPayload(useMatch[2] || '');
      steps.push({
        id: `${msgId}_use_${steps.length}`,
        kind: 'tool',
        tool: toolName,
        summary: argsSummary ? `${toolName}: ${argsSummary}` : toolName,
        ok: true,
      });
      continue;
    }

    const resMatch = line.match(TOOL_RESULT_LINE_RE);
    if (resMatch) {
      flushTranscriptResult();
      inTranscriptResult = true;
      if (resMatch[1]?.trim()) resultBuf.push(resMatch[1].trim());
      continue;
    }

    if (inTranscriptResult) {
      // Blank line or markdown heading ends a raw tool_result block
      if (!line.trim() && resultBuf.length > 0) {
        flushTranscriptResult();
        continue;
      }
      if (/^(#{1,3}\s|[А-ЯЁA-Z][а-яёa-z]+\s)/.test(line.trim()) && resultBuf.length > 0 && !line.trim().startsWith('{')) {
        flushTranscriptResult();
        proseLines.push(line);
        continue;
      }
      resultBuf.push(line);
      continue;
    }

    proseLines.push(line);
  }
  flushTranscriptResult();

  const cleanText = proseLines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  const technicalOnly = !cleanText && steps.length > 0;
  return { cleanText, steps, technicalOnly };
}
