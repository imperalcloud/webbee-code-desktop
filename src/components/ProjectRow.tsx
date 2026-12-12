import React, { useState } from 'react';
import { Check, ChevronDown, ChevronRight, Folder, FolderOpen, Pencil, Plus, Share2, Trash2, Users, X } from 'lucide-react';

/**
 * One project row for every list of projects (Chats and Coworking, owner 12-12: "единый стиль"): folder, name,
 * shared mark, chat count, and on hover - new chat in this project, share this project, rename, delete (asks
 * first; the chats stay). Rename and the delete question live inside the row.
 */
export const ProjectRow: React.FC<{
  id: string;
  name: string;
  isRu: boolean;
  active?: boolean;
  expanded?: boolean;
  dropTarget?: boolean;
  count?: number;
  shared?: boolean;
  sharedCount?: number;
  sharedTitle?: string;
  pendingCloud?: boolean;
  onToggle?: () => void;
  onSelect: () => void;
  onNewChat?: () => void;
  onShare?: () => void;
  onRename?: (name: string) => void;
  onDelete?: () => void;
}> = ({
  id,
  name,
  isRu,
  active,
  expanded,
  dropTarget,
  count,
  shared,
  sharedCount,
  sharedTitle,
  pendingCloud,
  onToggle,
  onSelect,
  onNewChat,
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
      <div className="group flex items-center justify-between gap-1 px-1.5 py-1.5 text-xs">
        {onToggle && (
          <button
            type="button"
            data-testid={`chat-project-toggle-${id}`}
            onClick={onToggle}
            className="p-0.5 rounded text-muted hover:text-body hover:bg-card shrink-0"
            aria-label={expanded ? (isRu ? 'Свернуть проект' : 'Collapse project') : isRu ? 'Раскрыть проект' : 'Expand project'}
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
              className="flex-1 min-w-0 bg-panel border border-[var(--imp-color-primary)]/45 rounded px-1.5 py-0.5 text-xs text-body focus:outline-none"
            />
            <button type="submit" disabled={!draft.trim()} className="p-0.5 rounded text-primary hover:bg-card disabled:opacity-40" title={isRu ? 'Сохранить новое имя' : 'Save the new name'}>
              <Check className="h-3 w-3" />
            </button>
            <button type="button" onClick={() => setEditing(false)} className="p-0.5 rounded text-muted hover:text-body hover:bg-card" title={isRu ? 'Отмена' : 'Cancel'}>
              <X className="h-3 w-3" />
            </button>
          </form>
        ) : (
          <button type="button" data-testid={`project-row-${id}`} onClick={onSelect} className="flex-1 min-w-0 flex items-center gap-1.5 text-left">
            {expanded ? <FolderOpen className={`h-3.5 w-3.5 shrink-0 ${iconTone}`} /> : <Folder className={`h-3.5 w-3.5 shrink-0 ${iconTone}`} />}
            <span className="truncate font-medium text-body">{name}</span>
            {pendingCloud && (
              <span className="h-2 w-2 rounded-full bg-amber-400 shrink-0" title={isRu ? 'Проект пока только на этом устройстве' : 'This project is on this device only so far'} />
            )}
            {shared && (
              <span
                data-testid={`chat-project-shared-badge-${id}`}
                className="inline-flex items-center gap-0.5 px-1 rounded bg-[var(--imp-color-primary)]/12 border border-[var(--imp-color-primary)]/30 text-[9px] text-primary shrink-0"
                title={sharedTitle || (isRu ? 'Общий проект' : 'Shared project')}
              >
                <Users className="h-2.5 w-2.5 shrink-0" />
                {sharedCount ? <span>{sharedCount}</span> : null}
              </span>
            )}
            {count != null && (
              <span className="text-[10px] font-mono text-subtle px-1 rounded bg-panel border border-hair shrink-0" title={isRu ? 'Чатов в проекте' : 'Chats in the project'}>
                {count}
              </span>
            )}
          </button>
        )}
        {!editing && (
          <div className={`${confirmDelete ? 'flex' : 'hidden group-hover:flex group-focus-within:flex'} items-center gap-0.5 shrink-0`}>
            {onNewChat && (
              <button
                type="button"
                data-testid={`chat-project-new-chat-${id}`}
                onClick={(e) => {
                  e.stopPropagation();
                  onNewChat();
                }}
                className="p-0.5 rounded text-muted hover:text-primary hover:bg-card"
                title={isRu ? 'Новый чат в этом проекте' : 'New chat in this project'}
                aria-label={isRu ? 'Новый чат в этом проекте' : 'New chat in this project'}
              >
                <Plus className="h-3 w-3" />
              </button>
            )}
            {onShare && (
              <button
                type="button"
                data-testid={`chat-project-share-btn-${id}`}
                onClick={(e) => {
                  e.stopPropagation();
                  setConfirmDelete(false);
                  onShare();
                }}
                className={`p-0.5 rounded hover:bg-card ${shared ? 'text-primary' : 'text-muted hover:text-primary'}`}
                title={isRu ? 'Пригласить людей и агентов в этот проект' : 'Invite people and agents to this project'}
                aria-label={isRu ? 'Пригласить людей и агентов в этот проект' : 'Invite people and agents to this project'}
              >
                <Share2 className="h-3 w-3" />
              </button>
            )}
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
                className="p-0.5 rounded text-muted hover:text-primary hover:bg-card"
                title={isRu ? 'Переименовать проект' : 'Rename project'}
                aria-label={isRu ? 'Переименовать проект' : 'Rename project'}
              >
                <Pencil className="h-3 w-3" />
              </button>
            )}
            {onDelete && (
              <button
                type="button"
                data-testid={`chat-project-delete-btn-${id}`}
                onClick={(e) => {
                  e.stopPropagation();
                  setConfirmDelete((v) => !v);
                }}
                className="p-0.5 rounded text-muted hover:text-[var(--imp-color-danger)] hover:bg-card"
                title={isRu ? 'Удалить проект (чаты сохранятся)' : 'Delete project (the chats stay)'}
                aria-label={isRu ? 'Удалить проект' : 'Delete project'}
              >
                <Trash2 className="h-3 w-3" />
              </button>
            )}
          </div>
        )}
      </div>

      {confirmDelete && onDelete && (
        <div
          data-testid={`chat-project-delete-confirm-${id}`}
          className="mx-1.5 mb-1.5 pt-1.5 border-t border-[var(--imp-color-danger)]/30 flex items-center justify-between gap-1.5 text-[11px]"
        >
          <span className="text-[var(--imp-color-danger)] font-medium truncate">
            {isRu ? 'Удалить проект? Чаты останутся.' : 'Delete the project? The chats stay.'}
          </span>
          <div className="flex items-center gap-1 shrink-0">
            <button type="button" onClick={() => setConfirmDelete(false)} className="px-1.5 py-0.5 rounded border border-hair bg-app text-muted hover:text-body">
              {isRu ? 'Отмена' : 'Cancel'}
            </button>
            <button
              type="button"
              data-testid={`chat-project-delete-confirm-yes-${id}`}
              onClick={() => {
                onDelete();
                setConfirmDelete(false);
              }}
              className="px-1.5 py-0.5 rounded bg-[var(--imp-color-danger)] text-white font-semibold hover:opacity-90"
            >
              {isRu ? 'Удалить' : 'Delete'}
            </button>
          </div>
        </div>
      )}
    </>
  );
};
