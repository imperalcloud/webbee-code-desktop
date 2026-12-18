/**
 * Remote control of coding sessions (owner 12-13: "very important - intuitive, clear, convenient, safe"): our Coding
 * Remote - a session is mirrored to the chosen places (Telegram, the web panel) and can be steered from there; this
 * app already takes steering (pending-steer). One state for the account and, per session, its own or "as the
 * account". Doors: the user's own /v1/me/coding-remote (free); until the gateway has them, the Coding Remote app
 * (get_status / set_mode). Safety stays where it is: autopilot is never switched on from afar without a question
 * here, steering only from the owner's own places, "turn off everywhere" is one click.
 */
import { useCallback, useEffect, useState } from 'react';
import { api } from './api';
import { invokeCommand, isTauriEnvironment } from './bridge';
import { tx } from './i18n';

/** Where a session can be seen and steered from: Telegram, the web panel, the phone app, this desktop app. */
export type RemotePlace = 'tg' | 'panel' | 'ios' | 'desktop';
export const REMOTE_PLACES: RemotePlace[] = ['tg', 'panel', 'ios', 'desktop'];

export interface RemoteRoute {
  enabled: boolean;
  places: RemotePlace[];
}

export interface RemoteTab {
  session_id: string;
  title: string;
  live: boolean;
  /** null: as the account */
  route: RemoteRoute | null;
}

export interface RemoteStatus {
  account: RemoteRoute;
  tabs: RemoteTab[];
  telegramLinked: boolean | null;
  /** places the gateway can deliver to now; null: it does not say (older gateway - only tg and panel) */
  available: RemotePlace[] | null;
  /** the door the state came from: the free user door, or the Coding Remote app */
  via: 'door' | 'app';
}

export const REMOTE_CHANGED_EVENT = 'imperal:remote-control-changed';

function rec(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

function placesOf(state: Record<string, unknown>): RemotePlace[] {
  const lists = [state.mirror, state.steer].flatMap((l) => (Array.isArray(l) ? l : []));
  const out = new Set<RemotePlace>();
  for (const x of lists) {
    const s = String(x).toLowerCase();
    if (s === 'tg' || s === 'telegram') out.add('tg');
    if (s === 'panel' || s === 'web') out.add('panel');
    if (s === 'ios' || s === 'iphone' || s === 'mobile' || s === 'android') out.add('ios');
    if (s === 'desktop') out.add('desktop');
  }
  return REMOTE_PLACES.filter((p) => out.has(p));
}

/** PURE. The gateway's state ({enabled, mirror, steer}) as the places a session is seen and steered from. */
export function routeOf(state: unknown): RemoteRoute {
  const st = rec(state);
  const places = placesOf(st);
  return { enabled: Boolean(st.enabled) && places.length > 0, places };
}

/** PURE. The Coding Remote app's word for a set of places. */
export function modeOf(route: RemoteRoute): 'tg' | 'panel' | 'both' | 'off' {
  if (!route.enabled || route.places.length === 0) return 'off';
  // the Coding Remote app knows Telegram and the panel only; the phone and desktop need the user door
  const tg = route.places.includes('tg');
  const panel = route.places.includes('panel');
  return tg && panel ? 'both' : tg ? 'tg' : 'panel';
}

/** PURE. The places the gateway can deliver to now: a list, or {telegram: {ok, reason}, ...} (gateway 4c78c4d) --
 * only those with ok. null: it does not say. */
export function availableOf(raw: unknown): RemotePlace[] | null {
  if (Array.isArray(raw)) return placesOf({ mirror: raw });
  if (raw && typeof raw === 'object') {
    const ok = Object.entries(raw as Record<string, unknown>)
      .filter(([, v]) => (v && typeof v === 'object' ? (v as { ok?: unknown }).ok === true : v === true))
      .map(([k]) => k);
    return placesOf({ mirror: ok });
  }
  return null;
}

/** PURE. A place as the gateway names it (MePatch: telegram, panel, desktop, ios). */
export function gatewayPlace(p: RemotePlace): string {
  return p === 'tg' ? 'telegram' : p;
}

/** PURE. The body of PUT /v1/me/coding-remote: exactly enabled, mirror, steer and session_id -- the gateway refuses
 * any other field (owner 12-18: "Not saved: 422"). */
export function remoteBody(route: RemoteRoute, sessionId?: string): Record<string, unknown> {
  const places = route.enabled ? route.places.map(gatewayPlace) : [];
  return {
    enabled: route.enabled && places.length > 0,
    mirror: places,
    steer: places,
    ...(sessionId ? { session_id: sessionId } : {}),
  };
}

/** PURE. Read a status from either door: the user door's body or the app's ActionResult. */
export function parseRemoteStatus(raw: unknown, via: 'door' | 'app'): RemoteStatus {
  let d = rec(raw);
  for (let i = 0; i < 3 && !('state' in d) && (d.data || d.result); i++) d = rec(d.data ?? d.result);
  const tabsRaw = Array.isArray(d.tabs) ? d.tabs : [];
  return {
    account: routeOf(d.state ?? { enabled: d.enabled, mirror: d.mirror, steer: d.steer }),
    tabs: tabsRaw.map((t) => {
      const r = rec(t);
      return {
        session_id: String(r.session_id ?? r.id ?? ''),
        title: String(r.title ?? r.repo ?? r.label ?? r.session_id ?? ''),
        live: Boolean(r.live ?? r.active ?? r.terminal_online),
        route: r.route ? routeOf(r.route) : null,
      };
    }).filter((t) => t.session_id),
    telegramLinked: typeof d.telegram_linked === 'boolean' ? d.telegram_linked : null,
    available: availableOf(d.places_available),
    via,
  };
}

function doorMissing(err: unknown): boolean {
  const s = (err as { status?: number })?.status;
  return s === 404 || s === 405;
}

/** `allowApp`: the Coding Remote app is a paid call (10 credits) - only when the person opened the control, never
 * for a background refresh. */
// the paid read (the app) is remembered for 5 minutes and cleared by any change made here
// kept per account only (security review 12-13): another account signed in here never reads it, sign-out clears it
let appCache: { at: number; owner: string; status: RemoteStatus } | null = null;
let cacheOwner = '';
const APP_CACHE_MS = 5 * 60_000;

/** The signed-in account; '' on sign-out (the remembered state is dropped). */
export function setRemoteOwner(id: string | null) {
  if ((id || '') !== cacheOwner) appCache = null;
  cacheOwner = id || '';
}

/** `fresh`: never the remembered state - for anything that checks safety ("turn off everywhere"). */
export async function getRemoteStatus(allowApp = true, fresh = false): Promise<RemoteStatus> {
  try {
    return parseRemoteStatus(await api.gateway('/v1/me/coding-remote', { method: 'GET', silent: true }), 'door');
  } catch (err) {
    if (!doorMissing(err)) throw err;
    if (!fresh && appCache && cacheOwner && appCache.owner === cacheOwner && Date.now() - appCache.at < APP_CACHE_MS) {
      return appCache.status;
    }
    if (!allowApp && !fresh) throw err;
  }
  // the account is taken before the call: an answer that comes after a switch of account is dropped, never kept
  const owner = cacheOwner;
  const status = parseRemoteStatus(await api.callExtension('coding-remote', 'get_status', {}), 'app');
  if (owner !== cacheOwner) throw new Error('the account changed while reading');
  if (owner) appCache = { at: Date.now(), owner, status };
  return status;
}

/** Save where a session (or, without one, the whole account) is seen and steered from. null route: as the account. */
export async function saveRemoteRoute(route: RemoteRoute | null, sessionId?: string): Promise<void> {
  let r = route ?? { enabled: false, places: [] };
  try {
    // "as the account" for one session: the gateway has no inherit flag, so the session gets the account's own route
    if (route === null && sessionId) r = (await getRemoteStatus(false, true)).account;
    await api.gateway('/v1/me/coding-remote', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(remoteBody(r, sessionId)),
      silent: true,
    });
  } catch (err) {
    if (!doorMissing(err)) throw err;
    await api.callExtension('coding-remote', 'set_mode', { mode: modeOf(r), ...(sessionId ? { session_id: sessionId } : {}) });
  }
  announce();
}

/** One click, the safe direction: nothing is seen or steered from afar any more - the account and every session. */
export async function turnOffEverywhere(): Promise<void> {
  try {
    await api.gateway('/v1/me/coding-remote/off', { method: 'POST', silent: true });
  } catch (err) {
    if (!doorMissing(err)) throw err;
    // fails closed (security review 12-13): any session left on is named, never reported as done
    await api.callExtension('coding-remote', 'set_mode', { mode: 'off' });
    appCache = null;
    const st = await getRemoteStatus(true, true);
    const failed: string[] = [];
    for (const t of st.tabs) {
      if (!t.route?.enabled) continue;
      try {
        await api.callExtension('coding-remote', 'set_mode', { mode: 'off', session_id: t.session_id });
      } catch {
        failed.push(t.title || t.session_id);
      }
    }
    const after = await getRemoteStatus(true, true);
    const stillOn = after.tabs.filter((t) => t.route?.enabled).map((t) => t.title || t.session_id);
    if (after.account.enabled || stillOn.length || failed.length) {
      announce();
      const names = [...new Set([...failed, ...stillOn])];
      throw new Error(
        (after.account.enabled ? 'the account is still on' : '') +
          (names.length ? `${after.account.enabled ? '; ' : ''}still on: ${names.join(', ')}` : '')
      );
    }
  }
  announce();
}

function announce() {
  appCache = null;
  try {
    window.dispatchEvent(new CustomEvent(REMOTE_CHANGED_EVENT));
  } catch {
    // no DOM events outside the app
  }
}

export function placeName(p: RemotePlace): string {
  if (p === 'tg') return 'Telegram';
  if (p === 'ios') return tx('remoteControl.phone');
  if (p === 'desktop') return tx('remoteControl.desktop');
  return tx('remoteControl.web_panel');
}

/** PURE. Can the gateway deliver to this place now? An older gateway that does not say: only tg and panel. */
export function placeAvailable(p: RemotePlace, status: RemoteStatus): boolean {
  if (status.available) return status.available.includes(p);
  return p === 'tg' || p === 'panel';
}

/** PURE. The route of one agent session: its own, else the account's (null: not known). */
export function routeForSession(status: RemoteStatus | null, sessionId: string): RemoteRoute | null {
  if (!status) return null;
  const tab = status.tabs.find((t) => t.session_id === sessionId);
  return tab?.route ?? status.account;
}

/** The state for a view, refreshed when it changes anywhere in the app; also tells the computer's tray. */
export function useRemoteStatus(
  enabled = true,
  allowApp = true
): { status: RemoteStatus | null; error: string | null; reload: () => void } {
  const [status, setStatus] = useState<RemoteStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reload = useCallback(() => {
    getRemoteStatus(allowApp)
      .then((s) => {
        setStatus(s);
        setError(null);
        if (isTauriEnvironment()) {
          invokeCommand('tray_set_remote_state', { enabled: s.account.enabled, places: s.account.places }).catch(() => {});
        }
      })
      .catch((e) => setError(e instanceof Error ? e.message : String(e)));
  }, [allowApp]);
  useEffect(() => {
    if (!enabled) return;
    reload();
    window.addEventListener(REMOTE_CHANGED_EVENT, reload);
    // (announce() clears the remembered state before this event, so a reload after a change is fresh)
    return () => window.removeEventListener(REMOTE_CHANGED_EVENT, reload);
  }, [enabled, reload]);
  return { status, error, reload };
}
