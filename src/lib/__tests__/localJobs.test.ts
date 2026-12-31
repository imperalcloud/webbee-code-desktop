import { describe, expect, it } from 'vitest';
import { setCurrentLocale } from '../i18n';
import {
  filterHeldForSession,
  filterJobsForSession,
  jobDir,
  jobSessionPart,
  normalizeHeldCommands,
  reportDue,
  sinceText,
  type LocalJob,
} from '../localJobs';

describe('local jobs (the terminal’s form, imperal_sdk.session_jobs)', () => {
  it('names a job folder exactly as the SDK does', () => {
    expect(jobDir('ses_1', 3)).toBe('$HOME/.imperal-jobs/ses_1-3');
    expect(jobDir('ses_ab:c', 12)).toBe('$HOME/.imperal-jobs/ses_ab_c-12');
    expect(jobDir('x-', 1)).toBe('$HOME/.imperal-jobs/x-_-1');
    expect(jobDir('', 1)).toBe('$HOME/.imperal-jobs/_-1');
    expect(jobSessionPart('ses_ab:c')).toBe('ses_ab_c');
  });
  it('reports when the state changed or a minute passed', () => {
    expect(reportDue(undefined, 'running', 0)).toBe(true);
    expect(reportDue({ state: 'running', at: 0 }, 'running', 30_000)).toBe(false);
    expect(reportDue({ state: 'running', at: 0 }, 'running', 60_000)).toBe(true);
    expect(reportDue({ state: 'running', at: 0 }, 'done', 1_000)).toBe(true);
  });
  it('says how long it runs', () => {
    setCurrentLocale('ru'); expect(sinceText(100, 145_000)).toBe('45 с');
    setCurrentLocale('en'); expect(sinceText(0, 192_000)).toBe('3 min 12 s');
  });
  it('preserves Rust-enriched session_id and req_id in normalizeHeldCommands', () => {
    const out = normalizeHeldCommands([
      {
        req_id: 'req_42',
        session_id: 'coding-imp_u_1-r1-s1',
        command: 'pnpm   test   --run',
        started: 1700000000,
      },
      {
        command: 'cargo build',
        started: 1700000010,
      },
    ], 'fallback-session');
    expect(out).toHaveLength(2);
    expect(out[0]).toMatchObject({
      req_id: 'req_42',
      session_id: 'coding-imp_u_1-r1-s1',
      title: 'pnpm test --run',
    });
    expect(out[1]).toMatchObject({
      req_id: 'held-fallback-session-1',
      session_id: 'fallback-session',
      title: 'cargo build',
    });
  });
  it('matches held commands and background jobs to their session across exact and sanitized IDs', () => {
    const sessionIds = new Set(['coding-imp_u_1-r1:s1', 'local_tab_1']);
    const held = normalizeHeldCommands([
      { req_id: 'r1', session_id: 'coding-imp_u_1-r1:s1', command: 'npm run build', started: 10 },
      { req_id: 'r2', session_id: 'coding-imp_u_1-r1_s1', command: 'cargo test', started: 11 },
      { req_id: 'r3', session_id: 'other-session', command: 'sleep 30', started: 12 },
      { req_id: 'r4', session_id: '', command: 'orphan', started: 13 },
    ]);
    expect(filterHeldForSession(held, sessionIds).map((h) => h.req_id)).toEqual(['r1', 'r2']);

    const makeJob = (over: Partial<LocalJob>): LocalJob => ({
      name: 'j-1',
      id: 'j1',
      n: 1,
      session_part: '',
      session_id: '',
      title: 'job',
      command: 'job',
      state: 'running',
      exit_code: null,
      started: 10,
      reported: '',
      poll: '',
      ...over,
    });
    const jobs: LocalJob[] = [
      makeJob({ name: 'a', session_id: 'coding-imp_u_1-r1:s1' }),
      makeJob({ name: 'b', session_part: 'coding-imp_u_1-r1_s1' }),
      makeJob({ name: 'c', session_id: 'unrelated' }),
    ];
    expect(filterJobsForSession(jobs, sessionIds).map((j) => j.name)).toEqual(['a', 'b']);
  });
});
