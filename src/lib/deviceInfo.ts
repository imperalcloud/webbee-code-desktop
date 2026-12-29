/**
 * What this app tells the gateway when it signs in (pairing by code AND password sign-in, 2026-12-12): its kind,
 * its OS and version, its computer name and the app version, so the token, the refresh and the session in the
 * Security Center name it ("Webbee Desktop 0.2.4 (macOS 26.2)", label "Val's MacBook Pro") instead of "Terminal"
 * or nothing at all. The kind opens no gate: only a browser panel session releases money, and a sign-in that names
 * itself desktop / ios is kept out of the money gate on the gateway.
 */
import { getVersion } from '@tauri-apps/api/app';
import { invokeCommand } from './bridge';

export type PairingKind = 'desktop' | 'ios';

export interface PairingClientInfo {
  client_kind: PairingKind;
  device_name?: string;
  os_name?: string;
  os_version?: string;
  app_version?: string;
}

/** OS name and version from a user agent; nothing when it says neither. */
export function osFromUserAgent(ua: string): { kind: PairingKind; os_name?: string; os_version?: string } {
  const ios = /\b(iPhone|iPad|iPod)\b.*?OS (\d+)[_.](\d+)/.exec(ua);
  if (ios) return { kind: 'ios', os_name: ios[1] === 'iPad' ? 'iPadOS' : 'iOS', os_version: `${ios[2]}.${ios[3]}` };
  if (/\b(iPhone|iPad|iPod)\b/.test(ua)) return { kind: 'ios', os_name: 'iOS' };
  const mac = /Mac OS X (\d+)[_.](\d+)/.exec(ua);
  if (mac) {
    // WKWebView on macOS 11+ freezes its user agent at "Mac OS X 10_15_7": that number is not the real version,
    // so it is never sent; the real one comes from the OS (get_desktop_info).
    const frozen = mac[1] === '10' && mac[2] === '15';
    return frozen ? { kind: 'desktop', os_name: 'macOS' } : { kind: 'desktop', os_name: 'macOS', os_version: `${mac[1]}.${mac[2]}` };
  }
  // "Windows NT 10.0" is also Windows 11: the user agent cannot tell them apart, so only the OS name is sent.
  if (/Windows NT/.test(ua)) return { kind: 'desktop', os_name: 'Windows' };
  if (/Linux/.test(ua)) return { kind: 'desktop', os_name: 'Linux' };
  return { kind: 'desktop' };
}

export interface GpuRuntimeProfile {
  vendor: 'nvidia' | 'amd' | 'intel' | 'apple' | 'other' | 'unknown' | string;
  vendors?: string[];
  is_hybrid?: boolean;
  display_server?: 'wayland' | 'x11' | 'windows' | 'macos' | 'unknown' | string;
  mode: 'hardware' | 'safe-compositing' | 'software' | string;
  dmabuf_disabled?: boolean;
  reduced_effects: boolean;
  backend?: string;
  reason?: string;
}

interface NativeIdentity {
  os_name?: string;
  os_version?: string;
  device_name?: string;
  device_id?: string;
  hostname?: string;
  cli_device_id?: string;
  machine_id?: string;
  gpu_profile?: GpuRuntimeProfile | null;
}

export interface LocalMachineIdentity {
  deviceId: string | null;
  cliDeviceId: string | null;
  machineId: string | null;
  deviceName: string | null;
  hostname: string | null;
  gpuProfile?: GpuRuntimeProfile | null;
}

/**
 * Apply the resolved Rust GPU profile to the document root so CSS can adapt
 * expensive compositing effects (e.g. heavy backdrop-filter blur) when running
 * in safe-compositing or software mode on Radeon/NVIDIA Wayland or fallback GPUs.
 */
export function applyGpuProfileToDocument(
  profile: GpuRuntimeProfile | null | undefined,
  doc?: Pick<Document, 'documentElement'> | null
): void {
  const targetDoc = doc ?? (typeof document !== 'undefined' ? document : null);
  const root = targetDoc?.documentElement;
  if (!root || !profile) return;
  const cleanAttr = (value: unknown, fallback: string) => {
    const raw = typeof value === 'string' ? value.trim().toLowerCase() : '';
    return raw ? raw.replace(/[^a-z0-9_-]+/g, '-').slice(0, 32) : fallback;
  };
  root.setAttribute('data-gpu-vendor', cleanAttr(profile.vendor, 'unknown'));
  root.setAttribute('data-gpu-mode', cleanAttr(profile.mode, 'hardware'));
  if (profile.backend) {
    root.setAttribute('data-gpu-backend', cleanAttr(profile.backend, 'webview'));
  }
  if (profile.reduced_effects) {
    root.setAttribute('data-gpu-reduced-effects', 'true');
  } else {
    root.removeAttribute('data-gpu-reduced-effects');
  }
}

let cachedMachineIdentityPromise: Promise<LocalMachineIdentity> | null = null;

/** Cached identity of THIS computer from Rust `get_desktop_info` (device_id, machine_id, hostname, CLI/MCP public device_id). */
export function getLocalMachineIdentity(): Promise<LocalMachineIdentity> {
  if (!cachedMachineIdentityPromise) {
    cachedMachineIdentityPromise = (async () => {
      try {
        const info = await within(
          invokeCommand<NativeIdentity & { mode?: string }>('get_desktop_info'),
          2500,
          null as (NativeIdentity & { mode?: string }) | null
        );
        if (!info) {
          return {
            deviceId: null,
            cliDeviceId: null,
            machineId: null,
            deviceName: null,
            hostname: null,
            gpuProfile: null,
          };
        }
        const clean = (v: unknown, max: number) =>
          typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null;
        const gpuProfile =
          info.gpu_profile && typeof info.gpu_profile === 'object'
            ? info.gpu_profile
            : null;
        applyGpuProfileToDocument(gpuProfile);
        return {
          deviceId: clean(info.device_id, 128),
          cliDeviceId: clean(info.cli_device_id, 128),
          machineId: clean(info.machine_id, 64),
          deviceName: clean(info.device_name, 80),
          hostname: clean(info.hostname, 128),
          gpuProfile,
        };
      } catch {
        return {
          deviceId: null,
          cliDeviceId: null,
          machineId: null,
          deviceName: null,
          hostname: null,
          gpuProfile: null,
        };
      }
    })();
  }
  return cachedMachineIdentityPromise;
}

/** One-shot startup hook that reads the native GPU profile and applies data-gpu-* attributes. */
export async function initDesktopGpuProfile(): Promise<GpuRuntimeProfile | null> {
  const identity = await getLocalMachineIdentity();
  applyGpuProfileToDocument(identity.gpuProfile);
  return identity.gpuProfile ?? null;
}

/** Reset cached machine identity (tests only). */
export function resetLocalMachineIdentityCache(): void {
  cachedMachineIdentityPromise = null;
}

/** A nice-to-have answer, or nothing after `ms`: the device's name never holds up a sign-in (owner 12-18, Windows 11:
 *  the QR span forever) */
function within<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  return Promise.race([p, new Promise<T>((resolve) => setTimeout(() => resolve(fallback), ms))]);
}

/** The OS's own answer (Rust get_desktop_info), or nothing outside the Tauri shell or on an older core. */
async function nativeIdentity(): Promise<NativeIdentity> {
  try {
    const info = await within(
      invokeCommand<NativeIdentity & { mode?: string }>('get_desktop_info'),
      2500,
      null as (NativeIdentity & { mode?: string }) | null
    );
    if (!info || info.mode !== 'native_desktop') return {};
    const clean = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined);
    return {
      os_name: clean(info.os_name, 40),
      os_version: clean(info.os_version, 40),
      device_name: clean(info.device_name, 80),
    };
  } catch {
    return {};
  }
}

/** The sign-in request's client fields; a field this app cannot know is left out, never guessed. */
export async function pairingClientInfo(): Promise<PairingClientInfo> {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent || '' : '';
  const fromUa = osFromUserAgent(ua);
  const native = fromUa.kind === 'desktop' ? await nativeIdentity() : {};
  let app_version: string | undefined;
  try {
    app_version = await within(getVersion(), 2500, undefined as string | undefined);
  } catch {
    app_version = undefined;                 // outside the Tauri shell (tests, a browser preview)
  }
  const os_name = native.os_name ?? fromUa.os_name;
  const os_version = native.os_version ?? fromUa.os_version;
  return {
    client_kind: fromUa.kind,
    ...(native.device_name ? { device_name: native.device_name } : {}),
    ...(os_name ? { os_name } : {}),
    ...(os_version ? { os_version } : {}),
    ...(app_version ? { app_version } : {}),
  };
}
