import React, { useEffect, createContext, useContext, useMemo } from 'react';
import { setUiLanguage } from './acceptLanguage';
import { DeclarativeRenderer, DMarkdown, UINode } from '@imperal/ui-kit';
import type { LanguageMode } from '../types';
import { EN_MESSAGES } from './i18n/en';
import { RU_CORE_MESSAGES } from './i18n/ruCore';
import { RU_VIEWS_MESSAGES } from './i18n/ruViews';

export type ResolvedLocale = 'en' | 'ru';

export function resolveLocale(lang?: LanguageMode | string): ResolvedLocale {
  if (lang === 'en') return 'en';
  if (lang === 'ru') return 'ru';
  if (typeof navigator !== 'undefined' && navigator.language) {
    return navigator.language.toLowerCase().startsWith('ru') ? 'ru' : 'en';
  }
  return 'en';
}

const MESSAGES: Record<ResolvedLocale, Record<string, string>> = {
  en: EN_MESSAGES,
  ru: {
    ...RU_CORE_MESSAGES,
    ...RU_VIEWS_MESSAGES,
  },
};

interface I18nContextValue {
  locale: ResolvedLocale;
  t: (key: string, fallback?: string) => string;
}

const I18nContext = createContext<I18nContextValue>({
  locale: 'en',
  t: (key: string, fallback?: string) => MESSAGES.en[key] ?? fallback ?? key,
});

export const I18nProvider: React.FC<{
  language: LanguageMode | string;
  children: React.ReactNode;
}> = ({ language, children }) => {
  const locale = resolveLocale(language);
  // the interface language goes with every request to Imperal (lib/acceptLanguage)
  useEffect(() => setUiLanguage(locale), [locale]);
  const value = useMemo<I18nContextValue>(
    () => ({
      locale,
      t: (key: string, fallback?: string) =>
        MESSAGES[locale]?.[key] ?? MESSAGES.en[key] ?? fallback ?? key,
    }),
    [locale]
  );
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
};

export function useI18n(): I18nContextValue {
  return useContext(I18nContext);
}

/**
 * Typed thin helpers wrapping @imperal/ui-kit DeclarativeRenderer so native
 * desktop surfaces render Markdown, Alerts, Badges and Empty States with the
 * exact Imperal Panel visual grammar and design tokens.
 */

class MarkdownFallback extends React.Component<{ content: string; children: React.ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidUpdate(prev: { content: string }) {
    if (prev.content !== this.props.content && this.state.failed) this.setState({ failed: false });
  }
  render() {
    if (this.state.failed) return <div className="whitespace-pre-wrap break-words">{this.props.content}</div>;
    return this.props.children;
  }
}

export const UiMarkdown: React.FC<{ content: string; className?: string }> = ({
  content,
  className,
}) => {
  const node: UINode = {
    type: 'markdown',
    props: { content },
  };
  // a message whose Markdown cannot be drawn still shows its words (owner 12-14: "This section failed to render"
  // stood in place of an answer) - the plain text, never an empty error box
  return (
    <div className={className ? `imp-ui-markdown ${className}` : 'imp-ui-markdown'}>
      <MarkdownFallback content={content}>
        <DMarkdown node={node} />
      </MarkdownFallback>
    </div>
  );
};

export const UiAlert: React.FC<{
  title?: string;
  message: string;
  variant?: 'info' | 'success' | 'warning' | 'error';
  dismissible?: boolean;
}> = ({ title, message, variant = 'info', dismissible = false }) => {
  const sdkVariant = variant === 'warning' ? 'warn' : variant;
  const node: UINode = {
    type: 'alert',
    props: {
      title,
      message,
      variant: sdkVariant,
      dismissible,
    },
  };
  return <DeclarativeRenderer node={node} />;
};

export const UiEmpty: React.FC<{
  title: string;
  description?: string;
  icon?: string;
}> = ({ title, description, icon }) => {
  if (!description) {
    const node: UINode = {
      type: 'empty',
      props: {
        message: title,
        icon,
      },
    };
    return <DeclarativeRenderer node={node} />;
  }
  return (
    <div className="flex flex-col items-center justify-center py-8 px-4 text-center">
      <DeclarativeRenderer
        node={{
          type: 'empty',
          props: {
            message: title,
            icon,
          },
        }}
      />
      <p className="-mt-4 max-w-md text-xs text-muted leading-relaxed">{description}</p>
    </div>
  );
};

const BADGE_VARIANT_TO_COLOR: Record<
  'default' | 'primary' | 'success' | 'warning' | 'danger' | 'info',
  'gray' | 'blue' | 'green' | 'yellow' | 'red' | 'purple'
> = {
  default: 'gray',
  primary: 'blue',
  success: 'green',
  warning: 'yellow',
  danger: 'red',
  info: 'purple',
};

export const UiBadge: React.FC<{
  label: string;
  variant?: 'default' | 'primary' | 'success' | 'warning' | 'danger' | 'info';
  size?: 'sm' | 'md';
  dot?: boolean;
}> = ({ label, variant = 'default', size = 'sm', dot }) => {
  const node: UINode = {
    type: 'badge',
    props: {
      label,
      color: BADGE_VARIANT_TO_COLOR[variant] ?? 'gray',
      size,
      dot,
    },
  };
  return <DeclarativeRenderer node={node} />;
};

export function isPreviewRuntime(): boolean {
  if (typeof window === 'undefined') return false;
  const host = (window.location.hostname || '').toLowerCase();
  if (host !== '127.0.0.1' && host !== 'localhost' && host !== '::1' && host !== '[::1]') {
    return false;
  }
  return Boolean(new URLSearchParams(window.location.search).get('preview'));
}

export function formatUnixRelative(ts?: number | null, locale: ResolvedLocale = 'en'): string {
  if (!ts || !Number.isFinite(ts)) return '-';
  const nowSec = Math.floor(Date.now() / 1000);
  const diff = Math.max(0, nowSec - Math.floor(ts));
  const isRu = locale === 'ru';
  if (diff < 10) return isRu ? 'только что' : 'just now';
  if (diff < 60) return isRu ? `${diff} с назад` : `${diff}s ago`;
  const mins = Math.floor(diff / 60);
  if (mins < 60) return isRu ? `${mins} мин назад` : `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return isRu ? `${hrs} ч назад` : `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  return isRu ? `${days} дн назад` : `${days}d ago`;
}

export function formatIsoShort(iso?: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (sameDay) {
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }
  return d.toLocaleDateString([], { day: '2-digit', month: 'short' });
}

/** The exact moment, date and time, in the person's locale and time zone: "13 Dec 2026, 00:41". */
/** The time under a message (owner 12-14: "Dec 14, 2026 at 02:01 AM" under every line was noise): today - the time;
 *  this year - day, month and time; older - with the year. The exact moment stays in the hover title. */
export function formatMessageTime(iso?: string | null, now: Date = new Date()): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const sameDay = d.toDateString() === now.toDateString();
  const opts: Intl.DateTimeFormatOptions = sameDay
    ? { hour: '2-digit', minute: '2-digit' }
    : d.getFullYear() === now.getFullYear()
      ? { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }
      : { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' };
  try {
    return new Intl.DateTimeFormat(undefined, opts).format(d);
  } catch {
    return d.toISOString();
  }
}

export function formatIsoExact(iso?: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  try {
    return new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(d);
  } catch {
    return d.toISOString();
  }
}
