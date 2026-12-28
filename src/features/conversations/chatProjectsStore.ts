/**
 * Cloud Chat Projects, Pinned Threads, and Conversation-to-Project grouping persistence.
 *
 * Canonical Imperal Cloud contract (shared 1-to-1 across Desktop, iOS, and Web Panel):
 * - GET    /v1/chat/projects?include_archived=false -> { projects: ChatProject[], version: number }
 * - POST   /v1/chat/projects                        -> 201 ChatProject
 * - PATCH  /v1/chat/projects/{project_id}           -> 200 ChatProject
 * - DELETE /v1/chat/projects/{project_id}           -> 200 { ok, deleted_id, unassigned_conversations }
 * - GET    /v1/conversations                        -> items include project_id: string | null
 * - POST   /v1/conversations                        -> optional project_id: string | null
 * - PATCH  /v1/conversations/{conversation_id}      -> project_id: string | null (explicit null unassigns) + pinned
 *
 * Cloud is the source of truth whenever `/v1/chat/projects` responds 200.
 * `localStorage` acts as an instant read cache + soft fallback while gateway returns 404/405/501,
 * with a one-time automatic migration (`migrated_v1`) on the first 200 response.
 */

import { api } from '../../lib/api';
import { invokeCommand, isTauriEnvironment } from '../../lib/bridge';
import { localDb, type LocalProjectRow } from '../../lib/localDb';
import {
  applyPendingProjectOverlays,
  listLocalMutations,
} from '../../lib/localFirstSync';
import {
  normalizeAccessRight,
  normalizeAccessRole,
  parseResourceAccess,
  rightToAccessRole,
  type AccessRight,
  type ResourceAccess,
} from '../../lib/accessContract';

export type ChatProjectRole = 'owner' | 'manager' | 'decider' | 'editor' | 'viewer';

export interface ChatProject {
  id: string;
  name: string;
  description?: string | null;
  icon?: string | null;
  color?: string | null;
  archived?: boolean;
  owner_id?: string | null;
  owner_label?: string | null;
  role?: ChatProjectRole;
  my_role?: ChatProjectRole;
  my_right?: AccessRight;
  share_id?: string | null;
  direction?: 'own' | 'incoming' | 'outgoing' | 'shared_in' | 'shared_out' | string;
  via?: string | null;
  shared?: boolean;
  member_count?: number;
  /** Canonical server-side access object (Coworking & Sharing v2). */
  access?: ResourceAccess;
  created_at?: string;
  updated_at?: string;
  /** Backwards-compatible alias kept synced with `created_at`. */
  createdAt: string;
  /** Made on this device while the cloud did not take it: the next sync pushes it up instead of dropping it. */
  pending_cloud?: boolean;
}

export type CloudProjectsSyncMode = 'cloud' | 'fallback' | 'error';

export interface ChatProjectsListApiResult {
  ok: boolean;
  status: number;
  unsupported: boolean;
  version: number;
  projects: Array<Record<string, unknown> | ChatProject>;
  error?: string | null;
}

export interface ChatProjectMutationApiResult {
  ok: boolean;
  status: number;
  unsupported: boolean;
  project: Record<string, unknown> | ChatProject | null;
  error?: string | null;
}

export interface ChatProjectDeleteApiResult {
  ok: boolean;
  status: number;
  unsupported: boolean;
  deleted_id: string | null;
  unassigned_conversations: number;
  error?: string | null;
}

export interface ChatProjectsTransport {
  listProjects: (includeArchived?: boolean) => Promise<ChatProjectsListApiResult>;
  createProject: (input: {
    name: string;
    description?: string | null;
    icon?: string | null;
    color?: string | null;
  }) => Promise<ChatProjectMutationApiResult>;
  updateProject: (
    projectId: string,
    patch: {
      name?: string;
      description?: string | null;
      icon?: string | null;
      color?: string | null;
      archived?: boolean;
    }
  ) => Promise<ChatProjectMutationApiResult>;
  deleteProject: (projectId: string) => Promise<ChatProjectDeleteApiResult>;
  assignConversationProject: (conversationId: string, projectId: string | null) => Promise<void>;
}

const PROJECTS_KEY = 'webbee_desktop_chat_projects_v1';
const CONV_PROJECT_MAP_KEY = 'webbee_desktop_conv_project_map_v1';
const PINNED_CONVS_KEY = 'webbee_desktop_pinned_convs_v1';
const MIGRATED_V1_KEY = 'webbee_desktop_chat_projects_migrated_v1';
export const CHAT_PROJECTS_MIGRATED_V1_KEY = MIGRATED_V1_KEY;

export function makeChatProjectId(): string {
  return `proj_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

export function normalizeChatProject(raw: unknown): ChatProject | null {
  if (!raw || typeof raw !== 'object') return null;
  const item = raw as Record<string, unknown>;
  const id = typeof item.id === 'string' ? item.id.trim() : '';
  const name = typeof item.name === 'string' ? item.name.trim() : '';
  if (!id || !name) return null;

  const createdRaw =
    typeof item.created_at === 'string' && item.created_at.trim()
      ? item.created_at.trim()
      : typeof item.createdAt === 'string' && item.createdAt.trim()
        ? item.createdAt.trim()
        : new Date().toISOString();
  const updatedRaw =
    typeof item.updated_at === 'string' && item.updated_at.trim()
      ? item.updated_at.trim()
      : createdRaw;

  const parsedAccess = parseResourceAccess(item);
  const role: ChatProjectRole =
    parsedAccess?.role ??
    normalizeAccessRole(item.my_role) ??
    normalizeAccessRole(item.role) ??
    (normalizeAccessRight(item.my_right) ? rightToAccessRole(normalizeAccessRight(item.my_right)!) : undefined) ??
    'owner';
  const myRight: AccessRight | undefined =
    parsedAccess?.right ?? normalizeAccessRight(item.my_right ?? item.right);

  const ownerId =
    parsedAccess?.owner_id ||
    (typeof item.owner_id === 'string' && item.owner_id.trim() ? item.owner_id.trim() : null);
  const ownerLabel =
    parsedAccess?.owner_label ||
    (typeof item.owner_label === 'string' && item.owner_label.trim() ? item.owner_label.trim() : null) ||
    (typeof item.granted_by_label === 'string' && item.granted_by_label.trim()
      ? item.granted_by_label.trim()
      : null);
  const shareId =
    parsedAccess?.share_id ??
    (typeof item.share_id === 'string' && item.share_id.trim() ? item.share_id.trim() : null);
  const rawDirection =
    typeof item.direction === 'string' && item.direction.trim()
      ? item.direction.trim().toLowerCase()
      : parsedAccess?.kind === 'shared_in'
        ? 'incoming'
        : parsedAccess?.kind === 'shared_out'
          ? 'outgoing'
          : undefined;
  const isShared =
    typeof item.shared === 'boolean'
      ? item.shared
      : parsedAccess
        ? parsedAccess.kind !== 'own'
        : rawDirection === 'incoming' || rawDirection === 'outgoing' || role !== 'owner';

  const project: ChatProject = {
    id,
    name,
    createdAt: createdRaw,
    created_at: createdRaw,
    updated_at: updatedRaw,
    role,
    my_role: role,
    ...(myRight ? { my_right: myRight } : {}),
    shared: isShared,
    member_count:
      typeof item.member_count === 'number' && Number.isFinite(item.member_count)
        ? Math.max(1, Math.floor(item.member_count))
        : 1,
    ...(parsedAccess ? { access: parsedAccess } : {}),
  };

  if (item.pending_cloud === true) project.pending_cloud = true;
  if (typeof item.description === 'string') project.description = item.description;
  else if (item.description === null) project.description = null;

  if (typeof item.icon === 'string') project.icon = item.icon;
  else if (item.icon === null) project.icon = null;

  if (typeof item.color === 'string') project.color = item.color;
  else if (item.color === null) project.color = null;

  if (typeof item.archived === 'boolean') project.archived = item.archived;
  if (ownerId !== null) project.owner_id = ownerId;
  else if (item.owner_id === null) project.owner_id = null;
  if (ownerLabel !== null) project.owner_label = ownerLabel;
  if (shareId !== null) project.share_id = shareId;
  if (rawDirection) project.direction = rawDirection;
  if (typeof item.via === 'string' && item.via.trim()) project.via = item.via.trim();
  else if (parsedAccess?.via) project.via = parsedAccess.via;

  return project;
}

export function loadChatProjects(): ChatProject[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(PROJECTS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: ChatProject[] = [];
    const seen = new Set<string>();
    for (const entry of parsed) {
      const normalized = normalizeChatProject(entry);
      if (normalized && !seen.has(normalized.id)) {
        seen.add(normalized.id);
        out.push(normalized);
      }
    }
    return out;
  } catch {
    return [];
  }
}

export function saveChatProjects(projects: ChatProject[]): void {
  if (typeof window === 'undefined') return;
  try {
    const normalized = projects
      .map((p) => normalizeChatProject(p))
      .filter((p): p is ChatProject => p !== null);
    window.localStorage.setItem(PROJECTS_KEY, JSON.stringify(normalized));
  } catch {
    // ignore storage quota errors
  }
  // every view that lists projects (the left rail, chats, coworking) refreshes from one signal
  try {
    window.dispatchEvent?.(new CustomEvent(CHAT_PROJECTS_CHANGED_EVENT));
  } catch {
    // no DOM events outside the app (tests)
  }
}

/** Fired after the project list is saved. */
export const CHAT_PROJECTS_CHANGED_EVENT = 'imperal:chat-projects-changed';
/** Asks the chats view to open a project (from the left rail). */
export const OPEN_CHAT_PROJECT_EVENT = 'imperal:open-chat-project';

let pendingOpenProjectId: string | null = null;

/** Open a project in the chats view: the view takes it now if mounted, else on mount (takePendingOpenProject). */
export function requestOpenChatProject(projectId: string): void {
  pendingOpenProjectId = projectId;
  try {
    window.dispatchEvent?.(new CustomEvent(OPEN_CHAT_PROJECT_EVENT, { detail: { projectId } }));
  } catch {
    // outside the app
  }
}

export function takePendingOpenProject(): string | null {
  const id = pendingOpenProjectId;
  pendingOpenProjectId = null;
  return id;
}

export function loadConversationProjectMap(): Record<string, string> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(CONV_PROJECT_MAP_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof k === 'string' && k.trim() && typeof v === 'string' && v.trim()) {
        out[k.trim()] = v.trim();
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function saveConversationProjectMap(map: Record<string, string>): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(CONV_PROJECT_MAP_KEY, JSON.stringify(map));
  } catch {
    // ignore storage quota errors
  }
}

export function loadPinnedConversationMap(): Record<string, boolean> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(PINNED_CONVS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, boolean> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof k === 'string' && k.trim() && typeof v === 'boolean') {
        out[k.trim()] = v;
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function savePinnedConversationMap(map: Record<string, boolean>): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(PINNED_CONVS_KEY, JSON.stringify(map));
  } catch {
    // ignore storage quota errors
  }
}

export function isChatProjectsMigratedV1(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(MIGRATED_V1_KEY) === '1';
  } catch {
    return false;
  }
}

export function markChatProjectsMigratedV1(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(MIGRATED_V1_KEY, '1');
  } catch {
    // ignore storage errors
  }
}

export function getDefaultChatProjectsTransport(): ChatProjectsTransport {
  if (isTauriEnvironment()) {
    return {
      listProjects: (includeArchived = false) =>
        invokeCommand<ChatProjectsListApiResult>('list_chat_projects', {
          include_archived: includeArchived,
        }),
      createProject: (input) =>
        invokeCommand<ChatProjectMutationApiResult>('create_chat_project', {
          name: input.name,
          description: input.description ?? undefined,
          icon: input.icon ?? undefined,
          color: input.color ?? undefined,
        }),
      updateProject: (projectId, patch) =>
        invokeCommand<ChatProjectMutationApiResult>('update_chat_project', {
          project_id: projectId,
          name: patch.name,
          description: patch.description ?? undefined,
          icon: patch.icon ?? undefined,
          color: patch.color ?? undefined,
          archived: patch.archived,
        }),
      deleteProject: (projectId) =>
        invokeCommand<ChatProjectDeleteApiResult>('delete_chat_project', {
          project_id: projectId,
        }),
      assignConversationProject: async (conversationId, projectId) => {
        await invokeCommand('update_conversation', {
          conversation_id: conversationId,
          project_id: projectId,
          clear_project: projectId === null,
        });
      },
    };
  }

  return {
    listProjects: (includeArchived = false) =>
      api.listChatProjects({ include_archived: includeArchived, silent: true }),
    createProject: (input) => api.createChatProject(input),
    updateProject: (projectId, patch) => api.updateChatProject(projectId, patch),
    deleteProject: (projectId) => api.deleteChatProject(projectId),
    assignConversationProject: async (conversationId, projectId) => {
      await api.updateConversation(conversationId, { project_id: projectId });
    },
  };
}

export interface SyncCloudChatProjectsResult {
  mode: CloudProjectsSyncMode;
  projects: ChatProject[];
  convProjectMap: Record<string, string>;
  migratedCount: number;
  version: number;
  error?: string | null;
}

/**
 * Syncs Chat Projects with Imperal Cloud (`GET /v1/chat/projects`).
 *
 * - On `200`: Cloud is source of truth. If `migrated_v1` is not set yet and local cache
 *   contains pre-cloud projects, migrates them once via `POST /v1/chat/projects` (avoiding
 *   duplicates by case-insensitive name), remaps their local conversation assignments via
 *   `PATCH /v1/conversations/{id}`, and records `migrated_v1`.
 * - On `404/405/501`: Soft fallback to `localStorage` cache without losing any local state.
 */
export async function syncCloudChatProjects(
  transport: ChatProjectsTransport = getDefaultChatProjectsTransport(),
  opts?: { includeArchived?: boolean }
): Promise<SyncCloudChatProjectsResult> {
  const localProjects = loadChatProjects();
  const localMap = loadConversationProjectMap();

  let listRes: ChatProjectsListApiResult;
  try {
    listRes = await transport.listProjects(opts?.includeArchived ?? false);
  } catch (err) {
    return {
      mode: 'error',
      projects: localProjects,
      convProjectMap: localMap,
      migratedCount: 0,
      version: 0,
      error: err instanceof Error ? err.message : String(err),
    };
  }

  if (listRes.unsupported) {
    return {
      mode: 'fallback',
      projects: localProjects,
      convProjectMap: localMap,
      migratedCount: 0,
      version: 0,
      error: listRes.error ?? null,
    };
  }

  if (!listRes.ok) {
    return {
      mode: 'error',
      projects: localProjects,
      convProjectMap: localMap,
      migratedCount: 0,
      version: 0,
      error: listRes.error ?? `HTTP ${listRes.status}`,
    };
  }

  const cloudProjects: ChatProject[] = [];
  const seenIds = new Set<string>();
  const cloudByLowerName = new Map<string, ChatProject>();
  for (const raw of listRes.projects || []) {
    const p = normalizeChatProject(raw);
    if (p && !seenIds.has(p.id)) {
      seenIds.add(p.id);
      cloudProjects.push(p);
      cloudByLowerName.set(p.name.toLowerCase(), p);
    }
  }

  let migratedCount = 0;
  let nextMap: Record<string, string> = { ...localMap };

  if (!isChatProjectsMigratedV1()) {
    const idRemap = new Map<string, string>();
    let migrationHadHardError = false;

    for (const lp of localProjects) {
      if (seenIds.has(lp.id)) {
        idRemap.set(lp.id, lp.id);
        continue;
      }
      const existingByName = cloudByLowerName.get(lp.name.toLowerCase());
      if (existingByName) {
        idRemap.set(lp.id, existingByName.id);
        continue;
      }
      try {
        const created = await transport.createProject({
          name: lp.name,
          description: lp.description ?? undefined,
          icon: lp.icon ?? undefined,
          color: lp.color ?? undefined,
        });
        if (created.ok && created.project) {
          const normalized = normalizeChatProject(created.project);
          if (normalized) {
            seenIds.add(normalized.id);
            cloudProjects.push(normalized);
            cloudByLowerName.set(normalized.name.toLowerCase(), normalized);
            idRemap.set(lp.id, normalized.id);
            migratedCount += 1;
          }
        } else if (created.unsupported) {
          return {
            mode: 'fallback',
            projects: localProjects,
            convProjectMap: localMap,
            migratedCount: 0,
            version: listRes.version || 1,
            error: created.error ?? null,
          };
        } else {
          migrationHadHardError = true;
        }
      } catch {
        migrationHadHardError = true;
      }
    }

    if (idRemap.size > 0) {
      const remapped: Record<string, string> = {};
      for (const [convId, oldPid] of Object.entries(localMap)) {
        const targetPid = idRemap.get(oldPid) || (seenIds.has(oldPid) ? oldPid : '');
        if (!targetPid) continue;
        remapped[convId] = targetPid;
        try {
          await transport.assignConversationProject(convId, targetPid);
        } catch {
          // best-effort conversation reassignment during migration
        }
      }
      nextMap = remapped;
    } else {
      // Prune stale local mappings pointing to deleted projects once cloud is authoritative
      const pruned: Record<string, string> = {};
      for (const [convId, pid] of Object.entries(localMap)) {
        if (seenIds.has(pid)) pruned[convId] = pid;
      }
      nextMap = pruned;
    }

    if (!migrationHadHardError) {
      markChatProjectsMigratedV1();
    }
  } else {
    // Cloud is authoritative: keep only mappings whose project still exists in cloud
    const pruned: Record<string, string> = {};
    for (const [convId, pid] of Object.entries(localMap)) {
      if (seenIds.has(pid)) pruned[convId] = pid;
    }
    nextMap = pruned;
  }

  // Projects made here while the cloud refused them are pushed up now; one that still fails stays, marked, with
  // its chats, and the error is returned to be shown -- never wiped by the cloud list (spec 2026-12-12 section 4).
  // Projects currently queued in localFirstSync are owned by the background mutation worker, so we preserve them
  // here without double-creating them on the gateway.
  const pendingMutations = listLocalMutations();
  const queuedProjectCreateIds = new Set<string>();
  const queuedProjectDeleteIds = new Set<string>();
  for (const m of pendingMutations) {
    if (m.payload.kind === 'project_create') queuedProjectCreateIds.add(m.payload.tempId);
    else if (m.payload.kind === 'project_delete') queuedProjectDeleteIds.add(m.payload.projectId);
  }

  let pendingError: string | null = null;
  for (const lp of localProjects) {
    if (!lp.pending_cloud || seenIds.has(lp.id) || queuedProjectDeleteIds.has(lp.id)) continue;
    if (queuedProjectCreateIds.has(lp.id)) {
      cloudProjects.push(lp);
      for (const [convId, pid] of Object.entries(localMap)) if (pid === lp.id) nextMap[convId] = lp.id;
      continue;
    }
    const sameName = cloudByLowerName.get(lp.name.toLowerCase());
    let cloudId = sameName?.id ?? '';
    if (!cloudId) {
      try {
        const created = await transport.createProject({
          name: lp.name,
          description: lp.description ?? undefined,
          icon: lp.icon ?? undefined,
          color: lp.color ?? undefined,
        });
        const normalized = created.ok && created.project ? normalizeChatProject(created.project) : null;
        if (normalized) {
          seenIds.add(normalized.id);
          cloudProjects.push(normalized);
          cloudByLowerName.set(normalized.name.toLowerCase(), normalized);
          cloudId = normalized.id;
          migratedCount += 1;
        } else {
          pendingError = created.error ?? `HTTP ${created.status}`;
        }
      } catch (err) {
        pendingError = err instanceof Error ? err.message : String(err);
      }
    }
    if (!cloudId) {
      cloudProjects.push(lp);
      for (const [convId, pid] of Object.entries(localMap)) if (pid === lp.id) nextMap[convId] = lp.id;
      continue;
    }
    for (const [convId, pid] of Object.entries(localMap)) {
      if (pid !== lp.id) continue;
      nextMap[convId] = cloudId;
      try {
        await transport.assignConversationProject(convId, cloudId);
      } catch {
        // the chat keeps its local grouping; the next sync tries again
      }
    }
  }

  const finalProjects = applyPendingProjectOverlays(cloudProjects, {
    preserveFrom: localProjects,
  });
  if (queuedProjectDeleteIds.size > 0) {
    for (const [convId, pid] of Object.entries(nextMap)) {
      if (queuedProjectDeleteIds.has(pid)) delete nextMap[convId];
    }
  }

  saveChatProjects(finalProjects);
  saveConversationProjectMap(nextMap);
  persistProjectsToLocalDb(finalProjects);

  return {
    mode: 'cloud',
    projects: finalProjects,
    convProjectMap: nextMap,
    migratedCount,
    version: listRes.version || 1,
    error: pendingError,
  };
}

export function persistProjectsToLocalDb(projects: ChatProject[]): void {
  const now = new Date().toISOString();
  const rows: LocalProjectRow[] = projects.map((p) => ({
    id: p.id,
    owner_id: p.owner_id || '',
    name: p.name,
    is_shared: Boolean(p.shared || (p.role && p.role !== 'owner')),
    archived: Boolean(p.archived),
    updated_at: p.updated_at || p.created_at || p.createdAt || now,
    data_json: JSON.stringify(p),
  }));
  void localDb.replaceProjects(rows).catch(() => {});
}

export async function hydrateCachedChatProjects(): Promise<ChatProject[]> {
  try {
    const rows = await localDb.listProjects();
    const out: ChatProject[] = [];
    for (const r of rows) {
      try {
        const parsed = JSON.parse(r.data_json);
        const norm = normalizeChatProject(parsed);
        if (norm) out.push(norm);
      } catch {
        // skip malformed cache row
      }
    }
    return out;
  } catch {
    return [];
  }
}

export async function createCloudChatProject(
  input: {
    name: string;
    description?: string | null;
    icon?: string | null;
    color?: string | null;
  },
  transport: ChatProjectsTransport = getDefaultChatProjectsTransport()
): Promise<{ mode: CloudProjectsSyncMode; project: ChatProject; error?: string | null }> {
  const trimmed = input.name.trim();
  const nowIso = new Date().toISOString();
  const localFallback: ChatProject = {
    id: makeChatProjectId(),
    name: trimmed,
    description: input.description ?? null,
    icon: input.icon ?? null,
    color: input.color ?? null,
    archived: false,
    role: 'owner',
    shared: false,
    member_count: 1,
    created_at: nowIso,
    updated_at: nowIso,
    createdAt: nowIso,
    pending_cloud: true,
  };

  try {
    const res = await transport.createProject({ ...input, name: trimmed });
    if (res.ok && res.project) {
      const normalized = normalizeChatProject(res.project);
      if (normalized) {
        return { mode: 'cloud', project: normalized, error: null };
      }
    }
    if (res.unsupported) {
      return { mode: 'fallback', project: localFallback, error: res.error ?? null };
    }
    return {
      mode: 'error',
      project: localFallback,
      error: res.error ?? `HTTP ${res.status}`,
    };
  } catch (err) {
    return {
      mode: 'error',
      project: localFallback,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function updateCloudChatProject(
  projectId: string,
  patch: {
    name?: string;
    description?: string | null;
    icon?: string | null;
    color?: string | null;
    archived?: boolean;
  },
  transport: ChatProjectsTransport = getDefaultChatProjectsTransport()
): Promise<{ mode: CloudProjectsSyncMode; project: ChatProject | null; error?: string | null }> {
  try {
    const res = await transport.updateProject(projectId, patch);
    if (res.ok && res.project) {
      return {
        mode: 'cloud',
        project: normalizeChatProject(res.project),
        error: null,
      };
    }
    if (res.unsupported) {
      return { mode: 'fallback', project: null, error: res.error ?? null };
    }
    return {
      mode: 'error',
      project: null,
      error: res.error ?? `HTTP ${res.status}`,
    };
  } catch (err) {
    return {
      mode: 'error',
      project: null,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function deleteCloudChatProject(
  projectId: string,
  transport: ChatProjectsTransport = getDefaultChatProjectsTransport()
): Promise<{
  mode: CloudProjectsSyncMode;
  unassignedConversations: number;
  error?: string | null;
}> {
  try {
    const res = await transport.deleteProject(projectId);
    if (res.ok) {
      return {
        mode: 'cloud',
        unassignedConversations: res.unassigned_conversations || 0,
        error: null,
      };
    }
    if (res.unsupported) {
      return { mode: 'fallback', unassignedConversations: 0, error: res.error ?? null };
    }
    return {
      mode: 'error',
      unassignedConversations: 0,
      error: res.error ?? `HTTP ${res.status}`,
    };
  } catch (err) {
    return {
      mode: 'error',
      unassignedConversations: 0,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
