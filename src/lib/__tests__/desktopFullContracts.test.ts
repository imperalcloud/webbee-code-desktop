import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const REPO_ROOT = path.resolve(__dirname, '../../..');
const SRC_DIR = path.join(REPO_ROOT, 'src');
const TAURI_SRC_DIR = path.join(REPO_ROOT, 'src-tauri/src');
const SNAPSHOT_PATH = path.join(REPO_ROOT, 'contracts/gateway-contracts.snapshot.json');

function walkFiles(dir: string, exts: string[]): string[] {
  const results: string[] = [];
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules' || entry.name === '__tests__') {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full, exts));
    } else if (exts.some((ext) => entry.name.endsWith(ext))) {
      results.push(full);
    }
  }
  return results.sort();
}

function extractRustRegisteredCommands(libRs: string): Set<string> {
  const registered = new Set<string>();
  const blockRe = /tauri::generate_handler!\[([\s\S]*?)\]/g;
  let blockMatch: RegExpExecArray | null;
  while ((blockMatch = blockRe.exec(libRs)) !== null) {
    const body = blockMatch[1];
    for (const rawLine of body.split('\n')) {
      const noComment = rawLine.replace(/\/\/.*$/, '').trim().replace(/,$/, '');
      if (!noComment || noComment.startsWith('#[')) continue;
      const parts = noComment.split('::');
      const cmdName = parts[parts.length - 1]?.trim();
      if (cmdName && /^[a-z0-9_]+$/.test(cmdName)) {
        registered.add(cmdName);
      }
    }
  }
  return registered;
}

function extractRustEmittedEvents(rustFiles: string[]): Set<string> {
  const events = new Set<string>();
  const patterns = [
    /\.emit\(\s*"([^"]+)"/g,
    /\.emit_to\([^,]+,\s*"([^"]+)"/g,
    /\.emit_str\(\s*"([^"]+)"/g,
    /open_tray_popover_in_app\([^,]+,\s*"([^"]+)"/g,
    /if\s+[^?]+\{\s*"([^"]+)"\s*\}\s*else\s*\{\s*"([^"]+)"\s*\}/g,
  ];
  for (const file of rustFiles) {
    const content = fs.readFileSync(file, 'utf8');
    for (const re of patterns) {
      re.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = re.exec(content)) !== null) {
        for (let i = 1; i < m.length; i += 1) {
          if (m[i]) events.add(m[i]);
        }
      }
    }
    // Also capture const event names defined for emit_* / hub / agent / realtime streams
    const constRe = /const\s+[A-Z0-9_]*EVENT[A-Z0-9_]*\s*:\s*&str\s*=\s*"([^"]+)"/g;
    let cm: RegExpExecArray | null;
    while ((cm = constRe.exec(content)) !== null) {
      if (cm[1]) events.add(cm[1]);
    }
    // Capture string literals passed to emit helpers like `emit_event(app, "name", ...)`
    const helperRe = /emit_[a-z_]+\([^,]+,\s*"([a-z0-9:_-]+)"/g;
    let hm: RegExpExecArray | null;
    while ((hm = helperRe.exec(content)) !== null) {
      if (hm[1]) events.add(hm[1]);
    }
  }
  return events;
}

describe('Desktop 100% Full-Surface Contract Gate', () => {
  it('verifies every frontend invokeCommand() is registered in src-tauri/src/lib.rs generate_handler!', () => {
    const libRs = fs.readFileSync(path.join(TAURI_SRC_DIR, 'lib.rs'), 'utf8');
    const registered = extractRustRegisteredCommands(libRs);
    expect(registered.size).toBeGreaterThanOrEqual(150);

    const tsFiles = walkFiles(SRC_DIR, ['.ts', '.tsx']);
    const missing: string[] = [];
    const checked = new Set<string>();
    const invokeRe = /\binvokeCommand(?:<[^>]*>)?\(\s*['"]([a-z0-9_]+)['"]/g;

    for (const file of tsFiles) {
      const content = fs.readFileSync(file, 'utf8');
      const rel = path.relative(REPO_ROOT, file);
      let m: RegExpExecArray | null;
      while ((m = invokeRe.exec(content)) !== null) {
        const cmd = m[1];
        checked.add(cmd);
        if (!registered.has(cmd)) {
          missing.push(`${rel} -> ${cmd}`);
        }
      }
    }

    expect(checked.size).toBeGreaterThanOrEqual(140);
    expect(missing, `Frontend invokes unregistered Tauri commands:\n${missing.join('\n')}`).toEqual([]);
  });

  it('verifies every frontend listenEvent() matches a real Rust emitter in src-tauri/src', () => {
    const rustFiles = walkFiles(TAURI_SRC_DIR, ['.rs']);
    const rustEvents = extractRustEmittedEvents(rustFiles);
    // Built-in Tauri runtime events emitted by Tauri itself
    rustEvents.add('tauri://close-requested');
    rustEvents.add('tauri://focus');
    rustEvents.add('tauri://blur');

    const tsFiles = walkFiles(SRC_DIR, ['.ts', '.tsx']);
    const unmatched: string[] = [];
    const checked = new Set<string>();
    const listenRe = /\blistenEvent(?:<[^>]*>)?\(\s*['"]([^'"]+)['"]/g;

    for (const file of tsFiles) {
      const content = fs.readFileSync(file, 'utf8');
      const rel = path.relative(REPO_ROOT, file);
      let m: RegExpExecArray | null;
      while ((m = listenRe.exec(content)) !== null) {
        const ev = m[1];
        checked.add(ev);
        if (!rustEvents.has(ev)) {
          unmatched.push(`${rel} -> ${ev}`);
        }
      }
    }

    expect(checked.size).toBeGreaterThanOrEqual(30);
    expect(
      unmatched,
      `Frontend listenEvent() names not emitted anywhere in Rust:\n${unmatched.join('\n')}`
    ).toEqual([]);
  });

  it('verifies 100% SQLite Local-First schema tables & local_db_* Tauri bridge parity', () => {
    const localDbRs = fs.readFileSync(path.join(TAURI_SRC_DIR, 'local_db.rs'), 'utf8');
    const libRs = fs.readFileSync(path.join(TAURI_SRC_DIR, 'lib.rs'), 'utf8');
    const localDbTs = fs.readFileSync(path.join(SRC_DIR, 'lib/localDb.ts'), 'utf8');
    const registered = extractRustRegisteredCommands(libRs);

    const requiredTables = [
      'conversations',
      'messages',
      'outbox',
      'projects',
      'shared_with_me',
      'agents',
      'files_meta',
      'apps_cache',
      'sync_cursors',
    ];
    for (const table of requiredTables) {
      expect(
        localDbRs.includes(`CREATE TABLE IF NOT EXISTS ${table}`),
        `Missing canonical Local-First SQLite table "${table}" in src-tauri/src/local_db.rs`
      ).toBe(true);
    }

    const tsCmds = new Set<string>();
    const cmdRe = /['"](local_db_[a-z0-9_]+)['"]/g;
    let m: RegExpExecArray | null;
    while ((m = cmdRe.exec(localDbTs)) !== null) {
      tsCmds.add(m[1]);
    }
    expect(tsCmds.size).toBeGreaterThanOrEqual(30);
    for (const cmd of tsCmds) {
      expect(
        registered.has(cmd),
        `SQLite bridge command "${cmd}" used in localDb.ts is missing from lib.rs generate_handler!`
      ).toBe(true);
    }
  });

  it('verifies critical gateway routes for steering, bell sync, live sessions, delta sync & scoped deletion in snapshot', () => {
    const snapshot = JSON.parse(fs.readFileSync(SNAPSHOT_PATH, 'utf8')) as {
      schemaVersion: number;
      routes: Record<string, { methods?: string[] }>;
    };
    expect(snapshot.schemaVersion).toBe(2);

    const required: Array<[string, string[]]> = [
      ['/v1/conversations/{param}/control', ['POST']],
      ['/v1/conversations/{param}/steer', ['POST']],
      ['/v1/conversations/{param}/messages', ['GET']],
      ['/v1/conversations/{param}/events', ['GET']],
      ['/v1/conversations/{param}', ['DELETE', 'PATCH']],
      ['/v1/chat/projects/{param}', ['DELETE', 'PATCH']],
      ['/v1/me/notifications', ['GET']],
      ['/v1/me/notifications/seen', ['POST']],
      ['/v1/agents/live-sessions', ['GET']],
      ['/v1/agent/sessions/{param}/drop', ['POST']],
      ['/v1/events/stream', ['GET']],
    ];

    for (const [routePath, expectedMethods] of required) {
      const entry = snapshot.routes[routePath];
      expect(entry, `Missing canonical gateway route in snapshot: ${routePath}`).toBeDefined();
      for (const method of expectedMethods) {
        expect(
          entry?.methods || [],
          `Route ${routePath} missing HTTP method ${method}`
        ).toContain(method);
      }
    }
  });

  it('verifies package.json, tauri.conf.json, Cargo.toml version sync and tagged @imperal/* packages', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')) as {
      version: string;
      dependencies: Record<string, string>;
    };
    const tauriConf = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, 'src-tauri/tauri.conf.json'), 'utf8')
    ) as { version: string };
    const cargoToml = fs.readFileSync(path.join(REPO_ROOT, 'src-tauri/Cargo.toml'), 'utf8');
    const cargoVersionMatch = cargoToml.match(/^version\s*=\s*"([^"]+)"/m);

    expect(pkg.version).toBeTruthy();
    expect(tauriConf.version).toBe(pkg.version);
    expect(cargoVersionMatch?.[1]).toBe(pkg.version);

    // @imperal/ui-kit and @imperal/design-tokens must stay pinned to explicit semver tags
    expect(pkg.dependencies['@imperal/ui-kit']).toMatch(/#v\d+\.\d+\.\d+$/);
    expect(pkg.dependencies['@imperal/design-tokens']).toMatch(/#v\d+\.\d+\.\d+$/);
  });
});
