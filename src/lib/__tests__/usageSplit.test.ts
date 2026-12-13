import { describe, expect, it } from 'vitest';
import { EN_MESSAGES } from '../i18n/en';
import { RU_VIEWS_MESSAGES } from '../i18n/ruViews';
import { compactCount, nextUsage, spendNote, turnFooterLine, usageChip, usageReport } from '../usageSplit';
import type { AgentUsage } from '../../types';

const zero: AgentUsage = { tokens: 0, credits: 0 };
const en = (key: string) => EN_MESSAGES[key] ?? key;
const ru = (key: string) => RU_VIEWS_MESSAGES[key] ?? key;

const charged = {
  type: 'usage', tokens: 15200, credits: 214, session_tokens: 48210, session_credits: 612, charged: true,
  fresh_in: 3100, cache_read: 12000, cache_write: 0, out: 100, service_credits: 71,
};

describe('agent usage (billing spec K.3; session total, owner 12-12)', () => {
  it('the chip shows the session total and the last charged turn split', () => {
    const u = nextUsage(charged, zero);
    expect(u.session_tokens).toBe(48210);
    expect(usageChip(u, en)).toBe('session 48.2k tok · 612 cr │ in 3.1k · cache 12k · write 0 · out 100 · service 71 cr');
    expect(usageChip(u, ru)).toBe('сессия 48.2k ток · 612 кр │ вход 3.1k · кэш 12k · запись 0 · выход 100 · служебные 71 кр');
  });

  it('a live step of the next turn keeps the session total and drops the old split', () => {
    const u = nextUsage({ type: 'usage', tokens: 900, credits: 5, session_tokens: 49110, session_credits: 617 }, nextUsage(charged, zero));
    expect(u.split).toBeUndefined();
    expect(usageChip(u, en)).toBe('session 49.1k tok · 617 cr');
  });

  it('the session total survives a frame that does not repeat it', () => {
    const u = nextUsage({ type: 'usage', tokens: 10, credits: 1 }, nextUsage(charged, zero));
    expect(u.session_tokens).toBe(48210);
    expect(u.session_credits).toBe(612);
  });

  it('an older kernel (no session, no split) keeps the one token count', () => {
    const u = nextUsage({ type: 'usage', tokens: 2400, credits: 3 }, zero);
    expect(usageChip(u, en)).toBe(`${(2400).toLocaleString()} tok`);
    expect(usageReport(u, en)).toBe(`This session: ${(2400).toLocaleString()} tokens · 3 credits.`);
  });

  it('/cost reports the session and the last turn in the app words', () => {
    const u = nextUsage(charged, zero);
    expect(usageReport(u, en)).toBe(
      `This session: ${(48210).toLocaleString()} tokens · 612 credits. Last turn: in 3.1k · cache 12k · write 0 · out 100 · service 71 cr.`,
    );
  });

  it('counts are compact; no service part when it is zero', () => {
    expect([compactCount(999), compactCount(1000), compactCount(2_450_000)]).toEqual(['999', '1k', '2.5M']);
    const u: AgentUsage = { tokens: 10, credits: 1, split: { fresh_in: 1, cache_read: 2, cache_write: 3, out: 4, service_credits: 0 } };
    expect(usageChip(u, en)).toBe('10 tok │ in 1 · cache 2 · write 3 · out 4');
  });

  it('spend-limit frames become one line in the app words; other frames none', () => {
    expect(spendNote({ type: 'spend_warning', scope: 'day', pct: 80, used: 4000, limit: 5000 }, en))
      .toBe(`Spend limit (today): 80% - ${(4000).toLocaleString()} / ${(5000).toLocaleString()} cr`);
    expect(spendNote({ type: 'spend_limit', scope: 'task', used: 800, limit: 800 }, ru))
      .toBe('Лимит трат исчерпан, работа на паузе (эта задача): 100% - 800 / 800 кр');
    expect(spendNote({ type: 'usage', tokens: 1 }, en)).toBeNull();
  });

  it('every usage word exists in both languages', () => {
    const keys = Object.keys(EN_MESSAGES).filter((k) => k.startsWith('machine.usage_'));
    expect(keys.length).toBe(12);
    for (const k of keys) expect(RU_VIEWS_MESSAGES[k], k).toBeTruthy();
  });
});

describe('turn footer (terminal parity, spec 2026-12-12 section 8)', () => {
  it('a charged frame closes the turn with its line; a live counter adds none', () => {
    const u = nextUsage(charged, zero);
    expect(turnFooterLine(charged, u, en)).toBe(
      'in 3.1k · cache 12k · write 0 · out 100 · 214 cr · service 71 cr · session 48.2k tok'
    );
    expect(turnFooterLine(charged, u, ru)).toContain('вход 3.1k');
    const live = { type: 'usage', tokens: 900, credits: 3 };
    expect(turnFooterLine(live, nextUsage(live, zero), en)).toBeNull();
  });
});

describe('the session split adds up every charged turn (owner 12-12)', () => {
  it('sums in / cache / write / out over turns', () => {
    const u1 = nextUsage(charged, zero);
    const u2 = nextUsage({ ...charged, fresh_in: 900, cache_read: 3000, cache_write: 10, out: 50, service_credits: 1 }, u1);
    expect(u2.session_split).toEqual({ fresh_in: 4000, cache_read: 15000, cache_write: 10, out: 150, service_credits: 72 });
    const live = nextUsage({ type: 'usage', tokens: 10, credits: 1 }, u2);
    expect(live.session_split).toEqual(u2.session_split);
  });
});

