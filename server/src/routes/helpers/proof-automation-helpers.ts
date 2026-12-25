/**
 * Helper schemas and speculative tactic execution utilities for Proof Automation routes.
 */

import type { NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import type { WorkspaceStore } from '../../services/collaboration/workspace-store';
import {
  ERROR_REGISTRY,
  createProblemDetails,
  type ProblemDetails,
} from '../../../../shared/errors/error-registry';
import { sendProblem, sendProblemCode } from '../../middleware/error-handler';
import { SpeculativeProbeRequestSchema } from '../../../../shared/contracts/api-contracts';

export const DuperBodySchema = z.object({
  goal: z.string().min(1),
  contextCode: z.string().optional(),
  timeoutMs: z.union([z.number(), z.string()]).optional(),
});

export const DisproveBodySchema = z.object({
  statement: z.string().min(1),
  consentGiven: z.boolean().optional(),
});

export const CodeConsentBodySchema = z.object({
  code: z.string().min(1),
  consentGiven: z.boolean().optional(),
});

export const BlueprintSyncParamSchema = z.object({
  id: z.string().min(1),
});

export const BlueprintSyncBodySchema = z.object({
  mode: z.enum(['extract', 'reconcile', 'push']),
  files: z.array(z.object({ path: z.string(), content: z.string() })).optional(),
  targetLeanFilePath: z.string().optional(),
});

export const BlueprintSyncWithIdBodySchema = BlueprintSyncBodySchema.extend({
  workspaceId: z.string().min(1),
});

export const ProbeBodySchema = SpeculativeProbeRequestSchema.omit({
  tactics: true,
  timeoutMs: true,
}).extend({
  text: z.string().min(1),
});

export const SpeculativeBatchBodySchema = SpeculativeProbeRequestSchema.refine(
  (d) => {
    const hasTactics = Array.isArray(d.tactics) && d.tactics.some((t) => t.trim().length > 0);
    const hasText = typeof d.text === 'string' && d.text.trim().length > 0;
    return hasTactics || hasText;
  },
  { message: 'Provide either a non-empty text string or tactics string array.' }
);

export const PaperproofBodySchema = z.object({
  path: z.string().optional(),
  theoremName: z.string().optional(),
  action: z.enum(['steps', 'structure']).optional(),
  force: z.boolean().optional(),
});

export type DuperBody = z.infer<typeof DuperBodySchema>;
export type DisproveBody = z.infer<typeof DisproveBodySchema>;
export type CodeConsentBody = z.infer<typeof CodeConsentBodySchema>;
export type BlueprintSyncParam = z.infer<typeof BlueprintSyncParamSchema>;
export type BlueprintSyncBody = z.infer<typeof BlueprintSyncBodySchema>;
export type BlueprintSyncWithIdBody = z.infer<typeof BlueprintSyncWithIdBodySchema>;
export type ProbeBody = z.infer<typeof ProbeBodySchema>;
export type SpeculativeBatchBody = z.infer<typeof SpeculativeBatchBodySchema>;
export type PaperproofBody = z.infer<typeof PaperproofBodySchema>;

export interface SpeculativeCandidateResult {
  readonly tactic: string;
  readonly valid: boolean;
  readonly timedOut: boolean;
  readonly goalsBefore: readonly string[];
  readonly goalsAfter: readonly string[];
  readonly errors: readonly string[];
  readonly durationMs: number;
  readonly speculativelyTested: boolean;
}

interface BeamBridgeError {
  readonly code?: string;
  readonly name?: string;
  readonly message?: string;
  readonly toProblemDetails?: () => ProblemDetails;
}

export async function ensureLeanBeamEnabled(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  const { featureFlagRegistry } = await import('../../../../shared/flags/feature-flag-registry');
  if (!featureFlagRegistry.isEnabled('ENABLE_LEAN_BEAM')) {
    sendProblemCode(req, res, 'FEATURE_DISABLED', {
      feature: 'ENABLE_LEAN_BEAM',
      detail: 'Speculative tactic execution is disabled by feature flag ENABLE_LEAN_BEAM=false',
    });
    return;
  }
  next();
}

export function getRequestTenantId(req: Request): string {
  const candidate: Request & { tenantId?: unknown } = req;
  return typeof candidate.tenantId === 'string' ? candidate.tenantId : 'default';
}

export function storeHasAsyncPersistence(store: WorkspaceStore): boolean {
  const candidate: WorkspaceStore & { hasAsyncPersistence?: () => boolean } = store;
  return typeof candidate.hasAsyncPersistence === 'function' && candidate.hasAsyncPersistence();
}

function unrefBatchTimer(timer: ReturnType<typeof setTimeout>): void {
  const candidate: { unref?: () => void } = timer;
  candidate.unref?.();
}

export function extractCandidateTactics(body: SpeculativeBatchBody): string[] {
  if (Array.isArray(body.tactics)) {
    return body.tactics.filter((t): t is string => typeof t === 'string' && t.trim().length > 0);
  }
  if (typeof body.text === 'string' && body.text.trim().length > 0) {
    return [body.text];
  }
  return [];
}

function buildFailedCandidate(
  tactic: string,
  err: unknown,
  isTimeoutAbort: boolean,
  startedAt: number
): SpeculativeCandidateResult {
  const bridgeErr = err as BeamBridgeError;
  return {
    tactic,
    valid: false,
    timedOut: isTimeoutAbort,
    goalsBefore: [],
    goalsAfter: [],
    errors: [isTimeoutAbort ? 'SPECULATIVE_BEAM_TIMEOUT' : (bridgeErr?.message || String(err))],
    durationMs: Math.max(1, Date.now() - startedAt),
    speculativelyTested: true,
  };
}

function isSpeculativeTimeout(signal: AbortSignal, err: BeamBridgeError): boolean {
  return (
    signal.aborted ||
    err?.name === 'AbortError' ||
    err?.message === 'SPECULATIVE_BEAM_TIMEOUT'
  );
}

interface BatchRunState {
  nextIndex: number;
  unavailableCount: number;
  lastUnavailableErr: BeamBridgeError | null;
  fatalToolchainErr: unknown;
}

async function runSpeculativeWorker(
  candidateTactics: readonly string[],
  candidates: SpeculativeCandidateResult[],
  body: SpeculativeBatchBody,
  timeoutBudgetMs: number,
  batchController: AbortController,
  state: BatchRunState,
  runAt: typeof import('../../../../shared/mcp/lean-beam-client').defaultLeanBeamClient.runAt
): Promise<void> {
  const filePath = String(body.path || 'Main.lean');
  const version = Number(body.version || 1);
  const line = Number(body.line || 1);
  const character = Number(body.character || 0);

  while (state.nextIndex < candidateTactics.length) {
    const idx = state.nextIndex++;
    const tactic = candidateTactics[idx];
    if (tactic === undefined) continue;
    const startedAt = Date.now();
    try {
      const probeResult = await runAt({
        path: filePath,
        version,
        line,
        character,
        text: tactic,
        workspace: body.workspace,
        toolchain: body.toolchain,
        signal: batchController.signal,
        timeoutMs: timeoutBudgetMs,
      });
      candidates[idx] = {
        tactic,
        timedOut: false,
        ...probeResult,
        speculativelyTested: true,
      };
    } catch (err: unknown) {
      const bridgeErr = err as BeamBridgeError;
      if (bridgeErr?.code === 'LEAN_BEAM_TOOLCHAIN_UNSUPPORTED') {
        state.fatalToolchainErr = err;
        batchController.abort();
        return;
      }
      const isTimeoutAbort = isSpeculativeTimeout(batchController.signal, bridgeErr);
      if (!isTimeoutAbort && bridgeErr?.code === 'LEAN_BEAM_UNAVAILABLE') {
        state.unavailableCount += 1;
        state.lastUnavailableErr = bridgeErr;
      }
      candidates[idx] = buildFailedCandidate(tactic, err, isTimeoutAbort, startedAt);
    }
  }
}

export async function runSpeculativeTacticBatch(
  res: Response,
  body: SpeculativeBatchBody,
  correlationId: string
): Promise<void> {
  const candidateTactics = extractCandidateTactics(body);
  const timeoutBudgetMs = Math.min(Math.max(Number(body.timeoutMs) || 5000, 50), 5000);
  const { defaultLeanBeamClient } = await import('../../../../shared/mcp/lean-beam-client');
  const batchController = new AbortController();
  const batchTimer = setTimeout(() => batchController.abort(), timeoutBudgetMs);
  unrefBatchTimer(batchTimer);

  const MAX_CONCURRENCY = 4;
  const candidates: SpeculativeCandidateResult[] = new Array(candidateTactics.length);
  const state: BatchRunState = {
    nextIndex: 0,
    unavailableCount: 0,
    lastUnavailableErr: null,
    fatalToolchainErr: null,
  };

  try {
    const workerCount = Math.min(MAX_CONCURRENCY, candidateTactics.length);
    const boundRunAt = defaultLeanBeamClient.runAt.bind(defaultLeanBeamClient);
    await Promise.all(
      Array.from({ length: workerCount }, () =>
        runSpeculativeWorker(
          candidateTactics,
          candidates,
          body,
          timeoutBudgetMs,
          batchController,
          state,
          boundRunAt
        )
      )
    );
  } finally {
    clearTimeout(batchTimer);
  }

  if (state.fatalToolchainErr) {
    throw state.fatalToolchainErr;
  }

  if (state.unavailableCount === candidateTactics.length && state.lastUnavailableErr) {
    const lastUnavailableErr = state.lastUnavailableErr;
    const problem =
      typeof lastUnavailableErr.toProblemDetails === 'function'
        ? lastUnavailableErr.toProblemDetails()
        : createProblemDetails(ERROR_REGISTRY.LEAN_BEAM_UNAVAILABLE, correlationId, {
            detail: lastUnavailableErr.message || 'lean-beam MCP server unreachable or unconfigured',
          });
    sendProblem(res, problem);
    return;
  }

  res.status(200).json({
    speculativelyTested: true,
    verified: false,
    certificationTier: 'SYNTAX_ONLY_UNVERIFIED',
    timeoutBudgetMs,
    candidates,
  });
}
