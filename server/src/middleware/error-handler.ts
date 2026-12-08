/**
 * Central Express RFC 9457 Problem Details Error Handler & Helpers
 *
 * Ensures consistent `application/problem+json` serialization across all routes
 * and safely catches unhandled route errors, BridgeErrors, ZodErrors, and malformed JSON bodies.
 */

import type { NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import { BridgeError } from '../../../src/services/errors/bridge-error';
import {
  ERROR_REGISTRY,
  createProblemDetails,
  type ErrorCode,
  type ProblemDetails,
} from '../../../src/services/errors/error-registry';
import { createLogger } from '../../../src/services/logging/logger';
import { getErrorMessage } from '../../../shared/errors/error-utils';
import { extractCorrelationId } from './validate-request';

const logger = createLogger('http-error-handler');

interface BodyParserErrorShape {
  readonly type?: string;
  readonly status?: number;
  readonly statusCode?: number;
}

export function sendProblem(
  res: Response,
  problem: ProblemDetails,
  extraHeaders?: Readonly<Record<string, string>>
): void {
  res.setHeader('Content-Type', 'application/problem+json');
  res.setHeader('X-Correlation-ID', problem.correlationId);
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
    sendProblem(res, err.toProblemDetails());
    return;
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
    const bpErr = err as BodyParserErrorShape;
    if (bpErr.type === 'entity.parse.failed' || bpErr.status === 400) {
      const problem = createProblemDetails(ERROR_REGISTRY.INVALID_JSON_INPUT, correlationId, {
        detail: 'Malformed JSON request body.',
      });
      sendProblem(res, problem);
      return;
    }
  }

  if (typeof err === 'object' && err !== null) {
    const bpErr = err as BodyParserErrorShape;
    if (bpErr.type === 'entity.too.large' || bpErr.status === 413 || bpErr.statusCode === 413) {
      const problem = createProblemDetails(ERROR_REGISTRY.PAYLOAD_TOO_LARGE, correlationId);
      sendProblem(res, problem);
      return;
    }
  }

  const message = getErrorMessage(err);
  logger.error(`Unhandled error on ${req.method} ${req.originalUrl}`, correlationId, {
    error: message,
  });

  const problem = createProblemDetails(ERROR_REGISTRY.INTERNAL_SERVER_ERROR, correlationId, {
    detail: message || ERROR_REGISTRY.INTERNAL_SERVER_ERROR.userMessage,
  });
  sendProblem(res, problem);
}
