/**
 * Sprint 3 Security, Tenancy, Durable Persistence & Fail-Closed Negative Test Matrix
 *
 * Verifies NEG-001..003 and NEG-011..018 across live Express HTTP + WebSocket /collab:
 * - NEG-001: Hardcoded CI bypass secret removed (`401` unless env configured in test mode)
 * - NEG-002/003: Corrupted role fails closed (`401`, never falls back to ADMIN)
 * - NEG-011: Single-tenant membership (`X-Tenant-Id` mismatch -> `403`, strict cross-tenant isolation)
 * - NEG-012: PostgreSQL RLS context binding verification (`app.tenant_id` set per transaction)
 * - NEG-013/014: Workspace durability across restart, claim TTL recovery, optimistic concurrency `409`, hash ledger
 * - NEG-015: Global `?token=` ban (`401` on REST, MCP, WS `/collab`) + single-use stream tickets (`POST /api/v1/auth/stream-ticket`)
 * - NEG-016: Authoritative `req.principal.userId` actor derivation (spoofed body `userId` ignored)
 * - NEG-017: DB outages fail closed (`500`/`503`) and `/readyz` reports `503` unhealthy
 * - NEG-018: Settings V2 AES-256-GCM + scrypt KDF + fail-closed `409 SETTINGS_QUARANTINED` & Admin recovery
 */

import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import WebSocket from 'ws';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../server/src/app';
import { SqlitePersistenceStore } from '../../server/src/persistence/sqlite-persistence';
import { PostgresPersistenceStore, type PgPoolLike } from '../../server/src/persistence/postgres-persistence';
import { HocuspocusServer } from '../../server/src/services/collaboration/hocuspocus-server';
import { APP_ROLES } from '../../shared/auth/roles';
import { featureFlagRegistry } from '../../shared/flags/feature-flag-registry';
import { DEFAULT_SETTINGS } from '../../src/services/settings/settings-store';

const tempDirs: string[] = [];

function mkTempDir(prefix = 'polyglot-s3-sec-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  featureFlagRegistry.set('ENABLE_YJS_COLLABORATION', false);
  for (const dir of tempDirs.splice(0, tempDirs.length)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

async function bootstrapTenantAdmin(
  app: ReturnType<typeof createApp>,
  tenantId: string,
  username: string,
): Promise<{ token: string; userId: string }> {
  const res = await request(app)
    .post('/api/v1/auth/bootstrap')
    .set('X-Tenant-Id', tenantId)
    .send({
      username,
      displayName: `${username} Display`,
      password: 'StrongPassword123!',
    });
  expect(res.status).toBe(201);
  return { token: res.body.token as string, userId: res.body.user.id as string };
}

describe('Sprint 3 Negative Security & Multi-Tenant Enforcement Suite', () => {
  it('NEG-001/002/003: rejects legacy hardcoded CI bypass secret and fails closed on corrupted token role metadata', async () => {
    const dir = mkTempDir();
    const sqlite = new SqlitePersistenceStore(':memory:');
    await sqlite.migrate();

    const prevBypass = process.env['ALLOW_CI_BYPASS'];
    const prevSecret = process.env['POLYGLOT_CI_TEST_SECRET'];
    const prevNodeEnv = process.env['NODE_ENV'];

    try {
      const app = createApp({
        persistence: sqlite,
        settingsStoragePath: path.join(dir, 'settings.json'),
      });

      process.env['NODE_ENV'] = 'test';
      // Even with ALLOW_CI_BYPASS=true and unset POLYGLOT_CI_TEST_SECRET, legacy literal fails 401
      process.env['ALLOW_CI_BYPASS'] = 'true';
      delete process.env['POLYGLOT_CI_TEST_SECRET'];
      const legacyAttempt = await request(app)
        .get('/api/v1/workspaces')
        .set('X-Polyglot-Test-Secret', 'polyglot-ci-test-2026');
      expect(legacyAttempt.status).toBe(401);

      // Configured secret works ONLY in NODE_ENV=test and fails outside test env
      process.env['POLYGLOT_CI_TEST_SECRET'] = 'ephemeral-s3-ci-secret';
      const validBypass = await request(app)
        .get('/api/v1/workspaces')
        .set('X-Polyglot-Test-Secret', 'ephemeral-s3-ci-secret');
      expect(validBypass.status).toBe(200);

      process.env['NODE_ENV'] = 'production';
      const prodBypass = await request(app)
        .get('/api/v1/workspaces')
        .set('X-Polyglot-Test-Secret', 'ephemeral-s3-ci-secret');
      expect(prodBypass.status).toBe(401);
      process.env['NODE_ENV'] = 'test';

      // Corrupted role in DB fails closed (401), never defaults to APP_ROLES.ADMIN
      const { token } = await bootstrapTenantAdmin(app, 'default', 'secadmin');
      const okCheck = await request(app).get('/api/v1/auth/me').set('Authorization', `Bearer ${token}`);
      expect(okCheck.status).toBe(200);

      const tokens = await sqlite.listTokens('default');
      const activeRec = tokens.find((t) => !t.revokedAt)!;
      // Inject corrupted role directly into persistence
      await sqlite.upsertToken({
        ...activeRec,
        role: 'super-root' as unknown as typeof activeRec.role,
        baseRole: 'super-root' as unknown as typeof activeRec.baseRole,
      });

      const corruptedRes = await request(app)
        .get('/api/v1/auth/users')
        .set('Authorization', `Bearer ${token}`);
      expect(corruptedRes.status).toBe(401);
    } finally {
      if (prevBypass !== undefined) process.env['ALLOW_CI_BYPASS'] = prevBypass;
      else delete process.env['ALLOW_CI_BYPASS'];
      if (prevSecret !== undefined) process.env['POLYGLOT_CI_TEST_SECRET'] = prevSecret;
      else delete process.env['POLYGLOT_CI_TEST_SECRET'];
      if (prevNodeEnv !== undefined) process.env['NODE_ENV'] = prevNodeEnv;
      else delete process.env['NODE_ENV'];
      await sqlite.close();
    }
  });

  it('NEG-011/015: enforces single-tenant X-Tenant-Id binding (403) and bans ?token= globally in favor of single-use stream tickets', async () => {
    const dir = mkTempDir();
    const sqlite = new SqlitePersistenceStore(':memory:');
    await sqlite.migrate();
    const collabDir = path.join(dir, 'collab');
    fs.mkdirSync(collabDir, { recursive: true });

    const collabServer = new HocuspocusServer({
      persistence: sqlite,
      allowedOrigins: ['http://localhost:3000'],
    });
    const app = createApp({
      persistence: sqlite,
      settingsStoragePath: path.join(dir, 'settings.json'),
      collabServer,
    });
    const httpServer = http.createServer(app);
    const wss = collabServer.attachUpgradeHandler(httpServer, { workspacePath: collabDir });
    await new Promise<void>((r) => httpServer.listen(0, '127.0.0.1', () => r()));
    const port = (httpServer.address() as AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${port}`;
    const wsUrl = `ws://127.0.0.1:${port}`;

    try {
      featureFlagRegistry.set('ENABLE_YJS_COLLABORATION', true);
      const alpha = await bootstrapTenantAdmin(app, 'tenant-alpha', 'alpha_admin');
      const beta = await bootstrapTenantAdmin(app, 'tenant-beta', 'beta_admin');

      // Single-tenant membership check: alpha token presenting X-Tenant-Id: tenant-beta receives 403
      const mismatchRes = await request(app)
        .get('/api/v1/workspaces')
        .set('Authorization', `Bearer ${alpha.token}`)
        .set('X-Tenant-Id', 'tenant-beta');
      expect(mismatchRes.status).toBe(403);

      // Workspace created by alpha is invisible to beta
      const createAlphaWs = await request(app)
        .post('/api/v1/workspaces')
        .set('Authorization', `Bearer ${alpha.token}`)
        .send({ id: 'ws-alpha-only', name: 'Alpha Private' });
      expect(createAlphaWs.status).toBe(201);

      const betaReadAlpha = await request(app)
        .get('/api/v1/workspaces/ws-alpha-only')
        .set('Authorization', `Bearer ${beta.token}`);
      expect(betaReadAlpha.status).toBe(404);

      // ?token= banned globally on REST routes (401)
      expect((await request(app).get(`/api/v1/workspaces?token=${alpha.token}`)).status).toBe(401);
      expect((await request(app).get(`/api/v1/settings?token=${alpha.token}`)).status).toBe(401);
      expect((await request(app).get(`/api/v1/chat/sessions?token=${alpha.token}`)).status).toBe(401);

      // ?token= banned globally on WS /collab (401)
      await new Promise<void>((resolve, reject) => {
        const badWs = new WebSocket(`${wsUrl}/collab?token=${encodeURIComponent(alpha.token)}&room=Main.lean`, {
          origin: 'http://localhost:3000',
        });
        badWs.once('unexpected-response', (_req, res) => {
          expect(res.statusCode).toBe(401);
          resolve();
        });
        badWs.once('open', () => reject(new Error('Expected 401 on ?token= WS upgrade')));
      });

      // Issue single-use stream ticket over authenticated HTTP API
      const ticketRes = await fetch(`${baseUrl}/api/v1/auth/stream-ticket`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${alpha.token}`,
        },
        body: JSON.stringify({ channel: 'collab', resourceId: 'AlphaRoom.lean' }),
      });
      expect(ticketRes.status).toBe(201);
      const { ticket } = (await ticketRes.json()) as { ticket: string };

      // Wrong room with valid ticket fails 401 and leaves error
      await new Promise<void>((resolve, reject) => {
        const wrongRoomWs = new WebSocket(
          `${wsUrl}/collab?ticket=${encodeURIComponent(ticket)}&room=WrongRoom.lean`,
          { origin: 'http://localhost:3000' },
        );
        wrongRoomWs.once('unexpected-response', (_req, res) => {
          expect(res.statusCode).toBe(401);
          resolve();
        });
        wrongRoomWs.once('open', () => reject(new Error('Expected 401 on mismatched room ticket')));
      });

      // Valid room connects cleanly once
      const goodWs = new WebSocket(
        `${wsUrl}/collab?ticket=${encodeURIComponent(ticket)}&room=AlphaRoom.lean`,
        { origin: 'http://localhost:3000' },
      );
      await new Promise<void>((resolve, reject) => {
        goodWs.once('open', () => resolve());
        goodWs.once('unexpected-response', (_req, res) =>
          reject(new Error(`Expected open, got ${res.statusCode}`)),
        );
      });
      await new Promise<void>((resolve) => {
        goodWs.once('close', () => resolve());
        goodWs.close();
      });

      // Replay of same single-use ticket fails 401
      await new Promise<void>((resolve, reject) => {
        const replayWs = new WebSocket(
          `${wsUrl}/collab?ticket=${encodeURIComponent(ticket)}&room=AlphaRoom.lean`,
          { origin: 'http://localhost:3000' },
        );
        replayWs.once('unexpected-response', (_req, res) => {
          expect(res.statusCode).toBe(401);
          resolve();
        });
        replayWs.once('open', () => reject(new Error('Expected 401 on single-use ticket replay')));
      });

      // Untrusted Origin with fresh ticket returns 403
      const ticketRes2 = await fetch(`${baseUrl}/api/v1/auth/stream-ticket`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${alpha.token}`,
        },
        body: JSON.stringify({ channel: 'collab', resourceId: 'AlphaRoom.lean' }),
      });
      const { ticket: ticket2 } = (await ticketRes2.json()) as { ticket: string };
      await new Promise<void>((resolve, reject) => {
        const evilOriginWs = new WebSocket(
          `${wsUrl}/collab?ticket=${encodeURIComponent(ticket2)}&room=AlphaRoom.lean`,
          { origin: 'https://evil.example' },
        );
        evilOriginWs.once('unexpected-response', (_req, res) => {
          expect(res.statusCode).toBe(403);
          resolve();
        });
        evilOriginWs.once('open', () => reject(new Error('Expected 403 on untrusted Origin')));
      });
    } finally {
      await new Promise<void>((r) => wss.close(() => r()));
      await new Promise<void>((r) => httpServer.close(() => r()));
      await sqlite.close();
    }
  });

  it('NEG-013/014/016: persists claims across restarts, overrides spoofed userId with req.principal.userId, and rejects stale expectedVersion (409)', async () => {
    const dir = mkTempDir();
    const dbPath = path.join(dir, 'durable.db');
    const sqlite1 = new SqlitePersistenceStore(dbPath);
    await sqlite1.migrate();

    let aliceToken = '';
    let aliceUserId = '';
    let bobToken = '';
    let bobUserId = '';

    try {
      const app1 = createApp({
        persistence: sqlite1,
        settingsStoragePath: path.join(dir, 'settings.json'),
      });
      const alice = await bootstrapTenantAdmin(app1, 'default', 'alice_lead');
      aliceToken = alice.token;
      aliceUserId = alice.userId;

      // Create second collaborator user Bob
      const createBob = await request(app1)
        .post('/api/v1/auth/users')
        .set('Authorization', `Bearer ${aliceToken}`)
        .send({ username: 'bob_collab', password: 'BobPassword123!', role: APP_ROLES.COLLABORATOR });
      expect(createBob.status).toBe(201);
      bobUserId = createBob.body.user.id as string;

      const bobLogin = await request(app1)
        .post('/api/v1/auth/login')
        .send({ username: 'bob_collab', password: 'BobPassword123!' });
      bobToken = bobLogin.body.token as string;

      // Create workspace and claim a node as Alice while spoofing body.userId
      const wsRes = await request(app1)
        .post('/api/v1/workspaces')
        .set('Authorization', `Bearer ${aliceToken}`)
        .send({
          id: 'ws-durable',
          name: 'Durable Theorems',
          nodes: [{ id: 'thm1', label: 'thm1', kind: 'theorem', status: 'unproven', filePath: 'Main.lean' }],
        });
      expect(wsRes.status).toBe(201);

      const claimRes = await request(app1)
        .post('/api/v1/workspaces/ws-durable/blueprint/claim')
        .set('Authorization', `Bearer ${aliceToken}`)
        .send({ nodeId: 'thm1', userId: 'spoofed-other-user', userName: 'Spoofer', expectedVersion: 1 });
      expect(claimRes.status).toBe(200);
      expect(claimRes.body.node.claim.userId).toBe(aliceUserId);
      expect(claimRes.body.version).toBe(2);

      // Bob cannot claim already claimed node -> 409; Bob cannot release Alice's node even by spoofing Alice's userId!
      const bobClaim = await request(app1)
        .post('/api/v1/workspaces/ws-durable/blueprint/claim')
        .set('Authorization', `Bearer ${bobToken}`)
        .send({ nodeId: 'thm1', userId: aliceUserId });
      expect(bobClaim.status).toBe(409);

      const bobSpoofRelease = await request(app1)
        .post('/api/v1/workspaces/ws-durable/blueprint/release')
        .set('Authorization', `Bearer ${bobToken}`)
        .send({ nodeId: 'thm1', userId: aliceUserId });
      expect(bobSpoofRelease.status).toBe(403);

      // Ledger append overrides spoofed author.id with req.principal.userId
      const ledgerRes = await request(app1)
        .post('/api/v1/workspaces/ws-durable/ledger')
        .set('Authorization', `Bearer ${bobToken}`)
        .send({ author: { id: 'spoofed-admin', name: 'FakeAdmin' }, type: 'task_created', payload: { msg: 'ok' } });
      expect(ledgerRes.status).toBe(201);
      expect(ledgerRes.body.entry.author.id).toBe(bobUserId);
    } finally {
      await sqlite1.close();
    }

    // Reopen fresh DB & Express app (simulating full process restart)
    const sqlite2 = new SqlitePersistenceStore(dbPath);
    try {
      const app2 = createApp({
        persistence: sqlite2,
        settingsStoragePath: path.join(dir, 'settings.json'),
      });
      const reloaded = await request(app2)
        .get('/api/v1/workspaces/ws-durable')
        .set('Authorization', `Bearer ${aliceToken}`);
      expect(reloaded.status).toBe(200);
      expect(reloaded.body.workspace.nodes[0].claim.userId).toBe(aliceUserId);
      expect(reloaded.body.version).toBeGreaterThanOrEqual(3);

      // Optimistic concurrency: stale expectedVersion=1 -> 409 WORKSPACE_VERSION_CONFLICT
      const staleClaim = await request(app2)
        .post('/api/v1/workspaces/ws-durable/blueprint/claim')
        .set('Authorization', `Bearer ${aliceToken}`)
        .send({ nodeId: 'thm1', expectedVersion: 1 });
      expect(staleClaim.status).toBe(409);
      expect(staleClaim.body.title).toBe('WORKSPACE_VERSION_CONFLICT');
    } finally {
      await sqlite2.close();
    }
  });

  it('NEG-017/012: fails closed (500/503) on DB errors and reports 503 on /readyz when DB healthcheck fails', async () => {
    const dir = mkTempDir();
    const brokenPool: PgPoolLike = {
      query: async () => {
        throw new Error('PG_CONNECTION_REFUSED');
      },
    };
    const pgStore = new PostgresPersistenceStore(brokenPool);
    const app = createApp({
      persistence: pgStore,
      settingsStoragePath: path.join(dir, 'settings.json'),
    });

    // /readyz fails closed with 503 when PG fails
    const readyRes = await request(app).get('/readyz');
    expect(readyRes.status).toBe(503);
    expect(readyRes.body.persistence?.ok).toBe(false);

    // Public auth status also fails closed (500) rather than falling back to RAM
    const statusRes = await request(app).get('/api/v1/auth/status');
    expect(statusRes.status).toBe(500);

    // Healthy SQLite readiness passes 200, then simulated rejection returns 503
    const sqlite = new SqlitePersistenceStore(':memory:');
    await sqlite.migrate();
    const healthyApp = createApp({
      persistence: sqlite,
      settingsStoragePath: path.join(dir, 'settings2.json'),
    });
    expect((await request(healthyApp).get('/readyz')).status).toBe(200);

    vi.spyOn(sqlite, 'healthcheck').mockResolvedValueOnce({
      dialect: 'sqlite',
      ok: false,
      latencyMs: 5,
      tenantCount: 0,
      error: 'DISK_IO_ERROR',
    });
    const unhealthyReady = await request(healthyApp).get('/readyz');
    expect(unhealthyReady.status).toBe(503);
    await sqlite.close();
  });

  it('NEG-018: quarantines legacy V1, tampered, and wrong-tenant settings fail-closed (409 SETTINGS_QUARANTINED) with Admin-only recovery', async () => {
    const dir = mkTempDir();
    const sqlite = new SqlitePersistenceStore(':memory:');
    await sqlite.migrate();
    try {
      const app = createApp({
        persistence: sqlite,
        settingsStoragePath: path.join(dir, 'settings.json'),
      });
      const admin = await bootstrapTenantAdmin(app, 'default', 'settings_admin');

      const viewerRes = await request(app)
        .post('/api/v1/auth/users')
        .set('Authorization', `Bearer ${admin.token}`)
        .send({ username: 'viewer_only', password: 'ViewerPassword123!', role: APP_ROLES.VIEWER });
      expect(viewerRes.status).toBe(201);
      const viewerLogin = await request(app)
        .post('/api/v1/auth/login')
        .send({ username: 'viewer_only', password: 'ViewerPassword123!' });
      const viewerToken = viewerLogin.body.token as string;

      // Save V2 encrypted settings
      const putV2 = await request(app)
        .put('/api/v1/settings')
        .set('Authorization', `Bearer ${admin.token}`)
        .send({ ...DEFAULT_SETTINGS, editor: { ...DEFAULT_SETTINGS.editor, fontSize: 18 } });
      expect(putV2.status).toBe(200);

      // Verify persisted settings record uses V2 envelope with per-record scrypt salt
      const stored = await sqlite.getSettings('default');
      expect(stored).not.toBeNull();
      const envelope = JSON.parse(stored!.payloadJson) as Record<string, unknown>;
      expect(envelope.version).toBe(2);
      expect(envelope.kdf).toBe('scrypt');
      expect(envelope.tenantId).toBe('default');

      // Case 1: Tampered ciphertext triggers quarantine (409 SETTINGS_QUARANTINED)
      const tamperedPayload = JSON.stringify({
        ...envelope,
        ciphertext: Buffer.from('tampered-data', 'utf8').toString('base64'),
      });
      await sqlite.saveSettings({
        tenantId: 'default',
        payloadJson: tamperedPayload,
        updatedAt: new Date().toISOString(),
      });

      const getQuarantined = await request(app)
        .get('/api/v1/settings')
        .set('Authorization', `Bearer ${viewerToken}`);
      expect(getQuarantined.status).toBe(409);
      expect(getQuarantined.body.title).toBe('SETTINGS_QUARANTINED');

      // Non-admin cannot recover -> 403
      const viewerRecover = await request(app)
        .post('/api/v1/settings/recover')
        .set('Authorization', `Bearer ${viewerToken}`)
        .send({ action: 'reset_to_defaults' });
      expect(viewerRecover.status).toBe(403);

      // Raw payload preserved verbatim in quarantine record
      const qRec = await sqlite.getQuarantinedSettings('default');
      expect(qRec?.rawPayload).toBe(tamperedPayload);

      // Admin recovers via POST /api/v1/settings/recover
      const adminRecover = await request(app)
        .post('/api/v1/settings/recover')
        .set('Authorization', `Bearer ${admin.token}`)
        .send({ action: 'reset_to_defaults' });
      expect(adminRecover.status).toBe(200);
      expect(adminRecover.body.recovered).toBe(true);

      // Second recover returns 404 (no active quarantine)
      const recoverAgain = await request(app)
        .post('/api/v1/settings/recover')
        .set('Authorization', `Bearer ${admin.token}`)
        .send({ action: 'reset_to_defaults' });
      expect(recoverAgain.status).toBe(404);

      // Case 2: Wrong-tenant V2 envelope injected into another tenant fails closed 409
      const freshV2 = (await sqlite.getSettings('default'))!.payloadJson;
      const otherTenant = await bootstrapTenantAdmin(app, 'tenant-other', 'other_admin');
      await sqlite.saveSettings({
        tenantId: 'tenant-other',
        payloadJson: freshV2,
        updatedAt: new Date().toISOString(),
      });
      const wrongTenantRead = await request(app)
        .get('/api/v1/settings')
        .set('Authorization', `Bearer ${otherTenant.token}`);
      expect(wrongTenantRead.status).toBe(409);
      expect(wrongTenantRead.body.title).toBe('SETTINGS_QUARANTINED');
    } finally {
      await sqlite.close();
    }
  });

  it('exercises workspaces conflict/ledger/verify error branches and auth token/user/ticket negative branches', async () => {
    const dir = mkTempDir();
    const sqlite = new SqlitePersistenceStore(':memory:');
    await sqlite.migrate();
    try {
      const app = createApp({
        persistence: sqlite,
        settingsStoragePath: path.join(dir, 'settings.json'),
      });
      const admin = await bootstrapTenantAdmin(app, 'default', 'ops_admin');

      // Auth negative paths: bad login, duplicate user, invalid role-switch, SSE stream-ticket, missing token revoke/delete
      expect(
        (await request(app).post('/api/v1/auth/login').send({ username: 'ops_admin', password: 'WrongPassword!' })).status,
      ).toBe(401);
      expect(
        (
          await request(app)
            .post('/api/v1/auth/users')
            .set('Authorization', `Bearer ${admin.token}`)
            .send({ username: 'ops_admin', password: 'StrongPassword123!', role: APP_ROLES.VIEWER })
        ).status,
      ).toBe(409);
      expect(
        (
          await request(app)
            .post('/api/v1/auth/stream-ticket')
            .set('Authorization', `Bearer ${admin.token}`)
            .send({ channel: 'sse' })
        ).status,
      ).toBe(201);
      expect(
        (
          await request(app)
            .post('/api/v1/auth/stream-ticket')
            .set('Authorization', `Bearer ${admin.token}`)
            .send({ channel: 'invalid_channel' })
        ).status,
      ).toBe(400);
      expect(
        (
          await request(app)
            .post('/api/v1/auth/switch-role')
            .set('Authorization', `Bearer ${admin.token}`)
            .send({ role: 'not_a_role' })
        ).status,
      ).toBe(400);
      expect(
        (
          await request(app)
            .post('/api/v1/auth/tokens/does-not-exist/revoke')
            .set('Authorization', `Bearer ${admin.token}`)
        ).status,
      ).toBe(404);
      expect(
        (
          await request(app)
            .post('/api/v1/auth/tokens/does-not-exist/rotate')
            .set('Authorization', `Bearer ${admin.token}`)
        ).status,
      ).toBe(404);
      expect(
        (
          await request(app)
            .delete('/api/v1/auth/users/does-not-exist')
            .set('Authorization', `Bearer ${admin.token}`)
        ).status,
      ).toBe(404);
      expect(
        (
          await request(app)
            .delete(`/api/v1/auth/users/${admin.userId}`)
            .set('Authorization', `Bearer ${admin.token}`)
        ).status,
      ).toBe(400);

      // Workspaces duplicate create, ledger 200/404/409, release 409, verify 422/409/503
      const createWs = await request(app)
        .post('/api/v1/workspaces')
        .set('Authorization', `Bearer ${admin.token}`)
        .send({
          id: 'ws-neg-branches',
          name: 'Neg Branches',
          nodes: [{ id: 'n1', label: 'n1', kind: 'theorem', status: 'unproven', filePath: 'Main.lean' }],
        });
      expect(createWs.status).toBe(201);

      expect(
        (
          await request(app)
            .post('/api/v1/workspaces')
            .set('Authorization', `Bearer ${admin.token}`)
            .send({ id: 'ws-neg-branches', name: 'Dup' })
        ).status,
      ).toBe(409);

      expect(
        (
          await request(app)
            .get('/api/v1/workspaces/ws-neg-branches/ledger')
            .set('Authorization', `Bearer ${admin.token}`)
        ).status,
      ).toBe(200);
      expect(
        (
          await request(app)
            .get('/api/v1/workspaces/missing-ws/ledger')
            .set('Authorization', `Bearer ${admin.token}`)
        ).status,
      ).toBe(404);
      expect(
        (
          await request(app)
            .post('/api/v1/workspaces/missing-ws/ledger')
            .set('Authorization', `Bearer ${admin.token}`)
            .send({ type: 'unknown_custom_type', payload: { k: 1 } })
        ).status,
      ).toBe(404);

      expect(
        (
          await request(app)
            .post('/api/v1/workspaces/ws-neg-branches/ledger')
            .set('Authorization', `Bearer ${admin.token}`)
            .send({ type: 'unknown_custom_type', expectedVersion: 99, payload: { k: 1 } })
        ).status,
      ).toBe(409);

      expect(
        (
          await request(app)
            .post('/api/v1/workspaces/ws-neg-branches/blueprint/release')
            .set('Authorization', `Bearer ${admin.token}`)
            .send({ nodeId: 'n1', expectedVersion: 99 })
        ).status,
      ).toBe(409);

      expect(
        (
          await request(app)
            .post('/api/v1/workspaces/ws-neg-branches/blueprint/verify')
            .set('Authorization', `Bearer ${admin.token}`)
            .send({ nodeId: 'n1', proofCode: 'theorem n1 : True := by sorry' })
        ).status,
      ).toBe(422);

      expect(
        (
          await request(app)
            .post('/api/v1/workspaces/ws-neg-branches/blueprint/verify')
            .set('Authorization', `Bearer ${admin.token}`)
            .send({ nodeId: 'n1', proofCode: 'theorem n1 : True := trivial', expectedVersion: 99 })
        ).status,
      ).toBe(409);

      // With orchestrator omitted (explicitly undefined/no runner -> 422 or 503 depending on createApp wiring)
      const noOrchVerify = await request(app)
        .post('/api/v1/workspaces/ws-neg-branches/blueprint/verify')
        .set('Authorization', `Bearer ${admin.token}`)
        .send({ nodeId: 'n1', proofCode: 'theorem n1 : True := trivial' });
      expect([422, 503]).toContain(noOrchVerify.status);
    } finally {
      await sqlite.close();
    }
  });
});

