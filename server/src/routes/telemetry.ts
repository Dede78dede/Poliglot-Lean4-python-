/**
 * Telemetry Routes (Phase 11.2 & Phase 15 Wave 1 -> Sprint 4 Zod Middleware & RFC 9457)
 *
 * Implements:
 * - GET /api/v1/telemetry/trace/:traceId (fetch correlated trace with spans and logs)
 * - POST /api/v1/telemetry/spans (ingest spans from frontend tracer with Zod validation + redaction)
 */

import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { backendOtelEngine } from '../../../src/services/telemetry/otel-backend';
import { redactSensitiveData } from '../../../src/services/logging/logger';
import { TelemetrySpanPayloadSchema } from '../../../src/types/contracts';
import { validateRequest, getValidated } from '../middleware/validate-request';
import { sendProblemCode } from '../middleware/error-handler';
import { getErrorMessage } from '../../../shared/errors/error-utils';

const TraceIdParamSchema = z.object({
  traceId: z.string().min(1),
});

function ensureOtelEnabled(req: Request, res: Response, next: NextFunction): void {
  if (!backendOtelEngine.isEnabled()) {
    sendProblemCode(req, res, 'FEATURE_DISABLED', {
      feature: 'ENABLE_OTEL_NODE',
      detail: 'Backend OpenTelemetry is disabled by feature flag ENABLE_OTEL_NODE=false',
    });
    return;
  }
  next();
}

export function createTelemetryRouter(): Router {
  const router = Router();

  router.get(
    '/trace/:traceId',
    ensureOtelEnabled,
    validateRequest({ params: TraceIdParamSchema }),
    (req: Request, res: Response) => {
      try {
        const { traceId } = req.params as { traceId: string };
        const trace = backendOtelEngine.getTrace(traceId);
        if (!trace) {
          sendProblemCode(req, res, 'OTEL_TRACE_CORRELATION_FAILED', {
            traceId,
            detail: 'Trace ID not found or has expired from in-memory trace buffer',
          });
          return;
        }

        res.status(200).json(trace);
      } catch (err: unknown) {
        sendProblemCode(req, res, 'INTERNAL_SERVER_ERROR', { detail: getErrorMessage(err) });
      }
    }
  );

  router.post(
    '/spans',
    ensureOtelEnabled,
    validateRequest({ body: TelemetrySpanPayloadSchema }),
    (req: Request, res: Response) => {
      try {
        const { body } = getValidated<
          Record<string, string>,
          Record<string, unknown>,
          z.infer<typeof TelemetrySpanPayloadSchema>
        >(res);

        const now = Date.now();
        const sanitized = {
          ...body.span,
          startTime: body.span.startTime ?? now,
          endTime: body.span.endTime ?? now,
          attributes: (redactSensitiveData(body.span.attributes) as Record<string, unknown>) || {},
        };

        backendOtelEngine.recordSpan(sanitized);
        res.status(201).json({ success: true, spanId: sanitized.spanId });
      } catch (err: unknown) {
        sendProblemCode(req, res, 'INTERNAL_SERVER_ERROR', { detail: getErrorMessage(err) });
      }
    }
  );

  return router;
}
