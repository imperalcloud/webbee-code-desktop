import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildImageRevisePrompt,
  chatInlineImageToDesktopFile,
  extractChatInlineImages,
  extractLiveImageGenerationState,
  isInlineImageAttachment,
  resetChatImageCacheForTests,
  resolveChatImageSrc,
} from '../chatImages';
import enLocale from '../../locales/en.json';
import ruLocale from '../../locales/ru.json';

describe('chatImages - inline generated & attached chat images (#103)', () => {
  beforeEach(() => {
    resetChatImageCacheForTests();
  });

  it('extracts and deduplicates images from File Bus attachments, metadata, and markdown', () => {
    const images = extractChatInlineImages({
      id: 'msg_img_1',
      role: 'assistant',
      created_at: '2026-12-31T01:00:00Z',
      content: [
        'Here is your banner:',
        '![Hero Banner](https://cdn.imperal.io/renders/hero.png)',
        '![Unsafe SVG](data:image/svg+xml,<svg/>)',
        '![Bad JS](javascript:alert(1))',
      ].join('\n'),
      attachments: [
        {
          file_id: 'f_img_100',
          name: 'mockup.webp',
          mime_type: 'image/webp',
          size: 84200,
        },
        {
          file_id: 'f_pdf_200',
          name: 'report.pdf',
          mime_type: 'application/pdf',
          size: 12000,
        },
      ],
      metadata: {
        generated_images: [
          {
            file_id: 'f_img_100',
            name: 'mockup.webp',
            prompt: 'Minimalist SaaS dashboard mockup in dark amber theme',
          },
          {
            url: 'https://cdn.imperal.io/renders/hero.png',
            name: 'hero.png',
            alt: 'Hero Banner',
          },
          {
            url: 'https://cdn.imperal.io/renders/icon.jpg',
            name: 'icon.jpg',
            width: 512,
            height: 512,
          },
        ],
      },
    });

    // Deduped: f_img_100 (1) + hero.png (1) + icon.jpg (1); unsafe SVG/JS and PDF excluded
    expect(images).toHaveLength(3);
    expect(images.map((i) => i.id)).toEqual([
      'bus:f_img_100',
      'url:https://cdn.imperal.io/renders/hero.png',
      'url:https://cdn.imperal.io/renders/icon.jpg',
    ]);
    expect(images[0]).toMatchObject({
      fileId: 'f_img_100',
      name: 'mockup.webp',
      mime: 'image/webp',
      size: 84200,
    });
    expect(images[2]).toMatchObject({
      width: 512,
      height: 512,
      source: 'generated',
    });
  });

  it('correctly identifies inline image attachments vs non-image files', () => {
    expect(
      isInlineImageAttachment({ file_id: 'f1', name: 'poster.png', mime_type: 'image/png' })
    ).toBe(true);
    expect(
      isInlineImageAttachment({ url: 'https://cdn.imperal.io/a.webp', name: 'a.webp' })
    ).toBe(true);
    expect(
      isInlineImageAttachment({ file_id: 'f2', name: 'report.pdf', mime_type: 'application/pdf' })
    ).toBe(false);
    expect(
      isInlineImageAttachment({ url: 'javascript:alert(1)', name: 'evil.png' })
    ).toBe(false);
  });

  it('converts an inline image to a DesktopFileItem for DesktopFileViewerModal and builds revise prompts', () => {
    const fileItem = chatInlineImageToDesktopFile(
      {
        id: 'bus:f_99',
        name: 'landing-hero.png',
        alt: 'Landing Hero',
        fileId: 'f_99',
        mime: 'image/png',
        size: 120000,
        source: 'generated',
        messageId: 'm_99',
        role: 'assistant',
      },
      'https://auth.imperal.io/signed/f_99.png'
    );
    expect(fileItem).toMatchObject({
      id: 'bus:f_99',
      name: 'landing-hero.png',
      kind: 'image',
      source: 'generated',
      fileId: 'f_99',
      url: 'https://auth.imperal.io/signed/f_99.png',
    });

    expect(
      buildImageRevisePrompt({
        name: 'landing-hero.png',
        prompt: 'Dark obsidian hero with warm amber accent',
      })
    ).toContain('landing-hero.png');
    expect(
      buildImageRevisePrompt({
        name: 'landing-hero.png',
        prompt: 'Dark obsidian hero with warm amber accent',
      })
    ).toContain('Dark obsidian hero with warm amber accent');
  });

  it('resolves File Bus images via reusable authenticated content first, falls back to signed-url, and caches results', async () => {
    const getFileContent = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        mime: 'image/png',
        data_base64: 'iVBORw0KGgo=',
      })
      .mockResolvedValueOnce({ ok: false, error: 'content unavailable' });
    const createSignedUrl = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, url: 'https://auth.imperal.io/v1/files/f_fallback_2/temp?sig=ok' });

    // 1. Authenticated content success + cache hit on second call (never burns one-time signed links)
    const first = await resolveChatImageSrc(
      { fileId: 'f_bus_1', mime: 'image/png' },
      { createSignedUrl, getFileContent }
    );
    expect(first).toBe('data:image/png;base64,iVBORw0KGgo=');

    const cached = await resolveChatImageSrc(
      { fileId: 'f_bus_1', mime: 'image/png' },
      { createSignedUrl, getFileContent }
    );
    expect(cached).toBe('data:image/png;base64,iVBORw0KGgo=');
    expect(getFileContent).toHaveBeenCalledTimes(1);
    expect(createSignedUrl).not.toHaveBeenCalled();

    // 2. Content failure -> signed URL fallback
    const fallback = await resolveChatImageSrc(
      { fileId: 'f_fallback_2', mime: 'image/png' },
      { createSignedUrl, getFileContent }
    );
    expect(fallback).toBe('https://auth.imperal.io/v1/files/f_fallback_2/temp?sig=ok');
    expect(createSignedUrl).toHaveBeenCalledTimes(1);

    // 3. Unsafe SVG data URL rejected
    const unsafe = await resolveChatImageSrc({
      url: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=',
    });
    expect(unsafe).toBeNull();
  });

  it('extracts numeric file_ids, strips one-time signed links when file_id is known, and resolves via reusable content', async () => {
    const images = extractChatInlineImages({
      id: 'msg_gen_num',
      role: 'assistant',
      content: 'Generated ![Preview](/v1/files/4299/content) and [render2.jpg](https://auth.imperal.io/v1/files/signed/one-time-tok) (document_id=7691)',
      attachments: [
        {
          file_id: 4299,
          name: 'render.png',
          mime_type: 'image/png',
          url: '/v1/files/4299/content',
        },
      ],
    });

    expect(images).toHaveLength(2);
    expect(images[0]).toMatchObject({
      id: 'bus:4299',
      fileId: '4299',
      name: 'render.png',
      mime: 'image/png',
      url: undefined,
    });
    expect(images[1]).toMatchObject({
      id: 'bus:7691',
      fileId: '7691',
      name: 'render2.jpg',
      url: undefined,
    });

    const getFileContent = vi.fn().mockResolvedValueOnce({
      ok: true,
      mime: 'image/png',
      data_base64: 'iVBORw0KGgo=',
    });
    const createSignedUrl = vi.fn();

    const resolved = await resolveChatImageSrc(images[0], {
      createSignedUrl,
      getFileContent,
    });
    expect(resolved).toBe('data:image/png;base64,iVBORw0KGgo=');
    expect(getFileContent).toHaveBeenCalledWith('4299');
    expect(createSignedUrl).not.toHaveBeenCalled();
  });

  it('produces Codex-style live placeholders for multi-image generate_image calls and transitions to ready images', () => {
    const pending = extractLiveImageGenerationState([
      {
        id: 'call_img_3',
        kind: 'tool',
        tool: 'generate_image',
        args: { prompt: 'Three minimalist posters', count: 3, aspect_ratio: '16:9' },
      },
    ]);
    expect(pending.placeholders).toHaveLength(3);
    expect(pending.placeholders[0]).toMatchObject({ index: 1, total: 3, prompt: 'Three minimalist posters' });
    expect(pending.placeholders[2]).toMatchObject({ index: 3, total: 3 });
    expect(pending.readyImages).toHaveLength(0);

    const finished = extractLiveImageGenerationState([
      {
        id: 'call_img_3',
        kind: 'tool',
        tool: 'generate_image',
        args: { prompt: 'Three minimalist posters', count: 3 },
        ok: true,
        attachments: [
          { file_id: '7691', name: 'poster-1.png', mime_type: 'image/png', url: 'https://auth.imperal.io/v1/files/signed/t1' },
          { file_id: '7692', name: 'poster-2.png', mime_type: 'image/png', url: 'https://auth.imperal.io/v1/files/signed/t2' },
          { file_id: '7693', name: 'poster-3.png', mime_type: 'image/png', url: 'https://auth.imperal.io/v1/files/signed/t3' },
        ],
      },
    ]);
    expect(finished.placeholders).toHaveLength(0);
    expect(finished.readyImages.map((img) => img.fileId)).toEqual(['7691', '7692', '7693']);
    expect(finished.readyImages.every((img) => img.url === undefined)).toBe(true);
  });

  it('has complete EN and RU localization keys for inline chat images', () => {
    const requiredKeys = [
      'chatImages.actions_aria',
      'chatImages.edit_or_regenerate',
      'chatImages.loading',
      'chatImages.rendering',
      'chatImages.rendering_count',
      'chatImages.save',
      'chatImages.view_full',
    ];
    for (const key of requiredKeys) {
      expect((enLocale as unknown as Record<string, unknown>)[key]).toBeTruthy();
      expect((ruLocale as unknown as Record<string, unknown>)[key]).toBeTruthy();
    }
  });
});
