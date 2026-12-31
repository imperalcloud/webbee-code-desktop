/**
 * Centralized Global Granular Share & Coworking Gateway API module
 * (`/v1/shares`, `/v1/agencies`, `/v1/roles`).
 */

import type { ApiErrorLike, ApiRequester, IsDoorMissingFn } from './types';

function asApiErrorLike(err: unknown): ApiErrorLike | null {
  if (!err || typeof err !== 'object') return null;
  const obj = err as Record<string, unknown>;
  if (typeof obj.status === 'number' && typeof obj.detail === 'string') {
    return {
      status: obj.status,
      detail: obj.detail,
      ...(typeof obj.errorCode === 'string' ? { errorCode: obj.errorCode } : {}),
    };
  }
  return null;
}

export async function fetchShares(
  request: ApiRequester,
  isDoorMissing: IsDoorMissingFn,
  params?: {
    resource_type?: string;
    resource_id?: string;
    direction?: string;
    silent?: boolean;
  }
): Promise<{
  ok: boolean;
  status: number;
  unsupported: boolean;
  version: number;
  shares: Array<Record<string, unknown>>;
  error?: string | null;
}> {
  const qs = new URLSearchParams();
  if (params?.resource_type) qs.set('resource_type', params.resource_type);
  if (params?.resource_id) qs.set('resource_id', params.resource_id);
  if (params?.direction) qs.set('direction', params.direction);
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  try {
    const body = await request<Record<string, unknown>>(`/v1/shares${suffix}`, {
      method: 'GET',
      silent: params?.silent,
    });
    const shares = Array.isArray(body?.shares)
      ? (body.shares as Array<Record<string, unknown>>)
      : Array.isArray(body?.items)
        ? (body.items as Array<Record<string, unknown>>)
        : Array.isArray(body)
          ? (body as Array<Record<string, unknown>>)
          : [];
    return {
      ok: true,
      status: 200,
      unsupported: false,
      version: typeof body?.version === 'number' ? body.version : 1,
      shares,
      error: null,
    };
  } catch (err) {
    const apiErr = asApiErrorLike(err);
    if (apiErr) {
      return {
        ok: false,
        status: apiErr.status,
        unsupported: isDoorMissing(apiErr),
        version: 0,
        shares: [],
        error: apiErr.detail,
      };
    }
    return {
      ok: false,
      status: 0,
      unsupported: false,
      version: 0,
      shares: [],
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function postCreateShare(
  request: ApiRequester,
  isDoorMissing: IsDoorMissingFn,
  input: {
    resource_type: string;
    resource_id: string;
    resource_label?: string | null;
    grantee_kind: string;
    grantee_id: string;
    grantee_label?: string | null;
    right: string;
    constraints?: Record<string, unknown> | null;
    expires_at?: string | null;
    owner_id?: string | null;
  }
): Promise<{
  ok: boolean;
  status: number;
  unsupported: boolean;
  share: Record<string, unknown> | null;
  error?: string | null;
}> {
  try {
    const body = await request<Record<string, unknown>>('/v1/shares', {
      method: 'POST',
      body: JSON.stringify(input),
    });
    const share =
      body && typeof body.share === 'object' && body.share !== null
        ? (body.share as Record<string, unknown>)
        : body;
    return { ok: true, status: 201, unsupported: false, share, error: null };
  } catch (err) {
    const apiErr = asApiErrorLike(err);
    if (apiErr) {
      return {
        ok: false,
        status: apiErr.status,
        unsupported: isDoorMissing(apiErr),
        share: null,
        error: apiErr.detail,
      };
    }
    return {
      ok: false,
      status: 0,
      unsupported: false,
      share: null,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function patchUpdateShare(
  request: ApiRequester,
  isDoorMissing: IsDoorMissingFn,
  shareId: string,
  patch: {
    right?: string;
    constraints?: Record<string, unknown> | null;
    expires_at?: string | null;
  }
): Promise<{
  ok: boolean;
  status: number;
  unsupported: boolean;
  share: Record<string, unknown> | null;
  error?: string | null;
}> {
  try {
    const body = await request<Record<string, unknown>>(
      `/v1/shares/${encodeURIComponent(shareId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(patch),
      }
    );
    const share =
      body && typeof body.share === 'object' && body.share !== null
        ? (body.share as Record<string, unknown>)
        : body;
    return { ok: true, status: 200, unsupported: false, share, error: null };
  } catch (err) {
    const apiErr = asApiErrorLike(err);
    if (apiErr) {
      return {
        ok: false,
        status: apiErr.status,
        unsupported: isDoorMissing(apiErr),
        share: null,
        error: apiErr.detail,
      };
    }
    return {
      ok: false,
      status: 0,
      unsupported: false,
      share: null,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function removeShare(
  request: ApiRequester,
  isDoorMissing: IsDoorMissingFn,
  shareId: string
): Promise<{
  ok: boolean;
  status: number;
  unsupported: boolean;
  deleted_id: string | null;
  error?: string | null;
}> {
  try {
    const body = await request<Record<string, unknown>>(
      `/v1/shares/${encodeURIComponent(shareId)}`,
      {
        method: 'DELETE',
      }
    );
    return {
      ok: body?.ok !== false,
      status: 200,
      unsupported: false,
      deleted_id: typeof body?.deleted_id === 'string' ? body.deleted_id : shareId,
      error: null,
    };
  } catch (err) {
    const apiErr = asApiErrorLike(err);
    if (apiErr) {
      return {
        ok: false,
        status: apiErr.status,
        unsupported: isDoorMissing(apiErr),
        deleted_id: null,
        error: apiErr.detail,
      };
    }
    return {
      ok: false,
      status: 0,
      unsupported: false,
      deleted_id: null,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export interface AdminRouteGuard {
  isAdminRouteLatched: (route: 'agencies' | 'roles') => boolean;
  canCallAdminRoutes: () => boolean;
  latchAdminRouteForbidden: (route: 'agencies' | 'roles') => void;
}

export async function fetchAgencies(
  request: ApiRequester,
  guard: AdminRouteGuard,
  opts?: { silent?: boolean }
): Promise<Array<Record<string, unknown>>> {
  if (guard.isAdminRouteLatched('agencies') || !guard.canCallAdminRoutes()) {
    return [];
  }
  try {
    const body = await request<unknown>('/v1/agencies', {
      method: 'GET',
      silent: opts?.silent,
    });
    if (Array.isArray(body)) return body as Array<Record<string, unknown>>;
    if (body && typeof body === 'object') {
      const obj = body as Record<string, unknown>;
      if (Array.isArray(obj.agencies)) return obj.agencies as Array<Record<string, unknown>>;
      if (Array.isArray(obj.items)) return obj.items as Array<Record<string, unknown>>;
    }
    return [];
  } catch (err) {
    const apiErr = asApiErrorLike(err);
    if (apiErr && apiErr.status === 403) {
      guard.latchAdminRouteForbidden('agencies');
      return [];
    }
    throw err;
  }
}

export async function fetchRoles(
  request: ApiRequester,
  guard: AdminRouteGuard,
  opts?: { silent?: boolean }
): Promise<Array<Record<string, unknown>>> {
  if (guard.isAdminRouteLatched('roles') || !guard.canCallAdminRoutes()) {
    return [];
  }
  try {
    const body = await request<unknown>('/v1/roles', {
      method: 'GET',
      silent: opts?.silent,
    });
    if (Array.isArray(body)) return body as Array<Record<string, unknown>>;
    if (body && typeof body === 'object') {
      const obj = body as Record<string, unknown>;
      if (Array.isArray(obj.roles)) return obj.roles as Array<Record<string, unknown>>;
      if (Array.isArray(obj.items)) return obj.items as Array<Record<string, unknown>>;
    }
    return [];
  } catch (err) {
    const apiErr = asApiErrorLike(err);
    if (apiErr && apiErr.status === 403) {
      guard.latchAdminRouteForbidden('roles');
      return [];
    }
    throw err;
  }
}
