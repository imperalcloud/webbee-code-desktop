import React, { useEffect, useState } from 'react';
import { Check, KeyRound, Sparkles } from 'lucide-react';
import { IMPERAL_AI_LABEL } from '../features/byollm/byollmMeta';
import { tx } from '../lib/i18n';

/**
 * Who answers: Imperal AI or the person's own key - the ONE switch of the desktop (spec step 4: there were six).
 * Full view in Settings and in the header's quick panel; the same two choices, words and rule everywhere.
 * `active` is byollmMeta.isOwnKeyActive (on + main model + its provider has a key).
 * A click only CHOOSES; nothing changes until Save (owner 12-12: a look at the settings must never switch the
 * engine under a running marathon).
 */
export const AiEngineSwitch: React.FC<{
  active: boolean;
  connectedCount: number;
  busy?: boolean;
  compact?: boolean;
  onChooseImperal: () => void;
  onChooseOwnKey: () => void;
  /** the variant being looked at (true = own key), so the screen can show its settings before Save */
  onPreviewChange?: (ownKey: boolean) => void;
  /** part of a bigger form (owner 12-13: every option is saved by ONE explicit Save): no own Save bar - the form
   *  reads the choice through onPreviewChange and saves it with everything else */
  embedded?: boolean;
  /** changes when the form drops its unsaved changes: the choice goes back to what is saved */
  resetKey?: number;
}> = ({ active, connectedCount, busy, compact, onChooseImperal, onChooseOwnKey, onPreviewChange, embedded, resetKey }) => {
  const [draft, setDraft] = useState<boolean | null>(null);
  useEffect(() => setDraft(null), [active, resetKey]);
  useEffect(() => {
    onPreviewChange?.(draft ?? active);
  }, [draft, active, onPreviewChange]);
  const shown = draft ?? active;
  const pending = draft !== null && draft !== active;

  const choose = (ownKey: boolean) => {
    // no key yet: "own key" means "go set one up" - that changes nothing, so it needs no save
    if (ownKey && connectedCount === 0 && !onPreviewChange && !embedded) {
      onChooseOwnKey();
      return;
    }
    setDraft(ownKey === active ? null : ownKey);
  };

  const card = (selected: boolean) =>
    `relative w-full rounded-xl border text-left transition-colors ${compact ? 'px-2.5 py-2' : 'px-3.5 py-3'} ${
      selected
        ? 'state-selected text-body'
        : 'border-hair bg-app/70 text-muted hover:text-body hover:border-primary/40'
    } disabled:opacity-60`;
  const small = compact ? 'text-2xs' : 'text-xs';

  return (
    <div className="flex flex-col gap-2">
      <div
        role="radiogroup"
        aria-label={tx('aiEngineSwitch.who_answers')}
        data-testid="ai-engine-switch"
        className={`grid grid-cols-2 ${compact ? 'gap-1.5' : 'gap-3'}`}
      >
        <button type="button" role="radio" aria-checked={!shown} data-testid="ai-engine-imperal" disabled={busy} onClick={() => choose(false)} className={card(!shown)}>
          <div className="flex items-center justify-between gap-1">
            <span className={`font-semibold inline-flex items-center gap-1.5 ${compact ? 'text-xs' : 'text-sm'}`}>
              <Sparkles className="h-3.5 w-3.5 text-primary shrink-0" />
              {IMPERAL_AI_LABEL}
            </span>
            {!shown && <Check className="h-3.5 w-3.5 text-primary shrink-0" />}
          </div>
          <div className={`${small} text-muted mt-0.5`}>
            {tx('aiEngineSwitch.imperal_picks_the_models_paid')}
          </div>
        </button>
        <button type="button" role="radio" aria-checked={shown} data-testid="ai-engine-own-key" disabled={busy} onClick={() => choose(true)} className={card(shown)}>
          <div className="flex items-center justify-between gap-1">
            <span className={`font-semibold inline-flex items-center gap-1.5 ${compact ? 'text-xs' : 'text-sm'}`}>
              <KeyRound className="h-3.5 w-3.5 text-success shrink-0" />
              {tx('aiEngineSwitch.own_key')}
            </span>
            {shown && <Check className="h-3.5 w-3.5 text-primary shrink-0" />}
          </div>
          <div className={`${small} text-muted mt-0.5`}>
            {shown
              ? tx('aiEngineSwitch.your_key_answers_billed_by')
              : connectedCount > 0
                ? tx('aiEngineSwitch.key_s_connected', { connectedCount })
                : tx('aiEngineSwitch.connect_a_provider_key')}
          </div>
        </button>
      </div>

      {pending && !embedded && (
        <div data-testid="ai-engine-pending" className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-warning/40 bg-warning/10 px-3 py-2">
          <span className={`${small} text-body`}>
            {draft
              ? tx('aiEngineSwitch.new_messages_will_be_answered')
              : tx('aiEngineSwitch.new_messages_will_be_answered_2', { IMPERAL_AI_LABEL })}
          </span>
          <span className="flex items-center gap-1.5 shrink-0">
            <button type="button" data-testid="ai-engine-cancel" onClick={() => setDraft(null)} data-size="xs" className="button-base button-secondary">
              {tx('aiEngineSwitch.cancel')}
            </button>
            <button
              type="button"
              data-testid="ai-engine-save"
              disabled={busy}
              onClick={() => (draft ? onChooseOwnKey() : onChooseImperal())}
              data-size="xs" className="button-base button-primary border"
            >
              {tx('aiEngineSwitch.save')}
            </button>
          </span>
        </div>
      )}
    </div>
  );
};
