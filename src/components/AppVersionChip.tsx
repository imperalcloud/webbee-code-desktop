import React, { useState } from 'react';
import { useAppUpdater } from '../lib/updater';
import { invokeCommand, isTauriEnvironment } from '../lib/bridge';
import { useI18n } from '../lib/ui-helpers';

/**
 * The app's version (owner 12-13: "the version must be seen, neat and handy"): a small mark next to the app name at
 * the top ("header") and an "About" block in Settings ("about"). One logic for both.
 * The number comes from the running binary (updater status), never from a copy in the web code.
 * Click: install a ready update, otherwise look for one now.
 */
export const AppVersionChip: React.FC<{ variant?: 'header' | 'about' }> = ({ variant = 'header' }) => {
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

  const actionLabel = isReady
    ? isRu ? `Перезапустить и установить ${updateStatus.available_version ?? ''}` : `Restart to install ${updateStatus.available_version ?? ''}`
    : busy
      ? isRu ? 'Проверяю…' : 'Checking…'
      : isRu ? 'Проверить обновления' : 'Check for updates';

  if (variant === 'about') {
    return (
      <div data-testid="app-version-about" className="flex flex-col gap-1.5">
        <div className="flex items-baseline justify-between gap-2">
          <span className="text-xs font-semibold text-body">Webbee Desktop</span>
          <span className="text-xs text-muted tabular-nums">{version}</span>
        </div>
        <button
          type="button"
          onClick={() => void onClick()}
          disabled={busy}
          className={`w-full h-8 inline-flex items-center justify-center rounded-lg border text-xs font-medium transition-colors disabled:opacity-60 ${
            isReady
              ? 'border-transparent bg-[var(--imp-color-primary)] text-[var(--imp-color-text-on-primary,#fff)] hover:opacity-90'
              : 'border-hair bg-app text-body hover:border-[var(--imp-color-primary)]'
          }`}
        >
          {actionLabel}
        </button>
        {note && <span className="text-2xs text-muted text-center">{note}</span>}
      </div>
    );
  }

  return (
    <button
      type="button"
      data-testid="app-version-chip"
      onClick={() => void onClick()}
      disabled={busy}
      title={note || title}
      aria-label={title}
      className={`relative hidden sm:inline-flex items-center h-5 px-1.5 rounded-md border text-2xs tabular-nums transition-colors whitespace-nowrap ${
        isReady
          ? 'border-[var(--imp-color-primary)]/45 text-primary font-semibold'
          : 'border-hair text-subtle hover:text-body hover:border-[var(--imp-color-border-strong)]'
      }`}
    >
      {note && note.length < 14 ? note : `v${version}`}
      {isReady && (
        <span className="absolute -top-0.5 -right-0.5 h-1.5 w-1.5 rounded-full bg-[var(--imp-color-primary)]" aria-hidden />
      )}
    </button>
  );
};
