import { beforeEach, describe, expect, it } from 'vitest';
import {
  assertSafeKvKey,
  deleteKvKey,
  loadOrMigrateKvJson,
  readKvJson,
  scrubLegacyLocalStorageKeys,
  writeKvJson,
} from '../kvState';
import { resetLocalDbMemoryStores, setLocalDbFallbackUserId } from '../localDb';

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
});
