import { sanitizeAppIconSvg, type AppIconSource, type IconState } from '@imperal/ui-kit/shell';
import { api } from './api';
import { gatewayFetch } from './bridge';

/**
 * The desktop's app-icon store for the kit's AppIcon (AppIconSource: get + subscribe): the store's SVG
 * (GET /v1/marketplace/apps/{id}/icon) loaded once per app through the desktop's gateway bridge. Cleaning and drawing
 * are the kit's (sanitizeAppIconSvg; AppIcon cleans again before inlining) - the desktop only fetches and caches.
 */
const cache = new Map<string, IconState>();
const listeners = new Map<string, Set<() => void>>();
const MISSING: IconState = { status: 'missing' };
const LOADING: IconState = { status: 'loading' };

function load(appId: string): void {
  if (cache.has(appId)) return;
  cache.set(appId, LOADING);
  void gatewayFetch(api.getMarketplaceAppIconUrl(appId))
    .then(async (res) => (res.ok ? sanitizeAppIconSvg(await res.text()) : null))
    .catch(() => null)
    .then((svg) => {
      cache.set(appId, svg ? { status: 'svg', svg } : MISSING);
      listeners.get(appId)?.forEach((l) => l());
    });
}

export const desktopAppIconSource: AppIconSource = {
  get(appId) {
    if (!appId) return MISSING;
    load(appId);
    return cache.get(appId) ?? LOADING;
  },
  subscribe(appId, onChange) {
    let set = listeners.get(appId);
    if (!set) listeners.set(appId, (set = new Set()));
    set.add(onChange);
    return () => set.delete(onChange);
  },
};
