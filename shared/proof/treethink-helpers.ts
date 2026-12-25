/**
 * TreeThink Validation, Frontier Sorting, and HTTP Client Helpers
 *
 * Extracted from shared/proof/treethink-provider.ts to keep search loop
 * orchestration and wire validation cohesive and low-complexity.
 */

import { BridgeError } from '../errors/bridge-error';

export interface TreeSearchExpansionCandidate {
  readonly tactic: string;
  readonly score: number;
  readonly closed: boolean;
  readonly subgoals?: readonly string[];
  readonly proofSoFar?: string;
}

export interface SearchNode {
  goal: string;
  depth: number;
  score: number;
  visits: number;
  history: string[];
}

export function isValidHttpUrl(endpoint: string): boolean {
  if (!endpoint) return false;
  try {
    const parsed = new URL(endpoint);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function parseExpansionCandidate(
  raw: unknown,
  index: number,
):
  | { ok: true; candidate: TreeSearchExpansionCandidate }
  | { ok: false; issue: string } {
  if (typeof raw !== 'object' || raw === null) {
    return { ok: false, issue: `candidates.${index}: expected object` };
  }
  const cr = raw as Record<string, unknown>;
  if (typeof cr.tactic !== 'string' || cr.tactic.length < 1) {
    return { ok: false, issue: `candidates.${index}.tactic: required string` };
  }
  if (typeof cr.score !== 'number' || cr.score < 0 || cr.score > 1) {
    return { ok: false, issue: `candidates.${index}.score: number [0,1] required` };
  }
  if (typeof cr.closed !== 'boolean') {
    return { ok: false, issue: `candidates.${index}.closed: boolean required` };
  }
  if (
    cr.subgoals !== undefined &&
    (!Array.isArray(cr.subgoals) || cr.subgoals.some((s) => typeof s !== 'string'))
  ) {
    return { ok: false, issue: `candidates.${index}.subgoals: string[] required` };
  }
  if (cr.proofSoFar !== undefined && typeof cr.proofSoFar !== 'string') {
    return { ok: false, issue: `candidates.${index}.proofSoFar: string required` };
  }

  return {
    ok: true,
    candidate: {
      tactic: cr.tactic,
      score: cr.score,
      closed: cr.closed,
      ...(Array.isArray(cr.subgoals) ? { subgoals: cr.subgoals as string[] } : {}),
      ...(typeof cr.proofSoFar === 'string' ? { proofSoFar: cr.proofSoFar } : {}),
    },
  };
}

export function parseTreeThinkExpandResponse(raw: unknown):
  | { success: true; data: { candidates: TreeSearchExpansionCandidate[] } }
  | { success: false; issues: string[] } {
  if (typeof raw !== 'object' || raw === null) {
    return { success: false, issues: ['root: expected object'] };
  }
  const record = raw as Record<string, unknown>;
  if (!Array.isArray(record.candidates)) {
    return { success: false, issues: ['candidates: expected array'] };
  }

  const candidates: TreeSearchExpansionCandidate[] = [];
  for (let i = 0; i < record.candidates.length; i++) {
    const parsed = parseExpansionCandidate(record.candidates[i], i);
    if (!parsed.ok) {
      return { success: false, issues: [parsed.issue] };
    }
    candidates.push(parsed.candidate);
  }
  return { success: true, data: { candidates } };
}

export function sortTreeSearchFrontier(
  frontier: SearchNode[],
  method: 'mcts' | 'bfts' | 'beam',
  nodesExplored: number,
): void {
  if (method === 'bfts' || method === 'beam') {
    frontier.sort((a, b) => b.score - a.score);
    return;
  }
  const logTotal = Math.log(Math.max(1, nodesExplored + 1));
  frontier.sort((a, b) => {
    const ucbA = a.score + 0.35 * Math.sqrt(logTotal / a.visits);
    const ucbB = b.score + 0.35 * Math.sqrt(logTotal / b.visits);
    return ucbB - ucbA;
  });
}

export async function evaluateTreeThinkViaHttp(
  endpoint: string,
  correlationId: string,
  input: { goal: string; depth: number; history: readonly string[]; signal: AbortSignal },
): Promise<readonly TreeSearchExpansionCandidate[]> {
  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Correlation-ID': correlationId,
      },
      body: JSON.stringify({
        goal: input.goal,
        depth: input.depth,
        history: input.history,
        correlationId,
      }),
      signal: input.signal,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    throw new BridgeError('TREETHINK_UNAVAILABLE', correlationId, {
      reason: input.signal.aborted
        ? 'TreeThink search timed out / budget exhausted while contacting remote service.'
        : `Failed to reach TreeThink endpoint: ${message}`,
      endpoint,
    });
  }

  if (!response.ok) {
    throw new BridgeError('TREETHINK_UNAVAILABLE', correlationId, {
      reason: `Remote TreeThink endpoint returned HTTP ${response.status}`,
      httpStatus: response.status,
      endpoint,
    });
  }

  let rawJson: unknown;
  try {
    rawJson = await response.json();
  } catch (parseErr) {
    throw new BridgeError('TREETHINK_UNAVAILABLE', correlationId, {
      reason: 'Remote TreeThink endpoint returned invalid JSON',
      detail: parseErr instanceof Error ? parseErr.message : String(parseErr),
    });
  }

  const parsed = parseTreeThinkExpandResponse(rawJson);
  if (parsed.success === false) {
    throw new BridgeError('TREETHINK_UNAVAILABLE', correlationId, {
      reason: 'Remote TreeThink payload failed Zod schema validation',
      issues: parsed.issues,
    });
  }

  return parsed.data.candidates;
}
