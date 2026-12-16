import React, { useMemo, useState } from 'react';
import {
  Bot,
  Check,
  Clock,
  MessageSquare,
  ShoppingBag,
  Sparkles,
  Users,
  X,
} from 'lucide-react';
import type { DesktopEnabledModules, DesktopSettings } from '@imperal/ui-kit/work';
import { LOCALES, tx } from '../../lib/i18n';
import { Select } from '@imperal/ui-kit/controls';

export interface OnboardingWizardProps {
  settings: DesktopSettings;
  onComplete: (nextModules: DesktopEnabledModules, patch?: Partial<DesktopSettings>) => Promise<void> | void;
  onClose?: () => void;
  isFirstRun?: boolean;
}

export const DEFAULT_ENABLED_MODULES: DesktopEnabledModules = {
  conversations: true,
  code: false,
  dev: false,
  agents: true,
  ops: false,
  coworking: true,
  apps: true,
  automations: true,
};

type PresetId = 'chat_only' | 'focused' | 'full';

const PRESETS: Record<PresetId, DesktopEnabledModules> = {
  chat_only: {
    conversations: true,
    code: false,
    dev: false,
    agents: false,
    ops: false,
    coworking: false,
    apps: true,
    automations: false,
  },
  focused: {
    conversations: true,
    code: false,
    dev: false,
    agents: true,
    ops: false,
    coworking: true,
    apps: true,
    automations: false,
  },
  full: { ...DEFAULT_ENABLED_MODULES },
};

const VISIBLE_MODULE_KEYS: Array<keyof DesktopEnabledModules> = [
  'conversations',
  'coworking',
  'apps',
  'agents',
  'automations',
];

export const OnboardingWizard: React.FC<OnboardingWizardProps> = ({
  settings,
  onComplete,
  onClose,
  isFirstRun = false,
}) => {
  const [modules, setModules] = useState<DesktopEnabledModules>(() => ({
    ...DEFAULT_ENABLED_MODULES,
    ...(settings.enabled_modules || {}),
    conversations: true,
    code: false,
    dev: false,
    ops: false,
    coworking:
      settings.coworking_module_migrated_v1 === false
        ? true
        : settings.enabled_modules?.coworking !== false,
  }));
  const [language, setLanguage] = useState<DesktopSettings['language']>(settings.language || 'en');
  const [theme, setTheme] = useState<DesktopSettings['theme']>(settings.theme || 'system');
  const [saving, setSaving] = useState(false);

  const activePreset = useMemo<PresetId | 'custom'>(() => {
    for (const id of ['chat_only', 'focused', 'full'] as const) {
      const p = PRESETS[id];
      const match = VISIBLE_MODULE_KEYS.every((k) => modules[k] === p[k]);
      if (match) return id;
    }
    return 'custom';
  }, [modules]);

  const moduleList: Array<{
    key: keyof DesktopEnabledModules;
    label: string;
    desc: string;
    icon: React.ReactNode;
    locked?: boolean;
  }> = [
    {
      key: 'conversations',
      label: tx('onboardingWizard.conversations_webbee_code'),
      desc: tx('onboardingWizard.unified_workspace_chat_voice_files'),
      icon: <MessageSquare className="h-4 w-4 text-primary" />,
      locked: true,
    },
    {
      key: 'coworking',
      label: tx('onboardingWizard.coworking_sharing'),
      desc: tx('onboardingWizard.team_workspaces_shared_projects_permissions'),
      icon: <Users className="h-4 w-4 text-primary" />,
    },
    {
      key: 'apps',
      label: tx('onboardingWizard.apps_marketplace'),
      desc: tx('onboardingWizard.installed_extensions_catalog_start_k'),
      icon: <ShoppingBag className="h-4 w-4 text-primary" />,
    },
    {
      key: 'agents',
      label: tx('onboardingWizard.agents'),
      desc: tx('onboardingWizard.boards_links_live_agent_fleet'),
      icon: <Bot className="h-4 w-4 text-primary" />,
    },
    {
      key: 'automations',
      label: tx('onboardingWizard.automations'),
      desc: tx('onboardingWizard.background_triggers_workflows'),
      icon: <Clock className="h-4 w-4 text-primary" />,
    },
  ];

  const handleFinish = async () => {
    setSaving(true);
    try {
      const normalizedModules: DesktopEnabledModules = {
        ...modules,
        conversations: true,
        code: false,
        dev: false,
        ops: false,
        coworking: Boolean(modules.coworking),
      };
      await onComplete(normalizedModules, {
        onboarding_completed: true,
        coworking_module_migrated_v1: true,
        enabled_modules: normalizedModules,
        language,
        theme,
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      data-testid="onboarding-wizard"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 backdrop-blur-sm p-4"
      role="dialog"
      aria-modal="true"
      aria-label={tx('onboardingWizard.configure_webbee_desktop')}
    >
      <div className="w-full max-w-2xl max-h-[90vh] flex flex-col surface-overlay border overflow-hidden">
        <div className="px-5 py-4 border-b divide-hairline flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="h-9 w-9 rounded-xl bg-primary/15 border border-primary/35 flex items-center justify-center text-primary shrink-0">
              <Sparkles className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-body truncate">
                {tx('onboardingWizard.choose_what_you_need_in')}
              </h2>
              <p className="text-xs text-muted truncate">
                {tx('onboardingWizard.disabled_sections_are_not_loaded')}
              </p>
            </div>
          </div>
          {!isFirstRun && onClose && (
            <button
              type="button"
              onClick={onClose}
              data-size="xs" className="button-ghost icon-btn"
              aria-label={tx('onboardingWizard.close')}
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>

        <div className="flex-1 overflow-y-auto p-5 flex flex-col gap-5">
          {/* Presets */}
          <div>
            <div className="text-xs font-semibold uppercase tracking-wider text-subtle mb-2">
              {tx('onboardingWizard.quick_profile')}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              {(
                [
                  {
                    id: 'chat_only',
                    title: tx('onboardingWizard.minimal'),
                    desc: tx('onboardingWizard.conversations_apps_ultra_clean_setup'),
                  },
                                    {
                    id: 'focused',
                    title: tx('onboardingWizard.with_agents'),
                    desc: tx('onboardingWizard.conversations_coworking_apps_agents'),
                  },
                  {
                    id: 'full',
                    title: tx('onboardingWizard.full_cloud_os'),
                    desc: tx('onboardingWizard.conversations_coworking_apps_agents_automations'),
                  },
                ] as const
              ).map((preset) => {
                const selected = activePreset === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => setModules({ ...PRESETS[preset.id] })}
                    className={`p-3 rounded-xl border text-left transition-colors ${
 selected
 ? 'state-selected'
 : 'border-hair bg-app hover:border-default'
 }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-body">{preset.title}</span>
                      {selected && <Check className="h-3.5 w-3.5 text-primary shrink-0" />}
                    </div>
                    <p className="text-xs text-muted mt-1 leading-relaxed">{preset.desc}</p>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Individual Modules */}
          <div>
            <div className="text-xs font-semibold uppercase tracking-wider text-subtle mb-2">
              {tx('onboardingWizard.workspace_modules')}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {moduleList.map((item) => {
                const checked = modules[item.key];
                return (
                  <button
                    key={item.key}
                    type="button"
                    disabled={item.locked}
                    onClick={() =>
                      setModules((prev) => ({
                        ...prev,
                        [item.key]: !prev[item.key],
                      }))
                    }
                    className={`flex items-center justify-between gap-3 p-3 rounded-xl border text-left transition-colors ${
 checked
 ? 'border-primary/45 bg-app'
 : 'border-hair bg-app/50 opacity-75 hover:opacity-100'
 } ${item.locked ? 'cursor-default' : 'cursor-pointer'}`}
                  >
                    <div className="flex items-start gap-2.5 min-w-0">
                      <div className="mt-0.5 shrink-0">{item.icon}</div>
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-body truncate">{item.label}</div>
                        <div className="text-xs text-muted truncate mt-0.5">{item.desc}</div>
                      </div>
                    </div>
                    <span
                      className={`h-5 w-9 rounded-full p-0.5 transition-colors shrink-0 flex items-center ${
 checked ? 'bg-primary justify-end' : 'bg-card border border-hair justify-start'
 }`}
                    >
                      <span className="h-3.5 w-3.5 rounded-full bg-white shadow-xs" />
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Theme & Language */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t divide-hairline">
            <div>
              <label className="text-xs font-semibold text-muted block mb-1.5">
                {tx('onboardingWizard.language')}
              </label>
              <Select
                value={language}
                onChange={(e) => setLanguage(e.target.value as DesktopSettings['language'])}
                size="sm" className="w-full"
              >
                {/* every language there is a file for in src/locales */}
                {LOCALES.map((l) => (
                  <option key={l.code} value={l.code}>
                    {l.name}
                  </option>
                ))}
                <option value="auto">{tx('onboardingWizard.auto_system')}</option>
              </Select>
            </div>
            <div>
              <label className="text-xs font-semibold text-muted block mb-1.5">
                {tx('onboardingWizard.theme')}
              </label>
              <Select
                value={theme}
                onChange={(e) => setTheme(e.target.value as DesktopSettings['theme'])}
                size="sm" className="w-full"
              >
                <option value="system">{tx('onboardingWizard.system')}</option>
                <option value="dark">{tx('onboardingWizard.dark')}</option>
                <option value="light">{tx('onboardingWizard.light')}</option>
              </Select>
            </div>
          </div>
        </div>

        <div className="px-5 py-3.5 border-t border-hair bg-app/70 flex items-center justify-between gap-3 shrink-0">
          <span className="text-xs text-muted">
            {tx('onboardingWizard.of_modules_active', { p: VISIBLE_MODULE_KEYS.filter((k) => modules[k]).length, VISIBLE_MODULE_KEYSCount: VISIBLE_MODULE_KEYS.length })}
          </span>
          <div className="flex items-center gap-2">
            {isFirstRun && (
              <button
                type="button"
                disabled={saving}
                onClick={() => void onComplete({ ...DEFAULT_ENABLED_MODULES }, { onboarding_completed: true })}
                className="button-base button-secondary text-sm"
              >
                {tx('onboardingWizard.skip')}
              </button>
            )}
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleFinish()}
              data-testid="onboarding-finish-btn"
              className="button-base button-primary border text-sm transition-opacity"
            >
              <Check className="h-3.5 w-3.5" />
              <span>{saving ? (tx('onboardingWizard.saving')) : tx('onboardingWizard.start_using_webbee')}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
