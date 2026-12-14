import { describe, expect, it } from 'vitest';
import { hiveStatusLine } from '../HiveHome';
import type { Resident } from '../HiveResidents';

const r = (name: string, state: Resident['state'], line?: string): Resident => ({ id: name, name, kind: 'agent', state, line });

describe('the home says plainly what is going on', () => {
  it('who waits comes first', () => {
    expect(hiveStatusLine([r('wpanel', 'wait'), r('Webbee', 'work')], 1, true)).toBe('2 дела ждут твоего ответа.');
    expect(hiveStatusLine([r('wpanel', 'wait')], 0, false)).toBe('One thing waits for your answer.');
  });
  it('then who works, with what', () => {
    expect(hiveStatusLine([r('wpanel', 'work', 'чинит оплату'), r('opensiif', 'work')], 0, true)).toBe('wpanel работает: чинит оплату и ещё 1.');
  });
  it('else everyone rests', () => {
    expect(hiveStatusLine([r('a', 'idle')], 0, true)).toBe('Все отдыхают. Скажи, что сделать.');
  });
});

import { cleanAgentName } from '../HiveResidents';
describe('an agent named by its task, cleanly', () => {
  it('drops session numbers and trailing punctuation', () => {
    expect(cleanAgentName('Исполнитель у мастера a9daefbf4340: шлюз и поверхности', 'Агент')).toBe('Исполнитель у мастера шлюз и поверхности');
    expect(cleanAgentName('Desktop: Connections verified live;', 'Agent')).toBe('Desktop: Connections verified live');
    expect(cleanAgentName('', 'Agent')).toBe('Agent');
  });
});

import { isPersonChat, agentDisplayName } from '../../lib/agentDirectory';
describe('who is an agent', () => {
  it('a person chat, Webbee herself or a bare number is not an agent', () => {
    expect(isPersonChat({ id: 'a', surface: 'telegram' })).toBe(true);
    expect(isPersonChat({ id: 'b', name: 'Webbee' })).toBe(true);
    expect(isPersonChat({ id: 'c', name: '1000245' })).toBe(true);
    expect(isPersonChat({ id: 'd', name: 'Agent (imperal-mcp)', surface: 'mcp' })).toBe(false);
  });
  it('an agent id inside a name is dropped', () => {
    expect(agentDisplayName({ id: 'x', name: 'agent_1797242521053_8mnzwm · leads' }, false)).toBe('leads');
  });
});
