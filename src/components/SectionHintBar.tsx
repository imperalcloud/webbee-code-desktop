import React, { useState } from 'react';
import { HelpCircle, X } from 'lucide-react';
import { useI18n } from '../lib/ui-helpers';
import type { NavSection } from '@imperal/ui-kit/work';
import { IconButton } from '@imperal/ui-kit/controls';

const SHOWN_KEY = 'webbee_desktop_shown_hints_v1';

function readShown(): Record<string, boolean> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(SHOWN_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, boolean>) : {};
  } catch {
    return {};
  }
}

function writeShown(next: Record<string, boolean>): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(SHOWN_KEY, JSON.stringify(next));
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
  // Hints stay hidden by default so the workspace opens clean and quiet; the header "?" toggles them on demand.
  const [shown, setShown] = useState<Record<string, boolean>>(() => readShown());

  const isDismissed = (nav: NavSection) => !shown[nav];

  const dismiss = (nav: NavSection) => {
    setShown((prev) => {
      if (!prev[nav]) return prev;
      const next = { ...prev };
      delete next[nav];
      writeShown(next);
      return next;
    });
  };

  const restore = (nav: NavSection) => {
    setShown((prev) => {
      const next = { ...prev, [nav]: true };
      writeShown(next);
      return next;
    });
  };

  const toggle = (nav: NavSection) => {
    if (shown[nav]) dismiss(nav);
    else restore(nav);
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
      className="px-4 py-2 border-b divide-hairline bg-panel/85 flex items-center justify-between gap-3 text-xs shrink-0"
    >
      <div className="flex items-center gap-2.5 min-w-0">
        <HelpCircle className="h-3.5 w-3.5 text-primary shrink-0" />
        <div className="min-w-0 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <span className="font-semibold text-body">{t(spec.titleKey)}</span>
          <span className="text-muted">{t(spec.descKey)}</span>
          {spec.tipKey && (
            <span className="hidden lg:inline text-xs text-subtle">· {t(spec.tipKey)}</span>
          )}
        </div>
      </div>
      <IconButton label={t('hint.dismiss')} icon={<X className="h-3.5 w-3.5" />}
        onClick={onDismiss}
        size="xs" className="h-6 w-6 shrink-0" />
    </div>
  );
};
