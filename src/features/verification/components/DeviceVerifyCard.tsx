import React, { useEffect, useState } from 'react';
import { api } from '../../../lib/api';
import { CheckCircle2, KeyRound, Loader2, Monitor, ShieldCheck, ShieldOff } from 'lucide-react';
import { UiAlert } from '../../../lib/ui-helpers';
import { formatDeviceCodeInput, normalizeDeviceCode } from '../verificationApi';
import type { VerificationCopy } from '../i18n';
import type { DeviceApproveResponse, DeviceDenyResponse } from '../types';

export interface DeviceVerifyCardProps {
  copy: VerificationCopy['device'];
  busy?: boolean;
  denying?: boolean;
  compact?: boolean;
  onApprove: (normalizedCode: string) => Promise<DeviceApproveResponse>;
  onDeny?: (normalizedCode: string) => Promise<DeviceDenyResponse>;
}

export const DeviceVerifyCard: React.FC<DeviceVerifyCardProps> = ({
  copy,
  busy = false,
  denying = false,
  compact = false,
  onApprove,
  onDeny,
}) => {
  const [rawCode, setRawCode] = useState('');
  const [feedback, setFeedback] = useState<{
    kind: 'success' | 'info' | 'error';
    message: string;
  } | null>(null);

  const normalized = normalizeDeviceCode(rawCode);
  const isPending = busy || denying;
  const isRu = typeof navigator !== 'undefined' && /^ru/i.test(navigator.language || '');

  // who asks to sign in - shown before "Approve" (zero-trust, owner 12-13): a code the gateway does not know
  // or that has expired cannot be approved
  type Asker = { client_kind?: string; device_name?: string; os_name?: string; os_version?: string; app_version?: string; ip?: string; created_at?: string | number };
  const [asker, setAsker] = useState<{ state: 'idle' | 'loading' | 'ok' | 'missing'; who?: Asker; why?: string }>({ state: 'idle' });
  const compact8 = normalized.replace(/-/g, '');
  useEffect(() => {
    if (compact8.length < 8) {
      setAsker({ state: 'idle' });
      return;
    }
    let stop = false;
    setAsker({ state: 'loading' });
    const t = window.setTimeout(() => {
      api
        .gateway<Asker>(`/v1/auth/cli/device/${encodeURIComponent(normalized)}`, { method: 'GET', silent: true })
        .then((who) => !stop && setAsker({ state: 'ok', who }))
        .catch((err: unknown) => {
          if (stop) return;
          const msg = (err as { detail?: string })?.detail;
          setAsker({ state: 'missing', why: msg || (isRu ? 'Такой код не найден или срок его действия вышел.' : 'This code is not known or has expired.') });
        });
    }, 300);
    return () => {
      stop = true;
      window.clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [compact8]);

  const askerLine = (() => {
    const w = asker.who || {};
    const app = w.client_kind === 'desktop' ? 'Webbee Desktop' : w.client_kind === 'ios' ? 'Webbee iPhone' : w.client_kind === 'cli' || w.client_kind === 'terminal' ? 'Webbee Code (terminal)' : w.client_kind || (isRu ? 'приложение' : 'an app');
    const os = [w.os_name, w.os_version].filter(Boolean).join(' ');
    const ago = (() => {
      const t = typeof w.created_at === 'number' ? (w.created_at > 1e12 ? w.created_at : w.created_at * 1000) : Date.parse(String(w.created_at || ''));
      if (!Number.isFinite(t)) return '';
      const m = Math.max(0, Math.round((Date.now() - t) / 60000));
      return isRu ? (m < 1 ? 'только что' : `${m} мин назад`) : m < 1 ? 'just now' : `${m} min ago`;
    })();
    return [`${app}${w.app_version ? ` ${w.app_version}` : ''}`, os, w.device_name, w.ip ? `IP ${w.ip}` : '', ago].filter(Boolean).join(' · ');
  })();

  const canSubmit = normalized.length >= 4 && !isPending && asker.state === 'ok';
  const canDeny = normalized.length >= 4 && !isPending;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (normalized.length < 4) {
      setFeedback({ kind: 'error', message: copy.invalidCode });
      return;
    }
    setFeedback(null);
    try {
      const res = await onApprove(normalized);
      const clientSuffix = res.client_name ? ` (${res.client_name})` : '';
      setFeedback({
        kind: 'success',
        message: `${copy.successTitle} ${copy.successDesc}${clientSuffix}`,
      });
      setRawCode('');
    } catch (err) {
      setFeedback({
        kind: 'error',
        message: err instanceof Error ? err.message : copy.invalidCode,
      });
    }
  };

  const handleDeny = async () => {
    if (!onDeny) return;
    if (normalized.length < 4) {
      setFeedback({ kind: 'error', message: copy.invalidCode });
      return;
    }
    setFeedback(null);
    try {
      const res = await onDeny(normalized);
      if (res.unsupported) {
        setFeedback({
          kind: 'info',
          message: copy.denyUnavailable,
        });
        return;
      }
      setFeedback({
        kind: 'info',
        message: `${copy.deniedTitle} ${copy.deniedDesc}`,
      });
      setRawCode('');
    } catch (err) {
      setFeedback({
        kind: 'error',
        message: err instanceof Error ? err.message : copy.invalidCode,
      });
    }
  };

  return (
    <section
      data-testid="verification-device-card"
      className={`min-w-0 max-w-full overflow-hidden rounded-[var(--imp-radius-lg)] border border-[var(--imp-color-border)] bg-[var(--imp-color-surface-card)] shadow-xs ${
        compact ? 'p-3' : 'p-4 sm:p-5'
      }`}
    >
      <div className="flex items-start gap-3">
        <div
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[var(--imp-radius-md)] bg-[var(--imp-color-primary-soft,rgba(37,99,235,0.12))] text-[var(--imp-color-primary)]"
          aria-hidden="true"
        >
          <KeyRound className="h-5 w-5" />
        </div>
        <div className="min-w-0 flex-1">
          <h2 className="text-[15px] font-semibold tracking-tight text-[var(--imp-color-text)]">
            {copy.title}
          </h2>
          <p className="mt-1 text-xs leading-relaxed text-[var(--imp-color-text-muted)]">
            {copy.subtitle}
          </p>
        </div>
      </div>

      <form onSubmit={handleSubmit} className="mt-4 space-y-3">
        <div>
          <label
            htmlFor="imp-device-code-input"
            className="mb-1.5 block text-xs font-medium text-[var(--imp-color-text-muted)]"
          >
            {copy.inputLabel}
          </label>
          <div className={`flex flex-col gap-2.5 min-w-0 ${compact ? '' : 'sm:flex-row'}`}>
            <input
              id="imp-device-code-input"
              data-testid="device-code-input"
              type="text"
              inputMode="text"
              autoCapitalize="characters"
              autoComplete="one-time-code"
              autoCorrect="off"
              spellCheck={false}
              maxLength={12}
              value={rawCode}
              disabled={isPending}
              onChange={(e) => {
                setRawCode(formatDeviceCodeInput(e.target.value));
                if (feedback) setFeedback(null);
              }}
              placeholder={copy.inputPlaceholder}
              className={`w-full min-w-0 flex-1 rounded-[var(--imp-radius-md)] border border-[var(--imp-color-border)] bg-[var(--imp-color-surface-input)] px-3 py-2 font-mono font-semibold tracking-[0.14em] text-[var(--imp-color-text)] placeholder:font-normal placeholder:tracking-[0.1em] placeholder:text-[var(--imp-color-text-placeholder)] focus:border-[var(--imp-color-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--imp-color-primary)]/20 disabled:opacity-60 ${
                compact ? 'min-h-[38px] text-sm' : 'min-h-[44px] text-base'
              }`}
            />
            <div className={`flex flex-wrap items-stretch gap-2 min-w-0 ${compact ? 'w-full' : 'sm:flex-nowrap'}`}>
              <button
                type="submit"
                data-testid="device-code-submit"
                disabled={!canSubmit}
                className={`inline-flex flex-1 shrink-0 items-center justify-center gap-1.5 rounded-[var(--imp-radius-md)] bg-[var(--imp-color-primary)] px-3.5 font-medium text-[var(--imp-color-text-on-primary)] transition-opacity hover:opacity-95 active:opacity-90 disabled:cursor-not-allowed disabled:opacity-50 ${
                  compact ? 'min-h-[36px] py-1.5 text-xs' : 'min-h-[44px] py-2.5 text-sm sm:flex-initial'
                }`}
              >
                {busy ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                    <span>{copy.approvingBtn}</span>
                  </>
                ) : (
                  <>
                    <ShieldCheck className="h-4 w-4" aria-hidden="true" />
                    <span>{copy.approveBtn}</span>
                  </>
                )}
              </button>
              {onDeny && (
                <button
                  type="button"
                  data-testid="device-code-deny"
                  disabled={!canDeny}
                  onClick={() => void handleDeny()}
                  className={`inline-flex shrink-0 items-center justify-center gap-1.5 rounded-[var(--imp-radius-md)] border border-[var(--imp-color-border)] bg-[var(--imp-color-surface-2)] px-3 font-medium text-[var(--imp-status-fail-ink)] transition-colors hover:bg-[var(--imp-status-fail-bg)] disabled:cursor-not-allowed disabled:opacity-50 ${
                    compact ? 'min-h-[36px] py-1.5 text-xs' : 'min-h-[44px] py-2.5 text-sm'
                  }`}
                >
                  {denying ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                      <span>{copy.denyingBtn}</span>
                    </>
                  ) : (
                    <>
                      <ShieldOff className="h-4 w-4" aria-hidden="true" />
                      <span>{copy.denyBtn}</span>
                    </>
                  )}
                </button>
              )}
            </div>
          </div>
          {asker.state === 'loading' && (
            <p className="mt-2 inline-flex items-center gap-1.5 text-[11px] text-[var(--imp-color-text-muted)]">
              <Loader2 className="h-3 w-3 animate-spin" />
              {isRu ? 'Проверяю, кто просит вход…' : 'Checking who asks to sign in…'}
            </p>
          )}
          {asker.state === 'ok' && (
            <div data-testid="device-code-asker" className="mt-2 flex items-start gap-2 rounded-[var(--imp-radius-md)] border border-amber-500/35 bg-amber-500/8 px-3 py-2 text-xs text-[var(--imp-color-text)]">
              <Monitor className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />
              <span>
                <span className="font-semibold">{isRu ? 'Просит вход: ' : 'Asking to sign in: '}</span>
                {askerLine}
                <span className="block text-[10px] text-[var(--imp-color-text-muted)] mt-0.5">
                  {isRu ? 'Узнаёшь это устройство? Если нет - нажми «Отклонить».' : 'Do you recognise this device? If not - press Deny.'}
                </span>
              </span>
            </div>
          )}
          {asker.state === 'missing' && (
            <div className="mt-2">
              <UiAlert variant="error" message={asker.why || ''} />
            </div>
          )}
          <p className="mt-1.5 text-[11px] text-[var(--imp-color-text-subtle)]">
            {copy.helperText}
          </p>
        </div>

        {feedback && (
          <div data-testid="device-code-feedback" role="status" aria-live="polite">
            {feedback.kind === 'success' ? (
              <div className="flex items-start gap-2 rounded-[var(--imp-radius-md)] border border-[var(--imp-color-success)]/30 bg-[var(--imp-color-success)]/10 px-3 py-2.5 text-xs text-[var(--imp-color-text)]">
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[var(--imp-color-success)]" />
                <span>{feedback.message}</span>
              </div>
            ) : feedback.kind === 'info' ? (
              <UiAlert variant="info" message={feedback.message} />
            ) : (
              <UiAlert variant="error" message={feedback.message} />
            )}
          </div>
        )}
      </form>
    </section>
  );
};
