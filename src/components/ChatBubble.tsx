import React, { useState } from 'react';
import { Check, Copy, Square, Volume2 } from 'lucide-react';
import { UiMarkdown } from '../lib/ui-helpers';
import { WebbeeAvatar } from './WebbeeAvatar';
import { ANSWER_COLUMN, AVATAR_GUTTER, MESSAGE_TEXT, USER_COLUMN, USER_ROW_MEASURE } from './chatLayout';
import { tx } from '../lib/i18n';

/**
 * The one message bubble of every chat (owner 12-13: the agent chat looked like another product - other sizes,
 * other cards). Chats, agents and coworking draw a person's line and Webbee's answer with this component only:
 * the same width, type size, colours, corners, hover tools (copy, read aloud) and the line under it.
 */
export interface ChatBubbleProps {
  role: 'user' | 'assistant';
  /** the message text: plain for the person, Markdown for Webbee */
  content: string;
  /** a bubble of a run of messages from one speaker: its corners (getBubbleRadius); a single bubble by default */
  radiusClass?: string;
  /** Webbee's avatar next to this bubble (the last of a run); the place is kept for the others */
  showAvatar?: boolean;
  /** space between this bubble and the one before (a new speaker starts further away) */
  gapClass?: string;
  /** read-aloud: on when this bubble is being spoken */
  speaking?: boolean;
  onSpeak?: () => void;
  speakLabel?: string;
  /** what sits above the bubble in the answer column (the kind of message, the steps of the work) */
  above?: React.ReactNode;
  /** what sits inside the bubble after the text (attachments) */
  extra?: React.ReactNode;
  /** a person's message: replaces the plain text (e.g. the folder note) */
  userContent?: React.ReactNode;
  /** the line under the bubble (where, when, details) and anything after it (suggested replies) */
  footer?: React.ReactNode;
  onHoverChange?: (hovered: boolean) => void;
  testId?: string;
}

/** The kernel's claim marks ([L1 read], [L3 checked], [unchecked]) are for the kernel's own check, not for reading
 *  (owner 12-06: no kernel debug on chat surfaces) - the check is the one word under the answer. */
export function withoutClaimMarks(text: string): string {
  return text.replace(/ ?\[(?:L[1-4] (?:read|done|checked|live)|unchecked)\]/g, '');
}

export const DEFAULT_USER_RADIUS = 'rounded-2xl rounded-br-sm';
export const DEFAULT_ASSISTANT_RADIUS = 'rounded-2xl rounded-bl-sm';

export const ChatBubble: React.FC<ChatBubbleProps> = ({
  role,
  content,
  radiusClass,
  showAvatar = true,
  gapClass = '',
  speaking = false,
  onSpeak,
  speakLabel,
  above,
  extra,
  userContent,
  footer,
  onHoverChange,
  testId,
}) => {
  const isUser = role === 'user';
  const [copied, setCopied] = useState(false);
  const radius = radiusClass || (isUser ? DEFAULT_USER_RADIUS : DEFAULT_ASSISTANT_RADIUS);
  const speakText = speaking ? (tx('chatBubble.stop_playback')) : speakLabel || (tx('chatBubble.read_aloud'));

  return (
    <div
      data-testid={testId}
      className={`group/msg flex ${isUser ? `justify-end ${USER_ROW_MEASURE}` : 'justify-start'} ${gapClass}`}
      onMouseEnter={() => onHoverChange?.(true)}
      onMouseLeave={() => onHoverChange?.(false)}
    >
      {!isUser && (
        <div className={`${AVATAR_GUTTER} items-start pt-0.5`}>
          {/* beside the start of the answer, not under it by the time line (owner 12-14) */}
          {showAvatar && <WebbeeAvatar size="sm" />}
        </div>
      )}

      <div className={`flex flex-col gap-1.5 ${isUser ? USER_COLUMN : ANSWER_COLUMN}`}>
        {above}
        <div
          className={`group relative px-3.5 py-2.5 ${MESSAGE_TEXT} select-text ${radius} ${
 isUser ? 'bg-primary text-on-primary shadow-sm' : 'bg-panel border border-hair text-body'
 }`}
        >
          <div
            className={`${
 speaking ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 focus-within:opacity-100'
 } transition-opacity absolute -top-3 ${isUser ? 'left-2' : 'right-2'} flex items-center gap-0.5 rounded-lg border border-hair bg-panel px-1 py-0.5 shadow-md select-none`}
          >
            <button
              type="button"
              onClick={() => {
                navigator.clipboard?.writeText(content || '').catch(() => {});
                setCopied(true);
                window.setTimeout(() => setCopied(false), 1500);
              }}
              data-size="xs" className="button-ghost icon-btn"
              title={tx('chatBubble.copy')}
              aria-label={tx('chatBubble.copy')}
            >
              {copied ? <Check className="h-3 w-3 text-success" /> : <Copy className="h-3 w-3" />}
            </button>
            {onSpeak && (
              <button
                type="button"
                onClick={onSpeak}
                className={`p-1 rounded transition-colors ${
 speaking ? 'text-primary bg-primary/12' : 'text-muted hover:text-body'
 }`}
                title={speakText}
                aria-label={speakText}
              >
                {speaking ? <Square className="h-3 w-3 fill-current" /> : <Volume2 className="h-3 w-3" />}
              </button>
            )}
          </div>

          {isUser ? userContent ?? <div className="whitespace-pre-wrap break-words">{content}</div> : <UiMarkdown content={withoutClaimMarks(content || '')} />}
          {extra}
        </div>
        {footer}
      </div>
    </div>
  );
};
