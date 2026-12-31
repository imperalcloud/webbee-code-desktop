import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildImageRevisePrompt,
  chatInlineImageToDesktopFile,
  extractChatInlineImages,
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

  it('resolves File Bus images via signed-url first, falls back to base64 content, and caches results', async () => {
    const createSignedUrl = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, url: 'https://auth.imperal.io/signed/img1.png' })
      .mockResolvedValueOnce({ ok: false, error: 'signed url unavailable' });
    const getFileContent = vi.fn().mockResolvedValueOnce({
      ok: true,
      mime: 'image/png',
      data_base64: 'iVBORw0KGgo=',
    });

    // 1. Signed URL success + cache hit on second call
    const first = await resolveChatImageSrc(
      { fileId: 'f_signed_1', mime: 'image/png' },
      { createSignedUrl, getFileContent }
    );
    expect(first).toBe('https://auth.imperal.io/signed/img1.png');

    const cached = await resolveChatImageSrc(
      { fileId: 'f_signed_1', mime: 'image/png' },
      { createSignedUrl, getFileContent }
    );
    expect(cached).toBe('https://auth.imperal.io/signed/img1.png');
    expect(createSignedUrl).toHaveBeenCalledTimes(1);

    // 2. Signed URL failure -> base64 content fallback
    const fallback = await resolveChatImageSrc(
      { fileId: 'f_fallback_2', mime: 'image/png' },
      { createSignedUrl, getFileContent }
    );
    expect(fallback).toBe('data:image/png;base64,iVBORw0KGgo=');
    expect(getFileContent).toHaveBeenCalledTimes(1);

    // 3. Unsafe SVG data URL rejected
    const unsafe = await resolveChatImageSrc({
      url: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=',
    });
    expect(unsafe).toBeNull();
  });

  it('extracts numeric file_ids and treats auth-gated /v1/files/{id}/content URLs as File Bus images', async () => {
    const images = extractChatInlineImages({
      id: 'msg_gen_num',
      role: 'assistant',
      content: 'Generated ![Preview](/v1/files/4299/content)',
      attachments: [
        {
          file_id: 4299,
          name: 'render.png',
          mime_type: 'image/png',
          url: '/v1/files/4299/content',
        },
      ],
    });

    expect(images).toHaveLength(1);
    expect(images[0]).toMatchObject({
      id: 'bus:4299',
      fileId: '4299',
      name: 'render.png',
      mime: 'image/png',
      url: undefined,
    });

    const createSignedUrl = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, url: 'https://auth.imperal.io/v1/files/4299/signed?sig=abc' });
    const getFileContent = vi.fn();

    const resolved = await resolveChatImageSrc(images[0], {
      createSignedUrl,
      getFileContent,
    });
    expect(resolved).toBe('https://auth.imperal.io/v1/files/4299/signed?sig=abc');
    expect(createSignedUrl).toHaveBeenCalledWith('4299', 900);
    expect(getFileContent).not.toHaveBeenCalled();
  });

  it('has complete EN and RU localization keys for inline chat images', () => {
    const requiredKeys = [
      'chatImages.actions_aria',
      'chatImages.edit_or_regenerate',
      'chatImages.loading',
      'chatImages.save',
      'chatImages.view_full',
    ];
    for (const key of requiredKeys) {
      expect((enLocale as unknown as Record<string, unknown>)[key]).toBeTruthy();
      expect((ruLocale as unknown as Record<string, unknown>)[key]).toBeTruthy();
    }
  });
});
