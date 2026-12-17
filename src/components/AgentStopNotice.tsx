import React from 'react';
import { CircleStop, Wallet } from 'lucide-react';
import { ANSWER_COLUMN, AVATAR_GUTTER } from '@imperal/ui-kit/work';
import { tx } from '../lib/i18n';
import { Button } from '@imperal/ui-kit/controls';

/**
 * Why the agent's turn stopped, in words and with what to do (kernel c1a1df6b sends final.stop_reason + code; the
 * words are chosen by the code, never guessed from the text - owner: no regex for meaning).
 */
export const AgentStopNotice: React.FC<{
  reason: string;
  words: string;
  canContinue: boolean;
  onTopUp: () => void;
  onContinue: () => void;
  /** the gateway's own words when it refused to start (detail.message) */
  gatewayWords?: string;
}> = ({ reason, words, canContinue, onTopUp, onContinue, gatewayWords }) => {
  if (reason === 'user_stop') {
    return (
      <div className="px-10 text-2xs text-subtle" data-testid="agent-stop-user">
        {tx('agentStopNotice.stopped_by_you')}
      </div>
    );
  }
  const credits = reason === 'credits_exhausted';
  const title = credits
    ? tx('agentStopNotice.out_of_credits_the_agent')
    : reason === 'spend_limit'
      ? tx('agentStopNotice.this_turn_reached_its_spending')
      : reason === 'account_deactivated'
        ? tx('agentStopNotice.the_account_is_deactivated_work')
        : tx('agentStopNotice.work_stopped');
  const hint = credits
    ? tx('agentStopNotice.top_up_then_press_continue')
    : reason === 'spend_limit'
      ? tx('agentStopNotice.press_continue_to_give_it')
      : '';
  return (
    <div className="flex justify-start" data-testid={`agent-stop-${reason}`}>
      <div className={AVATAR_GUTTER} aria-hidden="true" />
      <div className={`${ANSWER_COLUMN} rounded-2xl rounded-bl-sm border border-warning/35 bg-warning/[0.06] px-3.5 py-2.5`}>
        <div className="flex items-center gap-1.5 text-[13px] font-semibold text-body">
          {credits ? <Wallet className="h-3.5 w-3.5 text-warning shrink-0" /> : <CircleStop className="h-3.5 w-3.5 text-warning shrink-0" />}
          {title}
        </div>
        {/* a refused start carries the gateway's own words (owner 12-18: 402 insufficient_credits): shown as given */}
        {gatewayWords && <div className="mt-1 text-xs text-muted whitespace-pre-wrap">{gatewayWords}</div>}
        {hint && <div className="mt-1 text-xs text-muted">{hint}</div>}
        {!hint && !gatewayWords && words && <div className="mt-1 text-xs text-muted whitespace-pre-wrap">{words}</div>}
        {(credits || reason === 'spend_limit') && (
          <div className="mt-2 flex items-center gap-2">
            {credits && (
              <Button variant="primary"
                onClick={onTopUp}
                size="xs" className="border"
              >
                {tx('agentStopNotice.top_up')}
              </Button>
            )}
            <Button
              disabled={!canContinue}
              onClick={onContinue}
              size="xs"
            >
              {tx('agentStopNotice.continue')}
            </Button>
          </div>
        )}
      </div>
    </div>
  );
};
