import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  assertSafeKvKey,
  deleteKvKey,
  deleteKvSync,
  getKvStringSync,
  getKvSync,
  hydrateKvStateFromLocalDb,
  loadOrMigrateKvJson,
  readKvJson,
  resetKvStateCache,
  scrubLegacyLocalStorageKeys,
  setKvStringSync,
  setKvSync,
  writeKvJson,
} from '../kvState';
import { resetLocalDbMemoryStores, setLocalDbFallbackUserId } from '../localDb';

function walkSourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      if (entry === '__tests__' || entry === 'node_modules' || entry === 'dist') continue;
      walkSourceFiles(full, out);
    } else if (/\.(ts|tsx)$/.test(entry) && !/\.test\.(ts|tsx)$/.test(entry)) {
      out.push(full);
    }
  }
  return out;
}

function stripJsComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:\\])\/\/.*$/gm, '$1');
}

describe('kvState (Zero-Trust per-user SQLite kv_state + localStorage migration)', () => {
  let lsMap: Map<string, string>;

  beforeEach(() => {
    resetLocalDbMemoryStores();
    setLocalDbFallbackUserId('imp_u_alice');
    lsMap = new Map<string, string>();
    (globalThis as unknown as { window: Record<string, unknown> }).window = {
      localStorage: {
        getItem: (k: string) => lsMap.get(k) ?? null,
        setItem: (k: string, v: string) => {
          lsMap.set(k, String(v));
        },
        removeItem: (k: string) => {
          lsMap.delete(k);
        },
      },
    };
  });

  it('rejects secret-like keys so auth credentials can never enter SQLite kv_state', () => {
    expect(() => assertSafeKvKey('access_token')).toThrow(/secret/i);
    expect(() => assertSafeKvKey('user_refresh_token_v1')).toThrow(/secret/i);
    expect(() => assertSafeKvKey('stripe_api_key')).toThrow(/secret/i);
    expect(() => assertSafeKvKey('   ')).toThrow();
    expect(assertSafeKvKey('chat_drafts_v1')).toBe('chat_drafts_v1');
  });

  it('isolates JSON values per user and wipes cleanly on delete', async () => {
    await writeKvJson('chat_drafts_v1', { conv_1: { text: 'Alice draft' } });
    expect(await readKvJson<{ conv_1: { text: string } }>('chat_drafts_v1')).toEqual({
      conv_1: { text: 'Alice draft' },
    });

    setLocalDbFallbackUserId('imp_u_bob');
    expect(await readKvJson('chat_drafts_v1')).toBeNull();

    setLocalDbFallbackUserId('imp_u_alice');
    expect(await deleteKvKey('chat_drafts_v1')).toBe(true);
    expect(await readKvJson('chat_drafts_v1')).toBeNull();
  });

  it('migrates legacy localStorage data once into SQLite kv_state and scrubs localStorage', async () => {
    lsMap.set('legacy_drafts:imp_u_alice', JSON.stringify({ c1: { text: 'Migrated' } }));
    lsMap.set('legacy_drafts_old', JSON.stringify({ c0: { text: 'Old' } }));

    const migrated = await loadOrMigrateKvJson<{ c1: { text: string } }>('chat_drafts_v1', [
      'legacy_drafts:imp_u_alice',
      'legacy_drafts_old',
    ]);
    expect(migrated).toEqual({ c1: { text: 'Migrated' } });

    // Both legacy keys scrubbed from shared WebView localStorage
    expect(lsMap.has('legacy_drafts:imp_u_alice')).toBe(false);
    expect(lsMap.has('legacy_drafts_old')).toBe(false);

    // Subsequent reads come directly from SQLite kv_state
    expect(await readKvJson<{ c1: { text: string } }>('chat_drafts_v1')).toEqual({
      c1: { text: 'Migrated' },
    });

    lsMap.set('stray_key', '1');
    scrubLegacyLocalStorageKeys(['stray_key']);
    expect(lsMap.has('stray_key')).toBe(false);
  });

  it('hydrates batch SQLite kv_state into sync memory cache and isolates accounts on reset', async () => {
    resetKvStateCache();
    await writeKvJson('sidebar_state_v1', { collapsed: true });
    await writeKvJson('feature_flag_v1', 'enabled');

    const hydratedCount = await hydrateKvStateFromLocalDb();
    expect(hydratedCount).toBeGreaterThanOrEqual(2);
    expect(getKvSync<{ collapsed: boolean }>('sidebar_state_v1')).toEqual({ collapsed: true });
    expect(getKvStringSync('feature_flag_v1')).toBe('enabled');

    setKvSync('draft_sync_v1', { text: 'hello' }, ['legacy_draft_sync_v1']);
    expect(getKvSync<{ text: string }>('draft_sync_v1')).toEqual({ text: 'hello' });
    expect(lsMap.has('legacy_draft_sync_v1')).toBe(false);

    setKvStringSync('plain_sync_v1', 'v2');
    expect(getKvStringSync('plain_sync_v1')).toBe('v2');

    deleteKvSync('plain_sync_v1');
    expect(getKvStringSync('plain_sync_v1')).toBeNull();

    // Logout / account switch wipes in-memory cache completely
    resetKvStateCache();
    setLocalDbFallbackUserId('imp_u_bob');
    await hydrateKvStateFromLocalDb();
    expect(getKvSync('sidebar_state_v1')).toBeNull();
    expect(getKvSync('draft_sync_v1')).toBeNull();
  });

  it('guards against localStorage regressions across all production src/ modules', () => {
    // Only these production files are permitted to touch localStorage:
    // - src/lib/kvState.ts: one-time legacy migration & scrubbing layer into per-user SQLite kv_state
    // - src/lib/visualEffects.ts: zero-flash visual effects mode (effects_off) before React mounts
    // - src/lib/authBootstrap.ts: pre-auth machine bootstrap marker before a per-user SQLite DB exists
    // - src/lib/lastAccount.ts: pre-auth login screen last-account email hint before sign-in
    const ALLOWED_LOCALSTORAGE_FILES = new Set([
      'src/lib/kvState.ts',
      'src/lib/visualEffects.ts',
      'src/lib/authBootstrap.ts',
      'src/lib/lastAccount.ts',
    ]);

    const repoRoot = process.cwd();
    const srcDir = join(repoRoot, 'src');
    const offenders: string[] = [];

    for (const filePath of walkSourceFiles(srcDir)) {
      const rel = relative(repoRoot, filePath).replace(/\\/g, '/');
      if (ALLOWED_LOCALSTORAGE_FILES.has(rel)) continue;
      const code = stripJsComments(readFileSync(filePath, 'utf8'));
      if (/\blocalStorage\b/.test(code)) {
        offenders.push(rel);
      }
    }

    expect(offenders).toEqual([]);
  });
});
