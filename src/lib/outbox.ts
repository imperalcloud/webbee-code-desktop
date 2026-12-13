/**
 * Messages that could not leave because of the network (network spec 10c): kept on disk with the key they were
 * sent with, so they survive a restart and go out by themselves when the gateway answers again - the same key, so
 * the gateway never runs one twice.
 */
import { useEffect, useState } from 'react';

export interface OutboxEntry {
  key: string;
  /** the account that wrote it: another account signed in on this computer never sees or sends it */
  owner: string;
  convId: string;
  text: string;
  created_at: string;
  attempts: number;
}

const KEY = 'webbee_desktop_outbox_v1';
const MAX = 200;
/** a message older than this is not sent any more (it would arrive out of context) */
const MAX_AGE_MS = 7 * 24 * 3600 * 1000;
const listeners = new Set<() => void>();
let owner: string | null = null;

/** Who is signed in: the outbox shows and sends only this account's messages; null (signed out) shows none. */
export function setOutboxOwner(id: string | null) {
  owner = id || null;
  listeners.forEach((l) => l());
}

function readAll(): OutboxEntry[] {
  try {
    const raw = typeof window !== 'undefined' ? window.localStorage.getItem(KEY) : null;
    const list = raw ? (JSON.parse(raw) as OutboxEntry[]) : [];
    const now = Date.now();
    return Array.isArray(list)
      ? list.filter(
          (e) =>
            e &&
            typeof e.key === 'string' &&
            typeof e.convId === 'string' &&
            typeof e.owner === 'string' &&
            now - Date.parse(e.created_at || '') < MAX_AGE_MS
        )
      : [];
  } catch {
    return [];
  }
}

function read(): OutboxEntry[] {
  return owner ? readAll().filter((e) => e.owner === owner) : [];
}

function writeOwn(list: OutboxEntry[]) {
  const others = readAll().filter((e) => e.owner !== owner);
  write([...others, ...list]);
}

function write(list: OutboxEntry[]) {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(list.slice(-MAX)));
  } catch {
    // storage full: the entry stays in memory for this run only
  }
  listeners.forEach((l) => l());
}

export function listOutbox(convId?: string): OutboxEntry[] {
  const all = read();
  return convId ? all.filter((e) => e.convId === convId) : all;
}

export function enqueueOutbox(entry: Omit<OutboxEntry, 'attempts' | 'created_at' | 'owner'> & { created_at?: string }): void {
  if (!owner) return;
  const own = read().filter((e) => e.key !== entry.key);
  own.push({ ...entry, owner, created_at: entry.created_at ?? new Date().toISOString(), attempts: 0 });
  writeOwn(own);
}

export function removeOutbox(key: string): void {
  writeOwn(read().filter((e) => e.key !== key));
}

export function bumpOutbox(key: string): void {
  writeOwn(read().map((e) => (e.key === key ? { ...e, attempts: e.attempts + 1 } : e)));
}

/** Sign-out: this account's waiting messages are dropped from the computer. */
export function clearOutbox(): void {
  if (owner) writeOwn([]);
}

export function useOutboxCount(): number {
  const [n, setN] = useState(() => read().length);
  useEffect(() => {
    const on = () => setN(read().length);
    listeners.add(on);
    return () => {
      listeners.delete(on);
    };
  }, []);
  return n;
}

/** A send failure that the network caused (worth keeping and retrying), not one the gateway answered. */
export function isNetworkFailure(message: string): boolean {
  return /failed to send|failed to fetch|network|connection|connect|timed out|timeout|dns|offline|unreachable|error sending request/i.test(
    message
  ) && !/HTTP\s*[45]\d\d|Gateway HTTP/i.test(message);
}

/** Fired after a waiting message went out: { convId, key } - an open chat reloads to show it and its answer. */
export const OUTBOX_SENT_EVENT = 'imperal:outbox-sent';

let workerStarted = false;
let draining = false;

/**
 * The one sender of waiting messages, for every chat at once (owner 12-12: "не должно зависеть, ушёл я из чата
 * или нет"): whenever the connection is online it sends the waiting messages oldest first, each with its own key,
 * whichever screen is open; a message that still cannot go stays and is tried again on the next online moment.
 */
export function startOutboxWorker(
  /** 'sent' | 'retry' (the network again: keep it) | 'drop' (the gateway refused it for good, e.g. 4xx: remove) */
  send: (entry: OutboxEntry) => Promise<'sent' | 'retry' | 'drop'>,
  subscribe: (fn: (s: string) => void) => () => void,
  current: () => string
): () => void {
  if (workerStarted) return () => {};
  workerStarted = true;
  const drain = async () => {
    if (draining || current() !== 'online') return;
    draining = true;
    try {
      for (const entry of read()) {
        if (current() !== 'online') break;
        bumpOutbox(entry.key);
        let res: 'sent' | 'retry' | 'drop' = 'retry';
        try {
          res = await send(entry);
        } catch {
          res = 'retry';
        }
        if (res === 'retry') break;
        removeOutbox(entry.key);
        if (res === 'drop') continue;
        try {
          window.dispatchEvent(new CustomEvent(OUTBOX_SENT_EVENT, { detail: { convId: entry.convId, key: entry.key } }));
        } catch {
          // no DOM events outside the app
        }
      }
    } finally {
      draining = false;
    }
  };
  const unsub = subscribe((s) => {
    if (s === 'online') void drain();
  });
  void drain();
  const timer = setInterval(() => void drain(), 30_000);
  return () => {
    unsub();
    clearInterval(timer);
    workerStarted = false;
  };
}
