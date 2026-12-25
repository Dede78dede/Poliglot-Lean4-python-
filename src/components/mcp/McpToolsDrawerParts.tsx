/**
 * McpToolsDrawer Presentational Subcomponents & Helpers
 *
 * Extracted from McpToolsDrawer.tsx to keep external-store wiring and tool
 * card/panel rendering cleanly separated with low complexity.
 */

import React from 'react';
import {
  X,
  Terminal,
  Search,
  Activity,
  Server,
  Shield,
  ShieldAlert,
} from 'lucide-react';
import {
  LEAN_LSP_MCP_TOOLS,
  type McpToolCategory,
  type McpToolDeclaration,
} from '../../../shared/mcp/mcp-client-types';
import type { McpServerTool } from '../../services/mcp/mcp-server-registry';
import { MCP_SERVER_TOOL_CATALOG, type McpServerToolSummary } from '../../services/mcp/mcp-tool-catalog';

export const CLIENT_CATEGORIES: readonly { id: McpToolCategory | 'all'; label: string }[] = [
  { id: 'all', label: 'Tutti (26)' },
  { id: 'file-analysis', label: 'File Analysis (3)' },
  { id: 'proof-state', label: 'Proof State (4)' },
  { id: 'code-intelligence', label: 'Code Intelligence (5)' },
  { id: 'search', label: 'Semantic Search (6)' },
  { id: 'tactics', label: 'Tactics & Repair (3)' },
  { id: 'build', label: 'Build (2)' },
  { id: 'widgets-profiling', label: 'Widgets & Profiling (3)' },
];

export function matchesToolSearch(
  tool: { readonly name: string; readonly description: string },
  searchQuery: string
): boolean {
  if (!searchQuery) return true;
  const q = searchQuery.toLowerCase();
  return tool.name.toLowerCase().includes(q) || tool.description.toLowerCase().includes(q);
}

export function McpDrawerHeader({
  activeTab,
  onClose,
}: {
  readonly activeTab: 'client' | 'server';
  readonly onClose: () => void;
}): React.JSX.Element {
  return (
    <div className="px-5 py-4 border-b border-slate-800 bg-[#0e1420] flex items-center justify-between">
      <div className="flex items-center gap-2.5">
        <div className="w-8 h-8 rounded-none bg-cyan-950/80 border border-cyan-500/40 flex items-center justify-center text-cyan-400">
          {activeTab === 'client' ? <Terminal className="w-4 h-4" /> : <Server className="w-4 h-4" />}
        </div>
        <div>
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-semibold tracking-wide text-slate-100 uppercase">
              {activeTab === 'client' ? 'Lean LSP MCP Client Tools' : 'Polyglot MCP Server Hub'}
            </h2>
            <span className="text-[10px] font-mono px-1.5 py-0.5 border border-cyan-800/60 text-cyan-300 bg-cyan-950/30">
              Phase 10.3
            </span>
          </div>
          <p className="text-xs text-slate-400 mt-0.5">
            {activeTab === 'client'
              ? 'Client Mode · lean-lsp-mcp & rust-lean-mcp (26 Tools)'
              : 'Server Mode · Exposed to Claude Code, Codex & Leanstral (10 Tools)'}
          </p>
        </div>
      </div>
      <button
        type="button"
        onClick={onClose}
        className="p-1.5 text-slate-400 hover:text-slate-100 rounded hover:bg-slate-800/80 transition-colors"
        aria-label="Close drawer"
      >
        <X className="w-5 h-5" />
      </button>
    </div>
  );
}

export function McpDrawerTabs({
  activeTab,
  serverToolsCount,
  onSelectTab,
}: {
  readonly activeTab: 'client' | 'server';
  readonly serverToolsCount: number;
  readonly onSelectTab: (tab: 'client' | 'server') => void;
}): React.JSX.Element {
  const tabClass = (isActive: boolean) =>
    `flex-1 py-2 px-4 text-center border-b-2 transition-colors flex items-center justify-center gap-2 ${
      isActive
        ? 'border-cyan-500 text-cyan-300 bg-cyan-950/20'
        : 'border-transparent text-slate-400 hover:text-slate-200'
    }`;

  const resolvedServerCount =
    serverToolsCount > 0 ? serverToolsCount : MCP_SERVER_TOOL_CATALOG.length;

  return (
    <div className="flex border-b border-slate-800 bg-[#090d15] text-xs font-mono">
      <button
        type="button"
        onClick={() => onSelectTab('client')}
        className={tabClass(activeTab === 'client')}
      >
        <Terminal className="w-3.5 h-3.5" />
        <span>LSP Client Tools ({LEAN_LSP_MCP_TOOLS.length})</span>
      </button>
      <button
        type="button"
        onClick={() => onSelectTab('server')}
        className={tabClass(activeTab === 'server')}
      >
        <Server className="w-3.5 h-3.5" />
        <span>Server Hub Tools ({resolvedServerCount})</span>
      </button>
    </div>
  );
}

export function McpTelemetryStrip({
  activeTab,
  activeTransport,
  isCurrentlyConnected,
  rateLimitRemaining,
}: {
  readonly activeTab: 'client' | 'server';
  readonly activeTransport: string;
  readonly isCurrentlyConnected: boolean;
  readonly rateLimitRemaining: number;
}): React.JSX.Element {
  return (
    <div className="px-5 py-2.5 border-b border-slate-800/80 bg-[#0a0d14] flex items-center justify-between text-xs font-mono">
      <div className="flex items-center gap-3">
        <div className="flex items-center gap-1.5 text-emerald-400">
          <div className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
          <span>
            Transport: {activeTab === 'client' ? activeTransport.toUpperCase() : 'STREAMABLE-HTTP (/mcp)'}
          </span>
        </div>
        <span className="text-slate-600">|</span>
        <span className="text-slate-400">
          Status: {isCurrentlyConnected ? 'CONNECTED' : 'DISCONNECTED'}
        </span>
      </div>
      <div className="text-[11px] text-amber-300 flex items-center gap-1">
        <Activity className="w-3 h-3" />
        <span>
          {activeTab === 'client'
            ? `Search Rate: ${rateLimitRemaining}/3 req`
            : 'Server Limit: 100 req/min'}
        </span>
      </div>
    </div>
  );
}

export function McpSearchFilterBar({
  activeTab,
  searchQuery,
  selectedCategory,
  onSearchChange,
  onSelectCategory,
}: {
  readonly activeTab: 'client' | 'server';
  readonly searchQuery: string;
  readonly selectedCategory: McpToolCategory | 'all';
  readonly onSearchChange: (value: string) => void;
  readonly onSelectCategory: (cat: McpToolCategory | 'all') => void;
}): React.JSX.Element {
  return (
    <div className="p-4 border-b border-slate-800 bg-[#0c1017] space-y-2.5">
      <div className="relative">
        <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-2.5" />
        <input
          type="text"
          value={searchQuery}
          onChange={(e) => onSearchChange(e.target.value)}
          placeholder={
            activeTab === 'client'
              ? 'Search client tools (e.g. goal, loogle, verify_kernel)...'
              : 'Search server tools (e.g. manifest, blueprint, autocorrect)...'
          }
          className="w-full pl-8 pr-3 py-1.5 bg-slate-900 border border-slate-800 text-xs text-slate-100 placeholder-slate-500 font-mono focus:border-cyan-500 focus:outline-none"
        />
      </div>

      {activeTab === 'client' && (
        <div className="flex items-center gap-1.5 overflow-x-auto text-[11px] pb-1">
          {CLIENT_CATEGORIES.map((cat) => (
            <button
              key={cat.id}
              type="button"
              onClick={() => onSelectCategory(cat.id)}
              className={`px-2.5 py-1 text-[11px] font-mono border transition-colors shrink-0 ${
                selectedCategory === cat.id
                  ? 'border-cyan-500 bg-cyan-950/40 text-cyan-300'
                  : 'border-slate-800 bg-[#0a0d14] text-slate-400 hover:text-slate-200'
              }`}
            >
              {cat.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function ToolSchemaPanel({
  label,
  value,
  inputSchema,
  emphasizeValue,
}: {
  readonly label: string;
  readonly value: string;
  readonly inputSchema: unknown;
  readonly emphasizeValue?: boolean;
}): React.JSX.Element {
  return (
    <div className="mt-3 p-3 bg-[#06080d] border border-slate-800/80 text-[11px] font-mono space-y-2">
      <div className="text-slate-400 uppercase tracking-wider text-[10px]">
        {label}:{' '}
        <span className={emphasizeValue ? 'text-slate-200 font-semibold' : 'text-slate-200'}>
          {value}
        </span>
      </div>
      <div>
        <div className="text-slate-400 uppercase tracking-wider text-[10px] mb-1">
          Parameters Schema:
        </div>
        <pre className="text-slate-300 bg-slate-950 p-2 overflow-x-auto text-[10px] border border-slate-900">
          {JSON.stringify(inputSchema, null, 2)}
        </pre>
      </div>
    </div>
  );
}

export function McpClientToolCard({
  tool,
  isSelected,
  onToggleSelect,
}: {
  readonly tool: McpToolDeclaration;
  readonly isSelected: boolean;
  readonly onToggleSelect: () => void;
}): React.JSX.Element {
  return (
    <div
      className={`p-3 border transition-colors ${
        isSelected
          ? 'border-cyan-500 bg-cyan-950/20'
          : 'border-slate-800/80 bg-[#0c1017] hover:border-slate-700'
      }`}
    >
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <span className="font-mono font-medium text-xs text-cyan-300">{tool.name}</span>
          {tool.isExternalSearch && (
            <span className="text-[10px] font-mono px-1.5 py-0.2 border border-amber-800/60 text-amber-300 bg-amber-950/20">
              Rate Limited (3/30s)
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={onToggleSelect}
          className="text-[11px] text-slate-400 hover:text-slate-200 font-mono"
        >
          {isSelected ? 'Nascondi schema' : 'Ispeziona schema'}
        </button>
      </div>

      <p className="text-xs text-slate-400 mt-1.5 leading-relaxed">{tool.description}</p>

      {isSelected && (
        <ToolSchemaPanel
          label="Category"
          value={tool.category}
          inputSchema={tool.inputSchema}
        />
      )}
    </div>
  );
}

export function McpServerToolCard({
  tool,
  isSelected,
  onToggleSelect,
}: {
  readonly tool: McpServerTool | McpServerToolSummary;
  readonly isSelected: boolean;
  readonly onToggleSelect: () => void;
}): React.JSX.Element {
  const isSafe = tool.permission === 'safe';

  return (
    <div
      className={`p-3 border transition-colors ${
        isSelected
          ? 'border-cyan-500 bg-cyan-950/20'
          : 'border-slate-800/80 bg-[#0c1017] hover:border-slate-700'
      }`}
    >
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <span className="font-mono font-medium text-xs text-emerald-300">{tool.name}</span>
          <span
            className={`text-[10px] font-mono px-1.5 py-0.2 border flex items-center gap-1 ${
              isSafe
                ? 'border-emerald-800/60 text-emerald-300 bg-emerald-950/20'
                : 'border-amber-800/60 text-amber-300 bg-amber-950/20'
            }`}
          >
            {isSafe ? (
              <>
                <Shield className="w-2.5 h-2.5" />
                <span>SAFE</span>
              </>
            ) : (
              <>
                <ShieldAlert className="w-2.5 h-2.5" />
                <span>CONFIRM (2-PHASE)</span>
              </>
            )}
          </span>
        </div>
        <button
          type="button"
          onClick={onToggleSelect}
          className="text-[11px] text-slate-400 hover:text-slate-200 font-mono"
        >
          {isSelected ? 'Nascondi schema' : 'Ispeziona schema'}
        </button>
      </div>

      <p className="text-xs text-slate-400 mt-1.5 leading-relaxed">{tool.description}</p>

      {isSelected && (
        <ToolSchemaPanel
          label="Permission"
          value={tool.permission.toUpperCase()}
          inputSchema={tool.inputSchema}
          emphasizeValue
        />
      )}
    </div>
  );
}

export function McpDrawerFooter({
  activeTab,
  filteredClientCount,
  filteredServerCount,
  onClose,
}: {
  readonly activeTab: 'client' | 'server';
  readonly filteredClientCount: number;
  readonly filteredServerCount: number;
  readonly onClose: () => void;
}): React.JSX.Element {
  return (
    <div className="px-5 py-3 border-t border-slate-800 bg-[#0e1420] flex items-center justify-between text-xs text-slate-400 font-mono">
      <div>
        {activeTab === 'client' ? (
          <>
            Client Tools: <span className="text-slate-200">{filteredClientCount} / 26</span>
          </>
        ) : (
          <>
            Server Hub Tools: <span className="text-slate-200">{filteredServerCount} / 10</span>
          </>
        )}
      </div>
      <button
        type="button"
        onClick={onClose}
        className="px-3.5 py-1.5 border border-slate-700 hover:bg-slate-800 text-slate-300 text-xs transition-colors"
      >
        Chiudi
      </button>
    </div>
  );
}
