import React, { useState } from 'react';
import { useAppUpdater } from '../lib/updater';
import { invokeCommand, isTauriEnvironment } from '../lib/bridge';
import { useI18n } from '../lib/ui-helpers';

/**
 * The app's version under the Start key (owner 12-13: "the version must be seen, neat and handy").
 * The number comes from the running binary (updater status), never from a copy in the web code.
 * Click: install a ready update, otherwise look for one now.
 */
export const AppVersionChip: React.FC = () => {
  const { locale } = useI18n();
  const isRu = locale === 'ru';
  const { updateStatus, isReady, restarting, restartToUpdate } = useAppUpdater();
  const [note, setNote] = useState<string | null>(null);
  const version = updateStatus.current_version;
  const busy = restarting || updateStatus.status === 'checking' || updateStatus.status === 'downloading';

  const onClick = async () => {
    if (isReady) {
      void restartToUpdate();
      return;
    }
    if (!isTauriEnvironment()) return;
    setNote(isRu ? 'Проверяю…' : 'Checking…');
    try {
      const st = await invokeCommand<{ status: string; available_version?: string | null }>('check_for_updates_now');
      setNote(
        st?.status === 'ready'
          ? isRu ? `Готово обновление ${st.available_version ?? ''}` : `Update ${st.available_version ?? ''} is ready`
          : st?.status === 'error'
            ? isRu ? 'Не удалось проверить' : 'Could not check'
            : isRu ? 'Это последняя версия' : 'This is the latest version'
      );
    } catch {
      setNote(isRu ? 'Не удалось проверить' : 'Could not check');
    }
    window.setTimeout(() => setNote(null), 4000);
  };

  const title = isReady
    ? isRu
      ? `Webbee Desktop ${version}. Готово обновление ${updateStatus.available_version ?? ''} - нажми, чтобы перезапустить и установить`
      : `Webbee Desktop ${version}. Update ${updateStatus.available_version ?? ''} is ready - click to restart and install`
    : isRu
      ? `Webbee Desktop ${version} - нажми, чтобы проверить обновления`
      : `Webbee Desktop ${version} - click to check for updates`;

  return (
    <button
      type="button"
      data-testid="app-version-chip"
      onClick={() => void onClick()}
      disabled={busy}
      title={note || title}
      aria-label={title}
      className={`relative mt-1.5 max-w-full px-1 rounded text-2xs tabular-nums transition-colors truncate ${
        isReady ? 'text-primary font-semibold' : 'text-subtle hover:text-body'
      }`}
    >
      {note && note.length < 14 ? note : `v${version}`}
      {isReady && (
        <span className="absolute -top-0.5 -right-0.5 h-1.5 w-1.5 rounded-full bg-[var(--imp-color-primary)]" aria-hidden />
      )}
    </button>
  );
};
