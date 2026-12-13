import React from 'react';
import { RefreshCw, WifiOff } from 'lucide-react';
import { checkNow, useConnectivity } from '../lib/connectivity';
import { useOutboxCount } from '../lib/outbox';

/**
 * The connection, honestly (network spec 10c): nothing while all is well; "Reconnecting…" while a beat failed;
 * "No connection" when the system has no network or the gateway stays silent - with how many messages wait to go
 * out. A click checks again at once.
 */
export const ConnectionBadge: React.FC<{ isRu: boolean }> = ({ isRu }) => {
  const state = useConnectivity();
  const waiting = useOutboxCount();
  if (state === 'online' && waiting === 0) return null;
  const offline = state === 'offline';
  const text =
    state === 'online'
      ? isRu ? `Отправляю: ${waiting}` : `Sending ${waiting}`
      : offline
        ? isRu ? 'Нет связи' : 'No connection'
        : isRu ? 'Переподключаюсь…' : 'Reconnecting…';
  return (
    <button
      type="button"
      data-testid="connection-badge"
      onClick={() => checkNow()}
      title={
        isRu
          ? `${offline ? 'Нет связи с сервером Imperal.' : 'Связь прервалась, пробую снова.'} Ничего не потеряется: ${waiting ? `${waiting} сообщ. ждут и уйдут сами.` : 'отправленное уйдёт само.'} Нажми, чтобы проверить сейчас.`
          : `${offline ? 'No connection to Imperal.' : 'The connection dropped, retrying.'} Nothing is lost: ${waiting ? `${waiting} message(s) wait and go out by themselves.` : 'what you send goes out by itself.'} Click to check now.`
      }
      className={`h-6 inline-flex items-center gap-1 rounded-full px-2 text-[11px] font-medium border transition-colors ${
        offline ? 'border-red-500/40 bg-red-500/12 text-red-500' : 'border-amber-500/40 bg-amber-500/12 text-amber-500'
      }`}
    >
      {offline ? <WifiOff className="h-3 w-3" /> : <RefreshCw className="h-3 w-3 animate-spin" />}
      {text}
      {waiting > 0 && state !== 'online' && <span className="tabular-nums">· {waiting}</span>}
    </button>
  );
};
