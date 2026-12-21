import { useCallback, useEffect, useState } from 'react';
import { invokeCommand, isTauriEnvironment, listenEvent } from './bridge';

/**
 * The agent's tools (owner 12-14, 12-21): the terminal's own executor (webbee) with imperal-mcp and imperal-sdk,
 * installed and updated by the app itself, each from a release proven to come from our own repository. One state for
 * every place that shows it - the agent's window, Settings "About", the MCP tab - and one button that forces the
 * update. A new set is taken in at the agent's next step, without restarting the app.
 */
export type AgentToolsPhase = 'installing' | 'updating' | 'ready' | 'failed' | 'absent';

export interface AgentToolsState {
  state: AgentToolsPhase;
  /** webbee's version (kept for older readers) */
  version: string;
  /** package -> version, what the running set really holds */
  versions: Record<string, string>;
  /** the packages of the agent tools in their order, with their versions - the app names them, this window does not */
  packages: { name: string; version: string }[];
  /** the version of the app's own imperal-mcp ("" while none is installed) */
  own_mcp_version: string;
  updating: boolean;
  last_error: string;
  installed: boolean;
}

export function useAgentTools() {
  const [st, setSt] = useState<AgentToolsState | null>(null);
  const [pressed, setPressed] = useState(false);

  useEffect(() => {
    if (!isTauriEnvironment()) return;
    let on = true;
    void invokeCommand<AgentToolsState>('agent_tools_status')
      .then((v) => on && setSt(v))
      .catch(() => undefined);
    // the app says every change itself: the start and the end of an install, the new versions, a failure
    const un = listenEvent<AgentToolsState>('agent-tools-state', (v) => on && setSt(v));
    return () => {
      on = false;
      void un.then((f) => f());
    };
  }, []);

  const update = useCallback(async (): Promise<AgentToolsState | null> => {
    setPressed(true);
    try {
      const next = await invokeCommand<AgentToolsState>('agent_tools_update');
      setSt(next);
      return next;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      let fallback: AgentToolsState | null = null;
      setSt((prev) => {
        fallback = prev
          ? { ...prev, updating: false, state: 'failed', last_error: prev.last_error || msg }
          : {
              state: 'failed',
              version: '',
              versions: {},
              packages: [],
              own_mcp_version: '',
              updating: false,
              last_error: msg,
              installed: false,
            };
        return fallback;
      });
      return fallback;
    } finally {
      setPressed(false);
    }
  }, []);

  const updating = pressed || Boolean(st?.updating);
  return { st, updating, update };
}
