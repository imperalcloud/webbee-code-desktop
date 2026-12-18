import React, { useEffect, useRef, useState } from 'react';
import { FolderOpen, X } from 'lucide-react';
import type { WorkspaceProject } from '@imperal/ui-kit/work';
import { Button, IconButton, Input } from '@imperal/ui-kit/controls';
import { tx } from '../lib/i18n';

/**
 * "New project" (owner 12-18): a project starts with its folder. Everything made in it - chats and agents - works in
 * that folder, so the window asks for a name and a folder and says why in one line. Without the agent tools on this
 * computer (web, phone) the folder is not asked.
 */
export const NewProjectDialog: React.FC<{
  open: boolean;
  needsFolder: boolean;
  onPickFolder: () => Promise<WorkspaceProject | null>;
  onClose: () => void;
  onCreate: (name: string, folder: WorkspaceProject | null) => void;
}> = ({ open, needsFolder, onPickFolder, onClose, onCreate }) => {
  const [name, setName] = useState('');
  const [folder, setFolder] = useState<WorkspaceProject | null>(null);
  const [nameTouched, setNameTouched] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setName('');
    setFolder(null);
    setNameTouched(false);
    window.setTimeout(() => nameRef.current?.focus(), 0);
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const pick = async () => {
    const f = await onPickFolder();
    if (!f) return;
    setFolder(f);
    // the folder's name is the project's name unless the person typed one
    if (!nameTouched || !name.trim()) setName(f.name);
  };

  const ready = Boolean(name.trim()) && (!needsFolder || Boolean(folder));
  const submit = (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!ready) return;
    onCreate(name.trim(), folder);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center scrim p-4" onMouseDown={onClose}>
      <form
        role="dialog"
        aria-modal="true"
        aria-labelledby="new-project-title"
        data-testid="new-project-dialog"
        onSubmit={submit}
        onMouseDown={(e) => e.stopPropagation()}
        className="w-full max-w-sm surface-overlay border p-4 flex flex-col gap-3"
      >
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <div id="new-project-title" className="text-base font-semibold text-body">
              {tx('newProjectDialog.title')}
            </div>
            <div className="mt-0.5 text-xs text-muted leading-relaxed">
              {needsFolder ? tx('newProjectDialog.hint_folder') : tx('newProjectDialog.hint')}
            </div>
          </div>
          <IconButton label={tx('newProjectDialog.close')} icon={<X className="h-4 w-4" />} onClick={onClose} size="xs" />
        </div>

        {needsFolder && (
          <Button
            type="button"
            data-testid="new-project-folder"
            variant={folder ? 'secondary' : 'primary'}
            fullWidth
            onClick={() => void pick()}
            title={folder?.path}
            leading={<FolderOpen className="h-4 w-4 shrink-0" />}
            className="justify-start"
          >
            <span className="truncate">{folder ? folder.path.replace(/^\/Users\/[^/]+/, '~') : tx('newProjectDialog.pick_folder')}</span>
          </Button>
        )}

        <Input
          ref={nameRef}
          data-testid="chat-project-name-input"
          value={name}
          onChange={(e) => {
            setName(e.target.value);
            setNameTouched(true);
          }}
          placeholder={tx('newProjectDialog.name')}
          aria-label={tx('newProjectDialog.name')}
        />

        <div className="flex items-center justify-end gap-2">
          <Button type="button" variant="ghost" size="sm" onClick={onClose}>
            {tx('newProjectDialog.cancel')}
          </Button>
          <Button type="submit" variant="primary" size="sm" data-testid="new-project-create" disabled={!ready}>
            {tx('newProjectDialog.create')}
          </Button>
        </div>
      </form>
    </div>
  );
};
