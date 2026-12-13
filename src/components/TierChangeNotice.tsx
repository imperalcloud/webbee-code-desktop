import React, { useEffect, useState } from 'react';
import type { ModelTier } from '../types';
import { agentModelTierLook } from '../features/code/codeCommands';
import { TierLabel } from './TierLabel';

/**
 * The visible answer to ⌘⇧M / Ctrl+Shift+M outside an agent pane: "Tier -> X" in the terminal's tier colour for a moment
 * (spec 2026-12-12 section 8). `stamp` changes on every press so the same tier twice still shows.
 */
export const TierChangeNotice: React.FC<{ tier: ModelTier | null; stamp: number; isRu: boolean }> = ({
  tier,
  stamp,
  isRu,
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
      <span className="text-muted">{isRu ? 'Тир по умолчанию' : 'Default tier'} → </span>
      <TierLabel tier={tier} label={look.label} />
    </div>
  );
};
