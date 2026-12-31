import { beforeEach, describe, expect, it } from 'vitest';
import {
  applyDesktopVisualEffects,
  detectVisualEffectsEnvironment,
  EFFECTS_MODE_STORAGE_KEY,
  getSettingsEffectsMode,
  isSoftwareGpuRenderer,
  normalizeVisualEffectsMode,
  readCachedEffectsMode,
  resetVisualEffectsProbeCache,
  resolveVisualEffects,
  withSettingsEffectsMode,
  writeCachedEffectsMode,
} from '../visualEffects';
import { DEFAULT_DESKTOP_SETTINGS } from '../imperalConfig';
import enLocale from '../../locales/en.json';
import ruLocale from '../../locales/ru.json';

function createMockElement() {
  const attrs = new Map<string, string>();
  return {
    attrs,
    setAttribute(name: string, value: string) {
      attrs.set(name, String(value));
    },
    getAttribute(name: string) {
      return attrs.get(name) ?? null;
    },
    removeAttribute(name: string) {
      attrs.delete(name);
    },
  };
}

describe('visualEffects - Disable All Effects & Automatic Weak-PC / No-GPU Detection (#96)', () => {
  beforeEach(() => {
    resetVisualEffectsProbeCache();
    const store = new Map<string, string>();
    (globalThis as unknown as { window: Record<string, unknown> }).window = {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => {
          store.set(k, String(v));
        },
        removeItem: (k: string) => {
          store.delete(k);
        },
      },
    };
  });

  it('normalizes modes safely and defaults to auto', () => {
    expect(normalizeVisualEffectsMode('off')).toBe('off');
    expect(normalizeVisualEffectsMode('on')).toBe('on');
    expect(normalizeVisualEffectsMode('auto')).toBe('auto');
    expect(normalizeVisualEffectsMode('invalid')).toBe('auto');
    expect(normalizeVisualEffectsMode(undefined)).toBe('auto');

    const updated = withSettingsEffectsMode(DEFAULT_DESKTOP_SETTINGS, 'off');
    expect(getSettingsEffectsMode(updated)).toBe('off');
  });

  it('detects software GPU renderers accurately', () => {
    expect(isSoftwareGpuRenderer('Google SwiftShader')).toBe(true);
    expect(isSoftwareGpuRenderer('llvmpipe (LLVM 15.0.7, 256 bits)')).toBe(true);
    expect(isSoftwareGpuRenderer('Microsoft Basic Render Driver')).toBe(true);
    expect(isSoftwareGpuRenderer('Apple Software Renderer')).toBe(true);
    expect(isSoftwareGpuRenderer('Apple M3 Pro')).toBe(false);
    expect(isSoftwareGpuRenderer('NVIDIA GeForce RTX 4080')).toBe(false);
  });

  it('auto mode disables all effects on weak hardware or missing GPU acceleration', () => {
    const noWebgl = resolveVisualEffects('auto', {
      hardwareConcurrency: 8,
      deviceMemory: 16,
      webglAvailable: false,
      reducedMotion: false,
      saveData: false,
    });
    expect(noWebgl.disabled).toBe(true);
    expect(noWebgl.effectiveMode).toBe('off');
    expect(noWebgl.reasons).toContain('no-webgl');

    const softwareGpu = resolveVisualEffects('auto', {
      hardwareConcurrency: 8,
      deviceMemory: 16,
      webglAvailable: true,
      gpuRenderer: 'Google SwiftShader',
      reducedMotion: false,
      saveData: false,
    });
    expect(softwareGpu.disabled).toBe(true);
    expect(softwareGpu.reasons).toContain('software-renderer');

    const weakNativeHost = resolveVisualEffects('auto', {
      cpuCores: 2,
      totalRamMb: 4096,
      webglAvailable: true,
      gpuRenderer: 'Intel UHD Graphics',
      reducedMotion: false,
      saveData: false,
    });
    expect(weakNativeHost.disabled).toBe(true);
    expect(weakNativeHost.reasons).toEqual(expect.arrayContaining(['low-cpu', 'low-memory']));

    const reducedMotion = resolveVisualEffects('auto', {
      hardwareConcurrency: 12,
      deviceMemory: 32,
      webglAvailable: true,
      gpuRenderer: 'Apple M3 Max',
      reducedMotion: true,
      saveData: false,
    });
    expect(reducedMotion.disabled).toBe(true);
    expect(reducedMotion.reasons).toContain('reduced-motion');
  });

  it('auto mode keeps effects enabled on capable hardware with GPU acceleration', () => {
    const capable = detectVisualEffectsEnvironment({
      cpuCores: 10,
      totalRamMb: 16384,
      webglAvailable: true,
      gpuRenderer: 'Apple M2 Pro',
      reducedMotion: false,
      saveData: false,
    });
    expect(capable.lowPower).toBe(false);
    expect(capable.reasons).toEqual([]);

    const resolved = resolveVisualEffects('auto', {
      cpuCores: 10,
      totalRamMb: 16384,
      webglAvailable: true,
      gpuRenderer: 'Apple M2 Pro',
      reducedMotion: false,
      saveData: false,
    });
    expect(resolved.disabled).toBe(false);
    expect(resolved.effectiveMode).toBe('on');
  });

  it('manual off/on overrides hardware detection and writes canonical DOM attributes', () => {
    const mockEl = createMockElement();

    const offRes = applyDesktopVisualEffects('off', {
      target: mockEl as unknown as HTMLElement,
      env: {
        cpuCores: 16,
        totalRamMb: 32768,
        webglAvailable: true,
        gpuRenderer: 'Apple M3 Max',
      },
    });
    expect(offRes.disabled).toBe(true);
    expect(mockEl.getAttribute('data-effects')).toBe('off');
    expect(mockEl.getAttribute('data-reduce-effects')).toBe('true');
    expect(mockEl.getAttribute('data-effects-mode')).toBe('off');
    expect(readCachedEffectsMode()).toBe('off');

    const onRes = applyDesktopVisualEffects('on', {
      target: mockEl as unknown as HTMLElement,
      env: {
        cpuCores: 2,
        totalRamMb: 2048,
        webglAvailable: false,
      },
    });
    expect(onRes.disabled).toBe(false);
    expect(mockEl.getAttribute('data-effects')).toBe('on');
    expect(mockEl.getAttribute('data-reduce-effects')).toBeNull();
    expect(mockEl.getAttribute('data-effects-mode')).toBe('on');

    writeCachedEffectsMode('auto');
    expect(window.localStorage.getItem(EFFECTS_MODE_STORAGE_KEY)).toBe('auto');
    expect(readCachedEffectsMode()).toBe('auto');
  });

  it('ships complete EN and RU localization strings without em-dashes', () => {
    const keys = [
      'settings.effects_label',
      'settings.effects_desc',
      'settings.effects_auto',
      'settings.effects_auto_desc',
      'settings.effects_on',
      'settings.effects_on_desc',
      'settings.effects_off',
      'settings.effects_off_desc',
      'settings.effects_active',
      'settings.effects_disabled',
      'settings.effects_auto_disabled',
      'settings.effects_reason_low_cpu',
      'settings.effects_reason_low_memory',
      'settings.effects_reason_no_webgl',
      'settings.effects_reason_software_renderer',
      'settings.effects_reason_reduced_motion',
      'settings.effects_reason_save_data',
    ] as const;

    for (const key of keys) {
      expect(enLocale[key]).toBeTruthy();
      expect(ruLocale[key]).toBeTruthy();
      expect(enLocale[key]).not.toContain('—');
      expect(ruLocale[key]).not.toContain('—');
    }
  });
});
