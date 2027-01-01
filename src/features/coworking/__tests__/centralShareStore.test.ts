import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getKvStringSync, resetKvStateCache } from '../../../lib/kvState';
import { resetLocalDbMemoryStores } from '../../../lib/localDb';
import {
  CENTRAL_SHARES_MIGRATED_V1_KEY,
  computeShareSummaryForResource,
  createCloudShare,
  deleteCloudShare,
  loadLocalShares,
  normalizeShareRecord,
  saveLocalShares,
  syncCloudShares,
  updateCloudShare,
  type CentralShareTransport,
} from '../centralShareStore';
import type { CloudShareRecord } from '@imperal/ui-kit/work';

function makeMemoryStorage() {
  const store = new Map<string, string>();
  return {
    getItem: (key: string) => (store.has(key) ? store.get(key)! : null),
    setItem: (key: string, val: string) => {
      store.set(key, String(val));
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => {
      store.clear();
    },
  };
}

describe('centralShareStore — Cloud Granular Share & Coworking Contract v1', () => {
  beforeEach(() => {
    resetKvStateCache();
    resetLocalDbMemoryStores();
    const ls = makeMemoryStorage();
    (globalThis as unknown as { window?: { localStorage: ReturnType<typeof makeMemoryStorage> } }).window = {
      localStorage: ls,
    };
  });

  it('normalizes cloud share records across resource types, grantee kinds, and rights', () => {
    const rec = normalizeShareRecord({
      id: 'shr_1',
      resource_type: 'project',
      resource_id: 'proj_alpha',
      resource_label: 'Alpha Project',
      grantee_kind: 'agent',
      grantee_id: 'agent_reviewer',
      grantee_label: 'QA Agent',
      right: 'decide',
      direction: 'outgoing',
      status: 'active',
    });
    expect(rec).not.toBeNull();
    expect(rec?.resource_type).toBe('project');
    expect(rec?.grantee_kind).toBe('agent');
    expect(rec?.right).toBe('decide');

    // Invalid resource type is rejected
    expect(
      normalizeShareRecord({
        id: 'shr_bad',
        resource_type: 'unknown_thing',
        resource_id: 'x',
        grantee_kind: 'user',
        grantee_id: 'a@b.io',
        right: 'view',
      })
    ).toBeNull();
  });

  it('falls back cleanly to local cache when gateway returns 404 (unsupported)', async () => {
    const cached: CloudShareRecord = {
      id: 'shr_local_1',
      resource_type: 'conversation',
      resource_id: 'conv_1',
      resource_label: 'Release Chat',
      grantee_kind: 'user',
      grantee_id: 'alex@imperal.io',
      grantee_label: 'Alex',
      right: 'work',
      direction: 'outgoing',
      status: 'active',
    };
    saveLocalShares([cached]);

    const transport: CentralShareTransport = {
      listShares: vi.fn().mockResolvedValue({
        ok: false,
        status: 404,
        unsupported: true,
        version: 0,
        shares: [],
        error: 'Not Found',
      }),
      createShare: vi.fn(),
      updateShare: vi.fn(),
      deleteShare: vi.fn(),
      listAgencies: vi.fn().mockResolvedValue([]),
      listRoles: vi.fn().mockResolvedValue([]),
    };

    const res = await syncCloudShares(transport);
    expect(res.mode).toBe('fallback');
    expect(res.shares).toHaveLength(1);
    expect(res.shares[0].id).toBe('shr_local_1');
    expect(window.localStorage.getItem(CENTRAL_SHARES_MIGRATED_V1_KEY)).toBeNull();
  });

  it('uses server as authoritative truth on 200 and migrates pre-cloud local shares once', async () => {
    const localPreCloud: CloudShareRecord = {
      id: 'shr_local_pre',
      resource_type: 'agent',
      resource_id: 'sess_1',
      resource_label: 'Desktop Agent',
      grantee_kind: 'user',
      grantee_id: 'team@imperal.io',
      grantee_label: 'Team Lead',
      right: 'work',
      direction: 'outgoing',
      status: 'active',
    };
    saveLocalShares([localPreCloud]);

    const serverShare: CloudShareRecord = {
      id: 'shr_cloud_existing',
      resource_type: 'account',
      resource_id: 'acc_1',
      resource_label: 'Main Account',
      grantee_kind: 'user',
      grantee_id: 'ops@imperal.io',
      grantee_label: 'Ops',
      right: 'view',
      direction: 'outgoing',
      status: 'active',
    };

    const createShare = vi.fn().mockResolvedValue({
      ok: true,
      status: 201,
      unsupported: false,
      share: { ...localPreCloud, id: 'shr_cloud_migrated' },
    });

    const transport: CentralShareTransport = {
      listShares: vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        unsupported: false,
        version: 3,
        shares: [serverShare],
      }),
      createShare,
      updateShare: vi.fn(),
      deleteShare: vi.fn(),
      listAgencies: vi.fn().mockResolvedValue([]),
      listRoles: vi.fn().mockResolvedValue([]),
    };

    const res = await syncCloudShares(transport);
    expect(res.mode).toBe('cloud');
    expect(res.migratedCount).toBe(1);
    expect(createShare).toHaveBeenCalledTimes(1);
    expect(res.shares.map((s) => s.id)).toEqual(['shr_cloud_existing', 'shr_cloud_migrated']);
    expect(getKvStringSync(CENTRAL_SHARES_MIGRATED_V1_KEY)).toBe('1');
    expect(window.localStorage.getItem(CENTRAL_SHARES_MIGRATED_V1_KEY)).toBeNull();
    expect(loadLocalShares().map((s) => s.id)).toEqual(['shr_cloud_existing', 'shr_cloud_migrated']);
  });

  it('computes merged share summaries for conversations, projects, and agents showing exact recipients', () => {
    const shares: CloudShareRecord[] = [
      {
        id: 'shr_c1',
        resource_type: 'conversation',
        resource_id: 'conv_42',
        grantee_kind: 'user',
        grantee_id: 'maria@imperal.io',
        grantee_label: 'Maria',
        right: 'work',
        direction: 'outgoing',
        status: 'active',
      },
      {
        id: 'shr_c2',
        resource_type: 'conversation',
        resource_id: 'conv_42',
        grantee_kind: 'agent',
        grantee_id: 'agent_qa',
        grantee_label: 'QA Agent',
        right: 'view',
        direction: 'outgoing',
        status: 'active',
      },
      {
        id: 'shr_revoked',
        resource_type: 'conversation',
        resource_id: 'conv_42',
        grantee_kind: 'user',
        grantee_id: 'old@imperal.io',
        grantee_label: 'Revoked User',
        right: 'view',
        direction: 'outgoing',
        status: 'revoked',
      },
    ];

    const summary = computeShareSummaryForResource('conversation', 'conv_42', shares, {
      shared: true,
      count: 1,
      direction: 'incoming',
      recipients: [{ id: 'owner@imperal.io', label: 'Owner', kind: 'user', right: 'manage' }],
    });

    expect(summary).not.toBeNull();
    expect(summary?.shared).toBe(true);
    expect(summary?.direction).toBe('both');
    expect(summary?.count).toBe(3);
    expect(summary?.recipients.map((r) => r.label)).toEqual(['Owner', 'Maria', 'QA Agent']);
  });

  it('supports create, update, and revoke mutations against cloud transport', async () => {
    const transport: CentralShareTransport = {
      listShares: vi.fn(),
      createShare: vi.fn().mockResolvedValue({
        ok: true,
        status: 201,
        unsupported: false,
        share: {
          id: 'shr_new',
          resource_type: 'project',
          resource_id: 'proj_1',
          grantee_kind: 'user',
          grantee_id: 'dev@imperal.io',
          grantee_label: 'Dev',
          right: 'view',
          direction: 'outgoing',
          status: 'active',
        },
      }),
      updateShare: vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        unsupported: false,
        share: {
          id: 'shr_new',
          resource_type: 'project',
          resource_id: 'proj_1',
          grantee_kind: 'user',
          grantee_id: 'dev@imperal.io',
          grantee_label: 'Dev',
          right: 'decide',
          direction: 'outgoing',
          status: 'active',
        },
      }),
      deleteShare: vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        unsupported: false,
        deleted_id: 'shr_new',
      }),
      listAgencies: vi.fn().mockResolvedValue([]),
      listRoles: vi.fn().mockResolvedValue([]),
    };

    const created = await createCloudShare(
      {
        resource_type: 'project',
        resource_id: 'proj_1',
        grantee_kind: 'user',
        grantee_id: 'dev@imperal.io',
        right: 'view',
      },
      transport
    );
    expect(created.mode).toBe('cloud');
    expect(created.share.id).toBe('shr_new');

    const updated = await updateCloudShare('shr_new', { right: 'decide' }, transport);
    expect(updated.mode).toBe('cloud');
    expect(updated.share?.right).toBe('decide');

    const deleted = await deleteCloudShare('shr_new', transport);
    expect(deleted.mode).toBe('cloud');
    expect(deleted.error).toBeNull();
  });

  it('refuses local-only unsynced Desktop agent ids in createCloudShare before calling POST /v1/shares', async () => {
    const createShare = vi.fn();
    const transport: CentralShareTransport = {
      listShares: vi.fn(),
      createShare,
      updateShare: vi.fn(),
      deleteShare: vi.fn(),
      listAgencies: vi.fn().mockResolvedValue([]),
      listRoles: vi.fn().mockResolvedValue([]),
    };

    const resAsResource = await createCloudShare(
      {
        resource_type: 'agent',
        resource_id: 'agent_1735050000000_ab12cd',
        resource_label: 'Fresh Local Agent',
        grantee_kind: 'user',
        grantee_id: 'teammate@imperal.io',
        right: 'work',
      },
      transport
    );
    expect(resAsResource.mode).toBe('error');
    expect(resAsResource.error).toBeTruthy();
    expect(createShare).not.toHaveBeenCalled();

    const resAsGrantee = await createCloudShare(
      {
        resource_type: 'project',
        resource_id: 'proj_1',
        grantee_kind: 'agent',
        grantee_id: 'agent_1735050000000_xy98zw',
        right: 'work',
      },
      transport
    );
    expect(resAsGrantee.mode).toBe('error');
    expect(resAsGrantee.error).toBeTruthy();
    expect(createShare).not.toHaveBeenCalled();
  });

  it('skips stale local-only agent ids during one-time syncCloudShares migration', async () => {
    const staleLocalAgentShare: CloudShareRecord = {
      id: 'shr_local_unsynced',
      resource_type: 'agent',
      resource_id: 'agent_1735050000000_ab12cd',
      resource_label: 'Unsynced Agent',
      grantee_kind: 'user',
      grantee_id: 'team@imperal.io',
      grantee_label: 'Team',
      right: 'view',
      direction: 'outgoing',
      status: 'active',
    };
    saveLocalShares([staleLocalAgentShare]);

    const createShare = vi.fn();
    const transport: CentralShareTransport = {
      listShares: vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        unsupported: false,
        version: 1,
        shares: [],
      }),
      createShare,
      updateShare: vi.fn(),
      deleteShare: vi.fn(),
      listAgencies: vi.fn().mockResolvedValue([]),
      listRoles: vi.fn().mockResolvedValue([]),
    };

    const res = await syncCloudShares(transport);
    expect(res.mode).toBe('cloud');
    expect(res.migratedCount).toBe(0);
    expect(createShare).not.toHaveBeenCalled();
    expect(getKvStringSync(CENTRAL_SHARES_MIGRATED_V1_KEY)).toBe('1');
    expect(window.localStorage.getItem(CENTRAL_SHARES_MIGRATED_V1_KEY)).toBeNull();
  });
});
