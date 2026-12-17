import { describe, expect, it } from 'vitest';
import { readMessageMeta } from '@imperal/ui-kit/work';
import { applyUsageCharged } from '../usageCharged';

const msg = (id: string, raw?: Record<string, unknown>) => ({ id, role: 'assistant', content: 'hi', created_at: '', raw });

describe('a turn\'s charge from the event stream', () => {
  it('puts the whole charge on the answer it belongs to, over the first, partial one', () => {
    const list = [msg('a1', { id: 'a1', credits: 19, tokens_charged: 19 }), msg('a2')];
    const out = applyUsageCharged(list, { msg_id: 'a1', credits: 219, turn_credits: 19, kernel_credits: 100, fresh_in: 5, out: 7 });
    const meta = readMessageMeta(out[0].raw, out[0].id);
    expect(meta.credits).toBe(219);
    expect(meta.split?.fresh_in).toBe(5);
    expect(out[1]).toBe(list[1]);
  });

  it('redraws again when a late charge re-sends it for the same answer', () => {
    let list = [msg('a1')];
    list = applyUsageCharged(list, { msg_id: 'a1', credits: 119 });
    list = applyUsageCharged(list, { msg_id: 'a1', credits: 219 });
    expect(readMessageMeta(list[0].raw, list[0].id).credits).toBe(219);
  });

  it('leaves the list as it is for another chat, or a frame without a total', () => {
    const list = [msg('a1')];
    expect(applyUsageCharged(list, { msg_id: 'zz', credits: 5 })).toBe(list);
    expect(applyUsageCharged(list, { msg_id: 'a1' })).toBe(list);
  });
});
