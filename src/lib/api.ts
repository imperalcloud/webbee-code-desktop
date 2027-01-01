import { gatewayFetch, invokeCommand, isTauriEnvironment, listenEvent } from './bridge';
import { beginGlobalLoading } from './globalLoading';
import { getClientSurface } from '../features/mobile/platform';
import { pairingClientInfo } from './deviceInfo';
import { parsePinned } from './pinnedApps';
// Imperal Cloud Gateway API Client
import { UserAccount, ExtensionApp, MarketplaceCategoryCount, MarketplaceListResponse, MarketplaceReview, CloudByollmConfig, CloudByollmModelsResponse, CloudByollmTestRequest, CloudByollmTestResponse, CloudByollmUpdatePayload, OpenRouterOAuthExchangeResponse, OpenRouterOAuthStartResponse } from '@imperal/ui-kit/work';

import type { MemoryAccessPolicy } from './memoryAccessPolicy';
import {
  hydrateChatPinsFromCloudAttributes,
  setChatPinsCloudWriter,
  setChatPinsOwner,
} from './chatPins';
import { DEFAULT_GATEWAY_URL, DEFAULT_PANEL_URL, isValidGatewayUrl } from './imperalConfig';
import {
  type BillingPaymentResponse,
  type PaymentMethodDescriptor,
  type PaymentProviderCatalog,
} from './billingPayments';
import type { ApiErrorLike, ApiRequestOptions, ApiRequester } from './api/types';
import {
  fetchBillingPaymentMethods,
  fetchBillingPaymentProviders,
  fetchBillingSpend,
  fetchBillingWallet,
  requestBillingCheckoutSession,
  requestBillingTopUp,
  type SpendSummary,
} from './api/billingApi';
import {
  fetchAuthSessions,
  postRevokeAuthSession,
  postRevokeOtherAuthSessions,
  type AuthSessionItem,
} from './api/authSessionsApi';
import {
  fetchMyLlmConfig,
  fetchMyLlmModels,
  postExchangeOpenRouterOAuth,
  postStartOpenRouterOAuth,
  postTestMyLlm,
  putMyLlmConfig,
  removeMyLlmConfig,
  removeMyLlmProviderKey,
} from './api/byollmApi';
import {
  fetchAgencies,
  fetchRoles,
  fetchShares,
  patchUpdateShare,
  postCreateShare,
  removeShare,
} from './api/sharesApi';
import {
  fetchActiveAgentSessions,
  fetchAgentMemoryPolicy,
  fetchAgentSessionThread,
  fetchAgentsRoom,
  fetchOrchestraRooms,
  fetchOrchestraSessionRooms,
  parseActiveTasksResponse,
  patchAgentMemoryPolicy,
  patchAgentSessionLabel,
  postActOrchestraRoom,
  postAgentSessionMode,
  postAgentSessionTier,
  postDropAgentMessage,
  postInjectAgentMessage,
  postRegisterAgentSession,
} from './api/agentsApi';
import {
  fetchChatMessages,
  fetchChatProjects,
  fetchChatTurnLive,
  fetchConversationMessages,
  fetchConversationMessagesPage,
  patchRenameConversation,
  patchUpdateChatProject,
  patchUpdateConversation,
  postActivateConversation,
  postCreateChatProject,
  postCreateConversation,
  postSendChatMessage,
  postStopChatTurn,
  removeChatProject,
  removeConversation,
} from './api/conversationsApi';
import {
  buildMarketplaceAppIconUrl,
  deleteUninstallExtension,
  fetchAutomations,
  fetchInstalledExtensions,
  fetchMarketplaceAppDetail,
  fetchMarketplaceAppReviews,
  fetchMarketplaceApps,
  fetchMarketplaceAppsPage,
  fetchMarketplaceCategories,
  postCallExtension,
  postCallExtensionBatch,
  postInstallExtension,
  postPauseAutomation,
  postResumeAutomation,
  removeAutomation,
  setExtensionEnabled,
  streamCallExtensionBatch,
} from './api/extensionsApi';
import {
  fetchVoiceLimits,
  fetchVoiceReplyPref,
  fetchVoices,
  postSpeakText,
  postTranscribeAudio,
  putVoiceReplyPref,
} from './api/filesApi';
export { DEFAULT_GATEWAY_URL, DEFAULT_PANEL_URL };
export type { AuthSessionItem, SpendSummary };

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
export function isDoorMissing(err: ApiErrorLike): boolean {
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

/** SpendSummary is canonically defined in `./api/billingApi` and re-exported above. */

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

// AuthSessionItem is canonically defined in `./api/authSessionsApi` and re-exported above.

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

  private readonly domainRequest: ApiRequester = <T = unknown>(
    path: string,
    options?: ApiRequestOptions
  ) => this.request<T>(path, options);

  async getWallet(opts?: { silent?: boolean }): Promise<{ balance: number; plan: string; status: string; cap: number; included_tokens: number; balance_tokens?: number; ledger_seq?: number }> {
    return fetchBillingWallet(this.domainRequest, opts);
  }

  async getExtensionSecrets(extId: string, opts?: { silent?: boolean }): Promise<Record<string, unknown>> {
    const clean = extId.trim();
    if (!clean) return { secrets: [] };
    return this.request<Record<string, unknown>>(`/v1/secrets/${encodeURIComponent(clean)}`, {
      silent: opts?.silent ?? true,
    });
  }

  /** What the person spent (gateway 4c78c4d, owner 12-18): the home feed's numbers and 30-day chart. */
  async getSpend(opts?: { from?: string; to?: string; silent?: boolean }): Promise<SpendSummary> {
    return fetchBillingSpend(this.domainRequest, opts);
  }

  async getBillingPaymentProviders(): Promise<PaymentProviderCatalog> {
    return fetchBillingPaymentProviders(this.domainRequest);
  }

  async getBillingPaymentMethods(opts?: { silent?: boolean }): Promise<PaymentMethodDescriptor[]> {
    return fetchBillingPaymentMethods(this.domainRequest, opts);
  }

  async createBillingTopUp(params: {
    tokens: number;
    price_cents: number;
    provider?: string;
    save_payment_method?: boolean;
    off_session?: boolean;
    purchase_key?: string;
  }): Promise<BillingPaymentResponse> {
    return requestBillingTopUp(this.domainRequest, params);
  }

  async createBillingCheckoutSession(
    plan: string,
    period: string = 'monthly',
    opts?: { provider?: string; purchaseKey?: string }
  ): Promise<BillingPaymentResponse> {
    return requestBillingCheckoutSession(this.domainRequest, plan, period, opts);
  }

  async getActiveSessions(opts?: { silent?: boolean }): Promise<Array<{ id: string; slot_id: string; repo_key: string; title: string; kind?: string; status?: 'active' | 'idle' | 'stopped' | 'running' | 'completed' | 'paused'; started?: string; terminal_online?: boolean }>> {
    return fetchActiveAgentSessions(this.domainRequest, opts);
  }

  async createConversation(
    title: string,
    _roomId?: string,
    projectId?: string | null
  ): Promise<Record<string, unknown>> {
    return postCreateConversation(this.domainRequest, title, _roomId, projectId);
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
    return postSendChatMessage(this.domainRequest, params);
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
    return fetchChatTurnLive(this.domainRequest, assistantMessageId, after);
  }

  async stopChatTurn(params?: {
    assistant_message_id?: string;
    workflow_id?: string;
    conversation_id?: string;
  }): Promise<Record<string, unknown>> {
    return postStopChatTurn(this.domainRequest, params);
  }

  async getChatMessages(limit: number = 50): Promise<Record<string, unknown>> {
    return fetchChatMessages(this.domainRequest, limit);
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
    return fetchAgentSessionThread(this.domainRequest, sessionId, opts);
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
    return fetchConversationMessagesPage(
      this.domainRequest,
      (sid, threadOpts) => this.getAgentSessionThread(sid, threadOpts),
      conversationId,
      opts
    );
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
    return fetchConversationMessages(
      this.domainRequest,
      (sid, threadOpts) => this.getAgentSessionThread(sid, threadOpts),
      conversationId,
      opts
    );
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
    return postInjectAgentMessage(this.domainRequest, sessionId, text, steerIid, files);
  }

  /**
   * Syncs an agent session's canonical display label via `PATCH /v1/agent/sessions/{session_id}/label`
   * (`SessionLabelPatch`: `{ label: 1..64 printable chars }`) so all surfaces converge immediately.
   */
  async setAgentSessionLabel(
    sessionId: string,
    label: string
  ): Promise<{ ok: boolean; session_id: string; label: string; vault_synced?: boolean }> {
    return patchAgentSessionLabel(this.domainRequest, sessionId, label);
  }

  /**
   * Syncs an agent session's execution mode via `POST /v1/agent/sessions/{session_id}/mode`
   * (`{ mode }` — strict contract: additionalProperties false) so all devices and shared views stay aligned.
   */
  async setAgentSessionMode(
    sessionId: string,
    mode: string
  ): Promise<{ ok: boolean; session_id: string; mode: string }> {
    return postAgentSessionMode(this.domainRequest, sessionId, mode);
  }

  /**
   * Syncs an agent session's model tier via `POST /v1/agent/sessions/{session_id}/tier`
   * (`{ tier }` — strict contract: additionalProperties false) so all devices and shared views stay aligned.
   */
  async setAgentSessionTier(
    sessionId: string,
    tier: string
  ): Promise<{ ok: boolean; session_id: string; tier: string }> {
    return postAgentSessionTier(this.domainRequest, sessionId, tier);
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
    return postRegisterAgentSession(this.domainRequest, input);
  }

  /**
   * Fetch canonical MemoryAccessPolicy for an agent session (§2.4):
   * `GET /v1/agent/sessions/{session_id}/memory-policy`
   */
  async getAgentMemoryPolicy(
    sessionId: string
  ): Promise<{ ok: boolean; policy: MemoryAccessPolicy; unsupported?: boolean; error?: string }> {
    return fetchAgentMemoryPolicy(this.domainRequest, sessionId);
  }

  /**
   * Update canonical MemoryAccessPolicy for an agent session (§2.4):
   * `PATCH /v1/agent/sessions/{session_id}/memory-policy`
   */
  async updateAgentMemoryPolicy(
    sessionId: string,
    policy: MemoryAccessPolicy
  ): Promise<{ ok: boolean; policy: MemoryAccessPolicy; unsupported?: boolean; error?: string }> {
    return patchAgentMemoryPolicy(this.domainRequest, sessionId, policy);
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
    return postDropAgentMessage(this.domainRequest, sessionId, steerIid);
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

  getMarketplaceAppIconUrl(appId: string): string {
    return buildMarketplaceAppIconUrl(this.baseUrl, appId);
  }

  async getMarketplaceAppsPage(params: {
    search?: string;
    category?: string;
    sort?: 'installs' | 'actions' | 'rating' | 'newest' | 'name';
    page?: number;
    per_page?: number;
  } = {}): Promise<MarketplaceListResponse> {
    return fetchMarketplaceAppsPage(this.domainRequest, params);
  }

  async getMarketplaceApps(options?: {
    sort?: 'installs' | 'actions' | 'rating' | 'newest' | 'name';
    onFirstPage?: (apps: ExtensionApp[], meta: { total: number; pages: number }) => void;
  }): Promise<ExtensionApp[]> {
    return fetchMarketplaceApps(this.domainRequest, options);
  }

  async getMarketplaceCategories(lang = 'en', includeAll = true): Promise<MarketplaceCategoryCount[]> {
    return fetchMarketplaceCategories(this.domainRequest, lang, includeAll);
  }

  async getMarketplaceAppDetail(appId: string): Promise<ExtensionApp> {
    return fetchMarketplaceAppDetail(this.domainRequest, appId);
  }

  async getMarketplaceAppReviews(appId: string, limit = 20): Promise<MarketplaceReview[]> {
    return fetchMarketplaceAppReviews(this.domainRequest, appId, limit);
  }

  async installExtension(appId: string): Promise<unknown> {
    return postInstallExtension(this.domainRequest, appId);
  }

  async uninstallExtension(appId: string): Promise<unknown> {
    return deleteUninstallExtension(this.domainRequest, appId);
  }

  async getInstalledExtensions(): Promise<ExtensionApp[]> {
    return fetchInstalledExtensions(this.domainRequest);
  }

  async callExtension(
    appId: string,
    fnOrAction: string,
    params: Record<string, unknown> = {},
    userId?: string,
    opts?: { signal?: AbortSignal; silent?: boolean }
  ): Promise<unknown> {
    return postCallExtension(
      this.domainRequest,
      (meOpts) => this.getMe(meOpts),
      appId,
      fnOrAction,
      params,
      userId,
      opts
    );
  }

  async callExtensionBatch(
    appId: string,
    calls: Array<{ function: string; params?: Record<string, unknown> }>,
    userId?: string,
    opts?: { signal?: AbortSignal; silent?: boolean }
  ): Promise<unknown> {
    return postCallExtensionBatch(
      this.domainRequest,
      (meOpts) => this.getMe(meOpts),
      appId,
      calls,
      userId,
      opts
    );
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
    return streamCallExtensionBatch(
      {
        baseUrl: this.baseUrl,
        getMe: (meOpts) => this.getMe(meOpts),
        composeTimeoutSignal,
        createApiError: (status, detail, path) => new ApiRequestError(status, detail, path),
        timeoutMs: DEFAULT_HTTP_TIMEOUT_MS,
      },
      appId,
      calls,
      onFrame,
      userId,
      opts
    );
  }

  async toggleExtensionEnabled(appId: string, enabled: boolean): Promise<{ ok: boolean }> {
    return setExtensionEnabled(this.domainRequest, appId, enabled);
  }

  async listAutomations(): Promise<unknown> {
    return fetchAutomations(this.domainRequest);
  }

  async pauseAutomation(automationId: string): Promise<unknown> {
    return postPauseAutomation(this.domainRequest, automationId);
  }

  async resumeAutomation(automationId: string): Promise<unknown> {
    return postResumeAutomation(this.domainRequest, automationId);
  }

  async deleteAutomation(automationId: string): Promise<{ ok: boolean }> {
    return removeAutomation(this.domainRequest, automationId);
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
    return fetchVoices(this.domainRequest);
  }

  async getVoiceReplyPref(): Promise<{ reply_mode: string; voice_reply_mode?: 'off' | 'always' | 'when_spoken' | string; voice?: string }> {
    return fetchVoiceReplyPref(this.domainRequest);
  }

  async setVoiceReplyPref(
    replyMode: string,
    voice?: string
  ): Promise<{ reply_mode: string; voice_reply_mode?: 'off' | 'always' | 'when_spoken' | string; voice?: string }> {
    return putVoiceReplyPref(this.domainRequest, replyMode, voice);
  }

  async transcribeAudio(
    blob: Blob,
    filename = 'voice.webm'
  ): Promise<{ text?: string; transcript?: string }> {
    return postTranscribeAudio(
      {
        baseUrl: this.baseUrl,
        composeTimeoutSignal,
        createApiError: (status, detail, path) => new ApiRequestError(status, detail, path),
        voiceTimeoutMs: VOICE_HTTP_TIMEOUT_MS,
      },
      blob,
      filename
    );
  }

  /** How long one recording may be: the admin's setting on the gateway (owner 12-18: up to 10 min, on every
   * surface) - read, never written into the app. */
  async getVoiceLimits(): Promise<{ max_seconds: number; max_bytes: number }> {
    return fetchVoiceLimits(this.domainRequest);
  }

  async speakText(params: {
    text?: string;
    message_id?: string;
    voice?: string;
    mode?: 'live' | 'standard';
    stream?: boolean;
    turn_id?: string;
  }): Promise<{ audio_blob: Blob; content_type: string }> {
    return postSpeakText(
      {
        baseUrl: this.baseUrl,
        composeTimeoutSignal,
        createApiError: (status, detail, path) => new ApiRequestError(status, detail, path),
        voiceTimeoutMs: VOICE_HTTP_TIMEOUT_MS,
      },
      params
    );
  }

  async getAgentsRoom(): Promise<unknown> {
    return fetchAgentsRoom(this.domainRequest);
  }

  async renameConversation(conversationId: string, title: string): Promise<unknown> {
    return patchRenameConversation(this.domainRequest, conversationId, title);
  }

  async updateConversation(
    conversationId: string,
    patch: { title?: string; pinned?: boolean; archived?: boolean; project_id?: string | null }
  ): Promise<unknown> {
    return patchUpdateConversation(this.domainRequest, conversationId, patch);
  }

  async deleteConversation(
    conversationId: string,
    opts?: { force?: boolean }
  ): Promise<{ ok: boolean }> {
    return removeConversation(this.domainRequest, conversationId, opts);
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
    return fetchChatProjects(this.domainRequest, isDoorMissing, opts);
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
    return postCreateChatProject(this.domainRequest, isDoorMissing, input);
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
    return patchUpdateChatProject(this.domainRequest, isDoorMissing, projectId, patch);
  }

  async deleteChatProject(projectId: string): Promise<{
    ok: boolean;
    status: number;
    unsupported: boolean;
    deleted_id: string | null;
    unassigned_conversations: number;
    error?: string | null;
  }> {
    return removeChatProject(this.domainRequest, isDoorMissing, projectId);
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
    if (this.isAdminRouteLatched('tasks/active') || !this.canCallAdminRoutes()) {
      return [];
    }

    try {
      const raw = await this.request<unknown>('/v1/tasks/active', {
        method: 'GET',
        silent: opts?.silent,
      });
      return parseActiveTasksResponse(raw);
    } catch (err) {
      if (err instanceof ApiRequestError && err.status === 403) {
        this.latchAdminRouteForbidden('tasks/active');
      }
      return [];
    }
  }

  async activateConversation(conversationId: string): Promise<unknown> {
    return postActivateConversation(this.domainRequest, conversationId);
  }

  async getOrchestraRooms(): Promise<{
    status: number;
    ok: boolean;
    version: number;
    rooms: Array<Record<string, unknown>>;
    detail?: unknown;
    error?: string | null;
  }> {
    return fetchOrchestraRooms({
      baseUrl: this.baseUrl,
      composeTimeoutSignal,
      timeoutMs: DEFAULT_HTTP_TIMEOUT_MS,
    });
  }

  async getOrchestraSessionRooms(sessionId: string): Promise<{
    status: number;
    ok: boolean;
    version: number;
    in: Array<Record<string, unknown>>;
    detail?: unknown;
    error?: string | null;
  }> {
    return fetchOrchestraSessionRooms(
      {
        baseUrl: this.baseUrl,
        composeTimeoutSignal,
        timeoutMs: DEFAULT_HTTP_TIMEOUT_MS,
      },
      sessionId
    );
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
    return postActOrchestraRoom(
      {
        baseUrl: this.baseUrl,
        composeTimeoutSignal,
        timeoutMs: DEFAULT_HTTP_TIMEOUT_MS,
      },
      params
    );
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
    return fetchAuthSessions(this.domainRequest);
  }

  async revokeAuthSession(sessionId: string): Promise<{ ok: boolean; session_id: string; status?: string }> {
    return postRevokeAuthSession(this.domainRequest, sessionId);
  }

  async revokeOtherAuthSessions(): Promise<{ ok: boolean; revoked_count?: number }> {
    return postRevokeOtherAuthSessions(this.domainRequest);
  }

  // ─── Cloud Account-Synced BYOLLM (/v1/me/llm*) ───────────────────────────

  async getMyLlmConfig(): Promise<CloudByollmConfig> {
    return fetchMyLlmConfig(this.domainRequest);
  }

  async updateMyLlmConfig(payload: CloudByollmUpdatePayload): Promise<CloudByollmConfig> {
    return putMyLlmConfig(this.domainRequest, payload);
  }

  async deleteMyLlmProviderKey(
    provider: string
  ): Promise<{ ok: boolean; provider: string; config: CloudByollmConfig }> {
    return removeMyLlmProviderKey(this.domainRequest, provider);
  }

  async deleteMyLlmConfig(): Promise<{ ok: boolean; config: CloudByollmConfig }> {
    return removeMyLlmConfig(this.domainRequest);
  }

  async listMyLlmModels(params?: {
    provider?: string;
    slot?: string;
    refresh?: boolean;
  }): Promise<CloudByollmModelsResponse> {
    return fetchMyLlmModels(this.domainRequest, params);
  }

  async testMyLlm(payload: CloudByollmTestRequest): Promise<CloudByollmTestResponse> {
    return postTestMyLlm(this.domainRequest, payload);
  }

  async startOpenRouterOAuth(callbackUrl: string): Promise<OpenRouterOAuthStartResponse> {
    return postStartOpenRouterOAuth(this.domainRequest, callbackUrl);
  }

  async exchangeOpenRouterOAuth(
    code: string,
    state: string
  ): Promise<OpenRouterOAuthExchangeResponse> {
    return postExchangeOpenRouterOAuth(this.domainRequest, code, state);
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

  private get adminRouteGuard() {
    return {
      isAdminRouteLatched: (route: 'agencies' | 'roles') => this.isAdminRouteLatched(route),
      canCallAdminRoutes: () => this.canCallAdminRoutes(),
      latchAdminRouteForbidden: (route: 'agencies' | 'roles') => this.latchAdminRouteForbidden(route),
    };
  }

  async listShares(params?: {
    resource_type?: string;
    resource_id?: string;
    direction?: string;
    silent?: boolean;
  }) {
    return fetchShares(this.domainRequest, (e) => isDoorMissing(e as ApiRequestError), params);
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
  }) {
    return postCreateShare(this.domainRequest, (e) => isDoorMissing(e as ApiRequestError), input);
  }

  async updateShare(
    shareId: string,
    patch: {
      right?: string;
      constraints?: Record<string, unknown> | null;
      expires_at?: string | null;
    }
  ) {
    return patchUpdateShare(this.domainRequest, (e) => isDoorMissing(e as ApiRequestError), shareId, patch);
  }

  async deleteShare(shareId: string) {
    return removeShare(this.domainRequest, (e) => isDoorMissing(e as ApiRequestError), shareId);
  }

  async listAgencies(opts?: { silent?: boolean }): Promise<Array<Record<string, unknown>>> {
    return fetchAgencies(this.domainRequest, this.adminRouteGuard, opts);
  }

  async listRoles(opts?: { silent?: boolean }): Promise<Array<Record<string, unknown>>> {
    return fetchRoles(this.domainRequest, this.adminRouteGuard, opts);
  }
}

export const api = new ApiClient();
