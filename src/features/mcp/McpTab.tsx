import React, { useMemo, useState } from 'react';
import { Database, Globe, Play, Plus, RotateCcw, Trash2, Zap } from 'lucide-react';
import { McpServerConfig } from '@imperal/ui-kit/work';
import { invokeCommand } from '../../lib/bridge';
import { useAgentTools } from '../../lib/agentTools';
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
import { tx } from '../../lib/i18n';
import { Input } from '@imperal/ui-kit/controls';

type McpStatusFilter = 'all' | 'connected' | 'not_tested' | 'error';

/**
 * The app's own imperal-mcp - the one the agent loads, proven and updated together with the agent's tools (owner
 * 12-21). The app decides it (`own` in every read of the saved list); this window never guesses it from a name.
 */
export function isOwnImperalMcp(server: McpServerConfig): boolean {
  return (server as McpServerConfig & { own?: boolean }).own === true;
}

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
  const { t } = useI18n();
  const agentTools = useAgentTools();
  const ownMcpVersion = agentTools.st?.own_mcp_version || '';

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

  // Re-read the saved server list as the app reads it; keeps the last test result of servers that are still there
  const refreshFromSaved = async () => {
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
  };

  const handleReload = async () => {
    setReloading(true);
    try {
      await refreshFromSaved();
    } catch (e: unknown) {
      setStatusMessage({
        type: 'error',
        text: `${tx('mcpTab.failed_to_read_mcp_servers')}: ${String(e)}`,
      });
    } finally {
      setReloading(false);
    }
  };

  const handleUpdateOwnMcp = async () => {
    setStatusMessage(null);
    const next = await agentTools.update();
    if (!next) return;
    if (next.last_error) {
      setStatusMessage({
        type: 'error',
        text: next.last_error,
      });
      return;
    }
    const ver = next.own_mcp_version || next.version || '';
    setStatusMessage({
      type: 'success',
      text: ver
        ? tx('mcpTab.built_in_version', { v: ver })
        : tx('mcpTab.update_imperal_mcp_with_the_agent_tools'),
    });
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
      await refreshFromSaved();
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
      await refreshFromSaved();
      await handleTestServer(targetId);
    } catch (e: unknown) {
      setStatusMessage({ type: 'error', text: `Failed to save Imperal preset: ${String(e)}` });
    }
  };

  const statusOf = (server: McpServerConfig): { label: string; tone: AppCardTone } => {
    if (server.enabled === false) return { label: tx('mcpTab.disabled'), tone: 'default' };
    if (server.status === 'connected') return { label: tx('mcpTab.connected'), tone: 'success' };
    if (server.status === 'error') return { label: tx('mcpTab.error'), tone: 'danger' };
    return { label: tx('mcpTab.not_tested'), tone: 'default' };
  };

  return (
    <CatalogPage
      testId="apps-mcp"
      toolbar={
        <CatalogToolbar
          search={search}
          onSearch={setSearch}
          placeholder={tx('mcpTab.search_mcp_servers')}
          clearLabel={t('apps.close')}
          filters={
            <CatalogSelect<McpStatusFilter>
              label={tx('mcpTab.status')}
              value={statusFilter}
              onChange={setStatusFilter}
              options={[
                { value: 'all', label: tx('mcpTab.all') },
                { value: 'connected', label: tx('mcpTab.connected') },
                { value: 'not_tested', label: tx('mcpTab.not_tested') },
                { value: 'error', label: tx('mcpTab.error') },
              ]}
            />
          }
          actions={
            <>
              <CatalogToolbarButton
                icon={<Zap className="h-3.5 w-3.5 text-primary" />}
                label={tx('mcpTab.add_imperal_mcp')}
                title={
                  tx('mcpTab.add_the_ready_imperal_mcp')
                }
                onClick={() => void handleQuickConnectImperal()}
              />
              <CatalogToolbarButton
                primary
                icon={<Plus className="h-3.5 w-3.5" />}
                label={tx('mcpTab.add_server')}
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
        <div className="surface border p-4 flex flex-col gap-3">
          <h2 className="text-sm font-semibold text-body">
            {tx('mcpTab.new_mcp_server')}
          </h2>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <Input
              type="text"
              placeholder={tx('mcpTab.server_name_e_g_postgres')}
              value={newServerName}
              onChange={e => setNewServerName(e.target.value)}
              size="sm" />
            <Input
              type="text"
              placeholder={tx('mcpTab.command_e_g_npx_or')}
              value={newServerCommand}
              onChange={e => setNewServerCommand(e.target.value)}
              size="sm" />
            <Input
              type="text"
              placeholder={
                tx('mcpTab.arguments_e_g_y_modelcontextprotocol')
              }
              value={newServerArgs}
              onChange={e => setNewServerArgs(e.target.value)}
              size="sm" />
          </div>
          <div className="flex justify-end gap-2">
            <AppCardButton label={tx('mcpTab.cancel')} onClick={() => setShowAddForm(false)} />
            <AppCardButton
              variant="primary"
              label={tx('mcpTab.save_server')}
              onClick={() => void handleAddServer()}
            />
          </div>
        </div>
      )}

      {filteredServers.length === 0 ? (
        <UiEmpty
          title={
            servers.length === 0
              ? tx('mcpTab.no_mcp_servers_yet')
              : tx('mcpTab.no_mcp_servers_match_your')
          }
          description={
            tx('mcpTab.connect_external_tools_databases_and')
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
              ? server.last_message || (tx('mcpTab.the_server_did_not_respond'))
              : tools.length > 0
                ? `${tx('mcpTab.tools')}: ${tools.join(', ')}`
                : server.last_message;
            const remote = server.type === 'http' || server.type === 'sse' || Boolean(server.url);
            const own = isOwnImperalMcp(server);
            const ownUpdateErr = own && !agentTools.updating ? agentTools.st?.last_error || '' : '';
            const cardDescription = isError
              ? description
              : ownUpdateErr || description;
            const cardDescriptionTone = isError || Boolean(ownUpdateErr) ? 'danger' : 'muted';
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
                description={cardDescription}
                descriptionTone={cardDescriptionTone}
                descriptionFallback={
                  tx('mcpTab.not_tested_yet_press_test')
                }
                meta={{
                  category: {
                    label: remote
                      ? tx('mcpTab.remote', { p: server.type || 'http' })
                      : own && ownMcpVersion
                        ? tx('mcpTab.built_in_version', { v: ownMcpVersion })
                        : tx('mcpTab.local_stdio'),
                  },
                  tools: toolCount,
                  toolsTitle: tools.length > 0 ? tools.join(', ') : tx('mcpTab.tools'),
                }}
                secondary={
                  <AppCardConfirmButton
                    label={tx('mcpTab.remove')}
                    confirmLabel={tx('mcpTab.confirm_removal')}
                    icon={<Trash2 className="h-3 w-3" />}
                    title={tx('mcpTab.remove_server')}
                    onConfirm={() => void handleDeleteServer(server.id)}
                  />
                }
                primary={
                  <>
                  {own && (
                    <AppCardButton
                      testId="mcp-update-own"
                      label={agentTools.updating ? tx('mcpTab.updating') : tx('mcpTab.update')}
                      title={tx('mcpTab.update_imperal_mcp_with_the_agent_tools')}
                      icon={<RotateCcw className="h-3 w-3" />}
                      busy={agentTools.updating}
                      disabled={agentTools.updating}
                      onClick={() => void handleUpdateOwnMcp()}
                    />
                  )}
                  <AppCardButton
                    variant="primary"
                    label={
                      testing ? (tx('mcpTab.connecting')) : tx('mcpTab.test')
                    }
                    title={tx('mcpTab.test_connection')}
                    icon={<Play className="h-3 w-3" />}
                    busy={testing}
                    onClick={() => void handleTestServer(server.id)}
                  />
                  </>
                }
              />
            );
          })}
        </CatalogGrid>
      )}
    </CatalogPage>
  );
}
