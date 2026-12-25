/**
 * ProposalLoopPanel (Phase 12, Sprint 12.2, Task PL3)
 *
 * Dedicated Femev Drawer view displaying AX-PROVER live telemetry:
 * - 4-node execution state (Proposer -> Builder -> Reviewer -> Memory)
 * - Budget consumption bars (iterations, wall time, cost USD)
 * - Structured Lab Notebook lessons from RetrievalMemory
 * - Stop / Run triggers with epistemic safeguards
 */

import React, { useState, useRef } from 'react';
import { authorizedFetch } from '../../services/auth/api-client';
import { settingsStore } from '../../services/settings/settings-store';
import { API_ENDPOINTS } from '../../../shared/config/api-endpoints';
import {
  type ProposalLoopApiResponse,
  type ProposalLoopLesson,
  ProposalLoopBudgetGauges,
  ProposalLoopHeader,
  ProposalLoopInputs,
  ProposalLoopLessonsList,
  ProposalLoopNodePipeline,
  buildProposalLoopNodes,
} from './ProposalLoopPanelParts';

export function ProposalLoopPanel(): React.JSX.Element {
  const [declarationId, setDeclarationId] = useState('add_comm_polyglot');
  const [goal, setGoal] = useState('theorem add_comm_polyglot (n m : Nat) : n + m = m + n');
  const [isRunning, setIsRunning] = useState(false);
  const [iterations, setIterations] = useState(0);
  const [costUsd, setCostUsd] = useState(0);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [proved, setProved] = useState(false);
  const [terminationReason, setTerminationReason] = useState<string>('IDLE');
  const [statusError, setStatusError] = useState<string | null>(null);
  const [featureDisabled, setFeatureDisabled] = useState(false);
  const [lessons, setLessons] = useState<readonly ProposalLoopLesson[]>([]);
  const [candidateProof, setCandidateProof] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);

  const nodes = buildProposalLoopNodes({
    isRunning,
    iterations,
    proved,
    terminationReason,
    lessonCount: lessons.length,
  });

  const handleStartLoop = async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setIsRunning(true);
    setStatusError(null);
    setFeatureDisabled(false);
    setProved(false);
    setTerminationReason('LOOP_RUNNING');

    const startedAt = Date.now();
    try {
      const res = await authorizedFetch(API_ENDPOINTS.proof.proposalLoop, {
        method: 'POST',
        signal: controller.signal,
        body: JSON.stringify({ declarationId: declarationId.trim(), goal: goal.trim() }),
      });

      const data = (await res.json()) as ProposalLoopApiResponse;
      if (!res.ok) {
        if (res.status === 503 && data.title === 'FEATURE_DISABLED') {
          setFeatureDisabled(true);
        }
        setStatusError(data.detail || `HTTP ${res.status}`);
        setTerminationReason(data.title || 'ERROR');
        return;
      }

      setProved(Boolean(data.proved));
      setIterations(data.totalIterations ?? 1);
      setCostUsd(data.totalCostUsd ?? 0);
      setElapsedSec(Math.max(1, Math.round((data.totalTimeMs ?? Date.now() - startedAt) / 1000)));
      setTerminationReason(data.terminationReason ?? (data.proved ? 'PROVED' : 'BUDGET_EXHAUSTED'));
      setLessons(Array.isArray(data.lessons) ? data.lessons : []);
      setCandidateProof(data.candidateProof ?? null);
    } catch (err: unknown) {
      if ((err as { name?: string })?.name === 'AbortError') {
        setTerminationReason('ABORTED');
      } else {
        setStatusError(err instanceof Error ? err.message : String(err));
        setTerminationReason('ERROR');
      }
    } finally {
      setIsRunning(false);
    }
  };

  const handleStopLoop = () => {
    abortRef.current?.abort();
    setIsRunning(false);
  };

  return (
    <div className="flex flex-col h-full p-4 space-y-4 text-xs text-slate-200 font-sans">
      <ProposalLoopHeader
        proved={proved}
        isRunning={isRunning}
        terminationReason={terminationReason}
        onStart={() => void handleStartLoop()}
        onStop={handleStopLoop}
      />

      <ProposalLoopInputs
        declarationId={declarationId}
        goal={goal}
        onDeclarationIdChange={setDeclarationId}
        onGoalChange={setGoal}
      />

      {statusError && (
        <div
          role="alert"
          className="p-3 rounded border border-amber-800/70 bg-amber-950/30 text-amber-200 flex items-center justify-between gap-3"
        >
          <span>{statusError}</span>
          {featureDisabled && (
            <button
              type="button"
              onClick={() => settingsStore.openModal('flags')}
              className="px-3 py-1.5 min-h-[36px] rounded bg-blue-600 hover:bg-blue-500 text-white font-medium shrink-0"
            >
              Apri Feature Flags
            </button>
          )}
        </div>
      )}

      <ProposalLoopBudgetGauges
        iterations={iterations}
        elapsedSec={elapsedSec}
        costUsd={costUsd}
      />

      <ProposalLoopNodePipeline nodes={nodes} />

      {candidateProof && (
        <pre className="p-3 rounded border border-slate-800 bg-slate-950 font-mono text-[11px] text-emerald-300 overflow-x-auto">
          {candidateProof}
        </pre>
      )}

      <ProposalLoopLessonsList lessons={lessons} />

      <div className="p-2.5 rounded bg-blue-950/20 border border-blue-900/40 text-[11px] text-blue-300">
        <span className="font-semibold">Epistemic Rule:</span> Proposal Loop generates candidate proofs; only kernel verification via{' '}
        <code className="font-mono text-blue-200">SEAL_KERNEL_VERIFIED_TIER5</code> provides formal certification.
      </div>
    </div>
  );
}
