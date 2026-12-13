import React from 'react';

/** The chat being opened: soft shimmering bubbles on both sides until its messages arrive (owner 12-12). */
export const ChatLoadingPlaceholder: React.FC<{ isRu: boolean }> = ({ isRu }) => {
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
      <span className="sr-only">{isRu ? 'Загружаю чат…' : 'Loading the chat…'}</span>
      {rows.map((r, i) => (
        <div key={i} className={`flex ${r.side === 'r' ? 'justify-end' : 'justify-start'} gap-2 items-end`}>
          {r.side === 'l' && <div className="h-8 w-8 rounded-full bg-card animate-pulse shrink-0" />}
          <div className={`${r.w} ${r.h} rounded-2xl bg-card animate-pulse`} style={{ animationDelay: `${i * 120}ms` }} />
        </div>
      ))}
      <div className="text-center text-[11px] text-subtle">{isRu ? 'Загружаю чат…' : 'Loading the chat…'}</div>
    </div>
  );
};
