import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_BILLING_SECTION,
  DesktopPaymentProviderRegistry,
  FALLBACK_PAYMENT_CATALOG,
  WEBBEE_OPEN_BILLING_EVENT,
  buildBillingDashboardParams,
  buildPanelBillingUrl,
  consumePendingBillingSection,
  dispatchOpenBilling,
  executeDesktopBillingCheckout,
  executeDesktopBillingTopUp,
  isBillingClientPaymentAction,
  normalizeBillingSection,
  setPendingBillingSection,
  type DesktopBillingPaymentDeps,
} from '../billingPayments';

function makeDeps(overrides: Partial<DesktopBillingPaymentDeps> = {}): DesktopBillingPaymentDeps {
  return {
    panelBaseUrl: 'https://panel.imperal.io',
    getProviders: vi.fn().mockResolvedValue(FALLBACK_PAYMENT_CATALOG),
    createTopUp: vi.fn().mockResolvedValue({}),
    createCheckout: vi.fn().mockResolvedValue({}),
    openExternalUrl: vi.fn().mockResolvedValue(undefined),
    generatePurchaseKey: () => 'pk_test_123',
    ...overrides,
  };
}

describe('billingPayments (modular Desktop Billing payment coordinator)', () => {
  it('recognizes __topup__ and __checkout__ as native client payment actions', () => {
    expect(isBillingClientPaymentAction('__topup__')).toBe(true);
    expect(isBillingClientPaymentAction('__checkout__')).toBe(true);
    expect(isBillingClientPaymentAction('__panel__dashboard')).toBe(false);
    expect(isBillingClientPaymentAction('buy_tokens')).toBe(false);
  });

  it('builds canonical /ext/billing panel URLs (never dead /billing)', () => {
    expect(
      buildPanelBillingUrl('https://panel.imperal.io/', {
        action: 'topup',
        tokens: 50000,
        priceCents: 2000,
        provider: 'stripe',
      })
    ).toBe(
      'https://panel.imperal.io/ext/billing?action=topup&tokens=50000&price_cents=2000&provider=stripe'
    );

    expect(
      buildPanelBillingUrl('https://panel.imperal.io', {
        action: 'checkout',
        plan: 'pro',
        period: 'yearly',
        provider: 'paypal',
      })
    ).toBe('https://panel.imperal.io/ext/billing?action=checkout&plan=pro&period=yearly&provider=paypal');
  });

  it('handles __topup__ redirect provider (e.g. PayPal / Cryptomus) directly via Gateway /v1/billing/topup', async () => {
    const deps = makeDeps({
      getProviders: vi.fn().mockResolvedValue({
        default_provider: 'stripe',
        providers: [
          ...FALLBACK_PAYMENT_CATALOG.providers,
          {
            id: 'cryptomus',
            display_name: 'Crypto (Cryptomus)',
            kind: 'crypto',
            flow: 'redirect',
            enabled: true,
            configured: true,
            capabilities: { topup: true, subscriptions: false },
          },
        ],
      }),
      createTopUp: vi.fn().mockResolvedValue({
        provider: 'cryptomus',
        flow: 'redirect',
        checkout_url: 'https://pay.cryptomus.com/pay/inv_123',
      }),
    });

    const result = await executeDesktopBillingTopUp(
      { tokens: 50000, price_cents: 2000, provider: 'cryptomus' },
      deps
    );

    expect(result).toEqual({
      kind: 'redirected',
      provider: 'cryptomus',
      url: 'https://pay.cryptomus.com/pay/inv_123',
    });
    expect(deps.createTopUp).toHaveBeenCalledWith({
      tokens: 50000,
      price_cents: 2000,
      provider: 'cryptomus',
      save_payment_method: true,
      off_session: false,
      purchase_key: 'pk_test_123',
    });
    expect(deps.openExternalUrl).toHaveBeenCalledWith('https://pay.cryptomus.com/pay/inv_123');
  });

  it('routes Stripe embedded PaymentElement client_secret top-up cleanly to panel /ext/billing', async () => {
    const deps = makeDeps({
      createTopUp: vi.fn().mockResolvedValue({
        provider: 'stripe',
        flow: 'embedded_elements',
        client_secret: 'pi_3abc_secret_xyz',
        payment_intent_id: 'pi_3abc',
      }),
    });

    const result = await executeDesktopBillingTopUp(
      { tokens: 20000, price_cents: 2000, provider: 'stripe' },
      deps
    );

    expect(result.kind).toBe('panel_checkout');
    expect(result.provider).toBe('stripe');
    expect(result.url).toBe(
      'https://panel.imperal.io/ext/billing?action=topup&tokens=20000&price_cents=2000&provider=stripe'
    );
    expect(deps.openExternalUrl).toHaveBeenCalledWith(result.url);
  });

  it('completes off-session top-up inline when Gateway confirms immediate success', async () => {
    const deps = makeDeps({
      createTopUp: vi.fn().mockResolvedValue({
        provider: 'stripe',
        succeeded: true,
        message: 'Added 20,000 credits.',
      }),
    });

    const result = await executeDesktopBillingTopUp(
      { tokens: 20000, price_cents: 2000, off_session: true },
      deps
    );

    expect(result).toEqual({
      kind: 'succeeded',
      provider: 'stripe',
      message: 'Added 20,000 credits.',
    });
    expect(deps.openExternalUrl).not.toHaveBeenCalled();
  });

  it('handles __checkout__ with provider forwarding and redirects to hosted checkout URL when provided', async () => {
    const deps = makeDeps({
      createCheckout: vi.fn().mockResolvedValue({
        provider: 'paypal',
        checkout_url: 'https://www.paypal.com/checkoutnow?token=abc',
      }),
    });

    const result = await executeDesktopBillingCheckout(
      { plan: 'Pro', period: 'Yearly', provider: 'PayPal' },
      deps
    );

    expect(result).toEqual({
      kind: 'redirected',
      provider: 'paypal',
      url: 'https://www.paypal.com/checkoutnow?token=abc',
    });
    expect(deps.createCheckout).toHaveBeenCalledWith('pro', 'yearly', {
      provider: 'paypal',
      purchaseKey: 'pk_test_123',
    });
    expect(deps.openExternalUrl).toHaveBeenCalledWith('https://www.paypal.com/checkoutnow?token=abc');
  });

  it('falls back to /ext/billing when __checkout__ returns embedded client_secret or HTTP 404/405', async () => {
    const err404 = Object.assign(new Error('Not found'), { status: 404 });
    const deps = makeDeps({
      createCheckout: vi.fn().mockRejectedValue(err404),
    });

    const result = await executeDesktopBillingCheckout({ plan: 'starter', period: 'monthly' }, deps);

    expect(result).toEqual({
      kind: 'panel_checkout',
      provider: 'stripe',
      url: 'https://panel.imperal.io/ext/billing?action=checkout&plan=starter&period=monthly&provider=stripe',
    });
    expect(deps.openExternalUrl).toHaveBeenCalledWith(result.url);
  });

  it('surfaces structured decline/error messages cleanly for any registered provider', async () => {
    const deps = makeDeps({
      createTopUp: vi.fn().mockRejectedValue({
        status: 402,
        detail: {
          message: 'Your card has insufficient funds.',
          decline_code: 'insufficient_funds',
        },
      }),
    });

    const result = await executeDesktopBillingTopUp({ tokens: 5000, price_cents: 500 }, deps);

    expect(result.kind).toBe('error');
    expect(result.error).toContain('Your card has insufficient funds.');
    expect(result.error).toContain('insufficient_funds');
    expect(deps.openExternalUrl).not.toHaveBeenCalled();
  });

  it('supports registering custom future payment provider adapters dynamically', () => {
    const reg = new DesktopPaymentProviderRegistry();
    reg.register({
      id: 'ton_pay',
      displayName: 'TON Pay',
      kind: 'crypto',
      formatError: () => 'Custom TON Pay wallet error',
    });

    expect(reg.formatError('ton_pay', new Error('boom'))).toBe('Custom TON Pay wallet error');
    expect(reg.resolveProviderId('stripe', FALLBACK_PAYMENT_CATALOG, 'topup')).toBe('stripe');
    expect(reg.resolveProviderId('paypal', FALLBACK_PAYMENT_CATALOG, 'topup')).toBe('paypal');
  });

  it('defaults Billing dashboard entrypoints to topup (Buy Credits) instead of plan/account', () => {
    expect(DEFAULT_BILLING_SECTION).toBe('topup');
    expect(buildBillingDashboardParams()).toEqual({ section: 'topup' });
    expect(buildBillingDashboardParams('')).toEqual({ section: 'topup' });
    expect(buildBillingDashboardParams('credits')).toEqual({ section: 'topup' });
    expect(buildBillingDashboardParams('buy_credits')).toEqual({ section: 'topup' });
    expect(buildBillingDashboardParams('topup')).toEqual({ section: 'topup' });

    // Legacy account/overview aliases explicitly map to Plan & Access
    expect(normalizeBillingSection('account')).toBe('plan');
    expect(normalizeBillingSection('overview')).toBe('plan');
    expect(normalizeBillingSection('plan')).toBe('plan');
    expect(normalizeBillingSection('invoices')).toBe('invoices');
    expect(normalizeBillingSection('analytics')).toBe('analytics');
    expect(normalizeBillingSection('unknown_tab')).toBe('topup');
  });

  it('queues and dispatches targeted Billing sections cleanly (defaulting back to topup after consume)', () => {
    expect(consumePendingBillingSection()).toBe('topup');
    expect(setPendingBillingSection('analytics')).toBe('analytics');
    expect(consumePendingBillingSection()).toBe('analytics');
    // Second consume resets to canonical default Buy Credits
    expect(consumePendingBillingSection()).toBe('topup');

    const received: string[] = [];
    const prevWindow = (globalThis as { window?: unknown }).window;
    (globalThis as unknown as { window: { dispatchEvent: (ev: Event) => boolean } }).window = {
      dispatchEvent: (ev: Event) => {
        if (ev.type === WEBBEE_OPEN_BILLING_EVENT) {
          const detail = (ev as CustomEvent<{ section: string }>).detail;
          received.push(detail?.section ?? '');
        }
        return true;
      },
    };
    try {
      dispatchOpenBilling('topup');
      expect(received).toEqual(['topup']);
      expect(consumePendingBillingSection()).toBe('topup');
    } finally {
      if (prevWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = prevWindow;
      }
    }
  });
});
