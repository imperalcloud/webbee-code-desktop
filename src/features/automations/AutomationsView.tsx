import React, { useCallback, useEffect, useState } from 'react';
import { Clock, Pause, Play, RefreshCw, Trash2, MessageSquare } from 'lucide-react';
import { api } from '../../lib/api';
import { invokeCommand, isTauriRuntime } from '../../lib/bridge';
import { UiAlert, UiBadge, UiEmpty, formatIsoShort, isPreviewRuntime, useI18n } from '../../lib/ui-helpers';
import type { AutomationItem } from '../../types';

interface AutomationsViewProps {
  onOpenConversation?: () => void;
}

function parseAutomationsPayload(raw: unknown): AutomationItem[] {
  if (Array.isArray(raw)) return raw as AutomationItem[];
  if (raw && typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    if (Array.isArray(obj.automations)) return obj.automations as AutomationItem[];
    if (Array.isArray(obj.items)) return obj.items as AutomationItem[];
    if (Array.isArray(obj.data)) return obj.data as AutomationItem[];
  }
  return [];
}

export const AutomationsView: React.FC<AutomationsViewProps> = ({ onOpenConversation }) => {
  const { t, locale } = useI18n();
  const [items, setItems] = useState<AutomationItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [statusNote, setStatusNote] = useState<{ kind: 'info' | 'warning' | 'error'; text: string } | null>(null);

  const fetchAutomations = useCallback(async () => {
    if (isPreviewRuntime()) {
      setItems([]);
      setStatusNote(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    setStatusNote(null);
    try {
      const raw = isTauriRuntime()
        ? await invokeCommand<unknown>('list_automations')
        : await api.listAutomations();
      const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null;
      if (obj && obj.ok === false && typeof obj.error === 'string') {
        setItems([]);
        setStatusNote({
          kind: 'warning',
          text:
            locale === 'ru'
              ? `Сервис недоступен (${obj.error}). Подключитесь к Imperal Cloud для управления автоматизациями.`
              : `Service unavailable (${obj.error}). Connect to Imperal Cloud to manage automations.`,
        });
      } else {
        setItems(parseAutomationsPayload(raw));
      }
    } catch (err) {
      setItems([]);
      setStatusNote({
        kind: 'error',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setLoading(false);
    }
  }, [locale]);

  useEffect(() => {
    void fetchAutomations();
  }, [fetchAutomations]);

  const handleTogglePause = async (item: AutomationItem) => {
    const isPaused = item.status === 'paused';
    setBusyId(item.id);
    setStatusNote(null);
    try {
      if (isTauriRuntime()) {
        await invokeCommand(isPaused ? 'resume_automation' : 'pause_automation', {
          automation_id: item.id,
        });
      } else if (isPaused) {
        await api.resumeAutomation(item.id);
      } else {
        await api.pauseAutomation(item.id);
      }
      setItems((prev) =>
        prev.map((a) =>
          a.id === item.id ? { ...a, status: isPaused ? 'active' : 'paused' } : a
        )
      );
    } catch (err) {
      setStatusNote({
        kind: 'error',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (id: string) => {
    setBusyId(id);
    setStatusNote(null);
    try {
      if (isTauriRuntime()) {
        await invokeCommand('delete_automation', { automation_id: id });
      } else {
        await api.deleteAutomation(id);
      }
      setItems((prev) => prev.filter((a) => a.id !== id));
      setConfirmDeleteId(null);
    } catch (err) {
      setStatusNote({
        kind: 'error',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="h-full w-full overflow-y-auto bg-app p-4 md:p-6">
      <div className="max-w-5xl mx-auto flex flex-col gap-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-lg font-semibold text-body flex items-center gap-2">
              <Clock className="h-4 w-4 text-primary" />
              <span>{t('auto.title')}</span>
            </h1>
            <p className="text-xs text-muted mt-0.5">{t('auto.subtitle')}</p>
          </div>

          <div className="flex items-center gap-2">
            {onOpenConversation && (
              <button
                type="button"
                onClick={onOpenConversation}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary text-[var(--imp-color-text-on-primary)] text-xs font-semibold hover:opacity-90 transition-opacity"
              >
                <MessageSquare className="h-3.5 w-3.5" />
                <span>{t('auto.create_hint')}</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => void fetchAutomations()}
              disabled={loading}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-hair bg-panel text-xs text-muted hover:text-body transition-colors disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>{t('chat.refresh')}</span>
            </button>
          </div>
        </div>

        <UiAlert
          variant="info"
          message={
            locale === 'ru'
              ? 'Создание и настройка триггеров новых автоматизаций выполняются через Разговор с Webbee - здесь доступны просмотр, пауза, возобновление и удаление.'
              : 'New automations are created via Conversation with Webbee - here you can inspect, pause, resume, and remove rules.'
          }
        />

        {statusNote && <UiAlert variant={statusNote.kind} message={statusNote.text} />}

        {items.length === 0 ? (
          <UiEmpty title={t('auto.empty_title')} description={t('auto.empty_desc')} />
        ) : (
          <div className="grid grid-cols-1 gap-3">
            {items.map((item) => {
              const isPaused = item.status === 'paused';
              const isBusy = busyId === item.id;
              return (
                <div
                  key={item.id}
                  className="rounded-xl border border-hair bg-panel p-4 flex flex-col gap-3"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2 mb-1.5">
                        <UiBadge
                          label={isPaused ? t('auto.paused') : t('auto.active')}
                          variant={isPaused ? 'warning' : 'success'}
                        />
                        <code className="text-[11px] font-mono text-muted">{item.id}</code>
                        {item.updated_at && (
                          <span className="text-[11px] text-subtle">
                            {formatIsoShort(item.updated_at)}
                          </span>
                        )}
                      </div>
                      <p className="text-sm font-medium text-body leading-snug break-words">
                        {item.prompt}
                      </p>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleTogglePause(item)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-hair bg-app text-xs font-medium text-body hover:border-[var(--imp-color-primary)] transition-colors disabled:opacity-50"
                      >
                        {isPaused ? (
                          <>
                            <Play className="h-3.5 w-3.5 text-primary" />
                            <span>{t('auto.resume')}</span>
                          </>
                        ) : (
                          <>
                            <Pause className="h-3.5 w-3.5 text-primary" />
                            <span>{t('auto.pause')}</span>
                          </>
                        )}
                      </button>

                      {confirmDeleteId === item.id ? (
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleDelete(item.id)}
                            className="px-2.5 py-1.5 rounded-lg bg-[var(--imp-color-danger)] text-[var(--imp-color-text-on-primary)] text-xs font-semibold hover:opacity-90 disabled:opacity-50"
                          >
                            {t('auto.delete')}
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => setConfirmDeleteId(null)}
                            className="px-2.5 py-1.5 rounded-lg border border-hair bg-app text-xs text-muted hover:text-body"
                          >
                            {locale === 'ru' ? 'Отмена' : 'Cancel'}
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => setConfirmDeleteId(item.id)}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-hair bg-app text-xs text-muted hover:text-[var(--imp-color-danger)] transition-colors disabled:opacity-50"
                          title={t('auto.delete')}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-4 text-[11px] text-muted border-t border-hair pt-2.5">
                    {typeof item.cooldown_seconds === 'number' && (
                      <span>
                        {t('auto.cooldown')}: <strong className="font-mono text-body">{item.cooldown_seconds}s</strong>
                      </span>
                    )}
                    {typeof item.max_per_hour === 'number' && (
                      <span>
                        {t('auto.max_hour')}: <strong className="font-mono text-body">{item.max_per_hour}</strong>
                      </span>
                    )}
                    {item.notify_mode && (
                      <span>
                        {t('auto.notify')}: <strong className="font-mono text-body">{item.notify_mode}</strong>
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
