/**
 * "Open this agent" from any screen (owner 12-14: clicking an agent in Chats only opened the Agents room - it was not
 * clear whom you clicked). The Agents room takes the request when it mounts or while it is open, selects that agent
 * and shows its card (what it waits for, the answer, its id).
 */
const KEY = 'webbee.pendingOpenAgent';
export const OPEN_AGENT_EVENT = 'webbee-open-agent';

const CHAT_KEY = 'webbee.pendingOpenAgentChat';
export const OPEN_AGENT_CHAT_EVENT = 'webbee-open-agent-chat';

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

/**
 * Open a live agent's own session/chat from the OS tray, Activity Hub, or sidebar:
 * ConversationsView opens a matching local agent tab or cloud conversation first,
 * falling back to the Agents Room with the agent selected when no chat thread exists.
 */
export function requestOpenAgentChat(agentId: string): void {
  const id = (agentId || '').trim();
  if (!id) return;
  try {
    sessionStorage.setItem(CHAT_KEY, id);
  } catch {
    /* no storage */
  }
  try {
    window.dispatchEvent(new CustomEvent(OPEN_AGENT_CHAT_EVENT, { detail: id }));
  } catch {
    /* outside browser */
  }
}

export function takeOpenAgentChatRequest(): string | null {
  try {
    const id = sessionStorage.getItem(CHAT_KEY);
    if (id) sessionStorage.removeItem(CHAT_KEY);
    return id || null;
  } catch {
    return null;
  }
}
