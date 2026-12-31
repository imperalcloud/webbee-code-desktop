import { describe, expect, it, vi } from 'vitest';
import type { ViewSpec } from '@imperal/ui-kit/view-spec';
import {
  createDesktopViewSpecHost,
  extractViewSpec,
  hasAnyViewSpec,
  isViewSpecObject,
  normalizeCommandResult,
  normalizeViewCommandName,
  resolveManifestViewSpecs,
} from '../viewSpecHost';

const sampleSpec: ViewSpec = {
  view_id: 'notes-list',
  title: 'Notes',
  layout: 'list',
  source: {
    kind: 'command',
    command: 'list_notes',
  },
};

describe('viewSpecHost (Zero-Worker ViewSpecRenderer adapter)', () => {
  it('detects canonical ViewSpec objects and rejects legacy UINode objects', () => {
    expect(isViewSpecObject(sampleSpec)).toBe(true);
    expect(
      isViewSpecObject({
        id: 'legacy-card',
        type: 'Card',
        props: { title: 'Legacy' },
        view_id: 'ignored',
        title: 'Legacy',
      })
    ).toBe(false);
    expect(isViewSpecObject({ view_id: 'missing-title' })).toBe(false);
  });

  it('extracts ViewSpec from direct or wrapped extension responses', () => {
    expect(extractViewSpec(sampleSpec)?.view_id).toBe('notes-list');
    expect(extractViewSpec({ view_spec: sampleSpec })?.view_id).toBe('notes-list');
    expect(extractViewSpec({ data: { view: sampleSpec } })?.view_id).toBe('notes-list');
    expect(extractViewSpec({ ok: true, ui: { id: 'n1', type: 'Text', props: { text: 'hi' } } })).toBeNull();
  });

  it('resolves manifest ViewSpecs across left/center/right/overlay slots', () => {
    const sidebarSpec: ViewSpec = {
      view_id: 'sidebar',
      title: 'Folders',
      layout: 'list',
      source: { kind: 'static', data: [] },
    };
    const resolved = resolveManifestViewSpecs({
      views: {
        left: sidebarSpec,
        main: sampleSpec,
      },
    });
    expect(hasAnyViewSpec(resolved)).toBe(true);
    expect(resolved.left?.view_id).toBe('sidebar');
    expect(resolved.center?.view_id).toBe('notes-list');
    expect(resolved.right).toBeUndefined();
  });

  it('normalizes @appId.command and appId.command prefixes cleanly', () => {
    expect(normalizeViewCommandName('notes', '@notes.create_note')).toBe('create_note');
    expect(normalizeViewCommandName('notes', 'notes.delete_note')).toBe('delete_note');
    expect(normalizeViewCommandName('billing', '__topup__')).toBe('__topup__');
  });

  it('routes ViewSource kinds (static, signal, secret_status, command) through Gateway callbacks', async () => {
    const callExtension = vi.fn().mockResolvedValue({
      ok: true,
      data: [{ id: '1', title: 'Hello' }],
    });
    const getExtensionSecrets = vi.fn().mockResolvedValue({
      secrets: [{ name: 'API_KEY', configured: true }],
    });

    const host = createDesktopViewSpecHost({
      appId: 'notes',
      callExtension,
      getExtensionSecrets,
      openExternalUrl: vi.fn(),
      getSignalValue: (k) => (k === 'active_folder' ? 'inbox' : undefined),
    });

    const ac = new AbortController();
    const fetchCtx = { viewId: 'notes-list', priority: 'critical' as const, signal: ac.signal };

    expect(await host.onFetchSource({ kind: 'static', data: [1, 2] }, fetchCtx)).toEqual([1, 2]);
    expect(await host.onFetchSource({ kind: 'signal', signal_key: 'active_folder' }, fetchCtx)).toBe('inbox');
    expect(await host.onFetchSource({ kind: 'secret_status' }, fetchCtx)).toEqual({
      secrets: [{ name: 'API_KEY', configured: true }],
    });
    expect(getExtensionSecrets).toHaveBeenCalledWith('notes');

    const cmdData = await host.onFetchSource(
      { kind: 'command', command: '@notes.list_notes', filters: { folder: 'inbox' }, limit: 25 },
      fetchCtx
    );
    expect(callExtension).toHaveBeenCalledWith(
      'list_notes',
      { filters: { folder: 'inbox' }, folder: 'inbox', limit: 25 },
      { signal: ac.signal, silent: true }
    );
    expect(cmdData).toEqual([{ id: '1', title: 'Hello' }]);
  });

  it('executes commands, intercepts special actions, and normalizes CommandResult', async () => {
    const callExtension = vi.fn().mockResolvedValue({
      status: 'ok',
      message: 'Saved note',
      data: { id: 'n_1' },
    });
    const onSpecialAction = vi.fn().mockResolvedValueOnce({ ok: true, message: 'Checkout opened' });
    const host = createDesktopViewSpecHost({
      appId: 'billing',
      callExtension,
      openExternalUrl: vi.fn(),
      onSpecialAction,
    });

    const specialRes = await host.onExecuteCommand(
      '__topup__',
      { tokens: 100000 },
      { viewId: 'billing-dashboard' }
    );
    expect(onSpecialAction).toHaveBeenCalledWith('__topup__', { tokens: 100000 });
    expect(specialRes).toEqual({ ok: true, message: 'Checkout opened' });
    expect(callExtension).not.toHaveBeenCalled();

    const regularRes = await host.onExecuteCommand(
      'billing.update_note',
      { title: 'Updated' },
      { viewId: 'billing-dashboard', row: { id: 'r1' } }
    );
    expect(callExtension).toHaveBeenCalledWith('update_note', {
      row: { id: 'r1' },
      title: 'Updated',
    });
    expect(regularRes).toMatchObject({ ok: true, message: 'Saved note' });

    const errRes = normalizeCommandResult({ ok: false, error: 'Insufficient balance' });
    expect(errRes).toEqual({ ok: false, error: 'Insufficient balance' });
  });

  it('enforces fail-closed URL sanitization in onNavigate', () => {
    const openExternalUrl = vi.fn();
    const onInternalNavigate = vi.fn();
    const host = createDesktopViewSpecHost({
      appId: 'notes',
      callExtension: vi.fn(),
      openExternalUrl,
      onInternalNavigate,
    });

    const navCtx = { viewId: 'notes-list', source: 'action' as const };
    host.onNavigate('javascript:alert(1)', navCtx);
    host.onNavigate('data:text/html,<h1>x</h1>', navCtx);
    expect(openExternalUrl).not.toHaveBeenCalled();
    expect(onInternalNavigate).not.toHaveBeenCalled();

    host.onNavigate('/apps/billing', navCtx);
    expect(onInternalNavigate).toHaveBeenCalledWith('/apps/billing');

    host.onNavigate('https://panel.imperal.io/billing', navCtx);
    expect(openExternalUrl).toHaveBeenCalledWith('https://panel.imperal.io/billing');
  });
});
