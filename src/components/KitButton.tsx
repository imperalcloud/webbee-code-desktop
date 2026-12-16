import React from 'react';
import { DButton } from '@imperal/ui-kit';

/**
 * The kit's button for the app's own handlers. The kit's DButton runs only a node's `on_click` action: a node
 * without one renders a button that does nothing (owner 12-16: none of the project space's buttons worked).
 * This wrapper always gives it the action and routes it to `onPress`, so a kit button here can never be dead.
 */
export const KitButton: React.FC<{
  id: string;
  label: string;
  onPress: () => void;
  icon?: string;
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger';
  size?: 'sm' | 'md' | 'lg';
  fullWidth?: boolean;
  disabled?: boolean;
}> = ({ id, label, onPress, icon, variant = 'secondary', size = 'sm', fullWidth = false, disabled = false }) => (
  <DButton
    node={{
      id,
      type: 'button',
      props: { label, icon, variant, size, full_width: fullWidth, disabled, on_click: { action: 'call', function: 'press' } },
    }}
    onAction={() => onPress()}
  />
);
