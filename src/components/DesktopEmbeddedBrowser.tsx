import React, { useEffect, useState } from 'react';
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
} from 'lucide-react';
import { Button, IconButton } from '@imperal/ui-kit/controls';
import { openExternalUrl } from '../lib/bridge';
import {
  DEFAULT_BROWSER_BOOKMARKS,
  ensureDesktopBrowserEventBridge,
  formatBrowserHost,
  getDesktopBrowserState,
  goBackDesktopBrowser,
  goForwardDesktopBrowser,
  navigateDesktopBrowser,
  normalizeBrowserUrl,
  reloadDesktopBrowser,
  resolveBrowserViewportWidth,
  setDesktopBrowserViewport,
  subscribeDesktopBrowser,
  takeOverDesktopBrowserControl,
  type DesktopBrowserState,
  type DesktopBrowserViewport,
} from '../lib/desktopBrowser';
import { tx } from '../lib/i18n';

export interface DesktopEmbeddedBrowserProps {
  /** Optional quick callback to ask Webbee about the currently opened URL. */
  onAskWebbeeAboutPage?: (url: string) => void;
}

/**
 * Lightweight embedded browser inside Desktop's Right Panel (#102).
 * Features:
 * - Clean address bar, history navigation (back/forward/reload), and responsive viewport switcher.
 * - Live Agent Control indicator when Webbee is actively browsing/inspecting a page, with one-click Take Control.
 * - Safe sandboxed iframe + graceful one-click external open fallback for X-Frame-Options protected sites.
 */
export const DesktopEmbeddedBrowser: React.FC<DesktopEmbeddedBrowserProps> = ({
  onAskWebbeeAboutPage,
}) => {
  const [browserState, setBrowserState] = useState<DesktopBrowserState>(() =>
    getDesktopBrowserState()
  );
  const [addressDraft, setAddressDraft] = useState<string>(() => browserState.url);
  const [urlError, setUrlError] = useState<string | null>(null);
  const [frameLoading, setFrameLoading] = useState<boolean>(false);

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
    if (browserState.url) {
      setFrameLoading(true);
    } else {
      setFrameLoading(false);
    }
  }, [browserState.url, browserState.reloadNonce]);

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
    icon: React.ReactNode;
  }> = [
    { id: 'fit', label: tx('desktopBrowser.viewport_fit'), icon: <Monitor className="h-3 w-3" /> },
    { id: 'mobile', label: '375px', icon: <Smartphone className="h-3 w-3" /> },
    { id: 'tablet', label: '768px', icon: <Tablet className="h-3 w-3" /> },
    { id: 'desktop', label: '1280px', icon: <Laptop className="h-3 w-3" /> },
  ];

  return (
    <div
      className={`ws-4173-browser-shell${agentActive ? ' is-agent-active' : ''}`}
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
          <div className="ws-4173-browser-agent-banner-main">
            <span className="ws-4173-browser-agent-pulse" aria-hidden="true" />
            <div className="ws-4173-browser-agent-copy">
              <span className="ws-4173-browser-agent-title">
                {tx('desktopBrowser.agent_active_banner', {
                  agent: browserState.agentControl.agentName || 'Webbee',
                })}
              </span>
              <span className="ws-4173-browser-agent-sub">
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

      {/* Compact Address Bar + Navigation Controls */}
      <div className="ws-4173-browser-toolbar">
        <div className="ws-4173-browser-nav-btns">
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

        <form className="ws-4173-browser-url-form" onSubmit={handleSubmit}>
          <Globe className="h-3.5 w-3.5 shrink-0 text-subtle" aria-hidden="true" />
          <input
            type="text"
            value={addressDraft}
            onChange={(e) => {
              setAddressDraft(e.target.value);
              if (urlError) setUrlError(null);
            }}
            placeholder={tx('desktopBrowser.address_placeholder')}
            aria-label={tx('desktopBrowser.address_placeholder')}
            className="ws-4173-browser-url-input"
            data-testid="desktop-browser-url-input"
            spellCheck={false}
          />
        </form>

        <IconButton
          size="xs"
          label={tx('desktopBrowser.open_external')}
          icon={<ExternalLink className="h-3.5 w-3.5" />}
          disabled={!browserState.url}
          onClick={handleOpenExternal}
          data-testid="desktop-browser-open-external"
        />
      </div>

      {/* Viewport mode bar + Quick Ask Webbee action */}
      <div className="ws-4173-browser-subbar">
        <div className="ws-4173-browser-viewports" role="group" aria-label={tx('desktopBrowser.viewport_label')}>
          {viewportOptions.map((opt) => (
            <button
              key={opt.id}
              type="button"
              data-testid={`desktop-browser-vp-${opt.id}`}
              className={`ws-4173-browser-vp-btn${browserState.viewport === opt.id ? ' is-active' : ''}`}
              onClick={() => setDesktopBrowserViewport(opt.id)}
              title={opt.label}
            >
              {opt.icon}
              <span>{opt.label}</span>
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
              <Globe className="h-5 w-5" />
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
