import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  NewProjectDialog,
  canSubmitNewProject,
  resolveProjectNameAfterFolderPick,
} from '../NewProjectDialog';
import enLocale from '../../locales/en.json';
import ruLocale from '../../locales/ru.json';

describe('NewProjectDialog — optional local folder binding (#98)', () => {
  it('allows creating a project with just a name (without any local folder)', () => {
    expect(canSubmitNewProject('')).toBe(false);
    expect(canSubmitNewProject('   ')).toBe(false);
    expect(canSubmitNewProject('Marketing Q1')).toBe(true);
    expect(canSubmitNewProject('  Cloud Ops  ')).toBe(true);
  });

  it('fills project name from picked folder only when untouched or empty', () => {
    expect(resolveProjectNameAfterFolderPick('', false, 'my-repo')).toBe('my-repo');
    expect(resolveProjectNameAfterFolderPick('   ', true, 'my-repo')).toBe('my-repo');
    expect(resolveProjectNameAfterFolderPick('Custom Project', true, 'my-repo')).toBe('Custom Project');
  });

  it('renders optional folder section with clear explanation when local folder binding is available', () => {
    const html = renderToStaticMarkup(
      React.createElement(NewProjectDialog, {
        open: true,
        needsFolder: true,
        onPickFolder: vi.fn().mockResolvedValue(null),
        onClose: vi.fn(),
        onCreate: vi.fn(),
      })
    );

    expect(html).toContain('data-testid="new-project-dialog"');
    expect(html).toContain('data-testid="chat-project-name-input"');
    expect(html).toContain('data-testid="new-project-folder-section"');
    expect(html).toContain('data-testid="new-project-folder-hint"');
    expect(html).toContain('data-testid="new-project-folder"');
    expect(html).toContain('data-testid="new-project-create"');
    expect(html.indexOf('data-testid="chat-project-name-input"')).toBeLessThan(
      html.indexOf('data-testid="new-project-folder-section"')
    );
  });

  it('omits local folder section when needsFolder is false (e.g. web/mobile surface)', () => {
    const html = renderToStaticMarkup(
      React.createElement(NewProjectDialog, {
        open: true,
        needsFolder: false,
        onPickFolder: vi.fn().mockResolvedValue(null),
        onClose: vi.fn(),
        onCreate: vi.fn(),
      })
    );

    expect(html).toContain('data-testid="new-project-dialog"');
    expect(html).toContain('data-testid="chat-project-name-input"');
    expect(html).not.toContain('data-testid="new-project-folder-section"');
  });

  it('provides clear EN and RU explanations that local folder binding is optional (without em-dashes)', () => {
    const keys = [
      'newProjectDialog.folder_label',
      'newProjectDialog.folder_hint',
      'newProjectDialog.hint',
      'newProjectDialog.hint_folder',
      'newProjectDialog.pick_folder',
    ] as const;

    for (const key of keys) {
      const enVal = enLocale[key];
      const ruVal = ruLocale[key];
      expect(typeof enVal).toBe('string');
      expect(typeof ruVal).toBe('string');
      expect(enVal.length).toBeGreaterThan(0);
      expect(ruVal.length).toBeGreaterThan(0);
      expect(enVal).not.toContain('—');
      expect(ruVal).not.toContain('—');
    }

    expect(enLocale['newProjectDialog.folder_label'].toLowerCase()).toContain('optional');
    expect(enLocale['newProjectDialog.folder_hint'].toLowerCase()).toContain('without a folder');
    expect(ruLocale['newProjectDialog.folder_label'].toLowerCase()).toContain('необязательно');
    expect(ruLocale['newProjectDialog.folder_hint'].toLowerCase()).toContain('без неё');
  });
});
