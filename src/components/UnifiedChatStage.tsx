import React, { createContext, useContext, useState } from 'react';
import { Pin } from 'lucide-react';
import {
  DesktopChatOutline,
  type ChatOutlineSection,
  type ChatPinnedItem,
} from './DesktopChatOutline';
import { ChatSelectionToolbar, type ChatSelectionPayload } from './ChatSelectionToolbar';
import type { ChatPinExcerpt } from '../lib/chatPins';
import { tx } from '../lib/i18n';

/**
 * Canonical jump-to-message helper shared across Cloud, Agent, and Terminal/Remote chats (#19).
 * Computes exact target offset relative to the scroll container with consistent top header clearance.
 */
export function scrollToChatMessage(
  container: HTMLElement | null,
  msgId: string,
  topClearance = 76
): boolean {
  if (!container || !msgId) return false;
  const escaped =
    typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
      ? CSS.escape(msgId)
      : msgId.replace(/(["\\])/g, '\\$1');
  const target = container.querySelector<HTMLElement>(`[data-chat-msg-id="${escaped}"]`);
  if (!target) return false;
  const containerRect = container.getBoundingClientRect();
  const targetRect = target.getBoundingClientRect();
  const nextTop = Math.max(
    0,
    container.scrollTop + (targetRect.top - containerRect.top) - topClearance
  );
  container.scrollTo({ top: nextTop, behavior: 'auto' });
  return true;
}

export interface ChatMessagePinButtonProps {
  messageId: string;
  pinned: boolean;
  onToggle: (messageId: string) => void;
}

/**
 * Canonical hover pin/unpin action rendered identically inside Cloud, Agent, and Terminal/Remote bubbles (#19).
 */
export const ChatMessagePinButton: React.FC<ChatMessagePinButtonProps> = ({
  messageId,
  pinned,
  onToggle,
}) => {
  const label = pinned
    ? tx('workspace.outline.remove_pin')
    : tx('workspace.outline.pinned_title');
  return (
    <button
      type="button"
      data-testid={`msg-pin-btn-${messageId}`}
      data-action="pin"
      className={`ws-4173-msg-pin-btn${pinned ? ' is-pinned' : ''}`}
      aria-label={label}
      aria-pressed={pinned}
      title={label}
      onClick={() => onToggle(messageId)}
    >
      <Pin className="h-3.5 w-3.5" aria-hidden="true" />
    </button>
  );
};

interface UnifiedChatStageContextValue {
  setOutlineExpanded: (expanded: boolean) => void;
}

const UnifiedChatStageContext = createContext<UnifiedChatStageContextValue | null>(null);

export interface UnifiedChatStageProps {
  className?: string;
  testId?: string;
  children: React.ReactNode;
}

/**
 * Single canonical Chat Window stage wrapper shared by Cloud chats, Local Agents, and Terminal/Remote sessions (#19).
 * Owns `is-outline-open` state so header, feed, composer, and Outline gutter stay synchronized across every chat type.
 */
export const UnifiedChatStage: React.FC<UnifiedChatStageProps> = ({
  className = '',
  testId,
  children,
}) => {
  const [outlineExpanded, setOutlineExpanded] = useState(false);

  return (
    <UnifiedChatStageContext.Provider value={{ setOutlineExpanded }}>
      <div
        data-testid={testId}
        className={`relative flex-1 min-w-0 min-h-0 flex flex-col ws-4173-chat-stage-wrap${outlineExpanded ? ' is-outline-open' : ''}${className ? ` ${className}` : ''}`}
      >
        {children}
      </div>
    </UnifiedChatStageContext.Provider>
  );
};

export interface UnifiedChatFeedRegionProps {
  /** Whether the workspace outline + selection toolbar layer is active for this stage. */
  showOutline: boolean;
  /** Outline sections built from the current feed (messages or agent timeline). */
  sections: ChatOutlineSection[];
  /** Pinned messages & excerpts displayed inside the Outline's Pinned drawer. */
  pins: ChatPinnedItem[];
  /** Scroll container element driving Outline active tracking & selection toolbar. */
  scrollEl: HTMLDivElement | null;
  /** Scroll & flash target message when clicked in Outline or Pinned list. */
  onJumpToMessage: (messageId: string) => void;
  /** Unpin a message or excerpt by id. */
  onRemovePin: (pinId: string) => void;
  /** Quote selected text into the active composer. */
  onQuoteSelection: (payload: ChatSelectionPayload) => void;
  /** Pin selected text excerpt. */
  onPinExcerpt: (payload: ChatSelectionPayload) => void;
  /** Unpin selected text excerpt. */
  onUnpinExcerpt: (pinId: string) => void;
  /** Active pinned excerpts for selection toolbar toggle state. */
  pinnedExcerpts: ChatPinExcerpt[];
  /** The canonical ChatFeed (plus optional in-region error banner). */
  children: React.ReactNode;
}

/**
 * Single canonical Feed + Outline + Selection Toolbar region inside `UnifiedChatStage` (#19).
 */
export const UnifiedChatFeedRegion: React.FC<UnifiedChatFeedRegionProps> = ({
  showOutline,
  sections,
  pins,
  scrollEl,
  onJumpToMessage,
  onRemovePin,
  onQuoteSelection,
  onPinExcerpt,
  onUnpinExcerpt,
  pinnedExcerpts,
  children,
}) => {
  const stageCtx = useContext(UnifiedChatStageContext);
  const hasOutlineTrack = showOutline && (sections.length > 0 || pins.length > 0);

  return (
    <div className={`ws-4173-feed-region${hasOutlineTrack ? ' has-outline' : ''}`}>
      {showOutline && (
        <>
          <DesktopChatOutline
            sections={sections}
            pins={pins}
            scrollEl={scrollEl}
            onJumpToMessage={onJumpToMessage}
            onRemovePin={onRemovePin}
            onExpandedChange={stageCtx?.setOutlineExpanded}
          />
          <ChatSelectionToolbar
            containerEl={scrollEl}
            onQuote={onQuoteSelection}
            onPinExcerpt={onPinExcerpt}
            onUnpinExcerpt={onUnpinExcerpt}
            pinnedExcerpts={pinnedExcerpts}
          />
        </>
      )}
      {children}
    </div>
  );
};
