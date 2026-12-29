/**
 * Tandem room client & UI formatting helpers for Webbee Desktop footer.
 *
 * Wording & behavior strictly mirror Webbee terminal (`webbee/src/webbee/rooms.py`,
 * `webbee/src/webbee/i18n.py`, synced with terminal session s1c01bf):
 * - Chip states:
 *   - Not in tandem:    ru "не в тандеме" / en "not in tandem"
 *   - In 1 room:        "<room name> · <role label>"
 *   - In N>1 rooms:     "<first room name> · <role label> +<N-1>"
 *   - Unavailable:      ru "комнаты недоступны" / en "rooms unavailable"
 * - Roles:
 *   - master: ru "мастер" / en "master"
 *   - leads:  ru "ведёт"  / en "leads"
 *   - checks: ru "проверяет" / en "checks"
 *   - helps:  ru "помогает" / en "helps"
 *
 * Security invariant (team-work-spec-v2 §12.13.1):
 *   Mutations (`open` / `join` / `leave` / `order`) are ONLY triggered by direct
 *   human UI clicks in the footer dialog. Never exposed to the embedded agent.
 */

import type { LanguageMode, OrchestraRole, OrchestraRoom, OrchestraRoomActPayload, OrchestraRoomState, OrchestraRoomsHttpResult, OrchestraSessionRoomEntry, OrchestraSessionRoomsHttpResult } from '@imperal/ui-kit/work';
import { api } from './api';
import { invokeCommand, isTauriRuntime } from './bridge';
import { resolveLocaleCode, textGroup } from './i18n';
import { localDb, type LocalAppCacheRow } from './localDb';

export const ORCHESTRA_ROLES: readonly OrchestraRole[] = [
  'master',
  'leads',
  'checks',
  'helps',
] as const;

type OrchestraStrings = Record<
  | 'chipNone' | 'chipUnavailable' | 'modalTitle' | 'createTitle' | 'newRoomBtn' | 'nameLabel' | 'goalLabel'
  | 'createBtn' | 'backBtn' | 'joinBtn' | 'leaveBtn' | 'closeBtn' | 'refreshBtn' | 'emptyRooms' | 'sessionLabel',
  string
> & { roles: Record<OrchestraRole, string> };

export function orchestraStrings(lang?: LanguageMode | string | null) {
  return textGroup<OrchestraStrings>(resolveLocaleCode(lang), 'orchestra.');
}

export function orchestraRoleLabel(
  role: string | null | undefined,
  lang?: LanguageMode | string | null
): string {
  const normalized = String(role || '').trim().toLowerCase() as OrchestraRole;
  const dict = orchestraStrings(lang).roles;
  if (normalized in dict) {
    return dict[normalized];
  }
  return normalized || '?';
}

export function sanitizeOrchestraRoomId(name: string): string {
  const raw = String(name || '').trim().toLowerCase();
  const slug = raw
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug.slice(0, 40).replace(/^-+|-+$/g, '');
}

export type OrchestraChipKind = 'none' | 'active' | 'unavailable';

export function formatOrchestraRoomChip(
  state: OrchestraRoomState | null | undefined,
  lang?: LanguageMode | string | null
): { text: string; kind: OrchestraChipKind } {
  const s = orchestraStrings(lang);
  if (!state || state.available === null) {
    return { text: s.chipNone, kind: 'none' };
  }
  if (state.available === false) {
    return { text: s.chipUnavailable, kind: 'unavailable' };
  }
  const inRooms = Array.isArray(state.inRooms) ? state.inRooms : [];
  if (inRooms.length === 0) {
    return { text: s.chipNone, kind: 'none' };
  }
  const first = inRooms[0];
  const roomName = String(first.name || first.room || '?').trim();
  const roleWord = orchestraRoleLabel(first.role, lang);
  const base = roleWord ? `${roomName} · ${roleWord}` : roomName;
  if (inRooms.length > 1) {
    return { text: `${base} +${inRooms.length - 1}`, kind: 'active' };
  }
  return { text: base, kind: 'active' };
}

export class OrchestraRoomError extends Error {
  statusCode: number;
  detail: unknown;

  constructor(message: string, statusCode: number = 0, detail?: unknown) {
    super(message);
    this.name = 'OrchestraRoomError';
    this.statusCode = statusCode;
    this.detail = detail;
  }
}

export function extractOrchestraErrorMessage(
  statusCode: number,
  detail: unknown,
  fallbackError?: string | null
): string {
  if (typeof detail === 'string' && detail.trim()) {
    return detail.trim();
  }
  if (detail && typeof detail === 'object') {
    const obj = detail as Record<string, unknown>;
    if (typeof obj.message === 'string' && obj.message.trim()) {
      return obj.message.trim();
    }
    if (typeof obj.error === 'string' && obj.error.trim()) {
      return obj.error.trim();
    }
  }
  if (fallbackError && fallbackError.trim()) {
    return fallbackError.trim();
  }
  if (statusCode === 502) return 'kernel did not respond (502)';
  if (statusCode === 403) return "a role is given with the user's own sign-in only (403)";
  if (statusCode === 409) return 'version conflict (409)';
  return statusCode > 0 ? `HTTP ${statusCode}` : 'gateway unavailable';
}

export interface OrchestraRoomsTransport {
  getRooms: () => Promise<OrchestraRoomsHttpResult>;
  getSessionRooms: (sessionId: string) => Promise<OrchestraSessionRoomsHttpResult>;
  actRoom: (payload: OrchestraRoomActPayload) => Promise<OrchestraRoomsHttpResult>;
}

const defaultTransport: OrchestraRoomsTransport = {
  async getRooms() {
    if (isTauriRuntime()) {
      return invokeCommand<OrchestraRoomsHttpResult>('get_orchestra_rooms', {});
    }
    const res = await api.getOrchestraRooms();
    return {
      status: res.status,
      ok: res.ok,
      version: res.version,
      rooms: res.rooms as unknown as OrchestraRoom[],
      detail: res.detail,
      error: res.error,
    };
  },

  async getSessionRooms(sessionId: string) {
    if (isTauriRuntime()) {
      return invokeCommand<OrchestraSessionRoomsHttpResult>('get_orchestra_session_rooms', {
        session_id: sessionId,
      });
    }
    const res = await api.getOrchestraSessionRooms(sessionId);
    return {
      status: res.status,
      ok: res.ok,
      version: res.version,
      in: res.in as unknown as OrchestraSessionRoomEntry[],
      detail: res.detail,
      error: res.error,
    };
  },

  async actRoom(payload: OrchestraRoomActPayload) {
    if (isTauriRuntime()) {
      return invokeCommand<OrchestraRoomsHttpResult>('act_orchestra_room', {
        request: {
          op: payload.op,
          room: payload.room,
          version: payload.version,
          name: payload.name ?? null,
          goal: payload.goal ?? null,
          board: payload.board ?? null,
          session: payload.session ?? null,
          role: payload.role ?? null,
          order: payload.order ?? null,
        },
      });
    }
    const res = await api.actOrchestraRoom(payload);
    return {
      status: res.status,
      ok: res.ok,
      version: res.version,
      rooms: res.rooms as unknown as OrchestraRoom[],
      conflict: res.conflict,
      detail: res.detail,
      error: res.error,
    };
  },
};

export function createInitialOrchestraRoomState(sessionId: string = ''): OrchestraRoomState {
  return {
    sessionId,
    available: null,
    version: 0,
    inRooms: [],
    rooms: [],
    error: '',
  };
}

// ---------------------------------------------------------------------------
// Offline-first SQLite cache for Orchestra rooms & session memberships
// ---------------------------------------------------------------------------

const ORCHESTRA_ROOMS_BUCKET = 'orchestra_rooms';
const ORCHESTRA_ALL_ROW_ID = 'orchestra_rooms:all';
const ORCHESTRA_SESSION_PREFIX = 'orchestra_rooms:session:';
const MAX_CACHED_SESSION_ROOM_ENTRIES = 120;

interface CachedRoomsPayload {
  version: number;
  rooms: OrchestraRoom[];
  updatedAt: string;
}

interface CachedSessionRoomsPayload {
  sessionId: string;
  version: number;
  in: OrchestraSessionRoomEntry[];
  updatedAt: string;
}

let cachedRoomsAll: CachedRoomsPayload | null = null;
const cachedSessionRooms = new Map<string, CachedSessionRoomsPayload>();
let orchestraCacheHydrated = false;

export function resetOrchestraRoomsCache(): void {
  cachedRoomsAll = null;
  cachedSessionRooms.clear();
  orchestraCacheHydrated = false;
}

async function ensureOrchestraCacheHydrated(): Promise<void> {
  if (orchestraCacheHydrated) return;
  orchestraCacheHydrated = true;
  const rows = await localDb.getAppsCache(ORCHESTRA_ROOMS_BUCKET).catch(() => []);
  for (const row of rows) {
    try {
      if (row.id === ORCHESTRA_ALL_ROW_ID) {
        const parsed = JSON.parse(row.data_json) as Partial<CachedRoomsPayload>;
        if (Array.isArray(parsed?.rooms)) {
          cachedRoomsAll = {
            version: Number(parsed.version || 0),
            rooms: parsed.rooms,
            updatedAt: parsed.updatedAt || row.updated_at || new Date().toISOString(),
          };
        }
      } else if (row.id.startsWith(ORCHESTRA_SESSION_PREFIX)) {
        const parsed = JSON.parse(row.data_json) as Partial<CachedSessionRoomsPayload>;
        const sid = String(parsed?.sessionId || row.id.slice(ORCHESTRA_SESSION_PREFIX.length)).trim();
        if (sid && Array.isArray(parsed?.in)) {
          cachedSessionRooms.set(sid, {
            sessionId: sid,
            version: Number(parsed.version || 0),
            in: parsed.in,
            updatedAt: parsed.updatedAt || row.updated_at || new Date().toISOString(),
          });
        }
      }
    } catch {
      // ignore malformed cache rows
    }
  }
}

async function persistOrchestraCacheToDb(): Promise<void> {
  const rows: LocalAppCacheRow[] = [];
  if (cachedRoomsAll) {
    rows.push({
      id: ORCHESTRA_ALL_ROW_ID,
      bucket: ORCHESTRA_ROOMS_BUCKET,
      updated_at: cachedRoomsAll.updatedAt,
      data_json: JSON.stringify(cachedRoomsAll),
    });
  }
  const sessions = Array.from(cachedSessionRooms.values())
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, MAX_CACHED_SESSION_ROOM_ENTRIES);
  for (const entry of sessions) {
    rows.push({
      id: `${ORCHESTRA_SESSION_PREFIX}${entry.sessionId}`,
      bucket: ORCHESTRA_ROOMS_BUCKET,
      updated_at: entry.updatedAt,
      data_json: JSON.stringify(entry),
    });
  }
  await localDb.putAppsCache(ORCHESTRA_ROOMS_BUCKET, rows).catch(() => 0);
}

async function saveCachedOrchestraRooms(version: number, rooms: OrchestraRoom[]): Promise<void> {
  await ensureOrchestraCacheHydrated();
  cachedRoomsAll = {
    version,
    rooms: [...rooms],
    updatedAt: new Date().toISOString(),
  };
  await persistOrchestraCacheToDb();
}

async function saveCachedOrchestraSessionRooms(
  sessionId: string,
  version: number,
  inRooms: OrchestraSessionRoomEntry[]
): Promise<void> {
  const sid = sessionId.trim();
  if (!sid) return;
  await ensureOrchestraCacheHydrated();
  cachedSessionRooms.set(sid, {
    sessionId: sid,
    version,
    in: [...inRooms],
    updatedAt: new Date().toISOString(),
  });
  await persistOrchestraCacheToDb();
}

export async function loadCachedOrchestraRooms(): Promise<{
  version: number;
  rooms: OrchestraRoom[];
}> {
  await ensureOrchestraCacheHydrated();
  return {
    version: cachedRoomsAll?.version ?? 0,
    rooms: cachedRoomsAll ? [...cachedRoomsAll.rooms] : [],
  };
}

export async function loadCachedOrchestraRoomState(
  sessionId: string
): Promise<OrchestraRoomState | null> {
  await ensureOrchestraCacheHydrated();
  const sid = String(sessionId || '').trim();
  const sess = sid ? cachedSessionRooms.get(sid) : undefined;
  if (!cachedRoomsAll && !sess) return null;
  return {
    sessionId: sid,
    available: null,
    version: Math.max(cachedRoomsAll?.version ?? 0, sess?.version ?? 0),
    rooms: cachedRoomsAll ? [...cachedRoomsAll.rooms] : [],
    inRooms: sess ? [...sess.in] : [],
    error: '',
  };
}

export async function fetchOrchestraRooms(
  transport: OrchestraRoomsTransport = defaultTransport
): Promise<{ ok: boolean; version: number; rooms: OrchestraRoom[] }> {
  try {
    const res = await transport.getRooms();
    if (!res.ok || res.status !== 200) {
      throw new OrchestraRoomError(
        extractOrchestraErrorMessage(res.status, res.detail, res.error),
        res.status,
        res.detail
      );
    }
    const version = Number(res.version || 0);
    const rooms = Array.isArray(res.rooms) ? res.rooms : [];
    await saveCachedOrchestraRooms(version, rooms).catch(() => {});
    return {
      ok: true,
      version,
      rooms,
    };
  } catch (err) {
    if (err instanceof OrchestraRoomError) throw err;
    throw new OrchestraRoomError(err instanceof Error ? err.message : String(err), 0);
  }
}

export async function fetchOrchestraSessionRooms(
  sessionId: string,
  transport: OrchestraRoomsTransport = defaultTransport
): Promise<{ ok: boolean; version: number; in: OrchestraSessionRoomEntry[] }> {
  const sid = String(sessionId || '').trim();
  if (!sid) {
    return { ok: true, version: 0, in: [] };
  }
  try {
    const res = await transport.getSessionRooms(sid);
    if (!res.ok || res.status !== 200) {
      throw new OrchestraRoomError(
        extractOrchestraErrorMessage(res.status, res.detail, res.error),
        res.status,
        res.detail
      );
    }
    const version = Number(res.version || 0);
    const inRooms = Array.isArray(res.in) ? res.in : [];
    await saveCachedOrchestraSessionRooms(sid, version, inRooms).catch(() => {});
    return {
      ok: true,
      version,
      in: inRooms,
    };
  } catch (err) {
    if (err instanceof OrchestraRoomError) throw err;
    throw new OrchestraRoomError(err instanceof Error ? err.message : String(err), 0);
  }
}

const ALLOWED_ORCHESTRA_OPS = ['open', 'join', 'leave', 'order'] as const;

export function buildOrchestraRoomActBody(
  payload: OrchestraRoomActPayload
): OrchestraRoomActPayload {
  const op = String(payload.op || '').trim();
  if (!(ALLOWED_ORCHESTRA_OPS as readonly string[]).includes(op)) {
    throw new Error(`Unsupported orchestra room op: ${op}`);
  }
  const room = String(payload.room || '').trim();
  if (!room) {
    throw new Error('Room id is required');
  }
  if (payload.role !== undefined && !ORCHESTRA_ROLES.includes(payload.role)) {
    throw new Error(`Unsupported orchestra role: ${String(payload.role)}`);
  }

  // Enforce strict allowed fields only
  const strictPayload: OrchestraRoomActPayload = {
    op: op as OrchestraRoomActPayload['op'],
    room,
    version: Math.trunc(payload.version),
  };
  if (payload.name !== undefined) strictPayload.name = payload.name;
  if (payload.goal !== undefined) strictPayload.goal = payload.goal;
  if (payload.board !== undefined) strictPayload.board = payload.board;
  if (payload.session !== undefined) strictPayload.session = payload.session;
  if (payload.role !== undefined) strictPayload.role = payload.role;
  if (payload.order !== undefined) strictPayload.order = payload.order;
  return strictPayload;
}

export async function actOrchestraRoom(
  payload: OrchestraRoomActPayload,
  transport: OrchestraRoomsTransport = defaultTransport
): Promise<{ ok: boolean; version: number; rooms: OrchestraRoom[] }> {
  const strictPayload = buildOrchestraRoomActBody(payload);

  try {
    const res = await transport.actRoom(strictPayload);
    if (res.ok && res.status === 200) {
      const version = Number(res.version || 0);
      const rooms = Array.isArray(res.rooms) ? res.rooms : [];
      await saveCachedOrchestraRooms(version, rooms).catch(() => {});
      return {
        ok: true,
        version,
        rooms,
      };
    }
    throw new OrchestraRoomError(
      extractOrchestraErrorMessage(res.status, res.detail, res.error),
      res.status,
      res.detail
    );
  } catch (err) {
    if (err instanceof OrchestraRoomError) throw err;
    throw new OrchestraRoomError(err instanceof Error ? err.message : String(err), 0);
  }
}

/**
 * Execute POST /v1/agents/rooms/act and, on 409 version conflict,
 * re-read GET /v1/agents/rooms once to pick up the fresh version and retry once.
 */
export async function actOrchestraRoomWithRetry(
  payload: OrchestraRoomActPayload,
  transport: OrchestraRoomsTransport = defaultTransport
): Promise<{ ok: boolean; version: number; rooms: OrchestraRoom[] }> {
  try {
    return await actOrchestraRoom(payload, transport);
  } catch (err) {
    if (!(err instanceof OrchestraRoomError) || err.statusCode !== 409) {
      throw err;
    }
    const fresh = await fetchOrchestraRooms(transport);
    return actOrchestraRoom(
      {
        ...payload,
        version: fresh.version,
      },
      transport
    );
  }
}

/**
 * Load both GET /v1/agents/rooms and GET /v1/agents/rooms/of/{session_id}.
 * Never confuses a gateway/auth/network error with "not in orchestra":
 * any failure sets `available = false` while preserving last cached rooms from SQLite.
 */
export async function refreshOrchestraRoomState(
  sessionId: string,
  prev?: OrchestraRoomState,
  transport: OrchestraRoomsTransport = defaultTransport
): Promise<OrchestraRoomState> {
  const sid = (sessionId || prev?.sessionId || '').trim();
  const base: OrchestraRoomState = prev
    ? { ...prev, sessionId: sid }
    : createInitialOrchestraRoomState(sid);
  try {
    const allRooms = await fetchOrchestraRooms(transport);
    const ofSession = await fetchOrchestraSessionRooms(sid, transport);
    return {
      sessionId: sid,
      available: true,
      version: ofSession.version || allRooms.version || 0,
      rooms: allRooms.rooms,
      inRooms: ofSession.in,
      error: '',
    };
  } catch (err) {
    const cached = await loadCachedOrchestraRoomState(sid).catch(() => null);
    return {
      ...base,
      version: base.version || cached?.version || 0,
      rooms: base.rooms.length > 0 ? base.rooms : cached?.rooms ?? [],
      inRooms: base.inRooms.length > 0 ? base.inRooms : cached?.inRooms ?? [],
      available: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export function resolveDesktopOrchestraSessionId(
  activeSessionId?: string | null,
  userId?: string | null
): string {
  const active = String(activeSessionId || '').trim();
  if (active) return active;
  const uid = String(userId || '').trim();
  if (uid) return `desktop-${uid}`;
  return 'desktop-local';
}
