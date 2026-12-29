import { describe, expect, it } from 'vitest';
import {
  MAX_REPO_KEYS,
  MEMORY_ACCESS_MODES,
  SHARE_BILLING_MODES,
  applyMemoryAccessMode,
  defaultMemoryAccessForShare,
  enforceMemoryAccessInvariants,
  extractAgentMemoryPolicyResponse,
  extractShareMemoryAccessPolicy,
  isValidRepoKey,
  makePresetMemoryAccessPolicy,
  normalizeMemoryAccessPolicy,
  parseRepoKeysInput,
  sanitizeRepoKeys,
  validateMemoryAccessPolicy,
} from '../memoryAccessPolicy';
import {
  resolveChatMessageAuthor,
  resolveSteeringAttribution,
} from '../../features/conversations/chatFeed';

describe('sharing-project-layer-spec-v2 — MemoryAccessPolicy (§2.1, §2.4, §3.2)', () => {
  it('exposes canonical modes and share billing modes', () => {
    expect(MEMORY_ACCESS_MODES).toEqual(['none', 'project_only', 'selected_repos', 'full_read']);
    expect(SHARE_BILLING_MODES).toEqual(['owner_wallet', 'member_cap', 'member_wallet']);
  });

  it('enforces all server-side 422 invariants automatically', () => {
    // 1. mode === 'none' forces all booleans false and repo_keys []
    expect(
      enforceMemoryAccessInvariants({
        mode: 'none',
        share_project_memory: true,
        share_project_repos: true,
        share_personal_memory: true,
        repo_keys: ['repo-a'],
        allow_write_project_memory: true,
      })
    ).toEqual({
      mode: 'none',
      share_project_memory: false,
      share_project_repos: false,
      share_personal_memory: false,
      repo_keys: [],
      allow_write_project_memory: false,
    });

    // 2. share_personal_memory === true allowed ONLY when mode === 'full_read'
    const projOnly = enforceMemoryAccessInvariants({
      mode: 'project_only',
      share_project_memory: true,
      share_project_repos: true,
      share_personal_memory: true,
      repo_keys: ['repo-a'],
      allow_write_project_memory: true,
    });
    expect(projOnly.share_personal_memory).toBe(false);
    expect(projOnly.repo_keys).toEqual([]);
    expect(projOnly.allow_write_project_memory).toBe(true);

    const fullRead = enforceMemoryAccessInvariants({
      mode: 'full_read',
      share_project_memory: true,
      share_project_repos: true,
      share_personal_memory: true,
      repo_keys: ['repo-a'],
      allow_write_project_memory: false,
    });
    expect(fullRead.share_personal_memory).toBe(true);
    expect(fullRead.repo_keys).toEqual([]);

    // 3. allow_write_project_memory === true requires share_project_memory === true
    const noProjWrite = enforceMemoryAccessInvariants({
      mode: 'project_only',
      share_project_memory: false,
      share_project_repos: true,
      share_personal_memory: false,
      repo_keys: [],
      allow_write_project_memory: true,
    });
    expect(noProjWrite.allow_write_project_memory).toBe(false);

    // 4. selected_repos keeps only valid unique repo_keys (max 100)
    const selected = enforceMemoryAccessInvariants({
      mode: 'selected_repos',
      share_project_memory: true,
      share_project_repos: true,
      share_personal_memory: true,
      repo_keys: ['imperal-cloud', 'imperal-cloud', '../bad', 'webbee_desktop.v2', ''],
      allow_write_project_memory: false,
    });
    expect(selected.share_personal_memory).toBe(false);
    expect(selected.repo_keys).toEqual(['imperal-cloud', 'webbee_desktop.v2']);
  });

  it('validates repo_keys pattern, max length, and non-empty requirement in selected_repos mode', () => {
    expect(isValidRepoKey('imperal-cloud')).toBe(true);
    expect(isValidRepoKey('webbee_desktop.2')).toBe(true);
    expect(isValidRepoKey('.hidden')).toBe(false);
    expect(isValidRepoKey('bad/slash')).toBe(false);

    const many = Array.from({ length: MAX_REPO_KEYS + 25 }, (_, i) => `repo_${i}`);
    expect(sanitizeRepoKeys(many)).toHaveLength(MAX_REPO_KEYS);

    const parsed = parseRepoKeysInput('repo-a, repo_b; ../evil repo.c repo-a');
    expect(parsed.valid).toEqual(['repo-a', 'repo_b', 'repo.c']);
    expect(parsed.invalid).toEqual(['../evil']);

    expect(validateMemoryAccessPolicy(makePresetMemoryAccessPolicy('selected_repos'))).toEqual({
      ok: false,
      code: 'selected_repos_empty',
    });
    expect(
      validateMemoryAccessPolicy({
        ...makePresetMemoryAccessPolicy('selected_repos'),
        repo_keys: ['webbee-code-desktop'],
      })
    ).toEqual({ ok: true });
  });

  it('applies canonical defaults per resource type, grantee kind, and right', () => {
    // Human project share with work/decide/manage -> project_only
    expect(
      defaultMemoryAccessForShare({ resourceType: 'project', granteeKind: 'user', right: 'work' }).mode
    ).toBe('project_only');
    expect(
      defaultMemoryAccessForShare({ resourceType: 'project', granteeKind: 'user', right: 'decide' }).mode
    ).toBe('project_only');
    expect(
      defaultMemoryAccessForShare({ resourceType: 'project', granteeKind: 'user', right: 'manage' }).mode
    ).toBe('project_only');

    // View-only, agent share, conversation/account share -> strict opt-in ('none')
    expect(
      defaultMemoryAccessForShare({ resourceType: 'project', granteeKind: 'user', right: 'view' }).mode
    ).toBe('none');
    expect(
      defaultMemoryAccessForShare({ resourceType: 'project', granteeKind: 'agent', right: 'work' }).mode
    ).toBe('none');
    expect(
      defaultMemoryAccessForShare({ resourceType: 'conversation', granteeKind: 'user', right: 'work' }).mode
    ).toBe('none');
    expect(
      defaultMemoryAccessForShare({ resourceType: 'account', granteeKind: 'user', right: 'work' }).mode
    ).toBe('none');
  });

  it('normalizes raw payloads, mode transitions, and share constraints extraction safely', () => {
    expect(normalizeMemoryAccessPolicy(null).mode).toBe('none');
    expect(normalizeMemoryAccessPolicy({ mode: 'unknown' }).mode).toBe('none');

    const switched = applyMemoryAccessMode(
      { ...makePresetMemoryAccessPolicy('project_only'), allow_write_project_memory: true },
      'full_read'
    );
    expect(switched.mode).toBe('full_read');
    expect(switched.share_personal_memory).toBe(true);
    expect(switched.allow_write_project_memory).toBe(true);

    const reset = applyMemoryAccessMode(switched, 'none');
    expect(reset.allow_write_project_memory).toBe(false);
    expect(reset.share_personal_memory).toBe(false);

    expect(extractShareMemoryAccessPolicy(null)).toBeNull();
    expect(extractShareMemoryAccessPolicy({})).toBeNull();
    expect(
      extractShareMemoryAccessPolicy({
        memory_access: { mode: 'project_only', share_personal_memory: true },
      })
    ).toEqual({
      mode: 'project_only',
      share_project_memory: true,
      share_project_repos: true,
      share_personal_memory: false,
      repo_keys: [],
      allow_write_project_memory: false,
    });
  });

  it('extracts canonical memory_access from Gateway GET/PATCH /v1/agent/sessions/{id}/memory-policy responses', () => {
    // Canonical Gateway AgentMemoryPolicyResponse shape (app/agent_sessions/remote_router.py)
    expect(
      extractAgentMemoryPolicyResponse({
        ok: true,
        session_id: 'marathon-imp_u_owner-rabc',
        owner_id: 'imp_u_owner',
        memory_access: {
          mode: 'full_read',
          share_project_memory: true,
          share_project_repos: true,
          share_personal_memory: true,
          repo_keys: [],
          allow_write_project_memory: true,
        },
        source: 'vault',
      })
    ).toEqual({
      mode: 'full_read',
      share_project_memory: true,
      share_project_repos: true,
      share_personal_memory: true,
      repo_keys: [],
      allow_write_project_memory: true,
    });

    // Legacy / wrapped shapes and flat shape remain supported
    expect(
      extractAgentMemoryPolicyResponse({
        memory_policy: { mode: 'selected_repos', repo_keys: ['repo-a'] },
      })
    ).toEqual({
      mode: 'selected_repos',
      share_project_memory: true,
      share_project_repos: true,
      share_personal_memory: false,
      repo_keys: ['repo-a'],
      allow_write_project_memory: false,
    });

    expect(extractAgentMemoryPolicyResponse({ policy: { mode: 'project_only' } }).mode).toBe('project_only');
    expect(extractAgentMemoryPolicyResponse({ mode: 'full_read' }).share_personal_memory).toBe(true);
    expect(extractAgentMemoryPolicyResponse(null).mode).toBe('none');
  });
});

describe('sharing-project-layer-spec-v2 — Steering Attribution (§5) & Author (§9.2)', () => {
  it('returns null for normal user/assistant messages', () => {
    expect(
      resolveSteeringAttribution({
        role: 'user',
        type: 'message',
        surface: 'desktop',
        actor_id: 'imp_u_val',
      })
    ).toBeNull();
  });

  it('resolves steer and poke attribution from metadata, raw, and top-level SSE fields', () => {
    const steer = resolveSteeringAttribution({
      role: 'user',
      surface: 'web-panel',
      metadata: {
        kind: 'steer',
        actor_label: 'Ignat',
        surface: 'web-panel',
      },
    });
    expect(steer).toEqual({
      kind: 'steer',
      actorLabel: 'Ignat',
      surface: 'web',
      rawSurface: 'web-panel',
    });

    const pokeFallback = resolveSteeringAttribution({
      role: 'user',
      type: 'poke',
      actor_id: 'imp_u_member',
      raw: {
        surface: 'ios',
      },
    });
    expect(pokeFallback).toEqual({
      kind: 'poke',
      actorLabel: 'imp_u_member',
      surface: 'ios',
      rawSurface: 'ios',
    });

    const fromRawMeta = resolveSteeringAttribution({
      role: 'user',
      raw: {
        metadata: {
          kind: 'steer',
          actor_label: 'Valentin',
          surface: 'telegram',
        },
      },
    });
    expect(fromRawMeta).toEqual({
      kind: 'steer',
      actorLabel: 'Valentin',
      surface: 'telegram',
      rawSurface: 'telegram',
    });
  });

  it('resolves message author label only in shared threads', () => {
    expect(resolveChatMessageAuthor({ role: 'user', author_label: 'Ignat' }, false)).toBeUndefined();
    expect(resolveChatMessageAuthor({ role: 'user', author_label: 'Ignat' }, true)).toBe('Ignat');
    expect(
      resolveChatMessageAuthor({ role: 'user', raw: { actor_label: 'Maria' } }, true)
    ).toBe('Maria');
  });
});
