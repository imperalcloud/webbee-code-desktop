import React from 'react';
import { ByollmQuickControl, type ByollmQuickControlProps } from '@imperal/ui-kit/work';
import { ProviderConnectPanel } from '../features/byollm/ProviderConnectPanel';
import { PRIMARY_PROVIDERS, SECONDARY_PROVIDERS } from '../features/byollm/byollmMeta';

type HostFed = 'primaryProviders' | 'secondaryProviders' | 'renderConnect';

/**
 * The BYOLLM control as this desktop shows it: the presentational control (kit-ready, owner 12-16 "one ecosystem")
 * fed with the desktop's provider list and its connect form (key check, OpenRouter sign-in through this computer).
 */
export const ByollmQuickControlDesktop: React.FC<
  Omit<ByollmQuickControlProps, HostFed> & { onProviderUpdated?: ByollmQuickControlProps['onProviderUpdated'] }
> = (props) => (
  <ByollmQuickControl
    {...props}
    primaryProviders={PRIMARY_PROVIDERS}
    secondaryProviders={SECONDARY_PROVIDERS}
    renderConnect={(meta, onClose) => (
      <ProviderConnectPanel
        meta={meta}
        cloudConfig={props.config ?? null}
        onCloudUpdated={(next) => props.onProviderUpdated?.(next)}
        onClose={onClose}
      />
    )}
  />
);
