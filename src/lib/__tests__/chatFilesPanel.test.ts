import { describe, expect, it } from 'vitest';
import type { ConversationMessage } from '@imperal/ui-kit/work';
import {
  buildBase64DataUrl,
  classifyDesktopFileKind,
  collectDesktopChatFiles,
  decodeBase64ToText,
  decodeBase64Utf8,
  detectCodeLanguage,
  filterDesktopChatFiles,
  formatDesktopFileSize,
  isEditableDesktopFile,
  isSafePreviewUrl,
  sanitizeEmbedFileUrl,
} from '../chatFilesPanel';
import type { FileRef } from '../files';

function makeMsg(
  partial: Partial<ConversationMessage> & {
    id: string;
    role: 'user' | 'assistant' | 'system';
    content: string;
  }
): ConversationMessage {
  return {
    created_at: '2026-12-30T18:00:00Z',
    ...partial,
  } as ConversationMessage;
}

describe('chatFilesPanel - Right Sidebar Files & Lightweight File Viewer/Editor (#101)', () => {
  it('classifies PDF, images, markdown, code, text and binary files accurately', () => {
    expect(classifyDesktopFileKind('quarterly-report.pdf')).toBe('pdf');
    expect(classifyDesktopFileKind('export', 'application/pdf')).toBe('pdf');
    expect(classifyDesktopFileKind('hero-banner.webp')).toBe('image');
    expect(classifyDesktopFileKind('photo', 'image/png')).toBe('image');
    expect(classifyDesktopFileKind('README.md')).toBe('markdown');
    expect(classifyDesktopFileKind('notes.mdx')).toBe('markdown');
    expect(classifyDesktopFileKind('App.tsx')).toBe('code');
    expect(classifyDesktopFileKind('main.rs')).toBe('code');
    expect(classifyDesktopFileKind('config.json')).toBe('code');
    expect(classifyDesktopFileKind('server.log')).toBe('text');
    expect(classifyDesktopFileKind('notes', 'text/plain')).toBe('text');
    expect(classifyDesktopFileKind('voice-note.mp3')).toBe('audio');
    expect(classifyDesktopFileKind('reply', 'audio/ogg')).toBe('audio');
    expect(classifyDesktopFileKind('archive.zip', 'application/zip')).toBe('binary');
    expect(classifyDesktopFileKind('installer.dmg')).toBe('binary');

    expect(detectCodeLanguage('src/App.tsx')).toBe('TypeScript');
    expect(detectCodeLanguage('src/main.js')).toBe('JavaScript');
  });

  it('aggregates and deduplicates generated files, project files, File Bus refs, and workspace entries cleanly', () => {
    const messages: ConversationMessage[] = [
      makeMsg({
        id: 'm1',
        role: 'assistant',
        content: 'Here is your generated report.',
        attachments: [
          {
            file_id: 'file_pdf_1',
            name: 'Q4-Summary.pdf',
            mime_type: 'application/pdf',
            size: 128000,
          },
        ] as unknown as ConversationMessage['attachments'],
        metadata: {
          generated_images: [
            {
              file_id: 'file_gen_img_9',
              name: 'banner.png',
              mime_type: 'image/png',
              size: 64000,
            },
          ],
          generated_audio: [
            {
              file_id: 'file_gen_aud_10',
              name: 'summary.mp3',
              mime_type: 'audio/mpeg',
              size: 32000,
            },
          ],
        } as unknown as ConversationMessage['metadata'],
      }),
      makeMsg({
        id: 'm2',
        role: 'user',
        content: 'Uploaded spec',
        attachments: [
          {
            file_id: 'file_md_2',
            name: 'spec.md',
            mime_type: 'text/markdown',
            size: 4096,
          },
        ] as unknown as ConversationMessage['attachments'],
      }),
    ];

    const busFiles: FileRef[] = [
      {
        file_id: 'file_pdf_1',
        name: 'Q4-Summary.pdf',
        mime: 'application/pdf',
        size: 128000,
        scope: 'chat',
      },
      {
        file_id: 'file_img_3',
        name: 'diagram.png',
        mime: 'image/png',
        size: 42000,
        scope: 'chat',
      },
    ];

    const projectFiles: FileRef[] = [
      {
        file_id: 'file_proj_4',
        name: 'brand-guidelines.pdf',
        mime: 'application/pdf',
        size: 98000,
        scope: 'chat',
        project_id: 'proj_1',
      },
      {
        file_id: 'file_proj_aud_5',
        name: 'podcast-intro.wav',
        mime: 'audio/wav',
        size: 210000,
        scope: 'chat',
        project_id: 'proj_1',
      },
    ];

    const collected = collectDesktopChatFiles({
      messages,
      busFiles,
      projectFiles,
      workspaceRoot: '/tmp/ws',
      workspaceEntries: [
        { name: 'src', is_dir: true, rel_path: 'src' },
        { name: '.DS_Store', is_dir: false, rel_path: '.DS_Store' },
        { name: 'README.md', is_dir: false, rel_path: 'README.md', size: 1200 },
        { name: 'index.ts', is_dir: false, rel_path: 'index.ts', size: 800 },
      ],
    });

    // file_pdf_1 should appear only once (deduplicated across message & busFiles)
    const pdfHits = collected.filter((f) => f.fileId === 'file_pdf_1');
    expect(pdfHits).toHaveLength(1);
    expect(pdfHits[0].kind).toBe('pdf');
    expect(pdfHits[0].source).toBe('generated');

    expect(collected.some((f) => f.fileId === 'file_gen_img_9' && f.kind === 'image' && f.source === 'generated')).toBe(true);
    expect(collected.some((f) => f.fileId === 'file_gen_aud_10' && f.kind === 'audio' && f.source === 'generated')).toBe(true);
    expect(collected.some((f) => f.fileId === 'file_img_3' && f.kind === 'image')).toBe(true);
    expect(collected.some((f) => f.fileId === 'file_proj_4' && f.source === 'project' && f.kind === 'pdf')).toBe(true);
    expect(collected.some((f) => f.fileId === 'file_proj_aud_5' && f.source === 'project' && f.kind === 'audio')).toBe(true);
    expect(collected.some((f) => f.name === 'README.md' && f.source === 'workspace')).toBe(true);
    expect(collected.some((f) => f.name === 'src')).toBe(false);
    expect(collected.some((f) => f.name === '.DS_Store')).toBe(false);

    expect(filterDesktopChatFiles(collected, '', 'workspace').every((f) => f.source === 'workspace')).toBe(true);
    expect(filterDesktopChatFiles(collected, '', 'project').every((f) => f.source === 'project')).toBe(true);
    expect(filterDesktopChatFiles(collected, '', 'project').map((f) => f.fileId)).toEqual(['file_proj_4', 'file_proj_aud_5']);
    expect(filterDesktopChatFiles(collected, '', 'generated').every((f) => f.source !== 'workspace' && f.source !== 'project')).toBe(true);
    expect(filterDesktopChatFiles(collected, 'summary', 'all').map((f) => f.name)).toContain('Q4-Summary.pdf');
    expect(filterDesktopChatFiles(collected, 'audio', 'all').length).toBeGreaterThanOrEqual(2);
  });

  it('allows inline editing strictly for text/code/markdown files confined to a local workspace', () => {
    expect(
      isEditableDesktopFile({
        kind: 'markdown',
        source: 'workspace',
        workspaceRoot: '/tmp/ws',
        relPath: 'README.md',
      })
    ).toBe(true);
    expect(
      isEditableDesktopFile({
        kind: 'code',
        source: 'workspace',
        workspaceRoot: '/tmp/ws',
        relPath: 'src/app.ts',
      })
    ).toBe(true);
    expect(
      isEditableDesktopFile({
        kind: 'pdf',
        source: 'workspace',
        workspaceRoot: '/tmp/ws',
        relPath: 'doc.pdf',
      })
    ).toBe(false);
    expect(
      isEditableDesktopFile({
        kind: 'code',
        source: 'generated',
        workspaceRoot: '/tmp/ws',
        relPath: 'gen.ts',
      })
    ).toBe(false);
    expect(
      isEditableDesktopFile({
        kind: 'code',
        source: 'workspace',
        workspaceRoot: '',
        relPath: 'src/app.ts',
      })
    ).toBe(false);
  });

  it('enforces safe preview URL sanitization and decodes UTF-8 base64 content reliably', () => {
    expect(isSafePreviewUrl('https://files.imperal.io/report.pdf')).toBe(true);
    expect(isSafePreviewUrl('blob:https://desktop.local/abc')).toBe(true);
    expect(isSafePreviewUrl('data:image/png;base64,iVBORw0KGgo=')).toBe(true);
    expect(isSafePreviewUrl('data:application/pdf;base64,JVBERi0x')).toBe(true);

    expect(isSafePreviewUrl('javascript:alert(1)')).toBe(false);
    expect(isSafePreviewUrl('data:text/html,<script>alert(1)</script>')).toBe(false);
    expect(isSafePreviewUrl('data:image/svg+xml;base64,PHN2Zz4=')).toBe(false);
    expect(isSafePreviewUrl('file:///etc/passwd')).toBe(false);
    expect(sanitizeEmbedFileUrl('javascript:alert(1)')).toBeNull();
    expect(sanitizeEmbedFileUrl('  https://cdn.imperal.io/a.png  ')).toBe('https://cdn.imperal.io/a.png');

    const b64 = Buffer.from('Привет, Webbee! 🐝', 'utf-8').toString('base64');
    expect(decodeBase64ToText(b64)).toBe('Привет, Webbee! 🐝');
    expect(decodeBase64Utf8(b64)).toBe('Привет, Webbee! 🐝');
    expect(buildBase64DataUrl('AAAA', 'application/pdf')).toBe('data:application/pdf;base64,AAAA');
    expect(formatDesktopFileSize(512)).toBe('512 B');
    expect(formatDesktopFileSize(2048)).toBe('2.0 KB');
    expect(formatDesktopFileSize(3 * 1024 * 1024)).toBe('3.0 MB');
  });
});
