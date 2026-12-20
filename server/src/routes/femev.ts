/**
 * FEMEV & Paperproof Routes (Phase 10.9.5 / Sprint 4 S4.1)
 *
 * Implements POST /api/v1/femev/:id/paperproof and POST /api/v1/femev/verify-numeric.
 */

import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { featureFlagRegistry } from '../../../shared/flags/feature-flag-registry';
import { paperproofClient } from '../../../shared/femev/paperproof-http-client';
import { leanCertBridge } from '../services/leancert/leancert-bridge';
import { BridgeError } from '../../../shared/errors/bridge-error';
import { getErrorMessage } from '../../../shared/errors/error-utils';
import { validateRequest, getValidated, extractCorrelationId } from '../middleware/validate-request';
import { sendProblem, sendProblemCode } from '../middleware/error-handler';

const FemevIdParamSchema = z.object({
  id: z.string().min(1),
});

const FemevPaperproofBodySchema = z.object({
  leanCode: z.string().min(1).default('theorem default_thm : 1 + 1 = 2 := by rfl'),
});

const FemevVerifyNumericBodySchema = z.object({
  claim: z.string().trim().min(1).max(2048),
  pythonCode: z.string().max(16384).optional(),
  method: z.enum(['interval', 'taylor-model', 'solver']).default('interval'),
});

type FemevIdParam = z.infer<typeof FemevIdParamSchema>;
type FemevPaperproofBody = z.infer<typeof FemevPaperproofBodySchema>;
type FemevVerifyNumericBody = z.infer<typeof FemevVerifyNumericBodySchema>;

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
    '/verify-numeric',
    validateRequest({ body: FemevVerifyNumericBodySchema }),
    async (req: Request, res: Response) => {
      const correlationId = extractCorrelationId(req);
      const { body } = getValidated<Record<string, string>, Record<string, unknown>, FemevVerifyNumericBody>(res);
      const result = await leanCertBridge.verifyNumeric(body);
      res.setHeader('X-Correlation-ID', correlationId);
      const status = result.outcome.kind === 'unavailable' ? 503 : 200;
      res.status(status).json(result);
    }
  );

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
