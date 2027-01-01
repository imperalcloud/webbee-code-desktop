/**
 * Modular Conversations, Chat Messaging & Chat Projects Gateway API module
 * (`/v1/conversations/*`, `/v1/chat/*`).
 *
 * Extracted from `src/lib/api.ts` for clean domain boundaries while preserving
 * 100% contract compatibility with `ApiClient` and OpenAPI gates.
 */

import { getClientSurface } from '../../features/mobile/platform';
import { mergeServerConversationPins, type ServerConversationPin } from '../chatPins';
import type { AgentSessionThreadResult } from './agentsApi';
import type { ApiErrorLike, ApiRequester, IsDoorMissingFn } from './types';

function asApiError(err: unknown): (ApiErrorLike & { message: string }) | null {
  if (err && typeof err === 'object' && typeof (err as { status?: unknown }).status === 'number') {
    const e = err as { status: number; detail?: unknown; errorCode?: unknown; message?: unknown };
    return {
      status: e.status,
      detail: typeof e.detail === 'string' ? e.detail : '',
      errorCode: typeof e.errorCode === 'string' ? e.errorCode : undefined,
      message: typeof e.message === 'string' ? e.message : '',
    };
  }
  return null;
}

export interface SendChatMessageParams {
  text: string;
  conversation_id?: string;
  owner_id?: string;
  ext_id?: string;
  client_msg_id?: string;
  attachments?: unknown[];
  voice_mode?: 'off' | 'live';
}

export interface SendChatMessageResponse {
  ok: boolean;
  conversation_id?: string;
  message_id?: string;
  user_message_id?: string;
  assistant_message_id?: string;
  client_msg_id?: string | null;
  user_seq?: number | null;
  assistant_seq?: number | null;
  workflow_id?: string;
  surface?: string;
  owner_id?: string | null;
  acting_as?: string | null;
  ts?: unknown;
}

export interface PollChatTurnLiveResponse {
  assistant_message_id?: string;
  phase?: string;
  delta?: string;
  text?: string;
  done?: boolean;
  error?: string | null;
  cursor?: string;
}

export interface ConversationMessagesPageOptions {
  limit?: number;
  after_seq?: number;
  before_seq?: number;
  owner_id?: string | null;
  silent?: boolean;
}

export interface ConversationMessagesPageResult {
  messages: Array<Record<string, unknown>>;
  has_more: boolean;
  next_before_seq: number | null;
  last_seq: number | null;
}

export type GetAgentSessionThreadFn = (
  sessionId: string,
  opts?: { after_seq?: number; owner_id?: string | null; silent?: boolean }
) => Promise<AgentSessionThreadResult>;

export async function postCreateConversation(
  request: ApiRequester,
  title: string,
  _roomId?: string,
  projectId?: string | null
): Promise<Record<string, unknown>> {
  const cleanPid = typeof projectId === 'string' && projectId.trim() ? projectId.trim() : null;
  const body: Record<string, unknown> = { title, primary_surface: getClientSurface() };
  if (cleanPid) {
    body.project_id = cleanPid;
  }
  return request<Record<string, unknown>>('/v1/conversations', {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

export async function postSendChatMessage(
  request: ApiRequester,
  params: SendChatMessageParams
): Promise<SendChatMessageResponse> {
  const cleanText = String(params.text ?? '').trim();
  if (!cleanText) {
    throw new Error('Message text must not be empty');
  }
  const surface = getClientSurface();
  const body: Record<string, unknown> = {
    text: cleanText,
    surface,
  };
  const cid = typeof params.conversation_id === 'string' ? params.conversation_id.trim() : '';
  if (cid && /^[A-Za-z0-9_-]{1,128}$/.test(cid)) {
    body.conversation_id = cid;
  }
  const cmid = typeof params.client_msg_id === 'string' ? params.client_msg_id.trim() : '';
  if (cmid && /^[A-Za-z0-9_.:-]{1,128}$/.test(cmid)) {
    body.client_msg_id = cmid;
  }
  const oid = typeof params.owner_id === 'string' ? params.owner_id.trim() : '';
  const hasOwner = Boolean(oid && /^[A-Za-z0-9_-]{1,128}$/.test(oid));
  if (hasOwner) {
    body.owner_id = oid;
  }
  if (!hasOwner) {
    const eid = typeof params.ext_id === 'string' ? params.ext_id.trim() : '';
    if (eid && /^[A-Za-z0-9_.-]{1,128}$/.test(eid)) {
      body.ext_id = eid;
    }
    if (Array.isArray(params.attachments) && params.attachments.length > 0) {
      const validAtt = params.attachments
        .filter((a): a is Record<string, unknown> => Boolean(a && typeof a === 'object'))
        .slice(0, 20);
      if (validAtt.length > 0) {
        body.attachments = validAtt;
      }
    }
  }
  if (params.voice_mode === 'live' || params.voice_mode === 'off') {
    body.voice_mode = params.voice_mode;
  }

  try {
    return await request<SendChatMessageResponse>('/v1/chat/send', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  } catch (err) {
    const apiErr = asApiError(err);
    if (
      surface === 'ios' &&
      apiErr &&
      apiErr.status === 400 &&
      /surface/i.test(apiErr.detail || apiErr.message)
    ) {
      return request<SendChatMessageResponse>('/v1/chat/send', {
        method: 'POST',
        body: JSON.stringify({ ...body, surface: 'ios-phone' }),
      });
    }
    throw err;
  }
}

export async function fetchChatTurnLive(
  request: ApiRequester,
  assistantMessageId: string,
  after: string = '0-0'
): Promise<PollChatTurnLiveResponse> {
  const afterPattern = /^[0-9]{1,20}-[0-9]{1,10}$/;
  const cursor = after && afterPattern.test(after.trim()) ? after.trim() : '0-0';
  return request<PollChatTurnLiveResponse>(
    `/v1/chat/turn/${encodeURIComponent(assistantMessageId)}/live?after=${encodeURIComponent(cursor)}`
  );
}

export async function postStopChatTurn(
  request: ApiRequester,
  params?: {
    assistant_message_id?: string;
    workflow_id?: string;
    conversation_id?: string;
  }
): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>('/v1/chat/stop', {
    method: 'POST',
    body: JSON.stringify(params || {}),
  });
}

export async function fetchChatMessages(
  request: ApiRequester,
  limit: number = 50
): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>(
    `/v1/chat/messages?limit=${encodeURIComponent(String(limit))}`
  );
}

export async function fetchConversationMessagesPage(
  request: ApiRequester,
  getAgentSessionThread: GetAgentSessionThreadFn,
  conversationId: string,
  opts?: ConversationMessagesPageOptions
): Promise<ConversationMessagesPageResult> {
  const cid = conversationId.trim();
  if (!cid || !/^[A-Za-z0-9_-]{1,128}$/.test(cid)) {
    throw new Error('Invalid conversation_id');
  }
  const params = new URLSearchParams();
  const limit = Math.max(1, Math.min(500, Math.floor(opts?.limit ?? 200)));
  params.set('limit', String(limit));
  if (typeof opts?.after_seq === 'number' && opts.after_seq > 0) {
    params.set('after_seq', String(Math.floor(opts.after_seq)));
  }
  if (typeof opts?.before_seq === 'number' && opts.before_seq > 0) {
    params.set('before_seq', String(Math.floor(opts.before_seq)));
  }
  const oid = typeof opts?.owner_id === 'string' ? opts.owner_id.trim() : '';
  if (oid && /^[A-Za-z0-9_-]{1,128}$/.test(oid)) {
    params.set('owner_id', oid);
  }
  let raw: unknown;
  try {
    raw = await request<unknown>(
      `/v1/conversations/${encodeURIComponent(cid)}/messages?${params.toString()}`,
      { silent: opts?.silent }
    );
  } catch (err) {
    const apiErr = asApiError(err);
    if (apiErr && apiErr.status === 404 && /^(marathon|coding|mcp)-/i.test(cid)) {
      const thread = await getAgentSessionThread(cid, {
        after_seq: opts?.after_seq,
        owner_id: opts?.owner_id,
        silent: opts?.silent,
      });
      return {
        messages: thread.messages,
        has_more: false,
        next_before_seq: null,
        last_seq: typeof thread.last_seq === 'number' ? thread.last_seq : null,
      };
    }
    throw err;
  }
  if (Array.isArray(raw)) {
    return {
      messages: raw as Array<Record<string, unknown>>,
      has_more: false,
      next_before_seq: null,
      last_seq: null,
    };
  }
  if (raw && typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    const list = obj.messages ?? obj.items ?? obj.data;
    const topUsage =
      obj.session_usage && typeof obj.session_usage === 'object'
        ? (obj.session_usage as Record<string, unknown>)
        : obj.usage && typeof obj.usage === 'object'
          ? (obj.usage as Record<string, unknown>)
          : null;
    const messages = Array.isArray(list)
      ? !topUsage
        ? (list as Array<Record<string, unknown>>)
        : (list as Array<Record<string, unknown>>).map((m) => {
            if (!m || typeof m !== 'object') return m;
            const existingMeta =
              m.metadata && typeof m.metadata === 'object'
                ? { ...(m.metadata as Record<string, unknown>) }
                : {};
            if (!existingMeta.session_usage) {
              existingMeta.session_usage = topUsage;
            }
            return { ...m, metadata: existingMeta };
          })
      : [];
    if (Array.isArray(obj.pins)) {
      mergeServerConversationPins(cid, obj.pins as ServerConversationPin[]);
    }
    return {
      messages,
      has_more: Boolean(obj.has_more),
      next_before_seq: typeof obj.next_before_seq === 'number' ? obj.next_before_seq : null,
      last_seq: typeof obj.last_seq === 'number' ? obj.last_seq : null,
    };
  }
  return { messages: [], has_more: false, next_before_seq: null, last_seq: null };
}

export async function fetchConversationMessages(
  request: ApiRequester,
  getAgentSessionThread: GetAgentSessionThreadFn,
  conversationId: string,
  opts?: ConversationMessagesPageOptions
): Promise<Array<Record<string, unknown>>> {
  const page = await fetchConversationMessagesPage(
    request,
    getAgentSessionThread,
    conversationId,
    opts
  );
  return page.messages;
}

export async function patchRenameConversation(
  request: ApiRequester,
  conversationId: string,
  title: string
): Promise<unknown> {
  return request(`/v1/conversations/${encodeURIComponent(conversationId)}`, {
    method: 'PATCH',
    body: JSON.stringify({ title }),
  });
}

export async function patchUpdateConversation(
  request: ApiRequester,
  conversationId: string,
  patch: { title?: string; pinned?: boolean; archived?: boolean; project_id?: string | null }
): Promise<unknown> {
  const payload: Record<string, unknown> = {};
  if (patch.title !== undefined) payload.title = patch.title;
  if (patch.pinned !== undefined) payload.pinned = patch.pinned;
  if (patch.archived !== undefined) payload.archived = patch.archived;
  if (patch.project_id !== undefined) {
    payload.project_id = patch.project_id === null ? '' : patch.project_id;
  }
  return request(`/v1/conversations/${encodeURIComponent(conversationId)}`, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
}

export async function removeConversation(
  request: ApiRequester,
  conversationId: string,
  opts?: { force?: boolean }
): Promise<{ ok: boolean }> {
  const qs = opts?.force ? '?force=true' : '';
  await request(`/v1/conversations/${encodeURIComponent(conversationId)}${qs}`, {
    method: 'DELETE',
  });
  return { ok: true };
}

export async function postActivateConversation(
  request: ApiRequester,
  conversationId: string
): Promise<unknown> {
  return request(`/v1/conversations/${encodeURIComponent(conversationId)}/activate`, {
    method: 'POST',
  });
}

export async function fetchChatProjects(
  request: ApiRequester,
  isDoorMissing: IsDoorMissingFn,
  opts?: { include_archived?: boolean; silent?: boolean }
): Promise<{
  ok: boolean;
  status: number;
  unsupported: boolean;
  version: number;
  projects: Array<Record<string, unknown>>;
  error?: string | null;
}> {
  const qs = opts?.include_archived ? '?include_archived=true' : '?include_archived=false';
  try {
    const body = await request<Record<string, unknown>>(`/v1/chat/projects${qs}`, {
      method: 'GET',
      silent: opts?.silent,
    });
    const projects = Array.isArray(body?.projects)
      ? (body.projects as Array<Record<string, unknown>>)
      : Array.isArray(body)
        ? (body as Array<Record<string, unknown>>)
        : [];
    return {
      ok: true,
      status: 200,
      unsupported: false,
      version: typeof body?.version === 'number' ? body.version : 1,
      projects,
      error: null,
    };
  } catch (err) {
    const apiErr = asApiError(err);
    if (apiErr) {
      return {
        ok: false,
        status: apiErr.status,
        unsupported: isDoorMissing(apiErr),
        version: 0,
        projects: [],
        error: apiErr.detail,
      };
    }
    return {
      ok: false,
      status: 0,
      unsupported: false,
      version: 0,
      projects: [],
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function postCreateChatProject(
  request: ApiRequester,
  isDoorMissing: IsDoorMissingFn,
  input: {
    name: string;
    description?: string | null;
    icon?: string | null;
    color?: string | null;
  }
): Promise<{
  ok: boolean;
  status: number;
  unsupported: boolean;
  project: Record<string, unknown> | null;
  error?: string | null;
}> {
  const payload: Record<string, unknown> = { name: input.name.trim() };
  if (input.description !== undefined) payload.description = input.description;
  if (input.icon !== undefined) payload.icon = input.icon;
  if (input.color !== undefined) payload.color = input.color;
  try {
    const body = await request<Record<string, unknown>>('/v1/chat/projects', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    const proj =
      body && typeof body.project === 'object' && body.project !== null
        ? (body.project as Record<string, unknown>)
        : body;
    return { ok: true, status: 201, unsupported: false, project: proj, error: null };
  } catch (err) {
    const apiErr = asApiError(err);
    if (apiErr) {
      return {
        ok: false,
        status: apiErr.status,
        unsupported: isDoorMissing(apiErr),
        project: null,
        error: apiErr.detail,
      };
    }
    return {
      ok: false,
      status: 0,
      unsupported: false,
      project: null,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function patchUpdateChatProject(
  request: ApiRequester,
  isDoorMissing: IsDoorMissingFn,
  projectId: string,
  patch: {
    name?: string;
    description?: string | null;
    icon?: string | null;
    color?: string | null;
    archived?: boolean;
  }
): Promise<{
  ok: boolean;
  status: number;
  unsupported: boolean;
  project: Record<string, unknown> | null;
  error?: string | null;
}> {
  try {
    const body = await request<Record<string, unknown>>(
      `/v1/chat/projects/${encodeURIComponent(projectId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(patch),
      }
    );
    const proj =
      body && typeof body.project === 'object' && body.project !== null
        ? (body.project as Record<string, unknown>)
        : body;
    return { ok: true, status: 200, unsupported: false, project: proj, error: null };
  } catch (err) {
    const apiErr = asApiError(err);
    if (apiErr) {
      return {
        ok: false,
        status: apiErr.status,
        unsupported: isDoorMissing(apiErr),
        project: null,
        error: apiErr.detail,
      };
    }
    return {
      ok: false,
      status: 0,
      unsupported: false,
      project: null,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function removeChatProject(
  request: ApiRequester,
  isDoorMissing: IsDoorMissingFn,
  projectId: string
): Promise<{
  ok: boolean;
  status: number;
  unsupported: boolean;
  deleted_id: string | null;
  unassigned_conversations: number;
  error?: string | null;
}> {
  try {
    const body = await request<Record<string, unknown>>(
      `/v1/chat/projects/${encodeURIComponent(projectId)}`,
      {
        method: 'DELETE',
      }
    );
    return {
      ok: Boolean(body?.ok ?? true),
      status: 200,
      unsupported: false,
      deleted_id: typeof body?.deleted_id === 'string' ? body.deleted_id : projectId,
      unassigned_conversations:
        typeof body?.unassigned_conversations === 'number' ? body.unassigned_conversations : 0,
      error: null,
    };
  } catch (err) {
    const apiErr = asApiError(err);
    if (apiErr) {
      return {
        ok: false,
        status: apiErr.status,
        unsupported: isDoorMissing(apiErr),
        deleted_id: null,
        unassigned_conversations: 0,
        error: apiErr.detail,
      };
    }
    return {
      ok: false,
      status: 0,
      unsupported: false,
      deleted_id: null,
      unassigned_conversations: 0,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
