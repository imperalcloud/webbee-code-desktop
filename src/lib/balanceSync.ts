/**
 * Server-Truth Token Balance Synchronization (Master Spec v1.1 §8.2 / §10).
 *
 * Invariants:
 * 1. Client NEVER computes or decrements token balance locally — only authoritative Gateway
 *    snapshots (`GET /v1/billing/wallet` or `billing.balance_updated` SSE frames) update state.
 * 2. Instant 0 ms hydration from per-user SQLite `balance_snapshot` on cold start.
 * 3. Monotonic `ledger_seq` guard prevents out-of-order SSE frames from regressing the counter.
 */

import { localDb, type LocalBalanceSnapshot } from './localDb';

export interface WalletBalanceState {
  balance: number;
  plan: string;
  status: string;
  cap: number;
  included_tokens: number;
  ledger_seq?: number;
}

export interface BalanceUpdatedEventPayload {
  balance_tokens?: unknown;
  balance?: unknown;
  ledger_seq?: unknown;
  seq?: unknown;
  plan?: unknown;
  plan_status?: unknown;
  status?: unknown;
  currency?: unknown;
  updated_at?: unknown;
  ts?: unknown;
}

function asFiniteNumber(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim()) {
    const parsed = Number(v.trim());
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function asTrimmedString(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}

/**
 * Parses an incoming `hub_balance_updated` SSE payload into a `LocalBalanceSnapshot`.
 * Returns `null` when the payload lacks a numeric authoritative balance.
 */
export function parseBalanceUpdatedEvent(
  payload: BalanceUpdatedEventPayload | null | undefined
): LocalBalanceSnapshot | null {
  if (!payload || typeof payload !== 'object') return null;
  const rawBalance = asFiniteNumber(payload.balance_tokens ?? payload.balance);
  if (rawBalance === null) return null;
  const ledgerSeq = Math.max(0, Math.trunc(asFiniteNumber(payload.ledger_seq ?? payload.seq) ?? 0));
  return {
    balance_tokens: Math.trunc(rawBalance),
    ledger_seq: ledgerSeq,
    plan: asTrimmedString(payload.plan),
    plan_status: asTrimmedString(payload.plan_status ?? payload.status),
    currency: asTrimmedString(payload.currency) || 'tokens',
    raw_json: null,
    updated_at: asTrimmedString(payload.updated_at ?? payload.ts) || new Date().toISOString(),
  };
}

/**
 * Pure monotonic merge: ignores stale SSE snapshots when `force === false` and
 * `incoming.ledger_seq > 0 && current.ledger_seq > incoming.ledger_seq`.
 */
export function mergeWalletBalanceSnapshot(
  current: WalletBalanceState | null,
  incoming: LocalBalanceSnapshot,
  force = false
): WalletBalanceState {
  const curSeq = current?.ledger_seq ?? 0;
  if (!force && current && incoming.ledger_seq > 0 && curSeq > incoming.ledger_seq) {
    return current;
  }

  let cap = current?.cap ?? 1_000_000;
  let includedTokens = current?.included_tokens ?? 500_000;
  if (incoming.raw_json) {
    try {
      const parsed = JSON.parse(incoming.raw_json) as Record<string, unknown>;
      const parsedCap = asFiniteNumber(parsed.cap);
      const parsedInc = asFiniteNumber(parsed.included_tokens);
      if (parsedCap !== null && parsedCap > 0) cap = parsedCap;
      if (parsedInc !== null && parsedInc >= 0) includedTokens = parsedInc;
    } catch {
      // ignore malformed raw_json
    }
  }

  return {
    balance: incoming.balance_tokens,
    plan: incoming.plan || current?.plan || 'developer',
    status: incoming.plan_status || current?.status || 'active',
    cap,
    included_tokens: includedTokens,
    ledger_seq: Math.max(curSeq, incoming.ledger_seq || 0),
  };
}

/** Hydrates cached wallet snapshot from per-user SQLite (0 ms cold start). */
export async function hydrateWalletFromLocalDb(): Promise<WalletBalanceState | null> {
  try {
    const snap = await localDb.getBalanceSnapshot();
    if (!snap) return null;
    return mergeWalletBalanceSnapshot(null, snap, true);
  } catch {
    return null;
  }
}

/** Persists an authoritative `GET /v1/billing/wallet` response into SQLite `balance_snapshot`. */
export async function persistAuthoritativeWallet(
  wallet: WalletBalanceState
): Promise<LocalBalanceSnapshot | null> {
  try {
    return await localDb.upsertBalanceSnapshot(
      {
        balance_tokens: Math.trunc(wallet.balance),
        ledger_seq: wallet.ledger_seq ?? 0,
        plan: wallet.plan || '',
        plan_status: wallet.status || '',
        currency: 'tokens',
        raw_json: JSON.stringify({
          cap: wallet.cap,
          included_tokens: wallet.included_tokens,
        }),
        updated_at: new Date().toISOString(),
      },
      true
    );
  } catch {
    return null;
  }
}

/** Applies a live SSE `billing.balance_updated` event through SQLite monotonic `ledger_seq` protection. */
export async function applyBalanceUpdatedSseEvent(
  payload: BalanceUpdatedEventPayload | null | undefined
): Promise<LocalBalanceSnapshot | null> {
  const parsed = parseBalanceUpdatedEvent(payload);
  if (!parsed) return null;
  try {
    return await localDb.upsertBalanceSnapshot(parsed, false);
  } catch {
    return parsed;
  }
}
