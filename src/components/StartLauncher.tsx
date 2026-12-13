import { KeyCaps } from './KeyCaps';
import { useExclusivePopover } from '../lib/popover';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpRight,
  Bot,
  Check,
  Clock,
  CreditCard,
  Download,
  ExternalLink,
  MessageSquare,
  Moon,
  Package,
  Plus,
  RefreshCw,
  Search,
  Settings,
  ShoppingBag,
  Sparkles,
  Sun,
  Users,
  X,
} from 'lucide-react';
import { api } from '../lib/api';
import { invokeCommand, isTauriRuntime } from '../lib/bridge';
import {
  buildLaunchpadSections,
  buildMyAppsCategoryPills,
  buildStoreCategoryPills,
  flattenLaunchpadSections,
  formatLaunchpadCategoryLabel,
  normalizeLaunchpadCategory,
  type LaunchpadDesktopAction,
  type LaunchpadItem,
  type LaunchpadTab,
} from '../lib/launchpadSections';
import {
  filterMarketplaceCatalogApps,
  reconcileInstalledExtensions,
} from '../lib/marketplaceFilters';
import { isPreviewRuntime, useI18n } from '../lib/ui-helpers';
import type { ExtensionApp, InstalledExtensionItem } from '../types';
import { ImperalLogo } from './BrandIcons';
import { useDesktopShell } from './DesktopShellContext';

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
      <span className="h-8 w-8 rounded-lg bg-[var(--imp-color-primary)]/14 border border-[var(--imp-color-primary)]/28 inline-flex items-center justify-center text-xs font-semibold text-primary shrink-0">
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

function DesktopActionIcon({
  icon,
  resolvedTheme,
}: {
  icon: LaunchpadDesktopAction['icon'];
  resolvedTheme: 'dark' | 'light';
}) {
  const cls = 'h-4 w-4 text-primary';
  switch (icon) {
    case 'chat':
      return <MessageSquare className={cls} />;
    case 'coworking':
      return <Users className={cls} />;
    case 'agents':
      return <Bot className={cls} />;
    case 'apps':
      return <ShoppingBag className={cls} />;
    case 'automations':
      return <Clock className={cls} />;
    case 'billing':
      return <CreditCard className={cls} />;
    case 'settings':
      return <Settings className={cls} />;
    case 'new_chat':
      return <Plus className={cls} />;
    case 'theme':
      return resolvedTheme === 'dark' ? <Sun className={cls} /> : <Moon className={cls} />;
    case 'panel':
    default:
      return <ExternalLink className={cls} />;
  }
}

/** The store catalog kept between openings (owner 12-12: dynamic loading and a cache): the pages loaded so far and
 * the server's total. Re-opening shows it at once; page 1 is refreshed in the background. */
const STORE_PAGE_SIZE = 60;
let storeCache: { apps: ExtensionApp[]; total: number; page: number; at: number } | null = null;

export const StartLauncher: React.FC = () => {
  const { locale } = useI18n();
  const isRu = locale === 'ru';
  const {
    apps,
    setApps,
    resolvedTheme,
    startLauncherOpen,
    setStartLauncherOpen,
    openExtApp,
    setActiveNav,
    openBilling,
    triggerNewChat,
    onToggleTheme,
    onOpenCloudPanel,
    openSettingsSection,
  } = useDesktopShell();

  const [tab, setTab] = useState<LaunchpadTab>('my_apps');
  const [query, setQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [activeIndex, setActiveIndex] = useState<number>(0);
  const [installed, setInstalled] = useState<InstalledExtensionItem[]>([]);
  // the counts show the real numbers or nothing: the installed apps once they arrived (never the 10 built-in
  // shortcuts added in), the store's own total from the server (not the 60 apps of the first page)
  const [installedLoaded, setInstalledLoaded] = useState(false);
  const [storeTotal, setStoreTotal] = useState<number | null>(() => storeCache?.total ?? null);
  const [storePage, setStorePage] = useState<number>(() => storeCache?.page ?? 0);
  const [loadingMore, setLoadingMore] = useState(false);
  const [catalog, setCatalog] = useState<ExtensionApp[]>(() =>
    storeCache?.apps.length ? storeCache.apps : filterMarketplaceCatalogApps(apps)
  );
  const [loading, setLoading] = useState(false);
  const [installingId, setInstallingId] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<Map<number, HTMLElement>>(new Map());
  const appsRef = useRef<ExtensionApp[]>(apps);
  appsRef.current = apps;
  const wasOpenRef = useRef(false);
  const keyboardNavRef = useRef(false);

  const isMac =
    typeof navigator !== 'undefined' &&
    /mac/i.test(navigator.platform || navigator.userAgent || '');
  const shortcutHint = isMac ? '⌘K' : 'Ctrl+K';

  const closeLauncher = useCallback(() => {
    setStartLauncherOpen?.(false);
  }, [setStartLauncherOpen]);

  const loadLauncherData = useCallback(async () => {
    if (isPreviewRuntime()) {
      setInstalled([
        {
          app_id: 'notes',
          name: isRu ? 'Заметки' : 'Notes',
          description: isRu ? 'Личные заметки и база знаний' : 'Personal notes & knowledge base',
          category: 'productivity',
          enabled: true,
          installed: true,
        },
        {
          app_id: 'tasks',
          name: isRu ? 'Задачи' : 'Tasks',
          description: isRu ? 'Трекер задач и чек-листы' : 'Task tracker & checklists',
          category: 'productivity',
          enabled: true,
          installed: true,
        },
        {
          app_id: 'mail',
          name: isRu ? 'Почта' : 'Mail',
          description: isRu ? 'Почтовый клиент Imperal' : 'Imperal Mail workspace',
          category: 'communication',
          enabled: true,
          installed: true,
        },
        {
          app_id: 'github-connector-extension',
          name: 'GitHub',
          description: isRu ? 'Репозитории, PR и коммиты' : 'Repositories, PRs & commits',
          category: 'development',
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
      const currentApps = appsRef.current;
      setCatalog(filterMarketplaceCatalogApps(currentApps.length > 0 ? currentApps : previewCatalog));
      return;
    }

    setLoading(true);
    try {
      const fallbackApps = appsRef.current;
      const [rawExt, page] = await Promise.all([
        (isTauriRuntime()
          ? invokeCommand<unknown>('list_installed_extensions').catch(() =>
              api.getInstalledExtensions()
            )
          : api.getInstalledExtensions()
        ).catch(() => []),
        api.getMarketplaceAppsPage({ page: 1, per_page: STORE_PAGE_SIZE, sort: 'installs' }).catch(() => ({
          apps: fallbackApps,
          total: fallbackApps.length,
        })),
      ]);
      const cleanCatalog = filterMarketplaceCatalogApps(page.apps || fallbackApps);
      setCatalog(cleanCatalog);
      // the app-wide catalog (loaded whole by App) is NOT replaced by this first page any more
      const total = typeof (page as { total?: unknown }).total === 'number' ? (page as { total: number }).total : null;
      const storeCount = total != null && total >= cleanCatalog.length ? total : cleanCatalog.length;
      setStoreTotal(storeCount);
      // keep the further pages already loaded: page 1 refreshes them, it does not cut them off
      const keep = storeCache && storeCache.page > 1 ? storeCache.apps.filter((a) => !cleanCatalog.some((c) => c.app_id === a.app_id)) : [];
      const merged = [...cleanCatalog, ...keep];
      if (keep.length) setCatalog(merged);
      setStorePage(storeCache && storeCache.page > 1 ? storeCache.page : 1);
      storeCache = { apps: merged, total: storeCount, page: storeCache && storeCache.page > 1 ? storeCache.page : 1, at: Date.now() };

      const parsedInstalled = parseInstalled(rawExt);
      const reconciled = reconcileInstalledExtensions(parsedInstalled, cleanCatalog);
      setInstalled(reconciled);
      setInstalledLoaded(true);
    } finally {
      setLoading(false);
    }
  }, [isRu, setApps]);

  const loadMoreStore = useCallback(async () => {
    if (loadingMore || storeTotal == null || catalog.length >= storeTotal || storePage < 1) return;
    setLoadingMore(true);
    try {
      const next = storePage + 1;
      const page = await api.getMarketplaceAppsPage({ page: next, per_page: STORE_PAGE_SIZE, sort: 'installs' });
      const more = filterMarketplaceCatalogApps(page.apps || []);
      setCatalog((prev) => {
        const seen = new Set(prev.map((a) => a.app_id));
        const merged = [...prev, ...more.filter((a) => !seen.has(a.app_id))];
        storeCache = { apps: merged, total: storeTotal, page: next, at: Date.now() };
        return merged;
      });
      setStorePage(next);
      // an empty page means the server has no more, whatever its total said
      if (more.length === 0) setStoreTotal(catalog.length);
    } catch {
      // the next scroll tries again
    } finally {
      setLoadingMore(false);
    }
  }, [loadingMore, storeTotal, catalog.length, storePage]);

  // a search looks through the whole store: the remaining pages load one after another while a query is typed
  useEffect(() => {
    if (tab === 'store' && query.trim() && storeTotal != null && catalog.length < storeTotal && !loadingMore) {
      void loadMoreStore();
    }
  }, [tab, query, storeTotal, catalog.length, loadingMore, loadMoreStore]);

  useEffect(() => {
    if (!startLauncherOpen) {
      wasOpenRef.current = false;
      return;
    }
    if (wasOpenRef.current) return;
    wasOpenRef.current = true;
    setQuery('');
    setCategoryFilter('all');
    setActiveIndex(0);
    void loadLauncherData();
    const t = window.setTimeout(() => inputRef.current?.focus(), 35);
    return () => window.clearTimeout(t);
  }, [startLauncherOpen, loadLauncherData]);

  // Reset category filter and cursor when switching between My apps & Store tabs
  useEffect(() => {
    setCategoryFilter('all');
    setActiveIndex(0);
  }, [tab]);

  const desktopActions = useMemo<LaunchpadDesktopAction[]>(
    () => [
      {
        id: 'new-chat',
        label: isRu ? 'Новый чат' : 'New Chat',
        description: isRu ? 'Начать новый диалог с Webbee' : 'Start a fresh conversation with Webbee',
        shortcut: isMac ? '⌘N' : 'Ctrl+N',
        icon: 'new_chat',
        keywords: ['chat', 'new', 'conversation', 'чат', 'новый'],
        onRun: () => {
          closeLauncher();
          setActiveNav('conversation');
          triggerNewChat();
        },
      },
      {
        id: 'nav-conversations',
        label: isRu ? 'Беседы и Webbee Code' : 'Conversations & Webbee Code',
        description: isRu ? 'Чаты, проекты и локальные агенты' : 'Chats, projects & local coding agents',
        shortcut: isMac ? '⌘1' : 'Ctrl+1',
        icon: 'chat',
        keywords: ['conversations', 'code', 'chats', 'projects', 'беседы', 'проекты'],
        onRun: () => {
          closeLauncher();
          setActiveNav('conversation');
        },
      },
      {
        id: 'nav-coworking',
        label: isRu ? 'Коворкинг и шаринг' : 'Coworking & Sharing',
        description: isRu
          ? 'Команда, общие проекты, права доступа и роли'
          : 'Team workspaces, shared projects, permissions & roles',
        shortcut: isMac ? '⌘2' : 'Ctrl+2',
        icon: 'coworking',
        keywords: ['coworking', 'share', 'shares', 'team', 'roles', 'коворкинг', 'команда', 'шаринг', 'доступ'],
        onRun: () => {
          closeLauncher();
          setActiveNav('coworking');
        },
      },
      {
        id: 'nav-agents',
        label: isRu ? 'Агенты и комнаты' : 'Agents & Tandem Rooms',
        description: isRu ? 'Флот агентов, роли и доски' : 'Live agent fleet, tandem roles & boards',
        shortcut: isMac ? '⌘3' : 'Ctrl+3',
        icon: 'agents',
        keywords: ['agents', 'tandem', 'rooms', 'агенты', 'тандем'],
        onRun: () => {
          closeLauncher();
          setActiveNav('agents');
        },
      },
      {
        id: 'nav-apps',
        label: isRu ? 'Приложения и Маркетплейс' : 'Apps & Marketplace',
        description: isRu ? 'Полный каталог расширений и MCP' : 'Full extension catalog & MCP servers',
        shortcut: isMac ? '⌘4' : 'Ctrl+4',
        icon: 'apps',
        keywords: ['apps', 'marketplace', 'store', 'mcp', 'приложения', 'маркетплейс'],
        onRun: () => {
          closeLauncher();
          setActiveNav('apps');
        },
      },
      {
        id: 'nav-automations',
        label: isRu ? 'Автоматизации' : 'Automations',
        description: isRu ? 'Фоновые сценарии и расписания' : 'Background workflows & schedules',
        shortcut: isMac ? '⌘5' : 'Ctrl+5',
        icon: 'automations',
        keywords: ['automations', 'workflows', 'cron', 'автоматизации'],
        onRun: () => {
          closeLauncher();
          setActiveNav('automations');
        },
      },
      {
        id: 'nav-billing',
        label: isRu ? 'Биллинг и кредиты' : 'Billing & Credits',
        description: isRu ? 'Баланс, тарифы и пополнение' : 'Balance, subscriptions & top-ups',
        icon: 'billing',
        keywords: ['billing', 'credits', 'plan', 'pay', 'биллинг', 'оплата'],
        onRun: () => {
          closeLauncher();
          if (openBilling) openBilling();
          else setActiveNav('billing');
        },
      },
      {
        id: 'nav-settings',
        label: isRu ? 'Настройки' : 'Settings',
        description: isRu ? 'BYOLLM, звук уведомлений, голос и тема' : 'BYOLLM, notification sound, voice & theme',
        shortcut: isMac ? '⌘,' : 'Ctrl+,',
        icon: 'settings',
        keywords: ['settings', 'byollm', 'sound', 'notifications', 'настройки', 'звук'],
        onRun: () => {
          closeLauncher();
          setActiveNav('settings');
        },
      },
      {
        id: 'nav-servers',
        label: 'Cloud SSH',
        description: isRu ? 'Серверы, где Webbee может выполнять команды: добавить, проверить, отключить' : 'Servers Webbee can run commands on: add, check, disconnect',
        icon: 'settings',
        keywords: ['ssh', 'server', 'servers', 'connections', 'cloud ssh', 'сервер', 'серверы', 'подключения', 'ключ'],
        onRun: () => {
          closeLauncher();
          if (openSettingsSection) openSettingsSection('servers');
          else setActiveNav('settings');
        },
      },
      {
        id: 'toggle-theme',
        label: isRu
          ? resolvedTheme === 'dark'
            ? 'Переключить на светлую тему'
            : 'Переключить на тёмную тему'
          : resolvedTheme === 'dark'
            ? 'Switch to Light Theme'
            : 'Switch to Dark Theme',
        description: isRu ? 'Сменить оформление интерфейса' : 'Toggle interface appearance',
        icon: 'theme',
        keywords: ['theme', 'dark', 'light', 'тема', 'светлая', 'тёмная'],
        onRun: () => {
          closeLauncher();
          onToggleTheme();
        },
      },
      {
        id: 'open-panel',
        label: isRu ? 'Открыть веб-панель Imperal' : 'Open Imperal Web Panel',
        description: 'panel.imperal.io',
        icon: 'panel',
        keywords: ['panel', 'web', 'browser', 'панель'],
        onRun: () => {
          closeLauncher();
          onOpenCloudPanel();
        },
      },
    ],
    [
      isRu,
      isMac,
      resolvedTheme,
      closeLauncher,
      setActiveNav,
      triggerNewChat,
      openBilling,
      onToggleTheme,
      onOpenCloudPanel,
    ]
  );

  const installedIds = useMemo(
    () => new Set(installed.map((item) => item.app_id.toLowerCase())),
    [installed]
  );

  const myAppsSections = useMemo(
    () =>
      buildLaunchpadSections(installed, desktopActions, {
        query,
        categoryFilter,
        isRu,
      }),
    [installed, desktopActions, query, categoryFilter, isRu]
  );

  const flatMyAppsItems = useMemo(
    () => flattenLaunchpadSections(myAppsSections),
    [myAppsSections]
  );

  const myAppsCategoryPills = useMemo(
    () => buildMyAppsCategoryPills(installed, desktopActions.length, isRu),
    [installed, desktopActions.length, isRu]
  );

  const cleanCatalog = useMemo(() => filterMarketplaceCatalogApps(catalog), [catalog]);

  const storeCategoryPills = useMemo(
    () => buildStoreCategoryPills(cleanCatalog, isRu),
    [cleanCatalog, isRu]
  );

  const filteredStoreCatalog = useMemo(() => {
    const q = query.trim().toLowerCase();
    return cleanCatalog.filter((app) => {
      if (categoryFilter !== 'all') {
        const key = normalizeLaunchpadCategory(app.category || app.category_name);
        if (key !== categoryFilter) return false;
      }
      if (!q) return true;
      return (
        (app.name || '').toLowerCase().includes(q) ||
        (app.display_name || '').toLowerCase().includes(q) ||
        app.app_id.toLowerCase().includes(q) ||
        (app.description || '').toLowerCase().includes(q) ||
        (app.category || '').toLowerCase().includes(q)
      );
    });
  }, [cleanCatalog, query, categoryFilter]);

  const visibleCount = tab === 'my_apps' ? flatMyAppsItems.length : filteredStoreCatalog.length;

  useEffect(() => {
    if (visibleCount === 0) {
      setActiveIndex(0);
    } else if (activeIndex >= visibleCount) {
      setActiveIndex(visibleCount - 1);
    }
  }, [visibleCount, activeIndex]);

  useEffect(() => {
    if (!startLauncherOpen || !keyboardNavRef.current) return;
    keyboardNavRef.current = false;
    const node = itemRefs.current.get(activeIndex);
    if (node && typeof node.scrollIntoView === 'function') {
      node.scrollIntoView({ block: 'nearest' });
    }
  }, [activeIndex, startLauncherOpen, tab]);

  const handleOpenApp = useCallback(
    (appId: string) => {
      closeLauncher();
      if (openExtApp) {
        openExtApp(appId);
      } else {
        setActiveNav('apps');
      }
    },
    [closeLauncher, openExtApp, setActiveNav]
  );

  const handleInstallApp = useCallback(
    async (app: ExtensionApp) => {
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
              name: app.display_name || app.name || app.app_id,
              description: app.short_description || app.description || '',
              category: app.category,
              enabled: true,
              installed: true,
            },
            ...prev,
          ];
        });
      } catch {
        closeLauncher();
        setActiveNav('apps');
      } finally {
        setInstallingId(null);
      }
    },
    [installingId, closeLauncher, setActiveNav]
  );

  const runItem = useCallback(
    (item: LaunchpadItem) => {
      if (item.kind === 'app') {
        handleOpenApp(item.app.app_id);
      } else {
        item.action.onRun();
      }
    },
    [handleOpenApp]
  );

  // one popover at a time with the rest of the app; its own outside-click and keyboard stay below
  useExclusivePopover('start-launcher', Boolean(startLauncherOpen), closeLauncher, panelRef, { outside: false });
  useEffect(() => {
    if (!startLauncherOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeLauncher();
        return;
      }
      if (e.key === 'Tab') {
        e.preventDefault();
        setTab((prev) => (prev === 'my_apps' ? 'store' : 'my_apps'));
        return;
      }
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (visibleCount > 0) {
          keyboardNavRef.current = true;
          setActiveIndex((prev) => (prev + 1) % visibleCount);
        }
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (visibleCount > 0) {
          keyboardNavRef.current = true;
          setActiveIndex((prev) => (prev - 1 + visibleCount) % visibleCount);
        }
        return;
      }
      if (e.key === 'Enter' && visibleCount > 0) {
        e.preventDefault();
        if (tab === 'my_apps') {
          const item = flatMyAppsItems[activeIndex];
          if (item) runItem(item);
        } else {
          const app = filteredStoreCatalog[activeIndex];
          if (app) {
            const isInst = installedIds.has(app.app_id.toLowerCase()) || Boolean(app.installed);
            if (isInst) handleOpenApp(app.app_id);
            else void handleInstallApp(app);
          }
        }
      }
    };
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest('[data-testid="sidebar-start-btn"]')) return;
      if (panelRef.current && !panelRef.current.contains(e.target as Node)) {
        closeLauncher();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('mousedown', onPointerDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('mousedown', onPointerDown);
    };
  }, [
    startLauncherOpen,
    closeLauncher,
    visibleCount,
    tab,
    flatMyAppsItems,
    activeIndex,
    runItem,
    filteredStoreCatalog,
    installedIds,
    handleOpenApp,
    handleInstallApp,
  ]);

  if (!startLauncherOpen) return null;

  const activeCategoryPills = tab === 'my_apps' ? myAppsCategoryPills : storeCategoryPills;

  // Map LaunchpadItem key -> flat keyboard navigation index
  const flatIndexByKey = new Map<string, number>();
  flatMyAppsItems.forEach((item, idx) => {
    flatIndexByKey.set(item.key, idx);
  });

  itemRefs.current.clear();

  return (
    <div
      data-testid="start-launcher-backdrop"
      className="fixed inset-0 z-[var(--imp-z-modal,55)] flex items-start sm:items-center justify-center p-3 sm:p-4 pt-12 sm:pt-4 bg-black/50 backdrop-blur-[3px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          closeLauncher();
        }
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={isRu ? 'App Launchpad — Мои приложения и Маркетплейс' : 'App Launchpad — My apps & Marketplace'}
        data-testid="start-launcher-popover"
        className="w-full max-w-[640px] max-h-[min(680px,calc(100dvh-64px))] rounded-2xl border border-hair bg-panel/98 backdrop-blur-xl shadow-2xl flex flex-col overflow-hidden"
      >
        {/* Top Header + Tabs + Unified Search (matches Panel AppLaunchpad) */}
        <div className="p-3.5 border-b border-hair flex flex-col gap-2.5 shrink-0">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <span className="h-6 w-6 rounded-lg bg-[var(--imp-color-primary)]/16 border border-[var(--imp-color-primary)]/35 inline-flex items-center justify-center text-primary shrink-0">
                <ImperalLogo className="h-4 w-4 shrink-0" title="Imperal" />
              </span>
              <span className="text-xs font-semibold text-body truncate">
                {isRu ? 'Палитра и приложения' : 'App Launchpad'}
              </span>
              <KeyCaps shortcut={shortcutHint} />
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
                onClick={closeLauncher}
                className="h-7 w-7 inline-flex items-center justify-center rounded-lg text-muted hover:text-body hover:bg-card transition-colors"
                aria-label={isRu ? 'Закрыть' : 'Close'}
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          {/* Unified Search Input */}
          <div className="relative">
            <Search className="h-4 w-4 text-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              ref={inputRef}
              type="text"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setActiveIndex(0);
              }}
              data-testid="start-launcher-search"
              placeholder={
                tab === 'my_apps'
                  ? isRu
                    ? 'Поиск приложений, команд и разделов...'
                    : 'Search my apps, commands & workspace...'
                  : isRu
                    ? 'Поиск в Маркетплейсе...'
                    : 'Search the Marketplace...'
              }
              className="w-full rounded-xl border border-hair bg-app pl-9 pr-8 py-2 text-xs text-body placeholder:text-subtle focus:outline-none focus:border-[var(--imp-color-primary)] transition-colors"
            />
            {query && (
              <button
                type="button"
                onClick={() => {
                  setQuery('');
                  setActiveIndex(0);
                  inputRef.current?.focus();
                }}
                aria-label={isRu ? 'Очистить поиск' : 'Clear search'}
                className="absolute right-2 top-1/2 -translate-y-1/2 h-5 w-5 inline-flex items-center justify-center rounded-md text-muted hover:text-body hover:bg-card"
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </div>

          {/* 2-tab Switcher: My apps & Store (exact Panel AppLaunchpad tabs) */}
          <div className="grid grid-cols-2 gap-1 rounded-xl bg-app p-1 border border-hair">
            <button
              type="button"
              onClick={() => setTab('my_apps')}
              data-testid="start-tab-installed"
              className={`inline-flex items-center justify-center gap-1.5 py-1.5 px-2.5 rounded-lg text-xs transition-colors ${
                tab === 'my_apps'
                  ? 'bg-panel text-body font-semibold shadow-xs border border-hair'
                  : 'text-muted hover:text-body'
              }`}
            >
              <Package className="h-3.5 w-3.5 text-primary" />
              <span>{isRu ? 'Мои приложения' : 'My apps'}</span>
              <span className="text-2xs font-mono text-muted">
                {installedLoaded ? installed.length : '…'}
              </span>
            </button>
            <button
              type="button"
              onClick={() => setTab('store')}
              data-testid="start-tab-marketplace"
              className={`inline-flex items-center justify-center gap-1.5 py-1.5 px-2.5 rounded-lg text-xs transition-colors ${
                tab === 'store'
                  ? 'bg-panel text-body font-semibold shadow-xs border border-hair'
                  : 'text-muted hover:text-body'
              }`}
            >
              <ShoppingBag className="h-3.5 w-3.5 text-primary" />
              <span>{isRu ? 'Маркетплейс' : 'Marketplace'}</span>
              <span className="text-2xs font-mono text-muted" title={isRu ? `Загружено ${catalog.length} из ${storeTotal ?? '…'}` : `${catalog.length} of ${storeTotal ?? '…'} loaded`}>
                {storeTotal ?? '…'}
              </span>
              {loadingMore && <RefreshCw className="h-3 w-3 animate-spin text-primary" aria-label={isRu ? 'Загружаю ещё' : 'Loading more'} />}
            </button>
          </div>

          {/* Category Filter Pills */}
          {activeCategoryPills.length > 2 && (
            <div
              data-testid="launchpad-category-pills"
              className="flex items-center gap-1 overflow-x-auto pb-0.5 no-scrollbar"
            >
              {activeCategoryPills.map((pill) => {
                const selected = categoryFilter === pill.id;
                return (
                  <button
                    key={pill.id}
                    type="button"
                    onClick={() => {
                      setCategoryFilter(pill.id);
                      setActiveIndex(0);
                    }}
                    className={`shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs border transition-colors ${
                      selected
                        ? 'bg-[var(--imp-color-primary)]/16 border-[var(--imp-color-primary)]/45 text-body font-semibold'
                        : 'bg-app border-hair text-muted hover:text-body hover:border-[var(--imp-color-border-strong)]'
                    }`}
                  >
                    <span>{pill.label}</span>
                    <span className="text-2xs font-mono opacity-75">{pill.count}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Sectioned Content List / Grid */}
        <div
          className="flex-1 min-h-0 overflow-y-auto p-3.5"
          onScroll={(e) => {
            // the next store page loads as the list nears its end
            const el = e.currentTarget;
            if (tab === 'store' && el.scrollTop + el.clientHeight > el.scrollHeight - 240) void loadMoreStore();
          }}
        >
          {loading && installed.length === 0 && cleanCatalog.length === 0 ? (
            <div className="py-10 flex flex-col items-center justify-center gap-2 text-xs text-muted">
              <RefreshCw className="h-4 w-4 animate-spin text-primary" />
              <span>{isRu ? 'Загрузка приложений...' : 'Loading apps...'}</span>
            </div>
          ) : tab === 'my_apps' ? (
            myAppsSections.length === 0 ? (
              <div className="py-10 text-center text-xs text-muted flex flex-col items-center gap-2">
                <Sparkles className="h-5 w-5 text-primary opacity-75" />
                <div>
                  {query
                    ? isRu
                      ? 'Ничего не найдено среди ваших приложений и команд.'
                      : 'No matching apps or commands.'
                    : isRu
                      ? 'Нет установленных приложений — откройте Маркетплейс.'
                      : 'No installed apps yet — open the Marketplace.'}
                </div>
                <button
                  type="button"
                  onClick={() => setTab('store')}
                  className="mt-1 px-3 py-1.5 rounded-lg bg-[var(--imp-color-primary)]/14 border border-[var(--imp-color-primary)]/35 text-primary text-xs font-medium hover:bg-[var(--imp-color-primary)]/20 transition-colors"
                >
                  {isRu ? 'Открыть Маркетплейс' : 'Open the Marketplace'}
                </button>
              </div>
            ) : (
              <div className="flex flex-col gap-4">
                {myAppsSections.map((section) => (
                  <div
                    key={section.id}
                    data-testid={`launchpad-section-${section.id}`}
                    className="flex flex-col gap-1.5"
                  >
                    <div className="px-1 flex items-center justify-between text-2xs font-semibold uppercase tracking-wider text-subtle">
                      <span>{section.title}</span>
                      <span className="font-mono">{section.items.length}</span>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                      {section.items.map((item) => {
                        const flatIdx = flatIndexByKey.get(item.key) ?? -1;
                        const isSelected = flatIdx === activeIndex;

                        if (item.kind === 'app') {
                          return (
                            <button
                              key={item.key}
                              ref={(el) => {
                                if (el && flatIdx >= 0) itemRefs.current.set(flatIdx, el);
                              }}
                              type="button"
                              onMouseEnter={() => {
                                if (flatIdx >= 0) setActiveIndex(flatIdx);
                              }}
                              onClick={() => runItem(item)}
                              aria-selected={isSelected}
                              className={`group flex items-start gap-2.5 p-2.5 rounded-xl border text-left transition-all ${
                                isSelected
                                  ? 'border-[var(--imp-color-primary)]/60 bg-[var(--imp-color-primary)]/10 shadow-xs'
                                  : 'border-hair bg-app/75 hover:bg-card hover:border-[var(--imp-color-primary)]/35'
                              }`}
                            >
                              <LauncherAppIcon appId={item.app.app_id} name={item.app.name} />
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center justify-between gap-1">
                                  <span className="text-xs font-semibold text-body truncate">
                                    {item.app.name}
                                  </span>
                                  <ArrowUpRight
                                    className={`h-3 w-3 shrink-0 transition-opacity ${
                                      isSelected
                                        ? 'text-primary opacity-100'
                                        : 'text-muted opacity-0 group-hover:opacity-100'
                                    }`}
                                  />
                                </div>
                                {item.app.description && (
                                  <p className="text-2xs text-muted line-clamp-2 mt-0.5 leading-snug">
                                    {item.app.description}
                                  </p>
                                )}
                              </div>
                            </button>
                          );
                        }

                        const act = item.action;
                        return (
                          <button
                            key={item.key}
                            ref={(el) => {
                              if (el && flatIdx >= 0) itemRefs.current.set(flatIdx, el);
                            }}
                            type="button"
                            onMouseEnter={() => {
                              if (flatIdx >= 0) setActiveIndex(flatIdx);
                            }}
                            onClick={() => runItem(item)}
                            aria-selected={isSelected}
                            className={`group flex items-center gap-2.5 p-2.5 rounded-xl border text-left transition-all ${
                              isSelected
                                ? 'border-[var(--imp-color-primary)]/60 bg-[var(--imp-color-primary)]/10 shadow-xs'
                                : 'border-hair bg-app/75 hover:bg-card hover:border-[var(--imp-color-primary)]/35'
                            }`}
                          >
                            <span className="h-8 w-8 rounded-lg bg-[var(--imp-color-primary)]/12 border border-[var(--imp-color-primary)]/25 inline-flex items-center justify-center shrink-0">
                              <DesktopActionIcon icon={act.icon} resolvedTheme={resolvedTheme} />
                            </span>
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center justify-between gap-1.5">
                                <span className="text-xs font-semibold text-body truncate">
                                  {act.label}
                                </span>
                                {act.shortcut && (
                                  <kbd className="rounded border border-hair bg-panel px-1.5 py-0.5 font-mono text-2xs text-subtle shrink-0">
                                    {act.shortcut}
                                  </kbd>
                                )}
                              </div>
                              <p className="text-2xs text-muted truncate mt-0.5">
                                {act.description}
                              </p>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            )
          ) : filteredStoreCatalog.length === 0 ? (
            <div className="py-10 text-center text-xs text-muted">
              {isRu ? 'В Маркетплейсе ничего не найдено.' : 'Nothing found in the Marketplace.'}
            </div>
          ) : (
            <div className="flex flex-col gap-1.5">
              {filteredStoreCatalog.map((app, idx) => {
                const isInst = installedIds.has(app.app_id.toLowerCase()) || Boolean(app.installed);
                const busy = installingId === app.app_id;
                const isSelected = idx === activeIndex;
                const catLabel = formatLaunchpadCategoryLabel(
                  app.category || app.category_name || 'other',
                  isRu
                );
                return (
                  <div
                    key={app.app_id}
                    ref={(el) => {
                      if (el) itemRefs.current.set(idx, el);
                    }}
                    onMouseEnter={() => setActiveIndex(idx)}
                    className={`flex items-center justify-between gap-2.5 p-2.5 rounded-xl border transition-colors ${
                      isSelected
                        ? 'border-[var(--imp-color-primary)]/60 bg-[var(--imp-color-primary)]/10'
                        : 'border-hair bg-app/75 hover:border-[var(--imp-color-border-strong)]'
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <LauncherAppIcon appId={app.app_id} name={app.display_name || app.name || app.app_id} />
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className="text-xs font-semibold text-body truncate">
                            {app.display_name || app.name || app.app_id}
                          </span>
                          <span className="hidden sm:inline-flex px-1.5 py-0.5 rounded bg-panel border border-hair text-2xs text-subtle shrink-0">
                            {catLabel}
                          </span>
                        </div>
                        {(app.short_description || app.description) && (
                          <div className="text-2xs text-muted truncate mt-0.5">
                            {app.short_description || app.description}
                          </div>
                        )}
                      </div>
                    </div>
                    {isInst ? (
                      <button
                        type="button"
                        onClick={() => handleOpenApp(app.app_id)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-[var(--imp-color-primary)]/35 bg-[var(--imp-color-primary)]/12 text-xs font-medium text-primary hover:bg-[var(--imp-color-primary)]/20 transition-colors shrink-0"
                      >
                        <Check className="h-3 w-3" />
                        <span>{isRu ? 'Открыть' : 'Open'}</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleInstallApp(app)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-hair bg-panel text-xs font-medium text-body hover:border-[var(--imp-color-primary)] hover:text-primary disabled:opacity-50 transition-colors shrink-0"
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

        {/* Footer Keyboard Legend + Quick Links */}
        <div className="px-3.5 py-2 border-t border-hair bg-app/70 flex flex-wrap items-center justify-between gap-2 text-2xs text-muted shrink-0">
          <div className="hidden sm:flex items-center gap-2.5">
            <span className="inline-flex items-center gap-1">
              <kbd className="rounded border border-hair bg-panel px-1 py-0.5 font-mono text-2xs">↑↓</kbd>
              <span>{isRu ? 'выбор' : 'navigate'}</span>
            </span>
            <span className="inline-flex items-center gap-1">
              <kbd className="rounded border border-hair bg-panel px-1 py-0.5 font-mono text-2xs">↵</kbd>
              <span>{isRu ? 'открыть' : 'open'}</span>
            </span>
            <span className="inline-flex items-center gap-1">
              <kbd className="rounded border border-hair bg-panel px-1 py-0.5 font-mono text-2xs">Tab</kbd>
              <span>{isRu ? 'вкладка' : 'switch tab'}</span>
            </span>
            <span className="inline-flex items-center gap-1">
              <kbd className="rounded border border-hair bg-panel px-1 py-0.5 font-mono text-2xs">Esc</kbd>
              <span>{isRu ? 'закрыть' : 'close'}</span>
            </span>
          </div>
          <div className="flex items-center gap-3 ml-auto text-xs">
            <button
              type="button"
              onClick={() => {
                closeLauncher();
                setActiveNav('apps');
              }}
              className="inline-flex items-center gap-1 text-primary hover:underline font-medium"
            >
              <ShoppingBag className="h-3 w-3" />
              <span>{isRu ? 'Весь Маркетплейс' : 'The whole Marketplace'}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                closeLauncher();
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
