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

export async function readKvJson<T>(key: string): Promise<T | null> {
  const clean = assertSafeKvKey(key);
  try {
    const entry = await localDb.kvGet(clean);
    if (!entry?.value_json) return null;
    return JSON.parse(entry.value_json) as T;
  } catch {
    return null;
  }
}

export async function writeKvJson(key: string, value: unknown): Promise<void> {
  const clean = assertSafeKvKey(key);
  const serialized = JSON.stringify(value);
  await localDb.kvSet(clean, serialized);
}

export async function deleteKvKey(key: string): Promise<boolean> {
  const clean = assertSafeKvKey(key);
  return localDb.kvDelete(clean);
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
