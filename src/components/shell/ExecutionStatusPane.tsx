import React from 'react';
import { Badge } from '../../shared/ui/badge';
import {
  LANGUAGES,
  EXECUTION_STATUS,
  KEYBOARD_SHORTCUTS,
  type SupportedLanguage,
} from '../../constants/navigation';
import { EPISTEMIC_BADGES } from '../../../shared/types/verification-ui';
import type { ExecutionState } from '../../types/execution';
import type { UsePyodideReturn } from '../../hooks/usePyodide';

export interface ExecutionStatusPaneProps {
  readonly currentLanguage: SupportedLanguage;
  readonly executionState: ExecutionState;
  readonly pyodide: UsePyodideReturn;
  readonly isCancellingPython: boolean;
  readonly onCancelPython: () => void;
  readonly onOpenAuthModal: () => void;
}

function resolvePyodideStatusColor(status: UsePyodideReturn['status']): string {
  if (status === 'ready') return 'text-emerald-400';
  if (status === 'error') return 'text-rose-400';
  return 'text-amber-300';
}

function resolveRunningMessage(
  isPython: boolean,
  isCancellingPython: boolean,
  canInterruptCooperatively: boolean,
): string {
  if (!isPython) return 'Executing Lean kernel verifier and tactic evaluation...';
  if (!isCancellingPython) return 'Executing Python script in Pyodide WASM worker...';
  return canInterruptCooperatively
    ? 'Sending cooperative SIGINT to Pyodide WASM worker...'
    : 'Terminating Pyodide WASM worker...';
}

function renderCompletionBadge(executionState: ExecutionState): React.JSX.Element | null {
  if (executionState.kind === EXECUTION_STATUS.FAILED) {
    return <Badge variant="error">EXECUTION FAILED</Badge>;
  }
  if (executionState.kind !== EXECUTION_STATUS.COMPLETED) return null;

  if (executionState.language === LANGUAGES.PYTHON) {
    return <Badge variant="verified">PYTHON WASM PASSED</Badge>;
  }
  const { result } = executionState;
  if (result.executionLevel === 'preflight_blocked') {
    return <Badge variant="error">PREFLIGHT BLOCKED (NO ENGINES RUN)</Badge>;
  }
  if (
    result.executionLevel === 'consensus_certified' &&
    result.verified === true &&
    result.certification === 'SEAL_KERNEL_VERIFIED_TIER5'
  ) {
    return <Badge variant="verified">CONSENSUS CERTIFIED (TIER-5)</Badge>;
  }
  if (result.executionLevel === 'consensus_rejected') {
    return <Badge variant="error">CONSENSUS REJECTED</Badge>;
  }
  if (result.executionLevel === 'consensus_unconfirmed') {
    return <Badge variant="warning">CONSENSUS UNCONFIRMED (NOT CERTIFIED)</Badge>;
  }
  if (result.simulated) {
    return <Badge variant="warning">{EPISTEMIC_BADGES.SIMULATED_NON_CERTIFYING}</Badge>;
  }
  if (result.status === 'success' && result.exitCode === 0) {
    return <Badge variant="warning">KIMINA PASSED (SINGLE ENGINE — CONSENSUS REQUIRED)</Badge>;
  }
  return <Badge variant="error">{EPISTEMIC_BADGES.UNVERIFIED}</Badge>;
}

function PyodidePostureControls({
  pyodide,
  isRunningPython,
  isCancellingPython,
  onCancelPython,
}: {
  pyodide: UsePyodideReturn;
  isRunningPython: boolean;
  isCancellingPython: boolean;
  onCancelPython: () => void;
}): React.JSX.Element {
  const cancelLabel = isCancellingPython
    ? 'Cancelling...'
    : pyodide.canInterruptCooperatively
      ? 'Interrupt (SIGINT)'
      : 'Cancel';

  return (
    <div className="flex items-center gap-2 text-[11px] font-mono" data-testid="pyodide-posture">
      <span className={resolvePyodideStatusColor(pyodide.status)}>Pyodide: {pyodide.status}</span>
      <span className="text-slate-600" aria-hidden="true">·</span>
      <span
        className={pyodide.canInterruptCooperatively ? 'text-cyan-300' : 'text-slate-400'}
        title={
          pyodide.canInterruptCooperatively
            ? 'SharedArrayBuffer cooperative SIGINT enabled'
            : 'Cross-origin isolation inactive; cancellation resets worker'
        }
      >
        {pyodide.canInterruptCooperatively ? 'SIGINT Ready' : 'Worker Reset Cancel'}
      </span>
      <span className="text-slate-600 hidden sm:inline" aria-hidden="true">·</span>
      <span
        className="text-slate-400 hidden sm:inline"
        title={
          pyodide.verifiedSha256
            ? `WASM digest verified (${pyodide.cacheSource ?? 'opfs'})`
            : 'OPFS SHA-256 verification active'
        }
      >
        {pyodide.verifiedSha256
          ? `OPFS SHA-256 (${pyodide.cacheSource ?? 'verified'})`
          : 'OPFS SHA-256'}
      </span>
      {isRunningPython && (
        <button
          type="button"
          onClick={onCancelPython}
          disabled={isCancellingPython}
          aria-label="Cancel Python Execution"
          className="min-h-[32px] px-2.5 py-1 rounded bg-rose-600 hover:bg-rose-500 disabled:opacity-60 text-white font-sans text-[11px] font-medium whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400 touch-manipulation"
        >
          {cancelLabel}
        </button>
      )}
      <button
        type="button"
        onClick={() => pyodide.resetWorker()}
        className="min-h-[32px] px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-[10px] whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 touch-manipulation"
      >
        Reset Worker
      </button>
    </div>
  );
}

function ExecutionOutputBody({
  isPython,
  executionState,
  runningMessage,
  isRunningPython,
  isCancellingPython,
  onCancelPython,
  onOpenAuthModal,
}: {
  isPython: boolean;
  executionState: ExecutionState;
  runningMessage: string;
  isRunningPython: boolean;
  isCancellingPython: boolean;
  onCancelPython: () => void;
  onOpenAuthModal: () => void;
}): React.JSX.Element {
  return (
    <div className="flex-1 p-3 sm:p-4 overflow-auto font-mono text-xs space-y-3 touch-pan-y select-text">
      {executionState.kind === EXECUTION_STATUS.IDLE && (
        <div className="text-slate-500">
          {isPython
            ? `Press "Run Python" or use ${KEYBOARD_SHORTCUTS.VERIFY} to execute in local Pyodide WASM worker.`
            : `Press "Verify Proof" or use ${KEYBOARD_SHORTCUTS.VERIFY} to execute formal verification.`}
        </div>
      )}

      {executionState.kind === EXECUTION_STATUS.RUNNING && (
        <div className="flex items-center justify-between gap-3 text-blue-400">
          <div className="flex items-center gap-2 min-w-0">
            <span className="animate-spin shrink-0">◷</span>
            <span className="truncate">{runningMessage}</span>
          </div>
          {isRunningPython && (
            <button
              type="button"
              onClick={onCancelPython}
              disabled={isCancellingPython}
              className="min-h-[36px] px-3 py-1 rounded bg-rose-950/70 hover:bg-rose-900/80 disabled:opacity-60 text-rose-200 border border-rose-700/70 text-[11px] font-sans font-medium whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400 touch-manipulation"
            >
              {isCancellingPython ? 'Cancelling...' : 'Cancel Run'}
            </button>
          )}
        </div>
      )}

      {executionState.kind === EXECUTION_STATUS.COMPLETED && (
        <div className="space-y-2">
          {executionState.result.simulated && (
            <div
              role="alert"
              aria-live="polite"
              className="text-amber-400 bg-amber-950/40 p-3 rounded border border-amber-800 text-[11px]"
            >
              <span className="font-semibold">[NOTICE]</span> Execution completed in simulation fallback mode. This result is not verified by a Lean kernel.
            </div>
          )}
          <div className="text-slate-300 bg-slate-900 p-3 rounded border border-slate-800 whitespace-pre-wrap text-[11px] sm:text-xs">
            {executionState.result.stdout || executionState.result.stderr || 'No output.'}
          </div>
          <div className="text-[11px] text-slate-500 tabular-nums">
            Execution time: {executionState.result.durationMs}ms · Exit code: {executionState.result.exitCode}
          </div>
        </div>
      )}

      {executionState.kind === EXECUTION_STATUS.FAILED && (
        <div
          role="alert"
          aria-live="assertive"
          className="text-rose-400 bg-rose-950/40 p-3 rounded border border-rose-800 space-y-2"
        >
          <div className="font-semibold text-xs">[ERROR] {executionState.error.code}</div>
          <div className="text-[11px] text-rose-200">{executionState.error.message}</div>
          {(executionState.error.details.reason === 'AUTH_REQUIRED' ||
            executionState.error.details.reason === 'FORBIDDEN_ROLE') && (
            <button
              type="button"
              onClick={onOpenAuthModal}
              className="px-2.5 py-1 rounded bg-blue-600 hover:bg-blue-500 text-white text-[11px] font-sans font-medium"
            >
              Apri Login / Cambia Ruolo
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export function ExecutionStatusPane({
  currentLanguage,
  executionState,
  pyodide,
  isCancellingPython,
  onCancelPython,
  onOpenAuthModal,
}: ExecutionStatusPaneProps): React.JSX.Element {
  const isPython = currentLanguage === LANGUAGES.PYTHON;
  const isRunningPython =
    executionState.kind === EXECUTION_STATUS.RUNNING &&
    executionState.language === LANGUAGES.PYTHON &&
    Boolean(pyodide.cancelExecution);
  const runningMessage = resolveRunningMessage(
    isPython,
    isCancellingPython,
    Boolean(pyodide.canInterruptCooperatively),
  );

  return (
    <div className="flex flex-col h-full min-h-0 min-w-0 bg-slate-900/30 overflow-hidden">
      <div className="flex items-center justify-between px-3 sm:px-4 py-2 border-b border-slate-800 text-xs text-slate-400 bg-slate-900/40 gap-2">
        <span className="truncate">
          {isPython ? 'Python 3.14 (Pyodide WASM) Output' : 'Lean 4 Infoview & Diagnostics'}
        </span>

        <div className="flex items-center gap-2 shrink-0">
          {isPython && (
            <PyodidePostureControls
              pyodide={pyodide}
              isRunningPython={isRunningPython}
              isCancellingPython={isCancellingPython}
              onCancelPython={onCancelPython}
            />
          )}
          {renderCompletionBadge(executionState)}
        </div>
      </div>

      <ExecutionOutputBody
        isPython={isPython}
        executionState={executionState}
        runningMessage={runningMessage}
        isRunningPython={isRunningPython}
        isCancellingPython={isCancellingPython}
        onCancelPython={onCancelPython}
        onOpenAuthModal={onOpenAuthModal}
      />
    </div>
  );
}
