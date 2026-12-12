import type { ConfirmationGate } from './types';

const OPEN_STATES = new Set(['pending', 'active', 'open', 'awaiting']);

/**
 * One rule for "a confirmation waiting for the person" (owner 12-12: the tray lock was yellow with nothing to see):
 * an open status AND not past its time - a gate whose ttl ran out can no longer be decided and must not count, in
 * the tray, the header badge or the Security Center list alike.
 */
export function isLiveConfirmation(g: ConfirmationGate, nowMs: number = Date.now()): boolean {
  const st = (g.status || 'pending').toLowerCase();
  if (!OPEN_STATES.has(st)) return false;
  if (typeof g.ttl === 'number' && g.ttl > 0 && g.created_at != null) {
    const created =
      typeof g.created_at === 'number'
        ? g.created_at > 1e12
          ? g.created_at
          : g.created_at * 1000
        : Date.parse(String(g.created_at));
    if (Number.isFinite(created) && created + g.ttl * 1000 < nowMs) return false;
  }
  return true;
}
