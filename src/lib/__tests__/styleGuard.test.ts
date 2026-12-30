import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

/**
 * Every look of the desktop lives in one place (owner 12-16: "the styles of the whole desktop must be fully unified
 * and centralised, without exception"). A component carries layout, spacing, the type scale and the ink roles
 * (text-body, text-muted, text-primary, ...); its fill, border colour, radius, shadow and every arbitrary value come
 * from a named class: the kit's (surface, surface-overlay, control-base, button-*, menu-pad, pill-shape, ...) or the
 * desktop's own in src/styles/index.css until the kit has it.
 *
 * The desktop is moving there file by file: each file may hold at most the look classes it holds in
 * styleGuard.baseline.json, and the number only goes down. A new file starts at zero. When a file shrinks, write its
 * new number into the baseline (or run this test with UPDATE_STYLE_BASELINE=1).
 */
const ROOT = join(__dirname, '..', '..', '..');
const BASELINE = join(__dirname, 'styleGuard.baseline.json');

/** a class that draws a look of its own, whatever variant (hover:, sm:, ...) it sits behind */
const LOOK =
  /^(?:[a-z0-9-]+:)*!?(?:bg-|rounded|shadow|ring-(?!0$|1$|2$|inset$|offset)|accent-|from-|via-|to-|border-(?:hair|primary|danger|success|warning|info|transparent|subtle|default|strong|app|panel|card|surface|white|black|gray|zinc|slate|neutral|current|\[))|\[/;

const CLASS_STRING = /(?:className=|\? |: |\+ |\(|, )(?:"([^"]*)"|'([^']*)'|`([^`]*)`)/g;

function files(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (name === '__tests__' || name === 'locales') continue;
    if (statSync(p).isDirectory()) out.push(...files(p));
    else if (/\.tsx$/.test(name)) out.push(p);
  }
  return out;
}

export function lookClasses(source: string): string[] {
  const found: string[] = [];
  for (const m of source.matchAll(CLASS_STRING)) {
    const text = (m[1] ?? m[2] ?? m[3] ?? '').replace(/\$\{[^}]*\}/g, ' ');
    // only strings that read as class lists: a sentence or a path is not one
    if (!/^[\w\s:/.[\]()%#!,-]*$/.test(text) || !/[a-z]-/.test(text)) continue;
    for (const token of text.split(/\s+/)) if (token && LOOK.test(token)) found.push(token);
  }
  return found;
}

function measure(): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const f of files(join(ROOT, 'src')).sort()) {
    const n = lookClasses(readFileSync(f, 'utf8')).length;
    if (n > 0) counts[relative(ROOT, f).split('\\').join('/')] = n; // one key on every system: Windows gives back-slashes
  }
  return counts;
}

describe('one place for every look', () => {
  it('a component never adds a fill, border colour, radius, shadow or arbitrary value of its own', () => {
    const now = measure();
    if (process.env.UPDATE_STYLE_BASELINE === '1') {
      writeFileSync(BASELINE, JSON.stringify(now, null, 2) + '\n');
    }
    const base: Record<string, number> = JSON.parse(readFileSync(BASELINE, 'utf8'));
    const grew = Object.entries(now)
      .filter(([f, n]) => n > (base[f] ?? 0))
      .map(([f, n]) => `${f}: ${n} (allowed ${base[f] ?? 0})`);
    expect(grew, 'move the look into a named class in src/styles/index.css or use the kit\'s').toEqual([]);
  });

  it('the baseline only records what is still there', () => {
    const now = measure();
    const base: Record<string, number> = JSON.parse(readFileSync(BASELINE, 'utf8'));
    const stale = Object.entries(base)
      .filter(([f, n]) => (now[f] ?? 0) < n)
      .map(([f, n]) => `${f}: ${now[f] ?? 0} now, baseline ${n} - lower it`);
    expect(stale).toEqual([]);
  });

  it('recognises a look class and leaves layout and ink alone', () => {
    expect(lookClasses('<div className="flex gap-2 px-3 text-muted text-xs bg-app rounded-xl border border-hair hover:bg-card w-[320px]" />'))
      .toEqual(['bg-app', 'rounded-xl', 'border-hair', 'hover:bg-card', 'w-[320px]']);
    expect(lookClasses('<div className="surface-overlay menu-pad flex flex-col text-body" />')).toEqual([]);
  });
});

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (name === '__tests__' || name === 'locales') continue;
    if (statSync(p).isDirectory()) out.push(...sourceFiles(p));
    else if (/\.(ts|tsx)$/.test(name)) out.push(p);
  }
  return out;
}

describe('UI Kit & CSS unification invariants (Wave 1)', () => {
  const CANONICAL_HOST_SLOTS = [
    'desktop.header_bar',
    'desktop.main_surface',
    'desktop.nav_rail',
    'desktop.right_dock',
  ];

  it('never registers local overrides for standard D* components via registerComponent (only the 4 desktop.* host slots)', () => {
    const filesUsingRegister: string[] = [];

    for (const f of sourceFiles(join(ROOT, 'src')).sort()) {
      const content = readFileSync(f, 'utf8');
      if (/\bregisterComponent\s*\(/.test(content)) {
        filesUsingRegister.push(relative(ROOT, f).split('\\').join('/'));
      }
    }

    // Only DesktopShellSlots.tsx may call registerComponent in the entire app
    expect(
      filesUsingRegister,
      'Standard D* components from @imperal/ui-kit must NEVER be overridden locally via registerComponent'
    ).toEqual(['src/components/DesktopShellSlots.tsx']);

    const slotsSrc = readFileSync(join(ROOT, 'src', 'components', 'DesktopShellSlots.tsx'), 'utf8');
    // Exactly one registerComponent(...) call site (the canonical loop over `entries`)
    const callMatches = [...slotsSrc.matchAll(/\bregisterComponent\s*\(\s*([^,\s)]+)/g)];
    expect(callMatches.map((m) => m[1])).toEqual(['name']);

    // Extract the tuple keys from `const entries: Array<[string, UIComponent]> = [...]`
    const entriesBlock = slotsSrc.match(/const\s+entries\s*:[^=]+=\s*\[([\s\S]*?)\];/);
    expect(entriesBlock, 'DesktopShellSlots.tsx must declare the canonical entries table').not.toBeNull();
    const slotNames = [...(entriesBlock?.[1] ?? '').matchAll(/\[\s*['"]([^'"]+)['"]\s*,/g)].map((m) => m[1]);

    const nonHost = slotNames.filter((name) => !CANONICAL_HOST_SLOTS.includes(name));
    expect(
      nonHost,
      'Only the 4 canonical desktop.* host slots may be registered; never override standard D* components'
    ).toEqual([]);
    expect(slotNames.slice().sort()).toEqual(CANONICAL_HOST_SLOTS);
  });

  it('uses only valid, existing @source paths and canonical @imperal token/ui-kit imports in src/styles/index.css', () => {
    const indexCssPath = join(ROOT, 'src', 'styles', 'index.css');
    const css = readFileSync(indexCssPath, 'utf8');

    expect(css).not.toContain('design-system-preview');
    expect(css).toContain('@import "@imperal/design-tokens/index.css";');
    expect(css).toContain('@import "@imperal/ui-kit/styles.css" layer(uikit);');
    expect(css).toContain('@import "@imperal/ui-kit/workspace.css" layer(uikit);');
    expect(css).toContain('@source "../../node_modules/@imperal/ui-kit/dist";');

    const sourceDirs = [...css.matchAll(/@source\s+["']([^"']+)["']\s*;/g)].map((m) => m[1]);
    expect(sourceDirs.length).toBeGreaterThan(0);
    const missing = sourceDirs.filter((rel) => !existsSync(resolve(dirname(indexCssPath), rel)));
    expect(missing, 'Every @source path in src/styles/index.css must resolve to an existing directory').toEqual([]);

    const indexHtml = readFileSync(join(ROOT, 'index.html'), 'utf8');
    expect(indexHtml).toMatch(/<body[^>]*class=["'][^"']*\bimperal-ui\b[^"']*["']/);
  });
});
