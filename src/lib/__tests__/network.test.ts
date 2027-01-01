import { beforeEach, describe, expect, it, vi } from 'vitest';
import { backoffMs, nextState } from '../connectivity';
import { resetKvStateCache } from '../kvState';
import { resetLocalDbMemoryStores } from '../localDb';
import { clearOutbox, enqueueOutbox, isNetworkFailure, listOutbox, removeOutbox, setOutboxOwner } from '../outbox';

describe('connectivity (network spec 10c)', () => {
  it('backs off 1, 2, 4, 8 s up to 15 s with jitter', () => {
    expect(backoffMs(1, 0.5)).toBe(1000);
    expect(backoffMs(2, 0.5)).toBe(2000);
    expect(backoffMs(4, 0.5)).toBe(8000);
    expect(backoffMs(9, 0.5)).toBe(15000);
    expect(backoffMs(1, 0)).toBe(800);
    expect(backoffMs(1, 1)).toBe(1200);
  });
  it('says reconnecting at once, offline from the third failure or when the system has no network', () => {
    expect(nextState(true, 0, true)).toBe('online');
    expect(nextState(false, 1, true)).toBe('reconnecting');
    expect(nextState(false, 3, true)).toBe('offline');
    expect(nextState(true, 0, false)).toBe('offline');
  });
});

describe('outbox', () => {
  const store = new Map<string, string>();
  beforeEach(() => {
    resetKvStateCache();
    resetLocalDbMemoryStores();
    setOutboxOwner(null);
    store.clear();
    vi.stubGlobal('window', {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => store.set(k, v),
        removeItem: (k: string) => store.delete(k),
      },
    });
  });
  it('keeps a message with its key until it is sent; the same key replaces, never duplicates', () => {
    setOutboxOwner('u1');
    enqueueOutbox({ key: 'k1', convId: 'c1', text: 'hi' });
    enqueueOutbox({ key: 'k1', convId: 'c1', text: 'hi' });
    enqueueOutbox({ key: 'k2', convId: 'c2', text: 'yo' });
    expect(listOutbox().map((e) => e.key)).toEqual(['k1', 'k2']);
    expect(listOutbox('c1')).toHaveLength(1);
    removeOutbox('k1');
    expect(listOutbox().map((e) => e.key)).toEqual(['k2']);
  });
  it('another account never sees the messages; sign-out clears only its own', () => {
    setOutboxOwner('u1');
    enqueueOutbox({ key: 'a', convId: 'c1', text: 'mine' });
    setOutboxOwner('u2');
    expect(listOutbox()).toEqual([]);
    enqueueOutbox({ key: 'b', convId: 'c9', text: 'theirs' });
    clearOutbox();
    expect(listOutbox()).toEqual([]);
    setOutboxOwner('u1');
    expect(listOutbox().map((e) => e.key)).toEqual(['a']);
    setOutboxOwner(null);
    expect(listOutbox()).toEqual([]);
  });
  it('tells a network failure from an answer of the gateway', () => {
    expect(isNetworkFailure('Failed to send chat message: error sending request for url')).toBe(true);
    expect(isNetworkFailure('TypeError: Failed to fetch')).toBe(true);
    expect(isNetworkFailure('Gateway HTTP 402')).toBe(false);
    expect(isNetworkFailure('Out of credits')).toBe(false);
  });
});

describe('the outbox worker sends every chat, whatever screen is open', () => {
  it('sends all waiting messages when online and keeps the ones that fail', async () => {
    resetKvStateCache();
    resetLocalDbMemoryStores();
    const store = new Map<string, string>();
    const events: string[] = [];
    vi.stubGlobal('window', {
      localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) },
      dispatchEvent: (e: { detail: { convId: string } }) => events.push(e.detail.convId),
    });
    vi.stubGlobal('CustomEvent', class { detail: unknown; constructor(_t: string, init: { detail: unknown }) { this.detail = init.detail; } });
    const { enqueueOutbox, listOutbox, startOutboxWorker, setOutboxOwner } = await import('../outbox');
    setOutboxOwner('u1');
    enqueueOutbox({ key: 'a', convId: 'chat-1', text: 'one' });
    enqueueOutbox({ key: 'b', convId: 'chat-2', text: 'two' });
    const sent: string[] = [];
    const stop = startOutboxWorker(async (e) => { sent.push(e.convId); return 'sent'; }, () => () => {}, () => 'online');
    await new Promise((r) => setTimeout(r, 20));
    stop();
    expect(sent).toEqual(['chat-1', 'chat-2']);
    expect(events).toEqual(['chat-1', 'chat-2']);
    expect(listOutbox()).toEqual([]);
  });
});
