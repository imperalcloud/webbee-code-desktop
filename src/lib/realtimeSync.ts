/**
 * Realtime Chat Sync v1 Controller & Local-First Hydration Orchestrator.
 *
 * Implements the three-channel realtime contract (`GET /v1/events/contract`,
 * OpenAPI sha256=24d93225b7ab):
 * - Channel A: Account-wide SSE (`GET /v1/events/stream`, Rust `hub_events.rs`)
 *   for sidebar conversation snapshots, `data.patch` updates, activations,
 *   message previews, and `share.revoked` Zero-Trust purges.
 * - Channel B: Active conversation SSE (`GET /v1/conversations/{id}/events`,
 *   Rust `rooms.rs`) with `owner_id` (shared chats) and `Last-Event-ID`/`after`
 *   cursor for `user_message` dedup, cross-device streaming, and `access_revoked`
 *   immediate Zero-Trust purge.
 * - Channel C: Incremental catch-up (`GET /v1/conversations/{id}/messages?after_seq=...`)
 *   and `POST /v1/chat/send` with `client_msg_id` idempotency.
 */

import { api, ApiRequestError } from './api';
import { invokeCommand, isTauriEnvironment, listenEvent, type UnlistenFn } from './bridge';
import {
  isDraftConversationId,
  localConversationToUi,
  localDb,
  localMessageToUi,
  makeClientMsgId,
  setLocalDbFallbackUserId,
  type HydratedConversationMessage,
  type LocalBootstrapSnapshot,
  type LocalMessage,
} from './localDb';
import {
  clearOutbox,
  hydrateOutboxFromLocalDb,
  rebindOutboxConversation,
  setOutboxOwner,
} from './outbox';
import {
  applyPendingConversationOverlays,
  clearLocalMutations,
  getDeletedConversationTombstones,
  setLocalMutationOwner,
} from './localFirstSync';
import {
  hydratePersistedSessionMetrics,
  resetPersistedSessionMetricsCache,
} from './sessionMetrics';
import { resetOrchestraRoomsCache } from './orchestraRooms';
import { clearExtPanelCache, setExtPanelCacheOwner } from './extPanelCache';
import { hydrateKvStateFromLocalDb, resetKvStateCache } from './kvState';

export type HydratedConversation = ReturnType<typeof localConversationToUi>;

export type RealtimeConnectionState =
  | 'disconnected'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'revoked';

export const ZERO_TRUST_REVOCATION_EVENTS = [
  'access_revoked',
  'session_revoked',
  'stream_revoked',
] as const;

export const SSE_CONTROL_EVENTS = [
  'access_revoked',
  'session_revoked',
  'stream_revoked',
  'token_expired',
  'stream_reconnect',
] as const;

export const STREAM_RECONNECT_REASONS = [
  'revocation_check_failed',
  'cursor_expired',
  'queue_overflow',
] as const;

export type ZeroTrustRevocationEvent = (typeof ZERO_TRUST_REVOCATION_EVENTS)[number];
export type SseControlEvent = (typeof SSE_CONTROL_EVENTS)[number];
export type StreamReconnectReason = (typeof STREAM_RECONNECT_REASONS)[number];

export function isZeroTrustRevocationEvent(eventName: string | undefined | null): eventName is ZeroTrustRevocationEvent {
  const clean = (eventName || '').trim();
  return (ZERO_TRUST_REVOCATION_EVENTS as readonly string[]).includes(clean);
}

const CHANNEL_B_CONTROL_EVENTS = new Set([
  'token_expired',
  'stream_reconnect',
  'access_revoked',
  'session_revoked',
  'stream_revoked',
  'heartbeat',
  'ping',
]);

/**
 * Validates canonical Gateway SSE cursor IDs for Channel A/B (`v2.<payload>.<sig>`,
 * Redis stream ID `<digits>-<digits>`, or numeric `<digits>`).
 * Strictly rejects control sentinels (`"revoked"`) and business IDs (`"app/..."`).
 */
export function isValidSyncCursorId(raw: string | null | undefined): boolean {
  const s = (raw || '').trim();
  if (!s || s.length > 512 || s.includes('\0')) return false;
  if (s.toLowerCase() === 'revoked') return false;
  if (s.startsWith('v2.')) {
    const rest = s.slice(3);
    if (!rest || !/^[A-Za-z0-9._-]+$/.test(s)) return false;
    const parts = rest.split('.');
    return parts.length >= 2 && parts.every((p) => p.length > 0);
  }
  if (/^\d{1,20}-\d{1,10}$/.test(s)) return true;
  if (/^\d{1,20}$/.test(s)) return true;
  return false;
}

/**
 * Detect whether an HTTP 403 ApiRequestError explicitly signals revoked share/access
 * (versus a transient/parameter 403 that must NOT silently purge SQLite or kick to Hub).
 */
export function isExplicitRevocationApiError(err: ApiRequestError): boolean {
  if (err.status !== 403) return false;
  const code = (err.errorCode || '').trim().toLowerCase();
  if (
    code === 'access_revoked' ||
    code === 'share_revoked' ||
    code === 'revoked' ||
    code === 'session_revoked'
  ) {
    return true;
  }
  const detail = (err.detail || '').trim().toLowerCase();
  return detail.includes('access_revoked') || detail.includes('share_revoked');
}

/**
 * Unwrap canonical Gateway Channel B SSE frame `{id, type, data}` while preserving
 * top-level metadata (`seq`/`_seq`, `conversation_id`, `owner_id`, `turn_id`, `sender_id`,
 * `actor_id`, `surface`, `ts`) so both Rust-unwrapped and direct JS/test frames normalize identically.
 */
export function unwrapChannelBPayload(payload: ChannelBEventPayload): ChannelBEventPayload {
  const rawData = payload.data && typeof payload.data === 'object' ? payload.data : {};
  const rawEv = asString(payload.event);
  const ev =
    !rawEv || rawEv === 'message'
      ? asString(rawData.type || rawData.event) || rawEv
      : rawEv;
  const rawId = asString(payload.id) || asString(rawData.id);
  const effectiveId =
    !CHANNEL_B_CONTROL_EVENTS.has(ev) && isValidSyncCursorId(rawId) ? rawId : '';

  let data: Record<string, unknown>;
  if (rawData.data && typeof rawData.data === 'object' && !Array.isArray(rawData.data)) {
    data = { ...(rawData.data as Record<string, unknown>) };
    for (const key of [
      'conversation_id',
      'owner_id',
      'turn_id',
      'sender_id',
      'actor_id',
      'surface',
      'ts',
      'seq',
      '_seq',
    ] as const) {
      if (data[key] === undefined && rawData[key] !== undefined && rawData[key] !== null) {
        data[key] = rawData[key];
      }
    }
  } else {
    data = { ...rawData };
  }

  if (data.seq === undefined && (typeof data._seq === 'number' || typeof data._seq === 'string')) {
    const n = Number(data._seq);
    if (Number.isFinite(n)) {
      data.seq = n;
    }
  }

  return {
    ...payload,
    id: effectiveId,
    event: ev,
    data,
  };
}

export interface HubStreamRevokedPayload {
  event: ZeroTrustRevocationEvent | string;
  reason?: string | null;
  data?: Record<string, unknown>;
}

export type ChannelAConversationAction =
  | 'conversation.created'
  | 'conversation.updated'
  | 'conversation.deleted'
  | 'conversation.activated'
  | 'conversation.message_created'
  | 'conversation.message_delivered';

export interface HubConversationEventPayload {
  action: ChannelAConversationAction | string;
  data: Record<string, unknown>;
  event_id?: string | null;
}

export interface HubCollabEventPayload {
  action: string;
  data: Record<string, unknown>;
  event_id?: string | null;
}

export interface HubEventsStatusPayload {
  state: RealtimeConnectionState | string;
  last_event_id?: string | null;
  status?: number | null;
}

export interface ChannelBEventPayload {
  conversation_id: string;
  owner_id?: string | null;
  id: string;
  event: string;
  data: Record<string, unknown>;
}

export interface ChannelBStatusPayload {
  conversation_id: string;
  owner_id?: string | null;
  state: RealtimeConnectionState | string;
  last_event_id?: string | null;
  status?: number | null;
  reason?: string | null;
}

export interface RealtimeSyncListener {
  onConversationsChanged?: (conversations: HydratedConversation[]) => void;
  onMessagesChanged?: (conversationId: string, messages: HydratedConversationMessage[]) => void;
  onConversationRevoked?: (conversationId: string, reason: string) => void;
  onChannelAStateChanged?: (state: RealtimeConnectionState) => void;
  onChannelBStateChanged?: (
    conversationId: string,
    state: RealtimeConnectionState,
    reason?: string | null
  ) => void;
  onChannelBEvent?: (payload: ChannelBEventPayload) => void;
  onCollabEvent?: (payload: HubCollabEventPayload) => void;
}

function asString(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}

function asNumber(v: unknown, fallback = 0): number {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim()) {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return fallback;
}

export function normalizeConnectionState(raw: string | undefined | null): RealtimeConnectionState {
  const s = (raw || '').trim().toLowerCase();
  if (s === 'connected' || s === 'open' || s === 'online') return 'connected';
  if (s === 'connecting') return 'connecting';
  if (s === 'reconnecting') return 'reconnecting';
  if (s === 'revoked') return 'revoked';
  return 'disconnected';
}

export function rawServerMessageToLocal(
  raw: Record<string, unknown>,
  fallbackConversationId: string,
  defaultOwnerId = ''
): LocalMessage | null {
  const id = asString(raw.id || raw.message_id || raw.msg_id);
  const clientMsgId = asString(raw.client_msg_id) || null;
  const conversationId = asString(raw.conversation_id) || fallbackConversationId.trim();
  if (!conversationId) return null;
  const seq = asNumber(raw.seq, 0);
  const effectiveId =
    id ||
    (clientMsgId ? `cm-${clientMsgId}` : seq > 0 ? `${conversationId}:seq:${seq}` : '');
  if (!effectiveId) return null;
  const role = asString(raw.role) || 'assistant';
  const content =
    typeof raw.content === 'string'
      ? raw.content
      : typeof raw.text === 'string'
        ? raw.text
        : '';
  const ts =
    asString(raw.ts || raw.created_at || raw.timestamp) || new Date().toISOString();
  const attachmentsJson =
    Array.isArray(raw.attachments) && raw.attachments.length > 0
      ? JSON.stringify(raw.attachments)
      : null;
  const metaObj =
    raw.meta && typeof raw.meta === 'object' ? (raw.meta as Record<string, unknown>) : null;
  const metaJson = metaObj ? JSON.stringify(metaObj) : null;
  return {
    id: effectiveId,
    client_msg_id: clientMsgId,
    conversation_id: conversationId,
    owner_id: asString(raw.owner_id) || defaultOwnerId,
    seq,
    role,
    content,
    status: asString(raw.status) || 'delivered',
    type: asString(raw.type) || 'message',
    surface: asString(raw.surface),
    actor_id: asString(raw.sender_id || raw.actor_id),
    attachments_json: attachmentsJson,
    meta_json: metaJson,
    ts,
    optimistic_state: null,
    raw_json: JSON.stringify(raw),
  };
}

export function computeMaxMessageSeq(messages: Array<{ seq?: number }>): number {
  let maxSeq = 0;
  for (const m of messages) {
    const seq = typeof m.seq === 'number' && Number.isFinite(m.seq) ? m.seq : 0;
    if (seq > maxSeq) maxSeq = seq;
  }
  return maxSeq;
}

/**
 * Computes a safe `after_seq` cursor for incremental Channel C catch-up.
 * Prevents a sparse live Channel A/B message (e.g., seq=42 cached before history was ever loaded)
 * from skipping earlier history (seqs 1..41) on first open.
 */
export function computeSafeAfterSeq(
  messages: Array<{ seq?: number }>,
  hasLoadedFullHistory = false
): number {
  let maxSeq = 0;
  let minSeq = Number.MAX_SAFE_INTEGER;
  let seqCount = 0;
  for (const m of messages) {
    const seq = typeof m.seq === 'number' && Number.isFinite(m.seq) && m.seq > 0 ? Math.floor(m.seq) : 0;
    if (seq > 0) {
      seqCount += 1;
      if (seq > maxSeq) maxSeq = seq;
      if (seq < minSeq) minSeq = seq;
    }
  }
  if (maxSeq <= 0) return 0;
  if (hasLoadedFullHistory) return maxSeq;
  if (minSeq === 1 && seqCount >= maxSeq) return maxSeq;
  if (seqCount >= 100) return maxSeq;
  return 0;
}

export function buildOptimisticUserMessage(params: {
  clientMsgId?: string;
  conversationId: string;
  ownerId: string;
  text: string;
  surface?: string;
  attachments?: unknown[];
  optimisticState?: 'sending' | 'queued';
}): LocalMessage {
  const clientMsgId = params.clientMsgId?.trim() || makeClientMsgId();
  const now = new Date().toISOString();
  const attachmentsJson =
    Array.isArray(params.attachments) && params.attachments.length > 0
      ? JSON.stringify(params.attachments)
      : null;
  return {
    id: `opt-${clientMsgId}`,
    client_msg_id: clientMsgId,
    conversation_id: params.conversationId,
    owner_id: params.ownerId,
    seq: 0,
    role: 'user',
    content: params.text,
    status: params.optimisticState || 'sending',
    type: 'message',
    surface: params.surface || 'desktop',
    actor_id: params.ownerId,
    attachments_json: attachmentsJson,
    meta_json: null,
    ts: now,
    optimistic_state: params.optimisticState || 'sending',
    raw_json: null,
  };
}

export class RealtimeSyncController {
  private userId: string | null = null;
  private activeConversationId: string | null = null;
  private activeOwnerId: string | null = null;
  private activationSeq = 0;
  private channelAState: RealtimeConnectionState = 'disconnected';
  private channelBState: RealtimeConnectionState = 'disconnected';
  private readonly listeners = new Set<RealtimeSyncListener>();
  private unlistenFns: UnlistenFn[] = [];
  private listening = false;
  private readonly catchupInFlight = new Set<string>();

  subscribe(listener: RealtimeSyncListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  getUserId(): string | null {
    return this.userId;
  }

  getActiveConversationId(): string | null {
    return this.activeConversationId;
  }

  getChannelAState(): RealtimeConnectionState {
    return this.channelAState;
  }

  getChannelBState(): RealtimeConnectionState {
    return this.channelBState;
  }

  /** True when account-wide SSE Channel A is connected and streaming deltas live. */
  isRealtimeHealthy(): boolean {
    return this.channelAState === 'connected';
  }

  private emitConversations(conversations: HydratedConversation[]): void {
    for (const l of this.listeners) {
      try {
        l.onConversationsChanged?.(conversations);
      } catch {
        // isolate subscriber errors
      }
    }
  }

  private emitMessages(conversationId: string, messages: HydratedConversationMessage[]): void {
    for (const l of this.listeners) {
      try {
        l.onMessagesChanged?.(conversationId, messages);
      } catch {
        // isolate subscriber errors
      }
    }
  }

  private emitRevoked(conversationId: string, reason: string): void {
    for (const l of this.listeners) {
      try {
        l.onConversationRevoked?.(conversationId, reason);
      } catch {
        // isolate subscriber errors
      }
    }
  }

  private setChannelAState(next: RealtimeConnectionState): void {
    if (this.channelAState === next) return;
    this.channelAState = next;
    for (const l of this.listeners) {
      try {
        l.onChannelAStateChanged?.(next);
      } catch {
        // ignore
      }
    }
  }

  private setChannelBState(
    conversationId: string,
    next: RealtimeConnectionState,
    reason?: string | null
  ): void {
    this.channelBState = next;
    for (const l of this.listeners) {
      try {
        l.onChannelBStateChanged?.(conversationId, next, reason ?? null);
      } catch {
        // ignore
      }
    }
  }

  async refreshConversationsFromDb(includeArchived = false): Promise<HydratedConversation[]> {
    const rows = await localDb.listConversations(includeArchived);
    const hydrated = applyPendingConversationOverlays(rows.map(localConversationToUi));
    this.emitConversations(hydrated);
    return hydrated;
  }

  async refreshMessagesFromDb(conversationId: string): Promise<HydratedConversationMessage[]> {
    const rows = await localDb.listMessages(conversationId);
    const hydrated = rows.map(localMessageToUi);
    this.emitMessages(conversationId, hydrated);
    return hydrated;
  }

  /**
   * 0 ms Local-First boot hydration from the current user's isolated SQLite DB.
   * Restores conversations, outbox mirror, and wires Tauri realtime event listeners.
   */
  async bootstrapForUser(
    userId: string,
    includeArchived = false
  ): Promise<LocalBootstrapSnapshot> {
    const cleanUid = userId.trim();
    this.userId = cleanUid || null;
    setLocalDbFallbackUserId(this.userId);
    setOutboxOwner(this.userId);
    setExtPanelCacheOwner(this.userId);

    const snapshot = await localDb.bootstrap(includeArchived);
    await hydrateKvStateFromLocalDb(cleanUid).catch(() => 0);
    await hydrateOutboxFromLocalDb(snapshot.outbox);
    await hydratePersistedSessionMetrics().catch(() => 0);
    this.emitConversations(
      applyPendingConversationOverlays(snapshot.conversations.map(localConversationToUi))
    );

    if (isTauriEnvironment()) {
      await this.startListening();
    }
    return snapshot;
  }

  /** Attach Tauri listeners for Channel A (`hub_events.rs`) and Channel B (`rooms.rs`). */
  async startListening(): Promise<void> {
    if (this.listening || !isTauriEnvironment()) return;
    this.listening = true;

    const u1 = await listenEvent<HubEventsStatusPayload>('hub_events_status', (payload) => {
      if (!payload) return;
      this.setChannelAState(normalizeConnectionState(payload.state));
    });

    const u2 = await listenEvent<unknown>('hub_events_reconnect', () => {
      this.setChannelAState('connected');
      if (this.activeConversationId && !isDraftConversationId(this.activeConversationId)) {
        void this.catchUpConversation(this.activeConversationId, this.activeOwnerId);
      }
    });

    const u3 = await listenEvent<HubConversationEventPayload>('hub_conversation_event', (payload) => {
      if (!payload || !payload.action) return;
      void this.handleChannelAConversationEvent(payload);
    });

    const u4 = await listenEvent<HubCollabEventPayload>('hub_collab_event', (payload) => {
      if (!payload || !payload.action) return;
      void this.handleChannelACollabEvent(payload);
    });

    const u5 = await listenEvent<ChannelBStatusPayload>('conversation_events_status', (payload) => {
      if (!payload || !payload.conversation_id) return;
      const prevState = this.channelBState;
      const state = normalizeConnectionState(payload.state);
      this.setChannelBState(payload.conversation_id, state, payload.reason ?? null);
      if (
        prevState === 'reconnecting' &&
        state === 'connected' &&
        payload.conversation_id === this.activeConversationId &&
        !isDraftConversationId(payload.conversation_id)
      ) {
        void this.catchUpConversation(payload.conversation_id, this.activeOwnerId);
      }
    });

    const u6 = await listenEvent<ChannelBEventPayload>('conversation_stream_event', (payload) => {
      if (!payload || !payload.conversation_id) return;
      void this.handleChannelBEvent(payload);
    });

    const u7 = await listenEvent<HubStreamRevokedPayload>('hub_stream_revoked', (payload) => {
      if (!payload || !payload.event) return;
      this.setChannelAState('revoked');
      if (payload.event === 'session_revoked' && typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('webbee:stream-revoked', { detail: payload }));
      }
    });

    this.unlistenFns = [u1, u2, u3, u4, u5, u6, u7];
  }

  async stopListening(): Promise<void> {
    for (const unlisten of this.unlistenFns) {
      try {
        unlisten();
      } catch {
        // ignore
      }
    }
    this.unlistenFns = [];
    this.listening = false;
    if (isTauriEnvironment()) {
      await invokeCommand<boolean>('conversation_events_stop', {
        conversation_id: null,
      }).catch(() => false);
    }
    this.setChannelAState('disconnected');
    this.channelBState = 'disconnected';
  }

  /**
   * Zero-Trust logout / account switch purge:
   * stops SSE streams, drops per-user outbox, wipes per-user SQLite DB on disk,
   * and clears active in-memory state.
   */
  async handleLogoutOrSwitchUser(): Promise<void> {
    this.activationSeq += 1;
    await this.stopListening();
    clearOutbox();
    setOutboxOwner(null);
    clearLocalMutations();
    setLocalMutationOwner(null);
    resetPersistedSessionMetricsCache();
    resetOrchestraRoomsCache();
    resetKvStateCache();
    clearExtPanelCache();
    setExtPanelCacheOwner(null);
    await localDb.wipeCurrentUser().catch(() => false);
    setLocalDbFallbackUserId(null);
    this.userId = null;
    this.activeConversationId = null;
    this.activeOwnerId = null;
    this.emitConversations([]);
  }

  /**
   * Channel A reducer (`scope="conversation"`):
   * - `conversation.created`
   * - `conversation.updated` (strict `data.patch` + optional `data.conversation`)
   * - `conversation.deleted`
   * - `conversation.activated`
   * - `conversation.message_created`
   * - `conversation.message_delivered`
   */
  async handleChannelAConversationEvent(payload: HubConversationEventPayload): Promise<void> {
    const action = asString(payload.action);
    const data = payload.data && typeof payload.data === 'object' ? payload.data : {};
    if (!action) return;

    const cid = asString(data.conversation_id || (data.conversation as Record<string, unknown> | undefined)?.id);
    if (cid && action !== 'conversation.deleted' && getDeletedConversationTombstones().has(cid)) {
      return;
    }

    await localDb.applyConversationEvent(
      action,
      data,
      this.activeConversationId,
      payload.event_id ?? null
    );

    if (action === 'conversation.deleted' && cid) {
      await localDb.deleteConversation(cid).catch(() => false);
      if (cid === this.activeConversationId) {
        await this.deactivateRevokedConversation(cid, 'conversation_deleted', false);
      }
    }

    await this.refreshConversationsFromDb();

    if (
      cid &&
      cid === this.activeConversationId &&
      (action === 'conversation.message_created' || action === 'conversation.message_delivered')
    ) {
      await this.refreshMessagesFromDb(cid);
    }
  }

  /** Channel A collab reducer (`share.revoked`, `share.granted`, `presence.*`). */
  async handleChannelACollabEvent(payload: HubCollabEventPayload): Promise<void> {
    for (const l of this.listeners) {
      try {
        l.onCollabEvent?.(payload);
      } catch {
        // ignore
      }
    }
    const action = asString(payload.action);
    const data = payload.data && typeof payload.data === 'object' ? payload.data : {};
    if (action !== 'share.revoked') return;

    const resourceType = asString(data.resource_type) || 'conversation';
    const resourceId = asString(data.resource_id || data.conversation_id || data.project_id);
    const shareId = asString(data.share_id || data.id) || null;
    if (resourceId) {
      await localDb.applyShareRevoked(resourceType, resourceId, shareId);
      if (resourceType.toLowerCase() === 'conversation' && resourceId === this.activeConversationId) {
        await this.deactivateRevokedConversation(resourceId, 'access_revoked', false);
      }
      await this.refreshConversationsFromDb();
    }
  }

  /**
   * Switch active conversation:
   * 1. Hydrate messages from local SQLite in 0 ms
   * 2. Mark conversation read locally (clears unread badge immediately)
   * 3. Start Channel B SSE (`GET /v1/conversations/{id}/events`) for non-draft chats
   */
  async activateConversation(
    conversationId: string | null,
    ownerId?: string | null
  ): Promise<HydratedConversationMessage[]> {
    const cleanId = conversationId?.trim() || null;
    const cleanOwner = ownerId?.trim() || null;
    const seq = ++this.activationSeq;
    this.activeConversationId = cleanId;
    this.activeOwnerId = cleanOwner;

    if (!cleanId) {
      if (isTauriEnvironment()) {
        await invokeCommand<boolean>('conversation_events_stop', {
          conversation_id: null,
        }).catch(() => false);
      }
      if (this.activationSeq === seq && this.activeConversationId === null) {
        this.channelBState = 'disconnected';
      }
      return [];
    }

    const rows = await localDb.listMessages(cleanId);
    if (this.activationSeq !== seq || this.activeConversationId !== cleanId) {
      return [];
    }
    const hydrated = rows.map(localMessageToUi);
    this.emitMessages(cleanId, hydrated);

    await localDb.markConversationRead(cleanId);
    if (this.activationSeq !== seq || this.activeConversationId !== cleanId) {
      return hydrated;
    }
    await this.refreshConversationsFromDb();
    if (this.activationSeq !== seq || this.activeConversationId !== cleanId) {
      return hydrated;
    }

    if (isDraftConversationId(cleanId)) {
      if (isTauriEnvironment()) {
        await invokeCommand<boolean>('conversation_events_stop', {
          conversation_id: null,
        }).catch(() => false);
      }
      if (this.activationSeq === seq && this.activeConversationId === cleanId) {
        this.setChannelBState(cleanId, 'disconnected');
      }
      return hydrated;
    }

    if (isTauriEnvironment()) {
      const cursor = await localDb.getSyncCursor(`conv:${cleanId}`).catch(() => null);
      if (this.activationSeq !== seq || this.activeConversationId !== cleanId) {
        return hydrated;
      }
      const safeAfter = isValidSyncCursorId(cursor?.last_event_id)
        ? cursor!.last_event_id.trim()
        : null;
      await invokeCommand<boolean>('conversation_events_start', {
        conversation_id: cleanId,
        owner_id: cleanOwner,
        after: safeAfter,
        gateway_url: null,
      }).catch(() => false);
    }

    return hydrated;
  }

  /**
   * Channel B event reducer (`GET /v1/conversations/{id}/events`):
   * - `access_revoked` -> immediate Zero-Trust SQLite purge + close stream + UI eviction
   * - `user_message` -> deduplicate by `client_msg_id` / `id` and hydrate live feed
   * - other frames -> forwarded to listeners (`token`, `done`, `status`, etc.)
   */
  async handleChannelBEvent(payload: ChannelBEventPayload): Promise<void> {
    const normalizedPayload = unwrapChannelBPayload(payload);
    const cid = asString(normalizedPayload.conversation_id);
    const data = normalizedPayload.data && typeof normalizedPayload.data === 'object' ? normalizedPayload.data : {};
    const ev = asString(normalizedPayload.event);

    for (const l of this.listeners) {
      try {
        l.onChannelBEvent?.(normalizedPayload);
      } catch {
        // ignore
      }
    }

    if (!cid || !ev) return;

    if (isZeroTrustRevocationEvent(ev)) {
      const reason = asString(data.reason) || ev;
      await this.deactivateRevokedConversation(cid, reason, ev === 'access_revoked');
      if (ev === 'session_revoked' && typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('webbee:stream-revoked', {
            detail: { event: ev, reason, data },
          })
        );
      }
      return;
    }

    if (ev === 'user_message') {
      await localDb.applyConversationEvent(
        'user_message',
        { ...data, conversation_id: cid },
        this.activeConversationId,
        normalizedPayload.id || null
      );
      if (cid === this.activeConversationId) {
        await this.refreshMessagesFromDb(cid);
      }
      await this.refreshConversationsFromDb();
      return;
    }

    if (ev === 'done' || ev === 'final' || ev === 'turn_done' || ev === 'assistant_message') {
      // Catch up newly persisted assistant message & metadata into SQLite immediately after a live turn finishes.
      if (cid === this.activeConversationId && !isDraftConversationId(cid)) {
        void this.catchUpConversation(cid, this.activeOwnerId).catch(() => {});
      }
    }
  }

  private async deactivateRevokedConversation(
    conversationId: string,
    reason: string,
    purgeDb: boolean
  ): Promise<void> {
    if (purgeDb) {
      await localDb.purgeRevokedConversation(conversationId);
    }
    if (isTauriEnvironment()) {
      await invokeCommand<boolean>('conversation_events_stop', {
        conversation_id: conversationId,
      }).catch(() => false);
    }
    if (this.activeConversationId === conversationId) {
      this.activeConversationId = null;
      this.activeOwnerId = null;
    }
    this.setChannelBState(conversationId, 'revoked', reason);
    this.emitMessages(conversationId, []);
    this.emitRevoked(conversationId, reason);
    await this.refreshConversationsFromDb();
  }

  /**
   * Channel C incremental catch-up:
   * fetches only messages strictly newer than local `max(seq)` via `after_seq`.
   * On 403/404 immediately executes Zero-Trust revocation purge.
   */
  async catchUpConversation(
    conversationId: string,
    ownerId?: string | null
  ): Promise<HydratedConversationMessage[]> {
    const cid = conversationId.trim();
    if (!cid || isDraftConversationId(cid)) return [];
    if (this.catchupInFlight.has(cid)) {
      return (await localDb.listMessages(cid)).map(localMessageToUi);
    }
    this.catchupInFlight.add(cid);
    try {
      const existing = await localDb.listMessages(cid);
      const afterSeq = computeSafeAfterSeq(existing);
      const serverRows = await api.getConversationMessages(cid, {
        after_seq: afterSeq > 0 ? afterSeq : undefined,
        limit: 200,
        owner_id: ownerId ?? undefined,
        silent: true,
      });

      const mapped: LocalMessage[] = [];
      for (const raw of serverRows) {
        const msg = rawServerMessageToLocal(raw, cid, ownerId || this.userId || '');
        if (msg) mapped.push(msg);
      }
      if (mapped.length > 0) {
        await localDb.upsertMessages(mapped);
        const newMaxSeq = Math.max(afterSeq, computeMaxMessageSeq(mapped));
        const curCursor = await localDb.getSyncCursor(`conv:${cid}`).catch(() => null);
        const safeCursorId = isValidSyncCursorId(curCursor?.last_event_id)
          ? curCursor!.last_event_id.trim()
          : '';
        await localDb.setSyncCursor(`conv:${cid}`, newMaxSeq, safeCursorId);
      }
      const latest = await this.refreshMessagesFromDb(cid);
      await this.refreshConversationsFromDb();
      return latest;
    } catch (err) {
      if (err instanceof ApiRequestError && err.status === 403) {
        if (isExplicitRevocationApiError(err)) {
          await this.deactivateRevokedConversation(cid, 'access_revoked', true);
          return [];
        }
        // Non-revocation HTTP 403 (e.g. parameter race or scope mismatch): do NOT silently purge
        // local SQLite or evict the user back to Hub.
        return (await localDb.listMessages(cid)).map(localMessageToUi);
      }
      if (err instanceof ApiRequestError && err.status === 404) {
        // Do NOT purge local SQLite rows on 404 (e.g. ProtectedPrincipalMiddleware or transient route mismatch):
        // return existing cached messages cleanly instead of triggering a vanish/reappear loop.
        return (await localDb.listMessages(cid)).map(localMessageToUi);
      }
      throw err;
    } finally {
      this.catchupInFlight.delete(cid);
    }
  }

  /** Instant 0 ms local draft creation (`draft-<uuid>`), no network wait. */
  async createInstantDraft(params?: {
    draft_id?: string | null;
    title?: string | null;
    project_id?: string | null;
    surface?: string | null;
  }): Promise<HydratedConversation> {
    const created = await localDb.createDraftConversation(params);
    await this.refreshConversationsFromDb();
    return localConversationToUi(created);
  }

  /** Atomically promote a local `draft-<uuid>` to a canonical server conversation ID. */
  async promoteDraftToReal(
    draftId: string,
    realId: string,
    title?: string | null
  ): Promise<HydratedConversation | null> {
    const promoted = await localDb.promoteDraftConversation(draftId, realId, title ?? null);
    rebindOutboxConversation(draftId, realId);
    if (this.activeConversationId === draftId) {
      this.activeConversationId = realId;
      if (isTauriEnvironment()) {
        await invokeCommand<boolean>('conversation_events_start', {
          conversation_id: realId,
          owner_id: this.activeOwnerId,
          after: null,
          gateway_url: null,
        }).catch(() => false);
      }
    }
    await this.refreshConversationsFromDb();
    await this.refreshMessagesFromDb(realId);
    return promoted ? localConversationToUi(promoted) : null;
  }

  /** Persist an optimistic outgoing user message into SQLite before the network round-trip finishes. */
  async recordOptimisticSend(params: {
    clientMsgId?: string;
    conversationId: string;
    ownerId: string;
    text: string;
    surface?: string;
    attachments?: unknown[];
    optimisticState?: 'sending' | 'queued';
  }): Promise<LocalMessage> {
    const msg = buildOptimisticUserMessage(params);
    await localDb.upsertMessages([msg]);
    await this.refreshMessagesFromDb(params.conversationId);
    return msg;
  }

  /** Reconcile an optimistic user message with the authoritative `POST /v1/chat/send` response. */
  async reconcileSendResponse(params: {
    clientMsgId: string;
    conversationId: string;
    serverMessageId?: string | null;
    userSeq?: number | null;
    ts?: string | null;
  }): Promise<void> {
    const serverId = asString(params.serverMessageId);
    const seq = typeof params.userSeq === 'number' && Number.isFinite(params.userSeq) ? params.userSeq : 0;
    if (serverId) {
      await localDb.reconcileOptimisticMessage({
        client_msg_id: params.clientMsgId,
        server_id: serverId,
        conversation_id: params.conversationId,
        seq,
        ts: params.ts ?? null,
      });
    } else {
      await localDb.setMessageOptimisticState(params.clientMsgId, null);
    }
    await this.refreshMessagesFromDb(params.conversationId);
  }
}

export const realtimeSync = new RealtimeSyncController();
