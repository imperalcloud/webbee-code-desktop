import { useSyncExternalStore } from 'react';
import DOMPurify from 'dompurify';
import { api } from './api';
import { gatewayFetch } from './bridge';

/**
 * An app's icon as the Panel draws it (imperal-panel src/lib/svg-loader.ts + components/AppIcon.tsx, owner 12-16:
 * "light in the dark theme, dark in the light one", "as in the Panel"): the store's SVG
 * (GET /v1/marketplace/apps/{id}/icon) loaded as text, cleaned by DOMPurify with the Panel's own settings, its root
 * given color="currentColor" and drawn inline - so it takes the theme's text colour, which an <img> never can. Icons
 * drawn with their own colours stay as drawn, as in the Panel.
 *
 * Why the cleaning matters here: the icons come from third-party extensions and are put into the page, and the
 * desktop's page can reach this computer (the bridge to local agents, the terminal and files). Nothing unsanitised is
 * ever inlined.
 */

// the Panel's sanitizeSvg settings 1:1
const PURIFY_CONFIG = {
  USE_PROFILES: { svg: true, svgFilters: true },
  FORBID_TAGS: ['script', 'foreignObject', 'style', 'a', 'use', 'image', 'animate', 'set', 'iframe'],
  FORBID_ATTR: ['href', 'xlink:href'],
};

/** the cleaned SVG markup, its root coloured by the text around it; null when nothing usable is left */
export function sanitizeAppIconSvg(text: string): string | null {
  if (typeof window === 'undefined' || !text.includes('<svg')) return null;
  const clean = DOMPurify.sanitize(text, PURIFY_CONFIG) as unknown as string;
  if (!clean || !/<svg[\s>]/i.test(clean)) return null;
  // the Panel's step: a root without its own color= follows the text colour (only the opening <svg tag is touched)
  return /<svg\b[^>]*\scolor=/i.test(clean) ? clean : clean.replace(/<svg\b/i, '<svg color="currentColor"');
}

// one load per app for the whole app (the rail, Start and the kit draw the same icon), the Panel's cache
type IconState = { status: 'loading' } | { status: 'svg'; svg: string } | { status: 'missing' };
const cache = new Map<string, IconState>();
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

function load(appId: string): void {
  if (cache.has(appId)) return;
  cache.set(appId, { status: 'loading' });
  void gatewayFetch(api.getMarketplaceAppIconUrl(appId))
    .then(async (res) => (res.ok ? sanitizeAppIconSvg(await res.text()) : null))
    .catch(() => null)
    .then((svg) => {
      cache.set(appId, svg ? { status: 'svg', svg } : { status: 'missing' });
      emit();
    });
}

/** the app's icon state, loaded once and shared */
export function useAppIconSvg(appId: string): IconState {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => {
      if (!appId) return MISSING;
      load(appId);
      return cache.get(appId) ?? LOADING;
    }
  );
}
const MISSING: IconState = { status: 'missing' };
const LOADING: IconState = { status: 'loading' };
