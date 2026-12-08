/**
 * FEMEV & Paperproof Routes (Phase 10.9.5, Task S3)
 *
 * Implements POST /api/v1/femev/:id/paperproof.
 * Gated by ENABLE_PAPERPROOF feature flag and emits RFC 9457 ProblemDetails.
 */

import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { featureFlagRegistry } from '../../../src/services/flags/feature-flag-registry';
import { paperproofClient } from '../../../src/services/femev/paperproof-http-client';
import { BridgeError } from '../../../src/services/errors/bridge-error';
import { getErrorMessage } from '../../../shared/errors/error-utils';
import { validateRequest, getValidated, extractCorrelationId } from '../middleware/validate-request';
import { sendProblem, sendProblemCode } from '../middleware/error-handler';

const FemevIdParamSchema = z.object({
  id: z.string().min(1),
});

const FemevPaperproofBodySchema = z.object({
  leanCode: z.string().min(1).default('theorem default_thm : 1 + 1 = 2 := by rfl'),
});

type FemevIdParam = z.infer<typeof FemevIdParamSchema>;
type FemevPaperproofBody = z.infer<typeof FemevPaperproofBodySchema>;

function ensurePaperproofEnabled(req: Request, res: Response, next: NextFunction): void {
  if (!featureFlagRegistry.isEnabled('ENABLE_PAPERPROOF')) {
    sendProblemCode(req, res, 'PAPERPROOF_UNAVAILABLE', {
      featureFlag: 'ENABLE_PAPERPROOF',
      reason: 'Feature flag ENABLE_PAPERPROOF is disabled. Enable in Settings -> Feature Flags.',
    });
    return;
  }
  next();
}

export function createFemevRouter(): Router {
  const router = Router();

  router.post(
    '/:id/paperproof',
    ensurePaperproofEnabled,
    validateRequest({ params: FemevIdParamSchema, body: FemevPaperproofBodySchema }),
    async (req: Request, res: Response) => {
      const correlationId = extractCorrelationId(req);
      const { params, body } = getValidated<FemevIdParam, Record<string, unknown>, FemevPaperproofBody>(res);

      try {
        const tree = await paperproofClient.generateProofTree(body.leanCode, {
          theoremName: params.id,
          correlationId,
        });
        res.setHeader('X-Correlation-ID', correlationId);
        res.status(200).json(tree);
      } catch (err: unknown) {
        if (err instanceof BridgeError) {
          sendProblem(res, err.toProblemDetails());
          return;
        }
        sendProblemCode(req, res, 'PAPERPROOF_UNAVAILABLE', {
          error: getErrorMessage(err),
        });
      }
    }
  );

  return router;
}
