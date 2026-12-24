import { beforeEach, describe, expect, it, vi } from 'vitest';

const { gatewayFetchMock, invokeCommandMock } = vi.hoisted(() => ({
  gatewayFetchMock: vi.fn(),
  invokeCommandMock: vi.fn(),
}));

vi.mock('../bridge', () => ({
  gatewayFetch: gatewayFetchMock,
  invokeCommand: invokeCommandMock,
  isTauriEnvironment: () => false,
  listenEvent: vi.fn(),
}));

import { api, isAdminUser } from '../api';
import { isLocalOnlyAgentId } from '../../features/conversations/agentSessionsStore';

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('Admin-only route 403 latch & role gating (Wazuh 403-storm fix)', () => {
  beforeEach(() => {
    gatewayFetchMock.mockReset();
    invokeCommandMock.mockReset();
    api.resetSessionAccessState(null);
  });

  it('recognizes admin role strictly and case-insensitively', () => {
    expect(isAdminUser(null)).toBe(false);
    expect(isAdminUser(undefined)).toBe(false);
    expect(isAdminUser({ role: undefined })).toBe(false);
    expect(isAdminUser({ role: 'user' })).toBe(false);
    expect(isAdminUser({ role: 'member' })).toBe(false);
    expect(isAdminUser({ role: 'admin' })).toBe(true);
    expect(isAdminUser({ role: ' Admin ' })).toBe(true);
  });

  it('latches /v1/tasks/active, /v1/agencies, and /v1/roles after the first 403 and makes no repeat calls', async () => {
    gatewayFetchMock.mockResolvedValue(jsonResponse(403, { detail: 'Admin access required' }));

    // First call hits the gateway and latches on 403
    expect(await api.getActiveTasks({ silent: true })).toEqual([]);
    expect(await api.listAgencies({ silent: true })).toEqual([]);
    expect(await api.listRoles({ silent: true })).toEqual([]);
    expect(gatewayFetchMock).toHaveBeenCalledTimes(3);

    // Subsequent calls return [] immediately without hitting the network
    expect(await api.getActiveTasks({ silent: true })).toEqual([]);
    expect(await api.listAgencies({ silent: true })).toEqual([]);
    expect(await api.listRoles({ silent: true })).toEqual([]);
    expect(gatewayFetchMock).toHaveBeenCalledTimes(3);
  });

  it('blocks admin-only routes immediately once /v1/auth/me confirms a non-admin user', async () => {
    gatewayFetchMock.mockResolvedValueOnce(
      jsonResponse(200, {
        user_id: 'imp_u_regular',
        email: 'user@example.com',
        role: 'user',
      })
    );

    const me = await api.getMe({ silent: true });
    expect(isAdminUser(me)).toBe(false);
    expect(gatewayFetchMock).toHaveBeenCalledTimes(1);

    // Zero network requests for non-admin user
    expect(await api.getActiveTasks({ silent: true })).toEqual([]);
    expect(await api.listAgencies({ silent: true })).toEqual([]);
    expect(await api.listRoles({ silent: true })).toEqual([]);
    expect(gatewayFetchMock).toHaveBeenCalledTimes(1);
  });

  it('resets 403 latches on logout and account switch to an admin user', async () => {
    gatewayFetchMock.mockResolvedValueOnce(jsonResponse(403, { detail: 'Forbidden' }));
    expect(await api.getActiveTasks({ silent: true })).toEqual([]);
    expect(api.isAdminRouteLatched('tasks/active')).toBe(true);

    // Logout clears latch
    invokeCommandMock.mockResolvedValueOnce(undefined);
    await api.logout();
    expect(api.isAdminRouteLatched('tasks/active')).toBe(false);

    // Switching to an admin account allows normal fetching
    gatewayFetchMock
      .mockResolvedValueOnce(
        jsonResponse(200, {
          user_id: 'imp_u_admin',
          email: 'admin@imperal.io',
          role: 'admin',
        })
      )
      .mockResolvedValueOnce(
        jsonResponse(200, {
          tasks: [{ id: 'task_1', title: 'Deploy', status: 'running' }],
        })
      );

    const adminMe = await api.getMe({ silent: true });
    expect(isAdminUser(adminMe)).toBe(true);

    const tasks = await api.getActiveTasks({ silent: true });
    expect(tasks).toHaveLength(1);
    expect(tasks[0].id).toBe('task_1');
  });

  it('identifies local-only unsynced agent tab IDs vs cloud session IDs', () => {
    expect(isLocalOnlyAgentId('agent_1735050000000_ab12cd')).toBe(true);
    expect(isLocalOnlyAgentId('agent_1735050000000_xyz')).toBe(true);
    expect(isLocalOnlyAgentId('marathon-imp_u_123-rabc-sdef')).toBe(false);
    expect(isLocalOnlyAgentId('sess_1')).toBe(false);
    expect(isLocalOnlyAgentId('')).toBe(false);
    expect(isLocalOnlyAgentId(null)).toBe(false);
  });
});
