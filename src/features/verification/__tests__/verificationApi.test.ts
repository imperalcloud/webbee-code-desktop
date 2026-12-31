import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  VerificationApiClient,
  VerificationApiError,
  buildPreviewVerificationSnapshot,
  extractLiveAgentThought,
  isPlanOrChecklistLine,
  normalizeActiveSession,
  normalizeDeviceUserCode,
  parseLiveAgentActivity,
  pendingDeviceKeyExpiresIn,
} from '../verificationApi';

describe('normalizeDeviceUserCode', () => {
  it('strips spaces/punctuation, uppercases, and formats 8-char codes as XXXX-XXXX', () => {
    expect(normalizeDeviceUserCode('  ab12 cd34 ')).toBe('AB12-CD34');
    expect(normalizeDeviceUserCode('wxyz-9876')).toBe('WXYZ-9876');
    expect(normalizeDeviceUserCode('a1b2c3d4')).toBe('A1B2-C3D4');
  });

  it('preserves non-8-char alphanumeric codes trimmed and uppercased', () => {
    expect(normalizeDeviceUserCode('  abc-123  ')).toBe('ABC123');
    expect(normalizeDeviceUserCode('')).toBe('');
  });
});

describe('VerificationApiClient', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('fetches active confirmations without TS-attached Bearer header and derives human_only from requires_panel_release', async () => {
    const captured: { url: string; auth: string | null }[] = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      captured.push({ url: String(input), auth: headers.get('Authorization') });
      return new Response(
        JSON.stringify({
          confirmations: [
            {
              confirmation_id: 'cnf_money_1',
              action: 'billing.topup',
              app_id: 'billing',
              params: { amount: 25 },
              user_id: 'imp_u_1',
              status: 'pending',
              requires_panel_release: true,
              ttl: 300,
            },
            {
              confirmation_id: 'cnf_ops_2',
              action: 'shell.run',
              app_id: 'coding-remote',
              user_id: 'imp_u_1',
              status: 'pending',
              requires_panel_release: false,
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    const client = new VerificationApiClient('https://auth.imperal.io/', 'jwt-token-123');
    const gates = await client.listActiveConfirmations();

    expect(captured).toEqual([
      {
        url: 'https://auth.imperal.io/v1/confirmations/active',
        auth: null,
      },
    ]);
    expect(gates).toHaveLength(2);
    expect(gates[0]).toMatchObject({
      confirmation_id: 'cnf_money_1',
      requires_panel_release: true,
      human_only: true,
    });
    expect(gates[1]).toMatchObject({
      confirmation_id: 'cnf_ops_2',
      requires_panel_release: false,
      human_only: false,
    });
  });

  it('approves a CLI/Desktop device code via POST /v1/auth/cli/device/approve with normalized user_code', async () => {
    let seenUrl = '';
    let seenMethod = '';
    let seenBody = '';
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      seenUrl = String(input);
      seenMethod = init?.method ?? 'GET';
      seenBody = String(init?.body ?? '');
      return new Response(JSON.stringify({ ok: true, status: 'approved' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const client = new VerificationApiClient('https://auth.imperal.io', 'jwt-token-123');
    const res = await client.approveDeviceCode(' ab12 cd34 ');

    expect(seenUrl).toBe('https://auth.imperal.io/v1/auth/cli/device/approve');
    expect(seenMethod).toBe('POST');
    expect(JSON.parse(seenBody)).toEqual({ user_code: 'AB12-CD34' });
    expect(res.ok).toBe(true);
    expect(res.user_code).toBe('AB12-CD34');
  });

  it('approves a waiting device key with the signature fields the gateway takes, and denies it', async () => {
    const seen: { url: string; method?: string; body?: string }[] = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      seen.push({ url: String(input), method: init?.method, body: init?.body as string | undefined });
      return new Response(JSON.stringify({ status: 'approved' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;
    const client = new VerificationApiClient('https://auth.imperal.io', 'jwt-token-123');
    await client.approvePendingDeviceKey('pk_1', { device_assertion: 'MEUC', nonce: 'n'.repeat(32), ts: 1797000000 });
    await client.denyPendingDeviceKey('pk_1');
    expect(seen[0].url).toBe('https://auth.imperal.io/v1/auth/sessions/device-key/pending/pk_1/approve');
    expect(JSON.parse(seen[0].body!)).toEqual({ device_assertion: 'MEUC', device_nonce: 'n'.repeat(32), device_ts: 1797000000 });
    expect(seen[1].url).toBe('https://auth.imperal.io/v1/auth/sessions/device-key/pending/pk_1/deny');
    expect(seen[1].method).toBe('POST');
  });

  it('lists open sign-in requests and denies one by its id, without a code', async () => {
    const seen: string[] = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      seen.push(String(input));
      const body = String(input).endsWith('/requests')
        ? { requests: [{ request_id: 'r1', device_name: 'MacBook', created_at: '2026-12-18T01:00:00Z', expires_in: 600 }, { nope: 1 }] }
        : { status: 'denied' };
      return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;
    const client = new VerificationApiClient('https://auth.imperal.io', 'jwt-token-123');
    const list = await client.listSignInRequests();
    expect(list).toHaveLength(1);
    expect(list[0].request_id).toBe('r1');
    expect(list[0].expires_in).toBe(600);
    await client.denySignInRequest('r1');
    expect(seen[1]).toBe('https://auth.imperal.io/v1/auth/cli/device/requests/r1/deny');
  });

  it('rejects empty device code locally without hitting network', async () => {
    const spy = vi.fn();
    globalThis.fetch = spy as unknown as typeof fetch;
    const client = new VerificationApiClient('https://auth.imperal.io', 'jwt-token-123');
    await expect(client.approveDeviceCode('   ')).rejects.toThrow(VerificationApiError);
    expect(spy).not.toHaveBeenCalled();
  });

  it('propagates structured 403 money-release error on POST /v1/confirmations/{id}/confirm', async () => {
    globalThis.fetch = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          detail: 'money release requires an authenticated panel session',
          error: 'panel_release_required',
        }),
        { status: 403, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    const client = new VerificationApiClient('https://auth.imperal.io', 'jwt-token-123');
    try {
      await client.decideConfirmation('cnf_money_1', 'confirm');
      expect.unreachable('should have thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(VerificationApiError);
      const apiErr = err as VerificationApiError;
      expect(apiErr.status).toBe(403);
      expect(apiErr.isPanelReleaseOnly).toBe(true);
      expect(apiErr.isAlreadyResolved).toBe(false);
    }
  });

  it('calls Decision v1 POST /v1/confirmations/{id}/decide without step and recognizes 409 already-resolved', async () => {
    let seenUrl = '';
    let seenBody: Record<string, unknown> = {};
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      seenUrl = String(input);
      seenBody = JSON.parse(String(init?.body ?? '{}'));
      return new Response(JSON.stringify({ detail: 'already decided' }), {
        status: 409,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const client = new VerificationApiClient('https://auth.imperal.io', 'jwt-token-123');
    try {
      await client.decideConfirmation('cnf_42', 'reject', { actionId: 'act_9' });
      expect.unreachable('should have thrown');
    } catch (err) {
      expect(seenUrl).toBe('https://auth.imperal.io/v1/confirmations/cnf_42/decide');
      expect(seenBody).toEqual({
        decision: 'reject',
        action_id: 'act_9',
      });
      expect(seenBody).not.toHaveProperty('confirmation_id');
      expect(seenBody).not.toHaveProperty('step');
      expect(err).toBeInstanceOf(VerificationApiError);
      expect((err as VerificationApiError).isAlreadyResolved).toBe(true);
    }
  });

  it('supports Decision v1 approve/answer with device_assertion and falls back to legacy /confirm on 404', async () => {
    const requests: Array<{ url: string; body: Record<string, unknown> }> = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const body = JSON.parse(String(init?.body ?? '{}'));
      requests.push({ url, body });

      if (url.endsWith('/cnf_ans/decide')) {
        return new Response(
          JSON.stringify({ ok: true, confirmation_id: 'cnf_ans', status: 'answered' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.endsWith('/cnf_legacy/decide')) {
        return new Response(JSON.stringify({ detail: 'Not Found' }), { status: 404 });
      }
      if (url.endsWith('/cnf_legacy/confirm')) {
        return new Response(
          JSON.stringify({ ok: true, confirmation_id: 'cnf_legacy', status: 'confirmed' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    const client = new VerificationApiClient('https://auth.imperal.io', 'jwt-token-123');
    const answered = await client.decideConfirmation('cnf_ans', 'answer', {
      actionId: 'act_q1',
      answer: 'Proceed with main branch',
      deviceAssertion: 'dev_sig_macos_1',
    });
    expect(answered.ok).toBe(true);
    expect(answered.status).toBe('answered');
    expect(requests[0].body).toEqual({
      decision: 'answer',
      action_id: 'act_q1',
      text: 'Proceed with main branch',
      device_assertion: 'dev_sig_macos_1',
    });
    expect(requests[0].body).not.toHaveProperty('confirmation_id');
    expect(requests[0].body).not.toHaveProperty('answer');
    expect(requests[0].body).not.toHaveProperty('step');

    const fallback = await client.decideConfirmation('cnf_legacy', 'approve');
    expect(fallback.ok).toBe(true);
    expect(fallback.status).toBe('confirmed');
    expect(requests.map((r) => r.url)).toEqual([
      'https://auth.imperal.io/v1/confirmations/cnf_ans/decide',
      'https://auth.imperal.io/v1/confirmations/cnf_legacy/decide',
      'https://auth.imperal.io/v1/confirmations/cnf_legacy/confirm',
    ]);
  });

  it('lists and revokes sessions via /v1/auth/sessions*', async () => {
    const calls: string[] = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push(`${init?.method ?? 'GET'} ${url}`);
      if (url.endsWith('/v1/auth/sessions')) {
        return new Response(
          JSON.stringify({
            sessions: [
              { session_id: 's1', device_name: 'iPhone 16 Pro', surface: 'ios-phone', is_current: true },
              { session_id: 's2', device_name: 'MacBook Pro', surface: 'desktop', is_current: false },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.endsWith('/revoke-others')) {
        return new Response(JSON.stringify({ ok: true, revoked_count: 1 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const client = new VerificationApiClient('https://auth.imperal.io', 'jwt-token-123');
    const sessions = await client.listAuthSessions();
    expect(sessions).toHaveLength(2);
    expect(sessions[0].is_current).toBe(true);

    await client.revokeSession('s2');
    const others = await client.revokeOtherSessions();
    expect(others.revoked_count).toBe(1);
    expect(calls).toEqual([
      'GET https://auth.imperal.io/v1/auth/sessions',
      'POST https://auth.imperal.io/v1/auth/sessions/s2/revoke',
      'POST https://auth.imperal.io/v1/auth/sessions/revoke-others',
    ]);
  });

  it('degrades gracefully in fetchSnapshot when one endpoint fails', async () => {
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/v1/confirmations/active')) {
        return new Response(JSON.stringify({ confirmations: [] }), { status: 200 });
      }
      if (url.includes('/v1/auth/sessions')) {
        return new Response(JSON.stringify({ detail: 'upstream busy' }), { status: 503 });
      }
      if (url.includes('/v1/agents/rooms')) {
        return new Response(
          JSON.stringify({
            rooms: [
              {
                room_id: 'rm_1',
                name: 'Imperal Core',
                members: [
                  { session_id: 'sess_a', title: 'Master Sister', role: 'master', state: 'work' },
                ],
              },
            ],
          }),
          { status: 200 }
        );
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    const client = new VerificationApiClient('https://auth.imperal.io', 'jwt-token-123');
    const snap = await client.fetchSnapshot();

    expect(snap.confirmations).toEqual([]);
    expect(snap.sessions).toEqual([]);
    expect(snap.rooms).toHaveLength(1);
    expect(snap.agents).toHaveLength(1);
    expect(snap.agents[0].state).toBe('work');
    expect(snap.errors.sessions).toBeTruthy();
    expect(snap.errors.confirmations).toBeUndefined();
    expect(snap.errors.agents).toBeUndefined();
  });

  it('denies a CLI/Desktop device code via POST /v1/auth/cli/device/deny with normalized user_code', async () => {
    let seenUrl = '';
    let seenMethod = '';
    let seenBody = '';
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      seenUrl = String(input);
      seenMethod = init?.method ?? 'GET';
      seenBody = String(init?.body ?? '');
      return new Response(JSON.stringify({ status: 'denied' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const client = new VerificationApiClient('https://auth.imperal.io', 'jwt-token-123');
    const res = await client.denyDeviceCode(' ab12 cd34 ');

    expect(seenUrl).toBe('https://auth.imperal.io/v1/auth/cli/device/deny');
    expect(seenMethod).toBe('POST');
    expect(JSON.parse(seenBody)).toEqual({ user_code: 'AB12-CD34' });
    expect(res).toMatchObject({
      ok: true,
      status: 'denied',
      user_code: 'AB12-CD34',
    });
  });

  it('returns graceful unsupported fallback from denyDeviceCode on 404 before gateway rollout', async () => {
    globalThis.fetch = vi.fn(async () => {
      return new Response(JSON.stringify({ detail: 'Not Found' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const client = new VerificationApiClient('https://auth.imperal.io', 'jwt-token-123');
    const res = await client.denyDeviceCode('WXYZ-1234');

    expect(res).toMatchObject({
      ok: false,
      status: 'unsupported',
      unsupported: true,
      user_code: 'WXYZ-1234',
    });
  });

  it('fetches GET /v1/agents + GET /v1/agents/live-sessions and deduplicates merged sessions', async () => {
    const calls: string[] = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      calls.push(url);
      if (url.endsWith('/v1/agents')) {
        return new Response(
          JSON.stringify({
            nodes: [
              {
                id: 'sess_shared',
                name: 'Master Sister',
                state: 'work',
                room_name: 'Imperal Core',
              },
            ],
            rooms: [
              {
                id: 'rm_core',
                name: 'Imperal Core',
                member_count: 1,
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.endsWith('/v1/agents/live-sessions')) {
        return new Response(
          JSON.stringify({
            user_id: 'imp_u_1',
            sessions: [
              {
                session_id: 'sess_shared',
                title: 'Master Sister',
                surface: 'terminal',
                status: 'running',
                task: 'Reviewing PR',
              },
              {
                session_id: 'sess_live_only',
                title: 'Gateway Worker',
                surface: 'terminal',
                status: 'waiting',
                project: 'imperal-auth-gateway',
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    const client = new VerificationApiClient('https://auth.imperal.io', 'jwt-token-123');
    const overview = await client.getAgentsOverview();

    expect(calls).toContain('https://auth.imperal.io/v1/agents');
    expect(calls).toContain('https://auth.imperal.io/v1/agents/live-sessions');
    expect(overview.rooms).toHaveLength(1);
    expect(overview.agents).toHaveLength(2);
    const shared = overview.agents.find((a) => a.id === 'sess_shared');
    const liveOnly = overview.agents.find((a) => a.id === 'sess_live_only');
    expect(shared?.roomName).toBe('Imperal Core');
    expect(shared?.task).toBe('Reviewing PR');
    expect(shared?.source).toBe('merged');
    expect(liveOnly?.source).toBe('live-sessions');
    expect(liveOnly?.state).toBe('wait');
  });

  it('falls back from GET /v1/agents to GET /v1/agents/rooms on 404 and ignores 404 from /v1/agents/live-sessions', async () => {
    const calls: string[] = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      calls.push(url);
      if (url.endsWith('/v1/agents')) {
        return new Response(JSON.stringify({ detail: 'Not Found' }), { status: 404 });
      }
      if (url.endsWith('/v1/agents/rooms')) {
        return new Response(
          JSON.stringify({
            rooms: [
              {
                id: 'room_fallback',
                name: 'Fallback Room',
                members: [{ id: 'sess_fb', title: 'Agent FB', state: 'work' }],
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.endsWith('/v1/agents/live-sessions')) {
        return new Response(JSON.stringify({ detail: 'Not Found' }), { status: 404 });
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    const client = new VerificationApiClient('https://auth.imperal.io', 'jwt-token-123');
    const overview = await client.getAgentsOverview();

    expect(calls).toContain('https://auth.imperal.io/v1/agents');
    expect(calls).toContain('https://auth.imperal.io/v1/agents/rooms');
    expect(calls).toContain('https://auth.imperal.io/v1/agents/live-sessions');
    expect(overview.rooms).toHaveLength(1);
    expect(overview.agents).toHaveLength(1);
    expect(overview.agents[0].id).toBe('sess_fb');
    expect(overview.agents[0].source).toBe('rooms');
  });

  it('provides a realistic preview snapshot with money-release & standard gates', () => {
    const preview = buildPreviewVerificationSnapshot();
    expect(preview.confirmations.length).toBeGreaterThanOrEqual(2);
    expect(preview.confirmations.some((g) => g.requires_panel_release)).toBe(true);
    expect(preview.confirmations.some((g) => !g.requires_panel_release)).toBe(true);
    expect(preview.sessions.length).toBeGreaterThanOrEqual(2);
    expect(preview.agents.length).toBeGreaterThanOrEqual(2);
  });
});

describe('MCP sessions from live-sessions (gateway 12-13)', () => {
  it('reads an AI agent with an ISO moved_at, its role and running state', async () => {
    const { normalizeLiveSessionsPayload } = await import('../verificationApi');
    const iso = new Date(Date.now() - 30_000).toISOString();
    const [a] = normalizeLiveSessionsPayload({
      sessions: [{ session_id: 'mcp-imp_u_x-a9daef', surface: 'mcp', kind: 'mcp', status: 'running', moved_at: iso, label: 'master', role: 'master', task: 'Webbee Desktop' }],
    });
    expect(a.surface).toBe('mcp');
    expect(a.state).toBe('work');
    expect(a.title).toBe('master');
    expect(Math.abs((a.moved_at ?? 0) - Math.floor(Date.parse(iso) / 1000))).toBeLessThanOrEqual(1);
  });
});

describe('a working live session wins over its room record', () => {
  it('room says waiting, live says running -> working', async () => {
    const { mergeAgentSessions } = await import('../verificationApi');
    const [a] = mergeAgentSessions(
      [{ id: 'mcp-x', state: 'wait', source: 'rooms' }],
      [{ id: 'mcp-x', state: 'work', source: 'live-sessions', moved_at: 1 }]
    );
    expect(a.state).toBe('work');
  });
});


describe('a session\'s device key', () => {
  it('keeps a pending key, so the open desktop can show the device that waits', () => {
    const s = normalizeActiveSession({
      session_id: 's2',
      device_key: { has_key: false, key_kind: 'secure_enclave', device_name: 'MacBook Air', pending_id: 'pk_1' },
    });
    expect(s?.device_key).toEqual({ has_key: false, key_kind: 'secure_enclave', device_name: 'MacBook Air', pending_id: 'pk_1' });
  });

  it('reads no pending when the gateway sends none', () => {
    expect(normalizeActiveSession({ session_id: 's1', device_key: { has_key: true } })?.device_key?.pending_id).toBeNull();
    expect(normalizeActiveSession({ session_id: 's1' })?.device_key).toBeUndefined();
  });
});

describe('how long a pending device key has left', () => {
  const now = Date.parse('2026-12-17T12:00:00Z');
  it('counts down from 600 s after it asked, in epoch seconds, ms or ISO', () => {
    expect(pendingDeviceKeyExpiresIn(now / 1000 - 60, now)).toBe(540);
    expect(pendingDeviceKeyExpiresIn(now - 120_000, now)).toBe(480);
    expect(pendingDeviceKeyExpiresIn('2026-12-17T11:58:00Z', now)).toBe(480);
  });
  it('stops at zero and says nothing when the time is unknown', () => {
    expect(pendingDeviceKeyExpiresIn(now / 1000 - 3600, now)).toBe(0);
    expect(pendingDeviceKeyExpiresIn(undefined, now)).toBeUndefined();
    expect(pendingDeviceKeyExpiresIn('not a date', now)).toBeUndefined();
  });
});

describe('enriched GET /v1/agents/live-sessions SSoT contract (locality, activity_state, tandem, actions)', () => {
  it('parses locality, is_local_device, location_label, activity_state, current_activity, tandem.goal and actions.chat_path', async () => {
    const { normalizeLiveSessionsPayload, mergeAgentSessions, withLiveState } = await import('../verificationApi');
    const [agent] = normalizeLiveSessionsPayload({
      user_id: 'imp_u_1',
      locality_summary: { local: 1, remote: 0, cloud: 0 },
      sessions: [
        {
          session_id: 'mcp-imp_u_1-abc123',
          title: 'Claude Code',
          category: 'mcp',
          locality: 'local',
          is_local_device: true,
          location_label: 'This Mac',
          status: 'idle',
          busy: false,
          needs_user: false,
          activity_state: 'waiting_user',
          current_activity: 'Waiting for deploy approval',
          device: {
            id: 'cli-pop-mac',
            name: 'MacBook Pro',
            host: 'macbook.local',
            machine_id: 'a1b2c3d4e5f64789abcd0123456789ef',
            client: 'imperal-mcp',
          },
          project: { name: 'webbee-code-desktop', repo_key: 'imperalcloud/webbee-code-desktop', cwd: '/work/desktop' },
          tandem: {
            room_id: 'rm_eco',
            room_name: 'Imperal Cloud Ecosystem',
            goal: 'Align v0.2.28 contract',
            role: 'member',
            peers: [{ session_id: 's_master', label: 'Master Sister', role: 'master', status: 'work', category: 'mcp' }],
          },
          actions: { can_reply: true, can_open_chat: true, can_poke: true, chat_path: '/conversations/mcp-imp_u_1-abc123' },
        },
      ],
    });

    expect(agent).toMatchObject({
      id: 'mcp-imp_u_1-abc123',
      category: 'mcp',
      locality: 'local',
      is_local_device: true,
      location_label: 'This Mac',
      state: 'wait',
      activity_state: 'waiting',
      current_activity: 'Waiting for deploy approval',
      machine_id: 'a1b2c3d4e5f64789abcd0123456789ef',
      project: 'webbee-code-desktop',
      roomName: 'Imperal Cloud Ecosystem',
      tandem: {
        room_id: 'rm_eco',
        room_name: 'Imperal Cloud Ecosystem',
        goal: 'Align v0.2.28 contract',
        role: 'member',
        peers: [{ session_id: 's_master', label: 'Master Sister', role: 'master', status: 'work', category: 'mcp' }],
      },
      actions: {
        can_reply: true,
        can_open_chat: true,
        can_poke: true,
        chat_path: '/conversations/mcp-imp_u_1-abc123',
      },
    });

    const merged = mergeAgentSessions([{ id: 'mcp-imp_u_1-abc123', state: 'idle', source: 'rooms' }], [agent]);
    expect(merged[0].state).toBe('wait');
    expect(merged[0].locality).toBe('local');
    expect(merged[0].current_activity).toBe('Waiting for deploy approval');

    const promoted = withLiveState([{ id: 's_work', state: 'idle', activity_state: 'working' }]);
    expect(promoted[0].state).toBe('work');
  });

  it('preserves shared, shared_via, project_id, owner_id and access.kind=shared_in for project-shared agents across normalize + merge', async () => {
    const { normalizeLiveSessionsPayload, mergeAgentSessions } = await import('../verificationApi');
    const [sharedAgent] = normalizeLiveSessionsPayload({
      user_id: 'imp_u_ignat',
      sessions: [
        {
          session_id: 'marathon-imp_u_valentin-s77',
          title: 'Valentin Desktop Agent',
          category: 'desktop',
          surface: 'desktop',
          status: 'running',
          busy: true,
          shared: true,
          shared_via: 'project',
          owner_id: 'imp_u_valentin',
          owner_label: 'Valentin',
          project_id: 'proj_shared_ignat',
          access: {
            kind: 'shared_in',
            via: 'project',
            right: 'operate',
            role: 'editor',
            owner_id: 'imp_u_valentin',
            owner_label: 'Valentin',
            share_id: 'sh_proj_1',
            capabilities: ['read', 'write', 'poke'],
          },
        },
      ],
    });

    expect(sharedAgent).toMatchObject({
      id: 'marathon-imp_u_valentin-s77',
      project_id: 'proj_shared_ignat',
      owner_id: 'imp_u_valentin',
      owner_label: 'Valentin',
      shared: true,
      shared_via: 'project',
      access: {
        kind: 'shared_in',
        via: 'project',
        right: 'operate',
        role: 'editor',
        owner_id: 'imp_u_valentin',
        owner_label: 'Valentin',
      },
    });

    const merged = mergeAgentSessions([], [sharedAgent]);
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({
      id: 'marathon-imp_u_valentin-s77',
      project_id: 'proj_shared_ignat',
      shared: true,
      shared_via: 'project',
      access: { kind: 'shared_in', via: 'project' },
    });

    const [gatewayShaped] = normalizeLiveSessionsPayload({
      user_id: 'imp_u_ignat',
      sessions: [
        {
          session_id: 'marathon-imp_u_valentin-s78',
          title: 'Valentin Shared via Gateway f1188262',
          category: 'desktop',
          surface: 'desktop',
          status: 'running',
          busy: true,
          is_shared: true,
          via: 'project',
          owner_id: 'imp_u_valentin',
          owner_label: 'Valentin',
          project_id: 'proj_shared_ignat',
          share_id: 'sh_proj_2',
        },
      ],
    });
    expect(gatewayShaped).toMatchObject({
      id: 'marathon-imp_u_valentin-s78',
      project_id: 'proj_shared_ignat',
      owner_id: 'imp_u_valentin',
      owner_label: 'Valentin',
      share_id: 'sh_proj_2',
      shared: true,
      shared_via: 'project',
    });
  });
});

describe('Variant B shared confirmations wire contract (OpenAPI sha256=e0d40510dd16)', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('supports include_shared & owner_id query params on GET /v1/confirmations/active and parses owner_id, owner_label, access', async () => {
    const urls: string[] = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      urls.push(String(input));
      return new Response(
        JSON.stringify({
          confirmations: [
            {
              confirmation_id: 'cnf_shared_1',
              action: 'shell.run',
              app_id: 'coding-remote',
              user_id: 'imp_u_owner',
              owner_id: 'imp_u_owner',
              owner_label: 'Alice',
              status: 'pending',
              requires_panel_release: false,
              access: {
                kind: 'shared_in',
                right: 'decide',
                via: 'project',
                share_id: 'sh_99',
                capabilities: ['read', 'approve'],
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    const client = new VerificationApiClient('https://auth.imperal.io', 'jwt-token-123');
    const shared = await client.listActiveConfirmations({ includeShared: true });
    const byOwner = await client.listActiveConfirmations({ ownerId: 'imp_u_owner' });

    expect(urls).toEqual([
      'https://auth.imperal.io/v1/confirmations/active?include_shared=true',
      'https://auth.imperal.io/v1/confirmations/active?owner_id=imp_u_owner',
    ]);
    expect(shared).toHaveLength(1);
    expect(shared[0]).toMatchObject({
      confirmation_id: 'cnf_shared_1',
      owner_id: 'imp_u_owner',
      owner_label: 'Alice',
      access: {
        kind: 'shared_in',
        right: 'decide',
        via: 'project',
        share_id: 'sh_99',
        capabilities: ['read', 'approve'],
      },
    });
    expect(byOwner).toHaveLength(1);
  });

  it('sends owner_id in POST /v1/confirmations/{id}/decide body and parses owner_id + decided_by from response', async () => {
    let seenUrl = '';
    let seenBody: Record<string, unknown> = {};
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      seenUrl = String(input);
      seenBody = JSON.parse(String(init?.body ?? '{}'));
      return new Response(
        JSON.stringify({
          ok: true,
          confirmation_id: 'cnf_shared_1',
          status: 'confirmed',
          decision: 'approve',
          owner_id: 'imp_u_owner',
          decided_by: 'imp_u_member',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    const client = new VerificationApiClient('https://auth.imperal.io', 'jwt-token-123');
    const res = await client.decideConfirmation('cnf_shared_1', 'approve', {
      ownerId: 'imp_u_owner',
    });

    expect(seenUrl).toBe('https://auth.imperal.io/v1/confirmations/cnf_shared_1/decide');
    expect(seenBody).toEqual({ decision: 'approve', owner_id: 'imp_u_owner' });
    expect(res).toMatchObject({
      ok: true,
      confirmation_id: 'cnf_shared_1',
      status: 'confirmed',
      owner_id: 'imp_u_owner',
      decided_by: 'imp_u_member',
    });
  });

  it('parses shared owner_id and access on GET /v1/confirmations/{id} and requests include_shared=true in fetchSnapshot', async () => {
    const urls: string[] = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      urls.push(url);
      if (url.includes('/v1/confirmations/cnf_shared_2')) {
        return new Response(
          JSON.stringify({
            confirmation_id: 'cnf_shared_2',
            action: 'git.push',
            app_id: 'github',
            status: 'pending',
            owner_id: 'imp_u_owner',
            access: {
              kind: 'shared_in',
              right: 'decide',
              via: 'account',
              share_id: null,
              capabilities: ['approve'],
              acting_as: 'member',
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/v1/confirmations/active')) {
        return new Response(JSON.stringify({ confirmations: [] }), { status: 200 });
      }
      if (url.includes('/v1/auth/sessions')) {
        return new Response(JSON.stringify({ sessions: [] }), { status: 200 });
      }
      return new Response(JSON.stringify({ nodes: [], rooms: [], sessions: [] }), { status: 200 });
    }) as typeof fetch;

    const client = new VerificationApiClient('https://auth.imperal.io', 'jwt-token-123');
    const single = await client.getConfirmation('cnf_shared_2');
    expect(single).toMatchObject({
      confirmation_id: 'cnf_shared_2',
      owner_id: 'imp_u_owner',
      access: { kind: 'shared_in', right: 'decide', via: 'account', share_id: null, acting_as: 'member' },
    });

    await client.fetchSnapshot();
    expect(urls).toContain('https://auth.imperal.io/v1/confirmations/active?include_shared=true');
  });

  it('extracts live thoughts from flat/nested payloads and rejects plan/checklist lines (#97)', () => {
    expect(isPlanOrChecklistLine('[ ] Step 2/5: Check lock')).toBe(true);
    expect(isPlanOrChecklistLine('[x] Update snapshot')).toBe(true);
    expect(isPlanOrChecklistLine('Step 3/6: Run tests')).toBe(true);
    expect(isPlanOrChecklistLine('Plan: deploy to prod')).toBe(true);
    expect(isPlanOrChecklistLine('1. Verify schema drift before deploy')).toBe(true);
    expect(isPlanOrChecklistLine('Checking SQLite cursor convergence across reconnects')).toBe(false);

    const flatActivity = parseLiveAgentActivity({
      thinking: 'Inspecting websocket backoff jitter before reconnecting',
      pending_question: {
        question: 'Should we keep the standby replica attached?',
        options: ['Keep attached', 'Detach'],
      },
    });
    expect(flatActivity?.current_thought).toBe('Inspecting websocket backoff jitter before reconnecting');
    expect(flatActivity?.pending_question?.question).toBe('Should we keep the standby replica attached?');
    expect(flatActivity?.pending_question?.options).toEqual(['Keep attached', 'Detach']);

    expect(
      extractLiveAgentThought({
        step: '1. Verify schema drift',
        current_activity: '[ ] Step 2/5: Run migration',
        live_activity: {
          current_thought: 'Measuring lock wait latency on active sessions',
        },
      })
    ).toBe('Measuring lock wait latency on active sessions');

    expect(
      extractLiveAgentThought({
        step: '[x] Done',
        current_activity: 'Plan: run cargo test',
        live_activity: {
          current_thought: 'Step 1/4: Check files',
        },
      })
    ).toBeUndefined();
  });
});
