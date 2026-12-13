import React, { useEffect, useRef, useState } from 'react';
import { Trash2 } from 'lucide-react';

/**
 * Every destructive action asks twice (owner 12-12): the first click turns the button into the question ("Revoke
 * access for X?"), the second does it; left alone, it goes back after 5 s. Escape cancels.
 */
export const DangerButton: React.FC<{
  onConfirm: () => void;
  question: string;
  title: string;
  confirmLabel: string;
  disabled?: boolean;
  testId?: string;
  icon?: React.ReactNode;
}> = ({ onConfirm, question, title, confirmLabel, disabled, testId, icon }) => {
  const [asking, setAsking] = useState(false);
  const timer = useRef<number | null>(null);
  useEffect(() => () => {
    if (timer.current) window.clearTimeout(timer.current);
  }, []);
  if (!asking) {
    return (
      <button
        type="button"
        data-testid={testId}
        disabled={disabled}
        onClick={(e) => {
          e.stopPropagation();
          setAsking(true);
          timer.current = window.setTimeout(() => setAsking(false), 5000);
        }}
        className="p-1.5 rounded-lg border border-hair bg-app text-muted hover:text-red-500 hover:border-red-500/40 transition-colors disabled:opacity-50"
        title={title}
        aria-label={title}
      >
        {icon ?? <Trash2 className="h-3.5 w-3.5" />}
      </button>
    );
  }
  return (
    <span className="inline-flex items-center gap-1" onKeyDown={(e) => e.key === 'Escape' && setAsking(false)}>
      <span className="text-[11px] text-red-500 font-medium">{question}</span>
      <button
        type="button"
        autoFocus
        data-testid={testId ? `${testId}-confirm` : undefined}
        onClick={(e) => {
          e.stopPropagation();
          if (timer.current) window.clearTimeout(timer.current);
          setAsking(false);
          onConfirm();
        }}
        className="rounded-lg bg-red-500 px-2 py-1 text-[11px] font-semibold text-white hover:opacity-90"
      >
        {confirmLabel}
      </button>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          setAsking(false);
        }}
        className="rounded-lg border border-hair px-2 py-1 text-[11px] text-muted hover:text-body"
      >
        ✕
      </button>
    </span>
  );
};
