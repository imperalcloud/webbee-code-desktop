/**
 * Canonical Imperal Coworking & Sharing v2 Access Contract (SSoT for Webbee Desktop TS).
 *
 * Mirrors `phase0/coworking-share-canonical-v2.md`:
 * - Single rights enum: `owner | manage | decide | work | view` (no legacy synonyms in API)
 * - Single UI roles enum: `owner | manager | decider | editor | viewer`
 * - Unified server-side `access` object on every resource (projects, conversations, live-sessions, files, shared-with-me)
 * - Capability-driven UI gating (`hasCapability`) with safe fallback to flat fields during rollout.
 */

export type AccessKind = 'own' | 'shared_in' | 'shared_out';

export type AccessRight = 'owner' | 'manage' | 'decide' | 'work' | 'view';

export type AccessRole = 'owner' | 'manager' | 'decider' | 'editor' | 'viewer';

export type AccessVia = 'owner' | 'direct' | 'project' | 'conversation' | 'account';

export type AccessCapability =
  | 'read'
  | 'write'
  | 'run'
  | 'steer'
  | 'poke'
  | 'approve'
  | 'manage_shares'
  | 'rename'
  | 'delete'
  | 'invite_agent';

export interface ResourceAccess {
  kind: AccessKind;
  owner_id: string;
  owner_label: string;
  right: AccessRight;
  role: AccessRole;
  share_id: string | null;
  via: AccessVia;
  capabilities: AccessCapability[];
  /** Optional MCP / share scopes, restrictions and limits. */
  scopes?: string[];
  restrictions?: string[];
  limits?: Record<string, unknown>;
}

const VALID_CAPABILITIES: ReadonlySet<string> = new Set<AccessCapability>([
  'read',
  'write',
  'run',
  'steer',
  'poke',
  'approve',
  'manage_shares',
  'rename',
  'delete',
  'invite_agent',
]);

const CAPABILITIES_BY_RIGHT: Record<AccessRight, readonly AccessCapability[]> = {
  owner: [
    'read',
    'write',
    'run',
    'steer',
    'poke',
    'approve',
    'manage_shares',
    'rename',
    'delete',
    'invite_agent',
  ],
  manage: [
    'read',
    'write',
    'run',
    'steer',
    'poke',
    'approve',
    'manage_shares',
    'rename',
    'invite_agent',
  ],
  decide: ['read', 'write', 'run', 'steer', 'poke', 'approve', 'invite_agent'],
  work: ['read', 'write', 'run', 'steer', 'poke', 'invite_agent'],
  view: ['read'],
};

function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

function asTrimmedString(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}

function asStringList(v: unknown): string[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const list = v
    .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
    .map((x) => x.trim());
  return list.length > 0 ? list : undefined;
}

/** Normalize any raw right/role value into the canonical 5-level AccessRight enum. */
export function normalizeAccessRight(raw: unknown): AccessRight | undefined {
  const s = asTrimmedString(raw).toLowerCase();
  if (!s) return undefined;
  if (s === 'owner') return 'owner';
  if (s === 'manage' || s === 'manager' || s === 'admin') return 'manage';
  if (s === 'decide' || s === 'decider' || s === 'control') return 'decide';
  if (s === 'work' || s === 'editor' || s === 'edit' || s === 'participate' || s === 'steer' || s === 'write') {
    return 'work';
  }
  if (s === 'view' || s === 'viewer' || s === 'read') return 'view';
  return undefined;
}

/** Map canonical AccessRight to canonical UI role label key (`owner | manager | decider | editor | viewer`). */
export function rightToAccessRole(right: AccessRight): AccessRole {
  switch (right) {
    case 'owner':
      return 'owner';
    case 'manage':
      return 'manager';
    case 'decide':
      return 'decider';
    case 'work':
      return 'editor';
    case 'view':
    default:
      return 'viewer';
  }
}

/** Normalize any raw role value into the canonical UI AccessRole enum. */
export function normalizeAccessRole(raw: unknown): AccessRole | undefined {
  const s = asTrimmedString(raw).toLowerCase();
  if (!s) return undefined;
  if (s === 'owner') return 'owner';
  if (s === 'manager' || s === 'manage' || s === 'admin') return 'manager';
  if (s === 'decider' || s === 'decide' || s === 'control') return 'decider';
  if (s === 'editor' || s === 'work' || s === 'edit' || s === 'participate' || s === 'steer' || s === 'write') {
    return 'editor';
  }
  if (s === 'viewer' || s === 'view' || s === 'read') return 'viewer';
  return undefined;
}

export function normalizeAccessKind(raw: unknown): AccessKind | undefined {
  const s = asTrimmedString(raw).toLowerCase();
  if (!s) return undefined;
  if (s === 'own' || s === 'self' || s === 'owner') return 'own';
  if (s === 'shared_in' || s === 'incoming' || s === 'shared' || s === 'delegated' || s === 'team') {
    return 'shared_in';
  }
  if (s === 'shared_out' || s === 'outgoing') return 'shared_out';
  return undefined;
}

export function normalizeAccessVia(raw: unknown): AccessVia | undefined {
  const s = asTrimmedString(raw).toLowerCase();
  if (s === 'owner' || s === 'direct' || s === 'project' || s === 'conversation' || s === 'account') {
    return s;
  }
  return undefined;
}

/** Canonical capability list derived from a right (used as fallback when server omits `capabilities`). */
export function capabilitiesForRight(right: AccessRight): AccessCapability[] {
  return [...CAPABILITIES_BY_RIGHT[right]];
}

/**
 * Parse canonical `access` object from a gateway resource payload, falling back cleanly
 * to flat compatibility fields (`owner_id`, `owner_label`, `my_right`, `my_role`, `role`, `shared`, `direction`, `share_id`, `via`).
 */
export function parseResourceAccess(rawResource: unknown): ResourceAccess | undefined {
  const obj = asRecord(rawResource);
  const rawAccess =
    obj.access && typeof obj.access === 'object' && !Array.isArray(obj.access)
      ? asRecord(obj.access)
      : null;

  const flatOwnerId = asTrimmedString(obj.owner_id) || asTrimmedString(obj.granted_by);
  const flatOwnerLabel =
    asTrimmedString(obj.owner_label) ||
    asTrimmedString(obj.owner_email) ||
    asTrimmedString(obj.granted_by_label);
  const flatShareId = asTrimmedString(obj.share_id);
  const shareSummaryObj =
    obj.share_summary && typeof obj.share_summary === 'object' && !Array.isArray(obj.share_summary)
      ? asRecord(obj.share_summary)
      : null;
  const flatDirection = (
    asTrimmedString(obj.direction) ||
    asTrimmedString(shareSummaryObj?.direction)
  ).toLowerCase();
  const flatVia = normalizeAccessVia(obj.via);
  const flatRight =
    normalizeAccessRight(obj.my_right) ??
    normalizeAccessRight(obj.right) ??
    normalizeAccessRight(obj.my_role) ??
    normalizeAccessRight(obj.role);
  const flatShared = obj.shared === true;

  if (!rawAccess && !flatOwnerId && !flatShareId && !flatRight && !flatDirection && !flatShared) {
    return undefined;
  }

  const explicitKind = normalizeAccessKind(rawAccess?.kind);
  const right: AccessRight =
    normalizeAccessRight(rawAccess?.right) ??
    normalizeAccessRight(rawAccess?.role) ??
    flatRight ??
    (explicitKind === 'shared_in' || flatDirection === 'incoming' ? 'view' : 'owner');

  const role: AccessRole =
    normalizeAccessRole(rawAccess?.role) ??
    normalizeAccessRole(obj.my_role) ??
    normalizeAccessRole(obj.role) ??
    rightToAccessRole(right);

  const shareId = asTrimmedString(rawAccess?.share_id) || flatShareId || null;
  const ownerId = asTrimmedString(rawAccess?.owner_id) || flatOwnerId;
  const ownerLabel = asTrimmedString(rawAccess?.owner_label) || flatOwnerLabel;

  let kind: AccessKind;
  if (explicitKind) {
    kind = explicitKind;
  } else if (flatDirection === 'incoming') {
    kind = 'shared_in';
  } else if (right !== 'owner' && (Boolean(shareId) || Boolean(ownerId) || flatShared)) {
    kind = 'shared_in';
  } else if (flatDirection === 'outgoing' || (right === 'owner' && flatShared)) {
    kind = 'shared_out';
  } else {
    kind = 'own';
  }

  const via: AccessVia =
    normalizeAccessVia(rawAccess?.via) ??
    flatVia ??
    (kind === 'shared_in' ? 'direct' : 'owner');

  const parsedCaps = Array.isArray(rawAccess?.capabilities)
    ? rawAccess!.capabilities
        .filter((c): c is AccessCapability => typeof c === 'string' && VALID_CAPABILITIES.has(c.trim()))
        .map((c) => c.trim() as AccessCapability)
    : [];

  const capabilities = parsedCaps.length > 0 ? parsedCaps : capabilitiesForRight(right);
  const scopes = asStringList(rawAccess?.scopes);
  const restrictions = asStringList(rawAccess?.restrictions);
  const limits =
    rawAccess?.limits && typeof rawAccess.limits === 'object' && !Array.isArray(rawAccess.limits)
      ? (rawAccess.limits as Record<string, unknown>)
      : undefined;

  return {
    kind,
    owner_id: ownerId,
    owner_label: ownerLabel,
    right,
    role,
    share_id: shareId,
    via,
    capabilities,
    ...(scopes ? { scopes } : {}),
    ...(restrictions ? { restrictions } : {}),
    ...(limits && Object.keys(limits).length > 0 ? { limits } : {}),
  };
}

/**
 * Normalize a gateway resource payload into a guaranteed canonical `ResourceAccess` object,
 * using `fallbackKind` (`own | shared_in | shared_out`) when neither `access` nor flat fields exist.
 */
export function normalizeResourceAccess(
  rawResource: unknown,
  fallbackKind: AccessKind = 'own'
): ResourceAccess {
  const parsed = parseResourceAccess(rawResource);
  if (parsed) return parsed;
  const right: AccessRight = fallbackKind === 'shared_in' ? 'view' : 'owner';
  return {
    kind: fallbackKind,
    owner_id: '',
    owner_label: '',
    right,
    role: rightToAccessRole(right),
    share_id: null,
    via: fallbackKind === 'shared_in' ? 'direct' : 'owner',
    capabilities: capabilitiesForRight(right),
  };
}

/**
 * Structural input shape accepted by capability/kind helpers so both canonical `ResourceAccess`
 * and loosely-typed gateway DTOs (such as `LiveAgentAccess`) work without unsafe casts.
 */
export interface ResourceAccessLike {
  kind?: string | null;
  right?: string | null;
  role?: string | null;
  capabilities?: readonly string[] | null;
}

/** True when `access` explicitly represents an incoming share from another user. */
export function isAccessSharedIn(access: ResourceAccessLike | null | undefined): boolean {
  if (!access) return false;
  return normalizeAccessKind(access.kind) === 'shared_in';
}

/** True when `access` explicitly represents our own resource shared out to others. */
export function isAccessSharedOut(access: ResourceAccessLike | null | undefined): boolean {
  if (!access) return false;
  return normalizeAccessKind(access.kind) === 'shared_out';
}

/**
 * Check whether the current user has a specific capability on a resource.
 * When `access` is omitted (e.g., local-only item or legacy payload without `access`),
 * falls back to `defaultWhenMissing` (defaults to `true` for owned resources).
 */
export function hasAccessCapability(
  access: ResourceAccessLike | null | undefined,
  capability: AccessCapability,
  defaultWhenMissing = true
): boolean {
  if (!access) return defaultWhenMissing;
  if (Array.isArray(access.capabilities) && access.capabilities.length > 0) {
    return access.capabilities.includes(capability);
  }
  const right = normalizeAccessRight(access.right ?? access.role);
  if (right) {
    return CAPABILITIES_BY_RIGHT[right].includes(capability);
  }
  return defaultWhenMissing;
}
