/**
 * The one way to create, rename and remove a project and to invite into it (owner 12-14: every button one
 * function, no double logic): the Chats sidebar and Coworking both call these. A project is one thing everywhere -
 * the cloud chat project (POST/PATCH/DELETE /v1/chat/projects), kept on this device too.
 */
import {
  createCloudChatProject,
  deleteCloudChatProject,
  makeChatProjectId,
  persistProjectsToLocalDb,
  saveChatProjects,
  updateCloudChatProject,
  type ChatProject,
  type CloudProjectsSyncMode,
} from './chatProjectsStore';
import {
  enqueueLocalMutation,
  getLocalMutationOwner,
} from '../../lib/localFirstSync';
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
  const preview = isPreviewRuntime();
  const localProject: ChatProject = {
    id: preview ? `proj_${Date.now().toString(16)}` : makeChatProjectId(),
    name: trimmed,
    createdAt: nowIso,
    created_at: nowIso,
    updated_at: nowIso,
    role: 'owner',
    my_role: 'owner',
    shared: false,
    member_count: 1,
    ...(preview ? {} : { pending_cloud: true }),
  };

  // Local-first: apply to UI + localStorage + SQLite immediately (0 ms)
  keep(setProjects, (prev) => [localProject, ...prev.filter((p) => p.id !== localProject.id)]);

  if (!preview) {
    if (getLocalMutationOwner()) {
      enqueueLocalMutation({
        kind: 'project_create',
        tempId: localProject.id,
        name: trimmed,
      });
    } else {
      // Fallback when called outside an authenticated owner session (e.g. isolated tests)
      void createCloudChatProject({ name: trimmed })
        .then((res) => {
          if (res.mode === 'cloud' && res.project) {
            keep(setProjects, (prev) => [
              res.project,
              ...prev.filter((p) => p.id !== localProject.id && p.id !== res.project.id),
            ]);
          }
        })
        .catch(() => {});
    }
  }

  return { mode: 'cloud', project: localProject, error: null };
}

export async function renameProject(
  projectId: string,
  name: string,
  setProjects: SetProjects
): Promise<ProjectActionResult> {
  const trimmed = name.trim();
  if (!trimmed) return { mode: 'cloud' };
  let prevName: string | undefined;
  // Local-first: apply immediately to UI + localStorage + SQLite (0 ms)
  keep(setProjects, (prev) =>
    prev.map((p) => {
      if (p.id === projectId) {
        prevName = p.name;
        return { ...p, name: trimmed, updated_at: new Date().toISOString() };
      }
      return p;
    })
  );
  if (isPreviewRuntime()) return { mode: 'cloud' };

  if (getLocalMutationOwner()) {
    enqueueLocalMutation({
      kind: 'project_rename',
      projectId,
      name: trimmed,
      prevName,
    });
  } else {
    void updateCloudChatProject(projectId, { name: trimmed })
      .then((res) => {
        if (res.mode === 'cloud' && res.project) {
          const updated = res.project;
          keep(setProjects, (prev) => prev.map((p) => (p.id === projectId ? updated : p)));
        }
      })
      .catch(() => {});
  }
  return { mode: 'cloud', error: null };
}

export async function removeProject(projectId: string, setProjects: SetProjects): Promise<ProjectActionResult> {
  // Local-first: remove immediately from UI + localStorage + SQLite (0 ms)
  keep(setProjects, (prev) => prev.filter((p) => p.id !== projectId));
  if (isPreviewRuntime()) return { mode: 'cloud' };
  void unassignProjectInLocalDb(projectId).catch(() => {});

  if (getLocalMutationOwner()) {
    enqueueLocalMutation({
      kind: 'project_delete',
      projectId,
    });
  } else {
    void deleteCloudChatProject(projectId).catch(() => {});
  }
  return { mode: 'cloud', error: null };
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
