import React, { useState } from 'react';
import { AlertTriangle, Cloud, Unlink } from 'lucide-react';
import { Button } from '@imperal/ui-kit/controls';
import { tx } from '../lib/i18n';

export interface AttachedResourceRowProps {
  /** Leading icon representing the attached resource (inherits text color via currentColor). */
  icon: React.ReactNode;
  /** Primary display label for the attached resource (e.g. "Folder: my-repo" or project name). */
  label: string;
  /** Optional secondary line (e.g. filesystem path) rendered in subtle monospace below label. */
  sublabel?: string;
  /** Tooltip for the primary row action. */
  title?: string;
  /** Clicking the resource row itself (e.g. pick/change folder). */
  onSelect?: () => void;
  /** Inline detach/unlink callback rendered as a compact icon inside the same row. */
  onDetach?: () => void;
  /** Accessible label & tooltip for the inline detach icon button. */
  detachLabel?: string;
  /** Custom icon for the inline detach button (defaults to Unlink). */
  detachIcon?: React.ReactNode;
  /** Disable the inline detach action (e.g. while agent turn is running). */
  detachDisabled?: boolean;
  /**
   * Optional inline confirmation prompt before running onDetach.
   * When provided, clicking the inline detach icon reveals a calm inline warning box directly
   * under the row instead of adding a separate menu row.
   */
  confirmDetach?: {
    title: string;
    body: string;
    confirmLabel?: string;
    cancelLabel?: string;
    confirmIcon?: React.ReactNode;
    confirmTestId?: string;
    confirmYesTestId?: string;
  };
  /** Visual size variant: 'sm' for menus/popovers, 'md' for cards/sidebars/modals. */
  size?: 'sm' | 'md';
  testId?: string;
  detachTestId?: string;
}

/**
 * Canonical attached-resource row used across Composer Settings, Folder Popover,
 * Right Inspector Sidebar, and modals.
 *
 * Design invariant: contextual actions (such as Detach) live as compact inline icons
 * inside the attached resource's own row — never as a separate detached row underneath.
 */
export const AttachedResourceRow: React.FC<AttachedResourceRowProps> = ({
  icon,
  label,
  sublabel,
  title,
  onSelect,
  onDetach,
  detachLabel,
  detachIcon,
  detachDisabled = false,
  confirmDetach,
  size = 'sm',
  testId,
  detachTestId,
}) => {
  const [confirming, setConfirming] = useState(false);

  const handleDetachClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!onDetach || detachDisabled) return;
    if (confirmDetach) {
      setConfirming((v) => !v);
      return;
    }
    onDetach();
  };

  const resolvedDetachLabel = detachLabel || tx('rightSidebar.detach_folder');

  return (
    <div className="flex flex-col gap-1.5 min-w-0" data-testid={testId}>
      <div
        className={`attached-resource-row ${size === 'md' ? 'attached-resource-row-md' : 'attached-resource-row-sm'}`}
      >
        {onSelect ? (
          <button
            type="button"
            onClick={onSelect}
            title={title || sublabel || label}
            className="attached-resource-main"
          >
            <span className="inline-flex items-center shrink-0 opacity-85">{icon}</span>
            <span className="flex-1 min-w-0 flex flex-col text-left">
              <span className="truncate font-medium text-body">{label}</span>
              {sublabel && (
                <span className="truncate font-mono text-2xs text-subtle">{sublabel}</span>
              )}
            </span>
          </button>
        ) : (
          <div className="attached-resource-main" title={title || sublabel || label}>
            <span className="inline-flex items-center shrink-0 opacity-85">{icon}</span>
            <span className="flex-1 min-w-0 flex flex-col text-left">
              <span className="truncate font-medium text-body">{label}</span>
              {sublabel && (
                <span className="truncate font-mono text-2xs text-subtle">{sublabel}</span>
              )}
            </span>
          </div>
        )}

        {onDetach && (
          <button
            type="button"
            data-testid={detachTestId}
            disabled={detachDisabled}
            aria-label={resolvedDetachLabel}
            aria-expanded={confirmDetach ? confirming : undefined}
            title={resolvedDetachLabel}
            onClick={handleDetachClick}
            className={`attached-resource-detach-btn ${confirming ? 'attached-resource-detach-btn-active' : ''}`}
          >
            {detachIcon ?? <Unlink className="h-3.5 w-3.5 shrink-0" />}
          </button>
        )}
      </div>

      {confirming && confirmDetach && onDetach && (
        <div
          data-testid={confirmDetach.confirmTestId}
          className="folder-warn-box p-2.5 flex flex-col gap-2 text-left"
        >
          <div className="flex items-start gap-2">
            <AlertTriangle className="h-3.5 w-3.5 text-warning shrink-0 mt-0.5" />
            <div className="flex flex-col gap-0.5 min-w-0">
              <span className="text-xs font-semibold text-body">{confirmDetach.title}</span>
              <span className="text-2xs text-muted leading-snug">{confirmDetach.body}</span>
            </div>
          </div>
          <div className="flex items-center justify-end gap-1.5">
            <Button size="xs" variant="ghost" onClick={() => setConfirming(false)}>
              {confirmDetach.cancelLabel || tx('conversationsView.cancel')}
            </Button>
            <Button
              size="xs"
              variant="danger"
              data-testid={confirmDetach.confirmYesTestId}
              onClick={() => {
                setConfirming(false);
                onDetach();
              }}
            >
              {confirmDetach.confirmIcon ?? <Cloud className="h-3 w-3 shrink-0" />}
              <span>{confirmDetach.confirmLabel || tx('rightSidebar.detach_confirm')}</span>
            </Button>
          </div>
        </div>
      )}
    </div>
  );
};
