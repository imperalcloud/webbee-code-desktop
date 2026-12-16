import React from 'react';
import { DModal, type UIAction } from '@imperal/ui-kit';
import { useI18n } from '../lib/ui-helpers';

/**
 * The one door to start something (owner 12-16: "+ New chat" and "Agent" side by side confused people): one
 * "Start new" button opens this window with a plain choice - a chat to talk in, or an agent that works on its own
 * in a folder. Built only from the kit: its modal, grid, cards, icons and text.
 */
export const StartNewDialog: React.FC<{
  open: boolean;
  /** an agent needs this computer (local coding on); without it only the chat is offered */
  canStartAgent: boolean;
  onClose: () => void;
  onStartChat: () => void;
  onStartAgent: () => void;
}> = ({ open, canStartAgent, onClose, onStartChat, onStartAgent }) => {
  const { t } = useI18n();
  if (!open) return null;

  const choice = (id: string, icon: string, title: string, hint: string) => ({
    id: `start-new-${id}`,
    type: 'card',
    props: {
      on_click: { action: 'call', function: `start_${id}` },
      content: [
        {
          id: `start-new-${id}-body`,
          type: 'stack',
          props: {
            direction: 'vertical',
            gap: '2',
            children: [
              { id: `start-new-${id}-icon`, type: 'icon', props: { name: icon, size: '2xl', className: 'text-primary' } },
              { id: `start-new-${id}-title`, type: 'text', props: { content: title, variant: 'subheading' } },
              { id: `start-new-${id}-hint`, type: 'text', props: { content: hint, variant: 'caption' } },
            ],
          },
        },
      ],
    },
  });

  const cards = [choice('chat', 'MessageSquare', t('start.chat'), t('start.chat_hint'))];
  if (canStartAgent) cards.push(choice('agent', 'Bot', t('start.agent'), t('start.agent_hint')));

  const handle = (action: UIAction) => {
    if (action.function === 'start_chat') {
      onClose();
      onStartChat();
    } else if (action.function === 'start_agent') {
      onClose();
      onStartAgent();
    } else if (action.function === 'start_close') {
      onClose();
    }
  };

  return (
    <div data-testid="start-new-dialog">
      <DModal
        node={{
          id: 'start-new-modal',
          type: 'modal',
          props: {
            title: t('start.title'),
            subtitle: t('start.subtitle'),
            size: 'lg',
            confirm_label: '',
            cancel_label: '',
            on_close: { action: 'call', function: 'start_close' },
            children: [{ id: 'start-new-grid', type: 'grid', props: { columns: String(cards.length), gap: '3', children: cards } }],
          },
        }}
        onAction={handle}
      />
    </div>
  );
};
