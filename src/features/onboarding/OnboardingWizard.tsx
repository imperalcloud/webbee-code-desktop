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
import { useI18n } from '../../lib/ui-helpers';
import type { DesktopEnabledModules, DesktopSettings } from '../../types';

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
  const { locale } = useI18n();
  const isRu = locale === 'ru';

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
      label: isRu ? 'Разговоры и Webbee Code' : 'Conversations & Webbee Code',
      desc: isRu
        ? 'Единое пространство: чат, голос, файлы, сессии агентов и работа в папках'
        : 'Unified workspace: chat, voice, files, agent sessions & local folder coding',
      icon: <MessageSquare className="h-4 w-4 text-primary" />,
      locked: true,
    },
    {
      key: 'coworking',
      label: isRu ? 'Коворкинг и шаринг' : 'Coworking & Sharing',
      desc: isRu
        ? 'Команда, общие проекты, права доступа и роли'
        : 'Team workspaces, shared projects, permissions & roles',
      icon: <Users className="h-4 w-4 text-primary" />,
    },
    {
      key: 'apps',
      label: isRu ? 'Приложения и Маркетплейс' : 'Apps & Marketplace',
      desc: isRu ? 'Установленные расширения и каталог (Start / ⌘K)' : 'Installed extensions & catalog (Start / ⌘K)',
      icon: <ShoppingBag className="h-4 w-4 text-primary" />,
    },
    {
      key: 'agents',
      label: isRu ? 'Агенты' : 'Agents',
      desc: isRu ? 'Доски, связи и живой флот агентов' : 'Boards, links & live agent fleet',
      icon: <Bot className="h-4 w-4 text-primary" />,
    },
    {
      key: 'automations',
      label: isRu ? 'Автоматизации' : 'Automations',
      desc: isRu ? 'Фоновые сценарии и триггеры' : 'Background triggers & workflows',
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
      aria-label={isRu ? 'Настройка Webbee Desktop' : 'Configure Webbee Desktop'}
    >
      <div className="w-full max-w-2xl max-h-[90vh] flex flex-col rounded-2xl border border-hair bg-panel shadow-2xl overflow-hidden">
        <div className="px-5 py-4 border-b border-hair flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="h-9 w-9 rounded-xl bg-[var(--imp-color-primary)]/15 border border-[var(--imp-color-primary)]/35 flex items-center justify-center text-primary shrink-0">
              <Sparkles className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-body truncate">
                {isRu ? 'Настройте пространство Webbee Desktop' : 'Choose what you need in Webbee Desktop'}
              </h2>
              <p className="text-xs text-muted truncate">
                {isRu
                  ? 'Отключённые разделы не загружаются и не загромождают интерфейс - их всегда можно вернуть в настройках.'
                  : 'Disabled sections are not loaded and stay out of your way - you can change this anytime in Settings.'}
              </p>
            </div>
          </div>
          {!isFirstRun && onClose && (
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg text-muted hover:text-body hover:bg-card transition-colors"
              aria-label={isRu ? 'Закрыть' : 'Close'}
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>

        <div className="flex-1 overflow-y-auto p-5 flex flex-col gap-5">
          {/* Presets */}
          <div>
            <div className="text-[11px] font-semibold uppercase tracking-wider text-subtle mb-2">
              {isRu ? 'Быстрый выбор профиля' : 'Quick profile'}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              {(
                [
                  {
                    id: 'chat_only',
                    title: isRu ? 'Минимальный' : 'Minimal',
                    desc: isRu ? 'Разговоры и Приложения — ничего лишнего' : 'Conversations & Apps — ultra-clean setup',
                  },
                                    {
                    id: 'focused',
                    title: isRu ? 'С агентами' : 'With Agents',
                    desc: isRu
                      ? 'Разговоры, Коворкинг, Приложения и Агенты'
                      : 'Conversations, Coworking, Apps & Agents',
                  },
                  {
                    id: 'full',
                    title: isRu ? 'Всё включено' : 'Full Cloud OS',
                    desc: isRu
                      ? 'Разговоры, Коворкинг, Приложения, Агенты и Автоматизации'
                      : 'Conversations, Coworking, Apps, Agents & Automations',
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
                        ? 'border-[var(--imp-color-primary)] bg-[var(--imp-color-primary)]/12'
                        : 'border-hair bg-app hover:border-default'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-body">{preset.title}</span>
                      {selected && <Check className="h-3.5 w-3.5 text-primary shrink-0" />}
                    </div>
                    <p className="text-[11px] text-muted mt-1 leading-relaxed">{preset.desc}</p>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Individual Modules */}
          <div>
            <div className="text-[11px] font-semibold uppercase tracking-wider text-subtle mb-2">
              {isRu ? 'Модули приложения' : 'Workspace modules'}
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
                        ? 'border-[var(--imp-color-primary)]/45 bg-app'
                        : 'border-hair bg-app/50 opacity-75 hover:opacity-100'
                    } ${item.locked ? 'cursor-default' : 'cursor-pointer'}`}
                  >
                    <div className="flex items-start gap-2.5 min-w-0">
                      <div className="mt-0.5 shrink-0">{item.icon}</div>
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-body truncate">{item.label}</div>
                        <div className="text-[11px] text-muted truncate mt-0.5">{item.desc}</div>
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
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-hair">
            <div>
              <label className="text-[11px] font-semibold text-muted block mb-1.5">
                {isRu ? 'Язык интерфейса' : 'Language'}
              </label>
              <select
                value={language}
                onChange={(e) => setLanguage(e.target.value as DesktopSettings['language'])}
                className="w-full rounded-lg border border-hair bg-app px-3 py-2 text-xs text-body focus:outline-none focus:border-[var(--imp-color-primary)]"
              >
                <option value="en">English</option>
                <option value="ru">Русский</option>
                <option value="auto">{isRu ? 'Авто (система)' : 'Auto (System)'}</option>
              </select>
            </div>
            <div>
              <label className="text-[11px] font-semibold text-muted block mb-1.5">
                {isRu ? 'Тема оформления' : 'Theme'}
              </label>
              <select
                value={theme}
                onChange={(e) => setTheme(e.target.value as DesktopSettings['theme'])}
                className="w-full rounded-lg border border-hair bg-app px-3 py-2 text-xs text-body focus:outline-none focus:border-[var(--imp-color-primary)]"
              >
                <option value="system">{isRu ? 'Системная' : 'System'}</option>
                <option value="dark">{isRu ? 'Тёмная' : 'Dark'}</option>
                <option value="light">{isRu ? 'Светлая' : 'Light'}</option>
              </select>
            </div>
          </div>
        </div>

        <div className="px-5 py-3.5 border-t border-hair bg-app/70 flex items-center justify-between gap-3 shrink-0">
          <span className="text-[11px] text-muted">
            {isRu
              ? `Активно модулей: ${VISIBLE_MODULE_KEYS.filter((k) => modules[k]).length} из ${VISIBLE_MODULE_KEYS.length}`
              : `${VISIBLE_MODULE_KEYS.filter((k) => modules[k]).length} of ${VISIBLE_MODULE_KEYS.length} modules active`}
          </span>
          <div className="flex items-center gap-2">
            {isFirstRun && (
              <button
                type="button"
                disabled={saving}
                onClick={() => void onComplete({ ...DEFAULT_ENABLED_MODULES }, { onboarding_completed: true })}
                className="px-3 py-2 rounded-xl border border-hair bg-panel text-xs font-medium text-muted hover:text-body transition-colors"
              >
                {isRu ? 'Пропустить' : 'Skip'}
              </button>
            )}
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleFinish()}
              data-testid="onboarding-finish-btn"
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-primary text-[var(--imp-color-text-on-primary)] text-xs font-semibold hover:opacity-90 disabled:opacity-50 transition-opacity"
            >
              <Check className="h-3.5 w-3.5" />
              <span>{saving ? (isRu ? 'Сохранение...' : 'Saving...') : isRu ? 'Готово' : 'Start using Webbee'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
