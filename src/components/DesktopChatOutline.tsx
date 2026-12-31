import React, { useEffect, useMemo, useState } from 'react';
import {
  WorkspaceChatOutline,
  type WorkspaceOutlineItem,
  type WorkspaceOutlinePin,
} from '@imperal/ui-kit/workspace';
import { computeActiveOutlinePosition } from '../lib/chatOutline';
import { tx } from '../lib/i18n';

export interface ChatOutlineSection {
  id: string;
  title: string;
  level: 1 | 2;
  time?: string;
  messageId: string;
  messageNumber?: number;
  baseLen: number;
}

export interface ChatPinnedItem {
  id: string;
  messageId: string;
  author: string;
  time?: string;
  text: string;
}

export interface DesktopChatOutlineProps {
  sections: ChatOutlineSection[];
  pins: ChatPinnedItem[];
  scrollEl: HTMLDivElement | null;
  onJumpToMessage: (messageId: string) => void;
  onRemovePin: (pinId: string) => void;
  onExpandedChange?: (expanded: boolean) => void;
}

/**
 * Desktop host adapter over canonical `@imperal/ui-kit/workspace` `WorkspaceChatOutline` (v0.20.2).
 * Keeps accurate scroll-tracked `activeId` synchronization against `scrollEl` (including
 * ResizeObserver + MutationObserver) while delegating compact dock, expanded panel, backdrop dim,
 * and built-in Pinned Library (`pins`, `onSelectPin`, `onRemovePin`) to the canonical kit primitive.
 */
export const DesktopChatOutline: React.FC<DesktopChatOutlineProps> = ({
  sections,
  pins,
  scrollEl,
  onJumpToMessage,
  onRemovePin,
  onExpandedChange,
}) => {
  const [activeIdx, setActiveIdx] = useState(0);

  useEffect(() => {
    if (sections.length === 0) {
      setActiveIdx(0);
      return;
    }
    setActiveIdx((prev) => Math.min(prev, sections.length - 1));
  }, [sections.length]);

  useEffect(() => {
    if (!scrollEl || sections.length === 0) return;
    let raf = 0;
    const sync = () => {
      raf = 0;
      if (!scrollEl.isConnected) return;
      const scrollRect = scrollEl.getBoundingClientRect();
      // Reading anchor sits right below the 54px translucent topbar + 26px clearance,
      // matching handleJumpToMessage(topClearance = 76) so clicked and visible sections stay in lockstep.
      const anchorY = scrollRect.top + Math.min(116, Math.max(82, scrollRect.height * 0.15));
      const tops: number[] = [];
      for (let i = 0; i < sections.length; i += 1) {
        const node = scrollEl.querySelector<HTMLElement>(
          `[data-chat-msg-id="${CSS.escape(sections[i].messageId)}"]`
        );
        tops.push(node ? node.getBoundingClientRect().top : Number.POSITIVE_INFINITY);
      }

      const isAtBottom = scrollEl.scrollHeight - scrollEl.scrollTop - scrollEl.clientHeight < 28;
      const { activeIdx: act } = computeActiveOutlinePosition(tops, anchorY, isAtBottom);
      setActiveIdx((prev) => (prev === act ? prev : act));
    };

    const onScroll = () => {
      if (!raf) raf = window.requestAnimationFrame(sync);
    };
    sync();
    scrollEl.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll, { passive: true });
    const ro =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => {
            onScroll();
          })
        : null;
    if (ro) {
      ro.observe(scrollEl);
      if (scrollEl.firstElementChild) {
        ro.observe(scrollEl.firstElementChild);
      }
    }
    const mo =
      typeof MutationObserver !== 'undefined'
        ? new MutationObserver(() => {
            onScroll();
          })
        : null;
    mo?.observe(scrollEl, { childList: true, subtree: true });
    return () => {
      if (raf) window.cancelAnimationFrame(raf);
      scrollEl.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
      ro?.disconnect();
      mo?.disconnect();
    };
  }, [scrollEl, sections]);

  const outlineItems: WorkspaceOutlineItem[] = useMemo(
    () =>
      sections.map((sec, idx) => ({
        id: sec.id,
        label: sec.title,
        time: sec.time,
        level: sec.level,
        active: idx === activeIdx,
      })),
    [sections, activeIdx]
  );

  const sectionById = useMemo(() => {
    const map = new Map<string, { idx: number; section: ChatOutlineSection }>();
    sections.forEach((section, idx) => map.set(section.id, { idx, section }));
    return map;
  }, [sections]);

  const kitPins: WorkspaceOutlinePin[] = useMemo(
    () =>
      pins.map((p) => ({
        id: p.id,
        messageId: p.messageId,
        text: p.text,
        author: p.author,
        time: p.time,
      })),
    [pins]
  );

  if (sections.length === 0 && pins.length === 0) return null;

  const activeId = sections[activeIdx]?.id;

  return (
    <WorkspaceChatOutline
      items={outlineItems}
      activeId={activeId}
      onSelect={(item) => {
        const hit = sectionById.get(item.id);
        if (!hit) return;
        setActiveIdx(hit.idx);
        onJumpToMessage(hit.section.messageId);
      }}
      onExpandedChange={onExpandedChange}
      pins={kitPins}
      pinnedCount={kitPins.length}
      onSelectPin={(pin) => onJumpToMessage(pin.messageId)}
      onRemovePin={onRemovePin}
      title={tx('workspace.outline.title')}
      pinsTitle={tx('workspace.outline.pinned_title')}
      pinsLabel={
        kitPins.length > 0
          ? tx('workspace.outline.open_pinned', { count: kitPins.length })
          : tx('workspace.outline.pinned_title')
      }
      emptyPinsLabel={tx('workspace.outline.pinned_empty')}
      removePinLabel={tx('workspace.outline.remove_pin')}
      openLabel={tx('workspace.outline.expand')}
      closeLabel={tx('workspace.outline.collapse')}
      ariaLabel={tx('workspace.outline.aria_nav')}
      topOffset="calc(var(--ws4173-topbar-h, 54px) + 8px)"
      data-testid="ws-4173-chat-outline"
    />
  );
};
