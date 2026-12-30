import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { initAutoScrollbars } from '../autoScrollbars';

describe('Imperal thin auto-scrollbars controller & CSS contract', () => {
  const repoRoot = join(__dirname, '..', '..', '..');

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('toggles data-imp-scrolling="true" on any scrolling element and auto-hides after idle', () => {
    const attrs = new Map<string, string>();
    const fakeEl = {
      isConnected: true,
      getAttribute: (name: string) => attrs.get(name) ?? null,
      setAttribute: (name: string, val: string) => {
        attrs.set(name, val);
      },
      removeAttribute: (name: string) => {
        attrs.delete(name);
      },
    } as unknown as HTMLElement;

    const listeners: Array<(e: Event) => void> = [];
    const fakeDoc = {
      documentElement: fakeEl,
      defaultView: null,
      addEventListener: (_type: string, cb: (e: Event) => void) => {
        listeners.push(cb);
      },
      removeEventListener: (_type: string, cb: (e: Event) => void) => {
        const idx = listeners.indexOf(cb);
        if (idx >= 0) listeners.splice(idx, 1);
      },
    } as unknown as Document;

    const cleanup = initAutoScrollbars(fakeDoc);
    expect(listeners).toHaveLength(1);

    // First scroll reveals scrollbar
    listeners[0]({ target: fakeEl } as unknown as Event);
    expect(attrs.get('data-imp-scrolling')).toBe('true');

    // Still visible before 900ms idle timeout
    vi.advanceTimersByTime(600);
    expect(attrs.get('data-imp-scrolling')).toBe('true');

    // Another scroll resets the idle timer
    listeners[0]({ target: fakeEl } as unknown as Event);
    vi.advanceTimersByTime(600);
    expect(attrs.get('data-imp-scrolling')).toBe('true');

    // Auto-hides once idle delay passes
    vi.advanceTimersByTime(400);
    expect(attrs.has('data-imp-scrolling')).toBe(false);

    cleanup();
    expect(listeners).toHaveLength(0);
  });

  it('defines Imperal thin 5px auto-scrollbars in dark & light themes without hiding vertical scrollbars', () => {
    const indexCss = readFileSync(join(repoRoot, 'src', 'styles', 'index.css'), 'utf8');
    expect(indexCss).toContain('--imp-sb-thumb:');
    expect(indexCss).toContain('width: 5px;');
    expect(indexCss).toContain('[data-imp-scrolling="true"]::-webkit-scrollbar-thumb');
    expect(indexCss).not.toContain('Vertical scrollbars are NEVER visible anywhere');
    expect(indexCss).toContain('scrollbar-width: auto;');
  });

  it('keeps chat feed docked cleanly above composer without layout-containment black-screen traps', () => {
    const wsCss = readFileSync(join(repoRoot, 'src', 'styles', 'workspace-4173.css'), 'utf8');
    expect(wsCss).not.toContain('container-type: inline-size');
    expect(wsCss).toContain('.ws-4173-frame .imp-ws-stage .imp-chat-feed');
    expect(wsCss).toContain('--imp-chat-inset-bottom: 12px;');

    const convTsx = readFileSync(
      join(repoRoot, 'src', 'features', 'conversations', 'ConversationsView.tsx'),
      'utf8'
    );
    const localPaneTsx = readFileSync(
      join(repoRoot, 'src', 'features', 'conversations', 'LocalAgentPane.tsx'),
      'utf8'
    );
    expect(convTsx).toContain('insetBottom={false}');
    expect(localPaneTsx).toContain('insetBottom={false}');
  });
});
