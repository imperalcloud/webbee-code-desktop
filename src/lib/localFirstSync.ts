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
  | { status: 'retry'; error?: string }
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
const MAX_ENTRIES = 400;
const MAX_AGE_MS = 7 * 24 * 3600 * 1000;

let activeOwner: string | null = null;
let workerStarted = false;
let activeDrainPromise: Promise<void> | null = null;
let activeExecutor: LocalMutationExecutor | null = null;
let activeConnectivityGetter: (() => string) | null = null;

const changeListeners = new Set<() => void>();
const promotionListeners = new Set<(event: LocalMutationIdPromotion) => void>();
const rejectionListeners = new Set<(event: LocalMutationRejection) => void>();

// In-flight creation promises so callers (e.g. handleSendText) never double-create a draft
const inFlightPromotions = new Map<string, Promise<string | null>>();
const inFlightResolvers = new Map<string, (realId: string | null) => void>();
// Resolved tempId -> realId cache for current session (handles late callers cleanly)
const resolvedIdMap = new Map<string, string>();
// IDs currently being executed in drain loop (prevents coalescing from cancelling an already-sent create)
let inFlightEntryId: string | null = null;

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
  if (typeof window === 'undefined' || !window.localStorage) return [];
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const now = Date.now();
    return parsed.filter(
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
  } catch {
    return [];
  }
}

function readOwn(): LocalMutationEntry[] {
  if (!activeOwner) return [];
  return readAllRaw().filter((e) => e.owner === activeOwner);
}

function writeAll(entries: LocalMutationEntry[]): void {
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(entries.slice(-MAX_ENTRIES)));
    } catch {
      // ignore storage quota errors
    }
  }
  notifyChange();
}

function writeOwn(own: LocalMutationEntry[]): void {
  if (!activeOwner) return;
  const others = readAllRaw().filter((e) => e.owner !== activeOwner);
  writeAll([...others, ...own]);
}

export function setLocalMutationOwner(ownerId: string | null): void {
  const clean = (ownerId || '').trim() || null;
  if (activeOwner !== clean) {
    resolvedIdMap.clear();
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
  if (activeOwner) {
    writeOwn([]);
  }
  resolvedIdMap.clear();
  for (const [k, resolve] of inFlightResolvers.entries()) {
    resolve(null);
    inFlightResolvers.delete(k);
    inFlightPromotions.delete(k);
  }
}

export function listLocalMutations(): LocalMutationEntry[] {
  return readOwn();
}

export function resolvePromotedId(id: string): string {
  return resolvedIdMap.get(id) ?? id;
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
    ensureInFlightPromise(payload.tempId);
  } else if (payload.kind === 'project_create') {
    ensureInFlightPromise(payload.tempId);
  } else if (payload.kind === 'routine_create') {
    ensureInFlightPromise(payload.tempId);
  } else if (payload.kind === 'conv_rename') {
    // If conv_create for this draft is still queued (not yet in flight), fold title right into it!
    const createIdx = own.findIndex(
      (e) =>
        e.id !== inFlightEntryId &&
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
          e.id !== inFlightEntryId &&
          e.payload.kind === 'conv_rename' &&
          e.payload.convId === payload.convId
        )
    );
  } else if (payload.kind === 'conv_pin') {
    own = own.filter(
      (e) =>
        !(
          e.id !== inFlightEntryId &&
          e.payload.kind === 'conv_pin' &&
          e.payload.convId === payload.convId
        )
    );
  } else if (payload.kind === 'conv_assign_project') {
    const createIdx = own.findIndex(
      (e) =>
        e.id !== inFlightEntryId &&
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
        e.id !== inFlightEntryId &&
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
          e.id !== inFlightEntryId &&
          e.payload.kind === 'conv_assign_project' &&
          e.payload.convId === payload.convId
        )
    );
  } else if (payload.kind === 'conv_delete') {
    const unsentCreate = own.find(
      (e) =>
        e.id !== inFlightEntryId &&
        e.payload.kind === 'conv_create' &&
        e.payload.tempId === payload.convId
    );
    // Drop any unsent edits for this conversation
    own = own.filter((e) => {
      if (e.id === inFlightEntryId) return true;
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
        e.id !== inFlightEntryId &&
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
        e.id !== inFlightEntryId &&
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
          e.id !== inFlightEntryId &&
          e.payload.kind === 'project_rename' &&
          e.payload.projectId === payload.projectId
        )
    );
  } else if (payload.kind === 'project_delete') {
    const unsentCreate = own.find(
      (e) =>
        e.id !== inFlightEntryId &&
        e.payload.kind === 'project_create' &&
        e.payload.tempId === payload.projectId
    );
    own = own.filter((e) => {
      if (e.id === inFlightEntryId) return true;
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
          e.id !== inFlightEntryId &&
          e.payload.kind === 'agent_rename' &&
          e.payload.sessionId === payload.sessionId
        )
    );
  } else if (payload.kind === 'routine_pause') {
    own = own.filter(
      (e) =>
        !(
          e.id !== inFlightEntryId &&
          e.payload.kind === 'routine_pause' &&
          e.payload.automationId === payload.automationId
        )
    );
  } else if (payload.kind === 'routine_delete') {
    const unsentCreate = own.find(
      (e) =>
        e.id !== inFlightEntryId &&
        e.payload.kind === 'routine_create' &&
        e.payload.tempId === payload.automationId
    );
    own = own.filter((e) => {
      if (e.id === inFlightEntryId) return true;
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

/**
 * Trigger background drain immediately if a worker is registered and online.
 * Safe to call repeatedly — concurrent calls coalesce via `drainAgain`.
 */
export async function triggerLocalMutationDrain(): Promise<void> {
  if (!activeExecutor || !activeOwner) return;
  if (activeConnectivityGetter && activeConnectivityGetter() !== 'online') return;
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
      while (activeOwner && activeExecutor) {
        if (activeConnectivityGetter && activeConnectivityGetter() !== 'online') break;
        const queue = readOwn();
        if (queue.length === 0) break;
        const entry = queue[0];
        inFlightEntryId = entry.id;
        bumpEntryAttempts(entry.id);
        let res: LocalMutationExecResult;
        try {
          res = await activeExecutor(entry);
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
          inFlightEntryId = null;
        }

        if (res.status === 'retry') {
          // Stop draining until next online event, interval tick, or explicit retry
          break;
        }

        removeEntryById(entry.id);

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

  const unsub = subscribeConnectivity((state) => {
    if (state === 'online') void triggerLocalMutationDrain();
  });
  void triggerLocalMutationDrain();
  const timer = setInterval(() => void triggerLocalMutationDrain(), 15_000);

  return () => {
    unsub();
    clearInterval(timer);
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
  const out = new Set<string>();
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
  if (queue.length === 0) return [...incoming];

  const deleted = new Set<string>();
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
  if (queue.length === 0) return [...incoming];

  const deleted = new Set<string>();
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
  if (queue.length === 0) return [...incoming];

  const deleted = new Set<string>();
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
