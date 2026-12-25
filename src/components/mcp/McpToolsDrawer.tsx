import React, { useState, useSyncExternalStore } from 'react';
import {
  LEAN_LSP_MCP_TOOLS,
  type McpToolCategory,
  type McpToolDeclaration,
} from '../../../shared/mcp/mcp-client-types';
import { mcpExternalSearchRateLimiter } from '../../../shared/mcp/mcp-rate-limiter';
import { defaultLeanLspClient } from '../../services/mcp/lean-lsp-client';
import {
  mcpServerRegistry,
  type McpServerTool,
} from '../../services/mcp/mcp-server-registry';
import { MCP_SERVER_TOOL_CATALOG, type McpServerToolSummary } from '../../services/mcp/mcp-tool-catalog';
import {
  McpClientToolCard,
  McpDrawerFooter,
  McpDrawerHeader,
  McpDrawerTabs,
  McpSearchFilterBar,
  McpServerToolCard,
  McpTelemetryStrip,
  matchesToolSearch,
} from './McpToolsDrawerParts';

export interface McpToolsDrawerProps {
  readonly isOpen: boolean;
  readonly onClose: () => void;
  readonly transport?: 'stdio' | 'streamable-http' | 'sse';
  readonly isConnected?: boolean;
}

export function McpToolsDrawer({
  isOpen,
  onClose,
  transport = 'stdio',
  isConnected = true,
}: McpToolsDrawerProps): React.JSX.Element | null {
  const [activeTab, setActiveTab] = useState<'client' | 'server'>('client');
  const [selectedCategory, setSelectedCategory] = useState<McpToolCategory | 'all'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedTool, setSelectedTool] = useState<string | null>(null);

  const clientSnapshot = useSyncExternalStore(
    defaultLeanLspClient.subscribe,
    defaultLeanLspClient.getSnapshot,
  );
  const serverSnapshot = useSyncExternalStore(
    mcpServerRegistry.subscribe,
    mcpServerRegistry.getSnapshot,
  );

  const activeTransport = clientSnapshot.transport || transport;
  const isCurrentlyConnected = clientSnapshot.isConnected ?? isConnected;

  if (!isOpen) return null;

  const rateLimitStatus = mcpExternalSearchRateLimiter.getStatus();
  const filteredClientTools = LEAN_LSP_MCP_TOOLS.filter(
    (t) => (selectedCategory === 'all' || t.category === selectedCategory) && matchesToolSearch(t, searchQuery),
  );
  const availableServerTools: readonly (McpServerTool | McpServerToolSummary)[] =
    serverSnapshot.tools.length > 0 ? serverSnapshot.tools : MCP_SERVER_TOOL_CATALOG;
  const filteredServerTools = availableServerTools.filter((t) => matchesToolSearch(t, searchQuery));

  const handleSelectTab = (tab: 'client' | 'server') => {
    setActiveTab(tab);
    setSelectedTool(null);
  };

  return (
    <div className="fixed inset-y-0 right-0 z-50 w-full sm:w-[560px] md:w-[680px] bg-[#0c1017] border-l border-slate-800 shadow-2xl flex flex-col font-sans text-slate-200">
      <McpDrawerHeader activeTab={activeTab} onClose={onClose} />
      <McpDrawerTabs
        activeTab={activeTab}
        serverToolsCount={serverSnapshot.toolsCount}
        onSelectTab={handleSelectTab}
      />
      <McpTelemetryStrip
        activeTab={activeTab}
        activeTransport={activeTransport}
        isCurrentlyConnected={isCurrentlyConnected}
        rateLimitRemaining={rateLimitStatus.remaining}
      />
      <McpSearchFilterBar
        activeTab={activeTab}
        searchQuery={searchQuery}
        selectedCategory={selectedCategory}
        onSearchChange={setSearchQuery}
        onSelectCategory={setSelectedCategory}
      />

      <div className="flex-1 overflow-y-auto p-4 space-y-2 bg-[#090d15]/50">
        {activeTab === 'client'
          ? filteredClientTools.map((tool: McpToolDeclaration) => (
              <McpClientToolCard
                key={tool.name}
                tool={tool}
                isSelected={selectedTool === tool.name}
                onToggleSelect={() => setSelectedTool(selectedTool === tool.name ? null : tool.name)}
              />
            ))
          : filteredServerTools.map((tool: McpServerTool | McpServerToolSummary) => (
              <McpServerToolCard
                key={tool.name}
                tool={tool}
                isSelected={selectedTool === tool.name}
                onToggleSelect={() => setSelectedTool(selectedTool === tool.name ? null : tool.name)}
              />
            ))}
      </div>

      <McpDrawerFooter
        activeTab={activeTab}
        filteredClientCount={filteredClientTools.length}
        filteredServerCount={filteredServerTools.length}
        onClose={onClose}
      />
    </div>
  );
}
