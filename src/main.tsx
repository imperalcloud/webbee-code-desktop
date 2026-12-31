import React from 'react';
import { AppIconSourceContext } from '@imperal/ui-kit/shell';
import { desktopAppIconSource } from './lib/appIconSvg';
import './lib/i18n';
import ReactDOM from 'react-dom/client';
import { registerAllComponents } from '@imperal/ui-kit';
import App from './App';
import './styles/index.css';
import { Button } from '@imperal/ui-kit/controls';
import { initDesktopGpuProfile } from './lib/deviceInfo';
import { initAutoScrollbars } from './lib/autoScrollbars';
import { applyDesktopVisualEffects, readCachedEffectsMode } from './lib/visualEffects';

// Ensure all Imperal UI Kit declarative components are registered
registerAllComponents();

// Synchronize visual effects mode before first paint so weak PCs / effects-off never flash animations
applyDesktopVisualEffects(readCachedEffectsMode(), { persistCache: false });

// Apply native GPU vendor/compositing attributes once on startup (NVIDIA / AMD Radeon / Intel / Apple)
void initDesktopGpuProfile();

// Auto-reveal thin Imperal scrollbars on scroll across all surfaces without altering native scrolling
initAutoScrollbars();

interface RootBoundaryState {
  error: Error | null;
}

class RootErrorBoundary extends React.Component<
  { children: React.ReactNode },
  RootBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error: Error): RootBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error('[Webbee Desktop] Uncaught render error:', error, info.componentStack);
  }

  render() {
    if (this.state.error) {
      return (
        <div className="h-screen w-screen flex flex-col pane-app text-body select-text">
          <div data-macos-titlebar data-tauri-drag-region className="h-11 w-full shrink-0 border-b divide-hairline pane-panel" />
          <div className="flex-1 flex flex-col items-center justify-center p-6 text-center gap-3">
            <div className="text-sm font-semibold text-body">Webbee Desktop encountered a render error</div>
            <pre className="max-w-xl w-full overflow-auto surface border p-3 text-left text-xs font-mono text-muted">
              {this.state.error.message}
            </pre>
            <Button variant="primary"
              onClick={() => window.location.reload()}
              className="border text-sm"
            >
              Reload
            </Button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <RootErrorBoundary>
      {/* the kit's app icons come from the desktop's icon store (gateway icon, cached) */}
      <AppIconSourceContext.Provider value={desktopAppIconSource}>
        <App />
      </AppIconSourceContext.Provider>
    </RootErrorBoundary>
  </React.StrictMode>
);
