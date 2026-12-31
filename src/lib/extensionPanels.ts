import type { ExtensionApp, ExtensionPanelSlotConfig, ExtensionUiManifest, MarketplaceToolInfo } from '@imperal/ui-kit/work';
import { extractDeclarativeUiNode } from '@imperal/ui-kit/shell';
import { api } from './api';
import { buildBillingDashboardParams } from './billingPayments';
import { invokeCommand, isTauriRuntime } from './bridge';
import {
  extractBatchCallResponses,
  getCachedExtPanel,
  runDeduplicatedExtPrefetch,
  setCachedExtPanel,
} from './extPanelCache';

export type ExtensionUiManifestWithViews = ExtensionUiManifest & {
  views?: Record<string, unknown>;
  view_specs?: Record<string, unknown>;
  view?: unknown;
  view_spec?: unknown;
};

export interface ExtensionRuntimeMeta {
  app_id: string;
  name: string;
  description: string;
  category?: string;
  version?: string;
  enabled: boolean;
  ui?: ExtensionUiManifestWithViews;
  tools: MarketplaceToolInfo[];
}

export interface ResolvedExtensionPanels {
  left?: ExtensionPanelSlotConfig & { fnName: string };
  center?: ExtensionPanelSlotConfig & { fnName: string };
  right?: ExtensionPanelSlotConfig & { fnName: string };
  overlay?: ExtensionPanelSlotConfig & { fnName: string };
}

let cachedMetaMap: Map<string, ExtensionRuntimeMeta> | null = null;
let cachedAt = 0;
const CACHE_TTL_MS = 60_000;

function normalizePanelSlot(raw: unknown): ExtensionPanelSlotConfig | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  const panelId = typeof obj.panel_id === 'string' ? obj.panel_id.trim() : '';
  if (!panelId) return undefined;
  return {
    panel_id: panelId,
    title: typeof obj.title === 'string' ? obj.title : undefined,
    icon: typeof obj.icon === 'string' ? obj.icon : undefined,
    default_width: typeof obj.default_width === 'number' ? obj.default_width : undefined,
    min_width: typeof obj.min_width === 'number' ? obj.min_width : undefined,
    max_width: typeof obj.max_width === 'number' ? obj.max_width : undefined,
    center_overlay: typeof obj.center_overlay === 'boolean' ? obj.center_overlay : undefined,
  };
}

export function normalizeExtensionUiManifest(raw: unknown): ExtensionUiManifestWithViews | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  const rawPanels = obj.panels;
  const panels: NonNullable<ExtensionUiManifest['panels']> = {};
  let hasPanels = false;
  if (rawPanels && typeof rawPanels === 'object' && !Array.isArray(rawPanels)) {
    const panelsObj = rawPanels as Record<string, unknown>;
    for (const [slot, cfg] of Object.entries(panelsObj)) {
      const parsed = normalizePanelSlot(cfg);
      if (parsed) {
        panels[slot] = parsed;
        hasPanels = true;
      }
    }
  }
  const views =
    obj.views && typeof obj.views === 'object' && !Array.isArray(obj.views)
      ? (obj.views as Record<string, unknown>)
      : undefined;
  const viewSpecs =
    obj.view_specs && typeof obj.view_specs === 'object' && !Array.isArray(obj.view_specs)
      ? (obj.view_specs as Record<string, unknown>)
      : undefined;
  const view =
    obj.view && typeof obj.view === 'object' && !Array.isArray(obj.view) ? obj.view : undefined;
  const viewSpec =
    obj.view_spec && typeof obj.view_spec === 'object' && !Array.isArray(obj.view_spec)
      ? obj.view_spec
      : undefined;
  const hasViews = Boolean(views || viewSpecs || view || viewSpec);
  if (!hasPanels && !hasViews) return undefined;
  return {
    ...(hasPanels ? { panels } : {}),
    ...(views ? { views } : {}),
    ...(viewSpecs ? { view_specs: viewSpecs } : {}),
    ...(view ? { view } : {}),
    ...(viewSpec ? { view_spec: viewSpec } : {}),
    refresh: typeof obj.refresh === 'string' ? obj.refresh : undefined,
  };
}

function normalizeTools(raw: unknown): MarketplaceToolInfo[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((t): t is Record<string, unknown> => Boolean(t && typeof t === 'object'))
    .map((t) => ({
      name: String(t.name || '').trim(),
      description: typeof t.description === 'string' ? t.description : undefined,
      price: typeof t.price === 'number' && Number.isFinite(t.price) ? t.price : undefined,
    }))
    .filter((t) => t.name.length > 0 && !t.name.startsWith('__'));
}

export function panelFnName(panelId: string): string {
  const trimmed = panelId.trim();
  return trimmed.startsWith('__panel__') ? trimmed : `__panel__${trimmed}`;
}

export function resolveExtensionPanels(
  appId: string,
  ui?: ExtensionUiManifest | null
): ResolvedExtensionPanels {
  const panels = ui?.panels;
  const out: ResolvedExtensionPanels = {};
  if (panels?.left?.panel_id) {
    out.left = { ...panels.left, fnName: panelFnName(panels.left.panel_id) };
  }
  if (panels?.center?.panel_id) {
    out.center = { ...panels.center, fnName: panelFnName(panels.center.panel_id) };
  }
  if (panels?.right?.panel_id) {
    out.right = { ...panels.right, fnName: panelFnName(panels.right.panel_id) };
  }
  if (panels?.overlay?.panel_id) {
    out.overlay = { ...panels.overlay, fnName: panelFnName(panels.overlay.panel_id) };
  }

  // Canonical fallback for billing when manifest is not loaded yet
  if (appId === 'billing' && !out.left && !out.center) {
    out.left = { panel_id: 'sidebar', title: 'Billing', fnName: '__panel__sidebar' };
    out.center = { panel_id: 'dashboard', title: 'Billing', fnName: '__panel__dashboard' };
  }

  return out;
}

export function invalidateExtensionMetaCache(): void {
  cachedMetaMap = null;
  cachedAt = 0;
}

export async function fetchInstalledExtensionMetaMap(
  force = false
): Promise<Map<string, ExtensionRuntimeMeta>> {
  if (!force && cachedMetaMap && Date.now() - cachedAt < CACHE_TTL_MS) {
    return cachedMetaMap;
  }

  const raw = isTauriRuntime()
    ? await invokeCommand<unknown>('list_installed_extensions')
    : await api.getInstalledExtensions();

  const arr: Array<Record<string, unknown>> = Array.isArray(raw)
    ? (raw as Array<Record<string, unknown>>)
    : raw && typeof raw === 'object'
      ? ((((raw as Record<string, unknown>).extensions as Array<Record<string, unknown>>) ||
          ((raw as Record<string, unknown>).apps as Array<Record<string, unknown>>) ||
          ((raw as Record<string, unknown>).items as Array<Record<string, unknown>>) ||
          []) as Array<Record<string, unknown>>)
      : [];

  const next = new Map<string, ExtensionRuntimeMeta>();
  for (const item of arr) {
    if (!item || typeof item !== 'object') continue;
    const appId = String(item.app_id || item.id || '').trim();
    if (!appId) continue;
    next.set(appId.toLowerCase(), {
      app_id: appId,
      name: String(item.display_name || item.title || item.name || appId),
      description: String(item.description || item.short_description || ''),
      category: typeof item.category === 'string' ? item.category : undefined,
      version: typeof item.version === 'string' ? item.version : undefined,
      enabled: item.enabled !== false && item.disabled !== true,
      ui: normalizeExtensionUiManifest(item.ui),
      tools: normalizeTools(item.tools),
    });
  }

  cachedMetaMap = next;
  cachedAt = Date.now();
  return next;
}

export async function resolveExtensionRuntimeMeta(
  appId: string,
  apps: ExtensionApp[] = [],
  force = false
): Promise<ExtensionRuntimeMeta | null> {
  const key = appId.trim().toLowerCase();
  if (!key) return null;

  const fromProp = apps.find((a) => a.app_id.trim().toLowerCase() === key);
  const propUi = normalizeExtensionUiManifest(fromProp?.ui);
  if (!force && fromProp && propUi) {
    return {
      app_id: fromProp.app_id,
      name: fromProp.display_name || fromProp.title || fromProp.name || fromProp.app_id,
      description: fromProp.short_description || fromProp.description || '',
      category: fromProp.category_name || fromProp.category,
      version: fromProp.version,
      enabled: fromProp.enabled !== false,
      ui: propUi,
      tools: fromProp.tools || [],
    };
  }

  try {
    const map = await fetchInstalledExtensionMetaMap(force);
    const hit = map.get(key);
    if (hit) {
      return {
        ...hit,
        name:
          (hit.name && hit.name !== hit.app_id ? hit.name : '') ||
          fromProp?.display_name ||
          fromProp?.title ||
          fromProp?.name ||
          hit.app_id,
        description: hit.description || fromProp?.short_description || fromProp?.description || '',
        tools: hit.tools.length > 0 ? hit.tools : fromProp?.tools || [],
      };
    }
  } catch {
    // fall back to prop metadata
  }

  if (fromProp) {
    return {
      app_id: fromProp.app_id,
      name: fromProp.display_name || fromProp.title || fromProp.name || fromProp.app_id,
      description: fromProp.short_description || fromProp.description || '',
      category: fromProp.category_name || fromProp.category,
      version: fromProp.version,
      enabled: fromProp.enabled !== false,
      ui: propUi,
      tools: fromProp.tools || [],
    };
  }

  return null;
}

/**
 * Extracts a redirect/checkout/portal URL from an extension tool response if present.
 */
export function extractActionRedirectUrl(res: Record<string, unknown> | null | undefined): string | null {
  if (!res || typeof res !== 'object') return null;
  const containers: Array<Record<string, unknown>> = [res];
  if (res.data && typeof res.data === 'object') {
    containers.push(res.data as Record<string, unknown>);
  }
  if (res.result && typeof res.result === 'object') {
    containers.push(res.result as Record<string, unknown>);
  }
  const keys = ['checkout_url', 'portal_url', 'redirect_url', 'auth_url', 'oauth_url', 'url'];
  for (const obj of containers) {
    for (const k of keys) {
      const val = obj[k];
      if (typeof val === 'string' && /^https?:\/\//i.test(val.trim())) {
        return val.trim();
      }
    }
  }
  return null;
}

/**
 * Warms the SWR extension panel cache in the background (e.g. on rail icon hover/focus)
 * using a single batched Gateway call so clicking the extension renders in 0 ms.
 */
export function prefetchExtensionApp(
  appId: string,
  apps: ExtensionApp[] = [],
  opts?: { userId?: string | null; ownerId?: string | null }
): Promise<void> {
  const cleanId = appId.trim();
  if (!cleanId) return Promise.resolve();
  const ownerId = opts?.ownerId ?? opts?.userId ?? null;
  const dedupKey = `${ownerId || 'anon'}::${cleanId.toLowerCase()}`;
  return runDeduplicatedExtPrefetch(dedupKey, async () => {
    const meta = await resolveExtensionRuntimeMeta(cleanId, apps);
    const resolved = resolveExtensionPanels(cleanId, meta?.ui);
    const calls: Array<{ function: string; params: Record<string, unknown> }> = [];
    if (resolved.left) {
      const hit = getCachedExtPanel(cleanId, resolved.left.fnName, {}, { ownerId });
      if (!hit?.fresh) {
        calls.push({ function: resolved.left.fnName, params: {} });
      }
    }
    const primary =
      resolved.center || resolved.overlay || (!resolved.left && resolved.right ? resolved.right : undefined);
    if (primary) {
      const primaryParams =
        cleanId.toLowerCase() === 'billing' && primary.fnName === '__panel__dashboard'
          ? buildBillingDashboardParams()
          : {};
      const hit = getCachedExtPanel(cleanId, primary.fnName, primaryParams, { ownerId });
      if (!hit?.fresh) {
        calls.push({ function: primary.fnName, params: primaryParams });
      }
    }
    if (calls.length === 0) return;

    if (calls.length > 1) {
      const raw = isTauriRuntime()
        ? await invokeCommand<unknown>('call_extension_batch', {
            app_id: cleanId,
            calls,
          })
        : await api.callExtensionBatch(cleanId, calls, opts?.userId || undefined, { silent: true });
      const responses = extractBatchCallResponses(raw, calls.length);
      if (responses) {
        for (let i = 0; i < calls.length; i += 1) {
          const ui = extractDeclarativeUiNode(responses[i]);
          if (ui) {
            setCachedExtPanel(cleanId, calls[i].function, calls[i].params, ui, { ownerId });
          }
        }
        return;
      }
    }

    await Promise.all(
      calls.map(async (c) => {
        const res = (isTauriRuntime()
          ? await invokeCommand<Record<string, unknown>>('call_extension_action', {
              app_id: cleanId,
              function: c.function,
              params: c.params,
            })
          : await api.callExtension(cleanId, c.function, c.params, opts?.userId || undefined, {
              silent: true,
            })) as Record<string, unknown>;
        const ui = extractDeclarativeUiNode(res);
        if (ui) {
          setCachedExtPanel(cleanId, c.function, c.params, ui, { ownerId });
        }
      })
    );
  });
}
