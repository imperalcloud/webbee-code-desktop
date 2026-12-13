import { describe, expect, it, vi } from 'vitest';

describe('interface language on requests to Imperal', () => {
  it('adds Accept-Language to imperal.io only, keeps one set by the caller', async () => {
    const seen: Array<{ url: string; lang: string | null }> = [];
    const fake = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      seen.push({ url, lang: new Headers(init?.headers).get('Accept-Language') });
      return new Response('{}');
    });
    const g = globalThis as unknown as { window?: unknown; document?: unknown };
    const hadWindow = 'window' in g;
    g.window = { fetch: fake, location: { href: 'http://localhost/' } };
    const { setUiLanguage } = await import('../acceptLanguage');
    setUiLanguage('ru');
    const w = g.window as { fetch: typeof fetch };
    await w.fetch('https://auth.imperal.io/v1/me');
    await w.fetch('https://example.com/x');
    await w.fetch('https://auth.imperal.io/v1/x', { headers: { 'Accept-Language': 'de' } });
    expect(seen[0]).toEqual({ url: 'https://auth.imperal.io/v1/me', lang: 'ru, en;q=0.5' });
    expect(seen[1]).toEqual({ url: 'https://example.com/x', lang: null });
    expect(seen[2].lang).toBe('de');
    if (!hadWindow) delete g.window;
  });
});
