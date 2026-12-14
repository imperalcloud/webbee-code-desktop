import React, { useState } from 'react';
import { Fingerprint } from 'lucide-react';
import { canReleaseOnThisDevice, needsDeviceRelease } from '../lib/deviceRelease';
import type { ConfirmationGate, DecisionRequestOptions, GateDecision } from '../features/verification/types';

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
  isRu: boolean;
  busy?: boolean;
  onDecide?: Decide;
  onOpenPendingControl?: () => void;
  size?: 'compact' | 'large';
}> = ({ gate, isRu, busy = false, onDecide, onOpenPendingControl, size = 'compact' }) => {
  const [draft, setDraft] = useState('');
  const [feedback, setFeedback] = useState('');
  const decide = async (decision: 'approve' | 'reject' | 'answer', answerOverride?: string) => {
    if (!onDecide) return;
    const answerText = (answerOverride ?? draft).trim();
    if (decision === 'answer' && !answerText) return;
    const res = await onDecide(gate.confirmation_id, decision, {
      actionId: gate.action_id,
      answer: decision === 'answer' ? answerText : undefined,
      isRu,
    });
    if (res.alreadyResolved) setFeedback(isRu ? 'Уже решено на другом устройстве' : 'Already decided on another device');
    else if (res.panelOnly)
      setFeedback(
        canReleaseOnThisDevice()
          ? isRu
            ? 'Облако пока не принимает подтверждение с этого компьютера - разреши в веб-панели'
            : 'The cloud does not take a release from this computer yet - allow it in the web panel'
          : isRu
            ? 'Это разрешается только в веб-панели'
            : 'This is allowed only in the web panel'
      );
    else if (!res.ok && res.error) setFeedback(res.error || 'Error');
    else setDraft('');
  };
  const isQuestionGate = gate.kind === 'question' || gate.kind === 'answer' || gate.kind === 'input';
  return (
    <div
        data-testid={`sessions-hub-decision-card-${gate.confirmation_id}`}
        data-size={size}
        className="rounded-[var(--imp-radius-md)] border border-[var(--imp-color-warning)]/40 bg-[var(--imp-color-warning)]/8 px-3 py-2 flex flex-col gap-1.5"
      >
        <div className="flex items-start justify-between gap-2 min-w-0">
          <div className="min-w-0 flex-1">
            <div className="text-xs font-semibold text-[var(--imp-color-text)] truncate">
              {gate.action}
            </div>
            {gate.summary && (
              <div className="text-2xs text-[var(--imp-color-text-muted)] line-clamp-2 mt-0.5">
                {gate.summary}
              </div>
            )}
          </div>
          {gate.app_id && (
            <span className="shrink-0 rounded bg-[var(--imp-color-surface-card)] border border-[var(--imp-color-border-subtle)] px-1.5 py-0.5 text-2xs font-mono text-[var(--imp-color-text-muted)]">
              {gate.app_id}
            </span>
          )}
        </div>

        {feedback && (
          <div className="text-2xs text-[var(--imp-color-warning)]">
            {feedback}
          </div>
        )}

        {gate.human_only && gate.requires_panel_release && !canReleaseOnThisDevice() ? (
          <div className="flex items-center justify-between gap-2">
            <span className="text-2xs text-[var(--imp-color-text-muted)]">
              {isRu ? 'Подтверждается в веб-панели' : 'Web Panel release required'}
            </span>
            {onOpenPendingControl && (
              <button
                type="button"
                onClick={onOpenPendingControl}
                className="px-2 py-1 rounded-[var(--imp-radius-sm)] border border-[var(--imp-color-primary)]/40 bg-[var(--imp-color-primary)]/12 text-[var(--imp-color-primary)] text-2xs font-semibold"
              >
                {isRu ? 'Открыть' : 'Open'}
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
                    className="px-2 py-0.5 rounded-md border border-[var(--imp-color-primary)]/40 bg-[var(--imp-color-primary)]/10 text-2xs font-medium text-[var(--imp-color-text)] hover:bg-[var(--imp-color-primary)]/20 disabled:opacity-50"
                    title={isRu ? `Ответить: «${opt}»` : `Answer: "${opt}"`}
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
                  placeholder={isRu ? 'Введите ответ…' : 'Type answer…'}
                  className="flex-1 min-w-0 rounded-[var(--imp-radius-sm)] border border-[var(--imp-color-border-subtle)] bg-[var(--imp-color-surface-0)] px-2 py-1 text-xs text-[var(--imp-color-text)]"
                />
                <button
                  type="button"
                  disabled={busy || !(draft).trim()}
                  onClick={() => void decide('answer')}
                  className="px-2 py-1 rounded-[var(--imp-radius-sm)] bg-[var(--imp-color-primary)] text-[var(--imp-color-text-on-primary)] text-2xs font-semibold disabled:opacity-50"
                >
                  {isRu ? 'Ответить' : 'Answer'}
                </button>
              </div>
            )}
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                data-testid={`decision-approve-${gate.confirmation_id}`}
                disabled={busy}
                onClick={() => void decide('approve')}
                className="flex-1 px-2 py-1 rounded-[var(--imp-radius-sm)] bg-[var(--imp-color-success)]/18 border border-[var(--imp-color-success)]/40 text-[var(--imp-color-success)] text-2xs font-semibold hover:bg-[var(--imp-color-success)]/25 disabled:opacity-50"
              >
                {needsDeviceRelease(gate) && canReleaseOnThisDevice() ? (
                  <span className="inline-flex items-center gap-1" title={isRu ? 'Подтвердишь пальцем (Touch ID) или паролем Mac' : 'Confirm with Touch ID or the Mac password'}>
                    <Fingerprint className="h-3 w-3" />
                    {isRu ? 'Одобрить с Touch ID' : 'Allow with Touch ID'}
                  </span>
                ) : isRu ? (
                  'Одобрить'
                ) : (
                  'Approve'
                )}
              </button>
              <button
                type="button"
                data-testid={`decision-reject-${gate.confirmation_id}`}
                disabled={busy}
                onClick={() => void decide('reject')}
                className="flex-1 px-2 py-1 rounded-[var(--imp-radius-sm)] bg-[var(--imp-color-danger)]/14 border border-[var(--imp-color-danger)]/35 text-[var(--imp-color-danger)] text-2xs font-semibold hover:bg-[var(--imp-color-danger)]/22 disabled:opacity-50"
              >
                {isRu ? 'Отклонить' : 'Reject'}
              </button>
            </div>
          </div>
        )}
      </div>
    );
};
