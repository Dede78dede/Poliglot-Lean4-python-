import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { fixPythonCode } from '../services/autocorrect/ruff-fixer';
import { leanProbeClient } from '../services/autocorrect/leanprobe-client';
import { analyzePythonFeedback } from '../services/autocorrect/python-feedback';
import { leanstralRepairService } from '../services/autocorrect/leanstral-repair';
import { repairPythonWithContractGate } from '../services/autocorrect/pyfixer-style';
import { axleRepairService } from '../services/autocorrect/axle-repair';
import { veriphyClient } from '../services/autocorrect/veriphy-client';
import { validateRequest, getValidated } from '../middleware/validate-request';
import { sendProblemCode } from '../middleware/error-handler';
import { getErrorMessage } from '../../../shared/errors/error-utils';

const DeterministicFixSchema = z.object({
  code: z.string(),
  allowUnsafe: z.boolean().optional(),
});

const FeedbackLoopSchema = z.object({
  code: z.string(),
  maxAttempts: z.number().int().positive().max(20).optional(),
});

const CodeOnlySchema = z.object({
  code: z.string(),
});

const SpecializedRepairSchema = z.object({
  brokenProof: z.string(),
  diagnostics: z.array(z.string()).optional(),
});

const CloudRepairSchema = z.object({
  brokenProof: z.string(),
  consentGiven: z.boolean().optional(),
});

const CertifiedCasSchema = z.object({
  goal: z.string(),
});

export function createAutoCorrectRouter(): Router {
  const router = Router();

  // GET /api/v1/autocorrect/levels
  router.get('/levels', async (_req: Request, res: Response): Promise<void> => {
    const leanProbeAvailable = await leanProbeClient.isAvailable();
    const leanstralAvailable = await leanstralRepairService.isAvailable();
    const axleConfigured = axleRepairService.isConfigured();
    const veriphyAvailable = veriphyClient.isAvailable();

    res.status(200).json({
      levels: [
        { level: 'L1', name: 'Deterministic', engine: 'Ruff / Lean LSP', status: 'available', optIn: false },
        { level: 'L2', name: 'Feedback-Loop', engine: 'LeanProbe / mypy', status: leanProbeAvailable ? 'available' : 'local-simulation', optIn: false },
        { level: 'L3', name: 'Specialized Model', engine: 'Leanstral 1.5 / PyFixer', status: leanstralAvailable ? 'available' : 'offline', optIn: true },
        { level: 'L4', name: 'Cloud Metaprogramming', engine: 'AXLE repair_proofs', status: axleConfigured ? 'available' : 'unconfigured', optIn: true },
        { level: 'L5', name: 'Certified CAS', engine: 'Veriphy / SageMath', status: veriphyAvailable ? 'available' : 'offline', optIn: true },
      ],
    });
  });

  // POST /api/v1/autocorrect/deterministic (L1 Python)
  router.post(
    '/deterministic',
    validateRequest({ body: DeterministicFixSchema }),
    async (req: Request, res: Response): Promise<void> => {
      const { body } = getValidated<
        Record<string, string>,
        Record<string, unknown>,
        z.infer<typeof DeterministicFixSchema>
      >(res);

      try {
        const result = await fixPythonCode(body.code, { allowUnsafe: body.allowUnsafe });
        res.status(200).json({ success: true, result });
      } catch (err: unknown) {
        sendProblemCode(req, res, 'INTERNAL_SERVER_ERROR', {
          error: 'L1_FIX_FAILED',
          detail: getErrorMessage(err),
        });
      }
    }
  );

  // POST /api/v1/autocorrect/feedback-loop (L2 Lean)
  router.post(
    '/feedback-loop',
    validateRequest({ body: FeedbackLoopSchema }),
    async (req: Request, res: Response): Promise<void> => {
      const { body } = getValidated<
        Record<string, string>,
        Record<string, unknown>,
        z.infer<typeof FeedbackLoopSchema>
      >(res);

      try {
        const result = await leanProbeClient.repairLoop(body.code, body.maxAttempts ?? 3);
        res.status(200).json({ success: true, result });
      } catch (err: unknown) {
        if ((err as { code?: string }).code === 'LEANPROBE_UNAVAILABLE') {
          sendProblemCode(req, res, 'SERVICE_UNAVAILABLE', {
            error: 'LEANPROBE_UNAVAILABLE',
            detail: 'LeanProbe compiler daemon offline.',
          });
          return;
        }
        sendProblemCode(req, res, 'INTERNAL_SERVER_ERROR', {
          error: 'L2_FEEDBACK_FAILED',
          detail: getErrorMessage(err),
        });
      }
    }
  );

  // POST /api/v1/autocorrect/python-feedback (L2 Python)
  router.post(
    '/python-feedback',
    validateRequest({ body: CodeOnlySchema }),
    (_req: Request, res: Response): void => {
      const { body } = getValidated<
        Record<string, string>,
        Record<string, unknown>,
        z.infer<typeof CodeOnlySchema>
      >(res);
      const result = analyzePythonFeedback(body.code);
      res.status(200).json({ success: true, result });
    }
  );

  // POST /api/v1/autocorrect/specialized (L3 Lean)
  router.post(
    '/specialized',
    validateRequest({ body: SpecializedRepairSchema }),
    async (req: Request, res: Response): Promise<void> => {
      const { body } = getValidated<
        Record<string, string>,
        Record<string, unknown>,
        z.infer<typeof SpecializedRepairSchema>
      >(res);

      try {
        const result = await leanstralRepairService.repairProof(body.brokenProof, body.diagnostics);
        if (!result.success) {
          sendProblemCode(req, res, 'SERVICE_UNAVAILABLE', {
            error: 'LEANSTRAL_UNAVAILABLE',
            detail: result.error.message,
          });
          return;
        }
        res.status(200).json({ success: true, result: result.data });
      } catch (err: unknown) {
        sendProblemCode(req, res, 'SERVICE_UNAVAILABLE', {
          error: 'LEANSTRAL_UNAVAILABLE',
          detail: getErrorMessage(err),
        });
      }
    }
  );

  // POST /api/v1/autocorrect/python-specialized (L3 Python PyFixer)
  router.post(
    '/python-specialized',
    validateRequest({ body: CodeOnlySchema }),
    async (_req: Request, res: Response): Promise<void> => {
      const { body } = getValidated<
        Record<string, string>,
        Record<string, unknown>,
        z.infer<typeof CodeOnlySchema>
      >(res);
      const result = await repairPythonWithContractGate(body.code);
      res.status(200).json({ success: true, result });
    }
  );

  // POST /api/v1/autocorrect/cloud (L4 AXLE)
  router.post(
    '/cloud',
    validateRequest({ body: CloudRepairSchema }),
    async (req: Request, res: Response): Promise<void> => {
      const { body } = getValidated<
        Record<string, string>,
        Record<string, unknown>,
        z.infer<typeof CloudRepairSchema>
      >(res);

      try {
        const result = await axleRepairService.repairProofCloud(body.brokenProof, body.consentGiven ?? false);
        if (result.rateLimited) {
          const retryAfter = result.retryAfterSeconds ?? 60;
          sendProblemCode(
            req,
            res,
            'RATE_LIMIT_EXCEEDED',
            {
              error: 'RATE_LIMITED',
              detail: result.error ?? 'Rate limit exceeded.',
              retryAfter: result.retryAfterSeconds,
            },
            { 'Retry-After': String(retryAfter) }
          );
          return;
        }
        res.status(200).json({ success: true, result });
      } catch (err: unknown) {
        const isConsentErr =
          (err as { code?: string }).code === 'CONSENT_REQUIRED' ||
          (err as { statusCode?: number }).statusCode === 403;
        if (isConsentErr) {
          sendProblemCode(req, res, 'FORBIDDEN_OPERATION', {
            error: 'CONSENT_REQUIRED',
            detail: err instanceof Error ? err.message : 'User consent mandatory',
          });
          return;
        }
        sendProblemCode(req, res, 'BAD_GATEWAY', {
          error: 'AXLE_REPAIR_FAILED',
          detail: getErrorMessage(err),
        });
      }
    }
  );

  // POST /api/v1/autocorrect/certified-cas (L5 Veriphy)
  router.post(
    '/certified-cas',
    validateRequest({ body: CertifiedCasSchema }),
    async (req: Request, res: Response): Promise<void> => {
      const { body } = getValidated<
        Record<string, string>,
        Record<string, unknown>,
        z.infer<typeof CertifiedCasSchema>
      >(res);

      try {
        const result = await veriphyClient.certifyAlgebraicGoal(body.goal);
        res.status(200).json({ success: true, result });
      } catch (err: unknown) {
        const isSageErr =
          (err as { code?: string }).code === 'SAGE_UNAVAILABLE' ||
          (err as { statusCode?: number }).statusCode === 503;
        if (isSageErr) {
          sendProblemCode(req, res, 'SERVICE_UNAVAILABLE', {
            error: 'SAGE_UNAVAILABLE',
            detail: 'SageMath 10.x binary not found on PATH.',
          });
          return;
        }
        sendProblemCode(req, res, 'INTERNAL_SERVER_ERROR', {
          error: 'VERIPHY_CERTIFICATION_FAILED',
          detail: getErrorMessage(err),
        });
      }
    }
  );

  return router;
}
