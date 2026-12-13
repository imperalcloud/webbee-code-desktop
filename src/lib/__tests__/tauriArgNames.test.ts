import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The app and the Rust side name a command's arguments the same way (owner 12-13: "Not sent to the background:
 * command jobs_release missing required key reqId" - the app sent req_id, the command waited for camelCase; money
 * approvals and the tray's sign-out had the same hole). A command without rename_all = "snake_case" takes camelCase
 * keys; the app sends snake_case everywhere - so every command whose argument has two words must say snake_case.
 */
const ROOT = join(__dirname, '..', '..', '..');

function files(dir: string, ext: RegExp): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (name === 'node_modules' || name === '__tests__' || name === 'target') continue;
    if (statSync(p).isDirectory()) out.push(...files(p, ext));
    else if (ext.test(name)) out.push(p);
  }
  return out;
}

describe('Tauri command arguments', () => {
  it('every command with a two-word argument takes the snake_case keys the app sends', () => {
    const wrong: string[] = [];
    const commands = new Map<string, { snake: boolean; params: string[] }>();
    for (const f of files(join(ROOT, 'src-tauri', 'src'), /\.rs$/)) {
      const s = readFileSync(f, 'utf8');
      const re = /#\[tauri::command(\([^)]*\))?\]\s*pub (?:async )?fn (\w+)\s*(?:<[^>]*>)?\(([^)]*)\)/g;
      for (let m = re.exec(s); m; m = re.exec(s)) {
        const params = m[3]
          .split(',')
          .filter((p) => p.includes(':'))
          .map((p) => p.split(':')[0].replace(/^\s*mut\s+/, '').trim());
        commands.set(m[2], { snake: (m[1] || '').includes('snake_case'), params });
      }
    }
    for (const [name, c] of commands) {
      if (!c.snake && c.params.some((p) => p.includes('_') && !p.startsWith('_'))) {
        wrong.push(`${name}(${c.params.join(', ')})`);
      }
    }
    expect(wrong).toEqual([]);
    expect(commands.size).toBeGreaterThan(100);
  });
});
