import React, { useEffect } from 'react';
import { X } from 'lucide-react';

export interface MobileSheetProps {
  open: boolean;
  title: string;
  subtitle?: string;
  onClose: () => void;
  /** Optional header action rendered to the left of the close button. */
  headerAction?: React.ReactNode;
  /** 'tall' uses up to 88dvh (e.g. Security/Activity/BYOLLM), 'auto' hugs content. */
  height?: 'tall' | 'auto';
  testId?: string;
  children: React.ReactNode;
}

/**
 * Minimalist iOS/Android bottom sheet using canonical Imperal tokens.
 * Touch-safe 44px close button, safe-area bottom inset, backdrop tap & Escape dismiss.
 */
export const MobileSheet: React.FC<MobileSheetProps> = ({
  open,
  title,
  subtitle,
  onClose,
  headerAction,
  height = 'tall',
  testId,
  children,
}) => {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="imp-mobile-sheet-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      data-testid={testId}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className={`imp-mobile-sheet-panel ${
          height === 'tall' ? 'imp-mobile-sheet-panel--tall' : 'imp-mobile-sheet-panel--auto'
        }`}
      >
        <div className="imp-mobile-sheet-handle-row" aria-hidden="true">
          <div className="imp-mobile-sheet-handle" />
        </div>

        <div className="imp-mobile-sheet-header">
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-[15px] font-semibold text-[var(--imp-color-text)]">
              {title}
            </h2>
            {subtitle && (
              <p className="truncate text-[11px] text-[var(--imp-color-text-muted)]">
                {subtitle}
              </p>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {headerAction}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              data-testid={testId ? `${testId}-close` : 'mobile-sheet-close'}
              className="imp-mobile-icon-btn"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="imp-mobile-sheet-body">{children}</div>
      </div>
    </div>
  );
};
