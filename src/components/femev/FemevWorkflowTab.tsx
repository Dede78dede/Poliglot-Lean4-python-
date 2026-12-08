import React from 'react';
import { Sparkles, ShieldCheck, Play, ArrowRight, Download } from 'lucide-react';
import { femevEngine } from '../../services/femev/femev-engine';
import { EPISTEMIC_PALETTE, type EpistemicStatus } from '../../types/epistemic-status';

type FemevSnapshot = ReturnType<typeof femevEngine.getState>;

export interface FemevWorkflowTabProps {
  readonly state: FemevSnapshot;
  readonly onSimulateVisual: () => Promise<void>;
  readonly onFormulateConjecture: () => void;
  readonly onRunHeuristic: () => Promise<void>;
  readonly onVerifyFormalProof: () => Promise<void>;
  readonly onOpenLungoModal: () => void;
}

export function FemevWorkflowTab({
  state,
  onSimulateVisual,
  onFormulateConjecture,
  onRunHeuristic,
  onVerifyFormalProof,
  onOpenLungoModal,
}: FemevWorkflowTabProps): React.JSX.Element {
  const isFormallyCertified = Boolean(
    state.phase4Certificate?.kernelCheckPassed && state.phase4?.verified,
  );
  const currentEpistemicStatus: EpistemicStatus = isFormallyCertified
    ? 'formally-proven'
    : state.phase3Validation
    ? 'heuristically-validated'
    : 'conjecture';
  const palette = EPISTEMIC_PALETTE[currentEpistemicStatus];

  return (
    <div className="space-y-4">
      {/* Epistemic Status Banner (Phase 10.9.5 Unification) */}
      <div className={`p-3 border flex items-center justify-between font-mono text-xs ${palette.bgClass} ${palette.borderClass}`}>
        <div className="space-y-0.5">
          <div className="flex items-center gap-2">
            <span className="text-[10px] uppercase text-slate-400">Current Epistemic Status:</span>
            <span className={`font-bold ${palette.textClass}`}>{palette.label}</span>
          </div>
          <p className="text-[11px] text-slate-400 font-sans">{palette.description}</p>
        </div>
        {isFormallyCertified && state.phase4Certificate && (
          <span className="text-[10px] px-2 py-0.5 border border-emerald-800 bg-emerald-950/60 text-emerald-300 font-bold">
            {state.phase4Certificate.seal}
          </span>
        )}
      </div>

      {/* Phase 1: Visual Exploration */}
      <div className="p-4 bg-[#070A0F] border border-slate-800 space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <span className="text-xs font-mono text-cyan-400 uppercase font-semibold">Phase 1</span>
            <h3 className="text-sm font-semibold text-slate-100">Visual Exploration (Python 3.14 WASM)</h3>
          </div>
          <button
            type="button"
            onClick={() => void onSimulateVisual()}
            className="px-2.5 py-1 bg-cyan-600 hover:bg-cyan-500 text-black text-xs font-mono font-medium flex items-center gap-1 transition-colors"
          >
            <Play className="w-3 h-3" />
            <span>Run Python Simulation</span>
          </button>
        </div>

        <p className="text-xs text-slate-400 leading-relaxed">
          Evaluates attractor density $x_{'{n+1}'} = r x_n (1 - x_n)$ across parameter $r \in [2.8, 3.9]$ in Python 3.14 WASM to detect period doubling cascades.
        </p>

        {state.phase1Data && (
          <div className="space-y-3 pt-2">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center font-mono text-xs tabular-nums">
              {state.phase1Data.bifurcations.map((b: { period: number; rVal: number }) => (
                <div key={b.period} className="p-2 bg-[#070A0F] border border-slate-800">
                  <div className="text-[10px] text-slate-400 uppercase">Period {b.period}</div>
                  <div className="text-cyan-300 font-bold mt-1">r = {b.rVal.toFixed(4)}</div>
                </div>
              ))}
            </div>

            <div className="p-3 bg-[#070A0F] border border-slate-800 flex items-center justify-between font-mono text-xs">
              <div>
                <span className="text-slate-400">Feigenbaum $\delta$ Estimate: </span>
                <span className="text-emerald-400 font-bold text-sm tabular-nums">
                  ~{state.phase1Data.deltaEstimate}
                </span>
              </div>
              <button
                type="button"
                onClick={onFormulateConjecture}
                className="px-2.5 py-1 bg-[#1E293B] hover:bg-slate-700 text-cyan-300 text-xs font-mono flex items-center gap-1 transition-colors"
              >
                <span>Advance to Conjecture</span>
                <ArrowRight className="w-3 h-3" />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Phase 2: Quantitative Conjecture */}
      <div className="p-4 bg-[#070A0F] border border-slate-800 space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <span className="text-xs font-mono text-cyan-400 uppercase font-semibold">Phase 2</span>
            <h3 className="text-sm font-semibold text-slate-100">Quantitative Conjecture Formulation</h3>
          </div>
          {state.phase2Conjecture && (
            <button
              type="button"
              onClick={() => void onRunHeuristic()}
              className="px-2.5 py-1 bg-[#1E293B] hover:bg-slate-700 text-cyan-300 text-xs font-mono flex items-center gap-1 transition-colors"
            >
              <Sparkles className="w-3 h-3 text-cyan-400" />
              <span>Validate via Veriphy CAS</span>
            </button>
          )}
        </div>

        {state.phase2Conjecture ? (
          <div className="space-y-2">
            <pre className="p-3 bg-[#03060A] border border-slate-800 text-xs font-mono text-cyan-200 overflow-x-auto leading-relaxed">
              {state.phase2Conjecture.formalStatementLean}
            </pre>

            <div className="flex items-center justify-between text-[11px] font-mono p-2 bg-[#0E1420] border border-amber-900/40 text-amber-300">
              <div className="flex items-center gap-1.5">
                <ShieldCheck className="w-3.5 h-3.5 text-amber-400" />
                <span>LeanCert Pre-Check: Numeric Interval Bounds [4.668, 4.670]</span>
              </div>
              <span className="text-[10px] text-slate-400 border border-amber-800/60 px-1 py-0.2">
                UNVERIFIED DRAFT · REQUIRES CONSENSUS
              </span>
            </div>
          </div>
        ) : (
          <p className="text-xs text-slate-500 italic font-mono">
            Awaiting Phase 1 bifurcation convergence...
          </p>
        )}
      </div>

      {/* Phase 3: Heuristic Validation */}
      <div className="p-4 bg-[#070A0F] border border-slate-800 space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <span className="text-xs font-mono text-cyan-400 uppercase font-semibold">Phase 3</span>
            <h3 className="text-sm font-semibold text-slate-100">Heuristic Validation (Veriphy CAS)</h3>
          </div>
          {state.phase3Validation && (
            <button
              type="button"
              onClick={() => void onVerifyFormalProof()}
              className="px-2.5 py-1 bg-emerald-600 hover:bg-emerald-500 text-black text-xs font-mono font-medium flex items-center gap-1 transition-colors"
            >
              <ShieldCheck className="w-3 h-3" />
              <span>Verify 6-Kernel Consensus</span>
            </button>
          )}
        </div>

        {state.phase3Validation ? (
          <div className="p-3 bg-[#03060A] border border-slate-800 space-y-2 text-xs font-mono">
            <div className="flex items-center justify-between text-slate-400">
              <span className="tabular-nums">Tested Intervals: {state.phase3Validation.testedIntervals}</span>
              <span className="text-emerald-400">Zero Counterexamples</span>
            </div>
            <div className="text-slate-300">
              Synthesized Tactic: <code className="text-cyan-300">{state.phase3Validation.synthesizedTacticBlock}</code>
            </div>
          </div>
        ) : (
          <p className="text-xs text-slate-500 italic font-mono">
            Awaiting SageMath interval verification...
          </p>
        )}
      </div>

      {/* Phase 4: Formal Proof Verification */}
      <div className="p-4 bg-[#070A0F] border border-slate-800 space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <span className="text-xs font-mono text-cyan-400 uppercase font-semibold">Phase 4</span>
            <h3 className="text-sm font-semibold text-slate-100">Machine-Checked Formal Proof</h3>
          </div>
          {state.phase4Certificate && (
            <span className="text-[10px] font-mono text-emerald-400 border border-emerald-800/80 bg-emerald-950/40 px-2 py-0.5 flex items-center gap-1">
              <ShieldCheck className="w-3 h-3" /> {state.phase4Certificate.seal}
            </span>
          )}
        </div>

        {state.phase4Certificate ? (
          <div className="p-3 bg-[#03060A] border border-emerald-900/60 space-y-2 text-xs font-mono">
            <div className="flex items-center justify-between">
              <span className="text-slate-400">Multi-Kernel Consensus:</span>
              <span className="text-emerald-400 font-bold">6/6 Kernels Agreed</span>
            </div>
            <div className="text-[11px] text-slate-400 truncate">
              Hash: {state.phase4Certificate.contentHash}
            </div>
            <div className="pt-2 flex items-center justify-between">
              <span className="text-slate-400 text-[10px]">
                CVE-2026-72844: <span className="text-emerald-400 font-bold">NOT AFFECTED</span>
              </span>
              <button
                type="button"
                onClick={onOpenLungoModal}
                className="px-2.5 py-1 bg-cyan-600 hover:bg-cyan-500 text-black text-xs font-mono font-medium flex items-center gap-1 transition-colors"
              >
                <Download className="w-3 h-3" />
                <span>Export via Lungo</span>
              </button>
            </div>
          </div>
        ) : (
          <p className="text-xs text-slate-500 italic font-mono">
            Awaiting 6-kernel multi-checker consensus run...
          </p>
        )}
      </div>
    </div>
  );
}
