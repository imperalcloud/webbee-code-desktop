import { describe, expect, it } from 'vitest';
import { isLiveConfirmation } from '../../features/verification/liveConfirmations';
import type { ConfirmationGate } from '../../features/verification/types';

const gate = (over: Partial<ConfirmationGate>): ConfirmationGate =>
  ({ confirmation_id: 'c', action: 'x', user_id: 'u', status: 'pending', requires_panel_release: false, human_only: false, ...over }) as ConfirmationGate;

describe('a confirmation waiting for the person (one rule for tray, header, Security Center)', () => {
  const now = Date.parse('2026-12-13T00:00:00Z');
  it('counts open, unexpired gates only', () => {
    expect(isLiveConfirmation(gate({}), now)).toBe(true);
    expect(isLiveConfirmation(gate({ status: 'awaiting' }), now)).toBe(true);
    expect(isLiveConfirmation(gate({ status: 'approved' }), now)).toBe(false);
    expect(isLiveConfirmation(gate({ created_at: (now - 600_000) / 1000, ttl: 300 }), now)).toBe(false);
    expect(isLiveConfirmation(gate({ created_at: now - 100_000, ttl: 300 }), now)).toBe(true);
    expect(isLiveConfirmation(gate({ created_at: '2026-12-12T23:00:00Z', ttl: 60 }), now)).toBe(false);
  });
});
