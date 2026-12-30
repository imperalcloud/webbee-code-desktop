import { describe, expect, it, vi } from 'vitest';
import {
  canDeleteResource,
  canManageResourceShares,
  canMoveItemToProject,
  canRenameResource,
  canUnassignFromProject,
  computeSaturatedConversationBuckets,
  createMonotonicLoadGuard,
  isHttpForbiddenError,
  isHttpNotFoundError,
  pruneDeletedConversationsFromLocalDb,
  resolveEffectiveItemAccess,
} from '../scopedDeletion';
import { localDb } from '../localDb';
import type { ResourceAccess } from '../accessContract';

const SHARED_VIEW_PROJECT: ResourceAccess = {
  kind: 'shared_in',
  right: 'view',
  role: 'viewer',
  via: 'direct',
  owner_id: 'owner_alice',
  owner_label: 'Alice',
  share_id: 'sh_view_1',
  capabilities: ['read'],
};

const SHARED_MANAGE_PROJECT: ResourceAccess = {
  kind: 'shared_in',
  right: 'manage',
  role: 'manager',
  via: 'direct',
  owner_id: 'owner_alice',
  owner_label: 'Alice',
  share_id: 'sh_mgr_1',
  capabilities: ['read', 'write', 'rename', 'manage_shares', 'invite_agent'],
};

const OWN_ACCESS: ResourceAccess = {
  kind: 'own',
  right: 'owner',
  role: 'owner',
  via: 'owner',
  owner_id: 'user_bob',
  owner_label: 'Bob',
  share_id: null,
  capabilities: ['read', 'write', 'rename', 'delete', 'manage_shares', 'invite_agent'],
};

describe('scopedDeletion — Coworking & Sharing v2 scope enforcement', () => {
  it('inherits parent shared_in project scope when child has no explicit access', () => {
    const resolved = resolveEffectiveItemAccess({
      rawItem: { id: 'conv_1', project_id: 'proj_shared' },
      parentProjectAccess: SHARED_VIEW_PROJECT,
      currentUserId: 'user_bob',
    });
    expect(resolved.kind).toBe('shared_in');
    expect(resolved.via).toBe('project');
    expect(resolved.right).toBe('view');
    expect(resolved.owner_id).toBe('owner_alice');
    expect(canDeleteResource(resolved)).toBe(false);
    expect(canRenameResource(resolved)).toBe(false);
  });

  it('respects explicit per-element access override over parent project scope', () => {
    const resolved = resolveEffectiveItemAccess({
      rawItem: {
        id: 'conv_override',
        project_id: 'proj_shared',
        owner_id: 'owner_alice',
        access: {
          kind: 'shared_in',
          right: 'work',
          via: 'direct',
          owner_id: 'owner_alice',
          capabilities: ['read', 'write', 'rename'],
        },
      },
      parentProjectAccess: SHARED_VIEW_PROJECT,
      currentUserId: 'user_bob',
    });
    expect(resolved.kind).toBe('shared_in');
    expect(resolved.right).toBe('work');
    expect(canRenameResource(resolved)).toBe(true);
    expect(canDeleteResource(resolved)).toBe(false);
  });

  it('never allows deleting shared_in resource even with manage role unless delete capability is explicit', () => {
    expect(canDeleteResource(SHARED_MANAGE_PROJECT)).toBe(false);
    expect(canDeleteResource(SHARED_VIEW_PROJECT)).toBe(false);
    expect(
      canDeleteResource({
        ...SHARED_MANAGE_PROJECT,
        capabilities: ['read', 'write', 'delete'],
      })
    ).toBe(true);
    expect(canDeleteResource(OWN_ACCESS)).toBe(true);
    expect(canDeleteResource(null, { isSharedIn: true })).toBe(false);
    expect(canDeleteResource(null, { isSharedIn: false })).toBe(true);
  });

  it('prevents viewers/workers from unassigning another user item from a shared project, allows project managers', () => {
    expect(
      canUnassignFromProject({
        itemAccess: SHARED_VIEW_PROJECT,
        itemIsShared: true,
        parentProjectAccess: SHARED_VIEW_PROJECT,
        parentProjectIsShared: true,
      })
    ).toBe(false);

    expect(
      canUnassignFromProject({
        itemAccess: SHARED_VIEW_PROJECT,
        itemIsShared: true,
        parentProjectAccess: SHARED_MANAGE_PROJECT,
        parentProjectIsShared: true,
      })
    ).toBe(true);

    expect(
      canUnassignFromProject({
        itemAccess: OWN_ACCESS,
        itemIsShared: false,
      })
    ).toBe(true);
  });

  it('enforces move-to-project and manage_shares permissions strictly', () => {
    expect(
      canMoveItemToProject({
        itemKind: 'chat',
        itemAccess: SHARED_VIEW_PROJECT,
        itemIsShared: true,
        targetProjectAccess: OWN_ACCESS,
      })
    ).toBe(false);

    expect(
      canMoveItemToProject({
        itemKind: 'agent',
        itemAccess: OWN_ACCESS,
        targetProjectAccess: SHARED_VIEW_PROJECT,
        targetProjectIsShared: true,
      })
    ).toBe(false);

    expect(
      canMoveItemToProject({
        itemKind: 'agent',
        itemAccess: OWN_ACCESS,
        targetProjectAccess: SHARED_MANAGE_PROJECT,
        targetProjectIsShared: true,
      })
    ).toBe(true);

    expect(canManageResourceShares(SHARED_VIEW_PROJECT)).toBe(false);
    expect(canManageResourceShares(SHARED_MANAGE_PROJECT)).toBe(true);
  });

  it('detects HTTP 404 (idempotent delete) and 403 (forbidden scope) errors cleanly', () => {
    expect(isHttpNotFoundError({ status: 404 })).toBe(true);
    expect(isHttpNotFoundError(new Error('Gateway HTTP 404 Not Found'))).toBe(true);
    expect(isHttpNotFoundError(new Error('500 Internal Server Error'))).toBe(false);

    expect(isHttpForbiddenError({ status: 403 })).toBe(true);
    expect(isHttpForbiddenError(new Error('HTTP 403 Forbidden: permission denied'))).toBe(true);
    expect(isHttpForbiddenError(new Error('404 Not Found'))).toBe(false);
  });

  it('identifies saturated conversation buckets and preserves local rows in saturated buckets during pruning', async () => {
    const busyProjectConvs = Array.from({ length: 3 }, (_, i) => ({
      id: `conv_busy_${i}`,
      project_id: 'proj_busy',
    }));
    const regularConvs = [{ id: 'conv_reg_1', project_id: '' }];
    const sharedConvs = [
      {
        id: 'conv_shared_1',
        project_id: '',
        access: SHARED_VIEW_PROJECT,
      },
    ];

    const saturated = computeSaturatedConversationBuckets(
      [...busyProjectConvs, ...regularConvs, ...sharedConvs],
      3
    );
    expect(saturated.has('proj_busy')).toBe(true);
    expect(saturated.has('')).toBe(false);

    const listSpy = vi.spyOn(localDb, 'listConversations').mockResolvedValue([
      {
        id: 'conv_busy_old',
        owner_id: 'u1',
        project_id: 'proj_busy',
        title: 'Older in busy project',
        title_generated: true,
        kind: 'chat',
        primary_surface: 'desktop',
        pinned: false,
        archived: false,
        message_count: 1,
        preview: '',
        last_seq: 1,
        local_read_seq: 1,
        unread_count: 0,
        updated_at: '2026-12-28T00:00:00Z',
        created_at: '2026-12-28T00:00:00Z',
        is_draft: false,
      },
      {
        id: 'conv_reg_deleted',
        owner_id: 'u1',
        project_id: null,
        title: 'Deleted regular chat',
        title_generated: true,
        kind: 'chat',
        primary_surface: 'desktop',
        pinned: false,
        archived: false,
        message_count: 1,
        preview: '',
        last_seq: 1,
        local_read_seq: 1,
        unread_count: 0,
        updated_at: '2026-12-28T00:00:00Z',
        created_at: '2026-12-28T00:00:00Z',
        is_draft: false,
      },
      {
        id: 'conv_reg_1',
        owner_id: 'u1',
        project_id: null,
        title: 'Kept regular chat',
        title_generated: true,
        kind: 'chat',
        primary_surface: 'desktop',
        pinned: false,
        archived: false,
        message_count: 1,
        preview: '',
        last_seq: 1,
        local_read_seq: 1,
        unread_count: 0,
        updated_at: '2026-12-29T00:00:00Z',
        created_at: '2026-12-29T00:00:00Z',
        is_draft: false,
      },
    ]);
    const deleteSpy = vi.spyOn(localDb, 'deleteConversation').mockResolvedValue(true);

    try {
      const pruned = await pruneDeletedConversationsFromLocalDb(
        new Set(['conv_reg_1', 'conv_busy_0', 'conv_busy_1', 'conv_busy_2']),
        undefined,
        { saturatedBuckets: saturated }
      );
      expect(pruned).toEqual(['conv_reg_deleted']);
      expect(deleteSpy).toHaveBeenCalledTimes(1);
      expect(deleteSpy).toHaveBeenCalledWith('conv_reg_deleted');
    } finally {
      listSpy.mockRestore();
      deleteSpy.mockRestore();
    }
  });

  it('prunes explicitly deleted/tombstoned rows even inside saturated buckets while keeping older non-deleted rows', async () => {
    const saturated = new Set(['proj_busy']);
    const listSpy = vi.spyOn(localDb, 'listConversations').mockResolvedValue([
      {
        id: 'conv_busy_old_keep',
        owner_id: 'u1',
        project_id: 'proj_busy',
        title: 'Older non-deleted chat in saturated project',
        title_generated: true,
        kind: 'chat',
        primary_surface: 'desktop',
        pinned: false,
        archived: false,
        message_count: 1,
        preview: '',
        last_seq: 1,
        local_read_seq: 1,
        unread_count: 0,
        updated_at: '2026-12-28T00:00:00Z',
        created_at: '2026-12-28T00:00:00Z',
        is_draft: false,
      },
      {
        id: 'conv_busy_tombstoned',
        owner_id: 'u1',
        project_id: 'proj_busy',
        title: 'Explicitly deleted chat in saturated project',
        title_generated: true,
        kind: 'chat',
        primary_surface: 'desktop',
        pinned: false,
        archived: false,
        message_count: 1,
        preview: '',
        last_seq: 1,
        local_read_seq: 1,
        unread_count: 0,
        updated_at: '2026-12-29T00:00:00Z',
        created_at: '2026-12-29T00:00:00Z',
        is_draft: false,
      },
    ]);
    const deleteSpy = vi.spyOn(localDb, 'deleteConversation').mockResolvedValue(true);

    try {
      const pruned = await pruneDeletedConversationsFromLocalDb(
        new Set(['conv_busy_live']),
        undefined,
        {
          saturatedBuckets: saturated,
          explicitDeletedIds: new Set(['conv_busy_tombstoned']),
        }
      );
      expect(pruned).toEqual(['conv_busy_tombstoned']);
      expect(deleteSpy).toHaveBeenCalledTimes(1);
      expect(deleteSpy).toHaveBeenCalledWith('conv_busy_tombstoned');
    } finally {
      listSpy.mockRestore();
      deleteSpy.mockRestore();
    }
  });

  it('monotonic load guard rejects stale in-flight conversation loads after a newer load or local mutation', () => {
    const guard = createMonotonicLoadGuard();
    const first = guard.begin();
    expect(guard.isCurrent(first)).toBe(true);

    // Local deletion invalidates in-flight list_rooms_and_conversations started earlier
    guard.invalidate();
    expect(guard.isCurrent(first)).toBe(false);

    const second = guard.begin();
    const third = guard.begin();
    expect(guard.isCurrent(second)).toBe(false);
    expect(guard.isCurrent(third)).toBe(true);
  });
});
