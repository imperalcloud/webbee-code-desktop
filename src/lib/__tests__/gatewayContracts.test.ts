import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { gatewayFetchMock, invokeCommandMock } = vi.hoisted(() => ({
  gatewayFetchMock: vi.fn(),
  invokeCommandMock: vi.fn(),
}));

vi.mock('../bridge', () => ({
  gatewayFetch: gatewayFetchMock,
  invokeCommand: invokeCommandMock,
  isTauri: () => false,
  isTauriEnvironment: () => false,
  isTauriRuntime: () => false,
}));

import { api } from '../api';
import { readAccountVoice } from '../voicePrefs';

interface SnapshotBodySchema {
  required: string[];
  properties: string[];
  additionalProperties: boolean;
  strict?: boolean;
}

interface SnapshotResponseSchema {
  properties: string[];
  required?: string[];
  astReturnKeys?: string[];
  schemaName?: string;
}

interface SnapshotOperation {
  doorType?: 'rest' | 'sse' | 'websocket';
  deps?: string[];
  requestBody?: SnapshotBodySchema;
  responseSchema?: SnapshotResponseSchema;
  multipart?: boolean;
  responseCodes?: string[];
  protocol?: string;
  ticketSubprotocolPrefix?: string;
  clientEvents?: string[];
  serverEvents?: string[];
  frameKeys?: string[];
}

interface SnapshotRoute {
  path: string;
  doorType?: 'rest' | 'sse' | 'websocket';
  methods: string[];
  deps: string[];
  operations: Record<string, SnapshotOperation>;
}

interface GatewayContractSnapshot {
  schemaVersion: number;
  source: string;
  stats: {
    normalizedRoutes: number;
    openapiPaths: number;
    registryEntries: number;
    doorTypes: {
      rest: number;
      sse: number;
      websocket: number;
    };
    operationsWithResponseSchema: number;
  };
  enums: Record<string, string[]>;
  busEvents: string[];
  routes: Record<string, SnapshotRoute>;
}

const REPO_ROOT = path.resolve(__dirname, '../../..');
const SNAPSHOT_PATH = path.join(REPO_ROOT, 'contracts/gateway-contracts.snapshot.json');

function loadSnapshot(): GatewayContractSnapshot {
  const raw = fs.readFileSync(SNAPSHOT_PATH, 'utf-8');
  return JSON.parse(raw) as GatewayContractSnapshot;
}

/** Dead or removed gateway routes that must NEVER reappear anywhere in Desktop (TS/Rust/Swift). */
const FORBIDDEN_DEAD_ROUTES = new Set<string>([
  '/v1/agent/sessions/{param}/message',
  '/v1/agents/{param}/passport',
  '/v1/auth/cli/device/code',
  '/v1/health',
  '/v1/healthz',
  '/health',
]);

/**
 * Admin-only or service-token gated routes explicitly audited in Desktop.
 * Any NEW admin/service route added in code will fail the contract test until audited and gated.
 */
const AUDITED_ADMIN_OR_SERVICE_ROUTES = new Set<string>([
  '/v1/agencies',
  '/v1/roles',
  '/v1/tasks/active',
  '/v1/tasks/{param}/cancel',
  '/v1/auth/register',
  '/v1/auth/handoff/redeem',
]);

/** Feature-gated routes explicitly audited in Desktop (voice, connections, connectors). */
const AUDITED_FEATURE_GATED_ROUTES = new Set<string>([
  '/v1/connections',
  '/v1/connections/{param}',
  '/v1/connections/{param}/test',
  '/v1/connectors/telegram/link',
  '/v1/connectors/telegram/status',
  '/v1/connectors/telegram/unlink',
  '/v1/voice/limits',
  '/v1/voice/reply-pref',
  '/v1/voice/speak',
  '/v1/voice/speak/live',
  '/v1/voice/stt',
  '/v1/voice/voices',
  '/v1/voice/live',
  '/v1/voice/live/ticket',
]);

const SKIP_DIR_NAMES = new Set([
  'node_modules',
  'dist',
  'target',
  'build',
  '.git',
  '__tests__',
  'Pods',
  'DerivedData',
  '.build',
]);

function walkSourceFiles(dir: string, exts: Set<string>, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIR_NAMES.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkSourceFiles(full, exts, out);
    } else if (entry.isFile()) {
      const ext = path.extname(entry.name).toLowerCase();
      if (!exts.has(ext)) continue;
      if (entry.name.endsWith('.test.ts') || entry.name.endsWith('.test.tsx')) continue;
      if (entry.name === 'gateway_contracts_test.rs') continue;
      out.push(full);
    }
  }
  return out;
}

interface DiscoveredCallSite {
  relFile: string;
  line: number;
  rawLiteral: string;
  normalizedPath: string;
  method: string | null;
}

/**
 * Normalizes a literal URL/path string containing a gateway endpoint into canonical OpenAPI form.
 * Returns null if the string is a log/error message rather than an actual endpoint URL/path.
 */
function extractNormalizedGatewayPaths(literal: string): string[] {
  const trimmed = literal.trim();
  if (!trimmed) return [];

  // Only accept literals where the route prefix is at start-of-string OR right after a URL/base interpolation:
  // e.g. "/v1/...", "${base}/v1/...", "{}/v1/...", "\(base)/v1/...", "https://auth.imperal.io/v1/..."
  // This avoids false positives from human error/log messages like "Failed to fetch /v1/auth/me: {}".
  let routePart: string | null = null;
  if (
    trimmed.startsWith('/v1/') ||
    trimmed === '/healthz' ||
    trimmed === '/readyz' ||
    trimmed === '/health'
  ) {
    routePart = trimmed;
  } else {
    const anchored = trimmed.match(/(?:https?:\/\/[^/\s]+|\$\{[^}]+\}|\{\}|\\\([^)]+\))(\/v1\/[^\s"'`]*|\/healthz\b|\/readyz\b|\/health\b)/);
    if (anchored) {
      routePart = anchored[1];
    }
  }
  if (!routePart) return [];

  // Strip query strings, fragments, and trailing optional query-suffix interpolations (${qs}, ${suffix}, ${query})
  let clean = routePart.split(/[?#]/)[0];
  clean = clean.replace(/\$\{(?:qs|suffix|query|queryString|searchParams)[^}]*\}$/i, '');
  // Strip trailing punctuation if any
  clean = clean.replace(/[),;:\s]+$/, '');

  // Expand known dynamic enum action paths so EVERY concrete variant is checked against the snapshot
  if (/^\/v1\/shares\/\$\{[^}]+\}\/\$\{answer\}$/.test(clean)) {
    return ['/v1/shares/{param}/accept', '/v1/shares/{param}/decline'];
  }
  if (/^\/v1\/confirmations\/\$\{[^}]+\}\/\$\{legacyActionPath\}$/.test(clean)) {
    return ['/v1/confirmations/{param}/confirm', '/v1/confirmations/{param}/reject'];
  }

  // Replace TS ${...}, Rust {...}, Swift \(...) path parameter interpolations with {param}
  clean = clean.replace(/\$\{[^}]+\}/g, '{param}');
  clean = clean.replace(/\\\([^)]+\)/g, '{param}');
  clean = clean.replace(/\{[^}]*\}/g, '{param}');

  // Collapse double slashes and trim trailing slash
  clean = clean.replace(/\/{2,}/g, '/');
  if (clean.length > 1 && clean.endsWith('/')) {
    clean = clean.slice(0, -1);
  }

  // Ignore bare "/v1" or non-route strings
  if (!clean.startsWith('/v1/') && clean !== '/healthz' && clean !== '/readyz' && clean !== '/health') {
    return [];
  }

  return [clean];
}

function inferHttpMethod(relFile: string, lines: string[], lineIdx: number): string | null {
  const line = lines[lineIdx] ?? '';

  // Allowlist / discovery metadata / config lines are not HTTP calls
  if (
    relFile.endsWith('http_proxy.rs') ||
    relFile.endsWith('gateway.rs') ||
    /^\s*(?:\|\||&&|const\s|let\s+fallback|\/\/|\/\*|\*)/.test(line)
  ) {
    if (!/\b(?:gatewayFetch|this\.request|api\.gateway|client\.(?:get|post|put|patch|delete)|post_gateway_json)\b/.test(line)) {
      return null;
    }
  }

  if (relFile.endsWith('.ts') || relFile.endsWith('.tsx')) {
    const windowLines: string[] = [];
    for (let j = lineIdx; j < Math.min(lines.length, lineIdx + 6); j++) {
      windowLines.push(lines[j]);
      if (lines[j].includes('});') || lines[j].includes(');')) break;
    }
    const snippet = windowLines.join('\n');
    const explicit = snippet.match(/method\s*:\s*['"](GET|POST|PUT|PATCH|DELETE)['"]/i);
    if (explicit) return explicit[1].toUpperCase();
    // Direct request(path) without options defaults to GET
    if (/(?:this\.request|api\.gateway|gatewayFetch)\s*(?:<[^>]*>)?\s*\(\s*['"`][^'"`]+['"`]\s*\)/.test(line)) {
      return 'GET';
    }
    return null;
  }

  if (relFile.endsWith('.rs')) {
    // Check current line and up to 5 lines ahead, stopping at an else branch so sibling branches don't bleed in
    const windowLines: string[] = [];
    for (let j = lineIdx; j < Math.min(lines.length, lineIdx + 6); j++) {
      if (j > lineIdx && /\}\s*else\b/.test(lines[j])) break;
      windowLines.push(lines[j]);
    }
    const snippet = windowLines.join('\n');
    if (/\bpost_gateway_json\s*\(/.test(snippet)) return 'POST';
    if (/\bget_gateway_json\s*\(/.test(snippet)) return 'GET';
    const m = snippet.match(/\.(get|post|put|patch|delete)\s*\(/);
    if (m) return m[1].toUpperCase();
    return null;
  }

  if (relFile.endsWith('.swift')) {
    const snippet = lines.slice(lineIdx, Math.min(lines.length, lineIdx + 8)).join('\n');
    const m = snippet.match(/httpMethod\s*=\s*"(GET|POST|PUT|PATCH|DELETE)"/i);
    if (m) return m[1].toUpperCase();
    return null;
  }

  return null;
}

function scanAllGatewayCallSites(): DiscoveredCallSite[] {
  const tsFiles = walkSourceFiles(path.join(REPO_ROOT, 'src'), new Set(['.ts', '.tsx']));
  const rsFiles = walkSourceFiles(path.join(REPO_ROOT, 'src-tauri/src'), new Set(['.rs']));
  const swiftFiles = walkSourceFiles(path.join(REPO_ROOT, 'src-tauri/gen/apple'), new Set(['.swift']));
  const allFiles = [...tsFiles, ...rsFiles, ...swiftFiles];

  const stringLitRe = /(["'`])((?:\\.|(?!\1)[^\\\r\n])*)\1/g;
  const results: DiscoveredCallSite[] = [];

  for (const absFile of allFiles) {
    const relFile = path.relative(REPO_ROOT, absFile).replace(/\\/g, '/');
    const content = fs.readFileSync(absFile, 'utf-8');
    const lines = content.split(/\r?\n/);

    let inRustTests = false;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const trimmed = line.trim();
      if (relFile.endsWith('.rs') && trimmed.startsWith('#[cfg(test)]')) {
        inRustTests = true;
      }
      if (inRustTests) continue;
      if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) continue;

      // Strip trailing inline line comments outside strings cautiously for simple comment-only checks
      stringLitRe.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = stringLitRe.exec(line)) !== null) {
        const rawLiteral = match[2];
        if (!rawLiteral.includes('/v1/') && rawLiteral !== '/healthz' && rawLiteral !== '/readyz' && rawLiteral !== '/health') {
          continue;
        }
        const normalizedPaths = extractNormalizedGatewayPaths(rawLiteral);
        if (normalizedPaths.length === 0) continue;

        const method = inferHttpMethod(relFile, lines, i);
        for (const normalizedPath of normalizedPaths) {
          results.push({
            relFile,
            line: i + 1,
            rawLiteral,
            normalizedPath,
            method,
          });
        }
      }
    }
  }

  return results;
}

describe('Gateway API contracts — canonical snapshot integrity (v2: REST + SSE + WS + responseSchema + enums)', () => {
  const snapshot = loadSnapshot();

  it('contains a valid canonical v2 snapshot with >= 400 gateway routes, all door types, response schemas, and enums', () => {
    expect(snapshot.schemaVersion).toBe(2);
    expect(Object.keys(snapshot.routes).length).toBeGreaterThanOrEqual(400);
    expect(snapshot.stats.normalizedRoutes).toBe(Object.keys(snapshot.routes).length);
    expect(snapshot.stats.doorTypes.rest).toBeGreaterThanOrEqual(400);
    expect(snapshot.stats.doorTypes.sse).toBeGreaterThanOrEqual(5);
    expect(snapshot.stats.doorTypes.websocket).toBeGreaterThanOrEqual(1);
    expect(snapshot.stats.operationsWithResponseSchema).toBeGreaterThanOrEqual(250);
    expect(snapshot.busEvents.length).toBeGreaterThanOrEqual(10);

    // Every canonical enum must be present and exact
    expect(snapshot.enums.voice_reply_mode).toEqual(['off', 'always', 'when_spoken']);
    expect(snapshot.enums.voice_reply_pref_put_mode).toEqual(['on', 'off', 'always', 'when_spoken']);
    expect(snapshot.enums.agent_activity_state).toEqual(['working', 'waiting', 'idle']);
    expect(snapshot.enums.project_member_role).toEqual(['owner', 'manager', 'decider', 'editor', 'viewer']);
    expect(snapshot.enums.share_right).toEqual(['view', 'work', 'decide', 'manage']);
    expect(snapshot.enums.share_resource_type).toEqual(['project', 'conversation', 'agent', 'account']);
    expect(snapshot.enums.share_grantee_kind).toEqual(['user', 'agent', 'agency', 'role', 'link']);
    expect(snapshot.enums.confirmation_decision).toEqual(['approve', 'deny', 'modify']);
    expect(snapshot.enums.chat_surface).toEqual([
      'web-panel',
      'desktop',
      'ios',
      'ios-phone',
      'ios-ipad',
      'ios-watch',
      'watch',
      'android',
      'android-phone',
    ]);
    expect(snapshot.enums.activity_surface).toEqual([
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
    ]);
    expect(snapshot.enums.control_surface).toEqual(['web-panel', 'telegram', 'desktop', 'ios', 'watch']);
    expect(snapshot.enums.agent_category).toEqual(['mcp', 'terminal', 'desktop', 'cloud', 'shared']);
  });

  it('includes every SSE and WebSocket door with canonical protocols and event contracts', () => {
    const wsVoice = snapshot.routes['/v1/voice/live'];
    expect(wsVoice).toBeDefined();
    expect(wsVoice.doorType).toBe('websocket');
    expect(wsVoice.operations.WEBSOCKET?.protocol).toBe('imperal.voice.v1');
    expect(wsVoice.operations.WEBSOCKET?.ticketSubprotocolPrefix).toBe('imperal.ticket.');
    expect(wsVoice.operations.WEBSOCKET?.clientEvents).toEqual(
      expect.arrayContaining(['auth', 'hello', 'barge_in', 'utterance_end', 'text', 'bye']),
    );
    expect(wsVoice.operations.WEBSOCKET?.serverEvents).toEqual(
      expect.arrayContaining(['ready', 'stt_partial', 'stt_final', 'turn_start', 'phase', 'text_delta', 'tts_start', 'turn_done', 'error']),
    );

    const sseChat = snapshot.routes['/v1/chat/turn/{param}/stream'];
    expect(sseChat).toBeDefined();
    expect(sseChat.doorType).toBe('sse');
    expect(sseChat.operations.GET?.serverEvents).toEqual(
      expect.arrayContaining([
        'status',
        'guide',
        'thinking',
        'tool',
        'plan',
        'activity',
        'token',
        'done',
        'error',
      ]),
    );

    const sseGuest = snapshot.routes['/v1/chat/guest/turn/{param}/stream'];
    expect(sseGuest).toBeDefined();
    expect(sseGuest.doorType).toBe('sse');
    expect(sseGuest.operations.GET?.serverEvents).toEqual(
      expect.arrayContaining(['status', 'token', 'done', 'error', 'next_steps']),
    );

    const sseHub = snapshot.routes['/v1/events/stream'];
    expect(sseHub).toBeDefined();
    expect(sseHub.doorType).toBe('sse');
    expect(sseHub.operations.GET?.serverEvents).toEqual(
      expect.arrayContaining([
        'connected',
        'state_changed',
        'usage_charged',
        'sign_in_request',
        'device_key_pending',
        'agents.poke',
        'agents.label_updated',
        'presence.updated',
        'share.created',
        'share.accepted',
        'share.declined',
        'share.updated',
        'share.revoked',
        'conversation.created',
        'conversation.updated',
        'conversation.deleted',
        'conversation.activated',
        'conversation.message_created',
        'conversation.message_delivered',
        'hub.message_delivered',
        'session_revoked',
        'stream_revoked',
        'token_expired',
        'stream_reconnect',
      ]),
    );

    const sseAdmin = snapshot.routes['/v1/events/admin/stream'];
    expect(sseAdmin).toBeDefined();
    expect(sseAdmin.doorType).toBe('sse');
    expect(sseAdmin.operations.GET?.serverEvents).toEqual(
      expect.arrayContaining(['connected', 'state_changed']),
    );

    const sseConversation = snapshot.routes['/v1/conversations/{param}/events'];
    expect(sseConversation).toBeDefined();
    expect(sseConversation.doorType).toBe('sse');
    expect(sseConversation.operations.GET?.serverEvents).toEqual(
      expect.arrayContaining([
        'user_message',
        'status',
        'token',
        'thinking',
        'progress',
        'tool_call',
        'tool_result',
        'step_started',
        'step_finished',
        'done',
        'error',
        'guide',
        'access_revoked',
        'session_revoked',
        'token_expired',
        'stream_reconnect',
        'tool_activity',
        'usage',
      ]),
    );

    const sseAgent = snapshot.routes['/v1/agent/sessions/{param}/stream'];
    expect(sseAgent).toBeDefined();
    expect(sseAgent.doorType).toBe('sse');
    expect(sseAgent.operations.GET?.serverEvents).toEqual(
      expect.arrayContaining([
        'tool_request',
        'confirm_request',
        'status',
        'token',
        'final',
        'superseded',
        'error',
        'access_revoked',
        'session_revoked',
        'stream_revoked',
        'token_expired',
        'stream_reconnect',
      ]),
    );

    expect(snapshot.enums?.sse_control_event).toEqual([
      'access_revoked',
      'session_revoked',
      'stream_revoked',
      'token_expired',
      'stream_reconnect',
    ]);
    expect(snapshot.enums?.stream_reconnect_reason).toEqual([
      'revocation_check_failed',
      'cursor_expired',
      'queue_overflow',
    ]);
  });

  it('includes core auth, Zero-Trust recovery, sharing, chat, voice, agent, and health contracts with response schemas', () => {
    const requiredRoutes: Array<[string, string]> = [
      ['/healthz', 'GET'],
      ['/readyz', 'GET'],
      ['/v1/auth/me', 'GET'],
      ['/v1/auth/login', 'POST'],
      ['/v1/auth/login/poll', 'POST'],
      ['/v1/auth/login/recovery/send', 'POST'],
      ['/v1/auth/login/recovery/verify', 'POST'],
      ['/v1/auth/refresh', 'POST'],
      ['/v1/auth/sessions', 'GET'],
      ['/v1/auth/sessions/current/device-key', 'GET'],
      ['/v1/auth/sessions/current/device-key', 'POST'],
      ['/v1/me/settings', 'GET'],
      ['/v1/me/settings', 'PATCH'],
      ['/v1/voice/reply-pref', 'GET'],
      ['/v1/voice/reply-pref', 'PUT'],
      ['/v1/voice/live', 'WEBSOCKET'],
      ['/v1/voice/live/ticket', 'POST'],
      ['/v1/shares', 'GET'],
      ['/v1/shares', 'POST'],
      ['/v1/shares/{param}/accept', 'POST'],
      ['/v1/shares/{param}/decline', 'POST'],
      ['/v1/shares/{param}/link', 'POST'],
      ['/v1/shared-with-me', 'GET'],
      ['/v1/presence/heartbeat', 'POST'],
      ['/v1/presence/{param}/{param}', 'GET'],
      ['/v1/projects/{param}/sources', 'GET'],
      ['/v1/projects/{param}/sources', 'POST'],
      ['/v1/projects/{param}/sources/{param}/files', 'GET'],
      ['/v1/projects/{param}/sources/{param}/files', 'PUT'],
      ['/v1/projects/{param}/sources/{param}/files', 'PATCH'],
      ['/v1/projects/{param}/sources/{param}/files', 'DELETE'],
      ['/v1/projects/{param}/sources/{param}/files/signed-url', 'POST'],
      ['/v1/conversations', 'GET'],
      ['/v1/conversations', 'POST'],
      ['/v1/conversations/shared', 'GET'],
      ['/v1/conversations/{param}/events', 'GET'],
      ['/v1/conversations/{param}/messages', 'GET'],
      ['/v1/events/contract', 'GET'],
      ['/v1/chat/send', 'POST'],
      ['/v1/chat/stop', 'POST'],
      ['/v1/chat/projects', 'GET'],
      ['/v1/chat/projects', 'POST'],
      ['/v1/chat/projects/{param}/members', 'GET'],
      ['/v1/agent/sessions', 'POST'],
      ['/v1/agent/sessions/register', 'POST'],
      ['/v1/agent/sessions/{param}/inject', 'POST'],
      ['/v1/agent/sessions/{param}/drop', 'POST'],
      ['/v1/agent/sessions/{param}/label', 'PATCH'],
      ['/v1/agent/sessions/{param}/pending-steer', 'GET'],
      ['/v1/agents/live-sessions', 'GET'],
      ['/v1/agents/{param}/poke', 'POST'],
      ['/v1/confirmations/{param}/decide', 'POST'],
      ['/v1/confirmations/{param}/confirm', 'POST'],
      ['/v1/confirmations/{param}/reject', 'POST'],
    ];

    for (const [routePath, method] of requiredRoutes) {
      const entry = snapshot.routes[routePath];
      expect(entry, `Missing canonical route ${routePath}`).toBeDefined();
      expect(entry.methods, `Route ${routePath} missing method ${method}`).toContain(method);
    }

    // Verify key REST routes carry responseSchema keys in snapshot v2
    const routesExpectingResponseKeys: Array<[string, string, string[]]> = [
      ['/v1/auth/me', 'GET', ['imperal_id', 'email', 'role']],
      ['/v1/auth/sessions', 'GET', ['sessions']],
      ['/v1/conversations', 'GET', ['conversations', 'owner_id', 'my_role']],
      ['/v1/conversations/shared', 'GET', ['conversations']],
      ['/v1/conversations/{param}/messages', 'GET', ['messages', 'has_more']],
      [
        '/v1/events/contract',
        'GET',
        [
          'version',
          'account_sse_path',
          'conversation_sse_path',
          'catchup_messages_path',
          'conversation_actions',
          'stream_event_types',
          'control_events',
          'stream_reconnect_reasons',
          'sse_doors',
        ],
      ],
      ['/v1/chat/send', 'POST', ['ok', 'assistant_message_id', 'message_id', 'user_message_id', 'client_msg_id', 'user_seq', 'assistant_seq']],
      ['/v1/shares', 'GET', ['shares']],
      ['/v1/shares/{param}/link', 'POST', ['url']],
      ['/v1/voice/stt', 'POST', ['text']],
      ['/v1/agents/live-sessions', 'GET', ['sessions']],
    ];
    for (const [routePath, method, expectedKeys] of routesExpectingResponseKeys) {
      const rs = snapshot.routes[routePath]?.operations?.[method]?.responseSchema;
      expect(rs, `Missing responseSchema for ${method} ${routePath}`).toBeDefined();
      const known = new Set([...(rs?.properties ?? []), ...(rs?.astReturnKeys ?? [])]);
      for (const k of expectedKeys) {
        expect(known.has(k), `${method} ${routePath} responseSchema missing canonical key "${k}" (known: ${[...known].join(', ')})`).toBe(true);
      }
    }
  });
});

describe('Gateway API contracts — full repository static scan (TS + Rust + Swift)', () => {
  const snapshot = loadSnapshot();
  const sites = scanAllGatewayCallSites();

  it('discovers a comprehensive set of gateway call sites across TS, Rust, and Swift', () => {
    const tsCount = sites.filter((s) => s.relFile.startsWith('src/')).length;
    const rsCount = sites.filter((s) => s.relFile.startsWith('src-tauri/src/')).length;
    const swiftCount = sites.filter((s) => s.relFile.startsWith('src-tauri/gen/apple/')).length;

    expect(tsCount).toBeGreaterThanOrEqual(70);
    expect(rsCount).toBeGreaterThanOrEqual(30);
    expect(swiftCount).toBeGreaterThanOrEqual(10);
  });

  it('has ZERO forbidden/dead gateway routes anywhere in the codebase', () => {
    const deadHits = sites
      .filter((s) => FORBIDDEN_DEAD_ROUTES.has(s.normalizedPath))
      .map((s) => `${s.relFile}:${s.line} -> ${s.normalizedPath}`);

    expect(deadHits).toEqual([]);
  });

  it('matches EVERY referenced gateway route against contracts/gateway-contracts.snapshot.json (no 404 drift)', () => {
    const missing = sites
      .filter((s) => !snapshot.routes[s.normalizedPath])
      .map((s) => `${s.relFile}:${s.line} -> ${s.normalizedPath} [raw: ${s.rawLiteral}]`);

    expect(missing).toEqual([]);
  });

  it('uses ONLY valid HTTP/WebSocket methods supported by the gateway (no 405 drift)', () => {
    const mismatches: string[] = [];
    for (const s of sites) {
      if (!s.method) continue;
      const route = snapshot.routes[s.normalizedPath];
      if (!route) continue;
      if (!route.methods.includes(s.method)) {
        mismatches.push(
          `${s.relFile}:${s.line} -> ${s.method} ${s.normalizedPath} (gateway allows: ${route.methods.join(', ')})`,
        );
      }
    }

    expect(mismatches).toEqual([]);
  });

  it('explicitly tracks and audits all admin/service-token gated routes (prevents 403 storms for regular users)', () => {
    const untrackedAdmin: string[] = [];
    for (const s of sites) {
      const route = snapshot.routes[s.normalizedPath];
      if (!route) continue;
      const deps = route.deps ?? [];
      const isAdminOrService = deps.some(
        (d) =>
          d.includes('get_admin_or_service') ||
          d.includes('verify_service_token') ||
          d.includes('require_admin'),
      );
      if (isAdminOrService && !AUDITED_ADMIN_OR_SERVICE_ROUTES.has(s.normalizedPath)) {
        untrackedAdmin.push(`${s.relFile}:${s.line} -> ${s.normalizedPath} (deps: ${deps.join(', ')})`);
      }
    }

    expect(untrackedAdmin).toEqual([]);
  });

  it('explicitly tracks all feature-gated routes (voice, connections, connectors)', () => {
    const untrackedFeature: string[] = [];
    for (const s of sites) {
      const route = snapshot.routes[s.normalizedPath];
      if (!route) continue;
      const deps = route.deps ?? [];
      const isFeatureGated = deps.some(
        (d) =>
          d.includes('require_voice') ||
          d.includes('require_connections') ||
          d.includes('require_connectors'),
      );
      if (isFeatureGated && !AUDITED_FEATURE_GATED_ROUTES.has(s.normalizedPath)) {
        untrackedFeature.push(`${s.relFile}:${s.line} -> ${s.normalizedPath} (deps: ${deps.join(', ')})`);
      }
    }

    expect(untrackedFeature).toEqual([]);
  });
});

function makeJsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function assertRequestMatchesSnapshot(
  snapshot: GatewayContractSnapshot,
  call: unknown[],
  expectedMethod: string,
  expectedNormalizedPath: string,
): Record<string, unknown> | null {
  const [rawUrl, init] = call as [string, RequestInit | undefined];
  const parsed = new URL(rawUrl);
  const actualMethod = (init?.method || 'GET').toUpperCase();
  expect(actualMethod).toBe(expectedMethod);

  // Normalize path segments against snapshot keys
  const route = snapshot.routes[expectedNormalizedPath];
  expect(route, `Snapshot missing route ${expectedNormalizedPath}`).toBeDefined();
  expect(route.methods).toContain(actualMethod);

  // Verify URL path matches the normalized template shape
  const expectedRegex = new RegExp(
    '^' + expectedNormalizedPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\\\{param\\\}/g, '[^/]+') + '$',
  );
  expect(parsed.pathname).toMatch(expectedRegex);

  const op = route.operations?.[actualMethod];
  if (!init?.body || typeof init.body !== 'string') {
    if (op?.requestBody?.required?.length) {
      throw new Error(`Missing required request body for ${actualMethod} ${expectedNormalizedPath}`);
    }
    return null;
  }

  const bodyObj = JSON.parse(init.body) as Record<string, unknown>;
  if (op?.requestBody) {
    for (const reqField of op.requestBody.required) {
      expect(
        Object.prototype.hasOwnProperty.call(bodyObj, reqField),
        `${actualMethod} ${expectedNormalizedPath} missing required field "${reqField}"`,
      ).toBe(true);
    }
    if (op.requestBody.properties.length > 0 && !op.requestBody.additionalProperties) {
      const allowed = new Set(op.requestBody.properties);
      for (const key of Object.keys(bodyObj)) {
        expect(
          allowed.has(key),
          `${actualMethod} ${expectedNormalizedPath} sent undocumented field "${key}" (allowed: ${op.requestBody.properties.join(', ')})`,
        ).toBe(true);
      }
    }
  }
  return bodyObj;
}

describe('Gateway API contracts — runtime payload & response schema validation', () => {
  const snapshot = loadSnapshot();

  beforeEach(() => {
    gatewayFetchMock.mockReset();
    invokeCommandMock.mockReset();
    invokeCommandMock.mockResolvedValue(null);
    api.setBaseUrl('https://auth.imperal.io');
    api.resetSessionAccessState(null);
  });

  it('validates Zero-Trust login, poll, and email-recovery request/response contracts against OpenAPI snapshot', async () => {
    gatewayFetchMock.mockResolvedValueOnce(
      makeJsonResponse(202, {
        status: 'approval_required',
        approval_token: 'appr_tok_1234567890abcdef',
        expires_in: 300,
        poll_interval: 2,
        devices_notified: 1,
      }),
    );
    const loginRes = await api.loginWithPassword('valentin@imperal.io', 'super-secret-pass');
    expect('approval_required' in loginRes && loginRes.approval_required).toBe(true);
    assertRequestMatchesSnapshot(snapshot, gatewayFetchMock.mock.calls[0], 'POST', '/v1/auth/login');

    gatewayFetchMock.mockResolvedValueOnce(
      makeJsonResponse(200, { status: 'pending', expires_in: 240, poll_interval: 2 }),
    );
    const pollRes = await api.pollLoginApproval('appr_tok_1234567890abcdef');
    expect(pollRes.status).toBe('pending');
    assertRequestMatchesSnapshot(snapshot, gatewayFetchMock.mock.calls[1], 'POST', '/v1/auth/login/poll');

    gatewayFetchMock.mockResolvedValueOnce(
      makeJsonResponse(200, {
        status: 'sent',
        email_masked: 'v***n@imperal.io',
        expires_in: 300,
        cooldown: 45,
        attempts_remaining: 5,
        message: 'Verification code sent.',
      }),
    );
    const sendRes = await api.sendLoginRecoveryCode('appr_tok_1234567890abcdef');
    expect(sendRes.ok).toBe(true);
    expect(sendRes.status).toBe(200);
    expect(sendRes.email_masked).toBe('v***n@imperal.io');
    assertRequestMatchesSnapshot(snapshot, gatewayFetchMock.mock.calls[2], 'POST', '/v1/auth/login/recovery/send');

    gatewayFetchMock.mockResolvedValueOnce(
      makeJsonResponse(200, {
        access_token: 'tok_acc',
        refresh_token: 'tok_ref',
        token_type: 'bearer',
        expires_in: 3600,
        recovered: true,
        sessions_revoked: 2,
      }),
    );
    const verifyRes = await api.verifyLoginRecoveryCode('appr_tok_1234567890abcdef', '123456', {
      revokeIntegrations: false,
    });
    expect(verifyRes.ok).toBe(true);
    expect(verifyRes.recovered).toBe(true);
    expect(verifyRes.sessions_revoked).toBe(2);
    const verifyBody = assertRequestMatchesSnapshot(
      snapshot,
      gatewayFetchMock.mock.calls[3],
      'POST',
      '/v1/auth/login/recovery/verify',
    );
    expect(verifyBody?.code).toBe('123456');
    expect(verifyBody?.revoke_integrations).toBe(false);
  });

  it('validates voice reply-pref PUT payload ({ mode }) and nested GET /v1/me/settings envelope parsing', async () => {
    gatewayFetchMock.mockResolvedValueOnce(makeJsonResponse(200, { reply_mode: 'on', voice_reply_mode: 'always' }));
    await api.setVoiceReplyPref('on');
    const body = assertRequestMatchesSnapshot(snapshot, gatewayFetchMock.mock.calls[0], 'PUT', '/v1/voice/reply-pref');
    expect(body).toEqual({ mode: 'on' });

    const nestedVoice = readAccountVoice({
      user_id: 'imp_u_1',
      settings: {
        voice: 'nova',
        voice_reply_mode: 'when_spoken',
        voice_speed: 1.15,
      },
    });
    expect(nestedVoice.voice).toBe('nova');
    expect(nestedVoice.reply_mode).toBe('when_spoken');
    expect(nestedVoice.speed).toBe(1.15);

    const flatVoice = readAccountVoice({
      voice: 'alloy',
      voice_reply_mode: 'always',
      voice_speed: 1.0,
    });
    expect(flatVoice.voice).toBe('alloy');
    expect(flatVoice.reply_mode).toBe('always');
  });

  it('validates chat send, chat stop, projects CRUD, agent inject, and sharing payloads against OpenAPI snapshot', async () => {
    gatewayFetchMock.mockResolvedValueOnce(
      makeJsonResponse(200, {
        ok: true,
        message_id: 'm1',
        user_message_id: 'm1',
        assistant_message_id: 'am1',
        client_msg_id: 'cmsg_contract_1',
        user_seq: 11,
        assistant_seq: 12,
      }),
    );
    await api.sendChatMessage({
      text: 'hello webbee',
      conversation_id: 'conv_123',
      client_msg_id: 'cmsg_contract_1',
      voice_mode: 'off',
    });
    const chatSendBody = assertRequestMatchesSnapshot(snapshot, gatewayFetchMock.mock.calls[0], 'POST', '/v1/chat/send');
    expect(chatSendBody?.client_msg_id).toBe('cmsg_contract_1');

    gatewayFetchMock.mockResolvedValueOnce(makeJsonResponse(200, { messages: [], has_more: false }));
    await api.getConversationMessages('conv_123', { limit: 50, after_seq: 10, owner_id: 'imp_u_owner' });
    assertRequestMatchesSnapshot(snapshot, gatewayFetchMock.mock.calls[1], 'GET', '/v1/conversations/{param}/messages');
    const catchupUrl = new URL(String(gatewayFetchMock.mock.calls[1][0]));
    expect(catchupUrl.searchParams.get('after_seq')).toBe('10');
    expect(catchupUrl.searchParams.get('owner_id')).toBe('imp_u_owner');

    gatewayFetchMock.mockResolvedValueOnce(makeJsonResponse(200, { ok: true }));
    await api.stopChatTurn({ assistant_message_id: 'am1' });
    assertRequestMatchesSnapshot(snapshot, gatewayFetchMock.mock.calls[2], 'POST', '/v1/chat/stop');

    gatewayFetchMock.mockResolvedValueOnce(makeJsonResponse(201, { project: { id: 'proj_1', name: 'Core' } }));
    await api.createChatProject({ name: 'Core', description: 'Main project', icon: 'folder', color: '#ffcc00' });
    assertRequestMatchesSnapshot(snapshot, gatewayFetchMock.mock.calls[3], 'POST', '/v1/chat/projects');

    gatewayFetchMock.mockResolvedValueOnce(makeJsonResponse(200, { project: { id: 'proj_1', name: 'Core v2' } }));
    await api.updateChatProject('proj_1', { name: 'Core v2', archived: false });
    assertRequestMatchesSnapshot(snapshot, gatewayFetchMock.mock.calls[4], 'PATCH', '/v1/chat/projects/{param}');

    gatewayFetchMock.mockResolvedValueOnce(makeJsonResponse(200, { ok: true }));
    await api.injectAgentMessage('sess_42', 'status update please', 'steer_iid_1');
    assertRequestMatchesSnapshot(snapshot, gatewayFetchMock.mock.calls[5], 'POST', '/v1/agent/sessions/{param}/inject');

    gatewayFetchMock.mockResolvedValueOnce(
      makeJsonResponse(200, {
        ok: true,
        session_id: 'coding-imp_u_1-abc',
        label: 'Backend Worker',
        vault_synced: true,
      }),
    );
    const labelRes = await api.setAgentSessionLabel('coding-imp_u_1-abc', '  Backend\n\tWorker  ');
    expect(labelRes).toEqual({
      ok: true,
      session_id: 'coding-imp_u_1-abc',
      label: 'Backend Worker',
      vault_synced: true,
    });
    const labelBody = assertRequestMatchesSnapshot(
      snapshot,
      gatewayFetchMock.mock.calls[6],
      'PATCH',
      '/v1/agent/sessions/{param}/label',
    );
    expect(labelBody).toEqual({ label: 'Backend Worker' });

    gatewayFetchMock.mockResolvedValueOnce(
      makeJsonResponse(200, {
        ok: true,
        session_id: 'coding-imp_u_1-preturn',
        project_id: 'proj_1',
        label: 'Local Desktop Agent',
        registered: true,
      }),
    );
    const regRes = await api.registerAgentSession({
      project_id: 'proj_1',
      label: 'Local Desktop Agent',
      surface: 'desktop',
      machine_id: 'mac-uuid-1',
      host: 'val-mac.local',
      cwd: '/Users/val-mac/repo',
    });
    expect(regRes).toEqual({
      ok: true,
      session_id: 'coding-imp_u_1-preturn',
      project_id: 'proj_1',
      label: 'Local Desktop Agent',
      registered: true,
    });
    assertRequestMatchesSnapshot(
      snapshot,
      gatewayFetchMock.mock.calls[7],
      'POST',
      '/v1/agent/sessions/register',
    );

    gatewayFetchMock.mockResolvedValueOnce(makeJsonResponse(201, { share: { id: 'sh_1' } }));
    const shareOk = await api.createShare({
      resource_type: 'agent',
      resource_id: 'ag_cloud_1',
      grantee_kind: 'user',
      grantee_id: 'imp_u_2',
      right: 'work',
    });
    expect(shareOk.ok).toBe(true);
    assertRequestMatchesSnapshot(snapshot, gatewayFetchMock.mock.calls[8], 'POST', '/v1/shares');

    // Verify explicit 409 agent_not_synced contract from gateway Sharing update
    gatewayFetchMock.mockResolvedValueOnce(
      makeJsonResponse(409, { code: 'agent_not_synced', message: 'Sync agent to cloud before sharing' }),
    );
    const share409 = await api.createShare({
      resource_type: 'agent',
      resource_id: 'agent_1700000_local',
      grantee_kind: 'user',
      grantee_id: 'imp_u_2',
      right: 'view',
    });
    expect(share409.ok).toBe(false);
    expect(share409.status).toBe(409);
    expect(share409.unsupported).toBe(false);
  });

  it('enforces client-side admin gating so non-admin users never trigger 403 storms on admin-only routes', async () => {
    gatewayFetchMock.mockResolvedValueOnce(
      makeJsonResponse(200, {
        user_id: 'imp_u_regular',
        email: 'regular@imperal.io',
        role: 'user',
        plan: 'pro',
      }),
    );
    const me = await api.getMe({ silent: true });
    expect(me.role).toBe('user');
    expect(gatewayFetchMock).toHaveBeenCalledTimes(1);

    const [tasks, agencies, roles] = await Promise.all([
      api.getActiveTasks({ silent: true }),
      api.listAgencies({ silent: true }),
      api.listRoles({ silent: true }),
    ]);
    expect(tasks).toEqual([]);
    expect(agencies).toEqual([]);
    expect(roles).toEqual([]);
    // Zero extra network requests were sent to admin-only routes
    expect(gatewayFetchMock).toHaveBeenCalledTimes(1);
  });
});
