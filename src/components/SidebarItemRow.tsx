import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  Folder,
  Pencil,
  Pin,
  Plus,
  Settings,
  Share2,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import { sidebarRowClass } from '@imperal/ui-kit/shell';
import { Button, Chip, IconButton, Input } from '@imperal/ui-kit/controls';
import { PortalPopover } from './PortalPopover';
import { tx } from '../lib/i18n';

export type SidebarItemStatus = 'work' | 'wait' | 'fail' | 'idle';

export interface SidebarItemProjectOption {
  id: string;
  name: string;
}

export interface SidebarItemRowProps {
  testId: string;
  nested?: boolean;
  active?: boolean;
  dragging?: boolean;
  title: string;
  tooltip?: string;
  /** Leading semantic icon (Cloud for cloud agents, FolderCode for local folder, channel icon for chats) */
  icon: React.ReactNode;
  /** Short time/date label — shown ONLY on hover */
  hoverTime?: string;
  /** Pin state: when true, clickable Pin icon sits on the LEFT to unpin (never duplicated on the right) */
  pinned?: boolean;
  onTogglePin?: () => void;
  /** Shared state: Users icon sits strictly on the LEFT (never duplicated on the right) */
  shared?: boolean;
  sharedTestId?: string;
  /** Live agent status: resting dot + animated modern hover pill (Working / Waiting for reply / Needs attention) */
  status?: SidebarItemStatus;
  /** Single click selects the item */
  onSelect: () => void;
  /** Pointer down hook for drag-and-drop into projects */
  onPointerDown?: (e: React.PointerEvent<HTMLDivElement>) => void;
  /** Double-click on title opens inline rename with Save, Cancel, and Escape (no pencil icon) */
  onRename?: (nextTitle: string) => void;
  /** Share action (primary quick button on hover or inside popover) */
  onShare?: () => void;
  /** Tooltip shown on a disabled Share button when sharing is temporarily unavailable (e.g., unsynced local agent). */
  shareDisabledReason?: string;
  shareTestId?: string;
  /** Project assignment options inside the Settings popover */
  projects?: SidebarItemProjectOption[];
  currentProjectId?: string | null;
  onAssignProject?: (projectId: string | null) => void;
  onCreateProject?: () => void;
  /** Delete / close action with inline confirmation inside the Settings popover */
  onDelete?: () => void;
  deleteLabel?: string;
  deleteConfirmText?: string;
  deleteConfirmActionLabel?: string;
  deleteTestId?: string;
}

/**
 * Calm, unified row for Chats & Agents in the left sidebar:
 * - Pin (clickable to unpin) and Shared badges live strictly on the LEFT — zero duplicates on the right.
 * - Double-click on the title enters inline rename with Save, Cancel, and Esc (no Pencil icon).
 * - Date/time is revealed ONLY on hover.
 * - Live agent status shows a subtle dot at rest and a crisp animated hover pill (Working / Waiting / Attention).
 * - Right hover bar has at most 1 primary quick button + 1 Settings gear opening a viewport-safe PortalPopover.
 */
export const SidebarItemRow: React.FC<SidebarItemRowProps> = ({
  testId,
  nested = false,
  active = false,
  dragging = false,
  title,
  tooltip,
  icon,
  hoverTime,
  pinned = false,
  onTogglePin,
  shared = false,
  sharedTestId,
  status = 'idle',
  onSelect,
  onPointerDown,
  onRename,
  onShare,
  shareDisabledReason,
  shareTestId,
  projects,
  currentProjectId = null,
  onAssignProject,
  onCreateProject,
  onDelete,
  deleteLabel,
  deleteConfirmText,
  deleteConfirmActionLabel,
  deleteTestId,
}) => {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(title);
  const [menuOpen, setMenuOpen] = useState(false);
  const [projectsPickerOpen, setProjectsPickerOpen] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const gearRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!editing) setDraft(title);
  }, [title, editing]);

  const startRename = () => {
    if (!onRename) return;
    setMenuOpen(false);
    setDraft(title);
    setEditing(true);
  };

  const commitRename = () => {
    const trimmed = draft.trim();
    setEditing(false);
    if (trimmed && trimmed !== title && onRename) {
      onRename(trimmed);
    } else {
      setDraft(title);
    }
  };

  const cancelRename = () => {
    setDraft(title);
    setEditing(false);
  };

  // Single primary quick action on the right: Pin (when not pinned, since pinned lives on the left) or Share.
  // Never duplicated inside the settings popover (each action has strictly one place).
  const hasShareAction = Boolean(onShare || shareDisabledReason);
  const showQuickPin = Boolean(onTogglePin && !pinned);
  const showQuickShare = Boolean(!showQuickPin && hasShareAction && !shared);

  const hasPopoverActions = Boolean(
    onRename ||
      (hasShareAction && !showQuickShare) ||
      (onAssignProject && projects) ||
      onDelete
  );

  const isBusy = status === 'work' || status === 'wait' || status === 'fail';

  return (
    <div
      data-testid={testId}
      data-nested={nested ? 'true' : 'false'}
      draggable={false}
      onDragStart={(e) => e.preventDefault()}
      onPointerDown={(e) => {
        if (editing || menuOpen) return;
        onPointerDown?.(e);
      }}
      className={`${sidebarRowClass(active || dragging)} select-none ${dragging ? 'opacity-55' : ''}`}
    >
      {editing ? (
        <div
          data-no-thread-drag="true"
          className="sidebar-inline-rename flex items-center gap-1 px-1.5 py-0.5"
        >
          <Input
            bare
            type="text"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                commitRename();
              }
              if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                cancelRename();
              }
            }}
            autoFocus
            size="sm"
            className="flex-1 min-w-0"
            data-testid={`${testId}-rename-input`}
          />
          <IconButton
            size="xs"
            label={tx('conversationsView.save')}
            icon={<Check className="h-3.5 w-3.5" />}
            onClick={commitRename}
            data-testid={`${testId}-rename-save`}
          />
          <IconButton
            size="xs"
            label={tx('conversationsView.cancel')}
            icon={<X className="h-3.5 w-3.5" />}
            onClick={cancelRename}
            data-testid={`${testId}-rename-cancel`}
          />
        </div>
      ) : (
        <div className="sidebar-item-row-inner flex items-center justify-between gap-1">
          {/* Left side: clickable Unpin (when pinned), Shared badge (only here), Entity icon, Title */}
          <div className="flex items-center gap-1.5 flex-1 min-w-0">
            {pinned && (
              onTogglePin ? (
                <button
                  type="button"
                  data-no-thread-drag="true"
                  data-testid={`${testId}-unpin-left`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onTogglePin();
                  }}
                  title={tx('sidebar.unpin_left_hint')}
                  aria-label={tx('conversationsView.unpin_thread')}
                  className="inline-flex items-center justify-center shrink-0 text-primary hover:opacity-75 transition-opacity"
                >
                  <Pin className="h-3 w-3 fill-current" />
                </button>
              ) : (
                <Pin className="h-3 w-3 text-primary shrink-0 fill-current" aria-label={tx('conversationsView.pinned')} />
              )
            )}

            {shared && (
              <span
                data-testid={sharedTestId}
                className="inline-flex items-center shrink-0 text-primary"
                title={tx('conversationsView.shared_2')}
              >
                <Users className="h-3 w-3" aria-label={tx('conversationsView.shared_2')} />
              </span>
            )}

            <button
              type="button"
              onClick={onSelect}
              onDoubleClick={(e) => {
                if (!onRename) return;
                e.stopPropagation();
                startRename();
              }}
              title={tooltip || undefined}
              className="flex-1 min-w-0 text-left flex items-center gap-1.5"
            >
              <span className="shrink-0 inline-flex items-center">{icon}</span>
              <span className="flex-1 min-w-0 truncate">{title}</span>
            </button>
          </div>

          {/* Resting live status dot (fixed row height; fades out when hover overlay appears) */}
          {isBusy && (
            <span
              className={`sidebar-rest-slot ${menuOpen ? 'opacity-0 pointer-events-none' : 'sidebar-rest-slot-hide-hover'}`}
            >
              <span
                className={`status-dot shrink-0 ${
                  status === 'wait'
                    ? 'status-dot-wait'
                    : status === 'fail'
                      ? 'status-dot-fail'
                      : 'status-dot-work'
                }`}
              />
            </span>
          )}

          {/* Zero-layout-shift hover actions overlay: status pill + hover-only time + max 2 actions */}
          <div className={`sidebar-hover-actions ${menuOpen ? 'sidebar-hover-actions-open' : ''}`}>
            {isBusy && (
              <>
                {status === 'work' && (
                  <span className="inline-flex agent-hover-pill agent-hover-pill-work">
                    <span className="agent-work-dots" aria-hidden="true">
                      <span />
                      <span />
                      <span />
                    </span>
                    <span>{tx('sidebar.status_working')}</span>
                  </span>
                )}
                {status === 'wait' && (
                  <span className="inline-flex agent-hover-pill agent-hover-pill-wait">
                    <span className="agent-wait-beacon" aria-hidden="true" />
                    <span>{tx('sidebar.status_waiting')}</span>
                  </span>
                )}
                {status === 'fail' && (
                  <span className="inline-flex agent-hover-pill agent-hover-pill-fail">
                    <span>{tx('sidebar.status_attention')}</span>
                  </span>
                )}
              </>
            )}

            {hoverTime && !isBusy && (
              <span className="shrink-0 text-2xs text-subtle tabular-nums px-0.5">
                {hoverTime}
              </span>
            )}

            {hasPopoverActions && (
              <div
                data-no-thread-drag="true"
                className="flex items-center gap-0.5 shrink-0"
              >
                {showQuickPin && (
                  <button
                    type="button"
                    data-testid={`${testId}-quick-pin`}
                    className="sidebar-icon-btn"
                    title={tx('conversationsView.pin_thread')}
                    aria-label={tx('conversationsView.pin_thread')}
                    onClick={(e) => {
                      e.stopPropagation();
                      onTogglePin?.();
                    }}
                  >
                    <Pin className="h-3 w-3" />
                  </button>
                )}

                {showQuickShare && (
                  <button
                    type="button"
                    data-testid={shareTestId}
                    disabled={!onShare}
                    className={`sidebar-icon-btn ${!onShare ? 'opacity-45 cursor-not-allowed' : ''}`}
                    title={onShare ? tx('conversationsView.share') : shareDisabledReason || tx('conversationsView.share')}
                    aria-label={onShare ? tx('conversationsView.share') : shareDisabledReason || tx('conversationsView.share')}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (onShare) onShare();
                    }}
                  >
                    <Share2 className="h-3 w-3" />
                  </button>
                )}

                <button
                  ref={gearRef}
                  type="button"
                  data-testid={`${testId}-menu-btn`}
                  className={`sidebar-icon-btn ${menuOpen ? 'sidebar-icon-btn-active' : ''}`}
                  title={tx('sidebar.item_settings')}
                  aria-label={tx('sidebar.item_settings')}
                  aria-expanded={menuOpen}
                  onClick={(e) => {
                    e.stopPropagation();
                    setConfirmingDelete(false);
                    setProjectsPickerOpen(false);
                    setMenuOpen((v) => !v);
                  }}
                >
                  <Settings className="h-3 w-3" />
                </button>
              </div>
            )}

            <PortalPopover
              open={menuOpen}
              onOpenChange={(next) => {
                setMenuOpen(next);
                if (!next) {
                  setConfirmingDelete(false);
                  setProjectsPickerOpen(false);
                }
              }}
              anchorRef={gearRef}
              align="end"
              side="bottom"
              widthClass="imp-portal-popover-sm"
              label={tx('sidebar.item_settings')}
              testId={`${testId}-popover`}
            >
              <div className="flex flex-col gap-0.5">
                {onTogglePin && !showQuickPin && (
                  <button
                    type="button"
                    className="popover-menu-item"
                    onClick={() => {
                      setMenuOpen(false);
                      onTogglePin();
                    }}
                  >
                    <Pin className={`h-3.5 w-3.5 shrink-0 ${pinned ? 'fill-current' : ''}`} />
                    <span className="truncate">
                      {pinned ? tx('conversationsView.unpin_thread') : tx('conversationsView.pin_thread')}
                    </span>
                  </button>
                )}

                {onAssignProject && projects && (
                  <>
                    <button
                      type="button"
                      className="popover-menu-item"
                      onClick={() => setProjectsPickerOpen((v) => !v)}
                    >
                      <Folder className="h-3.5 w-3.5 shrink-0" />
                      <span className="truncate">{tx('conversationsView.move_to_project')}</span>
                    </button>
                    {projectsPickerOpen && (
                      <div className="sidebar-project-picker-box px-2 py-1.5 flex flex-wrap items-center gap-1 my-0.5">
                        <Chip
                          selected={!currentProjectId}
                          className="text-2xs"
                          onClick={() => {
                            setMenuOpen(false);
                            onAssignProject(null);
                          }}
                        >
                          {tx('conversationsView.no_project')}
                        </Chip>
                        {projects.map((proj) => (
                          <Chip
                            key={proj.id}
                            selected={currentProjectId === proj.id}
                            className="text-2xs max-w-28"
                            onClick={() => {
                              setMenuOpen(false);
                              onAssignProject(proj.id);
                            }}
                          >
                            <span className="truncate">{proj.name}</span>
                          </Chip>
                        ))}
                        {onCreateProject && (
                          <Button
                            variant="link"
                            size="xs"
                            leading={<Plus className="h-2.5 w-2.5" />}
                            onClick={() => {
                              setMenuOpen(false);
                              onCreateProject();
                            }}
                          >
                            {tx('conversationsView.new')}
                          </Button>
                        )}
                      </div>
                    )}
                  </>
                )}

                {hasShareAction && !showQuickShare && (
                  <button
                    type="button"
                    data-testid={shareTestId}
                    disabled={!onShare}
                    title={!onShare ? shareDisabledReason : undefined}
                    className={`popover-menu-item ${!onShare ? 'opacity-50 cursor-not-allowed' : ''}`}
                    onClick={() => {
                      if (!onShare) return;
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
                    data-testid={deleteTestId}
                    className="popover-menu-item popover-menu-item-danger"
                    onClick={() => setConfirmingDelete(true)}
                  >
                    <Trash2 className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">{deleteLabel || tx('conversationsView.delete')}</span>
                  </button>
                )}

                {onDelete && confirmingDelete && (
                  <div className="sidebar-popover-danger-box p-2 mt-1 flex flex-col gap-1.5">
                    <span className="text-2xs text-danger font-medium">
                      {deleteConfirmText || tx('conversationsView.delete_chat')}
                    </span>
                    <div className="flex items-center justify-end gap-1">
                      <Button size="xs" onClick={() => setConfirmingDelete(false)}>
                        {tx('conversationsView.cancel')}
                      </Button>
                      <Button
                        size="xs"
                        variant="danger"
                        data-testid={deleteTestId ? `${deleteTestId}-yes` : undefined}
                        onClick={() => {
                          setMenuOpen(false);
                          setConfirmingDelete(false);
                          onDelete();
                        }}
                      >
                        {deleteConfirmActionLabel || tx('conversationsView.delete')}
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            </PortalPopover>
          </div>
        </div>
      )}
    </div>
  );
};
