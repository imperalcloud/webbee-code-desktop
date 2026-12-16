import React, { useEffect, useState } from 'react';
import type { ModelTier } from '@imperal/ui-kit/work';
import { agentModelTierLook } from '../features/code/codeCommands';
import { TierLabel } from './TierLabel';
import { tx } from '../lib/i18n';

/**
 * The visible answer to ⌘B / Ctrl+B outside an agent pane: "Tier -> X" in the terminal's tier colour for a moment
 * (spec 2026-12-12 section 8). `stamp` changes on every press so the same tier twice still shows.
 */
export const TierChangeNotice: React.FC<{ tier: ModelTier | null; stamp: number; }> = ({
  tier,
  stamp,
}) => {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!stamp || tier === null) return;
    setVisible(true);
    const t = window.setTimeout(() => setVisible(false), 1600);
    return () => window.clearTimeout(t);
  }, [stamp, tier]);
  if (!visible || tier === null) return null;
  const look = agentModelTierLook(tier);
  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="tier-change-notice"
      className="fixed left-1/2 top-14 z-[96] -translate-x-1/2 rounded-full border border-hair bg-panel/95 px-4 py-1.5 text-sm shadow-lg backdrop-blur pointer-events-none"
    >
      <span className="text-muted">{tx('tierChangeNotice.default_tier')} → </span>
      <TierLabel tier={tier} label={look.label} />
    </div>
  );
};
