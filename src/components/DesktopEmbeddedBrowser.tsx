import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  ExternalLink,
  Globe,
  Hand,
  Laptop,
  Monitor,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Tablet,
  X,
} from 'lucide-react';
import { Button, IconButton } from '@imperal/ui-kit/controls';
import { invokeCommand, isTauriEnvironment, openExternalUrl } from '../lib/bridge';
import {
  clampBrowserSidebarWidth,
  closeDesktopBrowser,
  DEFAULT_BROWSER_BOOKMARKS,
  ensureDesktopBrowserEventBridge,
  formatBrowserHost,
  getDesktopBrowserState,
  goBackDesktopBrowser,
  goForwardDesktopBrowser,
  MAX_BROWSER_SIDEBAR_WIDTH,
  MIN_BROWSER_SIDEBAR_WIDTH,
  navigateDesktopBrowser,
  normalizeBrowserUrl,
  reloadDesktopBrowser,
  resolveBrowserViewportWidth,
  setDesktopBrowserViewport,
  setDesktopBrowserWidth,
  subscribeDesktopBrowser,
  takeOverDesktopBrowserControl,
  toggleDesktopBrowser,
  type DesktopBrowserState,
  type DesktopBrowserViewport,
} from '../lib/desktopBrowser';
import { tx } from '../lib/i18n';

export interface DesktopEmbeddedBrowserProps {
  /** Optional quick callback to ask Webbee about the currently opened URL. */
  onAskWebbeeAboutPage?: (url: string) => void;
  /** Optional close handler rendered in the browser top bar when hosted as a standalone sidebar. */
  onClose?: () => void;
  /** True while the user is dragging the sidebar resize handle (prevents iframe from eating mouse events). */
  resizing?: boolean;
}

/**
 * Lightweight standalone Embedded Browser surface (#102).
 * Features:
 * - Strictly lazy: only mounts when explicitly opened by user or agent, and fully unmounts on close.
 * - Clean full-height address bar, history navigation (back/forward/reload), viewport switcher, and close control.
 * - Live Agent Control indicator when Webbee is actively browsing/inspecting a page, with one-click Take Control.
 * - Safe sandboxed iframe + graceful one-click external open fallback for X-Frame-Options protected sites.
 */
export const DesktopEmbeddedBrowser: React.FC<DesktopEmbeddedBrowserProps> = ({
  onAskWebbeeAboutPage,
  onClose,
  resizing = false,
}) => {
  const [browserState, setBrowserState] = useState<DesktopBrowserState>(() =>
    getDesktopBrowserState()
  );
  const [addressDraft, setAddressDraft] = useState<string>(() => browserState.url);
  const [urlError, setUrlError] = useState<string | null>(null);
  const [frameLoading, setFrameLoading] = useState<boolean>(false);
  const [nativeError, setNativeError] = useState<string | null>(null);
  const nativeStageRef = useRef<HTMLDivElement | null>(null);
  const useNativeWebview = isTauriEnvironment();

  useEffect(() => {
    ensureDesktopBrowserEventBridge();
    return subscribeDesktopBrowser(() => {
      const next = getDesktopBrowserState();
      setBrowserState(next);
      setAddressDraft(next.url);
      setUrlError(null);
    });
  }, []);

  useEffect(() => {
    if (useNativeWebview) {
      setFrameLoading(Boolean(browserState.url && browserState.nativeLoading));
      return;
    }
    if (browserState.url) {
      setFrameLoading(true);
    } else {
      setFrameLoading(false);
    }
  }, [useNativeWebview, browserState.url, browserState.reloadNonce, browserState.nativeLoading]);

  const computeStageBounds = useCallback(() => {
    const el = nativeStageRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    if (rect.width < 10 || rect.height < 10) return null;
    return {
      x: Math.round(rect.left),
      y: Math.round(rect.top),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
    };
  }, []);

  const hasBlockingOverlay = useCallback(() => {
    if (typeof document === 'undefined') return false;
    return Boolean(
      document.querySelector('[role="dialog"][aria-modal="true"], .imp-modal-layer, .imp-portal-popover')
    );
  }, []);

  // Mount & navigate the real native child WebView in Tauri Desktop (bypasses X-Frame-Options/CSP and keeps target=_blank inside).
  useEffect(() => {
    if (!useNativeWebview) return;
    if (!browserState.open || !browserState.url) {
      void invokeCommand('desktop_browser_hide').catch(() => {});
      return;
    }
    const bounds = computeStageBounds();
    if (!bounds) return;
    let cancelled = false;
    setNativeError(null);
    void invokeCommand<{ ok?: boolean; error?: string }>('desktop_browser_open', {
      url: browserState.url,
      bounds,
    })
      .then(() => {
        if (!cancelled && (resizing || hasBlockingOverlay())) {
          void invokeCommand('desktop_browser_hide').catch(() => {});
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setNativeError(err instanceof Error ? err.message : String(err));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [useNativeWebview, browserState.open, browserState.url, computeStageBounds, hasBlockingOverlay, resizing]);

  // Keep native child WebView bounds aligned with the right browser stage and auto-hide whenever a modal/popover opens above it.
  useEffect(() => {
    if (!useNativeWebview || !browserState.open || !browserState.url) return;
    const syncBounds = () => {
      const overlayOpen = resizing || hasBlockingOverlay();
      const bounds = computeStageBounds();
      if (!bounds) {
        void invokeCommand('desktop_browser_hide').catch(() => {});
        return;
      }
      void invokeCommand('desktop_browser_set_bounds', {
        bounds,
        visible: !overlayOpen,
      }).catch(() => {});
    };

    const raf = window.requestAnimationFrame(syncBounds);
    const el = nativeStageRef.current;
    const ro = typeof ResizeObserver !== 'undefined' && el ? new ResizeObserver(syncBounds) : null;
    if (ro && el) ro.observe(el);

    const mo =
      typeof MutationObserver !== 'undefined' && document.body
        ? new MutationObserver(syncBounds)
        : null;
    if (mo && document.body) {
      mo.observe(document.body, { childList: true, subtree: false });
    }
    window.addEventListener('resize', syncBounds);
    return () => {
      window.cancelAnimationFrame(raf);
      ro?.disconnect();
      mo?.disconnect();
      window.removeEventListener('resize', syncBounds);
    };
  }, [
    useNativeWebview,
    browserState.open,
    browserState.url,
    browserState.viewport,
    browserState.width,
    resizing,
    computeStageBounds,
    hasBlockingOverlay,
  ]);

  // Strictly lazy teardown: closing or unmounting destroys the native child WebView immediately.
  useEffect(() => {
    if (!useNativeWebview) return;
    return () => {
      void invokeCommand('desktop_browser_close').catch(() => {});
    };
  }, [useNativeWebview]);

  const canGoBack = browserState.historyIndex > 0;
  const canGoForward =
    browserState.historyIndex >= 0 &&
    browserState.historyIndex < browserState.history.length - 1;
  const agentActive = browserState.agentControl.active;
  const activeHost = formatBrowserHost(browserState.url);
  const viewportWidth = resolveBrowserViewportWidth(browserState.viewport);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const normalized = normalizeBrowserUrl(addressDraft);
    if (!normalized) {
      setUrlError(tx('desktopBrowser.invalid_url'));
      return;
    }
    setUrlError(null);
    navigateDesktopBrowser(normalized);
  };

  const handleOpenExternal = () => {
    if (!browserState.url) return;
    void openExternalUrl(browserState.url);
  };

  const viewportOptions: Array<{
    id: DesktopBrowserViewport;
    label: string;
    shortLabel: string;
    icon: React.ReactNode;
  }> = [
    { id: 'fit', label: tx('desktopBrowser.viewport_fit'), shortLabel: tx('desktopBrowser.viewport_fit'), icon: <Monitor className="h-3.5 w-3.5" /> },
    { id: 'mobile', label: tx('desktopBrowser.viewport_mobile'), shortLabel: '375', icon: <Smartphone className="h-3.5 w-3.5" /> },
    { id: 'tablet', label: tx('desktopBrowser.viewport_tablet'), shortLabel: '768', icon: <Tablet className="h-3.5 w-3.5" /> },
    { id: 'desktop', label: tx('desktopBrowser.viewport_desktop'), shortLabel: '1440', icon: <Laptop className="h-3.5 w-3.5" /> },
  ];

  return (
    <div
      className={`ws-4173-browser${agentActive ? ' is-agent-active' : ''}${resizing ? ' is-resizing' : ''}`}
      data-testid="desktop-embedded-browser"
      data-agent-active={agentActive ? 'true' : 'false'}
    >
      {/* Live Visual Banner whenever Webbee is actively driving or inspecting the browser */}
      {agentActive && (
        <div
          className="ws-4173-browser-agent-banner"
          role="status"
          aria-live="polite"
          data-testid="desktop-browser-agent-banner"
        >
          <div className="ws-4173-browser-agent-banner-left">
            <span className="ws-4173-browser-agent-pulse" aria-hidden="true" />
            <div className="ws-4173-browser-agent-copy">
              <span className="ws-4173-browser-agent-title">
                {tx('desktopBrowser.agent_active_banner', {
                  agent: browserState.agentControl.agentName || 'Webbee',
                })}
              </span>
              <span className="ws-4173-browser-agent-action">
                {browserState.agentControl.actionLabel}
                {activeHost ? ` · ${activeHost}` : ''}
              </span>
            </div>
          </div>
          <Button
            size="xs"
            variant="secondary"
            data-testid="desktop-browser-take-control"
            onClick={() => takeOverDesktopBrowserControl()}
          >
            <Hand className="h-3 w-3" />
            <span>{tx('desktopBrowser.take_control')}</span>
          </Button>
        </div>
      )}

      {/* Primary Browser Header / Address Bar */}
      <div className="ws-4173-browser-toolbar">
        <div className="ws-4173-browser-nav-group">
          <IconButton
            size="xs"
            label={tx('desktopBrowser.back')}
            icon={<ArrowLeft className="h-3.5 w-3.5" />}
            disabled={!canGoBack}
            onClick={() => goBackDesktopBrowser()}
            data-testid="desktop-browser-back"
          />
          <IconButton
            size="xs"
            label={tx('desktopBrowser.forward')}
            icon={<ArrowRight className="h-3.5 w-3.5" />}
            disabled={!canGoForward}
            onClick={() => goForwardDesktopBrowser()}
            data-testid="desktop-browser-forward"
          />
          <IconButton
            size="xs"
            label={tx('desktopBrowser.reload')}
            icon={<RefreshCw className={`h-3.5 w-3.5${frameLoading ? ' animate-spin' : ''}`} />}
            disabled={!browserState.url}
            onClick={() => reloadDesktopBrowser()}
            data-testid="desktop-browser-reload"
          />
        </div>

        <form className="ws-4173-browser-address-form" onSubmit={handleSubmit}>
          <Globe className="ws-4173-browser-address-icon" aria-hidden="true" />
          <input
            type="text"
            value={addressDraft}
            onChange={(e) => {
              setAddressDraft(e.target.value);
              if (urlError) setUrlError(null);
            }}
            placeholder={tx('desktopBrowser.address_placeholder')}
            aria-label={tx('desktopBrowser.address_placeholder')}
            className="ws-4173-browser-address-input"
            data-testid="desktop-browser-url-input"
            spellCheck={false}
          />
        </form>

        <div className="ws-4173-browser-toolbar-actions">
          <IconButton
            size="xs"
            label={tx('desktopBrowser.open_external')}
            icon={<ExternalLink className="h-3.5 w-3.5" />}
            disabled={!browserState.url}
            onClick={handleOpenExternal}
            data-testid="desktop-browser-open-external"
          />
          {onClose && (
            <IconButton
              size="xs"
              label={tx('desktopBrowser.close')}
              icon={<X className="h-3.5 w-3.5" />}
              onClick={onClose}
              data-testid="desktop-browser-close"
            />
          )}
        </div>
      </div>

      {/* Viewport mode bar + Quick Ask Webbee action */}
      <div className="ws-4173-browser-subbar">
        <div
          className="ws-4173-browser-viewports"
          role="group"
          aria-label={tx('desktopBrowser.viewport_label')}
        >
          {viewportOptions.map((opt) => (
            <button
              key={opt.id}
              type="button"
              data-testid={`desktop-browser-vp-${opt.id}`}
              className={`ws-4173-browser-vp-btn${browserState.viewport === opt.id ? ' is-active' : ''}`}
              onClick={() => setDesktopBrowserViewport(opt.id)}
              title={opt.label}
              aria-label={opt.label}
              aria-pressed={browserState.viewport === opt.id}
            >
              {opt.icon}
              <span>{opt.shortLabel}</span>
            </button>
          ))}
        </div>

        {browserState.url && onAskWebbeeAboutPage && (
          <button
            type="button"
            className="ws-4173-browser-ask-btn"
            data-testid="desktop-browser-ask-webbee"
            onClick={() => onAskWebbeeAboutPage(browserState.url)}
          >
            <Sparkles className="h-3 w-3 shrink-0" />
            <span>{tx('desktopBrowser.ask_webbee')}</span>
          </button>
        )}
      </div>

      {urlError && (
        <div className="ws-4173-browser-error" role="alert" data-testid="desktop-browser-error">
          {urlError}
        </div>
      )}

      {/* Main Viewport Stage */}
      <div className="ws-4173-browser-stage">
        {frameLoading && (
          <div className="ws-4173-browser-progress" aria-hidden="true" />
        )}

        {!browserState.url ? (
          <div className="ws-4173-browser-empty" data-testid="desktop-browser-empty">
            <div className="ws-4173-browser-empty-icon">
              <Globe className="h-6 w-6" />
            </div>
            <div className="ws-4173-browser-empty-title">
              {tx('desktopBrowser.empty_title')}
            </div>
            <p className="ws-4173-browser-empty-desc">
              {tx('desktopBrowser.empty_desc')}
            </p>
            <div className="ws-4173-browser-bookmarks">
              {DEFAULT_BROWSER_BOOKMARKS.map((bm) => (
                <button
                  key={bm.url}
                  type="button"
                  className="ws-4173-browser-bookmark-chip"
                  data-testid={`desktop-browser-bookmark-${bm.label.toLowerCase().replace(/\s+/g, '-')}`}
                  onClick={() => navigateDesktopBrowser(bm.url)}
                >
                  <Globe className="h-3 w-3 shrink-0" />
                  <span className="truncate">{bm.label}</span>
                </button>
              ))}
            </div>
          </div>
        ) : useNativeWebview ? (
          <div
            ref={nativeStageRef}
            className="ws-4173-browser-frame-wrap"
            data-testid="desktop-browser-native-stage"
            style={viewportWidth ? { width: `${viewportWidth}px` } : undefined}
          >
            {nativeError && (
              <div className="ws-4173-browser-error" role="alert" data-testid="desktop-browser-native-error">
                {nativeError}
              </div>
            )}
          </div>
        ) : (
          <div
            className="ws-4173-browser-frame-wrap"
            style={viewportWidth ? { width: `${viewportWidth}px` } : undefined}
          >
            <iframe
              key={`${browserState.url}#${browserState.reloadNonce}`}
              src={browserState.url}
              title={activeHost || tx('desktopBrowser.title')}
              className="ws-4173-browser-iframe"
              data-testid="desktop-browser-iframe"
              sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox"
              referrerPolicy="no-referrer"
              onLoad={() => setFrameLoading(false)}
              onError={() => setFrameLoading(false)}
            />
          </div>
        )}
      </div>

      {/* Subtle footer security & X-Frame-Options hint */}
      {browserState.url && (
        <div className="ws-4173-browser-footer">
          <span className="ws-4173-browser-footer-hint">
            <ShieldCheck className="h-3 w-3 shrink-0" />
            <span className="truncate">{tx('desktopBrowser.embed_hint')}</span>
          </span>
          <button
            type="button"
            className="ws-4173-browser-footer-link"
            onClick={handleOpenExternal}
          >
            {tx('desktopBrowser.open_external')}
          </button>
        </div>
      )}
    </div>
  );
};

export interface DesktopBrowserSidebarProps {
  onAskWebbeeAboutPage?: (url: string) => void;
}

/**
 * Full-height, resizable standalone Right Browser Sidebar (#102).
 * Completely unmounted (returns null) when closed so zero iframe, DOM, or GPU resources are held.
 */
export const DesktopBrowserSidebar: React.FC<DesktopBrowserSidebarProps> = ({
  onAskWebbeeAboutPage,
}) => {
  const [browserState, setBrowserState] = useState<DesktopBrowserState>(() =>
    getDesktopBrowserState()
  );
  const [resizing, setResizing] = useState(false);
  const dragStartRef = useRef<{ startX: number; startWidth: number } | null>(null);

  useEffect(() => {
    ensureDesktopBrowserEventBridge();
    return subscribeDesktopBrowser(() => {
      setBrowserState(getDesktopBrowserState());
    });
  }, []);

  const handlePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      e.preventDefault();
      const target = e.currentTarget;
      target.setPointerCapture?.(e.pointerId);
      dragStartRef.current = { startX: e.clientX, startWidth: browserState.width };
      setResizing(true);
    },
    [browserState.width]
  );

  const handlePointerMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragStartRef.current;
    if (!drag) return;
    const delta = drag.startX - e.clientX;
    const maxViewportWidth =
      typeof window !== 'undefined'
        ? Math.max(MIN_BROWSER_SIDEBAR_WIDTH, Math.floor(window.innerWidth * 0.65))
        : MAX_BROWSER_SIDEBAR_WIDTH;
    const nextWidth = Math.min(maxViewportWidth, clampBrowserSidebarWidth(drag.startWidth + delta));
    setDesktopBrowserWidth(nextWidth, { persist: false });
  }, []);

  const handlePointerEnd = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragStartRef.current) return;
    const drag = dragStartRef.current;
    dragStartRef.current = null;
    e.currentTarget.releasePointerCapture?.(e.pointerId);
    const delta = drag.startX - e.clientX;
    const maxViewportWidth =
      typeof window !== 'undefined'
        ? Math.max(MIN_BROWSER_SIDEBAR_WIDTH, Math.floor(window.innerWidth * 0.65))
        : MAX_BROWSER_SIDEBAR_WIDTH;
    const nextWidth = Math.min(maxViewportWidth, clampBrowserSidebarWidth(drag.startWidth + delta));
    setDesktopBrowserWidth(nextWidth, { persist: true });
    setResizing(false);
  }, []);

  const handleResizeKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        setDesktopBrowserWidth(browserState.width + 32, { persist: true });
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        setDesktopBrowserWidth(browserState.width - 32, { persist: true });
      }
    },
    [browserState.width]
  );

  // Strictly lazy: zero DOM / zero iframe when closed.
  if (!browserState.open) return null;

  return (
    <aside
      className={`ws-4173-browser-sidebar${resizing ? ' is-resizing' : ''}`}
      style={{ width: `${browserState.width}px` }}
      aria-label={tx('desktopBrowser.title')}
      data-testid="desktop-browser-sidebar"
    >
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label={tx('desktopBrowser.resize')}
        aria-valuemin={MIN_BROWSER_SIDEBAR_WIDTH}
        aria-valuemax={MAX_BROWSER_SIDEBAR_WIDTH}
        aria-valuenow={browserState.width}
        tabIndex={0}
        className="ws-4173-browser-resizer"
        data-testid="desktop-browser-resizer"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerEnd}
        onPointerCancel={handlePointerEnd}
        onKeyDown={handleResizeKeyDown}
      />
      <DesktopEmbeddedBrowser
        onAskWebbeeAboutPage={onAskWebbeeAboutPage}
        onClose={() => closeDesktopBrowser()}
        resizing={resizing}
      />
    </aside>
  );
};

/**
 * Canonical Chat Window topbar button for toggling the lightweight Embedded Browser sidebar (#17).
 * Shows active state when the browser sidebar is open and a live pulse dot while Webbee drives it.
 */
export const ChatTopbarBrowserButton: React.FC<{ className?: string }> = ({ className = '' }) => {
  const [snap, setSnap] = useState<{ open: boolean; agentActive: boolean }>(() => {
    const s = getDesktopBrowserState();
    return { open: s.open, agentActive: s.agentControl.active };
  });

  useEffect(() => {
    return subscribeDesktopBrowser(() => {
      const s = getDesktopBrowserState();
      setSnap((prev) =>
        prev.open === s.open && prev.agentActive === s.agentControl.active
          ? prev
          : { open: s.open, agentActive: s.agentControl.active }
      );
    });
  }, []);

  return (
    <Button
      size="xs"
      variant="ghost"
      data-testid="chat-topbar-browser-btn"
      aria-pressed={snap.open}
      className={`${snap.open ? 'state-selected' : ''} ${className}`.trim()}
      onClick={() => toggleDesktopBrowser()}
      title={tx('desktopBrowser.title')}
      leading={<Globe className="h-3.5 w-3.5 shrink-0" />}
    >
      <span className="hidden sm:inline">{tx('desktopBrowser.title')}</span>
      {snap.agentActive && <span className="status-dot status-dot-wait shrink-0" aria-hidden="true" />}
    </Button>
  );
};
