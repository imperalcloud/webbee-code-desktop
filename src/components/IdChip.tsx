import React, { useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { tx } from '../lib/i18n';

/**
 * An id shown plainly and copied in one click (owner 12-12: "для агентов везде явно показывать ID, чтобы легко
 * скопировать для шеринга"). Shows the tail when it is long; the whole id is in the tooltip and in the clipboard.
 */
export const IdChip: React.FC<{ id: string; label?: string; className?: string }> = ({ id, label, className }) => {
  const [copied, setCopied] = useState(false);
  if (!id) return null;
  const shown = id.length > 18 ? `…${id.slice(-12)}` : id;
  const name = label ?? 'ID';
  const copy = (e: React.SyntheticEvent) => {
    e.stopPropagation();
    e.preventDefault();
    navigator.clipboard?.writeText(id).then(
          () => {
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1500);
          },
      () => {}
    );
  };
  // a span with the button role: it often sits inside a clickable card, where a real <button> may not nest
  return (
    <span
      role="button"
      tabIndex={0}
      data-testid="id-chip"
      onClick={copy}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') copy(e);
      }}
      title={tx('idChip.click_to_copy', { name, id })}
      aria-label={tx('idChip.copy', { name, id })}
      className={`cursor-pointer inline-flex items-center gap-1 rounded-md border border-hair bg-app px-1.5 py-0.5 text-2xs font-mono text-muted hover:text-body hover:border-primary/40 transition-colors max-w-full ${className ?? ''}`}
    >
      <span className="shrink-0 text-subtle">{name}</span>
      <span className="truncate">{shown}</span>
      {copied ? <Check className="h-3 w-3 text-success shrink-0" /> : <Copy className="h-3 w-3 shrink-0" />}
    </span>
  );
};
