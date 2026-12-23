import React from 'react';
import { ChevronRight } from 'lucide-react';

export interface BreadcrumbSegment {
  id: string;
  label: string;
  icon?: React.ReactNode;
  title?: string;
  onClick?: () => void;
}

export interface WorkspaceBreadcrumbProps {
  /** Ancestor path items (e.g. Projects -> Project Name) */
  ancestors: BreadcrumbSegment[];
  /** Current leaf label (chat, agent, or project dashboard name) */
  currentLabel: string;
  /** Optional icon shown before current label */
  currentIcon?: React.ReactNode;
  /** Optional tooltip on current label */
  currentTitle?: string;
  /** Optional double-click handler for inline rename on current label */
  onCurrentDoubleClick?: () => void;
  /** Custom node replacing current label when inline rename input is active */
  currentSlot?: React.ReactNode;
  testId?: string;
}

/**
 * Canonical workspace breadcrumb for Chat, Agent, and Project Dashboard headers.
 * Uses semantic tokens and currentColor icons; ancestors are clickable navigation links,
 * while the current leaf stays crisp and supports double-click inline rename.
 */
export const WorkspaceBreadcrumb: React.FC<WorkspaceBreadcrumbProps> = ({
  ancestors,
  currentLabel,
  currentIcon,
  currentTitle,
  onCurrentDoubleClick,
  currentSlot,
  testId = 'workspace-breadcrumb',
}) => {
  return (
    <nav
      aria-label="Breadcrumb"
      data-testid={testId}
      className="workspace-breadcrumb flex items-center gap-1 min-w-0 text-xs"
    >
      {ancestors.map((seg) => (
        <React.Fragment key={seg.id}>
          {seg.onClick ? (
            <button
              type="button"
              data-testid={`breadcrumb-seg-${seg.id}`}
              onClick={seg.onClick}
              title={seg.title || seg.label}
              className="workspace-breadcrumb-link inline-flex items-center gap-1 min-w-0"
            >
              {seg.icon && <span className="inline-flex items-center shrink-0">{seg.icon}</span>}
              <span className="truncate">{seg.label}</span>
            </button>
          ) : (
            <span
              data-testid={`breadcrumb-seg-${seg.id}`}
              title={seg.title || seg.label}
              className="workspace-breadcrumb-ancestor inline-flex items-center gap-1 min-w-0"
            >
              {seg.icon && <span className="inline-flex items-center shrink-0">{seg.icon}</span>}
              <span className="truncate">{seg.label}</span>
            </span>
          )}
          <ChevronRight
            className="h-3 w-3 text-subtle shrink-0 opacity-70"
            aria-hidden="true"
          />
        </React.Fragment>
      ))}

      {currentSlot ? (
        <div className="min-w-0 flex items-center">{currentSlot}</div>
      ) : (
        <span
          data-testid="breadcrumb-current"
          title={currentTitle || currentLabel}
          onDoubleClick={onCurrentDoubleClick}
          className={`workspace-breadcrumb-current inline-flex items-center gap-1.5 min-w-0 font-semibold text-body ${
            onCurrentDoubleClick ? 'cursor-text' : ''
          }`}
        >
          {currentIcon && <span className="inline-flex items-center shrink-0 opacity-85">{currentIcon}</span>}
          <span className="truncate">{currentLabel}</span>
        </span>
      )}
    </nav>
  );
};
