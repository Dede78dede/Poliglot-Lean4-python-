/**
 * ProposalLoopPanel Presentational Subcomponents & Helpers
 *
 * Extracted from ProposalLoopPanel.tsx to keep loop execution state and UI
 * rendering cleanly separated.
 */

import React from 'react';
import { Button } from '../../shared/ui/button';
import { Badge } from '../../shared/ui/badge';

export interface NodeStatus {
  readonly name: 'Proposer' | 'Builder' | 'Reviewer' | 'Memory';
  readonly status: 'idle' | 'running' | 'success' | 'failure';
  readonly summary: string;
}

export interface ProposalLoopLesson {
  readonly id?: string;
  readonly iteration: number;
  readonly errorClass: string;
  readonly lesson: string;
}

export interface ProposalLoopApiResponse {
  readonly proved?: boolean;
  readonly terminationReason?: string;
  readonly totalIterations?: number;
  readonly totalCostUsd?: number;
  readonly totalTimeMs?: number;
  readonly lessons?: readonly ProposalLoopLesson[];
  readonly candidateProof?: string;
  readonly error?: string;
  readonly detail?: string;
  readonly title?: string;
}

const NODE_BADGE_VARIANT: Record<NodeStatus['status'], 'verified' | 'error' | 'warning' | 'neutral'> = {
  success: 'verified',
  failure: 'error',
  running: 'warning',
  idle: 'neutral',
};

export function buildProposalLoopNodes(params: {
  readonly isRunning: boolean;
  readonly iterations: number;
  readonly proved: boolean;
  readonly terminationReason: string;
  readonly lessonCount: number;
}): NodeStatus[] {
  const { isRunning, iterations, proved, terminationReason, lessonCount } = params;
  const baseStatus: NodeStatus['status'] = isRunning
    ? 'running'
    : iterations > 0
      ? 'success'
      : 'idle';
  const reviewerStatus: NodeStatus['status'] = isRunning
    ? 'running'
    : proved
      ? 'success'
      : iterations > 0
        ? 'failure'
        : 'idle';
  const reviewerSummary = proved
    ? 'Goal closed cleanly without sorry or native_decide'
    : iterations > 0
      ? `Termination: ${terminationReason}`
      : 'Awaiting proposal execution telemetry';

  return [
    {
      name: 'Proposer',
      status: baseStatus,
      summary: 'K=1 bounded sampling with targeted compiler guidance (APOLLO)',
    },
    {
      name: 'Builder',
      status: baseStatus,
      summary: 'Concurrent Lean compiler evaluation on candidate proof AST',
    },
    {
      name: 'Reviewer',
      status: reviewerStatus,
      summary: reviewerSummary,
    },
    {
      name: 'Memory',
      status: isRunning ? 'running' : lessonCount > 0 ? 'success' : 'idle',
      summary: 'Lessons indexed in RetrievalMemory lab notebook',
    },
  ];
}

export function ProposalLoopHeader({
  proved,
  isRunning,
  terminationReason,
  onStart,
  onStop,
}: {
  readonly proved: boolean;
  readonly isRunning: boolean;
  readonly terminationReason: string;
  readonly onStart: () => void;
  readonly onStop: () => void;
}): React.JSX.Element {
  const badgeVariant = proved ? 'verified' : isRunning ? 'warning' : 'neutral';
  const badgeLabel = proved
    ? 'CANDIDATE_CLOSED'
    : isRunning
      ? 'LOOP_RUNNING'
      : terminationReason;

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-3">
      <div>
        <div className="flex items-center gap-2">
          <span className="font-semibold text-sm text-slate-100">
            AX-PROVER Proposal Loop
          </span>
          <Badge variant={badgeVariant}>{badgeLabel}</Badge>
        </div>
        <p className="text-[11px] text-slate-400 mt-0.5">
          Bounded 4-node proof synthesis loop wired to{' '}
          <code className="font-mono">/api/v1/proof/proposal-loop</code>.
        </p>
      </div>

      <div className="flex items-center gap-2">
        {isRunning ? (
          <Button variant="danger" size="sm" onClick={onStop} className="min-h-[44px]">
            Stop Loop
          </Button>
        ) : (
          <Button variant="primary" size="sm" onClick={onStart} className="min-h-[44px]">
            Run Proposal Loop
          </Button>
        )}
      </div>
    </div>
  );
}

export function ProposalLoopInputs({
  declarationId,
  goal,
  onDeclarationIdChange,
  onGoalChange,
}: {
  readonly declarationId: string;
  readonly goal: string;
  readonly onDeclarationIdChange: (value: string) => void;
  readonly onGoalChange: (value: string) => void;
}): React.JSX.Element {
  return (
    <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
      <label className="space-y-1">
        <span className="text-[11px] text-slate-400">Declaration ID</span>
        <input
          type="text"
          value={declarationId}
          onChange={(e) => onDeclarationIdChange(e.target.value)}
          className="w-full px-2.5 py-2 rounded bg-slate-900 border border-slate-800 font-mono text-xs text-slate-100"
        />
      </label>
      <label className="md:col-span-2 space-y-1">
        <span className="text-[11px] text-slate-400">Formal Goal</span>
        <input
          type="text"
          value={goal}
          onChange={(e) => onGoalChange(e.target.value)}
          className="w-full px-2.5 py-2 rounded bg-slate-900 border border-slate-800 font-mono text-xs text-slate-100"
        />
      </label>
    </div>
  );
}

export function ProposalLoopBudgetGauges({
  iterations,
  elapsedSec,
  costUsd,
}: {
  readonly iterations: number;
  readonly elapsedSec: number;
  readonly costUsd: number;
}): React.JSX.Element {
  return (
    <div className="grid grid-cols-3 gap-3 p-3 rounded border border-slate-800 bg-slate-900/60 font-mono text-[11px]">
      <div>
        <div className="text-slate-400">Iterations</div>
        <div className="text-sm font-semibold text-slate-100 tabular-nums">
          {iterations} / 50
        </div>
      </div>
      <div>
        <div className="text-slate-400">Wall Time</div>
        <div className="text-sm font-semibold text-slate-100 tabular-nums">
          00:{elapsedSec < 10 ? `0${elapsedSec}` : elapsedSec} / 10:00
        </div>
      </div>
      <div>
        <div className="text-slate-400">Cost USD</div>
        <div className="text-sm font-semibold text-slate-100 tabular-nums">
          ${costUsd.toFixed(2)} / $5.00
        </div>
      </div>
    </div>
  );
}

export function ProposalLoopNodePipeline({
  nodes,
}: {
  readonly nodes: readonly NodeStatus[];
}): React.JSX.Element {
  return (
    <div className="space-y-2">
      <h3 className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider">
        Node Execution Pipeline
      </h3>
      <div className="grid grid-cols-1 md:grid-cols-4 gap-2">
        {nodes.map((node, index) => (
          <div
            key={node.name}
            className="p-3 rounded border border-slate-800 bg-slate-900/40 flex flex-col justify-between"
          >
            <div className="flex items-center justify-between">
              <span className="font-semibold text-slate-200">
                {index + 1}. {node.name}
              </span>
              <Badge variant={NODE_BADGE_VARIANT[node.status]}>
                {node.status.toUpperCase()}
              </Badge>
            </div>
            <p className="text-[11px] text-slate-400 mt-2 leading-relaxed">
              {node.summary}
            </p>
          </div>
        ))}
      </div>
    </div>
  );
}

export function ProposalLoopLessonsList({
  lessons,
}: {
  readonly lessons: readonly ProposalLoopLesson[];
}): React.JSX.Element {
  return (
    <div className="space-y-2 flex-1 overflow-auto">
      <h3 className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider">
        Experience Processor Lab Notebook (Lessons Learned)
      </h3>
      {lessons.length === 0 ? (
        <div className="p-3 rounded border border-slate-800/80 bg-slate-900/30 text-slate-500 text-[11px]">
          Avvia il Proposal Loop per raccogliere le lezioni diagnostiche reali dal backend.
        </div>
      ) : (
        <div className="space-y-2">
          {lessons.map((lesson, idx) => (
            <div
              key={lesson.id ?? `lesson-${idx}`}
              className="p-3 rounded border border-slate-800/80 bg-slate-900/30 flex items-start gap-3"
            >
              <Badge variant="warning" unboxed>
                · Iteration {lesson.iteration}
              </Badge>
              <div className="flex-1">
                <span className="font-mono text-amber-400 text-[11px] font-semibold mr-2">
                  [{lesson.errorClass}]
                </span>
                <span className="text-slate-300 text-[11px]">
                  {lesson.lesson}
                </span>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
