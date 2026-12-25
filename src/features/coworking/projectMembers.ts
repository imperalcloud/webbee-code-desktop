import { useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { parseResourceAccess, type AccessRight, type ResourceAccess } from '../../lib/accessContract';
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
  id?: string | null;
  label: string;
  role: string;
  right?: AccessRight | string;
  status: 'active' | 'pending' | string;
  is_you: boolean;
  /** Live presence from Coworking & Sharing v2 (`online: bool`, `surfaces: string[]`). */
  online?: boolean;
  surfaces?: string[];
}

/** Canonical project roster snapshot returned by GET /v1/chat/projects/{id}/members. */
export interface ProjectMembersRoster {
  members: ProjectMember[];
  myRole: string;
  myRight?: AccessRight;
  ownerId: string;
  ownerLabel: string;
  access?: ResourceAccess;
  error: string | null;
}

/** Fetch canonical project roster from GET /v1/chat/projects/{id}/members (owner first, people + agents). */
export async function fetchProjectMembers(
  projectId: string
): Promise<ProjectMembersRoster> {
  const id = projectId.trim();
  if (!id || isPreviewRuntime()) {
    return { members: [], myRole: '', ownerId: '', ownerLabel: '', error: null };
  }
  try {
    const r = await api.gateway<{
      my_role?: string;
      my_right?: string;
      owner_id?: string;
      owner_label?: string;
      access?: unknown;
      members?: Array<Record<string, unknown>>;
    }>(
      `/v1/chat/projects/${encodeURIComponent(id)}/members`,
      { method: 'GET', silent: true }
    );
    const access = parseResourceAccess(r);
    const rawMembers = Array.isArray(r?.members) ? r.members : [];
    const members: ProjectMember[] = rawMembers.map((raw) => {
      const surfaces = Array.isArray(raw.surfaces)
        ? raw.surfaces
            .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
            .map((s) => s.trim())
        : undefined;
      return {
        share_id: typeof raw.share_id === 'string' ? raw.share_id : null,
        kind: raw.kind === 'agent' ? 'agent' : 'user',
        id:
          typeof raw.id === 'string'
            ? raw.id
            : typeof raw.user_id === 'string'
              ? raw.user_id
              : typeof raw.agent_id === 'string'
                ? raw.agent_id
                : null,
        label: String(raw.label || raw.display_name || raw.email || ''),
        role: String(raw.role || ''),
        right: typeof raw.right === 'string' ? raw.right : undefined,
        status: String(raw.status || 'active'),
        is_you: Boolean(raw.is_you),
        ...(typeof raw.online === 'boolean' ? { online: raw.online } : {}),
        ...(surfaces && surfaces.length > 0 ? { surfaces } : {}),
      };
    });
    return {
      members,
      myRole: String(r?.my_role || access?.role || ''),
      myRight: access?.right,
      ownerId: String(r?.owner_id || access?.owner_id || ''),
      ownerLabel: String(r?.owner_label || access?.owner_label || ''),
      access,
      error: null,
    };
  } catch (e) {
    return {
      members: [],
      myRole: '',
      ownerId: '',
      ownerLabel: '',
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
  const [state, setState] = useState<ProjectMembersRoster | null>(null);
  const [sseTick, setSseTick] = useState(0);
  useEffect(() => {
    if (isPreviewRuntime() || typeof window === 'undefined') return;
    const onUpdate = () => setSseTick((n) => n + 1);
    window.addEventListener('webbee:presence-updated', onUpdate);
    window.addEventListener('webbee:shares-changed', onUpdate);
    return () => {
      window.removeEventListener('webbee:presence-updated', onUpdate);
      window.removeEventListener('webbee:shares-changed', onUpdate);
    };
  }, []);
  useEffect(() => {
    if (isPreviewRuntime()) return;
    let on = true;
    void fetchProjectMembers(projectId).then((res) => {
      if (on) setState(res);
    });
    return () => {
      on = false;
    };
  }, [projectId, refresh, sseTick]);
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
  const [sseTick, setSseTick] = useState(0);
  const key = [...new Set(projectIds.map((id) => id.trim()).filter(Boolean))].sort().join('|');

  useEffect(() => {
    if (isPreviewRuntime() || typeof window === 'undefined') return;
    const onUpdate = () => setSseTick((n) => n + 1);
    window.addEventListener('webbee:presence-updated', onUpdate);
    window.addEventListener('webbee:shares-changed', onUpdate);
    return () => {
      window.removeEventListener('webbee:presence-updated', onUpdate);
      window.removeEventListener('webbee:shares-changed', onUpdate);
    };
  }, []);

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
  }, [key, refresh, sseTick]);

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
