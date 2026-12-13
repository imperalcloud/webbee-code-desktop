import React from 'react';

/**
 * What kind of message this is, above its bubble - Imperal's mark on every surface (owner 12-12), the same icons,
 * names and colours as the panel (imperal-panel components/chat/types.ts TYPE_BADGES). A plain answer has none.
 */
export const MESSAGE_KINDS: Record<string, { icon: string; en: string; ru: string; color: string; hintEn: string; hintRu: string }> = {
  function_call: {
    icon: '⚡',
    en: 'Function call',
    ru: 'Вызов функции',
    color: 'text-purple-400',
    hintEn: 'The answer came from an app action Webbee ran for you',
    hintRu: 'Ответ получен действием приложения, которое Webbee выполнила для тебя',
  },
  automation: {
    icon: '⚙',
    en: 'AI Cloud Agent',
    ru: 'Облачный агент',
    color: 'text-yellow-400',
    hintEn: 'Written by an automation running in the cloud',
    hintRu: 'Написано автоматизацией, которая работает в облаке',
  },
  notification: {
    icon: '🔔',
    en: 'Notification',
    ru: 'Уведомление',
    color: 'text-cyan-400',
    hintEn: 'A notice for you, not an answer to a message',
    hintRu: 'Уведомление для тебя, а не ответ на сообщение',
  },
  confirmation: {
    icon: '🛡',
    en: 'Confirmation',
    ru: 'Подтверждение',
    color: 'text-orange-400',
    hintEn: 'An action that waits for your decision',
    hintRu: 'Действие, которое ждёт твоего решения',
  },
  task_promoted: {
    icon: '📋',
    en: 'Background task',
    ru: 'Фоновая задача',
    color: 'text-green-400',
    hintEn: 'This work went on in the background; its result is here',
    hintRu: 'Эта работа шла в фоне, здесь её результат',
  },
  task_failed: {
    icon: '⚠️',
    en: 'Task failed',
    ru: 'Задача не удалась',
    color: 'text-red-400',
    hintEn: 'A background task ended with an error',
    hintRu: 'Фоновая задача закончилась ошибкой',
  },
};

/** The kind from the message as the gateway sent it (type / message_type, top level or metadata). */
export function messageKind(raw: Record<string, unknown> | null | undefined): string | null {
  const r = raw ?? {};
  const md = (r.metadata && typeof r.metadata === 'object' ? r.metadata : {}) as Record<string, unknown>;
  const t = [r.type, r.message_type, md.type, md.message_type].find((v) => typeof v === 'string' && v) as string | undefined;
  return t && t !== 'response' && MESSAGE_KINDS[t] ? t : null;
}

export const MessageKindChip: React.FC<{ kind: string | null; isRu: boolean }> = ({ kind, isRu }) => {
  if (!kind) return null;
  const k = MESSAGE_KINDS[kind];
  if (!k) return null;
  return (
    <div data-testid="message-kind-chip" title={isRu ? k.hintRu : k.hintEn} className={`${k.color} text-[10px] font-medium mb-0.5 ml-1 cursor-default select-none`}>
      <span>{k.icon}</span>
      <span className="ml-1">{isRu ? k.ru : k.en}</span>
    </div>
  );
};
