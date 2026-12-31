import React, { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { IconButton } from '@imperal/ui-kit/controls';
import { RemoteControlPanel } from './RemoteControlPanel';
import { tx } from '../lib/i18n';

export interface RemoteControlModalProps {
  open: boolean;
  onClose: () => void;
  sessionId?: string;
  sessionTitle?: string;
  testId?: string;
}

/**
 * Portal-mounted modal for Remote Control (session-scoped or account-wide).
 * Mounted on the modal layer (z-70) via document.body portal so opening it from
 * any popover (such as the composer settings gear menu or topbar menu) never
 * collides with useExclusivePopover or gets clipped by overflow containers.
 */
export const RemoteControlModal: React.FC<RemoteControlModalProps> = ({
  open,
  onClose,
  sessionId,
  sessionTitle,
  testId = 'remote-control-modal',
}) => {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, onClose]);

  if (!open || typeof document === 'undefined') return null;

  return createPortal(
    <div
      className="fixed inset-0 imp-modal-layer flex items-center justify-center p-4"
      data-testid={testId}
      role="dialog"
      aria-modal="true"
      aria-label={
        sessionId
          ? tx('remoteControlPanel.remote_control_of_this_session')
          : tx('remoteControlPanel.remote_control_of_all_sessions')
      }
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="imp-modal-card w-full max-w-md imp-modal-scroll-card overflow-y-auto surface-overlay p-4"
        onMouseDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="absolute top-2.5 right-2.5">
          <IconButton
            size="xs"
            variant="ghost"
            data-testid={`${testId}-close`}
            label={tx('localAgentPane.close')}
            icon={<X className="h-3.5 w-3.5" />}
            onClick={onClose}
          />
        </div>
        <div className="pr-6">
          <RemoteControlPanel
            sessionId={sessionId}
            sessionTitle={sessionTitle}
            onDone={onClose}
          />
        </div>
      </div>
    </div>,
    document.body
  );
};
