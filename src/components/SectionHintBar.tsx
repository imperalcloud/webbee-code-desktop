import React, { useState } from 'react';
import { HelpCircle, X } from 'lucide-react';
import { useI18n } from '../lib/ui-helpers';
import type { NavSection } from '../types';

const DISMISSED_KEY = 'webbee_desktop_dismissed_hints_v1';

function readDismissed(): Record<string, boolean> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(DISMISSED_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, boolean>) : {};
  } catch {
    return {};
  }
}

function writeDismissed(next: Record<string, boolean>): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(DISMISSED_KEY, JSON.stringify(next));
  } catch {
    // ignore storage errors
  }
}

export interface SectionHintCopy {
  titleKey: string;
  descKey: string;
  tipKey?: string;
}

export const SECTION_HINTS: Partial<Record<NavSection, SectionHintCopy>> = {
  conversation: {
    titleKey: 'hint.conversation.title',
    descKey: 'hint.conversation.desc',
    tipKey: 'hint.conversation.tip',
  },
  agents: {
    titleKey: 'hint.agents.title',
    descKey: 'hint.agents.desc',
    tipKey: 'hint.agents.tip',
  },
  apps: {
    titleKey: 'hint.apps.title',
    descKey: 'hint.apps.desc',
    tipKey: 'hint.apps.tip',
  },
  automations: {
    titleKey: 'hint.automations.title',
    descKey: 'hint.automations.desc',
    tipKey: 'hint.automations.tip',
  },
  verify: {
    titleKey: 'hint.verify.title',
    descKey: 'hint.verify.desc',
    tipKey: 'hint.verify.tip',
  },
  settings: {
    titleKey: 'hint.settings.title',
    descKey: 'hint.settings.desc',
    tipKey: 'hint.settings.tip',
  },
};

export function useSectionHints() {
  const [dismissed, setDismissed] = useState<Record<string, boolean>>(() => readDismissed());

  const isDismissed = (nav: NavSection) => Boolean(dismissed[nav]);

  const dismiss = (nav: NavSection) => {
    setDismissed((prev) => {
      const next = { ...prev, [nav]: true };
      writeDismissed(next);
      return next;
    });
  };

  const restore = (nav: NavSection) => {
    setDismissed((prev) => {
      if (!prev[nav]) return prev;
      const next = { ...prev };
      delete next[nav];
      writeDismissed(next);
      return next;
    });
  };

  const toggle = (nav: NavSection) => {
    if (dismissed[nav]) restore(nav);
    else dismiss(nav);
  };

  return { isDismissed, dismiss, restore, toggle };
}

export const SectionHintBar: React.FC<{
  nav: NavSection;
  visible: boolean;
  onDismiss: () => void;
}> = ({ nav, visible, onDismiss }) => {
  const { t } = useI18n();
  const spec = SECTION_HINTS[nav];
  if (!visible || !spec) return null;

  return (
    <div
      data-testid={`section-hint-${nav}`}
      className="px-4 py-2 border-b border-hair bg-panel/85 flex items-center justify-between gap-3 text-xs shrink-0"
    >
      <div className="flex items-center gap-2.5 min-w-0">
        <HelpCircle className="h-3.5 w-3.5 text-primary shrink-0" />
        <div className="min-w-0 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <span className="font-semibold text-body">{t(spec.titleKey)}</span>
          <span className="text-muted">{t(spec.descKey)}</span>
          {spec.tipKey && (
            <span className="hidden lg:inline text-[11px] text-subtle">· {t(spec.tipKey)}</span>
          )}
        </div>
      </div>
      <button
        type="button"
        onClick={onDismiss}
        className="h-6 w-6 inline-flex items-center justify-center rounded-md text-muted hover:text-body hover:bg-card transition-colors shrink-0"
        title={t('hint.dismiss')}
        aria-label={t('hint.dismiss')}
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
};
