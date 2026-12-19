import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ApiRequestError } from '../api';
import { resolveBootAuthSession, verifyStoredSession, storedProfile, UNMARKED_REAUTH_KEY, type AuthBootstrapClient } from '../authBootstrap';

/** A JWT-shaped string whose payload carries the given claims (signature not checked on the client). */
function fakeJwt(claims: Record<string, unknown>): string {
  const b64 = (o: unknown) => btoa(JSON.stringify(o)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64(claims)}.sig`;
}

const MARKED = fakeJwt({ sub: 'imp_u_123', token_use: 'desktop' });
const UNMARKED = fakeJwt({ sub: 'imp_u_123' });

// the test runtime's localStorage has no clear(): drop only the key this suite sets
const memoryStore = new Map<string, string>();
beforeEach(() => {
  memoryStore.clear();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => (memoryStore.has(k) ? memoryStore.get(k)! : null),
    setItem: (k: string, v: string) => void memoryStore.set(k, String(v)),
    removeItem: (k: string) => void memoryStore.delete(k),
  });
});

function makeClient(overrides: Partial<AuthBootstrapClient> = {}): AuthBootstrapClient {
  return {
    getStoredCredentials: vi.fn().mockResolvedValue({
      token: MARKED,
      email: 'admin@imperal.io',
      nickname: 'Admin',
      plan: 'pro',
      plan_status: 'active',
      user_id: 'imp_u_123',
    }),
    getMe: vi.fn().mockResolvedValue({
      signed_in: true,
      user_id: 'imp_u_123',
      email: 'admin@imperal.io',
      nickname: 'Admin',
      plan: 'pro',
      plan_status: 'active',
    }),
    getWallet: vi.fn().mockResolvedValue({
      balance: 1000,
      balance_tokens: 1000,
      plan: 'pro',
      status: 'active',
      cap: 5000,
      included_tokens: 5000,
    }),
    clearStoredCredentials: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

const SAVED = {
  signed_in: true,
  user_id: 'imp_u_123',
  email: 'admin@imperal.io',
  nickname: 'Admin',
  plan: 'pro',
  plan_status: 'active',
};

describe('resolveBootAuthSession - the start opens without the network', () => {
  it('a saved sign-in that names the account opens at once, unverified, with no request', async () => {
    const client = makeClient();
    const result = await resolveBootAuthSession(client);
    expect(result).toEqual({ user: SAVED, wallet: null, unverified: true });
    expect(client.getMe).not.toHaveBeenCalled();
  });

  it('returns null user when no stored credentials exist', async () => {
    const client = makeClient({ getStoredCredentials: vi.fn().mockResolvedValue(null) });
    const result = await resolveBootAuthSession(client);
    expect(result).toEqual({ user: null, wallet: null });
    expect(client.getMe).not.toHaveBeenCalled();
  });

  it('an old record without the account id names it from the sign-in itself and opens with no request', async () => {
    const client = makeClient({
      getStoredCredentials: vi.fn().mockResolvedValue({ token: MARKED, email: 'admin@imperal.io' }),
      getMe: vi.fn().mockRejectedValue(new TypeError('Failed to fetch')),
    });
    const result = await resolveBootAuthSession(client);
    expect(result.user?.user_id).toBe('imp_u_123');
    expect(result.unverified).toBe(true);
    expect(client.getMe).not.toHaveBeenCalled();
  });

  it('a record with no email still asks the server, without waiting for the wallet; no network -> signed out', async () => {
    const client = makeClient({
      getStoredCredentials: vi.fn().mockResolvedValue({ token: MARKED, email: '' }),
      getMe: vi.fn().mockRejectedValue(new TypeError('Failed to fetch')),
    });
    expect(await resolveBootAuthSession(client)).toEqual({ user: null, wallet: null });
    expect(storedProfile({ token: MARKED, email: '' })).toBeNull();
    expect(storedProfile({ token: 'not-a-jwt', email: 'admin@imperal.io' })).toBeNull();
    const ok = makeClient({ getStoredCredentials: vi.fn().mockResolvedValue({ token: MARKED, email: '' }) });
    await resolveBootAuthSession(ok);
    expect(ok.getWallet).not.toHaveBeenCalled();
  });

  // money-gate fix 2026-12-12: an unmarked token (old sign-in, looked like the browser panel) is replaced once
  it('asks for a fresh sign-in once when the stored token carries no kind marker', async () => {
    const stored = { token: UNMARKED, email: 'admin@imperal.io', user_id: 'imp_u_123' };
    const first = makeClient({ getStoredCredentials: vi.fn().mockResolvedValue(stored) });

    const r1 = await resolveBootAuthSession(first);

    expect(r1).toEqual({ user: null, wallet: null, reauthReason: 'unmarked_token' });
    expect(first.clearStoredCredentials).toHaveBeenCalledTimes(1);
    expect(first.getMe).not.toHaveBeenCalled();
    expect(localStorage.getItem(UNMARKED_REAUTH_KEY)).not.toBeNull();

    // an older gateway may still mint an unmarked token: never send the user back to the login screen again
    const second = makeClient({ getStoredCredentials: vi.fn().mockResolvedValue(stored) });
    const r2 = await resolveBootAuthSession(second);
    expect(r2.user?.signed_in).toBe(true);
    expect(r2.reauthReason).toBeUndefined();
  });
});

describe('resolveBootAuthSession - the key store', () => {
  it('says waiting while the system asks the person, without touching the token', async () => {
    const client = makeClient({ getStoredCredentials: vi.fn().mockRejectedValue(new Error('KEYCHAIN_WAITING')) });
    const result = await resolveBootAuthSession(client);
    expect(result).toEqual({ user: null, wallet: null, keychain: 'waiting' });
    expect(client.getMe).not.toHaveBeenCalled();
    expect(client.clearStoredCredentials).not.toHaveBeenCalled();
  });

  it('says refused when the person refused the key store', async () => {
    const client = makeClient({ getStoredCredentials: vi.fn().mockRejectedValue('KEYCHAIN_REFUSED: denied') });
    const result = await resolveBootAuthSession(client);
    expect(result).toEqual({ user: null, wallet: null, keychain: 'refused' });
  });
});

describe('verifyStoredSession - the server confirms in the background', () => {
  it('HTTP 401 ends the sign-in and drops the token', async () => {
    const client = makeClient({ getMe: vi.fn().mockRejectedValue(new ApiRequestError(401, 'Session expired')) });
    const result = await verifyStoredSession(client, SAVED as never);
    expect(result).toEqual({ user: null, wallet: null, rejected: true });
    expect(client.clearStoredCredentials).toHaveBeenCalledTimes(1);
  });

  it('no network keeps the saved account, still unverified', async () => {
    const client = makeClient({ getMe: vi.fn().mockRejectedValue(new TypeError('Failed to fetch')) });
    const result = await verifyStoredSession(client, SAVED as never);
    expect(result).toEqual({ user: SAVED, wallet: null, unverified: true });
    expect(client.clearStoredCredentials).not.toHaveBeenCalled();
  });

  it('HTTP 503 keeps the saved account, still unverified', async () => {
    const client = makeClient({ getMe: vi.fn().mockRejectedValue(new ApiRequestError(503, 'Service Unavailable')) });
    const result = await verifyStoredSession(client, SAVED as never);
    expect(result.unverified).toBe(true);
    expect(client.clearStoredCredentials).not.toHaveBeenCalled();
  });

  it('a confirmed account comes with its wallet', async () => {
    const result = await verifyStoredSession(makeClient(), SAVED as never);
    expect(result.unverified).toBeUndefined();
    expect(result.user?.balance).toBe(1000);
    expect(result.wallet).toEqual({ balance: 1000, plan: 'pro', status: 'active', cap: 5000, included_tokens: 5000 });
  });
});
