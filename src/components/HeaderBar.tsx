import React from 'react';

type Attrs = Record<string, string>;

export interface HeaderBarProps {
  /** the left cluster: app menu, version, where you are */
  left: React.ReactNode;
  /** the right cluster: updates, who answers, the tray */
  right: React.ReactNode;
  rootRef?: React.Ref<HTMLDivElement>;
  /** the host's own window markers: the frame, the places that drag the window, the places that must not */
  frameAttrs?: Attrs;
  dragAttrs?: Attrs;
  noDragAttrs?: Attrs;
}

/**
 * The top bar's frame (kit-ready, owner 12-16 "one ecosystem"): left cluster, a free middle to grab the window by,
 * right cluster. What sits in the clusters, and how a window is dragged on this system, is the host's.
 */
export const HeaderBar: React.FC<HeaderBarProps> = ({ left, right, rootRef, frameAttrs, dragAttrs, noDragAttrs }) => (
  <div
    ref={rootRef}
    {...frameAttrs}
    {...dragAttrs}
    className="flex items-center justify-between gap-1 sm:gap-2 w-full max-w-full min-w-0 h-8"
  >
    <div className="flex items-center gap-1 sm:gap-1.5 min-w-0 shrink-0" {...noDragAttrs}>
      {left}
    </div>
    {/* a generous middle, so the window can always be grabbed and dragged cleanly */}
    <div {...dragAttrs} className="flex-1 min-w-0 sm:min-w-[24px] h-full cursor-grab active:cursor-grabbing" aria-hidden="true" />
    <div className="flex items-center gap-1 sm:gap-1.5 min-w-0 shrink-0" {...noDragAttrs}>
      {right}
    </div>
  </div>
);
