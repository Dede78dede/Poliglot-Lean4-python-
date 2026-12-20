/**
 * Authentication & RBAC Express Routes (Sprint 3 S3.2)
 *
 * Public endpoints (mounted before authMiddleware, protected by authRateLimiter):
 * - GET /api/v1/auth/status
 * - POST /api/v1/auth/bootstrap
 * - POST /api/v1/auth/login
 *
 * Protected endpoints (mounted behind authMiddleware):
 * - GET /api/v1/auth/me
 * - POST /api/v1/auth/logout
 * - POST /api/v1/auth/switch-role
 * - POST /api/v1/auth/stream-ticket (issues single-use short-lived SSE/WS ticket)
 * - GET /api/v1/auth/users (admin)
 * - POST /api/v1/auth/users (admin)
 * - PATCH /api/v1/auth/users/:id/role (admin)
 * - DELETE /api/v1/auth/users/:id (admin)
 * - GET /api/v1/auth/tokens
 * - POST /api/v1/auth/tokens
 * - POST /api/v1/auth/tokens/:id/rotate
 * - POST /api/v1/auth/tokens/:id/revoke
 */

import { timingSafeEqual } from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { tokenVault, type TokenVault } from '../services/auth/token-vault';
import {
  APP_ROLES,
  ROLE_PERMISSIONS,
  isValidAppRole,
  type AppRole,
  type PublicUserAccount,
} from '../../../shared/auth/roles';
import {
  extractRequestTenantId,
  requireRole,
  type AuthenticatedRequest,
} from '../middleware/auth';
import { createRateLimitMiddleware } from '../middleware/rate-limit';
import { userStore, type UserStore } from '../services/auth/user-store';
import { getErrorMessage } from '../../../shared/errors/error-utils';
import { validateRequest, getValidated, extractCorrelationId } from '../middleware/validate-request';
import { sendProblemCode } from '../middleware/error-handler';
import { resolveTenantId } from '../persistence/persistence-types';

const SESSION_TTL_MS = 12 * 60 * 60 * 1000;

const RoleSchema = z.enum(['admin', 'verifier', 'collaborator', 'viewer']);

const IdParamSchema = z.object({
  id: z.string().min(1),
});

const BootstrapSchema = z.object({
  username: z.string().trim().min(2).max(64).regex(/^[a-zA-Z0-9._-]+$/),
  displayName: z.string().trim().min(1).max(80).optional(),
  password: z.string().min(8).max(256),
}).strict();

const LoginSchema = z.object({
  username: z.string().trim().min(1).max(64).optional(),
  password: z.string().min(1).max(256).optional(),
  passcode: z.string().min(1).max(256).optional(),
}).strict();

const SwitchRoleSchema = z.object({
  role: RoleSchema,
}).strict();

const CreateUserSchema = z.object({
  username: z.string().trim().min(2).max(64).regex(/^[a-zA-Z0-9._-]+$/),
  displayName: z.string().trim().min(1).max(80).optional(),
  password: z.string().min(8).max(256),
  role: RoleSchema,
}).strict();

const UpdateUserRoleSchema = z.object({
  role: RoleSchema,
}).strict();

const CreateTokenSchema = z.object({
  name: z.string().trim().min(1).max(80),
  role: RoleSchema.optional(),
  expiresInHours: z.number().min(1).max(24 * 365).optional(),
}).strict();

const StreamTicketSchema = z.object({
  channel: z.enum(['sse', 'collab', 'chat']),
  resourceId: z.string().trim().min(1).max(256).optional(),
  ttlMs: z.number().int().min(1000).max(30_000).optional(),
}).strict();

type IdParam = z.infer<typeof IdParamSchema>;
type BootstrapBody = z.infer<typeof BootstrapSchema>;
type LoginBody = z.infer<typeof LoginSchema>;
type SwitchRoleBody = z.infer<typeof SwitchRoleSchema>;
type CreateUserBody = z.infer<typeof CreateUserSchema>;
type UpdateUserRoleBody = z.infer<typeof UpdateUserRoleSchema>;
type CreateTokenBody = z.infer<typeof CreateTokenSchema>;
type StreamTicketBody = z.infer<typeof StreamTicketSchema>;

function safeCompareSecret(supplied: string, expected: string): boolean {
  const a = Buffer.from(supplied, 'utf-8');
  const b = Buffer.from(expected, 'utf-8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function resolveValidatedHeaderTenant(req: Request, res: Response): string | null {
  try {
    return resolveTenantId(req.headers['x-tenant-id']);
  } catch {
    sendProblemCode(req, res, 'INVALID_JSON_INPUT', {
      detail: 'Invalid X-Tenant-Id header format. Expected 1-64 characters matching [a-zA-Z0-9._-].',
    });
    return null;
  }
}

export function createPublicAuthRouter(
  store: UserStore = userStore,
  vault: TokenVault = tokenVault,
): Router {
  const router = Router();
  const routerAuthLimiter = createRateLimitMiddleware({
    windowMs: 60_000,
    maxRequests: 20,
    keyPrefix: 'auth',
  });

  // GET /api/v1/auth/status
  router.get('/status', async (req: Request, res: Response) => {
    const tenantId = resolveValidatedHeaderTenant(req, res);
    if (!tenantId) return;
    const [requiresBootstrap, userCount] = await Promise.all([
      store.isBootstrapRequiredAsync(tenantId),
      store.countUsersAsync(tenantId),
    ]);
    res.status(200).json({
      tenantId,
      requiresBootstrap,
      envPasscodeConfigured: Boolean(process.env.POLYGLOT_ADMIN_PASSCODE?.trim()),
      userCount,
    });
  });

  // POST /api/v1/auth/bootstrap
  router.post(
    '/bootstrap',
    routerAuthLimiter,
    validateRequest({ body: BootstrapSchema }),
    async (req: Request, res: Response): Promise<void> => {
      const tenantId = resolveValidatedHeaderTenant(req, res);
      if (!tenantId) return;
      const { body } = getValidated<Record<string, string>, Record<string, unknown>, BootstrapBody>(res);

      let user: PublicUserAccount;
      try {
        user = await store.bootstrapAdminAsync({ ...body, tenantId });
      } catch (err: unknown) {
        const msg = getErrorMessage(err);
        if (msg === 'BOOTSTRAP_ALREADY_COMPLETED') {
          sendProblemCode(req, res, 'INVALID_JSON_INPUT', {
            type: 'https://polyglot.dev/errors/bootstrap-already-completed',
            title: 'BOOTSTRAP_ALREADY_COMPLETED',
            status: 409,
            detail: 'An administrator account already exists. Please sign in with credentials.',
          });
          return;
        }
        if (msg === 'INVALID_USERNAME' || msg === 'PASSWORD_TOO_SHORT' || msg === 'INVALID_ROLE' || msg === 'USERNAME_ALREADY_EXISTS') {
          sendProblemCode(req, res, 'INVALID_JSON_INPUT', { detail: msg });
          return;
        }
        throw err;
      }

      const issued = await vault.createTokenAsync(`session:${user.username}`, undefined, {
        tenantId,
        userId: user.id,
        role: user.role,
        baseRole: user.role,
        authType: 'session',
        expiresInMs: SESSION_TTL_MS,
      });

      res.status(201).json({
        authenticated: true,
        tenantId,
        token: issued.rawToken,
        tokenId: issued.id,
        expiresAt: issued.expiresAt ?? null,
        user,
        activeRole: user.role,
        baseRole: user.role,
        permissions: ROLE_PERMISSIONS[user.role],
      });
    },
  );

  // POST /api/v1/auth/login
  router.post(
    '/login',
    routerAuthLimiter,
    validateRequest({ body: LoginSchema }),
    async (req: Request, res: Response): Promise<void> => {
      const tenantId = resolveValidatedHeaderTenant(req, res);
      if (!tenantId) return;
      const { body } = getValidated<Record<string, string>, Record<string, unknown>, LoginBody>(res);
      const { username, password, passcode } = body;
      const configuredPasscode = process.env.POLYGLOT_ADMIN_PASSCODE?.trim();

      if (passcode && configuredPasscode && safeCompareSecret(passcode, configuredPasscode)) {
        const nowIso = new Date().toISOString();
        const envAdminUser: PublicUserAccount = {
          id: 'env-admin',
          username: 'env-admin',
          displayName: 'Environment Admin',
          role: APP_ROLES.ADMIN,
          tenantId,
          createdAt: nowIso,
          updatedAt: nowIso,
          lastLoginAt: nowIso,
        };
        const issued = await vault.createTokenAsync('session:env-admin', undefined, {
          tenantId,
          userId: envAdminUser.id,
          role: APP_ROLES.ADMIN,
          baseRole: APP_ROLES.ADMIN,
          authType: 'session',
          expiresInMs: SESSION_TTL_MS,
        });

        res.status(200).json({
          authenticated: true,
          tenantId,
          token: issued.rawToken,
          tokenId: issued.id,
          expiresAt: issued.expiresAt ?? null,
          user: envAdminUser,
          activeRole: APP_ROLES.ADMIN,
          baseRole: APP_ROLES.ADMIN,
          permissions: ROLE_PERMISSIONS.admin,
        });
        return;
      }

      if (!username || !password) {
        sendProblemCode(req, res, 'UNAUTHORIZED_ACCESS', { detail: 'Invalid credentials.' });
        return;
      }

      const user = await store.authenticateAsync(username, password, tenantId);
      if (!user) {
        sendProblemCode(req, res, 'UNAUTHORIZED_ACCESS', { detail: 'Invalid username or password.' });
        return;
      }

      const issued = await vault.createTokenAsync(`session:${user.username}`, undefined, {
        tenantId,
        userId: user.id,
        role: user.role,
        baseRole: user.role,
        authType: 'session',
        expiresInMs: SESSION_TTL_MS,
      });

      res.status(200).json({
        authenticated: true,
        tenantId,
        token: issued.rawToken,
        tokenId: issued.id,
        expiresAt: issued.expiresAt ?? null,
        user,
        activeRole: user.role,
        baseRole: user.role,
        permissions: ROLE_PERMISSIONS[user.role],
      });
    },
  );

  return router;
}

export function createProtectedAuthRouter(
  store: UserStore = userStore,
  vault: TokenVault = tokenVault,
): Router {
  const router = Router();

  // GET /api/v1/auth/me
  router.get('/me', async (req: Request, res: Response) => {
    const authReq = req as AuthenticatedRequest;
    const tenantId = authReq.principal?.tenantId ?? extractRequestTenantId(req);
    const activeRole = authReq.principal?.role ?? authReq.userRole ?? APP_ROLES.VIEWER;
    const baseRole = authReq.principal?.baseRole ?? authReq.userBaseRole ?? activeRole;
    const principalUserId = authReq.principal?.userId ?? authReq.userId;
    const storedUser = principalUserId ? await store.getUserByIdAsync(principalUserId, tenantId) : null;

    const user: PublicUserAccount = storedUser ?? {
      id: principalUserId ?? 'session-user',
      username: principalUserId === 'env-admin' ? 'env-admin' : (authReq.userTokenId ?? 'token-session'),
      displayName: principalUserId === 'env-admin' ? 'Environment Admin' : 'Authenticated Session',
      role: baseRole,
      tenantId,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    res.status(200).json({
      authenticated: true,
      requiresBootstrap: await store.isBootstrapRequiredAsync(tenantId),
      tenantId,
      user,
      activeRole,
      baseRole,
      tokenId: authReq.userTokenId ?? null,
      permissions: ROLE_PERMISSIONS[activeRole],
    });
  });

  // POST /api/v1/auth/logout
  router.post('/logout', async (req: Request, res: Response) => {
    const authReq = req as AuthenticatedRequest;
    const tenantId = authReq.principal?.tenantId ?? extractRequestTenantId(req);
    if (authReq.userTokenId && authReq.userTokenId !== 'ci-test-bypass') {
      await vault.revokeTokenAsync(authReq.userTokenId, tenantId);
    }
    res.status(200).json({ success: true });
  });

  // POST /api/v1/auth/switch-role
  router.post(
    '/switch-role',
    validateRequest({ body: SwitchRoleSchema }),
    async (req: Request, res: Response): Promise<void> => {
      const authReq = req as AuthenticatedRequest;
      const tenantId = authReq.principal?.tenantId ?? extractRequestTenantId(req);
      const { body } = getValidated<Record<string, string>, Record<string, unknown>, SwitchRoleBody>(res);

      const nextRole: AppRole = body.role;
      const baseRole = authReq.principal?.baseRole ?? authReq.userBaseRole ?? authReq.userRole ?? APP_ROLES.VIEWER;
      const rank: Record<AppRole, number> = {
        viewer: 0,
        collaborator: 1,
        verifier: 2,
        admin: 3,
      };

      if (baseRole !== APP_ROLES.ADMIN && rank[nextRole] > rank[baseRole]) {
        sendProblemCode(req, res, 'FORBIDDEN_OPERATION', {
          detail: `Cannot escalate session role from '${baseRole}' to '${nextRole}'.`,
        });
        return;
      }

      if (authReq.userTokenId && authReq.userTokenId !== 'ci-test-bypass') {
        await vault.updateTokenRoleAsync(authReq.userTokenId, nextRole, tenantId);
      }

      res.status(200).json({
        success: true,
        tenantId,
        activeRole: nextRole,
        baseRole,
        permissions: ROLE_PERMISSIONS[nextRole],
      });
    },
  );

  // POST /api/v1/auth/stream-ticket
  router.post(
    '/stream-ticket',
    validateRequest({ body: StreamTicketSchema }),
    async (req: Request, res: Response): Promise<void> => {
      const authReq = req as AuthenticatedRequest;
      const tenantId = authReq.principal?.tenantId ?? extractRequestTenantId(req);
      const activeRole = authReq.principal?.role ?? authReq.userRole;
      if (!activeRole || !isValidAppRole(activeRole)) {
        sendProblemCode(req, res, 'UNAUTHORIZED_ACCESS', {
          detail: 'Valid authenticated role required to mint stream ticket.',
        });
        return;
      }

      const { body } = getValidated<Record<string, string>, Record<string, unknown>, StreamTicketBody>(res);
      const issued = await vault.issueStreamTicketAsync({
        tenantId,
        userId: authReq.principal?.userId ?? authReq.userId ?? 'session-user',
        role: activeRole,
        baseRole: authReq.principal?.baseRole ?? authReq.userBaseRole ?? activeRole,
        channel: body.channel,
        resourceId: body.resourceId,
        ttlMs: body.ttlMs,
      });

      res.status(201).json(issued);
    },
  );

  // GET /api/v1/auth/users (admin only)
  router.get('/users', requireRole(APP_ROLES.ADMIN), async (req: Request, res: Response) => {
    const authReq = req as AuthenticatedRequest;
    const tenantId = authReq.principal?.tenantId ?? extractRequestTenantId(req);
    res.status(200).json({ tenantId, users: await store.listUsersAsync(tenantId) });
  });

  // POST /api/v1/auth/users (admin only)
  router.post(
    '/users',
    requireRole(APP_ROLES.ADMIN),
    validateRequest({ body: CreateUserSchema }),
    async (req: Request, res: Response): Promise<void> => {
      const authReq = req as AuthenticatedRequest;
      const correlationId = extractCorrelationId(req);
      const tenantId = authReq.principal?.tenantId ?? extractRequestTenantId(req);
      const { body } = getValidated<Record<string, string>, Record<string, unknown>, CreateUserBody>(res);

      try {
        const user = await store.createUserAsync({ ...body, tenantId });
        res.status(201).json({ user });
      } catch (err: unknown) {
        const msg = getErrorMessage(err);
        if (
          msg === 'USERNAME_ALREADY_EXISTS' ||
          msg === 'INVALID_USERNAME' ||
          msg === 'PASSWORD_TOO_SHORT' ||
          msg === 'INVALID_ROLE'
        ) {
          const status = msg === 'USERNAME_ALREADY_EXISTS' ? 409 : 400;
          sendProblemCode(req, res, 'INVALID_JSON_INPUT', {
            type: 'https://polyglot.dev/errors/user-creation-failed',
            title: msg,
            status,
            detail: msg,
            correlationId,
          });
          return;
        }
        throw err;
      }
    },
  );

  // PATCH /api/v1/auth/users/:id/role (admin only)
  router.patch(
    '/users/:id/role',
    requireRole(APP_ROLES.ADMIN),
    validateRequest({ params: IdParamSchema, body: UpdateUserRoleSchema }),
    async (req: Request, res: Response): Promise<void> => {
      const authReq = req as AuthenticatedRequest;
      const correlationId = extractCorrelationId(req);
      const tenantId = authReq.principal?.tenantId ?? extractRequestTenantId(req);
      const { params, body } = getValidated<IdParam, Record<string, unknown>, UpdateUserRoleBody>(res);

      try {
        const user = await store.updateUserRoleAsync(params.id, body.role, tenantId);
        await vault.revokeTokensForUserAsync(user.id, tenantId);
        res.status(200).json({ user });
      } catch (err: unknown) {
        const msg = getErrorMessage(err);
        if (msg === 'USER_NOT_FOUND' || msg === 'INVALID_ROLE' || msg === 'CANNOT_DEMOTE_LAST_ADMIN') {
          const status = msg === 'USER_NOT_FOUND' ? 404 : 400;
          sendProblemCode(req, res, status === 404 ? 'RESOURCE_NOT_FOUND' : 'INVALID_JSON_INPUT', {
            type: 'https://polyglot.dev/errors/user-update-failed',
            title: msg,
            status,
            detail: msg,
            correlationId,
          });
          return;
        }
        throw err;
      }
    },
  );

  // DELETE /api/v1/auth/users/:id (admin only)
  router.delete(
    '/users/:id',
    requireRole(APP_ROLES.ADMIN),
    validateRequest({ params: IdParamSchema }),
    async (req: Request, res: Response): Promise<void> => {
      const authReq = req as AuthenticatedRequest;
      const correlationId = extractCorrelationId(req);
      const tenantId = authReq.principal?.tenantId ?? extractRequestTenantId(req);
      const { params } = getValidated<IdParam, Record<string, unknown>, unknown>(res);
      try {
        const deleted = await store.deleteUserAsync(params.id, tenantId);
        if (!deleted) {
          sendProblemCode(req, res, 'RESOURCE_NOT_FOUND');
          return;
        }
        await vault.revokeTokensForUserAsync(params.id, tenantId);
        res.status(200).json({ success: true, deletedId: params.id });
      } catch (err: unknown) {
        const msg = getErrorMessage(err);
        if (msg === 'CANNOT_DELETE_LAST_ADMIN') {
          sendProblemCode(req, res, 'INVALID_JSON_INPUT', {
            type: 'https://polyglot.dev/errors/user-delete-failed',
            title: msg,
            detail: msg,
            correlationId,
          });
          return;
        }
        throw err;
      }
    },
  );

  // GET /api/v1/auth/tokens
  router.get('/tokens', async (req: Request, res: Response) => {
    const authReq = req as AuthenticatedRequest;
    const tenantId = authReq.principal?.tenantId ?? extractRequestTenantId(req);
    const isAdmin = (authReq.principal?.role ?? authReq.userRole) === APP_ROLES.ADMIN;
    const tokens = isAdmin
      ? await vault.listTokensAsync(undefined, tenantId)
      : await vault.listTokensAsync(authReq.userId, tenantId);
    res.status(200).json({ tenantId, tokens });
  });

  // POST /api/v1/auth/tokens
  router.post(
    '/tokens',
    validateRequest({ body: CreateTokenSchema }),
    async (req: Request, res: Response): Promise<void> => {
      const authReq = req as AuthenticatedRequest;
      const tenantId = authReq.principal?.tenantId ?? extractRequestTenantId(req);
      const { body } = getValidated<Record<string, string>, Record<string, unknown>, CreateTokenBody>(res);

      const activeRole = authReq.principal?.role ?? authReq.userRole ?? APP_ROLES.VIEWER;
      const requestedRole = body.role ?? activeRole;
      if (activeRole !== APP_ROLES.ADMIN && requestedRole !== activeRole) {
        sendProblemCode(req, res, 'FORBIDDEN_OPERATION', {
          detail: 'Non-admin accounts may only issue tokens matching their own role.',
        });
        return;
      }

      const tokenRole = isValidAppRole(requestedRole) ? requestedRole : activeRole;
      const issued = await vault.createTokenAsync(body.name, undefined, {
        tenantId,
        userId: authReq.principal?.userId ?? authReq.userId,
        role: tokenRole,
        baseRole: tokenRole,
        authType: 'api-key',
        expiresInMs: body.expiresInHours ? body.expiresInHours * 3600 * 1000 : undefined,
      });

      res.status(201).json({
        id: issued.id,
        tenantId: issued.tenantId,
        rawToken: issued.rawToken,
        expiresAt: issued.expiresAt ?? null,
      });
    },
  );

  // POST /api/v1/auth/tokens/:id/rotate
  router.post(
    '/tokens/:id/rotate',
    requireRole(APP_ROLES.ADMIN),
    validateRequest({ params: IdParamSchema }),
    async (req: Request, res: Response): Promise<void> => {
      const authReq = req as AuthenticatedRequest;
      const tenantId = authReq.principal?.tenantId ?? extractRequestTenantId(req);
      const { params } = getValidated<IdParam, Record<string, unknown>, unknown>(res);
      try {
        const rotated = await vault.rotateTokenAsync(params.id, tenantId);
        res.status(200).json(rotated);
      } catch (err: unknown) {
        const msg = getErrorMessage(err);
        if (msg.includes('not found') || msg.includes('could not be rotated')) {
          sendProblemCode(req, res, 'RESOURCE_NOT_FOUND', { detail: msg });
          return;
        }
        throw err;
      }
    },
  );

  // POST /api/v1/auth/tokens/:id/revoke
  router.post(
    '/tokens/:id/revoke',
    requireRole(APP_ROLES.ADMIN),
    validateRequest({ params: IdParamSchema }),
    async (req: Request, res: Response): Promise<void> => {
      const authReq = req as AuthenticatedRequest;
      const tenantId = authReq.principal?.tenantId ?? extractRequestTenantId(req);
      const { params } = getValidated<IdParam, Record<string, unknown>, unknown>(res);
      const revoked = await vault.revokeTokenAsync(params.id, tenantId);
      if (!revoked) {
        sendProblemCode(req, res, 'RESOURCE_NOT_FOUND');
        return;
      }
      res.status(200).json({ success: true, id: params.id });
    },
  );

  return router;
}
