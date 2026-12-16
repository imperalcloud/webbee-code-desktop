import { describe, expect, it } from 'vitest';
import { setCurrentLocale } from '../../../lib/i18n';
import { signInErrorText } from '../LoginScreen';
import { isImperalHttpsUrl } from '../../../components/DevicePairingCard';

describe('sign-in safety', () => {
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
});
