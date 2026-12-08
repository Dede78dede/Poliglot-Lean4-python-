import React from 'react';
import { ShieldCheck, User, Code2, Lock, Unlock, FileCode } from 'lucide-react';
import type { BlueprintNode } from '../../../shared/types/blueprint';
import type { AgentClaimType } from '../../hooks/useBlueprintWorkspace';

export interface BlueprintNodeInspectorProps {
  readonly selectedNode: BlueprintNode | null;
  readonly upstreamDeps: readonly BlueprintNode[];
  readonly downstreamDeps: readonly BlueprintNode[];
  readonly isVerifying: boolean;
  readonly verifyMessage: string | null;
  readonly onSelectNode: (nodeId: string) => void;
  readonly onClaimNode: (agentType?: AgentClaimType) => Promise<void>;
  readonly onReleaseNode: () => Promise<void>;
  readonly onVerifyNode: () => Promise<void>;
  readonly onOpenInEditor?: (code: string, language: 'lean4' | 'python', filePath?: string) => void;
  readonly onCloseModal: () => void;
}

export function BlueprintNodeInspector({
  selectedNode,
  upstreamDeps,
  downstreamDeps,
  isVerifying,
  verifyMessage,
  onSelectNode,
  onClaimNode,
  onReleaseNode,
  onVerifyNode,
  onOpenInEditor,
  onCloseModal,
}: BlueprintNodeInspectorProps): React.JSX.Element {
  return (
    <div className="w-96 flex flex-col bg-[#0b0f17] border-l border-neutral-800 overflow-y-auto p-5 text-xs">
      {selectedNode ? (
        <div className="flex flex-col gap-5">
          <div>
            <div className="flex items-center justify-between mb-1">
              <span className="text-[10px] font-mono uppercase text-indigo-400 font-semibold tracking-wider">
                Declaration Inspector
              </span>
              <span
                className={`px-2 py-0.5 rounded text-[10px] font-semibold font-mono ${
                  selectedNode.status === 'kernel_verified'
                    ? 'bg-emerald-950 text-emerald-300 border border-emerald-800'
                    : selectedNode.status === 'empirically_validated'
                    ? 'bg-sky-950 text-sky-300 border border-sky-800'
                    : selectedNode.status === 'claimed'
                    ? 'bg-amber-950 text-amber-300 border border-amber-800'
                    : 'bg-rose-950 text-rose-300 border border-rose-800'
                }`}
              >
                {selectedNode.status.replace('_', ' ').toUpperCase()}
              </span>
            </div>
            <h3 className="text-base font-bold text-white break-words">
              {selectedNode.id}
            </h3>
            <p className="text-neutral-400 text-xs mt-1">
              {selectedNode.statement || 'No informal statement provided'}
            </p>
          </div>

          <div className="flex flex-col gap-1.5">
            <span className="text-neutral-400 font-semibold">Signature</span>
            <pre className="p-2.5 rounded-lg bg-neutral-950 border border-neutral-800 text-[11px] font-mono text-indigo-200 overflow-x-auto whitespace-pre-wrap">
              {selectedNode.signature}
            </pre>
          </div>

          <div className="flex items-center justify-between p-2.5 rounded-lg bg-neutral-900/60 border border-neutral-800 text-[11px] font-mono">
            <div className="flex items-center gap-1.5 text-neutral-400">
              <FileCode className="w-3.5 h-3.5" />
              <span>{selectedNode.filePath}</span>
            </div>
            <span className="text-neutral-500 tabular-nums">
              L{selectedNode.lineRange.start}-{selectedNode.lineRange.end}
            </span>
          </div>

          {selectedNode.claim && (
            <div className="p-3 rounded-lg bg-amber-950/20 border border-amber-800/40 text-amber-300 flex flex-col gap-1">
              <div className="flex items-center gap-1.5 font-semibold text-xs">
                <User className="w-3.5 h-3.5" />
                <span>Claimed by: {selectedNode.claim.userName}</span>
              </div>
              <p className="text-[11px] text-amber-200/80">
                {selectedNode.claim.notes || 'In-progress formalization'}
              </p>
              <span className="text-[10px] font-mono text-amber-400/60 mt-1">
                Claimed at: {new Date(selectedNode.claim.claimedAt).toLocaleTimeString()}
              </span>
            </div>
          )}

          {selectedNode.kernelCertificate && (
            <div className="p-3 rounded-lg bg-emerald-950/30 border border-emerald-800/50 text-emerald-300 flex flex-col gap-2">
              <div className="flex items-center gap-1.5 font-semibold text-xs text-emerald-400">
                <ShieldCheck className="w-4 h-4" />
                <span>Tier 5 Kernel Seal Certificate</span>
              </div>
              <div className="grid grid-cols-2 gap-1.5 text-[10px] font-mono text-emerald-200/80 tabular-nums">
                <div>Terms: 5/5 Valid</div>
                <div>Duration: {selectedNode.kernelCertificate.durationMs}ms</div>
                <div>Zero-Sorry: Yes</div>
                <div>Toolchain: {selectedNode.kernelCertificate.toolchain}</div>
              </div>
              <div className="pt-1.5 border-t border-emerald-900/50">
                <span className="text-[9px] font-mono text-emerald-400/70 break-all">
                  Seal: {selectedNode.kernelCertificate.signatureSeal}
                </span>
              </div>
            </div>
          )}

          <div className="flex flex-col gap-2">
            <span className="text-neutral-400 font-semibold">Dependencies ({upstreamDeps.length})</span>
            {upstreamDeps.length > 0 ? (
              <div className="flex flex-wrap gap-1">
                {upstreamDeps.map((dep) => (
                  <button
                    key={dep.id}
                    type="button"
                    onClick={() => onSelectNode(dep.id)}
                    className="px-2 py-0.5 rounded bg-neutral-900 hover:bg-neutral-800 border border-neutral-700 text-neutral-300 text-[11px] font-mono"
                  >
                    ← {dep.name}
                  </button>
                ))}
              </div>
            ) : (
              <span className="text-[11px] text-neutral-500 italic">No upstream dependencies (base axiom)</span>
            )}

            <span className="text-neutral-400 font-semibold mt-2">Dependents ({downstreamDeps.length})</span>
            {downstreamDeps.length > 0 ? (
              <div className="flex flex-wrap gap-1">
                {downstreamDeps.map((dep) => (
                  <button
                    key={dep.id}
                    type="button"
                    onClick={() => onSelectNode(dep.id)}
                    className="px-2 py-0.5 rounded bg-neutral-900 hover:bg-neutral-800 border border-neutral-700 text-neutral-300 text-[11px] font-mono"
                  >
                    → {dep.name}
                  </button>
                ))}
              </div>
            ) : (
              <span className="text-[11px] text-neutral-500 italic">No downstream dependents</span>
            )}
          </div>

          {verifyMessage && (
            <div className="p-2.5 rounded-lg bg-neutral-900 border border-neutral-800 text-[11px] font-mono">
              {verifyMessage}
            </div>
          )}

          <div className="flex flex-col gap-2 pt-2 border-t border-neutral-800">
            {selectedNode.status !== 'kernel_verified' && (
              <div className="flex gap-2">
                {selectedNode.status === 'claimed' ? (
                  <button
                    type="button"
                    onClick={() => void onReleaseNode()}
                    className="flex-1 flex items-center justify-center gap-1.5 py-2 rounded-lg bg-neutral-800 hover:bg-neutral-700 text-slate-200 font-medium"
                  >
                    <Unlock className="w-3.5 h-3.5" />
                    <span>Release Claim</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => void onClaimNode('human')}
                    className="flex-1 flex items-center justify-center gap-1.5 py-2 rounded-lg bg-amber-600 hover:bg-amber-500 text-white font-medium"
                  >
                    <Lock className="w-3.5 h-3.5" />
                    <span>Claim Obligation</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => void onVerifyNode()}
                  disabled={isVerifying}
                  className="flex-1 flex items-center justify-center gap-1.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white font-medium"
                >
                  <ShieldCheck className="w-3.5 h-3.5" />
                  <span>{isVerifying ? 'Verifying...' : 'Verify in Kernel'}</span>
                </button>
              </div>
            )}

            {onOpenInEditor && (
              <button
                type="button"
                onClick={() => {
                  onOpenInEditor(
                    selectedNode.code,
                    selectedNode.language === 'python' ? 'python' : 'lean4',
                    selectedNode.filePath,
                  );
                  onCloseModal();
                }}
                className="w-full flex items-center justify-center gap-1.5 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-medium"
              >
                <Code2 className="w-3.5 h-3.5" />
                <span>Open in Monaco Editor</span>
              </button>
            )}
          </div>
        </div>
      ) : (
        <div className="flex-1 flex items-center justify-center text-neutral-500 italic">
          Select a declaration node in the DAG to inspect properties and actions
        </div>
      )}
    </div>
  );
}
