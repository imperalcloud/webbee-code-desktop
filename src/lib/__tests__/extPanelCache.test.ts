import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { UINode } from '@imperal/ui-kit';
import {
  EXT_PANEL_FRESH_TTL_MS,
  EXT_PANEL_STALE_MAX_AGE_MS,
  buildExtPanelCacheKey,
  clearExtPanelCache,
  consumeExtensionBatchNdjsonChunk,
  extractBatchCallResponses,
  getCachedExtPanel,
  invalidateExtPanelCache,
  mergeDeclarativeActionParams,
  normalizeExtensionBatchStreamFrame,
  resolveSlotSkeletonHint,
  runDeduplicatedExtPrefetch,
  setCachedExtPanel,
  setExtPanelCacheOwner,
  uploadDeclarativeFiles,
} from '../extPanelCache';
import type { FileBusTransport } from '../files';

const sampleNode = (label: string): UINode => ({
  id: `node-${label}`,
  type: 'Text',
  props: { text: label },
});

describe('extPanelCache (Wave 2b SWR + Zero-Trust + ViewSkeleton + DFileUpload)', () => {
  beforeEach(() => {
    clearExtPanelCache();
    setExtPanelCacheOwner('imp_u_alice');
  });

  it('builds deterministic cache keys regardless of param property order', () => {
    const k1 = buildExtPanelCacheKey('Billing', '__panel__dashboard', { b: 2, a: 1 });
    const k2 = buildExtPanelCacheKey('billing', '__panel__dashboard', { a: 1, b: 2 });
    expect(k1).toBe(k2);
  });

  it('serves fresh entries within TTL, stale entries for SWR revalidation, and evicts expired entries', () => {
    const t0 = 1_700_000_000_000;
    setCachedExtPanel('billing', '__panel__dashboard', { section: 'account' }, sampleNode('v1'), {
      now: t0,
    });

    const freshHit = getCachedExtPanel('billing', '__panel__dashboard', { section: 'account' }, {
      now: t0 + EXT_PANEL_FRESH_TTL_MS - 100,
    });
    expect(freshHit?.fresh).toBe(true);
    expect(freshHit?.stale).toBe(false);
    expect(freshHit?.node.props.text).toBe('v1');

    const staleHit = getCachedExtPanel('billing', '__panel__dashboard', { section: 'account' }, {
      now: t0 + EXT_PANEL_FRESH_TTL_MS + 500,
    });
    expect(staleHit?.fresh).toBe(false);
    expect(staleHit?.stale).toBe(true);
    expect(staleHit?.node.props.text).toBe('v1');

    const expired = getCachedExtPanel('billing', '__panel__dashboard', { section: 'account' }, {
      now: t0 + EXT_PANEL_STALE_MAX_AGE_MS + 1,
    });
    expect(expired).toBeNull();
  });

  it('wipes all cached extension panels on account switch or logout (Zero-Trust)', () => {
    const t0 = 1_700_000_000_000;
    setCachedExtPanel('notes', '__panel__center', {}, sampleNode('alice-secret'), { now: t0 });
    expect(getCachedExtPanel('notes', '__panel__center', {}, { now: t0 + 100 })).not.toBeNull();

    setExtPanelCacheOwner('imp_u_bob');
    expect(
      getCachedExtPanel('notes', '__panel__center', {}, { ownerId: 'imp_u_alice', now: t0 + 200 })
    ).toBeNull();
    expect(getCachedExtPanel('notes', '__panel__center', {}, { now: t0 + 200 })).toBeNull();
  });

  it('invalidates only the mutated extension app when appId is specified', () => {
    const t0 = 1_700_000_000_000;
    setCachedExtPanel('billing', '__panel__dashboard', {}, sampleNode('b'), { now: t0 });
    setCachedExtPanel('notes', '__panel__center', {}, sampleNode('n'), { now: t0 });

    invalidateExtPanelCache('billing');
    expect(getCachedExtPanel('billing', '__panel__dashboard', {}, { now: t0 + 10 })).toBeNull();
    expect(getCachedExtPanel('notes', '__panel__center', {}, { now: t0 + 10 })?.node.props.text).toBe('n');
  });

  it('resolves tailored ViewSkeletonHint variants per extension slot and section', () => {
    expect(resolveSlotSkeletonHint('billing', 'left').variant).toBe('list');
    expect(resolveSlotSkeletonHint('billing', 'right').variant).toBe('form');
    expect(resolveSlotSkeletonHint('billing', 'center', { section: 'account' }).variant).toBe('metrics');
    expect(resolveSlotSkeletonHint('billing', 'center', { section: 'invoices' }).variant).toBe('table');
    expect(resolveSlotSkeletonHint('notes', 'center').variant).toBe('list');
    expect(resolveSlotSkeletonHint('custom-app', 'center').variant).toBe('card');
  });

  it('merges top-level kwargs and nested action.params cleanly', () => {
    const merged = mergeDeclarativeActionParams({
      action: 'call',
      function: '__panel__deferred_stats',
      section: 'usage',
      params: { range: '7d' },
    } as unknown as Parameters<typeof mergeDeclarativeActionParams>[0]);
    expect(merged).toEqual({ section: 'usage', range: '7d' });
  });

  it('uploads DFileUpload files through Unified File Bus v1 and returns UploadedFileRef[]', async () => {
    const uploadBytes = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      mode: 'bus',
      file: {
        file_id: 'file_bus_123',
        name: 'invoice.pdf',
        mime: 'application/pdf',
        mime_type: 'application/pdf',
        size: 5,
      },
      error: null,
    });
    const transport: FileBusTransport = {
      uploadBytes,
      listFiles: vi.fn(),
      getFile: vi.fn(),
      getFileContent: vi.fn(),
      createSignedUrl: vi.fn(),
      deleteFile: vi.fn(),
    };

    const fakeFile = new File(['hello'], 'invoice.pdf', { type: 'application/pdf' });
    const refs = await uploadDeclarativeFiles(
      [{ client_id: 'c1', file: fakeFile }],
      { paramName: 'files', uploadMode: 'file_ref' },
      { appId: 'billing', transport }
    );

    expect(uploadBytes).toHaveBeenCalledTimes(1);
    expect(uploadBytes.mock.calls[0][0]).toMatchObject({
      name: 'invoice.pdf',
      mime: 'application/pdf',
      scope: 'extension',
      source_app: 'billing',
    });
    expect(refs).toEqual([
      {
        client_id: 'c1',
        file_ref: 'file_bus_123',
        name: 'invoice.pdf',
        size: 5,
        mime_type: 'application/pdf',
      },
    ]);
  });

  it('extracts ordered per-slot payloads from Gateway /v1/extensions/{app_id}/batch responses and falls back on malformed shapes', () => {
    const wrapped = {
      results: [
        { ok: true, result: { ui: sampleNode('left') } },
        { ok: true, ui: sampleNode('center') },
      ],
    };
    const parsed = extractBatchCallResponses(wrapped, 2);
    expect(parsed).toHaveLength(2);
    expect((parsed?.[0].ui as UINode).props.text).toBe('left');
    expect((parsed?.[1].ui as UINode).props.text).toBe('center');

    expect(extractBatchCallResponses([{ ui: sampleNode('only-one') }], 2)).toBeNull();
    expect(extractBatchCallResponses({ ok: true }, 1)).toBeNull();
  });

  it('parses progressive NDJSON chunks from POST /v1/extensions/{app_id}/batch/stream across split lines', () => {
    const line1 = JSON.stringify({ index: 0, function: '__panel__sidebar', result: { ui: sampleNode('nav') } });
    const line2 = JSON.stringify({ index: 1, function: '__panel__dashboard', result: { ui: sampleNode('main') } });

    const chunk1 = `${line1}\n${line2.slice(0, 24)}`;
    const first = consumeExtensionBatchNdjsonChunk('', chunk1);
    expect(first.frames).toHaveLength(1);
    expect(first.frames[0]).toMatchObject({
      index: 0,
      function: '__panel__sidebar',
      ok: true,
    });
    expect((first.frames[0].result.ui as UINode).props.text).toBe('nav');
    expect(first.carry).toBe(line2.slice(0, 24));

    const second = consumeExtensionBatchNdjsonChunk(first.carry, `${line2.slice(24)}\n`, {
      nextFallbackIndex: 1,
    });
    expect(second.frames).toHaveLength(1);
    expect(second.frames[0]).toMatchObject({
      index: 1,
      function: '__panel__dashboard',
      ok: true,
    });
    expect((second.frames[0].result.ui as UINode).props.text).toBe('main');
    expect(second.carry).toBe('');

    const errFrame = normalizeExtensionBatchStreamFrame({ index: 2, error: 'slot timeout' }, 2);
    expect(errFrame?.ok).toBe(false);
    expect(errFrame?.error).toBe('slot timeout');
  });

  it('deduplicates concurrent hover prewarm requests per extension key', async () => {
    let calls = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    const p1 = runDeduplicatedExtPrefetch('imp_u_alice::billing', async () => {
      calls += 1;
      await gate;
    });
    const p2 = runDeduplicatedExtPrefetch('imp_u_alice::billing', async () => {
      calls += 1;
    });

    expect(p1).toBe(p2);
    release();
    await Promise.all([p1, p2]);
    expect(calls).toBe(1);

    // After completion, a subsequent prewarm is allowed again
    await runDeduplicatedExtPrefetch('imp_u_alice::billing', async () => {
      calls += 1;
    });
    expect(calls).toBe(2);
  });
});
