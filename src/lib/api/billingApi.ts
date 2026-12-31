/**
 * Modular Billing & Wallet Gateway API module (`/v1/billing/*`).
 *
 * Extracted from `src/lib/api.ts` for clean domain boundaries while preserving
 * 100% contract compatibility with `ApiClient` and OpenAPI gates.
 */

import {
  normalizePaymentMethodsResponse,
  normalizePaymentProviderCatalog,
  type BillingPaymentResponse,
  type PaymentMethodDescriptor,
  type PaymentProviderCatalog,
} from '../billingPayments';
import type { ApiRequester } from './types';

/** GET /v1/billing/spend, in the shape the kit's home feed takes (all = null hides "all time"). */
export interface SpendSummary {
  totals: { today: number; yesterday: number; month: number; all: number | null };
  series: Array<{ day: string; credits: number }>;
}

export interface WalletResponse {
  balance: number;
  plan: string;
  status: string;
  cap: number;
  included_tokens: number;
  balance_tokens?: number;
  ledger_seq?: number;
}

export interface CreateBillingTopUpParams {
  tokens: number;
  price_cents: number;
  provider?: string;
  save_payment_method?: boolean;
  off_session?: boolean;
  purchase_key?: string;
}

export async function fetchBillingWallet(
  request: ApiRequester,
  opts?: { silent?: boolean }
): Promise<WalletResponse> {
  const res = await request<Record<string, unknown>>('/v1/billing/wallet', {
    silent: opts?.silent,
  });
  const balance =
    typeof res.balance === 'number'
      ? res.balance
      : typeof res.balance_tokens === 'number'
        ? res.balance_tokens
        : 0;
  const ledgerSeq =
    typeof res.ledger_seq === 'number' && Number.isFinite(res.ledger_seq)
      ? Math.trunc(res.ledger_seq)
      : undefined;
  return {
    balance,
    plan: (res.plan as string) || 'developer',
    status: (res.status as string) || 'active',
    cap: (res.cap as number) || 1000000,
    included_tokens: (res.included_tokens as number) || 500000,
    balance_tokens: balance,
    ...(ledgerSeq !== undefined ? { ledger_seq: ledgerSeq } : {}),
  };
}

export async function fetchBillingSpend(
  request: ApiRequester,
  opts?: { from?: string; to?: string; silent?: boolean }
): Promise<SpendSummary> {
  const q = new URLSearchParams({ bucket: 'day' });
  if (opts?.from) q.set('from', opts.from);
  if (opts?.to) q.set('to', opts.to);
  const res = await request<Record<string, unknown>>(`/v1/billing/spend?${q.toString()}`, {
    silent: opts?.silent,
  });
  const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
  const t = (res.totals as Record<string, unknown> | undefined) ?? {};
  const series = Array.isArray(res.series)
    ? (res.series as Array<Record<string, unknown>>)
        .filter((r) => typeof r.day === 'string')
        .map((r) => ({ day: r.day as string, credits: num(r.credits) }))
    : [];
  return {
    totals: {
      today: num(t.today),
      yesterday: num(t.yesterday),
      month: num(t.month),
      all: typeof t.all === 'number' ? t.all : null,
    },
    series,
  };
}

export async function fetchBillingPaymentProviders(
  request: ApiRequester
): Promise<PaymentProviderCatalog> {
  const raw = await request<unknown>('/v1/billing/payment-providers', { silent: true });
  return normalizePaymentProviderCatalog(raw);
}

export async function fetchBillingPaymentMethods(
  request: ApiRequester,
  opts?: { silent?: boolean }
): Promise<PaymentMethodDescriptor[]> {
  const raw = await request<unknown>('/v1/billing/payment-methods', {
    silent: opts?.silent ?? true,
  });
  return normalizePaymentMethodsResponse(raw);
}

export async function requestBillingTopUp(
  request: ApiRequester,
  params: CreateBillingTopUpParams
): Promise<BillingPaymentResponse> {
  const payload: Record<string, unknown> = {
    tokens: params.tokens,
    price_cents: params.price_cents,
    save_payment_method: params.save_payment_method !== false,
    off_session: Boolean(params.off_session),
  };
  if (params.provider && params.provider.trim()) {
    payload.provider = params.provider.trim().toLowerCase();
  }
  if (params.purchase_key && params.purchase_key.trim()) {
    payload.purchase_key = params.purchase_key.trim();
  }
  return request<BillingPaymentResponse>('/v1/billing/topup', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function requestBillingCheckoutSession(
  request: ApiRequester,
  plan: string,
  period: string = 'monthly',
  opts?: { provider?: string; purchaseKey?: string }
): Promise<BillingPaymentResponse> {
  const payload: Record<string, unknown> = {
    plan: plan.trim().toLowerCase(),
    period: period.trim().toLowerCase() || 'monthly',
  };
  if (opts?.provider && opts.provider.trim()) {
    payload.provider = opts.provider.trim().toLowerCase();
  }
  if (opts?.purchaseKey && opts.purchaseKey.trim()) {
    payload.purchase_key = opts.purchaseKey.trim();
  }
  try {
    return await request<BillingPaymentResponse>('/v1/billing/checkout', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  } catch (err) {
    const status =
      err && typeof err === 'object' && 'status' in err
        ? Number((err as { status?: unknown }).status)
        : 0;
    if (status === 404 || status === 405) {
      return await request<BillingPaymentResponse>('/v1/billing/subscribe', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
    }
    throw err;
  }
}
