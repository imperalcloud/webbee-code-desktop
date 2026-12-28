import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, Copy, Pin, Quote } from 'lucide-react';
import { tx } from '../lib/i18n';

export interface ChatSelectionPayload {
  text: string;
  messageId: string;
  author: string;
}

export interface ChatSelectionToolbarProps {
  /** Scrollable feed container to listen for selections inside */
  containerEl: HTMLElement | null;
  onQuote: (payload: ChatSelectionPayload) => void;
  onPinExcerpt?: (payload: ChatSelectionPayload) => void;
  onUnpinExcerpt?: (pinId: string) => void;
  pinnedExcerpts?: Array<{ id: string; messageId: string; text: string }>;
  onCopied?: (text: string) => void;
}

interface ToolbarPos {
  left: number;
  top: number;
}

interface HoveredInlineCodeState {
  el: HTMLElement;
  payload: ChatSelectionPayload;
  pos: ToolbarPos;
}

const MSG_ID_SELECTOR = '[data-chat-msg-id]';

/**
 * Floating Text Selection Toolbar + Inline Code Hover Popover for the chat feed
 * (exact 4173 look & behavior: Copy, Quote and Pin actions — without Save to Notes).
 */
export const ChatSelectionToolbar: React.FC<ChatSelectionToolbarProps> = ({
  containerEl,
  onQuote,
  onPinExcerpt,
  onUnpinExcerpt,
  pinnedExcerpts,
  onCopied,
}) => {
  const [selection, setSelection] = useState<ChatSelectionPayload | null>(null);
  const [pos, setPos] = useState<ToolbarPos | null>(null);
  const [copiedFlash, setCopiedFlash] = useState(false);
  const [hoveredCode, setHoveredCode] = useState<HoveredInlineCodeState | null>(null);
  const [codeCopiedFlash, setCodeCopiedFlash] = useState(false);
  const toolbarRef = useRef<HTMLDivElement | null>(null);
  const codePopoverRef = useRef<HTMLDivElement | null>(null);
  const selectionRectRef = useRef<DOMRect | null>(null);
  const hoveredCodeElRef = useRef<HTMLElement | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const codeCopyTimerRef = useRef<number | null>(null);
  const codeHideTimerRef = useRef<number | null>(null);

  const computePosFromRect = useCallback((rect: DOMRect, tw: number, th: number): ToolbarPos => {
    const left = Math.max(
      8,
      Math.min(window.innerWidth - tw - 8, rect.left + rect.width / 2 - tw / 2)
    );
    const rawTop =
      rect.top - th - 8 >= 8
        ? rect.top - th - 8
        : rect.bottom + 8;
    const top = Math.max(8, Math.min(window.innerHeight - th - 8, rawTop));
    return { left: Math.round(left), top: Math.round(top) };
  }, []);

  const clearToolbar = useCallback(() => {
    selectionRectRef.current = null;
    setSelection(null);
    setPos(null);
  }, []);

  const updateSelection = useCallback(() => {
    if (!containerEl || !containerEl.isConnected) {
      clearToolbar();
      return;
    }
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
      clearToolbar();
      return;
    }
    const rawText = sel.toString();
    if (!rawText || !rawText.trim()) {
      clearToolbar();
      return;
    }
    const range = sel.getRangeAt(0);
    const commonEl =
      range.commonAncestorContainer.nodeType === 1
        ? (range.commonAncestorContainer as HTMLElement)
        : range.commonAncestorContainer.parentElement;

    const feedRoot =
      containerEl.querySelector<HTMLElement>('[data-testid="hub-message-feed"]') ?? containerEl;
    if (!commonEl || !feedRoot.contains(commonEl)) {
      clearToolbar();
      return;
    }

    const rect = range.getBoundingClientRect();
    if (!rect || (rect.width === 0 && rect.height === 0)) {
      clearToolbar();
      return;
    }

    const containerRect = containerEl.getBoundingClientRect();
    if (rect.bottom < containerRect.top + 8 || rect.top > containerRect.bottom - 8) {
      clearToolbar();
      return;
    }

    const anchorEl = commonEl.closest<HTMLElement>(MSG_ID_SELECTOR);
    const isUserBubble = Boolean(commonEl.closest('[data-bubble="user"]'));
    const nextPayload: ChatSelectionPayload = {
      text: rawText.trim(),
      messageId: anchorEl?.dataset.chatMsgId || '',
      author: isUserBubble ? 'You' : 'Webbee',
    };

    selectionRectRef.current = rect;
    const tw = toolbarRef.current?.offsetWidth || 210;
    const th = toolbarRef.current?.offsetHeight || 36;
    setSelection(nextPayload);
    setPos(computePosFromRect(rect, tw, th));
  }, [clearToolbar, computePosFromRect, containerEl]);

  useLayoutEffect(() => {
    if (!selection || !toolbarRef.current || !selectionRectRef.current) return;
    const tw = toolbarRef.current.offsetWidth;
    const th = toolbarRef.current.offsetHeight;
    if (!tw || !th) return;
    const exact = computePosFromRect(selectionRectRef.current, tw, th);
    setPos((prev) => (prev && prev.left === exact.left && prev.top === exact.top ? prev : exact));
  }, [selection, copiedFlash, computePosFromRect]);

  useEffect(() => {
    if (!containerEl) return;
    let raf = 0;
    const onSelectionChange = () => {
      window.cancelAnimationFrame(raf);
      raf = window.requestAnimationFrame(updateSelection);
    };
    const onSelectionCheck = () => {
      window.setTimeout(updateSelection, 0);
    };
    const onScroll = () => {
      window.cancelAnimationFrame(raf);
      raf = window.requestAnimationFrame(updateSelection);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        clearToolbar();
      }
    };

    document.addEventListener('selectionchange', onSelectionChange);
    document.addEventListener('mouseup', onSelectionCheck);
    document.addEventListener('keyup', onSelectionCheck);
    document.addEventListener('keydown', onKeyDown);
    containerEl.addEventListener('scroll', onScroll, { passive: true });

    return () => {
      window.cancelAnimationFrame(raf);
      document.removeEventListener('selectionchange', onSelectionChange);
      document.removeEventListener('mouseup', onSelectionCheck);
      document.removeEventListener('keyup', onSelectionCheck);
      document.removeEventListener('keydown', onKeyDown);
      containerEl.removeEventListener('scroll', onScroll);
    };
  }, [clearToolbar, containerEl, updateSelection]);

  const clearHoveredCode = useCallback(() => {
    if (codeHideTimerRef.current) {
      window.clearTimeout(codeHideTimerRef.current);
      codeHideTimerRef.current = null;
    }
    if (hoveredCodeElRef.current) {
      hoveredCodeElRef.current.classList.remove('is-code-hovered');
      hoveredCodeElRef.current = null;
    }
    setHoveredCode(null);
    setCodeCopiedFlash(false);
  }, []);

  const scheduleClearHoveredCode = useCallback(() => {
    if (codeHideTimerRef.current) window.clearTimeout(codeHideTimerRef.current);
    codeHideTimerRef.current = window.setTimeout(() => {
      clearHoveredCode();
    }, 150);
  }, [clearHoveredCode]);

  const showInlineCodePopover = useCallback(
    (codeEl: HTMLElement) => {
      if (!codeEl || codeEl.closest('pre')) return;
      const text = (codeEl.textContent || '').trim();
      if (!text) return;
      if (codeHideTimerRef.current) {
        window.clearTimeout(codeHideTimerRef.current);
        codeHideTimerRef.current = null;
      }
      if (hoveredCodeElRef.current && hoveredCodeElRef.current !== codeEl) {
        hoveredCodeElRef.current.classList.remove('is-code-hovered');
      }
      hoveredCodeElRef.current = codeEl;
      codeEl.classList.add('is-code-hovered');

      const anchorEl = codeEl.closest<HTMLElement>(MSG_ID_SELECTOR);
      const isUserBubble = Boolean(codeEl.closest('[data-bubble="user"]'));
      const payload: ChatSelectionPayload = {
        text,
        messageId: anchorEl?.dataset.chatMsgId || '',
        author: isUserBubble ? 'You' : 'Webbee',
      };
      const rect = codeEl.getBoundingClientRect();
      const pw = codePopoverRef.current?.offsetWidth || 198;
      const ph = codePopoverRef.current?.offsetHeight || 36;
      setCodeCopiedFlash(false);
      setHoveredCode({
        el: codeEl,
        payload,
        pos: computePosFromRect(rect, pw, ph),
      });
    },
    [computePosFromRect]
  );

  useLayoutEffect(() => {
    if (!hoveredCode || !codePopoverRef.current || !hoveredCode.el.isConnected) return;
    const pw = codePopoverRef.current.offsetWidth;
    const ph = codePopoverRef.current.offsetHeight;
    if (!pw || !ph) return;
    const exact = computePosFromRect(hoveredCode.el.getBoundingClientRect(), pw, ph);
    setHoveredCode((prev) =>
      prev && (prev.pos.left !== exact.left || prev.pos.top !== exact.top)
        ? { ...prev, pos: exact }
        : prev
    );
  }, [hoveredCode?.el, hoveredCode?.payload.text, codeCopiedFlash, computePosFromRect]);

  useEffect(() => {
    if (!containerEl) return;
    const onMouseOver = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      const codeEl = target?.closest<HTMLElement>('code');
      if (!codeEl || codeEl.closest('pre')) return;
      const feedRoot =
        containerEl.querySelector<HTMLElement>('[data-testid="hub-message-feed"]') ?? containerEl;
      if (!feedRoot.contains(codeEl)) return;
      showInlineCodePopover(codeEl);
    };
    const onMouseOut = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      const leavingCode = target?.closest<HTMLElement>('code');
      if (!leavingCode || leavingCode.closest('pre')) return;
      const next = e.relatedTarget as Node | null;
      if (
        next &&
        ((codePopoverRef.current && codePopoverRef.current.contains(next)) ||
          leavingCode.contains(next))
      ) {
        return;
      }
      scheduleClearHoveredCode();
    };
    const onScrollHideCode = () => {
      if (hoveredCodeElRef.current) clearHoveredCode();
    };
    const onKeyDownHideCode = (e: KeyboardEvent) => {
      if (e.key === 'Escape') clearHoveredCode();
    };

    containerEl.addEventListener('mouseover', onMouseOver);
    containerEl.addEventListener('mouseout', onMouseOut);
    containerEl.addEventListener('scroll', onScrollHideCode, { passive: true });
    document.addEventListener('keydown', onKeyDownHideCode);
    return () => {
      containerEl.removeEventListener('mouseover', onMouseOver);
      containerEl.removeEventListener('mouseout', onMouseOut);
      containerEl.removeEventListener('scroll', onScrollHideCode);
      document.removeEventListener('keydown', onKeyDownHideCode);
    };
  }, [clearHoveredCode, containerEl, scheduleClearHoveredCode, showInlineCodePopover]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
      if (codeCopyTimerRef.current) window.clearTimeout(codeCopyTimerRef.current);
      if (codeHideTimerRef.current) window.clearTimeout(codeHideTimerRef.current);
      if (hoveredCodeElRef.current) {
        hoveredCodeElRef.current.classList.remove('is-code-hovered');
      }
    };
  }, []);

  const copyTextToClipboard = useCallback((text: string, onDone: () => void) => {
    const fallbackCopyText = (val: string) => {
      try {
        const ta = document.createElement('textarea');
        ta.value = val;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.left = '-9999px';
        ta.style.top = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      } catch {
        // ignore fallback copy errors
      }
    };

    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      void navigator.clipboard
        .writeText(text)
        .then(onDone)
        .catch(() => {
          fallbackCopyText(text);
          onDone();
        });
    } else {
      fallbackCopyText(text);
      onDone();
    }
  }, []);

  const handleCopy = useCallback(() => {
    if (!selection) return;
    const text = selection.text;
    const finish = () => {
      setCopiedFlash(true);
      onCopied?.(text);
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => {
        setCopiedFlash(false);
        try {
          window.getSelection()?.removeAllRanges();
        } catch {
          // ignore
        }
        clearToolbar();
      }, 450);
    };
    copyTextToClipboard(text, finish);
  }, [clearToolbar, copyTextToClipboard, onCopied, selection]);

  const handleQuote = useCallback(() => {
    if (!selection) return;
    const payload = selection;
    try {
      window.getSelection()?.removeAllRanges();
    } catch {
      // ignore
    }
    clearToolbar();
    onQuote(payload);
  }, [clearToolbar, onQuote, selection]);

  const handlePin = useCallback(() => {
    if (!selection || !onPinExcerpt) return;
    const payload = selection;
    try {
      window.getSelection()?.removeAllRanges();
    } catch {
      // ignore
    }
    clearToolbar();
    onPinExcerpt(payload);
  }, [clearToolbar, onPinExcerpt, selection]);

  const matchedCodePin = hoveredCode && pinnedExcerpts
    ? pinnedExcerpts.find(
        (p) =>
          p.text === hoveredCode.payload.text &&
          (!hoveredCode.payload.messageId || p.messageId === hoveredCode.payload.messageId)
      )
    : undefined;

  const handleCodeCopy = useCallback(() => {
    if (!hoveredCode) return;
    const text = hoveredCode.payload.text;
    copyTextToClipboard(text, () => {
      setCodeCopiedFlash(true);
      onCopied?.(text);
      if (codeCopyTimerRef.current) window.clearTimeout(codeCopyTimerRef.current);
      codeCopyTimerRef.current = window.setTimeout(() => {
        setCodeCopiedFlash(false);
      }, 1200);
    });
  }, [copyTextToClipboard, hoveredCode, onCopied]);

  const handleCodeQuote = useCallback(() => {
    if (!hoveredCode) return;
    const payload = hoveredCode.payload;
    clearHoveredCode();
    onQuote(payload);
  }, [clearHoveredCode, hoveredCode, onQuote]);

  const handleCodePin = useCallback(() => {
    if (!hoveredCode) return;
    if (matchedCodePin && onUnpinExcerpt) {
      clearHoveredCode();
      onUnpinExcerpt(matchedCodePin.id);
      return;
    }
    if (onPinExcerpt) {
      onPinExcerpt(hoveredCode.payload);
    }
  }, [clearHoveredCode, hoveredCode, matchedCodePin, onPinExcerpt, onUnpinExcerpt]);

  if (typeof document === 'undefined') return null;

  const showSelectionToolbar = Boolean(selection && pos);
  const showCodePopover = Boolean(!showSelectionToolbar && hoveredCode);

  if (!showSelectionToolbar && !showCodePopover) return null;

  return createPortal(
    <>
      {showSelectionToolbar && pos && (
        <div
          ref={toolbarRef}
          role="toolbar"
          aria-label={tx('workspace.selection.ariaSelection')}
          data-testid="chat-selection-toolbar"
          className="ws-4173-selection-toolbar"
          style={{ left: `${pos.left}px`, top: `${pos.top}px` }}
          onMouseDown={(e) => e.preventDefault()}
        >
          <button
            type="button"
            data-testid="chat-selection-copy-btn"
            className={`ws-4173-selection-btn${copiedFlash ? ' is-copied' : ''}`}
            onClick={handleCopy}
          >
            {copiedFlash ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
            <span>{copiedFlash ? tx('workspace.selection.copied') : tx('workspace.selection.copy')}</span>
          </button>

          <button
            type="button"
            data-testid="chat-selection-quote-btn"
            className="ws-4173-selection-btn"
            onClick={handleQuote}
          >
            <Quote className="h-3.5 w-3.5" />
            <span>{tx('workspace.selection.quote')}</span>
          </button>

          {onPinExcerpt && (
            <button
              type="button"
              data-testid="chat-selection-pin-btn"
              className="ws-4173-selection-btn"
              onClick={handlePin}
            >
              <Pin className="h-3.5 w-3.5" />
              <span>{tx('workspace.selection.pin')}</span>
            </button>
          )}
        </div>
      )}

      {showCodePopover && hoveredCode && (
        <div
          ref={codePopoverRef}
          role="toolbar"
          aria-label={tx('workspace.selection.ariaInlineCode')}
          data-testid="chat-inline-code-popover"
          className="ws-4173-inline-code-popover"
          style={{ left: `${hoveredCode.pos.left}px`, top: `${hoveredCode.pos.top}px` }}
          onMouseEnter={() => {
            if (codeHideTimerRef.current) {
              window.clearTimeout(codeHideTimerRef.current);
              codeHideTimerRef.current = null;
            }
          }}
          onMouseLeave={() => scheduleClearHoveredCode()}
          onMouseDown={(e) => e.preventDefault()}
        >
          {onPinExcerpt && (
            <button
              type="button"
              data-testid="chat-inline-code-pin-btn"
              className={`ws-4173-inline-code-btn${matchedCodePin ? ' is-pinned' : ''}`}
              aria-pressed={Boolean(matchedCodePin)}
              onClick={handleCodePin}
            >
              <Pin className="h-3.5 w-3.5" />
              <span>{matchedCodePin ? tx('workspace.selection.pinned') : tx('workspace.selection.pin')}</span>
            </button>
          )}

          <button
            type="button"
            data-testid="chat-inline-code-copy-btn"
            className={`ws-4173-inline-code-btn${codeCopiedFlash ? ' is-copied' : ''}`}
            onClick={handleCodeCopy}
          >
            {codeCopiedFlash ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
            <span>{codeCopiedFlash ? tx('workspace.selection.copied') : tx('workspace.selection.copy')}</span>
          </button>

          <button
            type="button"
            data-testid="chat-inline-code-quote-btn"
            className="ws-4173-inline-code-btn"
            onClick={handleCodeQuote}
          >
            <Quote className="h-3.5 w-3.5" />
            <span>{tx('workspace.selection.quote')}</span>
          </button>
        </div>
      )}
    </>,
    document.body
  );
};
