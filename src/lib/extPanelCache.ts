import type {
  UIAction,
  UINode,
  UploadFilesContext,
  UploadedFileRef,
  ViewSkeletonHint,
} from '@imperal/ui-kit';
import { uploadFileToBus, type FileBusTransport } from './files';

export interface CachedExtPanelEntry {
  node: UINode;
  updatedAt: number;
}

export interface CachedExtPanelLookup {
  node: UINode;
  updatedAt: number;
  fresh: boolean;
  stale: boolean;
}

export const EXT_PANEL_FRESH_TTL_MS = 15_000;
export const EXT_PANEL_STALE_MAX_AGE_MS = 5 * 60_000;
const EXT_PANEL_MAX_ENTRIES = 64;
const SESSION_STORAGE_PREFIX = 'webbee.extPanelCache.v1:';

const memoryCache = new Map<string, CachedExtPanelEntry>();
let activeOwnerId: string | null = null;

function stableSerialize(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableSerialize(item)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableSerialize(obj[k])}`).join(',')}}`;
}

export function normalizeCacheOwner(userId?: string | null): string {
  const clean = (userId || '').trim();
  return clean || 'anonymous';
}

export function buildExtPanelCacheKey(
  appId: string,
  fnName: string,
  params: Record<string, unknown> = {},
  ownerId?: string | null
): string {
  const owner = normalizeCacheOwner(ownerId ?? activeOwnerId);
  const app = appId.trim().toLowerCase();
  const fn = fnName.trim();
  return `${owner}::${app}::${fn}::${stableSerialize(params)}`;
}

function getSessionStorageSafe(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      return window.sessionStorage;
    }
  } catch {
    // storage disabled in restricted webview/tests
  }
  return null;
}

function persistKeyToSession(key: string, entry: CachedExtPanelEntry): void {
  const storage = getSessionStorageSafe();
  if (!storage) return;
  try {
    storage.setItem(`${SESSION_STORAGE_PREFIX}${key}`, JSON.stringify(entry));
  } catch {
    // ignore quota errors; memory cache still serves SWR
  }
}

function readKeyFromSession(key: string): CachedExtPanelEntry | null {
  const storage = getSessionStorageSafe();
  if (!storage) return null;
  try {
    const raw = storage.getItem(`${SESSION_STORAGE_PREFIX}${key}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CachedExtPanelEntry>;
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      !parsed.node ||
      typeof parsed.node !== 'object' ||
      typeof parsed.updatedAt !== 'number'
    ) {
      storage.removeItem(`${SESSION_STORAGE_PREFIX}${key}`);
      return null;
    }
    return { node: parsed.node as UINode, updatedAt: parsed.updatedAt };
  } catch {
    return null;
  }
}

function removeSessionKeysMatching(predicate: (cacheKey: string) => boolean): void {
  const storage = getSessionStorageSafe();
  if (!storage) return;
  try {
    const toRemove: string[] = [];
    for (let i = 0; i < storage.length; i += 1) {
      const k = storage.key(i);
      if (!k || !k.startsWith(SESSION_STORAGE_PREFIX)) continue;
      const cacheKey = k.slice(SESSION_STORAGE_PREFIX.length);
      if (predicate(cacheKey)) {
        toRemove.push(k);
      }
    }
    for (const k of toRemove) {
      storage.removeItem(k);
    }
  } catch {
    // ignore storage access errors
  }
}

/**
 * Zero-Trust owner binding: switching accounts wipes all cached extension UI
 * from memory and sessionStorage so no declarative payload leaks across users.
 */
export function setExtPanelCacheOwner(userId: string | null | undefined): void {
  const nextOwner = userId && userId.trim() ? userId.trim() : null;
  if (activeOwnerId !== null && nextOwner !== activeOwnerId) {
    clearExtPanelCache();
  }
  activeOwnerId = nextOwner;
}

export function getCachedExtPanel(
  appId: string,
  fnName: string,
  params: Record<string, unknown> = {},
  opts?: { ownerId?: string | null; now?: number }
): CachedExtPanelLookup | null {
  const now = opts?.now ?? Date.now();
  const key = buildExtPanelCacheKey(appId, fnName, params, opts?.ownerId);
  let entry = memoryCache.get(key) ?? null;
  if (!entry) {
    entry = readKeyFromSession(key);
    if (entry) {
      memoryCache.set(key, entry);
    }
  }
  if (!entry) return null;

  const age = now - entry.updatedAt;
  if (age < 0 || age > EXT_PANEL_STALE_MAX_AGE_MS) {
    memoryCache.delete(key);
    removeSessionKeysMatching((k) => k === key);
    return null;
  }

  // Refresh LRU order
  memoryCache.delete(key);
  memoryCache.set(key, entry);

  const fresh = age <= EXT_PANEL_FRESH_TTL_MS;
  return {
    node: entry.node,
    updatedAt: entry.updatedAt,
    fresh,
    stale: !fresh,
  };
}

export function setCachedExtPanel(
  appId: string,
  fnName: string,
  params: Record<string, unknown>,
  node: UINode,
  opts?: { ownerId?: string | null; now?: number }
): void {
  const key = buildExtPanelCacheKey(appId, fnName, params, opts?.ownerId);
  const entry: CachedExtPanelEntry = {
    node,
    updatedAt: opts?.now ?? Date.now(),
  };
  if (memoryCache.has(key)) {
    memoryCache.delete(key);
  }
  memoryCache.set(key, entry);
  while (memoryCache.size > EXT_PANEL_MAX_ENTRIES) {
    const oldest = memoryCache.keys().next().value;
    if (!oldest) break;
    memoryCache.delete(oldest);
  }
  persistKeyToSession(key, entry);
}

export function invalidateExtPanelCache(appId?: string, ownerId?: string | null): void {
  if (!appId || !appId.trim()) {
    clearExtPanelCache();
    return;
  }
  const needle = `::${appId.trim().toLowerCase()}::`;
  const ownerPrefix = ownerId && ownerId.trim() ? `${normalizeCacheOwner(ownerId)}::` : null;
  const matches = (key: string) =>
    key.includes(needle) && (!ownerPrefix || key.startsWith(ownerPrefix));
  for (const key of Array.from(memoryCache.keys())) {
    if (matches(key)) {
      memoryCache.delete(key);
    }
  }
  removeSessionKeysMatching(matches);
}

export function clearExtPanelCache(): void {
  memoryCache.clear();
  removeSessionKeysMatching(() => true);
}

/**
 * Resolves a canonical `@imperal/ui-kit` v0.22.0 `ViewSkeletonHint` for an
 * extension panel slot before the first server response arrives.
 */
export function resolveSlotSkeletonHint(
  appId: string,
  slot: 'left' | 'center' | 'right' | 'overlay',
  params?: Record<string, unknown>
): ViewSkeletonHint {
  if (slot === 'left') {
    return { variant: 'list', rows: 6 };
  }
  if (slot === 'right') {
    return { variant: 'form', rows: 4 };
  }
  const app = appId.trim().toLowerCase();
  if (app === 'billing') {
    const section = typeof params?.section === 'string' ? params.section : 'account';
    if (section === 'invoices') return { variant: 'table', rows: 6, columns: 4 };
    if (section === 'analytics') return { variant: 'metrics', rows: 4, columns: 3 };
    return { variant: 'metrics', rows: 4, columns: 3 };
  }
  if (app.includes('notes') || app.includes('article') || app.includes('mail')) {
    return { variant: 'list', rows: 6 };
  }
  if (app.includes('analytics') || app.includes('search-console') || app.includes('matomo')) {
    return { variant: 'metrics', rows: 4, columns: 3 };
  }
  return { variant: 'card', rows: 4 };
}

/**
 * Extracts merged canonical params from a Declarative UI `UIAction`
 * (supports both `action.params` and top-level kwargs from `ui.Call(...)`).
 */
export function mergeDeclarativeActionParams(action: UIAction): Record<string, unknown> {
  const merged: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(action as unknown as Record<string, unknown>)) {
    if (
      k === 'action' ||
      k === 'function' ||
      k === 'params' ||
      k === 'confirm' ||
      k === 'type'
    ) {
      continue;
    }
    if (v !== undefined) {
      merged[k] = v;
    }
  }
  if (action.params && typeof action.params === 'object') {
    Object.assign(merged, action.params as Record<string, unknown>);
  }
  return merged;
}

function uint8ArrayToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

async function readFileAsBase64(file: File): Promise<string> {
  if (typeof file.arrayBuffer === 'function') {
    const buf = await file.arrayBuffer();
    return uint8ArrayToBase64(new Uint8Array(buf));
  }
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const raw = typeof reader.result === 'string' ? reader.result : '';
      resolve(raw.includes(',') ? raw.split(',')[1] || '' : raw);
    };
    reader.onerror = () => reject(new Error(`Failed to read file "${file.name}"`));
    reader.readAsDataURL(file);
  });
}

/**
 * Host `onUploadFiles` implementation for `@imperal/ui-kit` v0.22.0 `DFileUpload`:
 * uploads files strictly through the canonical Unified File Bus v1 (`POST /v1/files`)
 * and returns `UploadedFileRef[]` referencing `file_id` instead of bloating prompts with base64.
 */
export async function uploadDeclarativeFiles(
  files: Array<{ client_id: string; file: File }>,
  context: UploadFilesContext,
  opts: {
    appId: string;
    transport?: FileBusTransport;
  }
): Promise<UploadedFileRef[]> {
  const uploaded: UploadedFileRef[] = [];
  for (const item of files) {
    if (context.signal?.aborted) {
      throw new Error('Upload aborted');
    }
    const mime = item.file.type || 'application/octet-stream';
    const dataBase64 = await readFileAsBase64(item.file);
    if (context.signal?.aborted) {
      throw new Error('Upload aborted');
    }
    const res = await uploadFileToBus(
      {
        name: item.file.name || 'attachment',
        mime,
        mime_type: mime,
        size: item.file.size,
        data_base64: dataBase64,
        scope: 'extension',
        source_app: opts.appId,
      },
      opts.transport
    );
    if (!res.ok || !res.file?.file_id) {
      throw new Error(res.error || `Failed to upload "${item.file.name}"`);
    }
    uploaded.push({
      client_id: item.client_id,
      file_ref: res.file.file_id,
      name: res.file.name || item.file.name,
      size: res.file.size || item.file.size,
      mime_type: res.file.mime || mime,
    });
  }
  return uploaded;
}

/**
 * Normalizes a Gateway `POST /v1/extensions/{app_id}/batch` response into an ordered
 * array of per-call payloads aligned with the requested `calls` list.
 * Returns `null` when the response shape is not a valid batch envelope so the caller
 * can fall back to individual `/call` requests.
 */
export function extractBatchCallResponses(
  raw: unknown,
  expectedCount: number
): Array<Record<string, unknown>> | null {
  if (!raw) return null;
  let items: unknown[] | null = null;
  if (Array.isArray(raw)) {
    items = raw;
  } else if (typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    if (Array.isArray(obj.results)) {
      items = obj.results;
    } else if (Array.isArray(obj.responses)) {
      items = obj.responses;
    } else if (Array.isArray(obj.items)) {
      items = obj.items;
    } else if (obj.data && typeof obj.data === 'object') {
      const dataObj = obj.data as Record<string, unknown>;
      if (Array.isArray(dataObj.results)) {
        items = dataObj.results;
      } else if (Array.isArray(dataObj.items)) {
        items = dataObj.items;
      }
    }
  }
  if (!items || items.length < expectedCount) return null;
  return items.slice(0, expectedCount).map((entry) => {
    if (!entry || typeof entry !== 'object') return {};
    const rec = entry as Record<string, unknown>;
    if (rec.result && typeof rec.result === 'object' && !rec.ui && !rec.type) {
      return rec.result as Record<string, unknown>;
    }
    if (rec.body && typeof rec.body === 'object' && !rec.ui && !rec.type) {
      return rec.body as Record<string, unknown>;
    }
    return rec;
  });
}
