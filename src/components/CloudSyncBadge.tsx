import React from 'react';
import { Cloud, CloudOff, Loader2, RefreshCw } from 'lucide-react';
import { tx } from '../lib/i18n';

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
  /** what is being synced, in words (a tx text) */
  what?: string;
  onRetry?: () => void;
  compact?: boolean;
  testId?: string;
}> = ({ mode, error, what, onRetry, compact, testId }) => {
  const subject = what ?? tx('cloudSyncBadge.projects_and_access');
  if (mode == null) {
    return (
      <span data-testid={testId ?? 'cloud-sync-checking'} className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-2xs font-medium normal-case tracking-normal border border-hair text-muted">
        <Loader2 className="h-2.5 w-2.5 animate-spin" />
        {tx('cloudSyncBadge.checking_cloud_sync')}
      </span>
    );
  }
  if (mode === 'cloud') {
    return (
      <span
        data-testid={testId ?? 'cloud-sync-ok'}
        title={
          tx('cloudSyncBadge.are_stored_in_imperal_cloud', { subject })
        }
        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-2xs font-medium normal-case tracking-normal bg-success/12 text-success border border-success/30"
      >
        <Cloud className="h-2.5 w-2.5" />
        {compact ? (tx('cloudSyncBadge.in_the_cloud')) : tx('cloudSyncBadge.synced_with_the_cloud')}
      </span>
    );
  }
  const reason = (error || '').trim();
  const tip = [
    tx('cloudSyncBadge.are_saved_on_this_device', { subject }),
    reason ? `${tx('cloudSyncBadge.reason')}: ${reason}` : '',
    tx('cloudSyncBadge.nothing_is_lost_as_soon'),
  ]
    .filter(Boolean)
    .join('\n');
  return (
    <span data-testid={testId ?? 'cloud-sync-local'} className="inline-flex items-center gap-1 normal-case tracking-normal" title={tip}>
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-2xs font-medium normal-case tracking-normal bg-warning/12 text-warning dark:text-warning border border-warning/30">
        <CloudOff className="h-2.5 w-2.5" />
        {compact
          ? tx('cloudSyncBadge.this_device_only')
          : tx('cloudSyncBadge.not_synced_saved_on_this')}
      </span>
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          title={tx('cloudSyncBadge.try_to_sync_with_the')}
          data-size="xs" className="button-base button-secondary"
        >
          <RefreshCw className="h-2.5 w-2.5" />
          {tx('cloudSyncBadge.try_again')}
        </button>
      )}
    </span>
  );
};
