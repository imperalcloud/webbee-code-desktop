import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  Cloud,
  CloudOff,
  Folder,
  FolderOpen,
  LayoutDashboard,
  Pencil,
  Plus,
  Settings,
  Share2,
  Trash2,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { Button, IconButton, Input } from '@imperal/ui-kit/controls';
import { PortalPopover } from './PortalPopover';
import { tx } from '../lib/i18n';

export interface SidebarProjectRowProps {
  id: string;
  name: string;
  active?: boolean;
  expanded?: boolean;
  dropTarget?: boolean;
  shared?: boolean;
  sharedCount?: number;
  sharedTitle?: string;
  pendingCloud?: boolean;
  cloudSynced?: boolean;
  onToggle: () => void;
  onOpenDashboard: () => void;
  onNewChat?: () => void;
  onNewAgent?: () => void;
  onAddExisting?: () => void;
  onShare?: () => void;
  onRename?: (name: string) => void;
  onDelete?: () => void;
}

/**
 * Project folder row in the left sidebar:
 * - Single click anywhere on the folder/name/empty area ONLY toggles expand/collapse.
 * - Double click on the project name opens inline rename with explicit Save, Cancel, and Esc.
 * - Shared icon sits exclusively on the left (no duplicate on the right).
 * - Hover reveals real cloud sync status (green Cloud when synced), a Dashboard icon to open
 *   the project space, and a single Settings gear opening a viewport-safe PortalPopover.
 */
export const SidebarProjectRow: React.FC<SidebarProjectRowProps> = ({
  id,
  name,
  active = false,
  expanded = false,
  dropTarget = false,
  shared = false,
  sharedCount = 0,
  sharedTitle,
  pendingCloud = false,
  cloudSynced = false,
  onToggle,
  onOpenDashboard,
  onNewChat,
  onNewAgent,
  onAddExisting,
  onShare,
  onRename,
  onDelete,
}) => {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(name);
  const [menuOpen, setMenuOpen] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const gearRef = useRef<HTMLButtonElement | null>(null);
  const clickTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (!editing) setDraft(name);
  }, [name, editing]);

  useEffect(() => {
    return () => {
      if (clickTimerRef.current !== null) window.clearTimeout(clickTimerRef.current);
    };
  }, []);

  const startRename = () => {
    setMenuOpen(false);
    setConfirmingDelete(false);
    setDraft(name);
    setEditing(true);
  };

  const commitRename = () => {
    const trimmed = draft.trim();
    setEditing(false);
    if (trimmed && trimmed !== name) {
      onRename?.(trimmed);
    }
  };

  const cancelRename = () => {
    setDraft(name);
    setEditing(false);
  };

  // Single click always toggles expand/collapse; double click on the title opens rename
  const handleTitleClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (e.detail === 2) {
      if (clickTimerRef.current !== null) {
        window.clearTimeout(clickTimerRef.current);
        clickTimerRef.current = null;
      }
      if (onRename) startRename();
      return;
    }
    if (clickTimerRef.current !== null) window.clearTimeout(clickTimerRef.current);
    clickTimerRef.current = window.setTimeout(() => {
      clickTimerRef.current = null;
      onToggle();
    }, 170);
  };

  if (editing) {
    return (
      <div
        data-testid={`project-rename-form-${id}`}
        className="sidebar-inline-rename flex items-center gap-1 px-1.5 py-1"
        onClick={(e) => e.stopPropagation()}
      >
        <Input
          type="text"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              commitRename();
            } else if (e.key === 'Escape') {
              e.preventDefault();
              cancelRename();
            }
          }}
          autoFocus
          size="sm"
          aria-label={tx('sidebar.rename_project')}
          className="flex-1 min-w-0"
        />
        <IconButton
          data-testid={`project-rename-save-${id}`}
          label={tx('conversationsView.save')}
          icon={<Check className="h-3.5 w-3.5" />}
          size="xs"
          className="text-success shrink-0"
          onClick={commitRename}
        />
        <IconButton
          data-testid={`project-rename-cancel-${id}`}
          label={tx('conversationsView.cancel')}
          icon={<X className="h-3.5 w-3.5" />}
          size="xs"
          className="text-muted shrink-0"
          onClick={cancelRename}
        />
      </div>
    );
  }

  return (
    <div
      data-testid={`project-row-${id}`}
      onClick={() => onToggle()}
      role="button"
      tabIndex={0}
      aria-expanded={expanded}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onToggle();
        }
      }}
      className={`group sidebar-project-trigger flex items-center justify-between gap-1 px-2 text-xs select-none cursor-pointer ${
        active ? 'sidebar-project-trigger-active text-body font-medium' : 'text-body'
      } ${dropTarget ? 'drop-target' : ''}`}
    >
      <div className="flex items-center gap-1.5 flex-1 min-w-0">
        {expanded ? (
          <FolderOpen className="h-3.5 w-3.5 text-primary shrink-0" />
        ) : (
          <Folder className="h-3.5 w-3.5 text-muted shrink-0" />
        )}
        {shared && (
          <button
            type="button"
            data-testid={`project-shared-left-${id}`}
            title={sharedTitle || tx('conversationsView.shared_project')}
            aria-label={sharedTitle || tx('conversationsView.shared_project')}
            onClick={(e) => {
              e.stopPropagation();
              onShare?.();
            }}
            className="sidebar-shared-left inline-flex items-center gap-0.5 px-1 text-primary shrink-0"
          >
            <Users className="h-3 w-3 shrink-0" />
            {sharedCount > 1 && <span className="text-2xs tabular-nums">{sharedCount}</span>}
          </button>
        )}
        <span
          data-testid={`project-row-name-${id}`}
          onClick={handleTitleClick}
          title={tx('sidebar.project_name_hint', { name })}
          className="flex-1 min-w-0 truncate"
        >
          {name}
        </span>
      </div>

      {/* Resting right indicator (fixed row height; fades out when hover overlay appears) */}
      {(pendingCloud || active) && (
        <div
          data-no-thread-drag="true"
          className={`sidebar-rest-slot ${menuOpen ? 'opacity-0 pointer-events-none' : 'sidebar-rest-slot-hide-hover'}`}
          onClick={(e) => e.stopPropagation()}
        >
          {pendingCloud && (
            <span
              data-testid={`project-cloud-pending-rest-${id}`}
              title={tx('sidebar.project_local_only')}
              className="project-cloud-badge inline-flex text-warning shrink-0"
            >
              <CloudOff className="h-3.5 w-3.5" />
            </span>
          )}
          {active && (
            <span
              aria-hidden="true"
              className="sidebar-icon-btn sidebar-icon-btn-active"
            >
              <LayoutDashboard className="h-3.5 w-3.5" />
            </span>
          )}
        </div>
      )}

      {/* Zero-layout-shift hover actions overlay */}
      <div
        data-no-thread-drag="true"
        className={`sidebar-hover-actions ${menuOpen ? 'sidebar-hover-actions-open' : ''}`}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Real cloud sync status on hover: green cloud when synced in cloud, amber cloud-off when local-only */}
        {!pendingCloud && cloudSynced ? (
          <span
            data-testid={`project-cloud-synced-${id}`}
            title={tx('sidebar.project_in_cloud')}
            className="project-cloud-badge inline-flex text-success shrink-0"
          >
            <Cloud className="h-3.5 w-3.5" />
          </span>
        ) : pendingCloud ? (
          <span
            data-testid={`project-cloud-pending-${id}`}
            title={tx('sidebar.project_local_only')}
            className="project-cloud-badge inline-flex text-warning shrink-0"
          >
            <CloudOff className="h-3.5 w-3.5" />
          </span>
        ) : null}

        {/* Primary action #1: open Project Dashboard (only highlighted when THIS project's Dashboard is actually active) */}
        <button
          type="button"
          data-testid={`project-dashboard-btn-${id}`}
          aria-label={tx('sidebar.open_project_dashboard')}
          title={tx('sidebar.open_project_dashboard')}
          aria-pressed={active}
          onClick={(e) => {
            e.stopPropagation();
            onOpenDashboard();
          }}
          className={`sidebar-icon-btn ${active ? 'sidebar-icon-btn-active' : ''}`}
        >
          <LayoutDashboard className="h-3.5 w-3.5" />
        </button>

        {/* Secondary action #2: single gear opening the viewport-safe PortalPopover */}
        <button
          ref={gearRef}
          type="button"
          data-testid={`project-gear-btn-${id}`}
          aria-label={tx('sidebar.project_actions')}
          title={tx('sidebar.project_actions')}
          aria-expanded={menuOpen}
          onClick={(e) => {
            e.stopPropagation();
            setConfirmingDelete(false);
            setMenuOpen((v) => !v);
          }}
          className={`sidebar-icon-btn ${menuOpen ? 'sidebar-icon-btn-active' : ''}`}
        >
          <Settings className="h-3.5 w-3.5" />
        </button>

        <PortalPopover
          open={menuOpen}
          onOpenChange={(next) => {
            setMenuOpen(next);
            if (!next) setConfirmingDelete(false);
          }}
          anchorRef={gearRef}
          side="bottom"
          align="end"
          widthClass="imp-portal-popover-sm"
          label={tx('sidebar.project_actions')}
          testId={`project-menu-popover-${id}`}
        >
          <div className="flex flex-col gap-0.5">
            {onNewChat && (
              <button
                type="button"
                className="popover-menu-item"
                onClick={() => {
                  setMenuOpen(false);
                  onNewChat();
                }}
              >
                <Plus className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">{tx('projectHome.new_chat')}</span>
              </button>
            )}
            {onNewAgent && (
              <button
                type="button"
                className="popover-menu-item"
                onClick={() => {
                  setMenuOpen(false);
                  onNewAgent();
                }}
              >
                <FolderOpen className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">{tx('sidebar.new_agent_in_project')}</span>
              </button>
            )}
            {onAddExisting && (
              <button
                type="button"
                className="popover-menu-item"
                onClick={() => {
                  setMenuOpen(false);
                  onAddExisting();
                }}
              >
                <UserPlus className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">{tx('projectHome.add_an_agent')}</span>
              </button>
            )}
            <div className="composer-section-divider my-1" />
            {onShare && (
              <button
                type="button"
                className="popover-menu-item"
                onClick={() => {
                  setMenuOpen(false);
                  onShare();
                }}
              >
                <Share2 className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">{tx('conversationsView.share')}</span>
              </button>
            )}
            {onRename && (
              <button
                type="button"
                className="popover-menu-item"
                onClick={startRename}
              >
                <Pencil className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">{tx('sidebar.rename_inline')}</span>
              </button>
            )}
            {onDelete && !confirmingDelete && (
              <button
                type="button"
                className="popover-menu-item popover-menu-item-danger"
                onClick={() => setConfirmingDelete(true)}
              >
                <Trash2 className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">{tx('conversationsView.delete')}</span>
              </button>
            )}
            {onDelete && confirmingDelete && (
              <div className="sidebar-popover-danger-box p-2 mt-1 flex flex-col gap-1.5">
                <span className="text-2xs text-danger font-medium">
                  {tx('sidebar.delete_project_confirm')}
                </span>
                <div className="flex items-center justify-end gap-1">
                  <Button size="xs" onClick={() => setConfirmingDelete(false)}>
                    {tx('conversationsView.cancel')}
                  </Button>
                  <Button
                    size="xs"
                    variant="danger"
                    onClick={() => {
                      setMenuOpen(false);
                      setConfirmingDelete(false);
                      onDelete();
                    }}
                  >
                    {tx('conversationsView.delete')}
                  </Button>
                </div>
              </div>
            )}
          </div>
        </PortalPopover>
      </div>
    </div>
  );
};
