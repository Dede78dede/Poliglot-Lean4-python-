/**
 * Extracted sub-components for `AxlePanel`.
 */

import React from 'react';
import { Play, RotateCw, Lock, AlertTriangle } from 'lucide-react';
import type {
  AxleDisproveResult,
  AxleExtractStatesResult,
  AxleSimplifyResult,
} from '../../../../shared/types/proof-automation';
import type { AxleOperation } from './AxlePanel';

export function AxleConsentBanner({
  axleConsent,
  onToggleConsent,
}: {
  readonly axleConsent: boolean;
  readonly onToggleConsent: () => void;
}): React.JSX.Element {
  return (
    <div
      className={`p-3 rounded border flex items-center justify-between ${
        axleConsent
          ? 'bg-emerald-950/30 border-emerald-800/60 text-emerald-300'
          : 'bg-amber-950/30 border-amber-800/60 text-amber-300'
      }`}
    >
      <div className="flex items-center gap-2">
        <Lock className="w-4 h-4 flex-shrink-0" />
        <span>
          {axleConsent
            ? 'Cloud Data Transmission Consent: GRANTED'
            : 'Cloud Data Transmission Consent: REQUIRED'}
        </span>
      </div>
      <button
        type="button"
        onClick={onToggleConsent}
        className="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs border border-slate-700 transition-colors"
      >
        {axleConsent ? 'Revoke Consent' : 'Grant Consent'}
      </button>
    </div>
  );
}

export function AxleOperationSelector({
  axleOperation,
  onSelectOperation,
}: {
  readonly axleOperation: AxleOperation;
  readonly onSelectOperation: (op: AxleOperation) => void;
}): React.JSX.Element {
  const labels: Readonly<Record<AxleOperation, string>> = {
    disprove: 'disprove',
    extract: 'Extract States',
    simplify: 'Simplify Proof',
  };

  return (
    <div className="flex border border-slate-800 rounded bg-[#0a0d14] p-1 gap-1">
      {(['disprove', 'extract', 'simplify'] as const).map((op) => (
        <button
          key={op}
          type="button"
          onClick={() => onSelectOperation(op)}
          className={`flex-1 py-1.5 rounded text-center font-medium capitalize transition-colors ${
            axleOperation === op
              ? 'bg-cyan-950 text-cyan-300 border border-cyan-800'
              : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          {labels[op]}
        </button>
      ))}
    </div>
  );
}

export function AxleOperationForm({
  axleOperation,
  disproveStatement,
  isAxleRunning,
  onChangeDisproveStatement,
  onRun,
}: {
  readonly axleOperation: AxleOperation;
  readonly disproveStatement: string;
  readonly isAxleRunning: boolean;
  readonly onChangeDisproveStatement: (value: string) => void;
  readonly onRun: () => void;
}): React.JSX.Element {
  return (
    <div className="bg-[#0e1420] p-4 rounded border border-slate-800 space-y-3">
      {axleOperation === 'disprove' && (
        <div className="space-y-2">
          <label
            htmlFor="axle-disprove-conjecture"
            className="font-semibold text-slate-300 uppercase tracking-wide"
          >
            Conjecture / Statement to Disprove
          </label>
          <input
            id="axle-disprove-conjecture"
            type="text"
            value={disproveStatement}
            onChange={(e) => onChangeDisproveStatement(e.target.value)}
            className="w-full bg-[#07090e] border border-slate-700 rounded p-2 font-mono text-xs text-cyan-300"
            placeholder="e.g. 1 = 2 or ∀ n, Nat.Prime n"
          />
        </div>
      )}

      {axleOperation === 'extract' && (
        <div className="space-y-1 text-slate-400 text-xs">
          Extracts declaration-granularity proof state checkpoints for every line of active buffer.
        </div>
      )}

      {axleOperation === 'simplify' && (
        <div className="space-y-1 text-slate-400 text-xs">
          Analyzes proof term with AST minimization heuristics to eliminate redundant tactic applications.
        </div>
      )}

      <div className="flex justify-end pt-2">
        <button
          type="button"
          onClick={onRun}
          disabled={isAxleRunning}
          className="flex items-center gap-1.5 px-4 py-1.5 rounded bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 text-white font-medium text-xs transition-colors"
        >
          {isAxleRunning ? (
            <RotateCw className="w-3.5 h-3.5 animate-spin" />
          ) : (
            <Play className="w-3.5 h-3.5" />
          )}
          {isAxleRunning ? 'Executing...' : 'Run AXLE Metaprogramming'}
        </button>
      </div>
    </div>
  );
}

export function AxleErrorAlert({ message }: { readonly message: string }): React.JSX.Element {
  return (
    <div className="p-3 bg-red-950/40 border border-red-800/60 rounded text-red-300 flex items-start gap-2">
      <AlertTriangle className="w-4 h-4 mt-0.5 flex-shrink-0" />
      <div className="font-mono text-[11px]">{message}</div>
    </div>
  );
}

export function AxleDisproveOutcome({
  result,
}: {
  readonly result: AxleDisproveResult;
}): React.JSX.Element {
  return (
    <div className="bg-[#0e1420] p-4 rounded border border-slate-800 space-y-2.5">
      <div className="flex items-center justify-between">
        <span className="font-semibold text-slate-200">Disprove Outcome</span>
        <span className="font-mono text-slate-400">{result.timeMs}ms</span>
      </div>
      <div
        className={`p-2.5 rounded font-mono text-xs ${
          result.hasCounterexample
            ? 'bg-red-950/40 text-red-300 border border-red-800'
            : 'bg-emerald-950/40 text-emerald-300 border border-emerald-800'
        }`}
      >
        {result.hasCounterexample ? 'Counterexample Identified' : 'No Counterexample Found'}
      </div>
      {result.counterexample && (
        <div className="text-slate-300 font-mono text-xs">{result.counterexample}</div>
      )}
      {result.negationProof && (
        <pre className="p-2.5 bg-[#07090e] border border-slate-800 rounded font-mono text-xs text-cyan-300 overflow-x-auto">
          {result.negationProof}
        </pre>
      )}
    </div>
  );
}

export function AxleExtractStatesOutcome({
  result,
}: {
  readonly result: AxleExtractStatesResult;
}): React.JSX.Element {
  return (
    <div className="bg-[#0e1420] p-4 rounded border border-slate-800 space-y-2">
      <div className="flex items-center justify-between">
        <span className="font-semibold text-slate-200">Line-by-Line Proof States</span>
        <span className="font-mono text-slate-400">{result.totalLines} lines</span>
      </div>
      <div className="max-h-60 overflow-y-auto space-y-1.5 font-mono text-[11px]">
        {result.perLineStates.map((s, idx) => (
          <div key={idx} className="p-2 bg-[#07090e] border border-slate-800 rounded flex gap-2">
            <span className="text-slate-500 w-6">L{s.line}</span>
            <div className="flex-1">
              <div className="text-slate-300">{s.codeLine}</div>
              <div className="text-cyan-400 text-[10px] mt-0.5">{s.state}</div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

export function AxleSimplifyOutcome({
  result,
  onApplyCode,
}: {
  readonly result: AxleSimplifyResult;
  readonly onApplyCode: (newCode: string) => void;
}): React.JSX.Element {
  return (
    <div className="bg-[#0e1420] p-4 rounded border border-slate-800 space-y-2.5">
      <div className="flex items-center justify-between">
        <span className="font-semibold text-slate-200">Simplified Proof</span>
        <span className="font-mono text-slate-400">
          -{result.tacticsRemoved} tactics ({result.originalLength}b → {result.simplifiedLength}b)
        </span>
      </div>
      <pre className="p-2.5 bg-[#07090e] border border-slate-800 rounded font-mono text-xs text-cyan-300 overflow-x-auto">
        {result.simplifiedCode}
      </pre>
      <div className="flex justify-end">
        <button
          type="button"
          onClick={() => onApplyCode(result.simplifiedCode)}
          className="px-3 py-1 bg-cyan-600 hover:bg-cyan-500 text-white rounded font-medium text-xs transition-colors"
        >
          Apply Simplified Code
        </button>
      </div>
    </div>
  );
}
