import React from 'react';
import { CheckCircle2, AlertTriangle, Lock, Search, Activity } from 'lucide-react';
import type { BlueprintNode, VerificationStatus } from '../../../shared/types/blueprint';

export interface BlueprintDagCanvasProps {
  readonly layerColumns: readonly (readonly [number, BlueprintNode[]])[];
  readonly selectedNodeId: string | null;
  readonly searchQuery: string;
  readonly onSearchQueryChange: (q: string) => void;
  readonly statusFilter: 'all' | VerificationStatus;
  readonly onStatusFilterChange: (st: 'all' | VerificationStatus) => void;
  readonly zoomLevel: number;
  readonly onZoomLevelChange: (updater: (z: number) => number) => void;
  readonly onSelectNode: (nodeId: string) => void;
}

const STATUS_FILTER_OPTIONS = ['all', 'unproven', 'claimed', 'kernel_verified'] as const;

export function BlueprintDagCanvas({
  layerColumns,
  selectedNodeId,
  searchQuery,
  onSearchQueryChange,
  statusFilter,
  onStatusFilterChange,
  zoomLevel,
  onZoomLevelChange,
  onSelectNode,
}: BlueprintDagCanvasProps): React.JSX.Element {
  return (
    <div className="flex-1 flex flex-col bg-[#070b12] overflow-hidden border-r border-neutral-800">
      {/* Canvas Controls & Filter Bar */}
      <div className="flex items-center justify-between px-4 py-2 bg-[#090d16] border-b border-neutral-800/80 text-xs">
        <div className="flex items-center gap-2">
          <div className="relative">
            <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-neutral-500" />
            <input
              type="text"
              placeholder="Search theorems & lemmas..."
              value={searchQuery}
              onChange={(e) => onSearchQueryChange(e.target.value)}
              className="bg-neutral-900 border border-neutral-800 rounded-md pl-8 pr-2.5 py-1 text-slate-200 placeholder-neutral-500 focus:outline-none focus:border-indigo-500 w-52"
            />
          </div>
          <div className="flex items-center gap-1">
            {STATUS_FILTER_OPTIONS.map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => onStatusFilterChange(st)}
                className={`px-2 py-0.5 rounded text-[11px] capitalize transition-colors ${
                  statusFilter === st
                    ? 'bg-neutral-800 text-white font-medium border border-neutral-700'
                    : 'text-neutral-400 hover:text-neutral-300'
                }`}
              >
                {st === 'all' ? 'All Nodes' : st.replace('_', ' ')}
              </button>
            ))}
          </div>
        </div>

        {/* Zoom Controls */}
        <div className="flex items-center gap-1.5 font-mono text-[11px] tabular-nums">
          <button
            type="button"
            onClick={() => onZoomLevelChange((z) => Math.max(0.7, z - 0.1))}
            className="px-2 py-0.5 rounded bg-neutral-900 hover:bg-neutral-800 text-neutral-300 border border-neutral-800"
          >
            -
          </button>
          <span className="text-neutral-400 w-10 text-center">
            {Math.round(zoomLevel * 100)}%
          </span>
          <button
            type="button"
            onClick={() => onZoomLevelChange((z) => Math.min(1.4, z + 0.1))}
            className="px-2 py-0.5 rounded bg-neutral-900 hover:bg-neutral-800 text-neutral-300 border border-neutral-800"
          >
            +
          </button>
          <button
            type="button"
            onClick={() => onZoomLevelChange(() => 1)}
            className="px-2 py-0.5 rounded bg-neutral-900 hover:bg-neutral-800 text-neutral-400 border border-neutral-800"
          >
            Reset
          </button>
        </div>
      </div>

      {/* Graph Columns View */}
      <div className="flex-1 overflow-auto p-6" style={{ transform: `scale(${zoomLevel})`, transformOrigin: 'top left' }}>
        <div className="flex gap-8 min-w-max">
          {layerColumns.map(([layerIdx, nodes]) => (
            <div key={layerIdx} className="flex flex-col gap-4 w-72 shrink-0">
              <div className="flex items-center justify-between pb-2 border-b border-neutral-800/80">
                <span className="text-xs font-semibold text-neutral-400 uppercase tracking-wider">
                  {layerIdx === 0
                    ? 'Layer 0: Axioms & Definitions'
                    : layerIdx === 1
                    ? 'Layer 1: Foundational Lemmas'
                    : layerIdx === 2
                    ? 'Layer 2: Intermediate Theorems'
                    : `Layer ${layerIdx}: Culminating Theorems`}
                </span>
                <span className="text-[11px] font-mono text-neutral-500 tabular-nums">
                  {nodes.length}
                </span>
              </div>

              <div className="flex flex-col gap-3">
                {nodes.map((node) => {
                  const isSelected = selectedNodeId === node.id;
                  const isVerified = node.status === 'kernel_verified';
                  const isEmpirical = node.status === 'empirically_validated';
                  const isClaimed = node.status === 'claimed';
                  const isUnproven = node.status === 'unproven';

                  return (
                    <button
                      key={node.id}
                      type="button"
                      onClick={() => onSelectNode(node.id)}
                      className={`group relative w-full text-left p-3 rounded-lg border transition-all cursor-pointer ${
                        isSelected
                          ? 'bg-[#151c28] border-indigo-500 shadow-md ring-1 ring-indigo-500/50'
                          : isVerified
                          ? 'bg-[#0a1310] border-emerald-900/60 hover:border-emerald-700/80'
                          : isEmpirical
                          ? 'bg-[#09131d] border-sky-900/60 hover:border-sky-700/80'
                          : isClaimed
                          ? 'bg-[#18150c] border-amber-900/60 hover:border-amber-700/80'
                          : 'bg-[#140c0c] border-rose-950/80 hover:border-rose-800'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 mb-1.5">
                        <div className="flex items-center gap-1.5 truncate">
                          <span
                            className={`text-[10px] px-1.5 py-0.5 rounded font-mono uppercase font-semibold ${
                              node.kind === 'theorem'
                                ? 'bg-purple-950 text-purple-300 border border-purple-800/50'
                                : node.kind === 'lemma'
                                ? 'bg-blue-950 text-blue-300 border border-blue-800/50'
                                : node.kind === 'python_witness'
                                ? 'bg-cyan-950 text-cyan-300 border border-cyan-800/50'
                                : 'bg-neutral-900 text-neutral-400 border border-neutral-800'
                            }`}
                          >
                            {node.kind}
                          </span>
                          <span className="text-xs font-semibold text-white truncate" title={node.id}>
                            {node.name}
                          </span>
                        </div>

                        {isVerified && <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />}
                        {isEmpirical && <Activity className="w-3.5 h-3.5 text-sky-400 shrink-0" />}
                        {isClaimed && <Lock className="w-3.5 h-3.5 text-amber-400 shrink-0" />}
                        {isUnproven && <AlertTriangle className="w-3.5 h-3.5 text-rose-400 shrink-0" />}
                      </div>

                      <p className="text-[11px] font-mono text-neutral-300 truncate mb-1">
                        {node.signature}
                      </p>

                      <div className="flex items-center justify-between text-[10px] text-neutral-500 font-mono pt-1 border-t border-neutral-800/40">
                        <span>{node.filePath.split('/').pop()}</span>
                        {isClaimed && node.claim && (
                          <span className="text-amber-400 font-medium">
                            Claimed: {node.claim.userName.split(' ')[0]}
                          </span>
                        )}
                        {isVerified && (
                          <span className="text-emerald-400 font-medium">Kernel Sealed</span>
                        )}
                        {isUnproven && (
                          <span className="text-rose-400">open obligation</span>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
