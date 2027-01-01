/**
 * Zero-Trust Per-User SQLite Key-Value Store (`kv_state`) & Legacy `localStorage` Migrator.
 *
 * Architecture invariants (Master Spec v1.1 §8.2 & §9.2):
 * - All per-user business/application preferences and state (chat drafts, pins, composer prefs,
 *   voice settings, UI workspace state) live in per-user SQLite `kv_state`, NOT `localStorage`.
 * - Secrets (`access_token`, `refresh_token`, `password`, `api_key`, etc.) are strictly rejected
 *   both here and in Rust (`local_db_v2::validate_kv_key`).
 * - Automatic one-way migration from legacy `window.localStorage` keys: once migrated into SQLite,
 *   the legacy key is removed from `localStorage` so account switch / logout wipes user data 100%.
 */

import { localDb } from './localDb';

const FORBIDDEN_SECRET_SUBSTRINGS = [
  'access_token',
  'refresh_token',
  'id_token',
  'password',
  'private_key',
  'secret_key',
  'api_key',
] as const;

/**
 * Synchronous in-memory mirror of per-user SQLite `kv_state` for 0 ms UI reads.
 * Hydrated in a single batch IPC call (`localDb.kvListPrefix('')`) on user bootstrap
 * and completely wiped on logout / account switch (`resetKvStateCache()`).
 */
const kvSyncCache = new Map<string, string>();
const kvListeners = new Set<() => void>();
let kvHydrated = false;
let kvCacheOwner: string | null = null;

function notifyKvListeners(): void {
  for (const fn of Array.from(kvListeners)) {
    try {
      fn();
    } catch {
      // keep notifying other listeners
    }
  }
}

export function subscribeKvState(listener: () => void): () => void {
  kvListeners.add(listener);
  return () => {
    kvListeners.delete(listener);
  };
}

export function isKvStateHydrated(): boolean {
  return kvHydrated;
}

export function getKvStateOwner(): string | null {
  return kvCacheOwner;
}

/**
 * Zero-Trust wipe of the synchronous `kv_state` memory mirror on logout or account switch.
 */
export function resetKvStateCache(): void {
  kvSyncCache.clear();
  kvHydrated = false;
  kvCacheOwner = null;
  notifyKvListeners();
}

export function assertSafeKvKey(rawKey: string): string {
  const key = rawKey.trim();
  if (!key || key.length > 191) {
    throw new Error('kv_state key must be 1..=191 characters');
  }
  const lower = key.toLowerCase();
  for (const forbidden of FORBIDDEN_SECRET_SUBSTRINGS) {
    if (lower.includes(forbidden)) {
      throw new Error(`Refusing to persist secret-like key '${key}' in SQLite kv_state`);
    }
  }
  return key;
}

function getSafeLocalStorage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // ignore restricted storage contexts
  }
  return null;
}

/**
 * Hydrates the entire synchronous `kv_state` cache from per-user SQLite in a single
 * batch query (`localDb.kvListPrefix('')`). Called from `realtimeSync.bootstrapForUser`.
 */
export async function hydrateKvStateFromLocalDb(userId?: string | null): Promise<number> {
  const nextOwner = userId?.trim() || null;
  if (nextOwner !== kvCacheOwner) {
    kvSyncCache.clear();
    kvCacheOwner = nextOwner;
  }
  try {
    const entries = await localDb.kvListPrefix('');
    for (const entry of entries) {
      if (entry?.key && typeof entry.value_json === 'string') {
        kvSyncCache.set(entry.key, entry.value_json);
      }
    }
    kvHydrated = true;
    notifyKvListeners();
    return entries.length;
  } catch {
    kvHydrated = true;
    return 0;
  }
}

export async function readKvJson<T>(key: string): Promise<T | null> {
  const clean = assertSafeKvKey(key);
  try {
    const entry = await localDb.kvGet(clean);
    if (!entry?.value_json) return null;
    kvSyncCache.set(clean, entry.value_json);
    return JSON.parse(entry.value_json) as T;
  } catch {
    return null;
  }
}

export async function writeKvJson(key: string, value: unknown): Promise<void> {
  const clean = assertSafeKvKey(key);
  const serialized = JSON.stringify(value);
  kvSyncCache.set(clean, serialized);
  await localDb.kvSet(clean, serialized);
}

export async function deleteKvKey(key: string): Promise<boolean> {
  const clean = assertSafeKvKey(key);
  kvSyncCache.delete(clean);
  return localDb.kvDelete(clean);
}

/**
 * Synchronous 0 ms read of a JSON value from the per-user SQLite `kv_state` mirror.
 * On first read after upgrade, transparently migrates from any legacy `window.localStorage`
 * key(s) into SQLite `kv_state` and scrubs the legacy key(s) from `localStorage`.
 */
export function getKvSync<T>(
  key: string,
  legacyLocalStorageKeys: readonly string[] = [],
  parse?: (raw: unknown) => T | null
): T | null {
  const clean = assertSafeKvKey(key);
  const cached = kvSyncCache.get(clean);
  if (cached !== undefined) {
    try {
      const parsed: unknown = JSON.parse(cached);
      return parse ? parse(parsed) : (parsed as T);
    } catch {
      return null;
    }
  }

  if (legacyLocalStorageKeys.length === 0) return null;
  const ls = getSafeLocalStorage();
  if (!ls) return null;

  for (const lsKey of legacyLocalStorageKeys) {
    if (!lsKey) continue;
    let rawStr: string | null = null;
    try {
      rawStr = ls.getItem(lsKey);
    } catch {
      continue;
    }
    if (!rawStr) continue;
    try {
      const parsedRaw: unknown = JSON.parse(rawStr);
      const value = parse ? parse(parsedRaw) : (parsedRaw as T);
      if (value !== null && value !== undefined) {
        const serialized = JSON.stringify(value);
        kvSyncCache.set(clean, serialized);
        void localDb.kvSet(clean, serialized).catch(() => {});
        scrubLegacyLocalStorageKeys(legacyLocalStorageKeys);
        return value;
      }
    } catch {
      // ignore corrupted legacy entry
    }
  }
  return null;
}

/**
 * Synchronous 0 ms write into the `kv_state` mirror + async durable write to SQLite `kv_state`.
 * Scrubs any legacy `localStorage` keys so user business data never remains in shared WebView storage.
 */
export function setKvSync(
  key: string,
  value: unknown,
  legacyLocalStorageKeys: readonly string[] = []
): void {
  const clean = assertSafeKvKey(key);
  const serialized = JSON.stringify(value);
  kvSyncCache.set(clean, serialized);
  if (legacyLocalStorageKeys.length > 0) {
    scrubLegacyLocalStorageKeys(legacyLocalStorageKeys);
  }
  void localDb.kvSet(clean, serialized).catch(() => {});
  notifyKvListeners();
}

/**
 * Synchronous 0 ms delete from the `kv_state` mirror + async delete from SQLite `kv_state`.
 */
export function deleteKvSync(
  key: string,
  legacyLocalStorageKeys: readonly string[] = []
): void {
  const clean = assertSafeKvKey(key);
  kvSyncCache.delete(clean);
  if (legacyLocalStorageKeys.length > 0) {
    scrubLegacyLocalStorageKeys(legacyLocalStorageKeys);
  }
  void localDb.kvDelete(clean).catch(() => {});
  notifyKvListeners();
}

/**
 * Synchronous 0 ms string read from `kv_state` with transparent one-way migration from
 * legacy plain-string `localStorage` keys (e.g. `'1'`, `'enter'`, `'always'`, URLs).
 */
export function getKvStringSync(
  key: string,
  legacyLocalStorageKeys: readonly string[] = []
): string | null {
  const clean = assertSafeKvKey(key);
  const cached = kvSyncCache.get(clean);
  if (cached !== undefined) {
    try {
      const parsed: unknown = JSON.parse(cached);
      return typeof parsed === 'string' ? parsed : parsed == null ? null : String(parsed);
    } catch {
      return cached;
    }
  }

  if (legacyLocalStorageKeys.length === 0) return null;
  const ls = getSafeLocalStorage();
  if (!ls) return null;

  for (const lsKey of legacyLocalStorageKeys) {
    if (!lsKey) continue;
    let rawStr: string | null = null;
    try {
      rawStr = ls.getItem(lsKey);
    } catch {
      continue;
    }
    if (rawStr === null) continue;
    const serialized = JSON.stringify(rawStr);
    kvSyncCache.set(clean, serialized);
    void localDb.kvSet(clean, serialized).catch(() => {});
    scrubLegacyLocalStorageKeys(legacyLocalStorageKeys);
    return rawStr;
  }
  return null;
}

/**
 * Synchronous 0 ms string write into `kv_state` (or delete when `value` is null/empty and `deleteOnEmpty`).
 */
export function setKvStringSync(
  key: string,
  value: string | null,
  legacyLocalStorageKeys: readonly string[] = []
): void {
  if (value === null) {
    deleteKvSync(key, legacyLocalStorageKeys);
    return;
  }
  setKvSync(key, value, legacyLocalStorageKeys);
}

/**
 * Lists cached entries matching a prefix synchronously (used after `hydrateKvStateFromLocalDb`).
 */
export function listKvPrefixSync<T = unknown>(prefix: string): Array<{ key: string; value: T }> {
  const out: Array<{ key: string; value: T }> = [];
  for (const [k, raw] of kvSyncCache.entries()) {
    if (prefix && !k.startsWith(prefix)) continue;
    try {
      out.push({ key: k, value: JSON.parse(raw) as T });
    } catch {
      // skip malformed entry
    }
  }
  out.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return out;
}

/**
 * Loads a JSON value from per-user SQLite `kv_state`, falling back once to any legacy
 * `window.localStorage` keys. When legacy data is found, it is persisted into SQLite `kv_state`
 * and scrubbed from `window.localStorage` for Zero-Trust account isolation.
 */
export async function loadOrMigrateKvJson<T>(
  kvKey: string,
  legacyLocalStorageKeys: readonly string[],
  parse?: (raw: unknown) => T | null
): Promise<T | null> {
  const clean = assertSafeKvKey(kvKey);
  const existing = await readKvJson<unknown>(clean);
  if (existing !== null) {
    return parse ? parse(existing) : (existing as T);
  }

  const ls = getSafeLocalStorage();
  if (!ls || legacyLocalStorageKeys.length === 0) return null;

  for (const lsKey of legacyLocalStorageKeys) {
    if (!lsKey) continue;
    let rawStr: string | null = null;
    try {
      rawStr = ls.getItem(lsKey);
    } catch {
      continue;
    }
    if (!rawStr) continue;
    try {
      const parsedRaw: unknown = JSON.parse(rawStr);
      const value = parse ? parse(parsedRaw) : (parsedRaw as T);
      if (value !== null && value !== undefined) {
        await writeKvJson(clean, value);
        // Scrub migrated business data from shared WebView localStorage (Zero-Trust)
        for (const k of legacyLocalStorageKeys) {
          try {
            if (k) ls.removeItem(k);
          } catch {
            // non-fatal
          }
        }
        return value;
      }
    } catch {
      // ignore corrupted legacy localStorage entry
    }
  }

  return null;
}

/**
 * Removes legacy business keys from `window.localStorage` once written to SQLite `kv_state`.
 */
export function scrubLegacyLocalStorageKeys(keys: readonly string[]): void {
  const ls = getSafeLocalStorage();
  if (!ls) return;
  for (const k of keys) {
    if (!k) continue;
    try {
      ls.removeItem(k);
    } catch {
      // non-fatal
    }
  }
}
