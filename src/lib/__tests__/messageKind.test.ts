import { describe, expect, it } from 'vitest';
import { messageKind } from '../../components/MessageKindChip';

describe('the kind of a message, as in the panel', () => {
  it('reads type or message_type, top level or metadata; a plain answer has none', () => {
    expect(messageKind({ type: 'function_call' })).toBe('function_call');
    expect(messageKind({ metadata: { message_type: 'automation' } })).toBe('automation');
    expect(messageKind({ type: 'response' })).toBeNull();
    expect(messageKind({ type: 'weird' })).toBeNull();
    expect(messageKind(null)).toBeNull();
  });
});
