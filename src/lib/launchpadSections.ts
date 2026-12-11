import type { ExtensionApp, InstalledExtensionItem } from '../types';

export type LaunchpadTab = 'my_apps' | 'store';

export interface LaunchpadDesktopAction {
  id: string;
  label: string;
  description: string;
  shortcut?: string;
  icon:
    | 'chat'
    | 'coworking'
    | 'agents'
    | 'apps'
    | 'automations'
    | 'billing'
    | 'settings'
    | 'new_chat'
    | 'theme'
    | 'panel';
  keywords?: string[];
  onRun: () => void;
}

export type LaunchpadItem =
  | {
      kind: 'app';
      key: string;
      app: InstalledExtensionItem;
      categoryKey: string;
      categoryLabel: string;
    }
  | {
      kind: 'system';
      key: string;
      action: LaunchpadDesktopAction;
      categoryKey: 'system';
      categoryLabel: string;
    };

export interface LaunchpadSection {
  id: string;
  title: string;
  kind: 'category' | 'other' | 'system';
  items: LaunchpadItem[];
}

export interface LaunchpadCategoryPill {
  id: string;
  label: string;
  count: number;
}

const CANONICAL_CATEGORY_ORDER: readonly string[] = [
  'ai',
  'productivity',
  'communication',
  'development',
  'developer',
  'devops',
  'cloud',
  'infrastructure',
  'analytics',
  'marketing',
  'seo',
  'finance',
  'commerce',
  'security',
  'storage',
  'media',
  'web',
  'utilities',
];

const CATEGORY_LABELS: Record<string, { en: string; ru: string }> = {
  ai: { en: 'AI & Agents', ru: 'AI и агенты' },
  productivity: { en: 'Productivity', ru: 'Продуктивность' },
  communication: { en: 'Communication', ru: 'Коммуникации' },
  development: { en: 'Development', ru: 'Разработка' },
  developer: { en: 'Developer', ru: 'Разработчикам' },
  devops: { en: 'DevOps', ru: 'DevOps' },
  cloud: { en: 'Cloud', ru: 'Облако' },
  infrastructure: { en: 'Infrastructure', ru: 'Инфраструктура' },
  analytics: { en: 'Analytics', ru: 'Аналитика' },
  marketing: { en: 'Marketing', ru: 'Маркетинг' },
  seo: { en: 'SEO', ru: 'SEO' },
  finance: { en: 'Finance', ru: 'Финансы' },
  commerce: { en: 'Commerce', ru: 'Коммерция' },
  security: { en: 'Security', ru: 'Безопасность' },
  storage: { en: 'Storage', ru: 'Хранилище' },
  media: { en: 'Media', ru: 'Медиа' },
  web: { en: 'Web & CMS', ru: 'Веб и CMS' },
  utilities: { en: 'Utilities', ru: 'Утилиты' },
  other: { en: 'Other', ru: 'Другое' },
  system: { en: 'System & Desktop', ru: 'Система и Desktop' },
};

export function normalizeLaunchpadCategory(raw?: string | null): string {
  const cleaned = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, '-');
  if (!cleaned || cleaned === 'uncategorized' || cleaned === 'uncategorised' || cleaned === 'general') {
    return 'other';
  }
  return cleaned;
}

export function formatLaunchpadCategoryLabel(categoryKey: string, isRu: boolean): string {
  const key = normalizeLaunchpadCategory(categoryKey);
  const known = CATEGORY_LABELS[key];
  if (known) return isRu ? known.ru : known.en;
  return key
    .split('-')
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

function compareCategoryKeys(a: string, b: string): number {
  const ia = CANONICAL_CATEGORY_ORDER.indexOf(a);
  const ib = CANONICAL_CATEGORY_ORDER.indexOf(b);
  if (ia !== -1 && ib !== -1) return ia - ib;
  if (ia !== -1) return -1;
  if (ib !== -1) return 1;
  return a.localeCompare(b);
}

/**
 * Mirrors Imperal Panel's `launchpad-sections.ts` (`buildSections`):
 * 1. Categorised installed apps in stable category order
 * 2. Uncategorised apps ("Other")
 * 3. System apps & Desktop workspace commands ("System & Desktop")
 */
export function buildLaunchpadSections(
  installedApps: InstalledExtensionItem[],
  desktopActions: LaunchpadDesktopAction[],
  opts: {
    query?: string;
    categoryFilter?: string;
    isRu: boolean;
  }
): LaunchpadSection[] {
  const q = (opts.query || '').trim().toLowerCase();
  const catFilter = opts.categoryFilter && opts.categoryFilter !== 'all' ? opts.categoryFilter : null;

  const grouped = new Map<string, LaunchpadItem[]>();
  const otherItems: LaunchpadItem[] = [];
  const systemItems: LaunchpadItem[] = [];

  for (const app of installedApps) {
    const rawCat = normalizeLaunchpadCategory(app.category);
    const isSystemApp = app.is_system === true || rawCat === 'system';
    const catKey = isSystemApp ? 'system' : rawCat;
    const catLabel = formatLaunchpadCategoryLabel(catKey, opts.isRu);

    if (catFilter && catKey !== catFilter) continue;
    if (q) {
      const hay = `${app.name} ${app.app_id} ${app.description || ''} ${catLabel}`.toLowerCase();
      if (!hay.includes(q)) continue;
    }

    const item: LaunchpadItem = {
      kind: 'app',
      key: `app:${app.app_id}`,
      app,
      categoryKey: catKey,
      categoryLabel: catLabel,
    };

    if (isSystemApp) {
      systemItems.push(item);
    } else if (catKey === 'other') {
      otherItems.push(item);
    } else {
      const list = grouped.get(catKey) || [];
      list.push(item);
      grouped.set(catKey, list);
    }
  }

  // Add Desktop workspace quick actions into the System section
  if (!catFilter || catFilter === 'system') {
    const systemLabel = formatLaunchpadCategoryLabel('system', opts.isRu);
    for (const action of desktopActions) {
      if (q) {
        const hay = `${action.label} ${action.description} ${action.shortcut || ''} ${(action.keywords || []).join(' ')} ${systemLabel}`.toLowerCase();
        if (!hay.includes(q)) continue;
      }
      systemItems.push({
        kind: 'system',
        key: `sys:${action.id}`,
        action,
        categoryKey: 'system',
        categoryLabel: systemLabel,
      });
    }
  }

  const sections: LaunchpadSection[] = [];
  const sortedCategories = Array.from(grouped.keys()).sort(compareCategoryKeys);

  for (const catKey of sortedCategories) {
    const items = grouped.get(catKey) || [];
    if (items.length === 0) continue;
    items.sort((a, b) => {
      const nameA = a.kind === 'app' ? a.app.name : a.action.label;
      const nameB = b.kind === 'app' ? b.app.name : b.action.label;
      return nameA.localeCompare(nameB);
    });
    sections.push({
      id: `cat:${catKey}`,
      title: formatLaunchpadCategoryLabel(catKey, opts.isRu),
      kind: 'category',
      items,
    });
  }

  if (otherItems.length > 0) {
    otherItems.sort((a, b) => {
      const nameA = a.kind === 'app' ? a.app.name : a.action.label;
      const nameB = b.kind === 'app' ? b.app.name : b.action.label;
      return nameA.localeCompare(nameB);
    });
    sections.push({
      id: 'cat:other',
      title: formatLaunchpadCategoryLabel('other', opts.isRu),
      kind: 'other',
      items: otherItems,
    });
  }

  if (systemItems.length > 0) {
    sections.push({
      id: 'cat:system',
      title: formatLaunchpadCategoryLabel('system', opts.isRu),
      kind: 'system',
      items: systemItems,
    });
  }

  return sections;
}

/**
 * Flattens all sections into a single ordered item list for continuous
 * ArrowUp / ArrowDown / Enter keyboard cursor navigation.
 */
export function flattenLaunchpadSections(sections: LaunchpadSection[]): LaunchpadItem[] {
  const flat: LaunchpadItem[] = [];
  for (const section of sections) {
    for (const item of section.items) {
      flat.push(item);
    }
  }
  return flat;
}

export function buildMyAppsCategoryPills(
  installedApps: InstalledExtensionItem[],
  desktopActionsCount: number,
  isRu: boolean
): LaunchpadCategoryPill[] {
  const counts = new Map<string, number>();
  for (const app of installedApps) {
    const rawCat = normalizeLaunchpadCategory(app.category);
    const catKey = app.is_system === true ? 'system' : rawCat;
    counts.set(catKey, (counts.get(catKey) || 0) + 1);
  }
  if (desktopActionsCount > 0) {
    counts.set('system', (counts.get('system') || 0) + desktopActionsCount);
  }

  const pills: LaunchpadCategoryPill[] = [
    {
      id: 'all',
      label: isRu ? 'Все' : 'All',
      count: installedApps.length + desktopActionsCount,
    },
  ];

  const regularCats = Array.from(counts.keys())
    .filter((k) => k !== 'other' && k !== 'system')
    .sort(compareCategoryKeys);

  for (const key of regularCats) {
    pills.push({
      id: key,
      label: formatLaunchpadCategoryLabel(key, isRu),
      count: counts.get(key) || 0,
    });
  }

  if (counts.has('other')) {
    pills.push({
      id: 'other',
      label: formatLaunchpadCategoryLabel('other', isRu),
      count: counts.get('other') || 0,
    });
  }

  if (counts.has('system')) {
    pills.push({
      id: 'system',
      label: formatLaunchpadCategoryLabel('system', isRu),
      count: counts.get('system') || 0,
    });
  }

  return pills;
}

export function buildStoreCategoryPills(
  catalog: ExtensionApp[],
  isRu: boolean
): LaunchpadCategoryPill[] {
  const counts = new Map<string, number>();
  for (const app of catalog) {
    const key = normalizeLaunchpadCategory(app.category || app.category_name);
    counts.set(key, (counts.get(key) || 0) + 1);
  }

  const pills: LaunchpadCategoryPill[] = [
    {
      id: 'all',
      label: isRu ? 'Все' : 'All',
      count: catalog.length,
    },
  ];

  const regularCats = Array.from(counts.keys())
    .filter((k) => k !== 'other')
    .sort(compareCategoryKeys);

  for (const key of regularCats) {
    pills.push({
      id: key,
      label: formatLaunchpadCategoryLabel(key, isRu),
      count: counts.get(key) || 0,
    });
  }

  if (counts.has('other')) {
    pills.push({
      id: 'other',
      label: formatLaunchpadCategoryLabel('other', isRu),
      count: counts.get('other') || 0,
    });
  }

  return pills;
}
