import React, { useState } from 'react';
import { Bot, Check, ChevronDown, ChevronRight, Folder, FolderOpen, MessageSquare, Pencil, Plus, Settings, Share2, Trash2, Users, X } from 'lucide-react';
import { Menu } from '@imperal/ui-kit/controls';
import { tx } from '../lib/i18n';

/**
 * One project row for every list of projects (owner 12-12: "единый стиль"; 12-16: calm): folder, name, a pencil to
 * rename it, who it is shared with - and on the right only + (a new chat or agent in it) and the gear (invite, rename,
 * delete, which asks first; the chats stay). Rename and the delete question live inside the row.
 */
export const ProjectRow: React.FC<{
  id: string;
  name: string;
  active?: boolean;
  expanded?: boolean;
  dropTarget?: boolean;
  shared?: boolean;
  sharedCount?: number;
  sharedTitle?: string;
  pendingCloud?: boolean;
  onToggle?: () => void;
  onSelect: () => void;
  onNewChat?: () => void;
  onNewAgent?: () => void;
  onShare?: () => void;
  onRename?: (name: string) => void;
  onDelete?: () => void;
}> = ({
  id,
  name,
  active,
  expanded,
  dropTarget,
  shared,
  sharedCount,
  sharedTitle,
  pendingCloud,
  onToggle,
  onSelect,
  onNewChat,
  onNewAgent,
  onShare,
  onRename,
  onDelete,
}) => {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(name);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const iconTone = active || dropTarget ? 'text-primary' : expanded ? 'text-primary/80' : 'text-muted';

  return (
    <>
      <div className="group flex items-center justify-between gap-1 px-1.5 py-1 min-h-8 text-xs">
        {onToggle && (
          <button
            type="button"
            data-testid={`chat-project-toggle-${id}`}
            onClick={onToggle}
            data-size="xs" className="icon-btn button-ghost"
            aria-label={expanded ? (tx('projectRow.collapse_project')) : tx('projectRow.expand_project')}
            aria-expanded={expanded}
          >
            {expanded ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
          </button>
        )}
        {editing ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const next = draft.trim();
              if (next && next !== name) onRename?.(next);
              setEditing(false);
            }}
            className="flex-1 min-w-0 flex items-center gap-1"
            onClick={(e) => e.stopPropagation()}
          >
            <input
              type="text"
              data-testid={`chat-project-rename-input-${id}`}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') setEditing(false);
              }}
              autoFocus
              data-size="sm" className="control-base flex-1 min-w-0"
            />
            <button type="submit" disabled={!draft.trim()} data-size="xs" className="icon-btn button-ghost text-primary" title={tx('projectRow.save_the_new_name')}>
              <Check className="h-3 w-3" />
            </button>
            <button type="button" onClick={() => setEditing(false)} data-size="xs" className="icon-btn button-ghost" title={tx('projectRow.cancel')}>
              <X className="h-3 w-3" />
            </button>
          </form>
        ) : (
          <div className="flex-1 min-w-0 flex items-center gap-1">
            <button type="button" data-testid={`project-row-${id}`} onClick={onSelect} className="min-w-0 flex items-center gap-1.5 text-left">
              {expanded ? <FolderOpen className={`h-3.5 w-3.5 shrink-0 ${iconTone}`} /> : <Folder className={`h-3.5 w-3.5 shrink-0 ${iconTone}`} />}
              <span className="truncate font-medium text-body">{name}</span>
              {pendingCloud && <span className="status-dot status-dot-wait shrink-0" title={tx('projectRow.this_project_is_on_this')} />}
            </button>
            {onRename && (
              <button
                type="button"
                data-testid={`chat-project-rename-btn-${id}`}
                onClick={(e) => {
                  e.stopPropagation();
                  setConfirmDelete(false);
                  setDraft(name);
                  setEditing(true);
                }}
                data-size="xs"
                className="icon-btn button-ghost text-subtle"
                title={tx('projectRow.rename_project')}
                aria-label={tx('projectRow.rename_project')}
              >
                <Pencil className="h-3 w-3" />
              </button>
            )}
            {/* who it is shared with: a plain mark, no frame or fill (owner 12-16) */}
            {shared && (
              <span
                data-testid={`chat-project-shared-badge-${id}`}
                className="inline-flex items-center gap-0.5 text-2xs text-primary shrink-0"
                title={sharedTitle || tx('projectRow.shared_project')}
              >
                <Users className="h-3 w-3 shrink-0" />
                {sharedCount ? <span className="tabular-nums">{sharedCount}</span> : null}
              </span>
            )}
          </div>
        )}
        {/* on the right only two doors, always in place (owner 12-16): + makes something new in the project,
            the gear holds everything else; both open a small menu like the tray's */}
        {!editing && (onNewChat || onNewAgent) && (
          <Menu
            align="end"
            label={tx('projectRow.new_in_this_project')}
            trigger={(p) => (
              <button
                {...p}
                type="button"
                data-testid={`chat-project-new-menu-${id}`}
                data-size="xs"
                className="icon-btn button-ghost hover:text-primary"
                title={tx('projectRow.new_in_this_project')}
                aria-label={tx('projectRow.new_in_this_project')}
              >
                <Plus className="h-3.5 w-3.5" />
              </button>
            )}
            items={[
              ...(onNewChat ? [{ label: tx('projectRow.new_chat'), icon: <MessageSquare className="h-3.5 w-3.5" />, onSelect: onNewChat }] : []),
              ...(onNewAgent ? [{ label: tx('projectRow.new_agent'), icon: <Bot className="h-3.5 w-3.5" />, onSelect: onNewAgent }] : []),
            ]}
          />
        )}
        {!editing && (onShare || onRename || onDelete) && (
          <Menu
            align="end"
            label={tx('projectRow.project_settings')}
            trigger={(p) => (
              <button
                {...p}
                type="button"
                data-testid={`chat-project-settings-${id}`}
                data-size="xs"
                className="icon-btn button-ghost"
                title={tx('projectRow.project_settings')}
                aria-label={tx('projectRow.project_settings')}
              >
                <Settings className="h-3.5 w-3.5" />
              </button>
            )}
            items={[
              ...(onShare
                ? [{ label: tx('projectRow.invite_people_and_agents_to'), icon: <Share2 className="h-3.5 w-3.5" />, onSelect: () => { setConfirmDelete(false); onShare(); } }]
                : []),
              ...(onRename
                ? [{ label: tx('projectRow.rename_project'), icon: <Pencil className="h-3.5 w-3.5" />, onSelect: () => { setConfirmDelete(false); setDraft(name); setEditing(true); } }]
                : []),
              ...(onDelete ? ['separator' as const, { label: tx('projectRow.delete_project'), icon: <Trash2 className="h-3.5 w-3.5" />, danger: true, onSelect: () => setConfirmDelete(true) }] : []),
            ]}
          />
        )}
      </div>

      {confirmDelete && onDelete && (
        <div
          data-testid={`chat-project-delete-confirm-${id}`}
          className="mx-1.5 mb-1.5 pt-1.5 border-t border-danger/30 flex items-center justify-between gap-1.5 text-xs"
        >
          <span className="text-danger font-medium truncate">
            {tx('projectRow.delete_the_project_the_chats')}
          </span>
          <div className="flex items-center gap-1 shrink-0">
            <button type="button" onClick={() => setConfirmDelete(false)} data-size="xs" className="button-base button-secondary">
              {tx('projectRow.cancel')}
            </button>
            <button
              type="button"
              data-testid={`chat-project-delete-confirm-yes-${id}`}
              onClick={() => {
                onDelete();
                setConfirmDelete(false);
              }}
              data-size="xs" className="button-base button-danger"
            >
              {tx('projectRow.delete')}
            </button>
          </div>
        </div>
      )}
    </>
  );
};
