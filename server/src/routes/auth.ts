/**
 * Authentication & RBAC Express Routes (Sprint 3 S3.2)
 *
 * Public endpoints (mounted before authMiddleware, protected by authRateLimiter):
 * - GET /api/v1/auth/status
 * - POST /api/v1/auth/bootstrap
 * - POST /api/v1/auth/login
 *
 * Protected endpoints (mounted behind authMiddleware):
 * - GET /api/v1/auth/me, POST /logout, POST /switch-role, POST /stream-ticket
 * - Admin user CRUD: GET/POST /users, PATCH /users/:id/role, DELETE /users/:id
 * - Token lifecycle: GET/POST /tokens, POST /tokens/:id/rotate, POST /tokens/:id/revoke
 */

import { Router, type Request, type Response } from 'express';
import { tokenVault, type TokenVault } from '../services/auth/token-vault';
import { APP_ROLES } from '../../../shared/auth/roles';
import { requireRole, type AuthenticatedRequest } from '../middleware/auth';
import { createRateLimitMiddleware } from '../middleware/rate-limit';
import { userStore, type UserStore } from '../services/auth/user-store';
import { validateRequest, getValidated } from '../middleware/validate-request';
import { sendProblemCode } from '../middleware/error-handler';
import {
  BootstrapSchema,
  CreateTokenSchema,
  CreateUserSchema,
  IdParamSchema,
  LoginSchema,
  StreamTicketSchema,
  SwitchRoleSchema,
  UpdateUserRoleSchema,
  getPrincipalTenantId,
  handleBootstrap,
  handleCreateToken,
  handleCreateUser,
  handleDeleteUser,
  handleGetMe,
  handleLogin,
  handleRotateToken,
  handleStreamTicket,
  handleSwitchRole,
  handleUpdateUserRole,
  resolveValidatedHeaderTenant,
  type IdParam,
} from './helpers/auth-helpers';

export function createPublicAuthRouter(
  store: UserStore = userStore,
  vault: TokenVault = tokenVault
): Router {
  const router = Router();
  const routerAuthLimiter = createRateLimitMiddleware({
    windowMs: 60_000,
    maxRequests: 20,
    keyPrefix: 'auth',
  });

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

  router.post(
    '/bootstrap',
    routerAuthLimiter,
    validateRequest({ body: BootstrapSchema }),
    (req: Request, res: Response) => handleBootstrap(req, res, store, vault)
  );

  router.post(
    '/login',
    routerAuthLimiter,
    validateRequest({ body: LoginSchema }),
    (req: Request, res: Response) => handleLogin(req, res, store, vault)
  );

  return router;
}

export function createProtectedAuthRouter(
  store: UserStore = userStore,
  vault: TokenVault = tokenVault
): Router {
  const router = Router();

  router.get('/me', (req: Request, res: Response) => handleGetMe(req, res, store));

  router.post('/logout', async (req: Request, res: Response) => {
    const authReq = req as AuthenticatedRequest;
    const tenantId = getPrincipalTenantId(req);
    if (authReq.userTokenId && authReq.userTokenId !== 'ci-test-bypass') {
      await vault.revokeTokenAsync(authReq.userTokenId, tenantId);
    }
    res.status(200).json({ success: true });
  });

  router.post('/switch-role', validateRequest({ body: SwitchRoleSchema }), (req: Request, res: Response) =>
    handleSwitchRole(req, res, vault)
  );

  router.post('/stream-ticket', validateRequest({ body: StreamTicketSchema }), (req: Request, res: Response) =>
    handleStreamTicket(req, res, vault)
  );

  router.get('/users', requireRole(APP_ROLES.ADMIN), async (req: Request, res: Response) => {
    const tenantId = getPrincipalTenantId(req);
    res.status(200).json({ tenantId, users: await store.listUsersAsync(tenantId) });
  });

  router.post(
    '/users',
    requireRole(APP_ROLES.ADMIN),
    validateRequest({ body: CreateUserSchema }),
    (req: Request, res: Response) => handleCreateUser(req, res, store)
  );

  router.patch(
    '/users/:id/role',
    requireRole(APP_ROLES.ADMIN),
    validateRequest({ params: IdParamSchema, body: UpdateUserRoleSchema }),
    (req: Request, res: Response) => handleUpdateUserRole(req, res, store, vault)
  );

  router.delete(
    '/users/:id',
    requireRole(APP_ROLES.ADMIN),
    validateRequest({ params: IdParamSchema }),
    (req: Request, res: Response) => handleDeleteUser(req, res, store, vault)
  );

  router.get('/tokens', async (req: Request, res: Response) => {
    const authReq = req as AuthenticatedRequest;
    const tenantId = getPrincipalTenantId(req);
    const isAdmin = (authReq.principal?.role ?? authReq.userRole) === APP_ROLES.ADMIN;
    const tokens = isAdmin
      ? await vault.listTokensAsync(undefined, tenantId)
      : await vault.listTokensAsync(authReq.userId, tenantId);
    res.status(200).json({ tenantId, tokens });
  });

  router.post('/tokens', validateRequest({ body: CreateTokenSchema }), (req: Request, res: Response) =>
    handleCreateToken(req, res, vault)
  );

  router.post(
    '/tokens/:id/rotate',
    requireRole(APP_ROLES.ADMIN),
    validateRequest({ params: IdParamSchema }),
    (req: Request, res: Response) => handleRotateToken(req, res, vault)
  );

  router.post(
    '/tokens/:id/revoke',
    requireRole(APP_ROLES.ADMIN),
    validateRequest({ params: IdParamSchema }),
    async (req: Request, res: Response): Promise<void> => {
      const tenantId = getPrincipalTenantId(req);
      const { params } = getValidated<IdParam, Record<string, unknown>, unknown>(res);
      const revoked = await vault.revokeTokenAsync(params.id, tenantId);
      if (!revoked) {
        sendProblemCode(req, res, 'RESOURCE_NOT_FOUND');
        return;
      }
      res.status(200).json({ success: true, id: params.id });
    }
  );

  return router;
}
