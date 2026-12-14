import React from 'react';

export interface EmptyAction {
  label: string;
  icon?: React.ReactNode;
  onClick: () => void;
  primary?: boolean;
  testId?: string;
}

/**
 * An empty section is never a sentence alone (owner 12-14): it says what goes here in a few words and offers the
 * action that fills it - new chat, create an agent, create a project, add a person, add an agent. Every button
 * calls the one function of its action, the same as everywhere else.
 */
export const EmptyActions: React.FC<{
  hint?: string;
  actions: EmptyAction[];
  testId?: string;
  compact?: boolean;
}> = ({ hint, actions, testId, compact }) => (
  <div data-testid={testId} className={`flex flex-col items-stretch gap-1.5 ${compact ? 'px-1 py-1' : 'px-2 py-3'}`}>
    {hint && <div className="px-1 text-2xs text-subtle leading-snug">{hint}</div>}
    <div className={`flex ${actions.length > 1 ? 'flex-wrap' : 'flex-col'} gap-1.5`}>
      {actions.map((a) => (
        <button
          key={a.label}
          type="button"
          data-testid={a.testId}
          onClick={a.onClick}
          className={`min-h-[32px] inline-flex items-center justify-center gap-1.5 rounded-lg px-3 text-xs font-medium transition-colors ${
            actions.length > 1 ? 'flex-1' : 'w-full'
          } ${
            a.primary
              ? 'bg-[var(--imp-color-primary)] text-[var(--imp-color-text-on-primary)] hover:opacity-90'
              : 'border border-hair bg-app/60 text-body hover:border-[var(--imp-color-primary)]/60'
          }`}
        >
          {a.icon && <span className="inline-flex h-3.5 w-3.5 items-center justify-center [&>svg]:h-3.5 [&>svg]:w-3.5">{a.icon}</span>}
          <span className="truncate">{a.label}</span>
        </button>
      ))}
    </div>
  </div>
);
