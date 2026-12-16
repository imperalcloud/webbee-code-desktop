import React, { useState } from 'react';
import { ChevronDown, ChevronRight, FilePen, FilePlus2, FileX2, GitBranch } from 'lucide-react';
import type { FileChange } from '../lib/fileChanges';
import { tx } from '../lib/i18n';

/** The files the agent changed in this turn, always in sight (not folded into the steps): where each file is -
 *  repository, branch and path, or the full path outside git - and +added -removed; a click shows the diff. */
export const ChangedFiles: React.FC<{ changes: FileChange[]; }> = ({ changes }) => {
  const [open, setOpen] = useState<string | null>(null);
  if (changes.length === 0) return null;
  return (
    <div data-testid="changed-files" className="border-t border-hair/70 px-1.5 py-1 flex flex-col gap-0.5">
      {changes.map((c) => {
        const p = c.place;
        const inGit = Boolean(p.repo && p.rel);
        const isOpen = open === c.key;
        const Icon = c.failed ? FileX2 : c.created ? FilePlus2 : FilePen;
        const verb = c.failed
          ? tx('changedFiles.not_changed')
          : c.created
            ? tx('changedFiles.created')
            : tx('changedFiles.changed');
        return (
          <div key={c.key} className="min-w-0">
            <button
              type="button"
              onClick={() => setOpen(isOpen ? null : c.key)}
              disabled={c.diffs.length === 0}
              title={p.path}
              aria-expanded={isOpen}
              className="w-full flex items-center gap-1.5 rounded-lg px-1.5 py-1 text-left font-mono text-xs hover:bg-card/50 disabled:cursor-default"
            >
              {c.diffs.length > 0 ? (
                isOpen ? <ChevronDown className="h-3 w-3 text-muted shrink-0" /> : <ChevronRight className="h-3 w-3 text-muted shrink-0" />
              ) : (
                <span className="w-3 shrink-0" />
              )}
              <Icon
                className={`h-3.5 w-3.5 shrink-0 ${
 c.failed ? 'text-danger' : c.created ? 'text-success' : 'text-primary'
 }`}
              />
              <span className="sr-only">{verb}</span>
              {inGit ? (
                <span className="min-w-0 flex-1 flex items-center gap-1.5 truncate">
                  <span className="text-muted shrink-0">{p.repo}</span>
                  {p.branch && (
                    <span className="inline-flex items-center gap-0.5 text-subtle shrink-0" title={tx('changedFiles.branch')}>
                      <GitBranch className="h-3 w-3" />
                      {p.branch}
                    </span>
                  )}
                  <span className="text-body truncate">{p.rel}</span>
                </span>
              ) : (
                <span className="min-w-0 flex-1 text-body truncate" style={{ direction: 'rtl', textAlign: 'left' }}>
                  <bdi>{p.path}</bdi>
                </span>
              )}
              <span className="shrink-0 text-2xs text-subtle">{verb}</span>
              {!c.failed && (
                <span className="shrink-0 tabular-nums text-2xs">
                  <span className="text-success">+{c.added}</span>{' '}
                  <span className="text-danger">−{c.removed}</span>
                </span>
              )}
            </button>
            {isOpen && (
              <pre className="mx-1.5 mb-1 max-h-72 overflow-auto surface border px-2 py-1.5 font-mono text-[11px] leading-snug select-text">
                {c.diffs.join('\n').split('\n').map((line, i) => (
                  <div
                    key={i}
                    className={
                      line.startsWith('+++') || line.startsWith('---') || line.startsWith('@@')
                        ? 'text-subtle'
                        : line.startsWith('+')
                          ? 'text-success'
                          : line.startsWith('-')
                            ? 'text-danger'
                            : 'text-muted'
                    }
                  >
                    {line || ' '}
                  </div>
                ))}
              </pre>
            )}
          </div>
        );
      })}
    </div>
  );
};
