import { describe, expect, it } from 'vitest';
import { sameAnswerIndex, sameTextIndex, turnAnswerIndex } from '../agentSessionsStore';

describe('one answer bubble per answer', () => {
  it('continues the answer being written, even after a status line', () => {
    expect(turnAnswerIndex([{ kind: 'user' }, { kind: 'assistant', streaming: true }, { kind: 'status' }])).toBe(1);
  });
  it('never writes over a finished answer: a marathon milestone stays, the final answer comes at the bottom', () => {
    expect(
      turnAnswerIndex([{ kind: 'user' }, { kind: 'assistant', streaming: false }, { kind: 'tool' }, { kind: 'tool' }])
    ).toBe(-1);
  });
  it('never reaches into the previous turn', () => {
    expect(turnAnswerIndex([{ kind: 'assistant', streaming: true }, { kind: 'user' }, { kind: 'status' }])).toBe(-1);
  });
  it('no answer yet', () => {
    expect(turnAnswerIndex([])).toBe(-1);
  });
  it('the same answer coming again replaces its own bubble', () => {
    const tl = [{ kind: 'user' }, { kind: 'assistant', serverId: 'm1' }, { kind: 'tool' }];
    expect(sameAnswerIndex(tl, 'm1')).toBe(1);
    expect(sameAnswerIndex(tl, 'm2')).toBe(-1);
    expect(sameAnswerIndex(tl, undefined)).toBe(-1);
  });
  it('the same closing words from the marathon end and the final are one answer', () => {
    const tl = [{ kind: 'user' }, { kind: 'assistant', text: 'Done: 3 files.' }, { kind: 'note' }];
    expect(sameTextIndex(tl, ' Done: 3 files. ')).toBe(1);
    expect(sameTextIndex(tl, 'Other words')).toBe(-1);
    expect(sameTextIndex([{ kind: 'assistant', text: 'Hi' }, { kind: 'user' }], 'Hi')).toBe(-1);
  });
});
