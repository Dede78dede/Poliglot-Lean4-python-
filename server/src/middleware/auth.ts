/**
 * Authentication & RBAC Middleware
 *
 * Epistemic & Security Rules:
 * 1. Requires valid Bearer token from TokenVault.
 * 2. CI test bypass header X-Polyglot-Test-Secret is permitted ONLY when
 *    NODE_ENV === 'test' AND ALLOW_CI_BYPASS === 'true'.
 * 3. Any bypass attempt in production or unauthorized environments yields 401
 *    and logs a security violation via securityEvents.emitBypassAttempt().
 * 4. SSE fallback allows ?token= query parameter with warning.
 * 5. Enforces role-based authorization via requireRole(...roles).
 */

import crypto from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
import { tokenVault } from '../services/auth/token-vault';
import { securityEvents } from '../services/auth/auth-security-events';
import { ERROR_REGISTRY, createProblemDetails } from '../../../shared/errors/error-registry';
import { APP_ROLES, hasRole, type AppRole } from '../../../shared/auth/roles';
import { createLogger } from '../../../shared/logging/logger';

import {
  buildWwwAuthenticateHeader,
  isAllowedOrigin,
} from '../../../shared/security/mcp-origin';
import { DEFAULT_TENANT_ID, resolveTenantId } from '../persistence/persistence-types';

const logger = createLogger('auth-middleware');

const DEFAULT_CI_TEST_SECRET = 'polyglot-ci-test-2026';

export interface AuthenticatedRequest extends Request {
  userTokenId?: string;
  userId?: string;
  userRole?: AppRole;
  userBaseRole?: AppRole;
  tenantId?: string;
  mcpAuthenticated?: boolean;
}

export function extractRequestTenantId(req: Request): string {
  const authReq = req as AuthenticatedRequest;
  if (authReq.tenantId) {
    return authReq.tenantId;
  }
  const raw = req.headers['x-tenant-id'];
  try {
    return resolveTenantId(raw);
  } catch {
    return DEFAULT_TENANT_ID;
  }
}

interface AuthEvalOptions {
  readonly wwwAuthenticateHeader?: string;
  readonly allowQueryToken?: boolean;
}

function safeCompareToken(supplied: string, expected: string): boolean {
  const a = Buffer.from(supplied, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function authenticateRequest(
  req: Request,
  res: Response,
  next: NextFunction,
  options: AuthEvalOptions = {}
): void {
  const authReq = req as AuthenticatedRequest;
  const correlationId = (req.headers['x-correlation-id'] as string) || crypto.randomUUID();
  const expectedCiSecret = process.env.POLYGLOT_CI_TEST_SECRET?.trim() || DEFAULT_CI_TEST_SECRET;
  const sendUnauthorized = (problem: ReturnType<typeof createProblemDetails>): void => {
    if (options.wwwAuthenticateHeader) {
      res.setHeader('WWW-Authenticate', options.wwwAuthenticateHeader);
    }
    res.status(401).json(problem);
  };

  try {
    authReq.tenantId = resolveTenantId(req.headers['x-tenant-id']);
  } catch {
    const problem = createProblemDetails(ERROR_REGISTRY.INVALID_JSON_INPUT, correlationId, {
      reason: 'Invalid X-Tenant-Id header format. Expected 1-64 characters matching [a-zA-Z0-9._-].',
    });
    res.status(400).json(problem);
    return;
  }

  const testSecret = req.headers['x-polyglot-test-secret'];
  if (typeof testSecret === 'string' && (testSecret === expectedCiSecret || testSecret === DEFAULT_CI_TEST_SECRET)) {
    const isTestEnv = process.env.NODE_ENV === 'test';
    const isBypassAllowed = process.env.ALLOW_CI_BYPASS === 'true';

    if (isTestEnv && isBypassAllowed) {
      authReq.userTokenId = 'ci-test-bypass';
      authReq.userId = 'ci-test-bypass';
      authReq.userRole = APP_ROLES.ADMIN;
      authReq.userBaseRole = APP_ROLES.ADMIN;
      return next();
    }

    securityEvents.emitBypassAttempt(req.ip, req.path);
    const problem = createProblemDetails(ERROR_REGISTRY.UNAUTHORIZED_ACCESS, correlationId, {
      reason: 'CI test bypass secret is forbidden in production or non-test environments.',
    });
    sendUnauthorized(problem);
    return;
  }

  let rawToken: string | undefined;
  const authHeader = req.headers['authorization'];
  if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    rawToken = authHeader.slice(7).trim();
  } else if (options.allowQueryToken !== false && typeof req.query.token === 'string') {
    rawToken = req.query.token.trim();
    if (process.env.NODE_ENV !== 'test') {
      logger.warn('Token passed via URL query parameter', correlationId, { path: req.path });
    }
  }

  if (!rawToken) {
    securityEvents.emitAuthDenied(undefined, req.ip, req.path);
    const problem = createProblemDetails(ERROR_REGISTRY.UNAUTHORIZED_ACCESS, correlationId, {
      reason: 'Missing Authorization header with Bearer token.',
    });
    sendUnauthorized(problem);
    return;
  }

  const validation = tokenVault.validateToken(rawToken);
  if (!validation.valid) {
    securityEvents.emitAuthDenied(validation.tokenId, req.ip, req.path);
    const problem = createProblemDetails(ERROR_REGISTRY.UNAUTHORIZED_ACCESS, correlationId, {
      reason: validation.expired ? 'Session Bearer token has expired.' : 'Invalid or revoked Bearer token.',
    });
    sendUnauthorized(problem);
    return;
  }

  authReq.userTokenId = validation.tokenId;
  authReq.userId = validation.userId ?? validation.tokenId;
  authReq.userRole = validation.role ?? APP_ROLES.ADMIN;
  authReq.userBaseRole = validation.baseRole ?? authReq.userRole;
  return next();
}

export function authMiddleware(req: Request, res: Response, next: NextFunction): void {
  authenticateRequest(req, res, next);
}

/**
 * MCP 2026-07-28 Strict Origin Guard:
 * - If Origin header is present, validates strictly against allowed origins / loopback / Host;
 *   untrusted origins receive 403 Forbidden (RFC 9457 ProblemDetails).
 * - If Origin header is absent (non-browser CLI/agent clients), delegates to mcpAuthMiddleware
 *   which requires valid Bearer / X-Mcp-Token credentials.
 */
export function mcpOriginMiddleware(req: Request, res: Response, next: NextFunction): void {
  const rawOrigin = req.headers['origin'];
  const origin = typeof rawOrigin === 'string'
    ? rawOrigin
    : Array.isArray(rawOrigin) && typeof rawOrigin[0] === 'string'
      ? rawOrigin[0]
      : undefined;

  if (origin !== undefined && !isAllowedOrigin(origin, req.headers.host)) {
    const correlationId = (req.headers['x-correlation-id'] as string) || crypto.randomUUID();
    securityEvents.emitAuthDenied(undefined, req.ip, req.path);
    const problem = createProblemDetails(ERROR_REGISTRY.FORBIDDEN_OPERATION, correlationId, {
      reason: 'Untrusted Origin header rejected on MCP endpoint.',
    });
    res.setHeader('Content-Type', 'application/problem+json');
    res.setHeader('X-Correlation-ID', correlationId);
    res.status(403).json(problem);
    return;
  }

  next();
}

/**
 * Protects MCP HTTP transport endpoints (/mcp and /api/v1/mcp).
 * Accepts either:
 * 1. Dedicated server-to-server token configured via POLYGLOT_MCP_SERVER_TOKEN
 *    (supplied in Authorization: Bearer <token> or X-Mcp-Token header)
 * 2. Valid authenticated session Bearer token from TokenVault
 * All 401 challenges include RFC 9728 WWW-Authenticate resource_metadata hints.
 */
export function mcpAuthMiddleware(req: Request, res: Response, next: NextFunction): void {
  const authReq = req as AuthenticatedRequest;
  authReq.mcpAuthenticated = false;
  const wwwAuthenticateHeader = buildWwwAuthenticateHeader(req.headers);
  const dedicatedSecret = process.env['POLYGLOT_MCP_SERVER_TOKEN']?.trim();

  if (dedicatedSecret) {
    const authHeader = req.headers['authorization'];
    const bearer = typeof authHeader === 'string' && authHeader.startsWith('Bearer ')
      ? authHeader.slice(7).trim()
      : undefined;
    const mcpHeader = typeof req.headers['x-mcp-token'] === 'string'
      ? req.headers['x-mcp-token'].trim()
      : undefined;
    const candidate = mcpHeader || bearer;

    if (candidate && safeCompareToken(candidate, dedicatedSecret)) {
      authReq.userTokenId = 'mcp-dedicated-secret';
      authReq.userId = 'mcp-service';
      authReq.userRole = APP_ROLES.VERIFIER;
      authReq.userBaseRole = APP_ROLES.VERIFIER;
      authReq.mcpAuthenticated = true;
      return next();
    }
  }

  return authenticateRequest(
    req,
    res,
    (err?: unknown) => {
      if (err) {
        next(err);
        return;
      }
      authReq.mcpAuthenticated = true;
      next();
    },
    {
      wwwAuthenticateHeader,
      allowQueryToken: false,
    }
  );
}

export function requireRole(...allowedRoles: AppRole[]) {
  return function roleGuard(req: Request, res: Response, next: NextFunction): void {
    const authReq = req as AuthenticatedRequest;
    const correlationId = (req.headers['x-correlation-id'] as string) || crypto.randomUUID();
    const activeRole = authReq.userRole;

    if (!activeRole) {
      securityEvents.emitAuthDenied(authReq.userTokenId, req.ip, req.path);
      const problem = createProblemDetails(ERROR_REGISTRY.UNAUTHORIZED_ACCESS, correlationId, {
        reason: 'Authentication context is missing for RBAC evaluation.',
      });
      res.status(401).json(problem);
      return;
    }

    if (!hasRole(activeRole, allowedRoles)) {
      securityEvents.emitAuthDenied(authReq.userTokenId, req.ip, req.path);
      const problem = createProblemDetails(ERROR_REGISTRY.FORBIDDEN_OPERATION, correlationId, {
        reason: `Role '${activeRole}' is not authorized. Required role: ${allowedRoles.join(' | ')}.`,
        activeRole,
        requiredRoles: allowedRoles,
      });
      res.status(403).json(problem);
      return;
    }

    next();
  };
}
