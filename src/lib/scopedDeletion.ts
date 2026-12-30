/**
 * Scoped Deletion, Project Assignment & Local-First Reconciliation (SSoT).
 *
 * Enforces Imperal Coworking & Sharing v2 permissions consistently across:
 * - Desktop 4-zone sidebar (`DesktopWorkspaceSidebar.tsx`)
 * - Mobile / standalone sidebar (`SidebarItemRow.tsx`)
 * - Conversation, Agent & Project mutation handlers (`ConversationsView.tsx`, `projectActions.ts`)
 * - Per-user local SQLite cache (`localDb.ts`) so deleted or unassigned items NEVER resurrect.
 */

import {
  hasAccessCapability,
  isAccessSharedIn,
  normalizeResourceAccess,
  parseResourceAccess,
  type AccessKind,
  type ResourceAccess,
  type ResourceAccessLike,
} from './accessContract';
import { isDraftConversationId, localDb } from './localDb';

export type WorkspaceResourceKind = 'project' | 'chat' | 'agent' | 'automation' | 'orchestra';

/**
 * Reconcile effective access for a child item (chat/agent) that may live inside a project.
 *
 * Precedence (per Coworking & Sharing v2 spec):
 * 1. Explicit server `access` object on the item ALWAYS wins (per-element scope override).
 * 2. If the item has flat sharing hints or an `owner_id` belonging to another user, normalize as `shared_in`.
 * 3. If the item has NO explicit server `access` and is NOT explicitly owned by `currentUserId`,
 *    and its parent project is `shared_in`, inherit the parent project's `access` with `via: 'project'`.
 * 4. Otherwise normalize as `own`.
 */
export function resolveEffectiveItemAccess(params: {
  rawItem: unknown;
  parentProjectAccess?: ResourceAccess | null;
  currentUserId?: string | null;
  isSharedHint?: boolean;
}): ResourceAccess {
  const { rawItem, parentProjectAccess, currentUserId, isSharedHint = false } = params;
  const rec =
    rawItem && typeof rawItem === 'object' && !Array.isArray(rawItem)
      ? (rawItem as Record<string, unknown>)
      : {};
  const explicitAccessObj =
    rec.access && typeof rec.access === 'object' && !Array.isArray(rec.access)
      ? (rec.access as Record<string, unknown>)
      : null;

  const cleanUid = (currentUserId || '').trim();
  const rawOwnerId = typeof rec.owner_id === 'string' ? rec.owner_id.trim() : '';
  const ownedByCurrentUser = Boolean(cleanUid && rawOwnerId && rawOwnerId === cleanUid);
  const ownedByOtherUser = Boolean(rawOwnerId && (!cleanUid || rawOwnerId !== cleanUid));

  // 1. Explicit server `access` object (per-element scope override over parent project)
  if (explicitAccessObj) {
    const explicitKind =
      typeof explicitAccessObj.kind === 'string' ? explicitAccessObj.kind.trim().toLowerCase() : '';
    const fallbackKind: AccessKind =
      explicitKind === 'shared_in' || explicitKind === 'incoming' || explicitKind === 'shared'
        ? 'shared_in'
        : explicitKind === 'shared_out' || explicitKind === 'outgoing'
          ? 'shared_out'
          : ownedByOtherUser
            ? 'shared_in'
            : 'own';
    const parsed = parseResourceAccess(rec);
    if (parsed) {
      // If server sent access without kind, ensure own owner_id isn't flipped to shared_in
      if (ownedByCurrentUser && !explicitKind && parsed.kind === 'shared_in') {
        return { ...parsed, kind: 'own', right: 'owner', role: 'owner', via: 'owner' };
      }
      return parsed;
    }
    return normalizeResourceAccess(rec, fallbackKind);
  }

  // 2. Own item explicitly belonging to currentUserId
  if (ownedByCurrentUser && !isSharedHint) {
    const parsed = parseResourceAccess({
      ...rec,
      owner_id: undefined,
    });
    if (parsed && !isAccessSharedIn(parsed)) return parsed;
    return normalizeResourceAccess({ shared: rec.shared, direction: rec.direction }, 'own');
  }

  // 3. Item inside a shared_in project without its own server `access` object -> inherit parent scope
  if (parentProjectAccess && isAccessSharedIn(parentProjectAccess) && !ownedByCurrentUser) {
    const flatParsed = parseResourceAccess(rec);
    if (flatParsed && isAccessSharedIn(flatParsed)) {
      return {
        ...flatParsed,
        owner_id: flatParsed.owner_id || parentProjectAccess.owner_id,
        owner_label: flatParsed.owner_label || parentProjectAccess.owner_label,
        via: flatParsed.via === 'owner' ? 'project' : flatParsed.via,
      };
    }
    return {
      ...parentProjectAccess,
      kind: 'shared_in',
      via: 'project',
    };
  }

  // 4. Direct flat sharing hints or other-user owner
  const fallback: AccessKind = isSharedHint || ownedByOtherUser ? 'shared_in' : 'own';
  return normalizeResourceAccess(rec, fallback);
}

/**
 * Strict delete capability check:
 * - Own / shared_out resources require `'delete'` capability (default `true` when access is omitted).
 * - Incoming `shared_in` resources NEVER allow delete unless the server explicitly granted `'delete'`
 *   in `access.capabilities` or `right === 'owner'`. Even `manage` (manager) cannot delete someone else's
 *   shared project/chat/agent unless explicitly granted.
 */
export function canDeleteResource(
  access: ResourceAccessLike | null | undefined,
  opts?: { isSharedIn?: boolean; defaultWhenMissing?: boolean }
): boolean {
  const defaultWhenMissing = opts?.defaultWhenMissing ?? true;
  if (!access) {
    return opts?.isSharedIn ? false : defaultWhenMissing;
  }
  const sharedIn = Boolean(opts?.isSharedIn) || isAccessSharedIn(access);
  if (sharedIn) {
    if (Array.isArray(access.capabilities) && access.capabilities.length > 0) {
      return access.capabilities.includes('delete');
    }
    return (access.right || '').trim().toLowerCase() === 'owner';
  }
  return hasAccessCapability(access, 'delete', defaultWhenMissing);
}

/**
 * Strict permission check for removing (unassigning) a chat or agent from its current project:
 * - Own item: allowed if user has `write` capability on the item.
 * - `shared_in` item: `viewer` / `editor` / `decider` CANNOT pull another person's item out of a project;
 *   only allowed if user has explicit `delete` on the item OR `manage_shares`/`delete` on the parent project.
 */
export function canUnassignFromProject(params: {
  itemAccess?: ResourceAccessLike | null;
  itemIsShared?: boolean;
  parentProjectAccess?: ResourceAccessLike | null;
  parentProjectIsShared?: boolean;
}): boolean {
  const { itemAccess, itemIsShared = false, parentProjectAccess, parentProjectIsShared = false } = params;
  const isItemSharedIn = itemIsShared || isAccessSharedIn(itemAccess);

  if (!isItemSharedIn) {
    return hasAccessCapability(itemAccess, 'write', true);
  }

  // Shared-in item: explicit delete capability on the item itself allows detaching
  if (canDeleteResource(itemAccess, { isSharedIn: true, defaultWhenMissing: false })) {
    return true;
  }

  // Or manager/owner of the parent project
  if (parentProjectAccess) {
    const canManageParent = hasAccessCapability(parentProjectAccess, 'manage_shares', false);
    const canDeleteParent = canDeleteResource(parentProjectAccess, {
      isSharedIn: parentProjectIsShared,
      defaultWhenMissing: false,
    });
    return canManageParent || canDeleteParent;
  }

  return false;
}

/**
 * Strict permission check for moving an item INTO a target project:
 * - You cannot move someone else's `shared_in` item into a different project.
 * - Requires `write` on the item and `write` (or `invite_agent` for agents) on the target project.
 */
export function canMoveItemToProject(params: {
  itemKind: Exclude<WorkspaceResourceKind, 'project'>;
  itemAccess?: ResourceAccessLike | null;
  itemIsShared?: boolean;
  targetProjectAccess?: ResourceAccessLike | null;
  targetProjectIsShared?: boolean;
}): boolean {
  const {
    itemKind,
    itemAccess,
    itemIsShared = false,
    targetProjectAccess,
    targetProjectIsShared = false,
  } = params;
  if (itemIsShared || isAccessSharedIn(itemAccess)) return false;
  if (!hasAccessCapability(itemAccess, 'write', true)) return false;

  const requiredTargetCap = itemKind === 'agent' ? 'invite_agent' : 'write';
  return hasAccessCapability(
    targetProjectAccess,
    requiredTargetCap,
    !targetProjectIsShared
  );
}

/** Strict rename permission check respecting `shared_in`. */
export function canRenameResource(
  access: ResourceAccessLike | null | undefined,
  opts?: { isSharedIn?: boolean }
): boolean {
  if (!access) return opts?.isSharedIn ? false : true;
  return hasAccessCapability(access, 'rename', !opts?.isSharedIn && !isAccessSharedIn(access));
}

/** Strict share management permission check respecting `shared_in`. */
export function canManageResourceShares(
  access: ResourceAccessLike | null | undefined,
  opts?: { isSharedIn?: boolean }
): boolean {
  if (!access) return opts?.isSharedIn ? false : true;
  return hasAccessCapability(
    access,
    'manage_shares',
    !opts?.isSharedIn && !isAccessSharedIn(access)
  );
}

/** Detect HTTP 404 (already deleted on server / another device) for idempotent DELETE. */
export function isHttpNotFoundError(err: unknown): boolean {
  if (!err) return false;
  if (typeof err === 'object' && 'status' in err && (err as { status?: unknown }).status === 404) {
    return true;
  }
  const msg = err instanceof Error ? err.message : String(err);
  return /\b404\b|not\s+found/i.test(msg);
}

/** Detect HTTP 403 Forbidden (scope / permission denial from server). */
export function isHttpForbiddenError(err: unknown): boolean {
  if (!err) return false;
  if (typeof err === 'object' && 'status' in err && (err as { status?: unknown }).status === 403) {
    return true;
  }
  const msg = err instanceof Error ? err.message : String(err);
  return /\b403\b|forbidden|permission\s+denied/i.test(msg);
}

/**
 * Unassign all conversations belonging to a deleted project in the local SQLite store
 * so they never jump back into a ghost project on the next DB refresh.
 */
export async function unassignProjectInLocalDb(projectId: string): Promise<number> {
  const pid = projectId.trim();
  if (!pid) return 0;
  const rows = await localDb.listConversations(true).catch(() => []);
  let updated = 0;
  for (const row of rows) {
    if ((row.project_id || '').trim() === pid) {
      const ok = await localDb.patchConversation(row.id, { project_id: null }).catch(() => false);
      if (ok) updated += 1;
    }
  }
  return updated;
}

/**
 * Identify conversation buckets (`""` for unassigned chats, or `project_id`) whose server response
 * hit the gateway per-request ceiling (`bucketLimit`, default 200). A saturated bucket is truncated
 * by the server and MUST NOT prune locally cached conversations that simply fell past the top-N window.
 */
export function computeSaturatedConversationBuckets(
  conversations: ReadonlyArray<{ project_id?: string | null; access?: unknown; share_summary?: unknown }>,
  bucketLimit = 200
): Set<string> {
  const counts = new Map<string, number>();
  for (const conv of conversations) {
    if (!conv) continue;
    const access = parseResourceAccess(conv);
    if (access && isAccessSharedIn(access)) continue;
    const bucketKey = (conv.project_id || '').trim();
    counts.set(bucketKey, (counts.get(bucketKey) || 0) + 1);
  }
  const saturated = new Set<string>();
  const threshold = Math.max(1, Math.floor(bucketLimit));
  for (const [bucketKey, count] of counts.entries()) {
    if (count >= threshold) {
      saturated.add(bucketKey);
    }
  }
  return saturated;
}

/**
 * Monotonic sequence guard for async list refreshes (e.g. `loadConversations`).
 * Ensures an older in-flight response started before a newer refresh or local mutation
 * can NEVER overwrite fresher state or resurrect locally deleted items.
 */
export interface MonotonicLoadGuard {
  /** Start a new load epoch and return its monotonic sequence number. */
  begin: () => number;
  /** Invalidate all currently in-flight loads (e.g. when a local delete/mutation occurs). */
  invalidate: () => number;
  /** True only if `epoch` is still the latest active epoch. */
  isCurrent: (epoch: number) => boolean;
  /** Current monotonic sequence number. */
  current: () => number;
}

export function createMonotonicLoadGuard(): MonotonicLoadGuard {
  let seq = 0;
  return {
    begin: () => {
      seq += 1;
      return seq;
    },
    invalidate: () => {
      seq += 1;
      return seq;
    },
    isCurrent: (epoch: number) => epoch > 0 && epoch === seq,
    current: () => seq,
  };
}

/**
 * Reconcile authoritative server conversation IDs against local SQLite:
 * prunes non-draft, non-archived conversations that were deleted on another device
 * so local SQLite stays 1:1 with cloud state and never resurrects deleted chats.
 *
 * When `opts.saturatedBuckets` is provided (e.g. a project or unassigned list hit the gateway's
 * 200-item ceiling), rows in those saturated buckets are preserved instead of erroneously pruned,
 * EXCEPT when a row ID is present in `opts.explicitDeletedIds` (local/cross-window/SSE deletion
 * tombstones), which ALWAYS deletes it immediately from SQLite even in saturated buckets.
 */
export async function pruneDeletedConversationsFromLocalDb(
  authoritativeServerIds: ReadonlySet<string>,
  preserveIds?: ReadonlySet<string>,
  opts?: {
    saturatedBuckets?: ReadonlySet<string>;
    explicitDeletedIds?: ReadonlySet<string>;
  }
): Promise<string[]> {
  const rows = await localDb.listConversations(false).catch(() => []);
  const saturatedBuckets = opts?.saturatedBuckets;
  const explicitDeletedIds = opts?.explicitDeletedIds;
  const pruned: string[] = [];
  for (const row of rows) {
    if (!row.id || row.is_draft || isDraftConversationId(row.id)) continue;
    if (explicitDeletedIds?.has(row.id)) {
      const deleted = await localDb.deleteConversation(row.id).catch(() => false);
      if (deleted) pruned.push(row.id);
      continue;
    }
    if (row.archived) continue;
    if (authoritativeServerIds.has(row.id)) continue;
    if (preserveIds?.has(row.id)) continue;
    const bucketKey = (row.project_id || '').trim();
    if (saturatedBuckets?.has(bucketKey)) continue;
    const deleted = await localDb.deleteConversation(row.id).catch(() => false);
    if (deleted) pruned.push(row.id);
  }
  return pruned;
}
