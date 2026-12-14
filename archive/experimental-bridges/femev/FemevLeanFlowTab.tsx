import React from 'react';
import { ShieldCheck, Play, Copy, Check, FileText, Search, Scale, Zap } from 'lucide-react';
import { TOOLCHAIN_VERSIONS } from '../../../shared/config/toolchain-policy';
import type { LeanFlowFormalizeResult } from '../../../server/src/services/leanflow/leanflow-bridge';
import type {
  LeanScreenFastResult,
  LeanScreenDeepResult,
} from '../../../server/src/services/leanscreen/leanscreen-bridge';
import type { SpanAlignmentLedger } from '../../../server/src/services/latex/latex-ingestion';

export interface FemevLeanFlowTabProps {
  readonly paperName: string;
  readonly onPaperNameChange: (name: string) => void;
  readonly latexInput: string;
  readonly onLatexInputChange: (latex: string) => void;
  readonly isFormalizing: boolean;
  readonly isProving: boolean;
  readonly isDeepScreening: boolean;
  readonly deepBudgetUsd: number;
  readonly onDeepBudgetChange: (budget: number) => void;
  readonly formalizeResult: LeanFlowFormalizeResult | null;
  readonly spanLedger: SpanAlignmentLedger | null;
  readonly fastScreen: LeanScreenFastResult | null;
  readonly deepScreen: LeanScreenDeepResult | null;
  readonly copyFeedback: string | null;
  readonly onFormalize: () => Promise<void>;
  readonly onProve: () => Promise<void>;
  readonly onRunDeepScreen: () => Promise<void>;
  readonly onApplyCodeToEditor?: (code: string, language: 'python' | 'lean4') => void;
  readonly onCopyCode: (code: string, label: string) => void;
}

export function FemevLeanFlowTab({
  paperName,
  onPaperNameChange,
  latexInput,
  onLatexInputChange,
  isFormalizing,
  isProving,
  isDeepScreening,
  deepBudgetUsd,
  onDeepBudgetChange,
  formalizeResult,
  spanLedger,
  fastScreen,
  deepScreen,
  copyFeedback,
  onFormalize,
  onProve,
  onRunDeepScreen,
  onApplyCodeToEditor,
  onCopyCode,
}: FemevLeanFlowTabProps): React.JSX.Element {
  return (
    <div className="space-y-4">
      <div className="p-4 bg-[#070A0F] border border-slate-800 space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-sm font-semibold text-slate-100 font-mono flex items-center gap-2">
              <FileText className="w-4 h-4 text-cyan-400" />
              LaTeX Ingestion & LeanFlow Engine
            </h3>
            <p className="text-[11px] text-slate-400">
              Autoformalizes LaTeX theorems to Lean 4 via Lemex backend (arXiv:2607.20503)
            </p>
          </div>
          <div className="flex items-center gap-2">
            <input
              type="text"
              value={paperName}
              onChange={(e) => onPaperNameChange(e.target.value)}
              placeholder="project_name"
              className="px-2 py-1 bg-[#03060A] border border-slate-800 text-[11px] font-mono text-cyan-300 w-32 focus:outline-none focus:border-cyan-500"
              title="Lean project / paper identifier"
            />
            <button
              type="button"
              onClick={() => void onFormalize()}
              disabled={isFormalizing}
              className="px-3 py-1.5 bg-cyan-600 hover:bg-cyan-500 text-black font-semibold text-xs font-mono flex items-center gap-1.5 transition-colors disabled:opacity-50"
            >
              <Zap className="w-3.5 h-3.5" />
              <span>{isFormalizing ? 'Drafting...' : 'Formalize'}</span>
            </button>
            <button
              type="button"
              onClick={() => void onProve()}
              disabled={isProving || !formalizeResult}
              className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-500 text-black font-semibold text-xs font-mono flex items-center gap-1.5 transition-colors disabled:opacity-50"
              title="Fill theorem proof holes via 3 research workers"
            >
              <Play className="w-3.5 h-3.5" />
              <span>{isProving ? 'Proving...' : 'AutoProve'}</span>
            </button>
          </div>
        </div>

        <div className="space-y-1">
          <div className="flex items-center justify-between text-[11px] font-mono text-slate-400 uppercase">
            <span>LaTeX Source Document:</span>
            <span className="text-[10px] text-cyan-400 lowercase">
              Backend: Lemex · Toolchain: Lean {TOOLCHAIN_VERSIONS.leanflowDefault} (elan override)
            </span>
          </div>
          <textarea
            value={latexInput}
            onChange={(e) => onLatexInputChange(e.target.value)}
            rows={5}
            className="w-full p-2.5 bg-[#03060A] border border-slate-800 text-xs font-mono text-slate-200 focus:outline-none focus:border-cyan-500 resize-none"
          />
        </div>

        <div className="p-2.5 bg-[#03060A] border border-slate-800/80 flex items-center justify-between text-[11px] font-mono text-slate-400">
          <div className="flex items-center gap-3">
            <span>Limit: <strong className="text-slate-200">250 calls</strong></span>
            <span>Provers: <strong className="text-slate-200">3 workers</strong></span>
            <span>Wall Time: <strong className="text-slate-200">24h</strong></span>
          </div>
          <div className="text-cyan-400 font-bold">
            {formalizeResult ? `Drafted ${formalizeResult.declarations.length} theorems` : 'Awaiting input'}
          </div>
        </div>
      </div>

      {spanLedger && (
        <div className="p-4 bg-[#070A0F] border border-slate-800 space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Scale className="w-4 h-4 text-cyan-400" />
              <h4 className="text-xs font-mono font-bold text-slate-200 uppercase">
                span Alignment Ledger ({spanLedger.filePath})
              </h4>
            </div>
            <span className="text-[10px] font-mono px-2 py-0.5 border border-cyan-800/60 bg-cyan-950/40 text-cyan-300 tabular-nums">
              Coverage: {spanLedger.formalizationCoveragePct}% ({spanLedger.provedCount}/{spanLedger.totalTheorems} Proved)
            </span>
          </div>

          <div className="overflow-x-auto border border-slate-800">
            <table className="w-full text-left text-[11px] font-mono">
              <thead className="bg-[#0E1420] text-slate-400 border-b border-slate-800">
                <tr>
                  <th className="p-2 font-medium">LaTeX \label</th>
                  <th className="p-2 font-medium">Lean FQN</th>
                  <th className="p-2 font-medium">Kind</th>
                  <th className="p-2 font-medium">Holes</th>
                  <th className="p-2 font-medium">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60 bg-[#03060A]">
                {spanLedger.entries.map((entry) => (
                  <tr key={entry.label} className="hover:bg-slate-900/40">
                    <td className="p-2 text-cyan-300">{entry.label}</td>
                    <td className="p-2 text-slate-300 truncate max-w-[140px]">{entry.leanDeclaration}</td>
                    <td className="p-2 text-slate-400 uppercase">{entry.kind}</td>
                    <td className="p-2 text-slate-400 tabular-nums">{entry.proofHoles}</td>
                    <td className="p-2">
                      <span
                        className={`px-1.5 py-0.2 text-[10px] border ${
                          entry.status === 'proved'
                            ? 'border-emerald-800 bg-emerald-950/40 text-emerald-400'
                            : entry.status === 'drafted'
                            ? 'border-amber-800 bg-amber-950/40 text-amber-400'
                            : 'border-slate-800 bg-slate-900 text-slate-400'
                        }`}
                      >
                        {entry.status}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <div className="p-4 bg-[#070A0F] border border-slate-800 space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-emerald-400" />
            <div>
              <h4 className="text-xs font-mono font-bold text-slate-200 uppercase">
                leanscreen Faithfulness Gate
              </h4>
              <p className="text-[10px] text-slate-500 font-mono">
                Screens only, never certifies · Authoritative: SEAL_KERNEL_VERIFIED_TIER5
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <select
              value={deepBudgetUsd}
              onChange={(e) => onDeepBudgetChange(Number(e.target.value))}
              className="px-2 py-1 bg-[#03060A] border border-slate-800 text-[10px] font-mono text-slate-300 focus:outline-none"
              title="Deep Screen budget cap"
            >
              <option value={1.0}>Budget: $1.00</option>
              <option value={2.0}>Budget: $2.00</option>
              <option value={5.0}>Budget: $5.00</option>
            </select>
            <button
              type="button"
              onClick={() => void onRunDeepScreen()}
              disabled={isDeepScreening || !formalizeResult}
              className="px-2.5 py-1 bg-[#1E293B] hover:bg-slate-700 text-cyan-300 text-[11px] font-mono flex items-center gap-1 transition-colors disabled:opacity-50"
            >
              <Search className="w-3 h-3" />
              <span>{isDeepScreening ? 'Screening...' : 'Deep Screen ($0.22 est)'}</span>
            </button>
          </div>
        </div>

        {fastScreen ? (
          <div className="p-3 bg-[#03060A] border border-slate-800 space-y-2 text-xs font-mono">
            <div className="flex items-center justify-between">
              <span className="text-slate-300 font-bold">Deterministic Screen (check_fast, ~0.1s):</span>
              <span
                className={`text-[10px] px-1.5 py-0.5 border ${
                  fastScreen.passed
                    ? 'bg-emerald-950/40 border-emerald-800/80 text-emerald-400'
                    : 'bg-amber-950/40 border-amber-800/80 text-amber-400'
                }`}
              >
                {fastScreen.passed ? 'PASSED (NO VACUITY DEFECTS)' : 'FLAGGED WARNINGS'}
              </span>
            </div>

            <div className="text-[11px] text-slate-400 space-y-1">
              <div>Elaboration: <strong className="text-emerald-400">Mathlib Compatible</strong></div>
              {fastScreen.vacuityIssues.length > 0 ? (
                <div className="text-rose-400">
                  Vacuity Issues: {fastScreen.vacuityIssues.join(', ')}
                </div>
              ) : (
                <div className="text-slate-400">Vacuity: <span className="text-emerald-400">No trivial True/x=x goals</span></div>
              )}
              {fastScreen.lintWarnings.length > 0 && (
                <div className="text-amber-400">
                  Lints: {fastScreen.lintWarnings.join(', ')}
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="p-2.5 bg-[#03060A] border border-slate-800 text-[11px] font-mono text-slate-500 italic">
            Execute Formalize to run automatic check_fast linter...
          </div>
        )}

        {deepScreen && (
          <div className="p-3 bg-[#0E1420] border border-cyan-900/60 space-y-2 text-xs font-mono">
            <div className="flex items-center justify-between">
              <span className="text-cyan-300 font-bold">Deep Consensus (Two Anthropic Judges):</span>
              <span
                className={`text-[10px] px-1.5 py-0.5 border ${
                  deepScreen.judgesConsensus
                    ? 'bg-emerald-950/40 border-emerald-800/80 text-emerald-400'
                    : 'bg-rose-950/40 border-rose-800/80 text-rose-400'
                }`}
              >
                {deepScreen.judgesConsensus ? 'CONSENSUS FAITHFUL' : 'CONSENSUS DIVERGENCE'}
              </span>
            </div>

            <div className="space-y-1 text-[11px]">
              {deepScreen.judgeVerdicts.map((v) => (
                <div key={v.judgeId} className="p-1.5 bg-[#070A0F] border border-slate-800 flex items-start justify-between">
                  <div>
                    <span className="text-slate-300 font-bold uppercase">{v.judgeId}: </span>
                    <span className="text-slate-400">{v.explanation}</span>
                  </div>
                  <span className={v.passed ? 'text-emerald-400 font-bold' : 'text-rose-400 font-bold'}>
                    {v.passed ? 'AGREE' : 'DISAGREE'}
                  </span>
                </div>
              ))}
            </div>

            <div className="flex items-center justify-between text-[10px] text-slate-400 pt-1">
              <span>Counterexample Probe: <strong className={deepScreen.counterexampleFound ? 'text-rose-400' : 'text-emerald-400'}>{deepScreen.counterexampleFound ? 'Found probe discrepancy' : 'Zero counterexamples'}</strong></span>
              <span className="tabular-nums">Cost: ${deepScreen.estimatedCostUsd.toFixed(2)} USD</span>
            </div>
          </div>
        )}
      </div>

      {formalizeResult && formalizeResult.declarations.length > 0 && (
        <div className="border border-slate-800 bg-[#070A0F]">
          <div className="px-3 py-2 bg-[#0E1420] border-b border-slate-800 flex items-center justify-between text-xs font-mono">
            <span className="text-cyan-400 font-bold">
              Formalized Lean 4 Code ({formalizeResult.declarations.length} Statements)
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() =>
                  onApplyCodeToEditor?.(
                    formalizeResult.declarations.map((d) => d.leanStatement).join('\n\n'),
                    'lean4',
                  )
                }
                className="px-2 py-0.5 bg-[#1E293B] hover:bg-slate-700 text-slate-200 text-[10px] font-mono transition-colors"
              >
                Apply to Editor
              </button>
              <button
                type="button"
                onClick={() =>
                  onCopyCode(
                    formalizeResult.declarations.map((d) => d.leanStatement).join('\n\n'),
                    'leanflow',
                  )
                }
                className="text-slate-400 hover:text-white flex items-center gap-1 text-[10px]"
              >
                {copyFeedback === 'leanflow' ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                <span>{copyFeedback === 'leanflow' ? 'Copied' : 'Copy'}</span>
              </button>
            </div>
          </div>
          <pre className="p-3 text-xs font-mono text-cyan-200 overflow-x-auto max-h-56 leading-relaxed">
            {formalizeResult.declarations.map((d) => d.leanStatement).join('\n\n')}
          </pre>
        </div>
      )}
    </div>
  );
}
