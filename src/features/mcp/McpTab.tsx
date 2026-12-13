import React, { useMemo, useState } from 'react';
import { Database, Globe, Play, Plus, Trash2, Zap } from 'lucide-react';
import { McpServerConfig } from '../../types';
import { invokeCommand } from '../../lib/bridge';
import { UiAlert, UiEmpty, useI18n } from '../../lib/ui-helpers';
import {
  AppCard,
  AppCardButton,
  AppCardConfirmButton,
  AppCardIconBox,
  type AppCardTone,
} from '../../components/AppCard';
import {
  CatalogGrid,
  CatalogPage,
  CatalogSelect,
  CatalogToolbar,
  CatalogToolbarButton,
} from '../../components/CatalogPage';

type McpStatusFilter = 'all' | 'connected' | 'not_tested' | 'error';

function commandLine(server: McpServerConfig): string {
  if (server.url) return server.url;
  return [server.command, ...(server.args || [])].filter(Boolean).join(' ');
}

interface McpTabProps {
  servers: McpServerConfig[];
  setServers: React.Dispatch<React.SetStateAction<McpServerConfig[]>>;
}

export function McpTab({ servers, setServers }: McpTabProps) {
  const [testingId, setTestingId] = useState<string | null>(null);
  const [newServerName, setNewServerName] = useState('');
  const [newServerCommand, setNewServerCommand] = useState('');
  const [newServerArgs, setNewServerArgs] = useState('');
  const [showAddForm, setShowAddForm] = useState(false);
  const [statusMessage, setStatusMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<McpStatusFilter>('all');
  const [reloading, setReloading] = useState(false);
  const { t, locale } = useI18n();
  const isRu = locale === 'ru';

  const filteredServers = useMemo(() => {
    const q = search.trim().toLowerCase();
    return servers.filter((s) => {
      if (statusFilter === 'connected' && s.status !== 'connected') return false;
      if (statusFilter === 'error' && s.status !== 'error') return false;
      if (statusFilter === 'not_tested' && (s.status === 'connected' || s.status === 'error')) return false;
      if (!q) return true;
      return (
        s.name.toLowerCase().includes(q) ||
        s.id.toLowerCase().includes(q) ||
        commandLine(s).toLowerCase().includes(q) ||
        (s.tools || []).some((tool) => tool.toLowerCase().includes(q))
      );
    });
  }, [servers, search, statusFilter]);

  // Re-read the saved server list; keeps the last test result of servers that are still there
  const handleReload = async () => {
    setReloading(true);
    try {
      const list = await invokeCommand<McpServerConfig[]>('get_mcp_servers');
      if (Array.isArray(list)) {
        setServers((prev) =>
          list.map((saved) => {
            const known = prev.find((p) => p.id === saved.id);
            return known
              ? {
                  ...saved,
                  status: known.status,
                  tool_count: known.tool_count,
                  tools: known.tools,
                  last_message: known.last_message,
                }
              : saved;
          })
        );
      }
    } catch (e: unknown) {
      setStatusMessage({
        type: 'error',
        text: `${isRu ? 'Не удалось прочитать список MCP-серверов' : 'Failed to read MCP servers'}: ${String(e)}`,
      });
    } finally {
      setReloading(false);
    }
  };

  const handleTestServer = async (id: string) => {
    setTestingId(id);
    setStatusMessage(null);
    try {
      const res = await invokeCommand<{
        ok: boolean;
        message?: string;
        status?: string;
        tool_count?: number;
        tools?: string[];
        protocol_version?: string;
        server_name?: string;
        error?: string;
      }>('test_mcp_server', { id });
      const discoveredTools = Array.isArray(res.tools) ? res.tools : undefined;
      const resolvedCount =
        typeof res.tool_count === 'number'
          ? res.tool_count
          : discoveredTools
            ? discoveredTools.length
            : 0;
      setServers(prev =>
        prev.map(s => {
          if (s.id === id) {
            return {
              ...s,
              status: res.ok ? 'connected' : 'error',
              tool_count: res.ok ? resolvedCount : 0,
              tools: res.ok ? discoveredTools ?? s.tools : [],
              last_message: res.message || res.error,
            };
          }
          return s;
        })
      );
      if (res.ok) {
        setStatusMessage({
          type: 'success',
          text:
            res.message ||
            `Server "${id}" connected successfully (${resolvedCount} tools found).`,
        });
      } else {
        setStatusMessage({
          type: 'error',
          text: `Test failed for "${id}": ${res.message || res.error || 'Unknown error'}`,
        });
      }
    } catch (e: unknown) {
      setServers(prev => prev.map(s => (s.id === id ? { ...s, status: 'error' } : s)));
      setStatusMessage({ type: 'error', text: `Failed to test server: ${String(e)}` });
    } finally {
      setTestingId(null);
    }
  };

  const handleAddServer = async () => {
    if (!newServerName.trim() || !newServerCommand.trim()) {
      setStatusMessage({ type: 'error', text: 'Server Name and Command are required.' });
      return;
    }

    const id = newServerName.toLowerCase().replace(/[^a-z0-9_-]/g, '-');
    const args = newServerArgs.trim() ? newServerArgs.trim().split(/\s+/) : [];
    const newServer: McpServerConfig = {
      id,
      name: newServerName.trim(),
      type: 'stdio',
      command: newServerCommand.trim(),
      args,
      enabled: true,
      status: 'disconnected',
      tool_count: 0,
    };

    const updated = [...servers.filter(s => s.id !== id), newServer];
    setServers(updated);
    setNewServerName('');
    setNewServerCommand('');
    setNewServerArgs('');
    setShowAddForm(false);

    try {
      await invokeCommand('save_mcp_servers', { servers: updated });
      setStatusMessage({ type: 'success', text: `MCP server "${newServer.name}" added and saved.` });
    } catch (e: unknown) {
      setStatusMessage({ type: 'error', text: `Failed to persist MCP server: ${String(e)}` });
    }
  };

  const handleDeleteServer = async (id: string) => {
    const updated = servers.filter(s => s.id !== id);
    setServers(updated);
    try {
      await invokeCommand('save_mcp_servers', { servers: updated });
      setStatusMessage({ type: 'success', text: `MCP server "${id}" removed successfully.` });
    } catch (e: unknown) {
      setStatusMessage({ type: 'error', text: `Failed to remove MCP server: ${String(e)}` });
    }
  };

  const handleQuickConnectImperal = async () => {
    // Canonical imperal-mcp runs stdio JSON-RPC directly with NO subcommand (`args: []`).
    // Passing legacy `['serve']` fails with argparse exit code 2.
    const existing = servers.find(
      s => s.id === 'mcp_imperal-mcp' || s.id === 'imperal-mcp' || s.name === 'imperal-mcp'
    );
    const targetId = existing?.id || 'mcp_imperal-mcp';
    const imperalMcp: McpServerConfig = {
      id: targetId,
      name: 'imperal-mcp',
      type: 'stdio',
      command: 'imperal-mcp',
      args: [],
      enabled: true,
      status: 'disconnected',
      tool_count: 0,
      tools: [],
    };

    const updated = [
      ...servers.filter(
        s => s.id !== targetId && s.id !== 'imperal-mcp' && s.id !== 'mcp_imperal-mcp' && s.name !== 'imperal-mcp'
      ),
      imperalMcp,
    ];
    setServers(updated);
    try {
      await invokeCommand('save_mcp_servers', { servers: updated });
      await handleTestServer(targetId);
    } catch (e: unknown) {
      setStatusMessage({ type: 'error', text: `Failed to save Imperal preset: ${String(e)}` });
    }
  };

  const statusOf = (server: McpServerConfig): { label: string; tone: AppCardTone } => {
    if (server.enabled === false) return { label: isRu ? 'Выключен' : 'Disabled', tone: 'default' };
    if (server.status === 'connected') return { label: isRu ? 'Подключён' : 'Connected', tone: 'success' };
    if (server.status === 'error') return { label: isRu ? 'Ошибка' : 'Error', tone: 'danger' };
    return { label: isRu ? 'Не проверен' : 'Not tested', tone: 'default' };
  };

  const inputClass =
    'h-8 rounded-lg border border-hair bg-panel px-3 text-xs text-body placeholder:text-muted focus:outline-none focus:border-[var(--imp-color-primary)]';

  return (
    <CatalogPage
      testId="apps-mcp"
      toolbar={
        <CatalogToolbar
          search={search}
          onSearch={setSearch}
          placeholder={isRu ? 'Поиск MCP-серверов...' : 'Search MCP servers...'}
          clearLabel={t('apps.close')}
          filters={
            <CatalogSelect<McpStatusFilter>
              label={isRu ? 'Статус' : 'Status'}
              value={statusFilter}
              onChange={setStatusFilter}
              options={[
                { value: 'all', label: isRu ? 'Все' : 'All' },
                { value: 'connected', label: isRu ? 'Подключён' : 'Connected' },
                { value: 'not_tested', label: isRu ? 'Не проверен' : 'Not tested' },
                { value: 'error', label: isRu ? 'Ошибка' : 'Error' },
              ]}
            />
          }
          actions={
            <>
              <CatalogToolbarButton
                icon={<Zap className="h-3.5 w-3.5 text-primary" />}
                label={isRu ? 'Подключить Imperal MCP' : 'Add Imperal MCP'}
                title={
                  isRu
                    ? 'Добавить готовый сервер imperal-mcp и проверить подключение'
                    : 'Add the ready imperal-mcp server and test the connection'
                }
                onClick={() => void handleQuickConnectImperal()}
              />
              <CatalogToolbarButton
                primary
                icon={<Plus className="h-3.5 w-3.5" />}
                label={isRu ? 'Добавить сервер' : 'Add server'}
                onClick={() => setShowAddForm(!showAddForm)}
              />
            </>
          }
          onRefresh={() => void handleReload()}
          refreshing={reloading}
          refreshLabel={t('apps.refresh')}
        />
      }
    >
      {statusMessage && (
        <UiAlert
          variant={statusMessage.type === 'success' ? 'success' : 'error'}
          message={statusMessage.text}
          dismissible
        />
      )}

      {/* Add Server Form */}
      {showAddForm && (
        <div className="rounded-xl border border-hair bg-panel p-4 flex flex-col gap-3">
          <h2 className="text-sm font-semibold text-body">
            {isRu ? 'Новый MCP-сервер' : 'New MCP server'}
          </h2>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <input
              type="text"
              placeholder={isRu ? 'Название (например, Postgres MCP)' : 'Server name (e.g. Postgres MCP)'}
              value={newServerName}
              onChange={e => setNewServerName(e.target.value)}
              className={inputClass}
            />
            <input
              type="text"
              placeholder={isRu ? 'Команда (например, npx или docker)' : 'Command (e.g. npx or docker)'}
              value={newServerCommand}
              onChange={e => setNewServerCommand(e.target.value)}
              className={inputClass}
            />
            <input
              type="text"
              placeholder={
                isRu
                  ? 'Аргументы (например, -y @modelcontextprotocol/server-postgres)'
                  : 'Arguments (e.g. -y @modelcontextprotocol/server-postgres)'
              }
              value={newServerArgs}
              onChange={e => setNewServerArgs(e.target.value)}
              className={inputClass}
            />
          </div>
          <div className="flex justify-end gap-2">
            <AppCardButton label={isRu ? 'Отмена' : 'Cancel'} onClick={() => setShowAddForm(false)} />
            <AppCardButton
              variant="primary"
              label={isRu ? 'Сохранить сервер' : 'Save server'}
              onClick={() => void handleAddServer()}
            />
          </div>
        </div>
      )}

      {filteredServers.length === 0 ? (
        <UiEmpty
          title={
            servers.length === 0
              ? isRu
                ? 'MCP-серверы ещё не добавлены'
                : 'No MCP servers yet'
              : isRu
                ? 'Нет серверов по этому запросу'
                : 'No MCP servers match your search'
          }
          description={
            isRu
              ? 'Подключите внешние инструменты, базы данных и сервисы - они станут доступны агенту в терминале и сессиях.'
              : 'Connect external tools, databases and services - they become available to the agent in the terminal and sessions.'
          }
        />
      ) : (
        <CatalogGrid>
          {filteredServers.map(server => {
            const testing = testingId === server.id;
            const tools = server.tools || [];
            const toolCount = server.tool_count ?? server.tools_count ?? (tools.length || undefined);
            const isError = server.status === 'error';
            const description = isError
              ? server.last_message || (isRu ? 'Сервер не ответил' : 'The server did not respond')
              : tools.length > 0
                ? `${isRu ? 'Инструменты' : 'Tools'}: ${tools.join(', ')}`
                : server.last_message;
            const remote = server.type === 'http' || server.type === 'sse' || Boolean(server.url);
            return (
              <AppCard
                key={server.id}
                icon={
                  <AppCardIconBox>
                    {remote ? <Globe className="h-4 w-4" /> : <Database className="h-4 w-4" />}
                  </AppCardIconBox>
                }
                title={server.name}
                subtitle={commandLine(server) || server.id}
                subtitleTitle={`ID: ${server.id} · ${commandLine(server)}`}
                status={statusOf(server)}
                description={description}
                descriptionTone={isError ? 'danger' : 'muted'}
                descriptionFallback={
                  isRu
                    ? 'Ещё не проверен - нажмите «Проверить», чтобы увидеть инструменты сервера.'
                    : 'Not tested yet - press Test to list the tools of this server.'
                }
                meta={{
                  category: {
                    label: remote
                      ? isRu
                        ? `Удалённый (${server.type || 'http'})`
                        : `Remote (${server.type || 'http'})`
                      : isRu
                        ? 'Локальный (stdio)'
                        : 'Local (stdio)',
                  },
                  tools: toolCount,
                  toolsTitle: tools.length > 0 ? tools.join(', ') : isRu ? 'Инструменты' : 'Tools',
                }}
                secondary={
                  <AppCardConfirmButton
                    label={isRu ? 'Удалить' : 'Remove'}
                    confirmLabel={isRu ? 'Подтвердить удаление?' : 'Confirm removal?'}
                    icon={<Trash2 className="h-3 w-3" />}
                    title={isRu ? 'Удалить сервер' : 'Remove server'}
                    onConfirm={() => void handleDeleteServer(server.id)}
                  />
                }
                primary={
                  <AppCardButton
                    variant="primary"
                    label={
                      testing ? (isRu ? 'Подключение...' : 'Connecting...') : isRu ? 'Проверить' : 'Test'
                    }
                    title={isRu ? 'Проверить подключение' : 'Test connection'}
                    icon={<Play className="h-3 w-3" />}
                    busy={testing}
                    onClick={() => void handleTestServer(server.id)}
                  />
                }
              />
            );
          })}
        </CatalogGrid>
      )}
    </CatalogPage>
  );
}
