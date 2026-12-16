import React, { useCallback, useEffect, useState } from 'react';
import { BadgeCheck, Folder, KeyRound, Loader2, MessageSquare, ShieldAlert, ShieldCheck, Unplug, User } from 'lucide-react';
import { DangerButton } from './DangerButton';
import { ShareStatusBadge } from './ShareStatusBadge';
import { api } from '../lib/api';
import { deleteCloudShare, syncCloudShares } from '../features/coworking/centralShareStore';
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
  const { shares, reload } = useAgentShares(agentIds && agentIds.length ? agentIds : [agentId]);
  const [passport, setPassport] = useState<{ state: 'loading' | 'ok' | 'none'; p?: Passport }>({ state: 'loading' });
  const [note, setNote] = useState<string | null>(null);

  const load = reload;

  useEffect(() => {
    api
      .gateway<Passport>(`/v1/agents/${encodeURIComponent(agentId)}/passport`, { method: 'GET', silent: true })
      .then((p) => setPassport({ state: 'ok', p }))
      .catch(() => setPassport({ state: 'none' }));
  }, [agentId]);

  const p = passport.p;
  const icon = (t: string) => (t === 'project' ? <Folder className="h-3 w-3" /> : t === 'conversation' ? <MessageSquare className="h-3 w-3" /> : <User className="h-3 w-3" />);

  return (
    <div className="flex flex-col gap-3 min-w-0 text-xs" data-testid="agent-access-panel">
      {/* access given to this agent */}
      <div className="flex flex-col gap-1.5">
        <div className="text-2xs font-semibold uppercase tracking-wider text-muted">{tx('agentAccessPanel.agent_s_access')}</div>
        {shares === null ? (
          <div className="flex items-center gap-1.5 text-muted">
            <Loader2 className="h-3 w-3 animate-spin" />
            {tx('agentAccessPanel.loading')}
          </div>
        ) : shares.length === 0 ? (
          <div className="rounded-lg border border-dashed border-hair px-2.5 py-2 text-muted">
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
          <div className="rounded-lg border border-dashed border-hair px-2.5 py-2 text-muted">
            {tx('agentAccessPanel.the_cloud_does_not_give')}
          </div>
        )}
        {passport.state === 'ok' && p && (
          <div className={`rounded-lg border px-2.5 py-2 flex flex-col gap-1 ${p.revoked ? 'border-danger/40 bg-danger/8' : 'border-success/35 bg-success/6'}`}>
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
