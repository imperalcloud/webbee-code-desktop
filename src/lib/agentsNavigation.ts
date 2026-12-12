/**
 * Open the Agents page with one agent or one room already chosen (owner 12-12: a card in Sessions & Agents must
 * land on that agent / that room, the same from every place). The page takes the request now if it is mounted,
 * else on mount - the same pattern as opening a chat project.
 */
export const OPEN_AGENTS_TARGET_EVENT = 'imperal:open-agents-target';

export type AgentsTarget = { kind: 'agent'; id: string } | { kind: 'room'; id: string };

let pending: AgentsTarget | null = null;

export function requestOpenAgentsTarget(target: AgentsTarget): void {
  pending = target;
  try {
    window.dispatchEvent?.(new CustomEvent(OPEN_AGENTS_TARGET_EVENT, { detail: target }));
  } catch {
    // outside the app (tests)
  }
}

export function takePendingAgentsTarget(): AgentsTarget | null {
  const t = pending;
  pending = null;
  return t;
}
