/**
 * Modular Extensions, Marketplace & Automations Gateway API module
 * (`/v1/marketplace/*`, `/v1/me/extensions*`, `/v1/extensions/*`, `/v1/automations*`).
 *
 * Extracted from `src/lib/api.ts` for clean domain boundaries while preserving
 * 100% contract compatibility with `ApiClient` and OpenAPI gates.
 */

import type {
  ExtensionApp,
  MarketplaceCategoryCount,
  MarketplaceListResponse,
  MarketplaceReview,
  UserAccount,
} from '@imperal/ui-kit/work';
import { filterMarketplaceCatalogApps, filterMarketplaceCategories } from '@imperal/ui-kit/shell';
import { gatewayFetch } from '../bridge';
import { beginGlobalLoading } from '../globalLoading';
import type { ApiRequester } from './types';

export type GetMeFn = (opts?: { silent?: boolean }) => Promise<UserAccount>;

export interface ExtensionBatchStreamContext {
  baseUrl: string;
  getMe: GetMeFn;
  composeTimeoutSignal: (callerSignal?: AbortSignal | null, timeoutMs?: number) => AbortSignal | undefined;
  createApiError: (status: number, detail: string, path?: string) => Error;
  timeoutMs: number;
}

export function sanitizeHttpUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.href;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

export function normalizeMarketplaceApp(raw: Record<string, unknown>): ExtensionApp {
  const appId = String(raw.app_id || raw.id || '').trim();
  const displayName = String(raw.display_name || raw.title || raw.name || appId);
  const shortDesc = String(raw.short_description || raw.description || '');
  const longDesc = typeof raw.long_description === 'string' ? raw.long_description : undefined;
  const isInstalled =
    typeof raw.is_installed === 'boolean'
      ? raw.is_installed
      : typeof raw.installed === 'boolean'
        ? raw.installed
        : undefined;
  const devName = String(raw.developer_name || raw.developer_nickname || raw.author || '');
  const tools = Array.isArray(raw.tools)
    ? raw.tools
        .filter((t): t is Record<string, unknown> => Boolean(t && typeof t === 'object'))
        .map((t) => ({
          name: String(t.name || '').trim(),
          description: typeof t.description === 'string' ? t.description : undefined,
          price: typeof t.price === 'number' && Number.isFinite(t.price) ? t.price : undefined,
        }))
        .filter((t) => t.name.length > 0)
    : undefined;
  return {
    ...(raw as Partial<ExtensionApp>),
    id: typeof raw.id === 'string' ? raw.id : appId,
    app_id: appId,
    display_name: displayName,
    title: typeof raw.title === 'string' ? raw.title : displayName,
    name: typeof raw.name === 'string' ? raw.name : displayName,
    short_description: shortDesc,
    description: typeof raw.description === 'string' ? raw.description : shortDesc,
    long_description: longDesc,
    category: String(raw.category || ''),
    category_id: typeof raw.category_id === 'string' ? raw.category_id : undefined,
    category_name: typeof raw.category_name === 'string' ? raw.category_name : undefined,
    category_icon: typeof raw.category_icon === 'string' ? raw.category_icon : undefined,
    category_group: typeof raw.category_group === 'string' ? raw.category_group : undefined,
    website_url: sanitizeHttpUrl(raw.website_url),
    support_url: sanitizeHttpUrl(raw.support_url),
    git_url: sanitizeHttpUrl(raw.git_url),
    pricing_model: String(raw.pricing_model || 'free'),
    install_count: Number(raw.install_count ?? 0) || 0,
    total_actions: Number(raw.total_actions ?? 0) || 0,
    avg_rating: Number(raw.avg_rating ?? 0) || 0,
    review_count: Number(raw.review_count ?? 0) || 0,
    featured: Boolean(raw.featured),
    tags: Array.isArray(raw.tags) ? raw.tags.map(String) : [],
    developer_id: String(raw.developer_id || ''),
    developer_name: devName,
    developer_nickname: typeof raw.developer_nickname === 'string' ? raw.developer_nickname : undefined,
    tools,
    tool_count: typeof raw.tool_count === 'number' ? raw.tool_count : tools?.length,
    version: typeof raw.version === 'string' ? raw.version : undefined,
    changelog: typeof raw.changelog === 'string' ? raw.changelog : undefined,
    is_installed: isInstalled,
    installed: isInstalled,
    is_system: typeof raw.is_system === 'boolean' ? raw.is_system : undefined,
    system: typeof raw.system === 'boolean' ? raw.system : undefined,
    hidden: typeof raw.hidden === 'boolean' ? raw.hidden : undefined,
    is_hidden: typeof raw.is_hidden === 'boolean' ? raw.is_hidden : undefined,
    internal: typeof raw.internal === 'boolean' ? raw.internal : undefined,
    is_internal: typeof raw.is_internal === 'boolean' ? raw.is_internal : undefined,
    is_public: typeof raw.is_public === 'boolean' ? raw.is_public : undefined,
    listed: typeof raw.listed === 'boolean' ? raw.listed : undefined,
    published: typeof raw.published === 'boolean' ? raw.published : undefined,
    visibility: typeof raw.visibility === 'string' ? raw.visibility : undefined,
    status: typeof raw.status === 'string' ? raw.status : undefined,
    created_at: String(raw.created_at || ''),
  };
}

export function buildMarketplaceAppIconUrl(baseUrl: string, appId: string): string {
  const cleanId = appId.trim();
  if (!cleanId) return '';
  return `${baseUrl}/v1/marketplace/apps/${encodeURIComponent(cleanId)}/icon`;
}

export async function fetchMarketplaceAppsPage(
  request: ApiRequester,
  params: {
    search?: string;
    category?: string;
    sort?: 'installs' | 'actions' | 'rating' | 'newest' | 'name';
    page?: number;
    per_page?: number;
  } = {}
): Promise<MarketplaceListResponse> {
  const qs = new URLSearchParams();
  qs.set('sort', params.sort || 'installs');
  qs.set('page', String(Math.max(1, params.page ?? 1)));
  qs.set('per_page', String(Math.min(500, Math.max(1, params.per_page ?? 50))));
  if (params.category && params.category !== 'all') {
    qs.set('category', params.category);
  }
  if (params.search && params.search.trim()) {
    qs.set('search', params.search.trim());
  }

  const data = await request<
    | ExtensionApp[]
    | {
        apps?: Array<Record<string, unknown>>;
        extensions?: Array<Record<string, unknown>>;
        total?: number;
        page?: number;
        per_page?: number;
        pages?: number;
      }
  >(`/v1/marketplace/apps?${qs.toString()}`);

  const rawList = Array.isArray(data)
    ? (data as unknown as Array<Record<string, unknown>>)
    : (data.apps ?? data.extensions ?? []);
  const apps = filterMarketplaceCatalogApps(rawList.map((item) => normalizeMarketplaceApp(item)));

  const total = Array.isArray(data) ? apps.length : Number(data.total ?? apps.length) || apps.length;
  const page = Array.isArray(data) ? 1 : Number(data.page ?? (params.page ?? 1)) || 1;
  const perPage = Array.isArray(data) ? apps.length || 50 : Number(data.per_page ?? (params.per_page ?? 50)) || 50;
  const pages = Array.isArray(data) ? 1 : Math.max(1, Number(data.pages ?? 1) || 1);

  return { apps, total, page, per_page: perPage, pages };
}

export async function fetchMarketplaceApps(
  request: ApiRequester,
  options?: {
    sort?: 'installs' | 'actions' | 'rating' | 'newest' | 'name';
    onFirstPage?: (apps: ExtensionApp[], meta: { total: number; pages: number }) => void;
  }
): Promise<ExtensionApp[]> {
  const sort = options?.sort || 'installs';
  const first = await fetchMarketplaceAppsPage(request, { sort, page: 1, per_page: 50 });
  const seen = new Map<string, ExtensionApp>();
  for (const app of first.apps as ExtensionApp[]) {
    seen.set(app.app_id, app);
  }
  const firstMerged = Array.from(seen.values());
  options?.onFirstPage?.(firstMerged, { total: first.total, pages: first.pages });

  const maxPages = Math.min(first.pages, 20);
  for (let page = 2; page <= maxPages; page++) {
    const next = await fetchMarketplaceAppsPage(request, { sort, page, per_page: 50 });
    for (const app of next.apps as ExtensionApp[]) {
      if (!seen.has(app.app_id)) {
        seen.set(app.app_id, app);
      }
    }
    if (next.apps.length === 0) break;
  }

  return Array.from(seen.values());
}

export async function fetchMarketplaceCategories(
  request: ApiRequester,
  lang = 'en',
  includeAll = true
): Promise<MarketplaceCategoryCount[]> {
  const qs = new URLSearchParams();
  if (lang) qs.set('lang', lang);
  if (includeAll) qs.set('all', 'true');
  const data = await request<
    | MarketplaceCategoryCount[]
    | { categories?: MarketplaceCategoryCount[]; all_categories?: MarketplaceCategoryCount[] }
  >(`/v1/marketplace/categories?${qs.toString()}`);
  const list = Array.isArray(data)
    ? data
    : Array.isArray(data.categories)
      ? data.categories
      : Array.isArray(data.all_categories)
        ? data.all_categories
        : [];
  return filterMarketplaceCategories(list);
}

export async function fetchMarketplaceAppDetail(
  request: ApiRequester,
  appId: string
): Promise<ExtensionApp> {
  const data = await request<Record<string, unknown>>(
    `/v1/marketplace/apps/${encodeURIComponent(appId.trim())}`
  );
  return normalizeMarketplaceApp(data);
}

export async function fetchMarketplaceAppReviews(
  request: ApiRequester,
  appId: string,
  limit = 20
): Promise<MarketplaceReview[]> {
  const data = await request<
    MarketplaceReview[] | { reviews?: MarketplaceReview[]; items?: MarketplaceReview[] }
  >(`/v1/marketplace/apps/${encodeURIComponent(appId.trim())}/reviews?limit=${Math.min(50, Math.max(1, limit))}`);
  if (Array.isArray(data)) return data;
  return data.reviews ?? data.items ?? [];
}

export async function postInstallExtension(request: ApiRequester, appId: string): Promise<unknown> {
  return request(`/v1/marketplace/apps/${encodeURIComponent(appId.trim())}/install`, {
    method: 'POST',
  });
}

export async function deleteUninstallExtension(request: ApiRequester, appId: string): Promise<unknown> {
  return request(`/v1/marketplace/apps/${encodeURIComponent(appId.trim())}/install`, {
    method: 'DELETE',
  });
}

export async function fetchInstalledExtensions(request: ApiRequester): Promise<ExtensionApp[]> {
  const data = await request<
    | Array<Record<string, unknown>>
    | { apps?: Array<Record<string, unknown>>; extensions?: Array<Record<string, unknown>> }
  >('/v1/me/extensions');
  const rawList = Array.isArray(data) ? data : (data.extensions ?? data.apps ?? []);
  const hiddenMetaIds = new Set(['marketplace', 'system', 'kernel', 'gateway', 'auth']);
  return rawList
    .map((item) => normalizeMarketplaceApp(item))
    .filter((app) => {
      if (!app.app_id) return false;
      const id = app.app_id.toLowerCase();
      if (hiddenMetaIds.has(id)) return false;
      if (app.hidden === true || app.is_hidden === true) return false;
      const rawRec = app as unknown as Record<string, unknown>;
      const isOwner = rawRec.is_owner === true;
      const isSystem =
        app.is_system === true ||
        app.system === true ||
        (app.category || '').trim().toLowerCase() === 'system';
      if (app.is_installed === false && !isOwner && !isSystem) return false;
      return true;
    });
}

async function resolveExtensionUserId(
  getMe: GetMeFn,
  userId?: string,
  silentMe = false
): Promise<string> {
  const direct = userId?.trim() || '';
  if (direct) return direct;
  try {
    const me = await getMe(silentMe ? { silent: true } : undefined);
    return String(me.user_id || me.imperal_id || me.id || '').trim();
  } catch {
    return '';
  }
}

export async function postCallExtension(
  request: ApiRequester,
  getMe: GetMeFn,
  appId: string,
  fnOrAction: string,
  params: Record<string, unknown> = {},
  userId?: string,
  opts?: { signal?: AbortSignal; silent?: boolean }
): Promise<unknown> {
  const resolvedUserId = await resolveExtensionUserId(getMe, userId, false);
  const payload: Record<string, unknown> = {
    function: fnOrAction,
    params,
  };
  if (resolvedUserId) {
    payload.user_id = resolvedUserId;
  }
  return request(`/v1/extensions/${encodeURIComponent(appId)}/call`, {
    method: 'POST',
    body: JSON.stringify(payload),
    signal: opts?.signal,
    silent: opts?.silent,
  });
}

export async function postCallExtensionBatch(
  request: ApiRequester,
  getMe: GetMeFn,
  appId: string,
  calls: Array<{ function: string; params?: Record<string, unknown> }>,
  userId?: string,
  opts?: { signal?: AbortSignal; silent?: boolean }
): Promise<unknown> {
  const resolvedUserId = await resolveExtensionUserId(getMe, userId, false);
  const payload: Record<string, unknown> = {
    calls: calls.map((c) => ({
      function: c.function,
      params: c.params ?? {},
    })),
  };
  if (resolvedUserId) {
    payload.user_id = resolvedUserId;
  }
  return request(`/v1/extensions/${encodeURIComponent(appId)}/batch`, {
    method: 'POST',
    body: JSON.stringify(payload),
    signal: opts?.signal,
    silent: opts?.silent,
  });
}

/**
 * Streams multi-slot extension panel responses via Gateway `POST /v1/extensions/{app_id}/batch/stream`
 * (application/x-ndjson) and invokes `onFrame` as soon as each slot resolves.
 */
export async function streamCallExtensionBatch(
  ctx: ExtensionBatchStreamContext,
  appId: string,
  calls: Array<{ function: string; params?: Record<string, unknown> }>,
  onFrame: (rawFrame: Record<string, unknown>) => void,
  userId?: string,
  opts?: { signal?: AbortSignal; silent?: boolean }
): Promise<{ frames: number }> {
  const endLoading = opts?.silent ? () => {} : beginGlobalLoading();
  try {
    const resolvedUserId = await resolveExtensionUserId(ctx.getMe, userId, true);
    const payload: Record<string, unknown> = {
      calls: calls.map((c) => ({
        function: c.function,
        params: c.params ?? {},
      })),
    };
    if (resolvedUserId) {
      payload.user_id = resolvedUserId;
    }
    const path = `/v1/extensions/${encodeURIComponent(appId)}/batch/stream`;
    const url = `${ctx.baseUrl}${path}`;
    const response = await gatewayFetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/x-ndjson, application/json',
      },
      body: JSON.stringify(payload),
      signal: ctx.composeTimeoutSignal(opts?.signal, ctx.timeoutMs),
    });

    if (!response.ok) {
      let errDetail = `${response.status} ${response.statusText}`;
      try {
        const errJson = (await response.json()) as { detail?: unknown; message?: string; error?: string };
        const d = errJson.detail ?? errJson.message ?? errJson.error;
        if (typeof d === 'string' && d.trim()) errDetail = d.trim();
      } catch {
        // ignore non-json error body
      }
      throw ctx.createApiError(response.status, errDetail, path);
    }

    let frames = 0;
    const emitLines = (lines: string[]) => {
      for (const rawLine of lines) {
        const trimmed = rawLine.trim();
        if (!trimmed) continue;
        try {
          const parsed = JSON.parse(trimmed) as unknown;
          if (parsed && typeof parsed === 'object') {
            frames += 1;
            onFrame(parsed as Record<string, unknown>);
          }
        } catch {
          // ignore non-JSON keepalive lines
        }
      }
    };

    const reader = response.body?.getReader?.();
    if (reader) {
      const decoder = new TextDecoder();
      let carry = '';
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (opts?.signal?.aborted) {
          void reader.cancel().catch(() => {});
          break;
        }
        carry += decoder.decode(value, { stream: true });
        const parts = carry.split(/\r?\n/);
        carry = parts.pop() ?? '';
        emitLines(parts);
      }
      carry += decoder.decode();
      if (carry.trim()) {
        emitLines([carry]);
      }
      return { frames };
    }

    const text = await response.text();
    if (text.trim()) {
      emitLines(text.split(/\r?\n/));
    }
    return { frames };
  } finally {
    endLoading();
  }
}

export async function setExtensionEnabled(
  request: ApiRequester,
  appId: string,
  enabled: boolean
): Promise<{ ok: boolean }> {
  if (enabled) {
    await request(`/v1/me/extensions/disable/${encodeURIComponent(appId)}`, {
      method: 'DELETE',
    });
  } else {
    await request('/v1/me/extensions/disable', {
      method: 'POST',
      body: JSON.stringify({ app_id: appId }),
    });
  }
  return { ok: true };
}

export async function fetchAutomations(request: ApiRequester): Promise<unknown> {
  return request('/v1/automations');
}

export async function postPauseAutomation(
  request: ApiRequester,
  automationId: string
): Promise<unknown> {
  return request(`/v1/automations/${encodeURIComponent(automationId)}/pause`, {
    method: 'POST',
  });
}

export async function postResumeAutomation(
  request: ApiRequester,
  automationId: string
): Promise<unknown> {
  return request(`/v1/automations/${encodeURIComponent(automationId)}/resume`, {
    method: 'POST',
  });
}

export async function removeAutomation(
  request: ApiRequester,
  automationId: string
): Promise<{ ok: boolean }> {
  await request(`/v1/automations/${encodeURIComponent(automationId)}`, {
    method: 'DELETE',
  });
  return { ok: true };
}
