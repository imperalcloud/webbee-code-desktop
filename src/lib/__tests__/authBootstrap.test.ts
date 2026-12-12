import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ApiRequestError } from '../api';
import { resolveBootAuthSession, UNMARKED_REAUTH_KEY, type AuthBootstrapClient } from '../authBootstrap';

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
    setToken: vi.fn(),
    ...overrides,
  };
}

describe('resolveBootAuthSession', () => {
  it('returns null user and clears token when getMe rejects with HTTP 401', async () => {
    const client = makeClient({
      getMe: vi.fn().mockRejectedValue(new ApiRequestError(401, 'Session expired')),
    });

    const result = await resolveBootAuthSession(client);

    expect(result).toEqual({ user: null, wallet: null });
    expect(client.setToken).toHaveBeenCalledWith(null);
  });

  it('preserves cached offline fallback when getMe fails with a network error', async () => {
    const client = makeClient({
      getMe: vi.fn().mockRejectedValue(new TypeError('Failed to fetch')),
    });

    const result = await resolveBootAuthSession(client);

    expect(result.wallet).toBeNull();
    expect(result.user).toEqual({
      signed_in: true,
      user_id: 'imp_u_123',
      email: 'admin@imperal.io',
      nickname: 'Admin',
      plan: 'pro',
      plan_status: 'active',
    });
    expect(client.setToken).not.toHaveBeenCalled();
  });

  it('preserves cached offline fallback when getMe fails with HTTP 503', async () => {
    const client = makeClient({
      getMe: vi.fn().mockRejectedValue(new ApiRequestError(503, 'Service Unavailable')),
    });

    const result = await resolveBootAuthSession(client);

    expect(result.user?.signed_in).toBe(true);
    expect(result.user?.email).toBe('admin@imperal.io');
    expect(client.setToken).not.toHaveBeenCalled();
  });

  it('returns user and wallet on successful boot authentication', async () => {
    const client = makeClient();

    const result = await resolveBootAuthSession(client);

    expect(result.user?.signed_in).toBe(true);
    expect(result.user?.balance).toBe(1000);
    expect(result.wallet).toEqual({
      balance: 1000,
      plan: 'pro',
      status: 'active',
      cap: 5000,
      included_tokens: 5000,
    });
  });

  it('returns null user when no stored credentials exist', async () => {
    const client = makeClient({
      getStoredCredentials: vi.fn().mockResolvedValue(null),
    });

    const result = await resolveBootAuthSession(client);

    expect(result).toEqual({ user: null, wallet: null });
    expect(client.getMe).not.toHaveBeenCalled();
  });

  // money-gate fix 2026-12-12: an unmarked token (old sign-in, looked like the browser panel) is replaced once
  it('asks for a fresh sign-in once when the stored token carries no kind marker', async () => {
    const stored = { token: UNMARKED, email: 'admin@imperal.io' };
    const first = makeClient({ getStoredCredentials: vi.fn().mockResolvedValue(stored) });

    const r1 = await resolveBootAuthSession(first);

    expect(r1).toEqual({ user: null, wallet: null, reauthReason: 'unmarked_token' });
    expect(first.setToken).toHaveBeenCalledWith(null);
    expect(first.getMe).not.toHaveBeenCalled();
    expect(localStorage.getItem(UNMARKED_REAUTH_KEY)).not.toBeNull();

    // an older gateway may still mint an unmarked token: never send the user back to the login screen again
    const second = makeClient({ getStoredCredentials: vi.fn().mockResolvedValue(stored) });
    const r2 = await resolveBootAuthSession(second);
    expect(r2.user?.signed_in).toBe(true);
    expect(r2.reauthReason).toBeUndefined();
  });

  it('a token marked desktop boots straight in', async () => {
    const client = makeClient();
    const result = await resolveBootAuthSession(client);
    expect(result.reauthReason).toBeUndefined();
    expect(client.getMe).toHaveBeenCalled();
  });
});
