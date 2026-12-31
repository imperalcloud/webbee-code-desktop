import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

describe('RemoteControlModal stacking & portal invariants (#18)', () => {
  const modalSrc = readFileSync(resolve(__dirname, '../RemoteControlModal.tsx'), 'utf8');
  const cssSrc = readFileSync(resolve(__dirname, '../../styles/index.css'), 'utf8');

  it('portals the Steering modal into document.body using .imp-modal-layer and .imp-modal-card without a sibling scrim', () => {
    expect(modalSrc).toContain('createPortal(');
    expect(modalSrc).toContain('document.body');
    expect(modalSrc).toContain('imp-modal-layer');
    expect(modalSrc).toContain('imp-modal-card');
    // Must not render an independent fixed sibling scrim that can stack above the card
    expect(modalSrc).not.toContain('imp-modal-scrim');
    expect(modalSrc).not.toMatch(/className="[^"]*fixed inset-0[^"]*scrim/);
  });

  it('places .imp-modal-layer above topbars/popovers/rails and elevates .imp-modal-card inside its isolated stacking context', () => {
    const layerMatch = cssSrc.match(/\.imp-modal-layer\s*\{([^}]+)\}/);
    const cardMatch = cssSrc.match(/\.imp-modal-card\s*\{([^}]+)\}/);
    expect(layerMatch).toBeTruthy();
    expect(cardMatch).toBeTruthy();

    const layerBlock = layerMatch![1];
    const cardBlock = cardMatch![1];

    const zMatch = layerBlock.match(/z-index:\s*(\d+)/);
    expect(zMatch).toBeTruthy();
    expect(Number(zMatch![1])).toBeGreaterThanOrEqual(1000);
    expect(layerBlock).toContain('isolation: isolate');
    expect(layerBlock).toContain('background-color:');

    expect(cardBlock).toContain('position: relative');
    const cardZMatch = cardBlock.match(/z-index:\s*(\d+)/);
    expect(cardZMatch).toBeTruthy();
    expect(Number(cardZMatch![1])).toBeGreaterThan(0);
  });
});
