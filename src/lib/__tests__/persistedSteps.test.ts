import { describe, expect, it } from 'vitest';
import { extractPersistedMessageSteps } from '../../features/conversations/chatStreamSteps';
import type { ConversationMessage } from '@imperal/ui-kit/work';

describe('a function-call reply shows which actions ran (owner 12-12)', () => {
  it('reads steps kept on the message itself, as the gateway sends them', () => {
    const msg = {
      id: 'm1',
      role: 'assistant',
      content: 'done',
      created_at: '2026-12-13T00:00:00Z',
      raw: { steps: [{ tool: 'mail.send', ok: true, summary: 'sent 1 mail' }] },
    } as unknown as ConversationMessage;
    const steps = extractPersistedMessageSteps(msg);
    expect(steps.length).toBeGreaterThan(0);
    expect(JSON.stringify(steps)).toContain('mail.send');
  });
  it('gives nothing for a message without steps', () => {
    expect(extractPersistedMessageSteps({ id: 'm2', role: 'assistant', content: 'x', created_at: '' } as ConversationMessage)).toEqual([]);
  });
});
