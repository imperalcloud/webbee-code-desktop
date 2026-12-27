import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BellNotification } from '@imperal/ui-kit/shell';
import {
  applyBellSyncEvent,
  markBellNotificationsSeen,
  parseBellSyncEvent,
  type BellStateSnapshot,
} from '../bellSource';
import { api } from '../api';

function makeItem(overrides: Partial<BellNotification> = {}): BellNotification {
  return {
    id: 'n1',
    title: 'Deploy finished',
    body: 'v0.2.36 live',
    message: 'Deploy finished - v0.2.36 live',
    seen: false,
    timestamp: '2026-12-26T15:00:00Z',
    ...overrides,
  } as BellNotification;
}

describe('centralized Notifications Bell cross-device sync (bellSource)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('parses canonical gateway SSE added and seen events (specific ids & all=true)', () => {
    const added = parseBellSyncEvent({
      action: 'added',
      data: {
        unseen: 3,
        item: {
          id: 'n_new',
          kind: 'automation',
          title: 'Build green',
          body: 'CI passed',
          created_at: '2026-12-26T15:10:00Z',
          seen_at: null,
        },
      },
    });
    expect(added).toMatchObject({
      action: 'added',
      unseen: 3,
      item: { id: 'n_new', title: 'Build green', seen: false },
    });

    const seenIds = parseBellSyncEvent({
      action: 'seen',
      data: { ids: ['n1', 'n2'], unseen: 1 },
    });
    expect(seenIds).toEqual({
      action: 'seen',
      all: false,
      ids: ['n1', 'n2'],
      unseen: 1,
    });

    const seenAll = parseBellSyncEvent({
      action: 'seen',
      data: { all: true, unseen: 0 },
    });
    expect(seenAll).toEqual({
      action: 'seen',
      all: true,
      ids: [],
      unseen: 0,
    });

    expect(parseBellSyncEvent({ action: 'unknown', data: {} })).toBeNull();
  });

  it('applies added and seen deltas cleanly across devices without duplicating items', () => {
    const initial: BellStateSnapshot = {
      items: [makeItem({ id: 'n1', seen: false }), makeItem({ id: 'n2', seen: false })],
      unseen: 2,
    };

    const withNew = applyBellSyncEvent(initial, {
      action: 'added',
      item: makeItem({ id: 'n3', title: 'New share', seen: false }),
      unseen: 3,
    });
    expect(withNew.items.map((x) => x.id)).toEqual(['n3', 'n1', 'n2']);
    expect(withNew.unseen).toBe(3);

    // Re-receiving an already known id updates in place without duplicates
    const deduped = applyBellSyncEvent(withNew, {
      action: 'added',
      item: makeItem({ id: 'n3', title: 'New share updated', seen: false }),
      unseen: 3,
    });
    expect(deduped.items.map((x) => x.id)).toEqual(['n3', 'n1', 'n2']);
    expect(deduped.items[0].title).toBe('New share updated');

    // Marking one id seen on another device marks only that item seen and updates unseen
    const partialSeen = applyBellSyncEvent(deduped, {
      action: 'seen',
      all: false,
      ids: ['n1'],
      unseen: 2,
    });
    expect(partialSeen.unseen).toBe(2);
    expect(partialSeen.items.find((x) => x.id === 'n1')?.seen).toBe(true);
    expect(partialSeen.items.find((x) => x.id === 'n2')?.seen).toBe(false);
    expect(partialSeen.items.find((x) => x.id === 'n3')?.seen).toBe(false);

    // Marking all seen on another device clears every item and drops unseen to 0
    const allSeen = applyBellSyncEvent(partialSeen, {
      action: 'seen',
      all: true,
      ids: [],
      unseen: 0,
    });
    expect(allSeen.unseen).toBe(0);
    expect(allSeen.items.every((x) => x.seen === true)).toBe(true);
  });

  it('sends canonical POST /v1/me/notifications/seen with { ids } or {} and returns unseen', async () => {
    const spy = vi
      .spyOn(api, 'markMyNotificationsSeen')
      .mockResolvedValueOnce({ ok: true, unseen: 1 })
      .mockResolvedValueOnce({ ok: true, unseen: 0 });

    const singleRes = await markBellNotificationsSeen(['n1']);
    expect(spy).toHaveBeenNthCalledWith(1, ['n1']);
    expect(singleRes).toEqual({ ok: true, unseen: 1 });

    const allRes = await markBellNotificationsSeen();
    expect(spy).toHaveBeenNthCalledWith(2, undefined);
    expect(allRes).toEqual({ ok: true, unseen: 0 });
  });
});
