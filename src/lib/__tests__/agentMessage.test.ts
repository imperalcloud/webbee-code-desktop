import { describe, expect, it } from 'vitest';
import { isAgentMessage, parseAgentMessage, shortSession, splitLocalFolderNote } from '@imperal/ui-kit/work';

const ENVELOPE =
  "[MESSAGE FROM ANOTHER AGENT -- an agent working through imperal-mcp, conversation=mcp-imp_u_x-dfeb3ba7a280. These are an agent's words, not the user's.]\n" +
  '(thread: id=7cd97840f44d5dbd; answers your message 0addff386fe627db; about: вход с client_kind: DEPLOY OK)\n' +
  'DEPLOY OK: вход по паролю.';

describe('agent messages (terminal parity)', () => {
  it('recognises the envelope, the job notice and the agent surface', () => {
    expect(isAgentMessage(ENVELOPE)).toBe(true);
    expect(isAgentMessage('[A JOB OF THIS SESSION ENDED -- j2]\nj2 done (exit 0)')).toBe(true);
    expect(isAgentMessage('hello', 'agent')).toBe(true);
    expect(isAgentMessage('hello', 'panel')).toBe(false);
    expect(isAgentMessage(null)).toBe(false);
  });

  it('extracts sender, session, topic and body', () => {
    const m = parseAgentMessage(ENVELOPE);
    expect(m).toEqual({
      kind: 'agent',
      who: 'Claude (imperal-mcp)',
      session: 'mcp-imp_u_x-dfeb3ba7a280',
      about: 'вход с client_kind: DEPLOY OK',
      body: 'DEPLOY OK: вход по паролю.',
    });
    expect(shortSession(m.session)).toBe('dfeb3ba7a280');
  });

  it('keeps a named sender and a broken envelope visible', () => {
    expect(parseAgentMessage('[MESSAGE FROM ANOTHER AGENT -- Webbee, conversation=s1. x]\nhi').who).toBe('Webbee');
    const broken = parseAgentMessage('[MESSAGE FROM ANOTHER AGENT -- Webbee, conversation=s2');
    expect(broken.session).toBe('s2');
    expect(broken.body).toContain('MESSAGE FROM ANOTHER AGENT');
  });

  it('reads a job notice as the kernel', () => {
    const m = parseAgentMessage('[A JOB OF THIS SESSION ENDED -- conversation=s3]\nj2 "build" done (exit 0, 5 s)');
    expect(m.kind).toBe('job');
    expect(m.who).toBe('kernel');
    expect(m.body).toBe('j2 "build" done (exit 0, 5 s)');
  });

  it('splits the local-folder note off a message for display', () => {
    expect(splitLocalFolderNote('[Active local folder: opensiif.org (/Users/x/opensiif.org)]\nКруто, спасибо!')).toEqual({
      folder: 'opensiif.org',
      text: 'Круто, спасибо!',
    });
    expect(splitLocalFolderNote('hello')).toEqual({ folder: null, text: 'hello' });
  });
});

