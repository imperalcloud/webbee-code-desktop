/**
 * Local-First SQLite Store TypeScript bridge & Zero-Trust per-user cache client.
 *
 * In Tauri desktop/mobile runtime, every call routes directly to the Rust
 * per-user WAL SQLite database (`src-tauri/src/local_db.rs`).
 * In browser preview or Vitest environments, an identical in-memory per-user
 * store provides 0 ms hydration, draft promotion, optimistic message dedup,
 * outbox persistence, and Zero-Trust wipe parity.
 */

import type { ConversationInfo, ConversationMessage } from '@imperal/ui-kit/work';
import { invokeCommand, isTauriEnvironment } from './bridge';

// ---------------------------------------------------------------------------
// 1:1 Mirror of Rust serde structs in src-tauri/src/local_db.rs
// ---------------------------------------------------------------------------

export interface LocalConversation {
  id: string;
  owner_id: string;
  project_id?: string | null;
  title: string;
  title_generated: boolean;
  kind: string;
  primary_surface: string;
  pinned: boolean;
  archived: boolean;
  message_count: number;
  preview: string;
  last_seq: number;
  local_read_seq: number;
  unread_count: number;
  updated_at: string;
  created_at: string;
  is_draft: boolean;
  access_json?: string | null;
  raw_json?: string | null;
}

export interface LocalMessage {
  id: string;
  client_msg_id?: string | null;
  conversation_id: string;
  owner_id: string;
  seq: number;
  role: string;
  content: string;
  status: string;
  type: string;
  surface: string;
  actor_id: string;
  attachments_json?: string | null;
  meta_json?: string | null;
  ts: string;
  optimistic_state?: string | null;
  raw_json?: string | null;
}

export interface LocalOutboxEntry {
  client_msg_id: string;
  conversation_id: string;
  owner_id: string;
  kind: string;
  payload_json: string;
  status: string;
  attempts: number;
  last_error?: string | null;
  created_at: string;
  updated_at: string;
}

export interface LocalProjectRow {
  id: string;
  owner_id: string;
  name: string;
  is_shared: boolean;
  archived: boolean;
  updated_at: string;
  data_json: string;
}

export interface LocalSharedRow {
  id: string;
  resource_type: string;
  resource_id: string;
  owner_id: string;
  status: string;
  updated_at: string;
  data_json: string;
}

export interface LocalAgentRow {
  id: string;
  session_id: string;
  owner_id: string;
  project_id?: string | null;
  category: string;
  updated_at: string;
  data_json: string;
}

export interface LocalFileMetaRow {
  id: string;
  scope_key: string;
  project_id?: string | null;
  owner_id: string;
  name: string;
  updated_at: string;
  data_json: string;
}

export interface LocalAppCacheRow {
  id: string;
  bucket: string;
  updated_at: string;
  data_json: string;
}

export interface LocalSyncCursor {
  scope_key: string;
  last_seq: number;
  last_event_id: string;
  updated_at: string;
}

export interface LocalMessageBounds {
  count: number;
  min_seq: number;
  max_seq: number;
}

export interface LocalMessageSearchHit {
  message_id: string;
  conversation_id: string;
  role: string;
  content: string;
  snippet: string;
  ts: string;
  rank: number;
}

export interface LocalKvEntry {
  key: string;
  value_json: string;
  updated_at: string;
}

export interface LocalBalanceSnapshot {
  balance_tokens: number;
  ledger_seq: number;
  plan?: string;
  plan_status?: string;
  currency?: string;
  raw_json?: string | null;
  updated_at?: string;
}

export interface MediaCacheStatus {
  entry_count: number;
  total_bytes: number;
  quota_bytes: number;
  paused: boolean;
}

export interface MediaPrefetchSummary {
  requested: number;
  cached_hits: number;
  fetched: number;
  skipped_paused: number;
  failed: number;
}

export interface LocalBootstrapSnapshot {
  user_id: string;
  schema_version: number;
  conversations: LocalConversation[];
  projects: LocalProjectRow[];
  shared_with_me: LocalSharedRow[];
  agents: LocalAgentRow[];
  files_meta: LocalFileMetaRow[];
  installed_apps: LocalAppCacheRow[];
  marketplace_apps: LocalAppCacheRow[];
  outbox: LocalOutboxEntry[];
  sync_cursors: LocalSyncCursor[];
  balance_snapshot?: LocalBalanceSnapshot | null;
}

export interface HydratedConversationMessage extends ConversationMessage {
  seq?: number;
  client_msg_id?: string | null;
  optimistic_state?: 'sending' | 'queued' | 'failed' | null;
  owner_id?: string;
  actor_id?: string;
  status?: string;
  type?: string;
}

// ---------------------------------------------------------------------------
// ID generators (Realtime Chat Sync v1)
// ---------------------------------------------------------------------------

function randomToken(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  const rnd = Math.random().toString(36).slice(2, 12);
  return `${Date.now().toString(36)}-${rnd}`;
}

export function makeDraftConversationId(): string {
  return `draft-${randomToken()}`;
}

export function isDraftConversationId(id: string | null | undefined): boolean {
  return typeof id === 'string' && id.trim().startsWith('draft-');
}

export function makeClientMsgId(): string {
  return `cm-${randomToken()}`;
}

// ---------------------------------------------------------------------------
// Converters: Local SQLite <-> UI ConversationInfo / ConversationMessage
// ---------------------------------------------------------------------------

function safeJsonParse<T>(raw: string | null | undefined): T | undefined {
  if (!raw || !raw.trim()) return undefined;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return undefined;
  }
}

export function localConversationToUi(row: LocalConversation): ConversationInfo & {
  owner_id?: string;
  owner_label?: string;
  my_role?: string;
  my_right?: string;
  via?: string;
  share_id?: string;
  created_by?: string;
  author_id?: string;
  author_label?: string;
  is_running?: boolean;
  active_run?: Record<string, unknown> | null;
  last_seq?: number;
  local_read_seq?: number;
  unread_count?: number;
  is_draft?: boolean;
  access?: Record<string, unknown>;
} {
  const raw = safeJsonParse<Record<string, unknown>>(row.raw_json) ?? {};
  const access =
    safeJsonParse<Record<string, unknown>>(row.access_json) ??
    (raw.access && typeof raw.access === 'object' && !Array.isArray(raw.access)
      ? (raw.access as Record<string, unknown>)
      : undefined);
  const shareSummary =
    (raw.share_summary as ConversationInfo['share_summary'] | undefined) ?? undefined;
  const accessOwner = typeof access?.owner_id === 'string' ? access.owner_id.trim() : '';
  const rawOwner = typeof raw.owner_id === 'string' ? raw.owner_id.trim() : '';
  const ownerId =
    accessOwner ||
    rawOwner ||
    row.owner_id ||
    undefined;
  const activeRun =
    raw.active_run && typeof raw.active_run === 'object' && !Array.isArray(raw.active_run)
      ? (raw.active_run as Record<string, unknown>)
      : undefined;
  return {
    id: row.id,
    title: row.title || (typeof raw.title === 'string' ? raw.title : ''),
    room_id: typeof raw.room_id === 'string' ? raw.room_id : 'general',
    room_name: typeof raw.room_name === 'string' ? raw.room_name : 'General',
    surface: row.primary_surface || (typeof raw.surface === 'string' ? raw.surface : 'desktop'),
    updated_at: row.updated_at,
    message_count: row.message_count,
    last_message_preview: row.preview,
    status: typeof raw.status === 'string' ? raw.status : undefined,
    pinned: row.pinned,
    archived: row.archived,
    project_id: row.project_id ?? null,
    share_summary: shareSummary,
    owner_id: ownerId,
    owner_label:
      (typeof raw.owner_label === 'string' && raw.owner_label) ||
      (typeof access?.owner_label === 'string' ? access.owner_label : undefined),
    my_role:
      (typeof raw.my_role === 'string' && raw.my_role) ||
      (typeof access?.role === 'string' ? access.role : undefined),
    my_right:
      (typeof raw.my_right === 'string' && raw.my_right) ||
      (typeof access?.right === 'string' ? access.right : undefined),
    via:
      (typeof raw.via === 'string' && raw.via) ||
      (typeof access?.via === 'string' ? access.via : undefined),
    share_id:
      (typeof raw.share_id === 'string' && raw.share_id) ||
      (typeof access?.share_id === 'string' ? access.share_id : undefined),
    created_by: typeof raw.created_by === 'string' && raw.created_by ? raw.created_by : undefined,
    author_id: typeof raw.author_id === 'string' && raw.author_id ? raw.author_id : undefined,
    author_label:
      (typeof raw.author_label === 'string' && raw.author_label) ||
      (typeof access?.author_label === 'string' ? access.author_label : undefined),
    is_running: typeof raw.is_running === 'boolean' ? raw.is_running : undefined,
    active_run: activeRun,
    last_seq: row.last_seq,
    local_read_seq: row.local_read_seq,
    unread_count: row.unread_count,
    is_draft: row.is_draft,
    access,
  };
}

export function uiConversationToLocal(
  conv: ConversationInfo & {
    owner_id?: string;
    title_generated?: boolean;
    kind?: string;
    primary_surface?: string;
    last_seq?: number;
    local_read_seq?: number;
    unread_count?: number;
    created_at?: string;
    is_draft?: boolean;
    access?: unknown;
  },
  defaultOwnerId = ''
): LocalConversation {
  const now = new Date().toISOString();
  const updatedAt = conv.updated_at || now;
  const createdAt = conv.created_at || updatedAt;
  const msgCount = Number.isFinite(conv.message_count) ? Number(conv.message_count) : 0;
  const lastSeq = Number.isFinite(conv.last_seq) ? Number(conv.last_seq) : msgCount;
  const accessRec =
    conv.access && typeof conv.access === 'object' && !Array.isArray(conv.access)
      ? (conv.access as Record<string, unknown>)
      : null;
  const accessOwner = typeof accessRec?.owner_id === 'string' ? accessRec.owner_id.trim() : '';
  const resolvedOwner = (accessOwner || conv.owner_id || defaultOwnerId || '').trim();
  return {
    id: conv.id,
    owner_id: resolvedOwner,
    project_id: conv.project_id ?? null,
    title: conv.title || '',
    title_generated: Boolean(conv.title_generated),
    kind: conv.kind || 'chat',
    primary_surface: conv.primary_surface || conv.surface || 'desktop',
    pinned: Boolean(conv.pinned),
    archived: Boolean(conv.archived),
    message_count: msgCount,
    preview: conv.last_message_preview || '',
    last_seq: lastSeq,
    local_read_seq: Number.isFinite(conv.local_read_seq) ? Number(conv.local_read_seq) : 0,
    unread_count: Number.isFinite(conv.unread_count) ? Number(conv.unread_count) : 0,
    updated_at: updatedAt,
    created_at: createdAt,
    is_draft: Boolean(conv.is_draft || isDraftConversationId(conv.id)),
    access_json: conv.access ? JSON.stringify(conv.access) : null,
    raw_json: JSON.stringify(conv),
  };
}

export function localMessageToUi(row: LocalMessage): HydratedConversationMessage {
  const attachments = safeJsonParse<ConversationMessage['attachments']>(row.attachments_json);
  const metadata = safeJsonParse<Record<string, unknown>>(row.meta_json);
  const raw = safeJsonParse<Record<string, unknown>>(row.raw_json);
  const optState =
    row.optimistic_state === 'sending' ||
    row.optimistic_state === 'queued' ||
    row.optimistic_state === 'failed'
      ? row.optimistic_state
      : null;
  return {
    id: row.id,
    role: row.role,
    content: row.content,
    created_at: row.ts,
    surface: row.surface || undefined,
    model: typeof raw?.model === 'string' ? raw.model : undefined,
    next_steps: Array.isArray(raw?.next_steps) ? (raw.next_steps as string[]) : undefined,
    suggestions: Array.isArray(raw?.suggestions) ? (raw.suggestions as string[]) : undefined,
    attachments,
    metadata,
    raw,
    seq: row.seq > 0 ? row.seq : undefined,
    client_msg_id: row.client_msg_id ?? null,
    optimistic_state: optState,
    owner_id: row.owner_id || undefined,
    actor_id: row.actor_id || undefined,
    status: row.status || undefined,
    type: row.type || undefined,
  };
}

export function uiMessageToLocal(
  msg: HydratedConversationMessage,
  conversationId: string,
  defaultOwnerId = ''
): LocalMessage {
  const rawRec = (msg.raw && typeof msg.raw === 'object' ? msg.raw : {}) as Record<string, unknown>;
  const seqCandidate =
    typeof msg.seq === 'number'
      ? msg.seq
      : typeof rawRec.seq === 'number'
        ? rawRec.seq
        : 0;
  const cmid =
    (typeof msg.client_msg_id === 'string' && msg.client_msg_id.trim()) ||
    (typeof rawRec.client_msg_id === 'string' && rawRec.client_msg_id.trim()) ||
    null;
  const ts =
    msg.created_at ||
    (typeof rawRec.ts === 'string' && rawRec.ts) ||
    new Date().toISOString();
  return {
    id: msg.id,
    client_msg_id: cmid,
    conversation_id: conversationId,
    owner_id: (msg.owner_id || (typeof rawRec.owner_id === 'string' ? rawRec.owner_id : defaultOwnerId) || '').trim(),
    seq: Number.isFinite(seqCandidate) ? Math.max(0, Math.floor(seqCandidate)) : 0,
    role: msg.role || 'assistant',
    content: msg.content || '',
    status: msg.status || (msg.optimistic_state ? msg.optimistic_state : 'delivered'),
    type: msg.type || (typeof rawRec.type === 'string' ? rawRec.type : 'message'),
    surface: msg.surface || (typeof rawRec.surface === 'string' ? rawRec.surface : 'desktop'),
    actor_id: msg.actor_id || (typeof rawRec.sender_id === 'string' ? rawRec.sender_id : ''),
    attachments_json: msg.attachments ? JSON.stringify(msg.attachments) : null,
    meta_json: msg.metadata ? JSON.stringify(msg.metadata) : null,
    ts,
    optimistic_state: msg.optimistic_state ?? null,
    raw_json: msg.raw ? JSON.stringify(msg.raw) : null,
  };
}

/**
 * Deduplicate and order messages by canonical `id` and `client_msg_id` (optimistic reconciliation).
 * Server-confirmed messages replace optimistic rows that share the same `client_msg_id` in place.
 */
export function mergeMessagesDeduplicated(
  existing: HydratedConversationMessage[],
  incoming: HydratedConversationMessage[]
): HydratedConversationMessage[] {
  const byId = new Map<string, HydratedConversationMessage>();
  const clientMsgIndex = new Map<string, string>();

  const ingest = (m: HydratedConversationMessage) => {
    if (!m || !m.id) return;
    const cmid = typeof m.client_msg_id === 'string' ? m.client_msg_id.trim() : '';
    if (cmid) {
      const prevId = clientMsgIndex.get(cmid);
      if (prevId && prevId !== m.id) {
        const prev = byId.get(prevId);
        // Replace optimistic/temp row with confirmed server row (or merge fields)
        if (prev && (prev.optimistic_state || prevId.startsWith('opt-') || prevId.startsWith('local-'))) {
          byId.delete(prevId);
        }
      }
      clientMsgIndex.set(cmid, m.id);
    }
    const prevSame = byId.get(m.id);
    if (prevSame) {
      byId.set(m.id, {
        ...prevSame,
        ...m,
        content: m.content || prevSame.content,
        seq: (m.seq && m.seq > 0) ? m.seq : prevSame.seq,
        optimistic_state: m.optimistic_state !== undefined ? m.optimistic_state : prevSame.optimistic_state,
      });
    } else {
      byId.set(m.id, m);
    }
  };

  for (const m of existing) ingest(m);
  for (const m of incoming) ingest(m);

  return Array.from(byId.values()).sort((a, b) => {
    const seqA = typeof a.seq === 'number' && a.seq > 0 ? a.seq : Number.MAX_SAFE_INTEGER;
    const seqB = typeof b.seq === 'number' && b.seq > 0 ? b.seq : Number.MAX_SAFE_INTEGER;
    if (seqA !== seqB) return seqA - seqB;
    const ta = a.created_at || '';
    const tb = b.created_at || '';
    if (ta !== tb) return ta < tb ? -1 : 1;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

// ---------------------------------------------------------------------------
// Zero-Trust In-Memory Per-User Store (Browser Preview & Vitest Parity)
// ---------------------------------------------------------------------------

interface MemoryUserStore {
  conversations: Map<string, LocalConversation>;
  messages: Map<string, LocalMessage[]>;
  outbox: Map<string, LocalOutboxEntry>;
  projects: LocalProjectRow[];
  sharedWithMe: LocalSharedRow[];
  agents: LocalAgentRow[];
  filesMeta: Map<string, LocalFileMetaRow[]>;
  appsCache: Map<string, LocalAppCacheRow[]>;
  syncCursors: Map<string, LocalSyncCursor>;
  kvState: Map<string, LocalKvEntry>;
  balanceSnapshot: LocalBalanceSnapshot | null;
  mediaCachePaused: boolean;
}

const memoryStoresByUser = new Map<string, MemoryUserStore>();
let activeFallbackUserId: string | null = null;

export function setLocalDbFallbackUserId(userId: string | null): void {
  const clean = typeof userId === 'string' ? userId.trim() : '';
  activeFallbackUserId = clean || null;
}

export function getLocalDbFallbackUserId(): string | null {
  return activeFallbackUserId;
}

function getMemoryStore(userId?: string | null): MemoryUserStore {
  const uid = (userId ?? activeFallbackUserId ?? 'anonymous').trim() || 'anonymous';
  let store = memoryStoresByUser.get(uid);
  if (!store) {
    store = {
      conversations: new Map(),
      messages: new Map(),
      outbox: new Map(),
      projects: [],
      sharedWithMe: [],
      agents: [],
      filesMeta: new Map(),
      appsCache: new Map(),
      syncCursors: new Map(),
      kvState: new Map(),
      balanceSnapshot: null,
      mediaCachePaused: false,
    };
    memoryStoresByUser.set(uid, store);
  }
  return store;
}

function nowIso(): string {
  return new Date().toISOString();
}

function memSortConversations(list: LocalConversation[]): LocalConversation[] {
  return [...list].sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    if (a.updated_at !== b.updated_at) return a.updated_at > b.updated_at ? -1 : 1;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

function memUpsertMessage(store: MemoryUserStore, msg: LocalMessage): void {
  const list = store.messages.get(msg.conversation_id) ?? [];
  const next = [...list];
  const cmid = msg.client_msg_id?.trim() || '';
  if (cmid) {
    const idxByClient = next.findIndex(
      (m) => m.client_msg_id === cmid && m.id !== msg.id
    );
    if (idxByClient >= 0) {
      next.splice(idxByClient, 1);
    }
  }
  const idxById = next.findIndex((m) => m.id === msg.id);
  if (idxById >= 0) {
    next[idxById] = {
      ...next[idxById],
      ...msg,
      seq: msg.seq > 0 ? msg.seq : next[idxById].seq,
    };
  } else {
    next.push(msg);
  }
  next.sort((a, b) => {
    const sa = a.seq > 0 ? a.seq : Number.MAX_SAFE_INTEGER;
    const sb = b.seq > 0 ? b.seq : Number.MAX_SAFE_INTEGER;
    if (sa !== sb) return sa - sb;
    if (a.ts !== b.ts) return a.ts < b.ts ? -1 : 1;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
  store.messages.set(msg.conversation_id, next);
}

function memApplyConversationEvent(
  store: MemoryUserStore,
  eventName: string,
  data: Record<string, unknown>,
  activeConversationId?: string | null,
  eventId?: string | null
): boolean {
  const now = nowIso();
  const str = (obj: Record<string, unknown> | undefined, k: string): string => {
    const v = obj?.[k];
    return typeof v === 'string' ? v.trim() : '';
  };

  let changed = false;

  if (eventName === 'conversation.created') {
    const snap =
      data.conversation && typeof data.conversation === 'object'
        ? (data.conversation as Record<string, unknown>)
        : data;
    const cid = str(snap, 'id') || str(data, 'conversation_id');
    if (cid) {
      const existing = store.conversations.get(cid);
      const ownerId = str(snap, 'owner_id') || str(data, 'owner_id') || activeFallbackUserId || '';
      const updatedAt = str(snap, 'updated_at') || now;
      store.conversations.set(cid, {
        id: cid,
        owner_id: ownerId,
        project_id: typeof snap.project_id === 'string' && snap.project_id.trim() ? snap.project_id.trim() : null,
        title: str(snap, 'title'),
        title_generated: Boolean(snap.title_generated),
        kind: str(snap, 'kind') || 'chat',
        primary_surface: str(snap, 'primary_surface') || str(data, 'surface') || 'web',
        pinned: Boolean(snap.pinned),
        archived: Boolean(snap.archived),
        message_count: typeof snap.message_count === 'number' ? snap.message_count : existing?.message_count ?? 0,
        preview: str(snap, 'last_message_preview') || str(snap, 'preview') || existing?.preview || '',
        last_seq: typeof snap.last_seq === 'number' ? snap.last_seq : existing?.last_seq ?? 0,
        local_read_seq: existing?.local_read_seq ?? 0,
        unread_count: existing?.unread_count ?? 0,
        updated_at: updatedAt,
        created_at: str(snap, 'created_at') || updatedAt,
        is_draft: false,
        access_json: existing?.access_json ?? null,
        raw_json: JSON.stringify(snap),
      });
      changed = true;
    }
  } else if (eventName === 'conversation.updated') {
    const cid = str(data, 'conversation_id') || str(data, 'id');
    const patch =
      data.patch && typeof data.patch === 'object'
        ? (data.patch as Record<string, unknown>)
        : null;
    const snap =
      data.conversation && typeof data.conversation === 'object'
        ? (data.conversation as Record<string, unknown>)
        : null;
    if (cid) {
      let cur = store.conversations.get(cid);
      if (!cur && snap) {
        memApplyConversationEvent(store, 'conversation.created', { conversation: snap, owner_id: data.owner_id });
        cur = store.conversations.get(cid);
      }
      if (cur && patch) {
        const next: LocalConversation = { ...cur };
        if (typeof patch.title === 'string') next.title = patch.title;
        if (typeof patch.title_generated === 'boolean') next.title_generated = patch.title_generated;
        if (typeof patch.pinned === 'boolean') next.pinned = patch.pinned;
        if (typeof patch.archived === 'boolean') next.archived = patch.archived;
        if ('project_id' in patch) {
          next.project_id =
            typeof patch.project_id === 'string' && patch.project_id.trim()
              ? patch.project_id.trim()
              : null;
        }
        if (typeof patch.updated_at === 'string' && patch.updated_at.trim()) {
          next.updated_at = patch.updated_at.trim();
        } else {
          next.updated_at = now;
        }
        store.conversations.set(cid, next);
        changed = true;
      }
    }
  } else if (eventName === 'conversation.deleted' || eventName === 'access_revoked') {
    const cid = str(data, 'conversation_id') || str(data, 'id');
    if (cid) {
      const existed = store.conversations.delete(cid);
      store.messages.delete(cid);
      for (const [k, v] of store.outbox.entries()) {
        if (v.conversation_id === cid) store.outbox.delete(k);
      }
      store.syncCursors.delete(`conv:${cid}`);
      if (eventName === 'access_revoked') {
        store.sharedWithMe = store.sharedWithMe.filter(
          (r) => !(r.resource_type.toLowerCase() === 'conversation' && r.resource_id === cid)
        );
      }
      changed = existed || eventName === 'access_revoked';
    }
  } else if (eventName === 'conversation.activated') {
    const cid = str(data, 'conversation_id');
    const cur = cid ? store.conversations.get(cid) : undefined;
    if (cur) {
      const surf = str(data, 'surface');
      store.conversations.set(cid, {
        ...cur,
        primary_surface: surf || cur.primary_surface,
        updated_at: now,
      });
      changed = true;
    }
  } else if (eventName === 'conversation.message_created' || eventName === 'user_message') {
    const cid = str(data, 'conversation_id');
    if (cid) {
      const id = str(data, 'id') || str(data, 'user_message_id') || `msg-${now}`;
      const seq =
        typeof data.seq === 'number'
          ? data.seq
          : typeof data.user_seq === 'number'
            ? data.user_seq
            : 0;
      const content =
        typeof data.content === 'string' && data.content.length > 0
          ? data.content
          : typeof data.text === 'string'
            ? data.text
            : str(data, 'preview');
      const cmid = str(data, 'client_msg_id') || null;
      const ts = str(data, 'ts') || str(data, 'updated_at') || now;
      const surface = str(data, 'surface') || 'web';
      const senderId = str(data, 'sender_id') || str(data, 'actor_id');
      const ownerId = str(data, 'owner_id') || activeFallbackUserId || '';
      const rawMetaObj =
        data.metadata && typeof data.metadata === 'object' && !Array.isArray(data.metadata)
          ? { ...(data.metadata as Record<string, unknown>) }
          : data.meta && typeof data.meta === 'object' && !Array.isArray(data.meta)
            ? { ...(data.meta as Record<string, unknown>) }
            : {};
      if (!rawMetaObj.kind && str(data, 'kind')) rawMetaObj.kind = str(data, 'kind');
      if (!rawMetaObj.actor_label && str(data, 'actor_label')) {
        rawMetaObj.actor_label = str(data, 'actor_label');
      }
      if (!rawMetaObj.actor_id && senderId) rawMetaObj.actor_id = senderId;
      if (!rawMetaObj.surface && str(data, 'surface')) rawMetaObj.surface = str(data, 'surface');
      const metaJson = Object.keys(rawMetaObj).length > 0 ? JSON.stringify(rawMetaObj) : null;
      memUpsertMessage(store, {
        id,
        client_msg_id: cmid,
        conversation_id: cid,
        owner_id: ownerId,
        seq,
        role: str(data, 'role') || 'user',
        content,
        status: 'delivered',
        type: 'message',
        surface,
        actor_id: senderId,
        attachments_json: Array.isArray(data.attachments) ? JSON.stringify(data.attachments) : null,
        meta_json: metaJson,
        ts,
        optimistic_state: null,
        raw_json: JSON.stringify(data),
      });
      if (cmid) store.outbox.delete(cmid);
      const cur = store.conversations.get(cid);
      if (cur) {
        const preview = str(data, 'preview') || content.slice(0, 140);
        const nextSeq = Math.max(cur.last_seq, seq);
        const isActive = activeConversationId === cid;
        const unread = isActive
          ? 0
          : nextSeq > cur.local_read_seq
            ? Math.max(cur.unread_count + 1, nextSeq - cur.local_read_seq)
            : cur.unread_count + 1;
        store.conversations.set(cid, {
          ...cur,
          preview: preview || cur.preview,
          last_seq: nextSeq,
          local_read_seq: isActive ? nextSeq : cur.local_read_seq,
          unread_count: unread,
          message_count: Math.max(cur.message_count + 1, nextSeq),
          updated_at: str(data, 'updated_at') || ts,
        });
      }
      changed = true;
    }
  } else if (
    eventName === 'conversation.turn_started' ||
    eventName === 'conversation.turn_done' ||
    eventName === 'conversation.turn_cancelled'
  ) {
    const cid = str(data, 'conversation_id');
    const cur = cid ? store.conversations.get(cid) : undefined;
    if (cid && cur) {
      const isRunning = eventName === 'conversation.turn_started';
      let parsedRaw: Record<string, unknown> = {};
      if (cur.raw_json) {
        try {
          const obj = JSON.parse(cur.raw_json);
          if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
            parsedRaw = obj as Record<string, unknown>;
          }
        } catch {
          // ignore malformed cached raw_json
        }
      }
      parsedRaw.is_running = isRunning;
      if (isRunning) {
        const activeRunFromData =
          data.active_run && typeof data.active_run === 'object' && !Array.isArray(data.active_run)
            ? (data.active_run as Record<string, unknown>)
            : {
                turn_id: str(data, 'turn_id') || null,
                status: str(data, 'status') || 'running',
                phase: str(data, 'phase') || 'thinking',
                actor_id: str(data, 'actor_id') || str(data, 'sender_id') || null,
                actor_label: str(data, 'actor_label') || null,
                surface: str(data, 'surface') || null,
                started_at: str(data, 'started_at') || str(data, 'ts') || now,
              };
        parsedRaw.active_run = activeRunFromData;
      } else {
        parsedRaw.active_run = null;
      }
      store.conversations.set(cid, {
        ...cur,
        updated_at: str(data, 'updated_at') || str(data, 'ts') || now,
        raw_json: JSON.stringify(parsedRaw),
      });
      changed = true;
    }
  } else if (eventName === 'conversation.message_delivered') {
    const cid = str(data, 'conversation_id');
    const cur = cid ? store.conversations.get(cid) : undefined;
    if (cur) {
      const preview = str(data, 'preview') || cur.preview;
      const isActive = activeConversationId === cid;
      const nextSeq = Math.max(cur.last_seq + 1, cur.message_count + 1);
      store.conversations.set(cid, {
        ...cur,
        preview,
        last_seq: nextSeq,
        local_read_seq: isActive ? nextSeq : cur.local_read_seq,
        unread_count: isActive ? 0 : cur.unread_count + 1,
        message_count: cur.message_count + 1,
        updated_at: str(data, 'updated_at') || str(data, 'ts') || now,
      });
      changed = true;
    }
  }

  if (eventId && eventId.trim()) {
    store.syncCursors.set('hub:conversations', {
      scope_key: 'hub:conversations',
      last_seq: 0,
      last_event_id: eventId.trim(),
      updated_at: now,
    });
  }

  return changed;
}

// ---------------------------------------------------------------------------
// Public Local-First SQLite API (Tauri IPC + Zero-Trust In-Memory Parity)
// ---------------------------------------------------------------------------

/** Test-only helper to reset the browser/Vitest in-memory fallback map. */
export function resetLocalDbMemoryStores(): void {
  memoryStoresByUser.clear();
  activeFallbackUserId = null;
}

export const localDb = {
  async bootstrap(includeArchived = false): Promise<LocalBootstrapSnapshot> {
    if (isTauriEnvironment()) {
      return invokeCommand<LocalBootstrapSnapshot>('local_db_bootstrap', {
        include_archived: includeArchived,
      });
    }
    const store = getMemoryStore();
    const convs = Array.from(store.conversations.values()).filter(
      (c) => includeArchived || !c.archived
    );
    const filesMeta: LocalFileMetaRow[] = [];
    for (const rows of store.filesMeta.values()) filesMeta.push(...rows);
    return {
      user_id: activeFallbackUserId || 'anonymous',
      schema_version: 2,
      conversations: memSortConversations(convs),
      projects: [...store.projects],
      shared_with_me: [...store.sharedWithMe],
      agents: [...store.agents],
      files_meta: filesMeta,
      installed_apps: [...(store.appsCache.get('installed') ?? [])],
      marketplace_apps: [...(store.appsCache.get('marketplace') ?? [])],
      outbox: Array.from(store.outbox.values()).sort((a, b) =>
        a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0
      ),
      sync_cursors: Array.from(store.syncCursors.values()),
      balance_snapshot: store.balanceSnapshot ? { ...store.balanceSnapshot } : null,
    };
  },

  async wipeCurrentUser(): Promise<boolean> {
    if (isTauriEnvironment()) {
      return invokeCommand<boolean>('local_db_wipe_current_user', {});
    }
    if (activeFallbackUserId) {
      return memoryStoresByUser.delete(activeFallbackUserId);
    }
    const had = memoryStoresByUser.size > 0;
    memoryStoresByUser.clear();
    return had;
  },

  async listConversations(includeArchived = false): Promise<LocalConversation[]> {
    if (isTauriEnvironment()) {
      return invokeCommand<LocalConversation[]>('local_db_list_conversations', {
        include_archived: includeArchived,
      });
    }
    const store = getMemoryStore();
    return memSortConversations(
      Array.from(store.conversations.values()).filter((c) => includeArchived || !c.archived)
    );
  },

  async upsertConversations(items: LocalConversation[]): Promise<number> {
    if (!items.length) return 0;
    if (isTauriEnvironment()) {
      return invokeCommand<number>('local_db_upsert_conversations', { items });
    }
    const store = getMemoryStore();
    for (const item of items) {
      const existing = store.conversations.get(item.id);
      const mergedLastSeq = Math.max(existing?.last_seq ?? 0, item.last_seq ?? 0);
      const mergedReadSeq = Math.max(existing?.local_read_seq ?? 0, item.local_read_seq ?? 0);
      store.conversations.set(item.id, {
        ...item,
        last_seq: mergedLastSeq,
        local_read_seq: mergedReadSeq,
        unread_count:
          existing && item.unread_count === 0
            ? Math.max(0, mergedLastSeq - mergedReadSeq)
            : item.unread_count,
      });
    }
    return items.length;
  },

  async patchConversation(id: string, patch: Record<string, unknown>): Promise<boolean> {
    if (isTauriEnvironment()) {
      return invokeCommand<boolean>('local_db_patch_conversation', { id, patch });
    }
    const store = getMemoryStore();
    return memApplyConversationEvent(store, 'conversation.updated', {
      conversation_id: id,
      patch,
    });
  },

  async deleteConversation(id: string): Promise<boolean> {
    if (isTauriEnvironment()) {
      return invokeCommand<boolean>('local_db_delete_conversation', { id });
    }
    const store = getMemoryStore();
    return memApplyConversationEvent(store, 'conversation.deleted', { conversation_id: id });
  },

  async markConversationRead(id: string, readSeq?: number): Promise<boolean> {
    if (isTauriEnvironment()) {
      return invokeCommand<boolean>('local_db_mark_conversation_read', {
        id,
        read_seq: typeof readSeq === 'number' ? readSeq : null,
      });
    }
    const store = getMemoryStore();
    const cur = store.conversations.get(id);
    if (!cur) return false;
    const nextRead = Math.max(cur.local_read_seq, typeof readSeq === 'number' ? readSeq : cur.last_seq);
    store.conversations.set(id, {
      ...cur,
      local_read_seq: nextRead,
      unread_count: 0,
    });
    return true;
  },

  async createDraftConversation(params?: {
    draft_id?: string | null;
    title?: string | null;
    project_id?: string | null;
    surface?: string | null;
  }): Promise<LocalConversation> {
    const draftId =
      params?.draft_id && isDraftConversationId(params.draft_id)
        ? params.draft_id.trim()
        : makeDraftConversationId();
    if (isTauriEnvironment()) {
      return invokeCommand<LocalConversation>('local_db_create_draft_conversation', {
        draft_id: draftId,
        title: params?.title ?? null,
        project_id: params?.project_id ?? null,
        surface: params?.surface ?? 'desktop',
      });
    }
    const store = getMemoryStore();
    const now = nowIso();
    const conv: LocalConversation = {
      id: draftId,
      owner_id: activeFallbackUserId || '',
      project_id: params?.project_id?.trim() || null,
      title: params?.title ?? '',
      title_generated: false,
      kind: 'chat',
      primary_surface: params?.surface || 'desktop',
      pinned: false,
      archived: false,
      message_count: 0,
      preview: '',
      last_seq: 0,
      local_read_seq: 0,
      unread_count: 0,
      updated_at: now,
      created_at: now,
      is_draft: true,
      access_json: null,
      raw_json: null,
    };
    store.conversations.set(draftId, conv);
    return conv;
  },

  async promoteDraftConversation(
    draftId: string,
    realId: string,
    title?: string | null
  ): Promise<LocalConversation | null> {
    if (isTauriEnvironment()) {
      return invokeCommand<LocalConversation | null>('local_db_promote_draft_conversation', {
        draft_id: draftId,
        real_id: realId,
        title: title ?? null,
      });
    }
    const store = getMemoryStore();
    const draft = store.conversations.get(draftId);
    if (!draft) return store.conversations.get(realId) ?? null;
    const promoted: LocalConversation = {
      ...draft,
      id: realId,
      title: title?.trim() ? title.trim() : draft.title,
      is_draft: false,
      updated_at: nowIso(),
    };
    store.conversations.delete(draftId);
    store.conversations.set(realId, promoted);
    const draftMsgs = store.messages.get(draftId) ?? [];
    if (draftMsgs.length > 0) {
      store.messages.delete(draftId);
      for (const m of draftMsgs) {
        memUpsertMessage(store, { ...m, conversation_id: realId });
      }
    }
    for (const [k, entry] of store.outbox.entries()) {
      if (entry.conversation_id === draftId) {
        store.outbox.set(k, { ...entry, conversation_id: realId });
      }
    }
    return promoted;
  },

  async listMessages(
    conversationId: string,
    opts?: { after_seq?: number | null; before_seq?: number | null; limit?: number | null }
  ): Promise<LocalMessage[]> {
    if (isTauriEnvironment()) {
      return invokeCommand<LocalMessage[]>('local_db_list_messages', {
        conversation_id: conversationId,
        after_seq: opts?.after_seq ?? null,
        before_seq: opts?.before_seq ?? null,
        limit: opts?.limit ?? null,
      });
    }
    const store = getMemoryStore();
    let list = [...(store.messages.get(conversationId) ?? [])];
    if (typeof opts?.after_seq === 'number' && opts.after_seq > 0) {
      list = list.filter((m) => m.seq > opts.after_seq! || m.seq === 0);
    } else if (typeof opts?.before_seq === 'number' && opts.before_seq > 0) {
      list = list.filter((m) => m.seq > 0 && m.seq < opts.before_seq!);
    }
    if (typeof opts?.limit === 'number' && opts.limit > 0 && list.length > opts.limit) {
      list = list.slice(-opts.limit);
    }
    return list;
  },

  async messageBounds(conversationId: string): Promise<LocalMessageBounds> {
    if (isTauriEnvironment()) {
      return invokeCommand<LocalMessageBounds>('local_db_message_bounds', {
        conversation_id: conversationId,
      });
    }
    const list = getMemoryStore().messages.get(conversationId) ?? [];
    let minSeq = 0;
    let maxSeq = 0;
    for (const m of list) {
      if (m.seq > 0) {
        if (minSeq === 0 || m.seq < minSeq) minSeq = m.seq;
        if (m.seq > maxSeq) maxSeq = m.seq;
      }
    }
    return { count: list.length, min_seq: minSeq, max_seq: maxSeq };
  },

  async upsertMessages(items: LocalMessage[]): Promise<number> {
    if (!items.length) return 0;
    if (isTauriEnvironment()) {
      return invokeCommand<number>('local_db_upsert_messages', { items });
    }
    const store = getMemoryStore();
    for (const msg of items) {
      memUpsertMessage(store, msg);
    }
    return items.length;
  },

  async reconcileOptimisticMessage(params: {
    client_msg_id: string;
    server_id: string;
    conversation_id: string;
    seq: number;
    ts?: string | null;
  }): Promise<boolean> {
    if (isTauriEnvironment()) {
      return invokeCommand<boolean>('local_db_reconcile_optimistic_message', {
        client_msg_id: params.client_msg_id,
        server_id: params.server_id,
        conversation_id: params.conversation_id,
        seq: params.seq,
        ts: params.ts ?? null,
      });
    }
    const store = getMemoryStore();
    const list = store.messages.get(params.conversation_id) ?? [];
    const idx = list.findIndex((m) => m.client_msg_id === params.client_msg_id);
    if (idx < 0) return false;
    const prev = list[idx];
    memUpsertMessage(store, {
      ...prev,
      id: params.server_id,
      seq: params.seq,
      ts: params.ts || prev.ts,
      status: 'delivered',
      optimistic_state: null,
    });
    store.outbox.delete(params.client_msg_id);
    return true;
  },

  async setMessageOptimisticState(
    clientMsgId: string,
    optimisticState: 'sending' | 'queued' | 'failed' | null
  ): Promise<boolean> {
    if (isTauriEnvironment()) {
      return invokeCommand<boolean>('local_db_set_message_optimistic_state', {
        client_msg_id: clientMsgId,
        optimistic_state: optimisticState,
      });
    }
    const store = getMemoryStore();
    let updated = false;
    for (const [cid, list] of store.messages.entries()) {
      const next = list.map((m) => {
        if (m.client_msg_id === clientMsgId) {
          updated = true;
          return {
            ...m,
            optimistic_state: optimisticState,
            status: optimisticState ?? 'delivered',
          };
        }
        return m;
      });
      if (updated) {
        store.messages.set(cid, next);
        break;
      }
    }
    return updated;
  },

  async enqueueOutbox(entry: LocalOutboxEntry): Promise<LocalOutboxEntry> {
    if (isTauriEnvironment()) {
      return invokeCommand<LocalOutboxEntry>('local_db_enqueue_outbox', { entry });
    }
    const store = getMemoryStore();
    const now = nowIso();
    const saved: LocalOutboxEntry = {
      ...entry,
      owner_id: entry.owner_id || activeFallbackUserId || '',
      created_at: entry.created_at || now,
      updated_at: entry.updated_at || now,
    };
    store.outbox.set(saved.client_msg_id, saved);
    return saved;
  },

  async listOutbox(statusFilter?: string | null): Promise<LocalOutboxEntry[]> {
    if (isTauriEnvironment()) {
      return invokeCommand<LocalOutboxEntry[]>('local_db_list_outbox', {
        status_filter: statusFilter ?? null,
      });
    }
    const store = getMemoryStore();
    return Array.from(store.outbox.values())
      .filter((e) => !statusFilter || e.status === statusFilter)
      .sort((a, b) => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0));
  },

  async bumpOutboxAttempt(
    clientMsgId: string,
    status: string,
    lastError?: string | null
  ): Promise<boolean> {
    if (isTauriEnvironment()) {
      return invokeCommand<boolean>('local_db_bump_outbox_attempt', {
        client_msg_id: clientMsgId,
        status,
        last_error: lastError ?? null,
      });
    }
    const store = getMemoryStore();
    const cur = store.outbox.get(clientMsgId);
    if (!cur) return false;
    store.outbox.set(clientMsgId, {
      ...cur,
      status,
      attempts: cur.attempts + 1,
      last_error: lastError ?? null,
      updated_at: nowIso(),
    });
    return true;
  },

  async removeOutbox(clientMsgId: string): Promise<boolean> {
    if (isTauriEnvironment()) {
      return invokeCommand<boolean>('local_db_remove_outbox', {
        client_msg_id: clientMsgId,
      });
    }
    return getMemoryStore().outbox.delete(clientMsgId);
  },

  async replaceProjects(rows: LocalProjectRow[]): Promise<number> {
    if (isTauriEnvironment()) {
      return invokeCommand<number>('local_db_replace_projects', { rows });
    }
    getMemoryStore().projects = [...rows];
    return rows.length;
  },

  async listProjects(): Promise<LocalProjectRow[]> {
    if (isTauriEnvironment()) {
      return invokeCommand<LocalProjectRow[]>('local_db_list_projects', {});
    }
    return [...getMemoryStore().projects];
  },

  async replaceSharedWithMe(rows: LocalSharedRow[]): Promise<number> {
    if (isTauriEnvironment()) {
      return invokeCommand<number>('local_db_replace_shared_with_me', { rows });
    }
    getMemoryStore().sharedWithMe = [...rows];
    return rows.length;
  },

  async listSharedWithMe(): Promise<LocalSharedRow[]> {
    if (isTauriEnvironment()) {
      return invokeCommand<LocalSharedRow[]>('local_db_list_shared_with_me', {});
    }
    return [...getMemoryStore().sharedWithMe];
  },

  async replaceAgents(rows: LocalAgentRow[]): Promise<number> {
    if (isTauriEnvironment()) {
      return invokeCommand<number>('local_db_replace_agents', { rows });
    }
    getMemoryStore().agents = [...rows];
    return rows.length;
  },

  async replaceAgentsForCategory(
    category: 'local' | 'cloud' | 'shared' | string,
    rows: LocalAgentRow[]
  ): Promise<number> {
    const cat = category.trim();
    if (!cat) return 0;
    if (isTauriEnvironment()) {
      return invokeCommand<number>('local_db_replace_agents_for_category', {
        category: cat,
        rows,
      });
    }
    const store = getMemoryStore();
    const kept = store.agents.filter((r) => r.category !== cat);
    const stamped = rows.map((r) => ({ ...r, category: cat }));
    store.agents = [...kept, ...stamped];
    return stamped.length;
  },

  async upsertAgents(rows: LocalAgentRow[]): Promise<number> {
    if (!rows.length) return 0;
    if (isTauriEnvironment()) {
      return invokeCommand<number>('local_db_upsert_agents', { rows });
    }
    const store = getMemoryStore();
    const map = new Map<string, LocalAgentRow>();
    for (const r of store.agents) map.set(r.id, r);
    for (const r of rows) {
      if (!r.id.trim()) continue;
      map.set(r.id, { ...r });
    }
    store.agents = Array.from(map.values()).sort((a, b) =>
      b.updated_at.localeCompare(a.updated_at)
    );
    return rows.length;
  },

  async deleteAgent(idOrSession: string): Promise<boolean> {
    const target = idOrSession.trim();
    if (!target) return false;
    if (isTauriEnvironment()) {
      return invokeCommand<boolean>('local_db_delete_agent', {
        id_or_session: target,
      });
    }
    const store = getMemoryStore();
    const before = store.agents.length;
    store.agents = store.agents.filter((r) => r.id !== target && r.session_id !== target);
    return store.agents.length < before;
  },

  async listAgents(): Promise<LocalAgentRow[]> {
    if (isTauriEnvironment()) {
      return invokeCommand<LocalAgentRow[]>('local_db_list_agents', {});
    }
    return [...getMemoryStore().agents];
  },

  async replaceFilesMeta(scopeKey: string, rows: LocalFileMetaRow[]): Promise<number> {
    if (isTauriEnvironment()) {
      return invokeCommand<number>('local_db_replace_files_meta', {
        scope_key: scopeKey,
        rows,
      });
    }
    getMemoryStore().filesMeta.set(scopeKey, [...rows]);
    return rows.length;
  },

  async listFilesMeta(scopeKey?: string | null): Promise<LocalFileMetaRow[]> {
    if (isTauriEnvironment()) {
      return invokeCommand<LocalFileMetaRow[]>('local_db_list_files_meta', {
        scope_key: scopeKey ?? null,
      });
    }
    const store = getMemoryStore();
    if (scopeKey) return [...(store.filesMeta.get(scopeKey) ?? [])];
    const all: LocalFileMetaRow[] = [];
    for (const rows of store.filesMeta.values()) all.push(...rows);
    return all;
  },

  async putAppsCache(bucket: 'installed' | 'marketplace' | string, rows: LocalAppCacheRow[]): Promise<number> {
    if (isTauriEnvironment()) {
      return invokeCommand<number>('local_db_put_apps_cache', { bucket, rows });
    }
    getMemoryStore().appsCache.set(bucket, [...rows]);
    return rows.length;
  },

  async getAppsCache(bucket: 'installed' | 'marketplace' | string): Promise<LocalAppCacheRow[]> {
    if (isTauriEnvironment()) {
      return invokeCommand<LocalAppCacheRow[]>('local_db_get_apps_cache', { bucket });
    }
    return [...(getMemoryStore().appsCache.get(bucket) ?? [])];
  },

  async getSyncCursor(scopeKey: string): Promise<LocalSyncCursor | null> {
    if (isTauriEnvironment()) {
      return invokeCommand<LocalSyncCursor | null>('local_db_get_sync_cursor', {
        scope_key: scopeKey,
      });
    }
    return getMemoryStore().syncCursors.get(scopeKey) ?? null;
  },

  async setSyncCursor(scopeKey: string, lastSeq: number, lastEventId: string): Promise<void> {
    if (isTauriEnvironment()) {
      await invokeCommand<void>('local_db_set_sync_cursor', {
        scope_key: scopeKey,
        last_seq: lastSeq,
        last_event_id: lastEventId,
      });
      return;
    }
    getMemoryStore().syncCursors.set(scopeKey, {
      scope_key: scopeKey,
      last_seq: lastSeq,
      last_event_id: lastEventId,
      updated_at: nowIso(),
    });
  },

  async applyConversationEvent(
    eventName: string,
    data: Record<string, unknown>,
    activeConversationId?: string | null,
    eventId?: string | null
  ): Promise<boolean> {
    if (isTauriEnvironment()) {
      return invokeCommand<boolean>('local_db_apply_conversation_event', {
        event_name: eventName,
        data,
        active_conversation_id: activeConversationId ?? null,
        event_id: eventId ?? null,
      });
    }
    return memApplyConversationEvent(
      getMemoryStore(),
      eventName,
      data,
      activeConversationId,
      eventId
    );
  },

  async applyShareRevoked(
    resourceType: string,
    resourceId: string,
    shareId?: string | null
  ): Promise<number> {
    if (isTauriEnvironment()) {
      return invokeCommand<number>('local_db_apply_share_revoked', {
        resource_type: resourceType,
        resource_id: resourceId,
        share_id: shareId ?? null,
      });
    }
    const store = getMemoryStore();
    let removed = 0;
    const before = store.sharedWithMe.length;
    store.sharedWithMe = store.sharedWithMe.filter((r) => {
      const matchShare = shareId && r.id === shareId;
      const matchRes =
        r.resource_type.toLowerCase() === resourceType.toLowerCase() &&
        r.resource_id === resourceId;
      return !(matchShare || matchRes);
    });
    removed += before - store.sharedWithMe.length;
    if (resourceType.toLowerCase() === 'conversation') {
      if (memApplyConversationEvent(store, 'access_revoked', { conversation_id: resourceId })) {
        removed += 1;
      }
    } else if (resourceType.toLowerCase() === 'project') {
      const prevProj = store.projects.length;
      store.projects = store.projects.filter((p) => !(p.id === resourceId && p.is_shared));
      removed += prevProj - store.projects.length;
    }
    return removed;
  },

  async purgeRevokedConversation(conversationId: string): Promise<boolean> {
    if (isTauriEnvironment()) {
      return invokeCommand<boolean>('local_db_purge_revoked_conversation', {
        conversation_id: conversationId,
      });
    }
    return memApplyConversationEvent(getMemoryStore(), 'access_revoked', {
      conversation_id: conversationId,
    });
  },

  // -------------------------------------------------------------------------
  // SQLite Schema v2: FTS5 Message Search, Per-User kv_state, Balance Snapshot & Data Plane Media Cache
  // -------------------------------------------------------------------------

  async searchMessagesFts(
    query: string,
    conversationId?: string | null,
    limit?: number
  ): Promise<LocalMessageSearchHit[]> {
    const clean = query.trim();
    if (!clean) return [];
    if (isTauriEnvironment()) {
      return invokeCommand<LocalMessageSearchHit[]>('local_db_search_messages_fts', {
        query: clean,
        conversation_id: conversationId ?? null,
        limit: typeof limit === 'number' ? limit : null,
      });
    }
    const store = getMemoryStore();
    const tokens = clean
      .toLowerCase()
      .split(/[^\p{L}\p{N}_]+/u)
      .filter(Boolean);
    if (!tokens.length) return [];
    const maxHits = Math.max(1, Math.min(200, limit ?? 50));
    const hits: LocalMessageSearchHit[] = [];
    const convIds = conversationId ? [conversationId] : Array.from(store.messages.keys());
    for (const cid of convIds) {
      for (const msg of store.messages.get(cid) ?? []) {
        const lower = (msg.content || '').toLowerCase();
        if (tokens.every((t) => lower.includes(t))) {
          hits.push({
            message_id: msg.id,
            conversation_id: msg.conversation_id,
            role: msg.role,
            content: msg.content,
            snippet: msg.content.slice(0, 160),
            ts: msg.ts,
            rank: -1,
          });
        }
      }
    }
    hits.sort((a, b) => (a.ts > b.ts ? -1 : a.ts < b.ts ? 1 : 0));
    return hits.slice(0, maxHits);
  },

  async kvGet(key: string): Promise<LocalKvEntry | null> {
    if (isTauriEnvironment()) {
      return invokeCommand<LocalKvEntry | null>('local_db_kv_get', { key });
    }
    return getMemoryStore().kvState.get(key.trim()) ?? null;
  },

  async kvGetMany(keys: string[]): Promise<Record<string, string>> {
    if (!keys.length) return {};
    if (isTauriEnvironment()) {
      return invokeCommand<Record<string, string>>('local_db_kv_get_many', { keys });
    }
    const store = getMemoryStore();
    const out: Record<string, string> = {};
    for (const k of keys) {
      const entry = store.kvState.get(k.trim());
      if (entry) out[entry.key] = entry.value_json;
    }
    return out;
  },

  async kvSet(key: string, valueJson: string): Promise<void> {
    const cleanKey = key.trim();
    const lower = cleanKey.toLowerCase();
    for (const forbidden of [
      'access_token',
      'refresh_token',
      'id_token',
      'password',
      'private_key',
      'secret_key',
      'api_key',
    ]) {
      if (lower.includes(forbidden)) {
        throw new Error(`Refusing to persist secret-like key '${cleanKey}' in kv_state`);
      }
    }
    if (isTauriEnvironment()) {
      await invokeCommand<void>('local_db_kv_set', {
        key: cleanKey,
        value_json: valueJson,
      });
      return;
    }
    getMemoryStore().kvState.set(cleanKey, {
      key: cleanKey,
      value_json: valueJson,
      updated_at: nowIso(),
    });
  },

  async kvDelete(key: string): Promise<boolean> {
    if (isTauriEnvironment()) {
      return invokeCommand<boolean>('local_db_kv_delete', { key });
    }
    return getMemoryStore().kvState.delete(key.trim());
  },

  async kvListPrefix(prefix = ''): Promise<LocalKvEntry[]> {
    if (isTauriEnvironment()) {
      return invokeCommand<LocalKvEntry[]>('local_db_kv_list_prefix', { prefix });
    }
    const p = prefix.trim();
    const rows = Array.from(getMemoryStore().kvState.values()).filter(
      (r) => !p || r.key.startsWith(p)
    );
    rows.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    return rows;
  },

  async getBalanceSnapshot(): Promise<LocalBalanceSnapshot | null> {
    if (isTauriEnvironment()) {
      return invokeCommand<LocalBalanceSnapshot | null>('local_db_get_balance_snapshot', {});
    }
    const cur = getMemoryStore().balanceSnapshot;
    return cur ? { ...cur } : null;
  },

  async upsertBalanceSnapshot(
    snapshot: LocalBalanceSnapshot,
    force = false
  ): Promise<LocalBalanceSnapshot> {
    if (isTauriEnvironment()) {
      return invokeCommand<LocalBalanceSnapshot>('local_db_upsert_balance_snapshot', {
        snapshot,
        force,
      });
    }
    const store = getMemoryStore();
    const existing = store.balanceSnapshot;
    if (
      !force &&
      existing &&
      snapshot.ledger_seq > 0 &&
      existing.ledger_seq > snapshot.ledger_seq
    ) {
      return { ...existing };
    }
    const next: LocalBalanceSnapshot = {
      balance_tokens: snapshot.balance_tokens,
      ledger_seq: Math.max(existing?.ledger_seq ?? 0, snapshot.ledger_seq ?? 0),
      plan: snapshot.plan || existing?.plan || '',
      plan_status: snapshot.plan_status || existing?.plan_status || '',
      currency: snapshot.currency || 'tokens',
      raw_json: snapshot.raw_json ?? existing?.raw_json ?? null,
      updated_at: snapshot.updated_at || nowIso(),
    };
    store.balanceSnapshot = next;
    return { ...next };
  },

  async mediaCacheStats(): Promise<MediaCacheStatus> {
    if (isTauriEnvironment()) {
      return invokeCommand<MediaCacheStatus>('media_cache_stats', {});
    }
    return {
      entry_count: 0,
      total_bytes: 0,
      quota_bytes: 2 * 1024 * 1024 * 1024,
      paused: getMemoryStore().mediaCachePaused,
    };
  },

  async mediaCacheClear(): Promise<MediaCacheStatus> {
    if (isTauriEnvironment()) {
      return invokeCommand<MediaCacheStatus>('media_cache_clear', {});
    }
    return this.mediaCacheStats();
  },

  async mediaCacheSetPaused(paused: boolean): Promise<boolean> {
    if (isTauriEnvironment()) {
      return invokeCommand<boolean>('media_cache_set_paused', { paused });
    }
    getMemoryStore().mediaCachePaused = paused;
    return paused;
  },

  async mediaCachePrefetch(
    fileIds: string[],
    gatewayUrl?: string | null
  ): Promise<MediaPrefetchSummary> {
    if (!fileIds.length) {
      return { requested: 0, cached_hits: 0, fetched: 0, skipped_paused: 0, failed: 0 };
    }
    if (isTauriEnvironment()) {
      return invokeCommand<MediaPrefetchSummary>('media_cache_prefetch', {
        file_ids: fileIds,
        gateway_url: gatewayUrl ?? null,
      });
    }
    return {
      requested: fileIds.length,
      cached_hits: 0,
      fetched: 0,
      skipped_paused: getMemoryStore().mediaCachePaused ? fileIds.length : 0,
      failed: 0,
    };
  },
};

export type LocalDbClient = typeof localDb;
