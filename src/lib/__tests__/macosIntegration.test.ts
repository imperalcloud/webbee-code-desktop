import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  MACOS_MENU_EVENTS,
  MACOS_TITLEBAR_HEIGHT,
  MACOS_TRAFFIC_LIGHT_INSET_LEFT,
  applyMacosChromeAttributes,
  attachMacosIntegration,
  detectMacosPlatform,
  getInitialMacosChromeState,
  normalizeMacosNavView,
  normalizeResolvedTheme,
  resolveEffectiveTheme,
  type MacosIntegrationHandlers,
} from '../macosIntegration';

type MockDoc = {
  documentElement: {
    attrs: Record<string, string>;
    setAttribute: (k: string, v: string) => void;
    removeAttribute: (k: string) => void;
    getAttribute: (k: string) => string | null;
  };
};

function createMockDoc(): MockDoc {
  const attrs: Record<string, string> = {};
  return {
    documentElement: {
      attrs,
      setAttribute(k: string, v: string) {
        attrs[k] = v;
      },
      removeAttribute(k: string) {
        delete attrs[k];
      },
      getAttribute(k: string) {
        return k in attrs ? attrs[k] : null;
      },
    },
  };
}

type KeyListener = (e: KeyboardEvent) => void;
type MediaListener = (e: { matches: boolean }) => void;

function createMockWindow(opts: { platform?: string; prefersDark?: boolean } = {}) {
  let dark = opts.prefersDark ?? true;
  const keyListeners = new Set<KeyListener>();
  const mediaListeners = new Set<MediaListener>();

  const mql = {
    get matches() {
      return dark;
    },
    addEventListener: (_type: string, cb: MediaListener) => {
      mediaListeners.add(cb);
    },
    removeEventListener: (_type: string, cb: MediaListener) => {
      mediaListeners.delete(cb);
    },
  };

  const win = {
    navigator: {
      platform: opts.platform ?? 'MacIntel',
      userAgent: opts.platform === 'Linux x86_64' ? 'Mozilla/5.0 X11; Linux x86_64' : 'Mozilla/5.0 Macintosh; Intel Mac OS X 10_15_7',
    },
    matchMedia: (_query: string) => mql,
    addEventListener: (type: string, cb: KeyListener) => {
      if (type === 'keydown') keyListeners.add(cb);
    },
    removeEventListener: (type: string, cb: KeyListener) => {
      if (type === 'keydown') keyListeners.delete(cb);
    },
    dispatchKeydown(init: Partial<KeyboardEvent> & { key: string }) {
      let prevented = false;
      const evt: Record<string, unknown> = {
        metaKey: false,
        ctrlKey: false,
        altKey: false,
        shiftKey: false,
        defaultPrevented: false,
        ...init,
        preventDefault() {
          prevented = true;
          evt.defaultPrevented = true;
        },
      };
      for (const cb of Array.from(keyListeners)) {
        cb(evt as unknown as KeyboardEvent);
      }
      return prevented;
    },
    setSystemDark(nextDark: boolean) {
      dark = nextDark;
      for (const cb of Array.from(mediaListeners)) {
        cb({ matches: nextDark });
      }
    },
    get keyListenerCount() {
      return keyListeners.size;
    },
    get mediaListenerCount() {
      return mediaListeners.size;
    },
  };

  return win;
}

describe('macosIntegration module', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('normalizes menu view payloads including singular conversation alias', () => {
    expect(normalizeMacosNavView('conversation')).toBe('conversations');
    expect(normalizeMacosNavView('conversations')).toBe('conversations');
    expect(normalizeMacosNavView('code')).toBe('code');
    expect(normalizeMacosNavView('webbee-code')).toBe('code');
    expect(normalizeMacosNavView('  Agents ')).toBe('agents');
    expect(normalizeMacosNavView('ops')).toBe('ops');
    expect(normalizeMacosNavView('coworking')).toBe('coworking');
    expect(normalizeMacosNavView('dev')).toBe('dev');
    expect(normalizeMacosNavView('machine')).toBe('dev');
    expect(normalizeMacosNavView('apps')).toBe('apps');
    expect(normalizeMacosNavView('automations')).toBe('automations');
    expect(normalizeMacosNavView('billing')).toBe('billing');
    expect(normalizeMacosNavView('settings')).toBe('settings');
    expect(normalizeMacosNavView('rooms')).toBeNull();
    expect(normalizeMacosNavView('')).toBeNull();
    expect(normalizeMacosNavView(42)).toBeNull();
  });

  it('normalizes theme values and resolves system preference', () => {
    expect(normalizeResolvedTheme('dark')).toBe('dark');
    expect(normalizeResolvedTheme('LIGHT')).toBe('light');
    expect(normalizeResolvedTheme('system')).toBeNull();
    expect(resolveEffectiveTheme('system', 'light')).toBe('light');
    expect(resolveEffectiveTheme('system', 'dark')).toBe('dark');
    expect(resolveEffectiveTheme('dark', 'light')).toBe('dark');
    expect(resolveEffectiveTheme('light', 'dark')).toBe('light');
  });

  it('detects macOS vs non-macOS and sets traffic light attributes cleanly', () => {
    const macWin = createMockWindow({ platform: 'MacIntel', prefersDark: false });
    const linuxWin = createMockWindow({ platform: 'Linux x86_64', prefersDark: true });

    expect(detectMacosPlatform(macWin as unknown as Window)).toBe(true);
    expect(detectMacosPlatform(linuxWin as unknown as Window)).toBe(false);

    const macInit = getInitialMacosChromeState({
      isTauri: () => true,
      win: macWin as unknown as Window,
    });
    expect(macInit).toEqual({
      isMacos: true,
      overlayTitlebar: true,
      isFullscreen: false,
      safeInsetLeft: MACOS_TRAFFIC_LIGHT_INSET_LEFT,
      titlebarHeight: MACOS_TITLEBAR_HEIGHT,
      systemTheme: 'light',
    });

    const doc = createMockDoc();
    applyMacosChromeAttributes(macInit, doc as unknown as Document);
    expect(doc.documentElement.getAttribute('data-platform')).toBe('macos');
    expect(doc.documentElement.getAttribute('data-macos-overlay-titlebar')).toBe('true');
    expect(doc.documentElement.getAttribute('data-macos-fullscreen')).toBe('false');

    // Non-macOS clears overlay attributes so Linux/Windows have 0px inset
    const linuxInit = getInitialMacosChromeState({
      isTauri: () => true,
      win: linuxWin as unknown as Window,
    });
    expect(linuxInit.safeInsetLeft).toBe(0);
    expect(linuxInit.titlebarHeight).toBe(0);
    applyMacosChromeAttributes(linuxInit, doc as unknown as Document);
    expect(doc.documentElement.getAttribute('data-platform')).toBe('other');
    expect(doc.documentElement.getAttribute('data-macos-overlay-titlebar')).toBeNull();
  });

  it('dispatches all native Tauri macOS menu events, fullscreen and live theme updates', async () => {
    const doc = createMockDoc();
    const win = createMockWindow({ platform: 'MacIntel', prefersDark: true });
    const eventCallbacks = new Map<string, (payload: unknown) => void>();
    const unlistenSpies: Array<ReturnType<typeof vi.fn>> = [];

    const listen = vi.fn(async (eventName: string, handler: (payload: unknown) => void) => {
      eventCallbacks.set(eventName, handler);
      const unlisten = vi.fn(() => {
        eventCallbacks.delete(eventName);
      });
      unlistenSpies.push(unlisten);
      return unlisten;
    });

    const invoke = vi.fn(async (cmd: string) => {
      if (cmd === 'get_macos_window_chrome') {
        return {
          is_macos: true,
          overlay_titlebar: true,
          is_fullscreen: false,
          system_theme: 'light',
          safe_inset_left: 78,
          titlebar_height: 38,
        };
      }
      return undefined;
    });

    const handlers: Required<MacosIntegrationHandlers> = {
      onOpenSettings: vi.fn(),
      onNewConversation: vi.fn(),
      onToggleSidebar: vi.fn(),
      onOpenCommandPalette: vi.fn(),
      onSwitchView: vi.fn(),
      onSystemThemeChange: vi.fn(),
      onFullscreenChange: vi.fn(),
      onZoomIn: vi.fn(),
      onZoomOut: vi.fn(),
      onZoomReset: vi.fn(),
    };

    let currentMs = 1000;
    const detach = attachMacosIntegration(handlers, {
      themeMode: 'system',
      env: {
        isTauri: () => true,
        isMacos: () => true,
        listen: listen as never,
        invoke: invoke as never,
        doc: doc as unknown as Document,
        win: win as unknown as Window,
        now: () => currentMs,
      },
    });

    // Wait for async listener registration + chrome hydration
    await Promise.resolve();
    await Promise.resolve();

    expect(doc.documentElement.getAttribute('data-theme')).toBe('light');
    expect(handlers.onSystemThemeChange).toHaveBeenCalledWith('light');

    eventCallbacks.get(MACOS_MENU_EVENTS.openSettings)?.(undefined);
    expect(handlers.onOpenSettings).toHaveBeenCalledTimes(1);

    eventCallbacks.get(MACOS_MENU_EVENTS.newConversation)?.(undefined);
    expect(handlers.onNewConversation).toHaveBeenCalledTimes(1);

    eventCallbacks.get(MACOS_MENU_EVENTS.toggleSidebar)?.(undefined);
    expect(handlers.onToggleSidebar).toHaveBeenCalledTimes(1);

    eventCallbacks.get(MACOS_MENU_EVENTS.openCommandPalette)?.(undefined);
    expect(handlers.onOpenCommandPalette).toHaveBeenCalledTimes(1);

    // Dedup: immediate DOM Cmd+K within 80ms after menu event does not double-fire
    currentMs += 20;
    const prevented = win.dispatchKeydown({ key: 'k', metaKey: true });
    expect(prevented).toBe(true);
    expect(handlers.onOpenCommandPalette).toHaveBeenCalledTimes(1);

    // After dedup window, DOM Cmd+K fires normally
    currentMs += 150;
    win.dispatchKeydown({ key: 'k', metaKey: true });
    expect(handlers.onOpenCommandPalette).toHaveBeenCalledTimes(2);

    // View switching including legacy "conversation" -> "conversations"
    eventCallbacks.get(MACOS_MENU_EVENTS.switchView)?.('conversation');
    eventCallbacks.get(MACOS_MENU_EVENTS.switchView)?.('ops');
    eventCallbacks.get(MACOS_MENU_EVENTS.switchView)?.('unknown-view');
    expect(handlers.onSwitchView).toHaveBeenNthCalledWith(1, 'conversations');
    expect(handlers.onSwitchView).toHaveBeenNthCalledWith(2, 'ops');
    expect(handlers.onSwitchView).toHaveBeenCalledTimes(2);

    // Live theme switch without restart (via native event and matchMedia)
    eventCallbacks.get(MACOS_MENU_EVENTS.themeChanged)?.('dark');
    expect(doc.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(handlers.onSystemThemeChange).toHaveBeenLastCalledWith('dark');

    win.setSystemDark(false);
    expect(doc.documentElement.getAttribute('data-theme')).toBe('light');
    expect(handlers.onSystemThemeChange).toHaveBeenLastCalledWith('light');

    // Native fullscreen collapses traffic-light inset via data-macos-fullscreen
    eventCallbacks.get(MACOS_MENU_EVENTS.fullscreenChanged)?.(true);
    expect(doc.documentElement.getAttribute('data-macos-fullscreen')).toBe('true');
    expect(handlers.onFullscreenChange).toHaveBeenCalledWith(true);

    // Detach cleans up all listeners cleanly
    detach();
    expect(win.keyListenerCount).toBe(0);
    expect(win.mediaListenerCount).toBe(0);
    for (const u of unlistenSpies) {
      expect(u).toHaveBeenCalledTimes(1);
    }
  });

  it('supports full keyboard shortcuts in non-Tauri browser/preview mode', () => {
    const doc = createMockDoc();
    const win = createMockWindow({ platform: 'MacIntel', prefersDark: true });
    const handlers: Required<MacosIntegrationHandlers> = {
      onOpenSettings: vi.fn(),
      onNewConversation: vi.fn(),
      onToggleSidebar: vi.fn(),
      onOpenCommandPalette: vi.fn(),
      onSwitchView: vi.fn(),
      onSystemThemeChange: vi.fn(),
      onFullscreenChange: vi.fn(),
      onZoomIn: vi.fn(),
      onZoomOut: vi.fn(),
      onZoomReset: vi.fn(),
    };

    let t = 5000;
    const detach = attachMacosIntegration(handlers, {
      env: {
        isTauri: () => false,
        isMacos: () => true,
        doc: doc as unknown as Document,
        win: win as unknown as Window,
        now: () => {
          t += 200;
          return t;
        },
      },
    });

    expect(win.dispatchKeydown({ key: ',', metaKey: true })).toBe(true);
    expect(handlers.onOpenSettings).toHaveBeenCalledTimes(1);

    expect(win.dispatchKeydown({ key: 'n', metaKey: true })).toBe(true);
    expect(handlers.onNewConversation).toHaveBeenCalledTimes(1);

    expect(win.dispatchKeydown({ key: 'm', metaKey: true, shiftKey: true })).toBe(true);
    expect(handlers.onToggleSidebar).toHaveBeenCalledTimes(1);

    // ⌘⇧M cycles the tier also while the caret is in a prompt field
    expect(win.dispatchKeydown({ key: 'M', metaKey: true, shiftKey: true, target: { tagName: 'TEXTAREA' } as unknown as EventTarget })).toBe(true);
    expect(handlers.onToggleSidebar).toHaveBeenCalledTimes(2);

    // ⌘B is "to the background" in an agent and ⌘Z is undo (owner 12-13): neither is taken here
    expect(win.dispatchKeydown({ key: 'b', metaKey: true })).toBe(false);
    expect(win.dispatchKeydown({ key: 'z', metaKey: true })).toBe(false);
    expect(handlers.onToggleSidebar).toHaveBeenCalledTimes(2);

    expect(win.dispatchKeydown({ key: 'k', metaKey: true })).toBe(true);
    expect(handlers.onOpenCommandPalette).toHaveBeenCalledTimes(1);

    expect(win.dispatchKeydown({ key: '1', metaKey: true })).toBe(true);
    expect(win.dispatchKeydown({ key: '2', metaKey: true })).toBe(true);
    expect(win.dispatchKeydown({ key: '3', metaKey: true })).toBe(true);
    expect(win.dispatchKeydown({ key: '4', metaKey: true })).toBe(true);
    expect(win.dispatchKeydown({ key: '5', metaKey: true })).toBe(true);
    expect(handlers.onSwitchView).toHaveBeenNthCalledWith(1, 'conversations');
    expect(handlers.onSwitchView).toHaveBeenNthCalledWith(2, 'coworking');
    expect(handlers.onSwitchView).toHaveBeenNthCalledWith(3, 'agents');
    expect(handlers.onSwitchView).toHaveBeenNthCalledWith(4, 'apps');
    expect(handlers.onSwitchView).toHaveBeenNthCalledWith(5, 'automations');

    detach();
  });
});
