import React, { useMemo, useState } from 'react';
import { lookupDeviceCode } from '../../features/verification/deviceLookup';
import { securitySettingsUrl } from '../../lib/panelLinks';
import { canReleaseOnThisDevice } from '../../lib/deviceRelease';
import {
  Activity,
  ChevronRight,
  Cpu,
  Grid2x2,
  LogOut,
  Menu,
  Moon,
  PanelLeftOpen,
  Plus,
  RefreshCw,
  Settings,
  ShieldCheck,
  Sun,
} from 'lucide-react';
import type { ResolvedLocale } from '../../lib/ui-helpers';
import { UnifiedSecurityCenter } from '@imperal/ui-kit/work';
import { CountBadge, IconButton, ListRow } from '@imperal/ui-kit/controls';
import { UnifiedSessionsHubDesktop } from '../../components/UnifiedSessionsHubDesktop';
import { requestOpenAgentChat } from '../../lib/openAgentRequest';
import { useVerificationCenter } from '../verification/useVerificationCenter';
import { MobileSheet } from './MobileSheet';
import { MobileVoiceOverlay } from './MobileVoiceOverlay';
import type { LiveVoiceTurnHooks } from './liveVoicePipeline';
import './mobile.css';
import { textGroup } from '../../lib/i18n';

export type MobileSheetKind =
  | null
  | 'security'
  | 'activity'
  | 'menu'
  | 'byollm'
  | 'apps'
  | 'settings';

export interface MobileUltraShellProps {
  /** Whether the user is signed in (Rust gateway attaches auth headers automatically). */
  signedIn?: boolean;
  /** Signed-in user id for device-key approval signing. */
  userId?: string | null;
  /** Optional legacy token prop for tests/previews; never attached as a header in TS. */
  token?: string | null;
  gatewayUrl?: string;
  panelUrl?: string;
  locale?: ResolvedLocale;
  resolvedTheme: 'dark' | 'light';
  onToggleTheme: () => void;
  onOpenExternalUrl?: (url: string) => void | Promise<void>;
  onLogout?: () => void;
  /** Short badge label for the active model/BYOLLM mode (e.g. "Imperal" or "OpenRouter"). */
  activeModelLabel?: string;
  /** User display email or name shown subtly in the menu sheet. */
  userLabel?: string;
  /** Title of the currently open chat thread displayed cleanly in the single top row. */
  activeThreadTitle?: string;
  /** Opens the Chat Threads drawer directly from the very top row. */
  onOpenThreads?: () => void;
  /** Starts a fresh conversation from the top row. */
  onNewChat?: () => void;
  /** Voice turn callback for MobileVoiceOverlay (returns assistant reply text). */
  onVoiceTurn?: (transcript: string, hooks?: LiveVoiceTurnHooks) => Promise<string>;
  /** Optional controlled open state for the Live Voice overlay (triggered from composer). */
  voiceOpen?: boolean;
  onVoiceOpenChange?: (open: boolean) => void;
  /** Optional preferred TTS voice id. */
  voiceName?: string;
  /** Primary full-screen canvas — Conversations (1-to-1 with Panel). */
  children: React.ReactNode;
  /** Renderers for compact on-demand sheets (no heavy desktop chrome). */
  renderByollm?: () => React.ReactNode;
  renderApps?: () => React.ReactNode;
  renderSettings?: () => React.ReactNode;
}


/**
 * Ultra-minimalist single-row mobile shell for Webbee iOS & Android.
 *
 * Design principles:
 * - Zero second header row: single slim top bar with only genuinely functional controls:
 *   [Chat Threads]   [Active Thread Title]   [+ New Chat] [Menu ≡]
 * - Everything secondary (Security Center, Activity Center, Models/BYOLLM, Apps, Settings,
 *   Theme, Sign out) lives inside the draggable bottom Menu sheet.
 * - Single shared `useVerificationCenter` controller prevents duplicate gateway polling.
 */
export const MobileUltraShell: React.FC<MobileUltraShellProps> = ({
  signedIn,
  userId = null,
  token = null,
  gatewayUrl,
  panelUrl,
  locale = 'en',
  resolvedTheme,
  onToggleTheme,
  onOpenExternalUrl,
  onLogout,
  activeModelLabel,
  userLabel,
  activeThreadTitle,
  onOpenThreads,
  onNewChat,
  onVoiceTurn,
  voiceOpen: controlledVoiceOpen,
  onVoiceOpenChange,
  voiceName,
  children,
  renderByollm,
  renderApps,
  renderSettings,
}) => {
  const c = textGroup<Record<string, string>>(locale, 'mobile.shell.');
  const [activeSheet, setActiveSheet] = useState<MobileSheetKind>(null);
  const [internalVoiceOpen, setInternalVoiceOpen] = useState(false);
  const voiceOpen = controlledVoiceOpen ?? internalVoiceOpen;
  const setVoiceOpen = onVoiceOpenChange ?? setInternalVoiceOpen;

  const isSignedIn = signedIn ?? Boolean(token && token.trim());
  const vc = useVerificationCenter({
    signedIn: isSignedIn,
    userId,
    token,
    gatewayUrl,
    enabled: isSignedIn,
    pollIntervalMs: 15_000,
  });

  const securityBadge = vc.pendingConfirmations.length;
  const activityBadge = useMemo(
    () => vc.agents.filter((a) => a.state === 'wait' || a.state === 'work').length,
    [vc.agents]
  );
  const menuBadge = securityBadge;

  return (
    <div className="imp-mobile-shell" data-testid="mobile-ultra-shell">
      {/* Ultra-minimal single top row: Threads | Thread Title | New Chat + Menu */}
      <header className="imp-mobile-header">
        <div className="imp-mobile-header-inner">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            {onOpenThreads && (
              <IconButton
                size="lg"
                onClick={onOpenThreads}
                label={c.threads}
                data-testid="mobile-header-threads-btn"
                className="shrink-0"
                icon={<PanelLeftOpen className="h-4.5 w-4.5" />}
              />
            )}

            <span
              data-testid="mobile-header-title"
              className="truncate text-[15px] font-semibold tracking-tight text-body"
            >
              {(activeThreadTitle || '').trim() || c.defaultTitle}
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            {onNewChat && (
              <IconButton
                size="lg"
                onClick={onNewChat}
                label={c.newChat}
                data-testid="mobile-header-new-chat-btn"
                icon={<Plus className="h-4.5 w-4.5" />}
              />
            )}

            <IconButton
              size="lg"
              onClick={() => setActiveSheet('menu')}
              label={c.menu}
              data-testid="mobile-header-menu-btn"
              className="relative"
              icon={
                <>
              <Menu className="h-4.5 w-4.5" />
              {menuBadge > 0 && (
                <span
                  data-testid="mobile-menu-badge"
                  className="imp-mobile-header-badge imp-mobile-header-badge--danger"
                >
                  {menuBadge > 99 ? '99+' : menuBadge}
                </span>
              )}
              {menuBadge === 0 && activityBadge > 0 && (
                <span
                  data-testid="mobile-menu-activity-dot"
                  className="absolute right-2 top-2 h-2 w-2 rounded-full bg-primary"
                />
              )}
                </>
              }
            />
          </div>
        </div>
      </header>

      {/* Primary full-bleed Conversations canvas (no second sub-bar row on mobile) */}
      <main className="imp-mobile-main imp-mobile-main--chat">{children}</main>

      {/* Security Center Sheet (UnifiedSecurityCenter) */}
      <MobileSheet
        open={activeSheet === 'security'}
        title={c.security}
        subtitle={c.securitySub}
        onClose={() => setActiveSheet(null)}
        testId="mobile-sheet-security"
        headerAction={
          <IconButton
            size="lg"
            onClick={() => void vc.refresh()}
            disabled={vc.refreshing}
            label={c.refresh}
            icon={<RefreshCw className={`h-4 w-4 ${vc.refreshing ? 'animate-spin' : ''}`} />}
          />
        }
      >
        <div className="p-3">
          <UnifiedSecurityCenter
            onLookupDeviceCode={lookupDeviceCode}
            canReleaseHere={canReleaseOnThisDevice()}
            confirmations={vc.confirmations}
            sessions={vc.sessions}
            locale={locale}
            variant="sheet"
            panelUrl={panelUrl}
            pendingGateId={vc.pendingGateId}
            pendingSessionId={vc.pendingSessionId}
            revokingOthers={vc.revokingOthers}
            approvingDevice={vc.approvingDevice}
            denyingDevice={vc.denyingDevice}
            refreshing={vc.refreshing}
            errors={vc.snapshot.errors}
            onRefresh={vc.refresh}
            onDecideConfirmation={vc.decideConfirmation}
            onApproveDeviceCode={vc.approveDeviceCode}
            onDenyDeviceCode={vc.denyDeviceCode}
            onRevokeSession={vc.revokeSession}
            onRevokeOtherSessions={vc.revokeOtherSessions}
            onOpenExternalUrl={onOpenExternalUrl}
            onApproveDeviceKey={vc.approvePendingDeviceKey}
            onDenyDeviceKey={vc.denyPendingDeviceKey}
            approveDeviceKeyHref={securitySettingsUrl(panelUrl)}
            signInRequests={vc.signInRequests}
            onApproveSignInRequest={vc.approveSignInRequest}
            onDenySignInRequest={vc.denySignInRequest}
          />
        </div>
      </MobileSheet>

      {/* Sessions & Agents Hub Sheet (UnifiedSessionsHub) */}
      <MobileSheet
        open={activeSheet === 'activity'}
        title={c.activity}
        subtitle={c.activitySub}
        onClose={() => setActiveSheet(null)}
        testId="mobile-sheet-activity"
        headerAction={
          <IconButton
            size="lg"
            onClick={() => void vc.refresh()}
            disabled={vc.refreshing}
            label={c.refresh}
            icon={<RefreshCw className={`h-4 w-4 ${vc.refreshing ? 'animate-spin' : ''}`} />}
          />
        }
      >
        <div className="p-3">
          <UnifiedSessionsHubDesktop
            agents={vc.agents}
            rooms={vc.rooms}
            variant="sheet"
            refreshing={vc.refreshing}
            onRefresh={() => vc.refresh()}
            onOpenAgentChat={(agent) => {
              setActiveSheet(null);
              if (agent?.id) requestOpenAgentChat(agent.id);
            }}
            onOpenPendingControl={() => setActiveSheet('security')}
            pendingAttentionCount={securityBadge}
            pendingConfirmations={vc.pendingConfirmations}
            pendingGateId={vc.pendingGateId}
            onDecideConfirmation={vc.decideConfirmation}
          />
        </div>
      </MobileSheet>

      {/* Draggable Bottom Menu Sheet (all secondary actions consolidated here) */}
      <MobileSheet
        open={activeSheet === 'menu'}
        title={c.menu}
        subtitle={userLabel || c.menuSub}
        height="auto"
        onClose={() => setActiveSheet(null)}
        testId="mobile-sheet-menu"
      >
        <div className="space-y-1.5 p-3">
          <ListRow
            onClick={() => setActiveSheet('security')}
            data-testid="mobile-menu-security"
            leading={
              <span className="imp-mobile-menu-icon relative">
                <ShieldCheck className="h-4 w-4 text-primary" />
              </span>
            }
            title={c.security}
            description={c.securitySub}
            meta={<CountBadge count={securityBadge} tone="danger" data-testid="mobile-security-badge" />}
            actions={<ChevronRight className="h-4 w-4 shrink-0 text-muted" />}
          />

          <ListRow
            onClick={() => setActiveSheet('activity')}
            data-testid="mobile-menu-activity"
            leading={
              <span className="imp-mobile-menu-icon">
                <Activity className="h-4 w-4 text-primary" />
              </span>
            }
            title={c.activity}
            description={c.activitySub}
            meta={<CountBadge count={activityBadge} tone="primary" data-testid="mobile-activity-badge" />}
            actions={<ChevronRight className="h-4 w-4 shrink-0 text-muted" />}
          />

          {renderByollm && (
            <ListRow
              onClick={() => setActiveSheet('byollm')}
              data-testid="mobile-menu-byollm"
              leading={
                <span className="imp-mobile-menu-icon">
                  <Cpu className="h-4 w-4 text-primary" />
                </span>
              }
              title={c.byollm}
              description={activeModelLabel ? `${activeModelLabel} · ${c.byollmSub}` : c.byollmSub}
              actions={<ChevronRight className="h-4 w-4 shrink-0 text-muted" />}
            />
          )}

          {renderApps && (
            <ListRow
              onClick={() => setActiveSheet('apps')}
              data-testid="mobile-menu-apps"
              leading={
                <span className="imp-mobile-menu-icon">
                  <Grid2x2 className="h-4 w-4 text-primary" />
                </span>
              }
              title={c.apps}
              description={c.appsSub}
              actions={<ChevronRight className="h-4 w-4 shrink-0 text-muted" />}
            />
          )}

          {renderSettings && (
            <ListRow
              onClick={() => setActiveSheet('settings')}
              data-testid="mobile-menu-settings"
              leading={
                <span className="imp-mobile-menu-icon">
                  <Settings className="h-4 w-4 text-body" />
                </span>
              }
              title={c.settings}
              description={c.settingsSub}
              actions={<ChevronRight className="h-4 w-4 shrink-0 text-muted" />}
            />
          )}

          <div className="my-2 border-t divide-hairline" />

          <ListRow
            onClick={onToggleTheme}
            data-testid="mobile-menu-theme"
            leading={
              <span className="imp-mobile-menu-icon">
                {resolvedTheme === 'dark' ? (
                  <Sun className="h-4 w-4 text-primary" />
                ) : (
                  <Moon className="h-4 w-4 text-primary" />
                )}
              </span>
            }
            title={resolvedTheme === 'dark' ? c.themeLight : c.themeDark}
          />

          {onLogout && (
            <ListRow
              onClick={() => {
                setActiveSheet(null);
                onLogout();
              }}
              data-testid="mobile-menu-logout"
              leading={
                <span className="imp-mobile-menu-icon">
                  <LogOut className="h-4 w-4 text-danger" />
                </span>
              }
              title={<span className="text-danger">{c.signOut}</span>}
            />
          )}
        </div>
      </MobileSheet>

      {/* Account-wide BYOLLM Sheet */}
      {renderByollm && (
        <MobileSheet
          open={activeSheet === 'byollm'}
          title={c.byollm}
          subtitle={c.byollmSub}
          onClose={() => setActiveSheet(null)}
          testId="mobile-sheet-byollm"
        >
          <div className="p-3">{renderByollm()}</div>
        </MobileSheet>
      )}

      {/* Apps Sheet */}
      {renderApps && (
        <MobileSheet
          open={activeSheet === 'apps'}
          title={c.apps}
          subtitle={c.appsSub}
          onClose={() => setActiveSheet(null)}
          testId="mobile-sheet-apps"
        >
          <div className="p-2">{renderApps()}</div>
        </MobileSheet>
      )}

      {/* Settings Sheet */}
      {renderSettings && (
        <MobileSheet
          open={activeSheet === 'settings'}
          title={c.settings}
          subtitle={c.settingsSub}
          onClose={() => setActiveSheet(null)}
          testId="mobile-sheet-settings"
        >
          <div className="p-2">{renderSettings()}</div>
        </MobileSheet>
      )}

      {/* Live Voice Overlay */}
      {onVoiceTurn && (
        <MobileVoiceOverlay
          open={voiceOpen}
          locale={locale}
          voiceId={voiceName}
          onClose={() => setVoiceOpen(false)}
          onSendVoiceMessage={onVoiceTurn}
        />
      )}
    </div>
  );
};
