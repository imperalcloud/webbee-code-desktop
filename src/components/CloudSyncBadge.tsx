import React from 'react';
import { Cloud, CloudOff, Loader2, RefreshCw } from 'lucide-react';

export type CloudSyncState = 'cloud' | 'fallback' | 'error' | null | undefined;

/** One sync state for several stores (projects, access, files): the worst one wins, the first reason is shown. */
export function combineSync(parts: Array<{ mode: CloudSyncState; error?: string | null }>): { mode: CloudSyncState; error: string | null } {
  const known = parts.filter((p) => p.mode != null);
  if (known.length < parts.length) return { mode: null, error: null };
  const bad = known.find((p) => p.mode !== 'cloud');
  return bad ? { mode: bad.mode, error: bad.error ?? null } : { mode: 'cloud', error: null };
}

/**
 * The one cloud-sync status of the desktop (owner 12-12: "облачная синхронизация везде правильно"): the same words,
 * colours and meaning in Coworking, the access window and chat projects.
 * - synced: everything is in Imperal Cloud and on all the person's devices;
 * - not synced: kept on this device only, with the cloud's own reason, and it syncs by itself when the cloud answers;
 * - checking: while the first answer is on its way.
 */
export const CloudSyncBadge: React.FC<{
  mode: CloudSyncState;
  error?: string | null;
  isRu: boolean;
  what?: { ru: string; en: string };
  onRetry?: () => void;
  compact?: boolean;
  testId?: string;
}> = ({ mode, error, isRu, what, onRetry, compact, testId }) => {
  const subject = what ? (isRu ? what.ru : what.en) : isRu ? 'Проекты и доступы' : 'Projects and access';
  if (mode == null) {
    return (
      <span data-testid={testId ?? 'cloud-sync-checking'} className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium normal-case tracking-normal border border-hair text-muted">
        <Loader2 className="h-2.5 w-2.5 animate-spin" />
        {isRu ? 'Проверяю синхронизацию с облаком…' : 'Checking cloud sync…'}
      </span>
    );
  }
  if (mode === 'cloud') {
    return (
      <span
        data-testid={testId ?? 'cloud-sync-ok'}
        title={
          isRu
            ? `${subject} хранятся в облаке Imperal и видны на всех твоих устройствах и у приглашённых.`
            : `${subject} are stored in Imperal Cloud and visible on all your devices and to the people you invited.`
        }
        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium normal-case tracking-normal bg-[var(--imp-color-success)]/12 text-[var(--imp-color-success)] border border-[var(--imp-color-success)]/30"
      >
        <Cloud className="h-2.5 w-2.5" />
        {compact ? (isRu ? 'В облаке' : 'In the cloud') : isRu ? 'Синхронизировано с облаком' : 'Synced with the cloud'}
      </span>
    );
  }
  const reason = (error || '').trim();
  const tip = [
    isRu
      ? `${subject} сейчас сохранены только на этом устройстве: облако Imperal их не приняло.`
      : `${subject} are saved on this device only right now: Imperal Cloud did not take them.`,
    reason ? `${isRu ? 'Причина' : 'Reason'}: ${reason}` : '',
    isRu
      ? 'Ничего не потеряно: как только облако ответит, всё синхронизируется само.'
      : 'Nothing is lost: as soon as the cloud answers, everything syncs by itself.',
  ]
    .filter(Boolean)
    .join('\n');
  return (
    <span data-testid={testId ?? 'cloud-sync-local'} className="inline-flex items-center gap-1 normal-case tracking-normal" title={tip}>
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium normal-case tracking-normal bg-amber-500/12 text-amber-600 dark:text-amber-400 border border-amber-500/30">
        <CloudOff className="h-2.5 w-2.5" />
        {compact
          ? isRu ? 'Только на этом устройстве' : 'This device only'
          : isRu ? 'Не синхронизировано - сохранено только на этом устройстве' : 'Not synced - saved on this device only'}
      </span>
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          title={isRu ? 'Попробовать синхронизировать с облаком ещё раз' : 'Try to sync with the cloud again'}
          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] text-muted hover:text-body border border-hair"
        >
          <RefreshCw className="h-2.5 w-2.5" />
          {isRu ? 'Ещё раз' : 'Try again'}
        </button>
      )}
    </span>
  );
};
