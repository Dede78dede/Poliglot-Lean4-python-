/**
 * Blueprint Routes (Phase 10.9.7, Task BG2)
 *
 * Implements POST /api/v1/blueprint/:id/generate-stubs.
 * Generates Lean 4 stubs using BlueprintStubGenerator.
 * Gated by feature flag and rate limited (5 requests/minute per session).
 * Emits RFC 9457 ProblemDetails and structured logging with correlationId.
 */

import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { blueprintStubGenerator, type BlueprintDag, type BlueprintStubOptions } from '../../../shared/blueprint/blueprint-stub-generator';
import { BridgeError } from '../../../shared/errors/bridge-error';
import { createLogger } from '../../../shared/logging/logger';
import { getErrorMessage } from '../../../shared/errors/error-utils';
import type { WorkspaceStore } from '../services/collaboration/workspace-store';
import { validateRequest, getValidated, extractCorrelationId } from '../middleware/validate-request';
import { sendProblem, sendProblemCode } from '../middleware/error-handler';

const BlueprintIdParamSchema = z.object({
  id: z.string().min(1),
});

const GenerateStubsBodySchema = z.object({
  options: z.record(z.string(), z.unknown()).optional(),
  dag: z
    .object({
      id: z.string(),
      nodes: z.array(z.unknown()),
      edges: z.array(z.unknown()),
    })
    .optional(),
});

type BlueprintIdParam = z.infer<typeof BlueprintIdParamSchema>;
type GenerateStubsBody = z.infer<typeof GenerateStubsBodySchema>;

// In-memory sliding window rate limiter: 5 requests per 60 seconds per session/IP
const RATE_LIMIT_WINDOW_MS = 60_000;
const MAX_REQUESTS_PER_WINDOW = 5;
const sessionRequestTimestamps = new Map<string, number[]>();

function checkRateLimit(sessionId: string): boolean {
  const now = Date.now();
  const timestamps = sessionRequestTimestamps.get(sessionId) || [];
  const validTimestamps = timestamps.filter((t) => now - t < RATE_LIMIT_WINDOW_MS);

  if (validTimestamps.length >= MAX_REQUESTS_PER_WINDOW) {
    sessionRequestTimestamps.set(sessionId, validTimestamps);
    return false;
  }

  validTimestamps.push(now);
  sessionRequestTimestamps.set(sessionId, validTimestamps);
  return true;
}

function getRequestTenantId(req: Request): string {
  const candidate: Request & { tenantId?: unknown } = req;
  return typeof candidate.tenantId === 'string' ? candidate.tenantId : 'default';
}

function storeHasAsyncPersistence(store: WorkspaceStore): boolean {
  const candidate: WorkspaceStore & { hasAsyncPersistence?: () => boolean } = store;
  return typeof candidate.hasAsyncPersistence === 'function' && candidate.hasAsyncPersistence();
}

export function createBlueprintRouter(workspaceStore?: WorkspaceStore): Router {
  const router = Router();
  const logger = createLogger('BlueprintRouter');

  router.post(
    '/:id/generate-stubs',
    validateRequest({ params: BlueprintIdParamSchema, body: GenerateStubsBodySchema }),
    async (req: Request, res: Response) => {
      const correlationId = extractCorrelationId(req);
      const sessionId = (req.headers['x-session-id'] as string) || req.ip || 'anonymous-session';
      const { params, body } = getValidated<BlueprintIdParam, Record<string, unknown>, GenerateStubsBody>(res);
      const workspaceId = params.id;

      // 1. Rate Limiting Check
      if (!checkRateLimit(sessionId)) {
        sendProblemCode(req, res, 'BUDGET_EXHAUSTED', {
          limit: MAX_REQUESTS_PER_WINDOW,
          windowMs: RATE_LIMIT_WINDOW_MS,
          message: 'Blueprint stub generation rate limit exceeded: maximum 5 requests per minute.',
        });
        return;
      }

      const options: BlueprintStubOptions = (body.options as BlueprintStubOptions | undefined) || {
        moduleName: `Blueprint.${workspaceId.replace(/[^a-zA-Z0-9]/g, '_')}`,
        correlationId,
      };

      // 2. Resolve DAG: either passed in body or resolved from workspace store
      let dag: BlueprintDag | undefined = body.dag as BlueprintDag | undefined;
      if (!dag && workspaceStore) {
        const tenantId = getRequestTenantId(req);
        const hasAsync = storeHasAsyncPersistence(workspaceStore);
        const ws = hasAsync
          ? await workspaceStore.getWorkspaceAsync(workspaceId, tenantId)
          : workspaceStore.getWorkspace(workspaceId);
        if (ws) {
          dag = {
            id: ws.id,
            nodes: ws.nodes,
            edges: ws.edges,
          };
        }
      }

      if (!dag) {
        sendProblemCode(req, res, 'BLUEPRINT_STUB_GENERATION_FAILED', {
          status: 404,
          reason: `Workspace or Blueprint DAG with ID '${workspaceId}' not found and no DAG payload provided.`,
        });
        return;
      }

      try {
        logger.info(`Generating blueprint stubs for blueprint ${workspaceId}`, correlationId);
        const result = await blueprintStubGenerator.generateStub(dag, {
          ...options,
          correlationId,
        });

        res.setHeader('X-Correlation-ID', correlationId);
        res.status(200).json(result);
      } catch (err: unknown) {
        if (err instanceof BridgeError) {
          sendProblem(res, err.toProblemDetails());
          return;
        }

        const errMsg = getErrorMessage(err);
        logger.error('Unexpected error during blueprint stub generation', correlationId, {
          error: errMsg,
        });

        sendProblemCode(req, res, 'BLUEPRINT_STUB_GENERATION_FAILED', {
          error: errMsg,
        });
      }
    }
  );

  return router;
}
