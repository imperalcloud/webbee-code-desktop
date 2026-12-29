/**
 * Canonical MemoryAccessPolicy & Share Billing Contract (sharing-project-layer-spec-v2 §2.1, §2.4, §3.2).
 *
 * Single Source of Truth shared between:
 * - ShareModal (`constraints.memory_access` & `constraints.billing_mode` on POST/PATCH /v1/shares)
 * - AgentAccessPanel (`GET/PATCH /v1/agent/sessions/{session_id}/memory-policy`)
 *
 * Server-enforced validation invariants (422 on violation — held automatically by UI):
 * 1. `mode === 'none'` -> all booleans `false`, `repo_keys: []`.
 * 2. `share_personal_memory === true` allowed ONLY when `mode === 'full_read'`.
 * 3. `allow_write_project_memory === true` requires `share_project_memory === true`.
 * 4. `mode === 'selected_repos'` requires non-empty `repo_keys` matching
 *    `^[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}$` (max 100); in all other modes `repo_keys: []`.
 * 5. Writing to another user's personal memory is forbidden by design (no such field exists).
 */

export type MemoryAccessMode = 'none' | 'project_only' | 'selected_repos' | 'full_read';

export type ShareBillingMode = 'owner_wallet' | 'member_cap' | 'member_wallet';

export interface MemoryAccessPolicy {
  mode: MemoryAccessMode;
  share_project_memory: boolean;
  share_project_repos: boolean;
  share_personal_memory: boolean;
  repo_keys: string[];
  allow_write_project_memory: boolean;
}

export const MEMORY_ACCESS_MODES: readonly MemoryAccessMode[] = [
  'none',
  'project_only',
  'selected_repos',
  'full_read',
] as const;

export const SHARE_BILLING_MODES: readonly ShareBillingMode[] = [
  'owner_wallet',
  'member_cap',
  'member_wallet',
] as const;

export const REPO_KEY_PATTERN = /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}$/;
export const MAX_REPO_KEYS = 100;

export function isValidRepoKey(key: string): boolean {
  return REPO_KEY_PATTERN.test(key.trim());
}

export function sanitizeRepoKeys(keys: unknown): string[] {
  if (!Array.isArray(keys)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of keys) {
    if (typeof item !== 'string') continue;
    const clean = item.trim();
    if (!clean || !REPO_KEY_PATTERN.test(clean) || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
    if (out.length >= MAX_REPO_KEYS) break;
  }
  return out;
}

export function parseRepoKeysInput(raw: string): { valid: string[]; invalid: string[] } {
  const tokens = raw
    .split(/[\s,;]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const valid: string[] = [];
  const invalid: string[] = [];
  const seen = new Set<string>();
  for (const tok of tokens) {
    if (REPO_KEY_PATTERN.test(tok)) {
      if (!seen.has(tok) && valid.length < MAX_REPO_KEYS) {
        seen.add(tok);
        valid.push(tok);
      }
    } else if (!invalid.includes(tok)) {
      invalid.push(tok);
    }
  }
  return { valid, invalid };
}

export function enforceMemoryAccessInvariants(policy: MemoryAccessPolicy): MemoryAccessPolicy {
  const mode: MemoryAccessMode = MEMORY_ACCESS_MODES.includes(policy.mode) ? policy.mode : 'none';
  if (mode === 'none') {
    return {
      mode: 'none',
      share_project_memory: false,
      share_project_repos: false,
      share_personal_memory: false,
      repo_keys: [],
      allow_write_project_memory: false,
    };
  }

  const shareProjectMemory = Boolean(policy.share_project_memory);
  const shareProjectRepos = Boolean(policy.share_project_repos);
  const sharePersonalMemory = mode === 'full_read' ? Boolean(policy.share_personal_memory) : false;
  const allowWriteProjectMemory = shareProjectMemory ? Boolean(policy.allow_write_project_memory) : false;
  const repoKeys = mode === 'selected_repos' ? sanitizeRepoKeys(policy.repo_keys) : [];

  return {
    mode,
    share_project_memory: shareProjectMemory,
    share_project_repos: shareProjectRepos,
    share_personal_memory: sharePersonalMemory,
    repo_keys: repoKeys,
    allow_write_project_memory: allowWriteProjectMemory,
  };
}

export function makePresetMemoryAccessPolicy(mode: MemoryAccessMode): MemoryAccessPolicy {
  switch (mode) {
    case 'project_only':
      return {
        mode: 'project_only',
        share_project_memory: true,
        share_project_repos: true,
        share_personal_memory: false,
        repo_keys: [],
        allow_write_project_memory: false,
      };
    case 'selected_repos':
      return {
        mode: 'selected_repos',
        share_project_memory: true,
        share_project_repos: true,
        share_personal_memory: false,
        repo_keys: [],
        allow_write_project_memory: false,
      };
    case 'full_read':
      return {
        mode: 'full_read',
        share_project_memory: true,
        share_project_repos: true,
        share_personal_memory: true,
        repo_keys: [],
        allow_write_project_memory: false,
      };
    case 'none':
    default:
      return {
        mode: 'none',
        share_project_memory: false,
        share_project_repos: false,
        share_personal_memory: false,
        repo_keys: [],
        allow_write_project_memory: false,
      };
  }
}

/**
 * Canonical default per §2.1 & Master's contract:
 * - Project share to a human (`user`) with right `work`/`decide`/`manage` -> `project_only`
 * - Agent share, standalone agent, view-only, account/conversation/file share -> `none` (explicit opt-in)
 */
export function defaultMemoryAccessForShare(params: {
  resourceType: string;
  granteeKind: 'user' | 'agent';
  right?: string;
}): MemoryAccessPolicy {
  const isProjectHumanWork =
    params.resourceType === 'project' &&
    params.granteeKind === 'user' &&
    (!params.right || params.right === 'work' || params.right === 'decide' || params.right === 'manage');
  return makePresetMemoryAccessPolicy(isProjectHumanWork ? 'project_only' : 'none');
}

export function normalizeMemoryAccessPolicy(raw: unknown): MemoryAccessPolicy {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return makePresetMemoryAccessPolicy('none');
  }
  const rec = raw as Record<string, unknown>;
  const rawMode = typeof rec.mode === 'string' ? rec.mode.trim().toLowerCase() : 'none';
  const mode: MemoryAccessMode = (MEMORY_ACCESS_MODES as readonly string[]).includes(rawMode)
    ? (rawMode as MemoryAccessMode)
    : 'none';
  const preset = makePresetMemoryAccessPolicy(mode);
  return enforceMemoryAccessInvariants({
    mode,
    share_project_memory:
      typeof rec.share_project_memory === 'boolean'
        ? rec.share_project_memory
        : preset.share_project_memory,
    share_project_repos:
      typeof rec.share_project_repos === 'boolean'
        ? rec.share_project_repos
        : preset.share_project_repos,
    share_personal_memory:
      typeof rec.share_personal_memory === 'boolean'
        ? rec.share_personal_memory
        : preset.share_personal_memory,
    repo_keys: Array.isArray(rec.repo_keys) ? sanitizeRepoKeys(rec.repo_keys) : preset.repo_keys,
    allow_write_project_memory:
      typeof rec.allow_write_project_memory === 'boolean'
        ? rec.allow_write_project_memory
        : preset.allow_write_project_memory,
  });
}

export function applyMemoryAccessMode(
  current: MemoryAccessPolicy,
  nextMode: MemoryAccessMode
): MemoryAccessPolicy {
  if (nextMode === 'none') {
    return makePresetMemoryAccessPolicy('none');
  }
  const keepWrite = current.mode === 'none' ? false : current.allow_write_project_memory;
  if (nextMode === 'project_only') {
    return enforceMemoryAccessInvariants({
      mode: 'project_only',
      share_project_memory: true,
      share_project_repos: true,
      share_personal_memory: false,
      repo_keys: [],
      allow_write_project_memory: keepWrite,
    });
  }
  if (nextMode === 'selected_repos') {
    return enforceMemoryAccessInvariants({
      mode: 'selected_repos',
      share_project_memory: true,
      share_project_repos: true,
      share_personal_memory: false,
      repo_keys: current.repo_keys,
      allow_write_project_memory: keepWrite,
    });
  }
  return enforceMemoryAccessInvariants({
    mode: 'full_read',
    share_project_memory: true,
    share_project_repos: true,
    share_personal_memory: true,
    repo_keys: [],
    allow_write_project_memory: keepWrite,
  });
}

export function validateMemoryAccessPolicy(
  policy: MemoryAccessPolicy
): { ok: true } | { ok: false; code: 'selected_repos_empty' } {
  const clean = enforceMemoryAccessInvariants(policy);
  if (clean.mode === 'selected_repos' && clean.repo_keys.length === 0) {
    return { ok: false, code: 'selected_repos_empty' };
  }
  return { ok: true };
}

export function extractShareMemoryAccessPolicy(
  constraints: Record<string, unknown> | null | undefined
): MemoryAccessPolicy | null {
  if (!constraints || typeof constraints !== 'object') return null;
  const raw = constraints.memory_access;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  return normalizeMemoryAccessPolicy(raw);
}

/**
 * Extracts and normalizes canonical `MemoryAccessPolicy` from Gateway
 * `GET/PATCH /v1/agent/sessions/{session_id}/memory-policy` responses.
 * Gateway returns `{ ok, session_id, owner_id, memory_access: {...}, source }`;
 * also supports legacy/wrapped `{ memory_policy }`, `{ policy }`, or flat policy shapes.
 */
export function extractAgentMemoryPolicyResponse(raw: unknown): MemoryAccessPolicy {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return makePresetMemoryAccessPolicy('none');
  }
  const rec = raw as Record<string, unknown>;
  const inner =
    rec.memory_access && typeof rec.memory_access === 'object' && !Array.isArray(rec.memory_access)
      ? rec.memory_access
      : rec.memory_policy && typeof rec.memory_policy === 'object' && !Array.isArray(rec.memory_policy)
        ? rec.memory_policy
        : rec.policy && typeof rec.policy === 'object' && !Array.isArray(rec.policy)
          ? rec.policy
          : rec;
  return normalizeMemoryAccessPolicy(inner);
}
