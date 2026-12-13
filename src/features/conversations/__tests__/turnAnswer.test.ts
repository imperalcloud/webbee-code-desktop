import { describe, expect, it } from 'vitest';
import { turnAnswerIndex } from '../agentSessionsStore';

describe("one answer bubble per turn", () => {
  it('finds the streamed answer even after a status line', () => {
    expect(turnAnswerIndex([{ kind: 'user' }, { kind: 'assistant' }, { kind: 'status' }])).toBe(1);
  });
  it('never reaches into the previous turn', () => {
    expect(turnAnswerIndex([{ kind: 'assistant' }, { kind: 'user' }, { kind: 'status' }])).toBe(-1);
  });
  it('no answer yet', () => {
    expect(turnAnswerIndex([])).toBe(-1);
  });
});
