import React, { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useExclusivePopover } from '@imperal/ui-kit/work';

export interface PortalPopoverProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  anchorRef: React.RefObject<HTMLElement | null>;
  side?: 'top' | 'bottom';
  align?: 'start' | 'end';
  widthClass?: string;
  label?: string;
  testId?: string;
  children: React.ReactNode;
}

/**
 * Viewport-clamped popover rendered via React portal on the canonical popover layer (z-index: 60).
 * Escapes overflow-hidden / scrollable containers (sidebar rails, headers, composers), stays
 * cleanly beneath modal dialogs (z-index: 70+), and participates in the global single-popover
 * exclusivity registry (`useExclusivePopover`).
 */
export const PortalPopover: React.FC<PortalPopoverProps> = ({
  open,
  onOpenChange,
  anchorRef,
  side = 'bottom',
  align = 'end',
  widthClass = 'w-56',
  label,
  testId,
  children,
}) => {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const popoverId = useId();
  const handleExclusiveClose = useCallback(() => {
    onOpenChange(false);
  }, [onOpenChange]);
  // Participate in global single-active-popover exclusivity across rail, composer & topbar.
  // Outside clicks & Escape are handled below using both panelRef and anchorRef.
  useExclusivePopover(`portal-${testId || popoverId}`, open, handleExclusiveClose, panelRef, {
    outside: false,
  });

  const [coords, setCoords] = useState<{ top: number; left: number; ready: boolean }>({
    top: -9999,
    left: -9999,
    ready: false,
  });

  const reposition = useCallback(() => {
    const anchor = anchorRef.current;
    const panel = panelRef.current;
    if (!anchor || !panel) return;
    const rect = anchor.getBoundingClientRect();
    const pw = panel.offsetWidth || 224;
    const ph = panel.offsetHeight || 160;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const margin = 8;
    const gap = 6;

    let top: number;
    if (side === 'top') {
      top = rect.top - ph - gap;
      if (top < margin && rect.bottom + gap + ph <= vh - margin) {
        top = rect.bottom + gap;
      }
    } else {
      top = rect.bottom + gap;
      if (top + ph > vh - margin && rect.top - gap - ph >= margin) {
        top = rect.top - ph - gap;
      }
    }
    top = Math.max(margin, Math.min(top, vh - ph - margin));

    let left = align === 'end' ? rect.right - pw : rect.left;
    left = Math.max(margin, Math.min(left, vw - pw - margin));

    setCoords({ top: Math.round(top), left: Math.round(left), ready: true });
  }, [anchorRef, side, align]);

  useLayoutEffect(() => {
    if (!open) {
      setCoords((prev) => (prev.ready ? { top: -9999, left: -9999, ready: false } : prev));
      return;
    }
    reposition();
    const raf = window.requestAnimationFrame(reposition);
    return () => window.cancelAnimationFrame(raf);
  }, [open, reposition]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent | PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (panelRef.current?.contains(target)) return;
      if (anchorRef.current?.contains(target)) return;
      onOpenChange(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onOpenChange(false);
      }
    };
    const onResizeOrScroll = (e: Event) => {
      // Scrolling inside the popover itself must not close it
      if (e.type === 'scroll' && panelRef.current?.contains(e.target as Node | null)) return;
      reposition();
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('resize', onResizeOrScroll);
    window.addEventListener('scroll', onResizeOrScroll, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('resize', onResizeOrScroll);
      window.removeEventListener('scroll', onResizeOrScroll, true);
    };
  }, [open, onOpenChange, anchorRef, reposition]);

  if (!open || typeof document === 'undefined') return null;

  return createPortal(
    <div
      ref={panelRef}
      role="dialog"
      aria-label={label}
      data-testid={testId}
      data-no-thread-drag="true"
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      style={{
        top: `${coords.top}px`,
        left: `${coords.left}px`,
        visibility: coords.ready ? 'visible' : 'hidden',
      }}
      className={`imp-portal-popover ${widthClass} overflow-y-auto p-1.5 text-xs`}
    >
      {children}
    </div>,
    document.body
  );
};
