import React from 'react';
import { ImperalLogo } from '@imperal/ui-kit/shell';

/**
 * The entrance of the ecosystem (owner 12-13: "people should be amazed"): the Imperal mark inside a hexagonal ring
 * of the hive, a beam of light running around it (blue -> honey), a breathing glow behind. Pure SVG + CSS
 * (compositor only), stops with prefers-reduced-motion.
 */
export const PortalLoader: React.FC<{ size?: number }> = ({ size = 168 }) => {
  const r = size / 2;
  // a flat-top hexagon around the mark
  const pts = Array.from({ length: 6 }, (_, i) => {
    const a = (Math.PI / 3) * i;
    return `${(r + (r - 8) * Math.cos(a)).toFixed(2)},${(r + (r - 8) * Math.sin(a)).toFixed(2)}`;
  }).join(' ');
  return (
    <div className="portal-loader relative flex items-center justify-center" style={{ width: size, height: size }} aria-hidden="true">
      <div className="portal-loader-glow absolute inset-[18%] rounded-full" />
      <svg className="absolute inset-0" width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
        <defs>
          <linearGradient id="portal-beam" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#ffffff" />
            <stop offset="45%" stopColor="#60a5fa" />
            <stop offset="100%" stopColor="#f5b300" />
          </linearGradient>
        </defs>
        <polygon points={pts} fill="none" stroke="rgba(214,226,245,0.12)" strokeWidth="1.2" />
        <polygon className="portal-loader-beam" points={pts} fill="none" stroke="url(#portal-beam)" strokeWidth="2.2" strokeLinecap="round" pathLength={100} />
        <polygon className="portal-loader-beam portal-loader-beam-2" points={pts} fill="none" stroke="url(#portal-beam)" strokeWidth="1.4" strokeLinecap="round" pathLength={100} />
      </svg>
      <ImperalLogo className="relative h-[72px] w-[72px] text-white drop-shadow-[0_0_22px_rgba(96,165,250,0.5)]" title="Imperal" />
    </div>
  );
};

/** Three dots that run, instead of a spinning arrow. */
export const PortalDots: React.FC = () => (
  <span className="portal-dots inline-flex items-center gap-1" aria-hidden="true">
    <span />
    <span />
    <span />
  </span>
);
