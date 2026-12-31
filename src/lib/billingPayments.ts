/**
 * Modular Desktop Billing Payment Coordinator.
 *
 * Keeps Desktop payment handling decoupled from any single payment provider:
 *   - Discovers active providers via Gateway `GET /v1/billing/payment-providers`.
 *   - Resolves provider adapters by id (`stripe`, `paypal`, `cryptomus`, and any
 *     future Gateway-registered redirect/hosted provider without a client release).
 *   - Intercepts declarative Billing UI client actions (`__topup__`, `__checkout__`)
 *     so they go through canonical Gateway `/v1/billing/*` endpoints instead of
 *     being sent to `/v1/extensions/billing/call`.
 *   - Routes redirect/hosted URLs directly to the system browser and embedded
 *     PCI card-element flows (`client_secret` without `checkout_url`) cleanly to
 *     the Imperal web panel's `/ext/billing` route.
 */

import { DEFAULT_PANEL_URL } from './imperalConfig';

export type PaymentCapabilityKey =
  | 'topup'
  | 'subscriptions'
  | 'saved_methods'
  | 'auto_topup'
  | 'off_session'
  | 'portal'
  | 'hosted_checkout'
  | 'crypto_invoice'
  | 'refunds';

export type PaymentFlowKind =
  | 'embedded_elements'
  | 'embedded_intent'
  | 'redirect'
  | 'redirect_url'
  | 'hosted_checkout'
  | 'crypto_address'
  | (string & {});

export type BillingCheckoutMode = 'embedded_intent' | 'redirect_url' | 'crypto_address';

export interface PaymentProviderDescriptor {
  id: string;
  provider_id?: string;
  display_name: string;
  kind: string;
  flow: PaymentFlowKind;
  enabled: boolean;
  configured: boolean;
  capabilities: Partial<Record<PaymentCapabilityKey, boolean>>;
}

export interface PaymentProviderCatalog {
  default_provider: string;
  providers: PaymentProviderDescriptor[];
}

export interface PaymentMethodDescriptor {
  id: string;
  provider: string;
  type: string;
  brand?: string;
  last4?: string;
  exp_month?: number;
  exp_year?: number;
  is_default: boolean;
  status: string;
}

export interface BillingTopUpRequest {
  tokens: number;
  price_cents: number;
  provider?: string;
  save_payment_method?: boolean;
  off_session?: boolean;
  purchase_key?: string;
}

export interface BillingPaymentResponse {
  provider?: string;
  flow?: PaymentFlowKind;
  mode?: BillingCheckoutMode | (string & {});
  succeeded?: boolean;
  checkout_url?: string;
  payment_url?: string;
  url?: string;
  client_secret?: string;
  payment_intent_id?: string;
  session_id?: string;
  crypto_address?: string;
  crypto_network?: string;
  crypto_amount?: string;
  crypto_currency?: string;
  expires_at?: string;
  status?: string;
  message?: string;
  detail?: unknown;
  error?: string;
}

export interface PaymentMethodAdapter {
  id: string;
  displayName?: string;
  kind?: string;
  formatError: (input: unknown) => string;
}

export interface BillingPaymentOutcome {
  kind: 'succeeded' | 'redirected' | 'panel_checkout' | 'crypto_invoice' | 'error';
  provider: string;
  mode?: BillingCheckoutMode;
  url?: string;
  crypto_address?: string;
  crypto_network?: string;
  crypto_amount?: string;
  crypto_currency?: string;
  expires_at?: string;
  message?: string;
  error?: string;
}

export interface DesktopBillingPaymentDeps {
  panelBaseUrl?: string | null;
  getProviders?: () => Promise<PaymentProviderCatalog | null>;
  createTopUp: (req: BillingTopUpRequest) => Promise<BillingPaymentResponse>;
  createCheckout: (
    plan: string,
    period: string,
    opts?: { provider?: string; purchaseKey?: string }
  ) => Promise<BillingPaymentResponse>;
  openExternalUrl: (url: string) => Promise<void>;
  generatePurchaseKey?: () => string;
}

export const DEFAULT_STRIPE_DESCRIPTOR: PaymentProviderDescriptor = {
  id: 'stripe',
  display_name: 'Card (Stripe)',
  kind: 'card',
  flow: 'embedded_elements',
  enabled: true,
  configured: true,
  capabilities: {
    topup: true,
    subscriptions: true,
    saved_methods: true,
    auto_topup: true,
    off_session: true,
    portal: true,
  },
};

export const FALLBACK_PAYMENT_CATALOG: PaymentProviderCatalog = {
  default_provider: 'stripe',
  providers: [DEFAULT_STRIPE_DESCRIPTOR],
};

function normalizeCapabilities(raw: unknown): Partial<Record<PaymentCapabilityKey, boolean>> {
  const out: Partial<Record<PaymentCapabilityKey, boolean>> = {};
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (typeof item !== 'string') continue;
      const key = item.trim().toLowerCase() as PaymentCapabilityKey;
      if (!key) continue;
      out[key] = true;
      // Canonical capability aliases from Gateway modular billing contract
      if (key === 'hosted_checkout' || key === 'crypto_invoice') {
        out.topup = true;
      }
      if (key === 'saved_methods') {
        out.topup = true;
        out.subscriptions = true;
      }
    }
    return out;
  }
  if (raw && typeof raw === 'object') {
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      const key = k.trim().toLowerCase() as PaymentCapabilityKey;
      if (key) out[key] = Boolean(v);
    }
  }
  return out;
}

/**
 * Normalizes any Gateway `GET /v1/billing/payment-providers` payload (both legacy `{ id, capabilities: {} }`
 * and Master Spec v1.1 `{ provider_id, capabilities: string[] }`) into a canonical `PaymentProviderCatalog`.
 */
export function normalizePaymentProviderCatalog(raw: unknown): PaymentProviderCatalog {
  if (!raw || typeof raw !== 'object') return FALLBACK_PAYMENT_CATALOG;
  const obj = raw as Record<string, unknown>;
  const rawList = Array.isArray(obj.providers) ? obj.providers : [];
  const providers: PaymentProviderDescriptor[] = [];
  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const id = String(rec.id ?? rec.provider_id ?? '').trim().toLowerCase();
    if (!id) continue;
    const capabilities = normalizeCapabilities(rec.capabilities);
    const kind =
      typeof rec.kind === 'string' && rec.kind.trim()
        ? rec.kind.trim().toLowerCase()
        : id === 'cryptomus'
          ? 'crypto'
          : id === 'paypal'
            ? 'wallet'
            : 'card';
    const flow =
      typeof rec.flow === 'string' && rec.flow.trim()
        ? rec.flow.trim().toLowerCase()
        : capabilities.crypto_invoice
          ? 'crypto_address'
          : capabilities.hosted_checkout && !capabilities.saved_methods
            ? 'redirect_url'
            : 'embedded_intent';
    providers.push({
      id,
      provider_id: id,
      display_name:
        typeof rec.display_name === 'string' && rec.display_name.trim()
          ? rec.display_name.trim()
          : id.charAt(0).toUpperCase() + id.slice(1),
      kind,
      flow,
      enabled: rec.enabled !== false,
      configured: rec.configured !== false,
      capabilities,
    });
  }
  if (providers.length === 0) return FALLBACK_PAYMENT_CATALOG;
  const defaultProvider =
    typeof obj.default_provider === 'string' && obj.default_provider.trim()
      ? obj.default_provider.trim().toLowerCase()
      : providers.find((p) => p.enabled && p.configured)?.id || providers[0].id;
  return {
    default_provider: defaultProvider,
    providers,
  };
}

/**
 * Normalizes `GET /v1/billing/payment-methods` rows so every entry includes explicit `provider`
 * (`stripe` | `paypal` | `cryptomus` | ...), `type`, `is_default`, and `status`.
 */
export function normalizePaymentMethodsResponse(raw: unknown): PaymentMethodDescriptor[] {
  const arr = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object'
      ? (Array.isArray((raw as Record<string, unknown>).payment_methods)
          ? (raw as Record<string, unknown>).payment_methods
          : Array.isArray((raw as Record<string, unknown>).methods)
            ? (raw as Record<string, unknown>).methods
            : Array.isArray((raw as Record<string, unknown>).items)
              ? (raw as Record<string, unknown>).items
              : [])
      : [];
  const out: PaymentMethodDescriptor[] = [];
  for (const item of arr as unknown[]) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const id = String(rec.id ?? rec.payment_method_id ?? '').trim();
    if (!id) continue;
    const provider = String(rec.provider ?? rec.provider_id ?? 'stripe').trim().toLowerCase() || 'stripe';
    const type = String(rec.type ?? rec.kind ?? 'card').trim().toLowerCase() || 'card';
    out.push({
      id,
      provider,
      type,
      ...(typeof rec.brand === 'string' && rec.brand.trim() ? { brand: rec.brand.trim() } : {}),
      ...(typeof rec.last4 === 'string' && rec.last4.trim() ? { last4: rec.last4.trim() } : {}),
      ...(typeof rec.exp_month === 'number' && Number.isFinite(rec.exp_month) ? { exp_month: rec.exp_month } : {}),
      ...(typeof rec.exp_year === 'number' && Number.isFinite(rec.exp_year) ? { exp_year: rec.exp_year } : {}),
      is_default: Boolean(rec.is_default),
      status: String(rec.status ?? 'active').trim().toLowerCase() || 'active',
    });
  }
  return out;
}

function extractStructuredErrorText(input: unknown): string {
  if (!input) return 'Payment request failed';
  if (typeof input === 'string') return input.trim() || 'Payment request failed';
  if (input instanceof Error) return input.message.trim() || 'Payment request failed';
  if (typeof input === 'object') {
    const obj = input as Record<string, unknown>;
    if (obj.detail && typeof obj.detail === 'object') {
      const nested = extractStructuredErrorText(obj.detail);
      if (nested && nested !== 'Payment request failed') return nested;
    }
    const code =
      typeof obj.decline_code === 'string' && obj.decline_code.trim()
        ? obj.decline_code.trim()
        : typeof obj.code === 'string' && obj.code.trim()
          ? obj.code.trim()
          : '';
    const candidates = [obj.user_message, obj.message, obj.detail, obj.error, obj.reason];
    for (const c of candidates) {
      if (typeof c === 'string' && c.trim()) {
        const msg = c.trim();
        return code && !msg.includes(code) ? `${msg} (${code})` : msg;
      }
    }
    if (code) return `Payment declined (${code})`;
  }
  return 'Payment request failed';
}

export class DesktopPaymentProviderRegistry {
  private readonly adapters = new Map<string, PaymentMethodAdapter>();

  register(adapter: PaymentMethodAdapter): void {
    const id = adapter.id.trim().toLowerCase();
    if (!id) throw new Error('PaymentMethodAdapter.id must be non-empty');
    this.adapters.set(id, { ...adapter, id });
  }

  unregister(id: string): void {
    this.adapters.delete(id.trim().toLowerCase());
  }

  get(id: string): PaymentMethodAdapter | undefined {
    return this.adapters.get(id.trim().toLowerCase());
  }

  listAdapters(): PaymentMethodAdapter[] {
    return Array.from(this.adapters.values());
  }

  filterForCapability(
    catalog: PaymentProviderCatalog,
    capability: PaymentCapabilityKey
  ): PaymentProviderDescriptor[] {
    return catalog.providers.filter(
      (p) => p.enabled && p.configured && Boolean(p.capabilities?.[capability])
    );
  }

  resolveProviderId(
    requested: string | null | undefined,
    catalog: PaymentProviderCatalog | null | undefined,
    capability: PaymentCapabilityKey
  ): string {
    const cleanRequested = typeof requested === 'string' ? requested.trim().toLowerCase() : '';
    if (cleanRequested) return cleanRequested;
    const cat = catalog && Array.isArray(catalog.providers) && catalog.providers.length > 0
      ? catalog
      : FALLBACK_PAYMENT_CATALOG;
    const eligible = this.filterForCapability(cat, capability);
    if (eligible.some((p) => p.id === cat.default_provider)) {
      return cat.default_provider;
    }
    return eligible[0]?.id || cat.default_provider || 'stripe';
  }

  formatError(providerId: string | null | undefined, input: unknown): string {
    const key = (providerId || '').trim().toLowerCase();
    const adapter = key ? this.adapters.get(key) : undefined;
    if (adapter) return adapter.formatError(input);
    return extractStructuredErrorText(input);
  }
}

export const desktopPaymentRegistry = new DesktopPaymentProviderRegistry();

desktopPaymentRegistry.register({
  id: 'stripe',
  displayName: 'Card (Stripe)',
  kind: 'card',
  formatError: extractStructuredErrorText,
});

desktopPaymentRegistry.register({
  id: 'paypal',
  displayName: 'PayPal',
  kind: 'wallet',
  formatError: extractStructuredErrorText,
});

desktopPaymentRegistry.register({
  id: 'cryptomus',
  displayName: 'Cryptomus',
  kind: 'crypto',
  formatError: extractStructuredErrorText,
});

export type BillingDashboardSection = 'topup' | 'plan' | 'invoices' | 'analytics';

/** Canonical default section for `billing` `__panel__dashboard` (opens Buy Credits, never Plan). */
export const DEFAULT_BILLING_SECTION: BillingDashboardSection = 'topup';

export const WEBBEE_OPEN_BILLING_EVENT = 'webbee-open-billing';

let pendingBillingSection: BillingDashboardSection | null = null;

/**
 * Normalizes any billing dashboard section alias to the canonical section accepted
 * by `imperal-ext-billing`'s `__panel__dashboard`:
 *   - `""`, `"home"`, `"credits"`, `"topup"`, `"buy_credits"` -> `"topup"` (Buy Credits)
 *   - `"plan"`, `"account"`, `"overview"`, `"subscription"` -> `"plan"` (Plan & Access)
 *   - `"invoices"`, `"receipts"` -> `"invoices"`
 *   - `"analytics"`, `"usage"` -> `"analytics"`
 */
export function normalizeBillingSection(raw?: string | null): BillingDashboardSection {
  const clean = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (!clean || clean === 'topup' || clean === 'credits' || clean === 'home' || clean === 'buy_credits') {
    return 'topup';
  }
  if (clean === 'plan' || clean === 'account' || clean === 'overview' || clean === 'subscription') {
    return 'plan';
  }
  if (clean === 'invoices' || clean === 'receipts') {
    return 'invoices';
  }
  if (clean === 'analytics' || clean === 'usage') {
    return 'analytics';
  }
  return DEFAULT_BILLING_SECTION;
}

export function buildBillingDashboardParams(section?: string | null): { section: BillingDashboardSection } {
  return { section: normalizeBillingSection(section) };
}

export function setPendingBillingSection(section?: string | null): BillingDashboardSection {
  const normalized = normalizeBillingSection(section);
  pendingBillingSection = normalized;
  return normalized;
}

export function consumePendingBillingSection(): BillingDashboardSection {
  const next = pendingBillingSection ?? DEFAULT_BILLING_SECTION;
  pendingBillingSection = null;
  return next;
}

export function dispatchOpenBilling(section: BillingDashboardSection = DEFAULT_BILLING_SECTION): void {
  const normalized = setPendingBillingSection(section);
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(
      new CustomEvent<{ section: BillingDashboardSection }>(WEBBEE_OPEN_BILLING_EVENT, {
        detail: { section: normalized },
      })
    );
  }
}

export function isBillingClientPaymentAction(fnName: string): fnName is '__topup__' | '__checkout__' {
  return fnName === '__topup__' || fnName === '__checkout__';
}

function normalizeHttpUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.href;
    }
  } catch {
    return null;
  }
  return null;
}

export function buildPanelBillingUrl(
  panelBaseUrl: string | null | undefined,
  query: Record<string, string | number | undefined | null>
): string {
  const base = (panelBaseUrl || DEFAULT_PANEL_URL).trim().replace(/\/+$/, '');
  const normalized: Record<string, string | number | undefined | null> = {};
  for (const [k, v] of Object.entries(query)) {
    const canonKey = k === 'priceCents' ? 'price_cents' : k;
    normalized[canonKey] = v;
  }
  const orderedKeys = ['action', 'plan', 'period', 'tokens', 'price_cents', 'provider'];
  const params = new URLSearchParams();
  for (const k of orderedKeys) {
    const v = normalized[k];
    if (v === undefined || v === null) continue;
    const str = String(v).trim();
    if (str) params.set(k, str);
  }
  for (const [k, v] of Object.entries(normalized)) {
    if (orderedKeys.includes(k)) continue;
    if (v === undefined || v === null) continue;
    const str = String(v).trim();
    if (str) params.set(k, str);
  }
  const qs = params.toString();
  return qs ? `${base}/ext/billing?${qs}` : `${base}/ext/billing`;
}

function toPositiveInt(raw: unknown): number {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return Math.round(raw);
  }
  if (typeof raw === 'string' && raw.trim()) {
    const n = Number(raw.trim());
    if (Number.isFinite(n) && n > 0) return Math.round(n);
  }
  return 0;
}

function defaultPurchaseKey(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID()}`;
  }
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

function getHttpStatus(err: unknown): number | null {
  if (err && typeof err === 'object' && 'status' in err) {
    const status = (err as { status?: unknown }).status;
    if (typeof status === 'number') return status;
  }
  return null;
}

export async function executeDesktopBillingTopUp(
  params: Record<string, unknown>,
  deps: DesktopBillingPaymentDeps
): Promise<BillingPaymentOutcome> {
  const catalog = deps.getProviders ? await deps.getProviders().catch(() => null) : null;
  const requestedProvider = typeof params.provider === 'string' ? params.provider : undefined;
  const provider = desktopPaymentRegistry.resolveProviderId(requestedProvider, catalog, 'topup');
  const tokens = toPositiveInt(params.tokens);
  const priceCents = toPositiveInt(params.price_cents);
  const panelFallbackUrl = buildPanelBillingUrl(deps.panelBaseUrl, {
    action: 'topup',
    provider,
    tokens: tokens > 0 ? tokens : undefined,
    price_cents: priceCents > 0 ? priceCents : undefined,
  });

  if (tokens <= 0 || priceCents <= 0) {
    await deps.openExternalUrl(panelFallbackUrl);
    return {
      kind: 'panel_checkout',
      provider,
      url: panelFallbackUrl,
    };
  }

  const purchaseKey =
    (typeof params.purchase_key === 'string' && params.purchase_key.trim()) ||
    (deps.generatePurchaseKey ? deps.generatePurchaseKey() : defaultPurchaseKey('topup'));

  try {
    const res = await deps.createTopUp({
      tokens,
      price_cents: priceCents,
      provider,
      save_payment_method: params.save_payment_method !== false,
      off_session: Boolean(params.off_session),
      purchase_key: purchaseKey,
    });
    const resolvedProvider =
      (typeof res.provider === 'string' && res.provider.trim().toLowerCase()) || provider;

    if (res.succeeded) {
      return {
        kind: 'succeeded',
        provider: resolvedProvider,
        message: typeof res.message === 'string' && res.message.trim() ? res.message.trim() : undefined,
      };
    }

    const redirectUrl =
      normalizeHttpUrl(res.checkout_url) ||
      normalizeHttpUrl(res.payment_url) ||
      normalizeHttpUrl(res.url);

    const cryptoAddress =
      typeof res.crypto_address === 'string' && res.crypto_address.trim()
        ? res.crypto_address.trim()
        : undefined;
    if (res.mode === 'crypto_address' || cryptoAddress) {
      return {
        kind: 'crypto_invoice',
        provider: resolvedProvider,
        mode: 'crypto_address',
        crypto_address: cryptoAddress,
        crypto_network:
          typeof res.crypto_network === 'string' && res.crypto_network.trim()
            ? res.crypto_network.trim()
            : undefined,
        crypto_amount:
          typeof res.crypto_amount === 'string' && res.crypto_amount.trim()
            ? res.crypto_amount.trim()
            : undefined,
        crypto_currency:
          typeof res.crypto_currency === 'string' && res.crypto_currency.trim()
            ? res.crypto_currency.trim()
            : undefined,
        expires_at:
          typeof res.expires_at === 'string' && res.expires_at.trim()
            ? res.expires_at.trim()
            : undefined,
        ...(redirectUrl ? { url: redirectUrl } : {}),
        ...(typeof res.message === 'string' && res.message.trim()
          ? { message: res.message.trim() }
          : {}),
      };
    }

    if (redirectUrl) {
      await deps.openExternalUrl(redirectUrl);
      return {
        kind: 'redirected',
        provider: resolvedProvider,
        mode: 'redirect_url',
        url: redirectUrl,
      };
    }

    if (
      res.mode === 'embedded_intent' ||
      (typeof res.client_secret === 'string' && res.client_secret.trim())
    ) {
      await deps.openExternalUrl(panelFallbackUrl);
      return {
        kind: 'panel_checkout',
        provider: resolvedProvider,
        mode: 'embedded_intent',
        url: panelFallbackUrl,
      };
    }

    if (res.error || res.detail) {
      return {
        kind: 'error',
        provider: resolvedProvider,
        error: desktopPaymentRegistry.formatError(resolvedProvider, res.detail ?? res.error),
      };
    }

    await deps.openExternalUrl(panelFallbackUrl);
    return {
      kind: 'panel_checkout',
      provider: resolvedProvider,
      url: panelFallbackUrl,
    };
  } catch (err) {
    const status = getHttpStatus(err);
    if (status === 404 || status === 405 || status === 501) {
      await deps.openExternalUrl(panelFallbackUrl);
      return {
        kind: 'panel_checkout',
        provider,
        url: panelFallbackUrl,
      };
    }
    return {
      kind: 'error',
      provider,
      error: desktopPaymentRegistry.formatError(provider, err),
    };
  }
}

export async function executeDesktopBillingCheckout(
  params: Record<string, unknown>,
  deps: DesktopBillingPaymentDeps
): Promise<BillingPaymentOutcome> {
  const catalog = deps.getProviders ? await deps.getProviders().catch(() => null) : null;
  const requestedProvider = typeof params.provider === 'string' ? params.provider : undefined;
  const provider = desktopPaymentRegistry.resolveProviderId(requestedProvider, catalog, 'subscriptions');
  const plan =
    typeof params.plan === 'string' && params.plan.trim()
      ? params.plan.trim().toLowerCase()
      : 'vault_1gb';
  const period =
    typeof params.period === 'string' && params.period.trim()
      ? params.period.trim().toLowerCase()
      : 'monthly';
  const panelFallbackUrl = buildPanelBillingUrl(deps.panelBaseUrl, {
    action: 'checkout',
    plan,
    period,
    provider,
  });
  const purchaseKey =
    (typeof params.purchase_key === 'string' && params.purchase_key.trim()) ||
    (deps.generatePurchaseKey ? deps.generatePurchaseKey() : defaultPurchaseKey('checkout'));

  try {
    const res = await deps.createCheckout(plan, period, { provider, purchaseKey });
    const resolvedProvider =
      (typeof res.provider === 'string' && res.provider.trim().toLowerCase()) || provider;

    if (res.succeeded) {
      return {
        kind: 'succeeded',
        provider: resolvedProvider,
        message: typeof res.message === 'string' && res.message.trim() ? res.message.trim() : undefined,
      };
    }

    const redirectUrl =
      normalizeHttpUrl(res.checkout_url) ||
      normalizeHttpUrl(res.payment_url) ||
      normalizeHttpUrl(res.url);

    const cryptoAddress =
      typeof res.crypto_address === 'string' && res.crypto_address.trim()
        ? res.crypto_address.trim()
        : undefined;
    if (res.mode === 'crypto_address' || cryptoAddress) {
      return {
        kind: 'crypto_invoice',
        provider: resolvedProvider,
        mode: 'crypto_address',
        crypto_address: cryptoAddress,
        crypto_network:
          typeof res.crypto_network === 'string' && res.crypto_network.trim()
            ? res.crypto_network.trim()
            : undefined,
        crypto_amount:
          typeof res.crypto_amount === 'string' && res.crypto_amount.trim()
            ? res.crypto_amount.trim()
            : undefined,
        crypto_currency:
          typeof res.crypto_currency === 'string' && res.crypto_currency.trim()
            ? res.crypto_currency.trim()
            : undefined,
        expires_at:
          typeof res.expires_at === 'string' && res.expires_at.trim()
            ? res.expires_at.trim()
            : undefined,
        ...(redirectUrl ? { url: redirectUrl } : {}),
        ...(typeof res.message === 'string' && res.message.trim()
          ? { message: res.message.trim() }
          : {}),
      };
    }

    if (redirectUrl) {
      await deps.openExternalUrl(redirectUrl);
      return {
        kind: 'redirected',
        provider: resolvedProvider,
        mode: 'redirect_url',
        url: redirectUrl,
      };
    }

    if (
      res.mode === 'embedded_intent' ||
      (typeof res.client_secret === 'string' && res.client_secret.trim())
    ) {
      await deps.openExternalUrl(panelFallbackUrl);
      return {
        kind: 'panel_checkout',
        provider: resolvedProvider,
        mode: 'embedded_intent',
        url: panelFallbackUrl,
      };
    }

    if (res.error || res.detail) {
      return {
        kind: 'error',
        provider: resolvedProvider,
        error: desktopPaymentRegistry.formatError(resolvedProvider, res.detail ?? res.error),
      };
    }

    await deps.openExternalUrl(panelFallbackUrl);
    return {
      kind: 'panel_checkout',
      provider: resolvedProvider,
      url: panelFallbackUrl,
    };
  } catch (err) {
    const status = getHttpStatus(err);
    if (status === 404 || status === 405 || status === 501) {
      await deps.openExternalUrl(panelFallbackUrl);
      return {
        kind: 'panel_checkout',
        provider,
        url: panelFallbackUrl,
      };
    }
    return {
      kind: 'error',
      provider,
      error: desktopPaymentRegistry.formatError(provider, err),
    };
  }
}
