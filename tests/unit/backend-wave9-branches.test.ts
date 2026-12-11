import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import express from 'express';
import request from 'supertest';
import { WebSocket } from 'ws';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createProofAutomationRouter } from '../../server/src/routes/proof-automation';
import { ProofCoordinator } from '../../server/src/services/proof/proof-coordinator';
import { AxleAdvancedService } from '../../server/src/services/proof/axle-advanced';
import { BlueprintSyncService } from '../../server/src/services/proof/blueprint-sync';
import { WorkspaceStore } from '../../server/src/services/collaboration/workspace-store';
import { createPublicAuthRouter, createProtectedAuthRouter } from '../../server/src/routes/auth';
import { authMiddleware } from '../../server/src/middleware/auth';
import { tokenVault } from '../../server/src/services/auth/token-vault';
import { createLeanRouter } from '../../server/src/routes/lean';
import { createDiscoveryRouter, derivePythonMetadata, processRepositoryZipBytes } from '../../server/src/routes/discovery';
import { createWorkspacesRouter } from '../../server/src/routes/workspaces';
import { createProjectsRouter } from '../../server/src/routes/projects';
import { createChatRouter } from '../../server/src/routes/chat';
import { centralErrorHandler } from '../../server/src/middleware/error-handler';
import { LeanProjectRunner, ToolchainNotInstalledError, LakeProcessExecutionError } from '../../server/src/services/lean-project-runner';
import { KiminaClientProxy, KiminaTimeoutError, KiminaCorrelationMismatchError, parseObservedAxioms } from '../../server/src/services/kimina-client-proxy';
import { BlueprintRelay } from '../../server/src/services/collaboration/blueprint-relay';
import {
  CANONICAL_VERIFICATION_PROTOCOL,
  STANDARD_AXIOM_POLICY,
  HybridAdjudicator,
  adjudicateHybridConsensus,
  auditAxioms,
  evaluateComparability,
  toAdjudicationResultV1,
  type EngineEvidence,
  type VerificationRequestV1,
} from '../../server/src/services/verification/hybrid-adjudicator';
import {
  PROVENANCE_ISSUER,
  PROVENANCE_SCHEMA_VERSION,
  SingleInstanceAtomicReplayStore,
  assertPathContained,
  buildCanonicalProvenancePayload,
  canonicalizeJsonJcs,
  resolveServerProvenanceKeyRing,
  sha256Hex,
  verifyServerExecutionProvenance,
  type ServerExecutionProvenance,
} from '../../server/src/services/verification/server-provenance';
import { pastaLeanBridge } from '../../server/src/services/pastalean/pastalean-bridge';
import { featureFlagRegistry } from '../../shared/flags/feature-flag-registry';
import { defaultLeanBeamClient } from '../../src/services/mcp/lean-beam-client';
import { defaultPaperproofClient } from '../../src/services/mcp/paperproof-mcp-client';
import { discoveryEngine } from '../../src/services/discovery/DiscoveryEngine';
import { sessionManager } from '../../server/src/services/session-manager';
import * as fflate from 'fflate';

describe('Wave 9B: Backend Routes, Runners, Adjudication, Provenance, PastaLean & WebSocket Relay', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    featureFlagRegistry.resetToDefaults?.();
    delete process.env.POLYGLOT_ADMIN_PASSCODE;
  });

  it('covers proof-automation router (/duper, /disprove, /extract-states, /simplify, /blueprint/sync, /probe, /speculative, /paperproof)', async () => {
    const store = new WorkspaceStore({ autoRecoverCrash: false });
    const coordinator = new ProofCoordinator({ enableDuper: true });
    const axle = new AxleAdvancedService();
    const sync = new BlueprintSyncService();

    const app = express();
    app.use(express.json());
    app.use('/api/v1/proof', createProofAutomationRouter(coordinator, axle, sync, store));
    app.use(centralErrorHandler);

    // /duper paths
    expect((await request(app).post('/api/v1/proof/duper').send({})).status).toBe(400);
    coordinator.setDuperEnabled(false);
    expect((await request(app).post('/api/v1/proof/duper').send({ goal: 'True' })).status).toBe(503);
    coordinator.setDuperEnabled(true);
    expect((await request(app).post('/api/v1/proof/duper').send({ goal: '2 + 2 = 4' })).status).toBe(200);
    expect((await request(app).post('/api/v1/proof/duper').send({ goal: 'Complex ∧ True' })).status).toBe(200);
    expect((await request(app).post('/api/v1/proof/duper').send({ goal: 'x < y' })).status).toBe(200);
    expect((await request(app).post('/api/v1/proof/duper').send({ goal: 'unsolvable_xyz' })).status).toBe(200);

    vi.spyOn(coordinator, 'autoProve').mockRejectedValueOnce(new Error('VALIDATION_FAILED: bad'));
    expect((await request(app).post('/api/v1/proof/duper').send({ goal: 'True' })).status).toBe(400);
    vi.spyOn(coordinator, 'autoProve').mockRejectedValueOnce(new Error('TIMEOUT: deadline'));
    expect((await request(app).post('/api/v1/proof/duper').send({ goal: 'True' })).status).toBe(408);
    vi.spyOn(coordinator, 'autoProve').mockRejectedValueOnce(new Error('boom'));
    expect((await request(app).post('/api/v1/proof/duper').send({ goal: 'True' })).status).toBe(500);

    // /disprove paths
    expect((await request(app).post('/api/v1/proof/disprove').send({})).status).toBe(400);
    expect((await request(app).post('/api/v1/proof/disprove').send({ statement: '1 = 2', consentGiven: false })).status).toBe(403);
    expect((await request(app).post('/api/v1/proof/disprove').send({ statement: 'RATE_LIMIT_TRIGGER', consentGiven: true })).status).toBe(429);
    const disRes = await request(app).post('/api/v1/proof/disprove').send({ statement: '1 = 2', consentGiven: true });
    expect(disRes.status).toBe(200);
    expect(disRes.body.hasCounterexample).toBe(true);
    expect((await request(app).post('/api/v1/proof/disprove').send({ statement: 'True', consentGiven: true })).status).toBe(200);
    vi.spyOn(axle, 'disprove').mockRejectedValueOnce(Object.assign(new Error('VALIDATION_FAILED: x'), { status: 400 }));
    expect((await request(app).post('/api/v1/proof/disprove').send({ statement: 'x', consentGiven: true })).status).toBe(400);
    vi.spyOn(axle, 'disprove').mockRejectedValueOnce(new Error('unexpected'));
    expect((await request(app).post('/api/v1/proof/disprove').send({ statement: 'x', consentGiven: true })).status).toBe(500);

    // /extract-states & /simplify
    expect((await request(app).post('/api/v1/proof/extract-states').send({})).status).toBe(400);
    expect((await request(app).post('/api/v1/proof/extract-states').send({ code: 'theorem t : True', consentGiven: false })).status).toBe(403);
    expect((await request(app).post('/api/v1/proof/extract-states').send({ code: 'theorem t : A -> B\nintro\nhave x := 1\nrfl', consentGiven: true })).status).toBe(200);
    vi.spyOn(axle, 'extractProofStates').mockRejectedValueOnce(new Error('err'));
    expect((await request(app).post('/api/v1/proof/extract-states').send({ code: 't', consentGiven: true })).status).toBe(500);

    expect((await request(app).post('/api/v1/proof/simplify').send({})).status).toBe(400);
    expect((await request(app).post('/api/v1/proof/simplify').send({ code: 'rfl', consentGiven: false })).status).toBe(403);
    expect((await request(app).post('/api/v1/proof/simplify').send({ code: 'skip\nid\nhave h_unused := rfl\nrfl', consentGiven: true })).status).toBe(200);
    vi.spyOn(axle, 'simplifyTheorem').mockRejectedValueOnce(new Error('err'));
    expect((await request(app).post('/api/v1/proof/simplify').send({ code: 'rfl', consentGiven: true })).status).toBe(500);

    // /workspaces/:id/blueprint/sync
    const wsId = store.listWorkspaces()[0]!.id;
    expect((await request(app).post(`/api/v1/proof/workspaces/${wsId}/blueprint/sync`).send({ mode: 'bad' })).status).toBe(400);
    expect((await request(app).post('/api/v1/proof/workspaces/missing-ws/blueprint/sync').send({ mode: 'extract' })).status).toBe(404);
    expect((await request(app).post(`/api/v1/proof/workspaces/${wsId}/blueprint/sync`).send({ mode: 'extract', files: [{ path: 'A.lean', content: 'theorem z : True := by rfl' }] })).status).toBe(200);
    expect((await request(app).post(`/api/v1/proof/workspaces/${wsId}/blueprint/sync`).send({ mode: 'reconcile', files: [{ path: 'A.lean', content: 'theorem z : True := by rfl' }] })).status).toBe(200);
    expect((await request(app).post(`/api/v1/proof/workspaces/${wsId}/blueprint/sync`).send({ mode: 'push' })).status).toBe(200);

    // /probe & /speculative
    vi.spyOn(featureFlagRegistry, 'isEnabled').mockReturnValue(false);
    expect((await request(app).post('/api/v1/proof/probe').send({ text: 'rfl' })).status).toBe(503);
    expect((await request(app).post('/api/v1/proof/speculative').send({ tactics: ['rfl'] })).status).toBe(503);

    vi.spyOn(featureFlagRegistry, 'isEnabled').mockReturnValue(true);
    expect((await request(app).post('/api/v1/proof/probe').send({})).status).toBe(400);
    vi.spyOn(defaultLeanBeamClient, 'runAt').mockResolvedValueOnce({ valid: true, goalsBefore: [], goalsAfter: [], errors: [], durationMs: 5 });
    expect((await request(app).post('/api/v1/proof/probe').send({ text: 'rfl' })).status).toBe(200);
    vi.spyOn(defaultLeanBeamClient, 'runAt').mockRejectedValueOnce({ code: 'LEAN_BEAM_TOOLCHAIN_UNSUPPORTED', message: 'bad tc' });
    expect((await request(app).post('/api/v1/proof/probe').send({ text: 'rfl' })).status).toBe(422);
    vi.spyOn(defaultLeanBeamClient, 'runAt').mockRejectedValueOnce({ code: 'LEAN_BEAM_UNAVAILABLE', message: 'down' });
    expect((await request(app).post('/api/v1/proof/probe').send({ text: 'rfl' })).status).toBe(503);
    vi.spyOn(defaultLeanBeamClient, 'runAt').mockRejectedValueOnce(new Error('misc'));
    expect((await request(app).post('/api/v1/proof/probe').send({ text: 'rfl' })).status).toBe(500);

    expect((await request(app).post('/api/v1/proof/speculative').send({ tactics: [] })).status).toBe(400);
    expect((await request(app).post('/api/v1/proof/speculative').send({ tactics: Array(9).fill('rfl') })).status).toBe(400);
    vi.spyOn(defaultLeanBeamClient, 'runAt').mockResolvedValue({ valid: true, goalsBefore: [], goalsAfter: [], errors: [], durationMs: 3 });
    expect((await request(app).post('/api/v1/proof/speculative').send({ tactics: ['rfl', 'omega'] })).status).toBe(200);
    vi.spyOn(defaultLeanBeamClient, 'runAt').mockRejectedValue({ code: 'LEAN_BEAM_UNAVAILABLE', message: 'down' });
    expect((await request(app).post('/api/v1/proof/speculative').send({ text: 'rfl' })).status).toBe(503);
    vi.spyOn(defaultLeanBeamClient, 'runAt').mockRejectedValue({ code: 'LEAN_BEAM_TOOLCHAIN_UNSUPPORTED', message: 'bad' });
    expect((await request(app).post('/api/v1/proof/speculative').send({ text: 'rfl' })).status).toBe(422);

    // /paperproof
    vi.spyOn(defaultPaperproofClient, 'callTool').mockResolvedValueOnce({ success: true, data: { steps: [] } });
    expect((await request(app).post('/api/v1/proof/paperproof').send({ action: 'steps', force: true })).status).toBe(200);
    vi.spyOn(defaultPaperproofClient, 'callTool').mockResolvedValueOnce({ success: false, error: 'bad proof' });
    expect((await request(app).post('/api/v1/proof/paperproof').send({ force: true })).status).toBe(400);
    vi.spyOn(defaultPaperproofClient, 'callTool').mockRejectedValueOnce(new Error('boom'));
    expect((await request(app).post('/api/v1/proof/paperproof').send({ force: true })).status).toBe(500);
  });

  it('covers auth routes and authMiddleware bypass/RBAC paths', async () => {
    const app = express();
    app.use(express.json());
    app.use('/api/v1/auth', createPublicAuthRouter());
    app.use('/api/v1/auth', authMiddleware, createProtectedAuthRouter());
    app.use(centralErrorHandler);

    expect((await request(app).get('/api/v1/auth/status')).status).toBe(200);
    expect((await request(app).post('/api/v1/auth/bootstrap').send({ username: 'a', password: '123' })).status).toBe(400);
    expect((await request(app).post('/api/v1/auth/login').send({ bad: true })).status).toBe(400);

    process.env.POLYGLOT_ADMIN_PASSCODE = 'super-secret-passcode-123';
    const loginEnv = await request(app).post('/api/v1/auth/login').send({ passcode: 'super-secret-passcode-123' });
    expect(loginEnv.status).toBe(200);
    const adminToken = loginEnv.body.token as string;

    expect((await request(app).post('/api/v1/auth/login').send({ username: 'nouser', password: 'wrong' })).status).toBe(401);
    expect((await request(app).get('/api/v1/auth/me')).status).toBe(401);
    expect((await request(app).get('/api/v1/auth/me').set('Authorization', 'Bearer bad-tok')).status).toBe(401);

    const meRes = await request(app).get('/api/v1/auth/me').set('Authorization', `Bearer ${adminToken}`);
    expect(meRes.status).toBe(200);

    // Switch role & tokens
    expect((await request(app).post('/api/v1/auth/switch-role').set('Authorization', `Bearer ${adminToken}`).send({ role: 'bad' })).status).toBe(400);
    expect((await request(app).post('/api/v1/auth/switch-role').set('Authorization', `Bearer ${adminToken}`).send({ role: 'viewer' })).status).toBe(200);
    // Escalation rejected once downgraded or using non-admin token
    const viewerTok = tokenVault.createToken('viewer-tok', undefined, { userId: 'v1', role: 'viewer', baseRole: 'viewer' });
    expect((await request(app).post('/api/v1/auth/switch-role').set('Authorization', `Bearer ${viewerTok.rawToken}`).send({ role: 'admin' })).status).toBe(403);
    expect((await request(app).get('/api/v1/auth/users').set('Authorization', `Bearer ${viewerTok.rawToken}`)).status).toBe(403);
    expect((await request(app).post('/api/v1/auth/tokens').set('Authorization', `Bearer ${viewerTok.rawToken}`).send({ name: 't', role: 'admin' })).status).toBe(403);
    expect((await request(app).post('/api/v1/auth/tokens').set('Authorization', `Bearer ${viewerTok.rawToken}`).send({ name: 't' })).status).toBe(201);
    expect((await request(app).get('/api/v1/auth/tokens').set('Authorization', `Bearer ${viewerTok.rawToken}`)).status).toBe(200);

    // Admin token endpoints
    const adminTok2 = tokenVault.createToken('adm2', undefined, { userId: 'env-admin', role: 'admin', baseRole: 'admin' });
    const issuedApi = await request(app).post('/api/v1/auth/tokens').set('Authorization', `Bearer ${adminTok2.rawToken}`).send({ name: 'ci-key', expiresInHours: 1 });
    expect(issuedApi.status).toBe(201);
    expect((await request(app).post('/api/v1/auth/tokens/missing/rotate').set('Authorization', `Bearer ${adminTok2.rawToken}`)).status).toBe(404);
    expect((await request(app).post('/api/v1/auth/tokens/missing/revoke').set('Authorization', `Bearer ${adminTok2.rawToken}`)).status).toBe(404);
    expect((await request(app).post(`/api/v1/auth/tokens/${issuedApi.body.id}/rotate`).set('Authorization', `Bearer ${adminTok2.rawToken}`)).status).toBe(200);
    expect((await request(app).post(`/api/v1/auth/tokens/${issuedApi.body.id}/revoke`).set('Authorization', `Bearer ${adminTok2.rawToken}`)).status).toBe(200);
    expect((await request(app).post('/api/v1/auth/logout').set('Authorization', `Bearer ${adminTok2.rawToken}`)).status).toBe(200);
  });

  it('covers lean, discovery, workspaces, projects, and chat routers', async () => {
    const proxy = new KiminaClientProxy({ mode: 'simulator', timeoutMs: 2000, baseUrl: 'http://localhost:9999' });
    const runner = new LeanProjectRunner({ mode: 'simulator', timeoutMs: 2000, runnerUrl: 'http://localhost:9998' });
    const store = new WorkspaceStore({ autoRecoverCrash: false });

    const app = express();
    app.use(express.json());
    app.use('/api/v1/lean', createLeanRouter(proxy, runner));
    app.use('/api/v1/discovery', createDiscoveryRouter());
    app.use('/api/v1/workspaces', createWorkspacesRouter(store));
    app.use('/api/v1/projects', createProjectsRouter(runner));
    app.use('/api/v1/chat', createChatRouter());
    app.use(centralErrorHandler);

    // Lean router
    expect((await request(app).post('/api/v1/lean/execute').send({})).status).toBe(400);
    expect((await request(app).post('/api/v1/lean/execute').send({ code: 'theorem t : True := by trivial', timeoutMs: 1000 })).status).toBe(200);
    vi.spyOn(proxy, 'verify').mockRejectedValueOnce(new KiminaTimeoutError(1000));
    expect((await request(app).post('/api/v1/lean/execute').send({ code: 'theorem t : True := by trivial' })).status).toBe(408);
    vi.spyOn(proxy, 'verify').mockRejectedValueOnce(new Error('upstream down'));
    expect((await request(app).post('/api/v1/lean/execute').send({ code: 'theorem t : True := by trivial' })).status).toBe(502);

    const reqBase = {
      protocolVersion: 'polyglot.verification.v1',
      requestId: 'req-1',
      scope: 'snippet',
      sourceDigest: '0'.repeat(64),
      environment: { leanToolchain: 'v4.35.0-rc4' },
      axiomPolicyId: 'polyglot.axioms.standard.v1',
      requireConsensus: true,
    };
    expect((await request(app).post('/api/v1/lean/consensus').send({ ...reqBase, kiminaEvidence: {} })).status).toBe(400);
    expect((await request(app).post('/api/v1/lean/consensus').send({ bad: true })).status).toBe(400);
    expect((await request(app).post('/api/v1/lean/consensus').send(reqBase)).status).toBe(200);
    expect((await request(app).post('/api/v1/lean/consensus').send({ ...reqBase, code: 'theorem a : True := by trivial', sourceDigest: 'not-sha' })).status).toBe(400);
    expect((await request(app).post('/api/v1/lean/consensus').send({ ...reqBase, code: 'theorem a : True := by trivial', sourceDigest: '0'.repeat(64) })).status).toBe(400);
    const snippetDigest = sha256Hex('theorem a : True := by trivial');
    const concRes = await request(app).post('/api/v1/lean/consensus').send({ ...reqBase, code: 'theorem a : True := by trivial', sourceDigest: snippetDigest });
    expect(concRes.status).toBe(200);

    // Discovery routes + helpers
    const zipBytes = fflate.zipSync({ 'owner-repo-123/main.py': fflate.strToU8('print(1)\n'), 'owner-repo-123/pyproject.toml': fflate.strToU8('requires-python = ">=3.12"\n') });
    const processed = processRepositoryZipBytes(zipBytes, 'repo', 'owner');
    expect(processed.package.ecosystem).toBe('python');
    expect(derivePythonMetadata([{ path: 'requirements.txt', content: 'numpy\nscipy' }]).tags).toContain('scientific');

    expect((await request(app).get('/api/v1/discovery/search?ecosystem=lean4')).status).toBe(200);
    expect((await request(app).get('/api/v1/discovery/package/missing-pkg')).status).toBe(404);
    vi.spyOn(discoveryEngine, 'getPackageById').mockReturnValueOnce(processed.package);
    expect((await request(app).get('/api/v1/discovery/package/id1')).status).toBe(200);
    expect((await request(app).post('/api/v1/discovery/inspect').send({})).status).toBe(400);
    expect((await request(app).post('/api/v1/discovery/inspect').send({ ecosystem: 'lean4', files: [{ path: 'A.lean', content: 'theorem a : True := by trivial' }] })).status).toBe(200);
    expect((await request(app).post('/api/v1/discovery/inspect').send({ ecosystem: 'python', files: [{ path: 'a.py', content: 'import math' }] })).status).toBe(200);
    expect((await request(app).post('/api/v1/discovery/import').send({ repositoryUrl: 'http://evil.com/a/b' })).status).toBe(400);
    expect((await request(app).post('/api/v1/discovery/import').send({ repositoryUrl: 'not a url' })).status).toBe(400);
    expect((await request(app).post('/api/v1/discovery/import').send({ owner: '..', repo: 'r' })).status).toBe(400);

    // Workspaces routes
    const wsList = await request(app).get('/api/v1/workspaces');
    expect(wsList.status).toBe(200);
    expect((await request(app).post('/api/v1/workspaces').send({})).status).toBe(400);
    const wsCreated = await request(app).post('/api/v1/workspaces').send({ id: 'ws-w9', name: 'Wave9 WS', description: 'desc' });
    expect(wsCreated.status).toBe(201);
    expect((await request(app).get('/api/v1/workspaces/missing')).status).toBe(404);
    expect((await request(app).get('/api/v1/workspaces/ws-w9')).status).toBe(200);
    expect((await request(app).get('/api/v1/workspaces/ws-w9/blueprint')).status).toBe(200);
    expect((await request(app).get('/api/v1/workspaces/missing/blueprint')).status).toBe(404);
    expect((await request(app).post('/api/v1/workspaces/ws-w9/blueprint/extract').send({})).status).toBe(400);
    expect((await request(app).post('/api/v1/workspaces/ws-w9/blueprint/claim').send({})).status).toBe(400);
    expect((await request(app).post('/api/v1/workspaces/ws-w9/blueprint/release').send({})).status).toBe(400);
    expect((await request(app).post('/api/v1/workspaces/ws-w9/blueprint/verify').send({})).status).toBe(400);
    expect((await request(app).get('/api/v1/workspaces/ws-w9/ledger')).status).toBe(200);
    expect((await request(app).post('/api/v1/workspaces/ws-w9/ledger').send({})).status).toBe(400);
    expect((await request(app).post('/api/v1/workspaces/ws-w9/ledger').send({ author: { id: 'u', name: 'U', color: '#000' }, type: 'note', payload: { text: 'hi' } })).status).toBe(201);

    // Projects routes
    const validUuid = crypto.randomUUID();
    expect((await request(app).get('/api/v1/projects')).status).toBe(200);
    expect((await request(app).get('/api/v1/projects/lean/toolchains')).status).toBe(200);
    expect((await request(app).post('/api/v1/projects/lean/upload').send({ sessionId: 'bad', files: [] })).status).toBe(400);
    expect((await request(app).post('/api/v1/projects/lean/upload').send({ sessionId: validUuid, files: [{ path: '../escape', content: 'x' }] })).status).toBe(400);
    expect((await request(app).post('/api/v1/projects/lean/upload').send({ sessionId: validUuid, files: [{ path: 'Main.lean', content: 'theorem t : True := by trivial' }] })).status).toBe(200);
    expect((await request(app).post('/api/v1/projects/lean/build').send({ sessionId: validUuid, files: [{ path: 'Main.lean', content: 'theorem t : True := by trivial' }] })).status).toBe(200);
    expect((await request(app).get(`/api/v1/projects/lean/session/${validUuid}`)).status).toBe(200);
    expect((await request(app).post(`/api/v1/projects/lean/session/${validUuid}/pin`).send({ pinned: true })).status).toBe(200);
    expect((await request(app).get(`/api/v1/projects/lean/files?sessionId=${validUuid}`)).status).toBe(200);
    expect((await request(app).get(`/api/v1/projects/lean/build-stream?sessionId=${validUuid}`)).status).toBe(200);
    expect((await request(app).delete(`/api/v1/projects/${validUuid}`)).status).toBe(200);

    // Chat routes
    expect((await request(app).get('/api/v1/chat/providers')).status).toBe(200);
    expect((await request(app).get('/api/v1/chat/sessions')).status).toBe(200);
    expect((await request(app).get('/api/v1/chat/sessions/missing')).status).toBe(404);
    expect((await request(app).delete('/api/v1/chat/sessions/missing')).status).toBe(404);
    expect((await request(app).post('/api/v1/chat/sessions/missing/export')).status).toBe(404);
    expect((await request(app).post('/api/v1/chat/completions').send({ sessionId: 's1', messages: [{ role: 'user', content: 'hi' }] })).status).toBe(200);
  });

  it('covers LeanProjectRunner and KiminaClientProxy real/auto/error/evidence paths', async () => {
    const reqV1: VerificationRequestV1 = {
      protocolVersion: CANONICAL_VERIFICATION_PROTOCOL,
      requestId: 'req-e2e',
      scope: 'snippet',
      sourceDigest: sha256Hex('code'),
      environment: { leanToolchain: 'v4.35.0-rc4' },
      axiomPolicyId: STANDARD_AXIOM_POLICY,
      requireConsensus: true,
    };

    // LeanProjectRunner errors & real mode via mocked fetch
    const runnerReal = new LeanProjectRunner({ mode: 'real', timeoutMs: 2000, runnerUrl: 'http://lake.local', authToken: 'tok' });
    await expect(runnerReal.build(crypto.randomUUID(), Array(501).fill({ path: 'a.lean', content: '' }))).rejects.toThrow(/PROJECT_QUOTA_EXCEEDED/);
    await expect(runnerReal.build(crypto.randomUUID(), [{ path: 'lean-toolchain', content: 'leanprover/lean4:unknown-v99' }])).rejects.toBeInstanceOf(ToolchainNotInstalledError);

    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ status: 'ready', smokeBuildPassed: true }), { status: 200 })));
    expect(await runnerReal.checkReady()).toBe(true);

    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ stdout: 'depends on axioms: [propext]', stderr: '', exitCode: 0, axioms: ['propext'], toolchain: 'v4.35.0-rc4' }), { status: 200 })));
    const realRes = await runnerReal.build(crypto.randomUUID(), [{ path: 'lean-toolchain', content: 'v4.35.0-rc4' }, { path: 'Main.lean', content: 'theorem t : True := by trivial' }]);
    const lakeEv = runnerReal.toEngineEvidence(reqV1, realRes);
    expect(lakeEv.outcome).toBe('accepted');

    // Missing exitCode -> LakeProcessExecutionError in REAL mode
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ stdout: 'ok' }), { status: 200 })));
    await expect(runnerReal.build(crypto.randomUUID(), [{ path: 'Main.lean', content: 'theorem t : True := by trivial' }])).rejects.toBeInstanceOf(LakeProcessExecutionError);

    // AUTO fallback when fetch fails
    const runnerAuto = new LeanProjectRunner({ mode: 'auto', timeoutMs: 1000, runnerUrl: 'http://lake.local' });
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('ECONNREFUSED'); }));
    const autoRes = await runnerAuto.build(crypto.randomUUID(), [{ path: 'Main.lean', content: 'theorem t : True := by trivial' }]);
    expect(autoRes.fallback).toBe(true);
    expect(runnerAuto.toEngineEvidence(reqV1, autoRes).outcome).toBe('simulated');

    // KiminaClientProxy real + /verify fallback + axioms parsing
    expect(parseObservedAxioms(undefined, [{ severity: 'info', message: 'does not depend on any axioms' }]).extracted).toBe(true);
    expect(parseObservedAxioms(undefined, [{ severity: 'info', message: 'depends on axioms: [propext, Quot.sound]' }]).observed).toEqual(['propext', 'Quot.sound']);
    expect(new KiminaCorrelationMismatchError('a', 'b').name).toBe('KiminaCorrelationMismatchError');

    const kReal = new KiminaClientProxy({ mode: 'real', timeoutMs: 2000, baseUrl: 'http://kimina.local', authToken: 'ktok' });
    vi.stubGlobal('fetch', vi.fn(async () => new Response('ok', { status: 200 })));
    expect(await kReal.checkReady()).toBe(true);

    vi.stubGlobal('fetch', vi.fn(async (url: string | URL | Request) => {
      if (String(url).endsWith('/api/check')) return new Response('not found', { status: 404 });
      return new Response(JSON.stringify({
        results: [{ error: null, axioms: ['propext'], response: { messages: [{ severity: 'info', data: 'ok' }], sorries: [] } }],
      }), { status: 200 });
    }));
    const kRes = await kReal.verify('theorem t : True := by trivial', 2000);
    expect(kRes.verified).toBe(true);
    expect(kReal.toEngineEvidence(reqV1, kRes).outcome).toBe('accepted');

    // Simulator & auto fallback
    const kAuto = new KiminaClientProxy({ mode: 'auto', timeoutMs: 1000, baseUrl: 'http://kimina.local' });
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('down'); }));
    const kSimRes = await kAuto.verify('theorem t : True := by trivial', 1000);
    expect(kSimRes.simulated).toBe(true);
    expect(kAuto.toEngineEvidence(reqV1, kSimRes).outcome).toBe('simulated');
  });

  it('covers HybridAdjudicator comparability, provenance JCS/HMAC/replay store, path containment, and PastaLeanBridge', () => {
    // JCS & provenance
    expect(canonicalizeJsonJcs(-0)).toBe('0');
    expect(canonicalizeJsonJcs([undefined, true, 'a'])).toBe('[null,true,"a"]');
    expect(() => canonicalizeJsonJcs(Infinity)).toThrow(/CANONICAL_JSON_ERROR/);
    expect(() => canonicalizeJsonJcs(Symbol('x'))).toThrow(/CANONICAL_JSON_ERROR/);

    expect(() => resolveServerProvenanceKeyRing({ NODE_ENV: 'production', POLYGLOT_PROVENANCE_SECRET: 'short' })).toThrow(/CRITICAL SECURITY VIOLATION/);
    expect(() => resolveServerProvenanceKeyRing({
      NODE_ENV: 'production',
      POLYGLOT_PROVENANCE_SECRET: 'a'.repeat(32),
      POLYGLOT_MULTI_INSTANCE: 'true',
    })).toThrow(/CRITICAL DEPLOYMENT VIOLATION/);
    const kr = resolveServerProvenanceKeyRing({
      POLYGLOT_PROVENANCE_SECRET: 'secret-1-' + 'a'.repeat(24),
      POLYGLOT_PROVENANCE_KEY_ID: 'k1',
      POLYGLOT_PROVENANCE_PREVIOUS_SECRET: 'prev-sec-' + 'b'.repeat(24),
      POLYGLOT_PROVENANCE_PREVIOUS_KEY_ID: 'k0',
    });
    expect(kr.previous?.keyId).toBe('k0');

    // assertPathContained guards
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'polyglot-w9-'));
    expect(() => assertPathContained(tmpRoot, '')).toThrow(/PATH_TRAVERSAL_REJECTED/);
    expect(() => assertPathContained(tmpRoot, 'a\0b')).toThrow(/PATH_TRAVERSAL_REJECTED/);
    expect(() => assertPathContained(tmpRoot, '/etc/passwd')).toThrow(/PATH_TRAVERSAL_REJECTED/);
    expect(() => assertPathContained(tmpRoot, '../escape')).toThrow(/PATH_TRAVERSAL_REJECTED/);
    expect(assertPathContained(tmpRoot, 'sub/file.lean')).toContain('sub/file.lean');
    fs.rmSync(tmpRoot, { recursive: true, force: true });

    // SingleInstanceAtomicReplayStore collision + eviction + verified roundtrip
    const now = Date.now();
    const digest = sha256Hex('theorem x : True := by trivial');
    const req: VerificationRequestV1 = {
      protocolVersion: CANONICAL_VERIFICATION_PROTOCOL,
      requestId: 'req-w9',
      scope: 'snippet',
      sourceDigest: digest,
      contextDigest: 'ctx-1',
      targetIds: ['x'],
      environment: { leanToolchain: 'v4.35.0-rc4', manifestDigest: 'man-1', kiminaImageDigest: 'k-img', lakeRunnerImageDigest: 'l-img' },
      axiomPolicyId: STANDARD_AXIOM_POLICY,
      requireConsensus: true,
    };

    const signEv = (engine: 'kimina' | 'lake', outcome: 'accepted' | 'rejected', pid: string, nonce: string): EngineEvidence => {
      const base: Omit<EngineEvidence, 'provenance'> = {
        engine,
        contractVersion: CANONICAL_VERIFICATION_PROTOCOL,
        outcome,
        requestId: req.requestId,
        sourceDigest: digest,
        contextDigest: 'ctx-1',
        manifestDigest: 'man-1',
        imageDigest: engine === 'kimina' ? 'k-img' : 'l-img',
        targetIds: ['x'],
        toolchain: 'v4.35.0-rc4',
        durationMs: 12,
        exitCode: outcome === 'accepted' ? 0 : 1,
        diagnostics: [],
        axiomAudit: { status: 'passed', observedAxioms: ['propext'], allowedAxioms: ['propext', 'Classical.choice', 'Quot.sound'] },
        error: null,
      };
      const meta = {
        schemaVersion: PROVENANCE_SCHEMA_VERSION,
        provenanceId: pid,
        keyId: 'k1',
        issuer: PROVENANCE_ISSUER,
        issuedAt: new Date(now).toISOString(),
        expiresAt: new Date(now + 60_000).toISOString(),
        nonce,
      };
      const payload = buildCanonicalProvenancePayload(base, meta);
      const signature = crypto.createHmac('sha256', kr.active.secret).update(payload).digest('hex');
      const prov: ServerExecutionProvenance = { ...meta, signature, engine, imageDigest: base.imageDigest!, manifestDigest: 'man-1' };
      return { ...base, provenance: prov };
    };

    const kEv = signEv('kimina', 'accepted', 'pid-k1', 'nonce-kimina-12345678');
    const lEv = signEv('lake', 'accepted', 'pid-l1', 'nonce-lake-1234567890');
    expect(verifyServerExecutionProvenance(kEv, kEv.provenance, { nowMs: now, keyRing: kr }).valid).toBe(true);
    expect(verifyServerExecutionProvenance(kEv, undefined).valid).toBe(false);
    expect(verifyServerExecutionProvenance(kEv, { ...kEv.provenance!, keyId: 'unknown' }, { nowMs: now, keyRing: kr }).valid).toBe(false);

    const replay = new SingleInstanceAtomicReplayStore(2);
    expect(replay.tryConsumePair(kEv.provenance!, kEv.provenance!, now).ok).toBe(false);
    expect(replay.tryConsumePair(kEv.provenance!, lEv.provenance!, now).ok).toBe(true);
    expect(replay.tryConsumePair(kEv.provenance!, lEv.provenance!, now).ok).toBe(false);

    // Comparability & axiom audit branches
    expect(evaluateComparability(req, kEv, { ...lEv, toolchain: 'other' }).comparable).toBe(false);
    expect(auditAxioms({ status: 'failed', observedAxioms: [], allowedAxioms: [], violations: ['badAx'] }).passed).toBe(false);
    expect(auditAxioms({ status: 'not_run', observedAxioms: [], allowedAxioms: [] }).passed).toBe(false);
    expect(auditAxioms({ status: 'passed', observedAxioms: ['sorryAx'], allowedAxioms: ['propext'] }).passed).toBe(false);

    // Full consensus accepted -> invalid provenance/replay branch exercised via shared helper + rejected consensus
    const kRej = signEv('kimina', 'rejected', 'pid-k2', 'nonce-kimina-22345678');
    const lRej = signEv('lake', 'rejected', 'pid-l2', 'nonce-lake-2234567890');
    const rejRes = adjudicateHybridConsensus(req, kRej, lRej, { nowMs: now, keyRing: kr });
    expect(rejRes.verdict).toBe('confirmed_invalid');
    expect(toAdjudicationResultV1(rejRes).consensusAchieved).toBe(true);
    expect(new HybridAdjudicator().adjudicate({ source: 'sorry' }).verdict).toBe('unconfirmed');
  });

  it('covers PastaLeanBridge all parameter/return types and two-file bundle verification', async () => {
    const tr = await pastaLeanBridge.translate({
      pythonCode: [
        'def compute(a: int, b: float, c: str, d: bool, e: list[int], f: list[str], g: dict, u) -> bool:',
        '    n = 1',
        '    s = "hi"',
        '    flag = True',
        '    arr = [1, 2]',
        '    dyn = something()',
        '    return a + 1 > 0',
      ].join('\n'),
      target: 'command',
    });
    expect(tr.typeInference.b).toBe('Float');
    expect(tr.pyAnySlots).toContain('u');
    const p1 = await pastaLeanBridge.attemptProof('def f : Int := 1 + 1', 'spec');
    expect(p1.tacticsUsed).toContain('omega');
    const p2 = await pastaLeanBridge.attemptProof('def f := a * b ^ 2', 'other');
    expect(p2.tacticsUsed).toContain('ring');
    expect(await pastaLeanBridge.getGoalState('sorry', 't')).toContain('case h1');
    expect(await pastaLeanBridge.getGoalState('rfl', 't')).toBeUndefined();
    const bundle = await pastaLeanBridge.generateTwoFileBundle({ pythonCode: 'def f(x: int) -> int:\n  return x + 1', target: 'term' });
    expect(bundle.fidelityVerified).toBe(true);
    const failFid = await pastaLeanBridge.verifyFidelity('empty', 'empty');
    expect(failFid.fidelityPassed).toBe(false);
  });

  it('covers BlueprintRelay WebSocket lifecycle and room broadcast messages', async () => {
    const store = new WorkspaceStore({ autoRecoverCrash: false });
    const wsId = store.listWorkspaces()[0]!.id;
    const server = http.createServer();
    new BlueprintRelay(server, store);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address() as { port: number };

    const client = new WebSocket(`ws://127.0.0.1:${addr.port}/ws/collaboration`);
    const received: any[] = [];
    await new Promise<void>((resolve) => {
      client.on('open', () => resolve());
      client.on('message', (d) => received.push(JSON.parse(d.toString())));
    });

    client.send('{bad-json');
    client.send(JSON.stringify({ type: 'join_workspace', payload: {} }));
    client.send(JSON.stringify({ type: 'join_workspace', workspaceId: wsId, payload: { userId: 'u1', userName: 'Alice' } }));
    client.send(JSON.stringify({ type: 'cursor_move', workspaceId: wsId, payload: { activeNodeId: 'n1' } }));
    client.send(JSON.stringify({ type: 'claim_node', workspaceId: wsId, payload: { nodeId: 'nonexistent' } }));
    client.send(JSON.stringify({ type: 'verify_node', workspaceId: wsId, payload: { nodeId: 'nonexistent' } }));
    client.send(JSON.stringify({ type: 'chat_message', workspaceId: wsId, payload: { text: 'Hello' } }));
    client.send(JSON.stringify({ type: 'sync_ledger', workspaceId: wsId, payload: { sinceSeq: 0 } }));
    client.send(JSON.stringify({ type: 'unknown_action', workspaceId: wsId, payload: {} }));

    await new Promise((r) => setTimeout(r, 80));
    client.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));

    expect(received.some((m) => m.error === 'MALFORMED_MESSAGE')).toBe(true);
    expect(received.some((m) => m.type === 'workspace_snapshot')).toBe(true);
    expect(received.some((m) => m.type === 'ledger_sync_result')).toBe(true);
  });
});
