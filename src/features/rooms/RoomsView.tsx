import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  MessageSquare,
  Plus,
  RefreshCw,
  Search,
  Hash,
  Terminal,
  Globe,
  Send as SendIcon,
  Bot,
  AlertCircle,
  Clock,
  FolderGit2,
} from 'lucide-react';
import { invokeCommand } from '../../lib/bridge';
import type { ConversationMessage, ConversationSummary, RoomGroup, RoomsSnapshot } from '../../types';
import { UiMarkdown, UiEmpty, formatIsoShort } from '../../lib/ui-helpers';

const SURFACE_ICON: Record<string, React.ReactNode> = {
  terminal: <Terminal className="h-3.5 w-3.5 text-primary" />,
  panel: <Globe className="h-3.5 w-3.5 text-primary" />,
  telegram: <SendIcon className="h-3.5 w-3.5 text-primary" />,
  desktop: <FolderGit2 className="h-3.5 w-3.5 text-primary" />,
};

export const RoomsView: React.FC = () => {
  const [snapshot, setSnapshot] = useState<RoomsSnapshot | null>(null);
  const [selectedRoomId, setSelectedRoomId] = useState<string>('all');
  const [selectedConv, setSelectedConv] = useState<ConversationSummary | null>(null);
  const [messages, setMessages] = useState<ConversationMessage[]>([]);
  const [search, setSearch] = useState('');
  const [loadingRooms, setLoadingRooms] = useState(true);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [messagesError, setMessagesError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [showNewForm, setShowNewForm] = useState(false);

  const loadRooms = useCallback(async () => {
    setLoadingRooms(true);
    setError(null);
    try {
      const raw = await invokeCommand<RoomGroup[] | RoomsSnapshot>('list_rooms_and_conversations');
      let normalized: RoomsSnapshot;
      if (Array.isArray(raw)) {
        const conversations = raw.flatMap((r) => r.conversations || []);
        normalized = {
          rooms: raw,
          conversations,
          total: conversations.length,
          source_endpoint: '/v1/conversations',
        };
      } else {
        normalized = {
          rooms: raw?.rooms || [],
          conversations: raw?.conversations || [],
          total: raw?.total ?? (raw?.conversations?.length || 0),
          source_endpoint: raw?.source_endpoint || '/v1/conversations',
        };
      }
      setSnapshot(normalized);
      if (normalized.conversations.length > 0 && !selectedConv) {
        setSelectedConv(normalized.conversations[0]);
      }
    } catch (err) {
      setSnapshot(null);
      setError(
        `Данные Rooms & Conversations сейчас недоступны (${err instanceof Error ? err.message : String(err)})`
      );
    } finally {
      setLoadingRooms(false);
    }
  }, [selectedConv]);

  useEffect(() => {
    loadRooms();
  }, []);

  const loadMessages = useCallback(async (convId: string) => {
    setLoadingMessages(true);
    setMessagesError(null);
    try {
      const list = await invokeCommand<ConversationMessage[]>('get_conversation_messages', {
        conversation_id: convId,
        limit: 100,
      });
      setMessages(list || []);
    } catch (err) {
      setMessages([]);
      setMessagesError(
        `История сообщений недоступна (${err instanceof Error ? err.message : String(err)})`
      );
    } finally {
      setLoadingMessages(false);
    }
  }, []);

  useEffect(() => {
    if (selectedConv) {
      loadMessages(selectedConv.id);
    } else {
      setMessages([]);
    }
  }, [selectedConv, loadMessages]);

  const handleCreateConversation = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTitle.trim() || creating) return;
    setCreating(true);
    try {
      const created = await invokeCommand<ConversationSummary>('create_conversation', {
        title: newTitle.trim(),
      });
      setNewTitle('');
      setShowNewForm(false);
      await loadRooms();
      if (created?.id) {
        setSelectedConv(created);
      }
    } catch (err) {
      setError(`Не удалось создать разговор: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setCreating(false);
    }
  };

  const rooms: RoomGroup[] = snapshot?.rooms || [];

  const filteredConversations = useMemo(() => {
    const all = snapshot?.conversations || [];
    const byRoom =
      selectedRoomId === 'all'
        ? all
        : rooms.find((r) => r.id === selectedRoomId)?.conversations || [];
    const q = search.trim().toLowerCase();
    if (!q) return byRoom;
    return byRoom.filter(
      (c) =>
        (c.title || '').toLowerCase().includes(q) ||
        (c.id || '').toLowerCase().includes(q) ||
        (c.surface || '').toLowerCase().includes(q) ||
        (c.last_message_preview || '').toLowerCase().includes(q)
    );
  }, [snapshot, rooms, selectedRoomId, search]);

  return (
    <div className="flex h-full w-full overflow-hidden bg-app">
      {/* Column 1: Imperal Rooms Navigation */}
      <aside className="w-[220px] shrink-0 border-r border-hair bg-panel flex flex-col overflow-hidden">
        <div className="px-3.5 py-3 border-b border-hair flex items-center justify-between">
          <div>
            <h2 className="text-xs font-semibold text-body">Rooms</h2>
            <p className="text-[10px] text-muted">Единый мозг Imperal</p>
          </div>
          <button
            type="button"
            onClick={loadRooms}
            disabled={loadingRooms}
            className="p-1.5 rounded-md text-muted hover:text-body hover:bg-card transition-colors"
            title="Обновить Rooms"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loadingRooms ? 'animate-spin' : ''}`} />
          </button>
        </div>

        <div className="p-2 flex flex-col gap-1 overflow-y-auto flex-1">
          <button
            type="button"
            onClick={() => setSelectedRoomId('all')}
            className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-xs transition-colors ${
              selectedRoomId === 'all'
                ? 'bg-[var(--imp-color-primary)]/14 text-body font-semibold border border-[var(--imp-color-primary)]/30'
                : 'text-muted hover:text-body hover:bg-card border border-transparent'
            }`}
          >
            <span className="flex items-center gap-2 min-w-0">
              <Hash className="h-3.5 w-3.5 text-primary shrink-0" />
              <span className="truncate">Все комнаты</span>
            </span>
            <span className="text-[10px] font-mono text-muted">
              {snapshot?.conversations.length ?? 0}
            </span>
          </button>

          {rooms.map((room) => (
            <button
              key={room.id}
              type="button"
              onClick={() => setSelectedRoomId(room.id)}
              className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-xs transition-colors ${
                selectedRoomId === room.id
                  ? 'bg-[var(--imp-color-primary)]/14 text-body font-semibold border border-[var(--imp-color-primary)]/30'
                  : 'text-muted hover:text-body hover:bg-card border border-transparent'
              }`}
            >
              <span className="flex items-center gap-2 min-w-0">
                {SURFACE_ICON[room.kind] || <MessageSquare className="h-3.5 w-3.5 text-muted shrink-0" />}
                <span className="truncate">{room.name}</span>
              </span>
              <span className="text-[10px] font-mono text-muted">{room.conversation_count}</span>
            </button>
          ))}
        </div>

        <div className="p-2.5 border-t border-hair">
          <button
            type="button"
            onClick={() => setShowNewForm((v) => !v)}
            className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-primary text-[var(--imp-color-text-on-primary)] text-xs font-semibold hover:opacity-90 transition-opacity"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>Новый разговор</span>
          </button>
        </div>
      </aside>

      {/* Column 2: Conversations List */}
      <section className="w-[300px] shrink-0 border-r border-hair bg-panel/60 flex flex-col overflow-hidden">
        <div className="p-3 border-b border-hair flex flex-col gap-2">
          <div className="relative">
            <Search className="h-3.5 w-3.5 text-muted absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Поиск по разговорам..."
              className="w-full pl-8 pr-3 py-1.5 rounded-lg bg-app border border-hair text-xs text-body focus:outline-none focus:border-focus"
            />
          </div>

          {showNewForm && (
            <form onSubmit={handleCreateConversation} className="flex gap-1.5">
              <input
                type="text"
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
                placeholder="Название разговора..."
                className="flex-1 px-2.5 py-1.5 rounded-lg bg-app border border-hair text-xs text-body focus:outline-none focus:border-focus"
                autoFocus
              />
              <button
                type="submit"
                disabled={creating || !newTitle.trim()}
                className="px-2.5 py-1.5 rounded-lg bg-primary text-[var(--imp-color-text-on-primary)] text-xs font-semibold disabled:opacity-40"
              >
                OK
              </button>
            </form>
          )}
        </div>

        <div className="flex-1 overflow-y-auto p-2 flex flex-col gap-1.5">
          {error ? (
            <div className="p-3 rounded-xl border border-[var(--imp-color-danger)]/35 bg-[var(--imp-color-danger)]/10 text-xs text-body flex flex-col gap-2">
              <div className="flex items-center gap-1.5 font-semibold">
                <AlertCircle className="h-4 w-4 text-[var(--imp-color-danger)] shrink-0" />
                <span>Недоступно</span>
              </div>
              <p className="text-[11px] text-muted leading-relaxed">{error}</p>
              <button
                type="button"
                onClick={loadRooms}
                className="self-start px-2.5 py-1 rounded-md bg-app border border-hair text-[11px] font-medium text-body hover:border-focus"
              >
                Повторить
              </button>
            </div>
          ) : loadingRooms && !snapshot ? (
            <div className="p-4 text-xs text-muted text-center">Загрузка комнат...</div>
          ) : filteredConversations.length === 0 ? (
            <div className="p-3">
              <UiEmpty
                title="Разговоров нет"
                description="Выберите другую комнату или создайте новый разговор в экосистеме Imperal."
              />
            </div>
          ) : (
            filteredConversations.map((conv) => {
              const active = selectedConv?.id === conv.id;
              return (
                <button
                  key={conv.id}
                  type="button"
                  onClick={() => setSelectedConv(conv)}
                  className={`w-full text-left p-2.5 rounded-xl border transition-colors ${
                    active
                      ? 'bg-card border-[var(--imp-color-primary)]/45'
                      : 'bg-app/60 border-hair hover:bg-card/70'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-body truncate">
                      {conv.title || conv.id}
                    </span>
                    <span className="text-[10px] text-muted shrink-0">
                      {formatIsoShort(conv.updated_at)}
                    </span>
                  </div>
                  {conv.last_message_preview && (
                    <p className="text-[11px] text-muted mt-1 line-clamp-2 leading-snug">
                      {conv.last_message_preview}
                    </p>
                  )}
                  <div className="mt-2 flex items-center justify-between text-[10px] text-subtle font-mono">
                    <span className="inline-flex items-center gap-1">
                      <span className="status-dot status-dot-idle" />
                      <span>{conv.surface || 'cloud'}</span>
                    </span>
                    {typeof conv.message_count === 'number' && (
                      <span>{conv.message_count} сообщ.</span>
                    )}
                  </div>
                </button>
              );
            })
          )}
        </div>
      </section>

      {/* Column 3: Conversation Thread View */}
      <main className="flex-1 flex flex-col min-w-0 bg-app overflow-hidden">
        {selectedConv ? (
          <>
            <header className="px-5 py-3 border-b border-hair bg-panel flex items-center justify-between gap-3 shrink-0">
              <div className="min-w-0">
                <h3 className="text-sm font-semibold text-body truncate">
                  {selectedConv.title || selectedConv.id}
                </h3>
                <div className="flex items-center gap-2 text-[11px] text-muted font-mono mt-0.5">
                  <span>{selectedConv.surface || 'cloud'}</span>
                  <span>•</span>
                  <span className="truncate">{selectedConv.id}</span>
                </div>
              </div>
              <button
                type="button"
                onClick={() => loadMessages(selectedConv.id)}
                disabled={loadingMessages}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-app border border-hair hover:border-focus text-xs text-body transition-colors shrink-0"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loadingMessages ? 'animate-spin' : ''}`} />
                <span>Обновить</span>
              </button>
            </header>

            <div className="flex-1 overflow-y-auto px-5 py-4 flex flex-col gap-3">
              {messagesError ? (
                <div className="p-4 rounded-xl border border-[var(--imp-color-danger)]/35 bg-[var(--imp-color-danger)]/10 text-xs text-body">
                  <div className="font-semibold mb-1">Недоступно</div>
                  <div className="text-muted">{messagesError}</div>
                </div>
              ) : loadingMessages ? (
                <div className="text-xs text-muted text-center py-8">Загрузка сообщений...</div>
              ) : messages.length === 0 ? (
                <div className="max-w-md mx-auto my-auto">
                  <UiEmpty
                    title="В этом разговоре пока нет сообщений"
                    description="История синхронизируется между панелью Imperal, Telegram и Webbee Code."
                  />
                </div>
              ) : (
                messages.map((msg) => {
                  const isUser = msg.role === 'user';
                  return (
                    <div
                      key={msg.id}
                      className={`max-w-[85%] rounded-2xl px-4 py-3 border ${
                        isUser
                          ? 'ml-auto bg-[var(--imp-color-primary)]/12 border-[var(--imp-color-primary)]/30'
                          : 'mr-auto bg-panel border-hair'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-4 mb-1.5 text-[10px] text-muted">
                        <span className="inline-flex items-center gap-1.5 font-semibold text-body">
                          {!isUser && <Bot className="h-3 w-3 text-primary" />}
                          <span>{isUser ? 'Вы' : 'Webbee'}</span>
                        </span>
                        {msg.created_at && (
                          <span className="inline-flex items-center gap-1 font-mono">
                            <Clock className="h-2.5 w-2.5" />
                            <span>{formatIsoShort(msg.created_at)}</span>
                          </span>
                        )}
                      </div>
                      {isUser ? (
                        <div className="text-xs text-body whitespace-pre-wrap leading-relaxed">
                          {msg.content}
                        </div>
                      ) : (
                        <div className="text-xs text-body leading-relaxed">
                          <UiMarkdown content={msg.content} />
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </>
        ) : (
          <div className="flex-1 flex items-center justify-center p-8">
            <div className="max-w-md">
              <UiEmpty
                title="Выберите разговор из комнаты"
                description="Все ваши разговоры из панели Imperal, Telegram и терминала сгруппированы здесь по комнатам."
              />
            </div>
          </div>
        )}
      </main>
    </div>
  );
};
