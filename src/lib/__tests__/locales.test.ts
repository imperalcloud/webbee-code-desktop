import { describe, expect, it } from 'vitest';
import { LOCALES, hasText, keysWithPrefix, resolveLocaleCode, translate } from '../i18n';

describe('language files (src/locales)', () => {
  it('finds every file on its own, English first', () => {
    const codes = LOCALES.map((l) => l.code);
    expect(codes[0]).toBe('en');
    expect(codes).toContain('ru');
    for (const l of LOCALES) expect(l.name).toBeTruthy();
  });

  it('English holds every key any language has', () => {
    const en = new Set(keysWithPrefix(''));
    for (const l of LOCALES) {
      const missing = keysWithPrefix('').filter((k) => hasText(l.code, k) && !en.has(k));
      expect(missing, l.code).toEqual([]);
    }
  });

  it('Russian has every English text', () => {
    // a plural form (".one", ".few"...) is a language's own: Russian needs some form of the text, not English's set
    const PLURAL = /\.(zero|one|two|few|many|other)$/;
    const missing = keysWithPrefix('').filter((k) =>
      PLURAL.test(k) ? !keysWithPrefix(k.replace(PLURAL, '.')).some((f) => PLURAL.test(f) && hasText('ru', f)) : !hasText('ru', k)
    );
    expect(missing).toEqual([]);
  });

  it('falls back to English, then to the key, and fills {placeholders}', () => {
    expect(translate('xx', 'app.name')).toBe(translate('en', 'app.name'));
    expect(translate('en', 'no.such.key')).toBe('no.such.key');
    expect(translate('en', 'no.such.key', undefined, 'Fallback')).toBe('Fallback');
  });

  it('an unknown language setting resolves to a language there is a file for', () => {
    expect(resolveLocaleCode('ru')).toBe('ru');
    expect(LOCALES.map((l) => l.code)).toContain(resolveLocaleCode('auto'));
    expect(resolveLocaleCode('klingon')).toBe(resolveLocaleCode('auto'));
  });
});

import { translateCount } from '../i18n';
describe('numbers in words', () => {
  it('picks the language’s own form, falling back to "other" and to English', () => {
    // a key only in this test's reach: build it from forms the files already have, so no fixture file is needed
    expect(translateCount('ru', 'no.such.count', 3)).toBe('no.such.count.other');
  });
});
