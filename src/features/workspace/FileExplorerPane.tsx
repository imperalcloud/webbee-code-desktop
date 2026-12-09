import React, { useState, useEffect, useCallback } from 'react';
import {
  Folder,
  FolderOpen,
  FileCode2,
  FileText,
  FileJson,
  File,
  ChevronRight,
  ChevronDown,
  Search,
  GitBranch,
  RefreshCw,
  FolderPlus,
  Trash2,
  Eye,
  EyeOff,
  History,
  FileDiff,
} from 'lucide-react';
import { invokeCommand } from '../../lib/bridge';
import { useI18n } from '../../lib/ui-helpers';
import type {
  DirEntry,
  GitCommitItem,
  GitStatusInfo,
  SearchMatch,
  WorkspaceProject,
} from '../../types';

interface FileExplorerPaneProps {
  projects: WorkspaceProject[];
  activeProject: WorkspaceProject | null;
  selectedFilePath: string | null;
  showHidden: boolean;
  onToggleHidden: () => void;
  onSelectProject: (project: WorkspaceProject) => void;
  onOpenFolder: () => void;
  onOpenPathManual: (path: string) => void;
  onRemoveProject: (id: string) => void;
  onSelectFile: (relPath: string, line?: number) => void;
  onSelectGitDiff: (relPath?: string) => void;
  gitStatus: GitStatusInfo | null;
  onRefreshGit: () => void;
}

type ExplorerMode = 'files' | 'search' | 'git';

function getFileIcon(entry: DirEntry) {
  if (entry.is_dir) return null;
  const ext = (entry.extension || '').toLowerCase();
  if (['ts', 'tsx', 'js', 'jsx', 'rs', 'py', 'go', 'css', 'html', 'sh'].includes(ext)) {
    return <FileCode2 className="h-3.5 w-3.5 text-primary shrink-0" />;
  }
  if (['json', 'toml', 'yaml', 'yml'].includes(ext)) {
    return <FileJson className="h-3.5 w-3.5 text-muted shrink-0" />;
  }
  if (['md', 'txt'].includes(ext)) {
    return <FileText className="h-3.5 w-3.5 text-muted shrink-0" />;
  }
  return <File className="h-3.5 w-3.5 text-subtle shrink-0" />;
}

export const FileExplorerPane: React.FC<FileExplorerPaneProps> = ({
  projects,
  activeProject,
  selectedFilePath,
  showHidden,
  onToggleHidden,
  onSelectProject,
  onOpenFolder,
  onOpenPathManual,
  onRemoveProject,
  onSelectFile,
  onSelectGitDiff,
  gitStatus,
  onRefreshGit,
}) => {
  const { t } = useI18n();
  const [mode, setMode] = useState<ExplorerMode>('files');
  const [projectMenuOpen, setProjectMenuOpen] = useState(false);
  const [manualPath, setManualPath] = useState('');
  const [showManualInput, setShowManualInput] = useState(false);

  // Lazy directory tree state
  const [dirCache, setDirCache] = useState<Record<string, DirEntry[]>>({});
  const [expandedDirs, setExpandedDirs] = useState<Record<string, boolean>>({});
  const [loadingDir, setLoadingDir] = useState<string | null>(null);
  const [treeError, setTreeError] = useState<string | null>(null);

  // Search state
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<SearchMatch[]>([]);
  const [searching, setSearching] = useState(false);

  // Git log state
  const [commits, setCommits] = useState<GitCommitItem[]>([]);

  const loadDirectory = useCallback(
    async (relPath: string) => {
      if (!activeProject) return;
      setLoadingDir(relPath || '.');
      setTreeError(null);
      try {
        const entries = await invokeCommand<DirEntry[]>('fs_list_dir', {
          root: activeProject.path,
          rel_path: relPath || null,
          include_hidden: showHidden,
        });
        setDirCache((prev) => ({ ...prev, [relPath]: entries }));
      } catch (err) {
        setTreeError(err instanceof Error ? err.message : String(err));
      } finally {
        setLoadingDir(null);
      }
    },
    [activeProject, showHidden]
  );

  useEffect(() => {
    setDirCache({});
    setExpandedDirs({});
    setSearchResults([]);
    if (activeProject) {
      loadDirectory('');
    }
  }, [activeProject?.path, showHidden, loadDirectory]);

  useEffect(() => {
    if (mode === 'git' && activeProject) {
      onRefreshGit();
      invokeCommand<GitCommitItem[]>('git_log', {
        root: activeProject.path,
        limit: 12,
      })
        .then(setCommits)
        .catch(() => setCommits([]));
    }
  }, [mode, activeProject?.path, onRefreshGit]);

  const toggleDir = async (relPath: string) => {
    const next = !expandedDirs[relPath];
    setExpandedDirs((prev) => ({ ...prev, [relPath]: next }));
    if (next && !dirCache[relPath]) {
      await loadDirectory(relPath);
    }
  };

  const runSearch = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!activeProject || !searchQuery.trim()) {
      setSearchResults([]);
      return;
    }
    setSearching(true);
    try {
      const hits = await invokeCommand<SearchMatch[]>('fs_search', {
        root: activeProject.path,
        query: searchQuery.trim(),
        max_results: 80,
      });
      setSearchResults(hits);
    } catch {
      setSearchResults([]);
    } finally {
      setSearching(false);
    }
  };

  const renderTree = (parentRel: string, depth: number): React.ReactNode => {
    const entries = dirCache[parentRel] || [];
    return entries.map((entry) => {
      const isExpanded = !!expandedDirs[entry.rel_path];
      const isSelected = selectedFilePath === entry.rel_path;
      const paddingLeft = 10 + depth * 14;

      if (entry.is_dir) {
        return (
          <div key={entry.rel_path}>
            <button
              type="button"
              onClick={() => toggleDir(entry.rel_path)}
              style={{ paddingLeft }}
              className="w-full flex items-center gap-1.5 py-1 pr-2 text-left text-xs text-body hover:bg-card rounded-md transition-colors"
            >
              {isExpanded ? (
                <ChevronDown className="h-3.5 w-3.5 text-muted shrink-0" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5 text-muted shrink-0" />
              )}
              {isExpanded ? (
                <FolderOpen className="h-3.5 w-3.5 text-primary shrink-0" />
              ) : (
                <Folder className="h-3.5 w-3.5 text-muted shrink-0" />
              )}
              <span className="truncate font-medium">{entry.name}</span>
            </button>
            {isExpanded && (
              <div>
                {loadingDir === entry.rel_path && !dirCache[entry.rel_path] ? (
                  <div
                    style={{ paddingLeft: paddingLeft + 18 }}
                    className="py-1 text-[11px] text-muted"
                  >
                    {t('machine.loading')}
                  </div>
                ) : (
                  renderTree(entry.rel_path, depth + 1)
                )}
              </div>
            )}
          </div>
        );
      }

      return (
        <button
          key={entry.rel_path}
          type="button"
          onClick={() => onSelectFile(entry.rel_path)}
          style={{ paddingLeft: paddingLeft + 14 }}
          className={`w-full flex items-center gap-1.5 py-1 pr-2 text-left text-xs rounded-md transition-colors ${
            isSelected
              ? 'bg-[var(--imp-color-primary)]/15 text-body font-medium'
              : 'text-muted hover:text-body hover:bg-card'
          }`}
        >
          {getFileIcon(entry)}
          <span className="truncate">{entry.name}</span>
        </button>
      );
    });
  };

  const dirtyCount = gitStatus?.entries.length ?? 0;

  return (
    <div className="flex flex-col h-full bg-panel border-r border-hair select-none overflow-hidden">
      {/* Project Switcher */}
      <div className="p-2.5 border-b border-hair shrink-0 relative">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setProjectMenuOpen((v) => !v)}
            className="flex-1 min-w-0 flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-app border border-hair hover:border-[var(--imp-color-border-strong)] transition-colors text-left"
          >
            <div className="min-w-0">
              <div className="text-xs font-semibold text-body truncate">
                {activeProject ? activeProject.name : t('machine.open_project')}
              </div>
              <div className="text-[10px] font-mono text-muted truncate">
                {activeProject ? activeProject.path : t('machine.pick_local_folder')}
              </div>
            </div>
            <ChevronDown className="h-3.5 w-3.5 text-muted shrink-0" />
          </button>

          <button
            type="button"
            onClick={onOpenFolder}
            title={t('machine.open_folder_project')}
            className="p-2 rounded-lg bg-app border border-hair hover:border-[var(--imp-color-primary)] text-muted hover:text-body transition-colors shrink-0"
          >
            <FolderPlus className="h-3.5 w-3.5" />
          </button>
        </div>

        {projectMenuOpen && (
          <div className="absolute left-2.5 right-2.5 top-[58px] z-30 rounded-xl border border-default bg-panel shadow-xl p-1.5 flex flex-col gap-1">
            <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-muted flex items-center justify-between">
              <span>{t('machine.recent_projects')}</span>
              <button
                type="button"
                onClick={() => setShowManualInput((v) => !v)}
                className="text-primary hover:underline normal-case font-medium"
              >
                {t('machine.enter_path')}
              </button>
            </div>

            {showManualInput && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (manualPath.trim()) {
                    onOpenPathManual(manualPath.trim());
                    setManualPath('');
                    setShowManualInput(false);
                    setProjectMenuOpen(false);
                  }
                }}
                className="flex gap-1 px-1 pb-1"
              >
                <input
                  type="text"
                  value={manualPath}
                  onChange={(e) => setManualPath(e.target.value)}
                  placeholder="/home/user/project"
                  className="flex-1 min-w-0 px-2 py-1 rounded-md bg-app border border-hair text-[11px] font-mono text-body focus:outline-none focus:border-primary"
                />
                <button
                  type="submit"
                  className="px-2 py-1 rounded-md bg-primary text-[11px] font-medium text-[var(--imp-color-text-on-primary)]"
                >
                  {t('machine.ok')}
                </button>
              </form>
            )}

            <div className="max-h-52 overflow-y-auto flex flex-col gap-0.5">
              {projects.length === 0 ? (
                <div className="px-2 py-3 text-xs text-muted text-center">
                  {t('machine.no_recent_projects')}
                </div>
              ) : (
                projects.map((p) => (
                  <div
                    key={p.id}
                    className={`group flex items-center gap-1 rounded-lg px-2 py-1.5 text-xs transition-colors ${
                      activeProject?.id === p.id
                        ? 'bg-[var(--imp-color-primary)]/15 text-body'
                        : 'hover:bg-card text-muted hover:text-body'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        onSelectProject(p);
                        setProjectMenuOpen(false);
                      }}
                      className="flex-1 min-w-0 text-left"
                    >
                      <div className="font-medium text-body truncate">{p.name}</div>
                      <div className="text-[10px] font-mono text-muted truncate">{p.path}</div>
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onRemoveProject(p.id);
                      }}
                      title={t('machine.remove_recent')}
                      className="opacity-0 group-hover:opacity-100 p-1 rounded text-muted hover:text-[var(--imp-color-danger)] transition-opacity"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                ))
              )}
            </div>
          </div>
        )}
      </div>

      {/* Mode Switcher Tabs */}
      <div className="flex items-center justify-between px-2 py-1.5 border-b border-hair shrink-0">
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setMode('files')}
            className={`px-2 py-1 rounded-md text-[11px] font-medium transition-colors ${
              mode === 'files'
                ? 'bg-card text-body'
                : 'text-muted hover:text-body'
            }`}
          >
            {t('machine.files')}
          </button>
          <button
            type="button"
            onClick={() => setMode('search')}
            className={`px-2 py-1 rounded-md text-[11px] font-medium transition-colors ${
              mode === 'search'
                ? 'bg-card text-body'
                : 'text-muted hover:text-body'
            }`}
          >
            {t('machine.search')}
          </button>
          <button
            type="button"
            onClick={() => setMode('git')}
            className={`px-2 py-1 rounded-md text-[11px] font-medium flex items-center gap-1 transition-colors ${
              mode === 'git'
                ? 'bg-card text-body'
                : 'text-muted hover:text-body'
            }`}
          >
            <span>{t('machine.git')}</span>
            {dirtyCount > 0 && (
              <span className="px-1.5 rounded-full bg-[var(--imp-color-primary)]/20 text-primary text-[10px] font-mono">
                {dirtyCount}
              </span>
            )}
          </button>
        </div>

        <div className="flex items-center gap-0.5">
          {mode === 'files' && (
            <button
              type="button"
              onClick={onToggleHidden}
              title={showHidden ? t('machine.hide_dotfiles') : t('machine.show_dotfiles')}
              className="p-1 rounded text-muted hover:text-body hover:bg-card transition-colors"
            >
              {showHidden ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              if (mode === 'git') onRefreshGit();
              else if (activeProject) loadDirectory('');
            }}
            title={t('machine.refresh')}
            className="p-1 rounded text-muted hover:text-body hover:bg-card transition-colors"
          >
            <RefreshCw className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Body */}
      <div className="flex-1 overflow-y-auto p-1.5">
        {!activeProject ? (
          <div className="flex flex-col items-center justify-center h-full text-center px-4 gap-3">
            <FolderOpen className="h-8 w-8 text-muted opacity-60" />
            <div className="text-xs text-muted">
              {t('machine.empty_explorer_desc')}
            </div>
            <button
              type="button"
              onClick={onOpenFolder}
              className="px-3 py-1.5 rounded-lg bg-primary text-xs font-medium text-[var(--imp-color-text-on-primary)] hover:opacity-90 transition-opacity"
            >
              {t('machine.open_folder')}
            </button>
          </div>
        ) : mode === 'files' ? (
          treeError ? (
            <div className="p-3 text-xs text-[var(--imp-color-danger)]">{treeError}</div>
          ) : (
            <div className="flex flex-col gap-0.5">{renderTree('', 0)}</div>
          )
        ) : mode === 'search' ? (
          <div className="flex flex-col gap-2 p-1">
            <form onSubmit={runSearch} className="flex gap-1">
              <div className="relative flex-1">
                <Search className="h-3.5 w-3.5 text-muted absolute left-2.5 top-2" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder={t('machine.search_placeholder')}
                  className="w-full pl-8 pr-2 py-1.5 rounded-lg bg-app border border-hair text-xs text-body focus:outline-none focus:border-primary"
                />
              </div>
              <button
                type="submit"
                disabled={searching}
                className="px-2.5 py-1.5 rounded-lg bg-card border border-hair text-xs text-body hover:border-primary transition-colors"
              >
                {searching ? '…' : t('machine.search_btn')}
              </button>
            </form>

            <div className="flex flex-col gap-1">
              {searchResults.length === 0 ? (
                <div className="text-xs text-muted px-2 py-4 text-center">
                  {searchQuery.trim() && !searching
                    ? t('machine.search_empty')
                    : t('machine.search_hint')}
                </div>
              ) : (
                searchResults.map((hit, idx) => (
                  <button
                    key={`${hit.rel_path}:${hit.line}:${idx}`}
                    type="button"
                    onClick={() => onSelectFile(hit.rel_path, hit.line)}
                    className="text-left p-2 rounded-lg bg-app border border-hair hover:border-[var(--imp-color-primary)] transition-colors"
                  >
                    <div className="flex items-center justify-between gap-2 text-[11px] font-mono text-primary truncate">
                      <span className="truncate">{hit.rel_path}</span>
                      <span className="text-muted shrink-0">:{hit.line}</span>
                    </div>
                    <div className="text-[11px] font-mono text-muted truncate mt-0.5">
                      {hit.text}
                    </div>
                  </button>
                ))
              )}
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-3 p-1">
            {/* Git Status summary */}
            <div className="rounded-lg bg-app border border-hair p-2.5">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-body">
                  <GitBranch className="h-3.5 w-3.5 text-primary" />
                  <span className="truncate">{gitStatus?.branch || t('machine.not_git_repo')}</span>
                </div>
                {gitStatus?.is_repo && (
                  <button
                    type="button"
                    onClick={() => onSelectGitDiff(undefined)}
                    className="inline-flex items-center gap-1 text-[11px] text-primary hover:underline"
                  >
                    <FileDiff className="h-3 w-3" />
                    <span>{t('machine.all_diff')}</span>
                  </button>
                )}
              </div>
              {gitStatus?.is_repo && (
                <div className="mt-1.5 flex items-center gap-2 text-[11px] text-muted">
                  <span
                    className={`status-dot ${
                      gitStatus.clean ? 'status-dot-work' : 'status-dot-wait'
                    }`}
                  />
                  <span>
                    {gitStatus.clean
                      ? t('machine.git_clean')
                      : `${t('machine.git_changed_prefix')}${gitStatus.entries.length}`}
                  </span>
                  {(gitStatus.ahead > 0 || gitStatus.behind > 0) && (
                    <span className="font-mono text-[10px]">
                      ↑{gitStatus.ahead} ↓{gitStatus.behind}
                    </span>
                  )}
                </div>
              )}
            </div>

            {/* Changed files */}
            {gitStatus && gitStatus.entries.length > 0 && (
              <div className="flex flex-col gap-1">
                <div className="px-1 text-[10px] font-semibold uppercase tracking-wider text-muted">
                  {t('machine.git_changes')}
                </div>
                {gitStatus.entries.map((entry) => (
                  <button
                    key={entry.path}
                    type="button"
                    onClick={() => onSelectGitDiff(entry.path)}
                    className="flex items-center justify-between gap-2 px-2 py-1.5 rounded-md hover:bg-card text-left text-xs transition-colors"
                  >
                    <span className="truncate text-body font-mono text-[11px]">{entry.path}</span>
                    <span className="px-1.5 py-0.5 rounded bg-card border border-hair text-[10px] font-mono text-muted shrink-0">
                      {entry.code}
                    </span>
                  </button>
                ))}
              </div>
            )}

            {/* Recent commits */}
            {commits.length > 0 && (
              <div className="flex flex-col gap-1">
                <div className="px-1 text-[10px] font-semibold uppercase tracking-wider text-muted flex items-center gap-1">
                  <History className="h-3 w-3" />
                  <span>{t('machine.git_commits')}</span>
                </div>
                {commits.map((c) => (
                  <div
                    key={c.hash}
                    className="px-2 py-1.5 rounded-md bg-app/70 border border-hair text-[11px]"
                  >
                    <div className="text-body truncate">{c.subject}</div>
                    <div className="flex items-center justify-between text-[10px] text-muted mt-0.5 font-mono">
                      <span>{c.short_hash}</span>
                      <span className="truncate max-w-[120px]">{c.author}</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
