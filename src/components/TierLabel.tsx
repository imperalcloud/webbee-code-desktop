import React from 'react';
import { AGENT_MODEL_TIER_GLOW, agentModelTierLook } from '../features/code/codeCommands';

/**
 * A model tier's name in its terminal colour, with the terminal's calm shimmer: a brightness wave travels across
 * the word once every 4 s (webbee tui.py _tier_shimmer_fragments: per-letter phase offset 0.18 of the period).
 * Auto (no tier) is drawn plain. Reduced motion keeps the colour without the wave (styles/index.css).
 */
export const TierLabel: React.FC<{ tier: string; label?: string; className?: string }> = ({ tier, label, className }) => {
  const look = agentModelTierLook(tier);
  const text = label ?? look.label;
  const glow = AGENT_MODEL_TIER_GLOW[tier];
  const weight = look.bold ? 700 : 600;
  if (!glow) {
    return (
      <span className={className} style={{ color: look.color, fontWeight: weight }} data-testid="tier-label">
        {text}
      </span>
    );
  }
  const vars = { '--tier-c0': glow[0], '--tier-c1': glow[1], '--tier-c2': glow[2] } as React.CSSProperties;
  return (
    <span className={className} style={{ ...vars, fontWeight: weight, color: glow[1] }} data-testid="tier-label" aria-label={text}>
      {Array.from(text).map((ch, i) => (
        <span key={i} aria-hidden="true" className="imp-tier-glow" style={{ animationDelay: `${-((i * 0.18) % 1) * 4}s` }}>
          {ch}
        </span>
      ))}
    </span>
  );
};
