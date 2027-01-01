import type { WorkspaceProject } from '@imperal/ui-kit/work';
import { deleteKvSync, getKvSync, setKvSync } from './kvState';

/**
 * A project's folder on THIS computer (owner 12-18: "a project belongs to a folder; everything made in it gets that
 * folder"). The project lives in the cloud and is seen from other devices, but a path means something only here, so
 * the folder is kept per device: another computer asks once to pick the project's folder there.
 *
 * Persisted in per-user SQLite `kv_state` with automatic one-way migration from legacy `localStorage`.
 */
const KEY = (projectId: string) => `webbee.projectFolder.${projectId}`;

export function getProjectFolder(projectId: string | null | undefined): WorkspaceProject | null {
  if (!projectId) return null;
  const k = KEY(projectId);
  return getKvSync<WorkspaceProject>(k, [k], (raw) => {
    if (!raw || typeof raw !== 'object') return null;
    const v = raw as Partial<WorkspaceProject>;
    return typeof v.path === 'string' && v.path ? (v as WorkspaceProject) : null;
  });
}

export function setProjectFolder(projectId: string, folder: WorkspaceProject | null): void {
  const k = KEY(projectId);
  if (folder) {
    setKvSync(k, folder, [k]);
  } else {
    deleteKvSync(k, [k]);
  }
}
