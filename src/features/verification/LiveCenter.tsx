import React, { createContext, useContext } from 'react';
import { isPreviewRuntime } from '../../lib/ui-helpers';
import { useVerificationCenter, type UseVerificationCenterResult } from './useVerificationCenter';

/**
 * The one live feed of who works, who waits and what needs the person's yes (owner 12-14: one logic, no second
 * poll): the top bar and the home read it from here, the cloud is asked once every 25 s.
 */
const LiveCenterContext = createContext<UseVerificationCenterResult | null>(null);

export const LiveCenterProvider: React.FC<{
  gatewayUrl: string;
  signedIn?: boolean;
  userId?: string | null;
  children: React.ReactNode;
}> = ({ gatewayUrl, signedIn = true, userId = null, children }) => {
  const live = useVerificationCenter({
    signedIn,
    userId,
    gatewayUrl,
    previewMode: isPreviewRuntime(),
    pollIntervalMs: 25_000,
    enabled: true,
  });
  return <LiveCenterContext.Provider value={live}>{children}</LiveCenterContext.Provider>;
};

export function useLiveCenter(): UseVerificationCenterResult {
  const v = useContext(LiveCenterContext);
  if (!v) throw new Error('useLiveCenter outside LiveCenterProvider');
  return v;
}

/** the live feed when the screen is inside the provider, otherwise null (mobile shell, tests) */
export function useLiveCenterOptional(): UseVerificationCenterResult | null {
  return useContext(LiveCenterContext);
}
