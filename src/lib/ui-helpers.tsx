import React, { useEffect, createContext, useContext, useMemo } from 'react';
import { setUiLanguage } from './acceptLanguage';
import type { LanguageMode } from '@imperal/ui-kit/work';
import { FALLBACK_LOCALE, resolveLocaleCode, setCurrentLocale, translate, type TxParams } from './i18n';

/** a language code there is a file for in src/locales (lib/i18n) */
import type { ResolvedLocale } from '@imperal/ui-kit/work';
export type { ResolvedLocale };

export function resolveLocale(lang?: LanguageMode | string): ResolvedLocale {
  return resolveLocaleCode(lang);
}

interface I18nContextValue {
  locale: ResolvedLocale;
  /** a text in the language on screen; the second argument is a fallback text or the {placeholder} values */
  t: (key: string, fallbackOrParams?: string | TxParams) => string;
}

const tFor = (locale: string) => (key: string, fallbackOrParams?: string | TxParams) =>
  typeof fallbackOrParams === 'string'
    ? translate(locale, key, undefined, fallbackOrParams)
    : translate(locale, key, fallbackOrParams);

const I18nContext = createContext<I18nContextValue>({ locale: FALLBACK_LOCALE, t: tFor(FALLBACK_LOCALE) });

export const I18nProvider: React.FC<{
  language: LanguageMode | string;
  children: React.ReactNode;
}> = ({ language, children }) => {
  const locale = resolveLocale(language);
  // the language on screen for `tx` (lib/i18n), set before the children render so they read the new one
  setCurrentLocale(locale);
  // the interface language goes with every request to Imperal (lib/acceptLanguage)
  useEffect(() => setUiLanguage(locale), [locale]);
  const value = useMemo<I18nContextValue>(() => ({ locale, t: tFor(locale) }), [locale]);
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
};

export function useI18n(): I18nContextValue {
  return useContext(I18nContext);
}

// Markdown, alerts, badges, empty states and the time formats are the kit's (one implementation for every surface);
// the desktop keeps only its language provider above
export {
  UiMarkdown,
  UiAlert,
  UiEmpty,
  UiBadge,
  isPreviewRuntime,
  formatUnixRelative,
  formatIsoShort,
  formatMessageTime,
  formatIsoExact,
} from '@imperal/ui-kit/work';
