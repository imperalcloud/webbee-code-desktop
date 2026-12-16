import React from 'react';
import { tx } from '../lib/i18n';

/**
 * Where a share stands, in words and a fixed colour (owner 12-12: "статус, если человек принял или pending -
 * важнейшая деталь"): waiting to be accepted, accepted, declined, revoked, expired.
 */
export function shareStatusLook(status: string | null | undefined): { text: string; cls: string; hint: string } {
  const st = (status || 'active').toLowerCase();
  switch (st) {
    case 'pending':
    case 'invited':
      return {
        text: tx('shareStatusBadge.waiting_to_accept'),
        cls: 'bg-warning/15 text-warning border-warning/30',
        hint: tx('shareStatusBadge.the_invitation_is_sent_the'),
      };
    case 'declined':
    case 'rejected':
      return {
        text: tx('shareStatusBadge.declined'),
        cls: 'bg-danger/15 text-danger border-danger/30',
        hint: tx('shareStatusBadge.the_person_declined_the_access'),
      };
    case 'revoked':
      return { text: tx('shareStatusBadge.revoked'), cls: 'bg-panel text-subtle border-hair', hint: tx('shareStatusBadge.access_was_revoked') };
    case 'expired':
      return { text: tx('shareStatusBadge.expired'), cls: 'bg-panel text-subtle border-hair', hint: tx('shareStatusBadge.the_access_has_expired') };
    default:
      return {
        text: tx('shareStatusBadge.accepted'),
        cls: 'bg-success/15 text-success border-success/30',
        hint: tx('shareStatusBadge.the_person_accepted_and_has'),
      };
  }
}

export const ShareStatusBadge: React.FC<{ status?: string | null; className?: string }> = ({ status, className }) => {
  const look = shareStatusLook(status);
  return (
    <span data-testid="share-status" title={look.hint} className={`inline-flex items-center rounded-full border px-1.5 py-0.5 text-2xs font-medium shrink-0 ${look.cls} ${className ?? ''}`}>
      {look.text}
    </span>
  );
};
