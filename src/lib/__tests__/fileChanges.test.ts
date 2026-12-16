import { describe, expect, it } from 'vitest';
import { fileChangesOf, stepKind } from '@imperal/ui-kit/work';

const inRepo = { path: '/w/app/src/a.ts', repo: 'app', repo_root: '/w/app', rel: 'src/a.ts', branch: 'main' };

describe('the files an agent changed, always in sight', () => {
  it('one row per file with its place, branch and summed +/-', () => {
    const steps = [
      { kind: 'tool', tool: 'read_file', ok: true },
      { kind: 'tool', tool: 'edit_file', ok: true, place: inRepo, diff: '--- a/src/a.ts\n+++ b/src/a.ts\n@@ -2,1 +2,2 @@\n-two\n+TWO\n+three' },
      { kind: 'tool', tool: 'edit_file', ok: true, place: inRepo, diff: '--- a/src/a.ts\n+++ b/src/a.ts\n@@ -5,1 +5,1 @@\n-x\n+y' },
    ];
    const c = fileChangesOf(steps);
    expect(c).toHaveLength(1);
    expect(c[0]).toMatchObject({ added: 3, removed: 2, created: false, failed: false });
    expect(c[0].place.branch).toBe('main');
    expect(c[0].diffs).toHaveLength(2);
  });
  it('a new file outside git is named by its full path and marked created', () => {
    const c = fileChangesOf([
      { kind: 'tool', tool: 'write_file', ok: true, place: { path: '/home/me/notes/plan.md' }, diff: '--- a/plan.md\n+++ b/plan.md\n@@ -1,0 +1,2 @@\n+a\n+b\n' },
    ]);
    expect(c[0]).toMatchObject({ created: true, added: 2, removed: 0 });
    expect(c[0].place.path).toBe('/home/me/notes/plan.md');
  });
  it('a batch edit over two files gives two rows', () => {
    const c = fileChangesOf([
      {
        kind: 'tool',
        tool: 'multi_edit',
        ok: true,
        places: [{ path: '/x/a' }, { path: '/x/b' }],
        diff: '--- a/a\n+++ b/a\n@@ -1,1 +1,1 @@\n-1\n+2\n--- a/b\n+++ b/b\n@@ -1,1 +1,1 @@\n-3\n+4\n',
      },
    ]);
    expect(c.map((x) => x.place.path)).toEqual(['/x/a', '/x/b']);
  });
  it('a failed write shows as not changed; a running one not yet', () => {
    const c = fileChangesOf([
      { kind: 'tool', tool: 'write_file', ok: false, args: { file_path: 'a.txt' } },
      { kind: 'tool', tool: 'edit_file', args: { path: 'b.txt' } },
    ]);
    expect(c).toHaveLength(1);
    expect(c[0]).toMatchObject({ failed: true });
  });
  it('steps are counted by what they do', () => {
    expect(stepKind('edit_file')).toBe('change');
    expect(stepKind('grep_code')).toBe('read');
    expect(stepKind('bash')).toBe('command');
    expect(stepKind('web_search')).toBe('read');
    expect(stepKind('agent_message')).toBe('other');
  });
});
