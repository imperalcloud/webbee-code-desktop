import { describe, expect, it } from 'vitest';
import { buildLiveRooms } from '../../features/verification/verificationApi';

describe('rooms with what happens in them (owner 12-12)', () => {
  it('joins room members with the live agent graph', () => {
    const rooms = buildLiveRooms(
      [
        { id: 'r1', name: 'Release', goal: 'ship 0.3', members: [{ session: 's1', role: 'leads' }, { session: 's2', role: 'reviews' }, { session: 'gone', role: 'helps' }] },
        { id: 'r2', members: [] },
        { name: 'no id' },
      ],
      [
        { id: 's1', title: 'Builder', state: 'work', task: 'build desktop', moved_at: 1_700_000_100 },
        { id: 's2', name: 'Checker', state: 'wait', moved_at: 1_700_000_050 },
      ]
    );
    expect(rooms).toHaveLength(2);
    expect(rooms[0]).toMatchObject({ id: 'r1', name: 'Release', goal: 'ship 0.3', member_count: 3, working: 1, attention: 1, last_activity: 1_700_000_100 });
    expect(rooms[0].members?.[0]).toEqual({ session: 's1', name: 'Builder', role: 'leads', state: 'work', task: 'build desktop', moved_at: 1_700_000_100 });
    expect(rooms[0].members?.[2]).toMatchObject({ session: 'gone', name: 'gone', state: 'idle' });
    expect(rooms[1]).toMatchObject({ id: 'r2', name: 'r2', member_count: 0, working: 0, attention: 0 });
  });
});
