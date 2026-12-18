import type { WorkspaceProject } from '@imperal/ui-kit/work';

/**
 * A project's folder on THIS computer (owner 12-18: "a project belongs to a folder; everything made in it gets that
 * folder"). The project lives in the cloud and is seen from other devices, but a path means something only here, so
 * the folder is kept per device: another computer asks once to pick the project's folder there.
 */
const KEY = (projectId: string) => `webbee.projectFolder.${projectId}`;

export function getProjectFolder(projectId: string | null | undefined): WorkspaceProject | null {
  if (!projectId) return null;
  try {
    const raw = localStorage.getItem(KEY(projectId));
    if (!raw) return null;
    const v = JSON.parse(raw) as Partial<WorkspaceProject>;
    return v && typeof v.path === 'string' && v.path ? (v as WorkspaceProject) : null;
  } catch {
    return null;
  }
}

export function setProjectFolder(projectId: string, folder: WorkspaceProject | null): void {
  try {
    if (folder) localStorage.setItem(KEY(projectId), JSON.stringify(folder));
    else localStorage.removeItem(KEY(projectId));
  } catch {
    /* private mode: kept for this run only by the caller's state */
  }
}
