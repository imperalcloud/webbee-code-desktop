import React, { useCallback, useEffect, useState } from 'react';
import { BadgeCheck, Folder, KeyRound, Loader2, MessageSquare, ShieldAlert, ShieldCheck, Unplug, User } from 'lucide-react';
import { Button } from '@imperal/ui-kit/controls';
import { DangerButton } from './DangerButton';
import { ShareStatusBadge } from './ShareStatusBadge';
import { MemoryAccessPolicyPicker } from './MemoryAccessPolicyPicker';
import { deleteCloudShare, syncCloudShares } from '../features/coworking/centralShareStore';
import { api } from '../lib/api';
import { invokeCommand, isTauriEnvironment } from '../lib/bridge';
import {
  enforceMemoryAccessInvariants,
  makePresetMemoryAccessPolicy,
  normalizeMemoryAccessPolicy,
  validateMemoryAccessPolicy,
  type MemoryAccessPolicy,
} from '../lib/memoryAccessPolicy';
import { isLocalOnlyAgentId } from '../features/conversations/agentSessionsStore';
import type { CloudShareRecord } from '@imperal/ui-kit/work';
import { currentLocale, tx, txOr } from '../lib/i18n';

/**
 * An agent's access and passport, the same wherever the agent is seen - its chat and its card in the Agents Room
 * (owner 12-13). Access = the shares given to this agent (the same records as the Share window, one store);
 * passport = its OSIIF identity and rights as the kernel holds them (one door, no copy of rights here).
 */

interface Passport {
  did?: string;
  issuer?: string;
  subject_label?: string;
  capabilities?: Array<{ action?: string; resource?: string; right?: string }>;
  constraints?: Record<string, unknown>;
  expires_at?: string | number | null;
  delegated_from?: string[] | string | null;
  revoked?: boolean;
  revoked_at?: string | number | null;
  verified_at?: string | number | null;
  source?: string;
}

function dateText(v: string | number | null | undefined): string {
  if (v == null || v === '') return tx('agentAccessPanel.no_expiry');
  const t = typeof v === 'number' ? (v > 1e12 ? v : v * 1000) : Date.parse(v);
  if (!Number.isFinite(t)) return String(v);
  return new Date(t).toLocaleDateString(currentLocale(), { day: 'numeric', month: 'short', year: 'numeric' });
}

/** The shares given to an agent, by any of its ids (an agent has a few: local id, cloud session id, run id). */
export function useAgentShares(agentIds: string[]): { shares: CloudShareRecord[] | null; reload: () => Promise<void> } {
  const key = agentIds.filter(Boolean).join('|');
  const [shares, setShares] = useState<CloudShareRecord[] | null>(null);
  const reload = useCallback(async () => {
    const ids = new Set(key.split('|').filter(Boolean));
    const res = await syncCloudShares();
    setShares(
      res.shares.filter(
        (s) => s.grantee_kind === 'agent' && ids.has(s.grantee_id) && !['revoked', 'declined', 'expired'].includes(String(s.status || ''))
      )
    );
  }, [key]);
  useEffect(() => {
    void reload();
  }, [reload]);
  return { shares, reload };
}

export function rightWord(right: string): string {
  return txOr(`access.right.${right}`, right);
}

export const AgentAccessPanel: React.FC<{ agentId: string; agentIds?: string[] }> = ({ agentId, agentIds }) => {
  const allIds = agentIds && agentIds.length ? agentIds : [agentId];
  const { shares, reload } = useAgentShares(allIds);
  // Gateway does not expose /v1/agents/{id}/passport; avoid firing a guaranteed 404 on every mount.
  const [passport] = useState<{ state: 'loading' | 'ok' | 'none'; p?: Passport }>({ state: 'none' });
  const [note, setNote] = useState<string | null>(null);

  // Canonical agent memory policy (§2.4): GET/PATCH /v1/agent/sessions/{session_id}/memory-policy
  const cloudSessionId =
    allIds.find((id) => Boolean(id && id.trim() && !isLocalOnlyAgentId(id)))?.trim() || null;
  const [memoryPolicy, setMemoryPolicy] = useState<MemoryAccessPolicy>(() =>
    makePresetMemoryAccessPolicy('none')
  );
  const [savedMemoryPolicy, setSavedMemoryPolicy] = useState<MemoryAccessPolicy>(() =>
    makePresetMemoryAccessPolicy('none')
  );
  const [memoryLoading, setMemoryLoading] = useState(false);
  const [memorySaving, setMemorySaving] = useState(false);
  const [memoryStatus, setMemoryStatus] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  useEffect(() => {
    if (!cloudSessionId) {
      const def = makePresetMemoryAccessPolicy('none');
      setMemoryPolicy(def);
      setSavedMemoryPolicy(def);
      setMemoryStatus(null);
      return;
    }
    let cancelled = false;
    setMemoryLoading(true);
    setMemoryStatus(null);
    const fetchPolicy: Promise<MemoryAccessPolicy> = isTauriEnvironment()
      ? invokeCommand<Record<string, unknown>>('get_agent_memory_policy', {
          session_id: cloudSessionId,
        }).then((raw) => {
          const inner =
            raw && typeof raw === 'object' && raw.memory_policy && typeof raw.memory_policy === 'object'
              ? raw.memory_policy
              : raw && typeof raw === 'object' && raw.policy && typeof raw.policy === 'object'
                ? raw.policy
                : raw;
          return normalizeMemoryAccessPolicy(inner);
        })
      : api.getAgentMemoryPolicy(cloudSessionId).then((res) => res.policy);

    void fetchPolicy
      .then((pol) => {
        if (cancelled) return;
        const clean = enforceMemoryAccessInvariants(pol);
        setMemoryPolicy(clean);
        setSavedMemoryPolicy(clean);
      })
      .catch(() => {
        if (cancelled) return;
        // Default strict opt-in ('none') when session has no custom policy yet or gateway is pre-v2
        const def = makePresetMemoryAccessPolicy('none');
        setMemoryPolicy(def);
        setSavedMemoryPolicy(def);
      })
      .finally(() => {
        if (!cancelled) setMemoryLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [cloudSessionId]);

  const memoryDirty =
    JSON.stringify(enforceMemoryAccessInvariants(memoryPolicy)) !==
    JSON.stringify(enforceMemoryAccessInvariants(savedMemoryPolicy));

  const handleSaveMemoryPolicy = async () => {
    if (!cloudSessionId || memorySaving) return;
    const check = validateMemoryAccessPolicy(memoryPolicy);
    if (!check.ok) {
      setMemoryStatus({ kind: 'err', text: tx('memoryPolicy.opt.repo_keys_required') });
      return;
    }
    const normalized = enforceMemoryAccessInvariants(memoryPolicy);
    setMemorySaving(true);
    setMemoryStatus(null);
    try {
      const updated: MemoryAccessPolicy = isTauriEnvironment()
        ? await invokeCommand<Record<string, unknown>>('update_agent_memory_policy', {
            session_id: cloudSessionId,
            policy: normalized,
          }).then((raw) => {
            const inner =
              raw && typeof raw === 'object' && raw.memory_policy && typeof raw.memory_policy === 'object'
                ? raw.memory_policy
                : raw && typeof raw === 'object' && raw.policy && typeof raw.policy === 'object'
                  ? raw.policy
                  : raw;
            return normalizeMemoryAccessPolicy(inner);
          })
        : await api.updateAgentMemoryPolicy(cloudSessionId, normalized).then((res) => {
            if (!res.ok) {
              throw new Error(res.error || tx('agentAccessPanel.memory_policy_save_failed'));
            }
            return res.policy;
          });
      const clean = enforceMemoryAccessInvariants(updated);
      setMemoryPolicy(clean);
      setSavedMemoryPolicy(clean);
      setMemoryStatus({ kind: 'ok', text: tx('agentAccessPanel.memory_policy_saved') });
    } catch (err) {
      setMemoryStatus({
        kind: 'err',
        text: err instanceof Error ? err.message : tx('agentAccessPanel.memory_policy_save_failed'),
      });
    } finally {
      setMemorySaving(false);
    }
  };

  const load = reload;

  const p = passport.p;
  const icon = (t: string) => (t === 'project' ? <Folder className="h-3 w-3" /> : t === 'conversation' ? <MessageSquare className="h-3 w-3" /> : <User className="h-3 w-3" />);

  return (
    <div className="flex flex-col gap-3 min-w-0 text-xs" data-testid="agent-access-panel">
      {/* Agent memory policy (§2.4 — strict opt-in by default) */}
      <div className="flex flex-col gap-1.5" data-testid="agent-memory-policy-section">
        <div className="flex items-center justify-between gap-2">
          <div className="text-2xs font-semibold uppercase tracking-wider text-muted">
            {tx('agentAccessPanel.memory_policy_heading')}
          </div>
          {memoryLoading && <Loader2 className="h-3 w-3 animate-spin text-muted" />}
        </div>
        {!cloudSessionId ? (
          <div className="card-shape border-dashed divide-hairline px-2.5 py-2 text-muted">
            {tx('agentAccessPanel.memory_policy_sync_required')}
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            <MemoryAccessPolicyPicker
              value={memoryPolicy}
              onChange={(next) => {
                setMemoryPolicy(next);
                setMemoryStatus(null);
              }}
              disabled={memoryLoading || memorySaving}
              compact
              testIdPrefix="agent-memory-policy"
            />
            {memoryDirty && (
              <div className="flex items-center justify-end gap-1.5">
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={memorySaving}
                  onClick={() => {
                    setMemoryPolicy(savedMemoryPolicy);
                    setMemoryStatus(null);
                  }}
                >
                  {tx('agentAccessPanel.memory_policy_reset')}
                </Button>
                <Button
                  size="xs"
                  variant="primary"
                  data-testid="agent-memory-policy-save"
                  disabled={memorySaving}
                  onClick={() => void handleSaveMemoryPolicy()}
                >
                  {memorySaving ? tx('settings.saving') : tx('settings.save')}
                </Button>
              </div>
            )}
            {memoryStatus && (
              <div
                data-testid="agent-memory-policy-status"
                className={memoryStatus.kind === 'err' ? 'text-danger' : 'text-success'}
              >
                {memoryStatus.text}
              </div>
            )}
          </div>
        )}
      </div>

      {/* access given to this agent */}
      <div className="flex flex-col gap-1.5">
        <div className="text-2xs font-semibold uppercase tracking-wider text-muted">{tx('agentAccessPanel.agent_s_access')}</div>
        {shares === null ? (
          <div className="flex items-center gap-1.5 text-muted">
            <Loader2 className="h-3 w-3 animate-spin" />
            {tx('agentAccessPanel.loading')}
          </div>
        ) : shares.length === 0 ? (
          <div className="card-shape border-dashed divide-hairline px-2.5 py-2 text-muted">
            {tx('agentAccessPanel.nothing_is_shared_with_this')}
          </div>
        ) : (
          shares.map((s) => (
            <div key={s.id} className="flex items-center gap-2 surface border px-2.5 py-1.5 min-w-0">
              <span className="text-primary shrink-0">{icon(s.resource_type)}</span>
              <span className="truncate flex-1 text-body" title={s.resource_label || s.resource_id}>
                {s.resource_label || s.resource_id}
              </span>
              <span className="shrink-0 text-muted">{txOr(`access.right.${s.right}`, s.right)}</span>
              <ShareStatusBadge status={s.status} />
              <DangerButton
                onConfirm={async () => {
                  const r = await deleteCloudShare(s.id);
                  setNote(r.mode === 'error' ? (tx('agentAccessPanel.could_not_revoke')) : tx('agentAccessPanel.access_revoked'));
                  void load();
                }}
                title={tx('agentAccessPanel.revoke_this_access_from_the')}
                question={tx('agentAccessPanel.revoke')}
                confirmLabel={tx('agentAccessPanel.revoke_2')}
                icon={<Unplug className="h-3 w-3" />}
              />
            </div>
          ))
        )}
        {note && <div className="text-muted">{note}</div>}
      </div>

      {/* the OSIIF passport, as the kernel holds it */}
      <div className="flex flex-col gap-1.5">
        <div className="text-2xs font-semibold uppercase tracking-wider text-muted">{tx('agentAccessPanel.osiif_passport')}</div>
        {passport.state === 'loading' && (
          <div className="flex items-center gap-1.5 text-muted">
            <Loader2 className="h-3 w-3 animate-spin" />
            {tx('agentAccessPanel.checking_the_passport')}
          </div>
        )}
        {passport.state === 'none' && (
          <div className="card-shape border-dashed divide-hairline px-2.5 py-2 text-muted">
            {tx('agentAccessPanel.the_cloud_does_not_give')}
          </div>
        )}
        {passport.state === 'ok' && p && (
          <div className={`notice px-2.5 py-2 flex flex-col gap-1 ${p.revoked ? 'notice-danger' : 'notice-success'}`}>
            <div className="flex items-center gap-1.5 font-medium text-body">
              {p.revoked ? <ShieldAlert className="h-3.5 w-3.5 text-danger" /> : <ShieldCheck className="h-3.5 w-3.5 text-success" />}
              {p.revoked
                ? tx('agentAccessPanel.revoked_on', { date: dateText(p.revoked_at) })
                : tx('agentAccessPanel.valid')}
              <span className="ml-auto text-2xs text-muted">{tx('agentAccessPanel.until')} {dateText(p.expires_at)}</span>
            </div>
            {p.did && (
              <div className="flex items-center gap-1 font-mono text-2xs text-muted truncate" title={p.did}>
                <KeyRound className="h-3 w-3 shrink-0" />
                {p.did}
              </div>
            )}
            {p.capabilities && p.capabilities.length > 0 && (
              <ul className="flex flex-col gap-0.5">
                {p.capabilities.slice(0, 8).map((c, i) => (
                  <li key={i} className="flex items-center gap-1 text-body">
                    <BadgeCheck className="h-3 w-3 text-primary shrink-0" />
                    <span className="truncate">{[c.action, c.resource].filter(Boolean).join(' · ')}</span>
                    {c.right && <span className="ml-auto text-muted shrink-0">{txOr(`access.right.${c.right}`, c.right)}</span>}
                  </li>
                ))}
              </ul>
            )}
            {p.delegated_from && (
              <div className="text-2xs text-muted truncate">
                {tx('agentAccessPanel.rights_from')}
                {Array.isArray(p.delegated_from) ? p.delegated_from.join(' → ') : p.delegated_from}
              </div>
            )}
            {p.verified_at && (
              <div className="text-2xs text-muted">
                {tx('agentAccessPanel.verified')}
                {dateText(p.verified_at)} · {p.source === 'osiif' ? 'OSIIF' : tx('agentAccessPanel.imperal_kernel')}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
