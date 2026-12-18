import { describe, expect, it } from 'vitest';
import { setCurrentLocale } from '../i18n';
import { normalizeBellNotification } from '../api';
import { relativeTime } from '@imperal/ui-kit/shell';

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

  it('reads the one bell record (gateway c98d61a, owner 12-18): title and body, kind, target app, its own chips', () => {
    const n = normalizeBellNotification({
      id: 'n1',
      kind: 'automation',
      title: 'Morning summary is ready',
      body: '3 things need you',
      seq: 41,
      target: { app_id: 'automations', rule_id: 7 },
      chips: [{ label: '12 cr', kind: 'credits', value: 12 }],
      status: 'ok',
      created_at: '2026-12-18T06:10:00Z',
      seen_at: null,
      // the old fields still sent for one release must not win over the new ones
      message: 'old text',
    });
    expect(n).toEqual({
      // the home feed's card (kit 0.14.0)
      seq: 41,
      id: 'n1',
      kind: 'automation',
      title: 'Morning summary is ready',
      body: '3 things need you',
      target: { app_id: 'automations', rule_id: 7 },
      seen: false,
      message: 'Morning summary is ready - 3 things need you',
      timestamp: '2026-12-18T06:10:00Z',
      extension_id: 'automations',
      channel: 'automation',
      chips: [{ label: '12 cr', kind: 'credits', value: 12 }],
      status: 'ok',
    });
    expect(normalizeBellNotification({ kind: 'share', title: 'Ignat shared a project' })?.message).toBe('Ignat shared a project');
  });

  it('says the time plainly', () => {
    const now = Date.parse('2026-12-12T20:10:00Z');
    setCurrentLocale('en'); expect(relativeTime('2026-12-12T20:09:40Z', now)).toBe('just now');
    setCurrentLocale('ru'); expect(relativeTime('2026-12-12T20:05:00Z', now)).toBe('5 мин назад');
    setCurrentLocale('en'); expect(relativeTime('2026-12-12T18:10:00Z', now)).toBe('2 h ago');
  });
});
