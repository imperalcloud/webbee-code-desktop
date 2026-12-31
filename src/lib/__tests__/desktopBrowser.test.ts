import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clampBrowserSidebarWidth,
  closeDesktopBrowser,
  DEFAULT_BROWSER_SIDEBAR_WIDTH,
  DESKTOP_BROWSER_COMMAND_EVENT,
  detectAgentBrowserActivity,
  dispatchAgentBrowserCommand,
  ensureDesktopBrowserEventBridge,
  formatBrowserHost,
  getDesktopBrowserState,
  goBackDesktopBrowser,
  goForwardDesktopBrowser,
  MAX_BROWSER_SIDEBAR_WIDTH,
  MIN_BROWSER_SIDEBAR_WIDTH,
  navigateDesktopBrowser,
  normalizeBrowserUrl,
  openDesktopBrowser,
  releaseAgentBrowserControl,
  reloadDesktopBrowser,
  resetDesktopBrowserForTests,
  resolveBrowserViewportWidth,
  setDesktopBrowserViewport,
  setDesktopBrowserWidth,
  subscribeDesktopBrowser,
  syncAgentBrowserFromActivities,
  takeOverDesktopBrowserControl,
  toggleDesktopBrowser,
} from '../desktopBrowser';

describe('desktopBrowser - Lightweight Embedded Browser & Agent Control Protocol (#102)', () => {
  beforeEach(() => {
    resetDesktopBrowserForTests();
  });

  it('normalizes safe URLs and strictly rejects unsafe schemes', () => {
    expect(normalizeBrowserUrl('https://panel.imperal.io')).toBe('https://panel.imperal.io/');
    expect(normalizeBrowserUrl('imperal.io/docs')).toBe('https://imperal.io/docs');
    expect(normalizeBrowserUrl('localhost:4173/preview')).toBe('http://localhost:4173/preview');
    expect(normalizeBrowserUrl('127.0.0.1:8080')).toBe('http://127.0.0.1:8080/');
    expect(normalizeBrowserUrl('javascript:alert(1)')).toBeNull();
    expect(normalizeBrowserUrl('data:text/html,<h1>x</h1>')).toBeNull();
    expect(normalizeBrowserUrl('file:///etc/passwd')).toBeNull();
    expect(normalizeBrowserUrl('vbscript:msgbox(1)')).toBeNull();
    expect(normalizeBrowserUrl('   ')).toBeNull();

    expect(formatBrowserHost('https://docs.imperal.io/guide')).toBe('docs.imperal.io');
    expect(formatBrowserHost('http://localhost:3000/app')).toBe('localhost:3000');
  });

  it('maintains navigation history stack (back/forward/reload) and responsive viewport widths', () => {
    const listener = vi.fn();
    const unsub = subscribeDesktopBrowser(listener);

    expect(navigateDesktopBrowser('https://imperal.io')).toBe(true);
    expect(navigateDesktopBrowser('https://docs.imperal.io')).toBe(true);
    expect(navigateDesktopBrowser('localhost:3000')).toBe(true);

    let state = getDesktopBrowserState();
    expect(state.history).toEqual([
      'https://imperal.io/',
      'https://docs.imperal.io/',
      'http://localhost:3000/',
    ]);
    expect(state.historyIndex).toBe(2);

    expect(goBackDesktopBrowser()).toBe(true);
    expect(getDesktopBrowserState().url).toBe('https://docs.imperal.io/');
    expect(goBackDesktopBrowser()).toBe(true);
    expect(getDesktopBrowserState().url).toBe('https://imperal.io/');
    expect(goBackDesktopBrowser()).toBe(false);

    expect(goForwardDesktopBrowser()).toBe(true);
    expect(getDesktopBrowserState().url).toBe('https://docs.imperal.io/');

    const prevNonce = getDesktopBrowserState().reloadNonce;
    reloadDesktopBrowser();
    expect(getDesktopBrowserState().reloadNonce).toBe(prevNonce + 1);

    setDesktopBrowserViewport('mobile');
    expect(resolveBrowserViewportWidth(getDesktopBrowserState().viewport)).toBe(375);
    setDesktopBrowserViewport('tablet');
    expect(resolveBrowserViewportWidth(getDesktopBrowserState().viewport)).toBe(768);
    setDesktopBrowserViewport('desktop');
    expect(resolveBrowserViewportWidth(getDesktopBrowserState().viewport)).toBe(1440);
    setDesktopBrowserViewport('fit');
    expect(resolveBrowserViewportWidth(getDesktopBrowserState().viewport)).toBeNull();

    expect(listener).toHaveBeenCalled();
    unsub();
  });

  it('detects agent browser tool activities and extracts live URL + action kind', () => {
    const inspected = detectAgentBrowserActivity([
      { tool: 'read_file', summary: 'src/App.tsx', status: 'done' },
      {
        tool: 'inspect_page',
        summary: 'Inspecting https://panel.imperal.io/billing at 1440px',
        status: 'running',
      },
    ]);
    expect(inspected).toMatchObject({
      action: 'inspect',
      url: 'https://panel.imperal.io/billing',
    });

    const readUrl = detectAgentBrowserActivity([
      {
        tool: 'read_url',
        details: 'https://docs.imperal.io/getting-started',
        status: 'running',
      },
    ]);
    expect(readUrl).toMatchObject({
      action: 'read',
      url: 'https://docs.imperal.io/getting-started',
    });

    const nonBrowser = detectAgentBrowserActivity([
      { tool: 'bash', summary: 'pnpm test', status: 'running' },
    ]);
    expect(nonBrowser).toBeNull();
  });

  it('drives live Agent Browser Control Protocol: auto-open, takeover by user, and release on turn end', () => {
    const initialRev = getDesktopBrowserState().autoOpenRevision;

    syncAgentBrowserFromActivities({
      sessionId: 'sess_42',
      running: true,
      agentName: 'Webbee',
      activities: [
        {
          tool: 'inspect_page',
          summary: 'Checking http://127.0.0.1:4173/?preview=1',
          status: 'running',
        },
      ],
    });

    let state = getDesktopBrowserState();
    expect(state.url).toBe('http://127.0.0.1:4173/?preview=1');
    expect(state.agentControl.active).toBe(true);
    expect(state.agentControl.agentName).toBe('Webbee');
    expect(state.agentControl.action).toBe('inspect');
    expect(state.agentControl.sessionId).toBe('sess_42');
    expect(state.autoOpenRevision).toBe(initialRev + 1);

    // User clicks "Take control"
    takeOverDesktopBrowserControl();
    state = getDesktopBrowserState();
    expect(state.agentControl.active).toBe(false);
    expect(state.agentControl.userTookControl).toBe(true);

    // Subsequent agent navigation while same session is still taken over should not hijack URL
    expect(
      dispatchAgentBrowserCommand({
        action: 'navigate',
        url: 'https://imperal.io',
        sessionId: 'sess_42',
      })
    ).toBe(false);
    expect(getDesktopBrowserState().url).toBe('http://127.0.0.1:4173/?preview=1');

    // Turn completes -> releases control cleanly
    syncAgentBrowserFromActivities({
      sessionId: 'sess_42',
      running: false,
      activities: [],
    });
    expect(getDesktopBrowserState().agentControl.active).toBe(false);
    expect(getDesktopBrowserState().agentControl.userTookControl).toBe(false);

    // Explicit release helper is idempotent
    releaseAgentBrowserControl('sess_42');
    expect(getDesktopBrowserState().agentControl.active).toBe(false);
  });

  it('listens to window CustomEvent bridge for external/Tauri browser commands', () => {
    const handlers = new Map<string, EventListener>();
    (globalThis as unknown as { window: Record<string, unknown> }).window = {
      addEventListener: (name: string, fn: EventListener) => {
        handlers.set(name, fn);
      },
    };

    ensureDesktopBrowserEventBridge();
    const handler = handlers.get(DESKTOP_BROWSER_COMMAND_EVENT);
    expect(handler).toBeDefined();

    handler?.({
      detail: {
        action: 'navigate',
        url: 'https://imperal.io/status',
        agentName: 'Webbee',
        actionKind: 'navigate',
        actionLabel: 'Opening Imperal status page',
        sessionId: 'sess_evt',
        autoOpen: true,
      },
    } as unknown as Event);

    const state = getDesktopBrowserState();
    expect(state.url).toBe('https://imperal.io/status');
    expect(state.open).toBe(true);
    expect(state.agentControl.active).toBe(true);
    expect(state.agentControl.actionLabel).toBe('Opening Imperal status page');
  });

  it('starts strictly closed (lazy), opens/closes/toggles cleanly, and clamps resizable sidebar width', () => {
    expect(getDesktopBrowserState().open).toBe(false);
    expect(getDesktopBrowserState().width).toBe(DEFAULT_BROWSER_SIDEBAR_WIDTH);

    toggleDesktopBrowser();
    expect(getDesktopBrowserState().open).toBe(true);

    openDesktopBrowser('https://imperal.io/docs');
    expect(getDesktopBrowserState().open).toBe(true);
    expect(getDesktopBrowserState().url).toBe('https://imperal.io/docs');

    setDesktopBrowserWidth(120);
    expect(getDesktopBrowserState().width).toBe(MIN_BROWSER_SIDEBAR_WIDTH);
    setDesktopBrowserWidth(2400);
    expect(getDesktopBrowserState().width).toBe(MAX_BROWSER_SIDEBAR_WIDTH);
    setDesktopBrowserWidth(640.4);
    expect(getDesktopBrowserState().width).toBe(640);
    expect(clampBrowserSidebarWidth(Number.NaN)).toBe(DEFAULT_BROWSER_SIDEBAR_WIDTH);

    closeDesktopBrowser();
    expect(getDesktopBrowserState().open).toBe(false);

    // Agent close command also closes the sidebar
    openDesktopBrowser();
    expect(dispatchAgentBrowserCommand({ action: 'close' })).toBe(true);
    expect(getDesktopBrowserState().open).toBe(false);
  });
});
