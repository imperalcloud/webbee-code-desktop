import React from 'react';
import { useGlobalLoading } from '../lib/globalLoading';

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
  const globalBusy = useGlobalLoading();
  const visible = active || globalBusy;

  return (
    <div
      data-testid={inline ? 'inline-loading-bar' : 'global-loading-bar'}
      aria-hidden={!visible}
      aria-busy={visible}
      className={`${
        inline ? 'absolute inset-x-0 top-0 z-30' : 'fixed inset-x-0 top-0 z-[95]'
      } h-[3px] pointer-events-none overflow-hidden transition-opacity duration-200 ${
        visible ? 'opacity-100' : 'opacity-0'
      }`}
    >
      <div className="h-full w-full bg-[var(--imp-color-primary)]/18 relative overflow-hidden">
        <div className="imp-top-progress-bar h-full w-2/5 rounded-r-full bg-[var(--imp-color-primary)] shadow-[0_0_10px_var(--imp-color-primary)]" />
      </div>
    </div>
  );
};
