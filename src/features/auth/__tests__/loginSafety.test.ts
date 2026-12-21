import { describe, expect, it } from 'vitest';
import { setCurrentLocale } from '../../../lib/i18n';
import { computePkceChallenge, sha256BytesFallback } from '../../../lib/api';
import { signInErrorText } from '../LoginScreen';
import { isImperalHttpsUrl } from '../../../components/DevicePairingCard';

describe('sign-in safety', () => {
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
});
