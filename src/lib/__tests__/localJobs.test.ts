import { describe, expect, it } from 'vitest';
import { setCurrentLocale } from '../i18n';
import { jobDir, reportDue, sinceText } from '../localJobs';

describe('local jobs (the terminal’s form, imperal_sdk.session_jobs)', () => {
  it('names a job folder exactly as the SDK does', () => {
    expect(jobDir('ses_1', 3)).toBe('$HOME/.imperal-jobs/ses_1-3');
    expect(jobDir('ses_ab:c', 12)).toBe('$HOME/.imperal-jobs/ses_ab_c-12');
    expect(jobDir('x-', 1)).toBe('$HOME/.imperal-jobs/x-_-1');
    expect(jobDir('', 1)).toBe('$HOME/.imperal-jobs/_-1');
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
});
