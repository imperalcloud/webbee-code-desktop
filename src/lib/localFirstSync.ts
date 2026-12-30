/**
 * Local-First Optimistic Mutation Queue & Overlay Reconciliation (SSoT).
 *
 * Guarantees that EVERY user action (create chat, rename chat/project/agent,
 * delete chat/project/routine, pin chat, assign chat to project, create/pause routine)
 * applies immediately in UI + local persistence (0 ms perceived latency), and syncs
 * asynchronously to the Imperal Gateway in the background with:
 * - Zero-Trust per-user isolation (scoped by account owner, wiped on logout/switch)
 * - Smart coalescing (multiple renames merge; deleting an unsynced draft cancels create)
 * - ID promotion/remapping (draft-<uuid> -> server conv id, proj_<local> -> cloud project id,
 *   local_routine_<uuid> -> server automation id)
 * - Pending overlays so concurrent GET/SSE syncs NEVER revert in-flight local edits
 *   or resurrect locally deleted items
 * - Automatic offline persistence and retry on reconnect
 */

import { isDraftConversationId } from './localDb';
import { isNetworkFailure } from './outbox';
import { isHttpForbiddenError, isHttpNotFoundError } from './scopedDeletion';
import type { CreateRoutineRequest } from './projectRoutines';

export type LocalMutationPayload =
  | {
      kind: 'conv_create';
      tempId: string;
      title: string;
      projectId: string | null;
      surface: string;
    }
  | {
      kind: 'conv_rename';
      convId: string;
      title: string;
    }
  | {
      kind: 'conv_pin';
      convId: string;
      pinned: boolean;
    }
  | {
      kind: 'conv_assign_project';
      convId: string;
      projectId: string | null;
      prevProjectId?: string | null;
    }
  | {
      kind: 'conv_delete';
      convId: string;
    }
  | {
      kind: 'project_create';
      tempId: string;
      name: string;
      description?: string | null;
      icon?: string | null;
      color?: string | null;
    }
  | {
      kind: 'project_rename';
      projectId: string;
      name: string;
      prevName?: string;
    }
  | {
      kind: 'project_delete';
      projectId: string;
    }
  | {
      kind: 'agent_rename';
      sessionId: string;
      label: string;
    }
  | {
      kind: 'agent_mode';
      sessionId: string;
      mode: string;
    }
  | {
      kind: 'agent_tier';
      sessionId: string;
      tier: string;
    }
  | {
      kind: 'routine_create';
      tempId: string;
      request: CreateRoutineRequest;
    }
  | {
      kind: 'routine_pause';
      automationId: string;
      currentlyPaused: boolean;
      nextStatus: 'active' | 'paused';
    }
  | {
      kind: 'routine_delete';
      automationId: string;
    };

export type LocalMutationKind = LocalMutationPayload['kind'];

export interface LocalMutationEntry {
  id: string;
  owner: string;
  payload: LocalMutationPayload;
  createdAt: string;
  attempts: number;
}

export type LocalMutationExecResult =
  | { status: 'done'; promotedId?: string; promotedTitle?: string | null; promotedEntity?: unknown }
  | { status: 'retry'; error?: string; retryAfterMs?: number }
  | { status: 'reject'; error: string; forbidden?: boolean };

export interface LocalMutationIdPromotion {
  entity: 'conversation' | 'project' | 'routine';
  tempId: string;
  realId: string;
  title?: string | null;
  entityData?: unknown;
}

export interface LocalMutationRejection {
  entry: LocalMutationEntry;
  error: string;
  forbidden: boolean;
}

export type LocalMutationExecutor = (
  entry: LocalMutationEntry
) => Promise<LocalMutationExecResult>;

const STORAGE_KEY = 'webbee_desktop_local_mutations_v1';
const TOMBSTONES_STORAGE_KEY = 'webbee_desktop_delete_tombstones_v1';
const CROSS_WINDOW_CHANNEL_NAME = 'webbee_desktop_local_mutations_sync_v1';
const MAX_ENTRIES = 5000;
const MAX_TOMBSTONES_PER_BUCKET = 5000;
const MAX_AGE_MS = 7 * 24 * 3600 * 1000;
const MAX_NON_IDEMPOTENT_CREATE_ATTEMPTS = 3;
const POST_DELETE_TOMBSTONE_TTL_MS = 10 * 60_000;
const DELETE_CONCURRENCY = 4;

let activeOwner: string | null = null;
let workerStarted = false;
let activeDrainPromise: Promise<void> | null = null;
let activeExecutor: LocalMutationExecutor | null = null;
let activeConnectivityGetter: (() => string) | null = null;
let retryNotBeforeMs = 0;
let retryTimer: ReturnType<typeof setTimeout> | null = null;

// Persistent per-user post-delete tombstone store (backed by localStorage + cross-window sync)
// so restarts, concurrent Desktop windows, in-flight GET /v1/conversations, or stale SSE frames
// can NEVER resurrect a locally deleted chat/project/routine.
type TombstoneEntity = 'conversation' | 'project' | 'routine';
interface TombstoneRecord {
  expiresAt: number;
  recordedAt: number;
}
const recentlyDeletedTombstones = new Map<string, Map<string, TombstoneRecord>>();
let tombstonesStorageRef: Storage | null = null;
let tombstonesHydrated = false;
let crossWindowChannel: BroadcastChannel | null = null;

function tombstoneKey(owner: string, entity: TombstoneEntity): string {
  return `${owner}::${entity}`;
}

function getLocalStorageSafe(): Storage | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage ?? null;
  } catch {
    return null;
  }
}

function ensureCrossWindowChannel(): BroadcastChannel | null {
  if (crossWindowChannel) return crossWindowChannel;
  if (typeof BroadcastChannel !== 'function') return null;
  try {
    crossWindowChannel = new BroadcastChannel(CROSS_WINDOW_CHANNEL_NAME);
    return crossWindowChannel;
  } catch {
    return null;
  }
}

function broadcastCrossWindowSync(reason: 'queue' | 'tombstones' | 'clear'): void {
  const ch = ensureCrossWindowChannel();
  if (!ch) return;
  try {
    ch.postMessage({
      owner: activeOwner,
      reason,
      ts: Date.now(),
    });
  } catch {
    // ignore closed/unsupported BroadcastChannel
  }
}

function hydrateTombstonesFromStorage(force = false): void {
  const storage = getLocalStorageSafe();
  if (!force && tombstonesHydrated && tombstonesStorageRef === storage) {
    return;
  }
  tombstonesStorageRef = storage;
  tombstonesHydrated = true;
  recentlyDeletedTombstones.clear();
  if (!storage) return;
  try {
    const raw = storage.getItem(TOMBSTONES_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
    const now = Date.now();
    for (const [key, rawBucket] of Object.entries(parsed as Record<string, unknown>)) {
      if (!rawBucket || typeof rawBucket !== 'object' || Array.isArray(rawBucket)) continue;
      const bucket = new Map<string, TombstoneRecord>();
      for (const [id, val] of Object.entries(rawBucket as Record<string, unknown>)) {
        const cleanId = id.trim();
        if (!cleanId) continue;
        let expiresAt = 0;
        let recordedAt = now;
        if (typeof val === 'number' && Number.isFinite(val)) {
          expiresAt = val;
          recordedAt = Math.max(0, val - POST_DELETE_TOMBSTONE_TTL_MS);
        } else if (val && typeof val === 'object' && !Array.isArray(val)) {
          const rec = val as Record<string, unknown>;
          if (typeof rec.expiresAt === 'number' && Number.isFinite(rec.expiresAt)) {
            expiresAt = rec.expiresAt;
          }
          if (typeof rec.recordedAt === 'number' && Number.isFinite(rec.recordedAt)) {
            recordedAt = rec.recordedAt;
          } else {
            recordedAt = Math.max(0, expiresAt - POST_DELETE_TOMBSTONE_TTL_MS);
          }
        }
        if (expiresAt > now) {
          bucket.set(cleanId, { expiresAt, recordedAt });
        }
      }
      if (bucket.size > 0) {
        recentlyDeletedTombstones.set(key, bucket);
      }
    }
  } catch {
    // ignore corrupt storage
  }
}

function persistTombstonesToStorage(): void {
  const storage = getLocalStorageSafe();
  tombstonesStorageRef = storage;
  tombstonesHydrated = true;
  if (!storage) return;
  const now = Date.now();
  const serialized: Record<string, Record<string, TombstoneRecord>> = {};
  let totalKeys = 0;
  for (const [key, bucket] of recentlyDeletedTombstones.entries()) {
    const out: Record<string, TombstoneRecord> = {};
    const liveEntries: Array<[string, TombstoneRecord]> = [];
    for (const [id, rec] of bucket.entries()) {
      if (rec.expiresAt > now) {
        liveEntries.push([id, rec]);
      } else {
        bucket.delete(id);
      }
    }
    const bounded =
      liveEntries.length > MAX_TOMBSTONES_PER_BUCKET
        ? liveEntries.slice(-MAX_TOMBSTONES_PER_BUCKET)
        : liveEntries;
    if (bounded.length > 0) {
      for (const [id, rec] of bounded) {
        out[id] = rec;
      }
      serialized[key] = out;
      totalKeys += bounded.length;
    } else {
      recentlyDeletedTombstones.delete(key);
    }
  }
  try {
    if (totalKeys === 0) {
      storage.removeItem(TOMBSTONES_STORAGE_KEY);
    } else {
      storage.setItem(TOMBSTONES_STORAGE_KEY, JSON.stringify(serialized));
    }
  } catch {
    // QuotaExceededError fallback: keep authoritative tombstones in memory
    try {
      storage.removeItem(TOMBSTONES_STORAGE_KEY);
    } catch {
      // ignore
    }
  }
}

function recordPostDeleteTombstone(entity: TombstoneEntity, id: string, ttlMs = POST_DELETE_TOMBSTONE_TTL_MS): void {
  const cleanId = id.trim();
  if (!activeOwner || !cleanId) return;
  hydrateTombstonesFromStorage();
  const key = tombstoneKey(activeOwner, entity);
  let bucket = recentlyDeletedTombstones.get(key);
  if (!bucket) {
    bucket = new Map<string, TombstoneRecord>();
    recentlyDeletedTombstones.set(key, bucket);
  }
  const now = Date.now();
  const existing = bucket.get(cleanId);
  bucket.set(cleanId, {
    expiresAt: now + ttlMs,
    recordedAt: existing ? Math.min(existing.recordedAt, now) : now,
  });
  persistTombstonesToStorage();
  broadcastCrossWindowSync('tombstones');
}

function collectActiveTombstones(entity: TombstoneEntity): Set<string> {
  const out = new Set<string>();
  if (!activeOwner) return out;
  hydrateTombstonesFromStorage();
  const key = tombstoneKey(activeOwner, entity);
  const bucket = recentlyDeletedTombstones.get(key);
  if (!bucket || bucket.size === 0) return out;
  const now = Date.now();
  let removedExpired = false;
  for (const [id, rec] of bucket.entries()) {
    if (rec.expiresAt > now) {
      out.add(id);
    } else {
      bucket.delete(id);
      removedExpired = true;
    }
  }
  if (bucket.size === 0) {
    recentlyDeletedTombstones.delete(key);
    removedExpired = true;
  }
  if (removedExpired) {
    persistTombstonesToStorage();
  }
  return out;
}

function clearPostDeleteTombstone(entity: TombstoneEntity, id: string): void {
  const cleanId = id.trim();
  if (!activeOwner || !cleanId) return;
  hydrateTombstonesFromStorage();
  const key = tombstoneKey(activeOwner, entity);
  const bucket = recentlyDeletedTombstones.get(key);
  if (!bucket) return;
  if (!bucket.delete(cleanId)) return;
  if (bucket.size === 0) {
    recentlyDeletedTombstones.delete(key);
  }
  persistTombstonesToStorage();
  broadcastCrossWindowSync('tombstones');
}

/**
 * Clean up persisted tombstones whose IDs are confirmed absent from a complete, authoritative
 * server snapshot and have no pending local `*_delete` mutation still queued.
 */
export function pruneConfirmedAbsentTombstones(
  entity: TombstoneEntity,
  authoritativeServerIds: ReadonlySet<string>,
  opts?: { minAgeMs?: number; nowMs?: number }
): string[] {
  if (!activeOwner) return [];
  hydrateTombstonesFromStorage();
  const key = tombstoneKey(activeOwner, entity);
  const bucket = recentlyDeletedTombstones.get(key);
  if (!bucket || bucket.size === 0) return [];

  const pendingDeleteIds = new Set<string>();
  for (const e of readOwn()) {
    if (entity === 'conversation' && e.payload.kind === 'conv_delete') {
      pendingDeleteIds.add(e.payload.convId);
    } else if (entity === 'project' && e.payload.kind === 'project_delete') {
      pendingDeleteIds.add(e.payload.projectId);
    } else if (entity === 'routine' && e.payload.kind === 'routine_delete') {
      pendingDeleteIds.add(e.payload.automationId);
    }
  }

  const now = opts?.nowMs ?? Date.now();
  const minAgeMs = opts?.minAgeMs ?? 15_000;
  const pruned: string[] = [];

  for (const [id, rec] of bucket.entries()) {
    if (rec.expiresAt <= now) {
      bucket.delete(id);
      pruned.push(id);
      continue;
    }
    if (pendingDeleteIds.has(id) || authoritativeServerIds.has(id)) continue;
    if (now - rec.recordedAt >= minAgeMs) {
      bucket.delete(id);
      pruned.push(id);
    }
  }

  if (bucket.size === 0) {
    recentlyDeletedTombstones.delete(key);
  }
  if (pruned.length > 0) {
    persistTombstonesToStorage();
    notifyChange();
  }
  return pruned;
}

/**
 * Reload local mutation queue and persisted deletion tombstones from storage
 * (invoked automatically on cross-window `storage` / `BroadcastChannel` events).
 */
export function syncLocalMutationsFromStorage(changedKey?: string | null): void {
  const key = changedKey ?? null;
  let relevant = false;
  if (key === null || key === STORAGE_KEY) {
    memoryQueue = null;
    relevant = true;
  }
  if (key === null || key === TOMBSTONES_STORAGE_KEY) {
    hydrateTombstonesFromStorage(true);
    relevant = true;
  }
  if (!relevant) return;
  notifyChange();
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    try {
      window.dispatchEvent(
        new CustomEvent('webbee:local-mutations-changed', {
          detail: { owner: activeOwner, key },
        })
      );
    } catch {
      // ignore outside browser DOM
    }
  }
}

function clearRetryBackoff(): void {
  retryNotBeforeMs = 0;
  if (retryTimer !== null) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }
}

function scheduleRetryDrain(delayMs: number): void {
  const bounded = Math.max(50, Math.min(Math.round(delayMs), 120_000));
  retryNotBeforeMs = Date.now() + bounded;
  if (retryTimer !== null) {
    clearTimeout(retryTimer);
  }
  retryTimer = setTimeout(() => {
    retryTimer = null;
    retryNotBeforeMs = 0;
    void triggerLocalMutationDrain();
  }, bounded);
}

function clearTombstonesForOwner(owner: string | null): void {
  hydrateTombstonesFromStorage();
  if (!owner) {
    recentlyDeletedTombstones.clear();
  } else {
    for (const entity of ['conversation', 'project', 'routine'] as const) {
      recentlyDeletedTombstones.delete(tombstoneKey(owner, entity));
    }
  }
  persistTombstonesToStorage();
  broadcastCrossWindowSync('clear');
}

// Authoritative in-memory mirror of the mutation queue (synced per window.localStorage instance).
// Prevents WebKit QuotaExceededError (e.g. when localStorage hits 5 MB) from silently failing
// removeEntryById() and causing completed `conv_create` entries to replay every 15 seconds forever.
let memoryQueue: LocalMutationEntry[] | null = null;
let memoryQueueStorageRef: Storage | null = null;

const changeListeners = new Set<() => void>();
const promotionListeners = new Set<(event: LocalMutationIdPromotion) => void>();
const rejectionListeners = new Set<(event: LocalMutationRejection) => void>();

// In-flight creation promises so callers (e.g. handleSendText) never double-create a draft
const inFlightPromotions = new Map<string, Promise<string | null>>();
const inFlightResolvers = new Map<string, (realId: string | null) => void>();
// Resolved tempId -> realId cache for current session (handles late callers cleanly)
const resolvedIdMap = new Map<string, string>();
// TempIds whose non-idempotent create was already settled (promoted or permanently rejected) this session
const settledCreateTempIds = new Set<string>();
// IDs currently being executed in drain loop (prevents coalescing from cancelling an already-sent mutation)
const inFlightEntryIds = new Set<string>();

function randomId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

export function makeLocalRoutineId(): string {
  return `local_routine_${randomId()}`;
}

export function isLocalRoutineId(id: string | null | undefined): boolean {
  return typeof id === 'string' && id.trim().startsWith('local_routine_');
}

function notifyChange(): void {
  for (const fn of changeListeners) {
    try {
      fn();
    } catch {
      // isolate listener errors
    }
  }
}

function notifyPromotion(ev: LocalMutationIdPromotion): void {
  resolvedIdMap.set(ev.tempId, ev.realId);
  const resolve = inFlightResolvers.get(ev.tempId);
  if (resolve) {
    inFlightResolvers.delete(ev.tempId);
    inFlightPromotions.delete(ev.tempId);
    resolve(ev.realId);
  }
  for (const fn of promotionListeners) {
    try {
      fn(ev);
    } catch {
      // isolate listener errors
    }
  }
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    try {
      window.dispatchEvent(new CustomEvent('webbee:local-id-promoted', { detail: ev }));
    } catch {
      // ignore outside browser DOM
    }
  }
}

function notifyRejection(ev: LocalMutationRejection): void {
  if (
    ev.entry.payload.kind === 'conv_create' ||
    ev.entry.payload.kind === 'project_create' ||
    ev.entry.payload.kind === 'routine_create'
  ) {
    const tempId = ev.entry.payload.tempId;
    const resolve = inFlightResolvers.get(tempId);
    if (resolve) {
      inFlightResolvers.delete(tempId);
      inFlightPromotions.delete(tempId);
      resolve(null);
    }
  }
  for (const fn of rejectionListeners) {
    try {
      fn(ev);
    } catch {
      // isolate listener errors
    }
  }
}

function readAllRaw(): LocalMutationEntry[] {
  const storage = typeof window !== 'undefined' ? window.localStorage ?? null : null;
  if (memoryQueue !== null && memoryQueueStorageRef === storage) {
    const now = Date.now();
    return memoryQueue.filter((e) => now - Date.parse(e.createdAt || '') < MAX_AGE_MS);
  }
  memoryQueueStorageRef = storage;
  if (!storage) {
    memoryQueue = [];
    return [];
  }
  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (!raw) {
      memoryQueue = [];
      return [];
    }
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      memoryQueue = [];
      return [];
    }
    const now = Date.now();
    const valid = parsed.filter(
      (e): e is LocalMutationEntry =>
        Boolean(
          e &&
            typeof e === 'object' &&
            typeof e.id === 'string' &&
            typeof e.owner === 'string' &&
            e.payload &&
            typeof e.payload === 'object' &&
            typeof e.payload.kind === 'string' &&
            now - Date.parse(e.createdAt || '') < MAX_AGE_MS
        )
    );
    memoryQueue = valid;
    return valid;
  } catch {
    memoryQueue = [];
    return [];
  }
}

function readOwn(): LocalMutationEntry[] {
  if (!activeOwner) return [];
  return readAllRaw().filter((e) => e.owner === activeOwner);
}

function writeAll(entries: LocalMutationEntry[]): void {
  const bounded = entries.slice(-MAX_ENTRIES);
  const storage = typeof window !== 'undefined' ? window.localStorage ?? null : null;
  memoryQueueStorageRef = storage;
  memoryQueue = bounded;
  if (storage) {
    try {
      if (bounded.length === 0) {
        // Removing the key never hits QuotaExceededError and guarantees no stale conv_create survives restart
        storage.removeItem(STORAGE_KEY);
      } else {
        storage.setItem(STORAGE_KEY, JSON.stringify(bounded));
      }
    } catch {
      // Storage quota exceeded (e.g. WebKit 5 MB cap): remove stale persisted queue so completed
      // conv_create entries can NEVER replay on next tick or restart; authoritative queue stays in memory.
      try {
        storage.removeItem(STORAGE_KEY);
      } catch {
        // ignore
      }
    }
  }
  notifyChange();
  broadcastCrossWindowSync('queue');
}

function writeOwn(own: LocalMutationEntry[]): void {
  if (!activeOwner) return;
  const others = readAllRaw().filter((e) => e.owner !== activeOwner);
  writeAll([...others, ...own]);
}

export function setLocalMutationOwner(ownerId: string | null): void {
  const clean = (ownerId || '').trim() || null;
  if (activeOwner !== clean) {
    clearRetryBackoff();
    resolvedIdMap.clear();
    settledCreateTempIds.clear();
    for (const [k, resolve] of inFlightResolvers.entries()) {
      resolve(null);
      inFlightResolvers.delete(k);
      inFlightPromotions.delete(k);
    }
  }
  activeOwner = clean;
  notifyChange();
  if (activeOwner && activeExecutor) {
    void triggerLocalMutationDrain();
  }
}

export function getLocalMutationOwner(): string | null {
  return activeOwner;
}

export function clearLocalMutations(): void {
  clearRetryBackoff();
  clearTombstonesForOwner(activeOwner);
  if (activeOwner) {
    writeOwn([]);
  } else {
    memoryQueue = [];
  }
  resolvedIdMap.clear();
  settledCreateTempIds.clear();
  for (const [k, resolve] of inFlightResolvers.entries()) {
    resolve(null);
    inFlightResolvers.delete(k);
    inFlightPromotions.delete(k);
  }
}

export function recordExternalPromotion(
  entity: 'conversation' | 'project' | 'routine',
  tempId: string,
  realId: string,
  title?: string | null
): void {
  const t = tempId.trim();
  const r = realId.trim();
  if (!t || !r) return;
  settledCreateTempIds.add(t);
  remapQueuedEntries(entity, t, r);
  const own = readOwn().filter((e) => {
    if (entity === 'conversation' && e.payload.kind === 'conv_create' && e.payload.tempId === t) return false;
    if (entity === 'project' && e.payload.kind === 'project_create' && e.payload.tempId === t) return false;
    if (entity === 'routine' && e.payload.kind === 'routine_create' && e.payload.tempId === t) return false;
    return true;
  });
  writeOwn(own);
  notifyPromotion({ entity, tempId: t, realId: r, title: title ?? undefined });
}

export function listLocalMutations(): LocalMutationEntry[] {
  return readOwn();
}

export function resolvePromotedId(id: string): string {
  return resolvedIdMap.get(id) ?? id;
}

/**
 * True when `tempId` already has a pending, in-flight, or settled `conv_create` mutation
 * (either promoted to a real ID or permanently failed/settled). Callers MUST NOT fire a
 * second raw `POST /v1/conversations` when this returns true.
 */
export function isConversationCreateTracked(tempId: string): boolean {
  const t = tempId.trim();
  if (!t) return false;
  if (resolvedIdMap.has(t) || settledCreateTempIds.has(t) || inFlightPromotions.has(t)) {
    return true;
  }
  return readOwn().some((e) => e.payload.kind === 'conv_create' && e.payload.tempId === t);
}

export function subscribeLocalMutations(fn: () => void): () => void {
  changeListeners.add(fn);
  return () => {
    changeListeners.delete(fn);
  };
}

export function subscribeIdPromotions(fn: (ev: LocalMutationIdPromotion) => void): () => void {
  promotionListeners.add(fn);
  return () => {
    promotionListeners.delete(fn);
  };
}

export function subscribeMutationRejections(fn: (ev: LocalMutationRejection) => void): () => void {
  rejectionListeners.add(fn);
  return () => {
    rejectionListeners.delete(fn);
  };
}

function ensureInFlightPromise(tempId: string): Promise<string | null> {
  const existing = inFlightPromotions.get(tempId);
  if (existing) return existing;
  const already = resolvedIdMap.get(tempId);
  if (already) return Promise.resolve(already);
  let resolveFn!: (val: string | null) => void;
  const p = new Promise<string | null>((resolve) => {
    resolveFn = resolve;
  });
  inFlightPromotions.set(tempId, p);
  inFlightResolvers.set(tempId, resolveFn);
  return p;
}

/**
 * Wait for a locally created draft conversation (`draft-*`) to receive its canonical
 * server ID from the background sync worker. Returns immediately if already promoted
 * or if no creation is pending for `convId`.
 */
export async function waitForConversationPromoted(
  convId: string,
  timeoutMs = 15_000
): Promise<string | null> {
  const already = resolvedIdMap.get(convId);
  if (already) return already;
  if (!isDraftConversationId(convId)) return convId;
  const hasPendingCreate = readOwn().some(
    (e) => e.payload.kind === 'conv_create' && e.payload.tempId === convId
  );
  if (!hasPendingCreate && !inFlightPromotions.has(convId)) {
    return null;
  }
  const p = ensureInFlightPromise(convId);
  void triggerLocalMutationDrain();
  return Promise.race([
    p,
    new Promise<null>((resolve) => setTimeout(() => resolve(null), timeoutMs)),
  ]);
}

function remapPayloadIds(
  payload: LocalMutationPayload,
  entity: 'conversation' | 'project' | 'routine',
  tempId: string,
  realId: string
): LocalMutationPayload {
  if (entity === 'conversation') {
    switch (payload.kind) {
      case 'conv_rename':
      case 'conv_pin':
      case 'conv_assign_project':
      case 'conv_delete':
        return payload.convId === tempId ? { ...payload, convId: realId } : payload;
      default:
        return payload;
    }
  }
  if (entity === 'project') {
    switch (payload.kind) {
      case 'project_rename':
      case 'project_delete':
        return payload.projectId === tempId ? { ...payload, projectId: realId } : payload;
      case 'conv_create':
        return payload.projectId === tempId ? { ...payload, projectId: realId } : payload;
      case 'conv_assign_project':
        return payload.projectId === tempId ? { ...payload, projectId: realId } : payload;
      case 'routine_create':
        return payload.request.projectId === tempId
          ? { ...payload, request: { ...payload.request, projectId: realId } }
          : payload;
      default:
        return payload;
    }
  }
  if (entity === 'routine') {
    switch (payload.kind) {
      case 'routine_pause':
      case 'routine_delete':
        return payload.automationId === tempId ? { ...payload, automationId: realId } : payload;
      default:
        return payload;
    }
  }
  return payload;
}

function remapQueuedEntries(
  entity: 'conversation' | 'project' | 'routine',
  tempId: string,
  realId: string
): void {
  const own = readOwn();
  let changed = false;
  const next = own.map((entry) => {
    const updated = remapPayloadIds(entry.payload, entity, tempId, realId);
    if (updated !== entry.payload) {
      changed = true;
      return { ...entry, payload: updated };
    }
    return entry;
  });
  if (changed) writeOwn(next);
}

/**
 * Enqueue a local-first mutation for background server synchronization.
 * Applies smart coalescing so rapid edits (e.g. multiple renames, pin toggles,
 * or deleting an unsynced draft) send only the minimal canonical requests.
 */
export function enqueueLocalMutation(rawPayload: LocalMutationPayload): LocalMutationEntry | null {
  if (!activeOwner) return null;

  // Remap against any already-promoted temp IDs in this session
  let remapped: LocalMutationPayload = rawPayload;
  for (const [tempId, realId] of resolvedIdMap.entries()) {
    if (isDraftConversationId(tempId)) {
      remapped = remapPayloadIds(remapped, 'conversation', tempId, realId);
    } else if (isLocalRoutineId(tempId)) {
      remapped = remapPayloadIds(remapped, 'routine', tempId, realId);
    } else {
      remapped = remapPayloadIds(remapped, 'project', tempId, realId);
    }
  }
  const payload = remapped;
  let storedPayload: LocalMutationPayload = payload;

  let own = readOwn();
  const now = new Date().toISOString();

  // --- Coalescing rules ---
  if (payload.kind === 'conv_create') {
    if (resolvedIdMap.has(payload.tempId) || settledCreateTempIds.has(payload.tempId)) {
      return null;
    }
    const existingCreate = own.find(
      (e) => e.payload.kind === 'conv_create' && e.payload.tempId === payload.tempId
    );
    if (existingCreate) {
      ensureInFlightPromise(payload.tempId);
      void triggerLocalMutationDrain();
      return existingCreate;
    }
    ensureInFlightPromise(payload.tempId);
  } else if (payload.kind === 'project_create') {
    if (resolvedIdMap.has(payload.tempId) || settledCreateTempIds.has(payload.tempId)) {
      return null;
    }
    const existingCreate = own.find(
      (e) => e.payload.kind === 'project_create' && e.payload.tempId === payload.tempId
    );
    if (existingCreate) {
      ensureInFlightPromise(payload.tempId);
      void triggerLocalMutationDrain();
      return existingCreate;
    }
    ensureInFlightPromise(payload.tempId);
  } else if (payload.kind === 'routine_create') {
    if (resolvedIdMap.has(payload.tempId) || settledCreateTempIds.has(payload.tempId)) {
      return null;
    }
    const existingCreate = own.find(
      (e) => e.payload.kind === 'routine_create' && e.payload.tempId === payload.tempId
    );
    if (existingCreate) {
      ensureInFlightPromise(payload.tempId);
      void triggerLocalMutationDrain();
      return existingCreate;
    }
    ensureInFlightPromise(payload.tempId);
  } else if (payload.kind === 'conv_rename') {
    // If conv_create for this draft is still queued (not yet in flight), fold title right into it!
    const createIdx = own.findIndex(
      (e) =>
        !inFlightEntryIds.has(e.id) &&
        e.payload.kind === 'conv_create' &&
        e.payload.tempId === payload.convId
    );
    if (createIdx >= 0) {
      const existing = own[createIdx];
      if (existing.payload.kind === 'conv_create') {
        own[createIdx] = {
          ...existing,
          payload: { ...existing.payload, title: payload.title },
        };
        writeOwn(own);
        void triggerLocalMutationDrain();
        return own[createIdx];
      }
    }
    own = own.filter(
      (e) =>
        !(
          !inFlightEntryIds.has(e.id) &&
          e.payload.kind === 'conv_rename' &&
          e.payload.convId === payload.convId
        )
    );
  } else if (payload.kind === 'conv_pin') {
    own = own.filter(
      (e) =>
        !(
          !inFlightEntryIds.has(e.id) &&
          e.payload.kind === 'conv_pin' &&
          e.payload.convId === payload.convId
        )
    );
  } else if (payload.kind === 'conv_assign_project') {
    const createIdx = own.findIndex(
      (e) =>
        !inFlightEntryIds.has(e.id) &&
        e.payload.kind === 'conv_create' &&
        e.payload.tempId === payload.convId
    );
    if (createIdx >= 0) {
      const existing = own[createIdx];
      if (existing.payload.kind === 'conv_create') {
        own[createIdx] = {
          ...existing,
          payload: { ...existing.payload, projectId: payload.projectId },
        };
        writeOwn(own);
        void triggerLocalMutationDrain();
        return own[createIdx];
      }
    }
    const prevAssign = own.find(
      (e) =>
        !inFlightEntryIds.has(e.id) &&
        e.payload.kind === 'conv_assign_project' &&
        e.payload.convId === payload.convId
    );
    if (
      prevAssign &&
      prevAssign.payload.kind === 'conv_assign_project' &&
      prevAssign.payload.prevProjectId !== undefined
    ) {
      storedPayload = { ...payload, prevProjectId: prevAssign.payload.prevProjectId };
    }
    own = own.filter(
      (e) =>
        !(
          !inFlightEntryIds.has(e.id) &&
          e.payload.kind === 'conv_assign_project' &&
          e.payload.convId === payload.convId
        )
    );
  } else if (payload.kind === 'conv_delete') {
    recordPostDeleteTombstone('conversation', payload.convId);
    const unsentCreate = own.find(
      (e) =>
        !inFlightEntryIds.has(e.id) &&
        e.payload.kind === 'conv_create' &&
        e.payload.tempId === payload.convId
    );
    // Drop any unsent edits for this conversation
    own = own.filter((e) => {
      if (inFlightEntryIds.has(e.id)) return true;
      const p = e.payload;
      if (p.kind === 'conv_create' && p.tempId === payload.convId) return false;
      if (
        (p.kind === 'conv_rename' ||
          p.kind === 'conv_pin' ||
          p.kind === 'conv_assign_project' ||
          p.kind === 'conv_delete') &&
        p.convId === payload.convId
      ) {
        return false;
      }
      return true;
    });
    if (unsentCreate) {
      // Never hit server at all — created and deleted purely locally
      const resolve = inFlightResolvers.get(payload.convId);
      if (resolve) {
        inFlightResolvers.delete(payload.convId);
        inFlightPromotions.delete(payload.convId);
        resolve(null);
      }
      writeOwn(own);
      return null;
    }
  } else if (payload.kind === 'project_rename') {
    const createIdx = own.findIndex(
      (e) =>
        !inFlightEntryIds.has(e.id) &&
        e.payload.kind === 'project_create' &&
        e.payload.tempId === payload.projectId
    );
    if (createIdx >= 0) {
      const existing = own[createIdx];
      if (existing.payload.kind === 'project_create') {
        own[createIdx] = {
          ...existing,
          payload: { ...existing.payload, name: payload.name },
        };
        writeOwn(own);
        void triggerLocalMutationDrain();
        return own[createIdx];
      }
    }
    const prevRename = own.find(
      (e) =>
        !inFlightEntryIds.has(e.id) &&
        e.payload.kind === 'project_rename' &&
        e.payload.projectId === payload.projectId
    );
    if (
      prevRename &&
      prevRename.payload.kind === 'project_rename' &&
      prevRename.payload.prevName !== undefined
    ) {
      storedPayload = { ...payload, prevName: prevRename.payload.prevName };
    }
    own = own.filter(
      (e) =>
        !(
          !inFlightEntryIds.has(e.id) &&
          e.payload.kind === 'project_rename' &&
          e.payload.projectId === payload.projectId
        )
    );
  } else if (payload.kind === 'project_delete') {
    recordPostDeleteTombstone('project', payload.projectId);
    const unsentCreate = own.find(
      (e) =>
        !inFlightEntryIds.has(e.id) &&
        e.payload.kind === 'project_create' &&
        e.payload.tempId === payload.projectId
    );
    own = own.filter((e) => {
      if (inFlightEntryIds.has(e.id)) return true;
      const p = e.payload;
      if (p.kind === 'project_create' && p.tempId === payload.projectId) return false;
      if (
        (p.kind === 'project_rename' || p.kind === 'project_delete') &&
        p.projectId === payload.projectId
      ) {
        return false;
      }
      return true;
    });
    if (unsentCreate) {
      const resolve = inFlightResolvers.get(payload.projectId);
      if (resolve) {
        inFlightResolvers.delete(payload.projectId);
        inFlightPromotions.delete(payload.projectId);
        resolve(null);
      }
      writeOwn(own);
      return null;
    }
  } else if (payload.kind === 'agent_rename') {
    own = own.filter(
      (e) =>
        !(
          !inFlightEntryIds.has(e.id) &&
          e.payload.kind === 'agent_rename' &&
          e.payload.sessionId === payload.sessionId
        )
    );
  } else if (payload.kind === 'agent_mode') {
    own = own.filter(
      (e) =>
        !(
          !inFlightEntryIds.has(e.id) &&
          e.payload.kind === 'agent_mode' &&
          e.payload.sessionId === payload.sessionId
        )
    );
  } else if (payload.kind === 'agent_tier') {
    own = own.filter(
      (e) =>
        !(
          !inFlightEntryIds.has(e.id) &&
          e.payload.kind === 'agent_tier' &&
          e.payload.sessionId === payload.sessionId
        )
    );
  } else if (payload.kind === 'routine_pause') {
    own = own.filter(
      (e) =>
        !(
          !inFlightEntryIds.has(e.id) &&
          e.payload.kind === 'routine_pause' &&
          e.payload.automationId === payload.automationId
        )
    );
  } else if (payload.kind === 'routine_delete') {
    recordPostDeleteTombstone('routine', payload.automationId);
    const unsentCreate = own.find(
      (e) =>
        !inFlightEntryIds.has(e.id) &&
        e.payload.kind === 'routine_create' &&
        e.payload.tempId === payload.automationId
    );
    own = own.filter((e) => {
      if (inFlightEntryIds.has(e.id)) return true;
      const p = e.payload;
      if (p.kind === 'routine_create' && p.tempId === payload.automationId) return false;
      if (
        (p.kind === 'routine_pause' || p.kind === 'routine_delete') &&
        p.automationId === payload.automationId
      ) {
        return false;
      }
      return true;
    });
    if (unsentCreate) {
      const resolve = inFlightResolvers.get(payload.automationId);
      if (resolve) {
        inFlightResolvers.delete(payload.automationId);
        inFlightPromotions.delete(payload.automationId);
        resolve(null);
      }
      writeOwn(own);
      return null;
    }
  }

  const entry: LocalMutationEntry = {
    id: `lm_${randomId()}`,
    owner: activeOwner,
    payload: storedPayload,
    createdAt: now,
    attempts: 0,
  };
  own.push(entry);
  writeOwn(own);
  void triggerLocalMutationDrain();
  return entry;
}

function removeEntryById(entryId: string): void {
  writeOwn(readOwn().filter((e) => e.id !== entryId));
}

function bumpEntryAttempts(entryId: string): void {
  writeOwn(readOwn().map((e) => (e.id === entryId ? { ...e, attempts: e.attempts + 1 } : e)));
}

function convIdOfPayload(payload: LocalMutationPayload): string | null {
  switch (payload.kind) {
    case 'conv_create':
      return payload.tempId;
    case 'conv_rename':
    case 'conv_pin':
    case 'conv_assign_project':
    case 'conv_delete':
      return payload.convId;
    default:
      return null;
  }
}

async function executeMutationEntry(
  executor: LocalMutationExecutor,
  entry: LocalMutationEntry
): Promise<{ entry: LocalMutationEntry; nextAttempts: number; res: LocalMutationExecResult }> {
  inFlightEntryIds.add(entry.id);
  const nextAttempts = entry.attempts + 1;
  bumpEntryAttempts(entry.id);
  let res: LocalMutationExecResult;
  try {
    res = await executor(entry);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (isHttpNotFoundError(err) && entry.payload.kind.endsWith('_delete')) {
      res = { status: 'done' };
    } else if (isNetworkFailure(msg)) {
      res = { status: 'retry', error: msg };
    } else {
      res = { status: 'reject', error: msg, forbidden: isHttpForbiddenError(err) };
    }
  } finally {
    inFlightEntryIds.delete(entry.id);
  }
  return { entry, nextAttempts, res };
}

/**
 * Trigger background drain immediately if a worker is registered and online.
 * Safe to call repeatedly — concurrent calls coalesce via `activeDrainPromise`.
 * Idempotent `conv_delete` mutations run with bounded parallelism (`DELETE_CONCURRENCY`)
 * so bulk deletions complete rapidly without stalling on a single transient failure,
 * while strictly honoring HTTP 429 `retryAfterMs` backoff and treating HTTP 404 as `done`.
 */
export async function triggerLocalMutationDrain(): Promise<void> {
  if (!activeExecutor || !activeOwner) return;
  if (activeConnectivityGetter && activeConnectivityGetter() !== 'online') return;
  if (retryNotBeforeMs > Date.now()) return;
  if (activeDrainPromise) {
    return activeDrainPromise;
  }
  let finished = false;
  let run!: Promise<void>;
  run = (async () => {
    try {
      // Yield one microtask so `activeDrainPromise = run` is always assigned before `finally` can run,
      // and so synchronous bursts of enqueueLocalMutation() coalesce before hitting the network.
      await Promise.resolve();
      const deferredRetryIds = new Set<string>();
      while (activeOwner && activeExecutor) {
        if (activeConnectivityGetter && activeConnectivityGetter() !== 'online') break;
        if (retryNotBeforeMs > Date.now()) break;
        const queue = readOwn();
        if (queue.length === 0) break;
        const eligible = queue.filter(
          (e) => !inFlightEntryIds.has(e.id) && !deferredRetryIds.has(e.id)
        );
        if (eligible.length === 0) break;

        // Bounded parallel execution for independent idempotent `conv_delete` entries
        if (eligible[0].payload.kind === 'conv_delete') {
          const executor = activeExecutor;
          const batch: LocalMutationEntry[] = [];
          const seenConvIds = new Set<string>();
          const blockedConvIds = new Set<string>();
          for (const qItem of queue) {
            const cid = convIdOfPayload(qItem.payload);
            if (qItem.payload.kind !== 'conv_delete') {
              if (cid) blockedConvIds.add(cid);
              continue;
            }
            if (inFlightEntryIds.has(qItem.id) || deferredRetryIds.has(qItem.id)) continue;
            if (blockedConvIds.has(qItem.payload.convId) || seenConvIds.has(qItem.payload.convId)) {
              continue;
            }
            seenConvIds.add(qItem.payload.convId);
            batch.push(qItem);
            if (batch.length >= DELETE_CONCURRENCY) break;
          }
          if (batch.length === 0) break;

          const outcomes = await Promise.all(
            batch.map((item) => executeMutationEntry(executor, item))
          );

          let maxRetryAfterMs = 0;
          let retryCount = 0;
          let settledCount = 0;

          for (const { entry, res } of outcomes) {
            if (res.status === 'retry') {
              retryCount += 1;
              deferredRetryIds.add(entry.id);
              if (
                typeof res.retryAfterMs === 'number' &&
                Number.isFinite(res.retryAfterMs) &&
                res.retryAfterMs > 0
              ) {
                maxRetryAfterMs = Math.max(maxRetryAfterMs, res.retryAfterMs);
              }
              continue;
            }

            settledCount += 1;
            removeEntryById(entry.id);

            if (res.status === 'done') {
              if (entry.payload.kind === 'conv_delete') {
                recordPostDeleteTombstone('conversation', entry.payload.convId);
              }
            } else if (res.status === 'reject') {
              if (entry.payload.kind === 'conv_delete') {
                clearPostDeleteTombstone('conversation', entry.payload.convId);
              }
              notifyRejection({
                entry,
                error: res.error,
                forbidden: Boolean(res.forbidden),
              });
            }
          }

          if (maxRetryAfterMs > 0) {
            scheduleRetryDrain(maxRetryAfterMs);
            break;
          }
          if (retryCount > 0 && settledCount === 0) {
            // Every delete in the batch failed transiently (e.g. offline/5xx); stop hammering until next tick.
            break;
          }
          continue;
        }

        const entry = eligible[0];
        const createTempId =
          entry.payload.kind === 'conv_create' ||
          entry.payload.kind === 'project_create' ||
          entry.payload.kind === 'routine_create'
            ? entry.payload.tempId
            : null;
        if (createTempId && (resolvedIdMap.has(createTempId) || settledCreateTempIds.has(createTempId))) {
          removeEntryById(entry.id);
          continue;
        }

        const { nextAttempts, res } = await executeMutationEntry(activeExecutor, entry);

        if (res.status === 'retry') {
          if (createTempId && nextAttempts >= MAX_NON_IDEMPOTENT_CREATE_ATTEMPTS) {
            // Hard safety ceiling: never loop non-idempotent POST creates forever on 15s timer
            settledCreateTempIds.add(createTempId);
            removeEntryById(entry.id);
            notifyRejection({
              entry: { ...entry, attempts: nextAttempts },
              error: res.error || 'Create mutation exceeded max retry attempts',
              forbidden: false,
            });
            continue;
          }
          if (typeof res.retryAfterMs === 'number' && Number.isFinite(res.retryAfterMs) && res.retryAfterMs > 0) {
            scheduleRetryDrain(res.retryAfterMs);
          }
          // Stop draining until next online event, backoff timer, interval tick, or explicit retry
          break;
        }

        if (createTempId) {
          settledCreateTempIds.add(createTempId);
        }
        removeEntryById(entry.id);

        if (res.status === 'done') {
          if (entry.payload.kind === 'project_delete') {
            recordPostDeleteTombstone('project', entry.payload.projectId);
          } else if (entry.payload.kind === 'routine_delete') {
            recordPostDeleteTombstone('routine', entry.payload.automationId);
          }
        }

        if (res.status === 'done' && res.promotedId) {
          if (entry.payload.kind === 'conv_create') {
            remapQueuedEntries('conversation', entry.payload.tempId, res.promotedId);
            notifyPromotion({
              entity: 'conversation',
              tempId: entry.payload.tempId,
              realId: res.promotedId,
              title: res.promotedTitle ?? entry.payload.title,
              entityData: res.promotedEntity,
            });
          } else if (entry.payload.kind === 'project_create') {
            remapQueuedEntries('project', entry.payload.tempId, res.promotedId);
            notifyPromotion({
              entity: 'project',
              tempId: entry.payload.tempId,
              realId: res.promotedId,
              title: res.promotedTitle ?? entry.payload.name,
              entityData: res.promotedEntity,
            });
          } else if (entry.payload.kind === 'routine_create') {
            remapQueuedEntries('routine', entry.payload.tempId, res.promotedId);
            notifyPromotion({
              entity: 'routine',
              tempId: entry.payload.tempId,
              realId: res.promotedId,
              title: res.promotedTitle ?? entry.payload.request.title,
              entityData: res.promotedEntity,
            });
          }
        } else if (res.status === 'reject') {
          if (entry.payload.kind === 'project_delete') {
            clearPostDeleteTombstone('project', entry.payload.projectId);
          } else if (entry.payload.kind === 'routine_delete') {
            clearPostDeleteTombstone('routine', entry.payload.automationId);
          }
          notifyRejection({
            entry,
            error: res.error,
            forbidden: Boolean(res.forbidden),
          });
        }
      }
    } finally {
      finished = true;
      if (activeDrainPromise === run) {
        activeDrainPromise = null;
      }
    }
  })();
  if (!finished) {
    activeDrainPromise = run;
  }
  return run;
}

export function startLocalMutationWorker(
  executor: LocalMutationExecutor,
  subscribeConnectivity: (fn: (state: string) => void) => () => void,
  getConnectivity: () => string
): () => void {
  if (workerStarted) {
    activeExecutor = executor;
    activeConnectivityGetter = getConnectivity;
    return () => {};
  }
  workerStarted = true;
  activeExecutor = executor;
  activeConnectivityGetter = getConnectivity;

  const onStorage = (ev: StorageEvent) => {
    if (ev.key === null || ev.key === STORAGE_KEY || ev.key === TOMBSTONES_STORAGE_KEY) {
      syncLocalMutationsFromStorage(ev.key);
    }
  };
  const hasWindowListeners =
    typeof window !== 'undefined' &&
    typeof window.addEventListener === 'function' &&
    typeof window.removeEventListener === 'function';
  if (hasWindowListeners) {
    window.addEventListener('storage', onStorage);
  }

  const ch = ensureCrossWindowChannel();
  const onChannelMessage = (ev: MessageEvent) => {
    const data = ev?.data as { owner?: string | null; reason?: string } | null;
    if (data && data.owner && activeOwner && data.owner !== activeOwner) return;
    const key =
      data?.reason === 'queue'
        ? STORAGE_KEY
        : data?.reason === 'tombstones'
          ? TOMBSTONES_STORAGE_KEY
          : null;
    syncLocalMutationsFromStorage(key);
  };
  if (ch) {
    ch.addEventListener('message', onChannelMessage);
  }

  const unsub = subscribeConnectivity((state) => {
    if (state === 'online') void triggerLocalMutationDrain();
  });
  void triggerLocalMutationDrain();
  const timer = setInterval(() => void triggerLocalMutationDrain(), 15_000);

  return () => {
    unsub();
    clearInterval(timer);
    clearRetryBackoff();
    if (hasWindowListeners) {
      window.removeEventListener('storage', onStorage);
    }
    if (ch) {
      ch.removeEventListener('message', onChannelMessage);
      try {
        ch.close();
      } catch {
        // ignore
      }
      if (crossWindowChannel === ch) {
        crossWindowChannel = null;
      }
    }
    workerStarted = false;
    activeExecutor = null;
    activeConnectivityGetter = null;
  };
}

// ---------------------------------------------------------------------------
// Pending Overlay Reconcilers
// Ensure background GET / SSE refreshes NEVER revert in-flight local edits
// or resurrect locally deleted items.
// ---------------------------------------------------------------------------

export function getPendingLocalConversationIds(): Set<string> {
  const out = new Set<string>();
  for (const e of readOwn()) {
    if (e.payload.kind === 'conv_create') out.add(e.payload.tempId);
  }
  return out;
}

export function getDeletedConversationTombstones(): Set<string> {
  const out = collectActiveTombstones('conversation');
  for (const e of readOwn()) {
    if (e.payload.kind === 'conv_delete') out.add(e.payload.convId);
  }
  return out;
}

export function applyPendingConversationOverlays<
  T extends {
    id: string;
    title?: string;
    pinned?: boolean;
    project_id?: string | null;
    updated_at?: string;
  },
>(
  incoming: readonly T[],
  opts?: { preserveFrom?: readonly T[] }
): T[] {
  const queue = readOwn();
  const activeTombstones = collectActiveTombstones('conversation');
  if (queue.length === 0 && activeTombstones.size === 0) return [...incoming];

  const deleted = new Set<string>(activeTombstones);
  const renames = new Map<string, string>();
  const pins = new Map<string, boolean>();
  const projects = new Map<string, string | null>();
  const pendingCreates = new Set<string>();

  for (const e of queue) {
    const p = e.payload;
    if (p.kind === 'conv_delete') {
      deleted.add(p.convId);
    } else if (p.kind === 'conv_rename') {
      renames.set(p.convId, p.title);
    } else if (p.kind === 'conv_pin') {
      pins.set(p.convId, p.pinned);
    } else if (p.kind === 'conv_assign_project') {
      projects.set(p.convId, p.projectId);
    } else if (p.kind === 'conv_create') {
      pendingCreates.add(p.tempId);
    }
  }

  const seen = new Set<string>();
  const result: T[] = [];

  for (const item of incoming) {
    if (!item?.id || deleted.has(item.id)) continue;
    seen.add(item.id);
    let next = item;
    const patch: Partial<T> = {};
    let dirty = false;
    if (renames.has(item.id)) {
      patch.title = renames.get(item.id);
      dirty = true;
    }
    if (pins.has(item.id)) {
      patch.pinned = pins.get(item.id);
      dirty = true;
    }
    if (projects.has(item.id)) {
      patch.project_id = projects.get(item.id) ?? null;
      dirty = true;
    }
    if (dirty) next = { ...item, ...patch };
    result.push(next);
  }

  // Keep unsynced local draft chats that the server list does not yet know about
  if (pendingCreates.size > 0 && opts?.preserveFrom) {
    const extras: T[] = [];
    for (const prev of opts.preserveFrom) {
      if (!prev?.id || seen.has(prev.id) || deleted.has(prev.id)) continue;
      if (!pendingCreates.has(prev.id)) continue;
      seen.add(prev.id);
      const patch: Partial<T> = {};
      if (renames.has(prev.id)) patch.title = renames.get(prev.id);
      if (pins.has(prev.id)) patch.pinned = pins.get(prev.id);
      if (projects.has(prev.id)) patch.project_id = projects.get(prev.id) ?? null;
      extras.push({ ...prev, ...patch });
    }
    if (extras.length > 0) {
      return [...extras, ...result];
    }
  }

  return result;
}

export function applyPendingProjectOverlays<
  T extends { id: string; name: string; pending_cloud?: boolean; updated_at?: string },
>(
  incoming: readonly T[],
  opts?: { preserveFrom?: readonly T[] }
): T[] {
  const queue = readOwn();
  const activeTombstones = collectActiveTombstones('project');
  if (queue.length === 0 && activeTombstones.size === 0) return [...incoming];

  const deleted = new Set<string>(activeTombstones);
  const renames = new Map<string, string>();
  const pendingCreates = new Set<string>();

  for (const e of queue) {
    const p = e.payload;
    if (p.kind === 'project_delete') {
      deleted.add(p.projectId);
    } else if (p.kind === 'project_rename') {
      renames.set(p.projectId, p.name);
    } else if (p.kind === 'project_create') {
      pendingCreates.add(p.tempId);
    }
  }

  const seen = new Set<string>();
  const result: T[] = [];

  for (const item of incoming) {
    if (!item?.id || deleted.has(item.id)) continue;
    seen.add(item.id);
    if (renames.has(item.id)) {
      result.push({ ...item, name: renames.get(item.id)! });
    } else {
      result.push(item);
    }
  }

  if (pendingCreates.size > 0 && opts?.preserveFrom) {
    const extras: T[] = [];
    for (const prev of opts.preserveFrom) {
      if (!prev?.id || seen.has(prev.id) || deleted.has(prev.id)) continue;
      if (!pendingCreates.has(prev.id)) continue;
      seen.add(prev.id);
      extras.push(renames.has(prev.id) ? { ...prev, name: renames.get(prev.id)! } : prev);
    }
    if (extras.length > 0) {
      return [...extras, ...result];
    }
  }

  return result;
}

export function applyPendingRoutineOverlays<T extends Record<string, unknown>>(
  incoming: readonly T[],
  opts?: { preserveFrom?: readonly T[] }
): T[] {
  const queue = readOwn();
  const activeTombstones = collectActiveTombstones('routine');
  if (queue.length === 0 && activeTombstones.size === 0) return [...incoming];

  const deleted = new Set<string>(activeTombstones);
  const statuses = new Map<string, 'active' | 'paused'>();
  const pendingCreates = new Set<string>();

  for (const e of queue) {
    const p = e.payload;
    if (p.kind === 'routine_delete') {
      deleted.add(p.automationId);
    } else if (p.kind === 'routine_pause') {
      statuses.set(p.automationId, p.nextStatus);
    } else if (p.kind === 'routine_create') {
      pendingCreates.add(p.tempId);
    }
  }

  const idOf = (item: T): string => String(item.id ?? '').trim();
  const seen = new Set<string>();
  const result: T[] = [];

  for (const item of incoming) {
    const id = idOf(item);
    if (!id || deleted.has(id)) continue;
    seen.add(id);
    if (statuses.has(id)) {
      result.push({ ...item, status: statuses.get(id) });
    } else {
      result.push(item);
    }
  }

  if (pendingCreates.size > 0 && opts?.preserveFrom) {
    const extras: T[] = [];
    for (const prev of opts.preserveFrom) {
      const id = idOf(prev);
      if (!id || seen.has(id) || deleted.has(id)) continue;
      if (!pendingCreates.has(id)) continue;
      seen.add(id);
      extras.push(statuses.has(id) ? { ...prev, status: statuses.get(id) } : prev);
    }
    if (extras.length > 0) {
      return [...extras, ...result];
    }
  }

  return result;
}

/**
 * Returns pending local-first agent renames keyed by exact sessionId and (>=8-char) tail
 * so sidebar, Home cards, topbar and steering bar immediately agree on the new name
 * before the background `set_agent_session_label` finishes syncing.
 */
export function getPendingAgentRenames(): Map<string, string> {
  const out = new Map<string, string>();
  for (const e of readOwn()) {
    if (e.payload.kind !== 'agent_rename') continue;
    const sid = e.payload.sessionId.trim();
    const label = e.payload.label.trim();
    if (!sid || !label) continue;
    out.set(sid, label);
    const tail = sid.split('-').pop() || '';
    if (tail.length >= 8 && tail !== sid) {
      out.set(tail, label);
    }
  }
  return out;
}

export function getPendingAgentRename(
  ...candidateIds: Array<string | null | undefined>
): string | undefined {
  const renames = getPendingAgentRenames();
  if (renames.size === 0) return undefined;
  for (const raw of candidateIds) {
    const id = (raw || '').trim();
    if (!id) continue;
    const exact = renames.get(id);
    if (exact) return exact;
    const tail = id.split('-').pop() || '';
    if (tail.length >= 8 && tail !== id) {
      const byTail = renames.get(tail);
      if (byTail) return byTail;
    }
  }
  return undefined;
}

function collectPendingAgentField(
  kind: 'agent_mode' | 'agent_tier'
): Map<string, string> {
  const out = new Map<string, string>();
  for (const e of readOwn()) {
    if (e.payload.kind !== kind) continue;
    const sid = e.payload.sessionId.trim();
    if (!sid) continue;
    const val =
      e.payload.kind === 'agent_mode'
        ? e.payload.mode.trim()
        : e.payload.tier.trim();
    if (kind === 'agent_mode' && !val) continue;
    out.set(sid, val);
    const tail = sid.split('-').pop() || '';
    if (tail.length >= 8 && tail !== sid) {
      out.set(tail, val);
    }
  }
  return out;
}

export function getPendingAgentMode(
  ...candidateIds: Array<string | null | undefined>
): string | undefined {
  const modes = collectPendingAgentField('agent_mode');
  if (modes.size === 0) return undefined;
  for (const raw of candidateIds) {
    const id = (raw || '').trim();
    if (!id) continue;
    if (modes.has(id)) return modes.get(id);
    const tail = id.split('-').pop() || '';
    if (tail.length >= 8 && tail !== id && modes.has(tail)) {
      return modes.get(tail);
    }
  }
  return undefined;
}

export function getPendingAgentTier(
  ...candidateIds: Array<string | null | undefined>
): string | undefined {
  const tiers = collectPendingAgentField('agent_tier');
  if (tiers.size === 0) return undefined;
  for (const raw of candidateIds) {
    const id = (raw || '').trim();
    if (!id) continue;
    if (tiers.has(id)) return tiers.get(id);
    const tail = id.split('-').pop() || '';
    if (tail.length >= 8 && tail !== id && tiers.has(tail)) {
      return tiers.get(tail);
    }
  }
  return undefined;
}

export function applyPendingAgentOverlays<
  T extends {
    id?: string;
    session_id?: string;
    conversation_id?: string;
    label?: string;
    name?: string;
    title?: string;
    mode?: string;
    model_tier?: string;
  },
>(incoming: readonly T[]): T[] {
  const renames = getPendingAgentRenames();
  const modes = collectPendingAgentField('agent_mode');
  const tiers = collectPendingAgentField('agent_tier');
  if (renames.size === 0 && modes.size === 0 && tiers.size === 0) return [...incoming];
  const lookup = (map: Map<string, string>, candidates: Array<string | undefined>): string | undefined => {
    if (map.size === 0) return undefined;
    for (const raw of candidates) {
      const id = (raw || '').trim();
      if (!id) continue;
      if (map.has(id)) return map.get(id);
      const tail = id.split('-').pop() || '';
      if (tail.length >= 8 && tail !== id && map.has(tail)) {
        return map.get(tail);
      }
    }
    return undefined;
  };
  return incoming.map((item) => {
    const candidates = [item.id, item.session_id, item.conversation_id];
    const renamed = lookup(renames, candidates);
    const pendingMode = lookup(modes, candidates);
    const pendingTier = lookup(tiers, candidates);
    if (renamed === undefined && pendingMode === undefined && pendingTier === undefined) {
      return item;
    }
    return {
      ...item,
      ...(renamed !== undefined ? { label: renamed, name: renamed } : {}),
      ...(pendingMode !== undefined ? { mode: pendingMode } : {}),
      ...(pendingTier !== undefined ? { model_tier: pendingTier } : {}),
    };
  });
}