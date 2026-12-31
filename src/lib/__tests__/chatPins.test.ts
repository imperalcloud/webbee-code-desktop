import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CHAT_PINS_ATTR_KEY,
  CHAT_PIN_EXCERPTS_ATTR_KEY,
  addPinnedExcerpt,
  flushChatPinsToCloud,
  getPinnedExcerpts,
  getPinnedMessageIds,
  hydrateChatPinsFromCloudAttributes,
  mergeServerConversationPins,
  removePinnedExcerpt,
  removePinnedExcerptByMatch,
  resetChatPinsForTests,
  setChatPinsCloudWriter,
  setChatPinsOwner,
  subscribeChatPins,
  togglePinnedMessage,
} from '../chatPins';

describe('chatPins - cloud-synced pinned messages & excerpts (#92)', () => {
  beforeEach(() => {
    resetChatPinsForTests();
    const store = new Map<string, string>();
    (globalThis as unknown as { window: Record<string, unknown> }).window = {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => {
          store.set(k, String(v));
        },
        removeItem: (k: string) => {
          store.delete(k);
        },
      },
    };
  });

  it('toggles pinned messages, manages excerpts, and notifies subscribers per owner', () => {
    setChatPinsOwner('imp_u_alice');
    const listener = vi.fn();
    const unsub = subscribeChatPins(listener);

    expect(togglePinnedMessage('conv_1', 'msg_10')).toEqual(['msg_10']);
    expect(togglePinnedMessage('conv_1', 'msg_20')).toEqual(['msg_10', 'msg_20']);
    expect(getPinnedMessageIds('conv_1')).toEqual(['msg_10', 'msg_20']);
    expect(listener).toHaveBeenCalledTimes(2);

    const ex = addPinnedExcerpt('conv_1', {
      messageId: 'msg_20',
      author: 'Webbee',
      text: 'Important deployment note',
    });
    expect(ex).toHaveLength(1);
    expect(getPinnedExcerpts('conv_1')[0].text).toBe('Important deployment note');

    // Removing by match removes excerpt cleanly
    removePinnedExcerptByMatch('conv_1', 'msg_20', 'Important deployment note');
    expect(getPinnedExcerpts('conv_1')).toEqual([]);

    // Adding again and removing via togglePinnedMessage('excerpt:...')
    const ex2 = addPinnedExcerpt('conv_1', {
      id: 'excerpt:msg_20:fixed',
      messageId: 'msg_20',
      author: 'Webbee',
      text: 'Keep this snippet',
    });
    expect(ex2[0].id).toBe('excerpt:msg_20:fixed');
    togglePinnedMessage('conv_1', 'excerpt:msg_20:fixed');
    expect(getPinnedExcerpts('conv_1')).toEqual([]);

    // Switching owner strictly isolates pins (zero-trust)
    setChatPinsOwner('imp_u_bob');
    expect(getPinnedMessageIds('conv_1')).toEqual([]);

    // Switching back to alice restores from owner-scoped localStorage
    setChatPinsOwner('imp_u_alice');
    expect(getPinnedMessageIds('conv_1')).toEqual(['msg_10', 'msg_20']);

    unsub();
  });

  it('pushes pins and excerpts to cloud attributes and hydrates across devices without losing local pins', async () => {
    const cloudPatches: Array<Record<string, unknown>> = [];
    setChatPinsOwner('imp_u_sync');
    setChatPinsCloudWriter(async (patch) => {
      cloudPatches.push({ ...patch });
    });

    togglePinnedMessage('conv_cloud', 'msg_local_1');
    addPinnedExcerpt('conv_cloud', {
      id: 'excerpt:local:1',
      messageId: 'msg_local_1',
      author: 'Webbee',
      text: 'Local excerpt before sync',
    });

    await flushChatPinsToCloud();
    expect(cloudPatches).toHaveLength(1);
    expect(JSON.parse(String(cloudPatches[0][CHAT_PINS_ATTR_KEY]))).toEqual({
      conv_cloud: ['msg_local_1'],
    });
    const parsedExcerpts = JSON.parse(String(cloudPatches[0][CHAT_PIN_EXCERPTS_ATTR_KEY])) as Record<
      string,
      unknown
    >;
    expect(Array.isArray(parsedExcerpts?.conv_cloud)).toBe(true);

    // Hydrate cloud attributes arriving from another device (web panel / phone)
    const changed = hydrateChatPinsFromCloudAttributes({
      [CHAT_PINS_ATTR_KEY]: {
        conv_cloud: ['msg_panel_0'],
        conv_other: ['msg_other_1'],
      },
      [CHAT_PIN_EXCERPTS_ATTR_KEY]: {
        conv_cloud: [
          {
            id: 'excerpt:panel:1',
            messageId: 'msg_panel_0',
            author: 'Webbee',
            text: 'Pinned on web panel',
          },
        ],
      },
    });
    expect(changed).toBe(true);
    expect(getPinnedMessageIds('conv_cloud')).toEqual(['msg_panel_0', 'msg_local_1']);
    expect(getPinnedMessageIds('conv_other')).toEqual(['msg_other_1']);
    expect(getPinnedExcerpts('conv_cloud').map((e) => e.text)).toEqual([
      'Local excerpt before sync',
      'Pinned on web panel',
    ]);

    // Remove excerpt directly
    removePinnedExcerpt('conv_cloud', 'excerpt:local:1');
    expect(getPinnedExcerpts('conv_cloud').map((e) => e.text)).toEqual(['Pinned on web panel']);
  });

  it('merges dedicated Gateway conversation pins[] payload without duplicating local pins', () => {
    setChatPinsOwner('imp_u_gw');
    togglePinnedMessage('conv_gw', 'msg_2');

    const updated = mergeServerConversationPins('conv_gw', [
      { message_id: 'msg_1' },
      { messageId: 'msg_2' },
      { id: 'msg_3' },
    ]);
    expect(updated).toBe(true);
    expect(getPinnedMessageIds('conv_gw')).toEqual(['msg_1', 'msg_2', 'msg_3']);

    // Idempotent second merge returns false
    const updatedAgain = mergeServerConversationPins('conv_gw', [
      { message_id: 'msg_1' },
      { message_id: 'msg_2' },
      { message_id: 'msg_3' },
    ]);
    expect(updatedAgain).toBe(false);
  });
});
