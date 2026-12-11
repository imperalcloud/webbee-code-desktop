import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildExtensionFileTransferParams,
  createBusSignedUrl,
  createHttpFileBusTransport,
  deleteBusFile,
  extractFileRefsFromExtensionResponse,
  getBusFile,
  getBusFileContent,
  listBusFiles,
  normalizeFileRef,
  transferFileToExtension,
  uploadFileToBus,
  type FileBusTransport,
} from '../files';
import type { FileRef } from '../../types';

describe('Unified File Bus v1 (src/lib/files.ts)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('normalizes canonical FileRef payloads and rejects invalid records', () => {
    const parsed = normalizeFileRef({
      file_id: 'fil_abc123',
      name: 'hero.png',
      mime: 'image/png',
      size: 2048,
      sha256: 'deadbeef',
      scope: 'extension',
      url: 'https://auth.imperal.io/v1/files/fil_abc123/content?sig=1',
      source_app: 'wordpress-hub',
    });

    expect(parsed).not.toBeNull();
    expect(parsed?.file_id).toBe('fil_abc123');
    expect(parsed?.mime).toBe('image/png');
    expect(parsed?.mime_type).toBe('image/png');
    expect(parsed?.size).toBe(2048);
    expect(parsed?.sha256).toBe('deadbeef');
    expect(parsed?.scope).toBe('extension');

    expect(normalizeFileRef({ name: 'missing-id.txt' })).toBeNull();
    expect(normalizeFileRef(null)).toBeNull();
  });

  it('uploads via POST /v1/files (multipart) and returns canonical FileRef in bus mode', async () => {
    let seenUrl = '';
    let seenMethod = '';
    let seenBodyIsFormData = false;

    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      seenUrl = String(input);
      seenMethod = init?.method ?? 'GET';
      seenBodyIsFormData = init?.body instanceof FormData;
      return new Response(
        JSON.stringify({
          file: {
            file_id: 'fil_bus_01',
            name: 'brief.pdf',
            mime: 'application/pdf',
            size: 12,
            sha256: 'abc123',
            scope: 'chat',
            url: 'https://auth.imperal.io/v1/files/fil_bus_01/content',
          },
        }),
        { status: 201, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    const transport = createHttpFileBusTransport({
      gatewayUrl: 'https://auth.imperal.io',
      accessToken: 'tok_test',
      fetchImpl,
    });

    const res = await uploadFileToBus(
      {
        name: 'brief.pdf',
        mime_type: 'application/pdf',
        size: 12,
        data_base64: 'SGVsbG8gV29ybGQh',
        scope: 'chat',
        conversation_id: 'conv_99',
      },
      transport
    );

    expect(seenUrl).toBe('https://auth.imperal.io/v1/files');
    expect(seenMethod).toBe('POST');
    expect(seenBodyIsFormData).toBe(true);
    expect(res.ok).toBe(true);
    expect(res.mode).toBe('bus');
    expect(res.file?.file_id).toBe('fil_bus_01');
    expect(res.file?.mime).toBe('application/pdf');
  });

  it('falls back transparently to legacy file-reader when POST /v1/files returns 404', async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/v1/files')) {
        return new Response(JSON.stringify({ detail: 'Not Found' }), { status: 404 });
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    const legacyUpload = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      payment_required: false,
      items: [
        {
          file_id: 'fil_legacy_77',
          name: 'banner.png',
          mime_type: 'image/png',
          size: 512,
        },
      ],
      rejected: [],
    });

    const transport = createHttpFileBusTransport({
      gatewayUrl: 'https://auth.imperal.io',
      accessToken: 'tok_test',
      fetchImpl,
      legacyUpload,
    });

    const res = await uploadFileToBus(
      {
        name: 'banner.png',
        mime_type: 'image/png',
        size: 512,
        data_base64: 'iVBORw0KGgo=',
        scope: 'chat',
      },
      transport
    );

    expect(res.ok).toBe(true);
    expect(res.mode).toBe('legacy');
    expect(res.file?.file_id).toBe('fil_legacy_77');
    expect(res.file?.mime).toBe('image/png');
    expect(legacyUpload).toHaveBeenCalledTimes(1);
  });

  it('supports list, get, content download, signed-url, and delete over /v1/files*', async () => {
    const calls: string[] = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      calls.push(`${method} ${url}`);

      if (method === 'GET' && url.includes('/v1/files?')) {
        return new Response(
          JSON.stringify({
            files: [
              { file_id: 'fil_1', name: 'doc.md', mime: 'text/markdown', size: 10, scope: 'chat' },
            ],
          }),
          { status: 200 }
        );
      }
      if (method === 'GET' && url.endsWith('/v1/files/fil_1')) {
        return new Response(
          JSON.stringify({
            file: { file_id: 'fil_1', name: 'doc.md', mime: 'text/markdown', size: 10, scope: 'chat' },
          }),
          { status: 200 }
        );
      }
      if (method === 'GET' && url.endsWith('/v1/files/fil_1/content')) {
        return new Response(new Uint8Array([72, 105]), {
          status: 200,
          headers: { 'Content-Type': 'text/markdown' },
        });
      }
      if (method === 'POST' && url.endsWith('/v1/files/fil_1/signed-url')) {
        return new Response(
          JSON.stringify({
            url: 'https://auth.imperal.io/v1/files/fil_1/content?sig=shortlived',
            expires_at: '2026-12-11T16:00:00Z',
          }),
          { status: 200 }
        );
      }
      if (method === 'DELETE' && url.endsWith('/v1/files/fil_1')) {
        return new Response(JSON.stringify({ ok: true, deleted_id: 'fil_1' }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    const transport = createHttpFileBusTransport({
      gatewayUrl: 'https://auth.imperal.io',
      accessToken: 'tok_test',
      fetchImpl,
    });

    const listed = await listBusFiles({ scope: 'chat', limit: 20 }, transport);
    expect(listed.ok).toBe(true);
    expect(listed.files).toHaveLength(1);

    const fetched = await getBusFile('fil_1', transport);
    expect(fetched.ok).toBe(true);
    expect(fetched.file?.name).toBe('doc.md');

    const content = await getBusFileContent('fil_1', transport);
    expect(content.ok).toBe(true);
    expect(content.data_base64).toBe('SGk=');

    const signed = await createBusSignedUrl('fil_1', 300, transport);
    expect(signed.ok).toBe(true);
    expect(signed.url).toContain('sig=shortlived');

    const deleted = await deleteBusFile('fil_1', transport);
    expect(deleted.ok).toBe(true);
    expect(deleted.deleted_id).toBe('fil_1');

    expect(calls).toEqual([
      'GET https://auth.imperal.io/v1/files?scope=chat&limit=20',
      'GET https://auth.imperal.io/v1/files/fil_1',
      'GET https://auth.imperal.io/v1/files/fil_1/content',
      'POST https://auth.imperal.io/v1/files/fil_1/signed-url',
      'DELETE https://auth.imperal.io/v1/files/fil_1',
    ]);
  });

  it('transfers FileRef from file-reader/chat to wordpress-hub upload_media with signed_url', async () => {
    const file: FileRef = {
      file_id: 'fil_wp_hero_9',
      name: 'hero-banner.webp',
      mime: 'image/webp',
      mime_type: 'image/webp',
      size: 40960,
      sha256: 'cafebabe',
      scope: 'extension',
      url: null,
    };

    const transport: FileBusTransport = {
      uploadBytes: vi.fn(),
      listFiles: vi.fn(),
      getFile: vi.fn(),
      getFileContent: vi.fn(),
      createSignedUrl: vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        unsupported: false,
        file_id: 'fil_wp_hero_9',
        url: 'https://auth.imperal.io/v1/files/fil_wp_hero_9/content?sig=wp123',
        expires_at: '2026-12-11T16:10:00Z',
      }),
      deleteFile: vi.fn(),
    };

    const callExtension = vi.fn().mockResolvedValue({
      status: 'success',
      data: { media_id: 421, url: 'https://blog.example.com/wp-content/uploads/hero-banner.webp' },
    });

    const result = await transferFileToExtension({
      targetAppId: 'wordpress-hub',
      targetFunction: 'upload_media',
      file,
      extraParams: { site_id: 'wp_main' },
      transport,
      callExtension,
    });

    expect(result.ok).toBe(true);
    expect(result.signedUrl).toBe('https://auth.imperal.io/v1/files/fil_wp_hero_9/content?sig=wp123');
    expect(callExtension).toHaveBeenCalledWith(
      'wordpress-hub',
      'upload_media',
      expect.objectContaining({
        site_id: 'wp_main',
        file_id: 'fil_wp_hero_9',
        filename: 'hero-banner.webp',
        mime_type: 'image/webp',
        signed_url: 'https://auth.imperal.io/v1/files/fil_wp_hero_9/content?sig=wp123',
        file_ref: expect.objectContaining({
          file_id: 'fil_wp_hero_9',
          sha256: 'cafebabe',
        }),
      })
    );

    const extracted = extractFileRefsFromExtensionResponse({
      status: 'success',
      data: {
        file_ref: buildExtensionFileTransferParams(file).file_ref,
      },
    });
    expect(extracted).toHaveLength(1);
    expect(extracted[0].file_id).toBe('fil_wp_hero_9');
  });
});
