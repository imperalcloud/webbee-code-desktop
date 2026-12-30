import { describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

function collectSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === '__tests__' || entry.name === 'node_modules') continue;
      out.push(...collectSourceFiles(full));
    } else if (/\.(ts|tsx|css)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

describe('100% native system scrolling contract (no Lenis or synthetic scroll effects)', () => {
  const repoRoot = join(__dirname, '..', '..', '..');
  const srcRoot = join(repoRoot, 'src');

  it('does not depend on lenis in package.json or ship useLenisScroll', () => {
    const pkg = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    expect(pkg.dependencies?.lenis).toBeUndefined();
    expect(pkg.devDependencies?.lenis).toBeUndefined();
    expect(existsSync(join(srcRoot, 'lib', 'useLenisScroll.ts'))).toBe(false);
  });

  it('contains zero Lenis or CSS scroll-behavior: smooth overrides across src/', () => {
    const files = collectSourceFiles(srcRoot);
    const violations: string[] = [];
    for (const file of files) {
      const content = readFileSync(file, 'utf8');
      if (/\buseLenisScroll\b|from\s+['"]lenis['"]|new\s+Lenis\b/.test(content)) {
        violations.push(`${file}: Lenis reference`);
      }
      if (/scroll-behavior\s*:\s*smooth/i.test(content)) {
        violations.push(`${file}: CSS scroll-behavior: smooth`);
      }
    }
    expect(violations).toEqual([]);
  });

  it('does not force synthetic WebKitGTK smooth scrolling in Rust gpu_profile.rs', () => {
    const gpuProfileRs = readFileSync(
      join(repoRoot, 'src-tauri', 'src', 'gpu_profile.rs'),
      'utf8'
    );
    expect(gpuProfileRs).not.toContain('set_enable_smooth_scrolling(true)');
  });
});

describe('marathon activity section CSS framing & independent scroll', () => {
  const css = readFileSync(join(__dirname, '..', '..', 'styles', 'workspace-4173.css'), 'utf8');

  it('frames codex-activity-group with design tokens and isolates codex-activity-body scroll', () => {
    expect(css).toContain('[data-testid="codex-activity-group"]');
    expect(css).toContain('[data-testid="codex-activity-body"]');
    expect(css).toContain('overscroll-behavior: contain;');
  });
});
