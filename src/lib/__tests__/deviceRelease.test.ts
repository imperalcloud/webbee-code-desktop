import { describe, it, expect } from 'vitest';
import { setCurrentLocale } from '../i18n';
import {
  buildDeviceKeyRegisterBody,
  DeviceKeyPendingError,
  isPendingApproval,
  normalizeDeviceKeyName,
} from '../deviceRelease';

describe('device key registration payload (gateway RegisterIn extra=forbid)', () => {
  it('emits strictly the 5 RegisterIn keys with no forbidden PQ extra fields', () => {
    const body = buildDeviceKeyRegisterBody({
      public_key: 'A'.repeat(120),
      key_kind: 'keychain',
      challenge: 'challenge_token_1234567890_abcdef123456',
      proof: 'B'.repeat(96),
      device_name: 'Valentin MacBook Pro',
    });
    expect(Object.keys(body).sort()).toEqual([
      'challenge',
      'device_name',
      'key_kind',
      'proof',
      'public_key',
    ]);
    expect(body.device_name).toBe('Valentin MacBook Pro');
  });

  it('normalizes missing, control-char, or oversized device_name to gateway pattern', () => {
    expect(normalizeDeviceKeyName(undefined)).toBe('Webbee Desktop');
    expect(normalizeDeviceKeyName('   \n\t  ')).toBe('Webbee Desktop');
    expect(normalizeDeviceKeyName('My\x00Mac\x1fPro\x7f')).toBe('MyMacPro');
    expect(normalizeDeviceKeyName('X'.repeat(150)).length).toBe(100);
  });
});

describe('device key waiting for approval (gateway 202 needs_approval)', () => {
  it('reads every form of the waiting answer', () => {
    expect(isPendingApproval({ status: 'needs_approval', pending_id: 'p1' })).toBe(true);
    expect(isPendingApproval({ needs_approval: true })).toBe(true);
    expect(isPendingApproval({ status: 'pending' })).toBe(true);
    expect(isPendingApproval({ status: 'ok' })).toBe(false);
    expect(isPendingApproval(null)).toBe(false);
  });

  it('tells the person where to approve this Mac', () => {
    setCurrentLocale('ru'); expect(new DeviceKeyPendingError().message).toContain('Настройки → Безопасность');
    setCurrentLocale('en'); expect(new DeviceKeyPendingError().message).toContain('Settings → Security');
  });
});
