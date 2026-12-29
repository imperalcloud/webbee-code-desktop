import React, { useEffect, useRef, useState } from 'react';
import {
  computeActiveOutlinePosition,
  computeOutlineAutoScrollTop,
} from '../lib/chatOutline';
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

const OUTLINE_ICON = 'M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01';
const CLOSE_ICON = 'M6 6l12 12M6 18L18 6';
const PIN_ICON =
  'M12 17v5M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z';

function OutlineSvg({ d }: { d: string }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" className="ws-4173-svg">
      <path d={d} />
    </svg>
  );
}

/**
 * Exact 4173 Left-side Chat Outline & Pinned Library:
 * - Compact mode: top horizontal actions row (Outline + Pinned) above macOS Dock-style
 *   Gaussian wave tick bars that smoothly morph into inline section titles on active/hover
 *   (and collapse to crisp white active/hover bars when container <= 1280px).
 * - Expanded mode: full-height borderless left-docked panel with 200% canvas gradient fade,
 *   dim backdrop overlay, slide-in animation, and smooth content padding-left shift.
 */
export const DesktopChatOutline: React.FC<DesktopChatOutlineProps> = ({
  sections,
  pins,
  scrollEl,
  onJumpToMessage,
  onRemovePin,
  onExpandedChange,
}) => {
  const [activePanel, setActivePanel] = useState<'outline' | 'pins' | null>(null);
  const [activeIdx, setActiveIdx] = useState(0);
  const [activeFloatIdx, setActiveFloatIdx] = useState(0);
  const [hoveredIdx, setHoveredIdx] = useState(-1);
  const barsListRef = useRef<HTMLDivElement | null>(null);
  const panelListRef = useRef<HTMLDivElement | null>(null);
  const activeBarBtnRef = useRef<HTMLButtonElement | null>(null);
  const activePanelRowRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    onExpandedChange?.(activePanel !== null);
  }, [activePanel, onExpandedChange]);

  useEffect(() => {
    if (!activePanel) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setActivePanel(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activePanel]);

  useEffect(() => {
    if (activePanel === 'outline' && sections.length === 0) {
      setActivePanel(null);
    }
  }, [activePanel, sections.length]);

  useEffect(() => {
    if (sections.length === 0) {
      setActiveIdx(0);
      setActiveFloatIdx(0);
      return;
    }
    setActiveIdx((prev) => Math.min(prev, sections.length - 1));
    setActiveFloatIdx((prev) => Math.min(prev, sections.length - 1));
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
      const { activeIdx: act, activeFloatIdx: floatIdx } = computeActiveOutlinePosition(
        tops,
        anchorY,
        isAtBottom
      );

      setActiveIdx((prev) => (prev === act ? prev : act));
      setActiveFloatIdx((prev) => (Math.abs(prev - floatIdx) < 0.01 ? prev : floatIdx));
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

  // Keep the active outline tick / row automatically scrolled into view as the conversation scrolls
  // or receives new messages, without hijacking manual pointer hover over the compact dock.
  useEffect(() => {
    if (sections.length === 0) return;
    const isLastItem = activeIdx >= sections.length - 1;
    const raf = window.requestAnimationFrame(() => {
      if (!activePanel && hoveredIdx < 0) {
        const list = barsListRef.current;
        const item = activeBarBtnRef.current;
        if (list && item) {
          const nextTop = computeOutlineAutoScrollTop({
            containerScrollTop: list.scrollTop,
            containerClientHeight: list.clientHeight,
            containerScrollHeight: list.scrollHeight,
            itemOffsetTop: item.offsetTop,
            itemOffsetHeight: item.offsetHeight,
            isLastItem,
            edgePadding: 28,
          });
          if (nextTop !== null) {
            list.scrollTo({ top: nextTop, behavior: 'smooth' });
          }
        }
      } else if (activePanel === 'outline') {
        const list = panelListRef.current;
        const item = activePanelRowRef.current;
        if (list && item) {
          const nextTop = computeOutlineAutoScrollTop({
            containerScrollTop: list.scrollTop,
            containerClientHeight: list.clientHeight,
            containerScrollHeight: list.scrollHeight,
            itemOffsetTop: item.offsetTop,
            itemOffsetHeight: item.offsetHeight,
            isLastItem,
            edgePadding: 36,
          });
          if (nextTop !== null) {
            list.scrollTo({ top: nextTop, behavior: 'smooth' });
          }
        }
      }
    });
    return () => window.cancelAnimationFrame(raf);
  }, [activeIdx, activePanel, hoveredIdx, sections.length]);

  if (sections.length === 0 && pins.length === 0) return null;

  const togglePanel = (panel: 'outline' | 'pins') => {
    if (panel === 'outline' && sections.length === 0) return;
    setActivePanel((cur) => (cur === panel ? null : panel));
  };

  const handleJump = (idx: number, messageId: string) => {
    setActiveIdx(idx);
    setActiveFloatIdx(idx);
    onJumpToMessage(messageId);
  };

  const focal = hoveredIdx >= 0 ? hoveredIdx : activeFloatIdx;

  return (
    <>
      <div
        className={`ws-4173-outline-dim${activePanel ? ' is-open' : ''}`}
        aria-hidden="true"
        onClick={() => setActivePanel(null)}
      />
      <nav
        className={`ws-4173-chat-outline${activePanel ? ' is-expanded' : ''}`}
        aria-label={tx('workspace.outline.aria_nav')}
        data-testid="ws-4173-chat-outline"
      >
        {!activePanel ? (
          <div className="ws-4173-outline-dock">
            <div className="ws-4173-outline-dock-actions">
              {sections.length > 0 && (
                <button
                  type="button"
                  data-testid="ws-4173-outline-expand-btn"
                  className="ws-4173-outline-icon-btn is-outline-toggle"
                  aria-label={tx('workspace.outline.expand')}
                  aria-expanded={false}
                  title={tx('workspace.outline.expand')}
                  onClick={() => togglePanel('outline')}
                >
                  <OutlineSvg d={OUTLINE_ICON} />
                </button>
              )}

              <button
                type="button"
                data-testid="ws-4173-outline-pins-btn"
                className={`ws-4173-outline-icon-btn is-pins-toggle${pins.length > 0 ? ' has-pins' : ''}`}
                aria-label={
                  pins.length > 0
                    ? tx('workspace.outline.open_pinned', { count: pins.length })
                    : tx('workspace.outline.pinned_title')
                }
                aria-expanded={false}
                title={
                  pins.length > 0
                    ? tx('workspace.outline.open_pinned', { count: pins.length })
                    : tx('workspace.outline.pinned_title')
                }
                onClick={() => togglePanel('pins')}
              >
                <OutlineSvg d={PIN_ICON} />
              </button>
            </div>

            {sections.length > 0 && (
              <div
                ref={barsListRef}
                className="ws-4173-outline-bars"
                onPointerLeave={() => setHoveredIdx(-1)}
              >
                {sections.map((sec, idx) => {
                  const dist = Math.abs(idx - focal);
                  const wave = Math.exp(-(dist * dist) / 2.6);
                  const farShrink = Math.max(0.72, 1 - Math.min(dist, 5) * 0.055);
                  const barW = Math.round(sec.baseLen * farShrink + wave * 18);
                  const barH = `${(2.2 + wave * 1.4).toFixed(2)}px`;
                  const barA = (0.24 + wave * 0.56).toFixed(2);
                  const isActive = idx === activeIdx;
                  const isHovered = idx === hoveredIdx;
                  return (
                    <button
                      key={sec.id}
                      ref={isActive ? activeBarBtnRef : undefined}
                      type="button"
                      data-outline-msg-id={sec.messageId}
                      data-message-number={sec.messageNumber ?? idx + 1}
                      className={`ws-4173-outline-bar-btn${isActive ? ' is-active' : ''}${isHovered ? ' is-hovered' : ''}${sec.level === 2 ? ' is-sub' : ''}`}
                      aria-label={sec.messageNumber ? `#${sec.messageNumber} ${sec.title}` : sec.title}
                      aria-current={isActive ? 'location' : undefined}
                      style={
                        {
                          '--bar-w': `${barW}px`,
                          '--bar-h': barH,
                          '--bar-a': barA,
                        } as React.CSSProperties
                      }
                      onPointerEnter={() => setHoveredIdx(idx)}
                      onPointerLeave={() => setHoveredIdx((cur) => (cur === idx ? -1 : cur))}
                      onFocus={() => setHoveredIdx(idx)}
                      onBlur={() => setHoveredIdx((cur) => (cur === idx ? -1 : cur))}
                      onClick={() => handleJump(idx, sec.messageId)}
                    >
                      <span className="ws-4173-outline-label-wrap">
                        <span className="ws-4173-outline-label">{sec.title}</span>
                      </span>
                      <span className="ws-4173-outline-bar" />
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        ) : null}

        {activePanel === 'outline' && (
          <div className="ws-4173-outline-panel" data-testid="ws-4173-outline-panel">
            <div className="ws-4173-outline-panel-head">
              <div className="ws-4173-outline-panel-title-wrap">
                <span className="ws-4173-outline-panel-title">{tx('workspace.outline.title')}</span>
                <span className="ws-4173-outline-panel-count">{sections.length}</span>
              </div>
              <button
                type="button"
                className="ws-4173-outline-close-btn"
                aria-label={tx('workspace.outline.collapse')}
                title={tx('workspace.outline.collapse')}
                onClick={() => setActivePanel(null)}
              >
                <OutlineSvg d={CLOSE_ICON} />
              </button>
            </div>
            <div ref={panelListRef} className="ws-4173-outline-panel-list">
              {sections.map((sec, idx) => {
                const isActive = idx === activeIdx;
                return (
                  <button
                    key={sec.id}
                    ref={isActive ? activePanelRowRef : undefined}
                    type="button"
                    data-outline-msg-id={sec.messageId}
                    data-message-number={sec.messageNumber ?? idx + 1}
                    className={`ws-4173-outline-row${isActive ? ' is-active' : ''}${sec.level === 2 ? ' is-sub' : ''}`}
                    aria-current={isActive ? 'location' : undefined}
                    onClick={() => handleJump(idx, sec.messageId)}
                  >
                    <span className="ws-4173-outline-row-main">
                      <span className="ws-4173-outline-row-text">{sec.title}</span>
                    </span>
                    {sec.time && <span className="ws-4173-outline-row-time">{sec.time}</span>}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {activePanel === 'pins' && (
          <div className="ws-4173-outline-panel" data-testid="ws-4173-pins-panel">
            <div className="ws-4173-outline-panel-head">
              <div className="ws-4173-outline-panel-title-wrap">
                <span className="ws-4173-outline-panel-title">{tx('workspace.outline.pinned_title')}</span>
                <span className="ws-4173-outline-panel-count">{pins.length}</span>
              </div>
              <button
                type="button"
                className="ws-4173-outline-close-btn"
                aria-label={tx('workspace.outline.close_pinned')}
                title={tx('workspace.outline.close_pinned')}
                onClick={() => setActivePanel(null)}
              >
                <OutlineSvg d={CLOSE_ICON} />
              </button>
            </div>
            <div className="ws-4173-outline-panel-list">
              {pins.length === 0 ? (
                <div className="ws-4173-pin-empty">
                  {tx('workspace.outline.pinned_empty')}
                </div>
              ) : (
                pins.map((pin) => (
                  <div
                    key={pin.id}
                    className="ws-4173-pin-card"
                    onClick={() => onJumpToMessage(pin.messageId)}
                  >
                    <div className="ws-4173-pin-text">{pin.text}</div>
                    <div className="ws-4173-pin-actions">
                      <button
                        type="button"
                        className="ws-4173-pin-mini-btn"
                        title={tx('workspace.outline.jump_to_message', { title: pin.text.slice(0, 60) })}
                        aria-label={tx('workspace.outline.jump_to_message', { title: pin.text.slice(0, 60) })}
                        onClick={(e) => {
                          e.stopPropagation();
                          onJumpToMessage(pin.messageId);
                        }}
                      >
                        <OutlineSvg d="M7 17 17 7M7 7h10v10" />
                      </button>
                      <button
                        type="button"
                        className="ws-4173-pin-mini-btn is-danger"
                        title={tx('workspace.outline.remove_pin')}
                        aria-label={tx('workspace.outline.remove_pin')}
                        onClick={(e) => {
                          e.stopPropagation();
                          onRemovePin(pin.id);
                        }}
                      >
                        <OutlineSvg d="M3 6h18M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        )}
      </nav>
    </>
  );
};
