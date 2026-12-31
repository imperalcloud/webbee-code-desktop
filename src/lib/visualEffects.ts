/**
 * Visual effects controller & automatic weak-hardware / missing-GPU-acceleration detection
 * for Webbee Desktop (#96).
 *
 * Modes:
 * - `'off'`  -> Force-disable ALL visual effects (blur, glow, shadows, animations, transitions, atmosphere).
 * - `'on'`   -> Keep visual effects enabled.
 * - `'auto'` -> Automatically disable ALL visual effects when the machine is weak, lacks WebGL/GPU
 *               acceleration (or uses a software rasterizer), prefers reduced motion, or enables save-data.
 *
 * Applies canonical `@imperal/ui-kit v0.23.0` DOM attributes (`data-effects="off"` and
 * `data-reduce-effects="true"`) on `document.documentElement` (and mirrors on `document.body`).
 */

import {
  applyEffectsMode,
  detectLowPowerHardware,
  type ImperalEffectsMode,
  type LowPowerEnv,
} from '@imperal/ui-kit/provider';
import type { DesktopSettings } from '@imperal/ui-kit/work';

export type VisualEffectsMode = ImperalEffectsMode;

export type VisualEffectsDisableReason =
  | 'user-off'
  | 'reduced-motion'
  | 'save-data'
  | 'low-cpu'
  | 'low-memory'
  | 'no-webgl'
  | 'software-renderer';

export interface VisualEffectsProbeInput extends LowPowerEnv {
  /** Override WebGL availability (true = WebGL context created, false = unavailable). */
  webglAvailable?: boolean;
  /** Override unmasked WebGL renderer string (e.g. "SwiftShader", "llvmpipe", "Apple M3"). */
  gpuRenderer?: string | null;
  /** Optional native host total RAM in MB (from Tauri system info, useful on WebKit/WKWebView). */
  totalRamMb?: number | null;
  /** Optional native host logical CPU cores count (from Tauri system info). */
  cpuCores?: number | null;
}

export interface VisualEffectsDetection {
  lowPower: boolean;
  reasons: Exclude<VisualEffectsDisableReason, 'user-off'>[];
  webglAvailable: boolean;
  gpuRenderer: string | null;
  hardwareConcurrency: number | null;
  deviceMemoryGb: number | null;
  reducedMotion: boolean;
  saveData: boolean;
}

export interface ResolvedVisualEffects {
  mode: VisualEffectsMode;
  effectiveMode: 'on' | 'off';
  disabled: boolean;
  reasons: VisualEffectsDisableReason[];
  detection: VisualEffectsDetection;
}

export const EFFECTS_MODE_STORAGE_KEY = 'imp_effects_mode';
export const DEFAULT_VISUAL_EFFECTS_MODE: VisualEffectsMode = 'auto';

const LOW_CPU_CORE_THRESHOLD = 2;
const LOW_MEMORY_GB_THRESHOLD = 4;

const SOFTWARE_RENDERER_PATTERNS: readonly RegExp[] = [
  /swiftshader/i,
  /llvmpipe/i,
  /softpipe/i,
  /software\s*(rasterizer|renderer)/i,
  /microsoft basic render/i,
  /apple software renderer/i,
  /mesa\s*offscreen/i,
  /google\s*swiftshader/i,
  /virtualbox|vmware\s*svga|virgl/i,
];

let cachedGpuProbe: { webglAvailable: boolean; gpuRenderer: string | null } | null = null;

/** Normalizes any raw setting value into a valid VisualEffectsMode (`'auto'` default). */
export function normalizeVisualEffectsMode(raw: unknown): VisualEffectsMode {
  if (raw === 'on' || raw === 'off' || raw === 'auto') return raw;
  return DEFAULT_VISUAL_EFFECTS_MODE;
}

/** Reads `effects_mode` from DesktopSettings safely (defaulting to `'auto'`). */
export function getSettingsEffectsMode(
  settings: DesktopSettings | Record<string, unknown> | null | undefined
): VisualEffectsMode {
  if (!settings || typeof settings !== 'object') return DEFAULT_VISUAL_EFFECTS_MODE;
  const raw = (settings as Record<string, unknown>).effects_mode;
  return normalizeVisualEffectsMode(raw);
}

/** Returns a shallow clone of DesktopSettings with `effects_mode` set. */
export function withSettingsEffectsMode<T extends DesktopSettings>(
  settings: T,
  mode: VisualEffectsMode
): T {
  return {
    ...settings,
    effects_mode: normalizeVisualEffectsMode(mode),
  } as T;
}

/** Reads the cached effects mode from localStorage (used for instant first-frame boot sync). */
export function readCachedEffectsMode(): VisualEffectsMode {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const stored = window.localStorage.getItem(EFFECTS_MODE_STORAGE_KEY);
      if (stored) return normalizeVisualEffectsMode(stored);
    }
  } catch {
    // ignore storage access errors
  }
  return DEFAULT_VISUAL_EFFECTS_MODE;
}

/** Persists the selected effects mode into localStorage for instant next startup. */
export function writeCachedEffectsMode(mode: VisualEffectsMode): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(EFFECTS_MODE_STORAGE_KEY, normalizeVisualEffectsMode(mode));
    }
  } catch {
    // ignore storage access errors
  }
}

/** Returns true when a WebGL renderer string indicates CPU/software rasterization without GPU acceleration. */
export function isSoftwareGpuRenderer(renderer: string | null | undefined): boolean {
  if (!renderer || typeof renderer !== 'string') return false;
  const clean = renderer.trim();
  if (!clean) return false;
  return SOFTWARE_RENDERER_PATTERNS.some((re) => re.test(clean));
}

/** Resets cached WebGL probe (intended for tests). */
export function resetVisualEffectsProbeCache(): void {
  cachedGpuProbe = null;
}

/** Probes browser/WebView WebGL availability and unmasked GPU renderer (cached per session). */
export function probeWebGlAcceleration(): { webglAvailable: boolean; gpuRenderer: string | null } {
  if (cachedGpuProbe) return cachedGpuProbe;
  if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
    return { webglAvailable: true, gpuRenderer: null };
  }

  try {
    const canvas = document.createElement('canvas');
    if (!canvas || typeof canvas.getContext !== 'function') {
      cachedGpuProbe = { webglAvailable: false, gpuRenderer: null };
      return cachedGpuProbe;
    }

    const gl = (canvas.getContext('webgl2', { failIfMajorPerformanceCaveat: true }) ||
      canvas.getContext('webgl', { failIfMajorPerformanceCaveat: true }) ||
      canvas.getContext('experimental-webgl', {
        failIfMajorPerformanceCaveat: true,
      })) as WebGLRenderingContext | null;

    if (!gl) {
      // Check if WebGL exists ONLY with a major performance caveat (i.e. software fallback)
      const fallbackGl = (canvas.getContext('webgl') ||
        canvas.getContext('experimental-webgl')) as WebGLRenderingContext | null;
      if (fallbackGl) {
        let renderer: string | null = null;
        try {
          const ext = fallbackGl.getExtension('WEBGL_debug_renderer_info');
          if (ext) {
            const val = fallbackGl.getParameter(ext.UNMASKED_RENDERER_WEBGL);
            if (typeof val === 'string' && val.trim()) renderer = val.trim();
          }
        } catch {
          // ignore
        }
        try {
          fallbackGl.getExtension('WEBGL_lose_context')?.loseContext();
        } catch {
          // ignore
        }
        cachedGpuProbe = {
          webglAvailable: true,
          gpuRenderer: renderer || 'Software Rasterizer (major performance caveat)',
        };
        return cachedGpuProbe;
      }

      cachedGpuProbe = { webglAvailable: false, gpuRenderer: null };
      return cachedGpuProbe;
    }

    let renderer: string | null = null;
    try {
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      if (ext) {
        const val = gl.getParameter(ext.UNMASKED_RENDERER_WEBGL);
        if (typeof val === 'string' && val.trim()) renderer = val.trim();
      }
      if (!renderer) {
        const baseRenderer = gl.getParameter(gl.RENDERER);
        if (typeof baseRenderer === 'string' && baseRenderer.trim()) {
          renderer = baseRenderer.trim();
        }
      }
    } catch {
      // ignore renderer info errors
    }

    try {
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    } catch {
      // ignore
    }

    cachedGpuProbe = { webglAvailable: true, gpuRenderer: renderer };
    return cachedGpuProbe;
  } catch {
    cachedGpuProbe = { webglAvailable: false, gpuRenderer: null };
    return cachedGpuProbe;
  }
}

function readBrowserEnv(): {
  reducedMotion: boolean;
  saveData: boolean;
  hardwareConcurrency: number | null;
  deviceMemory: number | null;
} {
  let reducedMotion = false;
  let saveData = false;
  let hardwareConcurrency: number | null = null;
  let deviceMemory: number | null = null;

  try {
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      reducedMotion = Boolean(window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    }
  } catch {
    // ignore
  }

  try {
    if (typeof navigator !== 'undefined') {
      const nav = navigator as Navigator & {
        deviceMemory?: number;
        connection?: { saveData?: boolean };
      };
      if (typeof nav.hardwareConcurrency === 'number' && Number.isFinite(nav.hardwareConcurrency)) {
        hardwareConcurrency = nav.hardwareConcurrency;
      }
      if (typeof nav.deviceMemory === 'number' && Number.isFinite(nav.deviceMemory)) {
        deviceMemory = nav.deviceMemory;
      }
      if (nav.connection && typeof nav.connection.saveData === 'boolean') {
        saveData = nav.connection.saveData;
      }
    }
  } catch {
    // ignore
  }

  return { reducedMotion, saveData, hardwareConcurrency, deviceMemory };
}

/**
 * Combines `@imperal/ui-kit` low-power detection with Desktop GPU/WebGL acceleration checks
 * and optional native host RAM/CPU metrics.
 */
export function detectVisualEffectsEnvironment(
  input?: VisualEffectsProbeInput
): VisualEffectsDetection {
  const browser = readBrowserEnv();
  const reducedMotion = input?.reducedMotion ?? browser.reducedMotion;
  const saveData = input?.saveData ?? browser.saveData;

  const cpuFromNative =
    typeof input?.cpuCores === 'number' && Number.isFinite(input.cpuCores) && input.cpuCores > 0
      ? input.cpuCores
      : null;
  const hardwareConcurrency =
    input?.hardwareConcurrency ?? cpuFromNative ?? browser.hardwareConcurrency;

  const ramGbFromNative =
    typeof input?.totalRamMb === 'number' &&
    Number.isFinite(input.totalRamMb) &&
    input.totalRamMb > 0
      ? Math.round((input.totalRamMb / 1024) * 10) / 10
      : null;
  const deviceMemoryGb = input?.deviceMemory ?? ramGbFromNative ?? browser.deviceMemory;

  const uiKitCheck = detectLowPowerHardware({
    reducedMotion,
    saveData,
    ...(hardwareConcurrency !== null ? { hardwareConcurrency } : {}),
    ...(deviceMemoryGb !== null ? { deviceMemory: deviceMemoryGb } : {}),
  });

  const reasons = new Set<Exclude<VisualEffectsDisableReason, 'user-off'>>(uiKitCheck.reasons);

  if (hardwareConcurrency !== null && hardwareConcurrency <= LOW_CPU_CORE_THRESHOLD) {
    reasons.add('low-cpu');
  }
  if (deviceMemoryGb !== null && deviceMemoryGb <= LOW_MEMORY_GB_THRESHOLD) {
    reasons.add('low-memory');
  }

  const gpuProbe =
    input?.webglAvailable !== undefined || input?.gpuRenderer !== undefined
      ? {
          webglAvailable: input.webglAvailable ?? true,
          gpuRenderer: input.gpuRenderer ?? null,
        }
      : probeWebGlAcceleration();

  if (!gpuProbe.webglAvailable) {
    reasons.add('no-webgl');
  } else if (isSoftwareGpuRenderer(gpuProbe.gpuRenderer)) {
    reasons.add('software-renderer');
  }

  const reasonList = Array.from(reasons);
  return {
    lowPower: reasonList.length > 0,
    reasons: reasonList,
    webglAvailable: gpuProbe.webglAvailable,
    gpuRenderer: gpuProbe.gpuRenderer,
    hardwareConcurrency,
    deviceMemoryGb,
    reducedMotion,
    saveData,
  };
}

/** Resolves whether visual effects should be active or completely disabled for the given mode. */
export function resolveVisualEffects(
  rawMode: VisualEffectsMode | string | null | undefined,
  env?: VisualEffectsProbeInput
): ResolvedVisualEffects {
  const mode = normalizeVisualEffectsMode(rawMode);
  const detection = detectVisualEffectsEnvironment(env);

  if (mode === 'off') {
    return {
      mode,
      effectiveMode: 'off',
      disabled: true,
      reasons: ['user-off'],
      detection,
    };
  }

  if (mode === 'on') {
    return {
      mode,
      effectiveMode: 'on',
      disabled: false,
      reasons: [],
      detection,
    };
  }

  const disabled = detection.lowPower;
  return {
    mode: 'auto',
    effectiveMode: disabled ? 'off' : 'on',
    disabled,
    reasons: disabled ? [...detection.reasons] : [],
    detection,
  };
}

/**
 * Applies the resolved visual effects state to `document.documentElement` (and `document.body`)
 * using `@imperal/ui-kit`'s canonical `data-effects="off"` / `data-reduce-effects="true"` contract.
 */
export function applyDesktopVisualEffects(
  rawMode: VisualEffectsMode | string | null | undefined,
  options?: {
    target?: HTMLElement | null;
    env?: VisualEffectsProbeInput;
    persistCache?: boolean;
  }
): ResolvedVisualEffects {
  const resolved = resolveVisualEffects(rawMode, options?.env);
  if (options?.persistCache !== false) {
    writeCachedEffectsMode(resolved.mode);
  }

  const root =
    options?.target ??
    (typeof document !== 'undefined' ? document.documentElement : null);

  if (root) {
    applyEffectsMode(resolved.effectiveMode, root);
    if (resolved.disabled) {
      root.setAttribute('data-effects', 'off');
      root.setAttribute('data-reduce-effects', 'true');
      root.setAttribute('data-effects-mode', resolved.mode);
    } else {
      root.setAttribute('data-effects', 'on');
      root.removeAttribute('data-reduce-effects');
      root.setAttribute('data-effects-mode', resolved.mode);
    }
  }

  if (typeof document !== 'undefined' && document.body && !options?.target) {
    if (resolved.disabled) {
      document.body.setAttribute('data-effects', 'off');
      document.body.setAttribute('data-reduce-effects', 'true');
    } else {
      document.body.setAttribute('data-effects', 'on');
      document.body.removeAttribute('data-reduce-effects');
    }
  }

  return resolved;
}
