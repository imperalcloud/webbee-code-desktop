import { describe, expect, it } from 'vitest';
import { modeOf, parseRemoteStatus, routeOf } from '../remoteControl';

describe('control from afar (Coding Remote)', () => {
  it('reads the gateway state as places', () => {
    expect(routeOf({ enabled: true, mirror: ['tg'], steer: ['tg', 'panel'] })).toEqual({ enabled: true, places: ['tg', 'panel'] });
    expect(routeOf({ enabled: false, mirror: ['tg'], steer: [] })).toEqual({ enabled: false, places: ['tg'] });
    expect(routeOf({ enabled: true, mirror: [], steer: [] })).toEqual({ enabled: false, places: [] });
  });
  it('says the Coding Remote app word for a set of places', () => {
    expect(modeOf({ enabled: true, places: ['tg', 'panel'] })).toBe('both');
    expect(modeOf({ enabled: true, places: ['panel'] })).toBe('panel');
    expect(modeOf({ enabled: false, places: ['tg'] })).toBe('off');
  });
  it('reads the status from the app result as from the door', () => {
    const app = { data: { state: { enabled: true, mirror: ['tg'], steer: ['tg'] }, tabs: [{ session_id: 's1', title: 'repo', live: true, route: null }] } };
    const s = parseRemoteStatus(app, 'app');
    expect(s.account).toEqual({ enabled: true, places: ['tg'] });
    expect(s.tabs[0]).toMatchObject({ session_id: 's1', route: null, live: true });
    expect(s.via).toBe('app');
  });
});
