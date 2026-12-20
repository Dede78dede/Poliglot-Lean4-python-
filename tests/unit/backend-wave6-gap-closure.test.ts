import { describe, it, expect, vi, afterEach } from 'vitest';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import express from 'express';
import request from 'supertest';
import WebSocket from 'ws';

import { proposalLoopRouter } from '../../server/src/routes/proposal-loop';
import { createFemevRouter } from '../../server/src/routes/femev';
import { translationRouter } from '../../server/src/routes/translation';
import { createWorkspacesRouter } from '../../server/src/routes/workspaces';
import { createAutoCorrectRouter } from '../../server/src/routes/autocorrect';
import { createFilesRouter } from '../../server/src/routes/files';
import { createWorkspaceArchiveRouter } from '../../server/src/routes/workspace';
import { createGitHubAuthRouter } from '../../server/src/routes/github-auth';
import { createAutomationRouter, exportProjectBundleHandler } from '../../server/src/routes/automation';
import { createProofAutomationRouter } from '../../server/src/routes/proof-automation';
import { centralErrorHandler } from '../../server/src/middleware/error-handler';

import { resolveKiminaConfig } from '../../server/src/config/kimina-config';
import { KiminaClientProxy } from '../../server/src/services/kimina-client-proxy';
import { SessionManager, resolveSessionStoreRoot } from '../../server/src/services/session-manager';
import { WorkspaceStore } from '../../server/src/services/collaboration/workspace-store';
import { WorkspaceLedgerService } from '../../server/src/services/collaboration/workspace-ledger-service';
import { WorkspaceMilestoneService } from '../../server/src/services/collaboration/workspace-milestone-service';
import { LeanArchitectBridge } from '../../server/src/services/blueprint/leanarchitect-bridge';
import { LeanLspMcpClient } from '../../server/src/services/mcp/lean-lsp-mcp-client';
import { BlueprintRelay } from '../../server/src/services/collaboration/blueprint-relay';
import { ProofCoordinator } from '../../server/src/services/proof/proof-coordinator';
import { AxleAdvancedService } from '../../server/src/services/proof/axle-advanced';
import { BlueprintSyncService } from '../../server/src/services/proof/blueprint-sync';
import {
  CANONICAL_VERIFICATION_PROTOCOL,
  STANDARD_AXIOM_POLICY,
  adjudicateHybridConsensus,
  auditAxioms,
} from '../../server/src/services/verification/hybrid-adjudicator';
import {
  buildCanonicalProvenancePayload,
  PROVENANCE_ISSUER,
  PROVENANCE_SCHEMA_VERSION,
} from '../../server/src/services/verification/server-provenance';

import { proposalLoop } from '../../src/services/proof/proposal-loop/proposal-loop';
import { featureFlagRegistry } from '../../shared/flags/feature-flag-registry';
import { paperproofClient } from '../../src/services/femev/paperproof-http-client';
import { lp2Adapter } from '../../src/services/translation/lp2-adapter';
import { translationFidelityGate } from '../../src/services/translation/fidelity-gate';
import { BridgeError } from '../../shared/errors/bridge-error';
import { archiveService } from '../../src/services/files/archive-service';
import { previewService } from '../../src/services/files/preview-service';
import { trashService } from '../../src/services/files/trash-service';
import { workspaceArchiveService } from '../../server/src/services/workspace/workspace-archive-service';
import { leanProbeClient } from '../../server/src/services/autocorrect/leanprobe-client';
import { leanstralRepairService } from '../../server/src/services/autocorrect/leanstral-repair';
import { axleRepairService } from '../../server/src/services/autocorrect/axle-repair';
import { veriphyClient } from '../../server/src/services/autocorrect/veriphy-client';
import { mcpExternalSearchRateLimiter } from '../../server/src/services/mcp/mcp-rate-limiter';

describe('Backend Wave 6 Gap Closure', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('covers proposal-loop, femev, translation & kimina-config branches', async () => {
    const app = express();
    app.use(express.json());
    app.use('/api/v1/proposal-loop', proposalLoopRouter);
    app.use('/api/v1/femev', createFemevRouter());
    app.use('/api/v1/translation', translationRouter);
    app.use(centralErrorHandler);

    // proposal-loop catch 500 (Error & non-Error)
    vi.spyOn(proposalLoop, 'run')
      .mockRejectedValueOnce(new Error('loop exploded'))
      .mockRejectedValueOnce('raw loop failure');
    expect((await request(app).post('/api/v1/proposal-loop').send({ declarationId: 'd1', goal: '1=1' })).status).toBe(500);
    expect((await request(app).post('/api/v1/proposal-loop').send({ declarationId: 'd2', goal: '1=1' })).status).toBe(500);

    // proposal-loop SSE /events/:declarationId with timer heartbeat & close
    vi.useFakeTimers({ shouldAdvanceTime: false });
    await new Promise<void>((resolve) => {
      const server = http.createServer(app);
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address() as { port: number };
        const req = http.get(`http://127.0.0.1:${addr.port}/api/v1/proposal-loop/events/thm-sse`, (res) => {
          let buf = '';
          res.on('data', (chunk: Buffer) => {
            buf += chunk.toString('utf8');
            if (buf.includes('LOOP_INIT') && !buf.includes('HEARTBEAT')) {
              vi.advanceTimersByTime(10005);
            }
            if (buf.includes('HEARTBEAT')) {
              req.destroy();
              server.close(() => resolve());
            }
          });
        });
        req.on('error', () => {
          // ignore abort on destroy
        });
      });
    });
    vi.useRealTimers();

    // femev: ENABLE_PAPERPROOF true -> success, BridgeError, Error, non-Error + empty body
    vi.spyOn(featureFlagRegistry, 'isEnabled').mockReturnValue(true);
    vi.spyOn(paperproofClient, 'generateProofTree')
      .mockResolvedValueOnce({ nodes: [], edges: [] } as never)
      .mockRejectedValueOnce(new BridgeError('FEATURE_DISABLED', 'c-fe'))
      .mockRejectedValueOnce(new Error('pp fail'))
      .mockRejectedValueOnce('raw pp fail');
    expect((await request(app).post('/api/v1/femev/thm-1/paperproof').send()).status).toBe(200);
    expect((await request(app).post('/api/v1/femev/thm-1/paperproof').send({ leanCode: 'theorem a : True := by trivial' })).status).toBe(503);
    expect((await request(app).post('/api/v1/femev/thm-1/paperproof').send({ leanCode: 'x' })).status).toBe(503);
    expect((await request(app).post('/api/v1/femev/thm-1/paperproof').send({ leanCode: 'x' })).status).toBe(503);

    // translation: fidelity-check 500 Error/string + /lp2 lean2py + error with httpStatus/code/non-Error
    vi.spyOn(translationFidelityGate, 'check')
      .mockRejectedValueOnce(new Error('gate boom'))
      .mockRejectedValueOnce('raw gate err');
    expect((await request(app).post('/api/v1/translation/fidelity-check').send({ direction: 'py2lean', source: 'x', target: 'y' })).status).toBe(500);
    expect((await request(app).post('/api/v1/translation/fidelity-check').send({ direction: 'py2lean', source: 'x', target: 'y' })).status).toBe(500);

    vi.spyOn(lp2Adapter, 'isEnabled').mockReturnValue(true);
    vi.spyOn(lp2Adapter, 'leanToPy')
      .mockResolvedValueOnce({ code: 'def f(): pass' } as never)
      .mockRejectedValueOnce({ httpStatus: 422, code: 'UNTRANSLATABLE_NODE', message: 'bad node' })
      .mockRejectedValueOnce('raw string err');
    expect((await request(app).post('/api/v1/translation/lp2').send({ direction: 'lean2py', source: 'def x := 1' })).status).toBe(200);
    expect((await request(app).post('/api/v1/translation/lp2').send({ direction: 'lean2py', source: 'def x := 1' })).status).toBe(422);
    expect((await request(app).post('/api/v1/translation/lp2').send({ direction: 'lean2py', source: 'def x := 1' })).status).toBe(500);

    // kimina-config edge cases
    expect(() => resolveKiminaConfig({ NODE_ENV: 'production', KIMINA_URL: 'http://k:8000' })).not.toThrow();
    expect(() => resolveKiminaConfig({ KIMINA_MODE: 'bad-mode' as never })).toThrow(/Invalid KIMINA_MODE/);
    expect(() => resolveKiminaConfig({ NODE_ENV: 'production', KIMINA_MODE: 'simulator' })).toThrow(/CRITICAL SECURITY VIOLATION/);
    expect(() => resolveKiminaConfig({ KIMINA_MODE: 'auto', KIMINA_TIMEOUT_MS: '0' })).toThrow(/Invalid KIMINA_TIMEOUT_MS/);
    expect(resolveKiminaConfig({ KIMINA_MODE: 'real' })).toMatchObject({ mode: 'real', baseUrl: 'http://localhost:8000' });
    expect(resolveKiminaConfig({ KIMINA_MODE: 'simulator', KIMINA_AUTH_TOKEN: '  tok  ' })).toMatchObject({ mode: 'simulator', authToken: 'tok' });
    expect(resolveKiminaConfig({ KIMINA_MODE: 'auto' })).toMatchObject({ mode: 'auto', baseUrl: 'http://localhost:8000' });
  });

  it('covers workspaces, autocorrect, files, workspace archive, github-auth & automation routes', async () => {
    const mockOrchestrator = {
      executeConsensus: async (params: { verificationReq: { requestId: string } }) => ({
        protocolVersion: 'polyglot.verification.v1' as const,
        requestId: params.verificationReq.requestId,
        verdict: 'confirmed_valid' as const,
        verified: true,
        comparable: true,
        badge: 'Verified by Lean 4 Kernel Consensus',
        reason: 'Mock dual-engine consensus confirmed',
        axiomAuditStatus: 'passed' as const,
        seal: 'SEAL_KERNEL_VERIFIED_TIER5' as const,
        engines: { kimina: { engine: 'kimina', outcome: 'accepted' }, lake: { engine: 'lake', outcome: 'accepted' } },
      }),
    };
    const store = new WorkspaceStore({ orchestrator: mockOrchestrator as never });
    store.createWorkspace({
      id: 'ws-w6',
      name: 'W6',
      description: '',
      nodes: [
        {
          id: 'n1',
          name: 'thm1',
          kind: 'theorem',
          language: 'lean4',
          filePath: 'Main.lean',
          lineRange: { start: 1, end: 3 },
          signature: 'theorem thm1 : True',
          status: 'unproven',
          code: 'theorem thm1 : True := by trivial',
          contentHash: 'sha256:aaa',
          complexityWeight: 5,
          layer: 1,
        },
        {
          id: 'n2',
          name: 'thm2',
          kind: 'theorem',
          language: 'lean4',
          filePath: 'Main.lean',
          lineRange: { start: 5, end: 6 },
          signature: 'theorem thm2 : True',
          status: 'unproven',
          code: 'theorem thm2 : True := sorry',
          contentHash: 'sha256:bbb',
          complexityWeight: 5,
          layer: 1,
        },
      ],
    });

    const app = express();
    app.use(express.json());
    app.use('/api/v1/workspaces', createWorkspacesRouter(store));
    app.use('/api/v1/autocorrect', createAutoCorrectRouter());
    app.use('/api/v1/files', createFilesRouter());
    app.use('/api/v1/workspace', createWorkspaceArchiveRouter());
    app.use('/api/v1/auth/github', createGitHubAuthRouter());
    app.use('/api/v1/automation', createAutomationRouter());
    app.post('/api/v1/projects/:id/export-bundle', exportProjectBundleHandler);
    app.use(centralErrorHandler);

    // workspaces happy & error paths
    expect((await request(app).post('/api/v1/workspaces').send({ id: 'ws-2', name: 'N2', toolchain: 'v4.35.0' })).status).toBe(201);
    expect((await request(app).post('/api/v1/workspaces/ws-w6/blueprint/claim').send({ nodeId: 'n1', userId: 'u1', userName: 'Alice', userColor: '#111', notes: 'on it' })).status).toBe(200);
    expect((await request(app).post('/api/v1/workspaces/ws-w6/blueprint/claim').send({ nodeId: 'n1', userId: 'u2', userName: 'Bob' })).status).toBe(409);
    expect((await request(app).post('/api/v1/workspaces/ws-w6/blueprint/claim').send({ nodeId: 'missing', userId: 'u2', userName: 'Bob' })).status).toBe(400);
    expect((await request(app).post('/api/v1/workspaces/missing-ws/blueprint/release').send({ nodeId: 'n1', userId: 'u1' })).status).toBe(400);
    expect((await request(app).post('/api/v1/workspaces/ws-w6/blueprint/release').send({ nodeId: 'n1', userId: 'u1' })).status).toBe(200);
    expect((await request(app).post('/api/v1/workspaces/ws-w6/blueprint/verify').send({ nodeId: 'n2' })).status).toBe(422);
    expect((await request(app).post('/api/v1/workspaces/ws-w6/blueprint/verify').send({ nodeId: 'missing' })).status).toBe(400);
    expect((await request(app).post('/api/v1/workspaces/ws-w6/blueprint/verify').send({ nodeId: 'n1', userId: 'u1', userName: 'Alice' })).status).toBe(200);
    expect((await request(app).get('/api/v1/workspaces/missing/ledger')).status).toBe(404);
    expect((await request(app).get('/api/v1/workspaces/ws-w6/ledger')).status).toBe(200);
    expect((await request(app).post('/api/v1/workspaces/ws-w6/ledger').send({})).status).toBe(400);
    expect((await request(app).post('/api/v1/workspaces/missing/ledger').send({ author: { id: 'u1', name: 'A', role: 'human' }, type: 'comment' })).status).toBe(404);
    expect((await request(app).post('/api/v1/workspaces/ws-w6/ledger').send({ author: { id: 'u1', name: 'A', role: 'human' }, type: 'comment' })).status).toBe(201);

    // workspaces catch 500 blocks
    vi.spyOn(store, 'listWorkspaces').mockImplementationOnce(() => { throw new Error('list fail'); });
    expect((await request(app).get('/api/v1/workspaces')).status).toBe(500);
    vi.spyOn(store, 'createWorkspace').mockImplementationOnce(() => { throw new Error('create fail'); });
    expect((await request(app).post('/api/v1/workspaces').send({ id: 'x', name: 'y' })).status).toBe(500);
    vi.spyOn(store, 'getWorkspace').mockImplementationOnce(() => { throw 'get fail'; });
    expect((await request(app).get('/api/v1/workspaces/x')).status).toBe(500);
    vi.spyOn(store, 'getWorkspace').mockImplementationOnce(() => { throw new Error('bp fail'); });
    expect((await request(app).get('/api/v1/workspaces/x/blueprint')).status).toBe(500);
    vi.spyOn(store, 'claimNode').mockImplementationOnce(() => { throw new Error('claim fail'); });
    expect((await request(app).post('/api/v1/workspaces/ws-w6/blueprint/claim').send({ nodeId: 'n1', userId: 'u', userName: 'U' })).status).toBe(500);
    vi.spyOn(store, 'releaseNode').mockImplementationOnce(() => { throw new Error('rel fail'); });
    expect((await request(app).post('/api/v1/workspaces/ws-w6/blueprint/release').send({ nodeId: 'n1', userId: 'u' })).status).toBe(500);
    vi.spyOn(store, 'verifyNode').mockImplementationOnce(() => { throw new Error('ver fail'); });
    expect((await request(app).post('/api/v1/workspaces/ws-w6/blueprint/verify').send({ nodeId: 'n1' })).status).toBe(500);
    vi.spyOn(store, 'getWorkspace').mockImplementationOnce(() => { throw new Error('led get fail'); });
    expect((await request(app).get('/api/v1/workspaces/x/ledger')).status).toBe(500);
    vi.spyOn(store, 'appendLedgerEntry').mockImplementationOnce(() => { throw new Error('led post fail'); });
    expect((await request(app).post('/api/v1/workspaces/x/ledger').send({ author: 'u', type: 't' })).status).toBe(500);

    // autocorrect levels & error paths
    vi.spyOn(leanProbeClient, 'isAvailable').mockResolvedValueOnce(true);
    vi.spyOn(leanstralRepairService, 'isAvailable').mockResolvedValueOnce(true);
    vi.spyOn(axleRepairService, 'isConfigured').mockReturnValueOnce(true);
    vi.spyOn(veriphyClient, 'isAvailable').mockReturnValueOnce(true);
    const levelsRes = await request(app).get('/api/v1/autocorrect/levels');
    expect(levelsRes.status).toBe(200);
    expect(levelsRes.body.levels[1].status).toBe('available');

    vi.spyOn(leanProbeClient, 'repairLoop')
      .mockRejectedValueOnce(Object.assign(new Error('offline'), { code: 'LEANPROBE_UNAVAILABLE' }))
      .mockRejectedValueOnce(new Error('l2 generic'));
    expect((await request(app).post('/api/v1/autocorrect/feedback-loop').send({ code: 'x' })).status).toBe(503);
    expect((await request(app).post('/api/v1/autocorrect/feedback-loop').send({ code: 'x' })).status).toBe(500);

    vi.spyOn(leanstralRepairService, 'repairProof').mockRejectedValueOnce(new Error('l3 boom'));
    expect((await request(app).post('/api/v1/autocorrect/specialized').send({ brokenProof: 'sorry' })).status).toBe(503);

    vi.spyOn(axleRepairService, 'repairProofCloud')
      .mockResolvedValueOnce({ rateLimited: true, error: 'slow down', retryAfterSeconds: 45 } as never)
      .mockResolvedValueOnce({ success: true } as never)
      .mockRejectedValueOnce(Object.assign(new Error('consent'), { code: 'CONSENT_REQUIRED' }))
      .mockRejectedValueOnce(new Error('axle 502'));
    expect((await request(app).post('/api/v1/autocorrect/cloud').send({ brokenProof: 'sorry' })).status).toBe(429);
    expect((await request(app).post('/api/v1/autocorrect/cloud').send({ brokenProof: 'sorry', consentGiven: true })).status).toBe(200);
    expect((await request(app).post('/api/v1/autocorrect/cloud').send({ brokenProof: 'sorry' })).status).toBe(403);
    expect((await request(app).post('/api/v1/autocorrect/cloud').send({ brokenProof: 'sorry' })).status).toBe(502);

    vi.spyOn(veriphyClient, 'certifyAlgebraicGoal')
      .mockRejectedValueOnce(Object.assign(new Error('no sage'), { code: 'SAGE_UNAVAILABLE' }))
      .mockRejectedValueOnce(new Error('sage internal'));
    expect((await request(app).post('/api/v1/autocorrect/certified-cas').send({ goal: 'x=x' })).status).toBe(503);
    expect((await request(app).post('/api/v1/autocorrect/certified-cas').send({ goal: 'x=x' })).status).toBe(500);

    // files routes error branches (BridgeError & generic 500/404)
    vi.spyOn(archiveService, 'createArchive')
      .mockImplementationOnce(() => { throw new BridgeError('FEATURE_DISABLED', 'c1'); })
      .mockImplementationOnce(() => { throw new Error('zip fail'); });
    expect((await request(app).post('/api/v1/files/archive').send({ files: [{ path: 'a.py', content: '1' }] })).status).toBe(503);
    expect((await request(app).post('/api/v1/files/archive').send({ files: [{ path: 'a.py', content: '1' }] })).status).toBe(500);

    vi.spyOn(previewService, 'previewArchiveBytes').mockImplementationOnce(() => { throw new Error('bad zip'); });
    expect((await request(app).post('/api/v1/files/preview').send({ archiveBase64: 'AAAA' })).status).toBe(400);

    vi.spyOn(archiveService, 'extractArchive')
      .mockImplementationOnce(() => { throw new BridgeError('FEATURE_DISABLED', 'c2'); })
      .mockImplementationOnce(() => { throw new Error('extract fail'); });
    expect((await request(app).post('/api/v1/files/extract').send({ archiveBase64: 'AAAA' })).status).toBe(503);
    expect((await request(app).post('/api/v1/files/extract').send({ archiveBase64: 'AAAA' })).status).toBe(500);

    vi.spyOn(trashService, 'restoreFromTrash').mockImplementationOnce(() => { throw new BridgeError('FEATURE_DISABLED', 'c3'); });
    expect((await request(app).post('/api/v1/files/a.py/restore')).status).toBe(503);

    vi.spyOn(trashService, 'moveToTrash')
      .mockImplementationOnce(() => { throw new BridgeError('FEATURE_DISABLED', 'c4'); })
      .mockImplementationOnce(() => { throw new Error('trash fail'); });
    expect((await request(app).delete('/api/v1/files/a.py').send({ content: 'x' })).status).toBe(503);
    expect((await request(app).delete('/api/v1/files/a.py').send({ content: 'x' })).status).toBe(500);

    // workspace archive disabled + error branches + restore conflict/path
    const flagSpy = vi.spyOn(featureFlagRegistry, 'isEnabled');
    flagSpy.mockReturnValue(false);
    expect((await request(app).post('/api/v1/workspace/export').send({ workspaceId: 'w1' })).status).toBe(404);
    expect((await request(app).post('/api/v1/workspace/inspect').send({ archiveBase64: 'AA==' })).status).toBe(404);
    expect((await request(app).post('/api/v1/workspace/restore').send({ archiveBase64: 'AA==' })).status).toBe(404);

    flagSpy.mockReturnValue(true);
    const expRes = await request(app).post('/api/v1/workspace/export').send({ workspaceId: 'w6_arch' });
    expect(expRes.status).toBe(200);
    const savedArchPath = expRes.body.archivePath as string;
    const archB64 = fs.readFileSync(savedArchPath).toString('base64');

    expect((await request(app).post('/api/v1/workspace/inspect').send({ archiveBase64: archB64 })).status).toBe(200);
    expect((await request(app).post('/api/v1/workspace/inspect').send({ archivePath: '/tmp/polyglot-archives/missing.polyglot' })).status).toBe(404);
    expect((await request(app).post('/api/v1/workspace/inspect').send({ archivePath: '/etc/passwd' })).status).toBe(403);

    vi.spyOn(workspaceArchiveService, 'inspectArchive')
      .mockReturnValueOnce({ valid: false, errors: ['Schema version newer than supported'], manifest: null } as never)
      .mockReturnValueOnce({ valid: false, errors: ['Checksum mismatch for Main.lean'], manifest: null } as never)
      .mockReturnValueOnce({ valid: false, errors: ['Corrupt archive'], manifest: null } as never);
    expect((await request(app).post('/api/v1/workspace/inspect').send({ archiveBase64: archB64 })).status).toBe(422);
    expect((await request(app).post('/api/v1/workspace/inspect').send({ archiveBase64: archB64 })).status).toBe(422);
    expect((await request(app).post('/api/v1/workspace/inspect').send({ archiveBase64: archB64 })).status).toBe(400);

    expect((await request(app).post('/api/v1/workspace/restore').send({ archivePath: savedArchPath, targetWorkspaceId: 'w6-restored', dryRun: true, conflictPolicy: 'overwrite' })).status).toBe(200);
    expect((await request(app).post('/api/v1/workspace/restore').send({ archivePath: '/tmp/polyglot-archives/missing.polyglot' })).status).toBe(404);
    expect((await request(app).post('/api/v1/workspace/restore').send({ archiveBase64: archB64, conflictPolicy: 'skip', dryRun: false })).status).toBe(200);

    // cleanup exported temp archive file
    fs.rmSync(savedArchPath, { force: true });

    // github-auth error/network/missing clientId branches
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(new Response(JSON.stringify({ error: 'bad_client', error_description: 'nope' }), { status: 400 }))
        .mockRejectedValueOnce(new Error('net err'))
        .mockResolvedValueOnce(new Response(JSON.stringify({ access_token: 'ghu_ok' }), { status: 200 }))
        .mockRejectedValueOnce(new Error('token net err')),
    );
    expect((await request(app).post('/api/v1/auth/github/device/code').send({ clientId: 'cid1234' })).status).toBe(400);
    expect((await request(app).post('/api/v1/auth/github/device/code').send({ clientId: 'cid1234' })).status).toBe(500);
    expect((await request(app).post('/api/v1/auth/github/device/token').send({ deviceCode: 'dc-1' })).status).toBe(400);
    expect((await request(app).post('/api/v1/auth/github/device/token').send({ clientId: 'cid1234', deviceCode: 'dc-1' })).status).toBe(200);
    expect((await request(app).post('/api/v1/auth/github/device/token').send({ clientId: 'cid1234', deviceCode: 'dc-1' })).status).toBe(500);

    // automation routes error/validation branches
    expect((await request(app).post('/api/v1/projects/p1/export-bundle').send({ files: 'not-record' })).status).toBe(400);
    expect((await request(app).post('/api/v1/automation/archive').send({ files: 'bad' })).status).toBe(400);
    expect((await request(app).post('/api/v1/automation/scaffold').send({ templateId: '' })).status).toBe(400);
    expect((await request(app).post('/api/v1/automation/scaffold').send({ templateId: 'nonexistent-tpl' })).status).toBe(404);
    expect((await request(app).post('/api/v1/automation/scheduled/nightly-proof-check/enable')).status).toBe(200);
    expect((await request(app).post('/api/v1/automation/scheduled/nightly-proof-check/disable')).status).toBe(200);
  });

  it('covers proof-automation speculative timeout/unavailable/error & paperproof branches', async () => {
    const coord = new ProofCoordinator();
    const axle = new AxleAdvancedService();
    const sync = new BlueprintSyncService();
    const wsStore = new WorkspaceStore();
    const app = express();
    app.use(express.json());
    app.use('/api/v1/proof', createProofAutomationRouter(coord, axle, sync, wsStore));
    app.use(centralErrorHandler);

    vi.spyOn(featureFlagRegistry, 'isEnabled').mockReturnValue(true);
    const { defaultLeanBeamClient } = await import('../../src/services/mcp/lean-beam-client');
    vi.spyOn(defaultLeanBeamClient, 'runAt')
      .mockResolvedValueOnce({ valid: true, goalsBefore: ['True'], goalsAfter: [], errors: [], durationMs: 3 })
      .mockRejectedValueOnce(Object.assign(new Error('bad toolchain'), { code: 'LEAN_BEAM_TOOLCHAIN_UNSUPPORTED' }))
      .mockRejectedValueOnce(Object.assign(new Error('offline'), { code: 'LEAN_BEAM_UNAVAILABLE' }))
      .mockRejectedValueOnce(new Error('random probe err'))
      // speculative candidates
      .mockResolvedValueOnce({ valid: true, goalsBefore: [], goalsAfter: [], errors: [], durationMs: 2 })
      .mockRejectedValueOnce(Object.assign(new Error('aborted'), { name: 'AbortError' }))
      // all unavailable -> 503
      .mockRejectedValueOnce(Object.assign(new Error('beam down'), { code: 'LEAN_BEAM_UNAVAILABLE' }))
      // toolchain unsupported in speculative -> 422
      .mockRejectedValueOnce(Object.assign(new Error('unsupported tc'), { code: 'LEAN_BEAM_TOOLCHAIN_UNSUPPORTED' }));

    expect((await request(app).post('/api/v1/proof/probe').send({ text: 'rfl', workspace: 'ws', toolchain: 'v4.34.0' })).status).toBe(200);
    expect((await request(app).post('/api/v1/proof/probe').send({ text: 'rfl' })).status).toBe(422);
    expect((await request(app).post('/api/v1/proof/probe').send({ text: 'rfl' })).status).toBe(503);
    expect((await request(app).post('/api/v1/proof/probe').send({ text: 'rfl' })).status).toBe(500);

    expect((await request(app).post('/api/v1/proof/speculative').send({ tactics: ['rfl', 'omega'], workspace: 'ws', toolchain: 'v4.34.0', timeoutMs: 200 })).status).toBe(200);
    expect((await request(app).post('/api/v1/proof/speculative').send({ text: 'rfl' })).status).toBe(503);
    expect((await request(app).post('/api/v1/proof/speculative').send({ text: 'rfl' })).status).toBe(422);

    // /paperproof production disabled & failure
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('ENABLE_PAPERPROOF_PLAYBACK', 'false');
    expect((await request(app).post('/api/v1/proof/paperproof').send({})).status).toBe(503);
    vi.unstubAllEnvs();
    const { defaultPaperproofClient } = await import('../../src/services/mcp/paperproof-mcp-client');
    vi.spyOn(defaultPaperproofClient, 'callTool')
      .mockResolvedValueOnce({ success: false, toolName: 'lean_proof_steps', error: 'no steps', durationMs: 1 })
      .mockResolvedValueOnce({ success: true, toolName: 'lean_proof_steps', data: { steps: [] }, durationMs: 1 })
      .mockRejectedValueOnce(new Error('pp crash'));
    expect((await request(app).post('/api/v1/proof/paperproof').send({ action: 'steps', theoremName: 't1' })).status).toBe(400);
    expect((await request(app).post('/api/v1/proof/paperproof').send({ action: 'steps' })).status).toBe(200);
    expect((await request(app).post('/api/v1/proof/paperproof').send({})).status).toBe(500);
  });

  it('covers MilestoneService, LeanArchitectBridge, LeanLspMcpClient, BlueprintRelay, SessionManager, Kimina & HybridAdjudicator branches', async () => {
    // 1. WorkspaceMilestoneService
    const ledger = new WorkspaceLedgerService();
    const milestoneFailClosed = new WorkspaceMilestoneService(ledger);
    expect((await milestoneFailClosed.verifyNode(undefined, 'n1')).result.code).toBe('WORKSPACE_NOT_FOUND');
    const fakeWs = {
      id: 'ws-m',
      name: 'M',
      description: '',
      toolchain: 'v4.34.0',
      nodes: [
        {
          id: 'n1',
          name: 'n1',
          kind: 'theorem' as const,
          language: 'lean4' as const,
          filePath: 'M.lean',
          lineRange: { start: 1, end: 2 },
          signature: 'theorem n1 : True',
          status: 'unproven' as const,
          code: '',
          contentHash: 'h',
          complexityWeight: 5,
          layer: 1,
          claim: { userId: 'u-claim', userName: 'Claimer', agentType: 'human' as const, claimedAt: Date.now() },
        },
        {
          id: 'n2',
          name: 'n2',
          kind: 'theorem' as const,
          language: 'lean4' as const,
          filePath: 'M.lean',
          lineRange: { start: 3, end: 4 },
          signature: 's',
          status: 'empirically_validated' as const,
          code: 'x',
          contentHash: 'h2',
          complexityWeight: 5,
          layer: 1,
        },
      ],
      edges: [],
      ledger: [],
      roadmap: [{ id: 'r1', title: 'R1', targetNodeIds: ['n1', 'n2'], completed: false }],
      budget: { totalComplexityWeight: 10, proofsCompleted: 0, estimatedApiCostUsd: 0, hybridComplexityScore: 0 },
      createdAt: 1,
      updatedAt: 1,
    };
    expect((await milestoneFailClosed.verifyNode(fakeWs, 'missing')).result.code).toBe('NODE_NOT_FOUND');
    expect((await milestoneFailClosed.verifyNode(fakeWs, 'n1')).result.message).toMatch(/empty/);
    expect((await milestoneFailClosed.verifyNode(fakeWs, 'n1', 'not a decl')).result.code).toBe('ENGINE_UNAVAILABLE');
    expect((await milestoneFailClosed.verifyNode(fakeWs, 'n1', 'theorem n1 : True := by sorry')).result.code).toBe('HAS_SORRY');

    const mockConsensus = {
      executeConsensus: async (params: { verificationReq: { requestId: string } }) => ({
        protocolVersion: 'polyglot.verification.v1' as const,
        requestId: params.verificationReq.requestId,
        verdict: 'confirmed_valid' as const,
        verified: true,
        comparable: true,
        badge: 'Verified by Lean 4 Kernel Consensus',
        reason: 'Mock consensus confirmed',
        axiomAuditStatus: 'passed' as const,
        seal: 'SEAL_KERNEL_VERIFIED_TIER5' as const,
        engines: { kimina: { engine: 'kimina', outcome: 'accepted' }, lake: { engine: 'lake', outcome: 'accepted' } },
      }),
    };
    const milestone = new WorkspaceMilestoneService(ledger, mockConsensus as never);
    const okVer = await milestone.verifyNode(fakeWs, 'n1', 'theorem n1 : True := by rfl');
    expect(okVer.result.success).toBe(true);
    expect(okVer.updatedWs?.roadmap[0]?.completed).toBe(true);

    // 2. LeanArchitectBridge
    const bridge = new LeanArchitectBridge();
    const extracted = await bridge.extractBlueprintFromLean(
      '@[blueprint]\ntheorem p_thm (hp : Nat.Prime 2) (hc : Continuous id) : True := by trivial',
    );
    expect(extracted.items[0]?.dependencies).toEqual(['Nat.Prime', 'Continuous']);
    const fallbackExt = await bridge.extractBlueprintFromLean('lemma simple_lem : True := by trivial');
    expect(fallbackExt.totalExtracted).toBe(1);
    const dag1 = bridge.syncWithBlueprintDag({ nodes: [], edges: [] }, extracted.items);
    const dag2 = bridge.syncWithBlueprintDag(dag1, extracted.items);
    expect(dag2.nodes.length).toBe(dag1.nodes.length);
    bridge.setAvailable(false);
    await expect(bridge.extractBlueprintFromLean('theorem a : True := by rfl')).rejects.toThrow(/LEANARCHITECT_UNAVAILABLE/);

    // 3. LeanLspMcpClient
    const lsp = new LeanLspMcpClient({ transport: 'stdio', command: 'echo', projectPath: '.' });
    vi.spyOn(mcpExternalSearchRateLimiter, 'checkLimit').mockReturnValueOnce({ allowed: false, retryAfterMs: 1234 } as never);
    const rateRes = await lsp.callTool({ toolName: 'lean_leansearch', arguments: { query: 'add_comm' } });
    expect(rateRes.rateLimited).toBe(true);

    const badGoal = await lsp.callTool({ toolName: 'lean_goal', arguments: { goal: 'import Std; evil\n\u0000' } });
    expect(badGoal.success).toBe(false);
    const badCode = await lsp.callTool({ toolName: 'lean_verify_kernel', arguments: { code: 'import evil\u0000' } });
    expect(badCode.success).toBe(false);
    const sorryVerify = await lsp.callTool({ toolName: 'lean_verify_kernel', arguments: { code: 'theorem x : True := sorry' } });
    expect(sorryVerify.success).toBe(false);
    const okVerify = await lsp.callTool({ toolName: 'lean_verify_kernel', arguments: { code: 'theorem ok : 1 = 1 := by rfl' } });
    expect(okVerify.success).toBe(true);

    // 4. BlueprintRelay edge cases & heartbeat
    const relayStore = new WorkspaceStore({ orchestrator: mockConsensus as never });
    relayStore.createWorkspace({
      id: 'ws-rel',
      name: 'Rel',
      description: '',
      nodes: [
        {
          id: 'nr1',
          name: 'nr1',
          kind: 'theorem',
          language: 'lean4',
          filePath: 'Main.lean',
          lineRange: { start: 1, end: 2 },
          signature: 'theorem nr1 : True',
          status: 'unproven',
          code: 'theorem nr1 : True := by rfl',
          contentHash: 'h',
          complexityWeight: 1,
          layer: 1,
        },
      ],
    });
    const srv = http.createServer();
    new BlueprintRelay(srv, relayStore);
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
    const port = (srv.address() as { port: number }).port;
    const wsClient = new WebSocket(`ws://127.0.0.1:${port}/ws/collaboration`);
    const inbox: Array<Record<string, unknown>> = [];
    wsClient.on('message', (d) => inbox.push(JSON.parse(d.toString())));
    await new Promise<void>((r) => wsClient.on('open', () => r()));

    const waitType = async (t: string): Promise<Record<string, unknown>> => {
      const deadline = Date.now() + 2000;
      while (Date.now() < deadline) {
        const hit = inbox.find((m) => m.type === t);
        if (hit) return hit;
        await new Promise((r) => setTimeout(r, 15));
      }
      throw new Error(`Timed out waiting for ${t}`);
    };

    wsClient.send(JSON.stringify({ type: 'cursor_move', workspaceId: 'ws-rel', payload: {} })); // unjoined no-op
    wsClient.send(JSON.stringify({ type: 'join_workspace', workspaceId: 'ws-rel', payload: {} }));
    await waitType('workspace_snapshot');
    wsClient.send(JSON.stringify({ type: 'cursor_move', workspaceId: 'ws-rel', payload: { activeNodeId: 'nr1' } }));
    wsClient.send(JSON.stringify({ type: 'chat_message', workspaceId: 'ws-rel', payload: { text: '   ' } }));
    wsClient.send(JSON.stringify({ type: 'chat_message', workspaceId: 'ws-rel', payload: { text: 'hello team', nodeId: 'nr1' } }));
    await waitType('chat_message');
    wsClient.send(JSON.stringify({ type: 'verify_node', workspaceId: 'ws-rel', payload: { nodeId: 'nr1' } }));
    await waitType('node_verified');
    wsClient.send(JSON.stringify({ type: 'verify_node', workspaceId: 'ws-rel', payload: { nodeId: 'missing' } }));
    await waitType('verification_failed');
    wsClient.send(JSON.stringify({ type: 'sync_ledger', workspaceId: 'ws-rel', payload: { sinceSeq: 0 } }));
    await waitType('ledger_sync_result');
    wsClient.send(JSON.stringify({ type: 'unknown_cmd', workspaceId: 'ws-rel', payload: {} }));
    await waitType('warning');

    wsClient.close();
    await new Promise((r) => setTimeout(r, 50));
    srv.close();

    // 5. SessionManager edge cases
    const tmpSessions = fs.mkdtempSync(path.join(os.tmpdir(), 'polyglot-sess-'));
    expect(resolveSessionStoreRoot({ SESSION_STORE_ROOT: tmpSessions })).toBe(path.resolve(tmpSessions));
    const sm = new SessionManager(tmpSessions);
    await sm.init();
    expect(() => sm.getSessionPath('not-a-uuid')).toThrow(/Invalid session ID format/);
    const uuid1 = '11111111-1111-4111-8111-111111111111';
    const uuid2 = '22222222-2222-4222-8222-222222222222';
    const m1 = await sm.createOrTouchSession(uuid1, false);
    m1.lastAccessedAt = Date.now() - 1000 * 60 * 60 * 100; // expired 100h ago
    await sm.createOrTouchSession(uuid1, true); // exercise pinned=true on touch
    await sm.createOrTouchSession(uuid2, false);
    sm.getSessionMeta(uuid2)!.lastAccessedAt = Date.now() - 1000 * 60 * 60 * 100;
    expect(await sm.checkQuota(uuid1, 1024 * 1024 * 1024 * 20)).toBe(false); // aggregate > 10GB
    const pruned = await sm.cleanupExpiredSessions();
    expect(pruned).toBe(1);
    sm.destroy();
    fs.rmSync(tmpSessions, { recursive: true, force: true });

    // 6. KiminaClientProxy + HybridAdjudicator comparability edge branches
    const kProxy = new KiminaClientProxy({ mode: 'real', baseUrl: 'http://127.0.0.1:9999', timeoutMs: 200, authToken: 'secret' });
    vi.stubGlobal('fetch', vi.fn().mockRejectedValueOnce(new Error('down')));
    expect(await kProxy.checkReady()).toBe(false);

    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              results: [{ custom_id: 'wrong-1', error: null }, { custom_id: 'wrong-2', error: null }],
            }),
            { status: 200 },
          ),
        ),
    );
    await expect(kProxy.verify('theorem a : True := by rfl', 200)).rejects.toThrow();

    const sourceCode = 'theorem a : True := by rfl';
    const digest = crypto.createHash('sha256').update(sourceCode).digest('hex');
    const otherDigest = 'b'.repeat(64);
    const baseReq = {
      protocolVersion: CANONICAL_VERIFICATION_PROTOCOL,
      axiomPolicyId: STANDARD_AXIOM_POLICY,
      requestId: 'req-adj-1',
      source: sourceCode,
      sourceDigest: digest,
      contextDigest: 'ctx-1',
      targetIds: ['a', 'b'],
      environment: {
        leanToolchain: 'v4.34.0',
        manifestDigest: 'man-1',
        kiminaImageDigest: 'kim-img',
        lakeRunnerImageDigest: 'lake-img',
      },
    };
    const provSecret = 'test-prov-secret-0123456789abcdef0123456789';
    const provOpts = { keyRing: { active: { keyId: 'primary-v1', secret: provSecret } } };
    const mkEng = (engine: 'kimina' | 'lake', overrides: Record<string, unknown> = {}) => {
      const base = {
        engine,
        contractVersion: CANONICAL_VERIFICATION_PROTOCOL,
        outcome: 'accepted' as const,
        requestId: 'req-adj-1',
        sourceDigest: digest,
        contextDigest: 'ctx-1',
        manifestDigest: 'man-1',
        imageDigest: engine === 'kimina' ? 'kim-img' : 'lake-img',
        targetIds: ['a', 'b'],
        toolchain: 'v4.34.0',
        durationMs: 10,
        exitCode: 0,
        diagnostics: [] as const,
        axiomAudit: { status: 'passed' as const, observedAxioms: [] as const, allowedAxioms: ['propext'] as const },
        error: null,
        ...overrides,
      };
      const now = Date.now();
      const meta = {
        schemaVersion: PROVENANCE_SCHEMA_VERSION,
        provenanceId: `prov-${engine}-${crypto.randomUUID()}`,
        keyId: 'primary-v1',
        issuer: PROVENANCE_ISSUER,
        issuedAt: new Date(now).toISOString(),
        expiresAt: new Date(now + 60_000).toISOString(),
        nonce: crypto.randomBytes(16).toString('hex'),
      };
      const canonical = buildCanonicalProvenancePayload(base, meta);
      const signature = crypto.createHmac('sha256', provSecret).update(canonical).digest('hex');
      return {
        ...base,
        provenance: {
          ...meta,
          signature,
          engine,
          imageDigest: base.imageDigest,
          manifestDigest: base.manifestDigest,
        },
      };
    };

    const cmpMismatch = adjudicateHybridConsensus(
      baseReq,
      mkEng('kimina', { sourceDigest: otherDigest, contextDigest: 'ctx-x', manifestDigest: 'man-x', imageDigest: 'wrong-k', targetIds: ['x'] }),
      mkEng('lake', { toolchain: 'v4.33.0', imageDigest: 'wrong-l' }),
      provOpts,
    );
    expect(cmpMismatch.comparable).toBe(false);
    expect(cmpMismatch.reason).toMatch(/not confirmed/i);

    // Non-zero exit code + rejected consensus + disagreement branches
    const nonZero = adjudicateHybridConsensus(
      baseReq,
      mkEng('kimina', { exitCode: 1 }),
      mkEng('lake'),
      provOpts,
    );
    expect(nonZero.verdict).toBe('unconfirmed');

    const rejected = adjudicateHybridConsensus(
      baseReq,
      mkEng('kimina', { outcome: 'rejected' }),
      mkEng('lake', { outcome: 'rejected' }),
      provOpts,
    );
    expect(rejected.verdict).toBe('confirmed_invalid');

    const disagree = adjudicateHybridConsensus(
      baseReq,
      mkEng('kimina', { outcome: 'accepted' }),
      mkEng('lake', { outcome: 'rejected' }),
      provOpts,
    );
    expect(disagree.verdict).toBe('unconfirmed');

    expect(auditAxioms({ status: 'failed', observedAxioms: [], allowedAxioms: [] }).passed).toBe(false);
  });
});
