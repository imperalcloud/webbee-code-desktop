import { api } from './api';
import { invokeCommand, isTauriRuntime } from './bridge';
import type { InstalledExtensionItem } from '@imperal/ui-kit/work';
import type { StartLauncherSource } from '@imperal/ui-kit/shell';

/** The user's installed apps - the one load the Start launcher and the rail's pins share (GET /v1/me/extensions,
 * through the desktop's own command when it runs in Tauri). */
export async function fetchInstalledExtensions(): Promise<InstalledExtensionItem[]> {
  const raw = await (isTauriRuntime()
    ? invokeCommand<unknown>('list_installed_extensions').catch(() => api.getInstalledExtensions())
    : api.getInstalledExtensions()
  ).catch(() => []);
  return parseInstalled(raw);
}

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

/** the Start launcher's data on this desktop: installed apps through its own command, the store and installs from
 *  the gateway */
export const desktopLauncherSource: StartLauncherSource = {
  loadInstalled: fetchInstalledExtensions,
  loadStorePage: (page, perPage) => api.getMarketplaceAppsPage({ page, per_page: perPage, sort: 'installs' }),
  install: (appId) => api.installExtension(appId),
};
