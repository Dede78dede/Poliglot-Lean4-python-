/**
 * TreeThinkProvider (Phase 12 & Phase 15 Wave 3)
 *
 * Implements bounded MCTS / BFTS / BeamSearch tree search over Lean 4 proof states
 * backed by an authenticated/configured remote TreeThink search service or explicit
 * step evaluator.
 *
 * Fail-closed rules:
 * - ENABLE_TREETHINK=false -> BridgeError('FEATURE_DISABLED') with TREETHINK_UNAVAILABLE context.
 * - No LEAN_TREETHINK_ENDPOINT (and no stepEvaluator) or remote failure/invalid payload
 *   -> BridgeError('TREETHINK_UNAVAILABLE').
 * - Zero hardcoded proof stubs (`nodesExplored = 42` / `proved = true` removed).
 *
 * Epistemic Rules:
 * - TreeThink candidates are heuristic proposals only (`requiresKernelVerification: true`).
 * - Never emits a certifying verification flag or `SEAL_KERNEL_VERIFIED_TIER5`.
 */

import { featureFlagRegistry } from '../flags/feature-flag-registry';
import { BridgeError } from '../errors/bridge-error';
import { StructuredLogger } from '../logging/logger';
import {
  type SearchNode,
  type TreeSearchExpansionCandidate,
  evaluateTreeThinkViaHttp,
  isValidHttpUrl,
  sortTreeSearchFrontier,
} from './treethink-helpers';

export type { TreeSearchExpansionCandidate };

export type TreeSearchStepEvaluator = (input: {
  readonly goal: string;
  readonly depth: number;
  readonly history: readonly string[];
  readonly signal: AbortSignal;
}) => Promise<readonly TreeSearchExpansionCandidate[]>;

export interface TreeSearchRequest {
  readonly goal: string;
  readonly method?: 'mcts' | 'bfts' | 'beam';
  readonly maxDepth?: number;
  readonly maxNodes?: number;
  readonly budgetSeconds?: number;
  readonly beamWidth?: number;
  readonly endpointOverride?: string;
  readonly stepEvaluator?: TreeSearchStepEvaluator;
  readonly correlationId?: string;
}

export interface TreeSearchResult {
  readonly certified: false;
  readonly candidateClosed: boolean;
  readonly status: 'candidate_found' | 'search_exhausted';
  readonly proof?: string;
  readonly method: 'mcts' | 'bfts' | 'beam';
  readonly nodesExplored: number;
  readonly maxDepthReached: number;
  readonly durationMs: number;
  readonly requiresKernelVerification: true;
}

function assertTreeThinkEnabled(correlationId: string): void {
  if (featureFlagRegistry.isEnabled('ENABLE_TREETHINK')) return;
  const err = new BridgeError('FEATURE_DISABLED', correlationId, {
    feature: 'ENABLE_TREETHINK',
    message: 'TREETHINK_UNAVAILABLE: ENABLE_TREETHINK feature flag is disabled',
  });
  err.message = 'TREETHINK_UNAVAILABLE: TreeThink search is disabled by feature flag ENABLE_TREETHINK';
  throw err;
}

function expandSearchNode(params: {
  readonly current: SearchNode;
  readonly candidates: readonly TreeSearchExpansionCandidate[];
  readonly maxDepth: number;
  readonly frontier: SearchNode[];
}): string | null {
  const { current, candidates, maxDepth, frontier } = params;
  for (const cand of candidates) {
    const nextHistory = [...current.history, cand.tactic];
    if (cand.closed || (cand.subgoals && cand.subgoals.length === 0)) {
      return cand.proofSoFar ?? `by\n  ${nextHistory.join('\n  ')}`;
    }

    const nextGoal = cand.subgoals?.[0];
    if (current.depth + 1 <= maxDepth && nextGoal !== undefined) {
      frontier.push({
        goal: nextGoal,
        depth: current.depth + 1,
        score: cand.score,
        visits: 1,
        history: nextHistory,
      });
    }
  }
  return null;
}

export class TreeThinkProvider {
  public getEndpoint(override?: string): string {
    if (override !== undefined) return override.trim();
    if (typeof process !== 'undefined' && process.env?.LEAN_TREETHINK_ENDPOINT) {
      return process.env.LEAN_TREETHINK_ENDPOINT.trim();
    }
    return '';
  }

  public isAvailable(endpointOverride?: string): boolean {
    if (!featureFlagRegistry.isEnabled('ENABLE_TREETHINK')) return false;
    return isValidHttpUrl(this.getEndpoint(endpointOverride));
  }

  public async treeSearch(request: TreeSearchRequest): Promise<TreeSearchResult> {
    const correlationId = request.correlationId ?? StructuredLogger.generateCorrelationId();
    const startTime = Date.now();
    assertTreeThinkEnabled(correlationId);

    const endpoint = this.getEndpoint(request.endpointOverride);
    if (!isValidHttpUrl(endpoint) && !request.stepEvaluator) {
      throw new BridgeError('TREETHINK_UNAVAILABLE', correlationId, {
        reason: 'LEAN_TREETHINK_ENDPOINT is unconfigured/invalid and no stepEvaluator was provided.',
        instructions: 'Set LEAN_TREETHINK_ENDPOINT to an HTTP(S) search service before enabling ENABLE_TREETHINK.',
      });
    }

    const method = request.method ?? 'mcts';
    const maxDepth = Math.max(1, Math.min(32, request.maxDepth ?? 8));
    const maxNodes = Math.max(1, Math.min(512, request.maxNodes ?? 64));
    const budgetMs = Math.max(50, (request.budgetSeconds ?? 10) * 1000);
    const beamWidth = Math.max(1, request.beamWidth ?? 4);

    const controller = new AbortController();
    const deadlineTimer = setTimeout(() => controller.abort(), budgetMs);
    deadlineTimer.unref?.();

    const evaluator: TreeSearchStepEvaluator =
      request.stepEvaluator ??
      ((input) => evaluateTreeThinkViaHttp(endpoint, correlationId, input));

    let nodesExplored = 0;
    let maxDepthReached = 0;
    const deadline = startTime + budgetMs;
    const frontier: SearchNode[] = [
      { goal: request.goal, depth: 0, score: 1.0, visits: 1, history: [] },
    ];

    try {
      while (frontier.length > 0 && nodesExplored < maxNodes && Date.now() < deadline && !controller.signal.aborted) {
        sortTreeSearchFrontier(frontier, method, nodesExplored);
        const current = frontier.shift();
        if (!current) break;

        nodesExplored++;
        maxDepthReached = Math.max(maxDepthReached, current.depth);
        if (current.depth >= maxDepth) continue;

        const candidates = await evaluator({
          goal: current.goal,
          depth: current.depth,
          history: current.history,
          signal: controller.signal,
        });

        const proof = expandSearchNode({ current, candidates, maxDepth, frontier });
        if (proof !== null) {
          return {
            certified: false,
            candidateClosed: true,
            status: 'candidate_found',
            proof,
            method,
            nodesExplored,
            maxDepthReached: Math.max(maxDepthReached, current.depth + 1),
            durationMs: Date.now() - startTime,
            requiresKernelVerification: true,
          };
        }

        if (method === 'beam' && frontier.length > beamWidth) {
          frontier.sort((a, b) => b.score - a.score);
          frontier.length = beamWidth;
        }
      }

      return {
        certified: false,
        candidateClosed: false,
        status: 'search_exhausted',
        method,
        nodesExplored,
        maxDepthReached,
        durationMs: Date.now() - startTime,
        requiresKernelVerification: true,
      };
    } finally {
      clearTimeout(deadlineTimer);
    }
  }
}

export const treeThinkProvider = new TreeThinkProvider();
