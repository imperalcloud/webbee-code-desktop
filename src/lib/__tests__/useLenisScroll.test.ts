import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { LENIS_PREVENT_SELECTOR, shouldPreventLenisScroll } from '../useLenisScroll';

function makeMockElement(opts: {
  overflowY?: string;
  scrollHeight?: number;
  clientHeight?: number;
  parentElement?: HTMLElement | null;
  matchesPrevent?: boolean;
}): HTMLElement {
  return {
    scrollHeight: opts.scrollHeight ?? 100,
    clientHeight: opts.clientHeight ?? 100,
    parentElement: opts.parentElement ?? null,
    style: { overflowY: opts.overflowY ?? '' },
    closest: (selector: string) =>
      opts.matchesPrevent && selector === LENIS_PREVENT_SELECTOR ? ({} as Element) : null,
  } as unknown as HTMLElement;
}

describe('shouldPreventLenisScroll', () => {
  it('allows Lenis to handle scrolling directly on the wrapper or non-scrollable children', () => {
    const wrapper = makeMockElement({ overflowY: 'auto', scrollHeight: 2400, clientHeight: 800 });
    const messageRow = makeMockElement({
      overflowY: 'visible',
      scrollHeight: 120,
      clientHeight: 120,
      parentElement: wrapper,
    });
    const textSpan = makeMockElement({
      overflowY: 'visible',
      scrollHeight: 24,
      clientHeight: 24,
      parentElement: messageRow,
    });

    expect(shouldPreventLenisScroll(wrapper, wrapper)).toBe(false);
    expect(shouldPreventLenisScroll(messageRow, wrapper)).toBe(false);
    expect(shouldPreventLenisScroll(textSpan, wrapper)).toBe(false);
  });

  it('prevents Lenis from hijacking wheel scroll inside an overflowing nested activity container', () => {
    const wrapper = makeMockElement({ overflowY: 'auto', scrollHeight: 2400, clientHeight: 800 });
    const activityGroup = makeMockElement({
      overflowY: 'hidden',
      scrollHeight: 320,
      clientHeight: 320,
      parentElement: wrapper,
    });
    const activityBody = makeMockElement({
      overflowY: 'auto',
      scrollHeight: 960,
      clientHeight: 288,
      parentElement: activityGroup,
    });
    const stepRow = makeMockElement({
      overflowY: 'visible',
      scrollHeight: 36,
      clientHeight: 36,
      parentElement: activityBody,
    });

    expect(shouldPreventLenisScroll(activityBody, wrapper)).toBe(true);
    expect(shouldPreventLenisScroll(stepRow, wrapper)).toBe(true);
  });

  it('does not block outer chat scroll when a nested activity container does not overflow', () => {
    const wrapper = makeMockElement({ overflowY: 'auto', scrollHeight: 2400, clientHeight: 800 });
    const shortActivityBody = makeMockElement({
      overflowY: 'auto',
      scrollHeight: 120,
      clientHeight: 120,
      parentElement: wrapper,
    });
    const stepRow = makeMockElement({
      overflowY: 'visible',
      scrollHeight: 36,
      clientHeight: 36,
      parentElement: shortActivityBody,
    });

    expect(shouldPreventLenisScroll(stepRow, wrapper)).toBe(false);
  });

  it('always respects explicit prevent opt-out selectors (popovers, dialogs, data-lenis-prevent)', () => {
    const wrapper = makeMockElement({ overflowY: 'auto', scrollHeight: 2400, clientHeight: 800 });
    const optOutNode = makeMockElement({
      overflowY: 'visible',
      scrollHeight: 40,
      clientHeight: 40,
      parentElement: wrapper,
      matchesPrevent: true,
    });

    expect(LENIS_PREVENT_SELECTOR).toContain('[data-lenis-prevent]');
    expect(shouldPreventLenisScroll(optOutNode, wrapper)).toBe(true);
  });
});

describe('marathon activity section CSS framing & independent scroll', () => {
  const css = readFileSync(join(__dirname, '..', '..', 'styles', 'workspace-4173.css'), 'utf8');

  it('frames codex-activity-group with design tokens and isolates codex-activity-body scroll', () => {
    expect(css).toContain('[data-testid="codex-activity-group"]');
    expect(css).toContain('[data-testid="codex-activity-body"]');
    expect(css).toContain('overscroll-behavior: contain;');
    expect(css).toContain('scrollbar-width: thin;');
    expect(css).toContain('[data-testid="codex-activity-body"]::-webkit-scrollbar');
  });
});
