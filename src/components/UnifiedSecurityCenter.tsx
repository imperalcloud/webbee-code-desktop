import React, { useMemo, useState } from 'react';
import {
  CheckCircle2,
  ExternalLink,
  KeyRound,
  Laptop,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import { UiAlert, type ResolvedLocale } from '../lib/ui-helpers';
import { ApprovalsPanel } from '../features/verification/components/ApprovalsPanel';
import { DeviceVerifyCard } from '../features/verification/components/DeviceVerifyCard';
import { SessionsPanel } from '../features/verification/components/SessionsPanel';
import { getVerificationCopy } from '../features/verification/i18n';
import type {
  ActiveSession,
  ConfirmationGate,
  GateDecision,
  VerificationSectionErrors,
} from '../features/verification/types';

export type SecurityCenterTab = 'approvals' | 'device' | 'devices';

export interface UnifiedSecurityCenterProps {
  confirmations: ConfirmationGate[];
  sessions: ActiveSession[];
  locale?: ResolvedLocale;
  /** 'popover' for Desktop/Panel tray, 'sheet' for Mobile bottom sheet, 'page' for full view. */
  variant?: 'popover' | 'sheet' | 'page';
  panelUrl?: string;
  pendingGateId: string | null;
  pendingSessionId: string | null;
  revokingOthers: boolean;
  approvingDevice: boolean;
  denyingDevice: boolean;
  refreshing?: boolean;
  errors?: VerificationSectionErrors;
  initialTab?: SecurityCenterTab;
  onRefresh?: () => Promise<void> | void;
  onDecideConfirmation: (
    confirmationId: string,
    decision: GateDecision
  ) => Promise<{ ok: boolean; panelOnly?: boolean; alreadyResolved?: boolean; error?: string }>;
  onApproveDeviceCode: (
    rawCode: string
  ) => Promise<{ ok: boolean; message?: string; error?: string }>;
  onDenyDeviceCode: (
    rawCode: string
  ) => Promise<{ ok: boolean; message?: string; unsupported?: boolean; error?: string }>;
  onRevokeSession: (sessionId: string) => Promise<{ ok: boolean; error?: string }>;
  onRevokeOtherSessions: () => Promise<{ ok: boolean; error?: string }>;
  onOpenExternalUrl?: (url: string) => void | Promise<void>;
  onOpenDevicesSettings?: () => void;
  className?: string;
}

/**
 * UnifiedSecurityCenter — Canonical, purely presentational Security & Trust entry point
 * shared across Desktop Header Tray, Imperal Panel, and Mobile Bottom Sheet (`@imperal/ui-kit`-ready).
 *
 * Consolidates 2-Step Action Approvals, RFC 8628 Device Pairing Codes, and Trusted Devices
 * into a single cohesive Shield entry point with zero duplicate triggers, zero raw hex,
 * and mobile >= 44px touch targets.
 */
export const UnifiedSecurityCenter: React.FC<UnifiedSecurityCenterProps> = ({
  confirmations,
  sessions,
  locale = 'en',
  variant = 'popover',
  panelUrl,
  pendingGateId,
  pendingSessionId,
  revokingOthers,
  approvingDevice,
  denyingDevice,
  refreshing = false,
  errors,
  initialTab,
  onRefresh,
  onDecideConfirmation,
  onApproveDeviceCode,
  onDenyDeviceCode,
  onRevokeSession,
  onRevokeOtherSessions,
  onOpenExternalUrl,
  onOpenDevicesSettings,
  className = '',
}) => {
  const isRu = locale === 'ru';
  const isSheet = variant === 'sheet';
  const isCompact = variant !== 'page';
  const copy = useMemo(() => getVerificationCopy(locale), [locale]);

  const pendingConfirmations = useMemo(
    () =>
      confirmations.filter((g) => {
        const st = (g.status || 'pending').toLowerCase();
        return st === 'pending' || st === 'active' || st === 'open';
      }),
    [confirmations]
  );

  const [activeTab, setActiveTab] = useState<SecurityCenterTab>(() => {
    if (initialTab) return initialTab;
    return 'approvals';
  });

  const errorEntries = useMemo(
    () =>
      Object.entries(errors || {}).filter(
        ([k, v]) => Boolean(v) && (k === 'confirmations' || k === 'sessions')
      ),
    [errors]
  );

  const pendingCount = pendingConfirmations.length;
  const currentSession = useMemo(() => sessions.find((s) => s.is_current) ?? null, [sessions]);

  const tabs: Array<{
    id: SecurityCenterTab;
    label: string;
    icon: React.ReactNode;
    badge?: number;
    badgeTone?: 'warning' | 'default';
  }> = [
    {
      id: 'approvals',
      label: isRu ? 'Запросы' : 'Approvals',
      icon: <ShieldAlert className="h-3.5 w-3.5 shrink-0" />,
      badge: pendingCount > 0 ? pendingCount : undefined,
      badgeTone: 'warning',
    },
    {
      id: 'device',
      label: isRu ? 'Код входа' : 'Device Code',
      icon: <KeyRound className="h-3.5 w-3.5 shrink-0" />,
    },
    {
      id: 'devices',
      label: isRu ? 'Устройства' : 'Devices',
      icon: <Laptop className="h-3.5 w-3.5 shrink-0" />,
      badge: sessions.length > 0 ? sessions.length : undefined,
      badgeTone: 'default',
    },
  ];

  return (
    <div
      data-testid="unified-security-center"
      data-variant={variant}
      className={`flex flex-col gap-3 min-w-0 max-w-full text-xs ${className}`}
    >
      {/* Top Status & Refresh Header */}
      <div className="flex items-center justify-between gap-2 min-w-0">
        <div className="flex items-center gap-2 min-w-0">
          <div
            className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-[var(--imp-radius-md)] ${
              pendingCount > 0
                ? 'bg-[var(--imp-color-warning)]/16 text-[var(--imp-color-warning)]'
                : 'bg-[var(--imp-color-primary)]/14 text-[var(--imp-color-primary)]'
            }`}
          >
            <ShieldCheck className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 min-w-0">
              <span className="font-semibold text-[13px] text-[var(--imp-color-text)] truncate">
                {isRu ? 'Центр безопасности' : 'Security Center'}
              </span>
              {pendingCount > 0 ? (
                <span
                  data-testid="security-pending-pill"
                  className="inline-flex items-center gap-1 rounded-full bg-[var(--imp-color-warning)]/16 px-2 py-0.5 text-[10px] font-semibold text-[var(--imp-color-warning)] shrink-0"
                >
                  <span className="h-1.5 w-1.5 rounded-full bg-[var(--imp-color-warning)]" />
                  <span>
                    {pendingCount} {isRu ? 'ожидают' : 'pending'}
                  </span>
                </span>
              ) : (
                <span
                  data-testid="security-clear-pill"
                  className="inline-flex items-center gap-1 rounded-full bg-[var(--imp-color-success)]/14 px-2 py-0.5 text-[10px] font-medium text-[var(--imp-color-success)] shrink-0"
                >
                  <CheckCircle2 className="h-3 w-3" />
                  <span>{isRu ? 'Защищено' : 'All clear'}</span>
                </span>
              )}
            </div>
            <p className="text-[11px] text-[var(--imp-color-text-muted)] truncate">
              {currentSession?.device_name
                ? `${isRu ? 'Текущее' : 'This device'}: ${currentSession.device_name}`
                : isRu
                  ? 'Запросы подтверждения, коды входа и доверенные устройства'
                  : 'Pending approvals, device codes & trusted devices'}
            </p>
          </div>
        </div>

        {onRefresh && (
          <button
            type="button"
            data-testid="security-refresh-btn"
            onClick={() => void onRefresh()}
            disabled={refreshing}
            aria-label={isRu ? 'Обновить' : 'Refresh'}
            title={isRu ? 'Обновить' : 'Refresh'}
            className={`${
              isSheet ? 'min-h-[44px] min-w-[44px]' : 'h-7 w-7'
            } shrink-0 inline-flex items-center justify-center rounded-[var(--imp-radius-md)] border border-[var(--imp-color-border-subtle)] bg-[var(--imp-color-surface-0)] text-[var(--imp-color-text-muted)] hover:text-[var(--imp-color-text)] hover:bg-[var(--imp-color-surface-2)] transition-colors disabled:opacity-50`}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
          </button>
        )}
      </div>

      {/* Unified 3-Pillar Segmented Switcher */}
      <nav
        aria-label={isRu ? 'Разделы безопасности' : 'Security sections'}
        className="grid grid-cols-3 gap-1 rounded-[var(--imp-radius-md)] border border-[var(--imp-color-border-subtle)] bg-[var(--imp-color-surface-0)] p-1"
      >
        {tabs.map((tab) => {
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              data-testid={`security-tab-${tab.id}`}
              aria-pressed={active}
              onClick={() => setActiveTab(tab.id)}
              className={`inline-flex items-center justify-center gap-1 rounded-[var(--imp-radius-sm)] px-2 ${
                isSheet ? 'min-h-[44px]' : 'min-h-[32px]'
              } text-[11px] font-medium transition-colors min-w-0 ${
                active
                  ? 'bg-[var(--imp-color-surface-1)] text-[var(--imp-color-text)] shadow-xs border border-[var(--imp-color-border-subtle)]'
                  : 'text-[var(--imp-color-text-muted)] hover:text-[var(--imp-color-text)]'
              }`}
            >
              <span className={active ? 'text-[var(--imp-color-primary)]' : ''}>{tab.icon}</span>
              <span className="truncate">{tab.label}</span>
              {tab.badge !== undefined && (
                <span
                  className={`inline-flex min-w-[16px] h-[16px] items-center justify-center rounded-full px-1 text-[10px] font-bold leading-none shrink-0 ${
                    tab.badgeTone === 'warning'
                      ? 'bg-[var(--imp-color-danger)] text-[var(--imp-color-text-on-primary)]'
                      : 'bg-[var(--imp-color-surface-2)] text-[var(--imp-color-text)]'
                  }`}
                >
                  {tab.badge > 99 ? '99+' : tab.badge}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      {/* Non-blocking Gateway Error Notice */}
      {errorEntries.length > 0 && (
        <div className="space-y-1.5">
          {errorEntries.map(([section, message]) => (
            <UiAlert key={section} variant="warning" title={section} message={String(message)} />
          ))}
        </div>
      )}

      {/* Active Security Pillar */}
      <div className="min-w-0 max-w-full">
        {activeTab === 'approvals' && (
          <ApprovalsPanel
            gates={confirmations}
            locale={locale}
            copy={copy.approvals}
            pendingGateId={pendingGateId}
            panelUrl={panelUrl}
            compact={isCompact}
            onDecide={onDecideConfirmation}
            onOpenExternalUrl={onOpenExternalUrl}
          />
        )}

        {activeTab === 'device' && (
          <DeviceVerifyCard
            copy={copy.device}
            busy={approvingDevice}
            denying={denyingDevice}
            compact={isCompact}
            onApprove={onApproveDeviceCode}
            onDeny={onDenyDeviceCode}
          />
        )}

        {activeTab === 'devices' && (
          <SessionsPanel
            sessions={sessions}
            locale={locale}
            copy={copy.sessions}
            pendingSessionId={pendingSessionId}
            revokingOthers={revokingOthers}
            compact={isCompact}
            onRevoke={onRevokeSession}
            onRevokeOthers={onRevokeOtherSessions}
          />
        )}
      </div>

      {/* Footer Quick Link to Full Devices & Security Settings */}
      {onOpenDevicesSettings && (
        <button
          type="button"
          data-testid="security-open-settings-btn"
          onClick={onOpenDevicesSettings}
          className={`w-full ${
            isSheet ? 'min-h-[44px]' : 'min-h-[34px]'
          } rounded-[var(--imp-radius-md)] border border-[var(--imp-color-border-subtle)] bg-[var(--imp-color-surface-0)] hover:bg-[var(--imp-color-surface-2)] px-3 text-[11px] font-medium text-[var(--imp-color-text)] inline-flex items-center justify-center gap-1.5 transition-colors`}
        >
          <span>{isRu ? 'Все устройства и ключи доступа' : 'Manage Devices & Security'}</span>
          <ExternalLink className="h-3 w-3 text-[var(--imp-color-primary)] shrink-0" />
        </button>
      )}
    </div>
  );
};
