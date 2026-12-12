import { useEffect, useRef, useState } from 'react';
import { invokeCommand, isTauriRuntime, listenEvent } from './bridge';
import '../styles/macos-chrome.css';

export type MacosNavView =
  | 'conversations'
  | 'code'
  | 'agents'
  | 'ops'
  | 'coworking'
  | 'dev'
  | 'apps'
  | 'automations'
  | 'billing'
  | 'settings';

export type ResolvedTheme = 'dark' | 'light';
export type ThemePreference = 'system' | 'dark' | 'light';

export const MACOS_TRAFFIC_LIGHT_INSET_LEFT = 82;
export const MACOS_TITLEBAR_HEIGHT = 44;

export const MACOS_MENU_EVENTS = {
  openSettings: 'menu-open-settings',
  newConversation: 'menu-new-conversation',
  toggleSidebar: 'menu-toggle-sidebar',
  openCommandPalette: 'menu-open-command-palette',
  switchView: 'menu-switch-view',
  themeChanged: 'macos-theme-changed',
  fullscreenChanged: 'macos-fullscreen-changed',
} as const;

export interface MacosWindowChromeState {
  is_macos: boolean;
  overlay_titlebar: boolean;
  is_fullscreen: boolean;
  system_theme: ResolvedTheme;
  safe_inset_left: number;
  titlebar_height: number;
}

export interface MacosChromeState {
  isMacos: boolean;
  overlayTitlebar: boolean;
  isFullscreen: boolean;
  safeInsetLeft: number;
  titlebarHeight: number;
  systemTheme: ResolvedTheme;
}

export interface MacosIntegrationHandlers {
  onOpenSettings?: () => void;
  onNewConversation?: () => void;
  onToggleSidebar?: () => void;
  onOpenCommandPalette?: () => void;
  onSwitchView?: (view: MacosNavView) => void;
  onSystemThemeChange?: (theme: ResolvedTheme) => void;
  onFullscreenChange?: (isFullscreen: boolean) => void;
  onZoomIn?: () => void;
  onZoomOut?: () => void;
  onZoomReset?: () => void;
}

export interface MacosIntegrationEnv {
  isTauri?: () => boolean;
  isMacos?: () => boolean;
  listen?: typeof listenEvent;
  invoke?: typeof invokeCommand;
  doc?: Document | null;
  win?: Window | null;
  now?: () => number;
}

export interface MacosIntegrationOptions {
  /** Keep DOM keyboard shortcuts (`⌘K`, and in non-Tauri dev/browser also `⌘,`, `⌘N`, `⌘B`, `⌘1..⌘7`) active. Default: true. */
  enableKeyboardFallback?: boolean;
  /** If provided, automatically updates `document.documentElement[data-theme]` when system theme changes and `themeMode === 'system'`. */
  themeMode?: ThemePreference;
  /** Dedup window (ms) between native menu events and DOM keydown events. Default: 80. */
  dedupWindowMs?: number;
  /** Injectable environment for tests. */
  env?: MacosIntegrationEnv;
}

const VALID_VIEWS = new Set<MacosNavView>([
  'conversations',
  'code',
  'agents',
  'ops',
  'coworking',
  'dev',
  'apps',
  'automations',
  'billing',
  'settings',
]);

/**
 * Normalize raw view payloads emitted from the macOS menu (`menu-switch-view`)
 * or keyboard shortcuts into a canonical `MacosNavView`.
 */
export function normalizeMacosNavView(raw: unknown): MacosNavView | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim().toLowerCase();
  if (cleaned === 'conversation' || cleaned === 'conversations') {
    return 'conversations';
  }
  if (cleaned === 'machine' || cleaned === 'workspace' || cleaned === 'dev') {
    return 'dev';
  }
  if (cleaned === 'code' || cleaned === 'webbee-code' || cleaned === 'webbee_code') {
    return 'code';
  }
  if (VALID_VIEWS.has(cleaned as MacosNavView)) {
    return cleaned as MacosNavView;
  }
  return null;
}

export function normalizeResolvedTheme(raw: unknown): ResolvedTheme | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim().toLowerCase();
  if (cleaned === 'dark' || cleaned === 'light') {
    return cleaned;
  }
  return null;
}

export function resolveEffectiveTheme(
  mode: ThemePreference,
  systemTheme: ResolvedTheme
): ResolvedTheme {
  if (mode === 'dark' || mode === 'light') return mode;
  return systemTheme;
}

export function detectMacosPlatform(win?: Window | null): boolean {
  const target = win ?? (typeof window !== 'undefined' ? window : null);
  const nav = target?.navigator;
  if (!nav) return false;
  const platform = (nav.platform || '').toLowerCase();
  const ua = (nav.userAgent || '').toLowerCase();
  return platform.includes('mac') || ua.includes('mac os x') || ua.includes('macintosh');
}

export function detectSystemTheme(win?: Window | null): ResolvedTheme {
  const target = win ?? (typeof window !== 'undefined' ? window : null);
  try {
    if (target?.matchMedia && target.matchMedia('(prefers-color-scheme: dark)').matches) {
      return 'dark';
    }
  } catch {
    // ignore matchMedia errors in minimal environments
  }
  return 'light';
}

export function applyDocumentTheme(theme: ResolvedTheme, doc?: Document | null): void {
  const target = doc ?? (typeof document !== 'undefined' ? document : null);
  if (!target?.documentElement) return;
  target.documentElement.setAttribute('data-theme', theme);
  if (target.documentElement.style) {
    target.documentElement.style.colorScheme = theme;
  }
}

export function applyMacosChromeAttributes(
  state: Pick<MacosChromeState, 'isMacos' | 'overlayTitlebar' | 'isFullscreen'>,
  doc?: Document | null
): void {
  const target = doc ?? (typeof document !== 'undefined' ? document : null);
  const root = target?.documentElement;
  if (!root) return;

  root.setAttribute('data-platform', state.isMacos ? 'macos' : 'other');

  if (state.isMacos && state.overlayTitlebar) {
    root.setAttribute('data-macos-overlay-titlebar', 'true');
    root.setAttribute('data-macos-fullscreen', state.isFullscreen ? 'true' : 'false');
  } else {
    root.removeAttribute('data-macos-overlay-titlebar');
    root.removeAttribute('data-macos-fullscreen');
  }
}

export function getInitialMacosChromeState(env?: MacosIntegrationEnv): MacosChromeState {
  const win = env?.win !== undefined ? env.win : typeof window !== 'undefined' ? window : null;
  const isMacos = env?.isMacos ? env.isMacos() : detectMacosPlatform(win);
  const inTauri = env?.isTauri ? env.isTauri() : isTauriRuntime();
  const overlayTitlebar = isMacos && inTauri;
  return {
    isMacos,
    overlayTitlebar,
    isFullscreen: false,
    safeInsetLeft: overlayTitlebar ? MACOS_TRAFFIC_LIGHT_INSET_LEFT : 0,
    titlebarHeight: overlayTitlebar ? MACOS_TITLEBAR_HEIGHT : 0,
    systemTheme: detectSystemTheme(win),
  };
}

const DIGIT_SHORTCUT_TO_VIEW: Record<string, MacosNavView> = {
  '1': 'conversations',
  '2': 'coworking',
  '3': 'agents',
  '4': 'apps',
  '5': 'automations',
};

function isEditableElement(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as { tagName?: string; isContentEditable?: boolean };
  const tag = (el.tagName || '').toUpperCase();
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || Boolean(el.isContentEditable);
}

/**
 * Imperatively attach all macOS native menu listeners, traffic-light chrome
 * attributes, live system theme syncing, and keyboard shortcut fallbacks.
 *
 * Returns a cleanup function that detaches every Tauri and DOM listener.
 */
export function attachMacosIntegration(
  handlers: MacosIntegrationHandlers,
  options: MacosIntegrationOptions = {}
): () => void {
  const env = options.env;
  const win = env?.win !== undefined ? env.win : typeof window !== 'undefined' ? window : null;
  const doc = env?.doc !== undefined ? env.doc : typeof document !== 'undefined' ? document : null;
  const inTauri = env?.isTauri ? env.isTauri() : isTauriRuntime();
  const isMacos = env?.isMacos ? env.isMacos() : detectMacosPlatform(win);
  const listen = env?.listen ?? listenEvent;
  const invoke = env?.invoke ?? invokeCommand;
  const now = env?.now ?? (() => Date.now());
  const dedupWindowMs = options.dedupWindowMs ?? 80;
  const enableKeyboardFallback = options.enableKeyboardFallback ?? true;

  let disposed = false;
  let overlayTitlebar = isMacos && inTauri;
  let isFullscreen = false;
  const lastFired = new Map<string, number>();

  const shouldFire = (key: string): boolean => {
    const t = now();
    const prev = lastFired.get(key);
    if (prev !== undefined && t - prev < dedupWindowMs) {
      return false;
    }
    lastFired.set(key, t);
    return true;
  };

  applyMacosChromeAttributes({ isMacos, overlayTitlebar, isFullscreen }, doc);

  const handleThemeUpdate = (nextTheme: ResolvedTheme) => {
    if (disposed) return;
    if (options.themeMode) {
      applyDocumentTheme(resolveEffectiveTheme(options.themeMode, nextTheme), doc);
    }
    handlers.onSystemThemeChange?.(nextTheme);
  };

  const handleFullscreenUpdate = (nextFullscreen: boolean) => {
    if (disposed) return;
    isFullscreen = Boolean(nextFullscreen);
    applyMacosChromeAttributes({ isMacos, overlayTitlebar, isFullscreen }, doc);
    handlers.onFullscreenChange?.(isFullscreen);
  };

  // Sync initial native chrome state from Rust when running inside Tauri
  if (inTauri) {
    invoke<MacosWindowChromeState>('get_macos_window_chrome')
      .then((state) => {
        if (disposed || !state) return;
        overlayTitlebar = Boolean(state.is_macos && state.overlay_titlebar);
        isFullscreen = Boolean(state.is_fullscreen);
        applyMacosChromeAttributes(
          { isMacos: Boolean(state.is_macos), overlayTitlebar, isFullscreen },
          doc
        );
        handlers.onFullscreenChange?.(isFullscreen);
        const normalizedTheme = normalizeResolvedTheme(state.system_theme);
        if (normalizedTheme) {
          handleThemeUpdate(normalizedTheme);
        }
      })
      .catch(() => {
        // Older backend without get_macos_window_chrome: keep detected defaults
      });
  }

  // Subscribe to Tauri menu & window events
  const unlisteners: Array<() => void> = [];
  const registerTauriListener = <T,>(eventName: string, cb: (payload: T) => void) => {
    listen<T>(eventName, (payload) => {
      if (!disposed) cb(payload);
    })
      .then((unlisten) => {
        if (disposed) {
          unlisten();
        } else {
          unlisteners.push(unlisten);
        }
      })
      .catch(() => {
        // ignore listener errors outside Tauri
      });
  };

  registerTauriListener<unknown>(MACOS_MENU_EVENTS.openSettings, () => {
    if (shouldFire('openSettings')) handlers.onOpenSettings?.();
  });

  registerTauriListener<unknown>(MACOS_MENU_EVENTS.newConversation, () => {
    if (shouldFire('newConversation')) handlers.onNewConversation?.();
  });

  registerTauriListener<unknown>(MACOS_MENU_EVENTS.toggleSidebar, () => {
    if (shouldFire('toggleSidebar')) handlers.onToggleSidebar?.();
  });

  registerTauriListener<unknown>(MACOS_MENU_EVENTS.openCommandPalette, () => {
    if (shouldFire('openCommandPalette')) handlers.onOpenCommandPalette?.();
  });

  registerTauriListener<unknown>(MACOS_MENU_EVENTS.switchView, (payload) => {
    const view = normalizeMacosNavView(payload);
    if (view && shouldFire(`switchView:${view}`)) {
      handlers.onSwitchView?.(view);
    }
  });

  registerTauriListener<unknown>(MACOS_MENU_EVENTS.themeChanged, (payload) => {
    const theme = normalizeResolvedTheme(payload);
    if (theme) handleThemeUpdate(theme);
  });

  registerTauriListener<unknown>(MACOS_MENU_EVENTS.fullscreenChanged, (payload) => {
    if (typeof payload === 'boolean') {
      handleFullscreenUpdate(payload);
    }
  });

  // Live system theme listener via matchMedia (works without restart in WKWebView & browsers)
  let removeMediaListener: (() => void) | null = null;
  if (win?.matchMedia) {
    try {
      const mql = win.matchMedia('(prefers-color-scheme: dark)');
      const onMediaChange = (e: MediaQueryListEvent) => {
        handleThemeUpdate(e.matches ? 'dark' : 'light');
      };
      if (typeof mql.addEventListener === 'function') {
        mql.addEventListener('change', onMediaChange);
        removeMediaListener = () => mql.removeEventListener('change', onMediaChange);
      } else if (typeof mql.addListener === 'function') {
        mql.addListener(onMediaChange);
        removeMediaListener = () => mql.removeListener(onMediaChange);
      }
    } catch {
      // ignore matchMedia errors
    }
  }

  // Keyboard fallback (⌘K always; ⌘, / ⌘N / ⌘B / ⌘1..⌘7 when native macOS menu is absent or did not intercept)
  let removeKeydownListener: (() => void) | null = null;
  if (enableKeyboardFallback && win) {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const key = e.key.toLowerCase();

      // Support both Ctrl+K and Cmd+K on every OS so Command Palette matches Panel everywhere
      if (key === 'k' && (e.metaKey || e.ctrlKey) && !(e.metaKey && e.ctrlKey) && !e.altKey && !e.shiftKey) {
        e.preventDefault();
        if (shouldFire('openCommandPalette')) handlers.onOpenCommandPalette?.();
        return;
      }

      const mod = isMacos ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
      if (!mod || e.altKey || e.shiftKey) return;

      if (key === ',') {
        e.preventDefault();
        if (shouldFire('openSettings')) handlers.onOpenSettings?.();
        return;
      }

      if (key === 'n') {
        e.preventDefault();
        if (shouldFire('newConversation')) handlers.onNewConversation?.();
        return;
      }

      if (key === 'b' && !isEditableElement(e.target)) {
        e.preventDefault();
        if (shouldFire('toggleSidebar')) handlers.onToggleSidebar?.();
        return;
      }

      const targetView = DIGIT_SHORTCUT_TO_VIEW[key];
      if (targetView) {
        e.preventDefault();
        if (shouldFire(`switchView:${targetView}`)) handlers.onSwitchView?.(targetView);
      }
    };

    win.addEventListener('keydown', onKeyDown);
    removeKeydownListener = () => win.removeEventListener('keydown', onKeyDown);
  }

  // Native Tauri v2 window drag & double-click maximize on titlebar / top workspace header.
  // Preload `getCurrentWindow` once so `startDragging()` executes synchronously inside
  // the macOS WKWebView `mousedown` NSEvent (async dynamic import on click misses the event).
  let removeDragListeners: (() => void) | null = null;
  if (inTauri && doc) {
    type TauriWinHandle = {
      startDragging: () => Promise<void>;
      toggleMaximize: () => Promise<void>;
    };
    let cachedWin: TauriWinHandle | null = null;
    void import('@tauri-apps/api/window')
      .then(({ getCurrentWindow }) => {
        if (!disposed) {
          cachedWin = getCurrentWindow();
        }
      })
      .catch(() => {});

    const isInteractiveControl = (target: EventTarget | null): boolean => {
      if (!target || typeof target !== 'object') return false;
      const el = target as Element;
      if (typeof el.closest !== 'function') return false;
      return Boolean(
        el.closest(
          'button, a, input, select, textarea, label, [role="button"], [role="menuitem"], [role="menu"], [data-macos-no-drag], .macos-titlebar-no-drag, .desktop-no-drag'
        )
      );
    };

    const isInsideTitlebar = (target: EventTarget | null): boolean => {
      if (!target || typeof target !== 'object') return false;
      const el = target as Element;
      if (typeof el.closest !== 'function') return false;
      return Boolean(
        el.closest('[data-tauri-drag-region], [data-macos-titlebar], [data-testid="workspace-shell"] > header')
      );
    };

    const onMouseDown = (e: MouseEvent) => {
      if (e.button !== 0 || e.detail > 1) return;
      if (!isInsideTitlebar(e.target) || isInteractiveControl(e.target)) return;
      if (cachedWin) {
        void cachedWin.startDragging().catch(() => {});
      } else {
        void import('@tauri-apps/api/window')
          .then(({ getCurrentWindow }) => {
            cachedWin = getCurrentWindow();
            return cachedWin.startDragging();
          })
          .catch(() => {});
      }
    };

    const onDblClick = (e: MouseEvent) => {
      if (e.button !== 0) return;
      if (!isInsideTitlebar(e.target) || isInteractiveControl(e.target)) return;
      if (cachedWin) {
        void cachedWin.toggleMaximize().catch(() => {});
      } else {
        void import('@tauri-apps/api/window')
          .then(({ getCurrentWindow }) => {
            cachedWin = getCurrentWindow();
            return cachedWin.toggleMaximize();
          })
          .catch(() => {});
      }
    };

    if (typeof doc.addEventListener === 'function') {
      doc.addEventListener('mousedown', onMouseDown);
      doc.addEventListener('dblclick', onDblClick);
      removeDragListeners = () => {
        doc.removeEventListener('mousedown', onMouseDown);
        doc.removeEventListener('dblclick', onDblClick);
      };
    }
  }

  return () => {
    disposed = true;
    for (const unlisten of unlisteners) {
      try {
        unlisten();
      } catch {
        // ignore
      }
    }
    unlisteners.length = 0;
    removeMediaListener?.();
    removeKeydownListener?.();
    removeDragListeners?.();
  };
}

/**
 * React hook wrapper around `attachMacosIntegration` for the new shell.
 * Handlers are stored in a ref so callers can pass inline callbacks without
 * re-subscribing Tauri listeners on every render.
 */
export function useMacosIntegration(
  handlers: MacosIntegrationHandlers,
  options: Omit<MacosIntegrationOptions, 'env'> = {}
): MacosChromeState {
  const handlersRef = useRef<MacosIntegrationHandlers>(handlers);
  handlersRef.current = handlers;

  const [chrome, setChrome] = useState<MacosChromeState>(() => getInitialMacosChromeState());

  useEffect(() => {
    const detach = attachMacosIntegration(
      {
        onOpenSettings: () => handlersRef.current.onOpenSettings?.(),
        onNewConversation: () => handlersRef.current.onNewConversation?.(),
        onToggleSidebar: () => handlersRef.current.onToggleSidebar?.(),
        onOpenCommandPalette: () => handlersRef.current.onOpenCommandPalette?.(),
        onSwitchView: (view) => handlersRef.current.onSwitchView?.(view),
        onSystemThemeChange: (theme) => {
          setChrome((prev) => (prev.systemTheme === theme ? prev : { ...prev, systemTheme: theme }));
          handlersRef.current.onSystemThemeChange?.(theme);
        },
        onFullscreenChange: (isFullscreen) => {
          setChrome((prev) => {
            const safeInsetLeft =
              prev.isMacos && prev.overlayTitlebar && !isFullscreen
                ? MACOS_TRAFFIC_LIGHT_INSET_LEFT
                : 0;
            const titlebarHeight =
              prev.isMacos && prev.overlayTitlebar && !isFullscreen ? MACOS_TITLEBAR_HEIGHT : 0;
            if (
              prev.isFullscreen === isFullscreen &&
              prev.safeInsetLeft === safeInsetLeft &&
              prev.titlebarHeight === titlebarHeight
            ) {
              return prev;
            }
            return { ...prev, isFullscreen, safeInsetLeft, titlebarHeight };
          });
          handlersRef.current.onFullscreenChange?.(isFullscreen);
        },
      },
      {
        enableKeyboardFallback: options.enableKeyboardFallback,
        themeMode: options.themeMode,
        dedupWindowMs: options.dedupWindowMs,
      }
    );

    return detach;
  }, [options.enableKeyboardFallback, options.themeMode, options.dedupWindowMs]);

  return chrome;
}
