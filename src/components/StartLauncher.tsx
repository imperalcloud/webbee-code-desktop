import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpRight,
  Check,
  Download,
  ExternalLink,
  Package,
  RefreshCw,
  Search,
  ShoppingBag,
  Sparkles,
  X,
} from 'lucide-react';
import { api } from '../lib/api';
import { invokeCommand, isTauriRuntime } from '../lib/bridge';
import {
  filterMarketplaceCatalogApps,
  reconcileInstalledExtensions,
} from '../lib/marketplaceFilters';
import { isPreviewRuntime, useI18n } from '../lib/ui-helpers';
import type { ExtensionApp, InstalledExtensionItem } from '../types';
import { ImperalLogo } from './BrandIcons';
import { useDesktopShell } from './DesktopShellContext';

type StartTab = 'installed' | 'marketplace';

function parseInstalled(raw: unknown): InstalledExtensionItem[] {
  const arr = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object'
      ? ((raw as Record<string, unknown>).extensions as unknown[]) ||
        ((raw as Record<string, unknown>).apps as unknown[]) ||
        ((raw as Record<string, unknown>).items as unknown[]) ||
        []
      : [];

  return arr
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map((item) => {
      const appId = String(item.app_id || item.id || '').trim();
      const name = String(item.name || item.title || item.display_name || appId);
      const description = String(item.description || item.short_description || '');
      const enabled = item.enabled !== false && item.disabled !== true;
      const isInstalled =
        typeof item.is_installed === 'boolean'
          ? item.is_installed
          : typeof item.installed === 'boolean'
            ? item.installed
            : undefined;
      return {
        app_id: appId,
        name,
        description,
        icon: typeof item.icon === 'string' ? item.icon : undefined,
        category: typeof item.category === 'string' ? item.category : undefined,
        enabled,
        owner_id: typeof item.owner_id === 'string' ? item.owner_id : undefined,
        is_owner: typeof item.is_owner === 'boolean' ? item.is_owner : undefined,
        is_installed: isInstalled,
        installed: isInstalled,
        is_system:
          typeof item.is_system === 'boolean'
            ? item.is_system
            : typeof item.system === 'boolean'
              ? item.system
              : undefined,
        hidden: typeof item.hidden === 'boolean' ? item.hidden : undefined,
        is_hidden: typeof item.is_hidden === 'boolean' ? item.is_hidden : undefined,
        visibility: typeof item.visibility === 'string' ? item.visibility : undefined,
      };
    })
    .filter((x) => x.app_id.length > 0);
}

function LauncherAppIcon({ appId, name }: { appId: string; name: string }) {
  const [failed, setFailed] = useState(false);
  const src = appId ? api.getMarketplaceAppIconUrl(appId) : '';
  if (!src || failed) {
    const initials =
      (name || appId || '?')
        .trim()
        .split(/\s+/)
        .filter(Boolean)
        .slice(0, 2)
        .map((p) => p[0]?.toUpperCase() ?? '')
        .join('') || '?';
    return (
      <span className="h-8 w-8 rounded-lg bg-[var(--imp-color-primary)]/14 border border-[var(--imp-color-primary)]/28 inline-flex items-center justify-center text-[11px] font-semibold text-primary shrink-0">
        {initials}
      </span>
    );
  }
  return (
    <img
      src={src}
      alt={name}
      onError={() => setFailed(true)}
      className="h-8 w-8 rounded-lg object-contain bg-app border border-hair p-1 shrink-0"
      loading="lazy"
    />
  );
}

export const StartLauncher: React.FC = () => {
  const { locale } = useI18n();
  const isRu = locale === 'ru';
  const {
    apps,
    setApps,
    startLauncherOpen,
    setStartLauncherOpen,
    openExtApp,
    setActiveNav,
    openBilling,
    onOpenCloudPanel,
  } = useDesktopShell();

  const [tab, setTab] = useState<StartTab>('installed');
  const [query, setQuery] = useState('');
  const [installed, setInstalled] = useState<InstalledExtensionItem[]>([]);
  const [catalog, setCatalog] = useState<ExtensionApp[]>(() =>
    filterMarketplaceCatalogApps(apps)
  );
  const [loading, setLoading] = useState(false);
  const [installingId, setInstallingId] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  const loadLauncherData = useCallback(async () => {
    if (isPreviewRuntime()) {
      setInstalled([
        {
          app_id: 'notes',
          name: isRu ? 'Заметки' : 'Notes',
          description: isRu ? 'Личные заметки и база знаний' : 'Personal notes & knowledge base',
          enabled: true,
          installed: true,
        },
        {
          app_id: 'tasks',
          name: isRu ? 'Задачи' : 'Tasks',
          description: isRu ? 'Трекер задач и чек-листы' : 'Task tracker & checklists',
          enabled: true,
          installed: true,
        },
        {
          app_id: 'mail',
          name: isRu ? 'Почта' : 'Mail',
          description: isRu ? 'Почтовый клиент Imperal' : 'Imperal Mail workspace',
          enabled: true,
          installed: true,
        },
        {
          app_id: 'github-connector-extension',
          name: 'GitHub',
          description: isRu ? 'Репозитории, PR и коммиты' : 'Repositories, PRs & commits',
          enabled: true,
          installed: true,
        },
      ]);
      const previewCatalog: ExtensionApp[] = [
        {
          app_id: 'notes',
          name: 'Notes',
          display_name: 'Notes',
          description: 'Personal notes & knowledge base',
          short_description: 'Personal notes & knowledge base',
          category: 'productivity',
          pricing_model: 'free',
          install_count: 1200,
          total_actions: 8,
          avg_rating: 4.9,
          review_count: 42,
          featured: true,
          tags: ['notes', 'knowledge'],
          developer_id: 'imperal',
          developer_name: 'Imperal',
          created_at: '2026-01-01T00:00:00Z',
          is_installed: true,
          installed: true,
        },
        {
          app_id: 'tasks',
          name: 'Tasks',
          display_name: 'Tasks',
          description: 'Task tracker & checklists',
          short_description: 'Task tracker & checklists',
          category: 'productivity',
          pricing_model: 'free',
          install_count: 980,
          total_actions: 10,
          avg_rating: 4.8,
          review_count: 31,
          featured: true,
          tags: ['tasks', 'productivity'],
          developer_id: 'imperal',
          developer_name: 'Imperal',
          created_at: '2026-01-01T00:00:00Z',
          is_installed: true,
          installed: true,
        },
        {
          app_id: 'sharelock-v2',
          name: 'ShareLock',
          display_name: 'ShareLock',
          description: 'Encrypted one-time secret sharing',
          short_description: 'Encrypted one-time secret sharing',
          category: 'security',
          pricing_model: 'free',
          install_count: 540,
          total_actions: 5,
          avg_rating: 4.9,
          review_count: 19,
          featured: false,
          tags: ['security', 'secrets'],
          developer_id: 'imperal',
          developer_name: 'Imperal',
          created_at: '2026-01-01T00:00:00Z',
          is_installed: false,
          installed: false,
        },
        {
          app_id: 'wordpress-hub',
          name: 'WordPress Hub',
          display_name: 'WordPress Hub',
          description: 'Manage WordPress sites with Webbee',
          short_description: 'Manage WordPress sites with Webbee',
          category: 'web',
          pricing_model: 'free',
          install_count: 430,
          total_actions: 12,
          avg_rating: 4.7,
          review_count: 14,
          featured: false,
          tags: ['wordpress', 'web'],
          developer_id: 'imperal',
          developer_name: 'Imperal',
          created_at: '2026-01-01T00:00:00Z',
          is_installed: false,
          installed: false,
        },
      ];
      setCatalog(filterMarketplaceCatalogApps(apps.length > 0 ? apps : previewCatalog));
      return;
    }

    setLoading(true);
    try {
      const [rawExt, page] = await Promise.all([
        (isTauriRuntime()
          ? invokeCommand<unknown>('list_installed_extensions').catch(() =>
              api.getInstalledExtensions()
            )
          : api.getInstalledExtensions()
        ).catch(() => []),
        api.getMarketplaceAppsPage({ page: 1, per_page: 50, sort: 'installs' }).catch(() => ({
          apps: apps,
          total: apps.length,
        })),
      ]);

      const cleanCatalog = filterMarketplaceCatalogApps(page.apps || apps);
      setCatalog(cleanCatalog);
      if (cleanCatalog.length > 0) {
        setApps(cleanCatalog);
      }

      const parsedInstalled = parseInstalled(rawExt);
      const reconciled = reconcileInstalledExtensions(parsedInstalled, cleanCatalog);
      setInstalled(reconciled);
    } finally {
      setLoading(false);
    }
  }, [apps, isRu, setApps]);

  useEffect(() => {
    if (!startLauncherOpen) return;
    setQuery('');
    void loadLauncherData();
    const t = window.setTimeout(() => inputRef.current?.focus(), 40);
    return () => window.clearTimeout(t);
  }, [startLauncherOpen, loadLauncherData]);

  useEffect(() => {
    if (!startLauncherOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setStartLauncherOpen?.(false);
      }
    };
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest('[data-testid="sidebar-start-btn"]')) return;
      if (panelRef.current && !panelRef.current.contains(e.target as Node)) {
        setStartLauncherOpen?.(false);
      }
    };
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('mousedown', onPointerDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('mousedown', onPointerDown);
    };
  }, [startLauncherOpen, setStartLauncherOpen]);

  const installedIds = useMemo(
    () => new Set(installed.map((item) => item.app_id.toLowerCase())),
    [installed]
  );

  const filteredInstalled = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return installed;
    return installed.filter(
      (item) =>
        item.name.toLowerCase().includes(q) ||
        item.app_id.toLowerCase().includes(q) ||
        (item.description || '').toLowerCase().includes(q)
    );
  }, [installed, query]);

  const filteredCatalog = useMemo(() => {
    const q = query.trim().toLowerCase();
    const base = filterMarketplaceCatalogApps(catalog);
    if (!q) return base;
    return base.filter(
      (app) =>
        (app.name || '').toLowerCase().includes(q) ||
        app.app_id.toLowerCase().includes(q) ||
        (app.description || '').toLowerCase().includes(q) ||
        (app.category || '').toLowerCase().includes(q)
    );
  }, [catalog, query]);

  const handleOpenApp = (appId: string) => {
    setStartLauncherOpen?.(false);
    if (openExtApp) {
      openExtApp(appId);
    } else {
      setActiveNav('apps');
    }
  };

  const handleInstallApp = async (app: ExtensionApp) => {
    if (installingId) return;
    setInstallingId(app.app_id);
    try {
      if (!isPreviewRuntime()) {
        await api.installExtension(app.app_id);
      }
      setInstalled((prev) => {
        if (prev.some((x) => x.app_id === app.app_id)) return prev;
        return [
          {
            app_id: app.app_id,
            name: app.name || app.app_id,
            description: app.description || '',
            category: app.category,
            enabled: true,
            installed: true,
          },
          ...prev,
        ];
      });
    } catch {
      // Fall back to full Marketplace view if app needs extra permissions
      setStartLauncherOpen?.(false);
      setActiveNav('apps');
    } finally {
      setInstallingId(null);
    }
  };

  if (!startLauncherOpen) return null;

  return (
    <div
      data-testid="start-launcher-backdrop"
      className="fixed inset-0 z-[var(--imp-z-modal,55)] flex items-center justify-center p-4 bg-black/45 backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          setStartLauncherOpen?.(false);
        }
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={isRu ? 'Меню Start — Приложения и Маркетплейс' : 'Start Launcher — Apps & Marketplace'}
        data-testid="start-launcher-popover"
        className="w-full max-w-[540px] max-h-[min(640px,calc(100dvh-72px))] rounded-2xl border border-hair bg-panel/98 backdrop-blur-xl shadow-2xl flex flex-col overflow-hidden"
      >
        {/* Top Header + Search */}
        <div className="p-3 border-b border-hair flex flex-col gap-2.5 shrink-0">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <span className="h-6 w-6 rounded-lg bg-[var(--imp-color-primary)]/16 border border-[var(--imp-color-primary)]/35 inline-flex items-center justify-center text-primary shrink-0">
                <ImperalLogo className="h-4 w-4 shrink-0" title="Imperal" />
              </span>
            <span className="text-xs font-semibold text-body truncate">
              {isRu ? 'Start · Приложения' : 'Start · Apps'}
            </span>
            <kbd className="rounded border border-hair bg-app px-1.5 py-0.5 font-mono text-[10px] text-muted">
              ⌘K
            </kbd>
          </div>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => void loadLauncherData()}
              disabled={loading}
              className="h-7 w-7 inline-flex items-center justify-center rounded-lg text-muted hover:text-body hover:bg-card transition-colors"
              aria-label={isRu ? 'Обновить' : 'Refresh'}
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin text-primary' : ''}`} />
            </button>
            <button
              type="button"
              onClick={() => setStartLauncherOpen?.(false)}
              className="h-7 w-7 inline-flex items-center justify-center rounded-lg text-muted hover:text-body hover:bg-card transition-colors"
              aria-label={isRu ? 'Закрыть' : 'Close'}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {/* Search Input */}
        <div className="relative">
          <Search className="h-3.5 w-3.5 text-muted absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            data-testid="start-launcher-search"
            placeholder={
              tab === 'installed'
                ? isRu
                  ? 'Поиск среди установленных приложений...'
                  : 'Search installed apps...'
                : isRu
                  ? 'Поиск по Маркетплейсу Imperal...'
                  : 'Search Imperal Marketplace...'
            }
            className="w-full rounded-xl border border-hair bg-app pl-8 pr-3 py-1.5 text-xs text-body placeholder:text-subtle focus:outline-none focus:border-[var(--imp-color-primary)] transition-colors"
          />
        </div>

        {/* Installed vs Marketplace Switcher */}
        <div className="grid grid-cols-2 gap-1 rounded-xl bg-app p-1 border border-hair">
          <button
            type="button"
            onClick={() => setTab('installed')}
            data-testid="start-tab-installed"
            className={`inline-flex items-center justify-center gap-1.5 py-1.5 px-2.5 rounded-lg text-xs transition-colors ${
              tab === 'installed'
                ? 'bg-panel text-body font-semibold shadow-xs border border-hair'
                : 'text-muted hover:text-body'
            }`}
          >
            <Package className="h-3.5 w-3.5 text-primary" />
            <span>{isRu ? 'Установленные' : 'Installed'}</span>
            <span className="text-[10px] font-mono text-muted">{installed.length}</span>
          </button>
          <button
            type="button"
            onClick={() => setTab('marketplace')}
            data-testid="start-tab-marketplace"
            className={`inline-flex items-center justify-center gap-1.5 py-1.5 px-2.5 rounded-lg text-xs transition-colors ${
              tab === 'marketplace'
                ? 'bg-panel text-body font-semibold shadow-xs border border-hair'
                : 'text-muted hover:text-body'
            }`}
          >
            <ShoppingBag className="h-3.5 w-3.5 text-primary" />
            <span>{isRu ? 'Маркетплейс' : 'Marketplace'}</span>
            <span className="text-[10px] font-mono text-muted">{catalog.length}</span>
          </button>
        </div>
      </div>

      {/* Content Grid / List */}
      <div className="flex-1 min-h-0 overflow-y-auto p-3">
        {loading && installed.length === 0 && catalog.length === 0 ? (
          <div className="py-10 flex flex-col items-center justify-center gap-2 text-xs text-muted">
            <RefreshCw className="h-4 w-4 animate-spin text-primary" />
            <span>{isRu ? 'Загрузка приложений...' : 'Loading apps...'}</span>
          </div>
        ) : tab === 'installed' ? (
          filteredInstalled.length === 0 ? (
            <div className="py-8 text-center text-xs text-muted flex flex-col items-center gap-2">
              <Sparkles className="h-5 w-5 text-primary opacity-75" />
              <div>
                {query
                  ? isRu
                    ? 'Ничего не найдено среди установленных.'
                    : 'No installed apps match your search.'
                  : isRu
                    ? 'Нет установленных расширений — откройте Маркетплейс.'
                    : 'No installed apps yet — explore the Marketplace.'}
              </div>
              <button
                type="button"
                onClick={() => setTab('marketplace')}
                className="mt-1 px-3 py-1.5 rounded-lg bg-[var(--imp-color-primary)]/14 border border-[var(--imp-color-primary)]/35 text-primary text-xs font-medium hover:bg-[var(--imp-color-primary)]/20 transition-colors"
              >
                {isRu ? 'Открыть Маркетплейс' : 'Browse Marketplace'}
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-2">
              {filteredInstalled.map((item) => (
                <button
                  key={item.app_id}
                  type="button"
                  onClick={() => handleOpenApp(item.app_id)}
                  className="group flex items-start gap-2.5 p-2.5 rounded-xl border border-hair bg-app/75 hover:bg-card hover:border-[var(--imp-color-primary)]/40 text-left transition-all"
                >
                  <LauncherAppIcon appId={item.app_id} name={item.name} />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-1">
                      <span className="text-xs font-semibold text-body truncate">{item.name}</span>
                      <ArrowUpRight className="h-3 w-3 text-muted opacity-0 group-hover:opacity-100 transition-opacity shrink-0" />
                    </div>
                    {item.description && (
                      <p className="text-[10px] text-muted line-clamp-2 mt-0.5 leading-snug">
                        {item.description}
                      </p>
                    )}
                  </div>
                </button>
              ))}
            </div>
          )
        ) : filteredCatalog.length === 0 ? (
          <div className="py-8 text-center text-xs text-muted">
            {isRu ? 'В маркетплейсе ничего не найдено.' : 'No marketplace apps found.'}
          </div>
        ) : (
          <div className="flex flex-col gap-1.5">
            {filteredCatalog.slice(0, 40).map((app) => {
              const isInst = installedIds.has(app.app_id.toLowerCase()) || Boolean(app.installed);
              const busy = installingId === app.app_id;
              return (
                <div
                  key={app.app_id}
                  className="flex items-center justify-between gap-2.5 p-2 rounded-xl border border-hair bg-app/75 hover:border-[var(--imp-color-border-strong)] transition-colors"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <LauncherAppIcon appId={app.app_id} name={app.name || app.app_id} />
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-body truncate">
                        {app.name || app.app_id}
                      </div>
                      {app.description && (
                        <div className="text-[10px] text-muted truncate">{app.description}</div>
                      )}
                    </div>
                  </div>
                  {isInst ? (
                    <button
                      type="button"
                      onClick={() => handleOpenApp(app.app_id)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-[var(--imp-color-primary)]/35 bg-[var(--imp-color-primary)]/12 text-[11px] font-medium text-primary hover:bg-[var(--imp-color-primary)]/20 transition-colors shrink-0"
                    >
                      <Check className="h-3 w-3" />
                      <span>{isRu ? 'Открыть' : 'Open'}</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleInstallApp(app)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-hair bg-panel text-[11px] font-medium text-body hover:border-[var(--imp-color-primary)] hover:text-primary disabled:opacity-50 transition-colors shrink-0"
                    >
                      {busy ? (
                        <RefreshCw className="h-3 w-3 animate-spin" />
                      ) : (
                        <Download className="h-3 w-3" />
                      )}
                      <span>{isRu ? 'Установить' : 'Install'}</span>
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Footer Quick Links */}
      <div className="px-3 py-2 border-t border-hair bg-app/70 flex items-center justify-between gap-2 text-[11px] shrink-0">
        <button
          type="button"
          onClick={() => {
            setStartLauncherOpen?.(false);
            setActiveNav('apps');
          }}
          className="inline-flex items-center gap-1.5 text-primary hover:underline font-medium"
        >
          <ShoppingBag className="h-3.5 w-3.5" />
          <span>{isRu ? 'Полный каталог приложений' : 'Open full Apps & Marketplace'}</span>
        </button>
        <div className="flex items-center gap-2">
          {openBilling && (
            <button
              type="button"
              onClick={() => {
                setStartLauncherOpen?.(false);
                openBilling();
              }}
              className="text-muted hover:text-body transition-colors"
            >
              {isRu ? 'Биллинг' : 'Billing'}
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setStartLauncherOpen?.(false);
              onOpenCloudPanel();
            }}
            className="inline-flex items-center gap-1 text-muted hover:text-body transition-colors"
          >
            <span>Panel</span>
            <ExternalLink className="h-3 w-3" />
          </button>
        </div>
      </div>
      </div>
    </div>
  );
};
