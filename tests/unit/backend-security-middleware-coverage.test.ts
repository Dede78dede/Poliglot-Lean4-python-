/**
 * Critical Security Middleware Branch Coverage Suite (Sprint 7)
 *
 * Exercises real execution paths in:
 * - server/src/middleware/auth.ts
 * - server/src/middleware/rate-limit.ts
 * - server/src/middleware/validate-request.ts
 *
 * Zero mocks of the modules under test. Restores process.env cleanly in afterEach.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NextFunction, Response } from 'express';
import { z } from 'zod';
import {
  authMiddleware,
  createAuthMiddleware,
  createMcpAuthMiddleware,
  extractRequestTenantId,
  mcpAuthMiddleware,
  mcpOriginMiddleware,
  requireRole,
  resolveIsolationMode,
  type AuthenticatedRequest,
} from '../../server/src/middleware/auth';
import { createRateLimitMiddleware } from '../../server/src/middleware/rate-limit';
import {
  buildValidationProblem,
  extractCorrelationId,
  getValidated,
  validateRequest,
} from '../../server/src/middleware/validate-request';
import { TokenVault, type TokenValidationResult } from '../../server/src/services/auth/token-vault';
import { APP_ROLES } from '../../shared/auth/roles';
import { DEFAULT_TENANT_ID } from '../../server/src/persistence/persistence-types';

interface MockResState {
  statusCode: number;
  body: unknown;
  headers: Record<string, string>;
  locals: Record<string, unknown>;
}

function createMockReq(overrides: Partial<AuthenticatedRequest> = {}): AuthenticatedRequest {
  return {
    headers: {},
    query: {},
    params: {},
    body: undefined,
    ip: '127.0.0.1',
    path: '/api/v1/test',
    ...overrides,
  } as AuthenticatedRequest;
}

function createMockRes(): { res: Response; state: MockResState } {
  const state: MockResState = {
    statusCode: 200,
    body: undefined,
    headers: {},
    locals: {},
  };
  const res = {
    locals: state.locals,
    setHeader(name: string, value: string) {
      state.headers[name.toLowerCase()] = String(value);
      return res;
    },
    status(code: number) {
      state.statusCode = code;
      return res;
    },
    json(payload: unknown) {
      state.body = payload;
      return res;
    },
  } as unknown as Response;
  return { res, state };
}

describe('Security Middleware — auth.ts branch closure', () => {
  const savedEnv: Record<string, string | undefined> = {};
  const envKeys = [
    'NODE_ENV',
    'ALLOW_CI_BYPASS',
    'POLYGLOT_CI_TEST_SECRET',
    'POLYGLOT_MCP_SERVER_TOKEN',
  ] as const;

  let tmpDir: string;
  let vault: TokenVault;

  beforeEach(() => {
    for (const key of envKeys) {
      savedEnv[key] = process.env[key];
    }
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'polyglot-auth-mw-'));
    vault = new TokenVault(path.join(tmpDir, 'tokens.json'));
  });

  afterEach(() => {
    for (const key of envKeys) {
      if (savedEnv[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = savedEnv[key];
      }
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  it('maps persistence dialects to tenant isolation modes', () => {
    expect(resolveIsolationMode('postgres')).toBe('postgres_rls');
    expect(resolveIsolationMode('sqlite')).toBe('sqlite_where');
    expect(resolveIsolationMode('memory')).toBe('memory');
    expect(resolveIsolationMode(undefined)).toBe('memory');
  });

  it('extracts request tenantId from principal, header, or falls back on invalid header', () => {
    expect(extractRequestTenantId(createMockReq({ tenantId: 'tenant-bound' }))).toBe('tenant-bound');
    expect(extractRequestTenantId(createMockReq({ headers: { 'x-tenant-id': 'tenant-alpha' } }))).toBe('tenant-alpha');
    expect(extractRequestTenantId(createMockReq({ headers: { 'x-tenant-id': 'bad tenant id!!!' } }))).toBe(DEFAULT_TENANT_ID);
  });

  it('rejects ?token= query parameter authentication and invalid X-Tenant-Id headers', () => {
    const mw = createAuthMiddleware(vault, 'sqlite_where');

    const queryReq = createMockReq({ query: { token: 'secret' } });
    const queryRes = createMockRes();
    const next1 = vi.fn();
    mw(queryReq, queryRes.res, next1);
    expect(queryRes.state.statusCode).toBe(401);
    expect(next1).not.toHaveBeenCalled();

    const arrayBadTenantReq = createMockReq({ headers: { 'x-tenant-id': ['invalid tenant!!', 'other'] } });
    const arrayBadTenantRes = createMockRes();
    const next2 = vi.fn();
    mw(arrayBadTenantReq, arrayBadTenantRes.res, next2);
    expect(arrayBadTenantRes.state.statusCode).toBe(400);
    expect(next2).not.toHaveBeenCalled();

    const whitespaceTenantReq = createMockReq({ headers: { 'x-tenant-id': '   ' } });
    const whitespaceTenantRes = createMockRes();
    const next3 = vi.fn();
    mw(whitespaceTenantReq, whitespaceTenantRes.res, next3);
    expect(whitespaceTenantRes.state.statusCode).toBe(401);
    expect(next3).not.toHaveBeenCalled();
  });

  it('handles CI test bypass strictly (matching length, mismatching length, disabled env)', () => {
    const mw = createAuthMiddleware(vault, 'postgres_rls');

    process.env.NODE_ENV = 'test';
    process.env.ALLOW_CI_BYPASS = 'true';
    process.env.POLYGLOT_CI_TEST_SECRET = 'ci-secret-12345';

    const okReq = createMockReq({
      headers: {
        'x-polyglot-test-secret': 'ci-secret-12345',
        'x-tenant-id': ['tenant-ci'],
      },
    });
    const okRes = createMockRes();
    const okNext = vi.fn();
    mw(okReq, okRes.res, okNext);
    expect(okNext).toHaveBeenCalledTimes(1);
    expect(okReq.principal?.authType).toBe('ci-test-bypass');
    expect(okReq.tenantId).toBe('tenant-ci');
    expect(okReq.tenantContext?.isolationMode).toBe('postgres_rls');

    const okDefaultTenantReq = createMockReq({
      headers: { 'x-polyglot-test-secret': 'ci-secret-12345' },
    });
    const okDefaultTenantRes = createMockRes();
    const okDefaultNext = vi.fn();
    mw(okDefaultTenantReq, okDefaultTenantRes.res, okDefaultNext);
    expect(okDefaultNext).toHaveBeenCalledTimes(1);
    expect(okDefaultTenantReq.tenantId).toBe(DEFAULT_TENANT_ID);

    const shortReq = createMockReq({
      headers: { 'x-polyglot-test-secret': 'short' },
    });
    const shortRes = createMockRes();
    const shortNext = vi.fn();
    mw(shortReq, shortRes.res, shortNext);
    expect(shortRes.state.statusCode).toBe(401);
    expect(shortNext).not.toHaveBeenCalled();

    delete process.env.ALLOW_CI_BYPASS;
    const disabledReq = createMockReq({
      headers: { 'x-polyglot-test-secret': 'ci-secret-12345' },
    });
    const disabledRes = createMockRes();
    const disabledNext = vi.fn();
    mw(disabledReq, disabledRes.res, disabledNext);
    expect(disabledRes.state.statusCode).toBe(401);
    expect(disabledNext).not.toHaveBeenCalled();
  });

  it('rejects expired, revoked, invalid, and cross-tenant tokens and attaches valid principals', () => {
    const mw = createAuthMiddleware(vault, 'memory');

    const expired = vault.createToken('expired', 'tok-exp', {
      role: APP_ROLES.VERIFIER,
      tenantId: 'tenant-a',
      expiresInMs: 1000,
    });
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_000);
    const expReq = createMockReq({ headers: { authorization: `Bearer ${expired.rawToken}` } });
    const expRes = createMockRes();
    const expNext = vi.fn();
    mw(expReq, expRes.res, expNext);
    expect(expRes.state.statusCode).toBe(401);
    expect(JSON.stringify(expRes.state.body)).toContain('expired');
    nowSpy.mockRestore();

    const active = vault.createToken('active', 'tok-ok', {
      userId: 'user-1',
      role: APP_ROLES.VERIFIER,
      baseRole: APP_ROLES.COLLABORATOR,
      tenantId: 'tenant-a',
    });

    const crossReq = createMockReq({
      headers: {
        authorization: `Bearer ${active.rawToken}`,
        'x-tenant-id': 'tenant-b',
      },
    });
    const crossRes = createMockRes();
    const crossNext = vi.fn();
    mw(crossReq, crossRes.res, crossNext);
    expect(crossRes.state.statusCode).toBe(403);
    expect(crossNext).not.toHaveBeenCalled();

    const validReq = createMockReq({
      headers: {
        authorization: `Bearer ${active.rawToken}`,
        'x-tenant-id': 'tenant-a',
        'x-correlation-id': 'corr-123',
      },
    });
    const validRes = createMockRes();
    const validNext = vi.fn();
    mw(validReq, validRes.res, validNext);
    expect(validNext).toHaveBeenCalledTimes(1);
    expect(validReq.principal?.userId).toBe('user-1');
    expect(validReq.principal?.baseRole).toBe(APP_ROLES.COLLABORATOR);

    vault.revokeToken('tok-ok');
    const revReq = createMockReq({ headers: { authorization: `Bearer ${active.rawToken}` } });
    const revRes = createMockRes();
    mw(revReq, revRes.res, vi.fn());
    expect(revRes.state.statusCode).toBe(401);
  });

  it('exercises fallback defaults when vault returns minimal validation metadata and default authMiddleware', () => {
    const fakeVault = {
      hasAsyncPersistence: () => false,
      validateToken: (): TokenValidationResult => ({
        valid: true,
        role: APP_ROLES.VIEWER,
      }),
    } as unknown as TokenVault;
    const mw = createAuthMiddleware(fakeVault, 'memory');
    const req = createMockReq({ headers: { authorization: 'Bearer any-tok' } });
    const { res } = createMockRes();
    const next = vi.fn();
    mw(req, res, next);
    expect(next).toHaveBeenCalledTimes(1);
    expect(req.principal?.tokenId).toBe('token-session');
    expect(req.principal?.userId).toBe('token-session');
    expect(req.principal?.tenantId).toBe(DEFAULT_TENANT_ID);
    expect(req.principal?.authType).toBe('api-key');

    const defaultRes = createMockRes();
    authMiddleware(createMockReq(), defaultRes.res, vi.fn());
    expect(defaultRes.state.statusCode).toBe(401);
  });

  it('handles async persistence validation success and rejection paths', async () => {
    const asyncVault = {
      hasAsyncPersistence: () => true,
      validateTokenAsync: vi.fn().mockResolvedValueOnce({
        valid: true,
        tokenId: 'tok-async',
        userId: 'u-async',
        role: APP_ROLES.ADMIN,
        baseRole: APP_ROLES.ADMIN,
        tenantId: 'tenant-async',
        authType: 'session',
      }),
    } as unknown as TokenVault;

    const mw = createAuthMiddleware(asyncVault, 'postgres_rls');
    const req = createMockReq({ headers: { authorization: 'Bearer pgt.async.tok' } });
    const { res } = createMockRes();

    await new Promise<void>((resolve) => {
      mw(req, res, (() => resolve()) as NextFunction);
    });
    expect(req.principal?.tokenId).toBe('tok-async');
    expect(req.tenantId).toBe('tenant-async');

    const failingVault = {
      hasAsyncPersistence: () => true,
      validateTokenAsync: vi.fn().mockRejectedValueOnce(new Error('DB down')),
    } as unknown as TokenVault;
    const failMw = createAuthMiddleware(failingVault, 'postgres_rls');
    const err = await new Promise<unknown>((resolve) => {
      failMw(createMockReq({ headers: { authorization: 'Bearer pgt.async.tok' } }), createMockRes().res, ((e?: unknown) => resolve(e)) as NextFunction);
    });
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toBe('DB down');
  });

  it('enforces mcpOriginMiddleware on string, array, allowed, untrusted, and absent Origin headers', () => {
    const absentNext = vi.fn();
    mcpOriginMiddleware(createMockReq({ headers: { host: 'localhost:3000' } }), createMockRes().res, absentNext);
    expect(absentNext).toHaveBeenCalledTimes(1);

    const allowedNext = vi.fn();
    mcpOriginMiddleware(
      createMockReq({ headers: { origin: 'http://localhost:3000', host: 'localhost:3000' } }),
      createMockRes().res,
      allowedNext,
    );
    expect(allowedNext).toHaveBeenCalledTimes(1);

    const arrayUntrustedRes = createMockRes();
    const arrayUntrustedNext = vi.fn();
    mcpOriginMiddleware(
      createMockReq({ headers: { origin: ['https://evil.example.com'], host: 'localhost:3000' } }),
      arrayUntrustedRes.res,
      arrayUntrustedNext,
    );
    expect(arrayUntrustedRes.state.statusCode).toBe(403);
    expect(arrayUntrustedRes.state.headers['content-type']).toBe('application/problem+json');
    expect(arrayUntrustedNext).not.toHaveBeenCalled();

    const nonStringArrayNext = vi.fn();
    mcpOriginMiddleware(
      createMockReq({ headers: { origin: [] as string[], host: 'localhost:3000' } }),
      createMockRes().res,
      nonStringArrayNext,
    );
    expect(nonStringArrayNext).toHaveBeenCalledTimes(1);
  });

  it('handles createMcpAuthMiddleware query ban, dedicated secret (header/bearer/tenant), and fallback vault delegation', async () => {
    const mw = createMcpAuthMiddleware(vault, 'sqlite_where');

    const queryRes = createMockRes();
    mw(createMockReq({ query: { token: 'forbidden' } }), queryRes.res, vi.fn());
    expect(queryRes.state.statusCode).toBe(401);
    expect(queryRes.state.headers['www-authenticate']).toBeDefined();

    process.env.POLYGLOT_MCP_SERVER_TOKEN = 'mcp-dedicated-secret-xyz';

    const hdrReq = createMockReq({
      headers: { 'x-mcp-token': 'mcp-dedicated-secret-xyz', 'x-tenant-id': 'tenant-mcp' },
    });
    const hdrNext = vi.fn();
    mw(hdrReq, createMockRes().res, hdrNext);
    expect(hdrNext).toHaveBeenCalledTimes(1);
    expect(hdrReq.mcpAuthenticated).toBe(true);
    expect(hdrReq.tenantId).toBe('tenant-mcp');
    expect(hdrReq.principal?.authType).toBe('mcp-secret');

    const bearerReq = createMockReq({
      headers: { authorization: 'Bearer mcp-dedicated-secret-xyz' },
    });
    const bearerNext = vi.fn();
    mw(bearerReq, createMockRes().res, bearerNext);
    expect(bearerNext).toHaveBeenCalledTimes(1);
    expect(bearerReq.tenantId).toBe(DEFAULT_TENANT_ID);

    const badTenantRes = createMockRes();
    const badTenantNext = vi.fn();
    mw(
      createMockReq({
        headers: { 'x-mcp-token': 'mcp-dedicated-secret-xyz', 'x-tenant-id': 'bad tenant!!' },
      }),
      badTenantRes.res,
      badTenantNext,
    );
    expect(badTenantRes.state.statusCode).toBe(400);
    expect(badTenantNext).not.toHaveBeenCalled();

    delete process.env.POLYGLOT_MCP_SERVER_TOKEN;

    const tok = vault.createToken('mcp-user', 'tok-mcp-1', { role: APP_ROLES.VERIFIER, tenantId: 'tenant-m' });
    const fbReq = createMockReq({ headers: { authorization: `Bearer ${tok.rawToken}` } });
    const fbNext = vi.fn();
    mw(fbReq, createMockRes().res, fbNext);
    expect(fbNext).toHaveBeenCalledTimes(1);
    expect(fbReq.mcpAuthenticated).toBe(true);

    const errVault = {
      hasAsyncPersistence: () => true,
      validateTokenAsync: vi.fn().mockRejectedValueOnce(new Error('MCP DB err')),
    } as unknown as TokenVault;
    const errMw = createMcpAuthMiddleware(errVault, 'memory');
    const delegatedErr = await new Promise<unknown>((resolve) => {
      errMw(createMockReq({ headers: { authorization: 'Bearer bad' } }), createMockRes().res, ((e?: unknown) => resolve(e)) as NextFunction);
    });
    expect(delegatedErr).toBeInstanceOf(Error);

    const defaultMcpRes = createMockRes();
    mcpAuthMiddleware(createMockReq(), defaultMcpRes.res, vi.fn());
    expect(defaultMcpRes.state.statusCode).toBe(401);
  });

  it('enforces requireRole for missing role, unauthorized role, and permitted role', () => {
    const guard = requireRole(APP_ROLES.ADMIN, APP_ROLES.VERIFIER);

    const missingRes = createMockRes();
    guard(createMockReq(), missingRes.res, vi.fn());
    expect(missingRes.state.statusCode).toBe(401);

    const forbiddenRes = createMockRes();
    guard(createMockReq({ userRole: APP_ROLES.VIEWER }), forbiddenRes.res, vi.fn());
    expect(forbiddenRes.state.statusCode).toBe(403);

    const okNext = vi.fn();
    guard(
      createMockReq({
        principal: {
          tokenId: 't1',
          userId: 'u1',
          role: APP_ROLES.ADMIN,
          baseRole: APP_ROLES.ADMIN,
          tenantId: DEFAULT_TENANT_ID,
          authType: 'api-key',
        },
      }),
      createMockRes().res,
      okNext,
    );
    expect(okNext).toHaveBeenCalledTimes(1);
  });
});

describe('Security Middleware — rate-limit.ts branch closure', () => {
  const envKey = 'TEST_RL_MAX_OVERRIDE';

  afterEach(() => {
    delete process.env[envKey];
  });

  it('applies envMaxVar overrides when positive, falls back on invalid/zero, and uses token/ip/default keys', () => {
    let clock = 10_000;
    const limiter = createRateLimitMiddleware({
      windowMs: 1000,
      maxRequests: 2,
      keyPrefix: 'sec',
      envMaxVar: envKey,
      getNow: () => clock,
    });

    process.env[envKey] = '0';
    const next1 = vi.fn();
    const res1 = createMockRes();
    limiter(createMockReq({ ip: undefined, headers: {} }), res1.res, next1);
    expect(next1).toHaveBeenCalledTimes(1);
    expect(res1.state.headers['x-ratelimit-limit']).toBe('2');

    const res2 = createMockRes();
    limiter(createMockReq({ ip: undefined, headers: { 'x-correlation-id': 'rl-corr' } }), res2.res, vi.fn());
    expect(res2.state.headers['x-ratelimit-remaining']).toBe('1');

    const res3 = createMockRes();
    limiter(createMockReq({ ip: undefined, headers: {} }), res3.res, vi.fn());
    expect(res3.state.statusCode).toBe(429);
    expect(res3.state.headers['retry-after']).toBe('1');

    // Window expires cleanly
    clock += 2000;
    const resAfterWindow = createMockRes();
    const nextAfterWindow = vi.fn();
    limiter(createMockReq({ ip: undefined, headers: {} }), resAfterWindow.res, nextAfterWindow);
    expect(nextAfterWindow).toHaveBeenCalledTimes(1);

    // Valid positive env override
    process.env[envKey] = '5';
    const resOverride = createMockRes();
    limiter(createMockReq({ userTokenId: 'tok-user-1', ip: '10.0.0.1' }), resOverride.res, vi.fn());
    expect(resOverride.state.headers['x-ratelimit-limit']).toBe('5');
  });

  it('uses defaults when createRateLimitMiddleware is invoked with no options', () => {
    const limiter = createRateLimitMiddleware();
    const res = createMockRes();
    const next = vi.fn();
    limiter(createMockReq({ ip: '192.0.2.1' }), res.res, next);
    expect(next).toHaveBeenCalledTimes(1);
    expect(res.state.headers['x-ratelimit-limit']).toBe('100');
  });
});

describe('Security Middleware — validate-request.ts branch closure', () => {
  it('extracts trimmed correlation ID or generates UUID fallback', () => {
    expect(extractCorrelationId(createMockReq({ headers: { 'x-correlation-id': '  cid-42  ' } }))).toBe('cid-42');
    expect(extractCorrelationId(createMockReq({ headers: { 'x-correlation-id': '   ' } }))).toMatch(/^[0-9a-f-]{36}$/i);
    expect(extractCorrelationId(createMockReq())).toMatch(/^[0-9a-f-]{36}$/i);
  });

  it('builds RFC 9457 validation problems for 400/422, with/without prefix, empty path, and empty issues', () => {
    const p422 = buildValidationProblem(
      'cid-1',
      [
        { target: 'body', path: 'name', code: 'invalid_type', message: 'Required' },
        { target: 'query', path: '', code: 'custom', message: 'Malformed' },
      ],
      { invalidStatus: 422, detailPrefix: 'Invalid payload' },
    );
    expect(p422.status).toBe(422);
    expect(p422.detail).toContain('Invalid payload: body.name: Required; query: Malformed');

    const p400Empty = buildValidationProblem('cid-2', []);
    expect(p400Empty.status).toBe(400);
    expect(typeof p400Empty.detail).toBe('string');
    expect((p400Empty.detail as string).length).toBeGreaterThan(0);
  });

  it('validates params, query, and body (success, undefined fallback, and failures)', () => {
    const mw = validateRequest(
      {
        params: z.object({ id: z.string().min(1) }),
        query: z.object({ limit: z.coerce.number().int().min(1).default(10) }),
        body: z.object({ title: z.string().min(2) }),
      },
      { invalidStatus: 422 },
    );

    const okReq = createMockReq({
      params: { id: 'p-1' },
      query: { limit: '5' },
      body: { title: 'Hello' },
    });
    const okRes = createMockRes();
    const okNext = vi.fn();
    mw(okReq, okRes.res, okNext);
    expect(okNext).toHaveBeenCalledTimes(1);
    const validated = getValidated<{ id: string }, { limit: number }, { title: string }>(okRes.res);
    expect(validated.params.id).toBe('p-1');
    expect(validated.query.limit).toBe(5);
    expect(validated.body.title).toBe('Hello');

    const undefReq = createMockReq({
      params: undefined,
      query: undefined,
      body: undefined,
    });
    const undefRes = createMockRes();
    const undefNext = vi.fn();
    mw(undefReq, undefRes.res, undefNext);
    expect(undefRes.state.statusCode).toBe(422);
    expect(undefRes.state.headers['content-type']).toBe('application/problem+json');
    expect(undefNext).not.toHaveBeenCalled();

    const bodyOnlyPassMw = validateRequest({ query: z.object({ ok: z.string().optional() }) });
    const reqNoBody = createMockReq({ body: { keep: true } });
    const resNoBody = createMockRes();
    const nextNoBody = vi.fn();
    bodyOnlyPassMw(reqNoBody, resNoBody.res, nextNoBody);
    expect(nextNoBody).toHaveBeenCalledTimes(1);
    expect(reqNoBody.body).toEqual({ keep: true });
  });
});
