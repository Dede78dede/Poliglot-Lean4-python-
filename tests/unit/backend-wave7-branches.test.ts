import { describe, it, expect, vi, afterEach } from 'vitest';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import express, { type Request, type Response, type NextFunction } from 'express';
import request from 'supertest';
import * as fflate from 'fflate';
import WebSocket from 'ws';

import { createPublicAuthRouter, createProtectedAuthRouter } from '../../server/src/routes/auth';
import { userStore } from '../../server/src/services/auth/user-store';
import { createProjectsRouter } from '../../server/src/routes/projects';
import { createDiscoveryRouter, derivePythonMetadata, processRepositoryZipBytes } from '../../server/src/routes/discovery';
import { createProofAutomationRouter } from '../../server/src/routes/proof-automation';
import { createWorkspaceArchiveRouter } from '../../server/src/routes/workspace';
import { createWorkspacesRouter } from '../../server/src/routes/workspaces';
import { centralErrorHandler } from '../../server/src/middleware/error-handler';
import { LeanProjectRunner, ToolchainNotInstalledError } from '../../server/src/services/lean-project-runner';
import { KiminaClientProxy, KiminaCorrelationMismatchError } from '../../server/src/services/kimina-client-proxy';
import { BlueprintRelay } from '../../server/src/services/collaboration/blueprint-relay';
import { WorkspaceStore } from '../../server/src/services/collaboration/workspace-store';
import { ProofCoordinator } from '../../server/src/services/proof/proof-coordinator';
import { AxleAdvancedService } from '../../server/src/services/proof/axle-advanced';
import { BlueprintSyncService } from '../../server/src/services/proof/blueprint-sync';
import { sessionManager } from '../../server/src/services/session-manager';
import {
  CANONICAL_VERIFICATION_PROTOCOL,
  STANDARD_AXIOM_ALLOWLIST,
  STANDARD_AXIOM_POLICY,
  adjudicateHybridConsensus,
  auditAxioms,
  evaluateComparability,
} from '../../server/src/services/verification/hybrid-adjudicator';
import {
  PROVENANCE_ISSUER,
  PROVENANCE_SCHEMA_VERSION,
  SingleInstanceAtomicReplayStore,
  buildCanonicalProvenancePayload,
  canonicalizeJsonJcs,
  resolveServerProvenanceKeyRing,
  verifyServerExecutionProvenance,
  type ProvenanceSubject,
  type ServerExecutionProvenance,
} from '../../server/src/services/verification/server-provenance';
import {
  AxleAiProvider,
  LeanstralLocalProvider,
  AiProviderRegistry,
  resolveDefaultProvider,
} from '../../server/src/services/ai/ai-provider';
import { tokenVault } from '../../server/src/services/auth/token-vault';
import type { AuthenticatedRequest } from '../../server/src/middleware/auth';
import { APP_ROLES, type AppRole } from '../../shared/auth/roles';
import { featureFlagRegistry } from '../../shared/flags/feature-flag-registry';
import { lspecCiTemplateGenerator } from '../../server/src/services/lean-tooling/lspec-ci-template-generator';
import { BridgeError } from '../../shared/errors/bridge-error';
import { workspaceArchiveService } from '../../server/src/services/workspace/workspace-archive-service';
import { defaultLeanBeamClient } from '../../src/services/mcp/lean-beam-client';
import { defaultPaperproofClient } from '../../src/services/mcp/paperproof-mcp-client';
import { ENGINE_MODES } from '../../shared/types/verification-ui';
import type { EngineEvidence, VerificationRequestV1 } from '../../server/src/types/verification-contracts';

function signProvenance(subject: ProvenanceSubject, keyId: string, secret: string, overrides: Partial<ServerExecutionProvenance> = {}): ServerExecutionProvenance {
  const nowMs = Date.now();
  const base: ServerExecutionProvenance = {
    schemaVersion: PROVENANCE_SCHEMA_VERSION,
    provenanceId: overrides.provenanceId ?? crypto.randomUUID(),
    keyId: overrides.keyId ?? keyId,
    issuer: PROVENANCE_ISSUER,
    engine: overrides.engine ?? (subject.engine as 'kimina' | 'lake'),
    issuedAt: overrides.issuedAt ?? new Date(nowMs).toISOString(),
    expiresAt: overrides.expiresAt ?? new Date(nowMs + 60_000).toISOString(),
    nonce: overrides.nonce ?? crypto.randomBytes(16).toString('hex'),
    imageDigest: overrides.imageDigest ?? subject.imageDigest ?? 'img-digest',
    manifestDigest: overrides.manifestDigest ?? subject.manifestDigest ?? subject.sourceDigest,
    signature: '00',
  };
  const payload = buildCanonicalProvenancePayload(
    {
      ...subject,
      imageDigest: base.imageDigest,
      manifestDigest: base.manifestDigest,
    },
    {
      schemaVersion: base.schemaVersion,
      provenanceId: base.provenanceId,
      keyId: base.keyId,
      issuer: base.issuer,
      issuedAt: base.issuedAt,
      expiresAt: base.expiresAt,
      nonce: base.nonce,
    },
  );
  const signature = crypto.createHmac('sha256', secret).update(payload).digest('hex');
  return { ...base, signature: overrides.signature ?? signature };
}

describe('Backend Wave 7 Branch & Function Closure', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    featureFlagRegistry.reset();
  });

  it('covers auth router branches: status, bootstrap errors, passcode length mismatch, switch-role escalation, user & token edge cases', async () => {
    const app = express();
    app.use(express.json());
    app.use('/api/v1/auth', createPublicAuthRouter());

    let injectRole: AppRole = APP_ROLES.ADMIN;
    let injectBaseRole: AppRole | undefined = APP_ROLES.ADMIN;
    let injectUserId: string | undefined = 'env-admin';
    let injectTokenId: string | undefined = 'tok-test';

    app.use(
      '/api/v1/auth',
      (req: Request, _res: Response, next: NextFunction) => {
        const authReq = req as AuthenticatedRequest;
        authReq.userRole = injectRole;
        authReq.userBaseRole = injectBaseRole;
        authReq.userId = injectUserId;
        authReq.userTokenId = injectTokenId;
        next();
      },
      createProtectedAuthRouter(),
    );
    app.use(centralErrorHandler);

    vi.stubEnv('POLYGLOT_ADMIN_PASSCODE', 'supersecretpass');
    expect((await request(app).get('/api/v1/auth/status')).body.envPasscodeConfigured).toBe(true);

    // Bootstrap validation + error catch paths
    expect((await request(app).post('/api/v1/auth/bootstrap').send({ username: 'a', password: '123' })).status).toBe(400);
    vi.spyOn(userStore, 'bootstrapAdmin')
      .mockImplementationOnce(() => {
        throw new Error('BOOTSTRAP_ALREADY_COMPLETED');
      })
      .mockImplementationOnce(() => {
        throw new Error('INVALID_USERNAME');
      })
      .mockImplementationOnce(() => {
        throw 'non-error-bootstrap';
      })
      .mockImplementationOnce((d) => ({
        id: 'u-boot-1',
        username: d.username,
        displayName: d.displayName ?? d.username,
        role: APP_ROLES.ADMIN,
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
      }));
    expect((await request(app).post('/api/v1/auth/bootstrap').send({ username: 'root2', password: 'Password123!' })).status).toBe(409);
    expect((await request(app).post('/api/v1/auth/bootstrap').send({ username: 'root3', password: 'Password123!' })).status).toBe(400);
    expect((await request(app).post('/api/v1/auth/bootstrap').send({ username: 'root3b', password: 'Password123!' })).status).toBe(500);
    expect((await request(app).post('/api/v1/auth/bootstrap').send({ username: 'root4', password: 'Password123!' })).status).toBe(201);

    // Login: invalid schema, passcode length mismatch (hits safeCompareSecret length !== branch), missing username/pass, valid passcode
    expect((await request(app).post('/api/v1/auth/login').send({ extra: 1 })).status).toBe(400);
    expect((await request(app).post('/api/v1/auth/login').send({ passcode: 'short' })).status).toBe(401);
    expect((await request(app).post('/api/v1/auth/login').send({ passcode: 'supersecretpass' })).status).toBe(200);
    expect((await request(app).post('/api/v1/auth/login').send({ username: 'only-user' })).status).toBe(401);

    vi.spyOn(userStore, 'authenticate').mockReturnValueOnce({
      id: 'u-auth-1',
      username: 'ada',
      displayName: 'Ada',
      role: APP_ROLES.VERIFIER,
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
    });
    expect((await request(app).post('/api/v1/auth/login').send({ username: 'ada', password: 'ValidPass123!' })).status).toBe(200);

    // /me with missing userId, env-admin, token-session fallback
    injectUserId = undefined;
    injectTokenId = undefined;
    injectRole = APP_ROLES.VIEWER;
    injectBaseRole = undefined;
    expect((await request(app).get('/api/v1/auth/me')).body.user.id).toBe('session-user');

    injectUserId = 'unknown-user';
    injectTokenId = 'tok-abc';
    injectRole = APP_ROLES.ADMIN;
    injectBaseRole = APP_ROLES.ADMIN;
    expect((await request(app).get('/api/v1/auth/me')).body.user.username).toBe('tok-abc');

    // /logout with active token id & ci-test-bypass
    const issuedTmp = tokenVault.createToken('logout-tok', undefined, { userId: 'u1', role: APP_ROLES.ADMIN, baseRole: APP_ROLES.ADMIN });
    injectTokenId = issuedTmp.id;
    expect((await request(app).post('/api/v1/auth/logout')).status).toBe(200);

    // /switch-role validation + escalation forbidden + valid switch
    expect((await request(app).post('/api/v1/auth/switch-role').send({ role: 'invalid' })).status).toBe(400);
    injectRole = APP_ROLES.VIEWER;
    injectBaseRole = APP_ROLES.COLLABORATOR;
    expect((await request(app).post('/api/v1/auth/switch-role').send({ role: 'admin' })).status).toBe(403);
    injectTokenId = 'ci-test-bypass';
    expect((await request(app).post('/api/v1/auth/switch-role').send({ role: 'viewer' })).status).toBe(200);

    // Users CRUD error branches
    injectRole = APP_ROLES.ADMIN;
    injectBaseRole = APP_ROLES.ADMIN;
    vi.spyOn(userStore, 'createUser')
      .mockImplementationOnce(() => {
        throw new Error('USERNAME_ALREADY_EXISTS');
      })
      .mockImplementationOnce(() => {
        throw new Error('INVALID_USERNAME');
      })
      .mockImplementationOnce(() => {
        throw 'non-error-user';
      });
    expect((await request(app).post('/api/v1/auth/users').send({ username: 'dup', password: 'Password123!', role: 'verifier' })).status).toBe(409);
    expect((await request(app).post('/api/v1/auth/users').send({ username: 'baduser', password: 'Password123!', role: 'verifier' })).status).toBe(400);
    expect((await request(app).post('/api/v1/auth/users').send({ username: 'err2', password: 'Password123!', role: 'verifier' })).status).toBe(500);

    expect((await request(app).patch('/api/v1/auth/users/u1/role').send({ role: 'bad' })).status).toBe(400);
    vi.spyOn(userStore, 'updateUserRole')
      .mockImplementationOnce(() => {
        throw new Error('USER_NOT_FOUND');
      })
      .mockImplementationOnce(() => {
        throw new Error('CANNOT_DEMOTE_LAST_ADMIN');
      })
      .mockImplementationOnce(() => {
        throw 'non-error-update';
      });
    expect((await request(app).patch('/api/v1/auth/users/u1/role').send({ role: 'viewer' })).status).toBe(404);
    expect((await request(app).patch('/api/v1/auth/users/u1/role').send({ role: 'viewer' })).status).toBe(400);
    expect((await request(app).patch('/api/v1/auth/users/u1/role').send({ role: 'viewer' })).status).toBe(500);

    vi.spyOn(userStore, 'deleteUser')
      .mockReturnValueOnce(false)
      .mockReturnValueOnce(true)
      .mockImplementationOnce(() => {
        throw new Error('CANNOT_DELETE_LAST_ADMIN');
      })
      .mockImplementationOnce(() => {
        throw 'non-error-delete';
      });
    expect((await request(app).delete('/api/v1/auth/users/u-missing')).status).toBe(404);
    expect((await request(app).delete('/api/v1/auth/users/u-ok')).status).toBe(200);
    expect((await request(app).delete('/api/v1/auth/users/u-last')).status).toBe(400);
    expect((await request(app).delete('/api/v1/auth/users/u-err')).status).toBe(500);

    // Tokens: non-admin list + non-admin escalation + valid expiresInHours + rotate/revoke failures
    injectRole = APP_ROLES.COLLABORATOR;
    expect((await request(app).get('/api/v1/auth/tokens')).status).toBe(200);
    expect((await request(app).post('/api/v1/auth/tokens').send({ name: 'escalate', role: 'admin' })).status).toBe(403);
    expect((await request(app).post('/api/v1/auth/tokens').send({ name: 'bad' })).status).toBe(201);

    injectRole = APP_ROLES.ADMIN;
    expect((await request(app).post('/api/v1/auth/tokens').send({ name: 'timed', expiresInHours: 12 })).status).toBe(201);
    vi.spyOn(tokenVault, 'rotateToken').mockImplementationOnce(() => {
      throw 'raw-rotate-err';
    });
    expect((await request(app).post('/api/v1/auth/tokens/missing-id/rotate')).status).toBe(500);
    expect((await request(app).post('/api/v1/auth/tokens/missing-id/revoke')).status).toBe(404);
  });

  it('covers projects, workspace archive, and workspaces router error & fallback branches', async () => {
    const fakeRunner = {
      getConfig: () => ({ mode: ENGINE_MODES.SIMULATOR, runnerUrl: 'http://localhost:9999', timeoutMs: 1000 }),
      build: vi.fn(),
    } as unknown as LeanProjectRunner;

    const app = express();
    app.use(express.json({ limit: '10mb' }));
    app.use('/api/v1/projects', createProjectsRouter(fakeRunner));
    app.use('/api/v1/workspace', createWorkspaceArchiveRouter());

    const wsStore = new WorkspaceStore();
    app.use('/api/v1/workspaces', createWorkspacesRouter(wsStore));
    app.use(centralErrorHandler);

    const sid = crypto.randomUUID();
    await sessionManager.createOrTouchSession(sid);

    // /lean/upload: >5MB file (413), quota exceeded (413), path traversal (400), upload fs error (500)
    expect(
      (await request(app).post('/api/v1/projects/lean/upload').send({
        sessionId: sid,
        files: [{ path: 'big.lean', content: 'x'.repeat(5 * 1024 * 1024 + 10) }],
      })).status,
    ).toBe(413);

    vi.spyOn(sessionManager, 'checkQuota').mockResolvedValueOnce(false);
    expect(
      (await request(app).post('/api/v1/projects/lean/upload').send({
        sessionId: sid,
        files: [{ path: 'Main.lean', content: 'def a := 1' }],
      })).status,
    ).toBe(413);

    expect(
      (await request(app).post('/api/v1/projects/lean/upload').send({
        sessionId: sid,
        files: [{ path: '../escape.lean', content: 'def a := 1' }],
      })).status,
    ).toBe(400);

    vi.spyOn(sessionManager, 'getSessionPath').mockImplementationOnce(() => {
      throw 'disk-io-down';
    });
    expect(
      (await request(app).post('/api/v1/projects/lean/upload').send({
        sessionId: sid,
        files: [{ path: 'Main.lean', content: 'def a := 1' }],
      })).status,
    ).toBe(500);

    // /lean/build errors: ToolchainNotInstalledError (409), PATH_TRAVERSAL (400), PROJECT_QUOTA_EXCEEDED (413), generic (502)
    (fakeRunner.build as ReturnType<typeof vi.fn>)
      .mockRejectedValueOnce(new ToolchainNotInstalledError('v4.35.0', ['v4.34.0']))
      .mockRejectedValueOnce(new Error('PATH_TRAVERSAL_REJECTED: bad path'))
      .mockRejectedValueOnce(new Error('PROJECT_QUOTA_EXCEEDED: too big'))
      .mockRejectedValueOnce('raw build crash')
      .mockResolvedValueOnce({ status: 'fallback', stdout: 'ok', stderr: '', exitCode: 0, durationMs: 5, verified: false, fallback: true, fallbackNotice: 'Sim mode' })
      .mockRejectedValueOnce(new Error('stream build crash'));

    expect((await request(app).post('/api/v1/projects/lean/build').send({ sessionId: sid })).status).toBe(409);
    expect((await request(app).post('/api/v1/projects/lean/build').send({ sessionId: sid })).status).toBe(400);
    expect((await request(app).post('/api/v1/projects/lean/build').send({ sessionId: sid })).status).toBe(413);
    expect((await request(app).post('/api/v1/projects/lean/build').send({ sessionId: sid })).status).toBe(502);

    // /lean/build-stream fallback + error branches
    const streamOk = await request(app).get(`/api/v1/projects/lean/build-stream?sessionId=${sid}`);
    expect(streamOk.status).toBe(200);
    expect(streamOk.text).toContain('event: fallback');
    const streamErr = await request(app).get(`/api/v1/projects/lean/build-stream?sessionId=${sid}`);
    expect(streamErr.status).toBe(200);
    expect(streamErr.text).toContain('stream build crash');

    // /lean/files with subdirectory scanning + error catch
    const sPath = sessionManager.getSessionPath(sid);
    await fs.promises.mkdir(path.join(sPath, 'nested'), { recursive: true });
    await fs.promises.writeFile(path.join(sPath, 'nested', 'Sub.lean'), 'def b := 2', 'utf-8');
    const filesRes = await request(app).get(`/api/v1/projects/lean/files?sessionId=${sid}`);
    expect(filesRes.status).toBe(200);
    expect(filesRes.body.files.some((f: { path: string }) => f.path === 'nested/Sub.lean')).toBe(true);
    vi.spyOn(sessionManager, 'getSessionPath').mockImplementationOnce(() => {
      throw 'get-files-err';
    });
    expect((await request(app).get(`/api/v1/projects/lean/files?sessionId=${sid}`)).status).toBe(500);

    // /lspec-ci-template invalid id + BridgeError + generic error
    featureFlagRegistry.set('ENABLE_LSPEC_CI_TEMPLATE', true);
    expect((await request(app).post('/api/v1/projects/bad$id/lspec-ci-template').send({})).status).toBe(400);
    vi.spyOn(lspecCiTemplateGenerator, 'generateTemplate')
      .mockRejectedValueOnce(new BridgeError('LSPEC_CI_TEMPLATE_FAILED', 'cid-1', { reason: 'bridge fail' }))
      .mockRejectedValueOnce('raw template error');
    expect((await request(app).post('/api/v1/projects/valid_proj_w7/lspec-ci-template').send({})).status).toBe(500);
    expect((await request(app).post('/api/v1/projects/valid_proj_w7/lspec-ci-template').send({})).status).toBe(422);

    // Workspace archive error catch paths (BridgeError + non-BridgeError) & dryRun/conflictPolicy branches
    featureFlagRegistry.set('ENABLE_WORKSPACE_ARCHIVE', true);
    vi.spyOn(workspaceArchiveService, 'exportWorkspace').mockImplementationOnce(() => {
      throw 'raw export fail';
    });
    expect((await request(app).post('/api/v1/workspace/export').send({ workspaceId: 'w7' })).status).toBe(500);
    expect((await request(app).post('/api/v1/workspace/inspect').send({ archivePath: '/etc/passwd' })).status).toBe(403);
    expect((await request(app).post('/api/v1/workspace/inspect').send({ archivePath: '/tmp/polyglot-archives/missing.polyglot' })).status).toBe(404);
    vi.spyOn(workspaceArchiveService, 'inspectArchive').mockImplementationOnce(() => {
      throw 'raw inspect fail';
    });
    expect((await request(app).post('/api/v1/workspace/inspect').send({ archiveBase64: Buffer.from('abc').toString('base64') })).status).toBe(500);
    expect((await request(app).post('/api/v1/workspace/restore').send({ archivePath: '/etc/passwd' })).status).toBe(403);
    expect((await request(app).post('/api/v1/workspace/restore').send({ archivePath: '/tmp/polyglot-archives/missing.polyglot' })).status).toBe(404);
    vi.spyOn(workspaceArchiveService, 'restoreWorkspace').mockImplementationOnce(() => {
      throw 'raw restore fail';
    });
    expect(
      (await request(app).post('/api/v1/workspace/restore').send({
        archiveBase64: Buffer.from('abc').toString('base64'),
        targetWorkspaceId: 'w7-target',
        dryRun: false,
        conflictPolicy: 'overwrite',
      })).status,
    ).toBe(500);

    // Workspaces router internal error catch blocks across all routes
    vi.spyOn(wsStore, 'listWorkspaces').mockImplementationOnce(() => {
      throw 'list fail';
    });
    expect((await request(app).get('/api/v1/workspaces')).status).toBe(500);
    vi.spyOn(wsStore, 'createWorkspace').mockImplementationOnce(() => {
      throw 'create fail';
    });
    expect((await request(app).post('/api/v1/workspaces').send({ id: 'w1', name: 'W1' })).status).toBe(500);
    vi.spyOn(wsStore, 'getWorkspace').mockImplementation(() => {
      throw new Error('store read fail');
    });
    expect((await request(app).get('/api/v1/workspaces/w1')).status).toBe(500);
    expect((await request(app).get('/api/v1/workspaces/w1/blueprint')).status).toBe(500);
    expect((await request(app).get('/api/v1/workspaces/w1/ledger')).status).toBe(500);
    vi.spyOn(wsStore, 'claimNode').mockImplementationOnce(() => {
      throw 'claim fail';
    });
    expect((await request(app).post('/api/v1/workspaces/w1/blueprint/claim').send({ nodeId: 'n1', userId: 'u1', userName: 'Ada' })).status).toBe(500);
    vi.spyOn(wsStore, 'releaseNode').mockImplementationOnce(() => {
      throw 'release fail';
    });
    expect((await request(app).post('/api/v1/workspaces/w1/blueprint/release').send({ nodeId: 'n1', userId: 'u1' })).status).toBe(500);
    vi.spyOn(wsStore, 'verifyNode').mockImplementationOnce(() => {
      throw 'verify fail';
    });
    expect((await request(app).post('/api/v1/workspaces/w1/blueprint/verify').send({ nodeId: 'n1' })).status).toBe(500);
    vi.spyOn(wsStore, 'appendLedgerEntry').mockImplementationOnce(() => {
      throw 'ledger append fail';
    });
    expect((await request(app).post('/api/v1/workspaces/w1/ledger').send({ author: 'ada', type: 'note' })).status).toBe(500);
    expect((await request(app).post('/api/v1/workspaces/w1/blueprint/extract').send({})).status).toBe(400);

    await sessionManager.deleteSession(sid);
  });

  it('covers discovery zip/rate-limit/stream branches & proof-automation catch paths', async () => {
    // 1. derivePythonMetadata & processRepositoryZipBytes edge cases
    const pyMeta = derivePythonMetadata(
      [
        { path: 'sub/pyproject.toml', content: 'requires-python = ">=3.12"\ndependencies = ["numpy"]' },
        { path: 'main.py', content: 'import torch\nprint(1)' },
      ],
      ['ml'],
    );
    expect(pyMeta.pythonVersion).toContain('3.12');

    const emptyZip = fflate.zipSync({});
    expect(() => processRepositoryZipBytes(emptyZip, 'empty')).toThrow(/Empty ZIP archive/i);

    const leanZip = fflate.zipSync({
      'owner-repo-sha/': new Uint8Array(0),
      'owner-repo-sha/Main.lean': new TextEncoder().encode('theorem x : True := trivial'),
      'owner-repo-sha/README.md': new TextEncoder().encode('readme'),
    });
    const leanRes = processRepositoryZipBytes(leanZip, 'repo', 'owner');
    expect(leanRes.project.type).toBe('lean4');

    const app = express();
    app.use(express.json());
    app.use('/api/v1/discovery', createDiscoveryRouter());

    const wsStore = new WorkspaceStore();
    const coordinator = new ProofCoordinator();
    const axle = new AxleAdvancedService();
    const syncService = new BlueprintSyncService();
    app.use('/api/v1/proof', createProofAutomationRouter(coordinator, axle, syncService, wsStore));
    app.use(centralErrorHandler);

    // discovery /search GitHub rate-limit + success items
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const u = String(input);
        if (u.includes('q=rate_trigger')) {
          return new Response('{}', { status: 429, headers: { 'x-ratelimit-remaining': '0' } });
        }
        if (u.includes('q=gh_hit')) {
          return new Response(
            JSON.stringify({
              items: [
                {
                  id: 42,
                  name: 'math-demo',
                  description: null,
                  stargazers_count: 15,
                  html_url: 'https://github.com/acme/math-demo',
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (u.includes('bad_stream')) {
          return new Response(null, { status: 200 });
        }
        if (u.includes('oversize_stream')) {
          let readCount = 0;
          const bigBody = new ReadableStream<Uint8Array>({
            pull(controller) {
              readCount += 1;
              if (readCount === 1) controller.enqueue(new Uint8Array(501 * 1024 * 1024));
              else controller.close();
            },
          });
          return new Response(bigBody, { status: 200 });
        }
        if (u.includes('rate_import')) {
          return new Response('{}', { status: 403, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 10) } });
        }
        if (u.includes('zip_invalid')) {
          return new Response(
            fflate.zipSync({
              'good/main.py': new TextEncoder().encode('x'),
              '../evil.py': new TextEncoder().encode('y'),
            }),
            { status: 200 },
          );
        }
        return new Response('server error', { status: 500 });
      }),
    );

    expect((await request(app).get('/api/v1/discovery/search?q=gh_hit&ecosystem=lean4').set('x-github-token', 'tok')).status).toBe(200);
    expect((await request(app).get('/api/v1/discovery/search?q=rate_trigger&ecosystem=python')).status).toBe(429);
    expect((await request(app).post('/api/v1/discovery/import').send({ repositoryUrl: 'https://github.com/o/rate_import' })).status).toBe(429);
    expect((await request(app).post('/api/v1/discovery/import').send({ owner: 'o', repo: 'zip_invalid' })).status).toBe(400);
    expect((await request(app).post('/api/v1/discovery/import').send({ owner: 'o', repo: 'bad_stream' })).status).toBe(502);
    expect((await request(app).post('/api/v1/discovery/import').send({ owner: 'o', repo: 'failing' })).status).toBe(500);
    expect((await request(app).post('/api/v1/discovery/inspect').send({ ecosystem: 'python', files: [{ path: 'a.py', content: 'print(1)' }] })).status).toBe(200);

    // proof-automation error catches across /duper, /disprove, /extract-states, /simplify, /workspaces/:id/blueprint/sync, /probe, /speculative, /paperproof
    vi.spyOn(coordinator, 'isDuperEnabled').mockReturnValue(true);
    vi.spyOn(coordinator, 'autoProve').mockRejectedValueOnce(new Error('unexpected duper error'));
    expect((await request(app).post('/api/v1/proof/duper').send({ goal: '1=1' })).status).toBe(500);

    vi.spyOn(axle, 'disprove')
      .mockRejectedValueOnce(Object.assign(new Error('rate'), { code: 'RATE_LIMITED' }))
      .mockRejectedValueOnce(Object.assign(new Error('VALIDATION_FAILED: bad'), { status: 400 }))
      .mockRejectedValueOnce(new Error('axle boom'));
    expect((await request(app).post('/api/v1/proof/disprove').send({ statement: 'False' })).status).toBe(429);
    expect((await request(app).post('/api/v1/proof/disprove').send({ statement: 'False' })).status).toBe(400);
    expect((await request(app).post('/api/v1/proof/disprove').send({ statement: 'False' })).status).toBe(500);

    vi.spyOn(axle, 'extractProofStates').mockRejectedValueOnce(new Error('extract boom'));
    expect((await request(app).post('/api/v1/proof/extract-states').send({ code: 'by rfl' })).status).toBe(500);
    vi.spyOn(axle, 'simplifyTheorem').mockRejectedValueOnce(new Error('simplify boom'));
    expect((await request(app).post('/api/v1/proof/simplify').send({ code: 'theorem t := trivial' })).status).toBe(500);

    vi.spyOn(wsStore, 'getWorkspace').mockReturnValueOnce(undefined);
    expect((await request(app).post('/api/v1/proof/workspaces/missing/blueprint/sync').send({ mode: 'extract' })).status).toBe(404);
    vi.spyOn(syncService, 'syncWorkspace').mockImplementationOnce(() => {
      throw 'sync raw error';
    });
    const wsCreated = wsStore.createWorkspace({ id: 'ws-pa', name: 'PA', description: '' });
    expect((await request(app).post(`/api/v1/proof/workspaces/${wsCreated.id}/blueprint/sync`).send({ mode: 'extract' })).status).toBe(500);

    featureFlagRegistry.set('ENABLE_LEAN_BEAM', true);
    expect((await request(app).post('/api/v1/proof/probe').send({})).status).toBe(400);
    vi.spyOn(defaultLeanBeamClient, 'runAt')
      .mockRejectedValueOnce({ code: 'LEAN_BEAM_TOOLCHAIN_UNSUPPORTED', message: 'bad toolchain' })
      .mockRejectedValueOnce({ code: 'LEAN_BEAM_UNAVAILABLE', message: 'offline' })
      .mockRejectedValueOnce('raw probe crash');
    expect((await request(app).post('/api/v1/proof/probe').send({ text: 'rfl' })).status).toBe(422);
    expect((await request(app).post('/api/v1/proof/probe').send({ text: 'rfl' })).status).toBe(503);
    expect((await request(app).post('/api/v1/proof/probe').send({ text: 'rfl' })).status).toBe(500);

    expect((await request(app).post('/api/v1/proof/speculative').send({ tactics: Array(9).fill('rfl') })).status).toBe(400);
    vi.spyOn(defaultLeanBeamClient, 'runAt')
      .mockRejectedValueOnce({ code: 'LEAN_BEAM_TOOLCHAIN_UNSUPPORTED', message: 'bad tc' })
      .mockRejectedValueOnce({ code: 'LEAN_BEAM_UNAVAILABLE', message: 'offline' })
      .mockRejectedValueOnce(new Error('SPECULATIVE_BEAM_TIMEOUT'));
    expect((await request(app).post('/api/v1/proof/speculative').send({ tactics: ['rfl'] })).status).toBe(422);
    expect((await request(app).post('/api/v1/proof/speculative').send({ tactics: ['rfl'] })).status).toBe(503);
    expect((await request(app).post('/api/v1/proof/speculative').send({ text: 'simp' })).status).toBe(200);

    vi.spyOn(defaultPaperproofClient, 'callTool').mockRejectedValueOnce('raw paperproof err');
    expect((await request(app).post('/api/v1/proof/paperproof').send({ action: 'steps', force: true })).status).toBe(500);
  });

  it('covers hybrid-adjudicator, server-provenance, lean-project-runner, kimina-client-proxy, ai-provider & blueprint-relay branches', async () => {
    // 1. server-provenance canonicalizeJsonJcs & replay store pruning
    expect(() => canonicalizeJsonJcs(Infinity)).toThrow(/Non-finite/);
    expect(canonicalizeJsonJcs(-0)).toBe('0');
    expect(canonicalizeJsonJcs({ b: 2, a: undefined, c: () => {}, aa: [undefined, 1] })).toBe('{"aa":[null,1],"b":2}');
    expect(() => canonicalizeJsonJcs(Symbol('x'))).toThrow(/Unsupported value type/);

    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('POLYGLOT_PROVENANCE_SECRET', 'a'.repeat(32));
    vi.stubEnv('POLYGLOT_PROVENANCE_PREVIOUS_SECRET', 'short');
    expect(() => resolveServerProvenanceKeyRing(process.env)).toThrow(/PREVIOUS_SECRET/);
    vi.stubEnv('POLYGLOT_MULTI_INSTANCE', 'true');
    vi.stubEnv('POLYGLOT_PROVENANCE_PREVIOUS_SECRET', '');
    expect(() => resolveServerProvenanceKeyRing(process.env)).toThrow(/ATOMIC_NONCE_STORE_URL/);
    vi.unstubAllEnvs();

    const replayStore = new SingleInstanceAtomicReplayStore(1);
    const subjK: ProvenanceSubject = { requestId: 'r1', engine: 'kimina', sourceDigest: 'sha256:aa', outcome: 'accepted', exitCode: 0 };
    const subjL: ProvenanceSubject = { requestId: 'r1', engine: 'lake', sourceDigest: 'sha256:aa', outcome: 'accepted', exitCode: 0 };
    const secret = 'test-secret-key-length-more-than-32-chars';
    const pk1 = signProvenance(subjK, 'k1', secret);
    const pl1 = signProvenance(subjL, 'k1', secret);
    expect(replayStore.tryConsumePair(pk1, pl1, Date.now()).ok).toBe(true);
    const pk2 = signProvenance(subjK, 'k1', secret);
    const pl2 = signProvenance(subjL, 'k1', secret);
    expect(replayStore.tryConsumePair(pk2, pl2, Date.now() + 200_000).ok).toBe(true);

    expect(verifyServerExecutionProvenance(subjK, pk1, { keyRing: { active: { keyId: 'other', secret } } }).valid).toBe(false);
    expect(verifyServerExecutionProvenance(subjK, { ...pk1, signature: 'zz' }, { keyRing: { active: { keyId: 'k1', secret } } }).valid).toBe(false);
    expect(verifyServerExecutionProvenance({ ...subjK, engine: 'simulator' }, pk1, { keyRing: { active: { keyId: 'k1', secret } } }).valid).toBe(false);

    // 2. hybrid-adjudicator comparability + decision branches
    const baseReq: VerificationRequestV1 = {
      protocolVersion: CANONICAL_VERIFICATION_PROTOCOL,
      requestId: 'req-w7',
      sourceDigest: 'sha256:1111',
      contextDigest: 'sha256:2222',
      targetIds: ['t2', 't1'],
      environment: {
        leanToolchain: 'v4.35.0',
        manifestDigest: 'sha256:3333',
        kiminaImageDigest: 'k-img',
        lakeRunnerImageDigest: 'l-img',
        axiomPolicy: STANDARD_AXIOM_POLICY,
      },
    };
    const kEv: EngineEvidence = {
      engine: 'kimina',
      contractVersion: CANONICAL_VERIFICATION_PROTOCOL,
      outcome: 'accepted',
      requestId: 'req-w7',
      sourceDigest: 'sha256:1111',
      contextDigest: 'sha256:wrong',
      manifestDigest: 'sha256:wrong',
      imageDigest: 'k-wrong',
      targetIds: ['t1'],
      toolchain: 'v4.34.0',
      durationMs: 5,
      exitCode: 1,
      diagnostics: [{ severity: 'error', message: 'failed sorry' }],
      axiomAudit: { status: 'failed', observedAxioms: ['Lean.ofReduceBool'], allowedAxioms: [...STANDARD_AXIOM_ALLOWLIST], violations: [] },
    };
    const lEv: EngineEvidence = {
      ...kEv,
      engine: 'lake',
      imageDigest: 'l-wrong',
      outcome: 'rejected',
      axiomAudit: { status: 'not_applicable', observedAxioms: [], allowedAxioms: [...STANDARD_AXIOM_ALLOWLIST] },
    };
    expect(evaluateComparability(baseReq, kEv, lEv).comparable).toBe(false);
    expect(evaluateComparability({ ...baseReq, contextDigest: undefined, targetIds: undefined }, { ...kEv, contextDigest: 'a', targetIds: ['a'] }, { ...lEv, contextDigest: 'b', targetIds: ['b'] }).comparable).toBe(false);
    expect(auditAxioms(kEv.axiomAudit).passed).toBe(false);
    expect(auditAxioms(lEv.axiomAudit).passed).toBe(false);

    const kProv = signProvenance({ ...kEv, contextDigest: 'sha256:2222', manifestDigest: 'sha256:3333', imageDigest: 'k-img', toolchain: 'v4.35.0', targetIds: ['t1', 't2'] }, 'k1', secret);
    const lProv = signProvenance({ ...lEv, outcome: 'accepted', contextDigest: 'sha256:2222', manifestDigest: 'sha256:3333', imageDigest: 'l-img', toolchain: 'v4.35.0', targetIds: ['t1', 't2'] }, 'k1', secret);
    const matchingReq = baseReq;
    const validK: EngineEvidence = {
      ...kEv,
      contextDigest: 'sha256:2222',
      manifestDigest: 'sha256:3333',
      imageDigest: 'k-img',
      toolchain: 'v4.35.0',
      targetIds: ['t1', 't2'],
      provenance: kProv,
    };
    const validL: EngineEvidence = {
      ...lEv,
      outcome: 'accepted',
      contextDigest: 'sha256:2222',
      manifestDigest: 'sha256:3333',
      imageDigest: 'l-img',
      toolchain: 'v4.35.0',
      targetIds: ['t1', 't2'],
      axiomAudit: { status: 'passed', observedAxioms: ['propext'], allowedAxioms: [...STANDARD_AXIOM_ALLOWLIST] },
      provenance: lProv,
    };
    expect(adjudicateHybridConsensus(matchingReq, validK, validL, { keyRing: { active: { keyId: 'k1', secret } } }).verified).toBe(false);

    // Non-zero exit code when both accepted
    const kProv2 = signProvenance({ ...validK, diagnostics: [], axiomAudit: { status: 'passed', observedAxioms: [], allowedAxioms: [...STANDARD_AXIOM_ALLOWLIST] } }, 'k1', secret);
    const lProv2 = signProvenance({ ...validL, diagnostics: [] }, 'k1', secret);
    expect(adjudicateHybridConsensus(matchingReq, { ...validK, diagnostics: [], axiomAudit: { status: 'passed', observedAxioms: [], allowedAxioms: [...STANDARD_AXIOM_ALLOWLIST] }, provenance: kProv2 }, { ...validL, diagnostics: [], provenance: lProv2 }, { keyRing: { active: { keyId: 'k1', secret } } }).verified).toBe(false);

    // 3. LeanProjectRunner + KiminaClientProxy real/auto/toEngineEvidence
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const u = String(input);
        if (u.includes('/readyz') || u.includes('/health')) return new Response(JSON.stringify({ status: 'ready', smokeBuildPassed: true }), { status: 200 });
        if (u.includes('/build')) {
          return new Response(JSON.stringify({ stdout: 'ok', stderr: 'warn', exitCode: 0, toolchain: 'v4.35.0', toolchains: ['v4.35.0'], axioms: ['Lean.ofReduceBool'] }), { status: 200 });
        }
        if (u.includes('/api/check')) return new Response('not found', { status: 404 });
        if (u.includes('/verify')) return new Response(JSON.stringify({ results: [] }), { status: 200 });
        return new Response('err', { status: 500 });
      }),
    );
    const runnerReal = new LeanProjectRunner({ mode: ENGINE_MODES.REAL, runnerUrl: 'http://lake.test', authToken: 'tok', timeoutMs: 2000 });
    expect(await runnerReal.checkReady()).toBe(true);
    const runnerSid = crypto.randomUUID();
    const built = await runnerReal.build(runnerSid, [{ path: 'lean-toolchain', content: 'leanprover/lean4:v4.35.0' }, { path: 'Main.lean', content: 'def a := 1' }]);
    await sessionManager.deleteSession(runnerSid);
    const runnerEv = runnerReal.toEngineEvidence(matchingReq, { ...built, axioms: ['Lean.ofReduceBool'] });
    expect(runnerEv.axiomAudit.status).toBe('failed');

    const kiminaReal = new KiminaClientProxy({ mode: ENGINE_MODES.REAL, baseUrl: 'http://kimina.test', authToken: 'tok', timeoutMs: 2000 });
    expect(await kiminaReal.checkReady()).toBe(true);
    const kEmpty = await kiminaReal.verify('def x := 1', 2000);
    expect(kEmpty.exitCode).toBe(1);
    expect(kiminaReal.toEngineEvidence(matchingReq, { ...kEmpty, simulated: false, axioms: ['Lean.ofReduceBool'] }).axiomAudit.status).toBe('failed');
    expect(() => new KiminaCorrelationMismatchError('a', 'b')).not.toThrow();

    // 4. AI providers (Axle, Leanstral, Registry)
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const u = String(input);
        if (u.includes('/proof/suggest')) return new Response(JSON.stringify({ suggestions: [{ tactic: 'rfl' }] }), { status: 200 });
        if (u.includes('/proof/repair')) return new Response('bad', { status: 503 });
        if (u.includes('/models')) return new Response('ok', { status: 200 });
        return new Response(JSON.stringify({ choices: [{ text: 'by omega' }] }), { status: 200 });
      }),
    );
    const axleProv = new AxleAiProvider('https://axle.test', 'key-123');
    expect(await axleProv.isAvailable()).toBe(true);
    expect((await axleProv.suggest({ goal: '1 = 1' })).success).toBe(true);
    expect((await axleProv.repair('sorry')).success).toBe(false);

    const leanstralVllm = new LeanstralLocalProvider('http://vllm.test/v1/completions', 'vllm');
    expect(await leanstralVllm.isAvailable()).toBe(true);
    expect((await leanstralVllm.suggest({ goal: 'x + 1 = 1 + x' })).data?.[0]?.tactic).toBe('omega');
    expect(resolveDefaultProvider({ AXLE_API_KEY: 'k' } as NodeJS.ProcessEnv)).toBe('axle');
    const reg = new AiProviderRegistry({ AI_PROOF_PROVIDER: 'axle' } as NodeJS.ProcessEnv);
    expect(reg.getActive().id).toBe('axle');
    expect(reg.setActive('unknown')).toBe(false);

    // 5. BlueprintRelay WebSocket branches (missing workspaceId, release_node, chat empty/non-empty, malformed, disconnect)
    const relayStore = new WorkspaceStore();
    const relayWs = relayStore.createWorkspace({
      id: 'ws-relay-w7',
      name: 'RelayW7',
      description: '',
      nodes: [
        {
          id: 'N1',
          name: 'N1',
          kind: 'theorem',
          language: 'lean4',
          filePath: 'Main.lean',
          lineRange: { start: 1, end: 2 },
          signature: 'theorem n1 : True',
          status: 'unproven',
          code: 'theorem n1 : True := trivial',
          contentHash: 'h1',
          complexityWeight: 1,
          layer: 0,
        },
      ],
    });
    const httpSrv = http.createServer();
    new BlueprintRelay(httpSrv, relayStore);
    await new Promise<void>((res) => httpSrv.listen(0, '127.0.0.1', () => res()));
    const port = (httpSrv.address() as { port: number }).port;

    const ws1 = new WebSocket(`ws://127.0.0.1:${port}/ws/collaboration`);
    const received: unknown[] = [];
    await new Promise<void>((res) => ws1.on('open', () => res()));
    ws1.on('message', (d) => received.push(JSON.parse(String(d))));

    ws1.send('{bad-json');
    ws1.send(JSON.stringify({ type: 'join_workspace', workspaceId: '', payload: {} }));
    ws1.send(JSON.stringify({ type: 'join_workspace', workspaceId: relayWs.id, payload: { sinceSeq: 1 } }));
    ws1.send(JSON.stringify({ type: 'cursor_move', workspaceId: relayWs.id, payload: { activeNodeId: 'N1' } }));
    ws1.send(JSON.stringify({ type: 'claim_node', workspaceId: relayWs.id, payload: { nodeId: 'N1' } }));
    ws1.send(JSON.stringify({ type: 'release_node', workspaceId: relayWs.id, payload: { nodeId: 'N1' } }));
    ws1.send(JSON.stringify({ type: 'verify_node', workspaceId: relayWs.id, payload: { nodeId: 'N1', proofCode: 'theorem n1 : True := trivial' } }));
    ws1.send(JSON.stringify({ type: 'chat_message', workspaceId: relayWs.id, payload: { text: '' } }));
    ws1.send(JSON.stringify({ type: 'chat_message', workspaceId: relayWs.id, payload: { text: 'hello proofs', nodeId: 'N1' } }));
    ws1.send(JSON.stringify({ type: 'sync_ledger', workspaceId: relayWs.id, payload: { sinceSeq: 0 } }));
    ws1.send(JSON.stringify({ type: 'unknown_op' as never, workspaceId: relayWs.id, payload: {} }));

    await new Promise((r) => setTimeout(r, 80));
    ws1.close();
    await new Promise((r) => setTimeout(r, 40));
    await new Promise<void>((res) => httpSrv.close(() => res()));
    expect(received.length).toBeGreaterThanOrEqual(5);

    // Clean up any test directory created under projects/
    await fs.promises.rm(path.resolve(process.cwd(), 'projects', 'valid_proj_w7'), { recursive: true, force: true }).catch(() => {});
  });
});
