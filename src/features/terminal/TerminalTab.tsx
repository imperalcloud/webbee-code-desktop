import { useEffect, useRef, useState } from 'react';
import { Terminal as XTerm } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import { Terminal as TerminalIcon, RefreshCw, Trash2, FolderOpen, X } from 'lucide-react';
import { invokeCommand, listenEvent } from '../../lib/bridge';
import { useI18n } from '../../lib/ui-helpers';

interface TerminalTabProps {
  activeSessionId?: string;
  cwd?: string;
  fontSize?: number;
  scrollback?: number;
  theme?: 'dark' | 'light';
  compact?: boolean;
  onClose?: () => void;
}

export function TerminalTab({
  activeSessionId,
  cwd,
  fontSize = 13,
  scrollback = 5000,
  theme = 'dark',
  compact = false,
  onClose,
}: TerminalTabProps) {
  const { t, locale } = useI18n();
  const isRu = locale === 'ru';
  const containerRef = useRef<HTMLDivElement>(null);
  const xtermRef = useRef<XTerm | null>(null);
  const fitAddonRef = useRef<FitAddon | null>(null);
  const [, setPtyId] = useState<string>('main');
  const [connected, setConnected] = useState<boolean>(false);

  const activePtyIdRef = useRef<string | null>(null);
  const activeUnlistenersRef = useRef<Array<() => void>>([]);

  const cleanupListeners = () => {
    activeUnlistenersRef.current.forEach((fn) => {
      try {
        fn();
      } catch (_) {}
    });
    activeUnlistenersRef.current = [];
  };

  const getTermTheme = (mode: 'dark' | 'light') =>
    mode === 'light'
      ? {
          background: '#fafafa',
          foreground: '#18181b',
          cursor: '#2563eb',
          selectionBackground: 'rgba(37, 99, 235, 0.22)',
        }
      : {
          background: '#09090b',
          foreground: '#f4f4f5',
          cursor: '#3b82f6',
          selectionBackground: 'rgba(59, 130, 246, 0.3)',
        };

  useEffect(() => {
    if (!containerRef.current) return;

    const term = new XTerm({
      cursorBlink: true,
      fontFamily: 'var(--imp-font-mono), "Geist Mono", Menlo, Monaco, monospace',
      fontSize,
      scrollback: Math.max(500, Math.min(50000, scrollback || 5000)),
      lineHeight: 1.25,
      theme: getTermTheme(theme),
    });

    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    term.open(containerRef.current);
    try {
      fitAddon.fit();
    } catch (_) {}

    xtermRef.current = term;
    fitAddonRef.current = fitAddon;

    let isCancelled = false;

    invokeCommand<{ pty_id: string; status: string }>('pty_spawn', {
      cols: term.cols || 80,
      rows: term.rows || 24,
      cwd: cwd || undefined,
    })
      .then(async (res) => {
        if (isCancelled) {
          if (res?.pty_id) {
            invokeCommand('pty_kill', { pty_id: res.pty_id }).catch(() => {});
          }
          return;
        }

        const spawnedId = res?.pty_id || activeSessionId || 'main';
        activePtyIdRef.current = spawnedId;
        setPtyId(spawnedId);
        setConnected(true);
        term.writeln(
          `\x1b[34mWebbee Desktop PTY\x1b[0m${cwd ? ` \x1b[90m(${cwd})\x1b[0m` : ''}`
        );

        try {
          const unlisten = await listenEvent<string>(`pty_data_${spawnedId}`, (payload) => {
            if (typeof payload === 'string') {
              term.write(payload);
            }
          });

          const unlistenExit = await listenEvent<void>(`pty_exit_${spawnedId}`, () => {
            setConnected(false);
            term.writeln('\r\n\x1b[33m[Process exited]\x1b[0m');
          });

          if (isCancelled) {
            unlisten();
            unlistenExit();
          } else {
            activeUnlistenersRef.current.push(unlisten, unlistenExit);
          }
        } catch (_) {}
      })
      .catch((e: unknown) => {
        term.writeln(`\x1b[31mFailed to spawn PTY: ${String(e)}\x1b[0m`);
      });

    const onDataDisposable = term.onData((data) => {
      const currentId = activePtyIdRef.current;
      if (currentId) {
        invokeCommand('pty_write', { pty_id: currentId, data }).catch(() => {});
      }
    });

    const handleResize = () => {
      try {
        fitAddon.fit();
        const currentId = activePtyIdRef.current;
        if (currentId && term.cols && term.rows) {
          invokeCommand('pty_resize', {
            pty_id: currentId,
            cols: term.cols,
            rows: term.rows,
          }).catch(() => {});
        }
      } catch (_) {}
    };

    window.addEventListener('resize', handleResize);
    const resizeObserver = new ResizeObserver(() => handleResize());
    resizeObserver.observe(containerRef.current);

    return () => {
      isCancelled = true;
      resizeObserver.disconnect();
      window.removeEventListener('resize', handleResize);
      onDataDisposable.dispose();
      cleanupListeners();
      const currentId = activePtyIdRef.current;
      if (currentId) {
        invokeCommand('pty_kill', { pty_id: currentId }).catch(() => {});
        activePtyIdRef.current = null;
      }
      term.dispose();
    };
  }, [activeSessionId, cwd]);

  // Live theme and font size updates without restarting the running shell
  useEffect(() => {
    if (!xtermRef.current) return;
    xtermRef.current.options.fontSize = fontSize;
    xtermRef.current.options.theme = getTermTheme(theme);
    try {
      fitAddonRef.current?.fit();
    } catch (_) {}
  }, [fontSize, theme]);

  const handleClear = () => {
    xtermRef.current?.clear();
  };

  const handleReset = async () => {
    if (!xtermRef.current) return;
    xtermRef.current.clear();
    try {
      cleanupListeners();
      const oldId = activePtyIdRef.current;
      if (oldId) {
        await invokeCommand('pty_kill', { pty_id: oldId });
      }
      const res = await invokeCommand<{ pty_id: string; status: string }>('pty_spawn', {
        cols: xtermRef.current.cols || 80,
        rows: xtermRef.current.rows || 24,
        cwd: cwd || undefined,
      });
      const nextId = res?.pty_id || 'main';
      activePtyIdRef.current = nextId;
      setPtyId(nextId);
      setConnected(true);
      const unlistenData = await listenEvent<string>(`pty_data_${nextId}`, (payload) => {
        if (typeof payload === 'string' && xtermRef.current) {
          xtermRef.current.write(payload);
        }
      });
      const unlistenExit = await listenEvent<void>(`pty_exit_${nextId}`, () => {
        setConnected(false);
        xtermRef.current?.writeln('\r\n\x1b[33m[Process exited]\x1b[0m');
      });
      activeUnlistenersRef.current.push(unlistenData, unlistenExit);
      xtermRef.current.writeln('\x1b[32mShell restarted.\x1b[0m');
    } catch (err: unknown) {
      xtermRef.current.writeln(`\x1b[31mReset error: ${String(err)}\x1b[0m`);
    }
  };

  return (
    <div
      className={`flex flex-col h-full w-full overflow-hidden bg-panel ${
        compact ? '' : 'rounded-xl border border-hair'
      }`}
    >
      <div className="flex items-center justify-between gap-2 border-b border-hair px-3 py-1.5 bg-app/90 shrink-0 min-w-0">
        <div className="flex items-center gap-2 min-w-0 flex-1">
          <TerminalIcon className="h-3.5 w-3.5 text-primary shrink-0" />
          <span className="text-xs font-semibold text-body shrink-0">
            {isRu ? 'Терминал' : 'Shell'}
          </span>
          <span
            className={`status-dot shrink-0 ${connected ? 'status-dot-work' : 'status-dot-idle'}`}
            title={connected ? t('terminal.active') : t('terminal.disconnected')}
          />
          {cwd && (
            <span
              className="hidden sm:inline-flex items-center gap-1 text-[11px] font-mono text-muted truncate min-w-0 max-w-[340px]"
              title={cwd}
            >
              <FolderOpen className="h-3 w-3 shrink-0 opacity-75" />
              <span className="truncate">{cwd}</span>
            </span>
          )}
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={handleClear}
            className="h-6 w-6 inline-flex items-center justify-center rounded-md text-muted hover:text-body hover:bg-card transition-colors"
            title={t('terminal.clear', isRu ? 'Очистить терминал' : 'Clear terminal')}
            aria-label={t('terminal.clear', isRu ? 'Очистить терминал' : 'Clear terminal')}
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={handleReset}
            className="h-6 w-6 inline-flex items-center justify-center rounded-md text-muted hover:text-body hover:bg-card transition-colors"
            title={t('terminal.restart', isRu ? 'Перезапустить оболочку' : 'Restart shell')}
            aria-label={t('terminal.restart', isRu ? 'Перезапустить оболочку' : 'Restart shell')}
          >
            <RefreshCw className="h-3.5 w-3.5" />
          </button>
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              className="h-6 w-6 inline-flex items-center justify-center rounded-md text-muted hover:text-body hover:bg-card transition-colors"
              title={isRu ? 'Скрыть терминал (⌘J)' : 'Hide terminal (⌘J)'}
              aria-label={isRu ? 'Скрыть терминал' : 'Hide terminal'}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      <div
        className="relative flex-1 p-2 overflow-hidden"
        style={{ backgroundColor: theme === 'light' ? '#fafafa' : '#09090b' }}
        ref={containerRef}
      />
    </div>
  );
}
