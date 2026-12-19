import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC_ROOT = path.resolve(__dirname, '..', '..');

function walkTsFiles(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === '__tests__' || entry.name === 'node_modules') continue;
      walkTsFiles(full, out);
    } else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\.(ts|tsx)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

function stripLineComment(line: string): string {
  let inSingle = false;
  let inDouble = false;
  let inBacktick = false;
  let escaped = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (c === '\\') {
      escaped = true;
      continue;
    }
    if (!inDouble && !inBacktick && c === "'") inSingle = !inSingle;
    else if (!inSingle && !inBacktick && c === '"') inDouble = !inDouble;
    else if (!inSingle && !inDouble && c === '`') inBacktick = !inBacktick;
    else if (!inSingle && !inDouble && !inBacktick && c === '/' && line[i + 1] === '/') {
      return line.slice(0, i);
    }
  }
  return line;
}

describe('Single Token Holder & Single Request Path (TypeScript window)', () => {
  const files = walkTsFiles(SRC_ROOT).sort();

  it('never attaches Authorization Bearer headers in TypeScript production code', () => {
    const violations: string[] = [];
    for (const file of files) {
      const rel = path.relative(SRC_ROOT, file).replace(/\\/g, '/');
      const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
      lines.forEach((raw, idx) => {
        const code = stripLineComment(raw);
        if (/\bBearer\s/.test(code) || /['"]Authorization['"]/.test(code)) {
          violations.push(`${rel}:${idx + 1}: ${code.trim()}`);
        }
      });
    }
    expect(
      violations,
      `TypeScript window must never attach Authorization/Bearer headers — Rust gateway.rs is the single path:\n${violations.join('\n')}`
    ).toEqual([]);
  });

  it('never holds a cached copy of the JWT token or calls setToken/getToken/refresh_stored_credentials in TypeScript production code', () => {
    const violations: string[] = [];
    const forbidden = [
      { tag: 'cached-token', re: /\bprivate\s+token\s*:/ },
      { tag: 'this-token', re: /\bthis\.token\b/ },
      { tag: 'this-accessToken', re: /\bthis\.accessToken\b/ },
      { tag: 'setToken', re: /\bsetToken\s*\(/ },
      { tag: 'getToken', re: /\bgetToken\s*\(/ },
      { tag: 'direct-refresh', re: /['"]refresh_stored_credentials['"]/ },
      { tag: 'raw-get-credentials', re: /['"]get_credentials['"]/ },
      { tag: 'dead-check-auth-status', re: /['"]check_auth_status['"]/ },
      { tag: 'ts-refresh-token', re: /\brefreshToken\s*\(/ },
      { tag: 'ts-jwt-decode', re: /\b(?:tokenKind|tokenSubject)\s*\(/ },
    ];
    for (const file of files) {
      const rel = path.relative(SRC_ROOT, file).replace(/\\/g, '/');
      const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
      lines.forEach((raw, idx) => {
        const code = stripLineComment(raw);
        for (const { tag, re } of forbidden) {
          if (re.test(code)) {
            violations.push(`[${tag}] ${rel}:${idx + 1}: ${code.trim()}`);
          }
        }
      });
    }
    expect(
      violations,
      `TypeScript window must not hold a copy of the JWT token — Rust keychain.rs is the single holder:\n${violations.join('\n')}`
    ).toEqual([]);
  });

  it('enforces single config source (imperalConfig.ts) with no hardcoded Imperal URLs, host checks, or app versions', () => {
    const violations: string[] = [];
    const forbidden = [
      { tag: 'hardcoded-gateway-url', re: /['"]https:\/\/auth\.imperal\.io['"]/ },
      { tag: 'hardcoded-panel-url', re: /['"]https:\/\/panel\.imperal\.io['"]/ },
      { tag: 'duplicated-imperal-host-check', re: /\.endsWith\(\s*['"]\.imperal\.io['"]\s*\)/ },
      { tag: 'duplicated-loopback-check', re: /===\s*['"]127\.0\.0\.1['"]\s*\|\|\s*[^;]*===\s*['"]localhost['"]/ },
      { tag: 'hardcoded-app-version', re: /\b(?:current_version|available_version)\s*:\s*['"]0\.\d+\.\d+['"]/ },
    ];
    for (const file of files) {
      const rel = path.relative(SRC_ROOT, file).replace(/\\/g, '/');
      if (rel === 'lib/imperalConfig.ts') continue;
      const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
      lines.forEach((raw, idx) => {
        const code = stripLineComment(raw);
        for (const { tag, re } of forbidden) {
          if (re.test(code)) {
            violations.push(`[${tag}] ${rel}:${idx + 1}: ${code.trim()}`);
          }
        }
      });
    }
    expect(
      violations,
      `TypeScript production files must import URLs, host checks, and app version from src/lib/imperalConfig.ts:\n${violations.join('\n')}`
    ).toEqual([]);
  });
});
