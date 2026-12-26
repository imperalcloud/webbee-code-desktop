import React, { useMemo } from 'react';
import type { BellSource } from '@imperal/ui-kit/shell';
import {
  CHAT_COLUMN,
  DecisionCard,
  FeedSection,
  HomeSectionLabel,
  SpendSection,
  WebbeeAvatar,
  countFailedAutomations,
  hiveStatusLine,
  homeGreeting,
  homeSummaryParts,
  useBellFeed,
  type ConfirmationGate,
  type DecisionRequestOptions,
  type GateDecision,
  type HomeOpenTarget,
  type HomeSpend,
  type Resident,
} from '@imperal/ui-kit/work';
import {
  HomeActiveAgentsSection,
  type HomeActiveAgentCardModel,
} from './HomeActiveAgentsSection';
import { tx } from '../lib/i18n';

export interface DesktopHomeScreenProps {
  userName: string;
  greetingName?: string;
  residents: Resident[];
  activeAgentCards: HomeActiveAgentCardModel[];
  gates: ConfirmationGate[];
  busyGateId?: string | null;
  canReleaseHere?: boolean;
  spend?: HomeSpend | null;
  feed?: BellSource;
  onDecide?: (
    confirmationId: string,
    decision: GateDecision,
    options?: DecisionRequestOptions
  ) => Promise<{
    ok: boolean;
    panelOnly?: boolean;
    alreadyResolved?: boolean;
    error?: string;
  }>;
  onOpenTarget?: (target: HomeOpenTarget) => void;
  onOpenAgentCard: (card: HomeActiveAgentCardModel) => void;
  onReplyLocalAgent?: (localSessionId: string, text: string) => Promise<void> | void;
  onRespondLocalConfirm?: (localSessionId: string, reply: 'yes' | 'no') => Promise<void> | void;
  onAfterAgentAction?: () => void;
}

/**
 * Canonical Desktop Home Screen built strictly from @imperal/ui-kit/work primitives,
 * placing the live HomeActiveAgentsSection directly beneath the Billing SpendSection.
 */
export const DesktopHomeScreen: React.FC<DesktopHomeScreenProps> = ({
  userName,
  greetingName,
  residents,
  activeAgentCards,
  gates,
  busyGateId = null,
  canReleaseHere = false,
  spend,
  feed,
  onDecide,
  onOpenTarget,
  onOpenAgentCard,
  onReplyLocalAgent,
  onRespondLocalConfirm,
  onAfterAgentAction,
}) => {
  const bellFeed = useBellFeed(feed);
  const now = useMemo(() => new Date(), []);

  // Gates already represented inside an Active Agent card do not duplicate below it
  const handledGateIds = useMemo(() => {
    const ids = new Set<string>();
    for (const card of activeAgentCards) {
      const cid = card.pendingQuestion?.pendingGate?.confirmation_id;
      if (cid) ids.add(cid);
    }
    return ids;
  }, [activeAgentCards]);

  const remainingGates = useMemo(
    () => gates.filter((g) => !handledGateIds.has(g.confirmation_id)),
    [gates, handledGateIds]
  );

  const webbeeWorking = residents.some((r) => r.kind === 'webbee' && r.state === 'work');
  const waitingAgentsCount = activeAgentCards.filter((c) => c.state === 'wait').length;
  const totalWaiting = remainingGates.length + waitingAgentsCount;
  const failedAutos = feed ? countFailedAutomations(bellFeed.items, bellFeed.unseen) : 0;
  const summaryFromParts = homeSummaryParts(totalWaiting, failedAutos);
  const summaryLine =
    summaryFromParts ?? hiveStatusLine(residents, remainingGates.length);

  return (
    <div
      data-testid="hive-home"
      className={`${CHAT_COLUMN} px-3 sm:px-4 py-6 sm:py-10 flex flex-col gap-6`}
    >
      <div className="flex flex-col items-center text-center gap-2.5">
        <div
          className={`ws-home-avatar-ring ${webbeeWorking ? 'is-working' : ''}`}
        >
          <WebbeeAvatar size="lg" pulsing={webbeeWorking} />
        </div>
        <div className="ws-home-greeting text-body">
          {homeGreeting(greetingName ?? userName, now)}
        </div>
        <div className="ws-home-summary text-muted">{summaryLine}</div>
      </div>

      {spend !== undefined && <SpendSection spend={spend} />}

      <HomeActiveAgentsSection
        cards={activeAgentCards}
        busyGateId={busyGateId}
        canReleaseHere={canReleaseHere}
        onOpenCard={onOpenAgentCard}
        onReplyLocal={onReplyLocalAgent}
        onRespondLocalConfirm={onRespondLocalConfirm}
        onDecideConfirmation={onDecide}
        onAfterAction={onAfterAgentAction}
      />

      {remainingGates.length > 0 && (
        <div data-testid="hive-waiting" className="flex flex-col gap-2">
          <HomeSectionLabel>
            {tx('hiveHome.waiting_for_you')} · {remainingGates.length}
          </HomeSectionLabel>
          {remainingGates.map((gate) => (
            <DecisionCard
              key={gate.confirmation_id}
              gate={gate}
              busy={busyGateId === gate.confirmation_id}
              onDecide={onDecide}
              size="large"
              canReleaseHere={canReleaseHere}
            />
          ))}
        </div>
      )}

      {feed && <FeedSection feed={bellFeed} now={now} onOpenTarget={onOpenTarget} />}
    </div>
  );
};
