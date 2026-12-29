import { describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/app', () => ({ getVersion: vi.fn(async () => '0.2.4') }));

import { applyGpuProfileToDocument, osFromUserAgent, pairingClientInfo } from '../deviceInfo';

describe('pairing client info (device pairing step 1)', () => {
  it('names the OS and the kind from the user agent, never a frozen version', () => {
    // WKWebView freezes "Mac OS X 10_15_7" on every macOS 11+: the number is dropped, the OS gives the real one
    expect(osFromUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15')).toEqual({
      kind: 'desktop', os_name: 'macOS',
    });
    expect(osFromUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_14_6) AppleWebKit/605.1.15')).toEqual({
      kind: 'desktop', os_name: 'macOS', os_version: '10.14',
    });
    // "Windows NT 10.0" is Windows 10 and 11 alike: no version from the user agent
    expect(osFromUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64)')).toEqual({
      kind: 'desktop', os_name: 'Windows',
    });
    expect(osFromUserAgent('Mozilla/5.0 (X11; Linux x86_64)')).toEqual({ kind: 'desktop', os_name: 'Linux' });
    expect(osFromUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 19_2 like Mac OS X)')).toEqual({
      kind: 'ios', os_name: 'iOS', os_version: '19.2',
    });
    expect(osFromUserAgent('something else')).toEqual({ kind: 'desktop' });
  });

  it('the request carries the kind and the app version, nothing guessed', async () => {
    const info = await pairingClientInfo();
    expect(info.client_kind === 'desktop' || info.client_kind === 'ios').toBe(true);
    expect(info.app_version).toBe('0.2.4');
    expect(Object.values(info).every((v) => v !== undefined && v !== '')).toBe(true);
  });

  it('applies and clears data-gpu-* root attributes for Radeon/NVIDIA GPU profiles', () => {
    const attrs = new Map<string, string>();
    const fakeDoc = {
      documentElement: {
        setAttribute: (k: string, v: string) => {
          attrs.set(k, v);
        },
        removeAttribute: (k: string) => {
          attrs.delete(k);
        },
      } as unknown as HTMLElement,
    };

    applyGpuProfileToDocument(
      {
        vendor: 'amd',
        mode: 'safe-compositing',
        reduced_effects: true,
        backend: 'webkitgtk',
      },
      fakeDoc
    );
    expect(attrs.get('data-gpu-vendor')).toBe('amd');
    expect(attrs.get('data-gpu-mode')).toBe('safe-compositing');
    expect(attrs.get('data-gpu-backend')).toBe('webkitgtk');
    expect(attrs.get('data-gpu-reduced-effects')).toBe('true');

    applyGpuProfileToDocument(
      {
        vendor: 'nvidia',
        mode: 'hardware',
        reduced_effects: false,
        backend: 'webview2',
      },
      fakeDoc
    );
    expect(attrs.get('data-gpu-vendor')).toBe('nvidia');
    expect(attrs.get('data-gpu-mode')).toBe('hardware');
    expect(attrs.get('data-gpu-backend')).toBe('webview2');
    expect(attrs.has('data-gpu-reduced-effects')).toBe(false);
  });
});
