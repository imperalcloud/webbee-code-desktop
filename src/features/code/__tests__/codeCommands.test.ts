import { describe, expect, it, vi } from 'vitest';
import { setCurrentLocale } from '../../../lib/i18n';
import {
  AGENT_MODEL_TIER_ORDER,
  agentModelTierLook,
  filterSlashSuggestions,
  formatCodeHelpMarkdown,
  getNextAgentModelTier,
  handleAgentModelCycleShortcut,
  isAgentModelCycleShortcut,
  parseCodeSlashCommand,
} from '../codeCommands';
import { attachMacosIntegration } from '../../../lib/macosIntegration';
import type { ModelTier } from '@imperal/ui-kit/work';

describe('codeCommands (Webbee Code terminal parity)', () => {
  it('returns null for normal prompts without leading slash', () => {
    expect(parseCodeSlashCommand('fix the tests')).toBeNull();
    expect(parseCodeSlashCommand('   ')).toBeNull();
  });

  it('parses mode, model, facts, marathon, rename, terminal, diff, status, cost, clear, new, help', () => {
    expect(parseCodeSlashCommand('/help')).toEqual({ type: 'help' });
    expect(parseCodeSlashCommand('/clear')).toEqual({ type: 'clear' });
    expect(parseCodeSlashCommand('/status')).toEqual({ type: 'status' });
    expect(parseCodeSlashCommand('/cost')).toEqual({ type: 'cost' });
    expect(parseCodeSlashCommand('/usage')).toEqual({ type: 'cost' });
    expect(parseCodeSlashCommand('/new')).toEqual({ type: 'new' });
    expect(parseCodeSlashCommand('/terminal')).toEqual({ type: 'terminal' });
    expect(parseCodeSlashCommand('/pty')).toEqual({ type: 'terminal' });
    expect(parseCodeSlashCommand('/diff')).toEqual({ type: 'diff' });
    expect(parseCodeSlashCommand('/git')).toEqual({ type: 'diff' });

    expect(parseCodeSlashCommand('/mode')).toEqual({ type: 'mode' });
    expect(parseCodeSlashCommand('/mode autopilot')).toEqual({ type: 'mode', value: 'autopilot' });
    expect(parseCodeSlashCommand('/mode bogus')).toEqual({ type: 'mode', invalid: 'bogus' });

    expect(parseCodeSlashCommand('/model')).toEqual({ type: 'model' });
    expect(parseCodeSlashCommand('/model auto')).toEqual({ type: 'model', value: '' });
    expect(parseCodeSlashCommand('/model smart')).toEqual({ type: 'model', value: 'webbeesmart' });
    expect(parseCodeSlashCommand('/model supersmart')).toEqual({ type: 'model', value: 'supersmart' });
    expect(parseCodeSlashCommand('/model ultra')).toEqual({ type: 'model', value: 'ultrasmart' });
    expect(parseCodeSlashCommand('/model unknown')).toEqual({ type: 'model', invalid: 'unknown' });

    expect(parseCodeSlashCommand('/facts on')).toEqual({ type: 'facts', value: true });
    expect(parseCodeSlashCommand('/facts off')).toEqual({ type: 'facts', value: false });
    expect(parseCodeSlashCommand('/facts maybe')).toEqual({ type: 'facts', invalid: 'maybe' });

    expect(parseCodeSlashCommand('/marathon on')).toEqual({ type: 'marathon', value: true });
    expect(parseCodeSlashCommand('/marathon off')).toEqual({ type: 'marathon', value: false });

    expect(parseCodeSlashCommand('/rename Refactor API')).toEqual({
      type: 'rename',
      name: 'Refactor API',
    });

    expect(parseCodeSlashCommand('/foobar 123')).toEqual({ type: 'unknown', raw: '/foobar' });
  });

  it('filters slash autocomplete suggestions cleanly', () => {
    expect(filterSlashSuggestions('hello')).toEqual([]);
    expect(filterSlashSuggestions('/mode plan')).toEqual([]);
    const all = filterSlashSuggestions('/');
    expect(all.length).toBeGreaterThanOrEqual(10);
    const m = filterSlashSuggestions('/mo');
    expect(m.map((s) => s.cmd)).toEqual(['/mode', '/model']);
  });

  it('formats bilingual terminal help markdown', () => {
    const en = formatCodeHelpMarkdown();
    setCurrentLocale('ru');
    const ru = formatCodeHelpMarkdown();
    setCurrentLocale('en');
    expect(en).toContain('/terminal');
    expect(en).toContain('Shift+Tab');
    expect(en).toContain('Ctrl+B / ⌘B');
    expect(en).toContain('Ctrl+Shift+B / ⌘⇧B');
    expect(ru).toContain('/terminal');
    expect(ru).toContain('Горячие клавиши');
    expect(ru).toContain('Ctrl+B / ⌘B');
  });

  it('cycles agent model tiers in terminal order via Ctrl+B and Cmd+B', () => {
    expect(AGENT_MODEL_TIER_ORDER).toEqual(['', 'webbeesmart', 'supersmart', 'ultrasmart']);
    expect(getNextAgentModelTier('')).toBe('webbeesmart');
    expect(getNextAgentModelTier('webbeesmart')).toBe('supersmart');
    expect(getNextAgentModelTier('supersmart')).toBe('ultrasmart');
    expect(getNextAgentModelTier('ultrasmart')).toBe('');

    expect(
      isAgentModelCycleShortcut({ key: 'b', ctrlKey: true, metaKey: false, shiftKey: false, altKey: false })
    ).toBe(true);
    expect(
      isAgentModelCycleShortcut({ key: 'B', ctrlKey: false, metaKey: true, shiftKey: false, altKey: false })
    ).toBe(true);
    expect(
      isAgentModelCycleShortcut({ key: 'b', ctrlKey: true, metaKey: true, shiftKey: false, altKey: false })
    ).toBe(false);
    // Ctrl+Shift+B is "to the background", Ctrl+Z is undo (owner 12-13)
    expect(
      isAgentModelCycleShortcut({ key: 'b', ctrlKey: true, metaKey: false, shiftKey: true, altKey: false })
    ).toBe(false);
    expect(
      isAgentModelCycleShortcut({ key: 'z', ctrlKey: true, metaKey: false, shiftKey: false, altKey: false })
    ).toBe(false);
    expect(
      isAgentModelCycleShortcut({ key: 'b', ctrlKey: true, metaKey: false, shiftKey: false, altKey: true })
    ).toBe(false);
    expect(
      isAgentModelCycleShortcut({ key: 't', ctrlKey: true, metaKey: false, shiftKey: false, altKey: false })
    ).toBe(false);
  });

  it('intercepts Ctrl+B / Cmd+B in capture phase before the global model key', () => {
    const listeners = {
      capture: [] as Array<(e: KeyboardEvent) => void>,
      bubble: [] as Array<(e: KeyboardEvent) => void>,
    };
    const fakeWin = {
      navigator: { platform: 'MacIntel', userAgent: 'Mozilla/5.0 (Macintosh)' },
      addEventListener: (type: string, fn: EventListenerOrEventListenerObject, capture?: boolean) => {
        if (type !== 'keydown' || typeof fn !== 'function') return;
        if (capture) listeners.capture.push(fn as (e: KeyboardEvent) => void);
        else listeners.bubble.push(fn as (e: KeyboardEvent) => void);
      },
      removeEventListener: vi.fn(),
    } as unknown as Window;

    const onToggleSidebar = vi.fn();
    const detachMacos = attachMacosIntegration(
      { onToggleSidebar },
      {
        env: {
          win: fakeWin,
          doc: null,
          isTauri: () => false,
          isMacos: () => true,
        },
        dedupWindowMs: 0,
      }
    );

    let currentTier: ModelTier = '';
    const onTierChange = vi.fn((next: ModelTier) => {
      currentTier = next;
    });

    const agentCaptureListener = (e: KeyboardEvent) => {
      handleAgentModelCycleShortcut(e, currentTier, onTierChange);
    };
    fakeWin.addEventListener('keydown', agentCaptureListener as EventListener, true);

    const dispatchKey = (opts: { key: string; ctrlKey?: boolean; metaKey?: boolean }) => {
      let defaultPrevented = false;
      let stopped = false;
      const evt = {
        key: opts.key,
        ctrlKey: Boolean(opts.ctrlKey),
        metaKey: Boolean(opts.metaKey),
        shiftKey: false,
        altKey: false,
        target: null,
        get defaultPrevented() {
          return defaultPrevented;
        },
        preventDefault: () => {
          defaultPrevented = true;
        },
        stopPropagation: () => {
          stopped = true;
        },
      } as unknown as KeyboardEvent;

      for (const fn of listeners.capture) {
        fn(evt);
        if (stopped) break;
      }
      if (!stopped) {
        for (const fn of listeners.bubble) {
          fn(evt);
        }
      }
      return { defaultPrevented, stopped };
    };

    const r1 = dispatchKey({ key: 'b', ctrlKey: true });
    expect(r1).toEqual({ defaultPrevented: true, stopped: true });
    expect(currentTier).toBe('webbeesmart');

    const r2 = dispatchKey({ key: 'b', metaKey: true });
    expect(r2).toEqual({ defaultPrevented: true, stopped: true });
    expect(currentTier).toBe('supersmart');

    const r3 = dispatchKey({ key: 'B', metaKey: true });
    expect(r3).toEqual({ defaultPrevented: true, stopped: true });
    expect(currentTier).toBe('ultrasmart');

    const r4 = dispatchKey({ key: 'b', ctrlKey: true });
    expect(r4).toEqual({ defaultPrevented: true, stopped: true });
    expect(currentTier).toBe('');

    expect(onTierChange).toHaveBeenCalledTimes(4);
    expect(onToggleSidebar).not.toHaveBeenCalled();
    detachMacos();
  });

  it('names and colours tiers as the terminal does', () => {
    expect(agentModelTierLook('')).toEqual({ label: 'Auto', color: '#00afd7', bold: false });
    expect(agentModelTierLook('webbeesmart').color).toBe('#5fd7af');
    expect(agentModelTierLook('supersmart').color).toBe('#5f87ff');
    expect(agentModelTierLook('ultrasmart')).toEqual({ label: 'UltraSmart', color: '#ff5fd7', bold: true });
  });
});
