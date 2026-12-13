/**
 * "Start an agent in a folder" lives in one place: Chats (ConversationsView.handleDeployAgentInPickedFolder).
 * Other screens ask for it here; Chats takes the request when it mounts or while it is open.
 */
const KEY = 'webbee.pendingDeployAgent';
export const DEPLOY_AGENT_EVENT = 'webbee-deploy-agent';

export function requestDeployAgent(): void {
  try {
    sessionStorage.setItem(KEY, '1');
  } catch {
    /* no storage: the event below still reaches an open Chats */
  }
  window.dispatchEvent(new CustomEvent(DEPLOY_AGENT_EVENT));
}

/** True once per request; clears it. */
export function takeDeployAgentRequest(): boolean {
  try {
    if (sessionStorage.getItem(KEY) !== '1') return false;
    sessionStorage.removeItem(KEY);
    return true;
  } catch {
    return false;
  }
}
