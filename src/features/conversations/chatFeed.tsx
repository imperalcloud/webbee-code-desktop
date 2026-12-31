import React from 'react';
import { ChevronDown } from 'lucide-react';
import {
  ANSWER_COLUMN,
  AVATAR_GUTTER,
  AgentActivityGroup,
  MESSAGE_TEXT,
  WebbeeAvatar,
  type ActivityGroupEntry,
  type ChatMessageSurface,
} from '@imperal/ui-kit/work';
import { UiMarkdown } from '../../lib/ui-helpers';
import { liveTurnLine } from './chatStreamSteps';
import { tx, txCount } from '../../lib/i18n';
import { classifySurfaceGroup, normalizeGatewaySurface } from '../../lib/surfaces';
import { extractLiveImageGenerationState, type ChatInlineImageItem } from '../../lib/chatImages';
import type { DesktopFileItem } from '../../lib/chatFilesPanel';
import { ChatImagePlaceholders, ChatInlineImages } from '../../components/ChatInlineImages';

/*
 * One chat feed for every chat on the desktop (owner 12-18: "the agents' chat must be exactly the chat - no second
 * version, no duplicated logic"). The chat with Webbee and an agent's chat both draw their feed from these parts:
 * the column of messages, the speaker groups, the day line, the live turn and the "N steps" under an answer.
 */

/** the feed itself: messages one under another, the same air everywhere */
export const CHAT_FEED = 'flex flex-col gap-3 select-text';

export type GroupPosition = 'first' | 'middle' | 'last' | 'single';

/** where a message stands in its speaker's run; `speaker` null = a line of its own that breaks the run */
export function groupPosition<T>(list: T[], index: number, speaker: (item: T) => string | null): GroupPosition {
  const cur = speaker(list[index]);
  const prev = index > 0 ? speaker(list[index - 1]) : null;
  const next = index < list.length - 1 ? speaker(list[index + 1]) : null;
  const samePrev = cur !== null && prev === cur;
  const sameNext = cur !== null && next === cur;
  if (!samePrev && !sameNext) return 'single';
  if (!samePrev && sameNext) return 'first';
  if (samePrev && sameNext) return 'middle';
  return 'last';
}

/** the person's bubble corners by its place in the run (named in src/styles/index.css); an answer has no frame */
export function bubbleRadius(role: string, pos: GroupPosition): string {
  if (role !== 'user') return '';
  if (pos === 'middle') return 'bubble-run-middle';
  if (pos === 'last') return 'bubble-run-end';
  return 'bubble-run-start';
}

/** more air before a new speaker than inside one speaker's run (owner 12-12) */
export function speakerGap(pos: GroupPosition): string {
  return pos === 'first' || pos === 'single' ? 'mt-4' : 'mt-1.5';
}

/** the avatar once, by the last message of an answer's run */
export function showsAvatar(pos: GroupPosition): boolean {
  return pos === 'last' || pos === 'single';
}

/** an ISO string, or a time in ms or seconds, as ISO ('' when there is none) */
export function toIso(when: string | number | null | undefined): string {
  if (when === null || when === undefined || when === '') return '';
  const ms = typeof when === 'number' ? (when > 1e12 ? when : when * 1000) : Date.parse(when);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : '';
}

/** "Today", "Yesterday" or the date - the line between days in a chat */
export function dayLabel(when: string | number | null | undefined): string {
  const iso = toIso(when);
  if (!iso) return '';
  const d = new Date(iso);
  const now = new Date();
  const y = new Date(now);
  y.setDate(now.getDate() - 1);
  if (d.toDateString() === now.toDateString()) return tx('conversationsView.today');
  if (d.toDateString() === y.toDateString()) return tx('conversationsView.yesterday');
  return new Intl.DateTimeFormat(undefined, {
    day: 'numeric',
    month: 'long',
    ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' as const } : {}),
  }).format(d);
}

/** the date once where the day changes, the time under each message (owner 12-14) */
export const ChatDayLine: React.FC<{ day: string }> = ({ day }) => (
  <div className="my-2 flex items-center gap-3 text-2xs text-subtle select-none" data-testid="chat-day-line">
    <span className="chat-day-rule" />
    <span>{day}</span>
    <span className="chat-day-rule" />
  </div>
);

/** the day line before a message whose day differs from the one before it */
export function withDayLine(key: string, day: string, prevDay: string, node: React.ReactNode): React.ReactNode {
  return day && day !== prevDay ? (
    <React.Fragment key={`day_${key}`}>
      <ChatDayLine day={day} />
      {node}
    </React.Fragment>
  ) : (
    node
  );
}

/**
 * A turn's steps as they are shown folded under it: her words while she worked are part of the work, never a
 * paragraph left above the answer (owner 12-18: "it stays on top and breaks the grid") - the steps box shows them as
 * her thoughts, in their place among the steps.
 */
export function turnSteps(entries: ActivityGroupEntry[]): ActivityGroupEntry[] {
  return entries
    .filter((e) => e.kind !== 'guide' || (e.text || '').trim())
    .map((e) => (e.kind === 'guide' ? { ...e, kind: 'thinking' as const } : e));
}

/** the id under which the live turn's steps are open (the answer takes its own id when it lands) */
export const LIVE_STEPS_ID = '__live_turn__';

/** the one live line: her latest words while she works, or what she does now */
export function liveLineOf(entries: ActivityGroupEntry[], phase?: string | null): string {
  const last = entries[entries.length - 1];
  if (last?.kind === 'guide' && (last.text || '').trim()) return (last.text || '').trim();
  return liveTurnLine(entries, phase);
}

/**
 * The turn while it is worked on, in the answer's own frame (ChatBubble's avatar gutter, column and gap): the avatar
 * beside the first line, then either the answer being written or one calm line with the dots - drawn in the answer's
 * own text block, so the answer lands exactly there and nothing jumps (owner 12-18). Its steps are folded under it,
 * and can be opened to watch the work as it goes.
 */
export const ChatLiveTurn: React.FC<{
  streamingText?: string;
  line: string;
  steps?: ActivityGroupEntry[];
  stepsOpen?: boolean;
  onToggleSteps?: () => void;
  onOpenFileViewer?: (file: DesktopFileItem) => void;
  onEditOrRegenerateImage?: (image: ChatInlineImageItem) => void;
}> = ({
  streamingText = '',
  line,
  steps = [],
  stepsOpen = false,
  onToggleSteps,
  onOpenFileViewer,
  onEditOrRegenerateImage,
}) => {
  const work = turnSteps(steps);
  const liveImages = extractLiveImageGenerationState(steps);
  return (
  <div className="flex justify-start mt-4" data-testid="live-turn">
    <div className={`${AVATAR_GUTTER} items-start pt-0.5`}>
      <WebbeeAvatar size="sm" />
    </div>
    <div className={`flex flex-col gap-1.5 ${ANSWER_COLUMN}`}>
      {streamingText.trim() ? (
        <div data-bubble="answer" className={`${MESSAGE_TEXT} text-body`}>
          <UiMarkdown content={streamingText} />
        </div>
      ) : (
        // the dots are part of the text line: an empty inline-block rests on the letters' baseline in every engine
        <div data-bubble="answer" className={`${MESSAGE_TEXT} text-body`} data-testid="live-turn-line">
          <div className="imp-ui-markdown">
            <div className="imp-markdown prose prose-sm max-w-none min-w-0 break-words">
              <p className="text-muted">
                <span className="inline-block mr-2" aria-hidden="true">
                  <span className="typing-dot inline-block mr-1" />
                  <span className="typing-dot inline-block mr-1" />
                  <span className="typing-dot inline-block" />
                </span>
                <span>{line}</span>
              </p>
            </div>
          </div>
        </div>
      )}
      {liveImages.readyImages.length > 0 && (
        <ChatInlineImages
          images={liveImages.readyImages}
          onOpenViewer={onOpenFileViewer}
          onEditOrRegenerate={onEditOrRegenerateImage}
        />
      )}
      {liveImages.placeholders.length > 0 && (
        <ChatImagePlaceholders placeholders={liveImages.placeholders} />
      )}
      {work.length > 0 && onToggleSteps && (
        <div className="flex min-h-6 items-center gap-1.5 text-2xs text-subtle">
          <StepsToggle count={work.length} open={stepsOpen} onToggle={onToggleSteps} testId="live-turn-steps-toggle" />
        </div>
      )}
      {stepsOpen && work.length > 0 && (
        <AgentActivityGroup entries={work} running defaultOpen variant="terminal" compact />
      )}
    </div>
  </div>
  );
};

/** "N steps" in the line under an answer: what was done, folded until asked (owner 12-18) */
export const StepsToggle: React.FC<{ count: number; open: boolean; onToggle: () => void; testId?: string }> = ({
  count,
  open,
  onToggle,
  testId,
}) => (
  <button
    type="button"
    data-testid={testId}
    aria-expanded={open}
    onClick={onToggle}
    className="inline-flex items-center gap-0.5 text-subtle hover:text-body transition-colors"
  >
    {txCount('functionCallBlock.steps', count)}
    <ChevronDown className={`h-3 w-3 transition-transform ${open ? 'rotate-180' : ''}`} />
  </button>
);

/** a row in the answer's column with no avatar: what belongs to a turn but is not its answer */
export const AnswerColumnRow: React.FC<{ children: React.ReactNode; className?: string }> = ({ children, className }) => (
  <div className={`flex justify-start ${className ?? ''}`}>
    <div className={AVATAR_GUTTER} aria-hidden="true" />
    <div className={`flex flex-col ${ANSWER_COLUMN}`}>{children}</div>
  </div>
);

/**
 * Maps any canonical or legacy Imperal gateway surface token to @imperal/ui-kit v0.19.0
 * `ChatMessageSurface` (`web` | `desktop` | `ios` | `terminal` | `telegram` | `automation` | `mcp`).
 * Returns `undefined` when no surface badge should be shown.
 */
export function toChatMessageSurface(surface: string | null | undefined): ChatMessageSurface | undefined {
  const raw = (surface || '').trim().toLowerCase();
  if (!raw) return undefined;
  const norm = normalizeGatewaySurface(raw);
  if (raw === 'mcp' || raw.includes('mcp') || norm === 'mcp') return 'mcp';
  const group = classifySurfaceGroup(norm || raw);
  switch (group) {
    case 'panel':
      return 'web';
    case 'desktop':
      return 'desktop';
    case 'ios':
    case 'watch':
      return 'ios';
    case 'terminal':
      return 'terminal';
    case 'telegram':
      return 'telegram';
    case 'automation':
      return 'automation';
    default:
      return undefined;
  }
}

/**
 * Steering / poke attribution for visible mid-turn steers in chats & agents (§5.1).
 * Reads canonical `metadata.kind` / `metadata.actor_label` / `metadata.surface` plus
 * top-level / raw SSE fields so every surface renders a compact attribution badge.
 */
export interface SteeringAttribution {
  kind: 'steer' | 'poke';
  actorLabel: string;
  surface?: ChatMessageSurface;
  rawSurface?: string;
}

export function resolveSteeringAttribution(
  msg: {
    role?: string;
    type?: string;
    surface?: string;
    actor_id?: string;
    raw?: Record<string, unknown> | null;
    metadata?: Record<string, unknown> | null;
  } & Record<string, unknown>
): SteeringAttribution | null {
  const raw = msg.raw && typeof msg.raw === 'object' ? msg.raw : null;
  const meta = msg.metadata && typeof msg.metadata === 'object' ? msg.metadata : null;
  const rawMeta =
    raw?.metadata && typeof raw.metadata === 'object' && !Array.isArray(raw.metadata)
      ? (raw.metadata as Record<string, unknown>)
      : null;

  const pickStr = (...vals: unknown[]): string => {
    for (const v of vals) {
      if (typeof v === 'string' && v.trim()) return v.trim();
    }
    return '';
  };

  const kindRaw = pickStr(
    meta?.kind,
    rawMeta?.kind,
    raw?.kind,
    msg.kind,
    msg.type
  ).toLowerCase();

  if (kindRaw !== 'steer' && kindRaw !== 'poke') {
    return null;
  }

  const actorLabel = pickStr(
    meta?.actor_label,
    rawMeta?.actor_label,
    raw?.actor_label,
    msg.actor_label,
    meta?.author_label,
    raw?.author_label,
    msg.author_label,
    meta?.sender_label,
    raw?.sender_label,
    meta?.actor_id,
    rawMeta?.actor_id,
    raw?.actor_id,
    raw?.sender_id,
    msg.actor_id
  );

  const rawSurface = pickStr(
    meta?.surface,
    rawMeta?.surface,
    raw?.surface,
    msg.surface
  );

  return {
    kind: kindRaw,
    actorLabel,
    surface: rawSurface ? toChatMessageSurface(rawSurface) : undefined,
    rawSurface: rawSurface || undefined,
  };
}

/**
 * Extracts a human-readable sender label for Coworking v2 shared threads from a gateway message.
 * Returns `undefined` in private/single-owner chats or when no sender metadata is attached.
 */
export function resolveChatMessageAuthor(
  msg: {
    role?: string;
    raw?: Record<string, unknown> | null;
    metadata?: Record<string, unknown> | null;
  } & Record<string, unknown>,
  isSharedThread: boolean
): string | undefined {
  if (!isSharedThread) return undefined;
  const raw = msg.raw && typeof msg.raw === 'object' ? msg.raw : null;
  const meta = msg.metadata && typeof msg.metadata === 'object' ? msg.metadata : null;
  const candidates: unknown[] = [
    msg.author_label,
    msg.sender_name,
    msg.author_name,
    msg.sender_label,
    msg.user_name,
    msg.from_name,
    raw?.author_label,
    raw?.sender_name,
    raw?.author_name,
    raw?.sender_label,
    raw?.user_name,
    raw?.from_name,
    raw?.actor_label,
    meta?.author_label,
    meta?.sender_name,
    meta?.author_name,
    meta?.user_name,
    meta?.from_name,
  ];
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim()) return c.trim();
  }
  return undefined;
}
