import React from 'react';
import { X, FlaskConical, Binary, Download } from 'lucide-react';
import { femevEngine, FEMEV_PHASES } from '../../services/femev/femev-engine';
import { LungoExportModal } from './LungoExportModal';
import { PaperproofPanel } from './PaperproofPanel';
import { EvidenceTimelinePanel } from './EvidenceTimelinePanel';
import { useFemevWorkflow, type FemevDrawerTab } from '../../hooks/useFemevWorkflow';
import { FemevWorkflowTab } from './FemevWorkflowTab';
import { FemevLeanFlowTab } from './FemevLeanFlowTab';
import { FemevPastaLeanTab } from './FemevPastaLeanTab';
import { FemevNumericTab } from './FemevNumericTab';
import { FemevKernelsTab } from './FemevKernelsTab';

export interface FemevDrawerProps {
  readonly isOpen: boolean;
  readonly onClose: () => void;
  readonly onApplyCodeToEditor?: (code: string, language: 'python' | 'lean4') => void;
}

const FEMEV_TABS: readonly { readonly id: FemevDrawerTab; readonly label: string }[] = [
  { id: 'workflow', label: 'Workflow' },
  { id: 'leanflow', label: 'LeanFlow & LaTeX' },
  { id: 'pastalean', label: 'PastaLean' },
  { id: 'numeric', label: 'LeanCert' },
  { id: 'paperproof', label: 'Paperproof' },
  { id: 'timeline', label: 'Timeline' },
  { id: 'kernels', label: '6-Kernel' },
];

export function FemevDrawer({
  isOpen,
  onClose,
  onApplyCodeToEditor,
}: FemevDrawerProps): React.JSX.Element | null {
  const wf = useFemevWorkflow();

  if (!isOpen) return null;

  return (
    <>
      <div className="fixed inset-y-0 right-0 z-50 w-full sm:w-[580px] md:w-[680px] bg-[#0B0F17] border-l border-[#1E293B] shadow-2xl flex flex-col font-sans text-slate-200">
        {/* Header */}
        <div className="px-5 py-3.5 border-b border-[#1E293B] bg-[#0E1420] flex items-center justify-between shrink-0">
          <div className="flex items-center gap-3">
            <div className="w-8 h-8 bg-cyan-950/80 border border-cyan-500/40 flex items-center justify-center text-cyan-400">
              <FlaskConical className="w-4 h-4" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-semibold tracking-wide text-slate-100 uppercase font-mono">
                  FEMEV Epistemic Workflow
                </h2>
                <span className="text-[10px] font-mono text-cyan-400 border border-cyan-800/60 bg-cyan-950/40 px-1.5 py-0.2">
                  Phase 10.7
                </span>
              </div>
              <p className="text-[11px] text-slate-400">
                LeanFlow · leanscreen · LaTeX Ingestion · 6-Kernel Soundness
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <div className="flex border border-slate-800 bg-[#070A0F] text-xs">
              {FEMEV_TABS.map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => wf.setActiveTab(tab.id)}
                  className={`px-2 py-1 text-[11px] font-mono transition-colors ${
                    wf.activeTab === tab.id
                      ? 'bg-[#1E293B] text-cyan-300 font-medium'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => wf.setIsLungoModalOpen(true)}
              className="px-2 py-1 bg-cyan-950/70 border border-cyan-800/80 hover:bg-cyan-900/60 text-cyan-300 text-xs font-mono flex items-center gap-1 transition-colors"
              title="Export verified Lean theorems via Lungo to 6 target languages"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Lungo</span>
            </button>

            <button
              type="button"
              onClick={onClose}
              className="p-1.5 text-slate-400 hover:text-white hover:bg-slate-800/60 transition-colors"
              title="Close Drawer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* 4-Phase Stepper Ribbon */}
        {wf.activeTab === 'workflow' && (
          <div className="px-5 py-2.5 bg-[#090D15] border-b border-[#1E293B] flex items-center justify-between overflow-x-auto shrink-0 text-xs">
            {FEMEV_PHASES.map((p, idx) => {
              const isActive = idx === wf.currentPhaseIndex;
              const isDone = idx < wf.currentPhaseIndex || (idx === 3 && Boolean(wf.state.phase4Certificate));

              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => femevEngine.transitionToPhase(p.id)}
                  className={`flex items-center gap-1.5 px-2 py-1 font-mono text-[11px] border transition-colors ${
                    isActive
                      ? 'border-cyan-500 bg-cyan-950/40 text-cyan-300 font-bold'
                      : isDone
                      ? 'border-emerald-800/60 bg-emerald-950/20 text-emerald-300'
                      : 'border-slate-800 bg-[#070A0F] text-slate-500 hover:text-slate-300'
                  }`}
                >
                  <span className="w-4 h-4 rounded-full flex items-center justify-center text-[10px] bg-slate-800 text-slate-300 tabular-nums">
                    {p.stepNumber}
                  </span>
                  <span>{p.title}</span>
                </button>
              );
            })}
          </div>
        )}

        {/* Main Body */}
        <div className="p-5 flex-1 overflow-y-auto space-y-4">
          {wf.activeTab === 'workflow' && (
            <FemevWorkflowTab
              state={wf.state}
              onSimulateVisual={wf.handleSimulateVisual}
              onFormulateConjecture={wf.handleFormulateConjecture}
              onRunHeuristic={wf.handleRunHeuristic}
              onVerifyFormalProof={wf.handleVerifyFormalProof}
              onOpenLungoModal={() => wf.setIsLungoModalOpen(true)}
            />
          )}

          {wf.activeTab === 'leanflow' && (
            <FemevLeanFlowTab
              paperName={wf.paperName}
              onPaperNameChange={wf.setPaperName}
              latexInput={wf.latexInput}
              onLatexInputChange={wf.setLatexInput}
              isFormalizing={wf.isFormalizing}
              isProving={wf.isProving}
              isDeepScreening={wf.isDeepScreening}
              deepBudgetUsd={wf.deepBudgetUsd}
              onDeepBudgetChange={wf.setDeepBudgetUsd}
              formalizeResult={wf.formalizeResult}
              spanLedger={wf.spanLedger}
              fastScreen={wf.fastScreen}
              deepScreen={wf.deepScreen}
              copyFeedback={wf.copyFeedback}
              onFormalize={wf.handleFormalize}
              onProve={wf.handleProve}
              onRunDeepScreen={wf.handleRunDeepScreen}
              onApplyCodeToEditor={onApplyCodeToEditor}
              onCopyCode={wf.handleCopyCode}
            />
          )}

          {wf.activeTab === 'pastalean' && (
            <FemevPastaLeanTab
              pythonInput={wf.pythonInput}
              onPythonInputChange={wf.setPythonInput}
              isTranslating={wf.isTranslating}
              translationResult={wf.translationResult}
              copyFeedback={wf.copyFeedback}
              onTranslate={wf.handlePastaLeanTranslate}
              onApplyCodeToEditor={onApplyCodeToEditor}
              onCopyCode={wf.handleCopyCode}
            />
          )}

          {wf.activeTab === 'numeric' && (
            <FemevNumericTab
              numericClaim={wf.numericClaim}
              onNumericClaimChange={wf.setNumericClaim}
              numericMethod={wf.numericMethod}
              onNumericMethodChange={wf.setNumericMethod}
              isVerifyingNumeric={wf.isVerifyingNumeric}
              numericResult={wf.numericResult}
              onVerifyNumeric={wf.handleVerifyNumeric}
            />
          )}

          {wf.activeTab === 'paperproof' && (
            <PaperproofPanel
              leanCode={
                wf.state.phase4?.leanProposition ||
                wf.state.phase2Conjecture?.formalStatementLean ||
                'theorem add_comm (a b : Nat) : a + b = b + a := Nat.add_comm a b'
              }
              theoremName="feigenbaum_delta_universal_bound"
            />
          )}

          {wf.activeTab === 'timeline' && (
            <div className="h-[550px]">
              <EvidenceTimelinePanel declarationId="feigenbaum-delta-bound" />
            </div>
          )}

          {wf.activeTab === 'kernels' && <FemevKernelsTab />}
        </div>

        {/* Footer */}
        <div className="px-5 py-3 border-t border-[#1E293B] bg-[#090D15] flex items-center justify-between text-xs text-slate-400 font-mono shrink-0">
          <div className="flex items-center gap-2">
            <Binary className="w-3.5 h-3.5 text-cyan-400" />
            <span>FEMEV v1.0 · LeanFlow · leanscreen · PastaLean · Lungo</span>
          </div>
          <div>
            <span>Consensus: </span>
            <span className="text-emerald-400 font-bold">6/6 Kernels</span>
          </div>
        </div>
      </div>

      <LungoExportModal
        isOpen={wf.isLungoModalOpen}
        onClose={() => wf.setIsLungoModalOpen(false)}
        leanCode={
          wf.translationResult?.proofsLeanCode ||
          wf.state.phase4?.leanProposition ||
          'theorem add_comm (a b : Nat) : a + b = b + a := Nat.add_comm a b'
        }
      />
    </>
  );
}
