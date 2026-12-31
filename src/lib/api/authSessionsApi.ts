/**
 * Active Auth Sessions Gateway API module (`/v1/auth/sessions*`).
 */

import type { ApiRequester } from './types';

export interface AuthSessionItem {
  session_id: string;
  device_name?: string;
  surface?: string;
  platform?: string;
  user_agent?: string;
  ip_address?: string;
  created_at?: number | string;
  last_seen_at?: number | string;
  expires_at?: number | string;
  is_current?: boolean;
  scopes?: string[];
}

export async function fetchAuthSessions(request: ApiRequester): Promise<AuthSessionItem[]> {
  const raw = await request<
    | Array<Record<string, unknown>>
    | { sessions?: Array<Record<string, unknown>>; items?: Array<Record<string, unknown>> }
  >('/v1/auth/sessions', { method: 'GET' });
  const list = Array.isArray(raw)
    ? raw
    : Array.isArray(raw?.sessions)
      ? raw.sessions
      : Array.isArray(raw?.items)
        ? raw.items
        : [];
  const normalized: AuthSessionItem[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const sessionId =
      typeof item.session_id === 'string' && item.session_id.trim()
        ? item.session_id.trim()
        : typeof item.id === 'string' && item.id.trim()
          ? item.id.trim()
          : '';
    if (!sessionId) continue;
    const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
    const ts = (v: unknown): number | string | undefined =>
      typeof v === 'number' || (typeof v === 'string' && v.trim()) ? v : undefined;
    normalized.push({
      session_id: sessionId,
      device_name:
        str(item.device_name) ?? str(item.label) ?? str(item.name) ?? str(item.client_name),
      surface: str(item.surface) ?? str(item.client_type),
      platform: str(item.platform) ?? str(item.os),
      ip_address: str(item.ip_address) ?? str(item.ip),
      user_agent: str(item.user_agent),
      created_at: ts(item.created_at) ?? ts(item.started_at),
      last_seen_at: ts(item.last_seen_at) ?? ts(item.updated_at),
      expires_at: ts(item.expires_at),
      is_current: Boolean(item.is_current ?? item.current),
      scopes: Array.isArray(item.scopes)
        ? item.scopes.filter((s): s is string => typeof s === 'string')
        : undefined,
    });
  }
  return normalized.sort((a, b) => Number(Boolean(b.is_current)) - Number(Boolean(a.is_current)));
}

export async function postRevokeAuthSession(
  request: ApiRequester,
  sessionId: string
): Promise<{ ok: boolean; session_id: string; status?: string }> {
  const id = sessionId.trim();
  const res = await request<{ ok?: boolean; status?: string; session_id?: string }>(
    `/v1/auth/sessions/${encodeURIComponent(id)}/revoke`,
    { method: 'POST' }
  );
  const ok = typeof res?.ok === 'boolean' ? res.ok : res?.status ? res.status === 'revoked' : true;
  return { ok, session_id: res?.session_id || id, ...(res?.status ? { status: res.status } : {}) };
}

export async function postRevokeOtherAuthSessions(
  request: ApiRequester
): Promise<{ ok: boolean; revoked_count?: number }> {
  const res = await request<{ ok?: boolean; revoked_count?: number; revoked?: number }>(
    '/v1/auth/sessions/revoke-others',
    { method: 'POST' }
  );
  return {
    ok: res?.ok !== false,
    revoked_count: typeof res?.revoked_count === 'number' ? res.revoked_count : res?.revoked,
  };
}
