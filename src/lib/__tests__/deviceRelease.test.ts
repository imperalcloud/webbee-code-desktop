import { describe, it, expect } from 'vitest';
import { setCurrentLocale } from '../i18n';
import { DeviceKeyPendingError, isPendingApproval } from '../deviceRelease';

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
