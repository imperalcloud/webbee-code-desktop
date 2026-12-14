import React, { useState } from 'react';
import { AlertCircle, X } from 'lucide-react';
import { ANSWER_COLUMN, AVATAR_GUTTER } from './chatLayout';

/**
 * The one form of an error in a chat (owner 12-14: errors sized and styled canonically): a short line - what
 * happened - in the answer column; the rest of the text on "Details"; at most one action and a close.
 */
export const ChatErrorLine: React.FC<{
  text: string;
  isRu: boolean;
  /** the one thing to do about it (retry, top up, open settings) */
  action?: { label: string; onClick: () => void };
  onDismiss?: () => void;
  /** in the feed (Webbee's column) or as a line above it */
  inFeed?: boolean;
}> = ({ text, isRu, action, onDismiss, inFeed = true }) => {
  const [open, setOpen] = useState(false);
  const clean = (text || '').trim();
  const firstLine = clean.split('\n')[0];
  const head = firstLine.length > 160 ? `${firstLine.slice(0, 157)}…` : firstLine;
  const more = clean.length > head.length;
  const box = (
    <div
      role="alert"
      data-testid="chat-error"
      className={`${inFeed ? ANSWER_COLUMN : 'w-full'} rounded-xl border border-[var(--imp-color-danger)]/30 bg-[var(--imp-color-danger)]/[0.07] px-3 py-2 text-[13px] text-body select-text`}
    >
      <div className="flex items-start gap-2">
        <AlertCircle className="h-4 w-4 mt-0.5 shrink-0 text-[var(--imp-color-danger)]" />
        <span className="min-w-0 flex-1 break-words">{head}</span>
        {more && (
          <button type="button" onClick={() => setOpen((v) => !v)} className="shrink-0 text-2xs text-muted hover:text-body">
            {open ? (isRu ? 'Скрыть' : 'Hide') : isRu ? 'Подробнее' : 'Details'}
          </button>
        )}
        {action && (
          <button
            type="button"
            onClick={action.onClick}
            className="shrink-0 rounded-lg border border-hair px-2 py-0.5 text-2xs font-medium text-body hover:border-[var(--imp-color-primary)]"
          >
            {action.label}
          </button>
        )}
        {onDismiss && (
          <button type="button" onClick={onDismiss} aria-label={isRu ? 'Закрыть' : 'Close'} className="shrink-0 p-0.5 text-muted hover:text-body">
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
      {open && more && <pre className="mt-1.5 max-h-48 overflow-auto whitespace-pre-wrap break-words pl-6 font-mono text-[11.5px] text-muted">{clean}</pre>}
    </div>
  );
  if (!inFeed) return box;
  return (
    <div className="flex justify-start">
      <div className={AVATAR_GUTTER} aria-hidden="true" />
      {box}
    </div>
  );
};
