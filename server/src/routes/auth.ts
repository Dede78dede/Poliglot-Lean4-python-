/**
 * Authentication & RBAC Express Routes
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
import { tokenVault } from '../services/auth/token-vault';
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
import { authRateLimiter } from '../middleware/rate-limit';
import { userStore, type UserStore } from '../services/auth/user-store';
import { getErrorMessage } from '../../../shared/errors/error-utils';
import { validateRequest, getValidated, extractCorrelationId } from '../middleware/validate-request';
import { sendProblemCode } from '../middleware/error-handler';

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

type IdParam = z.infer<typeof IdParamSchema>;
type BootstrapBody = z.infer<typeof BootstrapSchema>;
type LoginBody = z.infer<typeof LoginSchema>;
type SwitchRoleBody = z.infer<typeof SwitchRoleSchema>;
type CreateUserBody = z.infer<typeof CreateUserSchema>;
type UpdateUserRoleBody = z.infer<typeof UpdateUserRoleSchema>;
type CreateTokenBody = z.infer<typeof CreateTokenSchema>;

function safeCompareSecret(supplied: string, expected: string): boolean {
  const a = Buffer.from(supplied, 'utf-8');
  const b = Buffer.from(expected, 'utf-8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export function createPublicAuthRouter(store: UserStore = userStore): Router {
  const router = Router();

  // GET /api/v1/auth/status
  router.get('/status', (req: Request, res: Response) => {
    const tenantId = extractRequestTenantId(req);
    res.status(200).json({
      requiresBootstrap: store.isBootstrapRequired(tenantId),
      envPasscodeConfigured: Boolean(process.env.POLYGLOT_ADMIN_PASSCODE?.trim()),
      userCount: store.countUsers(tenantId),
    });
  });

  // POST /api/v1/auth/bootstrap
  router.post(
    '/bootstrap',
    authRateLimiter,
    validateRequest({ body: BootstrapSchema }),
    (req: Request, res: Response): void => {
      const tenantId = extractRequestTenantId(req);
      const { body } = getValidated<Record<string, string>, Record<string, unknown>, BootstrapBody>(res);

      try {
        const user = store.bootstrapAdmin({ ...body, tenantId });
        const issued = tokenVault.createToken(`session:${user.username}`, undefined, {
          userId: user.id,
          role: user.role,
          baseRole: user.role,
          authType: 'session',
          expiresInMs: SESSION_TTL_MS,
        });

        res.status(201).json({
          authenticated: true,
          token: issued.rawToken,
          tokenId: issued.id,
          expiresAt: issued.expiresAt ?? null,
          user,
          activeRole: user.role,
          baseRole: user.role,
          permissions: ROLE_PERMISSIONS[user.role],
        });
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
        sendProblemCode(req, res, 'INVALID_JSON_INPUT', { detail: msg });
      }
    }
  );

  // POST /api/v1/auth/login
  router.post(
    '/login',
    authRateLimiter,
    validateRequest({ body: LoginSchema }),
    (req: Request, res: Response): void => {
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
          createdAt: nowIso,
          updatedAt: nowIso,
          lastLoginAt: nowIso,
        };
        const issued = tokenVault.createToken('session:env-admin', undefined, {
          userId: envAdminUser.id,
          role: APP_ROLES.ADMIN,
          baseRole: APP_ROLES.ADMIN,
          authType: 'session',
          expiresInMs: SESSION_TTL_MS,
        });

        res.status(200).json({
          authenticated: true,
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

      const tenantId = extractRequestTenantId(req);
      const user = store.authenticate(username, password, tenantId);
      if (!user) {
        sendProblemCode(req, res, 'UNAUTHORIZED_ACCESS', { detail: 'Invalid username or password.' });
        return;
      }

      const issued = tokenVault.createToken(`session:${user.username}`, undefined, {
        userId: user.id,
        role: user.role,
        baseRole: user.role,
        authType: 'session',
        expiresInMs: SESSION_TTL_MS,
      });

      res.status(200).json({
        authenticated: true,
        token: issued.rawToken,
        tokenId: issued.id,
        expiresAt: issued.expiresAt ?? null,
        user,
        activeRole: user.role,
        baseRole: user.role,
        permissions: ROLE_PERMISSIONS[user.role],
      });
    }
  );

  return router;
}

export function createProtectedAuthRouter(store: UserStore = userStore): Router {
  const router = Router();

  // GET /api/v1/auth/me
  router.get('/me', (req: Request, res: Response) => {
    const authReq = req as AuthenticatedRequest;
    const tenantId = extractRequestTenantId(req);
    const activeRole = authReq.userRole ?? APP_ROLES.VIEWER;
    const baseRole = authReq.userBaseRole ?? activeRole;
    const storedUser = authReq.userId ? store.getUserById(authReq.userId, tenantId) : null;

    const user: PublicUserAccount = storedUser ?? {
      id: authReq.userId ?? 'session-user',
      username: authReq.userId === 'env-admin' ? 'env-admin' : (authReq.userTokenId ?? 'token-session'),
      displayName: authReq.userId === 'env-admin' ? 'Environment Admin' : 'Authenticated Session',
      role: baseRole,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    res.status(200).json({
      authenticated: true,
      requiresBootstrap: store.isBootstrapRequired(tenantId),
      tenantId,
      user,
      activeRole,
      baseRole,
      tokenId: authReq.userTokenId ?? null,
      permissions: ROLE_PERMISSIONS[activeRole],
    });
  });

  // POST /api/v1/auth/logout
  router.post('/logout', (req: Request, res: Response) => {
    const authReq = req as AuthenticatedRequest;
    if (authReq.userTokenId && authReq.userTokenId !== 'ci-test-bypass') {
      tokenVault.revokeToken(authReq.userTokenId);
    }
    res.status(200).json({ success: true });
  });

  // POST /api/v1/auth/switch-role
  router.post(
    '/switch-role',
    validateRequest({ body: SwitchRoleSchema }),
    (req: Request, res: Response): void => {
      const authReq = req as AuthenticatedRequest;
      const { body } = getValidated<Record<string, string>, Record<string, unknown>, SwitchRoleBody>(res);

      const nextRole: AppRole = body.role;
      const baseRole = authReq.userBaseRole ?? authReq.userRole ?? APP_ROLES.VIEWER;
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
        tokenVault.updateTokenRole(authReq.userTokenId, nextRole);
      }

      res.status(200).json({
        success: true,
        activeRole: nextRole,
        baseRole,
        permissions: ROLE_PERMISSIONS[nextRole],
      });
    }
  );

  // GET /api/v1/auth/users (admin only)
  router.get('/users', requireRole(APP_ROLES.ADMIN), (req: Request, res: Response) => {
    const tenantId = extractRequestTenantId(req);
    res.status(200).json({ users: store.listUsers(tenantId) });
  });

  // POST /api/v1/auth/users (admin only)
  router.post(
    '/users',
    requireRole(APP_ROLES.ADMIN),
    validateRequest({ body: CreateUserSchema }),
    (req: Request, res: Response): void => {
      const correlationId = extractCorrelationId(req);
      const tenantId = extractRequestTenantId(req);
      const { body } = getValidated<Record<string, string>, Record<string, unknown>, CreateUserBody>(res);

      try {
        const user = store.createUser({ ...body, tenantId });
        res.status(201).json({ user });
      } catch (err: unknown) {
        const msg = getErrorMessage(err);
        const status = msg === 'USERNAME_ALREADY_EXISTS' ? 409 : 400;
        sendProblemCode(req, res, 'INVALID_JSON_INPUT', {
          type: 'https://polyglot.dev/errors/user-creation-failed',
          title: msg,
          status,
          detail: msg,
          correlationId,
        });
      }
    }
  );

  // PATCH /api/v1/auth/users/:id/role (admin only)
  router.patch(
    '/users/:id/role',
    requireRole(APP_ROLES.ADMIN),
    validateRequest({ params: IdParamSchema, body: UpdateUserRoleSchema }),
    (req: Request, res: Response): void => {
      const correlationId = extractCorrelationId(req);
      const tenantId = extractRequestTenantId(req);
      const { params, body } = getValidated<IdParam, Record<string, unknown>, UpdateUserRoleBody>(res);

      try {
        const user = store.updateUserRole(params.id, body.role, tenantId);
        tokenVault.revokeTokensForUser(user.id);
        res.status(200).json({ user });
      } catch (err: unknown) {
        const msg = getErrorMessage(err);
        const status = msg === 'USER_NOT_FOUND' ? 404 : 400;
        sendProblemCode(req, res, status === 404 ? 'RESOURCE_NOT_FOUND' : 'INVALID_JSON_INPUT', {
          type: 'https://polyglot.dev/errors/user-update-failed',
          title: msg,
          status,
          detail: msg,
          correlationId,
        });
      }
    }
  );

  // DELETE /api/v1/auth/users/:id (admin only)
  router.delete(
    '/users/:id',
    requireRole(APP_ROLES.ADMIN),
    validateRequest({ params: IdParamSchema }),
    (req: Request, res: Response): void => {
      const correlationId = extractCorrelationId(req);
      const tenantId = extractRequestTenantId(req);
      const { params } = getValidated<IdParam, Record<string, unknown>, unknown>(res);
      try {
        const deleted = store.deleteUser(params.id, tenantId);
        if (!deleted) {
          sendProblemCode(req, res, 'RESOURCE_NOT_FOUND');
          return;
        }
        tokenVault.revokeTokensForUser(params.id);
        res.status(200).json({ success: true, deletedId: params.id });
      } catch (err: unknown) {
        const msg = getErrorMessage(err);
        sendProblemCode(req, res, 'INVALID_JSON_INPUT', {
          type: 'https://polyglot.dev/errors/user-delete-failed',
          title: msg,
          detail: msg,
          correlationId,
        });
      }
    }
  );

  // GET /api/v1/auth/tokens
  router.get('/tokens', (req: Request, res: Response) => {
    const authReq = req as AuthenticatedRequest;
    const isAdmin = authReq.userRole === APP_ROLES.ADMIN;
    const tokens = isAdmin ? tokenVault.listTokens() : tokenVault.listTokens(authReq.userId);
    res.status(200).json({ tokens });
  });

  // POST /api/v1/auth/tokens
  router.post(
    '/tokens',
    validateRequest({ body: CreateTokenSchema }),
    (req: Request, res: Response): void => {
      const authReq = req as AuthenticatedRequest;
      const { body } = getValidated<Record<string, string>, Record<string, unknown>, CreateTokenBody>(res);

      const activeRole = authReq.userRole ?? APP_ROLES.VIEWER;
      const requestedRole = body.role ?? activeRole;
      if (activeRole !== APP_ROLES.ADMIN && requestedRole !== activeRole) {
        sendProblemCode(req, res, 'FORBIDDEN_OPERATION', {
          detail: 'Non-admin accounts may only issue tokens matching their own role.',
        });
        return;
      }

      const tokenRole = isValidAppRole(requestedRole) ? requestedRole : activeRole;
      const issued = tokenVault.createToken(body.name, undefined, {
        userId: authReq.userId,
        role: tokenRole,
        baseRole: tokenRole,
        authType: 'api-key',
        expiresInMs: body.expiresInHours ? body.expiresInHours * 3600 * 1000 : undefined,
      });

      res.status(201).json({
        id: issued.id,
        rawToken: issued.rawToken,
        expiresAt: issued.expiresAt ?? null,
      });
    }
  );

  // POST /api/v1/auth/tokens/:id/rotate
  router.post(
    '/tokens/:id/rotate',
    requireRole(APP_ROLES.ADMIN),
    validateRequest({ params: IdParamSchema }),
    (req: Request, res: Response): void => {
      const { params } = getValidated<IdParam, Record<string, unknown>, unknown>(res);
      try {
        const rotated = tokenVault.rotateToken(params.id);
        res.status(200).json(rotated);
      } catch (err: unknown) {
        sendProblemCode(req, res, 'RESOURCE_NOT_FOUND', { detail: getErrorMessage(err) });
      }
    }
  );

  // POST /api/v1/auth/tokens/:id/revoke
  router.post(
    '/tokens/:id/revoke',
    requireRole(APP_ROLES.ADMIN),
    validateRequest({ params: IdParamSchema }),
    (req: Request, res: Response): void => {
      const { params } = getValidated<IdParam, Record<string, unknown>, unknown>(res);
      const revoked = tokenVault.revokeToken(params.id);
      if (!revoked) {
        sendProblemCode(req, res, 'RESOURCE_NOT_FOUND');
        return;
      }
      res.status(200).json({ success: true, id: params.id });
    }
  );

  return router;
}
