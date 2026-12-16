import { useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { isPreviewRuntime } from '../../lib/ui-helpers';
import { txOr } from '../../lib/i18n';

/** a member's role in words, from the language files ("project.role.*"); an unknown role as the cloud named it */
export function roleLabel(role: string): string {
  return txOr(`project.role.${role}`, role);
}

/** One member of a project, as the cloud says it (GET /v1/chat/projects/{id}/members) */
export interface ProjectMember {
  share_id: string | null;
  kind: 'user' | 'agent';
  label: string;
  role: string;
  status: 'active' | 'pending' | string;
  is_you: boolean;
}

/**
 * Who is in the project - the cloud's one door (owner 12-14: a recipient saw himself as the founder; the desktop
 * built the list from shares on its own). The owner first, each with a role and a status, the caller marked; pending
 * invitations only for the owner and managers. `refresh` changes when a share is added, so the list follows.
 */
export function useProjectMembers(projectId: string, refresh: unknown) {
  const [state, setState] = useState<{ members: ProjectMember[]; myRole: string; error: string | null } | null>(null);
  useEffect(() => {
    if (isPreviewRuntime()) return;
    let on = true;
    api
      .gateway<{ my_role?: string; members?: ProjectMember[] }>(`/v1/chat/projects/${encodeURIComponent(projectId)}/members`, {
        method: 'GET',
        silent: true,
      })
      .then((r) => on && setState({ members: Array.isArray(r?.members) ? r.members : [], myRole: String(r?.my_role || ''), error: null }))
      .catch((e) => on && setState({ members: [], myRole: '', error: e instanceof Error ? e.message : String(e) }));
    return () => {
      on = false;
    };
  }, [projectId, refresh]);
  return state;
}
