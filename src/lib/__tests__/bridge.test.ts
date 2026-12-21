import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { gatewayFetch, invokeCommand, isTauriRuntime } from '../bridge';

describe('Bridge Subsystem', () => {
  const originalWindow = (globalThis as unknown as { window?: unknown }).window;

  beforeEach(() => {
    vi.restoreAllMocks();
    (globalThis as unknown as { window: Record<string, unknown> }).window = {};
  });

  afterEach(() => {
    if (originalWindow !== undefined) {
      (globalThis as unknown as { window?: unknown }).window = originalWindow;
    } else {
      delete (globalThis as unknown as { window?: unknown }).window;
    }
  });

  it('detects pure browser / test runtime when __TAURI_INTERNALS__ is absent', () => {
    expect(isTauriRuntime()).toBe(false);
  });

  it('returns empty MCP servers list in browser/test mode without sample data (Zero-Trust)', async () => {
    const servers = await invokeCommand<Array<{ id: string; name: string }>>('get_mcp_servers');
    expect(Array.isArray(servers)).toBe(true);
    expect(servers).toEqual([]);
  });

  it('handles Zero-Trust unavailable test_mcp_server in browser/test mode', async () => {
    const result = await invokeCommand<{ ok: boolean; error?: string }>('test_mcp_server', { id: 'mcp-1' });
    expect(result.ok).toBe(false);
    expect(result.error).toBe('unavailable');
  });

  it('handles Zero-Trust unavailable pty_spawn in browser/test mode', async () => {
    const result = await invokeCommand<{ ok: boolean; error?: string; pty_id?: string }>('pty_spawn', { cols: 80, rows: 24 });
    expect(result.ok).toBe(false);
    expect(result.error).toBe('unavailable');
    expect(result.pty_id).toBeUndefined();
  });

  it('never fabricates workspaces, rooms, or agents room nodes in browser/test mode', async () => {
    const projects = await invokeCommand<unknown[]>('workspace_list_projects');
    expect(projects).toEqual([]);

    const room = await invokeCommand<{ ok: boolean; nodes: unknown[]; links: unknown[]; error?: string }>('get_agents_room');
    expect(room.ok).toBe(false);
    expect(room.nodes).toEqual([]);
    expect(room.links).toEqual([]);
    expect(room.error).toBe('unavailable');

    const boards = await invokeCommand<{ ok: boolean; boards: unknown[]; error?: string }>('get_agents_boards');
    expect(boards.ok).toBe(false);
    expect(boards.boards).toEqual([]);
    expect(boards.error).toBe('unavailable');
  });

  it('handles native desktop host bridge commands in browser/test mode', async () => {
    const info = await invokeCommand<{ app_name: string; panel_url: string; mode: string }>('get_desktop_info');
    expect(info.app_name).toBe('Webbee Desktop');
    expect(info.panel_url).toBe('https://panel.imperal.io');
    expect(info.mode).toBe('native-desktop');

    const openRes = await invokeCommand<{ ok: boolean }>('open_desktop_tools', { tab: 'terminal' });
    expect(openRes.ok).toBe(true);

    const offlineRes = await invokeCommand<{ ok: boolean }>('open_offline_fallback');
    expect(offlineRes.ok).toBe(true);
  });

  it('invokes Tauri IPC when running inside Tauri runtime', async () => {
    const mockInvoke = vi.fn().mockResolvedValue({ success: true });
    (globalThis as unknown as { window: { __TAURI_INTERNALS__: { invoke: typeof mockInvoke } } }).window = {
      __TAURI_INTERNALS__: {
        invoke: mockInvoke,
      },
    };

    expect(isTauriRuntime()).toBe(true);
    const res = await invokeCommand('greet', { name: 'Sister' });
    expect(mockInvoke).toHaveBeenCalledWith('greet', { name: 'Sister' }, undefined);
    expect(res).toEqual({ success: true });
  });

  it('never falls back to unauthenticated browser fetch() when gateway_http_request fails in Tauri (Zero-Trust)', async () => {
    const mockInvoke = vi.fn().mockRejectedValue(new Error('network timeout'));
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    (globalThis as unknown as { window: { __TAURI_INTERNALS__: { invoke: typeof mockInvoke } } }).window = {
      __TAURI_INTERNALS__: {
        invoke: mockInvoke,
      },
    };

    await expect(gatewayFetch('https://auth.imperal.io/v1/auth/me')).rejects.toThrow(
      /Gateway transport error: network timeout/
    );
    expect(fetchSpy).not.toHaveBeenCalled();

    // Direct SSE and multipart requests to gateway must also never leak to unauthenticated fetch() in Tauri
    await expect(
      gatewayFetch('https://auth.imperal.io/v1/chat/turn/1/stream', {
        headers: { Accept: 'text/event-stream' },
      })
    ).rejects.toThrow(/direct SSE fetch is disabled in Tauri/);
    expect(fetchSpy).not.toHaveBeenCalled();

    vi.unstubAllGlobals();
  });

  it('proxies Imperal Gateway requests through Rust gateway_http_request in Tauri', async () => {
    const mockInvoke = vi.fn().mockResolvedValue({
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ok: true }),
      is_base64: false,
    });
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    (globalThis as unknown as { window: { __TAURI_INTERNALS__: { invoke: typeof mockInvoke } } }).window = {
      __TAURI_INTERNALS__: {
        invoke: mockInvoke,
      },
    };

    const res = await gatewayFetch('https://auth.imperal.io/v1/auth/me', { method: 'GET' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(mockInvoke).toHaveBeenCalledWith(
      'gateway_http_request',
      expect.objectContaining({
        req: expect.objectContaining({
          url: 'https://auth.imperal.io/v1/auth/me',
          method: 'GET',
        }),
      }),
      undefined
    );
    expect(fetchSpy).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it('returns null-body Response cleanly for HTTP 204/205/304 statuses from Rust proxy', async () => {
    for (const status of [204, 205, 304]) {
      const mockInvoke = vi.fn().mockResolvedValue({
        status,
        ok: status < 300,
        headers: {},
        body: '',
        is_base64: false,
      });
      (globalThis as unknown as { window: { __TAURI_INTERNALS__: { invoke: typeof mockInvoke } } }).window = {
        __TAURI_INTERNALS__: {
          invoke: mockInvoke,
        },
      };

      const res = await gatewayFetch('https://auth.imperal.io/v1/healthz', { method: 'GET' });
      expect(res.status).toBe(status);
      expect(res.body).toBeNull();
    }
  });
});
