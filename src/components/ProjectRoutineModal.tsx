import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Bell,
  Clock,
  Lightbulb,
  Mail,
  Sparkles,
  Wand2,
  X,
} from 'lucide-react';
import { Button, Chip, IconButton, Input } from '@imperal/ui-kit/controls';
import {
  ROUTINE_PRESETS,
  buildCronFromDraft,
  composeRoutinePrompt,
  createRoutineOnBackend,
  formatScheduleHuman,
  getPresetCopy,
  type CreateRoutineResult,
  type RoutineFrequency,
  type RoutineNotifyMode,
  type RoutinePresetId,
  type RoutineScheduleDraft,
} from '../lib/projectRoutines';
import type { AutomationItem } from '@imperal/ui-kit/work';
import {
  enqueueLocalMutation,
  getLocalMutationOwner,
  makeLocalRoutineId,
} from '../lib/localFirstSync';
import { isPreviewRuntime } from '../lib/ui-helpers';
import { tx } from '../lib/i18n';

export interface RoutineProjectOption {
  id: string;
  name: string;
}

export interface ProjectRoutineModalProps {
  open: boolean;
  projects: readonly RoutineProjectOption[];
  initialProjectId?: string | null;
  initialPresetId?: RoutinePresetId;
  onClose: () => void;
  onCreated: (result: CreateRoutineResult) => void;
}

const FREQUENCIES: readonly RoutineFrequency[] = [
  'daily',
  'weekdays',
  'weekly',
  'every_6h',
  'custom',
];

const WEEKDAYS = [1, 2, 3, 4, 5, 6, 0] as const;
const NOTIFY_MODES: readonly RoutineNotifyMode[] = ['all', 'failures', 'off'];

function PresetIcon({ id }: { id: RoutinePresetId }) {
  switch (id) {
    case 'hygiene':
      return <Sparkles className="h-3.5 w-3.5 shrink-0" />;
    case 'reminders':
      return <Bell className="h-3.5 w-3.5 shrink-0" />;
    case 'emails':
      return <Mail className="h-3.5 w-3.5 shrink-0" />;
    case 'ideas':
      return <Lightbulb className="h-3.5 w-3.5 shrink-0" />;
    case 'custom':
    default:
      return <Wand2 className="h-3.5 w-3.5 shrink-0" />;
  }
}

function pad2(n: number): string {
  return String(Math.max(0, Math.min(59, Math.trunc(n)))).padStart(2, '0');
}

export const ProjectRoutineModal: React.FC<ProjectRoutineModalProps> = ({
  open,
  projects,
  initialProjectId = null,
  initialPresetId = 'hygiene',
  onClose,
  onCreated,
}) => {
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(initialProjectId);
  const [presetId, setPresetId] = useState<RoutinePresetId>(initialPresetId);
  const [title, setTitle] = useState('');
  const [instructions, setInstructions] = useState('');
  const [schedule, setSchedule] = useState<RoutineScheduleDraft>(
    ROUTINE_PRESETS[0].defaultSchedule
  );
  const [notifyMode, setNotifyMode] = useState<RoutineNotifyMode>('all');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const selectedProject = useMemo(
    () => (selectedProjectId ? projects.find((p) => p.id === selectedProjectId) ?? null : null),
    [projects, selectedProjectId]
  );

  const applyPreset = (nextPresetId: RoutinePresetId, projectName: string | null) => {
    const def = ROUTINE_PRESETS.find((p) => p.id === nextPresetId) ?? ROUTINE_PRESETS[0];
    const copy = getPresetCopy(def.id, projectName);
    setPresetId(def.id);
    setTitle(copy.defaultTitle);
    setInstructions(copy.defaultInstructions);
    setSchedule({ ...def.defaultSchedule });
    setNotifyMode(def.defaultNotifyMode);
  };

  useEffect(() => {
    if (!open) return;
    const proj = initialProjectId
      ? projects.find((p) => p.id === initialProjectId) ?? null
      : null;
    setSelectedProjectId(proj?.id ?? null);
    setError(null);
    setSubmitting(false);
    applyPreset(initialPresetId, proj?.name ?? null);
  }, [open, initialProjectId, initialPresetId, projects]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, submitting, onClose]);

  const cronExpr = useMemo(() => buildCronFromDraft(schedule), [schedule]);
  const scheduleSummary = useMemo(() => formatScheduleHuman(cronExpr), [cronExpr]);
  const timeValue = `${pad2(schedule.hour)}:${pad2(schedule.minute)}`;

  if (!open) return null;

  const handleProjectChange = (nextId: string | null) => {
    const prevName = selectedProject?.name ?? null;
    const nextProj = nextId ? projects.find((p) => p.id === nextId) ?? null : null;
    setSelectedProjectId(nextId);
    const prevCopy = getPresetCopy(presetId, prevName);
    if (!instructions.trim() || instructions.trim() === prevCopy.defaultInstructions.trim()) {
      const nextCopy = getPresetCopy(presetId, nextProj?.name ?? null);
      setInstructions(nextCopy.defaultInstructions);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedTitle = title.trim();
    const trimmedInstructions = instructions.trim();
    if (!trimmedTitle || !trimmedInstructions) {
      setError(tx('routines.modal.error_empty'));
      return;
    }
    setError(null);
    const request = {
      projectId: selectedProject?.id ?? null,
      projectName: selectedProject?.name ?? null,
      title: trimmedTitle,
      instructions: trimmedInstructions,
      scheduleCron: cronExpr,
      notifyMode,
    };
    const nowIso = new Date().toISOString();
    const prompt = composeRoutinePrompt({
      projectName: request.projectName,
      title: request.title,
      instructions: request.instructions,
    });
    const preview = isPreviewRuntime();
    const tempId = preview ? `preview_routine_${Date.now()}` : makeLocalRoutineId();
    const localItem = {
      id: tempId,
      name: trimmedTitle,
      prompt,
      schedule: cronExpr,
      event_type: 'system.scheduled',
      notify_mode: notifyMode,
      status: 'active',
      project_id: request.projectId ?? undefined,
      updated_at: nowIso,
    } as unknown as AutomationItem;

    // Local-first: add routine immediately and close modal (0 ms), then sync to gateway in background
    onCreated({ item: localItem, projectId: request.projectId });
    onClose();

    if (!preview) {
      if (getLocalMutationOwner()) {
        enqueueLocalMutation({
          kind: 'routine_create',
          tempId,
          request,
        });
      } else {
        void createRoutineOnBackend(request).catch(() => {});
      }
    }
  };

  return createPortal(
    <div
      className="ws-routine-backdrop"
      role="presentation"
      data-testid="project-routine-modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !submitting) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="ws-routine-modal-title"
        data-testid="project-routine-modal"
        className="ws-routine-dialog flex flex-col"
      >
        <div className="flex items-start justify-between gap-3 px-5 pt-5 pb-3 border-b divide-hairline">
          <div className="min-w-0">
            <h2 id="ws-routine-modal-title" className="text-base font-semibold text-body leading-snug">
              {tx('routines.modal.title')}
            </h2>
            <p className="mt-0.5 text-xs text-muted">
              {tx('routines.modal.subtitle')}
            </p>
          </div>
          <IconButton
            size="xs"
            label={tx('localAgentPane.close')}
            icon={<X className="h-4 w-4" />}
            disabled={submitting}
            onClick={onClose}
          />
        </div>

        <form
          onSubmit={(e) => void handleSubmit(e)}
          className="flex flex-1 min-h-0 flex-col overflow-hidden"
        >
          <div className="flex flex-1 min-h-0 flex-col gap-4 overflow-y-auto px-5 py-4">
          {projects.length > 0 && (
            <div className="flex flex-col gap-1.5">
              <span className="text-xs font-medium text-muted">
                {tx('routines.modal.scope_label')}
              </span>
              <div className="flex flex-wrap gap-1.5" role="group" aria-label={tx('routines.modal.scope_label')}>
                <Chip
                  selected={selectedProjectId === null}
                  onClick={() => handleProjectChange(null)}
                >
                  {tx('routines.scope_personal')}
                </Chip>
                {projects.map((p) => (
                  <Chip
                    key={p.id}
                    selected={selectedProjectId === p.id}
                    onClick={() => handleProjectChange(p.id)}
                  >
                    {p.name}
                  </Chip>
                ))}
              </div>
            </div>
          )}

          <div className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-muted">
              {tx('routines.modal.preset_heading')}
            </span>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {ROUTINE_PRESETS.map((preset) => {
                const copy = getPresetCopy(preset.id, selectedProject?.name ?? null);
                const selected = presetId === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    data-testid={`routine-preset-${preset.id}`}
                    aria-pressed={selected}
                    className={`ws-routine-preset-card ${selected ? 'is-selected' : ''}`}
                    onClick={() => applyPreset(preset.id, selectedProject?.name ?? null)}
                  >
                    <span className="flex items-center gap-1.5 text-xs font-semibold">
                      <PresetIcon id={preset.id} />
                      <span>{copy.label}</span>
                    </span>
                    <span className="text-2xs text-muted leading-snug">
                      {copy.tagline}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <label htmlFor="ws-routine-name" className="text-xs font-medium text-muted">
              {tx('routines.modal.name_label')}
            </label>
            <Input
              id="ws-routine-name"
              data-testid="routine-name-input"
              size="sm"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={tx('routines.modal.name_placeholder')}
              required
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <label htmlFor="ws-routine-instructions" className="text-xs font-medium text-muted">
              {tx('routines.modal.instructions_label')}
            </label>
            <textarea
              id="ws-routine-instructions"
              data-testid="routine-instructions-input"
              rows={3}
              value={instructions}
              onChange={(e) => setInstructions(e.target.value)}
              placeholder={tx('routines.modal.instructions_placeholder')}
              className="ws-routine-textarea w-full px-3 py-2 text-sm text-body resize-y"
              required
            />
          </div>

          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-muted">
                {tx('routines.modal.schedule_label')}
              </span>
              <span className="inline-flex items-center gap-1 text-2xs text-muted">
                <Clock className="h-3 w-3 shrink-0" />
                <span>{tx('routines.modal.preview_runs', { schedule: scheduleSummary })}</span>
              </span>
            </div>

            <div className="flex flex-wrap gap-1.5">
              {FREQUENCIES.map((freq) => (
                <Chip
                  key={freq}
                  selected={schedule.frequency === freq}
                  onClick={() =>
                    setSchedule((prev) => ({
                      ...prev,
                      frequency: freq,
                      customCron:
                        freq === 'custom' && !prev.customCron.trim()
                          ? buildCronFromDraft(prev)
                          : prev.customCron,
                    }))
                  }
                >
                  {tx(`routines.freq.${freq}`)}
                </Chip>
              ))}
            </div>

            {(schedule.frequency === 'daily' ||
              schedule.frequency === 'weekdays' ||
              schedule.frequency === 'weekly') && (
              <div className="flex flex-wrap items-center gap-3 pt-1">
                <label className="flex items-center gap-2 text-xs text-muted">
                  <span>{tx('routines.modal.time_label')}</span>
                  <input
                    type="time"
                    value={timeValue}
                    onChange={(e) => {
                      const [hStr, mStr] = e.target.value.split(':');
                      const nextH = Number(hStr);
                      const nextM = Number(mStr);
                      if (Number.isFinite(nextH) && Number.isFinite(nextM)) {
                        setSchedule((prev) => ({ ...prev, hour: nextH, minute: nextM }));
                      }
                    }}
                    className="ws-routine-time-input px-2 py-1 text-xs text-body"
                  />
                </label>

                {schedule.frequency === 'weekly' && (
                  <div className="flex flex-wrap items-center gap-1">
                    <span className="text-xs text-muted mr-1">{tx('routines.modal.day_label')}</span>
                    {WEEKDAYS.map((dow) => (
                      <Chip
                        key={dow}
                        selected={schedule.weekday === dow}
                        onClick={() => setSchedule((prev) => ({ ...prev, weekday: dow }))}
                      >
                        {tx(`routines.weekday.${dow}`).slice(0, 3)}
                      </Chip>
                    ))}
                  </div>
                )}
              </div>
            )}

            {schedule.frequency === 'custom' && (
              <div className="flex flex-col gap-1 pt-1">
                <label htmlFor="ws-routine-cron" className="text-2xs text-muted">
                  {tx('routines.modal.cron_label')}
                </label>
                <Input
                  id="ws-routine-cron"
                  size="sm"
                  value={schedule.customCron}
                  onChange={(e) =>
                    setSchedule((prev) => ({ ...prev, customCron: e.target.value }))
                  }
                  placeholder="0 9 * * 1-5"
                />
              </div>
            )}
          </div>

          <div className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-muted">
              {tx('routines.modal.notify_label')}
            </span>
            <div className="flex flex-wrap gap-1.5">
              {NOTIFY_MODES.map((mode) => (
                <Chip
                  key={mode}
                  selected={notifyMode === mode}
                  onClick={() => setNotifyMode(mode)}
                >
                  {tx(`routines.modal.notify_${mode}`)}
                </Chip>
              ))}
            </div>
          </div>

          {error && (
            <div role="alert" className="text-xs text-danger">
              {error}
            </div>
          )}
          </div>

          <div className="shrink-0 flex items-center justify-end gap-2 px-5 py-3 border-t divide-hairline">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={submitting}
              onClick={onClose}
            >
              {tx('routines.modal.cancel')}
            </Button>
            <Button
              type="submit"
              size="sm"
              variant="primary"
              data-testid="routine-submit-btn"
              disabled={submitting}
            >
              {submitting ? tx('routines.modal.creating') : tx('routines.modal.create_btn')}
            </Button>
          </div>
        </form>
      </div>
    </div>,
    document.body
  );
};
