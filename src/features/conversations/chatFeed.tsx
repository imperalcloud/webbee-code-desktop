import React from 'react';
import { ChevronDown } from 'lucide-react';
import { ANSWER_COLUMN, AVATAR_GUTTER, MESSAGE_TEXT, WebbeeAvatar } from '@imperal/ui-kit/work';
import { UiMarkdown } from '../../lib/ui-helpers';
import { tx, txCount } from '../../lib/i18n';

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

/** what she says while she works, before the answer: her own words, shown as hers */
export const ChatSayings: React.FC<{ lines: string[]; testId?: string }> = ({ lines, testId }) =>
  lines.length > 0 ? (
    <div className="flex flex-col gap-1 text-body" data-testid={testId}>
      {lines.map((line, i) => (
        <p key={i} className="whitespace-pre-wrap break-words">
          {line}
        </p>
      ))}
    </div>
  ) : null;

/**
 * The turn while it is worked on, in the answer's own frame (ChatBubble's avatar gutter, column and gap): the avatar
 * beside the first line, the guide's words as they come, then either the answer being written or one calm line with
 * the dots - drawn in the answer's own text block, so the answer lands exactly there and nothing jumps (owner 12-18).
 */
export const ChatLiveTurn: React.FC<{ sayings?: string[]; streamingText?: string; line: string }> = ({
  sayings = [],
  streamingText = '',
  line,
}) => (
  <div className="flex justify-start mt-4" data-testid="live-turn">
    <div className={`${AVATAR_GUTTER} items-start pt-0.5`}>
      <WebbeeAvatar size="sm" />
    </div>
    <div className={`flex flex-col gap-1.5 ${ANSWER_COLUMN}`}>
      {sayings.map((text, i) => (
        <p key={i} className="whitespace-pre-wrap break-words text-body">
          {text}
        </p>
      ))}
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
    </div>
  </div>
);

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
