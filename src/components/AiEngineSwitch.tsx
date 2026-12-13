import React, { useEffect, useState } from 'react';
import { Check, KeyRound, Sparkles } from 'lucide-react';
import { IMPERAL_AI_LABEL } from '../features/byollm/byollmMeta';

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
  isRu: boolean;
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
}> = ({ active, connectedCount, busy, isRu, compact, onChooseImperal, onChooseOwnKey, onPreviewChange, embedded, resetKey }) => {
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
        ? 'border-[var(--imp-color-primary)] bg-[var(--imp-color-primary)]/12 text-body'
        : 'border-hair bg-app/70 text-muted hover:text-body hover:border-[var(--imp-color-primary)]/40'
    } disabled:opacity-60`;
  const small = compact ? 'text-2xs' : 'text-xs';

  return (
    <div className="flex flex-col gap-2">
      <div
        role="radiogroup"
        aria-label={isRu ? 'Кто отвечает' : 'Who answers'}
        data-testid="ai-engine-switch"
        className={`grid grid-cols-2 ${compact ? 'gap-1.5' : 'gap-3'}`}
      >
        <button type="button" role="radio" aria-checked={!shown} data-testid="ai-engine-imperal" disabled={busy} onClick={() => choose(false)} className={card(!shown)}>
          <div className="flex items-center justify-between gap-1">
            <span className={`font-semibold inline-flex items-center gap-1.5 ${compact ? 'text-xs' : 'text-sm'}`}>
              <Sparkles className="h-3.5 w-3.5 text-[var(--imp-color-primary)] shrink-0" />
              {IMPERAL_AI_LABEL}
            </span>
            {!shown && <Check className="h-3.5 w-3.5 text-[var(--imp-color-primary)] shrink-0" />}
          </div>
          <div className={`${small} text-muted mt-0.5`}>
            {isRu ? 'Imperal сам подбирает модели, оплата кредитами' : 'Imperal picks the models, paid in credits'}
          </div>
        </button>
        <button type="button" role="radio" aria-checked={shown} data-testid="ai-engine-own-key" disabled={busy} onClick={() => choose(true)} className={card(shown)}>
          <div className="flex items-center justify-between gap-1">
            <span className={`font-semibold inline-flex items-center gap-1.5 ${compact ? 'text-xs' : 'text-sm'}`}>
              <KeyRound className="h-3.5 w-3.5 text-[var(--imp-color-success)] shrink-0" />
              {isRu ? 'Свой ключ' : 'Own key'}
            </span>
            {shown && <Check className="h-3.5 w-3.5 text-[var(--imp-color-primary)] shrink-0" />}
          </div>
          <div className={`${small} text-muted mt-0.5`}>
            {shown
              ? isRu ? 'Отвечает твой ключ, оплата у провайдера' : 'Your key answers, billed by the provider'
              : connectedCount > 0
                ? isRu ? `Ключей подключено: ${connectedCount}` : `${connectedCount} key(s) connected`
                : isRu ? 'Подключи ключ провайдера →' : 'Connect a provider key →'}
          </div>
        </button>
      </div>

      {pending && !embedded && (
        <div data-testid="ai-engine-pending" className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2">
          <span className={`${small} text-body`}>
            {draft
              ? isRu
                ? 'Новые сообщения будет отвечать твой ключ. Ничего не изменится, пока не нажмёшь «Сохранить».'
                : 'New messages will be answered by your key. Nothing changes until you press Save.'
              : isRu
                ? `Новые сообщения будет отвечать ${IMPERAL_AI_LABEL}. Ничего не изменится, пока не нажмёшь «Сохранить».`
                : `New messages will be answered by ${IMPERAL_AI_LABEL}. Nothing changes until you press Save.`}
          </span>
          <span className="flex items-center gap-1.5 shrink-0">
            <button type="button" data-testid="ai-engine-cancel" onClick={() => setDraft(null)} className="rounded-lg border border-hair px-2.5 py-1 text-xs text-muted hover:text-body">
              {isRu ? 'Отмена' : 'Cancel'}
            </button>
            <button
              type="button"
              data-testid="ai-engine-save"
              disabled={busy}
              onClick={() => (draft ? onChooseOwnKey() : onChooseImperal())}
              className="rounded-lg bg-primary px-2.5 py-1 text-xs font-semibold text-[var(--imp-color-text-on-primary)] disabled:opacity-50"
            >
              {isRu ? 'Сохранить' : 'Save'}
            </button>
          </span>
        </div>
      )}
    </div>
  );
};
