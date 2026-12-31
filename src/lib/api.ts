import { gatewayFetch, invokeCommand, isTauriEnvironment, listenEvent } from './bridge';
import { beginGlobalLoading } from './globalLoading';
import { getClientSurface } from '../features/mobile/platform';
import { pairingClientInfo } from './deviceInfo';
import { parsePinned } from './pinnedApps';
// Imperal Cloud Gateway API Client
import { UserAccount, ExtensionApp, MarketplaceCategoryCount, MarketplaceListResponse, MarketplaceReview, CloudByollmConfig, CloudByollmModelsResponse, CloudByollmTestRequest, CloudByollmTestResponse, CloudByollmUpdatePayload, OpenRouterOAuthExchangeResponse, OpenRouterOAuthStartResponse } from '@imperal/ui-kit/work';
import { filterMarketplaceCatalogApps, filterMarketplaceCategories } from '@imperal/ui-kit/shell';

import type { MemoryAccessPolicy } from './memoryAccessPolicy';
import { normalizeMemoryAccessPolicy } from './memoryAccessPolicy';
import {
  hydrateChatPinsFromCloudAttributes,
  mergeServerConversationPins,
  setChatPinsCloudWriter,
  setChatPinsOwner,
  type ServerConversationPin,
} from './chatPins';
import { DEFAULT_GATEWAY_URL, DEFAULT_PANEL_URL, isValidGatewayUrl } from './imperalConfig';
export { DEFAULT_GATEWAY_URL, DEFAULT_PANEL_URL };

const DEFAULT_HTTP_TIMEOUT_MS = 30_000;
const VOICE_HTTP_TIMEOUT_MS = 60_000;

/**
 * Composes an optional caller AbortSignal with a bounded AbortSignal.timeout(timeoutMs)
 * so no non-streaming gateway HTTP call can hang indefinitely.
 */
function composeTimeoutSignal(
  callerSignal?: AbortSignal | null,
  timeoutMs: number = DEFAULT_HTTP_TIMEOUT_MS
): AbortSignal | undefined {
  if (typeof AbortSignal === 'undefined' || typeof AbortSignal.timeout !== 'function' || timeoutMs <= 0) {
    return callerSignal ?? undefined;
  }
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  if (!callerSignal) return timeoutSignal;
  if (typeof AbortSignal.any === 'function') {
    return AbortSignal.any([callerSignal, timeoutSignal]);
  }
  const controller = new AbortController();
  const forward = (src: AbortSignal) => {
    if (!controller.signal.aborted) {
      controller.abort(src.reason);
    }
  };
  if (callerSignal.aborted) {
    forward(callerSignal);
  } else {
    callerSignal.addEventListener('abort', () => forward(callerSignal), { once: true });
    timeoutSignal.addEventListener('abort', () => forward(timeoutSignal), { once: true });
  }
  return controller.signal;
}

export class ApiRequestError extends Error {
  status: number;
  detail: string;
  errorCode?: string;
  hint?: string;
  retryAfterMs?: number;

  constructor(
    status: number,
    detail: string,
    errorCode?: string,
    hint?: string,
    retryAfterMs?: number
  ) {
    super(`API Error [${status}]: ${detail}`);
    this.name = 'ApiRequestError';
    this.status = status;
    this.detail = detail;
    this.errorCode = errorCode;
    this.hint = hint;
    if (typeof retryAfterMs === 'number' && Number.isFinite(retryAfterMs) && retryAfterMs > 0) {
      this.retryAfterMs = retryAfterMs;
    }
  }
}

export function parseRetryAfterMs(raw: string | null | undefined): number | undefined {
  const s = (raw || '').trim();
  if (!s) return undefined;
  const secs = Number(s);
  if (Number.isFinite(secs) && secs > 0) {
    return Math.min(Math.round(secs * 1000), 120_000);
  }
  const dateMs = Date.parse(s);
  if (Number.isFinite(dateMs)) {
    const delta = dateMs - Date.now();
    if (delta > 0) return Math.min(delta, 120_000);
  }
  return undefined;
}

/**
 * The door is not rolled out on this gateway: 405 / 501, or a 404 that is the framework's own "Not Found" for a
 * missing route. A 404 the gateway answers itself (a code, or its own words such as "no such user") is a real
 * answer and is shown, never mistaken for "not rolled out" (spec 2026-12-12 section 4; Rust twin in rooms.rs).
 */
export function isDoorMissing(err: ApiRequestError): boolean {
  if (err.status === 405 || err.status === 501) return true;
  if (err.status !== 404 || err.errorCode) return false;
  const d = (err.detail || '').trim();
  return d === 'Not Found' || d === '404 Not Found' || d === '404' || d === '';
}

/** One bell record as the panel shows it (gateway imperal:notifications list). */
// the bell's record type is the kit's (the bell itself is the kit's NotificationBell)
import type { BellNotification } from '@imperal/ui-kit/shell';
export type { BellNotification };

export function normalizeBellNotification(raw: unknown): BellNotification | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  // the one bell (gateway c98d61a, owner 12-18): {id, kind, title, body, target, chips, status, created_at, seen_at};
  // the old record (message, timestamp, meta) is read too while the gateway still sends its fields
  const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
  const title = str(r.title);
  const body = str(r.body);
  const message = title ? (body && body !== title ? `${title} - ${body}` : title) : str(r.message);
  if (!message) return null;
  const target = r.target && typeof r.target === 'object' ? (r.target as Record<string, unknown>) : {};
  const meta = r.meta && typeof r.meta === 'object' ? (r.meta as Record<string, unknown>) : {};
  if (title) {
    const t: Record<string, unknown> = {};
    if (str(target.app_id)) t.app_id = str(target.app_id);
    if (str(target.url)) t.url = str(target.url);
    if (target.share && typeof target.share === 'object') t.share = target.share;
    if (typeof target.rule_id === 'number') t.rule_id = target.rule_id;
    return {
      // the home feed's card (kit 0.14.0): its kind, title, body, what a tap opens, seen, and its place for paging
      ...(typeof r.seq === 'number' ? { seq: r.seq } : {}),
      ...(str(r.id) || typeof r.id === 'number' ? { id: String(r.id) } : {}),
      ...(str(r.kind) ? { kind: str(r.kind) } : {}),
      title,
      ...(body ? { body } : {}),
      ...(Object.keys(t).length ? { target: t as BellNotification['target'] } : {}),
      seen: r.seen_at != null,
      message,
      timestamp: str(r.created_at) || str(r.timestamp),
      extension_id: str(target.app_id) || str(r.extension_id),
      channel: str(r.kind) || str(r.channel),
      chips: (Array.isArray(r.chips) ? r.chips : Array.isArray(meta.chips) ? meta.chips : [])
        .filter((c): c is Record<string, unknown> => Boolean(c) && typeof c === 'object')
        .filter((c) => typeof c.label === 'string' && c.label)
        .map((c) => ({
          label: String(c.label),
          kind: typeof c.kind === 'string' ? c.kind : '',
          ...(typeof c.value === 'number' ? { value: c.value } : {}),
        })),
      ...(str(r.status) ? { status: str(r.status) } : typeof meta.status === 'string' ? { status: meta.status } : {}),
    };
  }
  const chips = (Array.isArray(meta.chips) ? meta.chips : [])
    .filter((c): c is Record<string, unknown> => Boolean(c) && typeof c === 'object')
    .filter((c) => typeof c.label === 'string' && c.label)
    .map((c) => ({
      label: String(c.label),
      kind: typeof c.kind === 'string' ? c.kind : '',
      ...(typeof c.value === 'number' ? { value: c.value } : {}),
    }));
  return {
    message,
    timestamp: typeof r.timestamp === 'string' ? r.timestamp : '',
    extension_id: typeof r.extension_id === 'string' ? r.extension_id : '',
    channel: typeof r.channel === 'string' ? r.channel : '',
    chips,
    ...(typeof meta.status === 'string' ? { status: meta.status } : {}),
  };
}

/** GET /v1/billing/spend, in the shape the kit's home feed takes (all = null hides "all time"). */
export interface SpendSummary {
  totals: { today: number; yesterday: number; month: number; all: number | null };
  series: Array<{ day: string; credits: number }>;
}

export interface DeviceAuthResponse {
  device_code: string;
  user_code: string;
  verification_uri: string;
  verification_uri_complete?: string;
  expires_in: number;
  interval: number;
  code_verifier?: string;
}

export interface AuthTokenResponse {
  access_token: string;
  refresh_token: string;
  token_type?: string;
  expires_in?: number;
  access_expires_at?: number;
}

export interface LoginApprovalRequiredResponse {
  approval_required: true;
  approval_token: string;
  user_code?: string;
  request_id?: string;
  expires_in: number;
  interval: number;
  active_sessions?: number;
  message?: string;
}

export type LoginPasswordResult = AuthTokenResponse | LoginApprovalRequiredResponse;

export interface LoginApprovalPollResult {
  status: 'pending' | 'approved' | 'denied' | 'expired' | 'error';
  pending: boolean;
  tokens?: AuthTokenResponse;
  error?: string;
}

export function isLoginApprovalRequired(
  res: LoginPasswordResult | null | undefined
): res is LoginApprovalRequiredResponse {
  return Boolean(res && 'approval_required' in res && res.approval_required === true);
}

export interface AuthSessionItem {
  session_id: string;
  device_name?: string;
  surface?: string;
  platform?: string;
  user_agent?: string;
  ip_address?: string;
  created_at?: number | string;
  last_seen_at?: number | string;
  expires_at?: number | string;
  is_current?: boolean;
  scopes?: string[];
}

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

/** Pure-JS FIPS 180-4 SHA-256 fallback when `crypto.subtle` is unavailable in non-secure WebViews
 *  (e.g. `tauri://` on older Intel macOS WKWebView or `http://tauri.localhost` on Windows WebView2). */
export function sha256BytesFallback(input: Uint8Array): Uint8Array {
  const bitLen = input.length * 8;
  const paddedLen = Math.ceil((input.length + 9) / 64) * 64;
  const msg = new Uint8Array(paddedLen);
  msg.set(input);
  msg[input.length] = 0x80;
  const view = new DataView(msg.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);
  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 = ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^ ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^ (w[i - 15] >>> 3);
      const s1 = ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^ ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i += 1) {
      const s1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + s1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const s0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (s0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + t1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  outView.setUint32(0, h0, false);
  outView.setUint32(4, h1, false);
  outView.setUint32(8, h2, false);
  outView.setUint32(12, h3, false);
  outView.setUint32(16, h4, false);
  outView.setUint32(20, h5, false);
  outView.setUint32(24, h6, false);
  outView.setUint32(28, h7, false);
  return out;
}

/** Computes RFC 7636 PKCE S256 code_challenge with automatic pure-JS fallback when WebCrypto is unavailable. */
export async function computePkceChallenge(verifier: string): Promise<string> {
  const data = new TextEncoder().encode(verifier);
  let digestBytes: Uint8Array;
  if (typeof crypto !== 'undefined' && typeof crypto.subtle?.digest === 'function') {
    try {
      digestBytes = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
    } catch {
      digestBytes = sha256BytesFallback(data);
    }
  } else {
    digestBytes = sha256BytesFallback(data);
  }
  return btoa(String.fromCharCode(...digestBytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

/** the person's own name from /v1/auth/me attributes: the first word of full_name, else display_name; '' when neither */
export function greetNameOf(attrs: Record<string, unknown> | undefined): string {
  const full = typeof attrs?.full_name === 'string' ? attrs.full_name.trim() : '';
  if (full) return full.split(/\s+/)[0];
  return typeof attrs?.display_name === 'string' ? attrs.display_name.trim() : '';
}

export type AdminOnlyRouteKey = 'tasks/active' | 'agencies' | 'roles';

/** True only when the loaded user profile explicitly carries `role === 'admin'`. */
export function isAdminUser(user?: { role?: string } | UserAccount | null): boolean {
  const role = (user as { role?: unknown } | null | undefined)?.role;
  return typeof role === 'string' && role.trim().toLowerCase() === 'admin';
}

class ApiClient {
  private baseUrl: string = DEFAULT_GATEWAY_URL;
  private forbiddenAdminRoutes: Set<AdminOnlyRouteKey> = new Set();
  private lastAuthUserId: string | null = null;
  private lastAuthRole: string | null = null;

  /**
   * Clears per-session 403 latches for admin-only endpoints (/v1/tasks/active, /v1/agencies, /v1/roles).
   * Called on logout, auth termination, or account switch so a new admin session can fetch normally.
   * When called with the same userId that `getMe()` just confirmed and no explicit role override,
   * preserves the already-known `lastAuthRole` instead of reopening pre-profile requests.
   */
  resetSessionAccessState(nextUserId: string | null = null, nextRole?: string | null): void {
    const normalizedUid = nextUserId ? nextUserId.trim() || null : null;
    const normalizedRole =
      typeof nextRole === 'string' && nextRole.trim() ? nextRole.trim().toLowerCase() : null;
    if (normalizedUid === null || normalizedUid !== this.lastAuthUserId) {
      this.forbiddenAdminRoutes.clear();
      this.lastAuthUserId = normalizedUid;
      this.lastAuthRole = normalizedRole;
      setChatPinsOwner(normalizedUid);
      if (normalizedUid === null) {
        setChatPinsCloudWriter(null);
      }
      return;
    }
    if (normalizedRole !== null) {
      this.lastAuthRole = normalizedRole;
    }
  }

  isAdminRouteLatched(route: AdminOnlyRouteKey): boolean {
    return this.forbiddenAdminRoutes.has(route);
  }

  latchAdminRouteForbidden(route: AdminOnlyRouteKey): void {
    this.forbiddenAdminRoutes.add(route);
  }

  /**
   * Returns false once /v1/auth/me has confirmed the current user is not an admin.
   * Before /v1/auth/me completes (`lastAuthRole === null`), callers must still gate on `isAdminUser(user)`.
   */
  canCallAdminRoutes(): boolean {
    return this.lastAuthRole === null || this.lastAuthRole === 'admin';
  }

  setBaseUrl(url: string) {
    const trimmed = url.trim().replace(/\/+$/, '');
    if (!trimmed) return;
    if (!isValidGatewayUrl(trimmed)) {
      throw new Error('Gateway URL must use HTTPS (or HTTP only for localhost)');
    }
    this.baseUrl = trimmed;
  }

  getBaseUrl(): string {
    return this.baseUrl;
  }

  private async request<T = unknown>(
    path: string,
    options: RequestInit & { silent?: boolean } = {}
  ): Promise<T> {
    const { silent = false, ...fetchOptions } = options;
    const endLoading = silent ? () => {} : beginGlobalLoading();
    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        ...((fetchOptions.headers as Record<string, string>) || {}),
      };

      const url = `${this.baseUrl}${path.startsWith('/') ? path : `/${path}`}`;
      const response = await gatewayFetch(url, {
        ...fetchOptions,
        headers,
        signal: composeTimeoutSignal(fetchOptions.signal, DEFAULT_HTTP_TIMEOUT_MS),
      });

      if (!response.ok) {
        let errDetail = `${response.status} ${response.statusText}`;
        let errorCode: string | undefined;
        let hint: string | undefined;
        try {
          const body = await response.json();
          const rawDetail = body?.detail;
          if (rawDetail && typeof rawDetail === 'object') {
            errDetail = String(rawDetail.message || rawDetail.error || errDetail);
            if (typeof rawDetail.error_code === 'string') errorCode = rawDetail.error_code;
            else if (typeof rawDetail.code === 'string') errorCode = rawDetail.code;
            else if (typeof rawDetail.error === 'string') errorCode = rawDetail.error;
            if (typeof rawDetail.hint === 'string') hint = rawDetail.hint;
          } else {
            errDetail = String(rawDetail || body?.message || body?.error || errDetail);
            if (typeof body?.error_code === 'string') errorCode = body.error_code;
            if (typeof body?.hint === 'string') hint = body.hint;
          }
        } catch {
          // fallback to status text
        }
        const retryAfterMs = parseRetryAfterMs(response.headers?.get?.('retry-after'));
        throw new ApiRequestError(response.status, errDetail, errorCode, hint, retryAfterMs);
      }

      return response.json() as Promise<T>;
    } finally {
      endLoading();
    }
  }

  // PKCE S256 helper for CLI Device Flow
  private async generatePkce(): Promise<{ verifier: string; challenge: string }> {
    const array = new Uint8Array(32);
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      crypto.getRandomValues(array);
    } else {
      for (let i = 0; i < array.length; i += 1) {
        array[i] = Math.floor(Math.random() * 256);
      }
    }
    const verifier = Array.from(array, (b) => ('0' + b.toString(16)).slice(-2)).join('');
    const challenge = await computePkceChallenge(verifier);
    return { verifier, challenge };
  }

  async loginWithPassword(email: string, password: string): Promise<LoginPasswordResult> {
    // 2026-12-12: the app names itself (kind, OS, computer, version), as in pairing by code, so the gateway mints a
    // desktop / ios token that stays out of the money gate and lists the sign-in in the Security Center.
    const client = await pairingClientInfo();
    const data = await this.request<Record<string, unknown>>('/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password, ...client }),
    });
    const isApproval =
      data?.approval_required === true ||
      String(data?.status || '').toLowerCase() === 'approval_required';
    if (isApproval && typeof data?.approval_token === 'string' && data.approval_token.trim()) {
      return {
        approval_required: true,
        approval_token: data.approval_token.trim(),
        user_code: typeof data.user_code === 'string' && data.user_code.trim() ? data.user_code.trim() : undefined,
        request_id: typeof data.request_id === 'string' && data.request_id.trim() ? data.request_id.trim() : undefined,
        expires_in: typeof data.expires_in === 'number' && data.expires_in > 0 ? data.expires_in : 300,
        interval: typeof data.interval === 'number' && data.interval >= 2 ? data.interval : 3,
        active_sessions: typeof data.active_sessions === 'number' ? data.active_sessions : undefined,
        message: typeof data.message === 'string' && data.message.trim() ? data.message.trim() : undefined,
      };
    }
    return data as unknown as AuthTokenResponse;
  }

  // Alias for compatibility
  async loginPassword(email: string, password: string): Promise<LoginPasswordResult> {
    return this.loginWithPassword(email, password);
  }

  /** Polls Zero-Trust 1A+2A login approval (`POST /v1/auth/login/poll`). */
  async pollLoginApproval(approvalToken: string): Promise<LoginApprovalPollResult> {
    const cleanToken = approvalToken.trim();
    if (!cleanToken) {
      return { status: 'error', pending: false, error: 'Missing approval_token' };
    }
    const url = `${this.baseUrl}/v1/auth/login/poll`;
    const response = await gatewayFetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      signal: composeTimeoutSignal(undefined, DEFAULT_HTTP_TIMEOUT_MS),
      body: JSON.stringify({ approval_token: cleanToken }),
    });

    if (response.status === 403) {
      return { status: 'denied', pending: false, error: 'access_denied' };
    }
    if (response.status === 404 || response.status === 410) {
      return { status: 'expired', pending: false, error: 'expired_token' };
    }

    const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (response.ok) {
      const accessToken =
        (typeof data.access_token === 'string' && data.access_token.trim()) ||
        (typeof data.token === 'string' && data.token.trim()) ||
        '';
      if (accessToken) {
        return {
          status: 'approved',
          pending: false,
          tokens: {
            ...(data as unknown as AuthTokenResponse),
            access_token: accessToken,
            refresh_token: typeof data.refresh_token === 'string' ? data.refresh_token : '',
          },
        };
      }
      const st = String(data.status || 'pending').toLowerCase();
      if (st === 'denied' || st === 'access_denied') {
        return { status: 'denied', pending: false, error: 'access_denied' };
      }
      if (st === 'expired' || st === 'expired_token') {
        return { status: 'expired', pending: false, error: 'expired_token' };
      }
      return { status: 'pending', pending: true };
    }

    const detailObj = data.detail && typeof data.detail === 'object' ? (data.detail as Record<string, unknown>) : null;
    const errCode = String(
      data.error ||
        detailObj?.error ||
        detailObj?.error_code ||
        detailObj?.code ||
        (typeof data.detail === 'string' ? data.detail : '') ||
        ''
    ).trim();
    if (errCode === 'authorization_pending' || errCode === 'slow_down') {
      return { status: 'pending', pending: true, error: errCode };
    }
    if (errCode === 'access_denied' || errCode === 'denied') {
      return { status: 'denied', pending: false, error: 'access_denied' };
    }
    if (errCode === 'expired_token' || errCode === 'expired') {
      return { status: 'expired', pending: false, error: 'expired_token' };
    }
    return { status: 'error', pending: false, error: errCode || `HTTP ${response.status}` };
  }

  /**
   * Sends a Zero-Trust email recovery verification code for a pending login approval
   * (`POST /v1/auth/login/recovery/send`).
   */
  async sendLoginRecoveryCode(
    approvalToken: string,
    deviceId?: string | null
  ): Promise<{
    ok: boolean;
    status: number;
    email_masked?: string;
    expires_in?: number;
    cooldown?: number;
    retry_after?: number;
    attempts_remaining?: number;
    message?: string;
    code?: string;
  }> {
    const cleanToken = approvalToken.trim();
    if (!cleanToken) {
      return { ok: false, status: 400, code: 'invalid_token', message: 'Missing approval_token' };
    }
    const body: Record<string, unknown> = { approval_token: cleanToken };
    const cleanDevice = typeof deviceId === 'string' ? deviceId.trim().slice(0, 128) : '';
    if (cleanDevice) body.device_id = cleanDevice;

    const response = await gatewayFetch(`${this.baseUrl}/v1/auth/login/recovery/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body),
      signal: composeTimeoutSignal(undefined, DEFAULT_HTTP_TIMEOUT_MS),
    });
    const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    const detail = data.detail && typeof data.detail === 'object' ? (data.detail as Record<string, unknown>) : null;
    if (response.ok) {
      return {
        ok: true,
        status: response.status,
        email_masked: typeof data.email_masked === 'string' ? data.email_masked : undefined,
        expires_in: typeof data.expires_in === 'number' ? data.expires_in : undefined,
        cooldown: typeof data.cooldown === 'number' ? data.cooldown : undefined,
        attempts_remaining: typeof data.attempts_remaining === 'number' ? data.attempts_remaining : undefined,
        message: typeof data.message === 'string' ? data.message : undefined,
      };
    }
    return {
      ok: false,
      status: response.status,
      code: String(data.code || detail?.code || data.error || detail?.error || `http_${response.status}`),
      retry_after:
        typeof data.retry_after === 'number'
          ? data.retry_after
          : typeof detail?.retry_after === 'number'
            ? detail.retry_after
            : undefined,
      message:
        typeof data.message === 'string'
          ? data.message
          : typeof detail?.message === 'string'
            ? detail.message
            : typeof data.detail === 'string'
              ? data.detail
              : undefined,
    };
  }

  /**
   * Verifies a Zero-Trust email recovery code and issues tokens (`POST /v1/auth/login/recovery/verify`).
   */
  async verifyLoginRecoveryCode(
    approvalToken: string,
    code: string,
    opts?: { deviceId?: string | null; revokeIntegrations?: boolean }
  ): Promise<{
    ok: boolean;
    status: number;
    tokens?: AuthTokenResponse;
    recovered?: boolean;
    sessions_revoked?: number;
    attempts_remaining?: number;
    code?: string;
    message?: string;
  }> {
    const cleanToken = approvalToken.trim();
    const cleanCode = code.trim();
    if (!cleanToken) {
      return { ok: false, status: 400, code: 'invalid_token', message: 'Missing approval_token' };
    }
    if (!cleanCode) {
      return { ok: false, status: 400, code: 'invalid_code', message: 'Missing recovery code' };
    }
    const body: Record<string, unknown> = {
      approval_token: cleanToken,
      code: cleanCode,
      revoke_integrations: Boolean(opts?.revokeIntegrations ?? false),
    };
    const cleanDevice = typeof opts?.deviceId === 'string' ? opts.deviceId.trim().slice(0, 128) : '';
    if (cleanDevice) body.device_id = cleanDevice;

    const response = await gatewayFetch(`${this.baseUrl}/v1/auth/login/recovery/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body),
      signal: composeTimeoutSignal(undefined, DEFAULT_HTTP_TIMEOUT_MS),
    });
    const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    const detail = data.detail && typeof data.detail === 'object' ? (data.detail as Record<string, unknown>) : null;
    if (response.ok) {
      const accessToken =
        (typeof data.access_token === 'string' && data.access_token.trim()) ||
        (typeof data.token === 'string' && data.token.trim()) ||
        '';
      return {
        ok: Boolean(accessToken),
        status: response.status,
        tokens: accessToken
          ? {
              ...(data as unknown as AuthTokenResponse),
              access_token: accessToken,
              refresh_token: typeof data.refresh_token === 'string' ? data.refresh_token : '',
            }
          : undefined,
        recovered: data.recovered === true,
        sessions_revoked: typeof data.sessions_revoked === 'number' ? data.sessions_revoked : undefined,
      };
    }
    return {
      ok: false,
      status: response.status,
      code: String(data.code || detail?.code || data.error || detail?.error || `http_${response.status}`),
      attempts_remaining:
        typeof data.attempts_remaining === 'number'
          ? data.attempts_remaining
          : typeof detail?.attempts_remaining === 'number'
            ? detail.attempts_remaining
            : undefined,
      message:
        typeof data.message === 'string'
          ? data.message
          : typeof detail?.message === 'string'
            ? detail.message
            : typeof data.detail === 'string'
              ? data.detail
              : undefined,
    };
  }

  async startDeviceFlow(account?: string): Promise<DeviceAuthResponse> {
    const { verifier, challenge } = await this.generatePkce();
    // device pairing step 1: the app says what it is, so its session reads "Webbee Desktop" (not "Terminal")
    const client = await pairingClientInfo();
    // the account it is for, when the person typed it: their signed-in devices show the request at once (gateway
    // contract v1.1; the answer is the same whatever it names)
    const named = (account || '').trim().slice(0, 254);
    const res = await this.request<DeviceAuthResponse>('/v1/auth/cli/device/authorize', {
      method: 'POST',
      body: JSON.stringify({
        code_challenge: challenge,
        code_challenge_method: 'S256',
        ...client,
        ...(named ? { account: named } : {}),
      }),
    });
    res.code_verifier = verifier;
    return res;
  }

  async pollDeviceToken(deviceCode: string, codeVerifier: string): Promise<{ pending: boolean; tokens?: AuthTokenResponse; error?: string }> {
    const url = `${this.baseUrl}/v1/auth/cli/device/token`;
    const response = await gatewayFetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        device_code: deviceCode,
        code_verifier: codeVerifier,
      }),
      signal: composeTimeoutSignal(undefined, DEFAULT_HTTP_TIMEOUT_MS),
    });

    const data = await response.json().catch(() => ({}));
    const errCode = data.error || data.detail;

    if (errCode === 'authorization_pending' || errCode === 'slow_down') {
      return { pending: true, error: errCode };
    }

    if (response.ok && data.access_token) {
      return { pending: false, tokens: data as AuthTokenResponse };
    }

    if (errCode) {
      return { pending: false, error: errCode };
    }

    return { pending: false, error: `HTTP ${response.status}` };
  }

  /**
   * The person's bell, the same list the panel shows (gateway /v1/me/notifications, records of the last 24 h,
   * newest first) and how many are unseen. `available: false` while the door is not rolled out on this gateway.
   */
  async listMyNotifications(
    limit = 30,
    options?: { before?: number }
  ): Promise<{ available: boolean; items: BellNotification[]; unseen: number }> {
    try {
      const before = typeof options?.before === 'number' ? `&before=${options.before}` : '';
      const body = await this.request<{ items?: unknown[]; unseen?: number }>(
        `/v1/me/notifications?limit=${Math.max(1, Math.min(limit, 200))}${before}`,
        { silent: true }
      );
      const items = (Array.isArray(body?.items) ? body.items : [])
        .map(normalizeBellNotification)
        .filter((n): n is BellNotification => n !== null);
      return { available: true, items, unseen: Math.max(0, Number(body?.unseen) || 0) };
    } catch (err) {
      if (err instanceof ApiRequestError && isDoorMissing(err)) return { available: false, items: [], unseen: 0 };
      throw err;
    }
  }

  /** Marks the bell seen (all or specific notification ids) via canonical POST /v1/me/notifications/seen -> { ok, unseen }. */
  async markMyNotificationsSeen(ids?: string[]): Promise<{ ok: boolean; unseen?: number }> {
    const cleanIds = Array.isArray(ids)
      ? ids.map((id) => (typeof id === 'string' ? id.trim() : '')).filter(Boolean)
      : [];
    try {
      const body = await this.request<{ ok?: boolean; unseen?: number }>('/v1/me/notifications/seen', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(cleanIds.length > 0 ? { ids: cleanIds } : {}),
        silent: true,
      });
      return {
        ok: body?.ok !== false,
        unseen:
          typeof body?.unseen === 'number' && Number.isFinite(body.unseen)
            ? Math.max(0, body.unseen)
            : undefined,
      };
    } catch (err) {
      if (err instanceof ApiRequestError && isDoorMissing(err)) return { ok: false };
      throw err;
    }
  }

  /** The gateway request with this client's sign-in, for feature modules that keep their own doors in their own
   * file (e.g. lib/projectSources.ts) instead of growing this class. */
  async gateway<T = unknown>(path: string, options: RequestInit & { silent?: boolean } = {}): Promise<T> {
    return this.request<T>(path, options);
  }

  /** the account's own attributes (the gateway's self door, the same keys the Panel writes): e.g. the rail's pins,
   * {pinned_apps: "a,b,c"} and cloud chat pins ({webbee_chat_pins_v1, webbee_chat_pin_excerpts_v1}); merged on the server,
   * the next /v1/auth/me returns them */
  async updateMyAttributes(patch: {
    pinned_apps?: string;
    webbee_chat_pins_v1?: string;
    webbee_chat_pin_excerpts_v1?: string;
  }): Promise<unknown> {
    return this.request('/v1/me/attributes', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
  }

  async getMe(opts?: { silent?: boolean }): Promise<
    UserAccount & {
      role?: string;
      is_protected_owner?: boolean;
      can_self_delete?: boolean;
    }
  > {
    const me = await this.request<{
      id?: string;
      user_id?: string;
      imperal_id?: string;
      email: string;
      nickname?: string;
      role?: string;
      roles?: string[];
      is_admin?: boolean;
      is_protected_owner?: boolean;
      can_self_delete?: boolean;
      plan?: string;
      plan_status?: string;
      plan_renews?: string;
      dev_tier?: string;
      member_since?: string;
      attributes?: Record<string, unknown>;
    }>('/v1/auth/me', { silent: opts?.silent });

    const uid = me.user_id || me.imperal_id || me.id || '';
    const normalizedRole =
      typeof me.role === 'string' && me.role.trim()
        ? me.role.trim().toLowerCase()
        : Array.isArray(me.roles) &&
            me.roles.some((r) => typeof r === 'string' && r.trim().toLowerCase() === 'admin')
          ? 'admin'
          : me.is_admin === true
            ? 'admin'
            : undefined;

    if (uid && uid !== this.lastAuthUserId) {
      this.resetSessionAccessState(uid);
    }
    this.lastAuthRole = normalizedRole ?? 'user';
    if (uid) {
      setChatPinsOwner(uid);
      setChatPinsCloudWriter(async (patch) => {
        await this.updateMyAttributes(patch);
      });
      hydrateChatPinsFromCloudAttributes(me.attributes);
    }

    return {
      signed_in: true,
      user_id: uid,
      imperal_id: me.imperal_id || uid,
      id: uid,
      email: me.email || '',
      nickname: me.nickname || me.email?.split('@')[0] || 'User',
      ...(normalizedRole ? { role: normalizedRole } : {}),
      ...(typeof me.is_protected_owner === 'boolean'
        ? { is_protected_owner: me.is_protected_owner }
        : {}),
      ...(typeof me.can_self_delete === 'boolean'
        ? { can_self_delete: me.can_self_delete }
        : {}),
      plan: me.plan || 'free',
      plan_status: me.plan_status || 'active',
      plan_renews: me.plan_renews,
      dev_tier: me.dev_tier || 'standard',
      member_since: me.member_since,
      // the rail's pins, the account attribute the Panel reads too (lib/pinnedApps)
      pinned_apps: parsePinned(me.attributes?.pinned_apps),
      // the gateway keeps the signup's full_name and display_name in attributes (gateway session 12-16)
      greet_name: greetNameOf(me.attributes),
    };
  }

  async getWallet(opts?: { silent?: boolean }): Promise<{ balance: number; plan: string; status: string; cap: number; included_tokens: number; balance_tokens?: number }> {
    const res = await this.request<Record<string, unknown>>('/v1/billing/wallet', {
      silent: opts?.silent,
    });
    const balance = typeof res.balance === 'number' ? res.balance : (typeof res.balance_tokens === 'number' ? res.balance_tokens : 0);
    return {
      balance,
      plan: (res.plan as string) || 'developer',
      status: (res.status as string) || 'active',
      cap: (res.cap as number) || 1000000,
      included_tokens: (res.included_tokens as number) || 500000,
      balance_tokens: balance,
    };
  }

  /** What the person spent (gateway 4c78c4d, owner 12-18): the home feed's numbers and 30-day chart. Days are the
   * person's own; `all` counts from the move of money into the database. */
  async getSpend(opts?: { from?: string; to?: string; silent?: boolean }): Promise<SpendSummary> {
    const q = new URLSearchParams({ bucket: 'day' });
    if (opts?.from) q.set('from', opts.from);
    if (opts?.to) q.set('to', opts.to);
    const res = await this.request<Record<string, unknown>>(`/v1/billing/spend?${q.toString()}`, { silent: opts?.silent });
    const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
    const t = (res.totals as Record<string, unknown> | undefined) ?? {};
    const series = Array.isArray(res.series)
      ? (res.series as Array<Record<string, unknown>>)
          .filter((r) => typeof r.day === 'string')
          .map((r) => ({ day: r.day as string, credits: num(r.credits) }))
      : [];
    return {
      totals: { today: num(t.today), yesterday: num(t.yesterday), month: num(t.month), all: typeof t.all === 'number' ? t.all : null },
      series,
    };
  }

  async getBillingPaymentProviders(): Promise<{
    default_provider: string;
    providers: Array<{
      id: string;
      display_name: string;
      kind: string;
      flow: string;
      enabled: boolean;
      configured: boolean;
      capabilities: Record<string, boolean>;
    }>;
  }> {
    return this.request('/v1/billing/payment-providers', { silent: true });
  }

  async createBillingTopUp(params: {
    tokens: number;
    price_cents: number;
    provider?: string;
    save_payment_method?: boolean;
    off_session?: boolean;
    purchase_key?: string;
  }): Promise<{
    provider?: string;
    flow?: string;
    succeeded?: boolean;
    checkout_url?: string;
    url?: string;
    client_secret?: string;
    payment_intent_id?: string;
    status?: string;
    message?: string;
  }> {
    const payload: Record<string, unknown> = {
      tokens: params.tokens,
      price_cents: params.price_cents,
      save_payment_method: params.save_payment_method !== false,
      off_session: Boolean(params.off_session),
    };
    if (params.provider && params.provider.trim()) {
      payload.provider = params.provider.trim().toLowerCase();
    }
    if (params.purchase_key && params.purchase_key.trim()) {
      payload.purchase_key = params.purchase_key.trim();
    }
    return this.request('/v1/billing/topup', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async createBillingCheckoutSession(
    plan: string,
    period: string = 'monthly',
    opts?: { provider?: string; purchaseKey?: string }
  ): Promise<{
    provider?: string;
    flow?: string;
    succeeded?: boolean;
    checkout_url?: string;
    url?: string;
    client_secret?: string;
    payment_intent_id?: string;
    session_id?: string;
    message?: string;
  }> {
    const payload: Record<string, unknown> = {
      plan: plan.trim().toLowerCase(),
      period: period.trim().toLowerCase() || 'monthly',
    };
    if (opts?.provider && opts.provider.trim()) {
      payload.provider = opts.provider.trim().toLowerCase();
    }
    if (opts?.purchaseKey && opts.purchaseKey.trim()) {
      payload.purchase_key = opts.purchaseKey.trim();
    }
    try {
      return await this.request('/v1/billing/checkout', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
    } catch (err) {
      if (err instanceof ApiRequestError && (err.status === 404 || err.status === 405)) {
        return await this.request('/v1/billing/subscribe', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
      }
      throw err;
    }
  }

  async getActiveSessions(opts?: { silent?: boolean }): Promise<Array<{ id: string; slot_id: string; repo_key: string; title: string; kind?: string; status?: 'active' | 'idle' | 'stopped' | 'running' | 'completed' | 'paused'; started?: string; terminal_online?: boolean }>> {
    const raw = await this.request<unknown>('/v1/agent/sessions/active', {
      silent: opts?.silent,
    });
    const items: Array<Record<string, unknown>> = Array.isArray(raw)
      ? (raw as Array<Record<string, unknown>>)
      : raw && typeof raw === 'object' && Array.isArray((raw as { sessions?: unknown }).sessions)
        ? ((raw as { sessions: Array<Record<string, unknown>> }).sessions)
        : [];
    const allowedStatuses = new Set(['active', 'idle', 'stopped', 'running', 'completed', 'paused']);
    return items
      .map((item) => {
        const id = String(item.session_id ?? item.id ?? '').trim();
        if (!id) return null;
        const slotId = String(item.slot ?? item.slot_id ?? '').trim();
        const kind = typeof item.kind === 'string' ? item.kind : undefined;
        const repoKey = String(item.repo_key ?? item.workspace ?? item.project ?? kind ?? '').trim();
        const rawTitle = String(item.title ?? item.name ?? '').trim();
        const title = rawTitle || (slotId ? `${kind || 'session'} · ${slotId}` : id);
        const rawStatus = typeof item.status === 'string' ? item.status.toLowerCase() : undefined;
        const status =
          rawStatus && allowedStatuses.has(rawStatus)
            ? (rawStatus as 'active' | 'idle' | 'stopped' | 'running' | 'completed' | 'paused')
            : undefined;
        return {
          id,
          slot_id: slotId,
          repo_key: repoKey,
          title,
          kind,
          status,
          started: typeof item.started === 'string' ? item.started : undefined,
          terminal_online: typeof item.terminal_online === 'boolean' ? item.terminal_online : undefined,
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);
  }

  async createConversation(
    title: string,
    _roomId?: string,
    projectId?: string | null
  ): Promise<Record<string, unknown>> {
    const cleanPid = typeof projectId === 'string' && projectId.trim() ? projectId.trim() : null;
    const body: Record<string, unknown> = { title, primary_surface: getClientSurface() };
    if (cleanPid) {
      body.project_id = cleanPid;
    }
    return this.request('/v1/conversations', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  async sendChatMessage(params: {
    text: string;
    conversation_id?: string;
    owner_id?: string;
    ext_id?: string;
    client_msg_id?: string;
    attachments?: unknown[];
    voice_mode?: 'off' | 'live';
  }): Promise<{
    ok: boolean;
    conversation_id?: string;
    message_id?: string;
    user_message_id?: string;
    assistant_message_id?: string;
    client_msg_id?: string | null;
    user_seq?: number | null;
    assistant_seq?: number | null;
    workflow_id?: string;
    surface?: string;
    owner_id?: string | null;
    acting_as?: string | null;
    ts?: unknown;
  }> {
    const cleanText = String(params.text ?? '').trim();
    if (!cleanText) {
      throw new Error('Message text must not be empty');
    }
    const surface = getClientSurface();
    const body: Record<string, unknown> = {
      text: cleanText,
      surface,
    };
    const cid = typeof params.conversation_id === 'string' ? params.conversation_id.trim() : '';
    if (cid && /^[A-Za-z0-9_-]{1,128}$/.test(cid)) {
      body.conversation_id = cid;
    }
    const cmid = typeof params.client_msg_id === 'string' ? params.client_msg_id.trim() : '';
    if (cmid && /^[A-Za-z0-9_.:-]{1,128}$/.test(cmid)) {
      body.client_msg_id = cmid;
    }
    const oid = typeof params.owner_id === 'string' ? params.owner_id.trim() : '';
    const hasOwner = Boolean(oid && /^[A-Za-z0-9_-]{1,128}$/.test(oid));
    if (hasOwner) {
      body.owner_id = oid;
    }
    if (!hasOwner) {
      const eid = typeof params.ext_id === 'string' ? params.ext_id.trim() : '';
      if (eid && /^[A-Za-z0-9_.-]{1,128}$/.test(eid)) {
        body.ext_id = eid;
      }
      if (Array.isArray(params.attachments) && params.attachments.length > 0) {
        const validAtt = params.attachments
          .filter((a): a is Record<string, unknown> => Boolean(a && typeof a === 'object'))
          .slice(0, 20);
        if (validAtt.length > 0) {
          body.attachments = validAtt;
        }
      }
    }
    if (params.voice_mode === 'live' || params.voice_mode === 'off') {
      body.voice_mode = params.voice_mode;
    }

    try {
      return await this.request('/v1/chat/send', {
        method: 'POST',
        body: JSON.stringify(body),
      });
    } catch (err) {
      if (
        surface === 'ios' &&
        err instanceof ApiRequestError &&
        err.status === 400 &&
        /surface/i.test(err.detail || err.message)
      ) {
        return this.request('/v1/chat/send', {
          method: 'POST',
          body: JSON.stringify({ ...body, surface: 'ios-phone' }),
        });
      }
      throw err;
    }
  }

  async pollChatTurnLive(
    assistantMessageId: string,
    after: string = '0-0'
  ): Promise<{
    assistant_message_id?: string;
    phase?: string;
    delta?: string;
    text?: string;
    done?: boolean;
    error?: string | null;
    cursor?: string;
  }> {
    const afterPattern = /^[0-9]{1,20}-[0-9]{1,10}$/;
    const cursor = after && afterPattern.test(after.trim()) ? after.trim() : '0-0';
    return this.request(
      `/v1/chat/turn/${encodeURIComponent(assistantMessageId)}/live?after=${encodeURIComponent(cursor)}`
    );
  }

  async stopChatTurn(params?: {
    assistant_message_id?: string;
    workflow_id?: string;
    conversation_id?: string;
  }): Promise<Record<string, unknown>> {
    return this.request('/v1/chat/stop', {
      method: 'POST',
      body: JSON.stringify(params || {}),
    });
  }

  async getChatMessages(limit: number = 50): Promise<Record<string, unknown>> {
    return this.request(`/v1/chat/messages?limit=${encodeURIComponent(String(limit))}`);
  }

    /**
   * Incremental catch-up / history read for a specific conversation:
   * `GET /v1/conversations/{conversation_id}/messages?limit=...&after_seq=...&before_seq=...&owner_id=...`
   * Falls back to `GET /v1/agent/sessions/{session_id}/thread` on 404 for marathon-/coding-/mcp- agent sessions.
   */
  async getAgentSessionThread(
    sessionId: string,
    opts?: {
      after_seq?: number;
      owner_id?: string | null;
      silent?: boolean;
    }
  ): Promise<{
    messages: Array<Record<string, unknown>>;
    working_model?: string;
    last_seq?: number;
    folded_seq?: number;
    owner_id?: string;
    usage?: Record<string, unknown> | null;
  }> {
    const sid = sessionId.trim();
    if (!sid || !/^[A-Za-z0-9_-]{1,128}$/.test(sid)) {
      throw new Error('Invalid session_id');
    }
    const params = new URLSearchParams();
    if (typeof opts?.after_seq === 'number' && opts.after_seq > 0) {
      params.set('after_seq', String(Math.floor(opts.after_seq)));
    }
    const oid = typeof opts?.owner_id === 'string' ? opts.owner_id.trim() : '';
    if (oid && /^[A-Za-z0-9_-]{1,128}$/.test(oid)) {
      params.set('owner_id', oid);
    }
    const qs = params.toString();
    const basePath = `/v1/agent/sessions/${encodeURIComponent(sid)}/thread`;
    const raw = await this.request<Record<string, unknown>>(
      qs ? `${basePath}?${qs}` : basePath,
      { silent: opts?.silent }
    );
    const workingModel =
      typeof raw?.working_model === 'string' && raw.working_model.trim()
        ? raw.working_model.trim()
        : undefined;
    const usage =
      raw?.usage && typeof raw.usage === 'object'
        ? (raw.usage as Record<string, unknown>)
        : null;
    const rawMessages = Array.isArray(raw?.messages) ? raw.messages : [];
    const messages = rawMessages
      .filter((m): m is Record<string, unknown> => Boolean(m && typeof m === 'object'))
      .map((m, idx) => {
        const seq = typeof m.seq === 'number' ? m.seq : undefined;
        const id =
          typeof m.id === 'string' && m.id.trim()
            ? m.id
            : seq !== undefined
              ? `${sid}_seq_${seq}`
              : `${sid}_msg_${idx}`;
        const existingMeta =
          m.metadata && typeof m.metadata === 'object'
            ? { ...(m.metadata as Record<string, unknown>) }
            : {};
        if (typeof m.kind === 'string' && m.kind.trim() && !existingMeta.kind) {
          existingMeta.kind = m.kind;
        }
        if (typeof m.actor_id === 'string' && m.actor_id.trim() && !existingMeta.actor_id) {
          existingMeta.actor_id = m.actor_id;
        }
        if (usage && !existingMeta.session_usage) {
          existingMeta.session_usage = usage;
        }
        return {
          ...m,
          id,
          role: typeof m.role === 'string' && m.role.trim() ? m.role : 'assistant',
          content: typeof m.content === 'string' ? m.content : String(m.text ?? ''),
          ...(workingModel && !m.model ? { model: workingModel } : {}),
          ...(Object.keys(existingMeta).length > 0 ? { metadata: existingMeta } : {}),
        };
      });
    return {
      messages,
      working_model: workingModel,
      last_seq: typeof raw?.last_seq === 'number' ? raw.last_seq : undefined,
      folded_seq: typeof raw?.folded_seq === 'number' ? raw.folded_seq : undefined,
      owner_id: typeof raw?.owner_id === 'string' ? raw.owner_id : undefined,
      usage,
    };
  }

  async getConversationMessagesPage(
    conversationId: string,
    opts?: {
      limit?: number;
      after_seq?: number;
      before_seq?: number;
      owner_id?: string | null;
      silent?: boolean;
    }
  ): Promise<{
    messages: Array<Record<string, unknown>>;
    has_more: boolean;
    next_before_seq: number | null;
    last_seq: number | null;
  }> {
    const cid = conversationId.trim();
    if (!cid || !/^[A-Za-z0-9_-]{1,128}$/.test(cid)) {
      throw new Error('Invalid conversation_id');
    }
    const params = new URLSearchParams();
    const limit = Math.max(1, Math.min(500, Math.floor(opts?.limit ?? 200)));
    params.set('limit', String(limit));
    if (typeof opts?.after_seq === 'number' && opts.after_seq > 0) {
      params.set('after_seq', String(Math.floor(opts.after_seq)));
    }
    if (typeof opts?.before_seq === 'number' && opts.before_seq > 0) {
      params.set('before_seq', String(Math.floor(opts.before_seq)));
    }
    const oid = typeof opts?.owner_id === 'string' ? opts.owner_id.trim() : '';
    if (oid && /^[A-Za-z0-9_-]{1,128}$/.test(oid)) {
      params.set('owner_id', oid);
    }
    let raw: unknown;
    try {
      raw = await this.request<unknown>(
        `/v1/conversations/${encodeURIComponent(cid)}/messages?${params.toString()}`,
        { silent: opts?.silent }
      );
    } catch (err) {
      if (
        err instanceof ApiRequestError &&
        err.status === 404 &&
        /^(marathon|coding|mcp)-/i.test(cid)
      ) {
        const thread = await this.getAgentSessionThread(cid, {
          after_seq: opts?.after_seq,
          owner_id: opts?.owner_id,
          silent: opts?.silent,
        });
        return {
          messages: thread.messages,
          has_more: false,
          next_before_seq: null,
          last_seq: typeof thread.last_seq === 'number' ? thread.last_seq : null,
        };
      }
      throw err;
    }
    if (Array.isArray(raw)) {
      return {
        messages: raw as Array<Record<string, unknown>>,
        has_more: false,
        next_before_seq: null,
        last_seq: null,
      };
    }
    if (raw && typeof raw === 'object') {
      const obj = raw as Record<string, unknown>;
      const list = obj.messages ?? obj.items ?? obj.data;
      const topUsage =
        (obj.session_usage && typeof obj.session_usage === 'object'
          ? (obj.session_usage as Record<string, unknown>)
          : obj.usage && typeof obj.usage === 'object'
            ? (obj.usage as Record<string, unknown>)
            : null);
      const messages = Array.isArray(list)
        ? !topUsage
          ? (list as Array<Record<string, unknown>>)
          : (list as Array<Record<string, unknown>>).map((m) => {
              if (!m || typeof m !== 'object') return m;
              const existingMeta =
                m.metadata && typeof m.metadata === 'object'
                  ? { ...(m.metadata as Record<string, unknown>) }
                  : {};
              if (!existingMeta.session_usage) {
                existingMeta.session_usage = topUsage;
              }
              return { ...m, metadata: existingMeta };
            })
        : [];
      if (Array.isArray(obj.pins)) {
        mergeServerConversationPins(cid, obj.pins as ServerConversationPin[]);
      }
      return {
        messages,
        has_more: Boolean(obj.has_more),
        next_before_seq: typeof obj.next_before_seq === 'number' ? obj.next_before_seq : null,
        last_seq: typeof obj.last_seq === 'number' ? obj.last_seq : null,
      };
    }
    return { messages: [], has_more: false, next_before_seq: null, last_seq: null };
  }

  async getConversationMessages(
    conversationId: string,
    opts?: {
      limit?: number;
      after_seq?: number;
      before_seq?: number;
      owner_id?: string | null;
      silent?: boolean;
    }
  ): Promise<Array<Record<string, unknown>>> {
    const page = await this.getConversationMessagesPage(conversationId, opts);
    return page.messages;
  }

  async streamChatTurn(
    assistantMessageId: string,
    options: {
      after?: string;
      signal?: AbortSignal;
      onEvent?: (evt: { id: string; event: string; data: Record<string, unknown> }) => void;
      onError?: (err: Error) => void;
      onDone?: () => void;
    } = {}
  ): Promise<{ lastId: string; closedByEof: boolean; events: string[] }> {
    const { signal, onEvent, onError, onDone } = options;
    const afterPattern = /^[0-9]{1,20}-[0-9]{1,10}$/;
    let after = options.after && afterPattern.test(options.after) ? options.after : '0-0';
    const seenEvents: string[] = [];
    let reopened = 0;
    let closedByEof = false;
    let sawDone = false;

    if (isTauriEnvironment()) {
      const cleanup: {
        unlisten: (() => void) | null;
        abortListener: (() => void) | null;
      } = {
        unlisten: null,
        abortListener: null,
      };
      try {
        if (signal?.aborted) {
          throw signal.reason instanceof Error ? signal.reason : new DOMException('Aborted', 'AbortError');
        }
        return await new Promise<{ lastId: string; closedByEof: boolean; events: string[] }>((resolve, reject) => {
          let settled = false;
          const finishResolve = (eof: boolean) => {
            if (settled) return;
            settled = true;
            onDone?.();
            resolve({ lastId: after, closedByEof: eof, events: seenEvents });
          };
          const finishReject = (err: unknown, aborted = false) => {
            if (settled) return;
            settled = true;
            if (aborted) {
              reject(err);
              return;
            }
            const errorObj = err instanceof Error ? err : new Error(String(err));
            onError?.(errorObj);
            reject(errorObj);
          };

          cleanup.abortListener = () => {
            void invokeCommand('chat_stop_turn_stream', { assistant_message_id: assistantMessageId }).catch(() => {});
            finishReject(
              signal?.reason instanceof Error ? signal.reason : new DOMException('Aborted', 'AbortError'),
              true
            );
          };
          signal?.addEventListener('abort', cleanup.abortListener, { once: true });

          void listenEvent<{
            assistant_message_id?: string;
            id?: string;
            event?: string;
            data?: Record<string, unknown>;
          }>('chat_stream_event', (evt) => {
            if (!evt) return;
            if (evt.assistant_message_id && evt.assistant_message_id !== assistantMessageId) return;
            const evType = evt.event || 'message';
            const data = evt.data && typeof evt.data === 'object' ? evt.data : {};
            if (evType === 'stream_closed') {
              finishResolve(sawDone);
              return;
            }
            if (evType === 'error') {
              if (sawDone) {
                finishResolve(true);
              } else {
                finishReject(new Error(String(data.error || data.message || 'Chat turn stream failed')));
              }
              return;
            }
            const eid = evt.id || after;
            if (afterPattern.test(eid)) after = eid;
            seenEvents.push(evType);
            if (evType === 'done') {
              sawDone = true;
            }
            onEvent?.({ id: eid, event: evType, data });
            if (evType === 'done') {
              finishResolve(true);
            }
          })
            .then((off) => {
              cleanup.unlisten = off;
              if (settled) {
                off();
                return;
              }
              return invokeCommand('chat_start_turn_stream', {
                assistant_message_id: assistantMessageId,
                after,
                gateway_url: this.baseUrl,
              });
            })
            .catch((err) => {
              finishReject(err);
            });
        });
      } finally {
        if (cleanup.abortListener) signal?.removeEventListener('abort', cleanup.abortListener);
        cleanup.unlisten?.();
      }
    }

    const headers: Record<string, string> = {
      Accept: 'text/event-stream',
      'X-Imperal-Surface': getClientSurface(),
    };

    try {
      while (true) {
        if (signal?.aborted) break;
        const url = `${this.baseUrl}/v1/chat/turn/${encodeURIComponent(assistantMessageId)}/stream?after=${encodeURIComponent(after)}`;
        const response = await gatewayFetch(url, {
          method: 'GET',
          headers,
          signal,
        });

        if (!response.ok) {
          let detail = `${response.status} ${response.statusText}`;
          try {
            const body = await response.json();
            detail = body.detail || body.message || detail;
          } catch {
            // fallback
          }
          throw new Error(`API Error [${response.status}]: ${detail}`);
        }

        if (!response.body || typeof response.body.getReader !== 'function') {
          break;
        }

        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let curId = '';
        let curEvent = 'message';
        let dataLines: string[] = [];
        let reopenAfter: string | null = null;
        let failedReopen = false;
        let controlReconnect = false;
        let revokedControl = false;

        const dispatch = () => {
          if (dataLines.length === 0 && !curId && curEvent === 'message') return;
          const raw = dataLines.join('\n');
          dataLines = [];
          const evType = curEvent || 'message';
          const frameId = curId;
          curEvent = 'message';
          curId = '';

          let parsed: Record<string, unknown> = {};
          if (raw.trim()) {
            try {
              parsed = JSON.parse(raw) as Record<string, unknown>;
            } catch {
              parsed = { raw };
            }
          }
          const effectiveEv =
            evType === 'message' && typeof parsed.type === 'string' && parsed.type.trim()
              ? parsed.type.trim()
              : evType;

          if (
            effectiveEv === 'access_revoked' ||
            effectiveEv === 'session_revoked' ||
            effectiveEv === 'stream_revoked'
          ) {
            revokedControl = true;
            seenEvents.push(effectiveEv);
            onEvent?.({ id: '', event: effectiveEv, data: parsed });
            return;
          }
          if (effectiveEv === 'token_expired' || effectiveEv === 'stream_reconnect') {
            controlReconnect = true;
            const reasonRaw =
              typeof parsed.reason === 'string'
                ? parsed.reason
                : parsed.data && typeof parsed.data === 'object' && typeof (parsed.data as Record<string, unknown>).reason === 'string'
                  ? String((parsed.data as Record<string, unknown>).reason)
                  : '';
            const reason = reasonRaw.trim().toLowerCase();
            if (
              effectiveEv === 'stream_reconnect' &&
              (reason === 'cursor_expired' || reason === 'invalid_cursor' || reason === 'cursor_invalid')
            ) {
              after = '0-0';
            }
            seenEvents.push(effectiveEv);
            onEvent?.({ id: '', event: effectiveEv, data: parsed });
            return;
          }

          const eid = frameId || after;
          if (afterPattern.test(eid)) after = eid;
          if (effectiveEv === 'done') {
            sawDone = true;
          }
          seenEvents.push(effectiveEv);
          onEvent?.({ id: eid, event: effectiveEv, data: parsed });
        };

        const abortHandler = () => {
          reader.cancel().catch(() => {});
        };
        signal?.addEventListener('abort', abortHandler, { once: true });

        let readError: unknown = null;
        try {
          while (true) {
            if (signal?.aborted) {
              await reader.cancel().catch(() => {});
              break;
            }
            const { done, value } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });

            let idx: number;
            while ((idx = buffer.indexOf('\n')) !== -1) {
              const line = buffer.slice(0, idx).replace(/\r$/, '');
              buffer = buffer.slice(idx + 1);

              if (!line) {
                dispatch();
                if (revokedControl || controlReconnect) break;
                continue;
              }
              if (line.startsWith(':')) {
                const comment = line.slice(1).trim();
                if (comment.startsWith('reopen after=')) {
                  const candidate = comment.slice('reopen after='.length).trim();
                  if (afterPattern.test(candidate)) reopenAfter = candidate;
                } else if (comment.startsWith('failed, reopen')) {
                  failedReopen = true;
                }
                continue;
              }
              if (line.startsWith('id:')) {
                curId = line.slice(3).trim();
              } else if (line.startsWith('event:')) {
                curEvent = line.slice(6).trim();
              } else if (line.startsWith('data:')) {
                dataLines.push(line.slice(5).trimStart());
              }
            }
            if (revokedControl || controlReconnect) {
              await reader.cancel().catch(() => {});
              break;
            }
          }
          if (!revokedControl && !controlReconnect) {
            dispatch();
          }
        } catch (err: unknown) {
          if (signal?.aborted) {
            throw err;
          }
          readError = err;
        } finally {
          signal?.removeEventListener('abort', abortHandler);
          reader.releaseLock();
        }

        if (sawDone) {
          closedByEof = true;
          break;
        }
        if (revokedControl) {
          break;
        }
        if (controlReconnect && reopened < 8) {
          reopened += 1;
          await new Promise((r) => setTimeout(r, 200));
          continue;
        }
        if (reopenAfter && reopened < 8) {
          reopened += 1;
          after = reopenAfter;
          continue;
        }
        if (readError !== null) {
          if (reopened < 8) {
            reopened += 1;
            await new Promise((r) => setTimeout(r, 400));
            continue;
          }
          throw readError instanceof Error ? readError : new Error(String(readError));
        }
        if (failedReopen && reopened < 3) {
          reopened += 1;
          await new Promise((r) => setTimeout(r, 400));
          continue;
        }
        break;
      }

      onDone?.();
      return { lastId: after, closedByEof, events: seenEvents };
    } catch (err: unknown) {
      if (signal?.aborted) {
        throw err;
      }
      const errorObj = err instanceof Error ? err : new Error(String(err));
      onError?.(errorObj);
      throw errorObj;
    }
  }

  /**
   * A message to an agent that is working right now (owner 12-13: a follow-up during a marathon hung in the
   * queue). The same door the terminal webbee uses: POST /v1/agent/sessions/{id}/inject {text, steer_iid}; the
   * kernel takes it into the running turn at its next step. true only when the gateway accepted it.
   */
  async injectAgentMessage(
    sessionId: string,
    text: string,
    steerIid: string,
    files?: Array<{ file_id: string; name: string }>
  ): Promise<boolean> {
    const res = await this.request<{ ok?: boolean }>(`/v1/agent/sessions/${encodeURIComponent(sessionId)}/inject`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      // files go as the attachments field (gateway 2761d1a), the same shape as the chat's
      body: JSON.stringify({ text, steer_iid: steerIid, ...(files && files.length ? { attachments: files.slice(0, 20) } : {}) }),
      silent: true,
    });
    return Boolean(res?.ok);
  }

  /**
   * Syncs an agent session's canonical display label via `PATCH /v1/agent/sessions/{session_id}/label`
   * (`SessionLabelPatch`: `{ label: 1..64 printable chars }`) so all surfaces converge immediately.
   */
  async setAgentSessionLabel(
    sessionId: string,
    label: string
  ): Promise<{ ok: boolean; session_id: string; label: string; vault_synced?: boolean }> {
    const sid = sessionId.trim();
    if (!sid) {
      throw new Error('session_id is required');
    }
    const cleanLabel = label
      .replace(/[\u0000-\u001F\u007F]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 64);
    if (!cleanLabel) {
      throw new Error('label must contain non-empty printable text');
    }
    const res = await this.request<{
      ok?: boolean;
      session_id?: string;
      label?: string;
      vault_synced?: boolean;
    }>(`/v1/agent/sessions/${encodeURIComponent(sid)}/label`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ label: cleanLabel }),
      silent: true,
    });
    return {
      ok: Boolean(res?.ok ?? true),
      session_id: typeof res?.session_id === 'string' && res.session_id.trim() ? res.session_id.trim() : sid,
      label: typeof res?.label === 'string' && res.label.trim() ? res.label.trim() : cleanLabel,
      ...(typeof res?.vault_synced === 'boolean' ? { vault_synced: res.vault_synced } : {}),
    };
  }

  /**
   * Syncs an agent session's execution mode via `POST /v1/agent/sessions/{session_id}/mode`
   * (`{ mode }` — strict contract: additionalProperties false) so all devices and shared views stay aligned.
   */
  async setAgentSessionMode(
    sessionId: string,
    mode: string
  ): Promise<{ ok: boolean; session_id: string; mode: string }> {
    const sid = sessionId.trim();
    if (!sid) {
      throw new Error('session_id is required');
    }
    const cleanMode = mode.trim().toLowerCase();
    if (!cleanMode) {
      throw new Error('mode is required');
    }
    await this.request<Record<string, unknown>>(
      `/v1/agent/sessions/${encodeURIComponent(sid)}/mode`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: cleanMode }),
        silent: true,
      }
    );
    return { ok: true, session_id: sid, mode: cleanMode };
  }

  /**
   * Syncs an agent session's model tier via `POST /v1/agent/sessions/{session_id}/tier`
   * (`{ tier }` — strict contract: additionalProperties false) so all devices and shared views stay aligned.
   */
  async setAgentSessionTier(
    sessionId: string,
    tier: string
  ): Promise<{ ok: boolean; session_id: string; tier: string }> {
    const sid = sessionId.trim();
    if (!sid) {
      throw new Error('session_id is required');
    }
    const cleanTier = tier.trim().toLowerCase();
    await this.request<Record<string, unknown>>(
      `/v1/agent/sessions/${encodeURIComponent(sid)}/tier`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tier: cleanTier }),
        silent: true,
      }
    );
    return { ok: true, session_id: sid, tier: cleanTier };
  }

  /**
   * Register a local/desktop agent session on the gateway BEFORE its first turn
   * (`POST /v1/agent/sessions` with `register_only: true`, Coworking & Sharing v2)
   * so `POST /v1/shares` immediately accepts it without 403/409 and without starting a turn.
   */
  async registerAgentSession(input: {
    session_id?: string | null;
    project_id?: string | null;
    label?: string | null;
    surface?: string | null;
    slot?: string | null;
    device_id?: string | null;
    machine_id?: string | null;
    host?: string | null;
    device_name?: string | null;
    device_kind?: string | null;
    cwd?: string | null;
    repo_key?: string | null;
    goal?: string | null;
  }): Promise<{
    ok: boolean;
    session_id: string | null;
    project_id?: string | null;
    label?: string | null;
    registered: boolean;
  }> {
    try {
      // Strictly canonical RegisterSessionRequest keys (OpenAPI POST /v1/agent/sessions/register).
      const payload: Record<string, unknown> = {
        surface: input.surface || getClientSurface(),
      };
      for (const k of [
        'session_id',
        'project_id',
        'label',
        'slot',
        'device_id',
        'machine_id',
        'host',
        'device_name',
        'device_kind',
        'cwd',
        'repo_key',
        'goal',
      ] as const) {
        const v = input[k];
        if (typeof v === 'string' && v.trim()) payload[k] = v.trim();
      }
      const res = await this.request<{
        session_id?: string;
        project_id?: string | null;
        label?: string | null;
        registered?: boolean;
      }>('/v1/agent/sessions/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        silent: true,
      });
      const sid = typeof res?.session_id === 'string' && res.session_id.trim() ? res.session_id.trim() : null;
      const requestedLabel = typeof input.label === 'string' && input.label.trim() ? input.label.trim() : null;
      const resolvedLabel =
        (typeof res?.label === 'string' && res.label.trim() ? res.label.trim() : null) || requestedLabel;
      return {
        ok: Boolean(sid),
        session_id: sid,
        project_id: typeof res?.project_id === 'string' ? res.project_id : null,
        label: resolvedLabel,
        registered: Boolean(res?.registered ?? sid),
      };
    } catch {
      return { ok: false, session_id: null, registered: false };
    }
  }

  /**
   * Fetch canonical MemoryAccessPolicy for an agent session (§2.4):
   * `GET /v1/agent/sessions/{session_id}/memory-policy`
   */
  async getAgentMemoryPolicy(
    sessionId: string
  ): Promise<{ ok: boolean; policy: MemoryAccessPolicy; unsupported?: boolean; error?: string }> {
    const sid = encodeURIComponent(sessionId.trim());
    try {
      const res = await this.request<{
        memory_access?: unknown;
        policy?: unknown;
        mode?: unknown;
      }>(`/v1/agent/sessions/${sid}/memory-policy`, { silent: true });
      const raw = res?.memory_access ?? res?.policy ?? res;
      return {
        ok: true,
        policy: normalizeMemoryAccessPolicy(raw),
      };
    } catch (err) {
      if (err instanceof ApiRequestError && [404, 405, 501].includes(err.status)) {
        return {
          ok: false,
          policy: normalizeMemoryAccessPolicy(null),
          unsupported: true,
          error: err.message,
        };
      }
      return {
        ok: false,
        policy: normalizeMemoryAccessPolicy(null),
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  /**
   * Update canonical MemoryAccessPolicy for an agent session (§2.4):
   * `PATCH /v1/agent/sessions/{session_id}/memory-policy`
   */
  async updateAgentMemoryPolicy(
    sessionId: string,
    policy: MemoryAccessPolicy
  ): Promise<{ ok: boolean; policy: MemoryAccessPolicy; unsupported?: boolean; error?: string }> {
    const sid = encodeURIComponent(sessionId.trim());
    const clean = normalizeMemoryAccessPolicy(policy);
    try {
      const res = await this.request<{
        memory_access?: unknown;
        policy?: unknown;
        mode?: unknown;
      }>(`/v1/agent/sessions/${sid}/memory-policy`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(clean),
      });
      const raw = res?.memory_access ?? res?.policy ?? res;
      return {
        ok: true,
        policy: normalizeMemoryAccessPolicy(raw),
      };
    } catch (err) {
      if (err instanceof ApiRequestError && [404, 405, 501].includes(err.status)) {
        return {
          ok: false,
          policy: clean,
          unsupported: true,
          error: err.message,
        };
      }
      return {
        ok: false,
        policy: clean,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  /**
   * Permanently delete the current non-owner user's account (§7.3):
   * `DELETE /v1/users/me` with `{ confirm_phrase, password?, email_code? }`.
   */
  async deleteMyAccount(input: {
    confirm_phrase: string;
    password?: string;
    email_code?: string;
  }): Promise<{ ok: boolean; error?: string }> {
    const body: Record<string, string> = {
      confirm_phrase: input.confirm_phrase.trim(),
    };
    if (input.password && input.password.trim()) {
      body.password = input.password;
    }
    if (input.email_code && input.email_code.trim()) {
      body.email_code = input.email_code.trim();
    }
    const res = await this.request<{ ok?: boolean; deleted?: boolean }>('/v1/users/me', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { ok: Boolean(res?.ok ?? res?.deleted ?? true) };
  }

  /** Takes back a message the running agent has not picked up yet (POST /v1/agent/sessions/{id}/drop). */
  async dropAgentMessage(sessionId: string, steerIid: string): Promise<boolean> {
    const res = await this.request<{ ok?: boolean }>(`/v1/agent/sessions/${encodeURIComponent(sessionId)}/drop`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ steer_iid: steerIid }),
      silent: true,
    });
    return Boolean(res?.ok);
  }

  async streamSessionMessage(
    sessionId: string,
    message: string,
    options: {
      signal?: AbortSignal;
      onChunk?: (chunk: string) => void;
      /** every frame that is not text (pause, run end, paid action, decision, job, ...) - spec section 7 */
      onFrame?: (frame: Record<string, unknown>) => void;
      onError?: (err: Error) => void;
      onDone?: () => void;
    } = {}
  ): Promise<string> {
    const { signal, onChunk, onFrame, onError, onDone } = options;
    let fullText = '';

    const handleDataPayload = (dataStr: string) => {
      if (!dataStr || dataStr === '[DONE]') return;
      try {
        const parsed = JSON.parse(dataStr);
        const ftype = String(parsed.type || parsed.kind || '');
        // text pieces stream into the answer; every other frame goes to the run view as in the terminal
        if (ftype && !['token', 'delta', 'text', 'content', 'chunk'].includes(ftype) && onFrame) {
          onFrame({ ...parsed, kind: parsed.kind || parsed.type });
          return;
        }
        const delta = parsed.delta || parsed.text || parsed.content || '';
        if (delta) {
          fullText += delta;
          onChunk?.(delta);
        }
      } catch {
        fullText += dataStr;
        onChunk?.(dataStr);
      }
    };

    if (isTauriEnvironment()) {
      const streamId = `sess_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
      const cleanup: { unlisten: (() => void) | null; abortListener: (() => void) | null } = {
        unlisten: null,
        abortListener: null,
      };
      try {
        if (signal?.aborted) {
          throw signal.reason instanceof Error ? signal.reason : new DOMException('Aborted', 'AbortError');
        }
        return await new Promise<string>((resolve, reject) => {
          let settled = false;
          const finishResolve = () => {
            if (settled) return;
            settled = true;
            onDone?.();
            resolve(fullText);
          };
          const finishReject = (err: unknown, aborted = false) => {
            if (settled) return;
            settled = true;
            if (aborted) {
              reject(err);
              return;
            }
            const errorObj = err instanceof Error ? err : new Error(String(err));
            onError?.(errorObj);
            reject(errorObj);
          };

          cleanup.abortListener = () => {
            void invokeCommand('agent_stop_session_stream', { stream_id: streamId }).catch(() => {});
            finishReject(
              signal?.reason instanceof Error ? signal.reason : new DOMException('Aborted', 'AbortError'),
              true
            );
          };
          signal?.addEventListener('abort', cleanup.abortListener, { once: true });

          void listenEvent<{
            stream_id?: string;
            event?: string;
            raw?: string;
            data?: Record<string, unknown>;
            error?: string;
          }>('agent_session_stream_event', (evt) => {
            if (!evt || evt.stream_id !== streamId) return;
            if (evt.event === 'data') {
              handleDataPayload(String(evt.raw ?? ''));
            } else if (evt.event === 'json' && evt.data) {
              const reply = String(evt.data.reply || evt.data.content || evt.data.text || '');
              if (reply) {
                fullText += reply;
                onChunk?.(reply);
              }
            } else if (evt.event === 'done') {
              finishResolve();
            } else if (evt.event === 'error') {
              finishReject(new Error(String(evt.error || 'Session message failed')));
            }
          })
            .then((off) => {
              cleanup.unlisten = off;
              if (settled) {
                off();
                return;
              }
              return invokeCommand('agent_start_session_stream', {
                session_id: sessionId,
                message,
                stream_id: streamId,
                gateway_url: this.baseUrl,
              });
            })
            .catch((err) => {
              finishReject(err);
            });
        });
      } finally {
        if (cleanup.abortListener) signal?.removeEventListener('abort', cleanup.abortListener);
        cleanup.unlisten?.();
      }
    }

    const steerIid = `msg_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    const url = `${this.baseUrl}/v1/agent/sessions/${encodeURIComponent(sessionId)}/inject`;
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream, application/json',
      'X-Imperal-Surface': getClientSurface(),
    };

    try {
      const response = await gatewayFetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify({ text: message, steer_iid: steerIid }),
        signal,
      });

      if (!response.ok) {
        throw new Error(`Session message failed with HTTP ${response.status}`);
      }

      if (response.body && typeof response.body.getReader === 'function') {
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';

        const abortHandler = () => {
          reader.cancel().catch(() => {});
        };
        signal?.addEventListener('abort', abortHandler, { once: true });

        try {
          while (true) {
            if (signal?.aborted) {
              await reader.cancel().catch(() => {});
              break;
            }
            const { done, value } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split('\n');
            buffer = lines.pop() || '';

            for (const line of lines) {
              const trimmed = line.trim();
              if (trimmed.startsWith('data:')) {
                handleDataPayload(trimmed.slice(5).trim());
              }
            }
          }
        } finally {
          signal?.removeEventListener('abort', abortHandler);
          reader.releaseLock();
        }
        onDone?.();
        return fullText;
      } else {
        const json = (await response.json().catch(() => ({}))) as Record<string, unknown>;
        const reply = (json.reply || json.text || json.message || '') as string;
        onChunk?.(reply);
        onDone?.();
        return reply;
      }
    } catch (err: unknown) {
      if (signal?.aborted) {
        throw err;
      }
      const errorObj = err instanceof Error ? err : new Error(String(err));
      onError?.(errorObj);
      throw errorObj;
    }
  }

  private sanitizeHttpUrl(raw: unknown): string | undefined {
    if (typeof raw !== 'string') return undefined;
    const trimmed = raw.trim();
    if (!trimmed) return undefined;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        return parsed.href;
      }
    } catch {
      return undefined;
    }
    return undefined;
  }

  private normalizeMarketplaceApp(raw: Record<string, unknown>): ExtensionApp {
    const appId = String(raw.app_id || raw.id || '').trim();
    const displayName = String(raw.display_name || raw.title || raw.name || appId);
    const shortDesc = String(raw.short_description || raw.description || '');
    const longDesc = typeof raw.long_description === 'string' ? raw.long_description : undefined;
    const isInstalled =
      typeof raw.is_installed === 'boolean'
        ? raw.is_installed
        : typeof raw.installed === 'boolean'
          ? raw.installed
          : undefined;
    const devName = String(raw.developer_name || raw.developer_nickname || raw.author || '');
    const tools = Array.isArray(raw.tools)
      ? raw.tools
          .filter((t): t is Record<string, unknown> => Boolean(t && typeof t === 'object'))
          .map((t) => ({
            name: String(t.name || '').trim(),
            description: typeof t.description === 'string' ? t.description : undefined,
            price: typeof t.price === 'number' && Number.isFinite(t.price) ? t.price : undefined,
          }))
          .filter((t) => t.name.length > 0)
      : undefined;
    return {
      ...(raw as Partial<ExtensionApp>),
      id: typeof raw.id === 'string' ? raw.id : appId,
      app_id: appId,
      display_name: displayName,
      title: typeof raw.title === 'string' ? raw.title : displayName,
      name: typeof raw.name === 'string' ? raw.name : displayName,
      short_description: shortDesc,
      description: typeof raw.description === 'string' ? raw.description : shortDesc,
      long_description: longDesc,
      category: String(raw.category || ''),
      category_id: typeof raw.category_id === 'string' ? raw.category_id : undefined,
      category_name: typeof raw.category_name === 'string' ? raw.category_name : undefined,
      category_icon: typeof raw.category_icon === 'string' ? raw.category_icon : undefined,
      category_group: typeof raw.category_group === 'string' ? raw.category_group : undefined,
      website_url: this.sanitizeHttpUrl(raw.website_url),
      support_url: this.sanitizeHttpUrl(raw.support_url),
      git_url: this.sanitizeHttpUrl(raw.git_url),
      pricing_model: String(raw.pricing_model || 'free'),
      install_count: Number(raw.install_count ?? 0) || 0,
      total_actions: Number(raw.total_actions ?? 0) || 0,
      avg_rating: Number(raw.avg_rating ?? 0) || 0,
      review_count: Number(raw.review_count ?? 0) || 0,
      featured: Boolean(raw.featured),
      tags: Array.isArray(raw.tags) ? raw.tags.map(String) : [],
      developer_id: String(raw.developer_id || ''),
      developer_name: devName,
      developer_nickname: typeof raw.developer_nickname === 'string' ? raw.developer_nickname : undefined,
      tools,
      tool_count: typeof raw.tool_count === 'number' ? raw.tool_count : tools?.length,
      version: typeof raw.version === 'string' ? raw.version : undefined,
      changelog: typeof raw.changelog === 'string' ? raw.changelog : undefined,
      is_installed: isInstalled,
      installed: isInstalled,
      is_system: typeof raw.is_system === 'boolean' ? raw.is_system : undefined,
      system: typeof raw.system === 'boolean' ? raw.system : undefined,
      hidden: typeof raw.hidden === 'boolean' ? raw.hidden : undefined,
      is_hidden: typeof raw.is_hidden === 'boolean' ? raw.is_hidden : undefined,
      internal: typeof raw.internal === 'boolean' ? raw.internal : undefined,
      is_internal: typeof raw.is_internal === 'boolean' ? raw.is_internal : undefined,
      is_public: typeof raw.is_public === 'boolean' ? raw.is_public : undefined,
      listed: typeof raw.listed === 'boolean' ? raw.listed : undefined,
      published: typeof raw.published === 'boolean' ? raw.published : undefined,
      visibility: typeof raw.visibility === 'string' ? raw.visibility : undefined,
      status: typeof raw.status === 'string' ? raw.status : undefined,
      created_at: String(raw.created_at || ''),
    };
  }

  getMarketplaceAppIconUrl(appId: string): string {
    const cleanId = appId.trim();
    if (!cleanId) return '';
    return `${this.baseUrl}/v1/marketplace/apps/${encodeURIComponent(cleanId)}/icon`;
  }

  async getMarketplaceAppsPage(params: {
    search?: string;
    category?: string;
    sort?: 'installs' | 'actions' | 'rating' | 'newest' | 'name';
    page?: number;
    per_page?: number;
  } = {}): Promise<MarketplaceListResponse> {
    const qs = new URLSearchParams();
    qs.set('sort', params.sort || 'installs');
    qs.set('page', String(Math.max(1, params.page ?? 1)));
    qs.set('per_page', String(Math.min(500, Math.max(1, params.per_page ?? 50))));
    if (params.category && params.category !== 'all') {
      qs.set('category', params.category);
    }
    if (params.search && params.search.trim()) {
      qs.set('search', params.search.trim());
    }

    const data = await this.request<
      | ExtensionApp[]
      | {
          apps?: Array<Record<string, unknown>>;
          extensions?: Array<Record<string, unknown>>;
          total?: number;
          page?: number;
          per_page?: number;
          pages?: number;
        }
    >(`/v1/marketplace/apps?${qs.toString()}`);

    const rawList = Array.isArray(data)
      ? (data as unknown as Array<Record<string, unknown>>)
      : (data.apps ?? data.extensions ?? []);
    const apps = filterMarketplaceCatalogApps(
      rawList.map((item) => this.normalizeMarketplaceApp(item))
    );

    const total = Array.isArray(data) ? apps.length : Number(data.total ?? apps.length) || apps.length;
    const page = Array.isArray(data) ? 1 : Number(data.page ?? (params.page ?? 1)) || 1;
    const perPage = Array.isArray(data) ? apps.length || 50 : Number(data.per_page ?? (params.per_page ?? 50)) || 50;
    const pages = Array.isArray(data) ? 1 : Math.max(1, Number(data.pages ?? 1) || 1);

    return { apps, total, page, per_page: perPage, pages };
  }

  async getMarketplaceApps(options?: {
    sort?: 'installs' | 'actions' | 'rating' | 'newest' | 'name';
    onFirstPage?: (apps: ExtensionApp[], meta: { total: number; pages: number }) => void;
  }): Promise<ExtensionApp[]> {
    const sort = options?.sort || 'installs';
    const first = await this.getMarketplaceAppsPage({ sort, page: 1, per_page: 50 });
    const seen = new Map<string, ExtensionApp>();
    for (const app of first.apps as ExtensionApp[]) {
      seen.set(app.app_id, app);
    }
    const firstMerged = Array.from(seen.values());
    options?.onFirstPage?.(firstMerged, { total: first.total, pages: first.pages });

    const maxPages = Math.min(first.pages, 20);
    for (let page = 2; page <= maxPages; page++) {
      const next = await this.getMarketplaceAppsPage({ sort, page, per_page: 50 });
      for (const app of next.apps as ExtensionApp[]) {
        if (!seen.has(app.app_id)) {
          seen.set(app.app_id, app);
        }
      }
      if (next.apps.length === 0) break;
    }

    return Array.from(seen.values());
  }

  async getMarketplaceCategories(lang = 'en', includeAll = true): Promise<MarketplaceCategoryCount[]> {
    const qs = new URLSearchParams();
    if (lang) qs.set('lang', lang);
    if (includeAll) qs.set('all', 'true');
    const data = await this.request<
      | MarketplaceCategoryCount[]
      | { categories?: MarketplaceCategoryCount[]; all_categories?: MarketplaceCategoryCount[] }
    >(`/v1/marketplace/categories?${qs.toString()}`);
    const list = Array.isArray(data)
      ? data
      : Array.isArray(data.categories)
        ? data.categories
        : Array.isArray(data.all_categories)
          ? data.all_categories
          : [];
    return filterMarketplaceCategories(list);
  }

  async getMarketplaceAppDetail(appId: string): Promise<ExtensionApp> {
    const data = await this.request<Record<string, unknown>>(
      `/v1/marketplace/apps/${encodeURIComponent(appId.trim())}`
    );
    return this.normalizeMarketplaceApp(data);
  }

  async getMarketplaceAppReviews(appId: string, limit = 20): Promise<MarketplaceReview[]> {
    const data = await this.request<
      MarketplaceReview[] | { reviews?: MarketplaceReview[]; items?: MarketplaceReview[] }
    >(`/v1/marketplace/apps/${encodeURIComponent(appId.trim())}/reviews?limit=${Math.min(50, Math.max(1, limit))}`);
    if (Array.isArray(data)) return data;
    return data.reviews ?? data.items ?? [];
  }

  async installExtension(appId: string): Promise<unknown> {
    return this.request(`/v1/marketplace/apps/${encodeURIComponent(appId.trim())}/install`, {
      method: 'POST',
    });
  }

  async uninstallExtension(appId: string): Promise<unknown> {
    return this.request(`/v1/marketplace/apps/${encodeURIComponent(appId.trim())}/install`, {
      method: 'DELETE',
    });
  }

  async getInstalledExtensions(): Promise<ExtensionApp[]> {
    const data = await this.request<
      | Array<Record<string, unknown>>
      | { apps?: Array<Record<string, unknown>>; extensions?: Array<Record<string, unknown>> }
    >('/v1/me/extensions');
    const rawList = Array.isArray(data) ? data : (data.extensions ?? data.apps ?? []);
    const hiddenMetaIds = new Set(['marketplace', 'system', 'kernel', 'gateway', 'auth']);
    return rawList
      .map((item) => this.normalizeMarketplaceApp(item))
      .filter((app) => {
        if (!app.app_id) return false;
        const id = app.app_id.toLowerCase();
        if (hiddenMetaIds.has(id)) return false;
        if (app.hidden === true || app.is_hidden === true) return false;
        const rawRec = app as unknown as Record<string, unknown>;
        const isOwner = rawRec.is_owner === true;
        const isSystem =
          app.is_system === true ||
          app.system === true ||
          (app.category || '').trim().toLowerCase() === 'system';
        if (app.is_installed === false && !isOwner && !isSystem) return false;
        return true;
      });
  }

  async callExtension(
    appId: string,
    fnOrAction: string,
    params: Record<string, unknown> = {},
    userId?: string,
    opts?: { signal?: AbortSignal; silent?: boolean }
  ): Promise<unknown> {
    let resolvedUserId = userId?.trim() || '';
    if (!resolvedUserId) {
      try {
        const me = await this.getMe();
        resolvedUserId = String(me.user_id || me.imperal_id || me.id || '').trim();
      } catch {
        // leave empty if unauthenticated
      }
    }
    const payload: Record<string, unknown> = {
      function: fnOrAction,
      params,
    };
    if (resolvedUserId) {
      payload.user_id = resolvedUserId;
    }
    return this.request(`/v1/extensions/${encodeURIComponent(appId)}/call`, {
      method: 'POST',
      body: JSON.stringify(payload),
      signal: opts?.signal,
      silent: opts?.silent,
    });
  }

  async callExtensionBatch(
    appId: string,
    calls: Array<{ function: string; params?: Record<string, unknown> }>,
    userId?: string,
    opts?: { signal?: AbortSignal; silent?: boolean }
  ): Promise<unknown> {
    let resolvedUserId = userId?.trim() || '';
    if (!resolvedUserId) {
      try {
        const me = await this.getMe();
        resolvedUserId = String(me.user_id || me.imperal_id || me.id || '').trim();
      } catch {
        // leave empty if unauthenticated
      }
    }
    const payload: Record<string, unknown> = {
      calls: calls.map((c) => ({
        function: c.function,
        params: c.params ?? {},
      })),
    };
    if (resolvedUserId) {
      payload.user_id = resolvedUserId;
    }
    return this.request(`/v1/extensions/${encodeURIComponent(appId)}/batch`, {
      method: 'POST',
      body: JSON.stringify(payload),
      signal: opts?.signal,
      silent: opts?.silent,
    });
  }

  /**
   * Streams multi-slot extension panel responses via Gateway `POST /v1/extensions/{app_id}/batch/stream`
   * (application/x-ndjson) and invokes `onFrame` as soon as each slot resolves.
   */
  async callExtensionBatchStream(
    appId: string,
    calls: Array<{ function: string; params?: Record<string, unknown> }>,
    onFrame: (rawFrame: Record<string, unknown>) => void,
    userId?: string,
    opts?: { signal?: AbortSignal; silent?: boolean }
  ): Promise<{ frames: number }> {
    const endLoading = opts?.silent ? () => {} : beginGlobalLoading();
    try {
      let resolvedUserId = userId?.trim() || '';
      if (!resolvedUserId) {
        try {
          const me = await this.getMe({ silent: true });
          resolvedUserId = String(me.user_id || me.imperal_id || me.id || '').trim();
        } catch {
          // leave empty if unauthenticated
        }
      }
      const payload: Record<string, unknown> = {
        calls: calls.map((c) => ({
          function: c.function,
          params: c.params ?? {},
        })),
      };
      if (resolvedUserId) {
        payload.user_id = resolvedUserId;
      }
      const url = `${this.baseUrl}/v1/extensions/${encodeURIComponent(appId)}/batch/stream`;
      const response = await gatewayFetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/x-ndjson, application/json',
        },
        body: JSON.stringify(payload),
        signal: composeTimeoutSignal(opts?.signal, DEFAULT_HTTP_TIMEOUT_MS),
      });

      if (!response.ok) {
        let errDetail = `${response.status} ${response.statusText}`;
        try {
          const errJson = (await response.json()) as { detail?: unknown; message?: string; error?: string };
          const d = errJson.detail ?? errJson.message ?? errJson.error;
          if (typeof d === 'string' && d.trim()) errDetail = d.trim();
        } catch {
          // ignore non-json error body
        }
        throw new ApiRequestError(response.status, errDetail, `/v1/extensions/${encodeURIComponent(appId)}/batch/stream`);
      }

      let frames = 0;
      const emitLines = (lines: string[]) => {
        for (const rawLine of lines) {
          const trimmed = rawLine.trim();
          if (!trimmed) continue;
          try {
            const parsed = JSON.parse(trimmed) as unknown;
            if (parsed && typeof parsed === 'object') {
              frames += 1;
              onFrame(parsed as Record<string, unknown>);
            }
          } catch {
            // ignore non-JSON keepalive lines
          }
        }
      };

      const reader = response.body?.getReader?.();
      if (reader) {
        const decoder = new TextDecoder();
        let carry = '';
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (opts?.signal?.aborted) {
            void reader.cancel().catch(() => {});
            break;
          }
          carry += decoder.decode(value, { stream: true });
          const parts = carry.split(/\r?\n/);
          carry = parts.pop() ?? '';
          emitLines(parts);
        }
        carry += decoder.decode();
        if (carry.trim()) {
          emitLines([carry]);
        }
        return { frames };
      }

      const text = await response.text();
      if (text.trim()) {
        emitLines(text.split(/\r?\n/));
      }
      return { frames };
    } finally {
      endLoading();
    }
  }

  async toggleExtensionEnabled(appId: string, enabled: boolean): Promise<{ ok: boolean }> {
    if (enabled) {
      await this.request(`/v1/me/extensions/disable/${encodeURIComponent(appId)}`, {
        method: 'DELETE',
      });
    } else {
      await this.request('/v1/me/extensions/disable', {
        method: 'POST',
        body: JSON.stringify({ app_id: appId }),
      });
    }
    return { ok: true };
  }

  async listAutomations(): Promise<unknown> {
    return this.request('/v1/automations');
  }

  async pauseAutomation(automationId: string): Promise<unknown> {
    return this.request(`/v1/automations/${encodeURIComponent(automationId)}/pause`, {
      method: 'POST',
    });
  }

  async resumeAutomation(automationId: string): Promise<unknown> {
    return this.request(`/v1/automations/${encodeURIComponent(automationId)}/resume`, {
      method: 'POST',
    });
  }

  async deleteAutomation(automationId: string): Promise<{ ok: boolean }> {
    await this.request(`/v1/automations/${encodeURIComponent(automationId)}`, {
      method: 'DELETE',
    });
    return { ok: true };
  }

  async getMySettings(): Promise<Record<string, unknown>> {
    return this.request<Record<string, unknown>>('/v1/me/settings', { method: 'GET' });
  }

  async updateMySettings(patch: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.request<Record<string, unknown>>('/v1/me/settings', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
  }

  async listVoices(): Promise<unknown> {
    return this.request('/v1/voice/voices');
  }

  async getVoiceReplyPref(): Promise<{ reply_mode: string; voice_reply_mode?: 'off' | 'always' | 'when_spoken' | string; voice?: string }> {
    return this.request('/v1/voice/reply-pref');
  }

  async setVoiceReplyPref(
    replyMode: string,
    _voice?: string
  ): Promise<{ reply_mode: string; voice_reply_mode?: 'off' | 'always' | 'when_spoken' | string; voice?: string }> {
    // Gateway PUT /v1/voice/reply-pref accepts on | off | always | when_spoken ("on" aliases "always").
    const normalized = replyMode.trim().toLowerCase();
    const gatewayMode =
      normalized === 'off' || normalized === 'on' || normalized === 'always' || normalized === 'when_spoken'
        ? normalized
        : 'off';
    return this.request('/v1/voice/reply-pref', {
      method: 'PUT',
      body: JSON.stringify({ mode: gatewayMode }),
    });
  }

  async transcribeAudio(
    blob: Blob,
    filename = 'voice.webm'
  ): Promise<{ text?: string; transcript?: string }> {
    if (isTauriEnvironment()) {
      const bytes = new Uint8Array(await blob.arrayBuffer());
      let binary = '';
      const chunkSize = 0x8000;
      for (let i = 0; i < bytes.length; i += chunkSize) {
        binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
      }
      return invokeCommand<{ text?: string; transcript?: string }>('voice_transcribe_audio', {
        audio_base64: btoa(binary),
        mime_type: blob.type || 'audio/webm',
        filename,
        gateway_url: this.baseUrl,
      });
    }
    const form = new FormData();
    form.append('audio', blob, filename);
    const headers: Record<string, string> = {
      Accept: 'application/json',
      'X-Imperal-Surface': getClientSurface(),
    };
    const response = await gatewayFetch(`${this.baseUrl}/v1/voice/stt`, {
      method: 'POST',
      headers,
      body: form,
      signal: composeTimeoutSignal(undefined, VOICE_HTTP_TIMEOUT_MS),
    });
    if (!response.ok) {
      const txt = await response.text().catch(() => '');
      // the gateway's own words (413 audio_too_long / audio_too_large: "a recording is at most 10 min 0 s")
      let said = '';
      try {
        const detail = (JSON.parse(txt) as { detail?: unknown })?.detail;
        said = typeof detail === 'string' ? detail : String((detail as { message?: unknown })?.message ?? '');
      } catch {
        /* not JSON */
      }
      throw new ApiRequestError(response.status, said || txt || `HTTP ${response.status}`);
    }
    return (await response.json()) as { text?: string; transcript?: string };
  }

  /** How long one recording may be: the admin's setting on the gateway (owner 12-18: up to 10 min, on every
   * surface) - read, never written into the app. */
  async getVoiceLimits(): Promise<{ max_seconds: number; max_bytes: number }> {
    const body = await this.request<{ max_seconds?: unknown; max_bytes?: unknown }>('/v1/voice/limits', {
      silent: true,
    });
    const seconds = Number(body?.max_seconds);
    const bytes = Number(body?.max_bytes);
    if (!Number.isFinite(seconds) || seconds <= 0) throw new Error('voice limits missing');
    return { max_seconds: seconds, max_bytes: Number.isFinite(bytes) && bytes > 0 ? bytes : 0 };
  }

  async speakText(params: {
    text?: string;
    message_id?: string;
    voice?: string;
    mode?: 'live' | 'standard';
    stream?: boolean;
    turn_id?: string;
  }): Promise<{ audio_blob: Blob; content_type: string }> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'X-Imperal-Surface': getClientSurface(),
    };

    const isLive = params.mode === 'live';
    const basePayload: Record<string, unknown> = {};
    if (params.text !== undefined) basePayload.text = params.text;
    if (params.message_id !== undefined) basePayload.message_id = params.message_id;
    if (params.voice !== undefined) basePayload.voice = params.voice;

    const livePayload: Record<string, unknown> = { ...basePayload };
    if (isLive) {
      livePayload.mode = 'live';
      livePayload.stream = params.stream ?? true;
      const tid = typeof params.turn_id === 'string' ? params.turn_id.trim() : '';
      if (tid) livePayload.turn_id = tid;
    }

    const primaryUrl = isLive
      ? `${this.baseUrl}/v1/voice/speak/live`
      : `${this.baseUrl}/v1/voice/speak`;

    let response = await gatewayFetch(primaryUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify(isLive ? livePayload : basePayload),
      responseBase64: true,
      signal: composeTimeoutSignal(undefined, VOICE_HTTP_TIMEOUT_MS),
    });

    if (isLive && (response.status === 404 || response.status === 405)) {
      response = await gatewayFetch(`${this.baseUrl}/v1/voice/speak`, {
        method: 'POST',
        headers,
        body: JSON.stringify(basePayload),
        responseBase64: true,
        signal: composeTimeoutSignal(undefined, VOICE_HTTP_TIMEOUT_MS),
      });
    }

    if (!response.ok) {
      const txt = await response.text().catch(() => '');
      throw new ApiRequestError(response.status, txt || `HTTP ${response.status}`);
    }
    const contentType = response.headers.get('content-type') || 'audio/mpeg';
    const blob = await response.blob();
    return { audio_blob: blob, content_type: contentType };
  }

  async getAgentsRoom(): Promise<unknown> {
    return this.request('/v1/agents');
  }

  async renameConversation(conversationId: string, title: string): Promise<unknown> {
    return this.request(`/v1/conversations/${encodeURIComponent(conversationId)}`, {
      method: 'PATCH',
      body: JSON.stringify({ title }),
    });
  }

  async updateConversation(
    conversationId: string,
    patch: { title?: string; pinned?: boolean; archived?: boolean; project_id?: string | null }
  ): Promise<unknown> {
    const payload: Record<string, unknown> = {};
    if (patch.title !== undefined) payload.title = patch.title;
    if (patch.pinned !== undefined) payload.pinned = patch.pinned;
    if (patch.archived !== undefined) payload.archived = patch.archived;
    if (patch.project_id !== undefined) {
      payload.project_id = patch.project_id === null ? '' : patch.project_id;
    }
    return this.request(`/v1/conversations/${encodeURIComponent(conversationId)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  }

  async deleteConversation(
    conversationId: string,
    opts?: { force?: boolean }
  ): Promise<{ ok: boolean }> {
    const qs = opts?.force ? '?force=true' : '';
    await this.request(`/v1/conversations/${encodeURIComponent(conversationId)}${qs}`, {
      method: 'DELETE',
    });
    return { ok: true };
  }

  async listChatProjects(opts?: {
    include_archived?: boolean;
    silent?: boolean;
  }): Promise<{
    ok: boolean;
    status: number;
    unsupported: boolean;
    version: number;
    projects: Array<Record<string, unknown>>;
    error?: string | null;
  }> {
    const qs = opts?.include_archived ? '?include_archived=true' : '?include_archived=false';
    try {
      const body = await this.request<Record<string, unknown>>(`/v1/chat/projects${qs}`, {
        method: 'GET',
        silent: opts?.silent,
      });
      const projects = Array.isArray(body?.projects)
        ? (body.projects as Array<Record<string, unknown>>)
        : Array.isArray(body)
          ? (body as Array<Record<string, unknown>>)
          : [];
      return {
        ok: true,
        status: 200,
        unsupported: false,
        version: typeof body?.version === 'number' ? body.version : 1,
        projects,
        error: null,
      };
    } catch (err) {
      if (err instanceof ApiRequestError) {
        return {
          ok: false,
          status: err.status,
          unsupported: isDoorMissing(err),
          version: 0,
          projects: [],
          error: err.detail,
        };
      }
      return {
        ok: false,
        status: 0,
        unsupported: false,
        version: 0,
        projects: [],
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async createChatProject(input: {
    name: string;
    description?: string | null;
    icon?: string | null;
    color?: string | null;
  }): Promise<{
    ok: boolean;
    status: number;
    unsupported: boolean;
    project: Record<string, unknown> | null;
    error?: string | null;
  }> {
    const payload: Record<string, unknown> = { name: input.name.trim() };
    if (input.description !== undefined) payload.description = input.description;
    if (input.icon !== undefined) payload.icon = input.icon;
    if (input.color !== undefined) payload.color = input.color;
    try {
      const body = await this.request<Record<string, unknown>>('/v1/chat/projects', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      const proj =
        body && typeof body.project === 'object' && body.project !== null
          ? (body.project as Record<string, unknown>)
          : body;
      return { ok: true, status: 201, unsupported: false, project: proj, error: null };
    } catch (err) {
      if (err instanceof ApiRequestError) {
        return {
          ok: false,
          status: err.status,
          unsupported: isDoorMissing(err),
          project: null,
          error: err.detail,
        };
      }
      return {
        ok: false,
        status: 0,
        unsupported: false,
        project: null,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async updateChatProject(
    projectId: string,
    patch: {
      name?: string;
      description?: string | null;
      icon?: string | null;
      color?: string | null;
      archived?: boolean;
    }
  ): Promise<{
    ok: boolean;
    status: number;
    unsupported: boolean;
    project: Record<string, unknown> | null;
    error?: string | null;
  }> {
    try {
      const body = await this.request<Record<string, unknown>>(
        `/v1/chat/projects/${encodeURIComponent(projectId)}`,
        {
          method: 'PATCH',
          body: JSON.stringify(patch),
        }
      );
      const proj =
        body && typeof body.project === 'object' && body.project !== null
          ? (body.project as Record<string, unknown>)
          : body;
      return { ok: true, status: 200, unsupported: false, project: proj, error: null };
    } catch (err) {
      if (err instanceof ApiRequestError) {
        return {
          ok: false,
          status: err.status,
          unsupported: isDoorMissing(err),
          project: null,
          error: err.detail,
        };
      }
      return {
        ok: false,
        status: 0,
        unsupported: false,
        project: null,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async deleteChatProject(projectId: string): Promise<{
    ok: boolean;
    status: number;
    unsupported: boolean;
    deleted_id: string | null;
    unassigned_conversations: number;
    error?: string | null;
  }> {
    try {
      const body = await this.request<Record<string, unknown>>(
        `/v1/chat/projects/${encodeURIComponent(projectId)}`,
        {
          method: 'DELETE',
        }
      );
      return {
        ok: Boolean(body?.ok ?? true),
        status: 200,
        unsupported: false,
        deleted_id: typeof body?.deleted_id === 'string' ? body.deleted_id : projectId,
        unassigned_conversations:
          typeof body?.unassigned_conversations === 'number' ? body.unassigned_conversations : 0,
        error: null,
      };
    } catch (err) {
      if (err instanceof ApiRequestError) {
        return {
          ok: false,
          status: err.status,
          unsupported: isDoorMissing(err),
          deleted_id: null,
          unassigned_conversations: 0,
          error: err.detail,
        };
      }
      return {
        ok: false,
        status: 0,
        unsupported: false,
        deleted_id: null,
        unassigned_conversations: 0,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async getActiveTasks(opts?: { silent?: boolean }): Promise<
    Array<{
      id: string;
      title: string;
      status: string;
      kind?: string;
      progress?: number | null;
      started_at?: string | number;
      detail?: string;
      session_id?: string;
      session_title?: string;
      project?: string;
    }>
  > {
    const parseTasks = (raw: unknown) => {
      const list: Array<Record<string, unknown>> = Array.isArray(raw)
        ? (raw as Array<Record<string, unknown>>)
        : raw && typeof raw === 'object'
          ? (Array.isArray((raw as { tasks?: unknown }).tasks)
              ? ((raw as { tasks: Array<Record<string, unknown>> }).tasks)
              : Array.isArray((raw as { items?: unknown }).items)
                ? ((raw as { items: Array<Record<string, unknown>> }).items)
                : [])
          : [];
      return list
        .map((item) => {
          const id = String(item.id ?? item.task_id ?? item.workflow_id ?? '').trim();
          if (!id) return null;
          return {
            id,
            title: String(item.title ?? item.name ?? item.label ?? item.workflow_type ?? id).trim(),
            status: String(item.status ?? item.state ?? 'running').toLowerCase(),
            kind:
              typeof item.origin === 'string'
                ? item.origin
                : typeof item.kind === 'string'
                  ? item.kind
                  : typeof item.type === 'string'
                    ? item.type
                    : undefined,
            // whose it is (gateway unified task form, executor 12-13): the session and project by name
            session_id: typeof item.session_id === 'string' ? item.session_id : undefined,
            session_title: typeof item.session_title === 'string' ? item.session_title : undefined,
            project:
              typeof item.project_name === 'string' ? item.project_name : typeof item.project === 'string' ? item.project : undefined,
            progress: typeof item.progress === 'number' ? item.progress : null,
            started_at:
              typeof item.started_at === 'string' || typeof item.started_at === 'number'
                ? item.started_at
                : typeof item.created_at === 'string' || typeof item.created_at === 'number'
                  ? item.created_at
                  : undefined,
            detail:
              typeof item.detail === 'string'
                ? item.detail
                : typeof item.message === 'string'
                  ? item.message
                  : undefined,
          };
        })
        .filter((x): x is NonNullable<typeof x> => x !== null);
    };

    if (this.isAdminRouteLatched('tasks/active') || !this.canCallAdminRoutes()) {
      return [];
    }

    try {
      const raw = await this.request<unknown>('/v1/tasks/active', {
        method: 'GET',
        silent: opts?.silent,
      });
      return parseTasks(raw);
    } catch (err) {
      if (err instanceof ApiRequestError && err.status === 403) {
        this.latchAdminRouteForbidden('tasks/active');
      }
      return [];
    }
  }

  async activateConversation(conversationId: string): Promise<unknown> {
    return this.request(`/v1/conversations/${encodeURIComponent(conversationId)}/activate`, {
      method: 'POST',
    });
  }

  async getOrchestraRooms(): Promise<{
    status: number;
    ok: boolean;
    version: number;
    rooms: Array<Record<string, unknown>>;
    detail?: unknown;
    error?: string | null;
  }> {
    const headers: Record<string, string> = { Accept: 'application/json' };
    const response = await gatewayFetch(`${this.baseUrl}/v1/agents/rooms`, {
      method: 'GET',
      headers,
      signal: composeTimeoutSignal(undefined, DEFAULT_HTTP_TIMEOUT_MS),
    });
    const status = response.status;
    let body: Record<string, unknown> = {};
    try {
      body = (await response.json()) as Record<string, unknown>;
    } catch {
      body = {};
    }
    if (response.ok) {
      return {
        status,
        ok: Boolean(body.ok ?? true),
        version: Number(body.version ?? 0) || 0,
        rooms: Array.isArray(body.rooms) ? (body.rooms as Array<Record<string, unknown>>) : [],
        detail: body.detail,
        error: null,
      };
    }
    const detail = body.detail;
    const error =
      typeof detail === 'string' && detail.trim()
        ? detail.trim()
        : detail && typeof detail === 'object' && typeof (detail as Record<string, unknown>).message === 'string'
          ? String((detail as Record<string, unknown>).message)
          : typeof body.error === 'string' && body.error.trim()
            ? body.error.trim()
            : status === 502
              ? 'kernel did not respond (502)'
              : status === 403
                ? "a role is given with the user's own sign-in only (403)"
                : `HTTP ${status}`;
    return { status, ok: false, version: 0, rooms: [], detail, error };
  }

  async getOrchestraSessionRooms(sessionId: string): Promise<{
    status: number;
    ok: boolean;
    version: number;
    in: Array<Record<string, unknown>>;
    detail?: unknown;
    error?: string | null;
  }> {
    const sid = (sessionId || '').trim();
    if (!sid) {
      return { status: 200, ok: true, version: 0, in: [], error: null };
    }
    const headers: Record<string, string> = { Accept: 'application/json' };
    const response = await gatewayFetch(
      `${this.baseUrl}/v1/agents/rooms/of/${encodeURIComponent(sid)}`,
      {
        method: 'GET',
        headers,
        signal: composeTimeoutSignal(undefined, DEFAULT_HTTP_TIMEOUT_MS),
      }
    );
    const status = response.status;
    let body: Record<string, unknown> = {};
    try {
      body = (await response.json()) as Record<string, unknown>;
    } catch {
      body = {};
    }
    if (response.ok) {
      return {
        status,
        ok: Boolean(body.ok ?? true),
        version: Number(body.version ?? 0) || 0,
        in: Array.isArray(body.in) ? (body.in as Array<Record<string, unknown>>) : [],
        detail: body.detail,
        error: null,
      };
    }
    const detail = body.detail;
    const error =
      typeof detail === 'string' && detail.trim()
        ? detail.trim()
        : detail && typeof detail === 'object' && typeof (detail as Record<string, unknown>).message === 'string'
          ? String((detail as Record<string, unknown>).message)
          : typeof body.error === 'string' && body.error.trim()
            ? body.error.trim()
            : status === 502
              ? 'kernel did not respond (502)'
              : status === 403
                ? "a role is given with the user's own sign-in only (403)"
                : `HTTP ${status}`;
    return { status, ok: false, version: 0, in: [], detail, error };
  }

  async actOrchestraRoom(params: {
    op: 'open' | 'join' | 'leave' | 'order';
    room: string;
    version: number;
    name?: string;
    goal?: string;
    board?: string;
    session?: string;
    role?: string;
    order?: string[];
  }): Promise<{
    status: number;
    ok: boolean;
    version: number;
    rooms: Array<Record<string, unknown>>;
    conflict: boolean;
    detail?: unknown;
    error?: string | null;
  }> {
    const body: Record<string, unknown> = {
      op: params.op,
      room: params.room,
      version: Math.trunc(params.version),
    };
    if (params.name !== undefined) body.name = params.name;
    if (params.goal !== undefined) body.goal = params.goal;
    if (params.board !== undefined) body.board = params.board;
    if (params.session !== undefined) body.session = params.session;
    if (params.role !== undefined) body.role = params.role;
    if (params.order !== undefined) body.order = params.order;

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };
    const response = await gatewayFetch(`${this.baseUrl}/v1/agents/rooms/act`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: composeTimeoutSignal(undefined, DEFAULT_HTTP_TIMEOUT_MS),
    });
    const status = response.status;
    let respBody: Record<string, unknown> = {};
    try {
      respBody = (await response.json()) as Record<string, unknown>;
    } catch {
      respBody = {};
    }
    const detail = respBody.detail;
    const detailObj = detail && typeof detail === 'object' ? (detail as Record<string, unknown>) : null;
    if (response.ok) {
      return {
        status,
        ok: Boolean(respBody.ok ?? true),
        version: Number(respBody.version ?? 0) || 0,
        rooms: Array.isArray(respBody.rooms)
          ? (respBody.rooms as Array<Record<string, unknown>>)
          : [],
        conflict: false,
        detail,
        error: null,
      };
    }
    const conflict = status === 409 || Boolean(detailObj?.conflict);
    const conflictVersion = Number(detailObj?.version ?? respBody.version ?? 0) || 0;
    const conflictRooms = Array.isArray(detailObj?.rooms)
      ? (detailObj!.rooms as Array<Record<string, unknown>>)
      : Array.isArray(respBody.rooms)
        ? (respBody.rooms as Array<Record<string, unknown>>)
        : [];
    const error =
      typeof detail === 'string' && detail.trim()
        ? detail.trim()
        : detailObj && typeof detailObj.message === 'string' && detailObj.message.trim()
          ? detailObj.message.trim()
          : detailObj && typeof detailObj.error === 'string' && detailObj.error.trim()
            ? detailObj.error.trim()
            : typeof respBody.error === 'string' && respBody.error.trim()
              ? respBody.error.trim()
              : status === 409
                ? 'version conflict (409)'
                : status === 502
                  ? 'kernel did not respond (502)'
                  : status === 403
                    ? "a role is given with the user's own sign-in only (403)"
                    : `HTTP ${status}`;
    return {
      status,
      ok: false,
      version: conflictVersion,
      rooms: conflictRooms,
      conflict,
      detail,
      error,
    };
  }

  async saveCredentialsLocally(
    accessToken: string,
    refreshToken?: string,
    expiresIn?: number,
    email?: string,
    userId?: string
  ): Promise<void> {
    const expiresAt = expiresIn ? Math.floor(Date.now() / 1000) + expiresIn : undefined;
    const { invokeCommand } = await import('./bridge');
    await invokeCommand('save_credentials', {
      creds: {
        access_token: accessToken,
        refresh_token: refreshToken || '',
        access_expires_at: expiresAt,
        email: email || '',
        user_id: userId || '',
      },
    });
  }

  async getStoredCredentials(): Promise<{
    signed_in: boolean;
    token_kind?: string | null;
    email: string;
    nickname?: string;
    plan?: string;
    plan_status?: string;
    user_id?: string;
  } | null> {
    const summary = await invokeCommand<{
      signed_in?: boolean;
      token_kind?: string | null;
      email?: string | null;
      nickname?: string | null;
      plan?: string | null;
      plan_status?: string | null;
      user_id?: string | null;
    }>('get_session_summary');

    if (summary?.signed_in) {
      return {
        signed_in: true,
        token_kind: summary.token_kind ?? null,
        email: summary.email || '',
        nickname: summary.nickname || undefined,
        plan: summary.plan || undefined,
        plan_status: summary.plan_status || undefined,
        user_id: summary.user_id || undefined,
      };
    }
    return null;
  }

  async clearStoredCredentials(): Promise<void> {
    this.resetSessionAccessState(null);
    const { invokeCommand } = await import('./bridge');
    await invokeCommand('clear_credentials');
  }

  async logout(): Promise<void> {
    this.resetSessionAccessState(null);
    await this.clearStoredCredentials();
  }

  // ─── Active Auth Sessions (/v1/auth/sessions*) ───────────────────────────

  async listAuthSessions(): Promise<AuthSessionItem[]> {
    const raw = await this.request<
      | Array<Record<string, unknown>>
      | { sessions?: Array<Record<string, unknown>>; items?: Array<Record<string, unknown>> }
    >('/v1/auth/sessions', { method: 'GET' });
    const list = Array.isArray(raw)
      ? raw
      : Array.isArray(raw?.sessions)
        ? raw.sessions
        : Array.isArray(raw?.items)
          ? raw.items
          : [];
    const normalized: AuthSessionItem[] = [];
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      const sessionId =
        typeof item.session_id === 'string' && item.session_id.trim()
          ? item.session_id.trim()
          : typeof item.id === 'string' && item.id.trim()
            ? item.id.trim()
            : '';
      if (!sessionId) continue;
      const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
      const ts = (v: unknown): number | string | undefined =>
        typeof v === 'number' || (typeof v === 'string' && v.trim()) ? v : undefined;
      normalized.push({
        session_id: sessionId,
        device_name:
          str(item.device_name) ?? str(item.label) ?? str(item.name) ?? str(item.client_name),
        surface: str(item.surface) ?? str(item.client_type),
        platform: str(item.platform) ?? str(item.os),
        ip_address: str(item.ip_address) ?? str(item.ip),
        user_agent: str(item.user_agent),
        created_at: ts(item.created_at) ?? ts(item.started_at),
        last_seen_at: ts(item.last_seen_at) ?? ts(item.updated_at),
        expires_at: ts(item.expires_at),
        is_current: Boolean(item.is_current ?? item.current),
        scopes: Array.isArray(item.scopes)
          ? item.scopes.filter((s): s is string => typeof s === 'string')
          : undefined,
      });
    }
    return normalized.sort((a, b) => Number(Boolean(b.is_current)) - Number(Boolean(a.is_current)));
  }

  async revokeAuthSession(sessionId: string): Promise<{ ok: boolean; session_id: string; status?: string }> {
    const id = sessionId.trim();
    const res = await this.request<{ ok?: boolean; status?: string; session_id?: string }>(
      `/v1/auth/sessions/${encodeURIComponent(id)}/revoke`,
      { method: 'POST' }
    );
    const ok = typeof res?.ok === 'boolean' ? res.ok : res?.status ? res.status === 'revoked' : true;
    return { ok, session_id: res?.session_id || id, ...(res?.status ? { status: res.status } : {}) };
  }

  async revokeOtherAuthSessions(): Promise<{ ok: boolean; revoked_count?: number }> {
    const res = await this.request<{ ok?: boolean; revoked_count?: number; revoked?: number }>(
      '/v1/auth/sessions/revoke-others',
      { method: 'POST' }
    );
    return {
      ok: res?.ok !== false,
      revoked_count: typeof res?.revoked_count === 'number' ? res.revoked_count : res?.revoked,
    };
  }

  // ─── Cloud Account-Synced BYOLLM (/v1/me/llm*) ───────────────────────────

  async getMyLlmConfig(): Promise<CloudByollmConfig> {
    return this.request<CloudByollmConfig>('/v1/me/llm', { method: 'GET' });
  }

  async updateMyLlmConfig(payload: CloudByollmUpdatePayload): Promise<CloudByollmConfig> {
    return this.request<CloudByollmConfig>('/v1/me/llm', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  async deleteMyLlmProviderKey(
    provider: string
  ): Promise<{ ok: boolean; provider: string; config: CloudByollmConfig }> {
    return this.request<{ ok: boolean; provider: string; config: CloudByollmConfig }>(
      `/v1/me/llm/keys/${encodeURIComponent(provider)}`,
      { method: 'DELETE' }
    );
  }

  async deleteMyLlmConfig(): Promise<{ ok: boolean; config: CloudByollmConfig }> {
    return this.request<{ ok: boolean; config: CloudByollmConfig }>('/v1/me/llm', {
      method: 'DELETE',
    });
  }

  async listMyLlmModels(params?: {
    provider?: string;
    slot?: string;
    refresh?: boolean;
  }): Promise<CloudByollmModelsResponse> {
    const qs = new URLSearchParams();
    if (params?.provider) qs.set('provider', params.provider);
    if (params?.slot) qs.set('slot', params.slot);
    if (params?.refresh) qs.set('refresh', '1');
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return this.request<CloudByollmModelsResponse>(`/v1/me/llm/models${suffix}`, {
      method: 'GET',
    });
  }

  async testMyLlm(payload: CloudByollmTestRequest): Promise<CloudByollmTestResponse> {
    return this.request<CloudByollmTestResponse>('/v1/me/llm/test', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async startOpenRouterOAuth(callbackUrl: string): Promise<OpenRouterOAuthStartResponse> {
    const res = await this.request<OpenRouterOAuthStartResponse>(
      '/v1/me/llm/oauth/openrouter/start',
      {
        method: 'POST',
        body: JSON.stringify({ callback_url: callbackUrl }),
      }
    );
    const resolvedUrl = (res.authorize_url || res.auth_url || '').trim();
    if (resolvedUrl) {
      let parsed: URL;
      try {
        parsed = new URL(resolvedUrl);
      } catch {
        throw new Error('Invalid OpenRouter authorization URL returned by gateway');
      }
      if (parsed.protocol !== 'https:') {
        throw new Error('OpenRouter authorization URL must use HTTPS');
      }
    }
    return {
      ...res,
      authorize_url: resolvedUrl,
      auth_url: res.auth_url || resolvedUrl,
    };
  }

  async exchangeOpenRouterOAuth(
    code: string,
    state: string
  ): Promise<OpenRouterOAuthExchangeResponse> {
    return this.request<OpenRouterOAuthExchangeResponse>('/v1/me/llm/oauth/openrouter/exchange', {
      method: 'POST',
      body: JSON.stringify({ code, state }),
    });
  }

  async getTelegramStatus(): Promise<{ linked: boolean; username?: string | null; chat_id?: string | number | null }> {
    return this.request('/v1/connectors/telegram/status');
  }

  async linkTelegram(): Promise<{ deep_link?: string; url?: string; ttl?: number; code?: string }> {
    return this.request('/v1/connectors/telegram/link', { method: 'POST' });
  }

  async unlinkTelegram(): Promise<{ ok?: boolean; linked?: boolean }> {
    return this.request('/v1/connectors/telegram/unlink', { method: 'POST' });
  }

  // ─── Centralized Global Granular Share & Coworking (/v1/shares, /v1/agencies, /v1/roles) ───

  async listShares(params?: {
    resource_type?: string;
    resource_id?: string;
    direction?: string;
    silent?: boolean;
  }): Promise<{
    ok: boolean;
    status: number;
    unsupported: boolean;
    version: number;
    shares: Array<Record<string, unknown>>;
    error?: string | null;
  }> {
    const qs = new URLSearchParams();
    if (params?.resource_type) qs.set('resource_type', params.resource_type);
    if (params?.resource_id) qs.set('resource_id', params.resource_id);
    if (params?.direction) qs.set('direction', params.direction);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    try {
      const body = await this.request<Record<string, unknown>>(`/v1/shares${suffix}`, {
        method: 'GET',
        silent: params?.silent,
      });
      const shares = Array.isArray(body?.shares)
        ? (body.shares as Array<Record<string, unknown>>)
        : Array.isArray(body?.items)
          ? (body.items as Array<Record<string, unknown>>)
          : Array.isArray(body)
            ? (body as Array<Record<string, unknown>>)
            : [];
      return {
        ok: true,
        status: 200,
        unsupported: false,
        version: typeof body?.version === 'number' ? body.version : 1,
        shares,
        error: null,
      };
    } catch (err) {
      if (err instanceof ApiRequestError) {
        return {
          ok: false,
          status: err.status,
          unsupported: isDoorMissing(err),
          version: 0,
          shares: [],
          error: err.detail,
        };
      }
      return {
        ok: false,
        status: 0,
        unsupported: false,
        version: 0,
        shares: [],
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async createShare(input: {
    resource_type: string;
    resource_id: string;
    resource_label?: string | null;
    grantee_kind: string;
    grantee_id: string;
    grantee_label?: string | null;
    right: string;
    constraints?: Record<string, unknown> | null;
    expires_at?: string | null;
    owner_id?: string | null;
  }): Promise<{
    ok: boolean;
    status: number;
    unsupported: boolean;
    share: Record<string, unknown> | null;
    error?: string | null;
  }> {
    try {
      const body = await this.request<Record<string, unknown>>('/v1/shares', {
        method: 'POST',
        body: JSON.stringify(input),
      });
      const share =
        body && typeof body.share === 'object' && body.share !== null
          ? (body.share as Record<string, unknown>)
          : body;
      return { ok: true, status: 201, unsupported: false, share, error: null };
    } catch (err) {
      if (err instanceof ApiRequestError) {
        return {
          ok: false,
          status: err.status,
          unsupported: isDoorMissing(err),
          share: null,
          error: err.detail,
        };
      }
      return {
        ok: false,
        status: 0,
        unsupported: false,
        share: null,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async updateShare(
    shareId: string,
    patch: {
      right?: string;
      constraints?: Record<string, unknown> | null;
      expires_at?: string | null;
    }
  ): Promise<{
    ok: boolean;
    status: number;
    unsupported: boolean;
    share: Record<string, unknown> | null;
    error?: string | null;
  }> {
    try {
      const body = await this.request<Record<string, unknown>>(
        `/v1/shares/${encodeURIComponent(shareId)}`,
        {
          method: 'PATCH',
          body: JSON.stringify(patch),
        }
      );
      const share =
        body && typeof body.share === 'object' && body.share !== null
          ? (body.share as Record<string, unknown>)
          : body;
      return { ok: true, status: 200, unsupported: false, share, error: null };
    } catch (err) {
      if (err instanceof ApiRequestError) {
        return {
          ok: false,
          status: err.status,
          unsupported: isDoorMissing(err),
          share: null,
          error: err.detail,
        };
      }
      return {
        ok: false,
        status: 0,
        unsupported: false,
        share: null,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async deleteShare(shareId: string): Promise<{
    ok: boolean;
    status: number;
    unsupported: boolean;
    deleted_id: string | null;
    error?: string | null;
  }> {
    try {
      const body = await this.request<Record<string, unknown>>(
        `/v1/shares/${encodeURIComponent(shareId)}`,
        {
          method: 'DELETE',
        }
      );
      return {
        ok: body?.ok !== false,
        status: 200,
        unsupported: false,
        deleted_id: typeof body?.deleted_id === 'string' ? body.deleted_id : shareId,
        error: null,
      };
    } catch (err) {
      if (err instanceof ApiRequestError) {
        return {
          ok: false,
          status: err.status,
          unsupported: isDoorMissing(err),
          deleted_id: null,
          error: err.detail,
        };
      }
      return {
        ok: false,
        status: 0,
        unsupported: false,
        deleted_id: null,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async listAgencies(opts?: { silent?: boolean }): Promise<Array<Record<string, unknown>>> {
    if (this.isAdminRouteLatched('agencies') || !this.canCallAdminRoutes()) {
      return [];
    }
    try {
      const body = await this.request<unknown>('/v1/agencies', {
        method: 'GET',
        silent: opts?.silent,
      });
      if (Array.isArray(body)) return body as Array<Record<string, unknown>>;
      if (body && typeof body === 'object') {
        const obj = body as Record<string, unknown>;
        if (Array.isArray(obj.agencies)) return obj.agencies as Array<Record<string, unknown>>;
        if (Array.isArray(obj.items)) return obj.items as Array<Record<string, unknown>>;
      }
      return [];
    } catch (err) {
      if (err instanceof ApiRequestError && err.status === 403) {
        this.latchAdminRouteForbidden('agencies');
        return [];
      }
      throw err;
    }
  }

  async listRoles(opts?: { silent?: boolean }): Promise<Array<Record<string, unknown>>> {
    if (this.isAdminRouteLatched('roles') || !this.canCallAdminRoutes()) {
      return [];
    }
    try {
      const body = await this.request<unknown>('/v1/roles', {
        method: 'GET',
        silent: opts?.silent,
      });
      if (Array.isArray(body)) return body as Array<Record<string, unknown>>;
      if (body && typeof body === 'object') {
        const obj = body as Record<string, unknown>;
        if (Array.isArray(obj.roles)) return obj.roles as Array<Record<string, unknown>>;
        if (Array.isArray(obj.items)) return obj.items as Array<Record<string, unknown>>;
      }
      return [];
    } catch (err) {
      if (err instanceof ApiRequestError && err.status === 403) {
        this.latchAdminRouteForbidden('roles');
        return [];
      }
      throw err;
    }
  }
}

export const api = new ApiClient();
