import React from 'react';

/** "⌘K", "Ctrl+K", "⌘,", "Shift+Tab" -> the keys one by one. */
export function splitShortcut(shortcut: string): string[] {
  const s = shortcut.trim();
  if (!s) return [];
  if (s.includes('+') && s.length > 1) return s.split('+').map((k) => k.trim()).filter(Boolean);
  const mods = ['⌘', '⌥', '⇧', '⌃'];
  const keys: string[] = [];
  let rest = s;
  while (rest.length > 1 && mods.includes(rest[0])) {
    keys.push(rest[0]);
    rest = rest.slice(1);
  }
  keys.push(rest);
  return keys;
}

/**
 * A shortcut as separate keys (owner 12-12: "две разные таблеточки, как две кнопки, а не текст в одной"):
 * ⌘ K, Ctrl K - each key its own small cap.
 */
export const KeyCaps: React.FC<{ shortcut: string; className?: string }> = ({ shortcut, className }) => (
  <span className={`inline-flex items-center gap-0.5 ${className ?? ''}`} aria-label={shortcut}>
    {splitShortcut(shortcut).map((k, i) => (
      <kbd
        key={i}
        className="min-w-[18px] h-[18px] px-1 inline-flex items-center justify-center rounded-[5px] border border-hair border-b-2 bg-app font-sans text-[10px] font-medium leading-none text-muted shadow-[inset_0_-1px_0_rgba(0,0,0,0.15)]"
      >
        {k}
      </kbd>
    ))}
  </span>
);
