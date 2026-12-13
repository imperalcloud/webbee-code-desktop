/**
 * Messages that could not leave because of the network (network spec 10c): kept on disk with the key they were
 * sent with, so they survive a restart and go out by themselves when the gateway answers again - the same key, so
 * the gateway never runs one twice.
 */
import { useEffect, useState } from 'react';

export interface OutboxEntry {
  key: string;
  convId: string;
  text: string;
  created_at: string;
  attempts: number;
}

const KEY = 'webbee_desktop_outbox_v1';
const MAX = 200;
const listeners = new Set<() => void>();

function read(): OutboxEntry[] {
  try {
    const raw = typeof window !== 'undefined' ? window.localStorage.getItem(KEY) : null;
    const list = raw ? (JSON.parse(raw) as OutboxEntry[]) : [];
    return Array.isArray(list) ? list.filter((e) => e && typeof e.key === 'string' && typeof e.convId === 'string') : [];
  } catch {
    return [];
  }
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

export function enqueueOutbox(entry: Omit<OutboxEntry, 'attempts' | 'created_at'> & { created_at?: string }): void {
  const all = read().filter((e) => e.key !== entry.key);
  all.push({ ...entry, created_at: entry.created_at ?? new Date().toISOString(), attempts: 0 });
  write(all);
}

export function removeOutbox(key: string): void {
  write(read().filter((e) => e.key !== key));
}

export function bumpOutbox(key: string): void {
  write(read().map((e) => (e.key === key ? { ...e, attempts: e.attempts + 1 } : e)));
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
  send: (entry: OutboxEntry) => Promise<boolean>,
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
        let ok = false;
        try {
          ok = await send(entry);
        } catch {
          ok = false;
        }
        if (!ok) break;
        removeOutbox(entry.key);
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
