import { useState, useEffect, useRef } from 'react';
import { Play, Sparkles, MessageSquare, Send, Square } from 'lucide-react';
import { api } from '../../lib/api';

export function WorkspacesTab() {
  const [sessions, setSessions] = useState<Array<{ id: string; title: string; slot_id?: string; repo_key?: string }>>([
    { id: 'default-session', title: 'Active Workspace', slot_id: 'slot-local', repo_key: 'Current Project Root' },
    { id: 'tandem-session', title: 'Sister Tandem Node', slot_id: 'slot-swarm', repo_key: 'ICNLI Protocol Channel' },
  ]);
  const [activeSessionId, setActiveSessionId] = useState<string>('default-session');
  const [messages, setMessages] = useState<Array<{ sender: string; text: string }>>([
    {
      sender: 'Webbee Brain',
      text: 'Готова выполнять задачи в тандеме. Десктоп подключён к единой шине Imperal Cloud OS.',
    },
  ]);
  const [input, setInput] = useState('');
  const [isStreaming, setIsStreaming] = useState(false);
  const abortControllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    let mounted = true;
    api.getActiveSessions()
      .then(res => {
        if (mounted && Array.isArray(res) && res.length > 0) {
          setSessions(res);
          setActiveSessionId(res[0].id);
        }
      })
      .catch(() => {
        // Keep fallback offline/local sessions
      });

    return () => {
      mounted = false;
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
        abortControllerRef.current = null;
      }
    };
  }, []);

  const handleStopStream = () => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
      setIsStreaming(false);
    }
  };

  const handleSendMessage = async () => {
    if (!input.trim() || isStreaming) return;
    const text = input.trim();
    setInput('');
    setMessages(prev => [...prev, { sender: 'You', text }]);
    setIsStreaming(true);

    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
    }
    const controller = new AbortController();
    abortControllerRef.current = controller;

    setMessages(prev => [...prev, { sender: 'Webbee Brain', text: '' }]);

    try {
      await api.streamSessionMessage(
        activeSessionId,
        text,
        {
          signal: controller.signal,
          onChunk: (chunk: string) => {
            setMessages(prev => {
              const next = [...prev];
              const last = next[next.length - 1];
              if (last && last.sender === 'Webbee Brain') {
                next[next.length - 1] = {
                  ...last,
                  text: last.text + chunk,
                };
              }
              return next;
            });
          },
        }
      );
    } catch (err: unknown) {
      if (controller.signal.aborted) return;
      setMessages(prev => {
        const next = [...prev];
        const last = next[next.length - 1];
        if (last && last.sender === 'Webbee Brain') {
          next[next.length - 1] = {
            ...last,
            text: last.text || `[Connection error: ${err instanceof Error ? err.message : String(err)}]`,
          };
        }
        return next;
      });
    } finally {
      if (abortControllerRef.current === controller) {
        setIsStreaming(false);
        abortControllerRef.current = null;
      }
    }
  };

  const handleNewSession = () => {
    handleStopStream();
    setMessages([
      {
        sender: 'Webbee Brain',
        text: 'Новая сессия инициализирована. Контекст воркспейса сброшен и готов к выполнению.',
      },
    ]);
  };

  return (
    <div className="max-w-5xl mx-auto flex flex-col gap-6">
      {/* Welcome Hero Banner */}
      <div className="relative overflow-hidden rounded-2xl border border-hair bg-gradient-to-r from-primary/10 via-primary/5 to-transparent p-6">
        <div className="flex items-start justify-between">
          <div className="flex flex-col gap-2 max-w-xl">
            <div className="flex items-center gap-2">
              <span className="flex h-2 w-2 rounded-full bg-primary animate-pulse" />
              <span className="text-xs font-semibold uppercase tracking-wider text-primary">
                Webbee Desktop Engine v0.1.0
              </span>
            </div>
            <h1 className="text-2xl font-bold tracking-tight text-body">
              Your Personal AI Brain Extension
            </h1>
            <p className="text-xs text-muted leading-relaxed">
              Real-time collaboration across macOS, Linux Nodes, and Cloud Swarms.
              Execute code with zero latency, inspect screens, run PTY terminals, and bring your own private LLMs.
            </p>
          </div>
          <button
            onClick={handleNewSession}
            className="flex items-center gap-2 rounded-xl bg-primary px-4 py-2.5 text-xs font-semibold text-[var(--imp-color-text-on-primary)] hover:opacity-90 transition-opacity shadow-sm"
          >
            <Sparkles className="h-4 w-4" />
            <span>New Session</span>
          </button>
        </div>
      </div>

      {/* Active Workspaces / Agents Matrix */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {sessions.map(s => {
          const isActive = activeSessionId === s.id;
          return (
            <div
              key={s.id}
              onClick={() => setActiveSessionId(s.id)}
              className={`rounded-xl border p-4 flex flex-col justify-between transition-all cursor-pointer ${
                isActive
                  ? 'border-[var(--imp-color-primary)] bg-panel shadow-sm'
                  : 'border-hair bg-card hover:border-[var(--imp-color-primary)]/40'
              }`}
            >
              <div className="flex items-start justify-between">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="font-semibold text-sm text-body">{s.title}</span>
                    <span
                      className={`rounded text-[10px] font-medium px-1.5 py-0.5 ${
                        isActive
                          ? 'bg-[var(--imp-color-success)]/15 text-[var(--imp-color-success)]'
                          : 'bg-primary/15 text-primary'
                      }`}
                    >
                      {isActive ? 'Active' : 'Available'}
                    </span>
                  </div>
                  <p className="text-xs text-muted mt-1 font-mono">{s.repo_key || s.slot_id || s.id}</p>
                </div>
                <Play className={`h-4 w-4 ${isActive ? 'text-[var(--imp-color-success)]' : 'text-primary'}`} />
              </div>
              <div className="mt-4 pt-3 border-t border-hair flex items-center justify-between text-xs text-muted">
                <span>Mode: {isActive ? 'Live Stream' : 'Ready'}</span>
                <span>Tauri v2 Native</span>
              </div>
            </div>
          );
        })}
      </div>

      {/* Interactive Chat & Stream Preview */}
      <div className="flex-1 rounded-xl border border-hair bg-card p-4 flex flex-col justify-between min-h-[300px]">
        <div className="flex items-center justify-between border-b border-hair pb-3">
          <div className="flex items-center gap-2">
            <MessageSquare className="h-4 w-4 text-primary" />
            <span className="text-xs font-semibold text-body">Webbee Live Stream</span>
          </div>
          <span className="text-[10px] font-mono text-muted">session: {activeSessionId}</span>
        </div>

        <div className="flex-1 py-4 flex flex-col gap-3 font-mono text-xs">
          {messages.map((m, idx) => (
            <div key={idx} className="rounded-lg bg-panel p-3 border border-hair text-muted">
              <span className="text-primary font-semibold">[{m.sender}]: </span>
              {m.text}
            </div>
          ))}
        </div>

        <div className="flex gap-2">
          <input
            type="text"
            value={input}
            onChange={e => setInput(e.target.value)}
            onKeyDown={e => e.key === 'Enter' && !isStreaming && handleSendMessage()}
            placeholder="Ask Webbee or give instructions..."
            disabled={isStreaming}
            className="flex-1 rounded-lg border border-hair bg-panel px-3 py-2 text-xs text-body placeholder:text-muted focus:outline-none focus:border-primary disabled:opacity-50"
          />
          {isStreaming ? (
            <button
              onClick={handleStopStream}
              className="flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[var(--imp-color-danger)] text-xs font-semibold text-[var(--imp-color-text-on-primary)] hover:opacity-90 transition-opacity"
            >
              <Square className="h-3.5 w-3.5 fill-current" />
              <span>Stop</span>
            </button>
          ) : (
            <button
              onClick={handleSendMessage}
              disabled={!input.trim()}
              className="flex items-center gap-1.5 rounded-lg bg-primary px-4 py-2 text-xs font-semibold text-[var(--imp-color-text-on-primary)] hover:opacity-90 transition-opacity disabled:opacity-50"
            >
              <Send className="h-3.5 w-3.5" />
              <span>Send</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
