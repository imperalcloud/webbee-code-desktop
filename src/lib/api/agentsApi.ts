/**
 * Modular Agents, Sessions, Memory Policies & Orchestra Rooms Gateway API module
 * (`/v1/agent/sessions/*`, `/v1/agents*`, `/v1/tasks/active`).
 *
 * Extracted from `src/lib/api.ts` for clean domain boundaries while preserving
 * 100% contract compatibility with `ApiClient` and OpenAPI gates.
 */

import { getClientSurface } from '../../features/mobile/platform';
import { gatewayFetch } from '../bridge';
import { normalizeMemoryAccessPolicy, type MemoryAccessPolicy } from '../memoryAccessPolicy';
import type { ApiRequester } from './types';

export interface ActiveAgentSessionItem {
  id: string;
  slot_id: string;
  repo_key: string;
  title: string;
  kind?: string;
  status?: 'active' | 'idle' | 'stopped' | 'running' | 'completed' | 'paused';
  started?: string;
  terminal_online?: boolean;
}

export interface AgentSessionThreadResult {
  messages: Array<Record<string, unknown>>;
  working_model?: string;
  last_seq?: number;
  folded_seq?: number;
  owner_id?: string;
  usage?: Record<string, unknown> | null;
}

export interface RegisterAgentSessionInput {
  session_id?: string | null;
  project_id?: string | null;
  label?: string | null;
  surface?: string | null;
  slot?: string | null;
  device_id?: string | null;
  machine_id?: string | null;
  host?: string | null;
  device_name?: string | null;
  device_kind?: string | null;
  cwd?: string | null;
  repo_key?: string | null;
  goal?: string | null;
}

export interface RegisterAgentSessionResult {
  ok: boolean;
  session_id: string | null;
  project_id?: string | null;
  label?: string | null;
  registered: boolean;
}

export interface ActiveTaskItem {
  id: string;
  title: string;
  status: string;
  kind?: string;
  progress?: number | null;
  started_at?: string | number;
  detail?: string;
  session_id?: string;
  session_title?: string;
  project?: string;
}

export interface OrchestraHttpContext {
  baseUrl: string;
  composeTimeoutSignal: (callerSignal?: AbortSignal | null, timeoutMs?: number) => AbortSignal | undefined;
  timeoutMs: number;
}

function getErrorStatus(err: unknown): number {
  if (err && typeof err === 'object' && 'status' in err) {
    const n = Number((err as { status?: unknown }).status);
    return Number.isFinite(n) ? n : 0;
  }
  return 0;
}

export async function fetchActiveAgentSessions(
  request: ApiRequester,
  opts?: { silent?: boolean }
): Promise<ActiveAgentSessionItem[]> {
  const raw = await request<unknown>('/v1/agent/sessions/active', {
    silent: opts?.silent,
  });
  const items: Array<Record<string, unknown>> = Array.isArray(raw)
    ? (raw as Array<Record<string, unknown>>)
    : raw && typeof raw === 'object' && Array.isArray((raw as { sessions?: unknown }).sessions)
      ? (raw as { sessions: Array<Record<string, unknown>> }).sessions
      : [];
  const allowedStatuses = new Set(['active', 'idle', 'stopped', 'running', 'completed', 'paused']);
  return items
    .map((item) => {
      const id = String(item.session_id ?? item.id ?? '').trim();
      if (!id) return null;
      const slotId = String(item.slot ?? item.slot_id ?? '').trim();
      const kind = typeof item.kind === 'string' ? item.kind : undefined;
      const repoKey = String(item.repo_key ?? item.workspace ?? item.project ?? kind ?? '').trim();
      const rawTitle = String(item.title ?? item.name ?? '').trim();
      const title = rawTitle || (slotId ? `${kind || 'session'} · ${slotId}` : id);
      const rawStatus = typeof item.status === 'string' ? item.status.toLowerCase() : undefined;
      const status =
        rawStatus && allowedStatuses.has(rawStatus)
          ? (rawStatus as ActiveAgentSessionItem['status'])
          : undefined;
      return {
        id,
        slot_id: slotId,
        repo_key: repoKey,
        title,
        kind,
        status,
        started: typeof item.started === 'string' ? item.started : undefined,
        terminal_online: typeof item.terminal_online === 'boolean' ? item.terminal_online : undefined,
      };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null);
}

export async function fetchAgentSessionThread(
  request: ApiRequester,
  sessionId: string,
  opts?: {
    after_seq?: number;
    owner_id?: string | null;
    silent?: boolean;
  }
): Promise<AgentSessionThreadResult> {
  const sid = sessionId.trim();
  if (!sid || !/^[A-Za-z0-9_-]{1,128}$/.test(sid)) {
    throw new Error('Invalid session_id');
  }
  const params = new URLSearchParams();
  if (typeof opts?.after_seq === 'number' && opts.after_seq > 0) {
    params.set('after_seq', String(Math.floor(opts.after_seq)));
  }
  const oid = typeof opts?.owner_id === 'string' ? opts.owner_id.trim() : '';
  if (oid && /^[A-Za-z0-9_-]{1,128}$/.test(oid)) {
    params.set('owner_id', oid);
  }
  const qs = params.toString();
  const basePath = `/v1/agent/sessions/${encodeURIComponent(sid)}/thread`;
  const raw = await request<Record<string, unknown>>(
    qs ? `${basePath}?${qs}` : basePath,
    { silent: opts?.silent }
  );
  const workingModel =
    typeof raw?.working_model === 'string' && raw.working_model.trim()
      ? raw.working_model.trim()
      : undefined;
  const usage =
    raw?.usage && typeof raw.usage === 'object'
      ? (raw.usage as Record<string, unknown>)
      : null;
  const rawMessages = Array.isArray(raw?.messages) ? raw.messages : [];
  const messages = rawMessages
    .filter((m): m is Record<string, unknown> => Boolean(m && typeof m === 'object'))
    .map((m, idx) => {
      const seq = typeof m.seq === 'number' ? m.seq : undefined;
      const id =
        typeof m.id === 'string' && m.id.trim()
          ? m.id
          : seq !== undefined
            ? `${sid}_seq_${seq}`
            : `${sid}_msg_${idx}`;
      const existingMeta =
        m.metadata && typeof m.metadata === 'object'
          ? { ...(m.metadata as Record<string, unknown>) }
          : {};
      if (typeof m.kind === 'string' && m.kind.trim() && !existingMeta.kind) {
        existingMeta.kind = m.kind;
      }
      if (typeof m.actor_id === 'string' && m.actor_id.trim() && !existingMeta.actor_id) {
        existingMeta.actor_id = m.actor_id;
      }
      if (usage && !existingMeta.session_usage) {
        existingMeta.session_usage = usage;
      }
      return {
        ...m,
        id,
        role: typeof m.role === 'string' && m.role.trim() ? m.role : 'assistant',
        content: typeof m.content === 'string' ? m.content : String(m.text ?? ''),
        ...(workingModel && !m.model ? { model: workingModel } : {}),
        ...(Object.keys(existingMeta).length > 0 ? { metadata: existingMeta } : {}),
      };
    });
  return {
    messages,
    working_model: workingModel,
    last_seq: typeof raw?.last_seq === 'number' ? raw.last_seq : undefined,
    folded_seq: typeof raw?.folded_seq === 'number' ? raw.folded_seq : undefined,
    owner_id: typeof raw?.owner_id === 'string' ? raw.owner_id : undefined,
    usage,
  };
}

export async function postInjectAgentMessage(
  request: ApiRequester,
  sessionId: string,
  text: string,
  steerIid: string,
  files?: Array<{ file_id: string; name: string }>
): Promise<boolean> {
  const res = await request<{ ok?: boolean }>(
    `/v1/agent/sessions/${encodeURIComponent(sessionId)}/inject`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text,
        steer_iid: steerIid,
        ...(files && files.length ? { attachments: files.slice(0, 20) } : {}),
      }),
      silent: true,
    }
  );
  return Boolean(res?.ok);
}

export async function patchAgentSessionLabel(
  request: ApiRequester,
  sessionId: string,
  label: string
): Promise<{ ok: boolean; session_id: string; label: string; vault_synced?: boolean }> {
  const sid = sessionId.trim();
  if (!sid) {
    throw new Error('session_id is required');
  }
  const cleanLabel = label
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 64);
  if (!cleanLabel) {
    throw new Error('label must contain non-empty printable text');
  }
  const res = await request<{
    ok?: boolean;
    session_id?: string;
    label?: string;
    vault_synced?: boolean;
  }>(`/v1/agent/sessions/${encodeURIComponent(sid)}/label`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ label: cleanLabel }),
    silent: true,
  });
  return {
    ok: Boolean(res?.ok ?? true),
    session_id: typeof res?.session_id === 'string' && res.session_id.trim() ? res.session_id.trim() : sid,
    label: typeof res?.label === 'string' && res.label.trim() ? res.label.trim() : cleanLabel,
    ...(typeof res?.vault_synced === 'boolean' ? { vault_synced: res.vault_synced } : {}),
  };
}

export async function postAgentSessionMode(
  request: ApiRequester,
  sessionId: string,
  mode: string
): Promise<{ ok: boolean; session_id: string; mode: string }> {
  const sid = sessionId.trim();
  if (!sid) {
    throw new Error('session_id is required');
  }
  const cleanMode = mode.trim().toLowerCase();
  if (!cleanMode) {
    throw new Error('mode is required');
  }
  await request<Record<string, unknown>>(
    `/v1/agent/sessions/${encodeURIComponent(sid)}/mode`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: cleanMode }),
      silent: true,
    }
  );
  return { ok: true, session_id: sid, mode: cleanMode };
}

export async function postAgentSessionTier(
  request: ApiRequester,
  sessionId: string,
  tier: string
): Promise<{ ok: boolean; session_id: string; tier: string }> {
  const sid = sessionId.trim();
  if (!sid) {
    throw new Error('session_id is required');
  }
  const cleanTier = tier.trim().toLowerCase();
  await request<Record<string, unknown>>(
    `/v1/agent/sessions/${encodeURIComponent(sid)}/tier`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tier: cleanTier }),
      silent: true,
    }
  );
  return { ok: true, session_id: sid, tier: cleanTier };
}

export async function postRegisterAgentSession(
  request: ApiRequester,
  input: RegisterAgentSessionInput
): Promise<RegisterAgentSessionResult> {
  try {
    const payload: Record<string, unknown> = {
      surface: input.surface || getClientSurface(),
    };
    for (const k of [
      'session_id',
      'project_id',
      'label',
      'slot',
      'device_id',
      'machine_id',
      'host',
      'device_name',
      'device_kind',
      'cwd',
      'repo_key',
      'goal',
    ] as const) {
      const v = input[k];
      if (typeof v === 'string' && v.trim()) payload[k] = v.trim();
    }
    const res = await request<{
      session_id?: string;
      project_id?: string | null;
      label?: string | null;
      registered?: boolean;
    }>('/v1/agent/sessions/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      silent: true,
    });
    const sid = typeof res?.session_id === 'string' && res.session_id.trim() ? res.session_id.trim() : null;
    const requestedLabel = typeof input.label === 'string' && input.label.trim() ? input.label.trim() : null;
    const resolvedLabel =
      (typeof res?.label === 'string' && res.label.trim() ? res.label.trim() : null) || requestedLabel;
    return {
      ok: Boolean(sid),
      session_id: sid,
      project_id: typeof res?.project_id === 'string' ? res.project_id : null,
      label: resolvedLabel,
      registered: Boolean(res?.registered ?? sid),
    };
  } catch {
    return { ok: false, session_id: null, registered: false };
  }
}

export async function fetchAgentMemoryPolicy(
  request: ApiRequester,
  sessionId: string
): Promise<{ ok: boolean; policy: MemoryAccessPolicy; unsupported?: boolean; error?: string }> {
  const sid = encodeURIComponent(sessionId.trim());
  try {
    const res = await request<{
      memory_access?: unknown;
      policy?: unknown;
      mode?: unknown;
    }>(`/v1/agent/sessions/${sid}/memory-policy`, { silent: true });
    const raw = res?.memory_access ?? res?.policy ?? res;
    return {
      ok: true,
      policy: normalizeMemoryAccessPolicy(raw),
    };
  } catch (err) {
    const status = getErrorStatus(err);
    if ([404, 405, 501].includes(status)) {
      return {
        ok: false,
        policy: normalizeMemoryAccessPolicy(null),
        unsupported: true,
        error: err instanceof Error ? err.message : String(err),
      };
    }
    return {
      ok: false,
      policy: normalizeMemoryAccessPolicy(null),
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function patchAgentMemoryPolicy(
  request: ApiRequester,
  sessionId: string,
  policy: MemoryAccessPolicy
): Promise<{ ok: boolean; policy: MemoryAccessPolicy; unsupported?: boolean; error?: string }> {
  const sid = encodeURIComponent(sessionId.trim());
  const clean = normalizeMemoryAccessPolicy(policy);
  try {
    const res = await request<{
      memory_access?: unknown;
      policy?: unknown;
      mode?: unknown;
    }>(`/v1/agent/sessions/${sid}/memory-policy`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(clean),
    });
    const raw = res?.memory_access ?? res?.policy ?? res;
    return {
      ok: true,
      policy: normalizeMemoryAccessPolicy(raw),
    };
  } catch (err) {
    const status = getErrorStatus(err);
    if ([404, 405, 501].includes(status)) {
      return {
        ok: false,
        policy: clean,
        unsupported: true,
        error: err instanceof Error ? err.message : String(err),
      };
    }
    return {
      ok: false,
      policy: clean,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function postDropAgentMessage(
  request: ApiRequester,
  sessionId: string,
  steerIid: string
): Promise<boolean> {
  const res = await request<{ ok?: boolean }>(
    `/v1/agent/sessions/${encodeURIComponent(sessionId)}/drop`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ steer_iid: steerIid }),
      silent: true,
    }
  );
  return Boolean(res?.ok);
}

export async function fetchAgentsRoom(request: ApiRequester): Promise<unknown> {
  return request('/v1/agents');
}

export function parseActiveTasksResponse(raw: unknown): ActiveTaskItem[] {
  const list: Array<Record<string, unknown>> = Array.isArray(raw)
    ? (raw as Array<Record<string, unknown>>)
    : raw && typeof raw === 'object'
      ? Array.isArray((raw as { tasks?: unknown }).tasks)
        ? (raw as { tasks: Array<Record<string, unknown>> }).tasks
        : Array.isArray((raw as { items?: unknown }).items)
          ? (raw as { items: Array<Record<string, unknown>> }).items
          : []
      : [];
  return list
    .map((item) => {
      const id = String(item.id ?? item.task_id ?? item.workflow_id ?? '').trim();
      if (!id) return null;
      return {
        id,
        title: String(item.title ?? item.name ?? item.label ?? item.workflow_type ?? id).trim(),
        status: String(item.status ?? item.state ?? 'running').toLowerCase(),
        kind:
          typeof item.origin === 'string'
            ? item.origin
            : typeof item.kind === 'string'
              ? item.kind
              : typeof item.type === 'string'
                ? item.type
                : undefined,
        session_id: typeof item.session_id === 'string' ? item.session_id : undefined,
        session_title: typeof item.session_title === 'string' ? item.session_title : undefined,
        project:
          typeof item.project_name === 'string'
            ? item.project_name
            : typeof item.project === 'string'
              ? item.project
              : undefined,
        progress: typeof item.progress === 'number' ? item.progress : null,
        started_at:
          typeof item.started_at === 'string' || typeof item.started_at === 'number'
            ? item.started_at
            : typeof item.created_at === 'string' || typeof item.created_at === 'number'
              ? item.created_at
              : undefined,
        detail:
          typeof item.detail === 'string'
            ? item.detail
            : typeof item.message === 'string'
              ? item.message
              : undefined,
      };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null);
}

export async function fetchOrchestraRooms(ctx: OrchestraHttpContext): Promise<{
  status: number;
  ok: boolean;
  version: number;
  rooms: Array<Record<string, unknown>>;
  detail?: unknown;
  error?: string | null;
}> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  const response = await gatewayFetch(`${ctx.baseUrl}/v1/agents/rooms`, {
    method: 'GET',
    headers,
    signal: ctx.composeTimeoutSignal(undefined, ctx.timeoutMs),
  });
  const status = response.status;
  let body: Record<string, unknown> = {};
  try {
    body = (await response.json()) as Record<string, unknown>;
  } catch {
    body = {};
  }
  if (response.ok) {
    return {
      status,
      ok: Boolean(body.ok ?? true),
      version: Number(body.version ?? 0) || 0,
      rooms: Array.isArray(body.rooms) ? (body.rooms as Array<Record<string, unknown>>) : [],
      detail: body.detail,
      error: null,
    };
  }
  const detail = body.detail;
  const error =
    typeof detail === 'string' && detail.trim()
      ? detail.trim()
      : detail && typeof detail === 'object' && typeof (detail as Record<string, unknown>).message === 'string'
        ? String((detail as Record<string, unknown>).message)
        : typeof body.error === 'string' && body.error.trim()
          ? body.error.trim()
          : status === 502
            ? 'kernel did not respond (502)'
            : status === 403
              ? "a role is given with the user's own sign-in only (403)"
              : `HTTP ${status}`;
  return { status, ok: false, version: 0, rooms: [], detail, error };
}

export async function fetchOrchestraSessionRooms(
  ctx: OrchestraHttpContext,
  sessionId: string
): Promise<{
  status: number;
  ok: boolean;
  version: number;
  in: Array<Record<string, unknown>>;
  detail?: unknown;
  error?: string | null;
}> {
  const sid = (sessionId || '').trim();
  if (!sid) {
    return { status: 200, ok: true, version: 0, in: [], error: null };
  }
  const headers: Record<string, string> = { Accept: 'application/json' };
  const response = await gatewayFetch(
    `${ctx.baseUrl}/v1/agents/rooms/of/${encodeURIComponent(sid)}`,
    {
      method: 'GET',
      headers,
      signal: ctx.composeTimeoutSignal(undefined, ctx.timeoutMs),
    }
  );
  const status = response.status;
  let body: Record<string, unknown> = {};
  try {
    body = (await response.json()) as Record<string, unknown>;
  } catch {
    body = {};
  }
  if (response.ok) {
    return {
      status,
      ok: Boolean(body.ok ?? true),
      version: Number(body.version ?? 0) || 0,
      in: Array.isArray(body.in) ? (body.in as Array<Record<string, unknown>>) : [],
      detail: body.detail,
      error: null,
    };
  }
  const detail = body.detail;
  const error =
    typeof detail === 'string' && detail.trim()
      ? detail.trim()
      : detail && typeof detail === 'object' && typeof (detail as Record<string, unknown>).message === 'string'
        ? String((detail as Record<string, unknown>).message)
        : typeof body.error === 'string' && body.error.trim()
          ? body.error.trim()
          : status === 502
            ? 'kernel did not respond (502)'
            : status === 403
              ? "a role is given with the user's own sign-in only (403)"
              : `HTTP ${status}`;
  return { status, ok: false, version: 0, in: [], detail, error };
}

export async function postActOrchestraRoom(
  ctx: OrchestraHttpContext,
  params: {
    op: 'open' | 'join' | 'leave' | 'order';
    room: string;
    version: number;
    name?: string;
    goal?: string;
    board?: string;
    session?: string;
    role?: string;
    order?: string[];
  }
): Promise<{
  status: number;
  ok: boolean;
  version: number;
  rooms: Array<Record<string, unknown>>;
  conflict: boolean;
  detail?: unknown;
  error?: string | null;
}> {
  const body: Record<string, unknown> = {
    op: params.op,
    room: params.room,
    version: Math.trunc(params.version),
  };
  if (params.name !== undefined) body.name = params.name;
  if (params.goal !== undefined) body.goal = params.goal;
  if (params.board !== undefined) body.board = params.board;
  if (params.session !== undefined) body.session = params.session;
  if (params.role !== undefined) body.role = params.role;
  if (params.order !== undefined) body.order = params.order;

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
  const response = await gatewayFetch(`${ctx.baseUrl}/v1/agents/rooms/act`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal: ctx.composeTimeoutSignal(undefined, ctx.timeoutMs),
  });
  const status = response.status;
  let respBody: Record<string, unknown> = {};
  try {
    respBody = (await response.json()) as Record<string, unknown>;
  } catch {
    respBody = {};
  }
  const detail = respBody.detail;
  const detailObj = detail && typeof detail === 'object' ? (detail as Record<string, unknown>) : null;
  if (response.ok) {
    return {
      status,
      ok: Boolean(respBody.ok ?? true),
      version: Number(respBody.version ?? 0) || 0,
      rooms: Array.isArray(respBody.rooms)
        ? (respBody.rooms as Array<Record<string, unknown>>)
        : [],
      conflict: false,
      detail,
      error: null,
    };
  }
  const conflict = status === 409 || Boolean(detailObj?.conflict);
  const conflictVersion = Number(detailObj?.version ?? respBody.version ?? 0) || 0;
  const conflictRooms = Array.isArray(detailObj?.rooms)
    ? (detailObj.rooms as Array<Record<string, unknown>>)
    : Array.isArray(respBody.rooms)
      ? (respBody.rooms as Array<Record<string, unknown>>)
      : [];
  const error =
    typeof detail === 'string' && detail.trim()
      ? detail.trim()
      : detailObj && typeof detailObj.message === 'string' && detailObj.message.trim()
        ? detailObj.message.trim()
        : detailObj && typeof detailObj.error === 'string' && detailObj.error.trim()
          ? detailObj.error.trim()
          : typeof respBody.error === 'string' && respBody.error.trim()
            ? respBody.error.trim()
            : status === 409
              ? 'version conflict (409)'
              : status === 502
                ? 'kernel did not respond (502)'
                : status === 403
                  ? "a role is given with the user's own sign-in only (403)"
                  : `HTTP ${status}`;
  return {
    status,
    ok: false,
    version: conflictVersion,
    rooms: conflictRooms,
    conflict,
    detail,
    error,
  };
}
