import { setTextSource } from '@imperal/ui-kit/work';
/**
 * The interface languages: one file per language in src/locales (owner 12-16: "все языки в своём файле, добавление
 * файла с языком сразу даёт новый язык программе"). Every *.json there is found at build time - no list to edit:
 *
 *   { "_meta": { "code": "de", "name": "Deutsch" }, "app.panel": "Web-Panel", ... }
 *
 * `code` is the language's BCP 47 code (it is also sent to Imperal as Accept-Language), `name` how the language calls
 * itself in the picker. A key the file does not have is shown in English, so a new language can start small.
 * A text may carry {name} placeholders, filled from the params: tx('chat.files', { count: 3 }).
 *
 * One source for every surface: `useI18n().t` in components, `tx` anywhere else (a helper outside React, a store).
 */
interface LocaleFile {
  _meta: { code: string; name: string };
  [key: string]: unknown;
}

export const FALLBACK_LOCALE = 'en';

const files = import.meta.glob<{ default: LocaleFile }>('../../locales/*.json', { eager: true });

const MESSAGES: Record<string, Record<string, string>> = {};
const NAMES: Record<string, string> = {};
for (const mod of Object.values(files)) {
  const file = mod.default;
  const code = file?._meta?.code;
  if (!code) continue;
  NAMES[code] = file._meta.name || code;
  const messages: Record<string, string> = {};
  for (const [key, value] of Object.entries(file)) if (key !== '_meta' && typeof value === 'string') messages[key] = value;
  MESSAGES[code] = messages;
}

/** the languages there are files for: English first, the rest by name */
export const LOCALES: { code: string; name: string }[] = Object.keys(MESSAGES)
  .map((code) => ({ code, name: NAMES[code] }))
  .sort((a, b) => (a.code === FALLBACK_LOCALE ? -1 : b.code === FALLBACK_LOCALE ? 1 : a.name.localeCompare(b.name)));

export function hasLocale(code: string): boolean {
  return code in MESSAGES;
}

/** whether a language's own file has this text (not the English fallback) */
export function hasText(locale: string, key: string): boolean {
  return typeof MESSAGES[locale]?.[key] === 'string';
}

/** the English file's keys under a prefix - a group of texts read as one object (the verification centre) */
export function keysWithPrefix(prefix: string): string[] {
  return Object.keys(MESSAGES[FALLBACK_LOCALE] ?? {}).filter((k) => k.startsWith(prefix));
}

/** a setting ('auto' or a code) -> a language there is a file for; 'auto' follows the system's preferred languages */
export function resolveLocaleCode(setting?: string | null): string {
  if (setting && setting !== 'auto' && hasLocale(setting)) return setting;
  const wanted = typeof navigator !== 'undefined' ? [...(navigator.languages ?? []), navigator.language] : [];
  for (const tag of wanted) {
    if (!tag) continue;
    const lower = tag.toLowerCase();
    const exact = Object.keys(MESSAGES).find((c) => c.toLowerCase() === lower);
    if (exact) return exact;
    const base = Object.keys(MESSAGES).find((c) => c.toLowerCase() === lower.split('-')[0]);
    if (base) return base;
  }
  return FALLBACK_LOCALE;
}

export type TxParams = Record<string, string | number | null | undefined>;

/** a text in the given language: the language's own, else English, else the key itself; {placeholders} filled */
export function translate(locale: string, key: string, params?: TxParams, fallback?: string): string {
  const text = MESSAGES[locale]?.[key] ?? MESSAGES[FALLBACK_LOCALE]?.[key] ?? fallback ?? key;
  if (!params) return text;
  return text.replace(/\{(\w+)\}/g, (whole, name: string) => (name in params ? String(params[name] ?? '') : whole));
}

// the language on screen, set by the I18nProvider before its children render
let current = FALLBACK_LOCALE;

export function setCurrentLocale(code: string): void {
  current = hasLocale(code) ? code : FALLBACK_LOCALE;
}

export function currentLocale(): string {
  return current;
}

/** a text in the language on screen, or `fallback` when no language file has the key (a role the cloud added) */
export function txOr(key: string, fallback: string): string {
  return translate(current, key, undefined, fallback);
}

/**
 * A text with a number in it, in the right form for the language: the file holds one key per form the language has
 * (Intl.PluralRules: "one", "few", "many", "other"...), e.g. "hive.waiting.one": "One thing waits",
 * "hive.waiting.few": "{count} дела ждут", "hive.waiting.many": "{count} дел ждут". A missing form falls back to
 * ".other", then to English. {count} is filled in, with any other params.
 */
export function txCount(key: string, count: number, params?: TxParams): string {
  return translateCount(current, key, count, params);
}

export function translateCount(locale: string, key: string, count: number, params?: TxParams): string {
  let form = 'other';
  try {
    form = new Intl.PluralRules(locale).select(count);
  } catch {
    /* an unknown code: "other" */
  }
  const all = { count, ...params };
  for (const k of [`${key}.${form}`, `${key}.other`]) {
    if (hasText(locale, k)) return translate(locale, k, all);
  }
  let enForm = 'other';
  try {
    enForm = new Intl.PluralRules(FALLBACK_LOCALE).select(count);
  } catch {
    /* never */
  }
  return translate(FALLBACK_LOCALE, hasText(FALLBACK_LOCALE, `${key}.${enForm}`) ? `${key}.${enForm}` : `${key}.other`, all);
}

/** a text in the language on screen */
export function tx(key: string, params?: TxParams): string {
  return translate(current, key, params);
}

/**
 * A group of texts as one object: the keys under `prefix` (in the English file) nested by their dots, each in the
 * given language - for a screen that takes its words as an object ({title, tabs: {all, ...}}).
 */
export function textGroup<T = Record<string, unknown>>(locale: string, prefix: string): T {
  const out: Record<string, unknown> = {};
  for (const full of keysWithPrefix(prefix)) {
    const path = full.slice(prefix.length).split('.');
    let node = out;
    for (const part of path.slice(0, -1)) node = (node[part] ??= {}) as Record<string, unknown>;
    node[path[path.length - 1]] = translate(locale, full);
  }
  return out as T;
}

// the kit's pieces speak through these same language files (one translator for the desktop and the kit); set once,
// where the words live, so the app and the tests both have it
setTextSource({
  get locale() {
    return currentLocale();
  },
  t: tx,
  // a number text the language files do not have comes back as its own key ("x.other"): hand the kit the bare key,
  // so it falls back to its English instead of showing the key (owner 12-18: "homeFeed.summary_agents_wait.other")
  tCount: (key, count, params) => {
    const got = txCount(key, count, params);
    return got.startsWith(`${key}.`) ? key : got;
  },
});
