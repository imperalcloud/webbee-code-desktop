import React, { useState } from 'react';
import { ShoppingBag, Database, Cpu, ExternalLink } from 'lucide-react';
import { MarketplaceTab } from '../marketplace/MarketplaceTab';
import { McpTab } from '../mcp/McpTab';
import { ByollmTab } from '../byollm/ByollmTab';
import type { ByollmConfig, ExtensionApp, McpServerConfig } from '../../types';

interface EcosystemViewProps {
  apps: ExtensionApp[];
  setApps: React.Dispatch<React.SetStateAction<ExtensionApp[]>>;
  mcpServers: McpServerConfig[];
  setMcpServers: React.Dispatch<React.SetStateAction<McpServerConfig[]>>;
  byollm: ByollmConfig;
  setByollm: React.Dispatch<React.SetStateAction<ByollmConfig>>;
  userId?: string;
  onOpenCloudPanel: () => void;
}

type EcosystemTab = 'marketplace' | 'mcp' | 'byollm';

export const EcosystemView: React.FC<EcosystemViewProps> = ({
  apps,
  setApps,
  mcpServers,
  setMcpServers,
  byollm,
  setByollm,
  userId,
  onOpenCloudPanel,
}) => {
  const [subTab, setSubTab] = useState<EcosystemTab>('marketplace');

  return (
    <div className="flex flex-col h-full w-full bg-app overflow-hidden">
      {/* Header */}
      <div className="px-6 py-3.5 border-b border-hair bg-panel flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div>
          <h2 className="text-sm font-semibold text-body">Экосистема Imperal</h2>
          <p className="text-xs text-muted mt-0.5">
            Расширения с Declarative UI Kit, локальные и облачные MCP-серверы и ваши LLM-провайдеры
          </p>
        </div>

        <div className="flex items-center gap-2">
          <div className="flex items-center rounded-lg bg-app p-1 border border-hair">
            {(
              [
                ['marketplace', 'Marketplace', ShoppingBag, apps.filter((a) => a.installed).length],
                ['mcp', 'MCP Серверы', Database, mcpServers.length],
                ['byollm', 'Модели / BYOLLM', Cpu, null],
              ] as const
            ).map(([id, label, Icon, count]) => (
              <button
                key={id}
                type="button"
                onClick={() => setSubTab(id)}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs transition-colors ${
                  subTab === id
                    ? 'bg-card text-body font-semibold'
                    : 'text-muted hover:text-body'
                }`}
              >
                <Icon className="h-3.5 w-3.5 text-primary" />
                <span>{label}</span>
                {count !== null && (
                  <span className="text-[10px] font-mono px-1.5 py-0.2 rounded bg-panel text-muted">
                    {count}
                  </span>
                )}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={onOpenCloudPanel}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-app border border-hair hover:border-primary text-xs font-medium text-body transition-colors"
            title="Открыть полную веб-панель Imperal в отдельном окне"
          >
            <ExternalLink className="h-3.5 w-3.5 text-primary" />
            <span>Полная панель</span>
          </button>
        </div>
      </div>

      {/* Sub-view content */}
      <div className="flex-1 overflow-y-auto p-6">
        {subTab === 'marketplace' && (
          <MarketplaceTab apps={apps} setApps={setApps} userId={userId} />
        )}
        {subTab === 'mcp' && <McpTab servers={mcpServers} setServers={setMcpServers} />}
        {subTab === 'byollm' && <ByollmTab byollm={byollm} setByollm={setByollm} />}
      </div>
    </div>
  );
};
