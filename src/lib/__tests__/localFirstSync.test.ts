import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applyPendingConversationOverlays,
  applyPendingProjectOverlays,
  applyPendingRoutineOverlays,
  clearLocalMutations,
  enqueueLocalMutation,
  listLocalMutations,
  makeLocalRoutineId,
  setLocalMutationOwner,
  startLocalMutationWorker,
  subscribeIdPromotions,
  subscribeMutationRejections,
  triggerLocalMutationDrain,
  waitForConversationPromoted,
  type LocalMutationIdPromotion,
  type LocalMutationRejection,
} from '../localFirstSync';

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
});
