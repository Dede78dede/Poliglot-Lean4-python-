/**
 * Composable Zod Request Validation Middleware
 *
 * Validates req.params, req.query, and req.body against canonical Zod schemas
 * and responds with standardized RFC 9457 ProblemDetails on failure.
 */

import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import {
  ERROR_REGISTRY,
  createProblemDetails,
  type ProblemDetails,
} from '../../../src/services/errors/error-registry';

export interface RequestValidationSchemas<
  TParams extends z.ZodTypeAny = z.ZodTypeAny,
  TQuery extends z.ZodTypeAny = z.ZodTypeAny,
  TBody extends z.ZodTypeAny = z.ZodTypeAny,
> {
  readonly params?: TParams;
  readonly query?: TQuery;
  readonly body?: TBody;
}

export interface ValidationIssueSummary {
  readonly target: 'params' | 'query' | 'body';
  readonly path: string;
  readonly code: string;
  readonly message: string;
}

export interface ValidateRequestOptions {
  readonly invalidStatus?: 400 | 422;
  readonly detailPrefix?: string;
}

export interface ValidatedData<P = unknown, Q = unknown, B = unknown> {
  readonly params: P;
  readonly query: Q;
  readonly body: B;
}

export function extractCorrelationId(req: Request): string {
  const headerVal = req.headers['x-correlation-id'];
  if (typeof headerVal === 'string' && headerVal.trim().length > 0) {
    return headerVal.trim();
  }
  return crypto.randomUUID();
}

export function buildValidationProblem(
  correlationId: string,
  issues: readonly ValidationIssueSummary[],
  options: ValidateRequestOptions = {}
): ProblemDetails {
  const status = options.invalidStatus ?? 400;
  const def = status === 422 ? ERROR_REGISTRY.UNPROCESSABLE_ENTITY : ERROR_REGISTRY.INVALID_JSON_INPUT;
  const issueText = issues
    .map((issue) => (issue.path ? `${issue.target}.${issue.path}: ${issue.message}` : `${issue.target}: ${issue.message}`))
    .join('; ');
  const detail = options.detailPrefix ? `${options.detailPrefix}: ${issueText}` : issueText || def.userMessage;

  return createProblemDetails(def, correlationId, {
    detail,
    validationErrors: issues,
  });
}

function mapZodIssues(
  target: 'params' | 'query' | 'body',
  issues: readonly z.ZodIssue[]
): ValidationIssueSummary[] {
  return issues.map((issue) => ({
    target,
    path: issue.path.map(String).join('.'),
    code: issue.code,
    message: issue.message,
  }));
}

export function validateRequest<
  TParams extends z.ZodTypeAny = z.ZodUnknown,
  TQuery extends z.ZodTypeAny = z.ZodUnknown,
  TBody extends z.ZodTypeAny = z.ZodUnknown,
>(
  schemas: RequestValidationSchemas<TParams, TQuery, TBody>,
  options: ValidateRequestOptions = {}
) {
  return function requestValidatorMiddleware(
    req: Request,
    res: Response,
    next: NextFunction
  ): void {
    const issues: ValidationIssueSummary[] = [];

    let parsedParams: unknown = req.params;
    let parsedQuery: unknown = req.query;
    let parsedBody: unknown = req.body;

    if (schemas.params) {
      const result = schemas.params.safeParse(req.params ?? {});
      if (!result.success) {
        issues.push(...mapZodIssues('params', result.error.issues));
      } else {
        parsedParams = result.data;
      }
    }

    if (schemas.query) {
      const result = schemas.query.safeParse(req.query ?? {});
      if (!result.success) {
        issues.push(...mapZodIssues('query', result.error.issues));
      } else {
        parsedQuery = result.data;
      }
    }

    if (schemas.body) {
      const result = schemas.body.safeParse(req.body ?? {});
      if (!result.success) {
        issues.push(...mapZodIssues('body', result.error.issues));
      } else {
        parsedBody = result.data;
      }
    }

    if (issues.length > 0) {
      const correlationId = extractCorrelationId(req);
      const problem = buildValidationProblem(correlationId, issues, options);
      res.setHeader('Content-Type', 'application/problem+json');
      res.setHeader('X-Correlation-ID', correlationId);
      res.status(problem.status).json(problem);
      return;
    }

    if (schemas.body) {
      req.body = parsedBody;
    }

    res.locals.validated = {
      params: parsedParams,
      query: parsedQuery,
      body: parsedBody,
    } satisfies ValidatedData;

    next();
  };
}

export function getValidated<
  P = Record<string, string>,
  Q = Record<string, unknown>,
  B = unknown,
>(res: Response): ValidatedData<P, Q, B> {
  return res.locals.validated as ValidatedData<P, Q, B>;
}
