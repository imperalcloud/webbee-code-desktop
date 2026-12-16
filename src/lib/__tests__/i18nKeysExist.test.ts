import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { hasText, keysWithPrefix } from '../i18n';

/**
 * Every text the code asks for by a fixed key is in the English file, the fallback of every language (owner 12-16:
 * the home showed "hiveHome.good_morning" - the key itself - because the four greetings were never written down).
 * A plural family (key.one / key.other) counts as present; a key built at run time (`a.${b}`) is not checked here.
 */
const SRC = join(__dirname, '..', '..');
/** any quoted 'section.key' whose section is one of the language files' sections - a key may sit in a ternary */
const QUOTED = /'([a-zA-Z]\w*)\.([a-zA-Z_][\w.]*)'/g;
/** strings shaped like a key that are not texts: a remembered section's id, a cloud tool's name */
const NOT_TEXT = new Set(['agents.links', 'verification.list_pending']);
const SECTIONS = new Set(keysWithPrefix('').map((k) => k.split('.')[0]));

function files(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (name === '__tests__' || name === 'locales') continue;
    if (statSync(p).isDirectory()) out.push(...files(p));
    else if (/\.(ts|tsx)$/.test(name)) out.push(p);
  }
  return out;
}

describe('translation keys', () => {
  it('every key the code asks for by name is written in English', () => {
    const missing: string[] = [];
    for (const f of files(SRC)) {
      const code = readFileSync(f, 'utf8')
        .split('\n')
        .filter((line) => !/^\s*(\*|\/\/)/.test(line))
        .join('\n');
      for (const m of code.matchAll(QUOTED)) {
        if (!SECTIONS.has(m[1]) || m[2].endsWith('.')) continue;
        const key = `${m[1]}.${m[2]}`;
        if (NOT_TEXT.has(key)) continue;
        if (hasText('en', key) || keysWithPrefix(`${key}.`).length > 0) continue;
        missing.push(`${relative(SRC, f)}: ${key}`);
      }
    }
    expect(missing).toEqual([]);
  });
});
