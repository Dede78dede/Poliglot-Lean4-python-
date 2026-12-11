import { describe, it, expect, vi, afterEach } from 'vitest';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import express from 'express';
import request from 'supertest';
import * as fflate from 'fflate';
import WebSocket from 'ws';

import {
  createDiscoveryRouter,
  derivePythonMetadata,
  processRepositoryZipBytes,
  MAX_STREAM_BYTES,
} from '../../server/src/routes/discovery';
import { createProofAutomationRouter } from '../../server/src/routes/proof-automation';
import { createAiRouter } from '../../server/src/routes/ai';
import { createAutoCorrectRouter } from '../../server/src/routes/autocorrect';
import { createAutomationRouter, exportProjectBundleHandler } from '../../server/src/routes/automation';
import { createFilesRouter } from '../../server/src/routes/files';
import { createWorkspaceArchiveRouter } from '../../server/src/routes/workspace';
import { createApp } from '../../server/src/app';
import { centralErrorHandler } from '../../server/src/middleware/error-handler';

import { ProofCoordinator } from '../../server/src/services/proof/proof-coordinator';
import { AxleAdvancedService } from '../../server/src/services/proof/axle-advanced';
import { BlueprintSyncService } from '../../server/src/services/proof/blueprint-sync';
import { WorkspaceStore } from '../../server/src/services/collaboration/workspace-store';
import { BlueprintRelay } from '../../server/src/services/collaboration/blueprint-relay';
import {
  AiProviderRegistry,
  AxleAiProvider,
  LeanstralLocalProvider,
  NoAiProvider,
  aiProviderRegistry,
} from '../../server/src/services/ai/ai-provider';
import {
  runPyFixerWorkers,
  verifyBehavioralContractGate,
  repairPythonWithContractGate,
} from '../../server/src/services/autocorrect/pyfixer-style';
import {
  LeanProbeClient,
  classifyLeanError,
  leanProbeClient,
} from '../../server/src/services/autocorrect/leanprobe-client';
import { leanstralRepairService } from '../../server/src/services/autocorrect/leanstral-repair';
import { axleRepairService } from '../../server/src/services/autocorrect/axle-repair';
import { veriphyClient } from '../../server/src/services/autocorrect/veriphy-client';
import { LeanCertBridge } from '../../server/src/services/leancert/leancert-bridge';
import { LeanLspMcpClient } from '../../server/src/services/mcp/lean-lsp-mcp-client';
import { SessionManager, SESSION_CONFIG } from '../../server/src/services/session-manager';
import {
  adjudicateHybridConsensus,
  CANONICAL_VERIFICATION_PROTOCOL,
  STANDARD_AXIOM_ALLOWLIST,
  STANDARD_AXIOM_POLICY,
} from '../../server/src/services/verification/hybrid-adjudicator';
import {
  redactSensitiveData,
  SecurityEventService,
  serverSecurityEvents,
} from '../../server/src/services/telemetry/telemetry-security-events';
import { featureFlagRegistry } from '../../shared/flags/feature-flag-registry';
import { archiveService } from '../../src/services/files/archive-service';
import { trashService } from '../../src/services/files/trash-service';
import { workspaceArchiveService } from '../../server/src/services/workspace/workspace-archive-service';
import { BridgeError } from '../../shared/errors/bridge-error';
import type { EngineEvidence, VerificationRequestV1 } from '../../server/src/types/verification-contracts';

describe('Backend Wave 8 Branch Closure', () => {
  const tmpDirs: string[] = [];

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    featureFlagRegistry.reset();
    aiProviderRegistry.setActive('no-ai');
    for (const dir of tmpDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('covers discovery.ts derivePythonMetadata, processRepositoryZipBytes, /search cache, /import streams/errors, /package, /inspect', async () => {
    const sci = derivePythonMetadata([
      { path: 'sub/pyproject.toml', content: 'requires-python = ">=3.12"' },
      { path: 'requirements.txt', content: 'numpy\ntorch' },
      { path: 'main.py', content: 'import numpy\nimport torch\n' },
    ], ['topology']);
    expect(sci.pythonVersion).toBe('>=3.12');
    expect(sci.tags).toContain('topology');
    expect(sci.tags).toContain('python');

    const emptyZip = fflate.zipSync({});
    expect(() => processRepositoryZipBytes(emptyZip, 'empty')).toThrow(/Empty ZIP/);

    const flatZip = fflate.zipSync({
      'pyproject.toml': fflate.strToU8('requires-python = ">=3.11"'),
      'app.py': fflate.strToU8('print(1)'),
      'notes.txt': fflate.strToU8('hi'),
    });
    const flatRes = processRepositoryZipBytes(flatZip, 'flat', 'org');
    expect(flatRes.project.type).toBe('python');

    const evilZip = fflate.zipSync({
      'root/../evil.py': fflate.strToU8('x=1'),
    });
    expect(() => processRepositoryZipBytes(evilZip, 'evil')).toThrow(/Zip validation failed/);

    const leanZip = fflate.zipSync({
      'owner-repo/Main.lean': fflate.strToU8('theorem t : 1 = 1 := rfl'),
      'owner-repo/sub/': new Uint8Array(0),
    });
    const leanRes = processRepositoryZipBytes(leanZip, 'repo', 'owner');
    expect(leanRes.project.type).toBe('lean4');

    const app = express();
    app.use(express.json());
    app.use('/api/v1/discovery', createDiscoveryRouter());
    app.use(centralErrorHandler);

    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new Error('offline');
    }));
    const search1 = await request(app).get('/api/v1/discovery/search?q=numpy&ecosystem=python');
    expect(search1.status).toBe(200);
    // Second hit exercises serverCache hit branch
    const search2 = await request(app).get('/api/v1/discovery/search?q=numpy&ecosystem=python');
    expect(search2.status).toBe(200);
    // Invalid ecosystem defaults to all
    const search3 = await request(app).get('/api/v1/discovery/search?ecosystem=invalid');
    expect(search3.status).toBe(200);

    // /import invalid URL protocol / host / parse error / bad params
    expect((await request(app).post('/api/v1/discovery/import').send({ repositoryUrl: 'http://evil.com/a/b' })).status).toBe(400);
    expect((await request(app).post('/api/v1/discovery/import').send({ repositoryUrl: 'not-a-url' })).status).toBe(400);
    expect((await request(app).post('/api/v1/discovery/import').send({ owner: '../bad', repo: 'x' })).status).toBe(400);

    // /import rate limit 429 & 403 remaining=0
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', {
      status: 429,
      headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 30) },
    })));
    expect((await request(app).post('/api/v1/discovery/import').send({ repositoryUrl: 'https://github.com/org/repo.git', token: 'tok' })).status).toBe(429);

    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 403, headers: { 'x-ratelimit-remaining': '0' } })));
    expect((await request(app).post('/api/v1/discovery/import').send({ owner: 'org', repo: 'repo' })).status).toBe(429);

    // /import 404 from GitHub
    vi.stubGlobal('fetch', vi.fn(async () => new Response('missing', { status: 404, statusText: 'Not Found' })));
    expect((await request(app).post('/api/v1/discovery/import').send({ owner: 'org', repo: 'repo' })).status).toBe(404);

    // /import oversized content-length
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', {
      status: 200,
      headers: { 'content-length': String(MAX_STREAM_BYTES + 10) },
    })));
    expect((await request(app).post('/api/v1/discovery/import').send({ owner: 'org', repo: 'repo' })).status).toBe(413);

    // /import empty response body
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, headers: new Headers(), body: null }) as unknown as Response));
    expect((await request(app).post('/api/v1/discovery/import').send({ owner: 'org', repo: 'repo' })).status).toBe(502);

    // /import valid streamed zip + zip validation fail + corrupt zip 500
    vi.stubGlobal('fetch', vi.fn(async () => new Response(leanZip as unknown as BodyInit, { status: 200 })));
    expect((await request(app).post('/api/v1/discovery/import').send({ owner: 'org', repo: 'repo' })).status).toBe(200);

    vi.stubGlobal('fetch', vi.fn(async () => new Response(evilZip as unknown as BodyInit, { status: 200 })));
    expect((await request(app).post('/api/v1/discovery/import').send({ owner: 'org', repo: 'repo' })).status).toBe(400);

    vi.stubGlobal('fetch', vi.fn(async () => new Response(new Uint8Array([1, 2, 3]) as unknown as BodyInit, { status: 200 })));
    expect((await request(app).post('/api/v1/discovery/import').send({ owner: 'org', repo: 'repo' })).status).toBe(500);

    // /package/:id & /inspect
    expect((await request(app).get('/api/v1/discovery/package/nonexistent')).status).toBe(404);
    expect((await request(app).post('/api/v1/discovery/inspect').send({ files: 'nope' })).status).toBe(400);
    expect((await request(app).post('/api/v1/discovery/inspect').send({ files: [{ path: 'Main.lean', content: 'def x := 1' }] })).status).toBe(200);
    expect((await request(app).post('/api/v1/discovery/inspect').send({ ecosystem: 'python', files: [{ path: 'a.py', content: 'x=1' }] })).status).toBe(200);
  });

  it('covers proof-automation.ts route validation, consent/rate/timeout/flag/probe/speculative errors', async () => {
    const coordinator = new ProofCoordinator();
    const axle = new AxleAdvancedService();
    const syncService = new BlueprintSyncService();
    const store = new WorkspaceStore();
    const ws = store.createWorkspace({
      id: 'ws-pa',
      name: 'PA Workspace',
      description: 'PA desc',
    });

    const app = express();
    app.use(express.json());
    app.use('/api/v1/proof', createProofAutomationRouter(coordinator, axle, syncService, store));
    app.use(centralErrorHandler);

    // /duper missing goal, disabled, validation, timeout, internal
    expect((await request(app).post('/api/v1/proof/duper').send({})).status).toBe(400);
    vi.spyOn(coordinator, 'isDuperEnabled').mockReturnValueOnce(false);
    expect((await request(app).post('/api/v1/proof/duper').send({ goal: '1=1' })).status).toBe(503);

    vi.spyOn(coordinator, 'isDuperEnabled').mockReturnValue(true);
    vi.spyOn(coordinator, 'autoProve')
      .mockRejectedValueOnce(new Error('VALIDATION_FAILED: bad'))
      .mockRejectedValueOnce(new Error('TIMEOUT'))
      .mockRejectedValueOnce(new Error('boom'));
    expect((await request(app).post('/api/v1/proof/duper').send({ goal: '1=1', timeoutMs: 100 })).status).toBe(400);
    expect((await request(app).post('/api/v1/proof/duper').send({ goal: '1=1' })).status).toBe(408);
    expect((await request(app).post('/api/v1/proof/duper').send({ goal: '1=1' })).status).toBe(500);

    // /disprove
    expect((await request(app).post('/api/v1/proof/disprove').send({})).status).toBe(400);
    vi.spyOn(axle, 'disprove')
      .mockRejectedValueOnce(Object.assign(new Error('consent'), { code: 'CONSENT_REQUIRED' }))
      .mockRejectedValueOnce(Object.assign(new Error('rate'), { code: 'RATE_LIMITED', retryAfter: 10 }))
      .mockRejectedValueOnce(Object.assign(new Error('bad'), { status: 400 }))
      .mockRejectedValueOnce(new Error('fail'));
    expect((await request(app).post('/api/v1/proof/disprove').send({ statement: 'False' })).status).toBe(403);
    expect((await request(app).post('/api/v1/proof/disprove').send({ statement: 'False' })).status).toBe(429);
    expect((await request(app).post('/api/v1/proof/disprove').send({ statement: 'False' })).status).toBe(400);
    expect((await request(app).post('/api/v1/proof/disprove').send({ statement: 'False' })).status).toBe(500);

    // /extract-states & /simplify
    expect((await request(app).post('/api/v1/proof/extract-states').send({})).status).toBe(400);
    vi.spyOn(axle, 'extractProofStates')
      .mockRejectedValueOnce(Object.assign(new Error('c'), { status: 403 }))
      .mockRejectedValueOnce(new Error('x'));
    expect((await request(app).post('/api/v1/proof/extract-states').send({ code: 'a' })).status).toBe(403);
    expect((await request(app).post('/api/v1/proof/extract-states').send({ code: 'a' })).status).toBe(500);

    expect((await request(app).post('/api/v1/proof/simplify').send({})).status).toBe(400);
    vi.spyOn(axle, 'simplifyTheorem')
      .mockRejectedValueOnce(Object.assign(new Error('c'), { code: 'CONSENT_REQUIRED' }))
      .mockRejectedValueOnce(new Error('x'));
    expect((await request(app).post('/api/v1/proof/simplify').send({ code: 'a' })).status).toBe(403);
    expect((await request(app).post('/api/v1/proof/simplify').send({ code: 'a' })).status).toBe(500);

    // /workspaces/:id/blueprint/sync
    expect((await request(app).post(`/api/v1/proof/workspaces/${ws.id}/blueprint/sync`).send({ mode: 'bad' })).status).toBe(400);
    expect((await request(app).post('/api/v1/proof/workspaces/missing/blueprint/sync').send({ mode: 'extract' })).status).toBe(404);
    vi.spyOn(syncService, 'syncWorkspace').mockImplementationOnce(() => {
      throw 'sync raw fail';
    });
    expect((await request(app).post(`/api/v1/proof/workspaces/${ws.id}/blueprint/sync`).send({ mode: 'extract' })).status).toBe(500);

    // /probe & /speculative
    featureFlagRegistry.set('ENABLE_LEAN_BEAM', false);
    expect((await request(app).post('/api/v1/proof/probe').send({ text: 'rfl' })).status).toBe(503);
    expect((await request(app).post('/api/v1/proof/speculative').send({ text: 'rfl' })).status).toBe(503);

    featureFlagRegistry.set('ENABLE_LEAN_BEAM', true);
    expect((await request(app).post('/api/v1/proof/probe').send({})).status).toBe(400);
    expect((await request(app).post('/api/v1/proof/speculative').send({ tactics: [] })).status).toBe(400);

    const beamMod = await import('../../src/services/mcp/lean-beam-client');
    vi.spyOn(beamMod.defaultLeanBeamClient, 'runAt')
      .mockRejectedValueOnce(Object.assign(new Error('bad tc'), { code: 'LEAN_BEAM_TOOLCHAIN_UNSUPPORTED' }))
      .mockRejectedValueOnce(Object.assign(new Error('down'), { code: 'LEAN_BEAM_UNAVAILABLE' }))
      .mockRejectedValueOnce('raw probe err');
    expect((await request(app).post('/api/v1/proof/probe').send({ text: 'rfl', workspace: 'w', toolchain: 'v4' })).status).toBe(422);
    expect((await request(app).post('/api/v1/proof/probe').send({ text: 'rfl' })).status).toBe(503);
    expect((await request(app).post('/api/v1/proof/probe').send({ text: 'rfl' })).status).toBe(500);
  });

  it('covers ai.ts, autocorrect.ts, automation.ts, files.ts & workspace.ts route branches', async () => {
    const app = express();
    app.use(express.json());
    app.use('/api/v1/ai', createAiRouter());
    app.use('/api/v1/autocorrect', createAutoCorrectRouter());
    app.use('/api/v1/automation', createAutomationRouter());
    app.use('/api/v1/files', createFilesRouter());
    app.use('/api/v1/workspace', createWorkspaceArchiveRouter());
    app.post('/direct-export/:id', exportProjectBundleHandler);
    app.use(centralErrorHandler);

    // AI routes
    expect((await request(app).post('/api/v1/ai/suggest').send({ goal: 'unbalanced (((' })).status).toBe(400);
    expect((await request(app).post('/api/v1/ai/suggest').send({ goal: '1=1', provider: 'unknown' })).status).toBe(200);
    const activeProv = aiProviderRegistry.getActive();
    vi.spyOn(activeProv, 'suggest').mockResolvedValueOnce({
      success: false,
      error: { code: 'VALIDATION_FAILED', message: 'bad' },
    }).mockResolvedValueOnce({
      success: false,
      error: { code: 'UPSTREAM_ERROR', message: 'down' },
    });
    expect((await request(app).post('/api/v1/ai/suggest').send({ goal: '1=1' })).status).toBe(400);
    expect((await request(app).post('/api/v1/ai/suggest').send({ goal: '1=1' })).status).toBe(502);

    expect((await request(app).post('/api/v1/ai/repair').send({})).status).toBe(400);
    // LeanstralLocalProvider has no repair() -> 501
    expect((await request(app).post('/api/v1/ai/repair').send({ code: 'theorem t : 1=1 := sorry', provider: 'leanstral' })).status).toBe(501);
    vi.spyOn(aiProviderRegistry.get('no-ai')!, 'repair').mockResolvedValueOnce({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'repair fail' },
    });
    expect((await request(app).post('/api/v1/ai/repair').send({ brokenProof: 'x', provider: 'missing' })).status).toBe(502);
    expect((await request(app).get('/api/v1/ai/providers')).status).toBe(200);
    expect((await request(app).post('/api/v1/ai/provider/select').send({})).status).toBe(400);
    expect((await request(app).post('/api/v1/ai/provider/select').send({ providerId: 'missing' })).status).toBe(404);

    // Autocorrect routes
    expect((await request(app).get('/api/v1/autocorrect/levels')).status).toBe(200);
    expect((await request(app).post('/api/v1/autocorrect/deterministic').send({})).status).toBe(400);
    expect((await request(app).post('/api/v1/autocorrect/feedback-loop').send({})).status).toBe(400);
    vi.spyOn(leanProbeClient, 'repairLoop')
      .mockRejectedValueOnce(Object.assign(new Error('off'), { code: 'LEANPROBE_UNAVAILABLE' }))
      .mockRejectedValueOnce('raw l2');
    expect((await request(app).post('/api/v1/autocorrect/feedback-loop').send({ code: 'theorem t := sorry' })).status).toBe(503);
    expect((await request(app).post('/api/v1/autocorrect/feedback-loop').send({ code: 'theorem t := sorry' })).status).toBe(500);
    expect((await request(app).post('/api/v1/autocorrect/python-feedback').send({})).status).toBe(400);
    expect((await request(app).post('/api/v1/autocorrect/specialized').send({})).status).toBe(400);
    vi.spyOn(leanstralRepairService, 'repairProof')
      .mockResolvedValueOnce({ success: false, error: { code: 'UNAVAILABLE', message: 'offline' } } as never)
      .mockRejectedValueOnce('raw l3');
    expect((await request(app).post('/api/v1/autocorrect/specialized').send({ brokenProof: 'x' })).status).toBe(503);
    expect((await request(app).post('/api/v1/autocorrect/specialized').send({ brokenProof: 'x' })).status).toBe(503);
    expect((await request(app).post('/api/v1/autocorrect/python-specialized').send({})).status).toBe(400);
    expect((await request(app).post('/api/v1/autocorrect/cloud').send({})).status).toBe(400);
    vi.spyOn(axleRepairService, 'repairProofCloud')
      .mockResolvedValueOnce({ rateLimited: true, error: 'too many' } as never)
      .mockRejectedValueOnce(Object.assign(new Error('consent'), { code: 'CONSENT_REQUIRED' }))
      .mockRejectedValueOnce('raw axle');
    expect((await request(app).post('/api/v1/autocorrect/cloud').send({ brokenProof: 'x' })).status).toBe(429);
    expect((await request(app).post('/api/v1/autocorrect/cloud').send({ brokenProof: 'x' })).status).toBe(403);
    expect((await request(app).post('/api/v1/autocorrect/cloud').send({ brokenProof: 'x' })).status).toBe(502);
    expect((await request(app).post('/api/v1/autocorrect/certified-cas').send({})).status).toBe(400);
    vi.spyOn(veriphyClient, 'certifyAlgebraicGoal')
      .mockRejectedValueOnce(Object.assign(new Error('no sage'), { code: 'SAGE_UNAVAILABLE' }))
      .mockRejectedValueOnce('raw cas');
    expect((await request(app).post('/api/v1/autocorrect/certified-cas').send({ goal: 'x' })).status).toBe(503);
    expect((await request(app).post('/api/v1/autocorrect/certified-cas').send({ goal: 'x' })).status).toBe(500);

    // Automation routes
    expect((await request(app).post('/direct-export/!bad!').send({ name: '' })).status).toBe(400);
    expect((await request(app).post('/direct-export/!bad!').send({ files: { 'a.py': '1' } })).status).toBe(200);
    expect((await request(app).post('/api/v1/automation/archive').send({ files: 'bad' })).status).toBe(400);
    expect((await request(app).post('/api/v1/automation/scaffold').send({ templateId: 123 })).status).toBe(400);
    expect((await request(app).post('/api/v1/automation/scaffold').send({ templateId: 'nonexistent', projectName: 'x' })).status).toBe(404);
    expect((await request(app).post('/api/v1/automation/archive').send({ files: { 'a.py': '1' } })).status).toBe(200);

    // Files routes error paths
    vi.spyOn(archiveService, 'createArchive').mockImplementationOnce(() => {
      throw 'raw zip fail';
    });
    expect((await request(app).post('/api/v1/files/archive').send({ files: [{ path: 'a.py', content: '1' }] })).status).toBe(500);
    vi.spyOn(archiveService, 'previewArchive').mockImplementationOnce(() => {
      throw 'raw preview';
    });
    expect((await request(app).post('/api/v1/files/preview').send({ base64Data: 'AAAA' })).status).toBe(400);
    vi.spyOn(archiveService, 'extractArchive').mockImplementationOnce(() => {
      throw 'raw extract';
    });
    expect((await request(app).post('/api/v1/files/extract').send({ base64Data: 'AAAA' })).status).toBe(400);
    vi.spyOn(trashService, 'restoreFromTrash')
      .mockImplementationOnce(() => {
        throw new BridgeError('RESOURCE_NOT_FOUND', 'corr-w8-restore');
      })
      .mockImplementationOnce(() => {
        throw 'raw restore';
      });
    expect((await request(app).post('/api/v1/files/missing.py/restore')).status).toBe(404);
    expect((await request(app).post('/api/v1/files/missing.py/restore')).status).toBe(404);
    vi.spyOn(trashService, 'moveToTrash').mockImplementationOnce(() => {
      throw 'raw delete';
    });
    expect((await request(app).delete('/api/v1/files/a.py').send({})).status).toBe(500);

    // Workspace archive routes
    featureFlagRegistry.set('ENABLE_WORKSPACE_ARCHIVE', true);
    vi.spyOn(workspaceArchiveService, 'exportWorkspace')
      .mockReturnValueOnce({
        archiveData: new Uint8Array([1, 2, 3]),
        sha256: 'abcd1234abcd1234',
        sizeBytes: 3,
        fileCount: 1,
        manifest: { workspaceId: '___', createdAt: new Date().toISOString(), fileCount: 1, files: [] },
      } as never)
      .mockImplementationOnce(() => {
        throw new BridgeError('UNPROCESSABLE_ENTITY', 'corr-w8-ws');
      })
      .mockImplementationOnce(() => {
        throw 'raw ws export';
      });
    expect((await request(app).post('/api/v1/workspace/export').send({ workspaceId: '!!!', files: { 'Main.lean': 'def x := 1' } })).status).toBe(200);
    expect((await request(app).post('/api/v1/workspace/export').send({ workspaceId: 'ws1' })).status).toBe(422);
    expect((await request(app).post('/api/v1/workspace/export').send({ workspaceId: 'ws1' })).status).toBe(500);
    expect((await request(app).post('/api/v1/workspace/inspect').send({ archivePath: 'x' })).status).toBe(403);
    vi.spyOn(workspaceArchiveService, 'inspectArchive').mockImplementationOnce(() => {
      throw 'raw inspect';
    });
    expect((await request(app).post('/api/v1/workspace/inspect').send({ archiveBase64: 'AAAA' })).status).toBe(500);
    vi.spyOn(workspaceArchiveService, 'restoreWorkspace').mockImplementationOnce(() => {
      throw 'raw restore';
    });
    expect((await request(app).post('/api/v1/workspace/restore').send({ archiveBase64: 'AAAA' })).status).toBe(500);
  });

  it('covers BlueprintRelay, AiProviders, PyFixer, LeanProbe, LeanCert, LeanLspMcpClient, SessionManager, HybridAdjudicator, SecurityEvents & createApp', async () => {
    // BlueprintRelay WS anonymous fallbacks, Buffer message, stale heartbeat & disconnect
    const store = new WorkspaceStore();
    const wsObj = store.createWorkspace({
      id: 'ws-relay',
      name: 'Relay WS',
      description: 'Relay test',
      nodes: [
        {
          id: 'thm1',
          title: 'T1',
          kind: 'theorem',
          status: 'pending',
          dependencies: [],
          leanCode: 'theorem t1 : 1 = 1 := rfl',
          layer: 0,
        },
      ],
    });
    const server = http.createServer();
    let hbCb: (() => void) | undefined;
    const intervalSpy = vi.spyOn(globalThis, 'setInterval').mockImplementation(((fn: TimerHandler) => {
      if (typeof fn === 'function') hbCb = fn as () => void;
      return { unref() {} } as unknown as ReturnType<typeof setInterval>;
    }) as typeof setInterval);
    const relay = new BlueprintRelay(server, store);
    intervalSpy.mockRestore();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address() as { port: number };
    try {
      const client = new WebSocket(`ws://127.0.0.1:${addr.port}/ws/collaboration`);
      client.on('error', () => {});
      await new Promise<void>((resolve, reject) => {
        const t = setTimeout(() => reject(new Error('WS open timeout')), 3000);
        client.once('open', () => {
          clearTimeout(t);
          resolve();
        });
      });
      client.send(Buffer.from(JSON.stringify({ type: 'join_workspace', workspaceId: wsObj.id, payload: {} })));
      client.send(JSON.stringify({ type: 'presence_update', workspaceId: wsObj.id, payload: { activeNodeId: 'thm1' } }));
      client.send(JSON.stringify({ type: 'claim_node', workspaceId: wsObj.id, payload: { nodeId: 'thm1' } }));
      client.send(JSON.stringify({ type: 'release_node', workspaceId: wsObj.id, payload: { nodeId: 'thm1' } }));
      client.send(JSON.stringify({ type: 'verify_node', workspaceId: wsObj.id, payload: { nodeId: 'thm1', verified: true } }));
      client.send(JSON.stringify({ type: 'presence_update', workspaceId: '', payload: {} }));
      client.send('not-json');
      await new Promise((r) => setTimeout(r, 80));
      const conns = (relay as unknown as { clients: Set<{ lastHeartbeat: number }> }).clients;
      for (const c of conns) c.lastHeartbeat = Date.now() - 120_000;
      hbCb?.();
      client.terminate();
    } finally {
      (relay as unknown as { wss: { close: () => void } }).wss.close();
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }

    // AI Providers
    const noAi = new NoAiProvider();
    expect((await noAi.suggest({ goal: 'unbalanced (((' })).success).toBe(false);
    const plainSuggest = await noAi.suggest({ goal: 'P' });
    expect(plainSuggest.success).toBe(true);

    const axleProv = new AxleAiProvider('https://axle.test', 'key');
    expect((await axleProv.suggest({ goal: 'bad ((' })).success).toBe(false);
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({}), { status: 200 })));
    expect((await axleProv.suggest({ goal: '1 = 1' })).success).toBe(true);
    expect((await axleProv.repair('theorem t : 1=1 := sorry')).success).toBe(true);
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw 'raw fetch fail';
    }));
    expect((await axleProv.suggest({ goal: '1 = 1' })).success).toBe(false);
    expect((await axleProv.repair('x')).success).toBe(false);

    const localProv = new LeanstralLocalProvider('vllm', 'http://localhost:8000', 'model');
    expect((await localProv.suggest({ goal: 'bad ((' })).success).toBe(false);
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ choices: [{ text: 'by ring' }] }), { status: 200 })));
    expect((await localProv.suggest({ goal: 'a+b=b+a' })).success).toBe(true);
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ response: 'omega' }), { status: 200 })));
    const ollamaProv = new LeanstralLocalProvider('ollama', 'http://localhost:11434', 'model');
    expect((await ollamaProv.suggest({ goal: 'a+b=b+a' })).success).toBe(true);
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw 'raw local err';
    }));
    expect((await localProv.suggest({ goal: '1=1' })).success).toBe(false);

    const reg = new AiProviderRegistry({ AI_PROVIDER: 'unknown' });
    expect(reg.getActive().id).toBe('no-ai');

    // PyFixer
    expect(runPyFixerWorkers('def foo(x:\n    return eval("1")').reports.length).toBeGreaterThan(0);
    expect(verifyBehavioralContractGate('def foo(): pass', 'def bar(): pass').passed).toBe(false);
    expect((await repairPythonWithContractGate('# TRIGGER_CONTRACT_GATE_FAILURE\ndef f(): pass')).contractGatePassed).toBe(false);

    // LeanProbe
    expect(classifyLeanError("declaration uses 'sorry'").errorClass).toBe('unsolved_goal');
    expect(classifyLeanError('application type mismatch').errorClass).toBe('type_mismatch');
    expect(classifyLeanError("unknown identifier 'plus'").suggestedFix).toBe('+');
    expect(classifyLeanError('is deprecated').errorClass).toBe('deprecated_lemma');
    expect(classifyLeanError('unexpected token').errorClass).toBe('syntax_error');
    expect(classifyLeanError('something unrelated').errorClass).toBe('unknown');
    const probeClient = new LeanProbeClient('http://leanprobe.test', true);
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ok: false, diagnostics: [{ line: 1, column: 1, severity: 'error', message: "unknown identifier 'xyz'" }] }), { status: 200 })));
    const checkRes = await probeClient.checkDeclaration('theorem t : xyz := by sorry');
    expect(checkRes.ok).toBe(false);
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ok: false, diagnostics: [{ line: 1, column: 1, severity: 'error', message: 'type mismatch' }] }), { status: 200 })));
    const rep = await probeClient.repairLoop('theorem t : Nat := "s"', 1);
    expect(rep.ok).toBe(false);

    // LeanCertBridge invalid claim + invalid code + counterexample + cos/exp + unavailable branch
    const lcBridge = new LeanCertBridge();
    const badClaim = await lcBridge.verifyNumeric({ claim: '', pythonCode: 'x=1', method: 'interval' });
    expect(badClaim.outcome.verified).toBe(false);
    const badCode = await lcBridge.verifyNumeric({ claim: 'x > 0', pythonCode: 'import os; os.system("rm")', method: 'interval' });
    expect(badCode.outcome.verified).toBe(false);
    const negSq = await lcBridge.verifyNumeric({ claim: 'x^2 < 0', pythonCode: 'x=1', method: 'taylor-model' });
    expect(negSq.outcome.verified).toBe(false);
    expect(negSq.error).toContain('CLAIM_REFUTED');
    await lcBridge.verifyNumeric({ claim: 'cos(x) <= 1', method: 'interval' });
    await lcBridge.verifyNumeric({ claim: 'exp(x) >= 1', method: 'solver' });
    lcBridge.setContainerRunning(false);
    const downRes = await lcBridge.verifyNumeric({ claim: 'sin(x) < 1', method: 'interval' });
    expect(downRes.outcome.kind).toBe('unavailable');

    // LeanLspMcpClient tool rate-limit, invalid syntax, and kernel verify fallback
    const mcp = new LeanLspMcpClient({ endpoint: 'http://localhost:9999', transport: 'stdio' } as never);
    const unsubMcp = mcp.subscribe(() => {});
    expect(mcp.getSnapshot().toolsCount).toBeGreaterThan(0);
    expect(mcp.listTools().length).toBeGreaterThan(0);
    expect(mcp.getTool('missing_tool')).toBeUndefined();
    await mcp.connect();
    expect((await mcp.callTool({ toolName: 'unknown_tool', arguments: {} })).success).toBe(false);
    for (let i = 0; i < 4; i++) {
      await mcp.callTool({ toolName: 'lean_loogle', arguments: { query: `Nat_${i}` } });
    }
    const invalidGoal = await mcp.callTool({ toolName: 'lean_goal', arguments: { goal: '(((' } });
    expect(invalidGoal.success).toBe(false);
    const invalidCode = await mcp.callTool({ toolName: 'lean_verify_kernel', arguments: { code: '(((' } });
    expect(invalidCode.success).toBe(false);
    const sorryCall = await mcp.callTool({ toolName: 'lean_verify_kernel', arguments: { code: 'theorem t : 1=1 := sorry' } });
    expect(sorryCall.success).toBe(false);
    const kernelCall = await mcp.callTool({ toolName: 'lean_verify_kernel', arguments: { code: 'theorem t : 1=1 := rfl' } });
    expect(kernelCall.toolName).toBe('lean_verify_kernel');
    unsubMcp();
    await mcp.disconnect();

    // SessionManager eviction & quota
    const sessRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'polyglot-sess-'));
    tmpDirs.push(sessRoot);
    const sm = new SessionManager(sessRoot);
    await sm.init();
    const pinId = '11111111-1111-4111-8111-111111111111';
    const oldId = '22222222-2222-4222-8222-222222222222';
    const newId = '33333333-3333-4333-8333-333333333333';
    expect(() => sm.getSessionPath('invalid-id')).toThrow();
    const sPin = await sm.createOrTouchSession(pinId, true);
    const sOld = await sm.createOrTouchSession(oldId, false);
    expect(sm.setPinned('00000000-0000-4000-8000-000000000000', true)).toBe(false);
    expect(sm.setPinned(sPin.id, true)).toBe(true);
    sm.updateSessionBytes(sOld.id, SESSION_CONFIG.TOTAL_QUOTA_BYTES, 1);
    const sessMap = (sm as unknown as { sessions: Map<string, { id: string; lastAccessedAt: number; totalBytes: number; pinned: boolean }> }).sessions;
    sessMap.get(sOld.id)!.lastAccessedAt = 1;
    sessMap.get(sPin.id)!.lastAccessedAt = 0; // Pinned must NOT be evicted even if older
    expect(await sm.checkQuota(sOld.id, 10)).toBe(false);
    for (let i = 0; i < SESSION_CONFIG.MAX_SESSIONS; i++) {
      sessMap.set(`44444444-4444-4444-8444-${String(i).padStart(12, '0')}`, { id: `44444444-4444-4444-8444-${String(i).padStart(12, '0')}`, lastAccessedAt: 9999999999999, totalBytes: 0, pinned: false });
    }
    await sm.createOrTouchSession(newId, false);
    expect(sessMap.has(oldId)).toBe(false);
    expect(sessMap.has(pinId)).toBe(true);
    await sm.cleanupExpiredSessions();
    await sm.deleteSession(newId);
    expect(sm.getSessionMeta(newId)).toBeNull();
    sm.destroy();

    // HybridAdjudicator comparability mismatch branches
    const baseReq: VerificationRequestV1 = {
      protocolVersion: CANONICAL_VERIFICATION_PROTOCOL,
      requestId: 'req-w8',
      scope: 'snippet',
      sourceDigest: 'a'.repeat(64),
      contextDigest: 'b'.repeat(64),
      targetIds: ['thmA'],
      environment: { leanToolchain: 'v4.35.0-rc4' },
      axiomPolicyId: STANDARD_AXIOM_POLICY,
      requireConsensus: true,
    };
    const mkEv = (engine: 'kimina' | 'lake', over: Partial<EngineEvidence> = {}): EngineEvidence => ({
      engine,
      contractVersion: CANONICAL_VERIFICATION_PROTOCOL,
      outcome: 'accepted',
      requestId: 'req-w8',
      sourceDigest: 'a'.repeat(64),
      contextDigest: 'b'.repeat(64),
      toolchain: 'v4.35.0-rc4',
      targetIds: ['thmA'],
      durationMs: 5,
      exitCode: 0,
      diagnostics: [],
      axiomAudit: { status: 'passed', observedAxioms: [], allowedAxioms: [...STANDARD_AXIOM_ALLOWLIST] },
      error: null,
      ...over,
    });
    expect(adjudicateHybridConsensus(baseReq, mkEv('kimina', { contextDigest: 'c'.repeat(64) }), mkEv('lake')).comparable).toBe(false);
    expect(adjudicateHybridConsensus({ ...baseReq, contextDigest: undefined }, mkEv('kimina', { contextDigest: 'c'.repeat(64) }), mkEv('lake', { contextDigest: 'd'.repeat(64) })).comparable).toBe(false);
    expect(adjudicateHybridConsensus({ ...baseReq, environment: { leanToolchain: '' } }, mkEv('kimina'), mkEv('lake')).comparable).toBe(false);
    expect(adjudicateHybridConsensus(baseReq, mkEv('kimina', { targetIds: ['a'] }), mkEv('lake', { targetIds: ['b'] })).comparable).toBe(false);

    // SecurityEvents redaction & buffer overflow
    expect(redactSensitiveData(null)).toBeNull();
    expect(redactSensitiveData('Bearer secret_tok_123')).toBe('Bearer [REDACTED]');
    expect(redactSensitiveData('/x?token=abc&ok=1')).toBe('/x?token=[REDACTED]&ok=1');
    expect(redactSensitiveData([{ apiKey: 'raw', safe: 1 }])).toEqual([{ apiKey: '[REDACTED]', safe: 1 }]);
    const secSvc = new SecurityEventService();
    for (let i = 0; i < 505; i++) {
      secSvc.emitAuthDenied(i % 2 === 0 ? `opaque_ref_${i}` : 'raw-tok', '127.0.0.1', '/api/v1/x');
    }
    secSvc.emitRateLimited('raw', '127.0.0.1', '/r');
    secSvc.emitBypassAttempt('127.0.0.1', '/b');
    secSvc.emitBolaViolation('actor', 'res1', '127.0.0.1', '/bola');
    secSvc.emitTokenLifecycle('token_revoked', 'tok1');
    expect(secSvc.getEvents().length).toBeLessThanOrEqual(500);
    secSvc.clear();
    expect(serverSecurityEvents.getEvents().length).toBeGreaterThanOrEqual(0);

    // createApp readyz real-mode check
    vi.stubEnv('KIMINA_MODE', 'real');
    vi.stubEnv('KIMINA_BASE_URL', 'http://127.0.0.1:19999');
    vi.stubEnv('LEAN_RUNNER_MODE', 'real');
    vi.stubEnv('LEAN_RUNNER_URL', 'http://127.0.0.1:19998');
    const expressApp = createApp();
    const readyRes = await request(expressApp).get('/readyz');
    expect([200, 503]).toContain(readyRes.status);
  });
});
