import React, { useState, useEffect } from 'react';
import {
  FileCode2,
  FileDiff,
  Save,
  X,
  WrapText,
  Copy,
  Check,
  RefreshCw,
  FolderOpen,
} from 'lucide-react';
import type { FileReadResult } from '../../types';
import { UiEmpty, useI18n } from '../../lib/ui-helpers';

export interface OpenFileTab {
  rel_path: string;
  data: FileReadResult;
  draft: string;
  dirty: boolean;
}

interface CodeDiffViewerProps {
  tabs: OpenFileTab[];
  activeTabPath: string | null;
  diffView: { title: string; content: string; relPath?: string } | null;
  wordWrap: boolean;
  fontSize: number;
  highlightLine?: number | null;
  onSelectTab: (relPath: string) => void;
  onCloseTab: (relPath: string) => void;
  onChangeDraft: (relPath: string, nextContent: string) => void;
  onSaveFile: (relPath: string) => Promise<void>;
  onCloseDiff: () => void;
  onRefreshDiff: (relPath?: string) => void;
  onToggleWordWrap: () => void;
  onOpenFolder?: () => void;
}

export const CodeDiffViewer: React.FC<CodeDiffViewerProps> = ({
  tabs,
  activeTabPath,
  diffView,
  wordWrap,
  fontSize,
  highlightLine,
  onSelectTab,
  onCloseTab,
  onChangeDraft,
  onSaveFile,
  onCloseDiff,
  onRefreshDiff,
  onToggleWordWrap,
  onOpenFolder,
}) => {
  const { t } = useI18n();
  const [saving, setSaving] = useState(false);
  const [copied, setCopied] = useState(false);

  const activeTab = tabs.find((t) => t.rel_path === activeTabPath) || null;

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        if (activeTab && activeTab.dirty && !diffView) {
          e.preventDefault();
          handleSave();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeTab, diffView]);

  const handleSave = async () => {
    if (!activeTab || saving) return;
    setSaving(true);
    try {
      await onSaveFile(activeTab.rel_path);
    } finally {
      setSaving(false);
    }
  };

  const handleCopy = async () => {
    const text = diffView ? diffView.content : activeTab?.draft || '';
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // clipboard unavailable
    }
  };

  const renderDiffLines = (raw: string) => {
    const lines = raw.split('\n');
    if (lines.length === 1 && !lines[0].trim()) {
      return (
        <div className="p-8">
          <UiEmpty
            title={t('machine.diff_empty_title')}
            description={t('machine.diff_empty_desc')}
          />
        </div>
      );
    }
    return (
      <div className="font-mono leading-relaxed py-2" style={{ fontSize: `${fontSize}px` }}>
        {lines.map((line, idx) => {
          let cls = 'text-body px-4 py-0.5';
          if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('diff --git')) {
            cls = 'text-muted font-semibold bg-panel/70 px-4 py-1 border-y border-hair';
          } else if (line.startsWith('@@')) {
            cls = 'diff-line-hunk font-medium px-4 py-0.5';
          } else if (line.startsWith('+')) {
            cls = 'diff-line-add text-body px-4 py-0.5';
          } else if (line.startsWith('-')) {
            cls = 'diff-line-del text-body px-4 py-0.5';
          }
          return (
            <div key={idx} className={`flex gap-3 ${cls} ${wordWrap ? 'whitespace-pre-wrap break-all' : 'whitespace-pre'}`}>
              <span className="select-none text-[10px] text-subtle w-9 text-right shrink-0">{idx + 1}</span>
              <span className="flex-1">{line || ' '}</span>
            </div>
          );
        })}
      </div>
    );
  };

  return (
    <div className="flex flex-col h-full bg-app overflow-hidden">
      {/* Tabs bar */}
      <div className="flex items-center justify-between border-b border-hair bg-panel px-2 h-9 shrink-0 gap-2">
        <div className="flex items-center gap-1 overflow-x-auto no-scrollbar min-w-0">
          {diffView && (
            <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-card border border-[var(--imp-color-primary)]/40 text-xs font-medium text-body shrink-0">
              <FileDiff className="h-3.5 w-3.5 text-primary" />
              <span className="max-w-[200px] truncate">{diffView.title}</span>
              <button
                type="button"
                onClick={onCloseDiff}
                className="p-0.5 rounded hover:bg-app text-muted hover:text-body"
                title={t('machine.close_diff')}
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          )}

          {tabs.map((tab) => {
            const isActive = !diffView && tab.rel_path === activeTabPath;
            const fileName = tab.rel_path.split('/').pop() || tab.rel_path;
            return (
              <div
                key={tab.rel_path}
                onClick={() => {
                  if (diffView) onCloseDiff();
                  onSelectTab(tab.rel_path);
                }}
                className={`group inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs cursor-pointer transition-colors shrink-0 border ${
                  isActive
                    ? 'bg-app border-hair text-body font-medium'
                    : 'border-transparent text-muted hover:text-body hover:bg-card/60'
                }`}
                title={tab.rel_path}
              >
                <FileCode2 className="h-3.5 w-3.5 text-primary shrink-0" />
                <span className="max-w-[160px] truncate">{fileName}</span>
                {tab.dirty && (
                  <span
                    className="h-1.5 w-1.5 rounded-full bg-[var(--imp-color-warning)] shrink-0"
                    title={t('machine.unsaved_changes')}
                  />
                )}
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onCloseTab(tab.rel_path);
                  }}
                  className="p-0.5 rounded opacity-60 group-hover:opacity-100 hover:bg-card text-muted hover:text-body"
                  title={t('machine.close_tab')}
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            );
          })}
        </div>

        {/* Actions */}
        <div className="flex items-center gap-1 shrink-0">
          {diffView ? (
            <button
              type="button"
              onClick={() => onRefreshDiff(diffView.relPath)}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs text-muted hover:text-body hover:bg-card transition-colors"
              title={t('machine.refresh_diff')}
            >
              <RefreshCw className="h-3.5 w-3.5" />
            </button>
          ) : (
            activeTab && (
              <>
                <span className="hidden md:inline text-[11px] font-mono text-muted px-1.5">
                  {activeTab.data.language} · {activeTab.data.line_count} {t('machine.lines')}
                </span>
                <button
                  type="button"
                  onClick={handleSave}
                  disabled={!activeTab.dirty || saving}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-medium bg-primary text-[var(--imp-color-text-on-primary)] hover:opacity-90 disabled:opacity-40 transition-opacity"
                  title={t('machine.save_shortcut')}
                >
                  <Save className="h-3 w-3" />
                  <span>{saving ? t('machine.saving') : t('machine.save')}</span>
                </button>
              </>
            )
          )}

          <button
            type="button"
            onClick={onToggleWordWrap}
            className={`p-1.5 rounded-md transition-colors ${
              wordWrap ? 'bg-card text-primary' : 'text-muted hover:text-body hover:bg-card'
            }`}
            title={t('machine.word_wrap')}
          >
            <WrapText className="h-3.5 w-3.5" />
          </button>

          {(activeTab || diffView) && (
            <button
              type="button"
              onClick={handleCopy}
              className="p-1.5 rounded-md text-muted hover:text-body hover:bg-card transition-colors"
              title={t('machine.copy_content')}
            >
              {copied ? (
                <Check className="h-3.5 w-3.5 text-[var(--imp-color-success)]" />
              ) : (
                <Copy className="h-3.5 w-3.5" />
              )}
            </button>
          )}
        </div>
      </div>

      {/* Main Content */}
      {diffView ? (
        <div className="flex-1 overflow-auto bg-app">{renderDiffLines(diffView.content)}</div>
      ) : activeTab ? (
        <div className="flex-1 flex flex-col overflow-hidden">
          <div className="px-3 py-1 bg-panel/40 border-b border-hair text-[11px] font-mono text-muted flex items-center justify-between shrink-0">
            <span className="truncate">{activeTab.rel_path}</span>
            {activeTab.data.truncated && (
              <span className="text-[10px] text-[var(--imp-color-warning)]">
                {t('machine.file_truncated')}
              </span>
            )}
          </div>
          <div className="flex-1 flex overflow-auto relative">
            {/* Line numbers gutter */}
            <div
              className="select-none py-3 px-2.5 text-right font-mono text-subtle bg-panel/30 border-r border-hair shrink-0 leading-[1.6]"
              style={{ fontSize: `${fontSize}px` }}
              aria-hidden="true"
            >
              {activeTab.draft.split('\n').map((_, idx) => {
                const lineNum = idx + 1;
                const isHighlighted = highlightLine === lineNum;
                return (
                  <div
                    key={lineNum}
                    className={
                      isHighlighted
                        ? 'text-primary font-semibold bg-[var(--imp-color-primary)]/10 px-1 rounded'
                        : 'px-1'
                    }
                  >
                    {lineNum}
                  </div>
                );
              })}
            </div>

            {/* Editable code area */}
            <textarea
              value={activeTab.draft}
              onChange={(e) => onChangeDraft(activeTab.rel_path, e.target.value)}
              spellCheck={false}
              readOnly={activeTab.data.truncated}
              className={`flex-1 bg-transparent text-body font-mono p-3 resize-none focus:outline-none leading-[1.6] ${
                wordWrap ? 'whitespace-pre-wrap' : 'whitespace-pre overflow-x-auto'
              }`}
              style={{ fontSize: `${fontSize}px`, tabSize: 2 }}
            />
          </div>
        </div>
      ) : (
        <div className="flex-1 flex flex-col items-center justify-center p-8 text-center">
          <div className="max-w-md w-full rounded-2xl border border-hair bg-panel p-6 flex flex-col items-center gap-4">
            <div className="h-12 w-12 rounded-2xl bg-[var(--imp-color-primary)]/12 border border-[var(--imp-color-primary)]/25 flex items-center justify-center text-primary">
              <FileCode2 className="h-6 w-6" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-body">{t('machine.editor_empty_title')}</h3>
              <p className="text-xs text-muted mt-1 leading-relaxed">
                {t('machine.editor_empty_desc')}
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2 text-[11px] text-muted">
              <span className="inline-flex items-center gap-1">
                <span className="kbd-chip">Ctrl+B</span> {t('machine.files')}
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="kbd-chip">Ctrl+J</span> {t('machine.terminal')}
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="kbd-chip">Ctrl+S</span> {t('machine.save')}
              </span>
            </div>
            {onOpenFolder && (
              <button
                type="button"
                onClick={onOpenFolder}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-primary text-[var(--imp-color-text-on-primary)] text-xs font-semibold hover:opacity-90 transition-opacity"
              >
                <FolderOpen className="h-3.5 w-3.5" />
                <span>{t('machine.open_folder_project')}</span>
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
