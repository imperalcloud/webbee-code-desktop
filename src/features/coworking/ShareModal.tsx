import React, { useEffect, useMemo, useState } from 'react';
import { CloudSyncBadge } from '@imperal/ui-kit/shell';
import { ShareStatusBadge } from '../../components/ShareStatusBadge';
import { DangerButton } from '../../components/DangerButton';
import {
  Bot,
  Check,
  Clock,
  Cloud,
  Copy,
  Crown,
  Eye,
  Folder,
  Globe,
  Laptop,
  MessageSquare,
  Search,
  Shield,
  User,
  Users,
  Wrench,
  CheckSquare,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import { DButton, DBadge } from '@imperal/ui-kit';
import type { CloudAgency, CloudRole, CloudShareRecord, ShareGranteeKind, ShareResourceType, ShareRight } from '@imperal/ui-kit/work';
import {
  createCloudShare,
  deleteCloudShare,
  updateCloudShare,
  type CloudSharesSyncMode,
} from './centralShareStore';
import { useI18n } from '../../lib/ui-helpers';
import { api } from '../../lib/api';
import { tx } from '../../lib/i18n';
import { isLocalOnlyAgentId } from '../conversations/agentSessionsStore';
import {
  defaultMemoryAccessForShare,
  enforceMemoryAccessInvariants,
  extractShareMemoryAccessPolicy,
  makePresetMemoryAccessPolicy,
  SHARE_BILLING_MODES,
  validateMemoryAccessPolicy,
  type MemoryAccessPolicy,
  type ShareBillingMode,
} from '../../lib/memoryAccessPolicy';
import { MemoryAccessPolicyPicker } from '../../components/MemoryAccessPolicyPicker';
import { hasAccessCapability, type AccessRight, type ResourceAccess } from '../../lib/accessContract';
import { Button, Checkbox, Chip, IconButton, Input, ListRow, SegmentedControl, Select } from '@imperal/ui-kit/controls';

export interface ShareAgentOption {
  id: string;
  label: string;
  detail?: string;
  /** Optional location/group for canonical searchable picker ('local' | 'cloud'). */
  where?: 'local' | 'cloud';
  /** Optional current task or activity snippet. */
  task?: string;
  /** Optional project name this agent belongs to. */
  project?: string;
}

export type AccountShareScope = 'conversation' | 'project' | 'agent' | 'file';
const ACCOUNT_SHARE_SCOPES: AccountShareScope[] = ['conversation', 'project', 'agent', 'file'];

export interface ShareTarget {
  resource_type: ShareResourceType;
  resource_id: string;
  resource_label: string;
  subtitle?: string;
  /** Who is being given access, when the button already said it ("Add an agent" / "Invite a person"): the modal
   * then shows only that form and that kind's current access, no Person/Agent switch (owner 12-12). */
  grantee?: ShareGranteeKind;
  /** the project a chat or an agent is in (owner 12-18: seen at once - one agent, one project at most) */
  inProject?: string | null;
  /** Canonical owner user_id when inviting own agent into a shared project (Coworking v2). */
  owner_id?: string | null;
  /** Canonical server-side `access` object used to gate manage_shares / invite_agent actions. */
  access?: Partial<ResourceAccess> | null;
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
  const { t } = useI18n();

  const [granteeKind, setGranteeKind] = useState<ShareGranteeKind>('user');
  const [granteeInput, setGranteeInput] = useState('');
  const [selectedAgentId, setSelectedAgentId] = useState('');
  const [agentQuery, setAgentQuery] = useState('');
  const [showAllAgents, setShowAllAgents] = useState(false);
  const [manualAgentIdOpen, setManualAgentIdOpen] = useState(false);
  const [right, setRight] = useState<ShareRight>('work');
  const [expiryPreset, setExpiryPreset] = useState<ExpiryPreset>('never');
  const [selectedAgencyId, setSelectedAgencyId] = useState<string>('');
  const [selectedRoleName, setSelectedRoleName] = useState<string>('');
  const [accountScopes, setAccountScopes] = useState<AccountShareScope[]>(['conversation', 'project']);
  const [accountBudgetTokens, setAccountBudgetTokens] = useState<string>('0');
  const [billingMode, setBillingMode] = useState<ShareBillingMode>('owner_wallet');
  const [memoryPolicy, setMemoryPolicy] = useState<MemoryAccessPolicy>(() =>
    defaultMemoryAccessForShare({ resourceType: 'conversation', granteeKind: 'user', right: 'work' })
  );
  const [memoryTouched, setMemoryTouched] = useState(false);
  const [editingMemoryShareId, setEditingMemoryShareId] = useState<string | null>(null);
  const [editingMemoryPolicy, setEditingMemoryPolicy] = useState<MemoryAccessPolicy | null>(null);
  const [canDelegate, setCanDelegate] = useState(false);
  const [busy, setBusy] = useState(false);
  const [updatingId, setUpdatingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // above the early return: hooks must not move (a hook below it crashed this window, 12-13)
  const [linkState, setLinkState] = useState<Record<string, 'copied' | 'missing'>>({});
  // one plain choice by default - sees or works together (owner 12-18: the window confused); deciding, managing,
  // expiry and bringing own agents wait behind "More options"
  const [showMore, setShowMore] = useState(false);
  useEffect(() => {
    setShowMore(false);
    setAgentQuery('');
    setShowAllAgents(false);
    setManualAgentIdOpen(false);
    setSelectedAgentId('');
    setGranteeInput('');
    setBillingMode('owner_wallet');
    setMemoryTouched(false);
    setEditingMemoryShareId(null);
    setEditingMemoryPolicy(null);
    setError(null);
  }, [target?.resource_id, target?.resource_type]);

  useEffect(() => {
    if (!target || memoryTouched) return;
    setMemoryPolicy(
      defaultMemoryAccessForShare({
        resourceType: target.resource_type,
        granteeKind,
        right,
      })
    );
  }, [target?.resource_type, target?.resource_id, granteeKind, right, memoryTouched]);

  const isAccountTarget = target?.resource_type === 'account';
  useEffect(() => {
    // Gateway forbids right="manage" on account shares (app/collab/router.py)
    if (isAccountTarget && right === 'manage') {
      setRight('work');
    }
  }, [isAccountTarget, right]);

  const canManageShares = hasAccessCapability(target?.access, 'manage_shares', true);
  const canInviteAgent = hasAccessCapability(target?.access, 'invite_agent', true);
  const canCreateAnyShare = canManageShares || (target?.resource_type === 'project' && canInviteAgent);
  const lockedKind: ShareGranteeKind | undefined =
    target?.grantee ?? (!canManageShares && canInviteAgent && target?.resource_type === 'project' ? 'agent' : undefined);
  useEffect(() => {
    setGranteeKind(lockedKind ?? 'user');
  }, [lockedKind, target?.resource_id]);

  // Participants with work/decide inviting their own agent into a shared project cannot grant rights above their own.
  const RIGHT_RANK: Record<AccessRight, number> = { view: 1, work: 2, decide: 3, manage: 4, owner: 5 };
  const callerMaxRank =
    target?.access?.right && target.access.right in RIGHT_RANK
      ? RIGHT_RANK[target.access.right]
      : RIGHT_RANK.owner;
  useEffect(() => {
    if (RIGHT_RANK[right] > callerMaxRank) {
      const capped: ShareRight = callerMaxRank >= RIGHT_RANK.work ? 'work' : 'view';
      setRight(capped);
    }
  }, [callerMaxRank, right]);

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

  const allRightsMeta: Array<{
    id: ShareRight;
    label: string;
    desc: string;
    icon: React.ReactNode;
  }> = [
    {
      id: 'view',
      label: t('coworking.right_view'),
      desc: t('coworking.right_view_desc'),
      icon: <Eye className="h-3.5 w-3.5 shrink-0" />,
    },
    {
      id: 'work',
      label: t('coworking.right_work'),
      desc: t('coworking.right_work_desc'),
      icon: <Wrench className="h-3.5 w-3.5 shrink-0" />,
    },
    {
      id: 'decide',
      label: t('coworking.right_decide'),
      desc: t('coworking.right_decide_desc'),
      icon: <CheckSquare className="h-3.5 w-3.5 shrink-0" />,
    },
    ...(isAccountTarget
      ? []
      : [
          {
            id: 'manage' as ShareRight,
            label: t('coworking.right_manage'),
            desc: t('coworking.right_manage_desc'),
            icon: <Crown className="h-3.5 w-3.5 shrink-0" />,
          },
        ]),
  ];
  const rightsMeta = allRightsMeta.filter((r) => RIGHT_RANK[r.id] <= callerMaxRank);

  const resourceTypeIcon = () => {
    switch (target.resource_type) {
      case 'conversation':
        return <MessageSquare className="h-4 w-4 shrink-0" />;
      case 'project':
        return <Folder className="h-4 w-4 shrink-0" />;
      case 'agent':
        return <Bot className="h-4 w-4 shrink-0" />;
      case 'account':
        return <Globe className="h-4 w-4 shrink-0" />;
    }
  };

  const resourceTypeLabel = () => {
    switch (target.resource_type) {
      case 'conversation':
        return tx('shareModal.chat_history');
      case 'project':
        return tx('shareModal.project');
      case 'agent':
        return tx('shareModal.agent');
      case 'account':
        return tx('shareModal.account');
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

  const isTargetUnsyncedLocalAgent =
    target.resource_type === 'agent' && isLocalOnlyAgentId(target.resource_id);
  const isGranteeUnsyncedLocalAgent =
    granteeKind === 'agent' && isLocalOnlyAgentId(resolvedGranteeId);

  const memoryValidation = validateMemoryAccessPolicy(memoryPolicy);

  const canSubmit =
    !busy &&
    canCreateAnyShare &&
    (granteeKind === 'agent' ? canManageShares || canInviteAgent : canManageShares) &&
    !isTargetUnsyncedLocalAgent &&
    !isGranteeUnsyncedLocalAgent &&
    resolvedGranteeId.length > 0 &&
    memoryValidation.ok &&
    (!isAccountTarget || accountScopes.length > 0) &&
    (granteeKind === 'agent' || resolvedGranteeId.includes('@') || resolvedGranteeId.startsWith('imp_'));

  const handleCreate = async () => {
    if (isTargetUnsyncedLocalAgent || isGranteeUnsyncedLocalAgent) {
      setError(tx('conversationsView.agent_sync_required_for_share'));
      return;
    }
    if (!memoryValidation.ok) {
      setError(tx('memoryPolicy.opt.repo_keys_required'));
      return;
    }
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
        setError(tx('shareModal.already_has_this_access', { who }));
        return;
      }
      await handleChangeRight(existing, right);
      setError(tx('shareModal.already_had_access_the_right', { who }));
      setGranteeInput('');
      setSelectedAgentId('');
      return;
    }
    setBusy(true);

    const normalizedMemoryPolicy = enforceMemoryAccessInvariants(memoryPolicy);
    const constraints: Record<string, unknown> = {
      memory_access: normalizedMemoryPolicy,
      billing_mode: billingMode,
    };
    if (selectedAgencyId) constraints.agency_id = selectedAgencyId;
    if (selectedRoleName) constraints.role = selectedRoleName;
    if (canDelegate) constraints.can_delegate = true;
    const parsedBudget = Number.parseInt(accountBudgetTokens.trim(), 10);
    if (isAccountTarget) {
      constraints.scopes = accountScopes;
      constraints.budget_tokens_month = Number.isFinite(parsedBudget) && parsedBudget > 0 ? parsedBudget : 0;
    } else if (billingMode === 'member_cap') {
      constraints.budget_tokens_month = Number.isFinite(parsedBudget) && parsedBudget > 0 ? parsedBudget : null;
    }

    const targetOwnerId = (target.owner_id || target.access?.owner_id || '').trim() || undefined;
    const res = await createCloudShare({
      resource_type: target.resource_type,
      resource_id: target.resource_id,
      resource_label: target.resource_label,
      grantee_kind: granteeKind,
      grantee_id: resolvedGranteeId,
      grantee_label: resolvedGranteeLabel,
      right,
      constraints,
      expires_at: computeExpiryIso(expiryPreset),
      ...(targetOwnerId ? { owner_id: targetOwnerId } : {}),
    });

    setBusy(false);
    if (res.mode === 'error') {
      setError(
        res.error ||
          (tx('shareModal.failed_to_save_access_on'))
      );
      return;
    }
    onShareCreated(res.share, res.mode);
    setGranteeInput('');
    setSelectedAgentId('');
    setMemoryTouched(false);
  };

  const handleSaveShareMemory = async (share: CloudShareRecord, nextPolicy: MemoryAccessPolicy) => {
    const check = validateMemoryAccessPolicy(nextPolicy);
    if (!check.ok) {
      setError(tx('memoryPolicy.opt.repo_keys_required'));
      return;
    }
    const normalized = enforceMemoryAccessInvariants(nextPolicy);
    const nextConstraints: Record<string, unknown> = {
      ...(share.constraints && typeof share.constraints === 'object' ? share.constraints : {}),
      memory_access: normalized,
    };
    setUpdatingId(share.id);
    setError(null);
    const res = await updateCloudShare(share.id, { constraints: nextConstraints });
    setUpdatingId(null);
    if (res.mode === 'error') {
      setError(res.error || tx('shareModal.failed_to_update_rights_on'));
      return;
    }
    const updated: CloudShareRecord = res.share || {
      ...share,
      constraints: nextConstraints,
      updated_at: new Date().toISOString(),
    };
    onShareUpdated(updated, res.mode);
    setEditingMemoryShareId(null);
    setEditingMemoryPolicy(null);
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
          (tx('shareModal.failed_to_update_rights_on'))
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
          (tx('shareModal.failed_to_revoke_access_on'))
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
      className="fixed inset-0 z-[70] flex items-center justify-center scrim backdrop-blur-[2px] p-3 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label={t('coworking.share_access')}
      data-testid="global-share-modal"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-2xl surface-overlay border p-4 sm:p-5 flex flex-col gap-4 max-h-[90vh] overflow-y-auto">
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b divide-hairline pb-3">
          <div className="min-w-0 flex items-start gap-2.5">
            <div className="h-9 w-9 card-shape state-selected flex items-center justify-center shrink-0 mt-0.5">
              {resourceTypeIcon()}
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-sm font-semibold text-body truncate">
                  {tx('shareModal.share')}: {target.resource_label}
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
                  compact
                  what={tx('cloudSyncBadge.what.access')}
                  testId={syncMode === 'cloud' ? 'share-modal-sync-cloud' : syncMode ? 'share-modal-sync-local' : undefined}
                />
              </div>
              {/* the kind is already the badge next to the title: no second line repeating it (owner 12-13) */}
              {target.subtitle && target.subtitle.trim().toLowerCase() !== String(resourceTypeLabel()).trim().toLowerCase() && (
                <p className="text-xs text-muted mt-0.5 truncate">{target.subtitle}</p>
              )}
            </div>
          </div>
          <IconButton label={t('coworking.close')} icon={<X className="h-4 w-4" />}
            onClick={onClose}
            size="xs" className="shrink-0" />
        </div>

        {target.inProject && (
          <div className="notice px-3 py-2 text-xs text-body flex items-center gap-2" data-testid="share-modal-in-project">
            <Folder className="h-3.5 w-3.5 shrink-0" />
            <span>{tx('shareModal.in_project', { name: target.inProject })}</span>
          </div>
        )}

        {error && (
          <div className="notice notice-danger px-3 py-2 text-xs text-body">
            {error}
          </div>
        )}

        {!canCreateAnyShare && (
          <div className="notice px-3 py-2 text-xs text-muted" data-testid="share-modal-readonly-notice">
            {tx('remoteSteering.shared_view_only')}
          </div>
        )}

        {/* Grantee Kind Toggle (Human vs Agent) */}
        {canCreateAnyShare && (
        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold uppercase tracking-wider text-subtle">
              {lockedKind === 'agent'
                ? tx('shareModal.which_agent_to_add')
                : lockedKind === 'user'
                  ? tx('shareModal.who_to_invite_email')
                  : tx('shareModal.grant_access_to')}
            </span>
            {!lockedKind && (
              <SegmentedControl
                size="xs"
                aria-label={tx('shareModal.recipient_type')}
                value={granteeKind}
                onValueChange={(v) => setGranteeKind(v)}
                options={[
                  { value: 'user', label: tx('shareModal.person'), icon: <User className="h-3.5 w-3.5" /> },
                  { value: 'agent', label: tx('shareModal.agent'), icon: <Bot className="h-3.5 w-3.5" /> },
                ]}
              />
            )}
          </div>

          {granteeKind === 'user' ? (
            <div className="flex flex-col gap-1.5">
              <div className="text-2xs text-muted">
                {tx('shareModal.person_flow_hint')}
              </div>
              <div className="flex flex-col sm:flex-row gap-2">
                <Input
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
                    tx('shareModal.teammate_email_or_imperal_id')
                  }
                  size="sm" className="flex-1 min-w-0" />
                <DButton
                  node={{
                    id: 'share-modal-grant-user-btn',
                    type: 'Button',
                    props: {
                      label: tx('shareModal.grant_access'),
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
            </div>
          ) : (() => {
            const alreadyInIds = new Set(
              shares
                .filter(
                  (sh) =>
                    sh.resource_id === target.resource_id &&
                    !['revoked', 'declined', 'expired'].includes(String(sh.status || ''))
                )
                .map((sh) => sh.grantee_id)
            );
            const selectableAgents = availableAgents.filter((ag) => !alreadyInIds.has(ag.id));
            const q = agentQuery.trim().toLowerCase();
            const matchedAgents = q
              ? selectableAgents.filter((ag) =>
                  `${ag.label} ${ag.task || ''} ${ag.project || ''} ${ag.detail || ''} ${ag.id}`
                    .toLowerCase()
                    .includes(q)
                )
              : selectableAgents;
            const visibleAgents = showAllAgents || q ? matchedAgents : matchedAgents.slice(0, 6);
            const hiddenCount = Math.max(0, matchedAgents.length - visibleAgents.length);
            const localAgents = visibleAgents.filter((ag) => ag.where === 'local');
            const cloudAgents = visibleAgents.filter((ag) => ag.where !== 'local');

            const renderAgentOption = (ag: ShareAgentOption) => {
              const selected = selectedAgentId === ag.id;
              return (
                <ListRow
                  key={ag.id}
                  size="sm"
                  selected={selected}
                  data-testid={`share-agent-option-${ag.id}`}
                  onClick={() => {
                    setSelectedAgentId(selected ? '' : ag.id);
                    setGranteeInput(selected ? '' : ag.id);
                  }}
                  leading={
                    ag.where === 'local' ? (
                      <Laptop className="h-3.5 w-3.5 shrink-0" />
                    ) : (
                      <Cloud className="h-3.5 w-3.5 shrink-0" />
                    )
                  }
                  title={<span className="truncate font-medium">{ag.label}</span>}
                  description={
                    [ag.task, ag.project ? `project ${ag.project}` : ag.detail]
                      .filter(Boolean)
                      .join(' · ') || ag.id
                  }
                  meta={selected ? <Check className="h-3.5 w-3.5 shrink-0" /> : undefined}
                />
              );
            };

            return (
              <div className="flex flex-col gap-2" data-testid="share-agent-picker">
                <div className="text-2xs text-muted">
                  {tx('shareModal.agent_flow_hint')}
                </div>
                {selectableAgents.length > 0 ? (
                  <>
                    <div className="relative">
                      <Search className="h-3.5 w-3.5 text-muted absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <Input
                        type="text"
                        data-testid="share-agent-search-input"
                        value={agentQuery}
                        onChange={(e) => setAgentQuery(e.target.value)}
                        placeholder={tx('shareModal.search_your_agents')}
                        size="sm"
                        className="w-full pl-8"
                      />
                    </div>
                    <div className="flex flex-col gap-2 max-h-52 overflow-y-auto pr-0.5" data-testid="share-agent-quick-picks">
                      {localAgents.length > 0 && (
                        <div className="flex flex-col gap-1">
                          <div className="px-1 text-2xs font-semibold uppercase tracking-wider text-subtle">
                            {tx('liveAgents.on_this_computer')}
                          </div>
                          {localAgents.map(renderAgentOption)}
                        </div>
                      )}
                      {cloudAgents.length > 0 && (
                        <div className="flex flex-col gap-1">
                          <div className="px-1 text-2xs font-semibold uppercase tracking-wider text-subtle">
                            {tx('shareModal.in_the_cloud')}
                          </div>
                          {cloudAgents.map(renderAgentOption)}
                        </div>
                      )}
                      {matchedAgents.length === 0 && (
                        <div className="surface border px-3 py-3 text-center text-xs text-muted">
                          {tx('shareModal.no_matching_agents')}
                        </div>
                      )}
                    </div>
                    {hiddenCount > 0 && (
                      <Button
                        variant="ghost"
                        size="xs"
                        className="self-start text-muted"
                        onClick={() => setShowAllAgents(true)}
                      >
                        {tx('shareModal.show_more_agents', { count: hiddenCount })}
                      </Button>
                    )}
                  </>
                ) : (
                  <div className="card-shape border-dashed divide-hairline px-3 py-3 text-xs text-muted">
                    {tx('shareModal.no_agents_available_hint')}
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <Button
                    variant="ghost"
                    size="xs"
                    className="text-muted"
                    onClick={() => setManualAgentIdOpen((v) => !v)}
                  >
                    {manualAgentIdOpen
                      ? tx('shareModal.hide_manual_agent_id')
                      : tx('shareModal.enter_agent_id_manually')}
                  </Button>
                  <DButton
                    node={{
                      id: 'share-modal-grant-agent-btn',
                      type: 'Button',
                      props: {
                        label: tx('shareModal.add_agent'),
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

                {manualAgentIdOpen && (
                  <Input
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
                    placeholder={tx('shareModal.agent_or_session_id_e')}
                    size="sm"
                    className="w-full"
                  />
                )}
              </div>
            );
          })()}
        </div>
        )}

        {/* Granular 4-Rights Grid */}
        {canCreateAnyShare && (
        <div className="flex flex-col gap-2">
          <span className="text-xs font-semibold uppercase tracking-wider text-subtle">
            {tx('shareModal.what_they_can_do')}
          </span>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {rightsMeta.filter((r) => showMore || r.id === 'view' || r.id === 'work' || r.id === right).map((r) => (
              <ListRow
                key={r.id}
                data-testid={`share-right-option-${r.id}`}
                selected={right === r.id}
                onClick={() => setRight(r.id)}
                leading={r.icon}
                title={r.label}
                description={r.desc}
                meta={right === r.id ? <Check className="h-3.5 w-3.5 shrink-0" /> : undefined}
              />
            ))}
          </div>
        </div>
        )}

        {/* Memory Access Policy (§2.1 — strict opt-in & automatic invariant enforcement) */}
        {canCreateAnyShare && (
          <MemoryAccessPolicyPicker
            value={memoryPolicy}
            onChange={(next) => {
              setMemoryTouched(true);
              setMemoryPolicy(next);
            }}
            disabled={busy}
            recommendProjectOnly={target.resource_type === 'project' && granteeKind === 'user' && right !== 'view'}
            testIdPrefix="share-memory-access"
          />
        )}

        {/* Account-level canonical scopes & monthly budget (denied by default per gateway contract) */}
        {canCreateAnyShare && isAccountTarget && (
          <div className="surface border p-3 flex flex-col gap-2.5" data-testid="share-account-scopes-section">
            <div className="flex flex-col gap-1">
              <span className="text-xs font-semibold text-body">
                {tx('shareModal.account_scopes_title')}
              </span>
              <span className="text-2xs text-muted">
                {tx('shareModal.account_scopes_hint')}
              </span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {ACCOUNT_SHARE_SCOPES.map((sc) => {
                const active = accountScopes.includes(sc);
                return (
                  <Chip
                    key={sc}
                    selected={active}
                    data-testid={`share-account-scope-${sc}`}
                    onClick={() =>
                      setAccountScopes((prev) =>
                        prev.includes(sc) ? prev.filter((x) => x !== sc) : [...prev, sc]
                      )
                    }
                  >
                    {tx(`shareModal.scope.${sc}`)}
                  </Chip>
                );
              })}
            </div>
            <label className="flex flex-col gap-1 text-xs text-muted">
              <span>{tx('shareModal.account_budget_label')}</span>
              <Input
                type="number"
                min={0}
                step={1000}
                size="sm"
                data-testid="share-account-budget-input"
                value={accountBudgetTokens}
                onChange={(e) => setAccountBudgetTokens(e.target.value)}
                placeholder="0"
              />
              <span className="text-2xs text-subtle">{tx('shareModal.account_budget_hint')}</span>
            </label>
          </div>
        )}

        {canCreateAnyShare && (
        <Button
          variant="ghost"
          size="xs"
          data-testid="share-more-options"
          aria-expanded={showMore}
          onClick={() => setShowMore((v) => !v)}
          className="self-start text-muted"
          leading={<SlidersHorizontal className="h-3 w-3" />}
        >
          {showMore ? tx('shareModal.fewer_options') : tx('shareModal.more_options')}
        </Button>
        )}

        {/* Granular Constraints (Expiry, Agency/Role for Account, Delegation) */}
        {canCreateAnyShare && showMore && (
        <div className="surface border p-3 flex flex-col gap-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-body">
              <Clock className="h-3.5 w-3.5" />
              <span>{tx('shareModal.access_expiry')}</span>
            </span>
            <SegmentedControl<ExpiryPreset>
              size="xs"
              aria-label={tx('shareModal.access_expiry')}
              options={[
                { value: 'never', label: tx('shareModal.no_expiry') },
                { value: '24h', label: '24h' },
                { value: '7d', label: tx('shareModal.7d') },
                { value: '30d', label: tx('shareModal.30d') },
              ]}
              value={expiryPreset}
              onValueChange={setExpiryPreset}
            />
          </div>

          {(agencies.length > 0 || roles.length > 0) && target.resource_type === 'account' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1 border-t divide-hairline">
              {agencies.length > 0 && (
                <label className="flex flex-col gap-1 text-xs text-muted">
                  <span>{tx('shareModal.organization_agency')}</span>
                  <Select
                    value={selectedAgencyId}
                    onChange={(e) => setSelectedAgencyId(e.target.value)}
                    size="sm" 
                  >
                    <option value="">{tx('shareModal.personal_account')}</option>
                    {agencies.map((ag) => (
                      <option key={ag.agency_id} value={ag.agency_id}>
                        {ag.display_name}
                      </option>
                    ))}
                  </Select>
                </label>
              )}
              {roles.length > 0 && (
                <label className="flex flex-col gap-1 text-xs text-muted">
                  <span>{tx('shareModal.policy_role_rbac')}</span>
                  <Select
                    value={selectedRoleName}
                    onChange={(e) => setSelectedRoleName(e.target.value)}
                    size="sm" 
                  >
                    <option value="">{tx('shareModal.match_selected_right')}</option>
                    {roles.map((r) => (
                      <option key={r.id} value={r.name}>
                        {r.display_name || r.name}
                      </option>
                    ))}
                  </Select>
                </label>
              )}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t divide-hairline">
            <span className="text-xs font-medium text-body">
              {tx('shareModal.billing_mode_label')}
            </span>
            <SegmentedControl<ShareBillingMode>
              size="xs"
              aria-label={tx('shareModal.billing_mode_label')}
              options={SHARE_BILLING_MODES.map((m) => ({
                value: m,
                label: tx(`shareModal.billing_mode.${m}`),
              }))}
              value={billingMode}
              onValueChange={setBillingMode}
            />
          </div>

          {!isAccountTarget && billingMode === 'member_cap' && (
            <label className="flex flex-col gap-1 text-xs text-muted">
              <span>{tx('shareModal.account_budget_label')}</span>
              <Input
                type="number"
                min={0}
                step={1000}
                size="sm"
                data-testid="share-member-cap-budget-input"
                value={accountBudgetTokens}
                onChange={(e) => setAccountBudgetTokens(e.target.value)}
                placeholder="0"
              />
              <span className="text-2xs text-subtle">{tx('shareModal.account_budget_hint')}</span>
            </label>
          )}

          <label className="flex items-center gap-2 text-xs text-muted cursor-pointer select-none">
            <Checkbox
              checked={canDelegate}
              onChange={(e) => setCanDelegate(e.target.checked)}
              className="rounded border-hair accent-primary"
            />
            <span>
              {tx('shareModal.they_may_bring_their_own')}
            </span>
          </label>
        </div>
        )}

        {/* Active Shares List for this Resource */}
        <div className="flex flex-col gap-2" data-testid="share-modal-recipients-list">
          <div className="flex items-center justify-between">
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-subtle">
              <Users className="h-3.5 w-3.5" />
              <span>
                {tx('shareModal.who_has_access')} ({resourceShares.length})
              </span>
            </span>
          </div>

          {resourceShares.length === 0 ? (
            <div className="card-shape border-dashed divide-hairline bg-app/50 px-3 py-4 text-center text-xs text-muted">
              {tx('shareModal.not_shared_yet_invite_a')}
            </div>
          ) : (
            <div className="flex flex-col gap-1.5 max-h-52 overflow-y-auto pr-0.5">
              {resourceShares.map((s) => {
                const shareMem = extractShareMemoryAccessPolicy(s.constraints) ?? makePresetMemoryAccessPolicy('none');
                const isEditingMem = editingMemoryShareId === s.id && editingMemoryPolicy !== null;
                return (
                <div
                  key={s.id}
                  data-testid={`share-recipient-row-${s.id}`}
                  className="flex flex-col gap-2 surface border px-3 py-2"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="h-7 w-7 surface border flex items-center justify-center shrink-0 text-body">
                      {s.grantee_kind === 'agent' ? (
                        <Bot className="h-3.5 w-3.5" />
                      ) : (
                        <User className="h-3.5 w-3.5" />
                      )}
                    </span>
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-body truncate flex items-center gap-1.5">
                        <span className="truncate">{s.grantee_label || s.grantee_id}</span>
                        <ShareStatusBadge status={s.status} />
                        <span className="text-2xs px-1.5 py-0.5 surface border text-muted shrink-0">
                          {s.grantee_kind === 'agent'
                            ? tx('shareModal.agent')
                            : tx('shareModal.human')}
                        </span>
                        <span
                          className="text-2xs px-1.5 py-0.5 surface border text-muted shrink-0"
                          data-testid={`share-recipient-memory-badge-${s.id}`}
                        >
                          {tx(`memoryPolicy.mode.${shareMem.mode}`)}
                        </span>
                        {s.direction === 'incoming' && (
                          <span className="badge badge-primary text-2xs py-0.5 shrink-0">
                            {tx('shareModal.shared_with_you')}
                          </span>
                        )}
                      </div>
                      <div className="text-2xs text-muted truncate">
                        {s.grantee_id}
                        {s.expires_at ? ` · ${tx('shareModal.until')} ${s.expires_at.slice(0, 10)}` : ''}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    {canManageShares && s.direction !== 'incoming' && (
                      <Button
                        size="xs"
                        variant={isEditingMem ? 'primary' : 'ghost'}
                        data-testid={`share-edit-memory-btn-${s.id}`}
                        disabled={updatingId === s.id}
                        onClick={() => {
                          if (isEditingMem) {
                            setEditingMemoryShareId(null);
                            setEditingMemoryPolicy(null);
                          } else {
                            setEditingMemoryShareId(s.id);
                            setEditingMemoryPolicy(shareMem);
                          }
                        }}
                      >
                        {tx('memoryPolicy.title')}
                      </Button>
                    )}
                    {!linkDoorMissing && s.direction !== 'incoming' && s.grantee_kind !== 'agent' && (s.status === 'pending' || s.status === 'active' || !s.status) && (
                      <Button
                        onClick={() => void copyPersonLink(s)}
                        title={
                          tx('shareModal.copy_the_link_for_only', { p: s.grantee_label || s.grantee_id })
                        }
                        size="xs"
                      >
                        {linkState[s.id] === 'copied' ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                        {linkState[s.id] === 'copied'
                          ? tx('shareModal.copied')
                          : linkState[s.id] === 'missing'
                            ? tx('shareModal.no_link_yet')
                            : tx('shareModal.link')}
                      </Button>
                    )}
                    <Select
                      aria-label={tx('shareModal.change_right')}
                      disabled={!canManageShares || updatingId === s.id || s.direction === 'incoming'}
                      value={s.right}
                      onChange={(e) => void handleChangeRight(s, e.target.value as ShareRight)}
                      size="sm" className="font-medium"
                    >
                      <option value="view">{t('coworking.right_view')}</option>
                      <option value="work">{t('coworking.right_work')}</option>
                      <option value="decide">{t('coworking.right_decide')}</option>
                      {!isAccountTarget && <option value="manage">{t('coworking.right_manage')}</option>}
                    </Select>
                    {canManageShares && s.direction !== 'incoming' && (
                      <DangerButton
                        testId={`share-revoke-btn-${s.id}`}
                        disabled={updatingId === s.id}
                        onConfirm={() => void handleRevoke(s.id)}
                        title={tx('shareModal.revoke_access')}
                        question={tx('shareModal.revoke_access_for', { p: s.grantee_label || s.grantee_id })}
                        confirmLabel={tx('shareModal.yes_revoke')}
                      />
                    )}
                  </div>
                  </div>
                  {isEditingMem && editingMemoryPolicy && (
                    <div className="pt-2 border-t divide-hairline flex flex-col gap-2" data-testid={`share-edit-memory-panel-${s.id}`}>
                      <MemoryAccessPolicyPicker
                        value={editingMemoryPolicy}
                        onChange={setEditingMemoryPolicy}
                        disabled={updatingId === s.id}
                        compact
                        testIdPrefix={`share-row-memory-${s.id}`}
                      />
                      <div className="flex items-center justify-end gap-1.5">
                        <Button
                          size="xs"
                          variant="ghost"
                          onClick={() => {
                            setEditingMemoryShareId(null);
                            setEditingMemoryPolicy(null);
                          }}
                        >
                          {tx('shareModal.cancel')}
                        </Button>
                        <Button
                          size="xs"
                          variant="primary"
                          data-testid={`share-save-memory-btn-${s.id}`}
                          disabled={updatingId === s.id || !validateMemoryAccessPolicy(editingMemoryPolicy).ok}
                          onClick={() => void handleSaveShareMemory(s, editingMemoryPolicy)}
                        >
                          {tx('memoryPolicy.save')}
                        </Button>
                      </div>
                    </div>
                  )}
                </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="pt-3 border-t divide-hairline flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">

            <span className="text-xs text-muted hidden sm:inline-flex items-center gap-1">
              <Shield className="h-3 w-3" />
              <span>
                {tx('shareModal.the_cloud_checks_rights_on')}
              </span>
            </span>
          </div>
          <DButton
            node={{
              id: 'share-modal-done-btn',
              type: 'Button',
              props: {
                label: tx('shareModal.done'),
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
