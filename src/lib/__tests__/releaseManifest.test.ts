import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { buildReleaseManifest, normalizeVersion } from '../../../scripts/generate-release-manifest.mjs';

describe('generate-release-manifest', () => {
  it('generates latest.json and SHA256SUMS for all portable artifacts', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'webbee-release-test-'));
    try {
      const files: Record<string, string> = {
        'Webbee-Desktop-windows-x86_64-portable.exe': 'fake-win-exe-binary',
        'Webbee-Desktop-windows-x86_64-setup.exe': 'fake-win-nsis-installer',
        'Webbee-Desktop-windows-x86_64.msi': 'fake-win-msi-installer',
        'Webbee-Desktop-darwin-aarch64.app.tar.gz': 'fake-macos-arm64-tarball',
        'Webbee-Desktop-darwin-aarch64.dmg': 'fake-macos-arm64-dmg',
        'Webbee-Desktop-darwin-x86_64.app.tar.gz': 'fake-macos-x64-tarball',
        'Webbee-Desktop-darwin-x86_64.dmg': 'fake-macos-x64-dmg',
        'Webbee-Desktop-linux-x86_64.AppImage': 'fake-linux-appimage-binary',
        'Webbee-Desktop-linux-x86_64.deb': 'fake-linux-deb-installer',
        'Webbee-Desktop-linux-x86_64.rpm': 'fake-linux-rpm-installer',
      };
      for (const [name, content] of Object.entries(files)) {
        fs.writeFileSync(path.join(tmpDir, name), content, 'utf8');
      }

      const { manifest, checksumsText } = buildReleaseManifest({
        version: 'v0.2.1',
        tag: 'v0.2.1',
        repo: 'imperalcloud/webbee-code-desktop',
        artifactsDir: tmpDir,
        notes: 'Portable and installer test release',
        requirePlatforms: ['windows-x86_64', 'darwin-aarch64', 'darwin-x86_64', 'linux-x86_64'],
        requireInstallers: [
          'windows-x86_64-nsis',
          'windows-x86_64-msi',
          'darwin-aarch64-dmg',
          'darwin-x86_64-dmg',
          'linux-x86_64-deb',
          'linux-x86_64-rpm',
        ],
      });

      expect(manifest.version).toBe('0.2.1');
      expect(manifest.notes).toBe('Portable and installer test release');
      expect(Object.keys(manifest.platforms)).toEqual([
        'windows-x86_64',
        'darwin-aarch64',
        'darwin-x86_64',
        'linux-x86_64',
      ]);
      expect(Object.keys(manifest.installers || {})).toEqual([
        'windows-x86_64-nsis',
        'windows-x86_64-msi',
        'darwin-aarch64-dmg',
        'darwin-x86_64-dmg',
        'linux-x86_64-deb',
        'linux-x86_64-rpm',
      ]);

      const expectedWinHash = crypto
        .createHash('sha256')
        .update('fake-win-exe-binary')
        .digest('hex');
      const expectedDmgHash = crypto
        .createHash('sha256')
        .update('fake-macos-arm64-dmg')
        .digest('hex');
      expect(manifest.platforms['windows-x86_64']).toEqual({
        url: 'https://github.com/imperalcloud/webbee-code-desktop/releases/download/v0.2.1/Webbee-Desktop-windows-x86_64-portable.exe',
        sha256: expectedWinHash,
        size: Buffer.byteLength('fake-win-exe-binary'),
      });
      expect(manifest.installers?.['darwin-aarch64-dmg']).toEqual({
        platform: 'darwin-aarch64',
        format: 'dmg',
        url: 'https://github.com/imperalcloud/webbee-code-desktop/releases/download/v0.2.1/Webbee-Desktop-darwin-aarch64.dmg',
        sha256: expectedDmgHash,
        size: Buffer.byteLength('fake-macos-arm64-dmg'),
      });
      expect(checksumsText).toContain(`${expectedWinHash}  Webbee-Desktop-windows-x86_64-portable.exe`);
      expect(checksumsText).toContain(`${expectedDmgHash}  Webbee-Desktop-darwin-aarch64.dmg`);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('rejects any screenshot, image, or log file inside the release artifacts directory', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'webbee-release-guard-'));
    try {
      fs.writeFileSync(path.join(tmpDir, 'Webbee-Desktop-windows-x86_64-portable.exe'), 'exe', 'utf8');
      fs.writeFileSync(path.join(tmpDir, 'desktop-1440-dark-login.png'), 'png', 'utf8');

      expect(() =>
        buildReleaseManifest({
          version: '0.2.1',
          tag: 'v0.2.1',
          artifactsDir: tmpDir,
        }),
      ).toThrow(/Forbidden screenshot\/image\/log artifact/);

      fs.rmSync(path.join(tmpDir, 'desktop-1440-dark-login.png'));
      fs.writeFileSync(path.join(tmpDir, 'desktop-gateway-live-check-1201.log'), 'log', 'utf8');

      expect(() =>
        buildReleaseManifest({
          version: '0.2.1',
          tag: 'v0.2.1',
          artifactsDir: tmpDir,
        }),
      ).toThrow(/Forbidden screenshot\/image\/log artifact/);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('validates SemVer version normalization', () => {
    expect(normalizeVersion('v0.2.0')).toBe('0.2.0');
    expect(normalizeVersion('1.4.0-rc.1')).toBe('1.4.0-rc.1');
    expect(() => normalizeVersion('latest')).toThrow(/Invalid SemVer/);
  });
});
