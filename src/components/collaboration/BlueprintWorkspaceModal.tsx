import React from 'react';
import { X, Network, ShieldCheck, Cpu, Layers } from 'lucide-react';
import { TOOLCHAIN_VERSIONS } from '../../../shared/config/toolchain-policy';
import { useBlueprintWorkspace } from '../../hooks/useBlueprintWorkspace';
import { BlueprintDagCanvas } from './BlueprintDagCanvas';
import { BlueprintNodeInspector } from './BlueprintNodeInspector';
import { BlueprintLedgerTab } from './BlueprintLedgerTab';
import { BlueprintAgentHarnessTab } from './BlueprintAgentHarnessTab';

export interface BlueprintWorkspaceModalProps {
  readonly isOpen: boolean;
  readonly onClose: () => void;
  readonly onOpenInEditor?: (code: string, language: 'lean4' | 'python', filePath?: string) => void;
}

export function BlueprintWorkspaceModal({
  isOpen,
  onClose,
  onOpenInEditor,
}: BlueprintWorkspaceModalProps): React.JSX.Element | null {
  const bw = useBlueprintWorkspace(isOpen);

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4 sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-labelledby="blueprint-workspace-title"
    >
      <div className="flex flex-col w-full max-w-7xl h-[92vh] bg-[#0c1017] border border-neutral-800 rounded-xl shadow-2xl overflow-hidden text-slate-200">
        {/* Top Header Bar */}
        <header className="flex items-center justify-between px-6 py-3.5 border-b border-neutral-800 bg-[#080c13]">
          <div className="flex items-center gap-3">
            <div className="flex items-center justify-center w-8 h-8 rounded-lg bg-indigo-500/10 border border-indigo-500/20 text-indigo-400">
              <Network className="w-4 h-4" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 id="blueprint-workspace-title" className="text-sm font-semibold text-white tracking-wide">
                  Archon Horizon Blueprint Workspace
                </h2>
                <span className="text-[10px] px-2 py-0.5 rounded-full bg-indigo-950/80 text-indigo-300 border border-indigo-800/60 font-mono">
                  Phase 7 DAG
                </span>
                <span className="text-[10px] px-2 py-0.5 rounded-full bg-neutral-900 text-neutral-400 border border-neutral-800 font-mono">
                  Toolchain: {bw.workspace?.toolchain || TOOLCHAIN_VERSIONS.kiminaDefault}
                </span>
              </div>
              <p className="text-xs text-neutral-400 truncate max-w-md">
                {bw.workspace?.name || 'Loading mathematical blueprint...'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-4">
            <div className="flex items-center gap-2 px-3 py-1 rounded-lg bg-neutral-900/80 border border-neutral-800">
              <div className="flex items-center gap-1.5">
                <span
                  className={`w-2 h-2 rounded-full ${
                    bw.connectionStatus === 'connected' ? 'bg-emerald-400 animate-pulse' : 'bg-amber-400'
                  }`}
                />
                <span className="text-xs text-neutral-400 font-mono">
                  {bw.connectionStatus === 'connected' ? 'Relay Active' : 'Connecting...'}
                </span>
              </div>
              <div className="h-3 w-px bg-neutral-800" />
              <div className="flex items-center -space-x-1.5">
                {bw.presences.slice(0, 4).map((p) => (
                  <div
                    key={p.userId}
                    className="w-5 h-5 rounded-full border border-neutral-900 flex items-center justify-center text-[10px] font-bold text-white shadow-sm"
                    style={{ backgroundColor: p.userColor }}
                    title={`${p.userName} (${p.status}) ${p.activeNodeId ? `- Focusing: ${p.activeNodeId}` : ''}`}
                  >
                    {p.userName.slice(0, 1)}
                  </div>
                ))}
              </div>
              <span className="text-xs text-neutral-300 font-mono tabular-nums">
                {bw.presences.length} online
              </span>
            </div>

            <div className="flex items-center gap-2 px-3 py-1 rounded-lg bg-emerald-950/30 border border-emerald-900/50 text-emerald-400 font-mono text-xs tabular-nums">
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
              <span>
                {bw.progressMetrics.verified}/{bw.progressMetrics.total} Verified ({bw.progressMetrics.percent}%)
              </span>
            </div>

            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg hover:bg-neutral-800 text-neutral-400 hover:text-white transition-colors"
              aria-label="Close blueprint modal"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </header>

        {/* Workspace Selector & Tab Navigation Bar */}
        <div className="flex items-center justify-between px-6 py-2.5 bg-[#090e16] border-b border-neutral-800 text-xs">
          <div className="flex items-center gap-2">
            <span className="text-neutral-500 font-medium">Workspace:</span>
            <select
              value={bw.selectedWorkspaceId}
              onChange={(e) => bw.setSelectedWorkspaceId(e.target.value)}
              className="bg-neutral-900 border border-neutral-700/80 rounded-md px-2.5 py-1 text-slate-200 focus:outline-none focus:border-indigo-500"
            >
              {bw.workspaces.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name} ({w.completionPercent}% complete)
                </option>
              ))}
            </select>
          </div>

          <div className="flex items-center gap-1 bg-neutral-950 p-1 rounded-lg border border-neutral-800">
            <button
              type="button"
              onClick={() => bw.setActiveTab('dag')}
              className={`flex items-center gap-1.5 px-3 py-1 rounded-md transition-colors ${
                bw.activeTab === 'dag'
                  ? 'bg-indigo-600 text-white font-medium shadow'
                  : 'text-neutral-400 hover:text-neutral-200'
              }`}
            >
              <Network className="w-3.5 h-3.5" />
              <span>Blueprint DAG</span>
            </button>
            <button
              type="button"
              onClick={() => bw.setActiveTab('ledger')}
              className={`flex items-center gap-1.5 px-3 py-1 rounded-md transition-colors ${
                bw.activeTab === 'ledger'
                  ? 'bg-indigo-600 text-white font-medium shadow'
                  : 'text-neutral-400 hover:text-neutral-200'
              }`}
            >
              <Layers className="w-3.5 h-3.5" />
              <span>Shared Ledger & Roadmap</span>
            </button>
            <button
              type="button"
              onClick={() => bw.setActiveTab('harness')}
              className={`flex items-center gap-1.5 px-3 py-1 rounded-md transition-colors ${
                bw.activeTab === 'harness'
                  ? 'bg-indigo-600 text-white font-medium shadow'
                  : 'text-neutral-400 hover:text-neutral-200'
              }`}
            >
              <Cpu className="w-3.5 h-3.5" />
              <span>AI Agent Seam</span>
            </button>
          </div>
        </div>

        {/* Main Content Area */}
        <div className="flex-1 flex overflow-hidden">
          {bw.activeTab === 'dag' && (
            <div className="flex-1 flex overflow-hidden">
              <BlueprintDagCanvas
                layerColumns={bw.layerColumns}
                selectedNodeId={bw.selectedNodeId}
                searchQuery={bw.searchQuery}
                onSearchQueryChange={bw.setSearchQuery}
                statusFilter={bw.statusFilter}
                onStatusFilterChange={bw.setStatusFilter}
                zoomLevel={bw.zoomLevel}
                onZoomLevelChange={bw.setZoomLevel}
                onSelectNode={bw.handleSelectNode}
              />
              <BlueprintNodeInspector
                selectedNode={bw.selectedNode}
                upstreamDeps={bw.upstreamDeps}
                downstreamDeps={bw.downstreamDeps}
                isVerifying={bw.isVerifying}
                verifyMessage={bw.verifyMessage}
                onSelectNode={bw.handleSelectNode}
                onClaimNode={bw.handleClaimNode}
                onReleaseNode={bw.handleReleaseNode}
                onVerifyNode={bw.handleVerifyNode}
                onOpenInEditor={onOpenInEditor}
                onCloseModal={onClose}
              />
            </div>
          )}

          {bw.activeTab === 'ledger' && <BlueprintLedgerTab workspace={bw.workspace} />}

          {bw.activeTab === 'harness' && (
            <BlueprintAgentHarnessTab
              workspace={bw.workspace}
              onSelectNode={bw.handleSelectNode}
              onClaimNode={bw.handleClaimNode}
            />
          )}
        </div>
      </div>
    </div>
  );
}
