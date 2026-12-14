import { describe, expect, it } from 'vitest';
import { accountTotals, totalsNow } from '../sessionTotals';

type S = { running: boolean; usage: { tokens: number; credits: number; session_tokens?: number }; timeline: Array<{ id: string; kind: string }>; totals?: any };
const s0: S = { running: false, usage: { tokens: 0, credits: 0 }, timeline: [] };

describe('the whole session counter', () => {
  it('sums every turn, every step and every running stretch', () => {
    let s = accountTotals(undefined, s0, 0);
    // turn 1: runs 10 s, two steps, tokens grow to 1000, credits 5
    s = accountTotals(s, { ...s, running: true }, 1000);
    s = accountTotals(s, { ...s, timeline: [{ id: 't1', kind: 'tool' }, { id: 't2', kind: 'tool' }] }, 2000);
    s = accountTotals(s, { ...s, usage: { tokens: 400, credits: 2 } }, 3000);
    s = accountTotals(s, { ...s, usage: { tokens: 1000, credits: 5 } }, 4000);
    s = accountTotals(s, { ...s, running: false }, 11000);
    // turn 2: the turn counters start again (a drop) - its own value is new
    s = accountTotals(s, { ...s, running: true }, 20000);
    s = accountTotals(s, { ...s, timeline: [...s.timeline, { id: 't3', kind: 'tool' }] }, 21000);
    s = accountTotals(s, { ...s, usage: { tokens: 300, credits: 1 } }, 22000);
    s = accountTotals(s, { ...s, running: false }, 25000);
    const t = totalsNow(s, 30000);
    expect(t.steps).toBe(3);
    expect(t.workMs).toBe(15000);
    expect(t.tokens).toBe(1300);
    expect(t.credits).toBe(6);
  });
  it('a trimmed feed does not count a step twice; the kernel total wins when larger; a running stretch ticks', () => {
    let s = accountTotals(undefined, { ...s0, timeline: [{ id: 'a', kind: 'tool' }] }, 0);
    s = accountTotals(s, { ...s, timeline: [{ id: 'a', kind: 'tool' }] }, 1);
    expect(totalsNow(s, 2).steps).toBe(1);
    s = accountTotals(s, { ...s, usage: { tokens: 10, credits: 0, session_tokens: 99999 } }, 3);
    expect(totalsNow(s, 4).tokens).toBe(99999);
    s = accountTotals(s, { ...s, running: true }, 1000);
    expect(totalsNow(s, 6000).workMs).toBe(5000);
  });
});
