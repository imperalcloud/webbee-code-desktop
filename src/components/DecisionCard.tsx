import React, { useState } from 'react';
import { Fingerprint } from 'lucide-react';
import { needsDeviceRelease } from '../lib/gateRules';
import type { ConfirmationGate, DecisionRequestOptions, GateDecision } from '../features/verification/types';
import { tx } from '../lib/i18n';

export function gateOptions(gate: ConfirmationGate): string[] {
  const p = (gate.params ?? {}) as Record<string, unknown>;
  const raw = p.options ?? p.choices ?? p.answers ?? p.suggestions;
  if (!Array.isArray(raw)) return [];
  return raw
    .map((o) => (typeof o === 'string' ? o : o && typeof o === 'object' ? String((o as Record<string, unknown>).label ?? (o as Record<string, unknown>).text ?? (o as Record<string, unknown>).value ?? '') : ''))
    .map((t) => t.trim())
    .filter(Boolean)
    .slice(0, 6);
}

type Decide = (
  confirmationId: string,
  decision: GateDecision,
  options?: DecisionRequestOptions
) => Promise<{ ok: boolean; panelOnly?: boolean; alreadyResolved?: boolean; error?: string }>;

/**
 * One "needs your yes" card (owner 12-14: one logic everywhere): the top bar's hub and the home both draw a pending
 * decision with this, and both send it through the same decideConfirmation (/v1/confirmations/{id}/decide).
 */
export const DecisionCard: React.FC<{
  gate: ConfirmationGate;
  busy?: boolean;
  onDecide?: Decide;
  onOpenPendingControl?: () => void;
  size?: 'compact' | 'large';
  /** this device can release a person-only decision itself (the host knows: Touch ID on the Mac app) */
  canReleaseHere?: boolean;
}> = ({ gate, busy = false, onDecide, onOpenPendingControl, size = 'compact', canReleaseHere = false }) => {
  const [draft, setDraft] = useState('');
  const [feedback, setFeedback] = useState('');
  const decide = async (decision: 'approve' | 'reject' | 'answer', answerOverride?: string) => {
    if (!onDecide) return;
    const answerText = (answerOverride ?? draft).trim();
    if (decision === 'answer' && !answerText) return;
    const res = await onDecide(gate.confirmation_id, decision, {
      actionId: gate.action_id,
      answer: decision === 'answer' ? answerText : undefined,
    });
    if (res.alreadyResolved) setFeedback(tx('decisionCard.already_decided_on_another_device'));
    else if (res.panelOnly)
      setFeedback(
        canReleaseHere
          ? tx('decisionCard.the_cloud_does_not_take')
          : tx('decisionCard.this_is_allowed_only_in')
      );
    else if (!res.ok && res.error) setFeedback(res.error || 'Error');
    else setDraft('');
  };
  const isQuestionGate = gate.kind === 'question' || gate.kind === 'answer' || gate.kind === 'input';
  return (
    <div
        data-testid={`sessions-hub-decision-card-${gate.confirmation_id}`}
        data-size={size}
        className="rounded-[var(--imp-radius-md)] border border-warning/40 bg-warning/8 px-3 py-2 flex flex-col gap-1.5"
      >
        <div className="flex items-start justify-between gap-2 min-w-0">
          <div className="min-w-0 flex-1">
            <div className="text-xs font-semibold text-body truncate">
              {gate.action}
            </div>
            {gate.summary && (
              <div className="text-2xs text-muted line-clamp-2 mt-0.5">
                {gate.summary}
              </div>
            )}
          </div>
          {gate.app_id && (
            <span className="shrink-0 surface border px-1.5 py-0.5 text-2xs font-mono text-muted">
              {gate.app_id}
            </span>
          )}
        </div>

        {feedback && (
          <div className="text-2xs text-warning">
            {feedback}
          </div>
        )}

        {gate.human_only && gate.requires_panel_release && !canReleaseHere ? (
          <div className="flex items-center justify-between gap-2">
            <span className="text-2xs text-muted">
              {tx('decisionCard.web_panel_release_required')}
            </span>
            {onOpenPendingControl && (
              <button
                type="button"
                onClick={onOpenPendingControl}
                className="px-2 py-1 rounded-[var(--imp-radius-sm)] border border-primary/40 bg-primary/12 text-primary text-2xs font-semibold"
              >
                {tx('decisionCard.open')}
              </button>
            )}
          </div>
        ) : (
          <div className="flex flex-col gap-1.5">
            {/* the answers the agent offered, as buttons (owner 12-13) */}
            {isQuestionGate && gateOptions(gate).length > 0 && (
              <div className="flex flex-wrap gap-1">
                {gateOptions(gate).map((opt) => (
                  <button
                    key={opt}
                    type="button"
                    disabled={busy}
                    onClick={() => void decide('answer', opt)}
                    className="px-2 py-0.5 rounded-md border border-primary/40 bg-primary/10 text-2xs font-medium text-body hover:bg-primary/20 disabled:opacity-50"
                    title={tx('decisionCard.answer', { opt })}
                  >
                    {opt}
                  </button>
                ))}
              </div>
            )}
            {isQuestionGate && (
              <div className="flex items-center gap-1">
                <input
                  type="text"
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  placeholder={tx('decisionCard.type_answer')}
                  data-size="sm" className="control-base flex-1 min-w-0"
                />
                <button
                  type="button"
                  disabled={busy || !(draft).trim()}
                  onClick={() => void decide('answer')}
                  data-size="xs" className="button-base button-primary border"
                >
                  {tx('decisionCard.answer_2')}
                </button>
              </div>
            )}
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                data-testid={`decision-approve-${gate.confirmation_id}`}
                disabled={busy}
                onClick={() => void decide('approve')}
                className="flex-1 px-2 py-1 rounded-[var(--imp-radius-sm)] bg-success/18 border border-success/40 text-success text-2xs font-semibold hover:bg-success/25 disabled:opacity-50"
              >
                {needsDeviceRelease(gate) && canReleaseHere ? (
                  <span className="inline-flex items-center gap-1" title={tx('decisionCard.confirm_with_touch_id_or')}>
                    <Fingerprint className="h-3 w-3" />
                    {tx('decisionCard.allow_with_touch_id')}
                  </span>
                ) : (
                  tx('decisionCard.approve')
                )}
              </button>
              <button
                type="button"
                data-testid={`decision-reject-${gate.confirmation_id}`}
                disabled={busy}
                onClick={() => void decide('reject')}
                data-size="xs" className="button-base button-danger flex-1"
              >
                {tx('decisionCard.reject')}
              </button>
            </div>
          </div>
        )}
      </div>
    );
};
