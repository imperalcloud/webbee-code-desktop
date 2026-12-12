import { ApiRequestError } from './api';
import { tokenKind } from './deviceInfo';
import type { DesktopWalletSummary } from '../components/DesktopShellContext';
import type { UserAccount } from '../types';

export interface StoredBootCredentials {
  token: string;
  email: string;
  nickname?: string;
  plan?: string;
  plan_status?: string;
  user_id?: string;
}

export interface BootWalletPayload {
  balance: number;
  balance_tokens?: number;
  plan: string;
  status: string;
  cap?: number;
  included_tokens?: number;
}

export interface AuthBootstrapClient {
  getStoredCredentials(): Promise<StoredBootCredentials | null>;
  getMe(): Promise<UserAccount>;
  getWallet(): Promise<BootWalletPayload>;
  setToken(token: string | null): void;
}

export interface BootAuthResult {
  user: UserAccount | null;
  wallet: DesktopWalletSummary | null;
  /** Why the stored sign-in was not used, when the user must sign in again for a reason worth saying. */
  reauthReason?: 'unmarked_token';
}

/** Set once the app asked for a fresh sign-in because of an unmarked token: never ask twice (an older gateway
 *  that cannot mark the token yet would otherwise send the user to the login screen on every start). */
export const UNMARKED_REAUTH_KEY = 'imp_unmarked_token_reauth_v1';

function storageGet(key: string): string | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null;
  } catch {
    return null;
  }
}

function storageSet(key: string, value: string): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(key, value);
  } catch {
    // storage unavailable: the check simply runs again next start
  }
}

export function isAuthRejectionError(err: unknown): boolean {
  return err instanceof ApiRequestError && err.status === 401;
}

export async function resolveBootAuthSession(
  client: AuthBootstrapClient
): Promise<BootAuthResult> {
  const creds = await client.getStoredCredentials();
  if (!creds || !creds.token) {
    return { user: null, wallet: null };
  }

  // 2026-12-12 money-gate fix: a token without a kind marker came from the old sign-in, which the gateway could
  // not tell from the browser panel, so it could release money; agents running inside this app use the same
  // token. Such a sign-in is replaced once by a fresh one that names this app (desktop / ios).
  if (tokenKind(creds.token) === null && storageGet(UNMARKED_REAUTH_KEY) === null) {
    storageSet(UNMARKED_REAUTH_KEY, new Date().toISOString());
    client.setToken(null);
    return { user: null, wallet: null, reauthReason: 'unmarked_token' };
  }

  try {
    const me = await client.getMe();
    let balance: number | undefined;
    let wallet: DesktopWalletSummary | null = null;
    try {
      const w = await client.getWallet();
      balance = w.balance_tokens ?? w.balance;
      wallet = {
        balance: w.balance,
        plan: w.plan,
        status: w.status,
        cap: w.cap ?? 0,
        included_tokens: w.included_tokens ?? 0,
      };
    } catch {
      // Wallet fetch is optional on startup
    }
    return {
      user: { ...me, balance, balance_tokens: balance },
      wallet,
    };
  } catch (err) {
    // If the gateway explicitly returned HTTP 401 even after Rust's automatic
    // proactive + reactive refresh, the session is genuinely invalid/revoked:
    // do NOT fall back to a fake signed-in local user (which would spam 401s).
    if (isAuthRejectionError(err)) {
      client.setToken(null);
      return { user: null, wallet: null };
    }

    // Preserve offline fallback for transient network / 5xx errors
    return {
      user: {
        signed_in: true,
        user_id: creds.user_id || 'imp_u_local',
        email: creds.email || 'user@imperal.io',
        nickname: creds.nickname || creds.email?.split('@')[0] || 'User',
        plan: creds.plan || 'pro',
        plan_status: creds.plan_status || 'active',
      },
      wallet: null,
    };
  }
}
