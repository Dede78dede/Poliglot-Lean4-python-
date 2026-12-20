/**
 * Central Express RFC 9457 Problem Details Error Handler & Helpers
 *
 * Ensures consistent `application/problem+json` serialization across all routes
 * and safely catches unhandled route errors, BridgeErrors, ZodErrors, and malformed JSON bodies.
 */

import type { NextFunction, Request, Response } from 'express';
import {
  ERROR_REGISTRY,
  createProblemDetails,
  type ErrorCode,
  type ProblemDetails,
} from '../../../shared/errors/error-registry';
import { createLogger } from '../../../shared/logging/logger';
import { getErrorMessage } from '../../../shared/errors/error-utils';
import { extractCorrelationId } from './validate-request';
import {
  classifyDomainObjectError,
  classifyMessageError,
  classifyStructuredError,
  type DomainErrorShape,
} from './error-classifiers';

const logger = createLogger('http-error-handler');

export function sendProblem(
  res: Response,
  problem: ProblemDetails,
  extraHeaders?: Readonly<Record<string, string>>,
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
  extraHeaders?: Readonly<Record<string, string>>,
): void {
  const correlationId = extractCorrelationId(req);
  const problem = createProblemDetails(ERROR_REGISTRY[code], correlationId, details);
  sendProblem(res, problem, extraHeaders);
}

export function centralErrorHandler(
  err: unknown,
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  if (res.headersSent) {
    next(err);
    return;
  }

  const correlationId = extractCorrelationId(req);

  const structured = classifyStructuredError(err, correlationId);
  if (structured) {
    sendProblem(res, structured.problem, structured.extraHeaders);
    return;
  }

  const message = getErrorMessage(err);

  if (typeof err === 'object' && err !== null) {
    const domainClassified = classifyDomainObjectError(err as DomainErrorShape, correlationId, message);
    if (domainClassified) {
      sendProblem(res, domainClassified.problem, domainClassified.extraHeaders);
      return;
    }
  }

  const messageClassified = classifyMessageError(message, correlationId);
  if (messageClassified) {
    sendProblem(res, messageClassified.problem, messageClassified.extraHeaders);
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
