/**
 * What a turn was charged, as the kernel re-sends it on the account's event stream (action usage_charged, owner
 * 12-17): the line under an answer must be the whole charge - model, functions, kernel work - and a late charge
 * (a check, the narration) re-sends it for the same msg_id. The numbers go into the message's metadata, where the
 * kit's readMessageMeta reads them (charged: true -> credits is the total; fresh_in/cache_read/cache_write/out the
 * split on hover). The desktop adds nothing up itself.
 */
const CHARGE_FIELDS = [
  'credits',
  'turn_credits',
  'function_credits',
  'kernel_credits',
  'fresh_in',
  'cache_read',
  'cache_write',
  'out',
  'tokens',
  'service_credits',
  'service_tokens',
] as const;

type WithCharge = { id: string; metadata?: Record<string, unknown> | null; raw?: Record<string, unknown> | null };

export function applyUsageCharged<T extends WithCharge>(list: T[], data: Record<string, unknown>): T[] {
  const msgId = typeof data.msg_id === 'string' ? data.msg_id : '';
  if (!msgId) return list;
  const charge: Record<string, unknown> = { charged: true };
  for (const k of CHARGE_FIELDS) if (typeof data[k] === 'number') charge[k] = data[k];
  if (typeof charge.credits !== 'number') return list;
  let hit = false;
  const next = list.map((m) => {
    const raw = m.raw ?? null;
    const same = m.id === msgId || raw?.id === msgId || raw?.message_id === msgId;
    if (!same) return m;
    hit = true;
    const base: Record<string, unknown> = raw ?? { id: m.id };
    const md = { ...((base.metadata as Record<string, unknown> | undefined) ?? m.metadata ?? {}), ...charge };
    // top-level fields win in readMessageMeta, so the fresh charge goes on both levels
    return { ...m, metadata: md, raw: { ...base, ...charge, metadata: md } };
  });
  return hit ? next : list;
}
