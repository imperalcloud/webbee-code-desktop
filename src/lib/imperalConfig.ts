import { DEFAULT_PANEL_URL, type DesktopSettings } from '@imperal/ui-kit/work';
import { version as PACKAGE_VERSION } from '../../package.json';

/** Single source of truth for the built app version across TypeScript (synced with Cargo.toml & tauri.conf.json). */
export const APP_VERSION: string = PACKAGE_VERSION;

/** Single source of truth for the default Imperal Auth Gateway URL in TypeScript. */
export const DEFAULT_GATEWAY_URL = 'https://auth.imperal.io';

export { DEFAULT_PANEL_URL };

function normalizeHost(hostname: string): string {
  return hostname.replace(/^\[|\]$/g, '').toLowerCase();
}

/** True for `imperal.io` and any subdomain (`*.imperal.io`). */
export function isImperalHost(hostname: string): boolean {
  const host = normalizeHost(hostname);
  return host === 'imperal.io' || host.endsWith('.imperal.io');
}

/** True for local loopback hosts (`localhost`, `127.0.0.1`, `::1`). */
export function isLoopbackHost(hostname: string): boolean {
  const host = normalizeHost(hostname);
  return host === 'localhost' || host === '127.0.0.1' || host === '::1';
}

/** True when `rawUrl` resolves to an Imperal host (accepts relative URLs when `base` is provided). */
export function isImperalUrl(rawUrl: string, base?: string): boolean {
  try {
    const parsed = base ? new URL(rawUrl, base) : new URL(rawUrl);
    return isImperalHost(parsed.hostname);
  } catch {
    return false;
  }
}

/** Strict HTTPS check for Imperal links/QR targets (zero-trust pairing & deep links). */
export function isImperalHttpsUrl(rawUrl: string | undefined | null): boolean {
  try {
    const parsed = new URL(String(rawUrl ?? ''));
    return parsed.protocol === 'https:' && isImperalHost(parsed.hostname);
  } catch {
    return false;
  }
}

/** Allowed targets for the CORS-safe Rust gateway proxy (`https://*.imperal.io` or loopback dev). */
export function isImperalGatewayUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    const imperal = isImperalHost(parsed.hostname);
    const loopback = isLoopbackHost(parsed.hostname);
    if (parsed.protocol === 'https:') return imperal || loopback;
    if (parsed.protocol === 'http:') return loopback;
    return false;
  } catch {
    return false;
  }
}

/** Valid custom or default gateway URL (any `https://` origin, or `http://` only on loopback). */
export function isValidGatewayUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol === 'https:') return true;
    return parsed.protocol === 'http:' && isLoopbackHost(parsed.hostname);
  } catch {
    return false;
  }
}

/** Single canonical default DesktopSettings matching Rust `settings_store::DesktopSettings::default()`. */
export const DEFAULT_DESKTOP_SETTINGS: DesktopSettings = {
  gateway_url: DEFAULT_GATEWAY_URL,
  panel_url: DEFAULT_PANEL_URL,
  theme: 'system',
  language: 'en',
  default_agent_mode: 'default',
  default_model_tier: '',
  marathon_mode: true,
  show_thinking: true,
  show_kernel_notes: false,
  auto_approve_reads: true,
  terminal_shell: '',
  terminal_font_size: 13,
  terminal_scrollback: 5000,
  memory_limit_mb: 0,
  cache_dir: '',
  cache_max_mb: 2048,
  notify_mirror: 'off',
  editor_font_size: 13,
  editor_word_wrap: false,
  editor_show_hidden: false,
  notifications_desktop: true,
  notifications_sound: true,
  coding_remote_sync: true,
  compact_sidebar: true,
  ui_scale: 1,
  history_sidebar_width: 288,
  onboarding_completed: false,
  coworking_module_migrated_v1: true,
  enabled_modules: {
    conversations: true,
    code: true,
    dev: false,
    agents: true,
    ops: false,
    coworking: true,
    apps: true,
    automations: true,
  },
};
