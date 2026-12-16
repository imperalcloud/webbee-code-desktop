import React from 'react';
import { ConnectionBadgeView } from '@imperal/ui-kit/shell';
import { checkNow, useConnectivity } from '../lib/connectivity';
import { useOutboxCount } from '../lib/outbox';

/** the connection badge on this desktop: the kit's badge, fed by the desktop's network watch and outbox */
export const ConnectionBadge: React.FC = () => {
  const state = useConnectivity();
  const waiting = useOutboxCount();
  return <ConnectionBadgeView state={state} waiting={waiting} onCheck={() => checkNow()} />;
};
