/**
 * Per-chat and per-agent Draft persistence (text + attached files).
 *
 * Guarantees:
 * - Switching between chats or agents preserves unsent prompt text AND attached files
 *   (including live runtime attachment objects in memory, and serializable file_id refs
 *   in localStorage so drafts survive desktop restarts).
 * - Zero-trust owner isolation: switching accounts or logging out clears the in-memory
 *   draft map and scopes localStorage per user.
 * - Reactive subscriber notifications so the sidebar immediately reflects a `Draft`
 *   indicator whenever a chat/agent has unsent text or attachments.
 */

import { isTauriEnvironment } from './bridge';
import {
  deleteKvKey,
  loadOrMigrateKvJson,
  scrubLegacyLocalStorageKeys,
  writeKvJson,
} from './kvState';

export interface PersistedDraftAttachment {
  id: string;
  client_id?: string;
  file_id?: string;
  name: string;
  mime_type?: string;
  size?: number;
  status: 'queued' | 'uploading' | 'ready' | 'error';
  localPath?: string;
  error?: string;
  textContent?: string;
}

export interface ChatDraftEntry<TRuntimeAttachment = unknown> {
  text: string;
  attachments: PersistedDraftAttachment[];
  /** Live in-memory attachment objects (e.g. UploadedAttachmentEntry or UnifiedComposerAttachment with File/previewUrl). */
  runtimeAttachments?: TRuntimeAttachment[];
  updatedAt: number;
}

export interface ChatDraftSummary {
  hasText: boolean;
  attachmentCount: number;
  preview: string;
  updatedAt: number;
}

const STORAGE_PREFIX = 'webbee_chat_drafts_v1:';
const KV_DRAFTS_KEY = 'chat_drafts_v1';
const MAX_STORED_DRAFTS = 80;
const MAX_TEXT_CHARS = 32_000;
const MAX_TEXT_CONTENT_CHARS = 16_000;

let activeOwner = 'anon';
const memoryDrafts = new Map<string, ChatDraftEntry>();
let loadedOwner: string | null = null;
const listeners = new Set<() => void>();
let revision = 0;

function normalizeOwner(ownerId: string | null | undefined): string {
  const clean = typeof ownerId === 'string' ? ownerId.trim() : '';
  return clean || 'anon';
}

function normalizeDraftKey(rawKey: string | null | undefined): string {
  return typeof rawKey === 'string' ? rawKey.trim() : '';
}

function storageKey(owner = activeOwner): string {
  return `${STORAGE_PREFIX}${owner}`;
}

function getStorage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // ignore storage access errors
  }
  return null;
}

function notify(): void {
  revision += 1;
  for (const fn of Array.from(listeners)) {
    try {
      fn();
    } catch {
      // keep notifying other listeners
    }
  }
}

function sanitizeAttachmentForStorage(raw: unknown): PersistedDraftAttachment | null {
  if (!raw || typeof raw !== 'object') return null;
  const rec = raw as Record<string, unknown>;
  const name = typeof rec.name === 'string' ? rec.name.trim() : '';
  if (!name) return null;
  const id =
    (typeof rec.id === 'string' && rec.id.trim()) ||
    (typeof rec.client_id === 'string' && rec.client_id.trim()) ||
    (typeof rec.file_id === 'string' && rec.file_id.trim()) ||
    name;
  const fileId =
    typeof rec.file_id === 'string' && rec.file_id.trim()
      ? rec.file_id.trim()
      : typeof rec.fileId === 'string' && rec.fileId.trim()
        ? rec.fileId.trim()
        : undefined;
  const clientId =
    typeof rec.client_id === 'string' && rec.client_id.trim() ? rec.client_id.trim() : id;
  const mimeType =
    typeof rec.mime_type === 'string' && rec.mime_type.trim()
      ? rec.mime_type.trim()
      : typeof rec.mimeType === 'string' && rec.mimeType.trim()
        ? rec.mimeType.trim()
        : typeof rec.mime === 'string' && rec.mime.trim()
          ? rec.mime.trim()
          : typeof rec.type === 'string' && rec.type.trim()
            ? rec.type.trim()
            : undefined;
  const size =
    typeof rec.size === 'number' && Number.isFinite(rec.size) && rec.size >= 0
      ? rec.size
      : undefined;
  const rawStatus = typeof rec.status === 'string' ? rec.status : '';
  const status: PersistedDraftAttachment['status'] =
    rawStatus === 'ready' ||
    rawStatus === 'uploading' ||
    rawStatus === 'queued' ||
    rawStatus === 'error'
      ? rawStatus
      : fileId
        ? 'ready'
        : 'queued';
  const localPath =
    typeof rec.localPath === 'string' && rec.localPath.trim() ? rec.localPath.trim() : undefined;
  const error =
    typeof rec.error === 'string' && rec.error.trim() ? rec.error.trim().slice(0, 240) : undefined;
  const textContent =
    typeof rec.textContent === 'string' && rec.textContent.length > 0
      ? rec.textContent.slice(0, MAX_TEXT_CONTENT_CHARS)
      : undefined;

  return {
    id,
    client_id: clientId,
    ...(fileId ? { file_id: fileId } : {}),
    name,
    ...(mimeType ? { mime_type: mimeType } : {}),
    ...(size !== undefined ? { size } : {}),
    status,
    ...(localPath ? { localPath } : {}),
    ...(error ? { error } : {}),
    ...(textContent ? { textContent } : {}),
  };
}

function isNonEmptyDraft(text: string, attachments: readonly unknown[]): boolean {
  return text.trim().length > 0 || attachments.length > 0;
}

function mergeDraftRecordsFromObject(
  parsed: unknown,
  opts?: { keepNewerInMemory?: boolean }
): number {
  if (!parsed || typeof parsed !== 'object') return 0;
  let mergedCount = 0;
  for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
    const key = normalizeDraftKey(k);
    if (!key || !v || typeof v !== 'object') continue;
    const rec = v as Record<string, unknown>;
    const text = typeof rec.text === 'string' ? rec.text.slice(0, MAX_TEXT_CHARS) : '';
    const rawAtt = Array.isArray(rec.attachments) ? rec.attachments : [];
    const attachments = rawAtt
      .map(sanitizeAttachmentForStorage)
      .filter((a): a is PersistedDraftAttachment => Boolean(a));
    // After a full restart, attachments that were never uploaded and have no localPath/textContent cannot be sent.
    const recoverable = attachments.filter(
      (a) => Boolean(a.file_id || a.localPath || a.textContent)
    );
    if (!isNonEmptyDraft(text, recoverable)) continue;
    const updatedAt =
      typeof rec.updatedAt === 'number' && Number.isFinite(rec.updatedAt)
        ? rec.updatedAt
        : Date.now();
    if (opts?.keepNewerInMemory) {
      const existing = memoryDrafts.get(key);
      if (existing && existing.updatedAt >= updatedAt) continue;
    }
    memoryDrafts.set(key, {
      text,
      attachments: recoverable,
      updatedAt,
    });
    mergedCount += 1;
  }
  return mergedCount;
}

function ensureHydrated(): void {
  if (loadedOwner === activeOwner) return;
  loadedOwner = activeOwner;
  memoryDrafts.clear();

  const ls = getStorage();
  if (!ls) return;
  try {
    const raw = ls.getItem(storageKey(activeOwner));
    if (!raw) return;
    mergeDraftRecordsFromObject(JSON.parse(raw) as unknown);
  } catch {
    // ignore corrupted storage
  }
}

function buildSerializableDraftPayload(): Record<
  string,
  { text: string; attachments: PersistedDraftAttachment[]; updatedAt: number }
> {
  const entries = Array.from(memoryDrafts.entries())
    .sort((a, b) => b[1].updatedAt - a[1].updatedAt)
    .slice(0, MAX_STORED_DRAFTS);

  const payload: Record<
    string,
    { text: string; attachments: PersistedDraftAttachment[]; updatedAt: number }
  > = {};
  for (const [key, entry] of entries) {
    const persistedAttachments = entry.attachments
      .filter((a) => Boolean(a.file_id || a.localPath || a.textContent || a.status === 'ready'))
      .map((a) => ({
        ...a,
        status: a.file_id ? ('ready' as const) : a.status,
      }));
    if (!isNonEmptyDraft(entry.text, persistedAttachments)) continue;
    payload[key] = {
      text: entry.text.slice(0, MAX_TEXT_CHARS),
      attachments: persistedAttachments,
      updatedAt: entry.updatedAt,
    };
  }
  return payload;
}

function flushToStorage(): void {
  const payload = buildSerializableDraftPayload();
  const isEmpty = Object.keys(payload).length === 0;

  if (activeOwner !== 'anon') {
    if (isEmpty) {
      void deleteKvKey(KV_DRAFTS_KEY).catch(() => {});
    } else {
      void writeKvJson(KV_DRAFTS_KEY, payload).catch(() => {});
    }
  }

  // Zero-Trust: in Tauri Desktop runtime, business data lives strictly in per-user SQLite kv_state, never localStorage.
  if (isTauriEnvironment()) {
    scrubLegacyLocalStorageKeys([storageKey(activeOwner)]);
    return;
  }

  const ls = getStorage();
  if (!ls) return;
  try {
    if (isEmpty) {
      ls.removeItem(storageKey(activeOwner));
    } else {
      ls.setItem(storageKey(activeOwner), JSON.stringify(payload));
    }
  } catch {
    // ignore quota errors
  }
}

/**
 * Hydrates per-user drafts from SQLite `kv_state` (migrating once and scrubbing any legacy `localStorage` entry).
 */
export async function hydrateChatDraftsFromKvState(): Promise<number> {
  if (activeOwner === 'anon') return 0;
  const ownerAtStart = activeOwner;
  try {
    const data = await loadOrMigrateKvJson<Record<string, unknown>>(KV_DRAFTS_KEY, [
      storageKey(ownerAtStart),
    ]);
    if (activeOwner !== ownerAtStart || !data) return 0;
    const merged = mergeDraftRecordsFromObject(data, { keepNewerInMemory: true });
    if (merged > 0) {
      notify();
    }
    return merged;
  } catch {
    return 0;
  }
}

export function setChatDraftOwner(ownerId: string | null | undefined): void {
  const next = normalizeOwner(ownerId);
  if (next === activeOwner && loadedOwner === next) return;
  activeOwner = next;
  loadedOwner = null;
  memoryDrafts.clear();
  ensureHydrated();
  notify();
  if (isTauriEnvironment() && next !== 'anon') {
    void hydrateChatDraftsFromKvState();
  }
}

export function getChatDraft<TRuntimeAttachment = unknown>(
  rawKey: string | null | undefined
): ChatDraftEntry<TRuntimeAttachment> | null {
  ensureHydrated();
  const key = normalizeDraftKey(rawKey);
  if (!key) return null;
  const hit = memoryDrafts.get(key);
  if (!hit) return null;
  return hit as ChatDraftEntry<TRuntimeAttachment>;
}

export function saveChatDraft<TRuntimeAttachment = unknown>(
  rawKey: string | null | undefined,
  input: {
    text: string;
    attachments?: readonly TRuntimeAttachment[];
  }
): void {
  ensureHydrated();
  const key = normalizeDraftKey(rawKey);
  if (!key) return;

  const text = typeof input.text === 'string' ? input.text : '';
  const runtimeAttachments = Array.isArray(input.attachments) ? [...input.attachments] : [];
  const sanitized = runtimeAttachments
    .map(sanitizeAttachmentForStorage)
    .filter((a): a is PersistedDraftAttachment => Boolean(a));

  if (!isNonEmptyDraft(text, runtimeAttachments)) {
    if (memoryDrafts.delete(key)) {
      flushToStorage();
      notify();
    }
    return;
  }

  const prev = memoryDrafts.get(key);
  const sameText = prev?.text === text;
  const sameCount = (prev?.runtimeAttachments?.length ?? prev?.attachments.length ?? 0) === runtimeAttachments.length;
  const sameRuntimeRef =
    sameCount &&
    prev?.runtimeAttachments !== undefined &&
    prev.runtimeAttachments.every((item, idx) => item === runtimeAttachments[idx]);

  if (prev && sameText && sameRuntimeRef) {
    return;
  }

  memoryDrafts.set(key, {
    text,
    attachments: sanitized,
    runtimeAttachments,
    updatedAt: Date.now(),
  });
  flushToStorage();
  notify();
}

export function clearChatDraft(rawKey: string | null | undefined): void {
  ensureHydrated();
  const key = normalizeDraftKey(rawKey);
  if (!key) return;
  if (memoryDrafts.delete(key)) {
    flushToStorage();
    notify();
  }
}

export function moveChatDraft(
  fromRawKey: string | null | undefined,
  toRawKey: string | null | undefined
): void {
  ensureHydrated();
  const fromKey = normalizeDraftKey(fromRawKey);
  const toKey = normalizeDraftKey(toRawKey);
  if (!fromKey || !toKey || fromKey === toKey) return;
  const existing = memoryDrafts.get(fromKey);
  if (!existing) return;
  memoryDrafts.delete(fromKey);
  if (!memoryDrafts.has(toKey)) {
    memoryDrafts.set(toKey, { ...existing, updatedAt: Date.now() });
  }
  flushToStorage();
  notify();
}

export function clearAllChatDrafts(): void {
  ensureHydrated();
  if (memoryDrafts.size === 0) return;
  memoryDrafts.clear();
  const ls = getStorage();
  try {
    ls?.removeItem(storageKey(activeOwner));
  } catch {
    // ignore
  }
  notify();
}

export function listChatDraftIds(): Set<string> {
  ensureHydrated();
  const out = new Set<string>();
  for (const [key, entry] of memoryDrafts.entries()) {
    const attCount = entry.runtimeAttachments?.length ?? entry.attachments.length;
    if (entry.text.trim().length > 0 || attCount > 0) {
      out.add(key);
    }
  }
  return out;
}

export function getChatDraftSummary(rawKey: string | null | undefined): ChatDraftSummary | null {
  const entry = getChatDraft(rawKey);
  if (!entry) return null;
  const trimmed = entry.text.trim();
  const attachmentCount = entry.runtimeAttachments?.length ?? entry.attachments.length;
  if (!trimmed && attachmentCount === 0) return null;
  return {
    hasText: trimmed.length > 0,
    attachmentCount,
    preview: trimmed.replace(/\s+/g, ' ').slice(0, 80),
    updatedAt: entry.updatedAt,
  };
}

export function hasAnyChatDraft(ids: readonly (string | null | undefined)[]): boolean {
  ensureHydrated();
  for (const raw of ids) {
    const key = normalizeDraftKey(raw);
    if (!key) continue;
    const entry = memoryDrafts.get(key);
    if (!entry) continue;
    const attCount = entry.runtimeAttachments?.length ?? entry.attachments.length;
    if (entry.text.trim().length > 0 || attCount > 0) return true;
  }
  return false;
}

export function getChatDraftRevision(): number {
  ensureHydrated();
  return revision;
}

export function subscribeChatDrafts(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
