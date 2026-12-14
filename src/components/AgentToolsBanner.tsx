import React, { useEffect, useState } from 'react';
import { Loader2, RotateCcw } from 'lucide-react';
import { invokeCommand, isTauriEnvironment, listenEvent } from '../lib/bridge';

interface ToolsState {
  state: 'installing' | 'ready' | 'failed' | 'absent';
  version: string;
  last_error: string;
}

/**
 * The agent's tools being set up, in the agent's window (owner 12-14): the first install takes a minute or two and
 * the agent waits for it - said here; a failure says why, with Retry. Nothing shows while the tools are ready.
 */
export const AgentToolsBanner: React.FC<{ isRu: boolean }> = ({ isRu }) => {
  const [st, setSt] = useState<ToolsState | null>(null);
  useEffect(() => {
    if (!isTauriEnvironment()) return;
    let on = true;
    void invokeCommand<ToolsState>('agent_tools_status').then((v) => on && setSt(v)).catch(() => undefined);
    const un = listenEvent<ToolsState>('agent-tools-state', (v) => on && setSt(v));
    return () => {
      on = false;
      void un.then((f) => f());
    };
  }, []);
  if (!st || st.state === 'ready' || st.state === 'absent') return null;
  if (st.state === 'installing') {
    return (
      <div data-testid="agent-tools-installing" className="mx-3 mt-2 flex items-center gap-2 rounded-xl border border-hair bg-panel px-3 py-2 text-xs text-muted">
        <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />
        {isRu
          ? 'Ставлю инструменты агента - это 1-2 минуты в первый раз, агент начнёт сразу после'
          : "Setting up the agent's tools - a minute or two the first time; the agent starts right after"}
      </div>
    );
  }
  return (
    <div data-testid="agent-tools-failed" className="mx-3 mt-2 flex items-center gap-2 rounded-xl border border-[var(--imp-color-danger)]/40 bg-[var(--imp-color-danger)]/10 px-3 py-2 text-xs">
      <span className="flex-1 min-w-0 text-body">
        {isRu ? 'Инструменты агента не поставились: ' : "The agent's tools did not install: "}
        <span className="text-muted break-words">{st.last_error}</span>
      </span>
      <button
        type="button"
        onClick={() => void invokeCommand<ToolsState>('agent_tools_update').then(setSt).catch(() => undefined)}
        className="inline-flex items-center gap-1 rounded-lg border border-hair bg-app px-2 py-1 text-xs font-medium text-body hover:border-[var(--imp-color-primary)] shrink-0"
      >
        <RotateCcw className="h-3 w-3" />
        {isRu ? 'Повторить' : 'Retry'}
      </button>
    </div>
  );
};
