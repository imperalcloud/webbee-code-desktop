import React from 'react';
import { useGlobalLoadingProgress } from '../lib/globalLoading';

export interface GlobalLoadingBarProps {
  /** Optional explicit busy override in addition to global tracked requests. */
  active?: boolean;
  /** Positioned relative to a container instead of fixed to the window top. */
  inline?: boolean;
}

export const GlobalLoadingBar: React.FC<GlobalLoadingBarProps> = ({
  active = false,
  inline = false,
}) => {
  const { visible, progress, active: isBusy } = useGlobalLoadingProgress(active);

  if (!visible && progress === 0) {
    return null;
  }

  return (
    <div
      data-testid={inline ? 'inline-loading-bar' : 'global-loading-bar'}
      aria-hidden={!visible}
      aria-busy={isBusy}
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(progress)}
      // under the header when there is one (owner 12-17), with a little air so it does not stick to the tray (owner
      // 12-18); else the window's top edge (sign-in, splash)
      style={inline ? undefined : { top: 'calc(var(--desktop-header-bottom, 0px) + 4px)' }}
      className={`${
 inline ? 'absolute inset-x-0 top-0 z-30' : 'fixed inset-x-0 z-[95]'
 } h-[3px] pointer-events-none overflow-hidden transition-opacity duration-200 ${
 visible ? 'opacity-100' : 'opacity-0'
 }`}
    >
      <div className="h-full w-full bg-primary/14 relative overflow-hidden">
        <div
          className="h-full rounded-r-full bg-primary shadow-[0_0_8px_var(--imp-color-primary)] transition-[width] duration-200 ease-out relative overflow-hidden"
          style={{ width: `${Math.max(0, Math.min(100, progress))}%` }}
        >
          {isBusy && (
            <div className="imp-top-progress-shimmer absolute inset-y-0 w-1/3 bg-gradient-to-r from-transparent via-white/45 to-transparent" />
          )}
        </div>
      </div>
    </div>
  );
};
