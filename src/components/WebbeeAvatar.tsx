import React, { useState } from 'react';
import { Sparkles } from 'lucide-react';

/** Webbee's face next to her answers - the same in chats and in agent feeds (owner 12-12). */
export const WebbeeAvatar: React.FC<{ size?: 'sm' | 'lg'; pulsing?: boolean }> = ({
  size = 'sm',
  pulsing = false,
}) => {
  const [imgFailed, setImgFailed] = useState(false);
  const dim = size === 'lg' ? 'h-14 w-14' : 'h-7 w-7';
  const iconDim = size === 'lg' ? 'h-7 w-7' : 'h-3.5 w-3.5';
  return (
    <div
      className={`${dim} rounded-full overflow-hidden bg-[var(--imp-color-primary)]/14 border border-[var(--imp-color-primary)]/35 flex items-center justify-center text-primary shrink-0 shadow-xs ${
        pulsing ? 'ring-2 ring-[var(--imp-color-primary)]/40 animate-pulse' : ''
      }`}
    >
      {imgFailed ? (
        <Sparkles className={iconDim} />
      ) : (
        <img
          src="/icons/webbee.png"
          alt="Webbee"
          className="h-full w-full object-cover"
          onError={() => setImgFailed(true)}
        />
      )}
    </div>
  );
};
