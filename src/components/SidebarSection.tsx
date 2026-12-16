import React, { useCallback, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { DBadge } from '@imperal/ui-kit';
import { KitButton } from './KitButton';
import { tx } from '../lib/i18n';

/**
 * The one section of every sidebar in the app (owner 12-13: "all sidebars neatly divided, clear, with meaning").
 * Same header everywhere: collapse arrow, icon, plain title, count, one action on the right.
 * Sections are divided by a hairline; the collapsed state is remembered per section.
 */

const KEY = (id: string) => `webbee.sidebar.collapsed.${id}`;

export function useSectionOpen(id: string): [boolean, () => void] {
  const [open, setOpen] = useState<boolean>(() => {
    try {
      return localStorage.getItem(KEY(id)) !== '1';
    } catch {
      return true;
    }
  });
  const toggle = useCallback(() => {
    setOpen((prev) => {
      const next = !prev;
      try {
        if (next) localStorage.removeItem(KEY(id));
        else localStorage.setItem(KEY(id), '1');
      } catch {
        /* private mode: just not remembered */
      }
      return next;
    });
  }, [id]);
  return [open, toggle];
}

/** The one action of a section header: always the kit's ghost button with "+" (owner 12-16: one create action,
 * not "📁 New" here, "+ New" there and "+ Add" elsewhere). The label says what, the title says it in full. */
export interface SidebarSectionAction {
  label: string;
  title: string;
  onClick: () => void;
  testId?: string;
}

export const SidebarSectionHeader: React.FC<{
  icon?: React.ReactNode;
  title: string;
  hint?: string;
  count?: number;
  open?: boolean;
  onToggle?: () => void;
  badge?: React.ReactNode;
  extra?: React.ReactNode;
  action?: SidebarSectionAction;
}> = ({ icon, title, hint, count, open = true, onToggle, badge, extra, action }) => (
  <div className="group/sh flex items-center gap-1.5 h-9 px-1.5 min-w-0">
    <button
      type="button"
      onClick={onToggle}
      disabled={!onToggle}
      aria-expanded={open}
      title={hint || (onToggle ? (open ? (tx('sidebarSection.collapse')) : tx('sidebarSection.expand')) : undefined)}
      className="flex items-center gap-1.5 min-w-0 text-left rounded-md enabled:hover:text-body text-muted transition-colors"
    >
      {onToggle && (
        <ChevronRight className={`h-3.5 w-3.5 shrink-0 text-subtle transition-transform ${open ? 'rotate-90' : ''}`} />
      )}
      {icon && <span className="shrink-0 text-primary [&>svg]:h-4 [&>svg]:w-4">{icon}</span>}
      <span className="text-sm font-semibold truncate">{title}</span>
      {typeof count === 'number' && (
        <span className="shrink-0 tabular-nums">
          <DBadge node={{ id: 'sidebar-section-count', type: 'Badge', props: { label: String(count), color: 'gray', size: 'sm' } }} />
        </span>
      )}
    </button>
    {badge && <span className="shrink-0 flex">{badge}</span>}
    <span className="flex-1" />
    {extra}
    {action && (
      <span className="shrink-0" data-testid={action.testId} title={action.title}>
        <KitButton id={action.testId || 'sidebar-section-action'} label={action.label} icon="Plus" variant="ghost" onPress={action.onClick} />
      </span>
    )}
  </div>
);

/** A divided block of a sidebar: hairline above every section but the first, even padding. */
export const sidebarSectionClass = 'flex flex-col gap-0.5 py-2 border-t border-hair first:border-t-0 first:pt-1';

/** One row of a sidebar list (chat, agent, room): no box, soft hover, primary tint when chosen. */
export const sidebarRowClass = (active: boolean) =>
  `group rounded-xl border px-2.5 py-2 transition-colors ${
    active ? 'bg-primary/12 border-primary/40' : 'border-transparent hover:bg-card/70'
  }`;

/** What a sidebar section says when it is empty: quiet text, no frame. */
export const sidebarEmptyClass = 'px-2.5 py-1.5 text-xs text-subtle leading-relaxed';

/**
 * The top of every sidebar (Chats, Coworking, Agents): one primary action of the screen + small icon buttons.
 * Same height as the page bar on the right (PAGE_BAR_H), so both lines meet (owner 12-13: one layout, not a mix).
 */
export const PAGE_BAR_H = 'h-14';
export const sidebarIconButtonClass =
  'h-9 w-9 shrink-0 inline-flex items-center justify-center rounded-lg border border-hair bg-app text-muted hover:text-body transition-colors disabled:opacity-50';

export const SidebarTop: React.FC<{
  primary?: { label: string; icon?: React.ReactNode; title: string; onClick: () => void; testId?: string };
  children?: React.ReactNode;
}> = ({ primary, children }) => (
  <div className={`${PAGE_BAR_H} px-3 border-b border-hair flex items-center gap-1.5 shrink-0`}>
    {primary && (
      <button
        type="button"
        data-testid={primary.testId}
        onClick={primary.onClick}
        title={primary.title}
        className="button-base button-primary border text-sm flex-1 min-w-0 transition-opacity"
      >
        {primary.icon}
        <span className="truncate">{primary.label}</span>
      </button>
    )}
    {children}
  </div>
);

/** The bar on top of the work area right of a sidebar: title + one-line hint on the left, actions on the right. */
export const PageBar: React.FC<{
  title: React.ReactNode;
  hint?: React.ReactNode;
  leading?: React.ReactNode;
  actions?: React.ReactNode;
}> = ({ title, hint, leading, actions }) => (
  <div className={`${PAGE_BAR_H} px-4 border-b border-hair bg-panel flex items-center justify-between gap-3 shrink-0`}>
    <div className="flex items-center gap-2.5 min-w-0">
      {leading}
      <div className="min-w-0">
        <div className="flex items-center gap-2 min-w-0 text-sm font-semibold text-body">{title}</div>
        {hint && <div className="text-xs text-muted truncate">{hint}</div>}
      </div>
    </div>
    {actions && <div className="flex items-center gap-2 shrink-0">{actions}</div>}
  </div>
);
