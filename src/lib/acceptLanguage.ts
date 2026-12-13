/**
 * Every request to Imperal says the interface language (owner 12-13, gateway a7de1e1: refusals come as {code, message}
 * in the person's language, taken from Accept-Language). One place for all requests: the app's fetch, installed once.
 */
let uiLanguage = 'en';
let installed = false;

function isImperalUrl(raw: string): boolean {
  try {
    const host = new URL(raw, window.location.href).hostname.toLowerCase();
    return host === 'imperal.io' || host.endsWith('.imperal.io');
  } catch {
    return false;
  }
}

export function setUiLanguage(lang: string): void {
  uiLanguage = lang === 'ru' ? 'ru' : 'en';
  try {
    document.documentElement.lang = uiLanguage;
  } catch {
    /* no document in tests */
  }
  installAcceptLanguage();
}

export function acceptLanguageValue(): string {
  return uiLanguage === 'ru' ? 'ru, en;q=0.5' : 'en';
}

export function installAcceptLanguage(): void {
  if (installed || typeof window === 'undefined' || typeof window.fetch !== 'function') return;
  installed = true;
  const original = window.fetch.bind(window);
  window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (!isImperalUrl(url)) return original(input, init);
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    if (!headers.has('Accept-Language')) headers.set('Accept-Language', acceptLanguageValue());
    return original(input, { ...init, headers });
  };
}
