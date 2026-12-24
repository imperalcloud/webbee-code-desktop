import { afterEach, describe, expect, it, vi } from 'vitest';
import { setCurrentLocale } from '../../../lib/i18n';
import {
  api,
  computePkceChallenge,
  isLoginApprovalRequired,
  sha256BytesFallback,
} from '../../../lib/api';
import { signInErrorText } from '../LoginScreen';
import { isImperalHttpsUrl } from '../../../components/DevicePairingCard';

describe('sign-in safety', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });
  it('computes RFC 7636 S256 PKCE challenge even when crypto.subtle is unavailable', async () => {
    // RFC 7636 Appendix B test vector
    const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
    const expected = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';

    const fallbackHash = sha256BytesFallback(new TextEncoder().encode(verifier));
    const fallbackB64 = btoa(String.fromCharCode(...fallbackHash))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
    expect(fallbackB64).toBe(expected);
    expect(await computePkceChallenge(verifier)).toBe(expected);

    const origCrypto = globalThis.crypto;
    Object.defineProperty(globalThis, 'crypto', {
      value: { getRandomValues: origCrypto.getRandomValues.bind(origCrypto), subtle: undefined },
      configurable: true,
    });
    try {
      expect(await computePkceChallenge(verifier)).toBe(expected);
    } finally {
      Object.defineProperty(globalThis, 'crypto', { value: origCrypto, configurable: true });
    }
  });

  it('the QR link only leads to imperal.io over https', () => {
    expect(isImperalHttpsUrl('https://panel.imperal.io/device?code=AB')).toBe(true);
    expect(isImperalHttpsUrl('https://imperal.io/x')).toBe(true);
    expect(isImperalHttpsUrl('http://panel.imperal.io/device')).toBe(false);
    expect(isImperalHttpsUrl('https://imperal.io.evil.com/device')).toBe(false);
    expect(isImperalHttpsUrl('https://evilimperal.io/device')).toBe(false);
    expect(isImperalHttpsUrl('javascript:alert(1)')).toBe(false);
    expect(isImperalHttpsUrl('')).toBe(false);
  });
  it('failures read as plain words, never a raw status line', () => {
    setCurrentLocale('ru'); expect(signInErrorText(new Error('API Error [401]: invalid credentials'))).toBe('Неверная почта или пароль.');
    setCurrentLocale('en'); expect(signInErrorText(new Error('API Error [429]: too many'))).toMatch(/Too many attempts/);
    setCurrentLocale('ru'); expect(signInErrorText(new Error('Failed to fetch'))).toMatch(/Нет связи/);
    setCurrentLocale('en'); expect(signInErrorText(new Error('API Error [502]'))).toMatch(/not answering/);
    setCurrentLocale('ru'); expect(signInErrorText(new Error('weird'))).not.toMatch(/weird/);
  });

  it('maps Rust gateway proxy transport, TLS, DNS, and proxy errors to connection guidance', () => {
    setCurrentLocale('ru');
    expect(
      signInErrorText(new Error('Gateway transport error: TRANSIENT: Gateway request failed: error sending request: certificate verify failed'))
    ).toMatch(/Нет связи/);
    expect(
      signInErrorText(new Error('TRANSIENT: dns error: failed to lookup address'))
    ).toMatch(/Нет связи/);
    setCurrentLocale('en');
    expect(
      signInErrorText(new Error('Gateway transport error: proxy connect refused'))
    ).toMatch(/No connection/i);
  });

  it('returns LoginApprovalRequiredResponse on HTTP 202 approval_required and AuthTokenResponse on HTTP 200', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          approval_required: true,
          status: 'approval_required',
          approval_token: 'appr_tok_123',
          user_code: 'ABCD-1234',
          request_id: 'req_1',
          expires_in: 300,
          interval: 3,
          active_sessions: 2,
          message: 'Approve on another device',
        }),
        { status: 202, headers: { 'Content-Type': 'application/json' } }
      )
    );

    const res202 = await api.loginPassword('user@example.com', 'secret');
    expect(isLoginApprovalRequired(res202)).toBe(true);
    if (isLoginApprovalRequired(res202)) {
      expect(res202.approval_token).toBe('appr_tok_123');
      expect(res202.user_code).toBe('ABCD-1234');
      expect(res202.interval).toBe(3);
      expect(res202.expires_in).toBe(300);
      expect(res202.active_sessions).toBe(2);
    }

    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          access_token: 'acc_direct',
          refresh_token: 'ref_direct',
          expires_in: 3600,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    const res200 = await api.loginPassword('user@example.com', 'secret');
    expect(isLoginApprovalRequired(res200)).toBe(false);
    if (!isLoginApprovalRequired(res200)) {
      expect(res200.access_token).toBe('acc_direct');
      expect(res200.refresh_token).toBe('ref_direct');
    }
  });

  it('polls POST /v1/auth/login/poll through pending -> approved, denied, and expired states', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    // 1. pending (200 { status: "pending" })
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ status: 'pending' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );
    const pendingRes = await api.pollLoginApproval('appr_tok_123');
    expect(pendingRes).toEqual({ status: 'pending', pending: true });
    expect(fetchSpy).toHaveBeenLastCalledWith(
      expect.stringMatching(/\/v1\/auth\/login\/poll$/),
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ approval_token: 'appr_tok_123' }),
      })
    );

    // 2. pending (400 authorization_pending)
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ detail: { error: 'authorization_pending' } }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      })
    );
    const pendingErrRes = await api.pollLoginApproval('appr_tok_123');
    expect(pendingErrRes).toEqual({ status: 'pending', pending: true, error: 'authorization_pending' });

    // 3. approved (200 with tokens)
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          access_token: 'acc_approved',
          refresh_token: 'ref_approved',
          expires_in: 1800,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );
    const approvedRes = await api.pollLoginApproval('appr_tok_123');
    expect(approvedRes.status).toBe('approved');
    expect(approvedRes.pending).toBe(false);
    expect(approvedRes.tokens?.access_token).toBe('acc_approved');
    expect(approvedRes.tokens?.refresh_token).toBe('ref_approved');

    // 4. denied (403)
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ detail: 'denied' }), {
        status: 403,
        headers: { 'Content-Type': 'application/json' },
      })
    );
    const deniedRes = await api.pollLoginApproval('appr_tok_123');
    expect(deniedRes).toEqual({ status: 'denied', pending: false, error: 'access_denied' });

    // 5. expired (410)
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ detail: 'expired' }), {
        status: 410,
        headers: { 'Content-Type': 'application/json' },
      })
    );
    const expiredRes = await api.pollLoginApproval('appr_tok_123');
    expect(expiredRes).toEqual({ status: 'expired', pending: false, error: 'expired_token' });
  });
});
