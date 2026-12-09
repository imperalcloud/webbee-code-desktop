import { describe, expect, it } from 'vitest';
import {
  filterSlashSuggestions,
  formatCodeHelpMarkdown,
  parseCodeSlashCommand,
} from '../codeCommands';

describe('codeCommands (Webbee Code terminal parity)', () => {
  it('returns null for normal prompts without leading slash', () => {
    expect(parseCodeSlashCommand('fix the tests')).toBeNull();
    expect(parseCodeSlashCommand('   ')).toBeNull();
  });

  it('parses mode, model, facts, marathon, rename, terminal, diff, status, cost, clear, new, help', () => {
    expect(parseCodeSlashCommand('/help')).toEqual({ type: 'help' });
    expect(parseCodeSlashCommand('/clear')).toEqual({ type: 'clear' });
    expect(parseCodeSlashCommand('/status')).toEqual({ type: 'status' });
    expect(parseCodeSlashCommand('/cost')).toEqual({ type: 'cost' });
    expect(parseCodeSlashCommand('/usage')).toEqual({ type: 'cost' });
    expect(parseCodeSlashCommand('/new')).toEqual({ type: 'new' });
    expect(parseCodeSlashCommand('/terminal')).toEqual({ type: 'terminal' });
    expect(parseCodeSlashCommand('/pty')).toEqual({ type: 'terminal' });
    expect(parseCodeSlashCommand('/diff')).toEqual({ type: 'diff' });
    expect(parseCodeSlashCommand('/git')).toEqual({ type: 'diff' });

    expect(parseCodeSlashCommand('/mode')).toEqual({ type: 'mode' });
    expect(parseCodeSlashCommand('/mode autopilot')).toEqual({ type: 'mode', value: 'autopilot' });
    expect(parseCodeSlashCommand('/mode bogus')).toEqual({ type: 'mode', invalid: 'bogus' });

    expect(parseCodeSlashCommand('/model')).toEqual({ type: 'model' });
    expect(parseCodeSlashCommand('/model auto')).toEqual({ type: 'model', value: '' });
    expect(parseCodeSlashCommand('/model smart')).toEqual({ type: 'model', value: 'webbeesmart' });
    expect(parseCodeSlashCommand('/model supersmart')).toEqual({ type: 'model', value: 'supersmart' });
    expect(parseCodeSlashCommand('/model ultra')).toEqual({ type: 'model', value: 'ultrasmart' });
    expect(parseCodeSlashCommand('/model unknown')).toEqual({ type: 'model', invalid: 'unknown' });

    expect(parseCodeSlashCommand('/facts on')).toEqual({ type: 'facts', value: true });
    expect(parseCodeSlashCommand('/facts off')).toEqual({ type: 'facts', value: false });
    expect(parseCodeSlashCommand('/facts maybe')).toEqual({ type: 'facts', invalid: 'maybe' });

    expect(parseCodeSlashCommand('/marathon on')).toEqual({ type: 'marathon', value: true });
    expect(parseCodeSlashCommand('/marathon off')).toEqual({ type: 'marathon', value: false });

    expect(parseCodeSlashCommand('/rename Refactor API')).toEqual({
      type: 'rename',
      name: 'Refactor API',
    });

    expect(parseCodeSlashCommand('/foobar 123')).toEqual({ type: 'unknown', raw: '/foobar' });
  });

  it('filters slash autocomplete suggestions cleanly', () => {
    expect(filterSlashSuggestions('hello')).toEqual([]);
    expect(filterSlashSuggestions('/mode plan')).toEqual([]);
    const all = filterSlashSuggestions('/');
    expect(all.length).toBeGreaterThanOrEqual(10);
    const m = filterSlashSuggestions('/mo');
    expect(m.map((s) => s.cmd)).toEqual(['/mode', '/model']);
  });

  it('formats bilingual terminal help markdown', () => {
    const en = formatCodeHelpMarkdown(false);
    const ru = formatCodeHelpMarkdown(true);
    expect(en).toContain('/terminal');
    expect(en).toContain('Shift+Tab');
    expect(ru).toContain('/terminal');
    expect(ru).toContain('Горячие клавиши');
  });
});
