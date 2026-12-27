import React, { useEffect, useState } from 'react';
import { Brain, ChevronDown, FolderGit2, Lock, ShieldAlert } from 'lucide-react';
import { Checkbox, Input } from '@imperal/ui-kit/controls';
import {
  applyMemoryAccessMode,
  enforceMemoryAccessInvariants,
  parseRepoKeysInput,
  type MemoryAccessMode,
  type MemoryAccessPolicy,
} from '../lib/memoryAccessPolicy';
import { tx } from '../lib/i18n';

export interface MemoryAccessPolicyPickerProps {
  value: MemoryAccessPolicy;
  onChange: (next: MemoryAccessPolicy) => void;
  disabled?: boolean;
  compact?: boolean;
  /** Shows a subtle "Recommended" tag on `project_only` when sharing a project with a person. */
  recommendProjectOnly?: boolean;
  /** Test id prefix (defaults to `memory-access`). */
  testIdPrefix?: string;
}

const MODE_OPTIONS: Array<{
  mode: MemoryAccessMode;
  labelKey: string;
  descKey: string;
  caution?: boolean;
}> = [
  {
    mode: 'none',
    labelKey: 'memoryPolicy.mode.none',
    descKey: 'memoryPolicy.mode.none_desc',
  },
  {
    mode: 'project_only',
    labelKey: 'memoryPolicy.mode.project_only',
    descKey: 'memoryPolicy.mode.project_only_desc',
  },
  {
    mode: 'selected_repos',
    labelKey: 'memoryPolicy.mode.selected_repos',
    descKey: 'memoryPolicy.mode.selected_repos_desc',
  },
  {
    mode: 'full_read',
    labelKey: 'memoryPolicy.mode.full_read',
    descKey: 'memoryPolicy.mode.full_read_desc',
    caution: true,
  },
];

export const MemoryAccessPolicyPicker: React.FC<MemoryAccessPolicyPickerProps> = ({
  value,
  onChange,
  disabled = false,
  compact = false,
  recommendProjectOnly = false,
  testIdPrefix = 'memory-access',
}) => {
  const [detailsOpen, setDetailsOpen] = useState(value.mode === 'selected_repos');
  const [repoInput, setRepoInput] = useState(() => value.repo_keys.join(', '));
  const [invalidRepoKeys, setInvalidRepoKeys] = useState<string[]>([]);

  useEffect(() => {
    const joined = value.repo_keys.join(', ');
    setRepoInput((prev) => {
      const parsed = parseRepoKeysInput(prev);
      return parsed.valid.join(', ') === joined && parsed.invalid.length === 0 ? prev : joined;
    });
  }, [value.repo_keys]);

  useEffect(() => {
    if (value.mode === 'selected_repos') {
      setDetailsOpen(true);
    }
  }, [value.mode]);

  const handleModeSelect = (nextMode: MemoryAccessMode) => {
    if (disabled) return;
    const next = applyMemoryAccessMode(value, nextMode);
    if (nextMode === 'selected_repos') {
      setDetailsOpen(true);
    }
    onChange(next);
  };

  const patch = (partial: Partial<MemoryAccessPolicy>) => {
    if (disabled) return;
    onChange(enforceMemoryAccessInvariants({ ...value, ...partial }));
  };

  const handleRepoKeysChange = (raw: string) => {
    setRepoInput(raw);
    const parsed = parseRepoKeysInput(raw);
    setInvalidRepoKeys(parsed.invalid);
    patch({ repo_keys: parsed.valid });
  };

  const modeIcon = (mode: MemoryAccessMode) => {
    switch (mode) {
      case 'none':
        return <Lock className="h-3.5 w-3.5 shrink-0" />;
      case 'selected_repos':
        return <FolderGit2 className="h-3.5 w-3.5 shrink-0" />;
      case 'full_read':
        return <ShieldAlert className="h-3.5 w-3.5 shrink-0" />;
      case 'project_only':
      default:
        return <Brain className="h-3.5 w-3.5 shrink-0" />;
    }
  };

  const isNone = value.mode === 'none';
  const missingSelectedRepos = value.mode === 'selected_repos' && value.repo_keys.length === 0;

  return (
    <div
      className="surface border p-3 flex flex-col gap-2.5"
      data-testid={`${testIdPrefix}-picker`}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-subtle">
          <Brain className="h-3.5 w-3.5 shrink-0" />
          <span>{tx('memoryPolicy.title')}</span>
        </span>
        <button
          type="button"
          data-testid={`${testIdPrefix}-details-toggle`}
          aria-expanded={detailsOpen}
          disabled={disabled}
          onClick={() => setDetailsOpen((v) => !v)}
          className="inline-flex items-center gap-1 text-2xs text-muted hover:text-body transition-colors disabled:opacity-50"
        >
          <span>{detailsOpen ? tx('memoryPolicy.hide_details') : tx('memoryPolicy.details')}</span>
          <ChevronDown
            className={`h-3 w-3 transition-transform ${detailsOpen ? 'rotate-180' : ''}`}
          />
        </button>
      </div>

      <div
        className={`grid grid-cols-1 ${compact ? '' : 'sm:grid-cols-2'} gap-1.5`}
        role="radiogroup"
        aria-label={tx('memoryPolicy.title')}
      >
        {MODE_OPTIONS.map((opt) => {
          const selected = value.mode === opt.mode;
          return (
            <button
              key={opt.mode}
              type="button"
              role="radio"
              aria-checked={selected}
              disabled={disabled}
              data-testid={`${testIdPrefix}-mode-${opt.mode}`}
              onClick={() => handleModeSelect(opt.mode)}
              className={`text-left px-2.5 py-2 border transition-colors flex items-start gap-2 min-w-0 disabled:opacity-50 ${
                selected
                  ? 'state-selected text-body'
                  : 'surface text-body hover:state-hover'
              }`}
            >
              <span className={`mt-0.5 ${opt.caution ? 'text-warning' : selected ? 'text-primary' : 'text-muted'}`}>
                {modeIcon(opt.mode)}
              </span>
              <span className="flex-1 min-w-0 flex flex-col gap-0.5">
                <span className="flex flex-wrap items-center gap-1.5 text-xs font-medium leading-tight">
                  <span>{tx(opt.labelKey)}</span>
                  {recommendProjectOnly && opt.mode === 'project_only' && (
                    <span className="badge badge-primary text-2xs py-0 px-1.5">
                      {tx('memoryPolicy.recommended')}
                    </span>
                  )}
                </span>
                <span className="text-2xs text-muted leading-snug">{tx(opt.descKey)}</span>
              </span>
            </button>
          );
        })}
      </div>

      {value.mode === 'full_read' && (
        <div
          className="notice notice-warning px-2.5 py-1.5 text-2xs text-body flex items-start gap-1.5"
          data-testid={`${testIdPrefix}-personal-warning`}
        >
          <ShieldAlert className="h-3.5 w-3.5 shrink-0 mt-0.5 text-warning" />
          <span>{tx('memoryPolicy.full_read_warning')}</span>
        </div>
      )}

      {detailsOpen && (
        <div
          className="pt-2 border-t divide-hairline flex flex-col gap-2"
          data-testid={`${testIdPrefix}-details`}
        >
          <label className="flex items-center gap-2 text-xs text-muted cursor-pointer select-none">
            <Checkbox
              data-testid={`${testIdPrefix}-opt-project-memory`}
              checked={value.share_project_memory}
              disabled={disabled || isNone}
              onChange={(e) => patch({ share_project_memory: e.target.checked })}
            />
            <span>{tx('memoryPolicy.opt.share_project_memory')}</span>
          </label>

          <label className="flex items-center gap-2 text-xs text-muted cursor-pointer select-none">
            <Checkbox
              data-testid={`${testIdPrefix}-opt-project-repos`}
              checked={value.share_project_repos}
              disabled={disabled || isNone}
              onChange={(e) => patch({ share_project_repos: e.target.checked })}
            />
            <span>{tx('memoryPolicy.opt.share_project_repos')}</span>
          </label>

          <label className="flex items-center gap-2 text-xs text-muted cursor-pointer select-none">
            <Checkbox
              data-testid={`${testIdPrefix}-opt-personal-memory`}
              checked={value.share_personal_memory}
              disabled={disabled || value.mode !== 'full_read'}
              onChange={(e) => patch({ share_personal_memory: e.target.checked })}
            />
            <span>{tx('memoryPolicy.opt.share_personal_memory')}</span>
          </label>

          <label className="flex items-center gap-2 text-xs text-muted cursor-pointer select-none">
            <Checkbox
              data-testid={`${testIdPrefix}-opt-write-project`}
              checked={value.allow_write_project_memory}
              disabled={disabled || isNone || !value.share_project_memory}
              onChange={(e) => patch({ allow_write_project_memory: e.target.checked })}
            />
            <span>{tx('memoryPolicy.opt.allow_write_project_memory')}</span>
          </label>

          {value.mode === 'selected_repos' && (
            <label className="flex flex-col gap-1 text-xs text-muted">
              <span>{tx('memoryPolicy.opt.repo_keys_label')}</span>
              <Input
                type="text"
                size="sm"
                disabled={disabled}
                data-testid={`${testIdPrefix}-repo-keys-input`}
                value={repoInput}
                onChange={(e) => handleRepoKeysChange(e.target.value)}
                placeholder="webbee-code-desktop, imperal-auth-gateway"
              />
              {missingSelectedRepos && (
                <span className="text-2xs text-warning" data-testid={`${testIdPrefix}-repo-keys-required`}>
                  {tx('memoryPolicy.opt.repo_keys_required')}
                </span>
              )}
              {invalidRepoKeys.length > 0 && (
                <span className="text-2xs text-danger" data-testid={`${testIdPrefix}-repo-keys-invalid`}>
                  {tx('memoryPolicy.opt.repo_keys_invalid', { keys: invalidRepoKeys.join(', ') })}
                </span>
              )}
            </label>
          )}
        </div>
      )}
    </div>
  );
};
