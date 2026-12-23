import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Lock, Zap } from 'lucide-react';
import { Button, Checkbox } from '@imperal/ui-kit/controls';
import { api, ApiRequestError } from '../lib/api';
import { invokeCommand, isTauriEnvironment } from '../lib/bridge';
import { isPreviewRuntime } from '../lib/ui-helpers';
import { tx } from '../lib/i18n';
import { PortalPopover } from './PortalPopover';

export interface TwoStepGateState {
  enabled: boolean;
  destructive: boolean;
  write: boolean;
  loaded: boolean;
}

const DEFAULT_TWO_STEP_STATE: TwoStepGateState = {
  enabled: true,
  destructive: true,
  write: false,
  loaded: false,
};

function parseTwoStepSettings(raw: unknown): TwoStepGateState {
  const root = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const settings =
    root.settings && typeof root.settings === 'object'
      ? (root.settings as Record<string, unknown>)
      : root;
  const actions =
    settings.confirmation_actions && typeof settings.confirmation_actions === 'object'
      ? (settings.confirmation_actions as Record<string, unknown>)
      : {};
  return {
    enabled:
      typeof settings.confirmation_enabled === 'boolean' ? settings.confirmation_enabled : true,
    destructive: typeof actions.destructive === 'boolean' ? actions.destructive : true,
    write: typeof actions.write === 'boolean' ? actions.write : false,
    loaded: true,
  };
}

export interface TwoStepGateControlProps {
  onOpenFullSettings?: () => void;
}

/**
 * Canonical 2-Step Confirmation Gate toggle inside the Prompt Field
 * (moved out of the top system tray so "Asks first / No asking" sits right where actions are sent).
 */
export const TwoStepGateControl: React.FC<TwoStepGateControlProps> = ({
  onOpenFullSettings,
}) => {
  const [open, setOpen] = useState(false);
  const [twoStep, setTwoStep] = useState<TwoStepGateState>(() =>
    isPreviewRuntime()
      ? { enabled: false, destructive: true, write: false, loaded: true }
      : DEFAULT_TWO_STEP_STATE
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  const loadTwoStepSettings = useCallback(async () => {
    if (isPreviewRuntime()) {
      setTwoStep((prev) => ({ ...prev, loaded: true }));
      return;
    }
    try {
      const raw = isTauriEnvironment()
        ? await invokeCommand<unknown>('get_cloud_user_settings')
        : await api.getMySettings();
      setTwoStep(parseTwoStepSettings(raw));
      setError(null);
    } catch (err) {
      setTwoStep((prev) => ({ ...prev, loaded: true }));
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  const updateTwoStepSettings = useCallback(
    async (next: Partial<Pick<TwoStepGateState, 'enabled' | 'destructive' | 'write'>>) => {
      if (busy) return;
      const merged: TwoStepGateState = {
        enabled: next.enabled ?? twoStep.enabled,
        destructive: next.destructive ?? twoStep.destructive,
        write: next.write ?? twoStep.write,
        loaded: true,
      };
      setTwoStep(merged);
      setError(null);
      if (isPreviewRuntime()) return;
      setBusy(true);
      try {
        const patch = {
          confirmation_enabled: merged.enabled,
          confirmation_actions: {
            destructive: merged.destructive,
            write: merged.write,
          },
        };
        const updated = isTauriEnvironment()
          ? await invokeCommand<unknown>('update_cloud_user_settings', { patch })
          : await api.updateMySettings(patch);
        const parsed = parseTwoStepSettings(updated);
        setTwoStep(parsed);
        window.dispatchEvent(new CustomEvent('webbee-cloud-settings-updated', { detail: parsed }));
      } catch (err) {
        const isPolicy403 =
          (err instanceof ApiRequestError && err.status === 403) ||
          (err instanceof Error && /\b403\b|enforced|policy/i.test(err.message));
        setError(
          isPolicy403
            ? tx('desktopHeaderBar.2_step_gate_is_locked')
            : err instanceof Error
              ? err.message
              : String(err)
        );
        void loadTwoStepSettings();
      } finally {
        setBusy(false);
      }
    },
    [busy, twoStep.enabled, twoStep.destructive, twoStep.write, loadTwoStepSettings]
  );

  useEffect(() => {
    void loadTwoStepSettings();
    const onExternalSync = (e: Event) => {
      const detail = (e as CustomEvent<Partial<TwoStepGateState>>).detail;
      if (detail && typeof detail.enabled === 'boolean') {
        setTwoStep((prev) => ({
          enabled: detail.enabled ?? prev.enabled,
          destructive: detail.destructive ?? prev.destructive,
          write: detail.write ?? prev.write,
          loaded: true,
        }));
      } else {
        void loadTwoStepSettings();
      }
    };
    window.addEventListener('webbee-cloud-settings-updated', onExternalSync);
    return () => window.removeEventListener('webbee-cloud-settings-updated', onExternalSync);
  }, [loadTwoStepSettings]);

  return (
    <>
      <Button
        ref={triggerRef}
        variant="ghost"
        size="xs"
        data-testid="composer-twostep-btn"
        data-twostep-enabled={twoStep.enabled ? 'true' : 'false'}
        aria-expanded={open}
        aria-label={
          twoStep.enabled
            ? tx('desktopHeaderBar.2_step_confirmation_gate_on')
            : tx('desktopHeaderBar.2_step_confirmation_gate_off')
        }
        title={
          twoStep.enabled
            ? tx('desktopHeaderBar.webbee_asks_for_your_yes')
            : tx('desktopHeaderBar.webbee_acts_on_her_own')
        }
        className={`font-medium whitespace-nowrap ${
          open ? 'state-selected' : ''
        } ${twoStep.enabled ? 'text-body' : 'text-warning'}`}
        onClick={() => {
          const next = !open;
          setOpen(next);
          if (next) void loadTwoStepSettings();
        }}
      >
        {twoStep.enabled ? (
          <Lock className="h-3 w-3 shrink-0" />
        ) : (
          <Zap className="h-3 w-3 shrink-0" />
        )}
        <span>
          {twoStep.enabled
            ? tx('desktopHeaderBar.asks_first')
            : tx('desktopHeaderBar.no_asking')}
        </span>
      </Button>

      <PortalPopover
        open={open}
        onOpenChange={setOpen}
        anchorRef={triggerRef}
        side="top"
        align="start"
        widthClass="imp-portal-popover-wide"
        label={tx('desktopHeaderBar.2_step_confirmation_gate')}
        testId="composer-twostep-popover"
      >
        <div className="p-2.5 flex flex-col gap-2.5 text-xs">
          <div className="flex items-start gap-2">
            <div
              className={`h-8 w-8 inline-flex items-center justify-center shrink-0 ${
                twoStep.enabled
                  ? 'notice notice-info text-primary'
                  : 'notice notice-success text-success'
              }`}
            >
              {twoStep.enabled ? (
                <Lock className="h-4 w-4" />
              ) : (
                <Zap className="h-4 w-4" />
              )}
            </div>
            <div className="min-w-0">
              <div className="font-semibold text-body truncate">
                {tx('desktopHeaderBar.2_step_confirmation_gate')}
              </div>
              <div className="text-xs text-muted leading-snug">
                {twoStep.enabled
                  ? tx('desktopHeaderBar.webbee_asks_your_approval_before')
                  : tx('desktopHeaderBar.auto_mode_webbee_executes_without')}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-1.5 p-1 surface border">
            <Button
              variant={twoStep.enabled ? 'primary' : 'ghost'}
              fullWidth
              data-testid="twostep-mode-on-btn"
              aria-pressed={twoStep.enabled}
              disabled={busy}
              onClick={() => void updateTwoStepSettings({ enabled: true })}
              leading={<Lock className="h-3.5 w-3.5 shrink-0" />}
              className="font-semibold"
            >
              {tx('desktopHeaderBar.2_step_on')}
            </Button>
            <Button
              variant={!twoStep.enabled ? 'secondary' : 'ghost'}
              fullWidth
              data-testid="twostep-mode-off-btn"
              aria-pressed={!twoStep.enabled}
              disabled={busy}
              onClick={() => void updateTwoStepSettings({ enabled: false })}
              leading={<Zap className="h-3.5 w-3.5 shrink-0" />}
              className={`font-semibold ${!twoStep.enabled ? 'text-warning' : ''}`}
            >
              {tx('desktopHeaderBar.auto_mode')}
            </Button>
          </div>

          <div className="flex flex-col gap-1.5">
            <label
              className={`surface-raised flex items-center justify-between gap-2 px-2.5 py-2 cursor-pointer ${
                !twoStep.enabled ? 'opacity-55' : ''
              }`}
            >
              <div className="min-w-0">
                <div className="text-xs font-medium text-body">
                  {tx('desktopHeaderBar.destructive_actions')}
                </div>
                <div className="text-2xs text-muted">
                  {tx('desktopHeaderBar.deletes_purges_irreversible_actions')}
                </div>
              </div>
              <Checkbox
                data-testid="twostep-destructive-toggle"
                disabled={busy || !twoStep.enabled}
                checked={twoStep.destructive}
                onChange={(e) =>
                  void updateTwoStepSettings({ destructive: e.target.checked })
                }
                className="h-4 w-4 shrink-0"
              />
            </label>

            <label
              className={`surface-raised flex items-center justify-between gap-2 px-2.5 py-2 cursor-pointer ${
                !twoStep.enabled ? 'opacity-55' : ''
              }`}
            >
              <div className="min-w-0">
                <div className="text-xs font-medium text-body">
                  {tx('desktopHeaderBar.write_state_changes')}
                </div>
                <div className="text-2xs text-muted">
                  {tx('desktopHeaderBar.sending_messages_edits_updates')}
                </div>
              </div>
              <Checkbox
                data-testid="twostep-write-toggle"
                disabled={busy || !twoStep.enabled}
                checked={twoStep.write}
                onChange={(e) => void updateTwoStepSettings({ write: e.target.checked })}
                className="h-4 w-4 shrink-0"
              />
            </label>
          </div>

          {error && (
            <div className="text-xs text-danger px-1">
              {error}
            </div>
          )}

          <div className="flex items-center justify-between gap-2 pt-1.5 border-t divide-hairline text-xs text-muted">
            <span className="truncate">
              {tx('desktopHeaderBar.synced_across_imperal_cloud')}
            </span>
            {onOpenFullSettings && (
              <Button
                onClick={() => {
                  setOpen(false);
                  onOpenFullSettings();
                }}
                size="xs"
                className="shrink-0"
              >
                {tx('desktopHeaderBar.full_settings')}
              </Button>
            )}
          </div>
        </div>
      </PortalPopover>
    </>
  );
};
