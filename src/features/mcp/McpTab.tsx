import React, { useState } from 'react';
import { Database, Plus, RefreshCw, CheckCircle2, AlertCircle, Play, Trash2, Zap } from 'lucide-react';
import { McpServerConfig } from '../../types';
import { invokeCommand } from '../../lib/bridge';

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

  return (
    <div className="max-w-4xl mx-auto flex flex-col gap-6">
      {/* Header Banner */}
      <div className="relative overflow-hidden rounded-2xl border border-hair bg-card p-5 sm:p-6">
        <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-4">
          <div className="flex flex-col gap-2 max-w-xl min-w-0">
            <div className="flex items-center gap-2">
              <Database className="h-4 w-4 text-primary shrink-0" />
              <span className="text-xs font-semibold uppercase tracking-wider text-body/85">
                Model Context Protocol Hub
              </span>
            </div>
            <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-body">
              Extensible Tool Servers
            </h1>
            <p className="text-xs text-body/75 leading-relaxed">
              Connect external tools, databases, and services to your Webbee Brain. Configured MCP servers are available directly in your agent terminal and workspace sessions.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              onClick={handleQuickConnectImperal}
              className="flex items-center gap-1.5 whitespace-nowrap shrink-0 rounded-lg border border-hair bg-panel px-3 py-2 text-xs font-medium text-body hover:border-primary transition-colors"
            >
              <Zap className="h-3.5 w-3.5 text-primary shrink-0" />
              <span>Preset: Imperal Hub</span>
            </button>
            <button
              onClick={() => setShowAddForm(!showAddForm)}
              className="flex items-center gap-1.5 whitespace-nowrap shrink-0 rounded-lg bg-primary px-3 py-2 text-xs font-semibold text-[var(--imp-color-text-on-primary)] hover:opacity-90 transition-opacity"
            >
              <Plus className="h-3.5 w-3.5 shrink-0" />
              <span>Add Server</span>
            </button>
          </div>
        </div>

        {statusMessage && (
          <div
            className={`mt-4 rounded-lg p-3 text-xs flex items-center gap-2 border ${
              statusMessage.type === 'success'
                ? 'bg-[var(--imp-color-success)]/10 text-[var(--imp-color-success)] border-[var(--imp-color-success)]/20'
                : 'bg-[var(--imp-color-danger)]/10 text-[var(--imp-color-danger)] border-[var(--imp-color-danger)]/20'
            }`}
          >
            {statusMessage.type === 'success' ? (
              <CheckCircle2 className="h-4 w-4 shrink-0" />
            ) : (
              <AlertCircle className="h-4 w-4 shrink-0" />
            )}
            <span>{statusMessage.text}</span>
          </div>
        )}
      </div>

      {/* Add Server Form */}
      {showAddForm && (
        <div className="rounded-xl border border-hair bg-card p-4 flex flex-col gap-3">
          <h2 className="text-sm font-semibold text-body">Configure New MCP Server</h2>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <input
              type="text"
              placeholder="Server Name (e.g. Postgres MCP)"
              value={newServerName}
              onChange={e => setNewServerName(e.target.value)}
              className="rounded-lg border border-hair bg-panel px-3 py-2 text-xs text-body placeholder:text-muted focus:outline-none focus:border-primary"
            />
            <input
              type="text"
              placeholder="Command (e.g. npx or docker)"
              value={newServerCommand}
              onChange={e => setNewServerCommand(e.target.value)}
              className="rounded-lg border border-hair bg-panel px-3 py-2 text-xs text-body placeholder:text-muted focus:outline-none focus:border-primary"
            />
            <input
              type="text"
              placeholder="Arguments (e.g. -y @modelcontextprotocol/server-postgres)"
              value={newServerArgs}
              onChange={e => setNewServerArgs(e.target.value)}
              className="rounded-lg border border-hair bg-panel px-3 py-2 text-xs text-body placeholder:text-muted focus:outline-none focus:border-primary"
            />
          </div>
          <div className="flex justify-end gap-2 mt-2">
            <button
              onClick={() => setShowAddForm(false)}
              className="rounded-lg border border-hair px-3 py-1.5 text-xs text-muted hover:text-body transition-colors"
            >
              Cancel
            </button>
            <button
              onClick={handleAddServer}
              className="rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-[var(--imp-color-text-on-primary)] hover:opacity-90 transition-opacity"
            >
              Save Server
            </button>
          </div>
        </div>
      )}

      {/* Servers Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {servers.map(server => (
          <div
            key={server.id}
            className="flex flex-col justify-between rounded-xl border border-hair bg-card p-4 hover:border-focus transition-colors"
          >
            <div>
              <div className="flex items-start justify-between">
                <div>
                  <h3 className="text-sm font-semibold text-body">{server.name}</h3>
                  <p className="text-[11px] font-mono text-muted mt-0.5">type: {server.type}</p>
                </div>
                <div className="flex items-center gap-1.5 text-xs font-medium shrink-0">
                  {server.status === 'connected' ? (
                    <span className="flex items-center gap-1 text-[var(--imp-color-success)]">
                      <CheckCircle2 className="h-3 w-3 shrink-0" /> Ready ({server.tool_count ?? 0}{' '}
                      {(server.tool_count ?? 0) === 1 ? 'tool' : 'tools'})
                    </span>
                  ) : server.status === 'error' ? (
                    <span className="flex items-center gap-1 text-[var(--imp-color-danger)]">
                      <AlertCircle className="h-3 w-3 shrink-0" /> Error
                    </span>
                  ) : (
                    <span className="text-muted">Disconnected</span>
                  )}
                </div>
              </div>

              <div className="mt-3 rounded-lg border border-hair bg-panel p-2 font-mono text-[11px] text-muted truncate">
                {server.command} {server.args?.join(' ')}
              </div>

              {server.last_message && (
                <p
                  className={`mt-2 text-[11px] leading-snug ${
                    server.status === 'error'
                      ? 'text-[var(--imp-color-danger)]'
                      : 'text-body/75'
                  }`}
                >
                  {server.last_message}
                </p>
              )}

              {server.tools && server.tools.length > 0 && (
                <div className="mt-2.5 flex flex-wrap gap-1">
                  {server.tools.slice(0, 8).map(toolName => (
                    <span
                      key={toolName}
                      className="rounded-md border border-hair bg-panel px-1.5 py-0.5 font-mono text-[10px] text-muted"
                    >
                      {toolName}
                    </span>
                  ))}
                  {server.tools.length > 8 && (
                    <span className="rounded-md border border-hair bg-panel px-1.5 py-0.5 font-mono text-[10px] text-primary">
                      +{server.tools.length - 8} more
                    </span>
                  )}
                </div>
              )}
            </div>

            <div className="flex items-center justify-between pt-3 mt-4 border-t border-hair">
              <span className="text-[11px] font-mono text-muted">ID: {server.id}</span>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => handleDeleteServer(server.id)}
                  title="Delete server"
                  className="rounded-lg border border-hair p-1.5 text-muted hover:text-[var(--imp-color-danger)] transition-colors"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
                <button
                  onClick={() => handleTestServer(server.id)}
                  disabled={testingId === server.id}
                  className="flex items-center gap-1.5 rounded-lg border border-hair bg-panel px-2.5 py-1 text-xs font-medium text-body hover:border-primary transition-colors disabled:opacity-50"
                >
                  {testingId === server.id ? (
                    <RefreshCw className="h-3 w-3 animate-spin text-primary" />
                  ) : (
                    <Play className="h-3 w-3 text-primary" />
                  )}
                  <span>{testingId === server.id ? 'Connecting...' : 'Test Connection'}</span>
                </button>
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
