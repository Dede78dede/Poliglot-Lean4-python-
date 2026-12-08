import React from 'react';
import { Cpu, Sparkles, ShieldCheck, RotateCw } from 'lucide-react';
import type { ArchonWorkspace } from '../../../shared/types/blueprint';
import type { AgentClaimType } from '../../hooks/useBlueprintWorkspace';

export interface BlueprintAgentHarnessTabProps {
  readonly workspace: ArchonWorkspace | null;
  readonly onSelectNode: (nodeId: string) => void;
  readonly onClaimNode: (agentType?: AgentClaimType) => Promise<void>;
}

export function BlueprintAgentHarnessTab({
  workspace,
  onSelectNode,
  onClaimNode,
}: BlueprintAgentHarnessTabProps): React.JSX.Element {
  return (
    <div className="flex-1 flex flex-col p-6 bg-[#080c13] overflow-y-auto max-w-4xl mx-auto">
      <div className="flex items-center gap-2 mb-2 pb-2 border-b border-neutral-800">
        <Cpu className="w-4 h-4 text-purple-400" />
        <h3 className="text-sm font-semibold text-white">Archon Multi-Engine Proof Agent Seam</h3>
      </div>
      <p className="text-xs text-neutral-400 mb-6">
        Assign open proof obligations to local or cloud AI formalization harnesses.
        All suggested proofs must pass the 5-term verification formula and kernel seal before committing.
      </p>

      <div className="grid grid-cols-3 gap-4 mb-6">
        <div className="p-4 rounded-xl bg-neutral-900/60 border border-neutral-800 flex flex-col gap-2">
          <div className="flex items-center gap-1.5 font-bold text-white text-xs">
            <Sparkles className="w-4 h-4 text-purple-400" />
            <span>Leanstral 1.5 Local MoE</span>
          </div>
          <p className="text-[11px] text-neutral-400">
            Self-hosted 119B/6B active MoE for agentic proof repair. Zero external API calls.
          </p>
          <span className="text-[10px] text-emerald-400 font-mono mt-auto">✓ Ready (Ollama/vLLM)</span>
        </div>

        <div className="p-4 rounded-xl bg-neutral-900/60 border border-neutral-800 flex flex-col gap-2">
          <div className="flex items-center gap-1.5 font-bold text-white text-xs">
            <ShieldCheck className="w-4 h-4 text-sky-400" />
            <span>AXLE Metaprogramming</span>
          </div>
          <p className="text-[11px] text-neutral-400">
            Cloud Lean 4 engine with 14 metaprogramming tools and 3-pass proof repair.
          </p>
          <span className="text-[10px] text-amber-400 font-mono mt-auto">Requires Consent & Key</span>
        </div>

        <div className="p-4 rounded-xl bg-neutral-900/60 border border-neutral-800 flex flex-col gap-2">
          <div className="flex items-center gap-1.5 font-bold text-white text-xs">
            <RotateCw className="w-4 h-4 text-indigo-400" />
            <span>NoAi Heuristic Search</span>
          </div>
          <p className="text-[11px] text-neutral-400">
            Fast deterministic search over Pantograph tactic candidates (`rfl`, `omega`, `decide`).
          </p>
          <span className="text-[10px] text-emerald-400 font-mono mt-auto">✓ Built-in Native</span>
        </div>
      </div>

      <div className="flex flex-col gap-3">
        <h4 className="text-xs font-semibold text-neutral-300">Open Proof Obligations in Workspace</h4>
        {workspace?.nodes
          .filter((n) => n.status === 'unproven')
          .map((n) => (
            <div
              key={n.id}
              className="p-3 rounded-lg bg-neutral-950 border border-neutral-800 flex items-center justify-between"
            >
              <div>
                <span className="text-xs font-bold text-white">{n.name}</span>
                <p className="text-[11px] font-mono text-neutral-400">{n.signature}</p>
              </div>
              <button
                type="button"
                onClick={() => {
                  onSelectNode(n.id);
                  void onClaimNode('leanstral');
                }}
                className="px-3 py-1.5 rounded-md bg-purple-600 hover:bg-purple-500 text-white text-xs font-medium"
              >
                Assign to Leanstral
              </button>
            </div>
          ))}
      </div>
    </div>
  );
}
