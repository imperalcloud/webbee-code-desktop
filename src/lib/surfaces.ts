/**
 * Canonical Imperal Gateway Surface Contract (Single Source of Truth for Desktop/Mobile TS).
 *
 * Mirrors the exact closed allowlists enforced by `imperal-auth-gateway`:
 * - `app/chat/router.py` (`_ALLOWED_SURFACES`)
 * - `app/activity/router.py` (`_SURFACES`)
 * - `app/conversations/router.py` (`_CONTROL_SURFACES`)
 * - `app/agents_room/live_agents.py` (`classify_agent_session`)
 *
 * Every module that emits, parses, classifies, or formats `surface`, `primary_surface`,
 * or `X-Imperal-Surface` MUST go through this module so surfaces never drift or get confused.
 */

export const GATEWAY_CHAT_SURFACES = [
  'web-panel',
  'desktop',
  'ios',
  'ios-phone',
  'ios-ipad',
  'ios-watch',
  'watch',
  'android',
  'android-phone',
] as const;

export type GatewayChatSurface = (typeof GATEWAY_CHAT_SURFACES)[number];

export const GATEWAY_ACTIVITY_SURFACES = [
  'web-panel',
  'terminal',
  'telegram',
  'discord',
  'api',
  'background',
  'desktop',
  'ios',
  'ios-phone',
  'ios-ipad',
  'ios-watch',
  'android',
  'android-phone',
] as const;

export type GatewayActivitySurface = (typeof GATEWAY_ACTIVITY_SURFACES)[number];

export const GATEWAY_CONTROL_SURFACES = [
  'web-panel',
  'telegram',
  'desktop',
  'ios',
  'watch',
] as const;

export type GatewayControlSurface = (typeof GATEWAY_CONTROL_SURFACES)[number];

export const GATEWAY_AGENT_CATEGORIES = [
  'mcp',
  'terminal',
  'desktop',
  'cloud',
  'shared',
] as const;

export type GatewayAgentCategory = (typeof GATEWAY_AGENT_CATEGORIES)[number];

export type CanonicalSurfaceGroup =
  | 'agents'
  | 'desktop'
  | 'terminal'
  | 'panel'
  | 'telegram'
  | 'ios'
  | 'watch'
  | 'android'
  | 'automation'
  | 'discord'
  | 'api'
  | 'general';

const CHAT_SURFACE_SET: ReadonlySet<string> = new Set(GATEWAY_CHAT_SURFACES);
const ACTIVITY_SURFACE_SET: ReadonlySet<string> = new Set(GATEWAY_ACTIVITY_SURFACES);
const CONTROL_SURFACE_SET: ReadonlySet<string> = new Set(GATEWAY_CONTROL_SURFACES);

/**
 * Legacy / client-alias -> canonical gateway surface token map.
 * Keeps backward compatibility for older stored records while always normalizing to
 * exact gateway vocabulary (e.g. `ios-pad` -> `ios-ipad`, `watchos` -> `ios-watch`).
 */
const SURFACE_ALIASES: Readonly<Record<string, string>> = {
  // Desktop
  desktop: 'desktop',
  'webbee-desktop': 'desktop',
  webbee_desktop: 'desktop',
  macos: 'desktop',
  windows: 'desktop',
  linux: 'desktop',
  // Web Panel
  'web-panel': 'web-panel',
  web_panel: 'web-panel',
  panel: 'web-panel',
  web: 'web-panel',
  // Terminal / CLI
  terminal: 'terminal',
  cli: 'terminal',
  code: 'terminal',
  'webbee-code': 'terminal',
  webbee_code: 'terminal',
  ssh: 'terminal',
  // MCP / External Agent
  mcp: 'mcp',
  agent: 'mcp',
  'external-agent': 'mcp',
  // Telegram
  telegram: 'telegram',
  tg: 'telegram',
  'telegram-bot': 'telegram',
  // Apple iOS / iPadOS / watchOS
  ios: 'ios',
  'ios-phone': 'ios-phone',
  iphone: 'ios-phone',
  'ios-ipad': 'ios-ipad',
  'ios-pad': 'ios-ipad',
  ipad: 'ios-ipad',
  'ios-watch': 'ios-watch',
  watch: 'watch',
  watchos: 'ios-watch',
  'apple-watch': 'ios-watch',
  // Android / generic mobile
  android: 'android',
  'android-phone': 'android-phone',
  mobile: 'android-phone',
  // Automations / Background
  background: 'background',
  automation: 'background',
  cron: 'background',
  scheduler: 'background',
  // Other gateway-registered surfaces
  discord: 'discord',
  api: 'api',
};

/** Normalize any raw surface string into its canonical gateway surface token (or '' if empty). */
export function normalizeGatewaySurface(raw: string | null | undefined): string {
  const cleaned = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (!cleaned) return '';
  return SURFACE_ALIASES[cleaned] ?? cleaned;
}

/** True iff `surface` is in gateway `chat/router.py::_ALLOWED_SURFACES`. */
export function isAllowedChatSurface(surface: string | null | undefined): surface is GatewayChatSurface {
  return CHAT_SURFACE_SET.has(normalizeGatewaySurface(surface));
}

/** True iff `surface` is in gateway `activity/router.py::_SURFACES`. */
export function isAllowedActivitySurface(surface: string | null | undefined): surface is GatewayActivitySurface {
  return ACTIVITY_SURFACE_SET.has(normalizeGatewaySurface(surface));
}

/** True iff `surface` is in gateway `conversations/router.py::_CONTROL_SURFACES`. */
export function isAllowedControlSurface(surface: string | null | undefined): surface is GatewayControlSurface {
  return CONTROL_SURFACE_SET.has(normalizeGatewaySurface(surface));
}

/** Map any raw surface token into its canonical high-level surface group. */
export function classifySurfaceGroup(
  rawSurface: string | null | undefined,
  opts?: { conversationId?: string | null; kind?: string | null }
): CanonicalSurfaceGroup {
  const cid = (opts?.conversationId || '').trim().toLowerCase();
  const kind = (opts?.kind || '').trim().toLowerCase();
  const norm = normalizeGatewaySurface(rawSurface);

  if (cid.startsWith('mcp-') || norm === 'mcp' || kind === 'mcp') {
    return 'agents';
  }
  if (kind === 'automation' || norm === 'background') {
    return 'automation';
  }
  if (norm === 'terminal' || cid.startsWith('coding-') || cid.startsWith('marathon-')) {
    return 'terminal';
  }
  if (norm === 'desktop') {
    return 'desktop';
  }
  if (norm === 'web-panel') {
    return 'panel';
  }
  if (norm === 'telegram') {
    return 'telegram';
  }
  if (norm === 'ios-watch' || norm === 'watch') {
    return 'watch';
  }
  if (norm === 'ios' || norm === 'ios-phone' || norm === 'ios-ipad') {
    return 'ios';
  }
  if (norm === 'android' || norm === 'android-phone') {
    return 'android';
  }
  if (norm === 'discord') {
    return 'discord';
  }
  if (norm === 'api') {
    return 'api';
  }
  return 'general';
}

/**
 * Pure mirror of gateway `agents_room/live_agents.py::classify_agent_session`.
 * Deterministically maps a session/agent into one of the 5 canonical gateway categories.
 */
export function classifyGatewayAgentCategory(input: {
  id?: string | null;
  session_id?: string | null;
  category?: string | null;
  surface?: string | null;
  deviceKind?: string | null;
  client?: string | null;
  accessKind?: string | null;
  mode?: string | null;
  isShared?: boolean;
}): GatewayAgentCategory {
  const explicit = (input.category || '').trim().toLowerCase();
  if (
    explicit === 'mcp' ||
    explicit === 'terminal' ||
    explicit === 'desktop' ||
    explicit === 'cloud' ||
    explicit === 'shared'
  ) {
    return explicit;
  }

  const accessKind = (input.accessKind || '').trim().toLowerCase();
  if (
    input.isShared ||
    accessKind === 'shared_in' ||
    accessKind === 'shared' ||
    accessKind === 'delegated' ||
    accessKind === 'team'
  ) {
    return 'shared';
  }

  const sid = (input.session_id || input.id || '').trim().toLowerCase();
  const rawSurf = (input.surface || '').trim().toLowerCase();
  const normSurf = normalizeGatewaySurface(rawSurf || input.deviceKind);
  const dk = (input.deviceKind || '').trim().toLowerCase();
  const client = (input.client || '').trim().toLowerCase();

  if (
    sid.startsWith('mcp-') ||
    normSurf === 'mcp' ||
    rawSurf.includes('mcp') ||
    client.includes('mcp') ||
    client.includes('claude') ||
    client.includes('cursor')
  ) {
    return 'mcp';
  }

  if (normSurf === 'desktop' || dk === 'desktop' || rawSurf.includes('desktop') || client.includes('desktop')) {
    return 'desktop';
  }

  if (
    sid.startsWith('marathon-') ||
    sid.startsWith('coding-') ||
    normSurf === 'terminal' ||
    rawSurf.includes('terminal') ||
    client.includes('webbee-cli') ||
    client === 'webbee'
  ) {
    return 'terminal';
  }

  if (sid.startsWith('automation-') || normSurf === 'background') {
    return 'cloud';
  }

  if (rawSurf === 'shared' || (input.mode || '').trim().toLowerCase() === 'shared') {
    return 'shared';
  }

  return 'cloud';
}
