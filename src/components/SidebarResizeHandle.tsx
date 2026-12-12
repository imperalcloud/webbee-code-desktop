import React, { useCallback, useRef } from 'react';
import { HISTORY_WIDTH, clampHistoryWidth } from '../lib/uiLayout';
import { useI18n } from '../lib/ui-helpers';

export interface SidebarResizeHandleProps {
  /** The sidebar's width now, px. */
  width: number;
  /** Called while dragging (the sidebar follows the pointer; nothing is stored yet). */
  onPreview: (width: number) => void;
  /** Called once when a drag, a key press or a double click settles on a width: store it. */
  onCommit: (width: number) => void;
}

/**
 * The right edge of a sidebar that the person drags to change its width. Pointer drag previews, release stores;
 * ←/→ change it by one step from the keyboard; a double click returns to the default. Bounds and grid come from
 * src/lib/uiLayout.ts, the same ones the settings slider and the Rust store use.
 */
export const SidebarResizeHandle: React.FC<SidebarResizeHandleProps> = ({ width, onPreview, onCommit }) => {
  const { t } = useI18n();
  const drag = useRef<{ startX: number; startW: number; last: number } | null>(null);

  const onPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      drag.current = { startX: e.clientX, startW: width, last: width };
    },
    [width]
  );

  const onPointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const d = drag.current;
      if (!d) return;
      const next = clampHistoryWidth(d.startW + (e.clientX - d.startX));
      if (next !== d.last) {
        d.last = next;
        onPreview(next);
      }
    },
    [onPreview]
  );

  const finish = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const d = drag.current;
      drag.current = null;
      if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
      if (d && d.last !== d.startW) onCommit(d.last);
    },
    [onCommit]
  );

  const onKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      const dir = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
      if (!dir) return;
      e.preventDefault();
      const next = clampHistoryWidth(width + dir * HISTORY_WIDTH.step);
      onPreview(next);
      onCommit(next);
    },
    [width, onPreview, onCommit]
  );

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={t('settings.history_width')}
      aria-valuemin={HISTORY_WIDTH.min}
      aria-valuemax={HISTORY_WIDTH.max}
      aria-valuenow={width}
      tabIndex={0}
      data-testid="history-sidebar-resize"
      title={t('settings.history_width')}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={finish}
      onPointerCancel={finish}
      onKeyDown={onKeyDown}
      onDoubleClick={() => {
        onPreview(HISTORY_WIDTH.default);
        onCommit(HISTORY_WIDTH.default);
      }}
      className="absolute top-0 right-0 h-full w-1.5 z-20 cursor-col-resize select-none touch-none bg-transparent hover:bg-[var(--imp-color-primary)]/35 focus-visible:bg-[var(--imp-color-primary)]/50 focus-visible:outline-none transition-colors"
    />
  );
};
