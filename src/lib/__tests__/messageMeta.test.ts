import { describe, expect, it } from 'vitest';
import { readMessageMeta } from '../../components/MessageMetaRow';

describe('what an answer cost, as in the panel (owner 12-12)', () => {
  it('reads the charged split from the top level or metadata', () => {
    const m = readMessageMeta({ id: 4211, model: 'anthropic/claude-sonnet', metadata: { charged: true, fresh_in: 3100, cache_read: 12000, cache_write: 0, out: 100, credits: 214, service_credits: 9 } });
    expect(m).toMatchObject({ messageId: '4211', model: 'anthropic/claude-sonnet', credits: 214, serviceCredits: 9, split: { fresh_in: 3100, cache_read: 12000, cache_write: 0, out: 100 } });
  });
  it('falls back to the turn tokens and the charged credits before the split arrives', () => {
    expect(readMessageMeta({ id: 'm1', llm_tokens: 900, tokens_charged: 12 })).toMatchObject({ messageId: 'm1', llmTokens: 900, credits: 12 });
    expect(readMessageMeta(null, 'fallback').messageId).toBe('fallback');
  });
});
