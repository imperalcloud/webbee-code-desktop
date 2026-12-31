import { beforeEach, describe, expect, it } from 'vitest';
import {
  applyBalanceUpdatedSseEvent,
  hydrateWalletFromLocalDb,
  mergeWalletBalanceSnapshot,
  parseBalanceUpdatedEvent,
  persistAuthoritativeWallet,
  type WalletBalanceState,
} from '../balanceSync';
import { localDb, resetLocalDbMemoryStores, setLocalDbFallbackUserId } from '../localDb';

describe('balanceSync (Server-Truth Token Balance & Monotonic ledger_seq)', () => {
  beforeEach(() => {
    resetLocalDbMemoryStores();
    setLocalDbFallbackUserId('imp_u_alice');
  });

  it('persists authoritative GET /v1/billing/wallet snapshot and hydrates in 0 ms', async () => {
    const initial: WalletBalanceState = {
      balance: 262310,
      plan: 'developer',
      status: 'active',
      cap: 1000000,
      included_tokens: 500000,
      ledger_seq: 42,
    };

    await persistAuthoritativeWallet(initial);
    const hydrated = await hydrateWalletFromLocalDb();
    expect(hydrated).not.toBeNull();
    expect(hydrated?.balance).toBe(262310);
    expect(hydrated?.plan).toBe('developer');
    expect(hydrated?.cap).toBe(1000000);
    expect(hydrated?.included_tokens).toBe(500000);
    expect(hydrated?.ledger_seq).toBe(42);
  });

  it('applies newer SSE hub_balance_updated frames and ignores stale out-of-order ledger_seq', async () => {
    await persistAuthoritativeWallet({
      balance: 200000,
      plan: 'pro',
      status: 'active',
      cap: 1000000,
      included_tokens: 500000,
      ledger_seq: 100,
    });

    // Out-of-order stale SSE frame (seq 98 < 100) must NOT regress the balance
    const afterStale = await applyBalanceUpdatedSseEvent({
      balance_tokens: 205000,
      ledger_seq: 98,
    });
    expect(afterStale?.balance_tokens).toBe(200000);
    expect(afterStale?.ledger_seq).toBe(100);

    // Newer authoritative SSE frame (seq 101 > 100) updates balance cleanly
    const afterFresh = await applyBalanceUpdatedSseEvent({
      balance_tokens: 199750,
      ledger_seq: 101,
      plan: 'pro',
      status: 'active',
    });
    expect(afterFresh?.balance_tokens).toBe(199750);
    expect(afterFresh?.ledger_seq).toBe(101);

    const merged = mergeWalletBalanceSnapshot(
      {
        balance: 200000,
        plan: 'pro',
        status: 'active',
        cap: 1000000,
        included_tokens: 500000,
        ledger_seq: 100,
      },
      afterFresh!,
      false
    );
    expect(merged.balance).toBe(199750);
    expect(merged.ledger_seq).toBe(101);
  });

  it('allows direct GET /v1/billing/wallet (force=true) to supersede local snapshot', async () => {
    await applyBalanceUpdatedSseEvent({ balance_tokens: 50000, ledger_seq: 50 });
    await persistAuthoritativeWallet({
      balance: 150000,
      plan: 'business',
      status: 'active',
      cap: 2000000,
      included_tokens: 1000000,
      ledger_seq: 50,
    });
    const hydrated = await hydrateWalletFromLocalDb();
    expect(hydrated?.balance).toBe(150000);
    expect(hydrated?.plan).toBe('business');
  });

  it('enforces Zero-Trust per-user isolation and wipe on logout', async () => {
    await persistAuthoritativeWallet({
      balance: 99999,
      plan: 'developer',
      status: 'active',
      cap: 1000000,
      included_tokens: 500000,
      ledger_seq: 7,
    });

    setLocalDbFallbackUserId('imp_u_bob');
    expect(await hydrateWalletFromLocalDb()).toBeNull();

    setLocalDbFallbackUserId('imp_u_alice');
    expect((await hydrateWalletFromLocalDb())?.balance).toBe(99999);
    await localDb.wipeCurrentUser();
    expect(await hydrateWalletFromLocalDb()).toBeNull();
  });

  it('ignores malformed SSE payloads without numeric balance', () => {
    expect(parseBalanceUpdatedEvent(null)).toBeNull();
    expect(parseBalanceUpdatedEvent({ balance_tokens: 'not-a-number' })).toBeNull();
    expect(parseBalanceUpdatedEvent({ balance: '12345', seq: 9 })?.balance_tokens).toBe(12345);
  });
});
