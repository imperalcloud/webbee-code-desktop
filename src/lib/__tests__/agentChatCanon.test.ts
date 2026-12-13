import { describe, it, expect } from 'vitest';
import { withoutClaimMarks } from '../../components/ChatBubble';
import { runFrame } from '../runFrames';

const t = (k: string) => k;

describe('agent chat - one canon with the chats (owner 12-13)', () => {
  it('drops the kernel claim marks from an answer, keeps the words', () => {
    expect(withoutClaimMarks('read `a.md` [L1 read], ran tests [L3 checked] and [unchecked] done')).toBe(
      'read `a.md`, ran tests and done'
    );
  });

  it("shows Webbee's message to another agent as her own card, without the delivery receipt", () => {
    const r = runFrame({ type: 'agent_message_sent', to: 'Claude (imperal-mcp)', ok: true, whole: 'Привет!', note: 'written to x watch' }, t);
    expect(r?.lines).toEqual([{ kind: 'agent_out', text: 'Привет!', to: 'Claude (imperal-mcp)' }]);
  });

  it('a message that did not go out is an error with the reason', () => {
    const r = runFrame({ type: 'agent_message_sent', to: 'X', ok: false, whole: 'hi', note: 'no live session' }, t);
    expect(r?.lines[0].kind).toBe('error');
    expect(r?.lines[0].text).toContain('no live session');
  });
});
