import React, { useEffect, useRef, useState } from 'react';
import { FolderOpen, X } from 'lucide-react';
import type { WorkspaceProject } from '@imperal/ui-kit/work';
import { Button, IconButton, Input } from '@imperal/ui-kit/controls';
import { AttachedResourceRow } from './AttachedResourceRow';
import { tx } from '../lib/i18n';

/**
 * Returns true whenever the project name is non-empty.
 * Local folder binding is strictly optional - a project can always be created without a folder.
 */
export function canSubmitNewProject(name: string): boolean {
  return name.trim().length > 0;
}

/**
 * Keeps a user-entered project name intact when picking an optional folder,
 * or fills the folder's basename when the name field is still empty / untouched.
 */
export function resolveProjectNameAfterFolderPick(
  currentName: string,
  nameTouched: boolean,
  folderName: string
): string {
  if (!nameTouched || !currentName.trim()) {
    return folderName;
  }
  return currentName;
}

/**
 * "New project": asks for a project name, while linking a local folder on this computer
 * is completely optional (only needed when local coding agents should work inside a local directory).
 */
export const NewProjectDialog: React.FC<{
  open: boolean;
  /** Whether this device supports attaching an optional local folder. */
  needsFolder: boolean;
  onPickFolder: () => Promise<WorkspaceProject | null>;
  /** why the folder window could not open, in the system's words */
  folderError?: string | null;
  onClose: () => void;
  onCreate: (name: string, folder: WorkspaceProject | null) => void;
}> = ({ open, needsFolder, onPickFolder, folderError, onClose, onCreate }) => {
  const [name, setName] = useState('');
  const [folder, setFolder] = useState<WorkspaceProject | null>(null);
  const [nameTouched, setNameTouched] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);
  // the latest close, without making it a reason to start the window over
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  // a clean window only when it opens (owner 12-18: the name erased itself and the folder was lost - the parent
  // re-renders with live data every few seconds and gave a new onClose each time, which reset the window)
  useEffect(() => {
    if (!open) return;
    setName('');
    setFolder(null);
    setNameTouched(false);
    window.setTimeout(() => nameRef.current?.focus(), 0);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCloseRef.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  if (!open) return null;

  const pick = async () => {
    const f = await onPickFolder();
    if (!f) return;
    setFolder(f);
    setName((prev) => resolveProjectNameAfterFolderPick(prev, nameTouched, f.name));
  };

  const ready = canSubmitNewProject(name);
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

        {needsFolder && (
          <div
            data-testid="new-project-folder-section"
            className="surface p-3 flex flex-col gap-2"
          >
            <div className="text-xs font-medium text-body">
              {tx('newProjectDialog.folder_label')}
            </div>
            <div className="text-2xs text-muted leading-relaxed" data-testid="new-project-folder-hint">
              {tx('newProjectDialog.folder_hint')}
            </div>
            {folder ? (
              <AttachedResourceRow
                size="md"
                testId="new-project-folder"
                detachTestId="new-project-detach-folder-btn"
                icon={<FolderOpen className="h-4 w-4 shrink-0" />}
                label={folder.name}
                sublabel={folder.path.replace(/^\/(Users|home)\/[^/]+/, '~')}
                title={folder.path}
                onSelect={() => void pick()}
                onDetach={() => setFolder(null)}
                detachLabel={tx('rightSidebar.detach_folder')}
              />
            ) : (
              <Button
                type="button"
                data-testid="new-project-folder"
                variant="secondary"
                size="sm"
                fullWidth
                onClick={() => void pick()}
                leading={<FolderOpen className="h-4 w-4 shrink-0" />}
                className="justify-start"
              >
                <span className="truncate">{tx('newProjectDialog.pick_folder')}</span>
              </Button>
            )}
            {folderError && !folder && (
              <div className="text-xs text-danger leading-relaxed break-words" role="alert" data-testid="new-project-folder-error">
                {folderError}
              </div>
            )}
          </div>
        )}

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
