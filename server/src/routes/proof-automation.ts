/**
 * Proof Automation & Speculative Verification Routes (`/api/v1/proof`)
 *
 * Coordinates automated proof tactics, Axle repair workflows, blueprint sync,
 * and feature-gated speculative LeanBeam probes under strict epistemic bounds.
 */

import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { ProofCoordinator } from '../services/proof/proof-coordinator';
import { AxleAdvancedService } from '../services/proof/axle-advanced';
import { BlueprintSyncService } from '../services/proof/blueprint-sync';
import type { WorkspaceStore } from '../services/collaboration/workspace-store';
import { ERROR_REGISTRY, createProblemDetails, type ProblemDetails } from '../../../shared/errors/error-registry';
import { validateRequest, getValidated, extractCorrelationId } from '../middleware/validate-request';
import { sendProblem, sendProblemCode } from '../middleware/error-handler';
import { SpeculativeProbeRequestSchema } from '../../../shared/contracts/api-contracts';
import { automationMetrics } from '../../../shared/metrics/automation-metrics';

const DuperBodySchema = z.object({
  goal: z.string().min(1),
  contextCode: z.string().optional(),
  timeoutMs: z.union([z.number(), z.string()]).optional(),
});

const DisproveBodySchema = z.object({
  statement: z.string().min(1),
  consentGiven: z.boolean().optional(),
});

const CodeConsentBodySchema = z.object({
  code: z.string().min(1),
  consentGiven: z.boolean().optional(),
});

const BlueprintSyncParamSchema = z.object({
  id: z.string().min(1),
});

const BlueprintSyncBodySchema = z.object({
  mode: z.enum(['extract', 'reconcile', 'push']),
  files: z.array(z.object({ path: z.string(), content: z.string() })).optional(),
  targetLeanFilePath: z.string().optional(),
});

const ProbeBodySchema = SpeculativeProbeRequestSchema.omit({ tactics: true, timeoutMs: true }).extend({
  text: z.string().min(1),
});

const SpeculativeBatchBodySchema = SpeculativeProbeRequestSchema.refine(
  (d) => {
    const hasTactics = Array.isArray(d.tactics) && d.tactics.some((t) => t.trim().length > 0);
    const hasText = typeof d.text === 'string' && d.text.trim().length > 0;
    return hasTactics || hasText;
  },
  { message: 'Provide either a non-empty text string or tactics string array.' }
);

const PaperproofBodySchema = z.object({
  path: z.string().optional(),
  theoremName: z.string().optional(),
  action: z.enum(['steps', 'structure']).optional(),
  force: z.boolean().optional(),
});

type DuperBody = z.infer<typeof DuperBodySchema>;
type DisproveBody = z.infer<typeof DisproveBodySchema>;
type CodeConsentBody = z.infer<typeof CodeConsentBodySchema>;
type BlueprintSyncParam = z.infer<typeof BlueprintSyncParamSchema>;
type BlueprintSyncBody = z.infer<typeof BlueprintSyncBodySchema>;
type ProbeBody = z.infer<typeof ProbeBodySchema>;
type SpeculativeBatchBody = z.infer<typeof SpeculativeBatchBodySchema>;
type PaperproofBody = z.infer<typeof PaperproofBodySchema>;

async function ensureLeanBeamEnabled(req: Request, res: Response, next: NextFunction): Promise<void> {
  const { featureFlagRegistry } = await import('../../../shared/flags/feature-flag-registry');
  if (!featureFlagRegistry.isEnabled('ENABLE_LEAN_BEAM')) {
    sendProblemCode(req, res, 'FEATURE_DISABLED', {
      feature: 'ENABLE_LEAN_BEAM',
      detail: 'Speculative tactic execution is disabled by feature flag ENABLE_LEAN_BEAM=false',
    });
    return;
  }
  next();
}

function getRequestTenantId(req: Request): string {
  const candidate: Request & { tenantId?: unknown } = req;
  return typeof candidate.tenantId === 'string' ? candidate.tenantId : 'default';
}

function storeHasAsyncPersistence(store: WorkspaceStore): boolean {
  const candidate: WorkspaceStore & { hasAsyncPersistence?: () => boolean } = store;
  return typeof candidate.hasAsyncPersistence === 'function' && candidate.hasAsyncPersistence();
}

function unrefBatchTimer(timer: ReturnType<typeof setTimeout>): void {
  const candidate: { unref?: () => void } = timer;
  candidate.unref?.();
}

export function createProofAutomationRouter(
  coordinator: ProofCoordinator,
  axle: AxleAdvancedService,
  syncService: BlueprintSyncService,
  workspaceStore: WorkspaceStore
): Router {
  const router = Router();

  // Automation & Speculative Execution Telemetry
  router.get('/metrics', (_req: Request, res: Response) => {
    res.status(200).json(automationMetrics.getMetrics());
  });

  // Task P8-1: Duper Auto-Prove with Fallback Chain
  router.post(
    '/duper',
    validateRequest({ body: DuperBodySchema }),
    async (req: Request, res: Response) => {
      const { body } = getValidated<Record<string, string>, Record<string, unknown>, DuperBody>(res);
      const { goal, contextCode, timeoutMs } = body;

      if (!coordinator.isDuperEnabled()) {
        sendProblemCode(req, res, 'FEATURE_DISABLED', {
          error: 'DUPER_DISABLED',
          detail: 'Duper automated prover is disabled by feature flag ENABLE_DUPER=false',
        });
        return;
      }

      const result = await coordinator.autoProve({
        goal,
        contextCode,
        timeoutMs: timeoutMs !== undefined ? Number(timeoutMs) : undefined,
      });

      res.status(200).json(result);
    }
  );

  // Task P8-2: AXLE Disprove
  router.post(
    '/disprove',
    validateRequest({ body: DisproveBodySchema }),
    async (_req: Request, res: Response) => {
      const { body } = getValidated<Record<string, string>, Record<string, unknown>, DisproveBody>(res);
      const result = await axle.disprove({
        statement: body.statement,
        consentGiven: Boolean(body.consentGiven),
      });

      res.status(200).json(result);
    }
  );

  // Task P8-2: AXLE Extract Proof States
  router.post(
    '/extract-states',
    validateRequest({ body: CodeConsentBodySchema }),
    async (_req: Request, res: Response) => {
      const { body } = getValidated<Record<string, string>, Record<string, unknown>, CodeConsentBody>(res);
      const result = await axle.extractProofStates({
        code: body.code,
        consentGiven: Boolean(body.consentGiven),
      });

      res.status(200).json(result);
    }
  );

  // Task P8-2: AXLE Simplify Theorem
  router.post(
    '/simplify',
    validateRequest({ body: CodeConsentBodySchema }),
    async (_req: Request, res: Response) => {
      const { body } = getValidated<Record<string, string>, Record<string, unknown>, CodeConsentBody>(res);
      const result = await axle.simplifyTheorem({
        code: body.code,
        consentGiven: Boolean(body.consentGiven),
      });

      res.status(200).json(result);
    }
  );

  // Task P8-3: LeanArchitect Blueprint Sync (both parameterized and body workspaceId aliases)
  const executeBlueprintSync = async (
    req: Request,
    res: Response,
    workspaceId: string,
    body: BlueprintSyncBody
  ): Promise<void> => {
    const tenantId = getRequestTenantId(req);
    const hasAsync = storeHasAsyncPersistence(workspaceStore);
    const ws = hasAsync
      ? await workspaceStore.getWorkspaceAsync(workspaceId, tenantId)
      : workspaceStore.getWorkspace(workspaceId);
    if (!ws) {
      sendProblemCode(req, res, 'RESOURCE_NOT_FOUND', { detail: 'Workspace not found' });
      return;
    }

    const result = syncService.syncWorkspace(ws, {
      mode: body.mode,
      files: body.files,
      targetLeanFilePath: body.targetLeanFilePath,
    });

    res.status(200).json(result);
  };

  router.post(
    '/blueprint/sync',
    validateRequest({
      body: BlueprintSyncBodySchema.extend({
        workspaceId: z.string().min(1),
      }),
    }),
    async (req: Request, res: Response) => {
      const { body } = getValidated<
        Record<string, string>,
        Record<string, unknown>,
        BlueprintSyncBody & { workspaceId: string }
      >(res);
      await executeBlueprintSync(req, res, body.workspaceId, body);
    }
  );

  router.post(
    '/workspaces/:id/blueprint/sync',
    validateRequest({ params: BlueprintSyncParamSchema, body: BlueprintSyncBodySchema }),
    async (req: Request, res: Response) => {
      const { params, body } = getValidated<BlueprintSyncParam, Record<string, unknown>, BlueprintSyncBody>(res);
      await executeBlueprintSync(req, res, params.id, body);
    }
  );

  // Phase 11.1 & Phase 15 Wave 2: Speculative Tactic Execution via lean-beam
  router.post(
    '/probe',
    ensureLeanBeamEnabled,
    validateRequest({ body: ProbeBodySchema }),
    async (_req: Request, res: Response) => {
      const { body } = getValidated<Record<string, string>, Record<string, unknown>, ProbeBody>(res);
      const { path: filePath, version, line, character, text, workspace, toolchain } = body;

      const { defaultLeanBeamClient } = await import('../../../shared/mcp/lean-beam-client');
      const result = await defaultLeanBeamClient.runAt({
        path: String(filePath || 'Main.lean'),
        version: Number(version || 1),
        line: Number(line || 1),
        character: Number(character || 0),
        text,
        workspace,
        toolchain,
      });

      res.status(200).json(result);
    }
  );

  // Phase 15 Wave 2: Parallel Speculative Tactic Beam Search (/api/v1/proof/speculative)
  router.post(
    '/speculative',
    ensureLeanBeamEnabled,
    validateRequest({ body: SpeculativeBatchBodySchema }),
    async (req: Request, res: Response) => {
      const correlationId = extractCorrelationId(req);
      const { body } = getValidated<Record<string, string>, Record<string, unknown>, SpeculativeBatchBody>(res);
      const { path: filePath, version, line, character, text, tactics, workspace, toolchain, timeoutMs } = body;
      const candidateTactics: string[] = Array.isArray(tactics)
        ? tactics.filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
        : typeof text === 'string' && text.trim().length > 0
        ? [text]
        : [];

      const timeoutBudgetMs = Math.min(Math.max(Number(timeoutMs) || 5000, 50), 5000);
      const { defaultLeanBeamClient } = await import('../../../shared/mcp/lean-beam-client');
      const batchController = new AbortController();
      const batchTimer = setTimeout(() => batchController.abort(), timeoutBudgetMs);
      unrefBatchTimer(batchTimer);

      const MAX_CONCURRENCY = 4;
      const candidates: Array<{
        tactic: string;
        valid: boolean;
        timedOut: boolean;
        goalsBefore: readonly string[];
        goalsAfter: readonly string[];
        errors: readonly string[];
        durationMs: number;
        speculativelyTested: boolean;
      }> = new Array(candidateTactics.length);

      let nextIndex = 0;
      let unavailableCount = 0;
      const unavailableBox: { err: { toProblemDetails?: () => ProblemDetails; message?: string } | null } = { err: null };
      let fatalToolchainErr: unknown = null;

      const worker = async (): Promise<void> => {
        while (nextIndex < candidateTactics.length) {
          const idx = nextIndex++;
          const tactic = candidateTactics[idx];
          if (tactic === undefined) continue;
          const startedAt = Date.now();
          try {
            const probeResult = await defaultLeanBeamClient.runAt({
              path: String(filePath || 'Main.lean'),
              version: Number(version || 1),
              line: Number(line || 1),
              character: Number(character || 0),
              text: tactic,
              workspace,
              toolchain,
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
            const bridgeErr = err as { code?: string; name?: string; message?: string; toProblemDetails?: () => ProblemDetails };
            if (bridgeErr?.code === 'LEAN_BEAM_TOOLCHAIN_UNSUPPORTED') {
              fatalToolchainErr = err;
              batchController.abort();
              return;
            }
            const isTimeoutAbort =
              batchController.signal.aborted ||
              bridgeErr?.name === 'AbortError' ||
              bridgeErr?.message === 'SPECULATIVE_BEAM_TIMEOUT';
            if (!isTimeoutAbort && bridgeErr?.code === 'LEAN_BEAM_UNAVAILABLE') {
              unavailableCount += 1;
              unavailableBox.err = bridgeErr;
            }
            candidates[idx] = {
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
        }
      };

      try {
        await Promise.all(
          Array.from({ length: Math.min(MAX_CONCURRENCY, candidateTactics.length) }, () => worker())
        );
      } finally {
        clearTimeout(batchTimer);
      }

      if (fatalToolchainErr) {
        throw fatalToolchainErr;
      }

      if (unavailableCount === candidateTactics.length && unavailableBox.err) {
        const lastUnavailableErr = unavailableBox.err;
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
  );

  // Task PP-1: Paperproof Playback
  router.post(
    '/paperproof',
    validateRequest({ body: PaperproofBodySchema }),
    async (req: Request, res: Response) => {
      const { body } = getValidated<Record<string, string>, Record<string, unknown>, PaperproofBody>(res);
      const isEnabled = process.env.ENABLE_PAPERPROOF_PLAYBACK === 'true' || body.force === true;
      if (!isEnabled && process.env.NODE_ENV === 'production') {
        sendProblemCode(req, res, 'PAPERPROOF_UNAVAILABLE', {
          error: 'PAPERPROOF_DISABLED',
          detail: 'Paperproof playback is disabled by feature flag ENABLE_PAPERPROOF_PLAYBACK=false',
        });
        return;
      }

      const { defaultPaperproofClient } = await import('../../../shared/mcp/paperproof-mcp-client');
      const toolName = body.action === 'steps' ? 'lean_proof_steps' : 'lean_proof_structure';

      const result = await defaultPaperproofClient.callTool({
        toolName,
        arguments: {
          path: String(body.path || 'Main.lean'),
          theoremName: body.theoremName,
        },
      });

      if (!result.success) {
        sendProblemCode(req, res, 'INVALID_JSON_INPUT', {
          error: 'PAPERPROOF_ERROR',
          detail: result.error,
        });
        return;
      }

      res.status(200).json(result.data);
    }
  );

  return router;
}
