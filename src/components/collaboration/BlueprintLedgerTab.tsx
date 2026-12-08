import React from 'react';
import { Layers, Terminal } from 'lucide-react';
import type { ArchonWorkspace } from '../../../shared/types/blueprint';

export interface BlueprintLedgerTabProps {
  readonly workspace: ArchonWorkspace | null;
}

export function BlueprintLedgerTab({ workspace }: BlueprintLedgerTabProps): React.JSX.Element {
  return (
    <div className="flex-1 flex overflow-hidden p-6 gap-6">
      <div className="w-1/2 flex flex-col bg-[#080c13] border border-neutral-800 rounded-xl p-5 overflow-y-auto">
        <div className="flex items-center gap-2 mb-4 pb-2 border-b border-neutral-800">
          <Layers className="w-4 h-4 text-indigo-400" />
          <h3 className="text-sm font-semibold text-white">Project Roadmap & Formal Milestones</h3>
        </div>
        <div className="flex flex-col gap-4">
          {workspace?.roadmap && workspace.roadmap.length > 0 ? (
            workspace.roadmap.map((m) => (
              <div
                key={m.id}
                className={`p-4 rounded-lg border ${
                  m.completed
                    ? 'bg-emerald-950/20 border-emerald-900/50'
                    : 'bg-neutral-900/60 border-neutral-800'
                }`}
              >
                <div className="flex items-center justify-between mb-1.5">
                  <h4 className="text-xs font-bold text-white">{m.title}</h4>
                  <span
                    className={`text-[10px] font-mono px-2 py-0.5 rounded ${
                      m.completed
                        ? 'bg-emerald-950 text-emerald-400 border border-emerald-800'
                        : 'bg-neutral-800 text-neutral-400'
                    }`}
                  >
                    {m.completed ? 'COMPLETED' : 'IN PROGRESS'}
                  </span>
                </div>
                <p className="text-xs text-neutral-400 mb-2">{m.description}</p>
                <div className="flex flex-wrap gap-1 text-[10px] font-mono text-neutral-500">
                  <span>Targets:</span>
                  {m.targetNodeIds.map((tid) => (
                    <span key={tid} className="px-1.5 py-0.2 rounded bg-neutral-950 text-neutral-300">
                      {tid}
                    </span>
                  ))}
                </div>
              </div>
            ))
          ) : (
            <div className="text-neutral-500 italic text-xs">No roadmap milestones configured</div>
          )}
        </div>
      </div>

      <div className="w-1/2 flex flex-col bg-[#080c13] border border-neutral-800 rounded-xl p-5 overflow-y-auto">
        <div className="flex items-center justify-between mb-4 pb-2 border-b border-neutral-800">
          <div className="flex items-center gap-2">
            <Terminal className="w-4 h-4 text-emerald-400" />
            <h3 className="text-sm font-semibold text-white">Cryptographic Shared Ledger (Archon)</h3>
          </div>
          <span className="text-[10px] font-mono text-neutral-500 tabular-nums">
            {workspace?.ledger.length || 0} Events
          </span>
        </div>
        <div className="flex flex-col gap-2.5">
          {workspace?.ledger.map((entry) => (
            <div
              key={entry.seq}
              className="p-2.5 rounded-lg bg-neutral-950 border border-neutral-800 text-[11px] font-mono flex flex-col gap-1"
            >
              <div className="flex items-center justify-between text-neutral-400">
                <div className="flex items-center gap-1.5">
                  <span className="text-indigo-400 font-bold tabular-nums">#{entry.seq}</span>
                  <span className="text-neutral-200 font-semibold">{entry.type}</span>
                  {entry.nodeId && <span className="text-amber-400">({entry.nodeId})</span>}
                </div>
                <span className="text-[10px] text-neutral-500 tabular-nums">
                  {new Date(entry.timestamp).toLocaleTimeString()}
                </span>
              </div>
              <div className="text-neutral-400 text-[10px]">
                Author: <span className="text-neutral-300">{entry.author.name}</span> ({entry.author.role})
              </div>
              <div className="text-[9px] text-neutral-600 truncate">
                Hash: {entry.integrityHash}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
