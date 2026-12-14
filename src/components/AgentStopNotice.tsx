import React from 'react';
import { CircleStop, Wallet } from 'lucide-react';
import { ANSWER_COLUMN, AVATAR_GUTTER } from './chatLayout';

/**
 * Why the agent's turn stopped, in words and with what to do (kernel c1a1df6b sends final.stop_reason + code; the
 * words are chosen by the code, never guessed from the text - owner: no regex for meaning).
 */
export const AgentStopNotice: React.FC<{
  reason: string;
  words: string;
  isRu: boolean;
  canContinue: boolean;
  onTopUp: () => void;
  onContinue: () => void;
}> = ({ reason, words, isRu, canContinue, onTopUp, onContinue }) => {
  if (reason === 'user_stop') {
    return (
      <div className="px-10 text-2xs text-subtle" data-testid="agent-stop-user">
        {isRu ? 'Остановлено тобой' : 'Stopped by you'}
      </div>
    );
  }
  const credits = reason === 'credits_exhausted';
  const title = credits
    ? isRu ? 'Кредиты кончились - агент остановился' : 'Out of credits - the agent stopped'
    : reason === 'spend_limit'
      ? isRu ? 'Достигнут лимит расходов этого хода' : 'This turn reached its spending limit'
      : reason === 'account_deactivated'
        ? isRu ? 'Аккаунт отключён - работа остановлена' : 'The account is deactivated - work stopped'
        : isRu ? 'Работа остановлена' : 'Work stopped';
  const hint = credits
    ? isRu ? 'Пополни баланс и нажми «Продолжить» - агент пойдёт дальше с того же места.' : 'Top up, then press Continue - the agent goes on from the same place.'
    : reason === 'spend_limit'
      ? isRu ? 'Нажми «Продолжить», чтобы дать ему ещё один ход.' : 'Press Continue to give it one more turn.'
      : '';
  return (
    <div className="flex justify-start" data-testid={`agent-stop-${reason}`}>
      <div className={AVATAR_GUTTER} aria-hidden="true" />
      <div className={`${ANSWER_COLUMN} rounded-2xl rounded-bl-sm border border-amber-500/35 bg-amber-500/[0.06] px-3.5 py-2.5`}>
        <div className="flex items-center gap-1.5 text-[13px] font-semibold text-body">
          {credits ? <Wallet className="h-3.5 w-3.5 text-amber-500 shrink-0" /> : <CircleStop className="h-3.5 w-3.5 text-amber-500 shrink-0" />}
          {title}
        </div>
        {hint && <div className="mt-1 text-xs text-muted">{hint}</div>}
        {!hint && words && <div className="mt-1 text-xs text-muted whitespace-pre-wrap">{words}</div>}
        {(credits || reason === 'spend_limit') && (
          <div className="mt-2 flex items-center gap-2">
            {credits && (
              <button
                type="button"
                onClick={onTopUp}
                className="rounded-lg bg-primary px-3 py-1 text-xs font-semibold text-[var(--imp-color-text-on-primary)] hover:opacity-90"
              >
                {isRu ? 'Пополнить баланс' : 'Top up'}
              </button>
            )}
            <button
              type="button"
              disabled={!canContinue}
              onClick={onContinue}
              className="rounded-lg border border-hair px-3 py-1 text-xs text-body hover:border-[var(--imp-color-primary)] disabled:opacity-50"
            >
              {isRu ? 'Продолжить' : 'Continue'}
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
