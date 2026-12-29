import React, { useCallback, useEffect, useState } from 'react';
import { Clock, Pause, Play, RefreshCw, Trash2, MessageSquare } from 'lucide-react';
import { api } from '../../lib/api';
import { invokeCommand, isTauriRuntime } from '../../lib/bridge';
import { UiAlert, UiBadge, UiEmpty, formatIsoShort, isPreviewRuntime, useI18n } from '../../lib/ui-helpers';
import type { AutomationItem } from '@imperal/ui-kit/work';
import { tx } from '../../lib/i18n';
import { Button } from '@imperal/ui-kit/controls';

import {
  extractAutomationsList,
  loadCachedRoutines,
  removeCachedRoutine,
  saveCachedRoutines,
  updateCachedRoutineStatus,
} from '../../lib/projectRoutines';

interface AutomationsViewProps {
  onOpenConversation?: () => void;
}

function parseAutomationsPayload(raw: unknown): AutomationItem[] {
  return extractAutomationsList(raw);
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
            tx('automationsView.service_unavailable_connect_to_imperal', { error: obj.error }),
        });
      } else {
        const parsed = parseAutomationsPayload(raw);
        setItems(parsed);
        void saveCachedRoutines(parsed).catch(() => 0);
      }
    } catch (err) {
      const cached = await loadCachedRoutines().catch(() => []);
      if (cached.length > 0) {
        setItems((prev) => (prev.length > 0 ? prev : cached));
      } else {
        setItems([]);
      }
      setStatusNote({
        kind: 'error',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setLoading(false);
    }
  }, [locale]);

  useEffect(() => {
    if (isPreviewRuntime()) return;
    let cancelled = false;
    void loadCachedRoutines()
      .then((cached) => {
        if (!cancelled && cached.length > 0) {
          setItems((prev) => (prev.length > 0 ? prev : cached));
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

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
      const nextStatus = isPaused ? 'active' : 'paused';
      setItems((prev) =>
        prev.map((a) =>
          a.id === item.id ? { ...a, status: nextStatus } : a
        )
      );
      void updateCachedRoutineStatus(item.id, nextStatus).catch(() => {});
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
      void removeCachedRoutine(id).catch(() => {});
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
    <div className="h-full w-full overflow-y-auto pane-app p-4 md:p-6">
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
              <Button variant="primary"
                onClick={onOpenConversation}
                size="xs" className="border transition-opacity"
              >
                <MessageSquare className="h-3.5 w-3.5" />
                <span>{t('auto.create_hint')}</span>
              </Button>
            )}
            <Button
              onClick={() => void fetchAutomations()}
              disabled={loading}
              size="xs"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>{t('chat.refresh')}</span>
            </Button>
          </div>
        </div>

        <UiAlert
          variant="info"
          message={
            tx('automationsView.new_automations_are_created_via')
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
                  className="surface border p-4 flex flex-col gap-3"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2 mb-1.5">
                        <UiBadge
                          label={isPaused ? t('auto.paused') : t('auto.active')}
                          variant={isPaused ? 'warning' : 'success'}
                        />
                        <code className="text-xs font-mono text-muted">{item.id}</code>
                        {item.updated_at && (
                          <span className="text-xs text-subtle">
                            {formatIsoShort(item.updated_at)}
                          </span>
                        )}
                      </div>
                      <p className="text-sm font-medium text-body leading-snug break-words">
                        {item.prompt}
                      </p>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <Button
                        disabled={isBusy}
                        onClick={() => void handleTogglePause(item)}
                        size="xs"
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
                      </Button>

                      {confirmDeleteId === item.id ? (
                        <div className="flex items-center gap-1.5">
                          <Button variant="danger"
                            disabled={isBusy}
                            onClick={() => void handleDelete(item.id)}
                            size="xs"
                          >
                            {t('auto.delete')}
                          </Button>
                          <Button
                            disabled={isBusy}
                            onClick={() => setConfirmDeleteId(null)}
                            size="xs"
                          >
                            {tx('automationsView.cancel')}
                          </Button>
                        </div>
                      ) : (
                        <Button
                          disabled={isBusy}
                          onClick={() => setConfirmDeleteId(item.id)}
                          size="xs"
                          title={t('auto.delete')}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-4 text-xs text-muted border-t divide-hairline pt-2.5">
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
