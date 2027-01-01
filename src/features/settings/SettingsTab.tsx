import { saveAccountVoice, type VoiceReplyMode } from '../../lib/voicePrefs';
import { getKvStringSync, setKvStringSync } from '../../lib/kvState';
import { PAGE_BAR_H } from '@imperal/ui-kit/shell';
import { AppVersionChip } from '../../components/AppVersionChip';
import React, { useState, useEffect, useCallback } from 'react';
import { ServerConnections } from '../../components/ServerConnections';
import { RemoteControlPanel } from '../../components/RemoteControlPanel';
import { OsFileAccessBanner } from '../../components/OsFileAccessBanner';
import { CacheSettingsBlock } from './CacheSettingsBlock';
import { LOCALES, tx } from '../../lib/i18n';
import {
  User,
  Palette,
  Terminal,
  Server,
  Bell,
  LogOut,
  CheckCircle2,
  RotateCcw,
  RefreshCw,
  ShieldCheck,
  Compass,
  Zap,
  AlertCircle,
  Cpu,
  Volume2,
  Laptop,
  HardDrive,
  Sliders,
  Globe,
  Smartphone,
  Trash2,
  Loader2,
  Share2,
  Users,
} from 'lucide-react';
import { invokeCommand } from '../../lib/bridge';
import { DEFAULT_GATEWAY_URL, DEFAULT_PANEL_URL, isValidGatewayUrl } from '../../lib/imperalConfig';
import { HISTORY_WIDTH, UI_SCALE } from '../../lib/uiLayout';
import { api, isAdminUser, type AuthSessionItem } from '../../lib/api';
import {
  notifyWebbeeAttention,
  playWebbeeNotificationSound,
} from '../../lib/notifications';
import {
  formatIsoShort,
  formatUnixRelative,
  isPreviewRuntime,
  UiBadge,
  UiEmpty,
  useI18n,
} from '../../lib/ui-helpers';
import { ShareModal } from '../coworking/ShareModal';
import {
  getDefaultCentralShareTransport,
  saveLocalShares,
  syncCloudShares,
  type CloudSharesSyncMode,
} from '../coworking/centralShareStore';
import { ByollmTab } from '../byollm/ByollmTab';
import {
  VOICE_SPEED_OPTIONS,
  VOICE_SPEED_STORAGE_KEY,
  formatVoiceSpeed,
  loadSavedVoiceSpeed,
  mobileAudioPlayer,
  normalizeVoiceSpeed,
  type VoicePlaybackSpeed,
} from '../mobile/mobileVoice';
import {
  getSettingsEffectsMode,
  resolveVisualEffects,
  withSettingsEffectsMode,
  type VisualEffectsDisableReason,
  type VisualEffectsMode,
} from '../../lib/visualEffects';
import type { AgentMode, CloudAgency, CloudRole, CloudShareRecord, DesktopSettings, ModelTier, SystemResourcesInfo, ThemeMode, UserAccount, VoiceOption, VoiceReplyPref } from '@imperal/ui-kit/work';
import { Button, Checkbox, Input, ListRow, SegmentedControl, Select, Slider } from '@imperal/ui-kit/controls';

export type SettingsSection =
  | 'account'
  | 'ai'
  | 'devices'
  | 'appearance'
  | 'voice'
  | 'machine'
  | 'connection'
  | 'servers';

export interface SettingsTabProps {
  user: UserAccount | null;
  settings: DesktopSettings;
  resolvedTheme: 'dark' | 'light';
  initialSection?: SettingsSection;
  onSaveSettings: (next: DesktopSettings) => Promise<void>;
  onResetSettings: () => Promise<void>;
  onLogout: () => void;
  onOpenWizard?: () => void;
  /** Hide desktop-only hardware/terminal sections on mobile (iOS/Android). */
  mobileCompact?: boolean;
}

interface CloudPanelSettings {
  confirmation_enabled?: boolean;
  confirmation_actions?: {
    destructive?: boolean;
    write?: boolean;
  };
  confirmation_ttl?: number;
  max_tool_rounds?: number;
  max_response_tokens?: number;
  history_ttl_days?: number;
}

interface CloudStatusSnapshot {
  ok?: boolean;
  settings?: CloudPanelSettings;
  wallet?: {
    balance_tokens?: number;
    balance?: number;
    plan?: string;
    status?: string;
  };
}

export function SettingsTab({
  user,
  settings,
  resolvedTheme,
  initialSection,
  onSaveSettings,
  onResetSettings,
  onLogout,
  onOpenWizard,
  mobileCompact = false,
}: SettingsTabProps) {
  const { t, locale } = useI18n();

  const [section, setSection] = useState<SettingsSection>(() => {
    if (initialSection) return initialSection;
    if (typeof window !== 'undefined') {
      const tab = new URLSearchParams(window.location.search).get('tab')?.toLowerCase();
      if (tab === 'byollm' || tab === 'ai') return 'ai';
      if (tab === 'devices' || tab === 'sessions') return 'devices';
      if (tab === 'voice') return 'voice';
      if (tab === 'appearance') return 'appearance';
      if (tab === 'machine' || tab === 'ram' || tab === 'terminal') return 'machine';
      if (tab === 'connection') return 'connection';
      if (tab === 'servers' || tab === 'ssh' || tab === 'connections') return 'servers';
    }
    return 'account';
  });

  useEffect(() => {
    if (initialSection) {
      setSection(initialSection);
    }
  }, [initialSection]);
  const [draft, setDraft] = useState<DesktopSettings>(settings);
  const [saving, setSaving] = useState(false);
  const [savedToast, setSavedToast] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cloudInfo, setCloudInfo] = useState<CloudStatusSnapshot | null>(null);
  const [loadingCloud, setLoadingCloud] = useState(false);
  const [cloudDraft, setCloudDraft] = useState<CloudPanelSettings>({});
  const [savingCloud, setSavingCloud] = useState(false);

  // Connected Devices (live /v1/auth/sessions)
  const [sessions, setSessions] = useState<AuthSessionItem[]>([]);
  const [loadingSessions, setLoadingSessions] = useState(false);
  const [sessionsError, setSessionsError] = useState<string | null>(null);
  const [pendingSessionId, setPendingSessionId] = useState<string | null>(null);
  const [confirmingSessionId, setConfirmingSessionId] = useState<string | null>(null);
  const [confirmingRevokeOthers, setConfirmingRevokeOthers] = useState(false);
  const [revokingOthers, setRevokingOthers] = useState(false);
  const [sessionsFeedback, setSessionsFeedback] = useState<{
    kind: 'success' | 'error';
    message: string;
  } | null>(null);

  // Self-service account deletion (§7.3: hidden for protected owners)
  const [deleteAccountOpen, setDeleteAccountOpen] = useState(false);
  const [deleteConfirmEmail, setDeleteConfirmEmail] = useState('');
  const [deletePassword, setDeletePassword] = useState('');
  const [deleteEmailCode, setDeleteEmailCode] = useState('');
  const [deletingAccount, setDeletingAccount] = useState(false);
  const [deleteAccountError, setDeleteAccountError] = useState<string | null>(null);

  const userExt = user as (UserAccount & {
    role?: string;
    is_protected_owner?: boolean;
    can_self_delete?: boolean;
  }) | null;
  const canDeleteOwnAccount = Boolean(
    userExt &&
      String(userExt.role || '').trim().toLowerCase() !== 'owner' &&
      userExt.is_protected_owner !== true &&
      userExt.can_self_delete !== false
  );
  const deleteEmailMatches = Boolean(
    userExt?.email &&
      deleteConfirmEmail.trim().toLowerCase() === userExt.email.trim().toLowerCase()
  );

  const handleDeleteOwnAccount = async () => {
    if (!canDeleteOwnAccount || !deleteEmailMatches || deletingAccount) return;
    setDeletingAccount(true);
    setDeleteAccountError(null);
    try {
      const payload = {
        confirm_phrase: deleteConfirmEmail.trim(),
        password: deletePassword.trim() || undefined,
        email_code: deleteEmailCode.trim() || undefined,
      };
      if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) {
        await invokeCommand('delete_my_account', {
          confirm_phrase: payload.confirm_phrase,
          password: payload.password ?? null,
          email_code: payload.email_code ?? null,
        });
      } else {
        await api.deleteMyAccount(payload);
      }
      setDeleteAccountOpen(false);
      onLogout();
    } catch (err) {
      setDeleteAccountError(
        err instanceof Error ? err.message : tx('settingsTab.delete_account_failed')
      );
    } finally {
      setDeletingAccount(false);
    }
  };

  // Host Machine Resources (RAM / CPU cores / OS)
  const [sysResources, setSysResources] = useState<SystemResourcesInfo | null>(null);

  // Centralized Account Sharing (POST/GET /v1/shares with resource_type='account', resource_id=uid)
  const [accountShareOpen, setAccountShareOpen] = useState(false);
  const [accountShares, setAccountShares] = useState<CloudShareRecord[]>([]);
  const [accountSharesSyncMode, setAccountSharesSyncMode] = useState<CloudSharesSyncMode | null>(null);
  const [accountAgencies, setAccountAgencies] = useState<CloudAgency[]>([]);
  const [accountRoles, setAccountRoles] = useState<CloudRole[]>([]);

  const accountResourceId = (user?.imperal_id || user?.user_id || '').trim();
  const isAdminAccount = isAdminUser(user);
  const loadAccountShares = useCallback(async () => {
    if (isPreviewRuntime()) {
      setAccountSharesSyncMode('cloud');
      return;
    }
    const transport = getDefaultCentralShareTransport();
    const [shareRes, agenciesRes, rolesRes] = await Promise.all([
      syncCloudShares(transport),
      isAdminAccount ? transport.listAgencies().catch(() => [] as CloudAgency[]) : Promise.resolve([] as CloudAgency[]),
      isAdminAccount ? transport.listRoles().catch(() => [] as CloudRole[]) : Promise.resolve([] as CloudRole[]),
    ]);
    setAccountSharesSyncMode(shareRes.mode);
    setAccountShares(shareRes.shares);
    setAccountAgencies(agenciesRes);
    setAccountRoles(rolesRes);
  }, [isAdminAccount]);

  useEffect(() => {
    if (section === 'account' || accountShareOpen) {
      void loadAccountShares();
    }
  }, [section, accountShareOpen, loadAccountShares]);

  const activeAccountSharesCount = accountShares.filter(
    (s) =>
      s.resource_type === 'account' &&
      s.resource_id === accountResourceId &&
      s.direction !== 'incoming' &&
      !['revoked', 'declined', 'expired'].includes(String(s.status || ''))
  ).length;

  // Voice preferences
  const [voices, setVoices] = useState<VoiceOption[]>([]);
  const [voicePref, setVoicePref] = useState<VoiceReplyPref>({ reply_mode: 'off', voice: '' });
  const [voiceSpeed, setVoiceSpeed] = useState<VoicePlaybackSpeed>(() => loadSavedVoiceSpeed());
  const [loadingVoice, setLoadingVoice] = useState(false);
  const [savingVoice, setSavingVoice] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onSpeedChanged = (e: Event) => {
      const detail = (e as CustomEvent<number>).detail;
      setVoiceSpeed(normalizeVoiceSpeed(detail ?? loadSavedVoiceSpeed()));
    };
    const onStorage = (e: StorageEvent) => {
      if (e.key === VOICE_SPEED_STORAGE_KEY) {
        setVoiceSpeed(loadSavedVoiceSpeed());
      }
    };
    window.addEventListener('webbee-voice-speed-changed', onSpeedChanged);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener('webbee-voice-speed-changed', onSpeedChanged);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  useEffect(() => {
    setDraft(settings);
  }, [settings]);

  const loadCloudSettings = useCallback(async () => {
    setLoadingCloud(true);
    try {
      const res = await invokeCommand<CloudStatusSnapshot>('get_cloud_user_settings');
      setCloudInfo(res);
      if (res?.settings && typeof res.settings === 'object') {
        setCloudDraft(res.settings);
      }
    } catch {
      setCloudInfo(null);
    } finally {
      setLoadingCloud(false);
    }
  }, []);

  const loadSessions = useCallback(async () => {
    setLoadingSessions(true);
    setSessionsError(null);
    try {
      const list = await api.listAuthSessions();
      setSessions(list);
    } catch (err) {
      setSessionsError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingSessions(false);
    }
  }, []);

  const loadSystemResources = useCallback(async () => {
    try {
      const info = await invokeCommand<SystemResourcesInfo>('get_system_resources');
      if (info && typeof info === 'object') {
        setSysResources(info);
      }
    } catch {
      // ignore if unavailable
    }
  }, []);

  const handleRevokeSession = useCallback(
    async (sessionId: string) => {
      setPendingSessionId(sessionId);
      setSessionsFeedback(null);
      try {
        await api.revokeAuthSession(sessionId);
        setSessions((prev) => prev.filter((s) => s.session_id !== sessionId));
        setConfirmingSessionId(null);
        setSessionsFeedback({
          kind: 'success',
          message: tx('settingsTab.session_revoked'),
        });
      } catch (err) {
        setConfirmingSessionId(null);
        setSessionsFeedback({
          kind: 'error',
          message: err instanceof Error ? err.message : String(err),
        });
      } finally {
        setPendingSessionId(null);
      }
    },
    [locale]
  );

  const handleRevokeOtherSessions = useCallback(async () => {
    setRevokingOthers(true);
    setSessionsFeedback(null);
    try {
      await api.revokeOtherAuthSessions();
      setSessions((prev) => prev.filter((s) => s.is_current));
      setConfirmingRevokeOthers(false);
      setSessionsFeedback({
        kind: 'success',
        message: tx('settingsTab.all_other_sessions_signed_out'),
      });
    } catch (err) {
      setConfirmingRevokeOthers(false);
      setSessionsFeedback({
        kind: 'error',
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setRevokingOthers(false);
    }
  }, [locale]);

  const handleSaveCloudPanelSettings = useCallback(async () => {
    setSavingCloud(true);
    setError(null);
    try {
      const patch: CloudPanelSettings = {
        confirmation_enabled: Boolean(cloudDraft.confirmation_enabled),
        confirmation_actions: {
          destructive: cloudDraft.confirmation_actions?.destructive ?? true,
          write: cloudDraft.confirmation_actions?.write ?? false,
        },
        max_tool_rounds:
          typeof cloudDraft.max_tool_rounds === 'number'
            ? Math.max(1, Math.min(50, cloudDraft.max_tool_rounds))
            : undefined,
        max_response_tokens:
          typeof cloudDraft.max_response_tokens === 'number'
            ? Math.max(1000, Math.min(64000, cloudDraft.max_response_tokens))
            : undefined,
        history_ttl_days:
          typeof cloudDraft.history_ttl_days === 'number'
            ? Math.max(1, Math.min(90, cloudDraft.history_ttl_days))
            : undefined,
      };
      const updated = await invokeCommand<CloudStatusSnapshot>('update_cloud_user_settings', {
        patch,
      });
      if (updated?.settings) {
        setCloudInfo((prev) => ({ ...(prev || {}), ...updated }));
        setCloudDraft(updated.settings);
        if (typeof window !== 'undefined') {
          window.dispatchEvent(
            new CustomEvent('webbee-cloud-settings-updated', {
              detail: {
                enabled: Boolean(updated.settings.confirmation_enabled),
                destructive: updated.settings.confirmation_actions?.destructive ?? true,
                write: updated.settings.confirmation_actions?.write ?? false,
              },
            })
          );
        }
      }
      setSavedToast(
        tx('settingsTab.cloud_panel_settings_synced')
      );
      setTimeout(() => setSavedToast(null), 2600);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingCloud(false);
    }
  }, [cloudDraft, locale]);

  const loadVoiceData = useCallback(async () => {
    setLoadingVoice(true);
    try {
      const [vRes, prefRes] = await Promise.allSettled([
        invokeCommand<{ voices?: VoiceOption[] } | VoiceOption[]>('voice_list_voices'),
        invokeCommand<VoiceReplyPref>('voice_get_reply_pref'),
      ]);
      if (vRes.status === 'fulfilled' && vRes.value) {
        const arr = Array.isArray(vRes.value)
          ? vRes.value
          : Array.isArray(vRes.value.voices)
            ? vRes.value.voices
            : [];
        setVoices(arr);
      }
      if (prefRes.status === 'fulfilled' && prefRes.value && typeof prefRes.value === 'object') {
        const rawMode = String(prefRes.value.reply_mode || 'off').toLowerCase();
        let resolvedMode: VoiceReplyPref['reply_mode'] = 'off';
        if (rawMode === 'when_spoken' || rawMode === 'always') {
          resolvedMode = rawMode;
        } else if (rawMode === 'on') {
          const savedLocal = getKvStringSync('webbee_voice_reply_mode_pref', [
            'webbee_voice_reply_mode_pref',
          ]);
          resolvedMode = savedLocal === 'always' ? 'always' : 'when_spoken';
        }
        setVoicePref({
          reply_mode: resolvedMode,
          voice: prefRes.value.voice || '',
        });
      }
    } finally {
      setLoadingVoice(false);
    }
  }, []);

  useEffect(() => {
    loadCloudSettings();
    loadVoiceData();
    loadSessions();
    loadSystemResources();
  }, [loadCloudSettings, loadVoiceData, loadSessions, loadSystemResources]);

  const isDirty = JSON.stringify(draft) !== JSON.stringify(settings);

  const handleSave = async (nextDraft: DesktopSettings = draft) => {
    setError(null);
    if (!isValidGatewayUrl(nextDraft.gateway_url)) {
      setError(
        tx('settingsTab.server_url_must_use_https')
      );
      return;
    }
    setSaving(true);
    try {
      await onSaveSettings(nextDraft);
      api.setBaseUrl(nextDraft.gateway_url.trim().replace(/\/+$/, ''));
      setKvStringSync(
        'imp_gateway_url',
        nextDraft.gateway_url.trim().replace(/\/+$/, ''),
        ['imp_gateway_url']
      );
      setSavedToast(t('settings.saved_toast'));
      setTimeout(() => setSavedToast(null), 2600);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleReset = async () => {
    setError(null);
    setSaving(true);
    try {
      await onResetSettings();
      setSavedToast(t('settings.reset_toast'));
      setTimeout(() => setSavedToast(null), 2600);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const patchDraft = <K extends keyof DesktopSettings>(key: K, value: DesktopSettings[K]) => {
    setDraft((prev) => ({ ...prev, [key]: value }));
  };

  const handleSaveVoicePref = async (nextPref: VoiceReplyPref) => {
    setVoicePref(nextPref);
    setKvStringSync('webbee_voice_reply_mode_pref', nextPref.reply_mode, [
      'webbee_voice_reply_mode_pref',
    ]);
    if (typeof window !== 'undefined') {
      try {
        window.dispatchEvent(
          new CustomEvent('webbee-voice-reply-pref-changed', { detail: nextPref })
        );
      } catch {
        // ignore event errors
      }
    }
    setSavingVoice(true);
    try {
      // the account holds the mode for every device (off | always | when_spoken), the old door too
      await saveAccountVoice({ reply_mode: nextPref.reply_mode as VoiceReplyMode, voice: nextPref.voice || undefined });
      setSavedToast(tx('settingsTab.voice_preferences_updated'));
      setTimeout(() => setSavedToast(null), 2200);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingVoice(false);
    }
  };

  const balanceValue =
    cloudInfo?.wallet?.balance_tokens ??
    cloudInfo?.wallet?.balance ??
    user?.balance_tokens ??
    user?.balance;

  const navItems: Array<{ id: SettingsSection; label: string; desc: string; icon: React.ReactNode }> = [
    {
      id: 'account',
      label: t('settings.nav_account'),
      desc: t('settings.nav_account_desc'),
      icon: <User className="h-4 w-4" />,
    },
    {
      id: 'devices',
      label: t('settings.nav_devices'),
      desc: t('settings.nav_devices_desc'),
      icon: <Laptop className="h-4 w-4" />,
    },
    {
      id: 'ai',
      label: t('settings.nav_ai'),
      desc: t('settings.nav_ai_desc'),
      icon: <Cpu className="h-4 w-4" />,
    },
    {
      id: 'appearance',
      label: t('settings.nav_appearance'),
      desc: t('settings.nav_appearance_desc'),
      icon: <Palette className="h-4 w-4" />,
    },
    {
      id: 'voice',
      label: t('settings.nav_voice'),
      desc: t('settings.nav_voice_desc'),
      icon: <Volume2 className="h-4 w-4" />,
    },
    ...(!mobileCompact
      ? [
          {
            id: 'machine' as SettingsSection,
            label: t('settings.nav_machine'),
            desc: t('settings.nav_machine_desc'),
            icon: <Terminal className="h-4 w-4" />,
          },
        ]
      : []),
    {
      id: 'servers',
      label: 'Cloud SSH',
      desc: tx('settingsTab.servers_where_webbee_runs_commands'),
      icon: <Server className="h-4 w-4" />,
    },
    {
      id: 'connection',
      label: t('settings.nav_connection'),
      desc: t('settings.nav_connection_desc'),
      icon: <Server className="h-4 w-4" />,
    },
  ];

  return (
    <div className="flex flex-col md:flex-row h-full w-full pane-app overflow-hidden">
      {/* Left Settings Navigation */}
      {/* the one layout of every screen (components/SidebarSection): same sidebar width, top, rows and page bar */}
      <aside className="w-full md:w-72 border-b md:border-b-0 md:border-r divide-hairline pane-panel flex flex-col shrink-0">
        <div className={`${PAGE_BAR_H} px-4 border-b divide-hairline flex flex-col justify-center shrink-0`}>
          <h2 className="text-sm font-semibold text-body">{t('settings.title')}</h2>
          <p className="hidden md:block text-xs text-muted truncate">{t('settings.subtitle')}</p>
        </div>

        <nav className="p-2 flex flex-wrap md:flex-nowrap md:flex-col gap-0.5 md:overflow-y-auto md:flex-1">
          {navItems.map((item) => {
            const active = section === item.id;
            return (
              <ListRow
                key={item.id}
                size="sm"
                selected={active}
                onClick={() => setSection(item.id)}
                className="shrink-0 md:shrink"
                leading={<span className={active ? 'text-primary' : 'text-muted'}>{item.icon}</span>}
                title={item.label}
                description={<span className="hidden md:block truncate">{item.desc}</span>}
              />
            );
          })}
        </nav>

        <div className="hidden md:flex p-3 border-t divide-hairline flex-col gap-2">
          {/* About: the version and updates (owner 12-13) */}
          <AppVersionChip variant="about" />
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
        {/* Sticky Action Bar */}
        <div className={`${PAGE_BAR_H} px-4 sm:px-6 border-b divide-hairline pane-panel flex items-center justify-between gap-3 shrink-0`}>
          <div className="flex items-center gap-2 min-w-0">
            {savedToast && (
              <span className="inline-flex items-center gap-1.5 text-xs text-body">
                <span className="status-dot status-dot-work" />
                <span className="truncate">{savedToast}</span>
              </span>
            )}
            {error && (
              <span className="inline-flex items-center gap-1.5 text-xs text-danger">
                <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">{error}</span>
              </span>
            )}
            {!savedToast && !error && (
              <span className="text-xs text-muted truncate">
                {isDirty ? t('settings.unsaved') : t('settings.synced')}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <Button
              onClick={handleReset}
              disabled={saving}
              size="xs"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>{t('settings.reset')}</span>
            </Button>
            <Button variant="primary"
              onClick={() => handleSave()}
              disabled={saving || !isDirty}
              className="border text-sm transition-opacity"
            >
              <CheckCircle2 className="h-3.5 w-3.5" />
              <span>{saving ? t('settings.saving') : t('settings.save')}</span>
            </Button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-4 sm:p-6">
          <div className="max-w-3xl flex flex-col gap-5">
            {/* ACCOUNT SECTION */}
            {section === 'account' && (
              <>
                <div className="surface border p-5">
                  <div className="flex flex-wrap items-center justify-between gap-4 mb-4">
                    <div className="flex items-center gap-3.5">
                      <div className="h-12 w-12 pill-shape state-selected border flex items-center justify-center text-lg font-bold text-primary">
                        {(user?.nickname || user?.email || 'W')[0].toUpperCase()}
                      </div>
                      <div>
                        <div className="text-sm font-semibold text-body flex items-center gap-2">
                          <span>{user?.nickname || 'Imperal User'}</span>
                          <span className="badge badge-primary text-2xs py-0.5 font-mono font-semibold uppercase">
                            {cloudInfo?.wallet?.plan || user?.plan || 'free'}
                          </span>
                        </div>
                        <div className="text-xs text-muted font-mono mt-0.5">
                          {user?.email || '-'}
                        </div>
                      </div>
                    </div>

                    <Button
                      onClick={loadCloudSettings}
                      disabled={loadingCloud}
                      size="xs"
                    >
                      <RefreshCw className={`h-3.5 w-3.5 ${loadingCloud ? 'animate-spin' : ''}`} />
                      <span>{t('chat.refresh')}</span>
                    </Button>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 border-t divide-hairline pt-4 text-xs">
                    <div className="p-3 surface border">
                      <span className="text-xs text-muted block mb-1">Imperal ID</span>
                      <code className="text-body font-mono text-xs break-all">
                        {user?.imperal_id || user?.user_id || '-'}
                      </code>
                    </div>
                    <div className="p-3 surface border">
                      <span className="text-xs text-muted block mb-1">
                        {tx('settingsTab.plan_status')}
                      </span>
                      <span className="inline-flex items-center gap-1.5 font-medium text-body capitalize">
                        <span className="status-dot status-dot-work" />
                        <span>{cloudInfo?.wallet?.status || user?.plan_status || 'active'}</span>
                      </span>
                    </div>
                    <div className="p-3 surface border">
                      <span className="text-xs text-muted block mb-1">{t('app.tokens_balance')}</span>
                      <span className="text-body font-mono font-semibold text-sm">
                        {typeof balanceValue === 'number'
                          ? balanceValue.toLocaleString()
                          : '-'}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="surface border p-5">
                  <h3 className="text-sm font-semibold text-body">
                    {tx('settingsTab.unified_ecosystem_auth_memory')}
                  </h3>
                  <p className="text-xs text-muted mt-1 leading-relaxed">
                    {tx('settingsTab.webbee_desktop_shares_the_same')}
                  </p>
                </div>

                {accountResourceId && (
                  <div className="surface border p-5" data-testid="settings-account-sharing-card">
                    <div className="flex flex-wrap items-center justify-between gap-4">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2 text-sm font-semibold text-body">
                          <Users className="h-4 w-4 shrink-0" />
                          <span>{tx('settingsTab.account_sharing_title')}</span>
                          {activeAccountSharesCount > 0 && (
                            <span className="badge badge-primary text-2xs py-0.5 font-mono">
                              {activeAccountSharesCount}
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-muted mt-1 leading-relaxed">
                          {tx('settingsTab.account_sharing_desc')}
                        </p>
                      </div>
                      <Button
                        variant="secondary"
                        size="sm"
                        data-testid="settings-share-account-btn"
                        onClick={() => setAccountShareOpen(true)}
                        className="shrink-0"
                      >
                        <Share2 className="h-3.5 w-3.5 shrink-0" />
                        <span>{tx('settingsTab.account_sharing_btn')}</span>
                      </Button>
                    </div>
                  </div>
                )}

                <div className="notice notice-danger p-5">
                  <div className="flex flex-wrap items-center justify-between gap-4">
                    <div>
                      <div className="text-sm font-semibold text-body">{t('settings.logout')}</div>
                      <p className="text-xs text-muted mt-0.5">{t('settings.logout_desc')}</p>
                    </div>
                    <Button variant="danger"
                      onClick={onLogout}
                      className="text-sm transition-opacity shrink-0"
                    >
                      <LogOut className="h-3.5 w-3.5" />
                      <span>{t('settings.logout')}</span>
                    </Button>
                  </div>
                </div>

                {canDeleteOwnAccount && (
                  <div
                    className="notice notice-danger p-5 flex flex-col gap-3"
                    data-testid="settings-delete-account-card"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-4">
                      <div className="min-w-0 flex-1">
                        <div className="text-sm font-semibold text-danger flex items-center gap-2">
                          <Trash2 className="h-4 w-4 shrink-0" />
                          <span>{tx('settingsTab.delete_account_title')}</span>
                        </div>
                        <p className="text-xs text-muted mt-1 leading-relaxed">
                          {tx('settingsTab.delete_account_desc')}
                        </p>
                      </div>
                      {!deleteAccountOpen && (
                        <Button
                          variant="danger"
                          size="sm"
                          data-testid="settings-delete-account-open-btn"
                          onClick={() => {
                            setDeleteAccountOpen(true);
                            setDeleteAccountError(null);
                          }}
                          className="shrink-0"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          <span>{tx('settingsTab.delete_account_btn')}</span>
                        </Button>
                      )}
                    </div>

                    {deleteAccountOpen && (
                      <div
                        className="flex flex-col gap-2.5 pt-3 border-t divide-hairline"
                        data-testid="settings-delete-account-form"
                      >
                        <label className="flex flex-col gap-1 text-xs text-muted">
                          <span>
                            {tx('settingsTab.delete_account_confirm_email', {
                              email: userExt?.email || '',
                            })}
                          </span>
                          <Input
                            type="email"
                            size="sm"
                            data-testid="settings-delete-account-email-input"
                            value={deleteConfirmEmail}
                            onChange={(e) => setDeleteConfirmEmail(e.target.value)}
                            placeholder={userExt?.email || 'you@example.com'}
                            disabled={deletingAccount}
                          />
                        </label>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                          <label className="flex flex-col gap-1 text-xs text-muted">
                            <span>{tx('settingsTab.delete_account_password_label')}</span>
                            <Input
                              type="password"
                              size="sm"
                              data-testid="settings-delete-account-password-input"
                              value={deletePassword}
                              onChange={(e) => setDeletePassword(e.target.value)}
                              placeholder={tx('settingsTab.delete_account_password_placeholder')}
                              disabled={deletingAccount}
                            />
                          </label>
                          <label className="flex flex-col gap-1 text-xs text-muted">
                            <span>{tx('settingsTab.delete_account_email_code_label')}</span>
                            <Input
                              type="text"
                              size="sm"
                              data-testid="settings-delete-account-code-input"
                              value={deleteEmailCode}
                              onChange={(e) => setDeleteEmailCode(e.target.value)}
                              placeholder={tx('settingsTab.delete_account_email_code_placeholder')}
                              disabled={deletingAccount}
                            />
                          </label>
                        </div>

                        {deleteAccountError && (
                          <div className="text-xs text-danger flex items-center gap-1.5">
                            <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                            <span>{deleteAccountError}</span>
                          </div>
                        )}

                        <div className="flex items-center justify-end gap-2 pt-1">
                          <Button
                            size="xs"
                            disabled={deletingAccount}
                            onClick={() => {
                              setDeleteAccountOpen(false);
                              setDeleteConfirmEmail('');
                              setDeletePassword('');
                              setDeleteEmailCode('');
                              setDeleteAccountError(null);
                            }}
                          >
                            {tx('settingsTab.cancel')}
                          </Button>
                          <Button
                            variant="danger"
                            size="xs"
                            data-testid="settings-delete-account-confirm-btn"
                            disabled={deletingAccount || !deleteEmailMatches}
                            onClick={() => void handleDeleteOwnAccount()}
                          >
                            {deletingAccount && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                            <span>{tx('settingsTab.delete_account_confirm_btn')}</span>
                          </Button>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </>
            )}

            {/* CONNECTED DEVICES SECTION */}
            {section === 'devices' && (
              <div className="flex flex-col gap-4">
                <div className="surface border p-5 flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <Laptop className="h-4 w-4 text-primary" />
                      <h3 className="text-sm font-semibold text-body">
                        {t('settings.nav_devices')}
                      </h3>
                    </div>
                    <p className="text-xs text-muted mt-1 leading-relaxed">
                      {tx('settingsTab.all_active_imperal_sessions_across')}
                    </p>
                  </div>
                  <Button
                    onClick={() => void loadSessions()}
                    disabled={loadingSessions}
                    size="xs" className="shrink-0"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${loadingSessions ? 'animate-spin' : ''}`} />
                    <span>{t('chat.refresh')}</span>
                  </Button>
                </div>

                <section
                  data-testid="settings-remote-control-card"
                  aria-label={tx('localAgentPane.remote_control')}
                  className="surface border p-4 sm:p-5"
                >
                  <RemoteControlPanel />
                </section>

                {sessionsError && (
                  <div className="notice notice-danger px-4 py-3 text-xs text-danger flex items-center gap-2">
                    <AlertCircle className="h-4 w-4 shrink-0" />
                    <span>{sessionsError}</span>
                  </div>
                )}

                <section
                  data-testid="sessions-panel"
                  aria-label={t('settings.nav_devices')}
                  className="surface border p-4 sm:p-5"
                >
                  <header className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <h4 className="text-sm font-semibold text-body">
                          {tx('settingsTab.active_sessions')}
                        </h4>
                        <UiBadge label={String(sessions.length)} variant="default" size="sm" />
                      </div>
                      <p className="mt-0.5 text-xs text-muted">
                        {tx('settingsTab.revoke_devices_you_no_longer')}
                      </p>
                    </div>

                    {sessions.some((s) => !s.is_current) && (
                      <div className="flex items-center gap-2">
                        {confirmingRevokeOthers ? (
                          <>
                            <Button
                              onClick={() => setConfirmingRevokeOthers(false)}
                              disabled={revokingOthers}
                              size="xs"
                            >
                              {tx('settingsTab.cancel')}
                            </Button>
                            <Button variant="danger"
                              data-testid="confirm-revoke-others-btn"
                              onClick={() => void handleRevokeOtherSessions()}
                              disabled={revokingOthers}
                              size="xs"
                            >
                              {revokingOthers && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                              <span>{tx('settingsTab.confirm_sign_out_others')}</span>
                            </Button>
                          </>
                        ) : (
                          <Button
                            data-testid="revoke-others-btn"
                            onClick={() => setConfirmingRevokeOthers(true)}
                            size="xs"
                          >
                            <LogOut className="h-3.5 w-3.5 text-danger" />
                            <span>{tx('settingsTab.sign_out_other_devices')}</span>
                          </Button>
                        )}
                      </div>
                    )}
                  </header>

                  {sessionsFeedback && (
                    <div className="mt-3" data-testid="sessions-feedback" role="status" aria-live="polite">
                      {sessionsFeedback.kind === 'success' ? (
                        <div className="flex items-start gap-2 notice notice-success px-3 py-2 text-xs text-body">
                          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-success" />
                          <span>{sessionsFeedback.message}</span>
                        </div>
                      ) : (
                        <div className="flex items-start gap-2 notice notice-danger px-3 py-2 text-xs text-danger">
                          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                          <span>{sessionsFeedback.message}</span>
                        </div>
                      )}
                    </div>
                  )}

                  <div className="mt-4 space-y-2.5">
                    {sessions.length === 0 ? (
                      <div className="card-shape border-dashed divide-hairline bg-app/50 py-2">
                        <UiEmpty
                          title={tx('settingsTab.no_active_sessions')}
                          description={
                            tx('settingsTab.active_devices_and_cli_sessions')
                          }
                        />
                      </div>
                    ) : (
                      sessions.map((session) => {
                        const isBusy = pendingSessionId === session.session_id;
                        const isConfirming = confirmingSessionId === session.session_id;
                        const hint = `${session.surface ?? ''} ${session.platform ?? ''} ${session.device_name ?? ''}`.toLowerCase();
                        const deviceIcon =
                          hint.includes('ios') ||
                          hint.includes('iphone') ||
                          hint.includes('android') ||
                          hint.includes('mobile') ? (
                            <Smartphone className="h-4 w-4" aria-hidden="true" />
                          ) : hint.includes('terminal') ||
                            hint.includes('cli') ||
                            hint.includes('ssh') ? (
                            <Terminal className="h-4 w-4" aria-hidden="true" />
                          ) : hint.includes('panel') ||
                            hint.includes('web') ||
                            hint.includes('browser') ? (
                            <Globe className="h-4 w-4" aria-hidden="true" />
                          ) : (
                            <Laptop className="h-4 w-4" aria-hidden="true" />
                          );
                        const lastSeenVal = session.last_seen_at ?? session.created_at;
                        const lastSeenLabel =
                          typeof lastSeenVal === 'number' && Number.isFinite(lastSeenVal)
                            ? formatUnixRelative(
                                lastSeenVal > 1e12 ? Math.floor(lastSeenVal / 1000) : lastSeenVal
                              )
                            : typeof lastSeenVal === 'string' && lastSeenVal.trim()
                              ? formatIsoShort(lastSeenVal)
                              : '-';
                        const metaParts = [
                          session.platform || session.surface,
                          session.ip_address,
                          `${tx('settingsTab.last_active')}: ${lastSeenLabel}`,
                        ].filter(Boolean);

                        return (
                          <div
                            key={session.session_id}
                            data-testid={`session-row-${session.session_id}`}
                            className="flex flex-wrap items-center justify-between gap-3 surface border p-3"
                          >
                            <div className="flex min-w-0 items-start gap-3">
                              <div className="flex h-9 w-9 shrink-0 items-center justify-center surface border text-primary">
                                {deviceIcon}
                              </div>
                              <div className="min-w-0">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="truncate text-xs font-semibold text-body">
                                    {session.device_name ||
                                      session.surface ||
                                      (tx('settingsTab.imperal_device'))}
                                  </span>
                                  {session.is_current && (
                                    <UiBadge
                                      label={tx('settingsTab.current')}
                                      variant="success"
                                      size="sm"
                                    />
                                  )}
                                </div>
                                <div className="mt-0.5 text-xs text-muted">
                                  {metaParts.join(' · ')}
                                </div>
                              </div>
                            </div>

                            {!session.is_current && (
                              <div className="flex items-center gap-2 shrink-0">
                                {isConfirming ? (
                                  <>
                                    <Button
                                      onClick={() => setConfirmingSessionId(null)}
                                      disabled={isBusy}
                                      size="xs"
                                    >
                                      {tx('settingsTab.cancel')}
                                    </Button>
                                    <Button variant="danger"
                                      onClick={() => void handleRevokeSession(session.session_id)}
                                      disabled={isBusy}
                                      size="xs"
                                    >
                                      {isBusy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                                      <span>{tx('settingsTab.revoke')}</span>
                                    </Button>
                                  </>
                                ) : (
                                  <Button
                                    onClick={() => setConfirmingSessionId(session.session_id)}
                                    disabled={isBusy}
                                    size="xs"
                                  >
                                    <Trash2 className="h-3.5 w-3.5" />
                                    <span>{tx('settingsTab.revoke')}</span>
                                  </Button>
                                )}
                              </div>
                            )}
                          </div>
                        );
                      })
                    )}
                  </div>
                </section>
              </div>
            )}

            {/* AI & BYOLLM SECTION */}
            {section === 'ai' && (
              <>
                <ByollmTab />

                {/* Default Agent Mode & Tier */}
                <div className="surface border p-5 flex flex-col gap-4">
                  <div>
                    <h3 className="text-sm font-semibold text-body">
                      {tx('settingsTab.default_agent_mode_model_tier')}
                    </h3>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    {(
                      [
                        {
                          id: 'default',
                          title: t('chat.mode_default'),
                          desc: t('chat.mode_default_desc'),
                          icon: <ShieldCheck className="h-4 w-4 text-primary" />,
                        },
                        {
                          id: 'plan',
                          title: t('chat.mode_plan'),
                          desc: t('chat.mode_plan_desc'),
                          icon: <Compass className="h-4 w-4 text-primary" />,
                        },
                        {
                          id: 'autopilot',
                          title: t('chat.mode_autopilot'),
                          desc: t('chat.mode_autopilot_desc'),
                          icon: <Zap className="h-4 w-4 text-primary" />,
                        },
                      ] as Array<{ id: AgentMode; title: string; desc: string; icon: React.ReactNode }>
                    ).map((m) => (
                      <ListRow
                        key={m.id}
                        selected={draft.default_agent_mode === m.id}
                        onClick={() => patchDraft('default_agent_mode', m.id)}
                        leading={m.icon}
                        title={m.title}
                        description={m.desc}
                      />
                    ))}
                  </div>

                  <Select
                    value={draft.default_model_tier}
                    onChange={(e) => patchDraft('default_model_tier', e.target.value as ModelTier)}
                    size="sm" className="w-full sm:w-80"
                  >
                    <option value="">{tx('settingsTab.server_default_auto')}</option>
                    <option value="webbeesmart">WebbeeSmart</option>
                    <option value="supersmart">SuperSmart</option>
                    <option value="ultrasmart">UltraSmart</option>
                  </Select>

                  <div className="flex flex-col gap-2.5 pt-2 border-t divide-hairline">
                    {(
                      [
                        {
                          key: 'marathon_mode',
                          title: tx('settingsTab.marathon_mode_by_default'),
                          desc: tx('settingsTab.autonomously_drive_multi_step_goals'),
                        },
                        {
                          key: 'show_thinking',
                          title: tx('settingsTab.show_thinking_steps'),
                          desc: tx('settingsTab.display_collapsible_agent_reasoning_blocks'),
                        },
                        {
                          key: 'auto_approve_reads',
                          title: tx('settingsTab.auto_approve_safe_file_reads'),
                          desc: tx('settingsTab.allow_reading_project_files_without'),
                        },
                      ] as const
                    ).map((row) => (
                      <label
                        key={row.key}
                        className="flex items-center justify-between gap-4 p-3 surface border cursor-pointer"
                      >
                        <div>
                          <div className="text-xs font-semibold text-body">{row.title}</div>
                          <div className="text-xs text-muted mt-0.5">{row.desc}</div>
                        </div>
                        <Checkbox
                          checked={draft[row.key]}
                          onChange={(e) => patchDraft(row.key, e.target.checked)}
                          className="h-4 w-4 shrink-0"
                        />
                      </label>
                    ))}
                  </div>
                </div>

                {/* Cloud Panel Agent Settings (/v1/me/settings) */}
                <div className="surface border p-5 flex flex-col gap-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Sliders className="h-4 w-4 text-primary" />
                      <div>
                        <h3 className="text-sm font-semibold text-body">
                          {tx('settingsTab.imperal_cloud_panel_settings')}
                        </h3>
                        <p className="text-xs text-muted">
                          {tx('settingsTab.synced_with_v1_me_settings')}
                        </p>
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <Button
                        onClick={() => void loadCloudSettings()}
                        disabled={loadingCloud}
                        size="xs"
                      >
                        <RefreshCw className={`h-3 w-3 ${loadingCloud ? 'animate-spin' : ''}`} />
                        <span>{t('chat.refresh')}</span>
                      </Button>
                      <Button variant="primary"
                        onClick={() => void handleSaveCloudPanelSettings()}
                        disabled={savingCloud}
                        size="xs" className="border"
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        <span>
                          {savingCloud
                            ? t('settings.saving')
                            : tx('settingsTab.sync_to_cloud')}
                        </span>
                      </Button>
                    </div>
                  </div>

                  <div className="flex flex-col gap-2.5">
                    <label className="flex items-center justify-between gap-4 p-3 surface border cursor-pointer">
                      <div>
                        <div className="text-xs font-semibold text-body">
                          {tx('settingsTab.require_confirmation_gate')}
                        </div>
                        <div className="text-xs text-muted mt-0.5">
                          {tx('settingsTab.ask_for_approval_before_destructive')}
                        </div>
                      </div>
                      <Checkbox
                        checked={Boolean(cloudDraft.confirmation_enabled)}
                        onChange={(e) =>
                          setCloudDraft((prev) => ({
                            ...prev,
                            confirmation_enabled: e.target.checked,
                          }))
                        }
                        className="h-4 w-4 shrink-0"
                      />
                    </label>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <label className="flex items-center justify-between gap-3 p-3 surface border cursor-pointer">
                        <span className="text-xs font-medium text-body">
                          {tx('settingsTab.confirm_destructive_actions')}
                        </span>
                        <Checkbox
                          checked={cloudDraft.confirmation_actions?.destructive ?? true}
                          onChange={(e) =>
                            setCloudDraft((prev) => ({
                              ...prev,
                              confirmation_actions: {
                                destructive: e.target.checked,
                                write: prev.confirmation_actions?.write ?? true,
                              },
                            }))
                          }
                          className="h-4 w-4 shrink-0"
                        />
                      </label>

                      <label className="flex items-center justify-between gap-3 p-3 surface border cursor-pointer">
                        <span className="text-xs font-medium text-body">
                          {tx('settingsTab.confirm_write_actions')}
                        </span>
                        <Checkbox
                          checked={cloudDraft.confirmation_actions?.write ?? false}
                          onChange={(e) =>
                            setCloudDraft((prev) => ({
                              ...prev,
                              confirmation_actions: {
                                destructive: prev.confirmation_actions?.destructive ?? true,
                                write: e.target.checked,
                              },
                            }))
                          }
                          className="h-4 w-4 shrink-0"
                        />
                      </label>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1">
                      <div className="p-3 surface border">
                        <label className="text-xs font-semibold text-body block mb-1">
                          {tx('settingsTab.max_tool_rounds')}
                        </label>
                        <Input
                          type="number"
                          min={1}
                          max={50}
                          value={cloudDraft.max_tool_rounds ?? 15}
                          onChange={(e) =>
                            setCloudDraft((prev) => ({
                              ...prev,
                              max_tool_rounds: Number(e.target.value) || 15,
                            }))
                          }
                          size="sm" className="w-full font-mono" />
                      </div>

                      <div className="p-3 surface border">
                        <label className="text-xs font-semibold text-body block mb-1">
                          {tx('settingsTab.max_response_tokens')}
                        </label>
                        <Input
                          type="number"
                          min={1000}
                          max={64000}
                          step={1000}
                          value={cloudDraft.max_response_tokens ?? 16000}
                          onChange={(e) =>
                            setCloudDraft((prev) => ({
                              ...prev,
                              max_response_tokens: Number(e.target.value) || 16000,
                            }))
                          }
                          size="sm" className="w-full font-mono" />
                      </div>

                      <div className="p-3 surface border">
                        <label className="text-xs font-semibold text-body block mb-1">
                          {tx('settingsTab.history_ttl_days')}
                        </label>
                        <Input
                          type="number"
                          min={1}
                          max={90}
                          value={cloudDraft.history_ttl_days ?? 3}
                          onChange={(e) =>
                            setCloudDraft((prev) => ({
                              ...prev,
                              history_ttl_days: Number(e.target.value) || 3,
                            }))
                          }
                          size="sm" className="w-full font-mono" />
                      </div>
                    </div>
                  </div>
                </div>
              </>
            )}

            {/* APPEARANCE & LANGUAGE SECTION */}
            {section === 'appearance' && (
              <>
                <div className="surface border p-5 flex flex-col gap-4">
                  <div>
                    <h3 className="text-sm font-semibold text-body">{t('settings.theme_label')}</h3>
                    <p className="text-xs text-muted mt-0.5">
                      {t('settings.theme_active')}:{' '}
                      <strong className="text-body">
                        {resolvedTheme === 'dark' ? t('app.theme_dark') : t('app.theme_light')}
                      </strong>
                    </p>
                  </div>

                  <div className="grid grid-cols-3 gap-3">
                    {(
                      [
                        ['system', t('app.theme_system'), tx('settingsTab.follow_os_theme')],
                        ['dark', t('app.theme_dark'), tx('settingsTab.dark_ui_kit_theme')],
                        ['light', t('app.theme_light'), tx('settingsTab.light_ui_kit_theme')],
                      ] as Array<[ThemeMode, string, string]>
                    ).map(([id, label, desc]) => (
                      <ListRow
                        key={id}
                        selected={draft.theme === id}
                        onClick={() => patchDraft('theme', id)}
                        title={label}
                        description={desc}
                      />
                    ))}
                  </div>
                </div>

                {/* Visual Effects & Automatic Low-Power / No-GPU Hardware Detection (#96) */}
                {(() => {
                  const effectsMode = getSettingsEffectsMode(draft);
                  const resolvedEffects = resolveVisualEffects(effectsMode, {
                    totalRamMb: sysResources?.total_memory_mb ?? null,
                    cpuCores: sysResources?.cpu_cores ?? null,
                  });
                  const reasonLabel = (reason: VisualEffectsDisableReason): string | null => {
                    switch (reason) {
                      case 'low-cpu':
                        return t('settings.effects_reason_low_cpu');
                      case 'low-memory':
                        return t('settings.effects_reason_low_memory');
                      case 'no-webgl':
                        return t('settings.effects_reason_no_webgl');
                      case 'software-renderer':
                        return t('settings.effects_reason_software_renderer');
                      case 'reduced-motion':
                        return t('settings.effects_reason_reduced_motion');
                      case 'save-data':
                        return t('settings.effects_reason_save_data');
                      default:
                        return null;
                    }
                  };
                  const autoReasons = resolvedEffects.reasons
                    .map(reasonLabel)
                    .filter((label): label is string => Boolean(label));
                  const statusText = !resolvedEffects.disabled
                    ? t('settings.effects_active')
                    : effectsMode === 'auto'
                      ? `${t('settings.effects_auto_disabled')}${autoReasons.length > 0 ? ` (${autoReasons.join(', ')})` : ''}`
                      : t('settings.effects_disabled');

                  return (
                    <div
                      data-testid="settings-visual-effects-card"
                      className="surface border p-5 flex flex-col gap-4"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div>
                          <h3 className="text-sm font-semibold text-body">
                            {t('settings.effects_label')}
                          </h3>
                          <p className="text-xs text-muted mt-0.5">
                            {t('settings.effects_desc')}
                          </p>
                        </div>
                        <span
                          data-testid="settings-visual-effects-status"
                          className={`badge py-0.5 text-2xs font-medium ${
                            resolvedEffects.disabled ? 'badge-warning' : 'badge-primary'
                          }`}
                        >
                          {statusText}
                        </span>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                        {(
                          [
                            ['auto', t('settings.effects_auto'), t('settings.effects_auto_desc')],
                            ['on', t('settings.effects_on'), t('settings.effects_on_desc')],
                            ['off', t('settings.effects_off'), t('settings.effects_off_desc')],
                          ] as Array<[VisualEffectsMode, string, string]>
                        ).map(([id, label, desc]) => (
                          <ListRow
                            key={id}
                            data-testid={`settings-effects-mode-${id}`}
                            selected={effectsMode === id}
                            onClick={() =>
                              setDraft((prev) => withSettingsEffectsMode(prev, id))
                            }
                            title={label}
                            description={desc}
                          />
                        ))}
                      </div>
                    </div>
                  );
                })()}

                <div className="surface border p-5 flex flex-col gap-4">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="text-xs font-semibold text-body block mb-1.5">
                        {t('settings.language_label')}
                      </label>
                      <Select
                        value={draft.language}
                        onChange={(e) =>
                          patchDraft('language', e.target.value as DesktopSettings['language'])
                        }
                        size="sm" className="w-full"
                      >
                        {/* every language there is a file for in src/locales (lib/i18n) */}
                        {LOCALES.map((l) => (
                          <option key={l.code} value={l.code}>
                            {l.name}
                          </option>
                        ))}
                        <option value="auto">{tx('settingsTab.auto_system')}</option>
                      </Select>
                    </div>

                    <label className="flex items-center justify-between gap-3 p-3 surface border cursor-pointer self-end">
                      <div>
                        <div className="text-xs font-semibold text-body">{t('settings.compact_sidebar')}</div>
                        <div className="text-2xs text-muted">{t('settings.compact_sidebar_desc')}</div>
                      </div>
                      <Checkbox
                        checked={draft.compact_sidebar}
                        onChange={(e) => patchDraft('compact_sidebar', e.target.checked)}
                        className="h-4 w-4"
                      />
                    </label>
                  </div>
                </div>

                {/* UI Scaling & Resizable History Sidebar */}
                <div className="surface border p-5 flex flex-col gap-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h3 className="text-sm font-semibold text-body">{t('settings.ui_scale')}</h3>
                      <p className="text-xs text-muted mt-0.5">{t('settings.ui_scale_desc')}</p>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <span
                        data-testid="settings-ui-scale-value"
                        className="badge badge-primary py-0.5 font-mono text-xs font-semibold"
                      >
                        {Math.round((draft.ui_scale ?? UI_SCALE.default) * 100)}%
                      </span>
                      <Button
                        data-testid="settings-ui-scale-reset"
                        onClick={() => patchDraft('ui_scale', 1)}
                        disabled={Math.abs((draft.ui_scale ?? UI_SCALE.default) - UI_SCALE.default) < 0.001}
                        size="xs"
                      >
                        {t('settings.ui_scale_reset')}
                      </Button>
                    </div>
                  </div>

                  <SegmentedControl
                    size="sm"
                    className="flex-wrap"
                    aria-label={t('settings.ui_scale')}
                    value={String(
                      UI_SCALE.presets.find((scaleVal) => Math.abs((draft.ui_scale ?? UI_SCALE.default) - scaleVal) < 0.015) ?? ''
                    )}
                    onValueChange={(v) => patchDraft('ui_scale', Number(v))}
                    options={UI_SCALE.presets.map((scaleVal) => ({
                      value: String(scaleVal),
                      label: <span className="font-mono">{Math.round(scaleVal * 100)}%</span>,
                    }))}
                  />

                  <Slider
                    data-testid="settings-ui-scale-range"
                    min={UI_SCALE.min}
                    max={UI_SCALE.max}
                    step={UI_SCALE.step}
                    value={draft.ui_scale ?? UI_SCALE.default}
                    onChange={(e) => patchDraft('ui_scale', Number(e.target.value))}
                    className="w-full"
                  />

                  <div className="pt-3 border-t divide-hairline flex flex-col gap-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div className="text-xs font-semibold text-body">
                          {t('settings.history_width')}
                        </div>
                        <div className="text-xs text-muted mt-0.5">
                          {t('settings.history_width_desc')}
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <span
                          data-testid="settings-history-width-value"
                          className="badge badge-primary py-0.5 font-mono text-xs font-semibold"
                        >
                          {Math.round(draft.history_sidebar_width ?? HISTORY_WIDTH.default)} px
                        </span>
                        <Button
                          data-testid="settings-history-width-reset"
                          onClick={() => patchDraft('history_sidebar_width', HISTORY_WIDTH.default)}
                          disabled={Math.round(draft.history_sidebar_width ?? HISTORY_WIDTH.default) === HISTORY_WIDTH.default}
                          size="xs"
                        >
                          {HISTORY_WIDTH.default} px
                        </Button>
                      </div>
                    </div>

                    <Slider
                      data-testid="settings-history-width-range"
                      min={HISTORY_WIDTH.min}
                      max={HISTORY_WIDTH.max}
                      step={HISTORY_WIDTH.step}
                      value={draft.history_sidebar_width ?? HISTORY_WIDTH.default}
                      onChange={(e) => patchDraft('history_sidebar_width', Number(e.target.value))}
                      className="w-full"
                    />
                  </div>
                </div>

                {onOpenWizard && (
                  <div className="surface border p-5 flex flex-wrap items-center justify-between gap-4">
                    <div>
                      <div className="text-sm font-semibold text-body">
                        {tx('settingsTab.workspace_modules')}
                      </div>
                      <p className="text-xs text-muted mt-0.5">
                        {tx('settingsTab.choose_which_sections_are_loaded')}
                      </p>
                    </div>
                    <Button
                      onClick={onOpenWizard}
                      data-testid="settings-open-wizard-btn"
                      className="text-sm shrink-0"
                    >
                      <Compass className="h-3.5 w-3.5 text-primary" />
                      <span>{tx('settingsTab.configure_modules')}</span>
                    </Button>
                  </div>
                )}
              </>
            )}

            {/* VOICE SECTION */}
            {section === 'voice' && (
              <div className="surface border p-5 flex flex-col gap-4">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-semibold text-body">{t('settings.nav_voice')}</h3>
                    <p className="text-xs text-muted mt-0.5">{t('settings.nav_voice_desc')}</p>
                  </div>
                  <Button
                    onClick={loadVoiceData}
                    disabled={loadingVoice}
                    size="xs"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${loadingVoice ? 'animate-spin' : ''}`} />
                    <span>{t('chat.refresh')}</span>
                  </Button>
                </div>

                <div>
                  <label className="text-xs font-semibold text-body block mb-2">
                    {t('settings.voice_reply_label')}
                  </label>
                  <SegmentedControl
                    fullWidth
                    aria-label={t('settings.voice_reply_label')}
                    value={voicePref.reply_mode}
                    onValueChange={(mode) => handleSaveVoicePref({ ...voicePref, reply_mode: mode })}
                    options={(
                      [
                        ['off', t('chat.voice_off')],
                        ['when_spoken', t('chat.voice_only')],
                        ['always', t('chat.voice_always')],
                      ] as const
                    ).map(([mode, label]) => ({ value: mode, label, disabled: savingVoice }))}
                  />
                </div>

                <div>
                  <label className="text-xs font-semibold text-body block mb-1.5">
                    {t('settings.voice_model_label')}
                  </label>
                  <Select
                    value={voicePref.voice || ''}
                    disabled={savingVoice}
                    onChange={(e) => handleSaveVoicePref({ ...voicePref, voice: e.target.value })}
                    size="sm" className="w-full sm:w-80"
                  >
                    <option value="">{tx('settingsTab.system_default_voice')}</option>
                    {voices.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.label || v.id} {v.language ? `(${v.language})` : ''}
                      </option>
                    ))}
                  </Select>
                </div>

                <div className="pt-2 border-t divide-hairline">
                  <div className="flex items-center justify-between gap-2 mb-2">
                    <div>
                      <label className="text-xs font-semibold text-body block">
                        {tx('settingsTab.voice_playback_speed_tts')}
                      </label>
                      <p className="text-xs text-muted mt-0.5">
                        {tx('settingsTab.instantly_synced_with_the_composer')}
                      </p>
                    </div>
                    <span
                      data-testid="settings-voice-speed-value"
                      className="badge badge-primary py-0.5 font-mono text-xs font-semibold shrink-0"
                    >
                      {formatVoiceSpeed(voiceSpeed)}
                    </span>
                  </div>
                  <SegmentedControl
                    fullWidth
                    aria-label={tx('settingsTab.voice_playback_speed')}
                    value={String(voiceSpeed)}
                    onValueChange={(v) => {
                      const spd = VOICE_SPEED_OPTIONS.find((o) => String(o) === v);
                      if (spd === undefined) return;
                      const applied = mobileAudioPlayer.setPlaybackRate(spd);
                      setVoiceSpeed(applied);
                      setSavedToast(
                        tx('settingsTab.voice_speed', { p: formatVoiceSpeed(applied) })
                      );
                      setTimeout(() => setSavedToast(null), 1800);
                    }}
                    options={VOICE_SPEED_OPTIONS.map((spd) => ({
                      value: String(spd),
                      label: <span className="font-mono">{formatVoiceSpeed(spd)}</span>,
                    }))}
                  />
                </div>
              </div>
            )}

            {/* MACHINE & TERMINAL SECTION */}
            {section === 'machine' && (
              <>
                {/* Cross-Platform OS File & Folder Access (macOS TCC/FDA, Windows drives/CFA, Linux native/Flatpak/Snap) */}
                <OsFileAccessBanner variant="card" />

                {/* RAM Limit & Host Resources */}
                <div className="surface border p-5 flex flex-col gap-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <HardDrive className="h-4 w-4 text-primary" />
                      <div>
                        <h3 className="text-sm font-semibold text-body">
                          {tx('settingsTab.memory_ram_machine_resources')}
                        </h3>
                        <p className="text-xs text-muted">
                          {tx('settingsTab.ram_ceiling_for_embedded_pty')}
                        </p>
                      </div>
                    </div>
                    <Button
                      onClick={() => void loadSystemResources()}
                      size="xs"
                    >
                      <RefreshCw className="h-3 w-3" />
                      <span>{t('chat.refresh')}</span>
                    </Button>
                  </div>

                  {sysResources && (
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                      <div className="p-3 surface border">
                        <span className="text-xs text-muted block mb-0.5">
                          {tx('settingsTab.total_ram')}
                        </span>
                        <span className="font-mono font-semibold text-body">
                          {sysResources.total_memory_mb > 0
                            ? `${(sysResources.total_memory_mb / 1024).toFixed(1)} GB`
                            : '—'}
                        </span>
                      </div>
                      <div className="p-3 surface border">
                        <span className="text-xs text-muted block mb-0.5">
                          {tx('settingsTab.available_ram')}
                        </span>
                        <span className="font-mono font-semibold text-body">
                          {sysResources.available_memory_mb > 0
                            ? `${(sysResources.available_memory_mb / 1024).toFixed(1)} GB`
                            : '—'}
                        </span>
                      </div>
                      <div className="p-3 surface border">
                        <span className="text-xs text-muted block mb-0.5">
                          {tx('settingsTab.cpu_platform')}
                        </span>
                        <span className="font-mono font-semibold text-body">
                          {sysResources.cpu_cores} cores · {sysResources.os}/{sysResources.arch}
                        </span>
                      </div>
                    </div>
                  )}

                  <div className="p-3.5 surface border flex flex-col gap-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-body">
                        {tx('settingsTab.workspace_process_ram_limit')}
                      </span>
                      <span className="text-xs font-mono text-primary font-semibold">
                        {(draft.memory_limit_mb ?? 0) === 0
                          ? tx('settingsTab.auto_unlimited')
                          : `${draft.memory_limit_mb} MB (${((draft.memory_limit_mb ?? 0) / 1024).toFixed(1)} GB)`}
                      </span>
                    </div>

                    <SegmentedControl
                      size="sm"
                      className="flex-wrap"
                      value={String(draft.memory_limit_mb ?? 0)}
                      onValueChange={(v) => patchDraft('memory_limit_mb', Number(v))}
                      options={(
                        [
                          [0, tx('settingsTab.auto')],
                          [2048, '2 GB'],
                          [4096, '4 GB'],
                          [8192, '8 GB'],
                          [16384, '16 GB'],
                        ] as Array<[number, string]>
                      ).map(([mb, label]) => ({ value: String(mb), label: <span className="font-mono">{label}</span> }))}
                    />

                    <Slider
                      min={0}
                      max={Math.max(16384, Math.min(65536, sysResources?.total_memory_mb || 32768))}
                      step={512}
                      value={draft.memory_limit_mb ?? 0}
                      onChange={(e) => patchDraft('memory_limit_mb', Number(e.target.value))}
                      className="w-full"
                    />
                  </div>
                </div>

                {/* Disk space for the cache (owner 12-12) */}
                <div className="surface border p-5 flex flex-col gap-4">
                  <CacheSettingsBlock
                    cacheDir={draft.cache_dir ?? ''}
                    cacheMaxMb={draft.cache_max_mb ?? 2048}
                    onChange={(patch) => {
                      if (patch.cache_dir !== undefined) patchDraft('cache_dir', patch.cache_dir);
                      if (patch.cache_max_mb !== undefined) patchDraft('cache_max_mb', patch.cache_max_mb);
                    }}
                  />
                </div>

                {/* Terminal & Editor Preferences */}
                <div className="surface border p-5 flex flex-col gap-4">
                  <div>
                    <h3 className="text-sm font-semibold text-body">{t('settings.nav_machine')}</h3>
                    <p className="text-xs text-muted mt-0.5">{t('settings.nav_machine_desc')}</p>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                    <div className="p-3.5 surface border">
                      <div className="flex items-center justify-between mb-2">
                        <span className="text-xs font-semibold text-body">
                          {tx('settingsTab.editor_font_size')}
                        </span>
                        <span className="text-xs font-mono text-primary">{draft.editor_font_size} px</span>
                      </div>
                      <Slider
                        min={10}
                        max={24}
                        value={draft.editor_font_size}
                        onChange={(e) => patchDraft('editor_font_size', Number(e.target.value))}
                        className="w-full"
                      />
                    </div>

                    <div className="p-3.5 surface border">
                      <div className="flex items-center justify-between mb-2">
                        <span className="text-xs font-semibold text-body">
                          {tx('settingsTab.terminal_font_size')}
                        </span>
                        <span className="text-xs font-mono text-primary">{draft.terminal_font_size} px</span>
                      </div>
                      <Slider
                        min={10}
                        max={24}
                        value={draft.terminal_font_size}
                        onChange={(e) => patchDraft('terminal_font_size', Number(e.target.value))}
                        className="w-full"
                      />
                    </div>

                    <div className="p-3.5 surface border">
                      <div className="flex items-center justify-between mb-2">
                        <span className="text-xs font-semibold text-body">
                          {tx('settingsTab.terminal_scrollback')}
                        </span>
                        <span className="text-xs font-mono text-primary">
                          {(draft.terminal_scrollback ?? 5000).toLocaleString()}
                        </span>
                      </div>
                      <Slider
                        min={500}
                        max={50000}
                        step={500}
                        value={draft.terminal_scrollback ?? 5000}
                        onChange={(e) => patchDraft('terminal_scrollback', Number(e.target.value))}
                        className="w-full"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="text-xs font-semibold text-body block mb-1.5">
                      {tx('settingsTab.terminal_shell_empty_system_shell')}
                    </label>
                    <Input
                      type="text"
                      value={draft.terminal_shell}
                      onChange={(e) => patchDraft('terminal_shell', e.target.value)}
                      placeholder="/bin/zsh"
                      size="sm" className="w-full font-mono" />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <label className="flex items-center justify-between gap-3 p-3 surface border cursor-pointer">
                      <div>
                        <div className="text-xs font-semibold text-body">
                          {tx('settingsTab.show_kernel_facts_line_facts')}
                        </div>
                        <div className="text-2xs text-muted mt-0.5">
                          {tx('settingsTab.matches_facts_on_in_webbee')}
                        </div>
                      </div>
                      <Checkbox
                        checked={draft.show_kernel_notes}
                        onChange={(e) => patchDraft('show_kernel_notes', e.target.checked)}
                        className="h-4 w-4 shrink-0"
                      />
                    </label>

                    <label className="flex items-center justify-between gap-3 p-3 surface border cursor-pointer">
                      <div>
                        <div className="text-xs font-semibold text-body">
                          {tx('settingsTab.editor_word_wrap')}
                        </div>
                      </div>
                      <Checkbox
                        checked={draft.editor_word_wrap}
                        onChange={(e) => patchDraft('editor_word_wrap', e.target.checked)}
                        className="h-4 w-4 shrink-0"
                      />
                    </label>

                    <label className="flex items-center justify-between gap-3 p-3 surface border cursor-pointer">
                      <div>
                        <div className="text-xs font-semibold text-body">
                          {tx('settingsTab.show_hidden_dotfiles')}
                        </div>
                      </div>
                      <Checkbox
                        checked={draft.editor_show_hidden}
                        onChange={(e) => patchDraft('editor_show_hidden', e.target.checked)}
                        className="h-4 w-4 shrink-0"
                      />
                    </label>
                  </div>
                </div>
              </>
            )}

            {/* CONNECTION & SYNC SECTION */}
            {section === 'servers' && <ServerConnections />}

            {section === 'connection' && (
              <>
                <div className="surface border p-5 flex flex-col gap-4">
                  <div className="flex items-center gap-2">
                    <Server className="h-4 w-4 text-primary" />
                    <h3 className="text-sm font-semibold text-body">
                      {tx('settingsTab.imperal_cloud_endpoints')}
                    </h3>
                  </div>

                  <div>
                    <label className="text-xs font-semibold text-body block mb-1">
                      Imperal Cloud Auth URL
                    </label>
                    <Input
                      type="text"
                      value={draft.gateway_url}
                      onChange={(e) => patchDraft('gateway_url', e.target.value)}
                      placeholder={DEFAULT_GATEWAY_URL}
                      size="sm" className="w-full font-mono" />
                  </div>

                  <div>
                    <label className="text-xs font-semibold text-body block mb-1">
                      Imperal Web Panel URL
                    </label>
                    <Input
                      type="text"
                      value={draft.panel_url}
                      onChange={(e) => patchDraft('panel_url', e.target.value)}
                      placeholder={DEFAULT_PANEL_URL}
                      size="sm" className="w-full font-mono" />
                  </div>
                </div>

                <div className="surface border p-5 flex flex-col gap-3">
                  <div className="flex items-center gap-2">
                    <Bell className="h-4 w-4 text-primary" />
                    <h3 className="text-sm font-semibold text-body">
                      {tx('settingsTab.notifications_sync')}
                    </h3>
                  </div>

                  <div className="flex items-center justify-between gap-4 p-3 surface border">
                    <label className="flex-1 min-w-0 cursor-pointer">
                      <div className="text-xs font-semibold text-body">
                        {tx('settingsTab.desktop_os_notifications')}
                      </div>
                      <div className="text-xs text-muted mt-0.5">
                        {tx('settingsTab.show_a_native_os_notification')}
                      </div>
                    </label>
                    <Checkbox
                      data-testid="settings-notifications-desktop-toggle"
                      checked={draft.notifications_desktop}
                      onChange={(e) => patchDraft('notifications_desktop', e.target.checked)}
                      className="h-4 w-4 shrink-0 cursor-pointer"
                    />
                  </div>

                  <div className="flex items-center justify-between gap-4 p-3 surface border">
                    <label className="flex-1 min-w-0 cursor-pointer">
                      <div className="text-xs font-semibold text-body">
                        {tx('settingsTab.webbee_notification_sound')}
                      </div>
                      <div className="text-xs text-muted mt-0.5">
                        {tx('settingsTab.play_the_signature_webbee_uh')}
                      </div>
                    </label>
                    <div className="flex items-center gap-2 shrink-0">
                      <Button
                        data-testid="settings-notifications-sound-test-btn"
                        onClick={() => {
                          void playWebbeeNotificationSound({ force: true });
                          if (draft.notifications_desktop) {
                            void notifyWebbeeAttention({
                              kind: 'waiting',
                              preview: tx('settingsTab.waiting_for_your_reply'),
                              settings: {
                                notifications_desktop: true,
                                notifications_sound: false,
                                language: draft.language,
                              },
                              force: true,
                            });
                          }
                        }}
                        size="xs"
                        title={tx('settingsTab.test_notification_sound')}
                      >
                        <Volume2 className="h-3 w-3 text-primary" />
                        <span>{tx('settingsTab.test')}</span>
                      </Button>
                      <Checkbox
                        data-testid="settings-notifications-sound-toggle"
                        checked={draft.notifications_sound}
                        onChange={(e) => patchDraft('notifications_sound', e.target.checked)}
                        className="h-4 w-4 cursor-pointer"
                      />
                    </div>
                  </div>

                  <label className="flex items-center justify-between gap-4 p-3 surface border cursor-pointer">
                    <div>
                      <div className="text-xs font-semibold text-body">
                        {tx('settingsTab.imperal_cloud_coding_remote_sync')}
                      </div>
                    </div>
                    <Checkbox
                      checked={draft.coding_remote_sync}
                      onChange={(e) => patchDraft('coding_remote_sync', e.target.checked)}
                      className="h-4 w-4"
                    />
                  </label>

                  <div className="p-3 surface border flex flex-col gap-2">
                    <div>
                      <div className="text-xs font-semibold text-body">
                        {tx('settingsTab.session_mirroring_notify')}
                      </div>
                      <div className="text-xs text-muted mt-0.5">
                        {tx('settingsTab.where_to_mirror_active_local')}
                      </div>
                    </div>
                    <SegmentedControl
                      size="sm"
                      fullWidth
                      value={draft.notify_mirror ?? 'off'}
                      onValueChange={(mode) => patchDraft('notify_mirror', mode)}
                      options={(
                        [
                          ['off', tx('settingsTab.off')],
                          ['tg', 'Telegram'],
                          ['panel', tx('settingsTab.web_panel')],
                          ['both', tx('settingsTab.both')],
                        ] as Array<[NonNullable<DesktopSettings['notify_mirror']>, string]>
                      ).map(([mode, label]) => ({ value: mode, label }))}
                    />
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      </div>

      <ShareModal
        open={accountShareOpen}
        target={
          accountResourceId
            ? {
                resource_type: 'account',
                resource_id: accountResourceId,
                resource_label: user?.nickname || user?.email || accountResourceId,
                subtitle: user?.email || undefined,
              }
            : null
        }
        shares={accountShares}
        syncMode={accountSharesSyncMode}
        agencies={accountAgencies}
        roles={accountRoles}
        onClose={() => setAccountShareOpen(false)}
        onShareCreated={(created, mode) => {
          setAccountSharesSyncMode(mode);
          setAccountShares((prev) => {
            const next = [created, ...prev.filter((s) => s.id !== created.id)];
            if (!isPreviewRuntime()) saveLocalShares(next);
            return next;
          });
        }}
        onShareUpdated={(updated, mode) => {
          setAccountSharesSyncMode(mode);
          setAccountShares((prev) => {
            const next = prev.map((s) => (s.id === updated.id ? updated : s));
            if (!isPreviewRuntime()) saveLocalShares(next);
            return next;
          });
        }}
        onShareDeleted={(shareId, mode) => {
          setAccountSharesSyncMode(mode);
          setAccountShares((prev) => {
            const next = prev.filter((s) => s.id !== shareId);
            if (!isPreviewRuntime()) saveLocalShares(next);
            return next;
          });
        }}
      />
    </div>
  );
}
