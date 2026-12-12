import { describe, expect, it } from 'vitest';
import { joinPath, normalizeProjectFileSource, normalizeSourceListing, pathCrumbs } from '../projectSources';

describe('project file sources (spec 10b)', () => {
  it('reads a source; nothing without id and kind', () => {
    expect(
      normalizeProjectFileSource({ id: 7, kind: 's3', label: 'Assets', root: 'bucket/x', status: 'ok', rights: 'read_write', can_manage: true })
    ).toMatchObject({ id: '7', kind: 's3', label: 'Assets', status: 'ok', rights: 'read_write', can_manage: true });
    expect(normalizeProjectFileSource({ kind: 's3' })).toBeNull();
    expect(normalizeProjectFileSource({ id: 'a', kind: 'webdav' })).toMatchObject({ label: 'webdav', can_manage: false, rights: 'read' });
  });

  it('lists folders first, then files, by name', () => {
    const l = normalizeSourceListing(
      { path: '/docs', parent: '/', entries: [{ name: 'b.txt', kind: 'file', size: 5 }, { name: 'z', kind: 'dir' }, { name: 'a.txt', kind: 'file' }, { kind: 'file' }] },
      '/docs'
    );
    expect(l.entries.map((e) => e.name)).toEqual(['z', 'a.txt', 'b.txt']);
    expect(l.entries[1].path).toBe('/docs/a.txt');
    expect(l.parent).toBe('/');
  });

  it('builds crumbs and child paths that cannot climb out of the folder', () => {
    expect(pathCrumbs('/a/b').map((c) => c.path)).toEqual(['/', '/a', '/a/b']);
    expect(joinPath('/docs', 'report.pdf')).toBe('/docs/report.pdf');
    expect(joinPath('/docs/', '../../etc/x')).toBe('/docs/.._.._etc_x');
    expect(joinPath('/', 'a.txt')).toBe('/a.txt');
  });
});
