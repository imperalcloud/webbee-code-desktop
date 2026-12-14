import { describe, expect, it } from 'vitest';
import { createCloudShare } from '../centralShareStore';

const input = {
  resource_type: 'project' as const,
  resource_id: 'p1',
  resource_label: 'Imperal Cloud',
  grantee_kind: 'user' as const,
  grantee_id: 'friend@example.com',
  right: 'work' as const,
};
const transport = (share: Record<string, unknown> | null) =>
  ({ createShare: async () => ({ ok: true, status: 200, unsupported: false, share, error: null }) }) as never;

describe('a 2xx from the share door is a grant', () => {
  it('a short answer (an invitation: id and status) is a share, never "HTTP 200"', async () => {
    const r = await createCloudShare(input, transport({ invite_id: 'inv_1', status: 'pending' }));
    expect(r.mode).toBe('cloud');
    expect(r.error).toBeNull();
    expect(r.share.id).toBe('inv_1');
    expect(r.share.grantee_id).toBe('friend@example.com');
    expect(r.share.status).toBe('pending');
  });
  it('a full record is taken as it is', async () => {
    const r = await createCloudShare(input, transport({ id: 's1', resource_type: 'project', resource_id: 'p1', grantee_kind: 'user', grantee_id: 'imp_u_x', right: 'work', status: 'active' }));
    expect(r.share.id).toBe('s1');
    expect(r.share.grantee_id).toBe('imp_u_x');
  });
  it('an empty body still counts', async () => {
    const r = await createCloudShare(input, transport(null));
    expect(r.mode).toBe('cloud');
  });
});
