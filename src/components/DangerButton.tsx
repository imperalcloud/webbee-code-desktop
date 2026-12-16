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
        data-size="xs" className="button-base button-secondary"
        title={title}
        aria-label={title}
      >
        {icon ?? <Trash2 className="h-3.5 w-3.5" />}
      </button>
    );
  }
  return (
    <span className="inline-flex items-center gap-1" onKeyDown={(e) => e.key === 'Escape' && setAsking(false)}>
      <span className="text-xs text-danger font-medium">{question}</span>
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
        data-size="xs" className="button-base button-danger"
      >
        {confirmLabel}
      </button>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          setAsking(false);
        }}
        data-size="xs" className="button-base button-secondary"
      >
        ✕
      </button>
    </span>
  );
};
