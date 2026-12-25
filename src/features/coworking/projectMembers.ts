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

/** Canonical project roster snapshot returned by GET /v1/chat/projects/{id}/members. */
export interface ProjectMembersRoster {
  members: ProjectMember[];
  myRole: string;
  ownerId: string;
  error: string | null;
}

/** Fetch canonical project roster from GET /v1/chat/projects/{id}/members (owner first, people + agents). */
export async function fetchProjectMembers(
  projectId: string
): Promise<ProjectMembersRoster> {
  const id = projectId.trim();
  if (!id || isPreviewRuntime()) {
    return { members: [], myRole: '', ownerId: '', error: null };
  }
  try {
    const r = await api.gateway<{ my_role?: string; owner_id?: string; members?: ProjectMember[] }>(
      `/v1/chat/projects/${encodeURIComponent(id)}/members`,
      { method: 'GET', silent: true }
    );
    return {
      members: Array.isArray(r?.members) ? r.members : [],
      myRole: String(r?.my_role || ''),
      ownerId: String(r?.owner_id || ''),
      error: null,
    };
  } catch (e) {
    return {
      members: [],
      myRole: '',
      ownerId: '',
      error: e instanceof Error ? e.message : String(e),
    };
  }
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
    void fetchProjectMembers(projectId).then((res) => {
      if (on) setState({ members: res.members, myRole: res.myRole, error: res.error });
    });
    return () => {
      on = false;
    };
  }, [projectId, refresh]);
  return state;
}

/**
 * Batch-fetches canonical rosters (GET /v1/chat/projects/{id}/members) for a set of project IDs
 * so the sidebar badge count and access popover stay 100% identical to ProjectHome for every
 * participant (owner, invited people, and agents).
 */
export function useProjectsMembersMap(
  projectIds: readonly string[],
  refresh: unknown
): Record<string, ProjectMembersRoster> {
  const [map, setMap] = useState<Record<string, ProjectMembersRoster>>({});
  const key = [...new Set(projectIds.map((id) => id.trim()).filter(Boolean))].sort().join('|');

  useEffect(() => {
    if (isPreviewRuntime() || !key) {
      setMap((prev) => (Object.keys(prev).length === 0 ? prev : {}));
      return;
    }
    const ids = key.split('|');
    let alive = true;
    void Promise.all(
      ids.map(async (id) => [id, await fetchProjectMembers(id)] as const)
    ).then((entries) => {
      if (!alive) return;
      const next: Record<string, ProjectMembersRoster> = {};
      for (const [id, roster] of entries) {
        if (!roster.error) {
          next[id] = roster;
        }
      }
      setMap(next);
    });
    return () => {
      alive = false;
    };
  }, [key, refresh]);

  return map;
}

/**
 * Canonical participant count for a shared project badge (people + agents from gateway roster).
 * Returns 0 for private solo projects (1 owner, no other people or agents).
 */
export function countSharedProjectParticipants(roster: ProjectMembersRoster | undefined): number {
  if (!roster || roster.members.length === 0) return 0;
  const hasNonOwner = roster.members.some((m) => m.kind === 'agent' || m.role !== 'owner');
  if (!hasNonOwner && roster.members.length <= 1) return 0;
  return roster.members.length;
}
