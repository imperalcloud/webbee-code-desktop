import React from 'react';
import { RefreshCw, WifiOff } from 'lucide-react';
import { checkNow, useConnectivity } from '../lib/connectivity';
import { useOutboxCount } from '../lib/outbox';
import { tx } from '../lib/i18n';

/**
 * The connection, honestly (network spec 10c): nothing while all is well; "Reconnecting…" while a beat failed;
 * "No connection" when the system has no network or the gateway stays silent - with how many messages wait to go
 * out. A click checks again at once.
 */
/** the badge itself (kit-ready): the host says the state, how many messages wait, and what "check now" does */
export const ConnectionBadgeView: React.FC<{
  state: 'online' | 'offline' | string;
  waiting: number;
  onCheck: () => void;
}> = ({ state, waiting, onCheck }) => {
  if (state === 'online' && waiting === 0) return null;
  const offline = state === 'offline';
  const text =
    state === 'online'
      ? tx('connectionBadge.sending', { waiting })
      : offline
        ? tx('connectionBadge.no_connection')
        : tx('connectionBadge.reconnecting');
  return (
    <button
      type="button"
      data-testid="connection-badge"
      onClick={onCheck}
      title={
        tx('connectionBadge.title', {
          state: offline ? tx('connectionBadge.no_connection_to_imperal') : tx('connectionBadge.the_connection_dropped_retrying'),
          queue: waiting
            ? tx('connectionBadge.messages_wait_and_go_out', { waiting })
            : tx('connectionBadge.what_you_send_goes_out_by_itself'),
        })
      }
      className={`h-6 inline-flex items-center gap-1 rounded-full px-2 text-xs font-medium border transition-colors ${
 offline ? 'border-danger/40 bg-danger/12 text-danger' : 'border-warning/40 bg-warning/12 text-warning'
 }`}
    >
      {offline ? <WifiOff className="h-3 w-3" /> : <RefreshCw className="h-3 w-3 animate-spin" />}
      {text}
      {waiting > 0 && state !== 'online' && <span className="tabular-nums">· {waiting}</span>}
    </button>
  );
};

/** the badge on this desktop: its own network watch and outbox */
export const ConnectionBadge: React.FC = () => {
  const state = useConnectivity();
  const waiting = useOutboxCount();
  return <ConnectionBadgeView state={state} waiting={waiting} onCheck={() => checkNow()} />;
};
