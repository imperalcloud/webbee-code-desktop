/**
 * "Open this agent" from any screen (owner 12-14: clicking an agent in Chats only opened the Agents room - it was not
 * clear whom you clicked). The Agents room takes the request when it mounts or while it is open, selects that agent
 * and shows its card (what it waits for, the answer, its id).
 */
const KEY = 'webbee.pendingOpenAgent';
export const OPEN_AGENT_EVENT = 'webbee-open-agent';

export function requestOpenAgent(agentId: string): void {
  try {
    sessionStorage.setItem(KEY, agentId);
  } catch {
    /* no storage: the event still reaches an open Agents room */
  }
  window.dispatchEvent(new CustomEvent(OPEN_AGENT_EVENT, { detail: agentId }));
}

/** The pending agent id once; clears it. */
export function takeOpenAgentRequest(): string | null {
  try {
    const id = sessionStorage.getItem(KEY);
    if (id) sessionStorage.removeItem(KEY);
    return id || null;
  } catch {
    return null;
  }
}
