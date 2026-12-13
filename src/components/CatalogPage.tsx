import React from 'react';
import { RefreshCw, Search, X } from 'lucide-react';

/**
 * One catalog page for every tab of the Apps screen (Installed, Marketplace, MCP Servers): the same width, the same
 * toolbar row (search left, filters in the middle, actions and refresh right), the same chip row and the same grid.
 */

/** Width and side padding shared by the Apps header and every tab body, so they line up. */
export const CATALOG_CONTAINER = 'w-full max-w-6xl mx-auto px-4 sm:px-6';

export const CatalogPage: React.FC<{
  toolbar: React.ReactNode;
  chips?: React.ReactNode;
  children: React.ReactNode;
  testId?: string;
}> = ({ toolbar, chips, children, testId }) => (
  <div data-testid={testId} className="flex flex-col gap-4">
    {toolbar}
    {chips}
    {children}
  </div>
);

export const CatalogToolbar: React.FC<{
  search: string;
  onSearch: (next: string) => void;
  placeholder: string;
  clearLabel: string;
  filters?: React.ReactNode;
  actions?: React.ReactNode;
  onRefresh: () => void;
  refreshing?: boolean;
  refreshLabel: string;
}> = ({
  search,
  onSearch,
  placeholder,
  clearLabel,
  filters,
  actions,
  onRefresh,
  refreshing,
  refreshLabel,
}) => (
  <div className="flex flex-wrap items-center gap-2">
    <div className="relative w-full sm:w-72 shrink-0">
      <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted pointer-events-none" />
      <input
        type="text"
        value={search}
        onChange={(e) => onSearch(e.target.value)}
        placeholder={placeholder}
        className="w-full h-8 rounded-lg border border-hair bg-panel pl-9 pr-8 text-xs text-body placeholder:text-muted focus:border-[var(--imp-color-primary)] focus:outline-none"
      />
      {search && (
        <button
          type="button"
          onClick={() => onSearch('')}
          aria-label={clearLabel}
          title={clearLabel}
          className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted hover:text-body"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      )}
    </div>

    <div className="flex flex-1 flex-wrap items-center gap-2 min-w-0">{filters}</div>

    <div className="flex flex-wrap items-center gap-2 ml-auto">
      {actions}
      <button
        type="button"
        onClick={onRefresh}
        disabled={refreshing}
        title={refreshLabel}
        className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-hair bg-panel px-3 text-xs text-muted hover:text-body transition-colors disabled:opacity-50"
      >
        <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
        <span>{refreshLabel}</span>
      </button>
    </div>
  </div>
);

/** A labelled select in the toolbar's middle slot (sort or status filter). */
export function CatalogSelect<T extends string>({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: T;
  onChange: (next: T) => void;
  options: Array<{ value: T; label: string }>;
}) {
  return (
    <label className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-hair bg-panel px-2.5 text-xs text-muted">
      <span className="shrink-0">{label}:</span>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value as T)}
        aria-label={label}
        className="bg-transparent text-xs font-medium text-body focus:outline-none cursor-pointer"
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );
}

/** A button in the toolbar's right slot, before Refresh. */
export const CatalogToolbarButton: React.FC<{
  icon?: React.ReactNode;
  label: string;
  onClick: () => void;
  primary?: boolean;
  title?: string;
  disabled?: boolean;
}> = ({ icon, label, onClick, primary, title, disabled }) => (
  <button
    type="button"
    onClick={onClick}
    title={title || label}
    disabled={disabled}
    className={`inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-lg px-3 text-xs font-medium transition-colors disabled:opacity-50 ${
      primary
        ? 'bg-primary text-[var(--imp-color-text-on-primary)] font-semibold hover:opacity-90'
        : 'border border-hair bg-panel text-body hover:border-[var(--imp-color-primary)]'
    }`}
  >
    {icon}
    <span>{label}</span>
  </button>
);

export interface CatalogChip {
  id: string;
  label: string;
  count?: number;
  icon?: string;
  title?: string;
}

/** The category chip row under the toolbar. Renders nothing when there is nothing to choose between. */
export const CatalogChips: React.FC<{
  items: CatalogChip[];
  active: string;
  onChange: (id: string) => void;
}> = ({ items, active, onChange }) => {
  if (items.length <= 1) return null;
  return (
    <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
      {items.map((chip) => {
        const on = chip.id === active;
        return (
          <button
            key={chip.id}
            type="button"
            onClick={() => onChange(chip.id)}
            title={chip.title || chip.label}
            className={`shrink-0 inline-flex h-7 items-center gap-1.5 rounded-full px-3 text-xs font-medium transition-colors ${
              on
                ? 'bg-primary text-[var(--imp-color-text-on-primary)] font-semibold'
                : 'bg-panel border border-hair text-muted hover:text-body'
            }`}
          >
            {chip.icon && <span aria-hidden="true">{chip.icon}</span>}
            <span>{chip.label}</span>
            {typeof chip.count === 'number' && (
              <span className="text-2xs tabular-nums opacity-75">{chip.count}</span>
            )}
          </button>
        );
      })}
    </div>
  );
};

export const CatalogGrid: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">{children}</div>
);

/** Placeholder cards of the same height as AppCard while the first page loads. */
export const CatalogSkeleton: React.FC<{ count?: number }> = ({ count = 6 }) => (
  <CatalogGrid>
    {Array.from({ length: count }).map((_, idx) => (
      <div key={idx} className="h-[200px] rounded-xl border border-hair bg-panel/70 animate-pulse" />
    ))}
  </CatalogGrid>
);
