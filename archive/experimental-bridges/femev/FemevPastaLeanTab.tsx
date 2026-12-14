import React from 'react';
import { Play, Copy, Code2, Check } from 'lucide-react';
import type { TwoFileWorkspaceResult } from '../../../server/src/services/pastalean/pastalean-bridge';

export interface FemevPastaLeanTabProps {
  readonly pythonInput: string;
  readonly onPythonInputChange: (val: string) => void;
  readonly isTranslating: boolean;
  readonly translationResult: TwoFileWorkspaceResult | null;
  readonly copyFeedback: string | null;
  readonly onTranslate: () => Promise<void>;
  readonly onApplyCodeToEditor?: (code: string, language: 'python' | 'lean4') => void;
  readonly onCopyCode: (code: string, label: string) => void;
}

export function FemevPastaLeanTab({
  pythonInput,
  onPythonInputChange,
  isTranslating,
  translationResult,
  copyFeedback,
  onTranslate,
  onApplyCodeToEditor,
  onCopyCode,
}: FemevPastaLeanTabProps): React.JSX.Element {
  return (
    <div className="space-y-4">
      <div className="p-4 bg-[#070A0F] border border-slate-800 space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-sm font-semibold text-slate-100 font-mono flex items-center gap-2">
              <Code2 className="w-4 h-4 text-cyan-400" />
              PastaLean Bridge (Python → Lean 4)
            </h3>
            <p className="text-[11px] text-slate-400">
              Generates dual provable/computable Lean functions with Hoare specifications
            </p>
          </div>
          <button
            type="button"
            onClick={() => void onTranslate()}
            disabled={isTranslating}
            className="px-3 py-1.5 bg-cyan-600 hover:bg-cyan-500 text-black font-semibold text-xs font-mono flex items-center gap-1.5 transition-colors disabled:opacity-50"
          >
            <Play className="w-3 h-3" />
            <span>{isTranslating ? 'Translating...' : 'Translate AST'}</span>
          </button>
        </div>

        <div className="space-y-1">
          <label htmlFor="femev-pastalean-python-input" className="text-[11px] font-mono text-slate-400 uppercase">
            Input Python 3.14 Function:
          </label>
          <textarea
            id="femev-pastalean-python-input"
            value={pythonInput}
            onChange={(e) => onPythonInputChange(e.target.value)}
            rows={4}
            className="w-full p-2.5 bg-[#03060A] border border-slate-800 text-xs font-mono text-slate-200 focus:outline-none focus:border-cyan-500 resize-none"
          />
        </div>
      </div>

      {translationResult && (
        <div className="space-y-3">
          <div className="p-3 bg-[#0B0F17] border border-slate-800 space-y-2 text-xs font-mono">
            <div className="flex items-center justify-between">
              <span className="text-slate-300 font-bold">Two-File Rule Architecture:</span>
              <span
                className={`text-[10px] px-1.5 py-0.5 border ${
                  translationResult.fidelityVerified
                    ? 'bg-emerald-950/40 border-emerald-800/80 text-emerald-400'
                    : 'bg-rose-950/40 border-rose-800/80 text-rose-400'
                }`}
              >
                {translationResult.fidelityVerified ? 'FIDELITY (; rfl) VERIFIED' : 'FIDELITY FAILED'}
              </span>
            </div>
            <p className="text-[11px] text-slate-400">
              {translationResult.fidelityDiagnostic}
            </p>
            <div className="flex items-center gap-2 pt-1">
              <button
                type="button"
                onClick={() => onApplyCodeToEditor?.(translationResult.generatedLeanCode, 'lean4')}
                className="px-2 py-1 bg-[#1E293B] hover:bg-slate-700 text-slate-200 text-[11px] font-mono transition-colors"
              >
                Apply Generated.lean to Editor
              </button>
              <button
                type="button"
                onClick={() => onApplyCodeToEditor?.(translationResult.proofsLeanCode, 'lean4')}
                className="px-2 py-1 bg-[#1E293B] hover:bg-slate-700 text-slate-200 text-[11px] font-mono transition-colors"
              >
                Apply Proofs.lean to Editor
              </button>
            </div>
          </div>

          <div className="border border-slate-800 bg-[#070A0F]">
            <div className="px-3 py-2 bg-[#0E1420] border-b border-slate-800 flex items-center justify-between text-xs font-mono">
              <span className="text-cyan-400 font-bold">Generated.lean (Dual Function Emission)</span>
              <button
                type="button"
                onClick={() => onCopyCode(translationResult.generatedLeanCode, 'gen')}
                className="text-slate-400 hover:text-white flex items-center gap-1 text-[10px]"
              >
                {copyFeedback === 'gen' ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                <span>{copyFeedback === 'gen' ? 'Copied' : 'Copy'}</span>
              </button>
            </div>
            <pre className="p-3 text-xs font-mono text-slate-200 overflow-x-auto max-h-56 leading-relaxed">
              {translationResult.generatedLeanCode}
            </pre>
          </div>

          <div className="border border-slate-800 bg-[#070A0F]">
            <div className="px-3 py-2 bg-[#0E1420] border-b border-slate-800 flex items-center justify-between text-xs font-mono">
              <span className="text-emerald-400 font-bold">Proofs.lean (Hoare Specification & Proof)</span>
              <button
                type="button"
                onClick={() => onCopyCode(translationResult.proofsLeanCode, 'proofs')}
                className="text-slate-400 hover:text-white flex items-center gap-1 text-[10px]"
              >
                {copyFeedback === 'proofs' ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                <span>{copyFeedback === 'proofs' ? 'Copied' : 'Copy'}</span>
              </button>
            </div>
            <pre className="p-3 text-xs font-mono text-emerald-200 overflow-x-auto max-h-56 leading-relaxed">
              {translationResult.proofsLeanCode}
            </pre>
          </div>
        </div>
      )}
    </div>
  );
}
