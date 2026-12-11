import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import supertest from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../server/src/app';
import { centralErrorHandler } from '../../server/src/middleware/error-handler';
import {
  buildViteSecurityHeaders,
  createSecurityHeadersMiddleware,
  resolveSecurityHeadersConfig,
} from '../../server/src/middleware/security-headers';
import { createWorkspacesRouter } from '../../server/src/routes/workspaces';
import { createTelemetryRouter } from '../../server/src/routes/telemetry';
import { proofReuseRouter } from '../../server/src/routes/proof-reuse';
import { proofReuseService } from '../../src/services/proof/reuse/proof-reuse-service';
import { tokenVault } from '../../server/src/services/auth/token-vault';
import { APP_ROLES } from '../../shared/auth/roles';

describe('Sprint 4 HTTP Security Headers & Express 5 Centralized Error Propagation', () => {
  let tmpDir: string;
  let verifierToken: string;
  let verifierTokenId: string;
  const tokensPath = path.resolve('data/tokens.json');
  let prevTokensContent: string | null = null;

  const envSnapshot: Record<string, string | undefined> = {};
  const managedEnvKeys = [
    'POLYGLOT_ENABLE_CROSS_ORIGIN_ISOLATION',
    'POLYGLOT_COEP_POLICY',
    'POLYGLOT_ENABLE_CSP',
    'POLYGLOT_CSP_POLICY',
    'POLYGLOT_FRAME_ANCESTORS',
    'POLYGLOT_X_FRAME_OPTIONS',
    'POLYGLOT_ENABLE_HSTS',
  ];

  beforeAll(() => {
    prevTokensContent = fs.existsSync(tokensPath) ? fs.readFileSync(tokensPath, 'utf8') : null;
    for (const key of managedEnvKeys) {
      envSnapshot[key] = process.env[key];
      delete process.env[key];
    }

    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'polyglot-sprint4-sec-'));
    const tok = tokenVault.createToken('Sprint 4 Test Verifier', undefined, {
      userId: 'sprint4-verifier',
      role: APP_ROLES.VERIFIER,
      expiresInMs: 3600_000,
    });
    verifierToken = tok.rawToken;
    verifierTokenId = tok.id;
  });

  afterAll(() => {
    for (const key of managedEnvKeys) {
      if (envSnapshot[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = envSnapshot[key];
      }
    }
    tokenVault.revokeToken(verifierTokenId);
    if (prevTokensContent !== null) {
      fs.writeFileSync(tokensPath, prevTokensContent, 'utf8');
    } else if (fs.existsSync(tokensPath)) {
      fs.rmSync(tokensPath, { force: true });
    }
    if (fs.existsSync(tmpDir)) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('1. createApp disables x-powered-by and enforces baseline defensive headers by default', async () => {
    const app = createApp({
      settingsStoragePath: path.join(tmpDir, 'settings.enc.json'),
    });

    const res = await supertest(app).get('/healthz');
    expect(res.status).toBe(200);
    expect(res.headers['x-powered-by']).toBeUndefined();
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['referrer-policy']).toBe('strict-origin-when-cross-origin');
    expect(res.headers['permissions-policy']).toBe('camera=(), microphone=(), geolocation=()');

    // Iframe preview safe defaults: COOP/COEP/X-Frame-Options/CSP omitted unless opted in
    expect(res.headers['cross-origin-opener-policy']).toBeUndefined();
    expect(res.headers['cross-origin-embedder-policy']).toBeUndefined();
    expect(res.headers['x-frame-options']).toBeUndefined();
    expect(res.headers['content-security-policy']).toBeUndefined();
    expect(res.headers['strict-transport-security']).toBeUndefined();
  });

  it('2. resolves configurable COOP/COEP (credentialless & require-corp), CSP, X-Frame-Options, and HSTS', async () => {
    const app = express();
    app.disable('x-powered-by');
    app.use(
      createSecurityHeadersMiddleware({
        POLYGLOT_ENABLE_CROSS_ORIGIN_ISOLATION: 'true',
        POLYGLOT_ENABLE_CSP: 'true',
        POLYGLOT_FRAME_ANCESTORS: "'self' https://aistudio.google.com",
        POLYGLOT_X_FRAME_OPTIONS: 'SAMEORIGIN',
        POLYGLOT_ENABLE_HSTS: 'true',
      }),
    );
    app.get('/probe', (_req, res) => res.json({ ok: true }));

    const res = await supertest(app).get('/probe');
    expect(res.status).toBe(200);
    expect(res.headers['cross-origin-opener-policy']).toBe('same-origin');
    expect(res.headers['cross-origin-embedder-policy']).toBe('credentialless');
    expect(res.headers['cross-origin-resource-policy']).toBe('same-origin');
    expect(res.headers['content-security-policy']).toContain(
      "frame-ancestors 'self' https://aistudio.google.com",
    );
    expect(res.headers['x-frame-options']).toBe('SAMEORIGIN');
    expect(res.headers['strict-transport-security']).toBe(
      'max-age=31536000; includeSubDomains; preload',
    );

    const strictCfg = resolveSecurityHeadersConfig({
      POLYGLOT_ENABLE_CROSS_ORIGIN_ISOLATION: '1',
      POLYGLOT_COEP_POLICY: 'require-corp',
      POLYGLOT_ENABLE_CSP: 'true',
      POLYGLOT_CSP_POLICY: "default-src 'none'",
      POLYGLOT_X_FRAME_OPTIONS: 'DENY',
      NODE_ENV: 'production',
    });
    expect(strictCfg.coepPolicy).toBe('require-corp');
    expect(strictCfg.cspPolicy).toBe("default-src 'none'");
    expect(strictCfg.xFrameOptions).toBe('DENY');

    const viteDefault = buildViteSecurityHeaders({});
    expect(viteDefault['Cross-Origin-Opener-Policy']).toBeUndefined();
    expect(viteDefault['X-Content-Type-Options']).toBe('nosniff');

    const viteIsolated = buildViteSecurityHeaders({
      POLYGLOT_ENABLE_CROSS_ORIGIN_ISOLATION: 'true',
    });
    expect(viteIsolated['Cross-Origin-Opener-Policy']).toBe('same-origin');
    expect(viteIsolated['Cross-Origin-Embedder-Policy']).toBe('credentialless');
  });

  it('3. centralErrorHandler maps Sprint 4 domain errors, Retry-After headers, and RFC 9457 Problem Details', async () => {
    const app = express();
    app.use((req: Request, res: Response, next: NextFunction) => {
      res.setHeader('X-Correlation-ID', 'cid-sprint4-test');
      next();
    });

    app.get('/err/problem', () => {
      throw {
        toProblemDetails: (correlationId?: string) => ({
          type: 'https://polyglot.studio/errors/CUSTOM_DOMAIN',
          title: 'Custom Domain Rejection',
          status: 409,
          detail: `Conflict for ${correlationId}`,
          code: 'CUSTOM_DOMAIN',
          correlationId: correlationId ?? 'cid-fallback',
          retryable: false,
          category: 'input',
        }),
      };
    });
    app.get('/err/toolchain', () => {
      throw Object.assign(new Error('Unsupported lean v4.0.0'), {
        code: 'LEAN_BEAM_TOOLCHAIN_UNSUPPORTED',
      });
    });
    app.get('/err/consent', () => {
      throw Object.assign(new Error('Explicit consent required'), {
        code: 'CONSENT_REQUIRED',
        statusCode: 403,
      });
    });
    app.get('/err/rate-limit', () => {
      throw Object.assign(new Error('Too many requests'), {
        code: 'RATE_LIMITED',
        status: 429,
        retryAfter: 45,
      });
    });
    app.get('/err/unavailable', () => {
      throw Object.assign(new Error('LeanProbe offline'), {
        code: 'LEANPROBE_UNAVAILABLE',
      });
    });
    app.get('/err/traversal', () => {
      throw new Error('PATH_TRAVERSAL_REJECTED: Unsafe path ../secret');
    });
    app.get('/err/timeout', () => {
      throw new Error('TIMEOUT: Proof search deadline exceeded');
    });
    app.get('/err/unexpected', async () => {
      await Promise.reject(new Error('Unexpected Express 5 async rejection'));
    });

    app.use(centralErrorHandler);

    const problemRes = await supertest(app)
      .get('/err/problem')
      .set('X-Correlation-ID', 'cid-sprint4-test');
    expect(problemRes.status).toBe(409);
    expect(problemRes.headers['content-type']).toContain('application/problem+json');
    expect(problemRes.body.code).toBe('CUSTOM_DOMAIN');
    expect(problemRes.body.correlationId).toBe('cid-sprint4-test');

    const tcRes = await supertest(app).get('/err/toolchain');
    expect(tcRes.status).toBe(422);
    expect(tcRes.body.code).toBe('LEAN_BEAM_TOOLCHAIN_UNSUPPORTED');

    const consentRes = await supertest(app).get('/err/consent');
    expect(consentRes.status).toBe(403);
    expect(consentRes.body.code).toBe('FORBIDDEN_OPERATION');

    const rlRes = await supertest(app).get('/err/rate-limit');
    expect(rlRes.status).toBe(429);
    expect(rlRes.headers['retry-after']).toBe('45');
    expect(rlRes.body.code).toBe('RATE_LIMIT_EXCEEDED');

    const unavailRes = await supertest(app).get('/err/unavailable');
    expect(unavailRes.status).toBe(503);
    expect(unavailRes.body.code).toBe('SERVICE_UNAVAILABLE');

    const travRes = await supertest(app).get('/err/traversal');
    expect(travRes.status).toBe(400);
    expect(travRes.body.title).toBe('Path Traversal Rejected');
    expect(travRes.body.code).toBe('INVALID_JSON_INPUT');

    const timeoutRes = await supertest(app).get('/err/timeout');
    expect(timeoutRes.status).toBe(408);
    expect(timeoutRes.headers['retry-after']).toBe('30');
    expect(timeoutRes.body.code).toBe('REQUEST_TIMEOUT');

    const unexpectedRes = await supertest(app).get('/err/unexpected');
    expect(unexpectedRes.status).toBe(500);
    expect(unexpectedRes.body.code).toBe('INTERNAL_SERVER_ERROR');
  });

  it('4. refactored Express 5 route modules propagate errors natively to centralErrorHandler', async () => {
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      // Simulate authenticated verifier user for isolated router test
      (req as unknown as { auth?: unknown }).auth = {
        authenticated: true,
        userId: 'sprint4-verifier',
        role: APP_ROLES.VERIFIER,
        tokenId: verifierTokenId,
      };
      next();
    });

    const failingStore = {
      listWorkspaces: vi.fn().mockImplementation(() => {
        throw new Error('PATH_TRAVERSAL_REJECTED: workspace store traversal');
      }),
      createWorkspace: vi.fn(),
      getWorkspace: vi.fn(),
      deleteWorkspace: vi.fn(),
    };
    app.use('/api/v1/workspaces', createWorkspacesRouter(failingStore as never));

    vi.spyOn(proofReuseService, 'search').mockRejectedValueOnce(new Error('Vector index offline'));
    app.use('/api/v1/proof-reuse', proofReuseRouter);

    app.use('/api/v1/telemetry', createTelemetryRouter());
    app.use(centralErrorHandler);

    const wsRes = await supertest(app)
      .get('/api/v1/workspaces')
      .set('Authorization', `Bearer ${verifierToken}`);
    expect(wsRes.status).toBe(400);
    expect(wsRes.headers['content-type']).toContain('application/problem+json');
    expect(wsRes.body.title).toBe('Path Traversal Rejected');

    const reuseRes = await supertest(app)
      .post('/api/v1/proof-reuse/search')
      .send({ goal: 'n + m = m + n', leanToolchain: 'v4.34.0-rc1' });
    expect(reuseRes.status).toBe(500);
    expect(reuseRes.headers['content-type']).toContain('application/problem+json');
    expect(reuseRes.body.detail).toContain('Vector index offline');
  });
});
