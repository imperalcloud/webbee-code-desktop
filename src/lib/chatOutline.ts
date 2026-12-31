/**
 * Pure Single Source of Truth (SSoT) helpers for the Chat & Agent Outline dock:
 * - Builds consistent outline sections for both cloud/regular chats (ConversationMessage[])
 *   and local/folder Desktop agent timelines (AgentTimelineItem[]).
 * - Anchors every section to a real DOM message id (`data-chat-msg-id`) and sequential message number.
 * - Computes active section index on scroll and target auto-scroll offset so the outline dock
 *   and expanded panel always follow the currently visible / latest message automatically.
 */

import { cleanRemoteAgentMessage } from './remoteAgentMessages';

export interface OutlineSectionItem {
  id: string;
  title: string;
  level: 1 | 2;
  time?: string;
  messageId: string;
  /** 1-based sequential message index inside the conversation/timeline. */
  messageNumber: number;
  baseLen: number;
}

export interface OutlineMessageLike {
  id?: string | null;
  role?: string | null;
  content?: string | null;
  created_at?: string | null;
  raw?: Record<string, unknown> | null;
}

export interface OutlineTimelineItemLike {
  id: string;
  kind: string;
  text?: string | null;
  timestamp?: number | string | null;
  stopReason?: string | null;
}

const TECHNICAL_OUTLINE_LABEL_RE =
  /^(?:tool\s*call(?:ing|s)?|tool\s*use|tool\s*result|tool\s*output|function\s*call(?:ing|s)?|calling\s+tools?|running\s+tools?|executing\s+tools?|thinking|thought|reasoning|step\s*\d+|вызов\s+инструмент(?:а|ов)|результат\s+инструмента)$/i;

const INLINE_TOOL_MARKER_RE = /^\[(?:tool_use|tool_result)[^\]]*\].*$/i;
const SKIP_MESSAGE_ROLES = new Set([
  'tool',
  'function',
  'tool_result',
  'tool_call',
  'system',
  'developer',
]);

function truncateTitle(text: string, maxLen: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  return clean.length > maxLen ? `${clean.slice(0, maxLen - 1)}…` : clean;
}

/**
 * Returns true when a candidate outline title is a generic tool-execution label
 * (e.g. "tool calling", "[tool_use ...]", raw JSON) rather than a meaningful human topic.
 */
export function isNoiseOutlineTitle(raw: string): boolean {
  const preClean = raw
    .replace(/^#+\s*/, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!preClean) return true;
  if (INLINE_TOOL_MARKER_RE.test(preClean)) return true;
  if (/^<\/?tool_(?:use|call|result)\b/i.test(preClean)) return true;

  const clean = preClean
    .replace(/[*`~]/g, '')
    .replace(/(^|\s)_+|_+(\s|$)/g, '$1$2')
    .replace(/[:.\-–—!?\s]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return true;
  if (TECHNICAL_OUTLINE_LABEL_RE.test(clean)) return true;
  if (INLINE_TOOL_MARKER_RE.test(clean)) return true;
  if (/^<\/?tool_(?:use|call|result)\b/i.test(clean)) return true;
  if (
    (clean.startsWith('{') && clean.endsWith('}')) ||
    (clean.startsWith('[') && clean.endsWith(']'))
  ) {
    try {
      const parsed = JSON.parse(clean);
      if (parsed && typeof parsed === 'object') return true;
    } catch {
      // keep non-JSON bracketed prose
    }
  }
  return false;
}

function extractFirstHeading(raw: string): string | null {
  const matches = raw.matchAll(/^#{1,4}\s+(.+)$/gm);
  for (const m of matches) {
    const clean = m[1].replace(/[*_`~]/g, '').trim();
    if (!clean || isNoiseOutlineTitle(clean)) continue;
    return clean;
  }
  return null;
}

function firstMeaningfulLine(raw: string): string {
  let inFence = false;
  for (const rawLine of raw.split('\n')) {
    const trimmed = rawLine.trim();
    if (/^(```|~~~)/.test(trimmed)) {
      inFence = !inFence;
      continue;
    }
    if (inFence || !trimmed) continue;
    const cleaned = trimmed
      .replace(/^#+\s*/, '')
      .replace(/^[-*•]\s+/, '')
      .replace(/^>\s*/, '')
      .replace(/[*_`~]/g, '')
      .trim();
    if (!cleaned || isNoiseOutlineTitle(cleaned)) continue;
    return cleaned;
  }
  return '';
}

function computeBarLen(title: string, level: 1 | 2): number {
  if (level === 1) {
    return Math.min(28, Math.max(18, 16 + (title.length % 11)));
  }
  return Math.min(18, Math.max(11, 10 + (title.length % 8)));
}

/**
 * Builds outline sections for cloud/regular/shared conversations in ConversationsView.
 * Primary sections (level 1) are user prompts; assistant markdown headings are sub-sections (level 2).
 * Technical tool-call transcripts (`role: "tool"`, `[tool_use]`, raw JSON, "tool calling" noise)
 * are strictly excluded so outline labels are always meaningful human titles.
 * If a conversation has no user messages (e.g., remote/agent-only feed), falls back to
 * clean assistant prose messages as level 1 so the outline is never missing on a populated thread.
 */
export function buildChatOutlineSections(
  messages: readonly OutlineMessageLike[],
  formatTime?: (isoOrTs: string) => string | undefined
): OutlineSectionItem[] {
  if (!messages.length) return [];

  const list: OutlineSectionItem[] = [];
  const fallbackAnswers: Array<{
    msgId: string;
    messageNumber: number;
    time?: string;
    cleanText: string;
  }> = [];
  let hasUserMessage = false;

  for (let i = 0; i < messages.length; i += 1) {
    const m = messages[i];
    const role = String(m.role || 'assistant').trim().toLowerCase();
    if (SKIP_MESSAGE_ROLES.has(role)) continue;

    const msgId = (m.id && String(m.id).trim()) || `msg_${i}`;
    const raw = String(m.content || '').trim();
    if (!raw) continue;
    const messageNumber = i + 1;
    const time = m.created_at && formatTime ? formatTime(m.created_at) : undefined;

    if (role === 'user') {
      const line = firstMeaningfulLine(raw);
      const title = truncateTitle(line, 54);
      if (!title) continue;
      hasUserMessage = true;
      list.push({
        id: `sec_${msgId}`,
        title,
        level: 1,
        time,
        messageId: msgId,
        messageNumber,
        baseLen: computeBarLen(title, 1),
      });
    } else {
      const cleaned = cleanRemoteAgentMessage(
        {
          id: msgId,
          role: m.role || 'assistant',
          content: raw,
          created_at: m.created_at || '',
          ...(m.raw ? { raw: m.raw } : {}),
        },
        true
      );
      if (cleaned.technicalOnly || !cleaned.cleanText) continue;
      fallbackAnswers.push({ msgId, messageNumber, time, cleanText: cleaned.cleanText });
      const heading = extractFirstHeading(cleaned.cleanText);
      if (heading) {
        const title = truncateTitle(heading, 48);
        if (!title) continue;
        list.push({
          id: `sub_${msgId}`,
          title,
          level: 2,
          time,
          messageId: msgId,
          messageNumber,
          baseLen: computeBarLen(title, 2),
        });
      }
    }
  }

  if (!hasUserMessage && list.length === 0 && fallbackAnswers.length > 0) {
    for (const entry of fallbackAnswers) {
      const line = firstMeaningfulLine(entry.cleanText);
      const title = truncateTitle(line, 54);
      if (!title) continue;
      list.push({
        id: `sec_${entry.msgId}`,
        title,
        level: 1,
        time: entry.time,
        messageId: entry.msgId,
        messageNumber: entry.messageNumber,
        baseLen: computeBarLen(title, 1),
      });
    }
  }

  return list;
}

const NON_ANSWER_TIMELINE_KINDS = new Set([
  'guide',
  'thinking',
  'tool',
  'status',
  'plan',
  'error',
  'note',
  'agent_out',
]);

/**
 * Builds outline sections for local/folder Desktop agent timelines in LocalAgentPane.
 * Matches the exact message blocks rendered with `data-chat-msg-id` in LocalAgentPane.
 */
export function buildAgentTimelineOutlineSections(
  timeline: readonly OutlineTimelineItemLike[],
  opts?: {
    isAgentMessage?: (text?: string | null) => boolean;
    formatTime?: (ts: number | string) => string | undefined;
  }
): OutlineSectionItem[] {
  if (!timeline.length) return [];

  const list: OutlineSectionItem[] = [];
  let hasUserItem = false;
  let visibleMsgCounter = 0;
  const fallbackAnswers: Array<{ item: OutlineTimelineItemLike; msgNum: number; raw: string }> = [];

  for (let i = 0; i < timeline.length; i += 1) {
    const item = timeline[i];
    if (!item?.id) continue;
    if (item.stopReason) continue;
    if (NON_ANSWER_TIMELINE_KINDS.has(item.kind)) continue;

    const raw = String(item.text || '').trim();
    if (!raw) continue;

    const isUserPrompt = item.kind === 'user' && !opts?.isAgentMessage?.(item.text);
    const isAnswer = item.kind !== 'user';
    if (!isUserPrompt && !isAnswer) continue;

    visibleMsgCounter += 1;
    const time =
      item.timestamp !== undefined && item.timestamp !== null && opts?.formatTime
        ? opts.formatTime(item.timestamp)
        : undefined;

    if (isUserPrompt) {
      hasUserItem = true;
      const title = truncateTitle(firstMeaningfulLine(raw), 54);
      if (!title) continue;
      list.push({
        id: `sec_${item.id}`,
        title,
        level: 1,
        time,
        messageId: item.id,
        messageNumber: visibleMsgCounter,
        baseLen: computeBarLen(title, 1),
      });
    } else if (isAnswer) {
      fallbackAnswers.push({ item, msgNum: visibleMsgCounter, raw });
      const heading = extractFirstHeading(raw);
      if (heading) {
        const title = truncateTitle(heading, 48);
        if (!title) continue;
        list.push({
          id: `sub_${item.id}`,
          title,
          level: 2,
          time,
          messageId: item.id,
          messageNumber: visibleMsgCounter,
          baseLen: computeBarLen(title, 2),
        });
      }
    }
  }

  if (!hasUserItem && list.length === 0 && fallbackAnswers.length > 0) {
    for (const entry of fallbackAnswers) {
      const title = truncateTitle(firstMeaningfulLine(entry.raw), 54);
      if (!title) continue;
      const time =
        entry.item.timestamp !== undefined && entry.item.timestamp !== null && opts?.formatTime
          ? opts.formatTime(entry.item.timestamp)
          : undefined;
      list.push({
        id: `sec_${entry.item.id}`,
        title,
        level: 1,
        time,
        messageId: entry.item.id,
        messageNumber: entry.msgNum,
        baseLen: computeBarLen(title, 1),
      });
    }
  }

  return list;
}

export interface ActiveOutlinePosition {
  activeIdx: number;
  activeFloatIdx: number;
}

/**
 * Computes the active outline index & continuous floating index from message element top coordinates.
 * Guarantees deterministic binding to the visible message and locks cleanly to the last section
 * when the chat feed is scrolled to the bottom.
 */
export function computeActiveOutlinePosition(
  tops: readonly number[],
  anchorY: number,
  isAtBottom: boolean
): ActiveOutlinePosition {
  const count = tops.length;
  if (count === 0) {
    return { activeIdx: 0, activeFloatIdx: 0 };
  }
  if (isAtBottom) {
    return { activeIdx: count - 1, activeFloatIdx: count - 1 };
  }

  let act = 0;
  let foundAnyFinite = false;
  for (let i = 0; i < count; i += 1) {
    const top = tops[i];
    if (!Number.isFinite(top)) continue;
    if (!foundAnyFinite) {
      foundAnyFinite = true;
      act = i;
    }
    if (top <= anchorY + 12) {
      act = i;
    }
  }

  let floatIdx = act;
  if (act < count - 1 && Number.isFinite(tops[act]) && Number.isFinite(tops[act + 1])) {
    const span = tops[act + 1] - tops[act];
    if (span > 1) {
      const t = Math.max(0, Math.min(1, (anchorY - tops[act]) / span));
      floatIdx = act + t;
    }
  }

  return { activeIdx: act, activeFloatIdx: floatIdx };
}

/**
 * Computes the target `scrollTop` for an outline scroll container (`.ws-4173-outline-bars`
 * or `.ws-4173-outline-panel-list`) so the active outline item stays automatically visible
 * without the user having to scroll the outline manually.
 *
 * Returns `null` when the item is already comfortably inside the visible band.
 */
export function computeOutlineAutoScrollTop(params: {
  containerScrollTop: number;
  containerClientHeight: number;
  containerScrollHeight: number;
  itemOffsetTop: number;
  itemOffsetHeight: number;
  isLastItem?: boolean;
  edgePadding?: number;
}): number | null {
  const {
    containerScrollTop,
    containerClientHeight,
    containerScrollHeight,
    itemOffsetTop,
    itemOffsetHeight,
    isLastItem = false,
    edgePadding = 32,
  } = params;

  if (containerClientHeight <= 0 || containerScrollHeight <= containerClientHeight + 1) {
    return null;
  }

  const maxScroll = Math.max(0, containerScrollHeight - containerClientHeight);
  const pad = Math.min(edgePadding, Math.floor(containerClientHeight * 0.25));
  const itemTop = itemOffsetTop;
  const itemBottom = itemOffsetTop + Math.max(1, itemOffsetHeight);

  if (isLastItem) {
    // When tracking the final message (e.g., opening a chat at bottom or streaming new messages),
    // always ensure the bottom of the outline list is scrolled cleanly into view.
    if (itemBottom > containerScrollTop + containerClientHeight - pad) {
      return maxScroll;
    }
    return null;
  }

  const visibleTop = containerScrollTop + pad;
  const visibleBottom = containerScrollTop + containerClientHeight - pad;

  if (itemTop >= visibleTop && itemBottom <= visibleBottom) {
    return null;
  }

  // Center the active item inside the outline viewport so surrounding context ticks stay visible.
  const centered = itemTop - (containerClientHeight - itemOffsetHeight) / 2;
  return Math.max(0, Math.min(maxScroll, Math.round(centered)));
}
