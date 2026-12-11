/**
 * Central Express RFC 9457 Problem Details Error Handler & Helpers
 *
 * Ensures consistent `application/problem+json` serialization across all routes
 * and safely catches unhandled route errors, BridgeErrors, ZodErrors, and malformed JSON bodies.
 */

import type { NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import { BridgeError } from '../../../shared/errors/bridge-error';
import {
  ERROR_REGISTRY,
  createProblemDetails,
  type ErrorCode,
  type ProblemDetails,
} from '../../../shared/errors/error-registry';
import { createLogger } from '../../../shared/logging/logger';
import { getErrorMessage } from '../../../shared/errors/error-utils';
import { extractCorrelationId } from './validate-request';

const logger = createLogger('http-error-handler');

interface DomainErrorShape {
  readonly type?: string;
  readonly status?: number;
  readonly statusCode?: number;
  readonly code?: string;
  readonly message?: string;
  readonly retryAfter?: number;
  readonly retryAfterSeconds?: number;
  readonly validationErrors?: readonly unknown[];
  readonly toProblemDetails?: () => ProblemDetails;
}

export function sendProblem(
  res: Response,
  problem: ProblemDetails,
  extraHeaders?: Readonly<Record<string, string>>
): void {
  res.setHeader('Content-Type', 'application/problem+json');
  if (typeof problem.correlationId === 'string' && problem.correlationId.length > 0) {
    res.setHeader('X-Correlation-ID', problem.correlationId);
  }
  if (extraHeaders) {
    for (const [k, v] of Object.entries(extraHeaders)) {
      res.setHeader(k, v);
    }
  }
  res.status(problem.status).json(problem);
}

export function sendProblemCode(
  req: Request,
  res: Response,
  code: ErrorCode,
  details?: Readonly<Record<string, unknown>>,
  extraHeaders?: Readonly<Record<string, string>>
): void {
  const correlationId = extractCorrelationId(req);
  const problem = createProblemDetails(ERROR_REGISTRY[code], correlationId, details);
  sendProblem(res, problem, extraHeaders);
}

export function centralErrorHandler(
  err: unknown,
  req: Request,
  res: Response,
  next: NextFunction
): void {
  if (res.headersSent) {
    next(err);
    return;
  }

  const correlationId = extractCorrelationId(req);

  if (err instanceof BridgeError) {
    const pd = err.toProblemDetails();
    sendProblem(res, pd.correlationId ? pd : { ...pd, correlationId });
    return;
  }

  if (typeof err === 'object' && err !== null) {
    const candidate = err as {
      readonly toProblemDetails?: (cid?: string) => ProblemDetails;
    };
    if (typeof candidate.toProblemDetails === 'function') {
      const pd = candidate.toProblemDetails(correlationId);
      sendProblem(res, pd.correlationId ? pd : { ...pd, correlationId });
      return;
    }
  }

  if (err instanceof z.ZodError) {
    const problem = createProblemDetails(ERROR_REGISTRY.INVALID_JSON_INPUT, correlationId, {
      detail: err.issues.map((i) => `${i.path.map(String).join('.')}: ${i.message}`).join('; '),
      validationErrors: err.issues,
    });
    sendProblem(res, problem);
    return;
  }

  if (err instanceof SyntaxError && typeof err === 'object' && err !== null) {
    const bpErr = err as DomainErrorShape;
    if (bpErr.type === 'entity.parse.failed' || bpErr.status === 400) {
      const problem = createProblemDetails(ERROR_REGISTRY.INVALID_JSON_INPUT, correlationId, {
        detail: 'Malformed JSON request body.',
      });
      sendProblem(res, problem);
      return;
    }
  }

  const message = getErrorMessage(err);

  if (typeof err === 'object' && err !== null) {
    const domainErr = err as DomainErrorShape;
    const status = domainErr.status ?? domainErr.statusCode;

    if (domainErr.type === 'entity.too.large' || status === 413) {
      sendProblem(res, createProblemDetails(ERROR_REGISTRY.PAYLOAD_TOO_LARGE, correlationId));
      return;
    }

    if (domainErr.code === 'LEAN_BEAM_TOOLCHAIN_UNSUPPORTED') {
      sendProblem(
        res,
        createProblemDetails(ERROR_REGISTRY.LEAN_BEAM_TOOLCHAIN_UNSUPPORTED, correlationId, {
          detail: message,
        })
      );
      return;
    }

    if (domainErr.code === 'LEAN_BEAM_UNAVAILABLE') {
      sendProblem(
        res,
        createProblemDetails(ERROR_REGISTRY.LEAN_BEAM_UNAVAILABLE, correlationId, {
          detail: message,
        })
      );
      return;
    }

    if (domainErr.code === 'CONSENT_REQUIRED' || status === 403) {
      sendProblem(
        res,
        createProblemDetails(ERROR_REGISTRY.FORBIDDEN_OPERATION, correlationId, {
          error: 'CONSENT_REQUIRED',
          detail: message,
        })
      );
      return;
    }

    if (domainErr.code === 'RATE_LIMITED' || status === 429) {
      const retryAfter = String(domainErr.retryAfter ?? domainErr.retryAfterSeconds ?? 60);
      sendProblem(
        res,
        createProblemDetails(ERROR_REGISTRY.RATE_LIMIT_EXCEEDED, correlationId, {
          detail: message,
        }),
        { 'Retry-After': retryAfter }
      );
      return;
    }

    if (
      domainErr.code === 'LEANPROBE_UNAVAILABLE' ||
      domainErr.code === 'SAGE_UNAVAILABLE' ||
      status === 503
    ) {
      sendProblem(
        res,
        createProblemDetails(ERROR_REGISTRY.SERVICE_UNAVAILABLE, correlationId, {
          ...(domainErr.code ? { error: domainErr.code } : {}),
          detail:
            domainErr.code === 'LEANPROBE_UNAVAILABLE'
              ? 'LeanProbe compiler daemon offline.'
              : domainErr.code === 'SAGE_UNAVAILABLE'
                ? 'SageMath 10.x binary not found on PATH.'
                : message,
        })
      );
      return;
    }

    if (status === 400 || Array.isArray(domainErr.validationErrors)) {
      sendProblem(
        res,
        createProblemDetails(ERROR_REGISTRY.INVALID_JSON_INPUT, correlationId, {
          ...(Array.isArray(domainErr.validationErrors)
            ? { error: 'ZIP_VALIDATION_FAILED', errors: domainErr.validationErrors }
            : {}),
          detail: message,
        })
      );
      return;
    }
  }

  if (message.includes('VALIDATION_FAILED') || message.startsWith('PATH_TRAVERSAL_REJECTED')) {
    sendProblem(
      res,
      createProblemDetails(ERROR_REGISTRY.INVALID_JSON_INPUT, correlationId, {
        ...(message.startsWith('PATH_TRAVERSAL_REJECTED')
          ? {
              type: 'https://polyglot.dev/errors/invalid-path',
              title: 'Path Traversal Rejected',
            }
          : {}),
        detail: message,
      })
    );
    return;
  }

  if (message.includes('TIMEOUT')) {
    sendProblem(
      res,
      createProblemDetails(ERROR_REGISTRY.REQUEST_TIMEOUT, correlationId, {
        detail: 'Proof search deadline exceeded',
      }),
      { 'Retry-After': '30' }
    );
    return;
  }

  logger.error(`Unhandled error on ${req.method} ${req.originalUrl}`, correlationId, {
    error: message,
  });

  const problem = createProblemDetails(ERROR_REGISTRY.INTERNAL_SERVER_ERROR, correlationId, {
    detail: message || ERROR_REGISTRY.INTERNAL_SERVER_ERROR.userMessage,
  });
  sendProblem(res, problem);
}
