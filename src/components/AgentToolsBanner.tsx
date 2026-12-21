import React from 'react';
import { Loader2, RotateCcw } from 'lucide-react';
import { tx } from '../lib/i18n';
import { useAgentTools } from '../lib/agentTools';
import { Button } from '@imperal/ui-kit/controls';

/**
 * The agent's tools being set up, in the agent's window (owner 12-14): the first install takes a minute or two and
 * the agent waits for it - said here; a failure says why, with Retry. Nothing shows while the tools are ready, and
 * nothing while a newer set is built beside working tools (`updating`: the agent waits for nothing).
 */
export const AgentToolsBanner: React.FC = () => {
  const { st, update } = useAgentTools();
  if (!st || (st.state !== 'installing' && st.state !== 'failed')) return null;
  if (st.state === 'installing') {
    return (
      <div data-testid="agent-tools-installing" className="mx-3 mt-2 flex items-center gap-2 surface border px-3 py-2 text-xs text-muted">
        <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />
        {tx('agentToolsBanner.setting_up_the_agent_s')}
      </div>
    );
  }
  return (
    <div data-testid="agent-tools-failed" className="mx-3 mt-2 flex items-center gap-2 notice notice-danger px-3 py-2 text-xs">
      <span className="flex-1 min-w-0 text-body">
        {tx('agentToolsBanner.the_agent_s_tools_did')}
        <span className="text-muted break-words">{st.last_error}</span>
      </span>
      <Button onClick={() => void update()} size="xs" className="shrink-0">
        <RotateCcw className="h-3 w-3" />
        {tx('agentToolsBanner.retry')}
      </Button>
    </div>
  );
};
