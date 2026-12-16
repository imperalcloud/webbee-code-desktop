import { describe, expect, it } from 'vitest';
import { setCurrentLocale } from '../i18n';
import { normalizeBellNotification } from '../api';
import { relativeTime } from '../../components/NotificationBell';

describe('notification bell (panel parity, owner 12-12)', () => {
  it('reads a panel record with its chips; drops empty ones', () => {
    const n = normalizeBellNotification({
      user_id: 'imp_u_x',
      message: 'Automation finished',
      channel: 'default',
      extension_id: 'automations',
      timestamp: '2026-12-12T20:00:00Z',
      meta: { chips: [{ label: '42 cr', kind: 'credits', value: 42 }, { kind: 'x' }], status: 'ok' },
    });
    expect(n).toEqual({
      message: 'Automation finished',
      timestamp: '2026-12-12T20:00:00Z',
      extension_id: 'automations',
      channel: 'default',
      chips: [{ label: '42 cr', kind: 'credits', value: 42 }],
      status: 'ok',
    });
    expect(normalizeBellNotification({ message: '  ' })).toBeNull();
    expect(normalizeBellNotification(null)).toBeNull();
  });

  it('says the time plainly', () => {
    const now = Date.parse('2026-12-12T20:10:00Z');
    setCurrentLocale('en'); expect(relativeTime('2026-12-12T20:09:40Z', now)).toBe('just now');
    setCurrentLocale('ru'); expect(relativeTime('2026-12-12T20:05:00Z', now)).toBe('5 мин назад');
    setCurrentLocale('en'); expect(relativeTime('2026-12-12T18:10:00Z', now)).toBe('2 h ago');
  });
});
