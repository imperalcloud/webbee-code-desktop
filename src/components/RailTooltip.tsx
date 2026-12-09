import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

export interface RailTooltipProps {
  label: string;
  shortcut?: string;
  description?: string;
  side?: 'right' | 'top' | 'bottom';
  children: React.ReactElement;
}

/**
 * Lightweight hover/focus hint styled with Imperal UI Kit tooltip tokens
 * (`--imp-tooltip-*`, `.tooltip-pad`). Renders via a portal at fixed viewport
 * coordinates so it is never clipped by a narrow scrollable sidebar rail.
 */
export const RailTooltip: React.FC<RailTooltipProps> = ({
  label,
  shortcut,
  description,
  side = 'right',
  children,
}) => {
  const anchorRef = useRef<HTMLSpanElement>(null);
  const timerRef = useRef<number | null>(null);
  const [coords, setCoords] = useState<{ top: number; left: number } | null>(null);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const show = useCallback(() => {
    clearTimer();
    timerRef.current = window.setTimeout(() => {
      const el = anchorRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      if (side === 'right') {
        setCoords({
          top: rect.top + rect.height / 2,
          left: rect.right + 10,
        });
      } else if (side === 'top') {
        setCoords({
          top: rect.top - 8,
          left: rect.left + rect.width / 2,
        });
      } else {
        setCoords({
          top: rect.bottom + 8,
          left: rect.left + rect.width / 2,
        });
      }
    }, 120);
  }, [clearTimer, side]);

  const hide = useCallback(() => {
    clearTimer();
    setCoords(null);
  }, [clearTimer]);

  useEffect(() => {
    return () => clearTimer();
  }, [clearTimer]);

  const transformClass =
    side === 'right'
      ? '-translate-y-1/2'
      : side === 'top'
        ? '-translate-x-1/2 -translate-y-full'
        : '-translate-x-1/2';

  return (
    <span
      ref={anchorRef}
      className="inline-flex"
      onPointerEnter={show}
      onPointerLeave={hide}
      onFocusCapture={show}
      onBlurCapture={hide}
      onClick={hide}
    >
      {children}
      {coords &&
        typeof document !== 'undefined' &&
        createPortal(
          <span
            role="tooltip"
            style={{ top: coords.top, left: coords.left }}
            className={`tooltip-pad pointer-events-none fixed z-[var(--imp-z-popover,60)] ${transformClass} rounded-lg border border-hair bg-raised px-2.5 py-1.5 text-xs text-body shadow-xl backdrop-blur-md whitespace-nowrap`}
          >
            <span className="flex items-center gap-2">
              <span className="font-medium text-body">{label}</span>
              {shortcut && (
                <kbd className="rounded border border-hair bg-app px-1 py-0.5 font-mono text-[10px] text-muted">
                  {shortcut}
                </kbd>
              )}
            </span>
            {description && (
              <span className="block text-[10px] text-muted mt-0.5 max-w-[210px] whitespace-normal leading-snug">
                {description}
              </span>
            )}
          </span>,
          document.body
        )}
    </span>
  );
};
