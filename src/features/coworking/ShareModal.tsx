import React, { useEffect, useMemo, useState } from 'react';
import { CloudSyncBadge } from '../../components/CloudSyncBadge';
import { ShareStatusBadge } from '../../components/ShareStatusBadge';
import { DangerButton } from '../../components/DangerButton';
import {
  Bot,
  Check,
  Clock,
  Copy,
  Crown,
  Eye,
  Folder,
  Globe,
  MessageSquare,
  Shield,
  User,
  Users,
  Wrench,
  CheckSquare,
  X,
} from 'lucide-react';
import { DButton, DBadge } from '@imperal/ui-kit';
import type {
  CloudAgency,
  CloudRole,
  CloudShareRecord,
  ShareGranteeKind,
  ShareResourceType,
  ShareRight,
} from '../../types';
import {
  createCloudShare,
  deleteCloudShare,
  updateCloudShare,
  type CloudSharesSyncMode,
} from './centralShareStore';
import { useI18n } from '../../lib/ui-helpers';
import { api } from '../../lib/api';

export interface ShareAgentOption {
  id: string;
  label: string;
  detail?: string;
}

export interface ShareTarget {
  resource_type: ShareResourceType;
  resource_id: string;
  resource_label: string;
  subtitle?: string;
  /** Who is being given access, when the button already said it ("Add an agent" / "Invite a person"): the modal
   * then shows only that form and that kind's current access, no Person/Agent switch (owner 12-12). */
  grantee?: ShareGranteeKind;
}

export interface ShareModalProps {
  open: boolean;
  target: ShareTarget | null;
  shares: CloudShareRecord[];
  syncMode: CloudSharesSyncMode | null;
  syncError?: string | null;
  agencies?: CloudAgency[];
  roles?: CloudRole[];
  availableAgents?: ShareAgentOption[];
  onClose: () => void;
  onShareCreated: (share: CloudShareRecord, mode: CloudSharesSyncMode) => void;
  onShareUpdated: (share: CloudShareRecord, mode: CloudSharesSyncMode) => void;
  onShareDeleted: (shareId: string, mode: CloudSharesSyncMode) => void;
}

type ExpiryPreset = 'never' | '24h' | '7d' | '30d';

function computeExpiryIso(preset: ExpiryPreset): string | null {
  if (preset === 'never') return null;
  const now = Date.now();
  const ms =
    preset === '24h'
      ? 24 * 60 * 60 * 1000
      : preset === '7d'
        ? 7 * 24 * 60 * 60 * 1000
        : 30 * 24 * 60 * 60 * 1000;
  return new Date(now + ms).toISOString();
}

/** The gateway answered that it has no per-person link door yet: the Link buttons stay hidden for this run. */
let linkDoorMissing = false;

export const ShareModal: React.FC<ShareModalProps> = ({
  open,
  target,
  shares,
  syncMode,
  syncError,
  agencies = [],
  roles = [],
  availableAgents = [],
  onClose,
  onShareCreated,
  onShareUpdated,
  onShareDeleted,
}) => {
  const { t, locale } = useI18n();
  const isRu = locale === 'ru';

  const [granteeKind, setGranteeKind] = useState<ShareGranteeKind>('user');
  const [granteeInput, setGranteeInput] = useState('');
  const [selectedAgentId, setSelectedAgentId] = useState('');
  const [right, setRight] = useState<ShareRight>('work');
  const [expiryPreset, setExpiryPreset] = useState<ExpiryPreset>('never');
  const [selectedAgencyId, setSelectedAgencyId] = useState<string>('');
  const [selectedRoleName, setSelectedRoleName] = useState<string>('');
  const [canDelegate, setCanDelegate] = useState(false);
  const [busy, setBusy] = useState(false);
  const [updatingId, setUpdatingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // above the early return: hooks must not move (a hook below it crashed this window, 12-13)
  const [linkState, setLinkState] = useState<Record<string, 'copied' | 'missing'>>({});

  const lockedKind = target?.grantee;
  useEffect(() => {
    setGranteeKind(lockedKind ?? 'user');
  }, [lockedKind, target?.resource_id]);

  const resourceShares = useMemo(() => {
    if (!target) return [];
    return shares.filter(
      (s) =>
        s.resource_type === target.resource_type &&
        s.resource_id === target.resource_id &&
        s.status !== 'revoked' &&
        (!target.grantee || (target.grantee === 'agent') === (s.grantee_kind === 'agent'))
    );
  }, [shares, target]);

  if (!open || !target) return null;

  const rightsMeta: Array<{
    id: ShareRight;
    label: string;
    desc: string;
    icon: React.ReactNode;
  }> = [
    {
      id: 'view',
      label: t('coworking.right_view'),
      desc: t('coworking.right_view_desc'),
      icon: <Eye className="h-3.5 w-3.5 text-primary shrink-0" />,
    },
    {
      id: 'work',
      label: t('coworking.right_work'),
      desc: t('coworking.right_work_desc'),
      icon: <Wrench className="h-3.5 w-3.5 text-primary shrink-0" />,
    },
    {
      id: 'decide',
      label: t('coworking.right_decide'),
      desc: t('coworking.right_decide_desc'),
      icon: <CheckSquare className="h-3.5 w-3.5 text-primary shrink-0" />,
    },
    {
      id: 'manage',
      label: t('coworking.right_manage'),
      desc: t('coworking.right_manage_desc'),
      icon: <Crown className="h-3.5 w-3.5 text-primary shrink-0" />,
    },
  ];

  const resourceTypeIcon = () => {
    switch (target.resource_type) {
      case 'conversation':
        return <MessageSquare className="h-4 w-4 text-primary shrink-0" />;
      case 'project':
        return <Folder className="h-4 w-4 text-primary shrink-0" />;
      case 'agent':
        return <Bot className="h-4 w-4 text-primary shrink-0" />;
      case 'account':
        return <Globe className="h-4 w-4 text-primary shrink-0" />;
    }
  };

  const resourceTypeLabel = () => {
    switch (target.resource_type) {
      case 'conversation':
        return isRu ? 'История чата' : 'Chat history';
      case 'project':
        return isRu ? 'Проект' : 'Project';
      case 'agent':
        return isRu ? 'Агент' : 'Agent';
      case 'account':
        return isRu ? 'Аккаунт' : 'Account';
    }
  };

  const resolvedGranteeId =
    granteeKind === 'agent'
      ? (selectedAgentId || granteeInput).trim()
      : granteeInput.trim();

  const resolvedGranteeLabel = (() => {
    if (granteeKind === 'agent') {
      const matched = availableAgents.find((a) => a.id === resolvedGranteeId);
      return matched?.label || resolvedGranteeId;
    }
    return resolvedGranteeId;
  })();

  const canSubmit =
    !busy &&
    resolvedGranteeId.length > 0 &&
    (granteeKind === 'agent' || resolvedGranteeId.includes('@') || resolvedGranteeId.startsWith('imp_'));

  const handleCreate = async () => {
    if (!canSubmit) return;
    setError(null);
    // one live access per person or agent per resource (owner 12-13, zero-trust: the gateway refuses it too) -
    // a second grant becomes a change of the existing one, never a second record
    const want = resolvedGranteeId.trim().toLowerCase();
    const existing = shares.find(
      (sh) =>
        sh.resource_id === target.resource_id &&
        sh.direction !== 'incoming' &&
        !['revoked', 'declined', 'expired'].includes(String(sh.status || '')) &&
        [sh.grantee_id, sh.grantee_label].some((v) => String(v || '').trim().toLowerCase() === want)
    );
    if (existing) {
      const who = existing.grantee_label || existing.grantee_id;
      if (existing.right === right) {
        setError(isRu ? `У ${who} уже есть этот доступ.` : `${who} already has this access.`);
        return;
      }
      await handleChangeRight(existing, right);
      setError(isRu ? `У ${who} уже был доступ - право изменено.` : `${who} already had access - the right was changed.`);
      setGranteeInput('');
      setSelectedAgentId('');
      return;
    }
    setBusy(true);

    const constraints: Record<string, unknown> = {};
    if (selectedAgencyId) constraints.agency_id = selectedAgencyId;
    if (selectedRoleName) constraints.role = selectedRoleName;
    if (canDelegate) constraints.can_delegate = true;

    const res = await createCloudShare({
      resource_type: target.resource_type,
      resource_id: target.resource_id,
      resource_label: target.resource_label,
      grantee_kind: granteeKind,
      grantee_id: resolvedGranteeId,
      grantee_label: resolvedGranteeLabel,
      right,
      constraints: Object.keys(constraints).length > 0 ? constraints : null,
      expires_at: computeExpiryIso(expiryPreset),
    });

    setBusy(false);
    if (res.mode === 'error') {
      setError(
        res.error ||
          (isRu ? 'Не удалось сохранить доступ на сервере' : 'Failed to save access on server')
      );
      return;
    }
    onShareCreated(res.share, res.mode);
    setGranteeInput('');
    setSelectedAgentId('');
  };

  const handleChangeRight = async (share: CloudShareRecord, nextRight: ShareRight) => {
    if (share.right === nextRight) return;
    setUpdatingId(share.id);
    setError(null);
    const res = await updateCloudShare(share.id, { right: nextRight });
    setUpdatingId(null);
    if (res.mode === 'error') {
      setError(
        res.error ||
          (isRu ? 'Не удалось обновить права на сервере' : 'Failed to update rights on server')
      );
      return;
    }
    const updated: CloudShareRecord = res.share || {
      ...share,
      right: nextRight,
      updated_at: new Date().toISOString(),
    };
    onShareUpdated(updated, res.mode);
  };

  const handleRevoke = async (shareId: string) => {
    setUpdatingId(shareId);
    setError(null);
    const res = await deleteCloudShare(shareId);
    setUpdatingId(null);
    if (res.mode === 'error') {
      setError(
        res.error ||
          (isRu ? 'Не удалось отозвать доступ на сервере' : 'Failed to revoke access on server')
      );
      return;
    }
    onShareDeleted(shareId, res.mode);
  };

  // a person's own link (owner 12-13): asked from the gateway on click - the same link as the invitation email, and
  // only that person can open it, signed in to their own account. The app never builds a link itself.
  const copyPersonLink = async (sh: CloudShareRecord) => {
    let url = '';
    try {
      const res = await api.gateway<{ url?: string; link?: string }>(`/v1/shares/${encodeURIComponent(sh.id)}/link`, {
        method: 'POST',
        silent: true,
      });
      url = String(res?.url || res?.link || '');
    } catch (err) {
      const status = (err as { status?: number })?.status;
      // the gateway has no such door yet: the buttons go away until it has (owner 12-13: "Link does not work")
      if (status === 404 || status === 405) linkDoorMissing = true;
      const r = sh as unknown as Record<string, unknown>;
      url = String(r.link || r.open_url || '');
    }
    if (!/^https:\/\//.test(url)) {
      setLinkState((m) => ({ ...m, [sh.id]: 'missing' }));
      setTimeout(() => setLinkState((m) => { const n = { ...m }; delete n[sh.id]; return n; }), 2500);
      return;
    }
    try {
      await navigator.clipboard?.writeText(url);
      setLinkState((m) => ({ ...m, [sh.id]: 'copied' }));
      setTimeout(() => setLinkState((m) => { const n = { ...m }; delete n[sh.id]; return n; }), 2000);
    } catch {
      setLinkState((m) => ({ ...m, [sh.id]: 'missing' }));
    }
  };

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/60 backdrop-blur-[2px] p-3 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label={t('coworking.share_access')}
      data-testid="global-share-modal"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-2xl rounded-2xl border border-hair bg-panel p-4 sm:p-5 shadow-2xl flex flex-col gap-4 max-h-[90vh] overflow-y-auto">
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-hair pb-3">
          <div className="min-w-0 flex items-start gap-2.5">
            <div className="h-9 w-9 rounded-xl bg-[var(--imp-color-primary)]/12 border border-[var(--imp-color-primary)]/30 flex items-center justify-center shrink-0 mt-0.5">
              {resourceTypeIcon()}
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-sm font-semibold text-body truncate">
                  {isRu ? 'Поделиться' : 'Share'}: {target.resource_label}
                </h2>
                <DBadge
                  node={{
                    id: 'share-modal-resource-type',
                    type: 'Badge',
                    props: {
                      label: resourceTypeLabel(),
                      color: 'blue',
                      size: 'sm',
                    },
                  }}
                />
                <CloudSyncBadge
                  mode={syncMode}
                  error={syncError}
                  isRu={isRu}
                  compact
                  what={{ ru: 'Доступы', en: 'Access rights' }}
                  testId={syncMode === 'cloud' ? 'share-modal-sync-cloud' : syncMode ? 'share-modal-sync-local' : undefined}
                />
              </div>
              {/* the kind is already the badge next to the title: no second line repeating it (owner 12-13) */}
              {target.subtitle && target.subtitle.trim().toLowerCase() !== String(resourceTypeLabel()).trim().toLowerCase() && (
                <p className="text-[11px] text-muted mt-0.5 truncate">{target.subtitle}</p>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-muted hover:text-body hover:bg-app shrink-0"
            aria-label={t('coworking.close')}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {error && (
          <div className="rounded-xl border border-[var(--imp-color-danger)]/40 bg-[var(--imp-color-danger)]/10 px-3 py-2 text-xs text-body">
            {error}
          </div>
        )}

        {/* Grantee Kind Toggle (Human vs Agent) */}
        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-subtle">
              {lockedKind === 'agent'
                ? isRu
                  ? 'Какого агента позвать'
                  : 'Which agent to add'
                : lockedKind === 'user'
                  ? isRu
                    ? 'Кого пригласить (email)'
                    : 'Who to invite (email)'
                  : isRu
                    ? 'Кому выдать доступ'
                    : 'Grant access to'}
            </span>
            <div
              className={`${lockedKind ? 'hidden' : 'inline-flex'} rounded-lg border border-hair bg-app p-0.5`}
              role="tablist"
              aria-label={isRu ? 'Тип получателя' : 'Recipient type'}
            >
              <button
                type="button"
                role="tab"
                aria-selected={granteeKind === 'user'}
                data-testid="share-grantee-kind-user"
                onClick={() => setGranteeKind('user')}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium transition-colors ${
                  granteeKind === 'user'
                    ? 'bg-[var(--imp-color-primary)] text-[var(--imp-color-text-on-primary)]'
                    : 'text-muted hover:text-body'
                }`}
              >
                <User className="h-3.5 w-3.5" />
                <span>{isRu ? 'Человек' : 'Person'}</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={granteeKind === 'agent'}
                data-testid="share-grantee-kind-agent"
                onClick={() => setGranteeKind('agent')}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium transition-colors ${
                  granteeKind === 'agent'
                    ? 'bg-[var(--imp-color-primary)] text-[var(--imp-color-text-on-primary)]'
                    : 'text-muted hover:text-body'
                }`}
              >
                <Bot className="h-3.5 w-3.5" />
                <span>{isRu ? 'Агент' : 'Agent'}</span>
              </button>
            </div>
          </div>

          {granteeKind === 'user' ? (
            <div className="flex flex-col sm:flex-row gap-2">
              <input
                type="text"
                data-testid="share-grantee-email-input"
                value={granteeInput}
                onChange={(e) => setGranteeInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && canSubmit) {
                    e.preventDefault();
                    void handleCreate();
                  }
                }}
                placeholder={
                  isRu
                    ? 'Email коллеги или Imperal ID (например, dev@company.com)…'
                    : 'Teammate email or Imperal ID (e.g. dev@company.com)…'
                }
                className="flex-1 min-w-0 rounded-xl border border-hair bg-app px-3 py-2 text-xs text-body placeholder:text-subtle focus:outline-none focus:border-[var(--imp-color-primary)]"
              />
              <DButton
                node={{
                  id: 'share-modal-grant-user-btn',
                  type: 'Button',
                  props: {
                    label: isRu ? 'Выдать доступ' : 'Grant access',
                    variant: 'primary',
                    size: 'sm',
                    icon: 'UserPlus',
                    loading: busy,
                    disabled: !canSubmit,
                    on_click: { action: 'call', function: 'grant_share' },
                  },
                }}
                onAction={() => void handleCreate()}
              />
            </div>
          ) : (
            <div className="flex flex-col gap-2">
              {availableAgents.length > 0 && (
                <div className="flex flex-wrap gap-1.5" data-testid="share-agent-quick-picks">
                  {availableAgents.map((ag) => {
                    const selected = selectedAgentId === ag.id;
                    // an agent that already has access is not offered again (owner 12-13)
                    const alreadyIn = shares.some(
                      (sh) =>
                        sh.resource_id === target.resource_id &&
                        sh.grantee_id === ag.id &&
                        !['revoked', 'declined', 'expired'].includes(String(sh.status || ''))
                    );
                    if (alreadyIn) return null;
                    return (
                      <button
                        key={ag.id}
                        type="button"
                        onClick={() => {
                          setSelectedAgentId(selected ? '' : ag.id);
                          setGranteeInput(selected ? '' : ag.id);
                        }}
                        className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-xs transition-colors ${
                          selected
                            ? 'border-[var(--imp-color-primary)] bg-[var(--imp-color-primary)]/14 text-body font-medium'
                            : 'border-hair bg-app text-muted hover:text-body hover:border-[var(--imp-color-primary)]/40'
                        }`}
                      >
                        <Bot className="h-3 w-3 text-primary shrink-0" />
                        <span className="truncate max-w-[150px]">{ag.label}</span>
                      </button>
                    );
                  })}
                </div>
              )}
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  type="text"
                  data-testid="share-grantee-agent-input"
                  value={granteeInput}
                  onChange={(e) => {
                    setGranteeInput(e.target.value);
                    setSelectedAgentId('');
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && canSubmit) {
                      e.preventDefault();
                      void handleCreate();
                    }
                  }}
                  placeholder={
                    isRu
                      ? 'ID агента или сессии (например, agent_qa_runner)…'
                      : 'Agent or session ID (e.g. agent_qa_runner)…'
                  }
                  className="flex-1 min-w-0 rounded-xl border border-hair bg-app px-3 py-2 text-xs text-body placeholder:text-subtle focus:outline-none focus:border-[var(--imp-color-primary)]"
                />
                <DButton
                  node={{
                    id: 'share-modal-grant-agent-btn',
                    type: 'Button',
                    props: {
                      label: isRu ? 'Подключить агента' : 'Add agent',
                      variant: 'primary',
                      size: 'sm',
                      icon: 'Bot',
                      loading: busy,
                      disabled: !canSubmit,
                      on_click: { action: 'call', function: 'grant_agent_share' },
                    },
                  }}
                  onAction={() => void handleCreate()}
                />
              </div>
            </div>
          )}
        </div>

        {/* Granular 4-Rights Grid */}
        <div className="flex flex-col gap-2">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-subtle">
            {isRu ? 'Уровень прав (гранулярный доступ)' : 'Access right (granular permission)'}
          </span>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {rightsMeta.map((r) => (
              <button
                key={r.id}
                type="button"
                data-testid={`share-right-option-${r.id}`}
                onClick={() => setRight(r.id)}
                className={`text-left rounded-xl border p-2.5 flex flex-col gap-1 transition-colors ${
                  right === r.id
                    ? 'border-[var(--imp-color-primary)] bg-[var(--imp-color-primary)]/12'
                    : 'border-hair bg-app hover:border-[var(--imp-color-primary)]/40'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-body">
                    {r.icon}
                    <span>{r.label}</span>
                  </div>
                  {right === r.id && <Check className="h-3.5 w-3.5 text-primary shrink-0" />}
                </div>
                <p className="text-[11px] text-muted leading-snug">{r.desc}</p>
              </button>
            ))}
          </div>
        </div>

        {/* Granular Constraints (Expiry, Agency/Role for Account, Delegation) */}
        <div className="rounded-xl border border-hair bg-app/70 p-3 flex flex-col gap-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-body">
              <Clock className="h-3.5 w-3.5 text-primary" />
              <span>{isRu ? 'Срок действия доступа' : 'Access expiry'}</span>
            </span>
            <div className="flex flex-wrap gap-1">
              {(
                [
                  { id: 'never', label: isRu ? 'Бессрочно' : 'No expiry' },
                  { id: '24h', label: '24h' },
                  { id: '7d', label: isRu ? '7 дней' : '7d' },
                  { id: '30d', label: isRu ? '30 дней' : '30d' },
                ] as const
              ).map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setExpiryPreset(p.id)}
                  className={`px-2 py-1 rounded-md text-[11px] border transition-colors ${
                    expiryPreset === p.id
                      ? 'border-[var(--imp-color-primary)] bg-[var(--imp-color-primary)]/14 text-body font-medium'
                      : 'border-hair bg-panel text-muted hover:text-body'
                  }`}
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>

          {(agencies.length > 0 || roles.length > 0) && target.resource_type === 'account' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1 border-t border-hair/70">
              {agencies.length > 0 && (
                <label className="flex flex-col gap-1 text-[11px] text-muted">
                  <span>{isRu ? 'Организация / Agency' : 'Organization / Agency'}</span>
                  <select
                    value={selectedAgencyId}
                    onChange={(e) => setSelectedAgencyId(e.target.value)}
                    className="rounded-lg border border-hair bg-panel px-2.5 py-1.5 text-xs text-body focus:outline-none focus:border-[var(--imp-color-primary)]"
                  >
                    <option value="">{isRu ? 'Личный аккаунт' : 'Personal account'}</option>
                    {agencies.map((ag) => (
                      <option key={ag.agency_id} value={ag.agency_id}>
                        {ag.display_name}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {roles.length > 0 && (
                <label className="flex flex-col gap-1 text-[11px] text-muted">
                  <span>{isRu ? 'Роль политики (RBAC)' : 'Policy role (RBAC)'}</span>
                  <select
                    value={selectedRoleName}
                    onChange={(e) => setSelectedRoleName(e.target.value)}
                    className="rounded-lg border border-hair bg-panel px-2.5 py-1.5 text-xs text-body focus:outline-none focus:border-[var(--imp-color-primary)]"
                  >
                    <option value="">{isRu ? 'По выбранному праву' : 'Match selected right'}</option>
                    {roles.map((r) => (
                      <option key={r.id} value={r.name}>
                        {r.display_name || r.name}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>
          )}

          <label className="flex items-center gap-2 text-[11px] text-muted cursor-pointer select-none">
            <input
              type="checkbox"
              checked={canDelegate}
              onChange={(e) => setCanDelegate(e.target.checked)}
              className="rounded border-hair accent-[var(--imp-color-primary)]"
            />
            <span>
              {isRu
                ? 'Разрешить получателю подключать своих агентов в рамках этого права'
                : 'Allow recipient to attach their agents within this right'}
            </span>
          </label>
        </div>

        {/* Active Shares List for this Resource */}
        <div className="flex flex-col gap-2" data-testid="share-modal-recipients-list">
          <div className="flex items-center justify-between">
            <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-subtle">
              <Users className="h-3.5 w-3.5 text-primary" />
              <span>
                {isRu ? 'У кого есть доступ' : 'Who has access'} ({resourceShares.length})
              </span>
            </span>
          </div>

          {resourceShares.length === 0 ? (
            <div className="rounded-xl border border-dashed border-hair bg-app/50 px-3 py-4 text-center text-xs text-muted">
              {isRu
                ? 'Пока никто не приглашён. Добавьте коллегу по email или подключите агента выше.'
                : 'Not shared yet. Invite a teammate by email or attach an agent above.'}
            </div>
          ) : (
            <div className="flex flex-col gap-1.5 max-h-52 overflow-y-auto pr-0.5">
              {resourceShares.map((s) => (
                <div
                  key={s.id}
                  data-testid={`share-recipient-row-${s.id}`}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-hair bg-app px-3 py-2"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="h-7 w-7 rounded-lg bg-panel border border-hair flex items-center justify-center shrink-0 text-primary">
                      {s.grantee_kind === 'agent' ? (
                        <Bot className="h-3.5 w-3.5" />
                      ) : (
                        <User className="h-3.5 w-3.5" />
                      )}
                    </span>
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-body truncate flex items-center gap-1.5">
                        <span className="truncate">{s.grantee_label || s.grantee_id}</span>
                        <ShareStatusBadge status={s.status} isRu={isRu} />
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-panel border border-hair text-muted shrink-0">
                          {s.grantee_kind === 'agent'
                            ? isRu
                              ? 'Агент'
                              : 'Agent'
                            : isRu
                              ? 'Человек'
                              : 'Human'}
                        </span>
                        {s.direction === 'incoming' && (
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-[var(--imp-color-primary)]/12 text-primary shrink-0">
                            {isRu ? 'С вами поделились' : 'Shared with you'}
                          </span>
                        )}
                      </div>
                      <div className="text-[10px] text-muted truncate">
                        {s.grantee_id}
                        {s.expires_at ? ` · ${isRu ? 'до' : 'until'} ${s.expires_at.slice(0, 10)}` : ''}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    {!linkDoorMissing && s.direction !== 'incoming' && s.grantee_kind !== 'agent' && (s.status === 'pending' || s.status === 'active' || !s.status) && (
                      <button
                        type="button"
                        onClick={() => void copyPersonLink(s)}
                        title={
                          isRu
                            ? `Скопировать ссылку для ${s.grantee_label || s.grantee_id}: открыть её сможет только этот человек, войдя своим аккаунтом`
                            : `Copy the link for ${s.grantee_label || s.grantee_id}: only this person can open it, signed in to their own account`
                        }
                        className="inline-flex items-center gap-1 rounded-lg border border-hair bg-panel px-2 py-1 text-[11px] font-medium text-body hover:border-[var(--imp-color-primary)]"
                      >
                        {linkState[s.id] === 'copied' ? <Check className="h-3 w-3 text-[var(--imp-color-success)]" /> : <Copy className="h-3 w-3 text-primary" />}
                        {linkState[s.id] === 'copied'
                          ? isRu ? 'Скопировано' : 'Copied'
                          : linkState[s.id] === 'missing'
                            ? isRu ? 'Ссылки пока нет' : 'No link yet'
                            : isRu ? 'Ссылка' : 'Link'}
                      </button>
                    )}
                    <select
                      aria-label={isRu ? 'Изменить право' : 'Change right'}
                      disabled={updatingId === s.id || s.direction === 'incoming'}
                      value={s.right}
                      onChange={(e) => void handleChangeRight(s, e.target.value as ShareRight)}
                      className="rounded-lg border border-hair bg-panel px-2 py-1 text-[11px] font-medium text-body focus:outline-none focus:border-[var(--imp-color-primary)] disabled:opacity-60"
                    >
                      <option value="view">{t('coworking.right_view')}</option>
                      <option value="work">{t('coworking.right_work')}</option>
                      <option value="decide">{t('coworking.right_decide')}</option>
                      <option value="manage">{t('coworking.right_manage')}</option>
                    </select>
                    <DangerButton
                      testId={`share-revoke-btn-${s.id}`}
                      disabled={updatingId === s.id}
                      onConfirm={() => void handleRevoke(s.id)}
                      title={isRu ? 'Отозвать доступ' : 'Revoke access'}
                      question={isRu ? `Отозвать доступ у ${s.grantee_label || s.grantee_id}?` : `Revoke access for ${s.grantee_label || s.grantee_id}?`}
                      confirmLabel={isRu ? 'Да, отозвать' : 'Yes, revoke'}
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="pt-3 border-t border-hair flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">

            <span className="text-[11px] text-muted hidden sm:inline-flex items-center gap-1">
              <Shield className="h-3 w-3 text-primary" />
              <span>
                {isRu ? 'Единая политика доступа Imperal Cloud' : 'Unified Imperal Cloud access policy'}
              </span>
            </span>
          </div>
          <DButton
            node={{
              id: 'share-modal-done-btn',
              type: 'Button',
              props: {
                label: isRu ? 'Готово' : 'Done',
                variant: 'secondary',
                size: 'sm',
                on_click: { action: 'call', function: 'close_share' },
              },
            }}
            onAction={onClose}
          />
        </div>
      </div>
    </div>
  );
};
