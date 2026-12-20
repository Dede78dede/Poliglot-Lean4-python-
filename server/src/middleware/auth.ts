/**
 * Authentication & RBAC Middleware (Sprint 3 S3.2)
 *
 * Epistemic & Security Rules:
 * 1. Requires valid Bearer token validated by TokenVault (tenant-bound).
 * 2. Bans URL query-parameter token auth (?token=) globally (use POST /api/v1/auth/stream-ticket).
 * 3. Zero silent fallbacks to APP_ROLES.ADMIN and zero static CI secret literals.
 * 4. Enforces single-tenant membership: explicit X-Tenant-Id differing from the token's
 *    bound tenantId is rejected with 403 FORBIDDEN_OPERATION.
 * 5. CI test bypass header X-Polyglot-Test-Secret is permitted ONLY when
 *    NODE_ENV === 'test' AND ALLOW_CI_BYPASS === 'true' AND POLYGLOT_CI_TEST_SECRET is configured.
 * 6. Attaches authoritative `principal` and `tenantContext` onto the request.
 */

import crypto from 'node:crypto';
import type { Request, Response, NextFunction, RequestHandler } from 'express';
import { tokenVault, type TokenVault } from '../services/auth/token-vault';
import { securityEvents } from '../services/auth/auth-security-events';
import { ERROR_REGISTRY, createProblemDetails } from '../../../shared/errors/error-registry';
import { APP_ROLES, hasRole, isValidAppRole, type AppRole } from '../../../shared/auth/roles';
import {
  buildWwwAuthenticateHeader,
  isAllowedOrigin,
} from '../../../shared/security/mcp-origin';
import {
  DEFAULT_TENANT_ID,
  resolveDefaultTenantId,
  resolveTenantId,
  type AuthenticatedPrincipal,
  type PersistenceDialect,
  type TenantContext,
} from '../persistence/persistence-types';

export interface AuthenticatedRequest extends Request {
  userTokenId?: string;
  userId?: string;
  userRole?: AppRole;
  userBaseRole?: AppRole;
  tenantId?: string;
  tenantContext?: TenantContext;
  principal?: AuthenticatedPrincipal;
  mcpAuthenticated?: boolean;
}

export function resolveIsolationMode(dialect?: PersistenceDialect): TenantContext['isolationMode'] {
  if (dialect === 'postgres') return 'postgres_rls';
  if (dialect === 'sqlite') return 'sqlite_where';
  return 'memory';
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
  readonly vault?: TokenVault;
  readonly isolationMode?: TenantContext['isolationMode'];
}

function safeCompareToken(supplied: string, expected: string): boolean {
  const a = Buffer.from(supplied, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function attachPrincipal(
  authReq: AuthenticatedRequest,
  principal: AuthenticatedPrincipal,
  isolationMode: TenantContext['isolationMode'],
): void {
  authReq.principal = principal;
  authReq.tenantContext = {
    tenantId: principal.tenantId,
    isolationMode,
  };
  authReq.tenantId = principal.tenantId;
  authReq.userTokenId = principal.tokenId;
  authReq.userId = principal.userId;
  authReq.userRole = principal.role;
  authReq.userBaseRole = principal.baseRole;
}

function authenticateRequest(
  req: Request,
  res: Response,
  next: NextFunction,
  options: AuthEvalOptions = {},
): void {
  const authReq = req as AuthenticatedRequest;
  const vault = options.vault ?? tokenVault;
  const isolationMode = options.isolationMode ?? 'memory';
  const correlationId = (req.headers['x-correlation-id'] as string) || crypto.randomUUID();

  const sendUnauthorized = (problem: ReturnType<typeof createProblemDetails>): void => {
    if (options.wwwAuthenticateHeader) {
      res.setHeader('WWW-Authenticate', options.wwwAuthenticateHeader);
    }
    res.status(401).json(problem);
  };

  // Ban ?token= query parameter authentication globally (RFC 6750 / Sprint 3 S3.2)
  if (req.query && req.query['token'] !== undefined) {
    securityEvents.emitAuthDenied(undefined, req.ip, req.path);
    const problem = createProblemDetails(ERROR_REGISTRY.UNAUTHORIZED_ACCESS, correlationId, {
      reason: 'Query-parameter token authentication (?token=) is forbidden. Use Authorization: Bearer or single-use stream tickets.',
    });
    sendUnauthorized(problem);
    return;
  }

  let explicitTenantHeader: string | undefined;
  const rawTenantHeader = req.headers['x-tenant-id'];
  if (rawTenantHeader !== undefined) {
    const rawStr = Array.isArray(rawTenantHeader) ? rawTenantHeader[0] : rawTenantHeader;
    if (typeof rawStr === 'string' && rawStr.trim().length > 0) {
      try {
        explicitTenantHeader = resolveTenantId(rawStr);
      } catch {
        const problem = createProblemDetails(ERROR_REGISTRY.INVALID_JSON_INPUT, correlationId, {
          reason: 'Invalid X-Tenant-Id header format. Expected 1-64 characters matching [a-zA-Z0-9._-].',
        });
        res.status(400).json(problem);
        return;
      }
    }
  }

  const testSecret = req.headers['x-polyglot-test-secret'];
  if (typeof testSecret === 'string' && testSecret.length > 0) {
    const isTestEnv = process.env.NODE_ENV === 'test';
    const isBypassAllowed = process.env.ALLOW_CI_BYPASS === 'true';
    const configuredCiSecret = process.env.POLYGLOT_CI_TEST_SECRET?.trim();

    if (isTestEnv && isBypassAllowed && configuredCiSecret && safeCompareToken(testSecret, configuredCiSecret)) {
      const ciTenantId = explicitTenantHeader ?? resolveDefaultTenantId();
      attachPrincipal(
        authReq,
        {
          tokenId: 'ci-test-bypass',
          userId: 'ci-test-bypass',
          role: APP_ROLES.ADMIN,
          baseRole: APP_ROLES.ADMIN,
          tenantId: ciTenantId,
          authType: 'ci-test-bypass',
        },
        isolationMode,
      );
      next();
      return;
    }

    securityEvents.emitBypassAttempt(req.ip, req.path);
    const problem = createProblemDetails(ERROR_REGISTRY.UNAUTHORIZED_ACCESS, correlationId, {
      reason: 'CI test bypass secret is forbidden unless explicitly enabled with POLYGLOT_CI_TEST_SECRET in test mode.',
    });
    sendUnauthorized(problem);
    return;
  }

  let rawToken: string | undefined;
  const authHeader = req.headers['authorization'];
  if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    rawToken = authHeader.slice(7).trim();
  }

  if (!rawToken) {
    securityEvents.emitAuthDenied(undefined, req.ip, req.path);
    const problem = createProblemDetails(ERROR_REGISTRY.UNAUTHORIZED_ACCESS, correlationId, {
      reason: 'Missing Authorization header with Bearer token.',
    });
    sendUnauthorized(problem);
    return;
  }

  const finalizeValidation = (validation: ReturnType<TokenVault['validateToken']>): void => {
    if (!validation.valid || !validation.role || !isValidAppRole(validation.role)) {
      securityEvents.emitAuthDenied(validation.tokenId, req.ip, req.path);
      const problem = createProblemDetails(ERROR_REGISTRY.UNAUTHORIZED_ACCESS, correlationId, {
        reason: validation.expired ? 'Session Bearer token has expired.' : 'Invalid or revoked Bearer token.',
      });
      sendUnauthorized(problem);
      return;
    }

    const tokenTenantId = validation.tenantId ?? resolveDefaultTenantId();
    if (explicitTenantHeader !== undefined && explicitTenantHeader !== tokenTenantId) {
      securityEvents.emitAuthDenied(validation.tokenId, req.ip, req.path);
      const problem = createProblemDetails(ERROR_REGISTRY.FORBIDDEN_OPERATION, correlationId, {
        reason: `Token is bound to tenant '${tokenTenantId}' and cannot access X-Tenant-Id '${explicitTenantHeader}'.`,
      });
      res.status(403).json(problem);
      return;
    }

    const activeRole = validation.role;
    const baseRole = validation.baseRole && isValidAppRole(validation.baseRole) ? validation.baseRole : activeRole;
    attachPrincipal(
      authReq,
      {
        tokenId: validation.tokenId ?? 'token-session',
        userId: validation.userId ?? validation.tokenId ?? 'token-session',
        role: activeRole,
        baseRole,
        tenantId: tokenTenantId,
        authType: validation.authType ?? 'api-key',
      },
      isolationMode,
    );
    next();
  };

  if (vault.hasAsyncPersistence()) {
    void vault
      .validateTokenAsync(rawToken, explicitTenantHeader)
      .then(finalizeValidation)
      .catch(next);
    return;
  }

  finalizeValidation(vault.validateToken(rawToken));
}

export function createAuthMiddleware(
  vault: TokenVault = tokenVault,
  isolationMode: TenantContext['isolationMode'] = 'memory',
): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    authenticateRequest(req, res, next, { vault, isolationMode });
  };
}

export function authMiddleware(req: Request, res: Response, next: NextFunction): void {
  authenticateRequest(req, res, next, { vault: tokenVault, isolationMode: 'memory' });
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

export function createMcpAuthMiddleware(
  vault: TokenVault = tokenVault,
  isolationMode: TenantContext['isolationMode'] = 'memory',
): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    const authReq = req as AuthenticatedRequest;
    authReq.mcpAuthenticated = false;
    const wwwAuthenticateHeader = buildWwwAuthenticateHeader(req.headers);

    if (req.query && req.query['token'] !== undefined) {
      const correlationId = (req.headers['x-correlation-id'] as string) || crypto.randomUUID();
      securityEvents.emitAuthDenied(undefined, req.ip, req.path);
      res.setHeader('WWW-Authenticate', wwwAuthenticateHeader);
      res.status(401).json(
        createProblemDetails(ERROR_REGISTRY.UNAUTHORIZED_ACCESS, correlationId, {
          reason: 'Query-parameter token authentication (?token=) is forbidden on MCP endpoints.',
        }),
      );
      return;
    }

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
        let tenantId = resolveDefaultTenantId();
        try {
          if (req.headers['x-tenant-id']) {
            tenantId = resolveTenantId(req.headers['x-tenant-id']);
          }
        } catch {
          const correlationId = (req.headers['x-correlation-id'] as string) || crypto.randomUUID();
          res.status(400).json(
            createProblemDetails(ERROR_REGISTRY.INVALID_JSON_INPUT, correlationId, {
              reason: 'Invalid X-Tenant-Id header format.',
            }),
          );
          return;
        }
        attachPrincipal(
          authReq,
          {
            tokenId: 'mcp-dedicated-secret',
            userId: 'mcp-service',
            role: APP_ROLES.VERIFIER,
            baseRole: APP_ROLES.VERIFIER,
            tenantId,
            authType: 'mcp-secret',
          },
          isolationMode,
        );
        authReq.mcpAuthenticated = true;
        next();
        return;
      }
    }

    authenticateRequest(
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
        vault,
        isolationMode,
      },
    );
  };
}

export function mcpAuthMiddleware(req: Request, res: Response, next: NextFunction): void {
  createMcpAuthMiddleware(tokenVault, 'memory')(req, res, next);
}

export function requireRole(...allowedRoles: AppRole[]) {
  return function roleGuard(req: Request, res: Response, next: NextFunction): void {
    const authReq = req as AuthenticatedRequest;
    const correlationId = (req.headers['x-correlation-id'] as string) || crypto.randomUUID();
    const activeRole = authReq.principal?.role ?? authReq.userRole;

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
