import { ApiRequestError } from './api';
import type { DesktopWalletSummary } from '@imperal/ui-kit/shell';
import type { UserAccount } from '@imperal/ui-kit/work';

export interface StoredBootCredentials {
  signed_in: boolean;
  /** Token kind marker extracted inside Rust (`keychain::token_kind`), e.g. "desktop" | "ios" | null. */
  token_kind?: string | null;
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
  clearStoredCredentials(): Promise<void>;
}

export type AuthFailureKind = 'auth_rejected' | 'network_unavailable' | 'server_error';

export interface BootAuthResult {
  user: UserAccount | null;
  wallet: DesktopWalletSummary | null;
  /** Why the stored sign-in was not used, when the user must sign in again for a reason worth saying. */
  reauthReason?: 'unmarked_token';
  /** The account comes from the saved sign-in and the server has not confirmed it yet. */
  unverified?: boolean;
  /** The server refused the saved sign-in (HTTP 401): it is over. */
  rejected?: boolean;
  /** Explicit classification separating confirmed auth rejection from transient network / 5xx outages. */
  failureKind?: AuthFailureKind;
  /** The OS key store holds the key to the saved sign-in: waiting for the person to allow it, or refused. */
  keychain?: 'waiting' | 'refused';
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

/**
 * Classifies an auth verification error into confirmed `auth_rejected` vs transient
 * `server_error` (5xx / 429) vs `network_unavailable` (offline, DNS, timeout, Rust proxy transport error).
 * Only `auth_rejected` may clear stored credentials.
 */
export function classifyAuthError(err: unknown): AuthFailureKind {
  if (isAuthRejectionError(err)) {
    return 'auth_rejected';
  }
  if (err instanceof ApiRequestError && (err.status >= 500 || err.status === 429)) {
    return 'server_error';
  }
  return 'network_unavailable';
}

/** The profile saved with the sign-in, when it names a real account (id and email); null otherwise - the app never
 *  makes up an account (it once showed "user@imperal.io" on plan "pro" when the network was down). */
export function storedProfile(creds: StoredBootCredentials): UserAccount | null {
  // Rust get_session_summary already resolves user_id from stored metadata or JWT subject claim
  const userId = creds.user_id?.trim() || undefined;
  const email = creds.email?.trim();
  if (!userId || !email) return null;
  return {
    signed_in: true,
    user_id: userId,
    email,
    nickname: creds.nickname || email.split('@')[0],
    plan: creds.plan,
    plan_status: creds.plan_status,
  } as UserAccount;
}

/**
 * The start: no network on the way (owner 12-13: the start screen hung on Mac and Linux). A saved sign-in that
 * names a real account opens the app at once, marked unverified; verifyStoredSession confirms it in the
 * background and only an explicit refusal (HTTP 401) sends the person to the sign-in screen.
 */
export async function resolveBootAuthSession(client: AuthBootstrapClient): Promise<BootAuthResult> {
  let creds: StoredBootCredentials | null;
  try {
    creds = await client.getStoredCredentials();
  } catch (err) {
    const text = err instanceof Error ? err.message : String(err);
    if (text.includes('KEYCHAIN_WAITING')) return { user: null, wallet: null, keychain: 'waiting' };
    if (text.includes('KEYCHAIN_REFUSED')) return { user: null, wallet: null, keychain: 'refused' };
    throw err;
  }
  if (!creds || !creds.signed_in) {
    return { user: null, wallet: null };
  }

  // 2026-12-12 money-gate fix: a token without a kind marker came from the old sign-in, which the gateway could
  // not tell from the browser panel, so it could release money; agents running inside this app use the same
  // token. Such a sign-in is replaced once by a fresh one that names this app (desktop / ios).
  if ((creds.token_kind ?? null) === null && storageGet(UNMARKED_REAUTH_KEY) === null) {
    storageSet(UNMARKED_REAUTH_KEY, new Date().toISOString());
    await client.clearStoredCredentials();
    return { user: null, wallet: null, reauthReason: 'unmarked_token' };
  }

  const saved = storedProfile(creds);
  if (saved) {
    return { user: saved, wallet: null, unverified: true };
  }
  // an old record without the account's email: the server names the account; the wallet is not waited for here
  // (the app reads it right after the start), so the start does not pass its deadline on a slow gateway
  return verifyStoredSession(client, null, { wallet: false });
}

/** Asks the server who is signed in. 401 -> the sign-in is over (token dropped, rejected: true); no network or a
 *  server error -> the saved profile stays, still unverified; never an invented account. */
export async function verifyStoredSession(
  client: AuthBootstrapClient,
  saved: UserAccount | null,
  opts: { wallet?: boolean } = {}
): Promise<BootAuthResult> {
  try {
    const me = await client.getMe();
    let balance: number | undefined;
    let wallet: DesktopWalletSummary | null = null;
    if (opts.wallet !== false) try {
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
      // the wallet is optional on start
    }
    return { user: { ...me, balance, balance_tokens: balance }, wallet };
  } catch (err) {
    const failureKind = classifyAuthError(err);
    if (failureKind === 'auth_rejected') {
      await client.clearStoredCredentials();
      return { user: null, wallet: null, rejected: true, failureKind };
    }
    return saved
      ? { user: saved, wallet: null, unverified: true, failureKind }
      : { user: null, wallet: null, failureKind };
  }
}
