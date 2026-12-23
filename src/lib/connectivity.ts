/**
 * Is the gateway reachable right now (network spec 10c)? One small state for the whole app: online, reconnecting
 * (the last beat failed, retrying), offline (the system says there is no network, or several beats failed).
 * A beat is GET /healthz every 15 s (and at once when the system says the network came back). Retries back off
 * 1 s -> 2 s -> 4 s ... up to 15 s with jitter, so thousands of clients never hit the gateway together.
 */
import { useEffect, useState } from 'react';
import { gatewayFetch } from './bridge';
import { api } from './api';
import { isPreviewRuntime } from './ui-helpers';

export type Connectivity = 'online' | 'reconnecting' | 'offline';

const BEAT_MS = 15_000;
let state: Connectivity = typeof navigator !== 'undefined' && navigator.onLine === false ? 'offline' : 'online';
let failures = 0;
let timer: ReturnType<typeof setTimeout> | null = null;
let started = false;
const listeners = new Set<(s: Connectivity) => void>();

function set(next: Connectivity) {
  if (next === state) return;
  state = next;
  listeners.forEach((l) => l(state));
}

/** The wait before the next try after `n` failures in a row: 1, 2, 4, 8 s, then 15 s, +-20% jitter. */
export function backoffMs(n: number, rand: number = Math.random()): number {
  const base = n <= 0 ? BEAT_MS : Math.min(BEAT_MS, 1000 * 2 ** (n - 1));
  return Math.round(base * (0.8 + rand * 0.4));
}

/** The state after a beat: ok -> online; a failure -> reconnecting, offline from the third in a row. */
export function nextState(ok: boolean, failuresInRow: number, systemOnline: boolean): Connectivity {
  if (!systemOnline) return 'offline';
  if (ok) return 'online';
  return failuresInRow >= 3 ? 'offline' : 'reconnecting';
}

async function beat() {
  if (isPreviewRuntime()) {
    failures = 0;
    set('online');
    return;
  }
  const systemOnline = typeof navigator === 'undefined' || navigator.onLine !== false;
  let ok = false;
  if (systemOnline) {
    try {
      const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const to = setTimeout(() => ctrl?.abort(), 6000);
      const res = await gatewayFetch(`${api.getBaseUrl()}/healthz`, { method: 'GET', signal: ctrl?.signal });
      clearTimeout(to);
      ok = res.ok;
    } catch {
      ok = false;
    }
  }
  failures = ok ? 0 : failures + 1;
  set(nextState(ok, failures, systemOnline));
  schedule(ok ? BEAT_MS : backoffMs(failures));
}

function schedule(ms: number) {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => void beat(), ms);
}

/** Beat now (e.g. right after a send failed, or the system said the network is back). */
export function checkNow() {
  schedule(0);
}

export function getConnectivity(): Connectivity {
  return state;
}

export function startConnectivity() {
  if (started || typeof window === 'undefined') return;
  started = true;
  window.addEventListener('online', () => checkNow());
  window.addEventListener('offline', () => {
    set('offline');
    schedule(backoffMs(1));
  });
  schedule(1000);
}

export function subscribeConnectivity(fn: (s: Connectivity) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function useConnectivity(): Connectivity {
  const [s, setS] = useState<Connectivity>(state);
  useEffect(() => {
    startConnectivity();
    setS(state);
    return subscribeConnectivity(setS);
  }, []);
  return s;
}
