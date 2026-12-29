// Dual-Run Bridge: Seamless execution in Tauri v2 and pure Browser/Vitest

import { tx } from './i18n';
import { APP_VERSION, DEFAULT_DESKTOP_SETTINGS, isImperalGatewayUrl } from './imperalConfig';
import type { AgentsBoardSaveResult, AgentsBoardsResponse, AgentsRoomSnapshot, DesktopSettings, DirEntry, GitCommitItem, GitStatusInfo, RoomInfo, SearchMatch, WorkspaceProject } from '@imperal/ui-kit/work';

export interface TauriInvokeBridge {
  invoke<T = unknown>(cmd: string, args?: Record<string, unknown>): Promise<T>;
  isTauri(): boolean;
}

export function isTauriEnvironment(): boolean {
  return typeof window !== 'undefined' && ('__TAURI_INTERNALS__' in window || '__TAURI__' in window);
}

export const isTauriRuntime = isTauriEnvironment;

// Minimal in-memory state for non-Tauri / Vitest runtime — never fabricates projects, rooms, boards, or agent nodes
const fallbackState = {
  credentials: {
    token: '',
    access_token: '',
    email: '',
    nickname: '',
    plan: '',
    plan_status: '',
    user_id: '',
  },
  settings: { ...DEFAULT_DESKTOP_SETTINGS },
  mcpServers: [] as Array<{
    id: string;
    name: string;
    type: 'stdio' | 'sse';
    command?: string;
    url?: string;
    enabled: boolean;
    status: string;
    tool_count?: number;
  }>,
};

export async function invokeCommand<T = unknown>(
  cmd: string,
  args: Record<string, unknown> = {}
): Promise<T> {
  if (isTauriEnvironment()) {
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      return await invoke<T>(cmd, args);
    } catch (err) {
      console.error(`[Tauri IPC Error] "${cmd}":`, err);
      throw err;
    }
  }

  switch (cmd) {
    // ─── Auth & Credentials ────────────────────────────────────────────
    case 'get_session_summary': {
      const signedIn = Boolean(
        fallbackState.credentials.access_token || fallbackState.credentials.token
      );
      return {
        signed_in: signedIn,
        token_kind: signedIn ? 'desktop' : null,
        email: fallbackState.credentials.email || null,
        user_id: fallbackState.credentials.user_id || null,
        nickname: fallbackState.credentials.nickname || null,
        plan: fallbackState.credentials.plan || null,
        plan_status: fallbackState.credentials.plan_status || null,
      } as unknown as T;
    }

    case 'save_credentials':
      Object.assign(fallbackState.credentials, (args.creds as Record<string, unknown>) || args);
      return { success: true } as unknown as T;

    case 'clear_credentials':
      fallbackState.credentials.token = '';
      fallbackState.credentials.access_token = '';
      return { success: true } as unknown as T;

    // ─── BYOLLM & MCP ──────────────────────────────────────────────────
    case 'start_openrouter_oauth_loopback':
      throw new Error('OpenRouter loopback OAuth requires Tauri Desktop runtime');

    case 'wait_openrouter_oauth_loopback':
      return { ok: false, error: 'Tauri Desktop runtime required' } as unknown as T;

    case 'cancel_openrouter_oauth_loopback':
      return { ok: true } as unknown as T;

    case 'get_mcp_servers':
      return [...fallbackState.mcpServers] as unknown as T;

    case 'save_mcp_servers':
      if (Array.isArray(args.servers)) {
        fallbackState.mcpServers = args.servers as typeof fallbackState.mcpServers;
      }
      return { success: true } as unknown as T;

    case 'test_mcp_server':
      return {
        ok: false,
        server_id: (args.serverId as string) || (args.id as string) || '',
        latency_ms: 0,
        tools_count: 0,
        error: tx('bridge.unavailable'),
      } as unknown as T;

    // ─── PTY Terminal ──────────────────────────────────────────────────
    case 'pty_spawn':
      return {
        ok: false,
        error: tx('bridge.unavailable'),
      } as unknown as T;

    case 'pty_write':
    case 'pty_resize':
    case 'pty_kill':
      return { ok: true } as unknown as T;

    // ─── Desktop Window & Settings ─────────────────────────────────────
    case 'get_desktop_info':
      return {
        app_name: 'Webbee Desktop',
        version: APP_VERSION,
        platform: 'web',
        panel_url: fallbackState.settings.panel_url,
        mode: 'native-desktop',
      } as unknown as T;

    case 'open_desktop_tools':
    case 'toggle_desktop_tools':
    case 'open_offline_fallback':
      return { ok: true } as unknown as T;

    case 'get_update_status':
    case 'check_for_updates_now':
      return {
        status: 'idle',
        current_version: APP_VERSION,
        available_version: null,
        notes: null,
        downloaded_bytes: 0,
        total_bytes: null,
        error: null,
      } as unknown as T;

    case 'restart_to_update':
      return { ok: true } as unknown as T;

    case 'get_desktop_settings':
      return { ...fallbackState.settings } as unknown as T;

    case 'save_desktop_settings': {
      const next = (args.settings as Partial<DesktopSettings>) || {};
      fallbackState.settings = { ...fallbackState.settings, ...next };
      return { ...fallbackState.settings } as unknown as T;
    }

    case 'reset_desktop_settings':
      fallbackState.settings = { ...DEFAULT_DESKTOP_SETTINGS };
      return { ...fallbackState.settings } as unknown as T;

    // ─── Local Workspace, FS & Git (requires Tauri runtime) ────────────
    case 'workspace_list_projects':
      return [] as WorkspaceProject[] as unknown as T;

    case 'workspace_open_project':
    case 'fs_read_file':
    case 'fs_write_file':
      throw new Error(tx('bridge.local_fs'));

    case 'workspace_remove_project':
      return [] as WorkspaceProject[] as unknown as T;

    case 'workspace_pick_folder':
      return null as unknown as T;

    case 'fs_list_dir':
      return [] as DirEntry[] as unknown as T;

    case 'fs_search':
      return [] as SearchMatch[] as unknown as T;

    case 'git_status': {
      const info: GitStatusInfo = {
        is_repo: false,
        branch: '',
        ahead: 0,
        behind: 0,
        clean: true,
        entries: [],
      };
      return info as unknown as T;
    }

    case 'git_diff':
      return '' as unknown as T;

    case 'git_log':
      return [] as GitCommitItem[] as unknown as T;

    // ─── Cross-Platform OS File Access ─────────────────────────────────
    case 'get_os_file_access_status': {
      const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
      const isWin = /Windows/i.test(ua);
      const isMac = /Mac/i.test(ua);
      const os = isWin ? 'windows' : isMac ? 'macos' : 'linux';
      return {
        os,
        home_dir: isWin ? 'C:\\Users\\User' : '/Users/user',
        home_label: '~',
        access_level: isMac ? 'standard' : 'full',
        home_readable: true,
        full_disk_access: isMac ? false : null,
        sandbox: os === 'linux' ? 'native' : null,
        accessible_roots: isWin ? ['C:\\Users\\User', 'C:\\'] : ['~', '/'],
        can_open_os_settings: isMac || isWin,
        guidance_code: isMac ? 'macos_full_disk_access' : null,
      } as unknown as T;
    }

    case 'open_os_file_access_settings':
      return false as unknown as T;

    // ─── Native Local Agent Engine ─────────────────────────────────────
    case 'start_agent_turn':
      throw new Error(tx('bridge.local_agent'));

    case 'respond_agent_confirm':
    case 'stop_agent_turn':
    case 'set_agent_mode':
    case 'set_agent_tier':
      return false as unknown as T;

    // ─── Rooms & Conversations ─────────────────────────────────────────
    case 'list_rooms_and_conversations':
      return [] as RoomInfo[] as unknown as T;

    case 'get_conversation_messages':
      return [] as unknown as T;

    case 'get_conversation_messages_page':
      return {
        messages: [],
        has_more: false,
        next_before_seq: null,
        last_seq: null,
      } as unknown as T;

    case 'local_db_message_bounds':
      return { count: 0, min_seq: 0, max_seq: 0 } as unknown as T;

    case 'create_conversation':
      throw new Error(tx('bridge.create_chat'));

    case 'rename_conversation':
    case 'update_conversation':
      return { ok: true } as unknown as T;

    case 'delete_conversation':
      return true as unknown as T;

    case 'chat_send_message':
      return {
        ok: false,
        status: 503,
        error: tx('bridge.send_message'),
      } as unknown as T;

    // ─── Unified File Bus v1 (/v1/files*) browser fallbacks ────────────
    case 'files_upload_bytes':
    case 'files_upload_local_path':
      return {
        ok: false,
        status: 503,
        mode: 'error',
        unsupported: false,
        payment_required: false,
        file: null,
        error: tx('bridge.upload'),
      } as unknown as T;

    case 'files_list':
      return {
        ok: false,
        status: 404,
        unsupported: true,
        files: [],
        error: 'Unified File Bus requires gateway connection',
      } as unknown as T;

    case 'files_get':
      return {
        ok: false,
        status: 404,
        unsupported: true,
        file: null,
        error: 'Unified File Bus requires gateway connection',
      } as unknown as T;

    case 'files_get_content':
      return {
        ok: false,
        status: 404,
        unsupported: true,
        file_id: '',
        name: null,
        mime: 'application/octet-stream',
        size: 0,
        data_base64: '',
        error: 'Unified File Bus requires gateway connection',
      } as unknown as T;

    case 'files_signed_url':
      return {
        ok: false,
        status: 404,
        unsupported: true,
        file_id: '',
        url: null,
        expires_at: null,
        error: 'Unified File Bus requires gateway connection',
      } as unknown as T;

    case 'files_delete':
      return {
        ok: false,
        status: 404,
        unsupported: true,
        deleted_id: null,
        error: 'Unified File Bus requires gateway connection',
      } as unknown as T;

    case 'chat_poll_turn_live':
      return {
        phase: 'error',
        delta: '',
        done: true,
        error: tx('bridge.unavailable'),
        cursor: '0-0',
      } as unknown as T;

    case 'chat_stop_turn':
      return { ok: false, error: tx('bridge.unavailable') } as unknown as T;

    case 'chat_start_turn_stream':
    case 'chat_stop_turn_stream':
    case 'conversation_events_start':
    case 'conversation_events_stop':
      return false as unknown as T;

    case 'chat_get_messages':
      return { ok: false, messages: [], error: tx('bridge.unavailable') } as unknown as T;

    // ─── Live Agents Room & Versioned Boards ───────────────────────────
    case 'get_agents_room': {
      const resp: AgentsRoomSnapshot & { error?: string } = {
        ok: false,
        building: false,
        version: 0,
        built_at: 0,
        age_s: 0,
        fresh: false,
        nodes: [],
        links: [],
        counts: { work: 0, wait: 0, fail: 0, idle: 0 },
        error: tx('bridge.unavailable'),
      };
      return resp as unknown as T;
    }

    case 'get_agents_boards': {
      const resp: AgentsBoardsResponse & { error?: string } = {
        ok: false,
        version: 0,
        boards: [],
        names: {},
        error: tx('bridge.unavailable'),
      };
      return resp as unknown as T;
    }

    case 'save_agents_boards': {
      const resp: AgentsBoardSaveResult = {
        ok: false,
        conflict: false,
        status: 503,
        error: tx('bridge.unavailable'),
      };
      return resp as unknown as T;
    }

    case 'get_cloud_user_settings':
      return { ok: false, error: tx('bridge.unavailable') } as unknown as T;

    case 'update_cloud_user_settings':
      throw new Error(tx('bridge.cloud_settings'));

    // ─── Centralized Global Share & Coworking (browser fallback) ───────
    case 'list_shares':
      return {
        ok: false,
        status: 404,
        unsupported: true,
        version: 0,
        shares: [],
        error: 'Cloud shares require gateway connection',
      } as unknown as T;

    case 'create_share':
    case 'update_share':
      return {
        ok: false,
        status: 404,
        unsupported: true,
        share: null,
        error: 'Cloud shares require gateway connection',
      } as unknown as T;

    case 'delete_share':
      return {
        ok: false,
        status: 404,
        unsupported: true,
        deleted_id: null,
        error: 'Cloud shares require gateway connection',
      } as unknown as T;

    case 'list_agencies':
    case 'list_roles':
      return [] as unknown as T;

    // ─── Automations, Extensions & Voice (browser fallback returns unavailable) ───
    case 'list_automations':
      return { automations: [], items: [], ok: false, error: tx('bridge.unavailable') } as unknown as T;

    case 'pause_automation':
    case 'resume_automation':
    case 'delete_automation':
      throw new Error(tx('bridge.automations'));

    case 'list_installed_extensions':
      return { extensions: [], apps: [] } as unknown as T;

    case 'list_marketplace_apps':
      return { apps: [] } as unknown as T;

    case 'toggle_extension_enabled':
    case 'install_marketplace_app':
    case 'uninstall_marketplace_app':
    case 'call_extension_action':
      throw new Error(tx('bridge.extensions'));

    case 'voice_list_voices':
      return { voices: [] } as unknown as T;

    case 'voice_get_reply_pref':
      return { reply_mode: 'off' } as unknown as T;

    case 'voice_set_reply_pref':
      return {
        reply_mode: (args.reply_mode as string) || 'off',
        voice: args.voice as string | undefined,
      } as unknown as T;

    case 'update_live_activity':
    case 'end_live_activity':
      return { ok: true } as unknown as T;

    case 'voice_transcribe_audio':
    case 'voice_speak':
    case 'activate_conversation':
      throw new Error(tx('bridge.action'));

    case 'get_orchestra_rooms':
    case 'act_orchestra_room':
      return {
        status: 503,
        ok: false,
        version: 0,
        rooms: [],
        conflict: false,
        error: tx('bridge.unavailable'),
      } as unknown as T;

    case 'get_orchestra_session_rooms':
      return {
        status: 503,
        ok: false,
        version: 0,
        in: [],
        error: tx('bridge.unavailable'),
      } as unknown as T;

    case 'get_system_resources':
      return {
        total_memory_mb:
          typeof navigator !== 'undefined' && 'deviceMemory' in navigator
            ? Number((navigator as Navigator & { deviceMemory?: number }).deviceMemory || 0) * 1024
            : 0,
        available_memory_mb: 0,
        cpu_cores: typeof navigator !== 'undefined' ? navigator.hardwareConcurrency || 4 : 4,
        os: typeof navigator !== 'undefined' ? navigator.platform || 'browser' : 'browser',
        arch: 'web',
        configured_memory_limit_mb: fallbackState.settings.memory_limit_mb || 0,
      } as unknown as T;

    default:
      return { ok: false, error: tx('bridge.unavailable'), cmd } as unknown as T;
  }
}

export type UnlistenFn = () => void;

export async function listenEvent<T = unknown>(
  event: string,
  handler: (payload: T) => void
): Promise<UnlistenFn> {
  if (isTauriEnvironment()) {
    try {
      const { listen } = await import('@tauri-apps/api/event');
      const unlisten = await listen<T>(event, (evt) => handler(evt.payload));
      return unlisten;
    } catch (err) {
      console.error(`[Tauri Listen Error] "${event}":`, err);
    }
  }

  const listener = (e: Event) => {
    const customEvt = e as CustomEvent<T>;
    handler(customEvt.detail);
  };

  window.addEventListener(event, listener);
  return () => window.removeEventListener(event, listener);
}

interface GatewayHttpProxyResponse {
  status: number;
  ok: boolean;
  headers: Record<string, string>;
  body: string;
  is_base64: boolean;
}

function headersToRecord(headers?: HeadersInit): Record<string, string> {
  const out: Record<string, string> = {};
  if (!headers) return out;
  if (headers instanceof Headers) {
    headers.forEach((v, k) => {
      out[k] = v;
    });
  } else if (Array.isArray(headers)) {
    for (const [k, v] of headers) {
      out[k] = v;
    }
  } else {
    for (const [k, v] of Object.entries(headers)) {
      if (v !== undefined) out[k] = String(v);
    }
  }
  return out;
}

/**
 * CORS-safe fetch wrapper for Imperal Gateway calls inside Tauri v2 WebViews
 * (notably iOS WKWebView where origin is tauri://localhost).
 * Falls back to native fetch() in browsers, Vitest, SSE streams, and FormData uploads.
 */
export async function gatewayFetch(
  input: RequestInfo | URL,
  init?: RequestInit & { responseBase64?: boolean }
): Promise<Response> {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
  const headersObj = headersToRecord(init?.headers);
  const accept = (headersObj['Accept'] || headersObj['accept'] || '').toLowerCase();
  const isSse = accept.includes('text/event-stream');
  const body = init?.body;
  const canProxyBody = body === undefined || body === null || typeof body === 'string';

  if (isTauriEnvironment() && isImperalGatewayUrl(url)) {
    if (isSse || !canProxyBody) {
      // Zero-Trust (imperal-auth-v2): NEVER fall through to unauthenticated WebView fetch()
      // for Imperal Gateway URLs in Tauri. SSE streams and multipart uploads must use their
      // dedicated authenticated Rust Tauri commands.
      throw new Error(
        `Gateway transport error: direct ${isSse ? 'SSE' : 'multipart'} fetch is disabled in Tauri; use native Rust command`
      );
    }
    let res: GatewayHttpProxyResponse;
    try {
      res = await invokeCommand<GatewayHttpProxyResponse>('gateway_http_request', {
        req: {
          url,
          method: (init?.method || 'GET').toUpperCase(),
          headers: headersObj,
          body: typeof body === 'string' ? body : undefined,
          response_base64: Boolean(init?.responseBase64),
        },
      });
    } catch (err) {
      // Zero-Trust (imperal-auth-v2): NEVER fall back to unauthenticated browser fetch() in Tauri!
      // Propagate as a transport/transient error so UI never receives a false anonymous 401.
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`Gateway transport error: ${msg}`);
    }

    const respHeaders = new Headers(res.headers || {});
    const isNullBodyStatus = res.status === 204 || res.status === 205 || res.status === 304;
    if (isNullBodyStatus) {
      return new Response(null, { status: res.status, headers: respHeaders });
    }
    if (res.is_base64) {
      const bin = atob(res.body || '');
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i += 1) {
        bytes[i] = bin.charCodeAt(i);
      }
      return new Response(bytes, { status: res.status, headers: respHeaders });
    }
    return new Response(res.body ?? '', { status: res.status, headers: respHeaders });
  }

  const nextInit: RequestInit | undefined =
    isImperalGatewayUrl(url) && init?.credentials === undefined
      ? { ...init, credentials: 'include' }
      : init;
  return fetch(input, nextInit);
}

/**
 * Opens an external HTTPS URL using Tauri opener plugin on iOS/Android/Desktop,
 * with browser fallback.
 */
export async function openExternalUrl(url: string): Promise<void> {
  const trimmed = (url || '').trim();
  if (!trimmed) return;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return;
  } catch {
    return;
  }

  if (isTauriEnvironment()) {
    try {
      const opener = await import('@tauri-apps/plugin-opener');
      if (typeof opener.openUrl === 'function') {
        await opener.openUrl(trimmed);
        return;
      }
    } catch (err) {
      console.warn('[openExternalUrl] plugin-opener failed, falling back to window.open:', err);
    }
  }

  if (typeof window !== 'undefined') {
    window.open(trimmed, '_blank', 'noopener,noreferrer');
  }
}
