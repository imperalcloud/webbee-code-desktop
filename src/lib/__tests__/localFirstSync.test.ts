import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deleteKvSync, getKvSync, resetKvStateCache } from '../kvState';
import { resetLocalDbMemoryStores } from '../localDb';
import {
  applyPendingConversationOverlays,
  applyPendingProjectOverlays,
  applyPendingRoutineOverlays,
  clearLocalMutations,
  enqueueLocalMutation,
  getDeletedConversationTombstones,
  isConversationCreateTracked,
  listLocalMutations,
  makeLocalRoutineId,
  pruneConfirmedAbsentTombstones,
  recordExternalPromotion,
  setLocalMutationOwner,
  startLocalMutationWorker,
  subscribeIdPromotions,
  subscribeLocalMutations,
  subscribeMutationRejections,
  syncLocalMutationsFromStorage,
  triggerLocalMutationDrain,
  waitForConversationPromoted,
  type LocalMutationIdPromotion,
  type LocalMutationRejection,
} from '../localFirstSync';
import {
  extractCreatedConversation,
  promoteDraftConversationOnce,
} from '../localFirstExecutor';
import { api } from '../api';

class MemoryStorage {
  private map = new Map<string, string>();
  getItem(key: string): string | null {
    return this.map.has(key) ? this.map.get(key)! : null;
  }
  setItem(key: string, value: string): void {
    this.map.set(key, String(value));
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
  clear(): void {
    this.map.clear();
  }
}

describe('localFirstSync queue, coalescing, overlays, and background promotion', () => {
  let stopWorker: (() => void) | null = null;

  beforeEach(() => {
    resetKvStateCache();
    resetLocalDbMemoryStores();
    vi.stubGlobal('window', {
      localStorage: new MemoryStorage(),
      dispatchEvent: vi.fn(),
    });
    setLocalMutationOwner('user_alice');
    clearLocalMutations();
  });

  afterEach(() => {
    stopWorker?.();
    stopWorker = null;
    clearLocalMutations();
    setLocalMutationOwner(null);
    vi.unstubAllGlobals();
  });

  it('coalesces rapid renames, pin toggles, and project assignments into minimal sync operations', () => {
    enqueueLocalMutation({ kind: 'conv_rename', convId: 'conv_1', title: 'First' });
    enqueueLocalMutation({ kind: 'conv_rename', convId: 'conv_1', title: 'Second' });
    enqueueLocalMutation({ kind: 'conv_rename', convId: 'conv_1', title: 'Final Title' });
    enqueueLocalMutation({ kind: 'conv_pin', convId: 'conv_1', pinned: true });
    enqueueLocalMutation({ kind: 'conv_pin', convId: 'conv_1', pinned: false });
    enqueueLocalMutation({
      kind: 'conv_assign_project',
      convId: 'conv_1',
      projectId: 'proj_a',
      prevProjectId: null,
    });
    enqueueLocalMutation({
      kind: 'conv_assign_project',
      convId: 'conv_1',
      projectId: 'proj_b',
      prevProjectId: 'proj_a',
    });

    const q = listLocalMutations();
    expect(q).toHaveLength(3);
    expect(q[0].payload).toEqual({ kind: 'conv_rename', convId: 'conv_1', title: 'Final Title' });
    expect(q[1].payload).toEqual({ kind: 'conv_pin', convId: 'conv_1', pinned: false });
    expect(q[2].payload).toEqual({
      kind: 'conv_assign_project',
      convId: 'conv_1',
      projectId: 'proj_b',
      prevProjectId: null,
    });
  });

  it('cancels unsynced draft create when deleted locally before sync', () => {
    const draftId = 'draft-temp-1';
    enqueueLocalMutation({
      kind: 'conv_create',
      tempId: draftId,
      title: 'Initial',
      projectId: null,
      surface: 'desktop',
    });
    enqueueLocalMutation({ kind: 'conv_rename', convId: draftId, title: 'Renamed Draft' });
    expect(listLocalMutations()).toHaveLength(1);
    expect(listLocalMutations()[0].payload).toMatchObject({
      kind: 'conv_create',
      tempId: draftId,
      title: 'Renamed Draft',
    });

    enqueueLocalMutation({ kind: 'conv_delete', convId: draftId });
    expect(listLocalMutations()).toHaveLength(0);
  });

  it('applies pending overlays so server GET/SSE never reverts local edits or resurrects deleted items', () => {
    const rid = makeLocalRoutineId();
    enqueueLocalMutation({ kind: 'conv_rename', convId: 'c1', title: 'Local Instant Title' });
    enqueueLocalMutation({ kind: 'conv_delete', convId: 'c2' });
    enqueueLocalMutation({
      kind: 'conv_create',
      tempId: 'draft-local-1',
      title: 'Brand New Draft',
      projectId: 'p1',
      surface: 'desktop',
    });
    enqueueLocalMutation({ kind: 'project_rename', projectId: 'p1', name: 'Renamed Project' });
    enqueueLocalMutation({ kind: 'project_delete', projectId: 'p2' });
    enqueueLocalMutation({
      kind: 'routine_pause',
      automationId: 'auto_1',
      currentlyPaused: false,
      nextStatus: 'paused',
    });
    enqueueLocalMutation({
      kind: 'routine_create',
      tempId: rid,
      request: {
        projectId: 'p1',
        projectName: 'Renamed Project',
        title: 'Daily digest',
        instructions: 'Summarize updates',
        scheduleCron: '0 9 * * *',
        notifyMode: 'all',
      },
    });

    const mergedConvs = applyPendingConversationOverlays(
      [
        { id: 'c1', title: 'Old Server Title', pinned: false, project_id: null },
        { id: 'c2', title: 'Deleted Locally', pinned: false, project_id: null },
      ],
      {
        preserveFrom: [
          { id: 'draft-local-1', title: 'Brand New Draft', pinned: false, project_id: 'p1' },
        ],
      }
    );
    expect(mergedConvs.map((c) => c.id)).toEqual(['draft-local-1', 'c1']);
    expect(mergedConvs.find((c) => c.id === 'c1')?.title).toBe('Local Instant Title');

    const mergedProjects = applyPendingProjectOverlays([
      { id: 'p1', name: 'Old Project' },
      { id: 'p2', name: 'Deleted Project' },
    ]);
    expect(mergedProjects).toEqual([{ id: 'p1', name: 'Renamed Project' }]);

    const mergedRoutines = applyPendingRoutineOverlays(
      [{ id: 'auto_1', title: 'Check', status: 'active' }],
      { preserveFrom: [{ id: rid, title: 'Daily digest', status: 'active' }] }
    );
    expect(mergedRoutines.map((r) => r.id)).toEqual([rid, 'auto_1']);
    expect(mergedRoutines.find((r) => r.id === 'auto_1')?.status).toBe('paused');
  });

  it('promotes temp conversation IDs in background and remaps dependent queued mutations', async () => {
    const executed: Array<{ kind: string; id: string }> = [];
    const promotions: LocalMutationIdPromotion[] = [];
    const unsubPromo = subscribeIdPromotions((ev) => promotions.push(ev));

    stopWorker = startLocalMutationWorker(
      async (entry) => {
        if (entry.payload.kind === 'conv_create') {
          executed.push({ kind: 'conv_create', id: entry.payload.tempId });
          return {
            status: 'done',
            promotedId: 'conv_server_99',
            promotedTitle: entry.payload.title,
          };
        }
        if (entry.payload.kind === 'conv_pin') {
          executed.push({ kind: 'conv_pin', id: entry.payload.convId });
          return { status: 'done' };
        }
        return { status: 'done' };
      },
      () => () => {},
      () => 'online'
    );

    enqueueLocalMutation({
      kind: 'conv_create',
      tempId: 'draft-42',
      title: 'Instant Chat',
      projectId: null,
      surface: 'desktop',
    });
    enqueueLocalMutation({
      kind: 'conv_pin',
      convId: 'draft-42',
      pinned: true,
    });

    const realId = await waitForConversationPromoted('draft-42', 2_000);
    await triggerLocalMutationDrain();

    expect(realId).toBe('conv_server_99');
    expect(promotions).toHaveLength(1);
    expect(promotions[0]).toMatchObject({
      entity: 'conversation',
      tempId: 'draft-42',
      realId: 'conv_server_99',
    });
    expect(executed).toEqual([
      { kind: 'conv_create', id: 'draft-42' },
      { kind: 'conv_pin', id: 'conv_server_99' },
    ]);
    expect(listLocalMutations()).toHaveLength(0);
    unsubPromo();
  });

  it('retries transient network errors and emits rejection on 403 forbidden', async () => {
    let attempts = 0;
    const rejections: LocalMutationRejection[] = [];
    const unsubRej = subscribeMutationRejections((ev) => rejections.push(ev));

    stopWorker = startLocalMutationWorker(
      async (entry) => {
        if (entry.payload.kind === 'conv_rename') {
          attempts += 1;
          return attempts === 1 ? { status: 'retry', error: 'Failed to fetch' } : { status: 'done' };
        }
        if (entry.payload.kind === 'conv_assign_project') {
          return { status: 'reject', error: '403 Forbidden', forbidden: true };
        }
        return { status: 'done' };
      },
      () => () => {},
      () => 'online'
    );

    enqueueLocalMutation({ kind: 'conv_rename', convId: 'c_net', title: 'Will Retry' });
    await triggerLocalMutationDrain();
    expect(listLocalMutations()).toHaveLength(1);
    expect(attempts).toBe(1);

    await triggerLocalMutationDrain();
    expect(listLocalMutations()).toHaveLength(0);
    expect(attempts).toBe(2);

    enqueueLocalMutation({
      kind: 'conv_assign_project',
      convId: 'c_shared',
      projectId: 'p_other',
      prevProjectId: 'p_orig',
    });
    await triggerLocalMutationDrain();
    expect(listLocalMutations()).toHaveLength(0);
    expect(rejections).toHaveLength(1);
    expect(rejections[0].forbidden).toBe(true);
    expect(rejections[0].entry.payload).toMatchObject({
      kind: 'conv_assign_project',
      convId: 'c_shared',
      prevProjectId: 'p_orig',
    });

    unsubRej();
  });

  it('isolates queued mutations strictly per account owner (Zero-Trust)', () => {
    enqueueLocalMutation({ kind: 'conv_rename', convId: 'c_alice', title: 'Alice Chat' });
    expect(listLocalMutations()).toHaveLength(1);

    setLocalMutationOwner('user_bob');
    expect(listLocalMutations()).toHaveLength(0);
    enqueueLocalMutation({ kind: 'conv_rename', convId: 'c_bob', title: 'Bob Chat' });
    expect(listLocalMutations()).toHaveLength(1);

    setLocalMutationOwner('user_alice');
    expect(listLocalMutations()).toHaveLength(1);
    expect(listLocalMutations()[0].payload).toMatchObject({ convId: 'c_alice' });

    clearLocalMutations();
    expect(listLocalMutations()).toHaveLength(0);

    setLocalMutationOwner('user_bob');
    expect(listLocalMutations()).toHaveLength(1);
  });

  it('extractCreatedConversation unwraps gateway { active_id, conversation: { id, title, project_id } } contract', () => {
    const res = extractCreatedConversation({
      active_id: 'conv_wrapped_1',
      conversation: {
        id: 'conv_wrapped_1',
        title: 'Project Chat',
        project_id: 'proj_77',
        primary_surface: 'desktop',
      },
    });
    expect(res.id).toBe('conv_wrapped_1');
    expect(res.title).toBe('Project Chat');
    expect(res.projectId).toBe('proj_77');
    expect(res.surface).toBe('desktop');

    const flat = extractCreatedConversation({
      conversation_id: 'conv_flat_2',
      title: 'Flat Chat',
    });
    expect(flat.id).toBe('conv_flat_2');
    expect(flat.title).toBe('Flat Chat');

    const activeOnly = extractCreatedConversation({
      active_id: 'conv_active_3',
    });
    expect(activeOnly.id).toBe('conv_active_3');
  });

  it('never replays a completed conv_create when localStorage throws QuotaExceededError', async () => {
    let createCalls = 0;
    const quotaStorage = {
      map: new Map<string, string>(),
      getItem(key: string) {
        return this.map.get(key) ?? null;
      },
      setItem(key: string, val: string) {
        // Persist the initial enqueue, then simulate WebKit 5MB QuotaExceededError on subsequent writes
        if (this.map.has(key)) {
          throw new DOMException('QuotaExceededError', 'QuotaExceededError');
        }
        this.map.set(key, val);
      },
      removeItem(key: string) {
        this.map.delete(key);
      },
      clear() {
        this.map.clear();
      },
    };
    vi.stubGlobal('window', {
      localStorage: quotaStorage,
      dispatchEvent: vi.fn(),
    });
    setLocalMutationOwner('user_quota');

    stopWorker = startLocalMutationWorker(
      async (entry) => {
        if (entry.payload.kind === 'conv_create') {
          createCalls += 1;
          return {
            status: 'done',
            promotedId: `conv_quota_${createCalls}`,
            promotedTitle: entry.payload.title,
          };
        }
        return { status: 'done' };
      },
      () => () => {},
      () => 'online'
    );

    enqueueLocalMutation({
      kind: 'conv_create',
      tempId: 'draft-quota-1',
      title: 'Project Chat',
      projectId: 'proj_1',
      surface: 'desktop',
    });

    await triggerLocalMutationDrain();
    await triggerLocalMutationDrain();
    await triggerLocalMutationDrain();

    expect(createCalls).toBe(1);
    expect(listLocalMutations()).toHaveLength(0);
    expect(quotaStorage.getItem('webbee_desktop_local_mutations_v1')).toBeNull();
  });

  it('caps non-idempotent conv_create retries so transient errors never replicate chats forever', async () => {
    let attempts = 0;
    const rejections: LocalMutationRejection[] = [];
    const unsubRej = subscribeMutationRejections((ev) => rejections.push(ev));

    stopWorker = startLocalMutationWorker(
      async () => {
        attempts += 1;
        return { status: 'retry', error: 'Gateway HTTP 503' };
      },
      () => () => {},
      () => 'online'
    );

    enqueueLocalMutation({
      kind: 'conv_create',
      tempId: 'draft-cap-1',
      title: 'Bounded Create',
      projectId: 'proj_cap',
      surface: 'desktop',
    });

    for (let i = 0; i < 6; i += 1) {
      await triggerLocalMutationDrain();
    }

    expect(attempts).toBe(3);
    expect(listLocalMutations()).toHaveLength(0);
    expect(rejections).toHaveLength(1);
    unsubRej();
  });

  it('promoteDraftConversationOnce is strictly single-flight across concurrent callers (no 3x duplicate chats)', async () => {
    const createSpy = vi.spyOn(api, 'createConversation').mockImplementation(async (title, _r, projectId) => {
      await new Promise((r) => setTimeout(r, 20));
      return {
        active_id: 'conv_single_flight_1',
        conversation: {
          id: 'conv_single_flight_1',
          title,
          project_id: projectId ?? null,
          primary_surface: 'desktop',
        },
      };
    });

    try {
      const [idA, idB, idC] = await Promise.all([
        promoteDraftConversationOnce('draft-race-1', {
          title: 'First message',
          projectId: 'proj_race',
        }),
        promoteDraftConversationOnce('draft-race-1', {
          title: 'First message',
          projectId: 'proj_race',
        }),
        promoteDraftConversationOnce('draft-race-1', {
          title: 'First message',
          projectId: 'proj_race',
        }),
      ]);

      expect(idA).toBe('conv_single_flight_1');
      expect(idB).toBe('conv_single_flight_1');
      expect(idC).toBe('conv_single_flight_1');
      expect(createSpy).toHaveBeenCalledTimes(1);
    } finally {
      createSpy.mockRestore();
    }
  });

  it('recordExternalPromotion cancels queued conv_create and remaps dependent mutations', () => {
    enqueueLocalMutation({
      kind: 'conv_create',
      tempId: 'draft-ext-1',
      title: 'External Draft',
      projectId: 'proj_2',
      surface: 'desktop',
    });
    enqueueLocalMutation({
      kind: 'conv_rename',
      convId: 'draft-ext-1',
      title: 'Updated Before Sync',
    });

    recordExternalPromotion('conversation', 'draft-ext-1', 'conv_real_77', 'Updated Before Sync');

    const remaining = listLocalMutations();
    expect(remaining.some((e) => e.payload.kind === 'conv_create')).toBe(false);
    expect(isConversationCreateTracked('draft-ext-1')).toBe(true);
  });

  it('keeps post-delete tombstones after DELETE completes so stale GET/SSE snapshots never resurrect deleted chats, and clears on 403 reject', async () => {
    stopWorker = startLocalMutationWorker(
      async (entry) => {
        if (entry.payload.kind === 'conv_delete' && entry.payload.convId === 'c_forbidden') {
          return { status: 'reject', error: '403 Forbidden', forbidden: true };
        }
        return { status: 'done' };
      },
      () => () => {},
      () => 'online'
    );

    enqueueLocalMutation({ kind: 'conv_delete', convId: 'c_dup_1' });
    enqueueLocalMutation({ kind: 'conv_delete', convId: 'c_forbidden' });
    await triggerLocalMutationDrain();

    // Queue is completely drained
    expect(listLocalMutations()).toHaveLength(0);

    // Stale GET /v1/conversations arriving right after DELETE still cannot resurrect c_dup_1,
    // while c_forbidden (rejected by server) is no longer hidden.
    const overlaid = applyPendingConversationOverlays([
      { id: 'c_dup_1', title: 'Deleted Duplicate', pinned: false, project_id: 'p1' },
      { id: 'c_forbidden', title: 'Shared Chat', pinned: false, project_id: 'p1' },
      { id: 'c_alive', title: 'Active Chat', pinned: false, project_id: 'p1' },
    ]);
    expect(overlaid.map((c) => c.id)).toEqual(['c_forbidden', 'c_alive']);
  });

  it('honors retryAfterMs backoff on HTTP 429 during bulk deletes and resumes draining automatically', async () => {
    vi.useFakeTimers();
    try {
      let calls = 0;
      const deletedIds: string[] = [];

      stopWorker = startLocalMutationWorker(
        async (entry) => {
          calls += 1;
          if (entry.payload.kind === 'conv_delete') {
            if (entry.payload.convId === 'c_bulk_2' && entry.attempts === 0) {
              return { status: 'retry', error: 'API Error [429]: Too Many Requests', retryAfterMs: 120 };
            }
            deletedIds.push(entry.payload.convId);
          }
          return { status: 'done' };
        },
        () => () => {},
        () => 'online'
      );

      enqueueLocalMutation({ kind: 'conv_delete', convId: 'c_bulk_1' });
      enqueueLocalMutation({ kind: 'conv_delete', convId: 'c_bulk_2' });
      enqueueLocalMutation({ kind: 'conv_delete', convId: 'c_bulk_3' });
      enqueueLocalMutation({ kind: 'conv_delete', convId: 'c_bulk_4' });
      enqueueLocalMutation({ kind: 'conv_delete', convId: 'c_bulk_5' });

      // Flush first bounded batch (max 4): 1,3,4 succeed, 2 hits 429 and schedules 120ms backoff; 5 waits
      await vi.advanceTimersByTimeAsync(10);
      expect(deletedIds).toEqual(['c_bulk_1', 'c_bulk_3', 'c_bulk_4']);
      expect(listLocalMutations().map((e) => (e.payload.kind === 'conv_delete' ? e.payload.convId : ''))).toEqual([
        'c_bulk_2',
        'c_bulk_5',
      ]);

      // Calling triggerLocalMutationDrain during backoff window does not hammer the gateway
      const callsBeforeBackoff = calls;
      await triggerLocalMutationDrain();
      expect(calls).toBe(callsBeforeBackoff);

      // Once Retry-After elapses, scheduled timer resumes and drains the remaining deletes
      await vi.advanceTimersByTimeAsync(150);
      expect(deletedIds).toEqual(['c_bulk_1', 'c_bulk_3', 'c_bulk_4', 'c_bulk_2', 'c_bulk_5']);
      expect(listLocalMutations()).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('persists delete tombstones per user across restarts, syncs across windows, and prunes once confirmed absent', () => {
    const sharedStorage = new MemoryStorage();
    const storageListeners: Array<(ev: StorageEvent) => void> = [];
    vi.stubGlobal('window', {
      localStorage: sharedStorage,
      dispatchEvent: vi.fn(),
      addEventListener: (type: string, fn: (ev: StorageEvent) => void) => {
        if (type === 'storage') storageListeners.push(fn);
      },
      removeEventListener: vi.fn(),
    });
    setLocalMutationOwner('user_persist');
    clearLocalMutations();

    enqueueLocalMutation({ kind: 'conv_delete', convId: 'c_gone_1' });
    expect(JSON.stringify(getKvSync('webbee_desktop_delete_tombstones_v1'))).toContain('c_gone_1');
    expect(sharedStorage.getItem('webbee_desktop_delete_tombstones_v1')).toBeNull();
    expect(getDeletedConversationTombstones().has('c_gone_1')).toBe(true);

    // Simulate another user: strict Zero-Trust isolation
    setLocalMutationOwner('user_other');
    expect(getDeletedConversationTombstones().has('c_gone_1')).toBe(false);

    // Switch back and simulate restart / cross-window storage hydration
    setLocalMutationOwner('user_persist');
    let changeNotifies = 0;
    const unsub = subscribeLocalMutations(() => {
      changeNotifies += 1;
    });
    syncLocalMutationsFromStorage('webbee_desktop_delete_tombstones_v1');
    expect(changeNotifies).toBeGreaterThanOrEqual(1);
    expect(getDeletedConversationTombstones().has('c_gone_1')).toBe(true);

    // Stale server snapshot still hides c_gone_1
    const overlaid = applyPendingConversationOverlays([
      { id: 'c_gone_1', title: 'Ghost', pinned: false, project_id: null },
      { id: 'c_keep', title: 'Keep', pinned: false, project_id: null },
    ]);
    expect(overlaid.map((c) => c.id)).toEqual(['c_keep']);

    // While conv_delete is still queued, pruneConfirmedAbsentTombstones does NOT drop the tombstone
    expect(
      pruneConfirmedAbsentTombstones('conversation', new Set(['c_keep']), {
        minAgeMs: 0,
        nowMs: Date.now() + 60_000,
      })
    ).toEqual([]);

    // Once queue is empty and server confirms absence past minAgeMs, tombstone is cleaned up
    deleteKvSync('webbee_desktop_local_mutations_v1', ['webbee_desktop_local_mutations_v1']);
    syncLocalMutationsFromStorage('webbee_desktop_local_mutations_v1');
    const pruned = pruneConfirmedAbsentTombstones('conversation', new Set(['c_keep']), {
      minAgeMs: 15_000,
      nowMs: Date.now() + 30_000,
    });
    expect(pruned).toEqual(['c_gone_1']);
    expect(getDeletedConversationTombstones().has('c_gone_1')).toBe(false);
    unsub();
  });

  it('drains independent conv_delete mutations with bounded concurrency, treating 404 as done without stalling on one retry', async () => {
    let active = 0;
    let maxActive = 0;
    const doneIds: string[] = [];

    stopWorker = startLocalMutationWorker(
      async (entry) => {
        if (entry.payload.kind !== 'conv_delete') return { status: 'done' };
        active += 1;
        maxActive = Math.max(maxActive, active);
        await new Promise((r) => setTimeout(r, 15));
        active -= 1;
        if (entry.payload.convId === 'c_flaky' && entry.attempts === 0) {
          return { status: 'retry', error: 'Transient 503' };
        }
        if (entry.payload.convId === 'c_missing') {
          throw Object.assign(new Error('HTTP 404 Not Found'), { status: 404 });
        }
        doneIds.push(entry.payload.convId);
        return { status: 'done' };
      },
      () => () => {},
      () => 'online'
    );

    for (const id of ['c_p1', 'c_flaky', 'c_missing', 'c_p2', 'c_p3', 'c_p4']) {
      enqueueLocalMutation({ kind: 'conv_delete', convId: id });
    }

    await triggerLocalMutationDrain();

    // Concurrency is bounded to <= 4 and > 1
    expect(maxActive).toBeGreaterThan(1);
    expect(maxActive).toBeLessThanOrEqual(4);
    // All non-flaky deletes (including 404 -> done) finished without being blocked by c_flaky
    expect(doneIds.sort()).toEqual(['c_p1', 'c_p2', 'c_p3', 'c_p4']);
    expect(listLocalMutations().map((e) => (e.payload.kind === 'conv_delete' ? e.payload.convId : ''))).toEqual([
      'c_flaky',
    ]);

    // Next drain finishes c_flaky cleanly
    await triggerLocalMutationDrain();
    expect(doneIds).toContain('c_flaky');
    expect(listLocalMutations()).toHaveLength(0);
  });
});

