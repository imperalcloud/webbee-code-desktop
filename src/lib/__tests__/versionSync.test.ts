import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// The app shows one version everywhere (menu bar, Start key, updater): the three places that set it must agree.
describe('one version in package.json, tauri.conf.json and Cargo.toml', () => {
  it('all three are equal', () => {
    const root = resolve(__dirname, '../../..');
    const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')).version;
    const conf = JSON.parse(readFileSync(resolve(root, 'src-tauri/tauri.conf.json'), 'utf8')).version;
    const cargo = /^version\s*=\s*"([^"]+)"/m.exec(readFileSync(resolve(root, 'src-tauri/Cargo.toml'), 'utf8'))?.[1];
    expect(conf).toBe(pkg);
    expect(cargo).toBe(pkg);
  });
});
