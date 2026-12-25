/**
 * Zod schemas, secret comparison, tenant helpers, and route handlers for Auth & RBAC routes.
 */

import { timingSafeEqual } from 'node:crypto';
import type { Request, Response } from 'express';
import { z } from 'zod';
import type { TokenVault } from '../../services/auth/token-vault';
import type { UserStore } from '../../services/auth/user-store';
import {
  APP_ROLES,
  ROLE_PERMISSIONS,
  isValidAppRole,
  type AppRole,
  type PublicUserAccount,
} from '../../../../shared/auth/roles';
import { extractRequestTenantId, type AuthenticatedRequest } from '../../middleware/auth';
import { getErrorMessage } from '../../../../shared/errors/error-utils';
import { getValidated, extractCorrelationId } from '../../middleware/validate-request';
import { sendProblemCode } from '../../middleware/error-handler';
import { resolveTenantId } from '../../persistence/persistence-types';

export const SESSION_TTL_MS = 12 * 60 * 60 * 1000;

const ROLE_RANK: Record<AppRole, number> = {
  viewer: 0,
  collaborator: 1,
  verifier: 2,
  admin: 3,
};

export const RoleSchema = z.enum(['admin', 'verifier', 'collaborator', 'viewer']);
export const IdParamSchema = z.object({ id: z.string().min(1) });

export const BootstrapSchema = z
  .object({
    username: z.string().trim().min(2).max(64).regex(/^[a-zA-Z0-9._-]+$/),
    displayName: z.string().trim().min(1).max(80).optional(),
    password: z.string().min(8).max(256),
  })
  .strict();

export const LoginSchema = z
  .object({
    username: z.string().trim().min(1).max(64).optional(),
    password: z.string().min(1).max(256).optional(),
    passcode: z.string().min(1).max(256).optional(),
  })
  .strict();

export const SwitchRoleSchema = z.object({ role: RoleSchema }).strict();

export const CreateUserSchema = z
  .object({
    username: z.string().trim().min(2).max(64).regex(/^[a-zA-Z0-9._-]+$/),
    displayName: z.string().trim().min(1).max(80).optional(),
    password: z.string().min(8).max(256),
    role: RoleSchema,
  })
  .strict();

export const UpdateUserRoleSchema = z.object({ role: RoleSchema }).strict();

export const CreateTokenSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    role: RoleSchema.optional(),
    expiresInHours: z.number().min(1).max(24 * 365).optional(),
  })
  .strict();

export const StreamTicketSchema = z
  .object({
    channel: z.enum(['sse', 'collab', 'chat']),
    resourceId: z.string().trim().min(1).max(256).optional(),
    ttlMs: z.number().int().min(1000).max(30_000).optional(),
  })
  .strict();

export type IdParam = z.infer<typeof IdParamSchema>;
export type BootstrapBody = z.infer<typeof BootstrapSchema>;
export type LoginBody = z.infer<typeof LoginSchema>;
export type SwitchRoleBody = z.infer<typeof SwitchRoleSchema>;
export type CreateUserBody = z.infer<typeof CreateUserSchema>;
export type UpdateUserRoleBody = z.infer<typeof UpdateUserRoleSchema>;
export type CreateTokenBody = z.infer<typeof CreateTokenSchema>;
export type StreamTicketBody = z.infer<typeof StreamTicketSchema>;

export function safeCompareSecret(supplied: string, expected: string): boolean {
  const a = Buffer.from(supplied, 'utf-8');
  const b = Buffer.from(expected, 'utf-8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export function resolveValidatedHeaderTenant(req: Request, res: Response): string | null {
  try {
    return resolveTenantId(req.headers['x-tenant-id']);
  } catch {
    sendProblemCode(req, res, 'INVALID_JSON_INPUT', {
      detail: 'Invalid X-Tenant-Id header format. Expected 1-64 characters matching [a-zA-Z0-9._-].',
    });
    return null;
  }
}

export function getPrincipalTenantId(req: Request): string {
  const authReq = req as AuthenticatedRequest;
  return authReq.principal?.tenantId ?? extractRequestTenantId(req);
}

async function issueUserSessionResponse(
  res: Response,
  vault: TokenVault,
  tenantId: string,
  user: PublicUserAccount,
  statusCode: number
): Promise<void> {
  const issued = await vault.createTokenAsync(`session:${user.username}`, undefined, {
    tenantId,
    userId: user.id,
    role: user.role,
    baseRole: user.role,
    authType: 'session',
    expiresInMs: SESSION_TTL_MS,
  });

  res.status(statusCode).json({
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
}

export async function handleBootstrap(
  req: Request,
  res: Response,
  store: UserStore,
  vault: TokenVault
): Promise<void> {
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
    if (
      msg === 'INVALID_USERNAME' ||
      msg === 'PASSWORD_TOO_SHORT' ||
      msg === 'INVALID_ROLE' ||
      msg === 'USERNAME_ALREADY_EXISTS'
    ) {
      sendProblemCode(req, res, 'INVALID_JSON_INPUT', { detail: msg });
      return;
    }
    throw err;
  }

  await issueUserSessionResponse(res, vault, tenantId, user, 201);
}

export async function handleLogin(
  req: Request,
  res: Response,
  store: UserStore,
  vault: TokenVault
): Promise<void> {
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
    await issueUserSessionResponse(res, vault, tenantId, envAdminUser, 200);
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

  await issueUserSessionResponse(res, vault, tenantId, user, 200);
}

export async function handleGetMe(req: Request, res: Response, store: UserStore): Promise<void> {
  const authReq = req as AuthenticatedRequest;
  const tenantId = getPrincipalTenantId(req);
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
}

export async function handleSwitchRole(
  req: Request,
  res: Response,
  vault: TokenVault
): Promise<void> {
  const authReq = req as AuthenticatedRequest;
  const tenantId = getPrincipalTenantId(req);
  const { body } = getValidated<Record<string, string>, Record<string, unknown>, SwitchRoleBody>(res);
  const nextRole: AppRole = body.role;
  const baseRole = authReq.principal?.baseRole ?? authReq.userBaseRole ?? authReq.userRole ?? APP_ROLES.VIEWER;

  if (baseRole !== APP_ROLES.ADMIN && ROLE_RANK[nextRole] > ROLE_RANK[baseRole]) {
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
}

export async function handleStreamTicket(
  req: Request,
  res: Response,
  vault: TokenVault
): Promise<void> {
  const authReq = req as AuthenticatedRequest;
  const tenantId = getPrincipalTenantId(req);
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
}

export async function handleCreateUser(
  req: Request,
  res: Response,
  store: UserStore
): Promise<void> {
  const correlationId = extractCorrelationId(req);
  const tenantId = getPrincipalTenantId(req);
  const { body } = getValidated<Record<string, string>, Record<string, unknown>, CreateUserBody>(res);

  try {
    res.status(201).json({ user: await store.createUserAsync({ ...body, tenantId }) });
  } catch (err: unknown) {
    const msg = getErrorMessage(err);
    if (
      msg === 'USERNAME_ALREADY_EXISTS' ||
      msg === 'INVALID_USERNAME' ||
      msg === 'PASSWORD_TOO_SHORT' ||
      msg === 'INVALID_ROLE'
    ) {
      sendProblemCode(req, res, 'INVALID_JSON_INPUT', {
        type: 'https://polyglot.dev/errors/user-creation-failed',
        title: msg,
        status: msg === 'USERNAME_ALREADY_EXISTS' ? 409 : 400,
        detail: msg,
        correlationId,
      });
      return;
    }
    throw err;
  }
}

export async function handleUpdateUserRole(
  req: Request,
  res: Response,
  store: UserStore,
  vault: TokenVault
): Promise<void> {
  const correlationId = extractCorrelationId(req);
  const tenantId = getPrincipalTenantId(req);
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
}

export async function handleDeleteUser(
  req: Request,
  res: Response,
  store: UserStore,
  vault: TokenVault
): Promise<void> {
  const correlationId = extractCorrelationId(req);
  const tenantId = getPrincipalTenantId(req);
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
}

export async function handleCreateToken(
  req: Request,
  res: Response,
  vault: TokenVault
): Promise<void> {
  const authReq = req as AuthenticatedRequest;
  const tenantId = getPrincipalTenantId(req);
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
}

export async function handleRotateToken(
  req: Request,
  res: Response,
  vault: TokenVault
): Promise<void> {
  const tenantId = getPrincipalTenantId(req);
  const { params } = getValidated<IdParam, Record<string, unknown>, unknown>(res);
  try {
    res.status(200).json(await vault.rotateTokenAsync(params.id, tenantId));
  } catch (err: unknown) {
    const msg = getErrorMessage(err);
    if (msg.includes('not found') || msg.includes('could not be rotated')) {
      sendProblemCode(req, res, 'RESOURCE_NOT_FOUND', { detail: msg });
      return;
    }
    throw err;
  }
}
