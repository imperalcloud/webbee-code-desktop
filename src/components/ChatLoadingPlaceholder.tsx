import React from 'react';
import { tx } from '../lib/i18n';

/** The chat being opened: soft shimmering bubbles on both sides until its messages arrive (owner 12-12). */
export const ChatLoadingPlaceholder: React.FC = () => {
  // fills the whole chat window at any size (owner 12-12), not a strip at the top
  const rows: Array<{ side: 'l' | 'r'; w: string; h: string }> = [
    { side: 'r', w: 'w-[46%]', h: 'h-10' },
    { side: 'l', w: 'w-[62%]', h: 'h-24' },
    { side: 'r', w: 'w-[34%]', h: 'h-8' },
    { side: 'l', w: 'w-[58%]', h: 'h-16' },
    { side: 'r', w: 'w-[40%]', h: 'h-12' },
    { side: 'l', w: 'w-[50%]', h: 'h-20' },
  ];
  return (
    <div data-testid="chat-loading-placeholder" role="status" aria-live="polite" className="flex-1 min-h-full w-full flex flex-col justify-evenly gap-6 py-6 px-1">
      <span className="sr-only">{tx('chatLoadingPlaceholder.loading_the_chat')}</span>
      {rows.map((r, i) => (
        <div key={i} className={`flex ${r.side === 'r' ? 'justify-end' : 'justify-start'} gap-2 items-end`}>
          {r.side === 'l' && <div className="h-8 w-8 rounded-full bg-card animate-pulse shrink-0" />}
          <div className={`${r.w} ${r.h} rounded-2xl bg-card animate-pulse`} style={{ animationDelay: `${i * 120}ms` }} />
        </div>
      ))}
      <div className="text-center text-xs text-subtle">{tx('chatLoadingPlaceholder.loading_the_chat')}</div>
    </div>
  );
};
