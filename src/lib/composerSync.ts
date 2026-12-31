/**
 * Local-First & Cross-Device Composer Settings Sync (SSoT).
 *
 * Persists and reconciles per-session / per-chat prompt composer settings:
 * - execution mode (`default` | `plan` | `autopilot` | `no_asking`)
 * - model tier (`auto` | `smart` | `super` | `ultra` <-> `''` | `'webbeesmart'` | `'supersmart'` | `'ultrasmart'`)
 * - paired agent / tandem room (`ChatTandemConfig` <-> `/v1/agents/rooms/act`)
 * - canonical share access permissions (`canChangeMode`, `canChangeModel`, `canEditRoom`)
 *
 * Storage layers:
 * 1. In-memory + per-user `localStorage` for synchronous 0 ms UI reads.
 * 2. Local SQLite database (`localDb.setSyncCursor` / `localDb.getSyncCursor` under `composer_prefs:<key>`)
 *    so Desktop restarts and Tauri windows share one durable local-first truth.
 * 3. Cloud reconciliation with `RichLiveAgent` (`mode`, `model_tier`/`working_model`, `tandem`, `access`)
 *    and pending `localFirstSync` overlays (`agent_mode`, `agent_tier`) so changes made on Mac,
 *    Linux, or observed by a shared collaborator stay consistent without clobbering in-flight edits.
 */

import type { AgentMode, ModelTier, OrchestraRoom } from '@imperal/ui-kit/work';
import { hasAccessCapability, isAccessSharedIn, type ResourceAccessLike } from './accessContract';
import { isTauriEnvironment } from './bridge';
import {
  readKvJson,
  scrubLegacyLocalStorageKeys,
  writeKvJson,
} from './kvState';
import { localDb } from './localDb';
import {
  enqueueLocalMutation,
  getLocalMutationOwner,
  getPendingAgentMode,
  getPendingAgentTier,
} from './localFirstSync';
import {
  actOrchestraRoomWithRetry,
  fetchOrchestraRooms,
  sanitizeOrchestraRoomId,
} from './orchestraRooms';
import {
  fromWorkspaceComposerMode,
  fromWorkspaceComposerModel,
  toWorkspaceComposerMode,
  toWorkspaceComposerModel,
  type WorkspaceComposerMode,
  type WorkspaceComposerModel,
} from './workspaceSidebarState';

export interface ComposerTandemRecord {
  agentId: string;
  agentName: string;
  agentRole: string;
  agentIcon?: 'agent' | 'search' | 'review' | 'qa' | 'research';
  task: string;
  primaryInstruction: string;
  pairedInstruction: string;
  roomId?: string;
}

export interface PersistedComposerPrefs {
  mode?: WorkspaceComposerMode;
  model?: WorkspaceComposerModel;
  tandem?: ComposerTandemRecord | null;
  updatedAt: number;
}

export interface ComposerAccessPermissions {
  canChangeMode: boolean;
  canChangeModel: boolean;
  canEditRoom: boolean;
  isReadOnly: boolean;
}

export interface CloudComposerSnapshot {
  sessionIds?: Array<string | null | undefined>;
  mode?: string | null;
  modelTier?: string | null;
  workingModel?: string | null;
  roomId?: string | null;
  roomName?: string | null;
  roomRole?: string | null;
  access?: ResourceAccessLike | null;
  isSharedFromOther?: boolean;
}

export interface ResolvedComposerSettings {
  mode: WorkspaceComposerMode;
  agentMode: AgentMode;
  noAsking: boolean;
  model: WorkspaceComposerModel;
  modelTier: ModelTier;
  tandem: ComposerTandemRecord | null;
  permissions: ComposerAccessPermissions;
}

const PREFS_STORAGE_PREFIX = 'webbee_desktop_composer_prefs_v2:';
const LEGACY_TANDEM_STORAGE_KEY = 'webbee_desktop_chat_tandems_v1';
const SQLITE_CURSOR_PREFIX = 'composer_prefs:';
const KV_COMPOSER_PREFS_PREFIX = 'composer_prefs_v2:';

type PrefsListener = (scopeKey: string) => void;
const listeners = new Set<PrefsListener>();
const memoryCache = new Map<string, Record<string, PersistedComposerPrefs>>();
const hydratedKeys = new Set<string>();

function currentOwnerBucket(): string {
  return (getLocalMutationOwner() || 'default').trim() || 'default';
}

function storageKeyForOwner(owner: string): string {
  return `${PREFS_STORAGE_PREFIX}${owner}`;
}

function notifyListeners(scopeKey: string): void {
  for (const fn of listeners) {
    try {
      fn(scopeKey);
    } catch {
      // non-fatal listener error
    }
  }
}

export function subscribeComposerPrefs(listener: PrefsListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function loadOwnerMap(owner: string): Record<string, PersistedComposerPrefs> {
  const cached = memoryCache.get(owner);
  if (cached) return cached;

  let parsed: Record<string, PersistedComposerPrefs> = {};
  if (typeof window !== 'undefined') {
    try {
      const raw = window.localStorage.getItem(storageKeyForOwner(owner));
      if (raw) {
        const obj = JSON.parse(raw);
        if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
          parsed = obj as Record<string, PersistedComposerPrefs>;
        }
      }
      // One-way migration of legacy tandem map if present
      const legacyRaw = window.localStorage.getItem(LEGACY_TANDEM_STORAGE_KEY);
      if (legacyRaw) {
        const legacyObj = JSON.parse(legacyRaw);
        if (legacyObj && typeof legacyObj === 'object' && !Array.isArray(legacyObj)) {
          for (const [k, v] of Object.entries(legacyObj as Record<string, ComposerTandemRecord>)) {
            if (!parsed[k]?.tandem && v && typeof v === 'object' && typeof v.agentId === 'string') {
              parsed[k] = {
                ...(parsed[k] ?? { updatedAt: Date.now() }),
                tandem: v,
                updatedAt: parsed[k]?.updatedAt ?? Date.now(),
              };
            }
          }
        }
      }
    } catch {
      parsed = {};
    }
  }
  memoryCache.set(owner, parsed);
  return parsed;
}

function persistOwnerMap(owner: string, map: Record<string, PersistedComposerPrefs>): void {
  memoryCache.set(owner, map);
  // Zero-Trust: in Tauri Desktop runtime, business prefs live strictly in per-user SQLite kv_state, never localStorage.
  if (isTauriEnvironment()) {
    scrubLegacyLocalStorageKeys([storageKeyForOwner(owner), LEGACY_TANDEM_STORAGE_KEY]);
    return;
  }
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(storageKeyForOwner(owner), JSON.stringify(map));
  } catch {
    // ignore storage quota errors
  }
}

export function getLocalComposerPrefs(scopeKey: string): PersistedComposerPrefs | null {
  const cleanKey = scopeKey.trim();
  if (!cleanKey) return null;
  const owner = currentOwnerBucket();
  const map = loadOwnerMap(owner);
  return map[cleanKey] ?? null;
}

/**
 * Synchronously updates local memory + localStorage (0 ms UI latency)
 * and asynchronously mirrors the record into the local SQLite database (`localDb`).
 */
export function saveLocalComposerPrefs(
  scopeKey: string,
  patch: Partial<Omit<PersistedComposerPrefs, 'updatedAt'>>
): PersistedComposerPrefs {
  const cleanKey = scopeKey.trim();
  const owner = currentOwnerBucket();
  const prevMap = loadOwnerMap(owner);
  const existing = prevMap[cleanKey];
  const nextEntry: PersistedComposerPrefs = {
    ...(existing ?? {}),
    ...patch,
    updatedAt: Date.now(),
  };
  if (cleanKey) {
    const nextMap = { ...prevMap, [cleanKey]: nextEntry };
    persistOwnerMap(owner, nextMap);
    notifyListeners(cleanKey);

    const cursorKey = `${SQLITE_CURSOR_PREFIX}${cleanKey}`;
    void writeKvJson(`${KV_COMPOSER_PREFS_PREFIX}${cleanKey}`, nextEntry).catch(() => {});
    void localDb
      .setSyncCursor(cursorKey, nextEntry.updatedAt, JSON.stringify(nextEntry))
      .catch(() => {});
  }
  return nextEntry;
}

/**
 * Hydrates a single scope key from local SQLite (`localDb.getSyncCursor`) into memory/localStorage
 * when the SQLite copy is newer than what is currently in memory.
 */
export async function hydrateComposerPrefsFromLocalDb(
  scopeKey: string
): Promise<PersistedComposerPrefs | null> {
  const cleanKey = scopeKey.trim();
  if (!cleanKey) return null;
  const owner = currentOwnerBucket();
  const cacheToken = `${owner}:${cleanKey}`;
  if (hydratedKeys.has(cacheToken)) {
    return getLocalComposerPrefs(cleanKey);
  }
  hydratedKeys.add(cacheToken);

  try {
    let parsed = await readKvJson<PersistedComposerPrefs>(`${KV_COMPOSER_PREFS_PREFIX}${cleanKey}`);
    let fallbackSeq = 0;
    if (!parsed || typeof parsed !== 'object') {
      const cursor = await localDb.getSyncCursor(`${SQLITE_CURSOR_PREFIX}${cleanKey}`);
      if (!cursor?.last_event_id) {
        return getLocalComposerPrefs(cleanKey);
      }
      fallbackSeq = Number(cursor.last_seq || 0);
      parsed = JSON.parse(cursor.last_event_id) as PersistedComposerPrefs;
      if (parsed && typeof parsed === 'object') {
        void writeKvJson(`${KV_COMPOSER_PREFS_PREFIX}${cleanKey}`, parsed).catch(() => {});
      }
    }
    if (!parsed || typeof parsed !== 'object') {
      return getLocalComposerPrefs(cleanKey);
    }
    const current = getLocalComposerPrefs(cleanKey);
    const dbUpdatedAt = Number(parsed.updatedAt || fallbackSeq || 0);
    if (!current || dbUpdatedAt > (current.updatedAt || 0)) {
      const nextMap = {
        ...loadOwnerMap(owner),
        [cleanKey]: { ...parsed, updatedAt: dbUpdatedAt || Date.now() },
      };
      persistOwnerMap(owner, nextMap);
      notifyListeners(cleanKey);
      return nextMap[cleanKey];
    }
    return current;
  } catch {
    return getLocalComposerPrefs(cleanKey);
  }
}

/** Clears in-memory composer prefs cache (for account switch or unit tests). */
export function resetComposerPrefsCache(): void {
  memoryCache.clear();
  hydratedKeys.clear();
}

/** Maps any gateway `model_tier` / `tier` / `working_model` string into a canonical WorkspaceComposerModel. */
export function normalizeCloudModelTier(
  rawTier?: string | null,
  rawWorkingModel?: string | null
): WorkspaceComposerModel | null {
  const candidates = [rawTier, rawWorkingModel];
  for (const raw of candidates) {
    const norm = String(raw || '').trim().toLowerCase();
    if (!norm) continue;
    if (norm === 'auto' || norm === 'default') return 'auto';
    if (norm === 'webbeesmart' || norm === 'smart') return 'smart';
    if (norm === 'supersmart' || norm === 'super') return 'super';
    if (norm === 'ultrasmart' || norm === 'ultra') return 'ultra';
  }
  return null;
}

/** Maps any gateway `mode` string into a canonical WorkspaceComposerMode. */
export function normalizeCloudComposerMode(rawMode?: string | null): WorkspaceComposerMode | null {
  const norm = String(rawMode || '').trim().toLowerCase();
  if (!norm) return null;
  if (norm === 'plan') return 'plan';
  if (norm === 'autopilot') return 'autopilot';
  if (norm === 'no_asking' || norm === 'no-asking' || norm === 'auto') return 'no_asking';
  if (norm === 'default') return 'default';
  return null;
}

/**
 * Resolves canonical Share Access permissions for prompt composer controls.
 * - Owner / own resources: full control (mode, model, rooms).
 * - Incoming shared resources: honors `access.capabilities` (`write`/`steer`/`poke`/`manage`).
 *   Room role mutations on gateway require the owner's own sign-in (403 for collaborators).
 */
export function resolveComposerAccessPermissions(
  access?: ResourceAccessLike | null,
  isSharedFromOther?: boolean
): ComposerAccessPermissions {
  const sharedIn = Boolean(isSharedFromOther || (access && isAccessSharedIn(access)));
  if (!sharedIn) {
    return {
      canChangeMode: true,
      canChangeModel: true,
      canEditRoom: true,
      isReadOnly: false,
    };
  }
  const canSteer =
    hasAccessCapability(access, 'steer', false) ||
    hasAccessCapability(access, 'poke', false) ||
    hasAccessCapability(access, 'write', false);
  return {
    canChangeMode: canSteer,
    canChangeModel: canSteer,
    // Gateway `/v1/agents/rooms/act` restricts room role mutations to the user's own sign-in (403).
    canEditRoom: false,
    isReadOnly: !canSteer,
  };
}

/**
 * Builds a read-only/synced tandem badge from cloud `tandem` / `rooms` state when the session
 * is already participating in an Orchestra room (e.g. opened from another device or by a shared user).
 */
export function deriveCloudTandemRecord(
  cloud?: CloudComposerSnapshot | null,
  rooms?: readonly OrchestraRoom[]
): ComposerTandemRecord | null {
  if (!cloud) return null;
  const roomId = (cloud.roomId || '').trim();
  const roomName = (cloud.roomName || '').trim();
  if (!roomId && !roomName) return null;

  const matchedRoom = rooms?.find(
    (r) => (roomId && r.id === roomId) || (roomName && r.name === roomName)
  );
  const label = (matchedRoom?.name || roomName || roomId).trim();
  if (!label) return null;

  const roleText = (cloud.roomRole || '').trim();
  return {
    agentId: `room:${matchedRoom?.id || roomId || label}`,
    agentName: label,
    agentRole: roleText ? `Room · ${roleText}` : 'Orchestra room',
    agentIcon: 'agent',
    task: (matchedRoom?.goal || '').trim(),
    primaryInstruction: '',
    pairedInstruction: '',
    roomId: matchedRoom?.id || roomId || undefined,
  };
}

/**
 * Single source of truth resolver for a prompt composer's effective settings.
 * Priority:
 *   1. Pending local-first mutation (`agent_mode` / `agent_tier`)
 *   2. Cloud live state (`cloud.mode` / `cloud.modelTier` / `cloud.workingModel` / `cloud.roomId`)
 *   3. Local persisted per-scope preference (localStorage + SQLite `localDb`)
 *   4. Global Desktop defaults (`defaults.agentMode`, `defaults.modelTier`)
 */
export function resolveComposerSessionSettings(params: {
  scopeKey: string;
  cloud?: CloudComposerSnapshot | null;
  rooms?: readonly OrchestraRoom[];
  defaults: {
    agentMode?: AgentMode | string;
    noAsking?: boolean;
    modelTier?: ModelTier | string;
  };
}): ResolvedComposerSettings {
  const { scopeKey, cloud, rooms, defaults } = params;
  const localPrefs = getLocalComposerPrefs(scopeKey);
  const candidateIds = cloud?.sessionIds ?? [];

  const pendingMode = candidateIds.length > 0 ? getPendingAgentMode(...candidateIds) : undefined;
  const pendingTier = candidateIds.length > 0 ? getPendingAgentTier(...candidateIds) : undefined;

  const rawResolvedMode: WorkspaceComposerMode =
    normalizeCloudComposerMode(pendingMode) ??
    normalizeCloudComposerMode(cloud?.mode) ??
    localPrefs?.mode ??
    toWorkspaceComposerMode(defaults.agentMode, defaults.noAsking);
  // Gateway wire modes are default | plan | autopilot; preserve Desktop's no_asking sub-mode when autopilot is active.
  const resolvedMode: WorkspaceComposerMode =
    rawResolvedMode === 'autopilot' && localPrefs?.mode === 'no_asking'
      ? 'no_asking'
      : rawResolvedMode;

  const resolvedModel: WorkspaceComposerModel =
    (pendingTier !== undefined ? toWorkspaceComposerModel(pendingTier) : null) ??
    normalizeCloudModelTier(cloud?.modelTier, cloud?.workingModel) ??
    localPrefs?.model ??
    toWorkspaceComposerModel(defaults.modelTier);

  const mappedMode = fromWorkspaceComposerMode(resolvedMode);
  const mappedTier = fromWorkspaceComposerModel(resolvedModel);

  const cloudTandem = deriveCloudTandemRecord(cloud, rooms);
  const resolvedTandem =
    localPrefs?.tandem !== undefined
      ? localPrefs.tandem
      : cloudTandem;

  const permissions = resolveComposerAccessPermissions(cloud?.access, cloud?.isSharedFromOther);

  return {
    mode: resolvedMode,
    agentMode: mappedMode.agentMode,
    noAsking: mappedMode.noAsking,
    model: resolvedModel,
    modelTier: mappedTier,
    tandem: resolvedTandem ?? null,
    permissions,
  };
}

/**
 * Applies a mode change locally (memory + localStorage + SQLite) immediately
 * and queues a local-first cloud sync (`POST /v1/agent/sessions/{id}/mode`) when a cloud session id exists.
 */
export function applyComposerModeChange(params: {
  scopeKey: string;
  mode: WorkspaceComposerMode;
  cloudSessionId?: string | null;
  access?: ResourceAccessLike | null;
  isSharedFromOther?: boolean;
}): { agentMode: AgentMode; noAsking: boolean; queuedCloudSync: boolean } {
  const perms = resolveComposerAccessPermissions(params.access, params.isSharedFromOther);
  const mapped = fromWorkspaceComposerMode(params.mode);
  if (!perms.canChangeMode) {
    return { ...mapped, queuedCloudSync: false };
  }

  saveLocalComposerPrefs(params.scopeKey, { mode: params.mode });

  const sid = (params.cloudSessionId || '').trim();
  let queuedCloudSync = false;
  if (sid && getLocalMutationOwner()) {
    enqueueLocalMutation({
      kind: 'agent_mode',
      sessionId: sid,
      mode: mapped.agentMode,
    });
    queuedCloudSync = true;
  }
  return { ...mapped, queuedCloudSync };
}

/**
 * Applies a model tier change locally (memory + localStorage + SQLite) immediately
 * and queues a local-first cloud sync (`POST /v1/agent/sessions/{id}/tier`) when a cloud session id exists.
 */
export function applyComposerModelChange(params: {
  scopeKey: string;
  model: WorkspaceComposerModel;
  cloudSessionId?: string | null;
  access?: ResourceAccessLike | null;
  isSharedFromOther?: boolean;
}): { modelTier: ModelTier; queuedCloudSync: boolean } {
  const perms = resolveComposerAccessPermissions(params.access, params.isSharedFromOther);
  const modelTier = fromWorkspaceComposerModel(params.model);
  if (!perms.canChangeModel) {
    return { modelTier, queuedCloudSync: false };
  }

  saveLocalComposerPrefs(params.scopeKey, { model: params.model });

  const sid = (params.cloudSessionId || '').trim();
  let queuedCloudSync = false;
  if (sid && getLocalMutationOwner()) {
    enqueueLocalMutation({
      kind: 'agent_tier',
      sessionId: sid,
      tier: modelTier,
    });
    queuedCloudSync = true;
  }
  return { modelTier, queuedCloudSync };
}

/** Extracts a real gateway session id from a pairable agent option id (`live-agent-<sid>` / `local-agent-<sid>`). */
export function extractPairableSessionId(agentId: string): string | null {
  const trimmed = agentId.trim();
  if (trimmed.startsWith('live-agent-')) {
    const sid = trimmed.slice('live-agent-'.length).trim();
    return sid || null;
  }
  if (trimmed.startsWith('local-agent-')) {
    const sid = trimmed.slice('local-agent-'.length).trim();
    return sid && !sid.startsWith('local_') ? sid : null;
  }
  return null;
}

/**
 * Saves a tandem/room pairing locally (0 ms) and mirrors real cross-agent pairings
 * to the gateway Orchestra rooms API (`POST /v1/agents/rooms/act`) when permitted.
 */
export async function syncComposerTandemWithRooms(params: {
  scopeKey: string;
  tandem: ComposerTandemRecord | null;
  primarySessionId?: string | null;
  previousRoomId?: string | null;
  access?: ResourceAccessLike | null;
  isSharedFromOther?: boolean;
}): Promise<{ syncedToCloud: boolean; roomId?: string }> {
  const perms = resolveComposerAccessPermissions(params.access, params.isSharedFromOther);
  if (!perms.canEditRoom) {
    return { syncedToCloud: false };
  }

  const primarySid = (params.primarySessionId || '').trim();

  if (!params.tandem) {
    saveLocalComposerPrefs(params.scopeKey, { tandem: null });
    const prevRoom = (params.previousRoomId || '').trim();
    if (prevRoom && primarySid) {
      try {
        const snapshot = await fetchOrchestraRooms();
        await actOrchestraRoomWithRetry({
          op: 'leave',
          room: prevRoom,
          version: snapshot.version,
          session: primarySid,
        });
        return { syncedToCloud: true };
      } catch {
        return { syncedToCloud: false };
      }
    }
    return { syncedToCloud: false };
  }

  const pairedSid = extractPairableSessionId(params.tandem.agentId);
  const targetRoomId =
    params.tandem.roomId ||
    (primarySid && pairedSid
      ? sanitizeOrchestraRoomId(`tandem-${primarySid.slice(-8)}-${pairedSid.slice(-8)}`)
      : undefined);

  const enrichedTandem: ComposerTandemRecord = targetRoomId
    ? { ...params.tandem, roomId: targetRoomId }
    : params.tandem;

  saveLocalComposerPrefs(params.scopeKey, { tandem: enrichedTandem });

  if (!primarySid || !pairedSid || !targetRoomId) {
    return { syncedToCloud: false, roomId: targetRoomId };
  }

  try {
    const snapshot = await fetchOrchestraRooms();
    let version = snapshot.version;
    const roomExists = snapshot.rooms.some((r) => r.id === targetRoomId);
    if (!roomExists) {
      const opened = await actOrchestraRoomWithRetry({
        op: 'open',
        room: targetRoomId,
        version,
        name: params.tandem.agentName || targetRoomId,
        goal: params.tandem.task || undefined,
      });
      version = opened.version;
    }
    const joinedPrimary = await actOrchestraRoomWithRetry({
      op: 'join',
      room: targetRoomId,
      version,
      session: primarySid,
      role: 'leads',
    });
    await actOrchestraRoomWithRetry({
      op: 'join',
      room: targetRoomId,
      version: joinedPrimary.version,
      session: pairedSid,
      role: 'checks',
    });
    return { syncedToCloud: true, roomId: targetRoomId };
  } catch {
    return { syncedToCloud: false, roomId: targetRoomId };
  }
}
