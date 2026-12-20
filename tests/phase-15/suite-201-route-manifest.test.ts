/**
 * Test Suite 201: Canonical Route Manifest, Mount Deduplication & Reachability (Sprint 1 S1.3)
 *
 * Validates:
 * 201.1: Every router module under server/src/routes/ is registered in ROUTE_MANIFEST.
 * 201.2: Duplicate workspacesRouter mount is eliminated in server/src/app.ts.
 * 201.3: /api/health reports dynamic MOUNTED_DOMAIN_ROUTES_COUNT (27) and routeManifestEntries.
 * 201.4: Every ROUTE_MANIFEST entry is reachable without accidental 404 when unauthenticated (401/200/503).
 * 201.5: Every protected ROUTE_MANIFEST entry responds under authenticated Admin token without 404.
 * 201.6: /api/v1/workspaces/:id/blueprint/verify enforces 401 (unauth), 403 (collaborator), and passes verifier.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { describe, it, expect } from 'vitest';
import { createApp } from '../../server/src/app';
import {
  MOUNTED_DOMAIN_ROUTES_COUNT,
  ROUTE_MANIFEST,
} from '../../server/src/routes/route-manifest';
import { InMemoryPersistenceStore } from '../../server/src/persistence/persistence-types';
import { APP_ROLES } from '../../shared/auth/roles';

interface TestHarnessContext {
  readonly app: ReturnType<typeof createApp>;
  readonly adminToken: string;
  readonly verifierToken: string;
  readonly collaboratorToken: string;
  cleanup(): void;
}

async function createIsolatedHarness(): Promise<TestHarnessContext> {
  const usersPath = path.resolve('data/users.json');
  const tokensPath = path.resolve('data/tokens.json');
  const settingsPath = path.resolve('data/settings.json');
  const prevUsers = fs.existsSync(usersPath) ? fs.readFileSync(usersPath, 'utf-8') : null;
  const prevTokens = fs.existsSync(tokensPath) ? fs.readFileSync(tokensPath, 'utf-8') : null;
  const prevSettings = fs.existsSync(settingsPath) ? fs.readFileSync(settingsPath, 'utf-8') : null;
  const prevPasscode = process.env.POLYGLOT_ADMIN_PASSCODE;
  const prevRateLimit = process.env.RATE_LIMIT_MAX;

  process.env.POLYGLOT_ADMIN_PASSCODE = 'suite-201-passcode-987654321';
  process.env.RATE_LIMIT_MAX = '2000';

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'polyglot-suite201-'));
  const app = createApp({
    persistence: new InMemoryPersistenceStore(),
    settingsStoragePath: path.join(tmpDir, 'settings.json'),
    chatStoragePath: path.join(tmpDir, 'chat.json'),
  });

  const restoreState = (): void => {
    if (prevPasscode === undefined) delete process.env.POLYGLOT_ADMIN_PASSCODE;
    else process.env.POLYGLOT_ADMIN_PASSCODE = prevPasscode;
    if (prevRateLimit === undefined) delete process.env.RATE_LIMIT_MAX;
    else process.env.RATE_LIMIT_MAX = prevRateLimit;

    const restoreFile = (filePath: string, content: string | null): void => {
      if (content === null) {
        if (fs.existsSync(filePath)) fs.rmSync(filePath, { force: true });
      } else {
        fs.mkdirSync(path.dirname(filePath), { recursive: true });
        fs.writeFileSync(filePath, content, 'utf-8');
      }
    };
    restoreFile(usersPath, prevUsers);
    restoreFile(tokensPath, prevTokens);
    restoreFile(settingsPath, prevSettings);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  };

  try {
    const statusRes = await request(app).get('/api/v1/auth/status');
    assert.equal(statusRes.status, 200);

    let adminToken: string;
    if ((statusRes.body as { requiresBootstrap?: boolean }).requiresBootstrap) {
      const bootRes = await request(app)
        .post('/api/v1/auth/bootstrap')
        .send({
          username: 'suite201admin',
          displayName: 'Suite 201 Admin',
          password: 'Suite201Password123!',
        });
      assert.equal(bootRes.status, 201);
      adminToken = (bootRes.body as { token: string }).token;
    } else {
      const loginRes = await request(app)
        .post('/api/v1/auth/login')
        .send({ passcode: 'suite-201-passcode-987654321' });
      assert.equal(loginRes.status, 200);
      adminToken = (loginRes.body as { token: string }).token;
    }

    const verRes = await request(app)
      .post('/api/v1/auth/tokens')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'suite201-verifier', role: APP_ROLES.VERIFIER, expiresInHours: 1 });
    assert.equal(verRes.status, 201);
    const verifierToken = (verRes.body as { rawToken: string }).rawToken;

    const colRes = await request(app)
      .post('/api/v1/auth/tokens')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'suite201-collab', role: APP_ROLES.COLLABORATOR, expiresInHours: 1 });
    assert.equal(colRes.status, 201);
    const collaboratorToken = (colRes.body as { rawToken: string }).rawToken;

    return {
      app,
      adminToken,
      verifierToken,
      collaboratorToken,
      cleanup: restoreState,
    };
  } catch (err) {
    restoreState();
    throw err;
  }
}

export async function runSuite201(): Promise<void> {
  console.log('Running Suite 201: Canonical Route Manifest & Reachability (6 sub-tests)...');

  const rootDir = process.cwd();
  const routesDir = path.join(rootDir, 'server/src/routes');
  const routeFiles = fs
    .readdirSync(routesDir)
    .filter((f) => f.endsWith('.ts') && f !== 'route-manifest.ts');

  const manifestModulesText = ROUTE_MANIFEST.map((entry) => entry.routerModule).join('\n');
  for (const file of routeFiles) {
    assert.ok(
      manifestModulesText.includes(file),
      `Router file server/src/routes/${file} must be cataloged in ROUTE_MANIFEST`
    );
  }
  console.log(`  ✓ 201.1 All ${routeFiles.length} router modules cataloged in ROUTE_MANIFEST (${ROUTE_MANIFEST.length} entries)`);

  const appSource = fs.readFileSync(path.join(rootDir, 'server/src/app.ts'), 'utf-8');
  const workspaceRouterMounts = appSource.match(/createWorkspacesRouter\(/g) ?? [];
  assert.equal(
    workspaceRouterMounts.length,
    1,
    'createWorkspacesRouter must be mounted exactly once in server/src/app.ts'
  );
  assert.ok(
    !/app\.post\(\s*'\/api\/v1\/workspaces\/:id\/blueprint\/verify'[^)]*workspacesRouter/s.test(appSource),
    'Duplicate workspacesRouter mount on blueprint/verify must be removed'
  );
  console.log('  ✓ 201.2 Duplicate workspacesRouter mount eliminated in server/src/app.ts');

  const harness = await createIsolatedHarness();
  try {
    const healthRes = await request(harness.app).get('/api/health');
    assert.equal(healthRes.status, 200);
    const healthBody = healthRes.body as {
      mountedRoutesCount: number;
      routeManifestEntries: number;
    };
    assert.equal(MOUNTED_DOMAIN_ROUTES_COUNT, 27);
    assert.equal(healthBody.mountedRoutesCount, MOUNTED_DOMAIN_ROUTES_COUNT);
    assert.equal(healthBody.routeManifestEntries, ROUTE_MANIFEST.length);
    console.log(
      `  ✓ 201.3 /api/health dynamically reports mountedRoutesCount=${healthBody.mountedRoutesCount}, entries=${healthBody.routeManifestEntries}`
    );

    for (const entry of ROUTE_MANIFEST) {
      const reqMethod = entry.probe.method.toLowerCase() as 'get' | 'post' | 'put';
      let reqBuilder = request(harness.app)[reqMethod](entry.probe.path);
      if (entry.probe.sampleBody && entry.probe.method !== 'GET') {
        reqBuilder = reqBuilder.send(entry.probe.sampleBody);
      }
      const res = await reqBuilder;
      assert.ok(
        entry.probe.unauthenticatedStatuses.includes(res.status),
        `Unauthenticated ${entry.probe.method} ${entry.probe.path} (${entry.id}) returned ${res.status}, expected one of [${entry.probe.unauthenticatedStatuses.join(', ')}]`
      );
      if (entry.authLevel !== 'public') {
        assert.notEqual(res.status, 404, `Protected route ${entry.probe.path} must return 401 rather than 404`);
      }
    }
    console.log(`  ✓ 201.4 Unauthenticated probes verified across all ${ROUTE_MANIFEST.length} manifest entries`);

    for (const entry of ROUTE_MANIFEST) {
      if (entry.authLevel === 'public' || !entry.probe.authenticatedStatuses) continue;
      const reqMethod = entry.probe.method.toLowerCase() as 'get' | 'post' | 'put';
      let reqBuilder = request(harness.app)
        [reqMethod](entry.probe.path)
        .set('Authorization', `Bearer ${harness.adminToken}`);
      if (entry.authLevel === 'mcp') {
        reqBuilder = reqBuilder.set('Origin', 'http://localhost:3000');
      }
      if (entry.probe.sampleBody && entry.probe.method !== 'GET') {
        reqBuilder = reqBuilder.send(entry.probe.sampleBody);
      }
      const res = await reqBuilder;
      assert.ok(
        entry.probe.authenticatedStatuses.includes(res.status),
        `Authenticated ${entry.probe.method} ${entry.probe.path} (${entry.id}) returned ${res.status}, expected one of [${entry.probe.authenticatedStatuses.join(', ')}]`
      );
    }
    console.log('  ✓ 201.5 Authenticated probes verified against all protected manifest routes');

    const verifyPath = '/api/v1/workspaces/ws-liquid-tensor/blueprint/verify';
    const unauthVerify = await request(harness.app).post(verifyPath).send({ nodeId: 'n1' });
    assert.equal(unauthVerify.status, 401);

    const collabVerify = await request(harness.app)
      .post(verifyPath)
      .set('Authorization', `Bearer ${harness.collaboratorToken}`)
      .send({ nodeId: 'n1' });
    assert.equal(collabVerify.status, 403);

    const verifVerify = await request(harness.app)
      .post(verifyPath)
      .set('Authorization', `Bearer ${harness.verifierToken}`)
      .send({ nodeId: 'nonexistent-node' });
    assert.ok([200, 400, 422].includes(verifVerify.status), `Expected 200/400/422 for verifier, got ${verifVerify.status}`);
    console.log('  ✓ 201.6 Blueprint verify RBAC verified (401 unauth, 403 collaborator, verifier pass-through)');

    // 201.7: Dynamic frontend API_ENDPOINTS SSOT parity — every endpoint in shared/config/api-endpoints.ts
    // must hit a real mounted route (never 404 or 405)
    const { API_ENDPOINTS } = await import('../../shared/config/api-endpoints');
    const apiEndpointProbes: Array<{ method: 'get' | 'post' | 'patch' | 'delete'; url: string; public?: boolean }> = [
      { method: 'get', url: API_ENDPOINTS.health.live, public: true },
      { method: 'get', url: API_ENDPOINTS.health.ready, public: true },
      { method: 'get', url: API_ENDPOINTS.auth.status, public: true },
      { method: 'post', url: API_ENDPOINTS.auth.login, public: true },
      { method: 'get', url: API_ENDPOINTS.auth.me },
      { method: 'post', url: API_ENDPOINTS.auth.logout },
      { method: 'post', url: API_ENDPOINTS.auth.switchRole },
      { method: 'get', url: API_ENDPOINTS.auth.users },
      { method: 'patch', url: API_ENDPOINTS.auth.userRole('nonexistent-user') },
      { method: 'get', url: API_ENDPOINTS.auth.tokens },
      { method: 'post', url: API_ENDPOINTS.auth.tokenRotate('nonexistent-tok') },
      { method: 'post', url: API_ENDPOINTS.auth.tokenRevoke('nonexistent-tok') },
      { method: 'post', url: API_ENDPOINTS.auth.streamTicket },
      { method: 'post', url: API_ENDPOINTS.auth.githubDeviceCode },
      { method: 'post', url: API_ENDPOINTS.auth.githubDeviceToken },
      { method: 'get', url: API_ENDPOINTS.settings.root },
      { method: 'post', url: API_ENDPOINTS.settings.recover },
      { method: 'get', url: API_ENDPOINTS.workspaces.list },
      { method: 'get', url: API_ENDPOINTS.workspaces.byId('ws-liquid-tensor') },
      { method: 'post', url: API_ENDPOINTS.workspaces.claim('ws-liquid-tensor') },
      { method: 'post', url: API_ENDPOINTS.workspaces.release('ws-liquid-tensor') },
      { method: 'post', url: API_ENDPOINTS.workspaces.verify('ws-liquid-tensor') },
      { method: 'post', url: API_ENDPOINTS.proof.duper },
      { method: 'post', url: API_ENDPOINTS.proof.disprove },
      { method: 'post', url: API_ENDPOINTS.proof.extractStates },
      { method: 'post', url: API_ENDPOINTS.proof.simplify },
      { method: 'post', url: API_ENDPOINTS.proof.blueprintSync },
      { method: 'post', url: API_ENDPOINTS.proof.probe },
      { method: 'post', url: API_ENDPOINTS.proof.proposalLoop },
      { method: 'post', url: API_ENDPOINTS.interact.leanStep },
      { method: 'post', url: API_ENDPOINTS.chat.completions },
      { method: 'get', url: API_ENDPOINTS.discovery.search('nat', 'lean') },
      { method: 'post', url: API_ENDPOINTS.autocorrect.deterministic },
      { method: 'post', url: API_ENDPOINTS.autocorrect.pythonFeedback },
      { method: 'post', url: API_ENDPOINTS.autocorrect.feedbackLoop },
      { method: 'post', url: API_ENDPOINTS.autocorrect.pythonSpecialized },
      { method: 'post', url: API_ENDPOINTS.autocorrect.specialized },
      { method: 'post', url: API_ENDPOINTS.autocorrect.cloud },
      { method: 'post', url: API_ENDPOINTS.autocorrect.certifiedCas },
      { method: 'post', url: API_ENDPOINTS.autocorrect.casFactor },
      { method: 'post', url: API_ENDPOINTS.autocorrect.casCoefficients },
      { method: 'post', url: API_ENDPOINTS.femev.paperproof('smoke-doc') },
      { method: 'post', url: API_ENDPOINTS.femev.verifyNumeric },
      { method: 'post', url: API_ENDPOINTS.contracts.parityCheck },
      { method: 'post', url: API_ENDPOINTS.contracts.bridge('pastaLean', 'translate') },
      { method: 'post', url: API_ENDPOINTS.translation.lp2 },
      { method: 'post', url: API_ENDPOINTS.translation.fidelityCheck },
      { method: 'post', url: API_ENDPOINTS.notebook.session },
      { method: 'post', url: API_ENDPOINTS.projects.lspecCiTemplate('smoke-proj') },
      { method: 'post', url: API_ENDPOINTS.projects.leanUpload },
      { method: 'post', url: API_ENDPOINTS.projects.leanSessionPin('00000000-0000-4000-8000-000000000000') },
      { method: 'post', url: API_ENDPOINTS.lean.execute },
      { method: 'post', url: API_ENDPOINTS.lean.consensus },
    ];
    const logoutTokRes = await request(harness.app)
      .post('/api/v1/auth/tokens')
      .set('Authorization', `Bearer ${harness.adminToken}`)
      .send({ name: 'suite201-logout-probe', role: APP_ROLES.ADMIN, expiresInHours: 1 });
    assert.equal(logoutTokRes.status, 201);
    const logoutProbeToken = (logoutTokRes.body as { rawToken: string }).rawToken;

    for (const probe of apiEndpointProbes) {
      let reqBuilder = request(harness.app)[probe.method](probe.url);
      if (!probe.public) {
        const bearer =
          probe.url === API_ENDPOINTS.auth.logout ? logoutProbeToken : harness.adminToken;
        reqBuilder = reqBuilder.set('Authorization', `Bearer ${bearer}`);
      }
      if (probe.method === 'post' || probe.method === 'patch') {
        reqBuilder = reqBuilder.send({});
      }
      const res = await reqBuilder;
      if (!probe.public) {
        assert.notEqual(
          res.status,
          401,
          `Authenticated probe ${probe.method.toUpperCase()} ${probe.url} unexpectedly returned 401`
        );
      }
      // 404 is only permitted when the route itself ran and returned a domain RESOURCE_NOT_FOUND (e.g., unknown session/user ID)
      const isDomainNotFound =
        res.status === 404 &&
        typeof (res.body as { code?: unknown })?.code === 'string';
      assert.ok(
        res.status !== 404 || isDomainNotFound,
        `Frontend endpoint ${probe.method.toUpperCase()} ${probe.url} hit accidental Express 404!`
      );
      assert.notEqual(res.status, 405, `Frontend endpoint ${probe.url} returned 405 Method Not Allowed`);
    }
    console.log(`  ✓ 201.7 Verified 100% parity across ${apiEndpointProbes.length} API_ENDPOINTS frontend targets`);

    // 201.8: RBAC Matrix Enforcement — VIEWER cannot write on protected mutation endpoints (HTTP 403), reads pass
    const viewerTokRes = await request(harness.app)
      .post('/api/v1/auth/tokens')
      .set('Authorization', `Bearer ${harness.adminToken}`)
      .send({ name: 'suite201-viewer', role: APP_ROLES.VIEWER, expiresInHours: 1 });
    assert.equal(viewerTokRes.status, 201);
    const viewerToken = (viewerTokRes.body as { rawToken: string }).rawToken;

    const viewerRead = await request(harness.app)
      .get('/api/v1/projects')
      .set('Authorization', `Bearer ${viewerToken}`);
    assert.equal(viewerRead.status, 200);

    const viewerBlockedWrites = [
      '/api/v1/lean/execute',
      '/api/v1/config/proposals',
      '/api/v1/proof/duper',
      '/api/v1/chat/completions',
      '/api/v1/notebook/sessions',
      '/api/v1/workspaces/ws-liquid-tensor/blueprint/verify',
    ];
    for (const writePath of viewerBlockedWrites) {
      const denyRes = await request(harness.app)
        .post(writePath)
        .set('Authorization', `Bearer ${viewerToken}`)
        .send({});
      assert.equal(denyRes.status, 403, `VIEWER write to ${writePath} must fail with 403, got ${denyRes.status}`);
    }
    console.log(`  ✓ 201.8 VIEWER read allowed & ${viewerBlockedWrites.length} mutation endpoints enforced with HTTP 403`);
  } finally {
    harness.cleanup();
  }
}

if (process.env.VITEST) {
  describe('Suite 201: Canonical Route Manifest & Reachability', () => {
    it('validates manifest coverage, single workspaces mount, and HTTP reachability', async () => {
      await runSuite201();
      expect(MOUNTED_DOMAIN_ROUTES_COUNT).toBe(27);
    });
  });
}

if (process.argv[1]?.endsWith('suite-201-route-manifest.test.ts')) {
  runSuite201()
    .then(() => {
      console.log('Suite 201 passed.');
      process.exit(0);
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
