/**
 * The one way to create, rename and remove a project and to invite into it (owner 12-14: every button one
 * function, no double logic): the Chats sidebar and Coworking both call these. A project is one thing everywhere -
 * the cloud chat project (POST/PATCH/DELETE /v1/chat/projects), kept on this device too.
 */
import {
  createCloudChatProject,
  deleteCloudChatProject,
  persistProjectsToLocalDb,
  saveChatProjects,
  updateCloudChatProject,
  type ChatProject,
  type CloudProjectsSyncMode,
} from './chatProjectsStore';
import { unassignProjectInLocalDb } from '../../lib/scopedDeletion';
import { isPreviewRuntime } from '../../lib/ui-helpers';
import type { ShareTarget } from '../coworking/ShareModal';
import { tx } from '../../lib/i18n';

type SetProjects = (fn: (prev: ChatProject[]) => ChatProject[]) => void;

function keep(setProjects: SetProjects, fn: (prev: ChatProject[]) => ChatProject[]) {
  setProjects((prev) => {
    const next = fn(prev);
    if (!isPreviewRuntime()) {
      saveChatProjects(next);
      persistProjectsToLocalDb(next);
    }
    return next;
  });
}

export interface ProjectActionResult {
  mode: CloudProjectsSyncMode;
  error?: string | null;
}

export async function createProject(
  name: string,
  setProjects: SetProjects
): Promise<ProjectActionResult & { project: ChatProject | null }> {
  const trimmed = name.trim();
  if (!trimmed) return { mode: 'cloud', project: null };
  const nowIso = new Date().toISOString();
  const res = isPreviewRuntime()
    ? {
        mode: 'cloud' as const,
        project: {
          id: `proj_${Date.now().toString(16)}`,
          name: trimmed,
          createdAt: nowIso,
          created_at: nowIso,
          updated_at: nowIso,
          role: 'owner' as const,
          shared: false,
          member_count: 1,
        } as ChatProject,
        error: null,
      }
    : await createCloudChatProject({ name: trimmed });
  keep(setProjects, (prev) => [res.project, ...prev.filter((p) => p.id !== res.project.id)]);
  return { mode: res.mode, project: res.project, error: res.error ?? null };
}

export async function renameProject(projectId: string, name: string, setProjects: SetProjects): Promise<ProjectActionResult> {
  const trimmed = name.trim();
  if (!trimmed) return { mode: 'cloud' };
  keep(setProjects, (prev) => prev.map((p) => (p.id === projectId ? { ...p, name: trimmed, updated_at: new Date().toISOString() } : p)));
  if (isPreviewRuntime()) return { mode: 'cloud' };
  const res = await updateCloudChatProject(projectId, { name: trimmed });
  if (res.mode === 'cloud' && res.project) {
    const updated = res.project;
    keep(setProjects, (prev) => prev.map((p) => (p.id === projectId ? updated : p)));
  }
  return { mode: res.mode, error: res.error ?? null };
}

export async function removeProject(projectId: string, setProjects: SetProjects): Promise<ProjectActionResult> {
  keep(setProjects, (prev) => prev.filter((p) => p.id !== projectId));
  if (isPreviewRuntime()) return { mode: 'cloud' };
  void unassignProjectInLocalDb(projectId).catch(() => {});
  const res = await deleteCloudChatProject(projectId);
  return { mode: res.mode, error: res.error ?? null };
}

/** What the share window opens with when people or agents are invited into a project - one text everywhere */
export function projectShareTarget(
  project: Pick<ChatProject, 'id' | 'name' | 'owner_id' | 'access'>,
  grantee?: 'user' | 'agent'
): ShareTarget {
  const ownerId = (project.owner_id || project.access?.owner_id || '').trim() || null;
  return {
    resource_type: 'project',
    resource_id: project.id,
    resource_label: project.name,
    subtitle:
      grantee === 'agent'
        ? tx('projectActions.the_agent_will_see_the')
        : grantee === 'user'
          ? tx('projectActions.the_person_gets_the_project')
          : tx('projectActions.invite_people_and_agents_to'),
    ...(grantee ? { grantee } : {}),
    ...(ownerId ? { owner_id: ownerId } : {}),
    ...(project.access ? { access: project.access } : {}),
  };
}
