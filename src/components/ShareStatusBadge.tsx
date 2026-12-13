import React from 'react';

/**
 * Where a share stands, in words and a fixed colour (owner 12-12: "статус, если человек принял или pending -
 * важнейшая деталь"): waiting to be accepted, accepted, declined, revoked, expired.
 */
export function shareStatusLook(status: string | null | undefined, isRu: boolean): { text: string; cls: string; hint: string } {
  const st = (status || 'active').toLowerCase();
  switch (st) {
    case 'pending':
    case 'invited':
      return {
        text: isRu ? 'ждёт принятия' : 'waiting to accept',
        cls: 'bg-amber-500/15 text-amber-500 border-amber-500/30',
        hint: isRu ? 'Приглашение отправлено, человек ещё не принял его' : 'The invitation is sent; the person has not accepted it yet',
      };
    case 'declined':
    case 'rejected':
      return {
        text: isRu ? 'отклонил' : 'declined',
        cls: 'bg-red-500/15 text-red-500 border-red-500/30',
        hint: isRu ? 'Человек отказался от доступа' : 'The person declined the access',
      };
    case 'revoked':
      return { text: isRu ? 'отозван' : 'revoked', cls: 'bg-panel text-subtle border-hair', hint: isRu ? 'Доступ отозван' : 'Access was revoked' };
    case 'expired':
      return { text: isRu ? 'истёк' : 'expired', cls: 'bg-panel text-subtle border-hair', hint: isRu ? 'Срок доступа истёк' : 'The access has expired' };
    default:
      return {
        text: isRu ? 'принял' : 'accepted',
        cls: 'bg-emerald-500/15 text-emerald-500 border-emerald-500/30',
        hint: isRu ? 'Человек принял доступ и пользуется им' : 'The person accepted and has the access',
      };
  }
}

export const ShareStatusBadge: React.FC<{ status?: string | null; isRu: boolean; className?: string }> = ({ status, isRu, className }) => {
  const look = shareStatusLook(status, isRu);
  return (
    <span data-testid="share-status" title={look.hint} className={`inline-flex items-center rounded-full border px-1.5 py-0.5 text-[10px] font-medium shrink-0 ${look.cls} ${className ?? ''}`}>
      {look.text}
    </span>
  );
};
