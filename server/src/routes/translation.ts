/**
 * Translation Express Routes (Phase 12, Sprint 12.3 — Express 5 Error Propagation & RFC 9457)
 */

import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { translationFidelityGate, type FidelityCheckRequest } from '../../../src/services/translation/fidelity-gate';
import { lp2Adapter } from '../../../src/services/translation/lp2-adapter';
import { automationMetrics } from '../../../src/services/proof/metrics/automation-metrics';
import { FidelityCheckRequestSchema, Lp2TranslationRequestSchema } from '../../../src/types/contracts';
import { BridgeError } from '../../../shared/errors/bridge-error';
import { validateRequest, getValidated, extractCorrelationId } from '../middleware/validate-request';
import { sendProblem, sendProblemCode } from '../middleware/error-handler';
import { getErrorMessage } from '../../../shared/errors/error-utils';

export const translationRouter = Router();

function ensureLp2Enabled(req: Request, res: Response, next: NextFunction): void {
  if (!lp2Adapter.isEnabled()) {
    sendProblemCode(req, res, 'FEATURE_DISABLED', {
      detail: 'LP² adapter is disabled by feature flag ENABLE_LP2=false.',
    });
    return;
  }
  next();
}

const FidelityCheckRouteBodySchema = FidelityCheckRequestSchema.extend({
  direction: z.enum(['python-to-lean', 'lean-to-python', 'py2lean', 'lean2py']),
  tests: z.array(z.object({ input: z.unknown(), expectedOutput: z.unknown().optional() })).optional(),
  assuranceData: z
    .object({
      claims: z.array(z.string()).optional(),
      assumptions: z.array(z.string()).optional(),
    })
    .optional(),
});

type FidelityCheckRouteBody = z.infer<typeof FidelityCheckRouteBodySchema>;

function normalizeFidelityDirection(direction: FidelityCheckRouteBody['direction']): FidelityCheckRequest['direction'] {
  if (direction === 'py2lean') return 'python-to-lean';
  if (direction === 'lean2py') return 'lean-to-python';
  return direction;
}

interface HttpStatusErrorLike {
  readonly httpStatus: number;
  readonly code: string;
}

function hasHttpStatusCodeError(err: unknown): err is HttpStatusErrorLike {
  if (typeof err !== 'object' || err === null) {
    return false;
  }
  const candidate = err as { readonly httpStatus?: unknown; readonly code?: unknown };
  return typeof candidate.httpStatus === 'number' && typeof candidate.code === 'string';
}

translationRouter.post(
  '/fidelity-check',
  validateRequest({ body: FidelityCheckRouteBodySchema }),
  async (_req, res) => {
    const { body } = getValidated<Record<string, string>, Record<string, unknown>, FidelityCheckRouteBody>(res);
    const direction = normalizeFidelityDirection(body.direction);
    const request: FidelityCheckRequest = {
      direction,
      source: body.source,
      target: body.target,
      sourceLanguage:
        body.sourceLanguage === 'python' || body.sourceLanguage === 'lean4'
          ? body.sourceLanguage
          : direction === 'python-to-lean'
            ? 'python'
            : 'lean4',
      ...(body.tests !== undefined ? { tests: body.tests } : {}),
      ...(body.assuranceData !== undefined ? { assuranceData: body.assuranceData } : {}),
    };
    // Express 5 automatically forwards async rejections to centralErrorHandler.
    const result = await translationFidelityGate.check(request);
    automationMetrics.recordTranslation(result.passed);
    return res.json(result);
  }
);

translationRouter.post(
  '/lp2',
  ensureLp2Enabled,
  validateRequest({ body: Lp2TranslationRequestSchema }),
  async (req, res) => {
    try {
      const { body } = getValidated<
        Record<string, string>,
        Record<string, unknown>,
        z.infer<typeof Lp2TranslationRequestSchema>
      >(res);

      const result =
        body.direction === 'py2lean'
          ? await lp2Adapter.pyToLean(body.source)
          : await lp2Adapter.leanToPy(body.source);

      return res.json(result);
    } catch (err: unknown) {
      if (err instanceof BridgeError) {
        sendProblem(res, err.toProblemDetails());
        return;
      }
      if (hasHttpStatusCodeError(err)) {
        const correlationId = extractCorrelationId(req);
        sendProblem(res, {
          type: `https://polyglot.dev/errors/${err.code.toLowerCase().replace(/_/g, '-')}`,
          title: err.code,
          status: err.httpStatus,
          detail: getErrorMessage(err),
          code: err.code,
          correlationId,
          retryable: false,
          category: 'bridge',
        });
        return;
      }
      throw err;
    }
  }
);
