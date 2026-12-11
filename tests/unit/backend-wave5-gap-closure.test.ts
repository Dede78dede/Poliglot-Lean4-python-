// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import * as fflate from 'fflate';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  LeanProjectRunner,
  ToolchainNotInstalledError,
  LakeProcessExecutionError,
} from '../../server/src/services/lean-project-runner';
import {
  KiminaClientProxy,
  KiminaTimeoutError,
  KiminaCorrelationMismatchError,
  parseObservedAxioms,
} from '../../server/src/services/kimina-client-proxy';
import {
  derivePythonMetadata,
  processRepositoryZipBytes,
  createDiscoveryRouter,
  MAX_STREAM_BYTES,
} from '../../server/src/routes/discovery';
import { centralErrorHandler } from '../../server/src/middleware/error-handler';
import { createProofAutomationRouter } from '../../server/src/routes/proof-automation';
import { createWorkspacesRouter } from '../../server/src/routes/workspaces';
import { createFilesRouter } from '../../server/src/routes/files';
import { createWorkspaceArchiveRouter } from '../../server/src/routes/workspace';
import { createProjectsRouter } from '../../server/src/routes/projects';
import { createPublicAuthRouter, createProtectedAuthRouter } from '../../server/src/routes/auth';
import { authMiddleware } from '../../server/src/middleware/auth';
import { ProofCoordinator } from '../../server/src/services/proof/proof-coordinator';
import { AxleAdvancedService } from '../../server/src/services/proof/axle-advanced';
import { BlueprintSyncService } from '../../server/src/services/proof/blueprint-sync';
import { WorkspaceStore } from '../../server/src/services/collaboration/workspace-store';
import { defaultLeanBeamClient } from '../../src/services/mcp/lean-beam-client';
import { BridgeError } from '../../shared/errors/bridge-error';
import { defaultPaperproofClient } from '../../src/services/mcp/paperproof-mcp-client';
import { featureFlagRegistry } from '../../shared/flags/feature-flag-registry';
import {
  CANONICAL_VERIFICATION_PROTOCOL,
  STANDARD_AXIOM_ALLOWLIST,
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
  type ProvenanceKeyRing,
  type ServerExecutionProvenance,
} from '../../server/src/services/verification/server-provenance';

function makeSignedEvidence(
  engine: 'kimina' | 'lake',
  req: VerificationRequestV1,
  keyRing: ProvenanceKeyRing,
  overrides: Partial<EngineEvidence> = {},
  provOverrides: Partial<ServerExecutionProvenance> = {},
  nowMs = 1_750_000_000_000,
): EngineEvidence {
  const meta = {
    schemaVersion: PROVENANCE_SCHEMA_VERSION,
    provenanceId: provOverrides.provenanceId ?? `prov-${engine}-${crypto.randomUUID()}`,
    keyId: provOverrides.keyId ?? keyRing.active.keyId,
    issuer: (provOverrides.issuer ?? PROVENANCE_ISSUER) as typeof PROVENANCE_ISSUER,
    issuedAt: provOverrides.issuedAt ?? new Date(nowMs - 1000).toISOString(),
    expiresAt: provOverrides.expiresAt ?? new Date(nowMs + 60_000).toISOString(),
    nonce: provOverrides.nonce ?? `nonce-${engine}-${crypto.randomUUID()}`,
  };
  const base: Omit<EngineEvidence, 'provenance'> = {
    engine,
    contractVersion: CANONICAL_VERIFICATION_PROTOCOL,
    outcome: 'accepted',
    requestId: req.requestId,
    sourceDigest: req.sourceDigest,
    contextDigest: req.contextDigest,
    manifestDigest: req.environment.manifestDigest,
    imageDigest: engine === 'kimina' ? req.environment.kiminaImageDigest : req.environment.lakeRunnerImageDigest,
    targetIds: req.targetIds,
    toolchain: req.environment.leanToolchain,
    durationMs: 12,
    exitCode: 0,
    diagnostics: [],
    axiomAudit: {
      status: 'passed',
      observedAxioms: ['propext'],
      allowedAxioms: [...STANDARD_AXIOM_ALLOWLIST],
    },
    error: null,
    ...overrides,
  };
  const key = keyRing.previous && meta.keyId === keyRing.previous.keyId ? keyRing.previous : keyRing.active;
  const payload = buildCanonicalProvenancePayload(base, meta);
  const sig = crypto.createHmac('sha256', key.secret).update(payload).digest('hex');

  return {
    ...base,
    provenance: {
      ...meta,
      engine: provOverrides.engine ?? (engine === 'kimina' ? 'kimina' : 'lake'),
      imageDigest: provOverrides.imageDigest ?? base.imageDigest ?? `${engine}-img`,
      manifestDigest: provOverrides.manifestDigest ?? base.manifestDigest ?? req.sourceDigest,
      signature: provOverrides.signature ?? sig,
    },
  };
}

describe('Backend Wave 5 Gap Closure', () => {
  beforeEach(() => {
    featureFlagRegistry.reset();
  });

  afterEach(() => {
    featureFlagRegistry.reset();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('covers LeanProjectRunner ready checks, quotas, toolchains, real/auto/simulator builds, and toEngineEvidence branches', async () => {
    const simRunner = new LeanProjectRunner({
      mode: 'simulator',
      runnerUrl: 'http://127.0.0.1:9999',
      timeoutMs: 1000,
    });
    expect(await simRunner.checkReady()).toBe(false);
    expect(simRunner.getConfig().mode).toBe('simulator');

    const realRunner = new LeanProjectRunner({
      mode: 'real',
      runnerUrl: 'http://127.0.0.1:9999',
      timeoutMs: 1500,
      authToken: 'secret-tok',
    });

    // checkReady: ok/not-ok/error
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(new Response(JSON.stringify({ status: 'ready', smokeBuildPassed: true }), { status: 200 }))
        .mockResolvedValueOnce(new Response('err', { status: 503 }))
        .mockRejectedValueOnce(new Error('conn refused')),
    );
    expect(await realRunner.checkReady()).toBe(true);
    expect(await realRunner.checkReady()).toBe(false);
    expect(await realRunner.checkReady()).toBe(false);

    // Quota & unsupported toolchain guards
    const sid = crypto.randomUUID();
    const tooMany = Array.from({ length: 501 }, (_, i) => ({ path: `F${i}.lean`, content: 'def x := 1' }));
    await expect(simRunner.build(sid, tooMany)).rejects.toThrow(/PROJECT_QUOTA_EXCEEDED/);
    await expect(
      simRunner.build(sid, [{ path: 'Big.lean', content: 'x'.repeat(5 * 1024 * 1024 + 5) }]),
    ).rejects.toThrow(/PROJECT_QUOTA_EXCEEDED/);
    await expect(
      simRunner.build(sid, [{ path: 'lean-toolchain', content: 'leanprover/lean4:v4.999.0-missing' }]),
    ).rejects.toBeInstanceOf(ToolchainNotInstalledError);

    // Auto fallback to parser when remote unreachable + valid toolchain
    const autoRunner = new LeanProjectRunner({
      mode: 'auto',
      runnerUrl: 'http://127.0.0.1:9999',
      timeoutMs: 1000,
    });
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('ECONNREFUSED')));
    const autoFallback = await autoRunner.build(sid, [
      { path: 'lean-toolchain', content: 'leanprover/lean4:v4.35.0-rc4' },
      { path: 'Main.lean', content: 'theorem t : True := trivial\n' },
    ]);
    expect(autoFallback.fallback).toBe(true);
    expect(autoFallback.verified).toBe(false);

    // buildReal HTTP error & missing exitCode -> LakeProcessExecutionError
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValueOnce(new Response('bad gateway', { status: 502 })),
    );
    await expect(
      realRunner.build(sid, [{ path: 'Main.lean', content: 'theorem t : True := trivial' }]),
    ).rejects.toThrow(/HTTP 502/);

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ stdout: 'ok', stderr: '' }), { status: 200 })),
    );
    await expect(
      realRunner.build(sid, [{ path: 'Main.lean', content: 'theorem t : True := trivial' }]),
    ).rejects.toBeInstanceOf(LakeProcessExecutionError);

    // buildReal success + toolchain mismatch check
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            stdout: "'t' depends on axioms: [propext]",
            stderr: '',
            exitCode: 0,
            toolchain: 'v4.34.0-rc1',
            toolchains: ['v4.34.0-rc1'],
            axioms: ['propext'],
            imageDigest: 'sha256:lakeimg',
          }),
          { status: 200 },
        ),
      ),
    );
    const mismatchRes = await realRunner.build(sid, [
      { path: 'lean-toolchain', content: 'v4.35.0-rc4' },
      { path: 'Main.lean', content: 'theorem t : True := trivial' },
    ]);
    expect(mismatchRes.verified).toBe(false);

    // toEngineEvidence branches
    const reqV1: VerificationRequestV1 = {
      protocolVersion: CANONICAL_VERIFICATION_PROTOCOL,
      requestId: 'req-lake-1',
      scope: 'project',
      sourceDigest: sha256Hex('theorem t : True := trivial'),
      environment: { leanToolchain: 'v4.35.0-rc4' },
      axiomPolicyId: STANDARD_AXIOM_POLICY,
      requireConsensus: true,
    };
    expect(
      realRunner.toEngineEvidence(reqV1, {
        status: 'success',
        stdout: "'t' does not depend on any axioms",
        stderr: '',
        exitCode: 0,
        durationMs: 5,
        verified: true,
        fallback: false,
      }).outcome,
    ).toBe('accepted');
    expect(
      realRunner.toEngineEvidence(reqV1, {
        status: 'success',
        stdout: "'t' depends on axioms: [customAx]",
        stderr: 'warning',
        exitCode: 0,
        durationMs: 5,
        verified: true,
        fallback: false,
      }).axiomAudit.status,
    ).toBe('failed');
    expect(
      realRunner.toEngineEvidence(reqV1, {
        status: 'success',
        stdout: 'no axiom info',
        stderr: '',
        exitCode: 0,
        durationMs: 5,
        verified: false,
        fallback: false,
      }).outcome,
    ).toBe('inconclusive');
    expect(
      realRunner.toEngineEvidence(reqV1, {
        status: 'error',
        stdout: "declaration uses 'sorry'",
        stderr: 'type error',
        exitCode: 1,
        durationMs: 5,
        verified: false,
        fallback: false,
      }).outcome,
    ).toBe('rejected');
    expect(
      realRunner.toEngineEvidence(reqV1, autoFallback).outcome,
    ).toBe('simulated');
  });

  it('covers KiminaClientProxy real/404-verify/batch/timeout/correlation/axiom evidence paths', async () => {
    const proxy = new KiminaClientProxy({
      mode: 'real',
      baseUrl: 'http://127.0.0.1:8000',
      timeoutMs: 1200,
      authToken: 'kim-tok',
    });

    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(new Response('ok', { status: 200 }))
        .mockRejectedValueOnce(new Error('down')),
    );
    expect(await proxy.checkReady()).toBe(true);
    expect(await proxy.checkReady()).toBe(false);

    // 404 on /api/check -> fallback to /verify returning batch results
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(new Response('not found', { status: 404 }))
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              results: [
                {
                  error: null,
                  axioms: ['propext'],
                  response: { messages: [{ severity: 'info', data: 'checked' }], sorries: [] },
                },
              ],
            }),
            { status: 200 },
          ),
        ),
    );
    const batchRes = await proxy.verify('theorem a : True := trivial', 1000);
    expect(batchRes.exitCode).toBe(0);
    expect(batchRes.verified).toBe(true);

    // Correlation mismatch on single object response
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 'wrong-correlation-id', exitCode: 0 }), { status: 200 }),
      ),
    );
    await expect(proxy.verify('theorem b : True := trivial', 1000)).rejects.toBeInstanceOf(
      KiminaCorrelationMismatchError,
    );

    // Empty batch results + AbortError -> KiminaTimeoutError + invalid schema
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(new Response(JSON.stringify({ results: [] }), { status: 200 }))
        .mockResolvedValueOnce(new Response(JSON.stringify({ messages: 'not-an-array' }), { status: 200 }))
        .mockRejectedValueOnce(Object.assign(new Error('aborted'), { name: 'AbortError' })),
    );
    const emptyRes = await proxy.verify('theorem c : True := trivial', 1000);
    expect(emptyRes.exitCode).toBe(1);
    await expect(proxy.verify('theorem d : True := trivial', 1000)).rejects.toThrow(/Invalid response format/);
    await expect(proxy.verify('theorem e : True := trivial', 1000)).rejects.toBeInstanceOf(KiminaTimeoutError);

    expect(parseObservedAxioms(undefined, [{ severity: 'info', message: 'depends on axioms: [propext, Quot.sound]' }]).observed).toEqual([
      'propext',
      'Quot.sound',
    ]);
    expect(parseObservedAxioms(undefined, [{ severity: 'info', message: 'does not depend on any axioms' }]).extracted).toBe(true);

    const reqV1: VerificationRequestV1 = {
      protocolVersion: CANONICAL_VERIFICATION_PROTOCOL,
      requestId: 'req-kim-1',
      scope: 'snippet',
      sourceDigest: sha256Hex('theorem a : True := trivial'),
      environment: { leanToolchain: 'v4.35.0-rc4' },
      axiomPolicyId: STANDARD_AXIOM_POLICY,
      requireConsensus: true,
    };
    expect(
      proxy.toEngineEvidence(reqV1, {
        stdout: '',
        stderr: '',
        exitCode: 0,
        durationMs: 4,
        verified: true,
        simulated: false,
        axioms: ['propext'],
      }).outcome,
    ).toBe('accepted');
    expect(
      proxy.toEngineEvidence(reqV1, {
        stdout: '',
        stderr: '',
        exitCode: 0,
        durationMs: 4,
        verified: false,
        simulated: false,
      }).outcome,
    ).toBe('inconclusive');
    expect(
      proxy.toEngineEvidence(reqV1, {
        stdout: '',
        stderr: '',
        exitCode: 0,
        durationMs: 4,
        verified: true,
        simulated: true,
      }).outcome,
    ).toBe('simulated');
  });

  it('covers discovery metadata/ZIP ingestion & search/import/package/inspect Express routes', async () => {
    const pyMeta = derivePythonMetadata(
      [
        { path: 'requirements.txt', content: 'numpy>=2.0\n' },
        { path: 'pyproject.toml', content: 'requires-python = ">=3.11"\ndependencies = [\n  "numpy>=2.0"\n]\n' },
        { path: 'app.py', content: 'import numpy as np\n' },
      ],
      ['algebra'],
    );
    expect(pyMeta.pythonVersion).toContain('3.11');
    expect(pyMeta.tags).toContain('scientific');

    const pyCfgMeta = derivePythonMetadata([{ path: 'setup.cfg', content: 'python_requires = >=3.10' }]);
    expect(pyCfgMeta.pythonVersion).toContain('3.10');

    // processRepositoryZipBytes: lean4, python, and empty error
    const leanZip = fflate.zipSync({
      'org-repo-123/lean-toolchain': fflate.strToU8('v4.35.0-rc4'),
      'org-repo-123/Main.lean': fflate.strToU8('theorem t : True := trivial'),
    });
    const leanProcessed = processRepositoryZipBytes(leanZip, 'repo', 'org', 'desc', 10, 'MIT');
    expect(leanProcessed.project.type).toBe('lean4');

    const pyZip = fflate.zipSync({
      'org-py-123/main.py': fflate.strToU8('print(1)'),
      'org-py-123/pyproject.toml': fflate.strToU8('[project]\nname = "demo"\n'),
    });
    expect(processRepositoryZipBytes(pyZip, 'py', 'org').project.type).toBe('python');
    expect(() => processRepositoryZipBytes(fflate.zipSync({}), 'empty')).toThrow(/Empty ZIP/);

    const app = express();
    app.use(express.json());
    app.use('/api/v1/discovery', createDiscoveryRouter());
    app.use(centralErrorHandler);

    // /package/:id & /inspect
    expect((await request(app).get('/api/v1/discovery/package/missing-id')).status).toBe(404);
    expect(
      (await request(app).post('/api/v1/discovery/inspect').send({ ecosystem: 'lean4', files: 'bad' })).status,
    ).toBe(400);
    expect(
      (
        await request(app)
          .post('/api/v1/discovery/inspect')
          .send({ ecosystem: 'lean4', files: [{ path: 'Main.lean', content: 'def x := 1' }] })
      ).status,
    ).toBe(200);
    expect(
      (
        await request(app)
          .post('/api/v1/discovery/inspect')
          .send({ ecosystem: 'python', files: [{ path: 'main.py', content: 'print(1)' }] })
      ).status,
    ).toBe(200);

    // /search cache & GH items & 429 rate-limit
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            items: [{ id: 1, name: 'lean-demo', description: 'd', stargazers_count: 5, html_url: 'https://github.com/o/lean-demo', owner: { login: 'o' } }],
          }),
          { status: 200 },
        ),
      ),
    );
    const s1 = await request(app).get('/api/v1/discovery/search?q=group&ecosystem=lean4').set('x-github-token', 'ghp_123');
    expect(s1.status).toBe(200);
    const s1Cached = await request(app).get('/api/v1/discovery/search?q=group&ecosystem=lean4');
    expect(s1Cached.status).toBe(200);

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValueOnce(
        new Response('rate limited', {
          status: 429,
          headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 30) },
        }),
      ),
    );
    expect((await request(app).get('/api/v1/discovery/search?q=rltest&ecosystem=python')).status).toBe(429);

    // /import validation, SSRF, 429, 413 header, 502 null body, 200 valid stream, 400 zip validation
    expect((await request(app).post('/api/v1/discovery/import').send({ repositoryUrl: 'http://evil.com/a/b' })).status).toBe(400);
    expect((await request(app).post('/api/v1/discovery/import').send({ repositoryUrl: 'not-a-url' })).status).toBe(400);
    expect((await request(app).post('/api/v1/discovery/import').send({ owner: '..', repo: 'b' })).status).toBe(400);

    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(new Response('', { status: 429, headers: { 'x-ratelimit-remaining': '0' } }))
        .mockResolvedValueOnce(new Response('not found', { status: 404 }))
        .mockResolvedValueOnce(new Response('too big', { status: 200, headers: { 'content-length': String(MAX_STREAM_BYTES + 10) } }))
        .mockResolvedValueOnce(new Response(null, { status: 200 }))
        .mockResolvedValueOnce(new Response(leanZip, { status: 200 }))
        .mockResolvedValueOnce(
          new Response(fflate.zipSync({ '../evil.py': fflate.strToU8('x'), 'good.py': fflate.strToU8('y') }), { status: 200 }),
        ),
    );
    expect((await request(app).post('/api/v1/discovery/import').send({ owner: 'o', repo: 'r' })).status).toBe(429);
    expect((await request(app).post('/api/v1/discovery/import').send({ owner: 'o', repo: 'r' })).status).toBe(404);
    expect((await request(app).post('/api/v1/discovery/import').send({ owner: 'o', repo: 'r' })).status).toBe(413);
    expect((await request(app).post('/api/v1/discovery/import').send({ owner: 'o', repo: 'r' })).status).toBe(502);
    expect((await request(app).post('/api/v1/discovery/import').send({ repositoryUrl: 'https://github.com/o/r.git' })).status).toBe(200);
    expect((await request(app).post('/api/v1/discovery/import').send({ owner: 'o', repo: 'r' })).status).toBe(400);
  });

  it('covers proof-automation Express routes (/duper, /disprove, /extract-states, /simplify, /sync, /probe, /speculative, /paperproof)', async () => {
    const coord = new ProofCoordinator();
    const axle = new AxleAdvancedService();
    const sync = new BlueprintSyncService();
    const wsStore = new WorkspaceStore();
    wsStore.createWorkspace({ id: 'ws-pa', name: 'PA', description: '' });

    const app = express();
    app.use(express.json());
    app.use('/api/v1/proof', createProofAutomationRouter(coord, axle, sync, wsStore));
    app.use(centralErrorHandler);

    expect((await request(app).post('/api/v1/proof/duper').send({})).status).toBe(400);
    vi.spyOn(coord, 'isDuperEnabled').mockReturnValueOnce(false);
    expect((await request(app).post('/api/v1/proof/duper').send({ goal: 'True' })).status).toBe(503);
    vi.spyOn(coord, 'isDuperEnabled').mockReturnValue(true);
    vi.spyOn(coord, 'autoProve')
      .mockRejectedValueOnce(new Error('VALIDATION_FAILED: bad goal'))
      .mockRejectedValueOnce(new Error('TIMEOUT'))
      .mockRejectedValueOnce(new Error('unexpected failure'));
    expect((await request(app).post('/api/v1/proof/duper').send({ goal: 'True' })).status).toBe(400);
    expect((await request(app).post('/api/v1/proof/duper').send({ goal: 'True' })).status).toBe(408);
    expect((await request(app).post('/api/v1/proof/duper').send({ goal: 'True' })).status).toBe(500);

    // /disprove, /extract-states, /simplify errors + 400
    expect((await request(app).post('/api/v1/proof/disprove').send({})).status).toBe(400);
    expect((await request(app).post('/api/v1/proof/extract-states').send({})).status).toBe(400);
    expect((await request(app).post('/api/v1/proof/simplify').send({})).status).toBe(400);
    vi.spyOn(axle, 'disprove')
      .mockRejectedValueOnce(Object.assign(new Error('consent'), { code: 'CONSENT_REQUIRED' }))
      .mockRejectedValueOnce(Object.assign(new Error('rl'), { code: 'RATE_LIMITED', retryAfter: 5 }))
      .mockRejectedValueOnce(Object.assign(new Error('bad'), { status: 400 }))
      .mockRejectedValueOnce(new Error('boom'));
    expect((await request(app).post('/api/v1/proof/disprove').send({ statement: 'False' })).status).toBe(403);
    expect((await request(app).post('/api/v1/proof/disprove').send({ statement: 'False' })).status).toBe(429);
    expect((await request(app).post('/api/v1/proof/disprove').send({ statement: 'False' })).status).toBe(400);
    expect((await request(app).post('/api/v1/proof/disprove').send({ statement: 'False' })).status).toBe(500);

    vi.spyOn(axle, 'extractProofStates')
      .mockRejectedValueOnce(Object.assign(new Error('consent'), { status: 403 }))
      .mockRejectedValueOnce(new Error('boom'));
    expect((await request(app).post('/api/v1/proof/extract-states').send({ code: 'x' })).status).toBe(403);
    expect((await request(app).post('/api/v1/proof/extract-states').send({ code: 'x' })).status).toBe(500);

    vi.spyOn(axle, 'simplifyTheorem')
      .mockRejectedValueOnce(Object.assign(new Error('consent'), { status: 403 }))
      .mockRejectedValueOnce(new Error('boom'));
    expect((await request(app).post('/api/v1/proof/simplify').send({ code: 'x' })).status).toBe(403);
    expect((await request(app).post('/api/v1/proof/simplify').send({ code: 'x' })).status).toBe(500);

    // /workspaces/:id/blueprint/sync
    expect((await request(app).post('/api/v1/proof/workspaces/ws-pa/blueprint/sync').send({ mode: 'invalid' })).status).toBe(400);
    expect((await request(app).post('/api/v1/proof/workspaces/missing/blueprint/sync').send({ mode: 'extract' })).status).toBe(404);
    expect((await request(app).post('/api/v1/proof/workspaces/ws-pa/blueprint/sync').send({ mode: 'extract', files: [] })).status).toBe(200);

    // /probe & /speculative
    featureFlagRegistry.set('ENABLE_LEAN_BEAM', false);
    expect((await request(app).post('/api/v1/proof/probe').send({ text: 'rfl' })).status).toBe(503);
    expect((await request(app).post('/api/v1/proof/speculative').send({ tactics: ['rfl'] })).status).toBe(503);

    featureFlagRegistry.set('ENABLE_LEAN_BEAM', true);
    expect((await request(app).post('/api/v1/proof/probe').send({})).status).toBe(400);
    expect((await request(app).post('/api/v1/proof/speculative').send({ tactics: [] })).status).toBe(400);
    expect(
      (await request(app).post('/api/v1/proof/speculative').send({ tactics: ['1', '2', '3', '4', '5', '6', '7', '8', '9'] })).status,
    ).toBe(400);

    vi.spyOn(defaultLeanBeamClient, 'runAt')
      .mockRejectedValueOnce(new BridgeError('LEAN_BEAM_TOOLCHAIN_UNSUPPORTED', 'probe', { detail: 'bad tc' }))
      .mockRejectedValueOnce(new BridgeError('LEAN_BEAM_UNAVAILABLE', 'probe', { detail: 'down' }))
      .mockResolvedValueOnce({ valid: true, goalsBefore: ['g'], goalsAfter: [], errors: [], durationMs: 2 });
    expect((await request(app).post('/api/v1/proof/probe').send({ text: 'rfl' })).status).toBe(422);
    expect((await request(app).post('/api/v1/proof/probe').send({ text: 'rfl' })).status).toBe(503);
    expect((await request(app).post('/api/v1/proof/probe').send({ text: 'rfl' })).status).toBe(200);

    vi.spyOn(defaultLeanBeamClient, 'runAt').mockRejectedValue(
      new BridgeError('LEAN_BEAM_UNAVAILABLE', 'spec', { detail: 'down' }),
    );
    expect((await request(app).post('/api/v1/proof/speculative').send({ tactics: ['rfl', 'omega'] })).status).toBe(503);

    vi.spyOn(defaultLeanBeamClient, 'runAt').mockRejectedValue(
      new BridgeError('LEAN_BEAM_TOOLCHAIN_UNSUPPORTED', 'spec', { detail: 'tc' }),
    );
    expect((await request(app).post('/api/v1/proof/speculative').send({ tactics: ['rfl'] })).status).toBe(422);

    vi.spyOn(defaultLeanBeamClient, 'runAt').mockResolvedValue({
      valid: true,
      goalsBefore: ['⊢ True'],
      goalsAfter: [],
      errors: [],
      durationMs: 3,
    });
    expect((await request(app).post('/api/v1/proof/speculative').send({ text: 'trivial' })).status).toBe(200);

    // /paperproof
    vi.spyOn(defaultPaperproofClient, 'callTool')
      .mockResolvedValueOnce({ success: false, error: 'bad theorem' } as never)
      .mockResolvedValueOnce({ success: true, data: { steps: [] } } as never)
      .mockRejectedValueOnce(new Error('paperproof crash'));
    expect((await request(app).post('/api/v1/proof/paperproof').send({ action: 'steps', theoremName: 't' })).status).toBe(400);
    expect((await request(app).post('/api/v1/proof/paperproof').send({ force: true })).status).toBe(200);
    expect((await request(app).post('/api/v1/proof/paperproof').send({ force: true })).status).toBe(500);
  });

  it('covers server-provenance, replay store, assertPathContained, and hybrid-adjudicator full consensus matrix', () => {
    // canonicalizeJsonJcs
    expect(canonicalizeJsonJcs(null)).toBe('null');
    expect(canonicalizeJsonJcs(undefined)).toBe('null');
    expect(canonicalizeJsonJcs(true)).toBe('true');
    expect(canonicalizeJsonJcs(false)).toBe('false');
    expect(canonicalizeJsonJcs(-0)).toBe('0');
    expect(canonicalizeJsonJcs([1, undefined, 'a'])).toBe('[1,null,"a"]');
    expect(canonicalizeJsonJcs({ b: 2, a: 1, skip: undefined, fn: () => {} })).toBe('{"a":1,"b":2}');
    expect(() => canonicalizeJsonJcs(Infinity)).toThrow(/Non-finite/);
    expect(() => canonicalizeJsonJcs(BigInt(1))).toThrow(/Unsupported value type/);

    // resolveServerProvenanceKeyRing
    expect(() => resolveServerProvenanceKeyRing({ NODE_ENV: 'production', POLYGLOT_PROVENANCE_SECRET: 'short' })).toThrow(/CRITICAL SECURITY VIOLATION/);
    expect(() =>
      resolveServerProvenanceKeyRing({
        NODE_ENV: 'production',
        POLYGLOT_PROVENANCE_SECRET: 'A'.repeat(32),
        POLYGLOT_MULTI_INSTANCE: 'true',
      }),
    ).toThrow(/CRITICAL DEPLOYMENT VIOLATION/);
    expect(() =>
      resolveServerProvenanceKeyRing({
        NODE_ENV: 'production',
        POLYGLOT_PROVENANCE_SECRET: 'A'.repeat(32),
        POLYGLOT_PROVENANCE_PREVIOUS_SECRET: 'short',
      }),
    ).toThrow(/POLYGLOT_PROVENANCE_PREVIOUS_SECRET/);
    const prodRing = resolveServerProvenanceKeyRing({
      NODE_ENV: 'production',
      POLYGLOT_PROVENANCE_SECRET: 'A'.repeat(32),
      POLYGLOT_PROVENANCE_PREVIOUS_SECRET: 'B'.repeat(32),
      POLYGLOT_PROVENANCE_KEY_ID: 'k2',
      POLYGLOT_PROVENANCE_PREVIOUS_KEY_ID: 'k1',
    });
    expect(prodRing.active.keyId).toBe('k2');
    expect(prodRing.previous?.keyId).toBe('k1');

    // assertPathContained + symlink escape check
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'polyglot-contain-'));
    const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'polyglot-outside-'));
    try {
      expect(() => assertPathContained(tmpRoot, '')).toThrow(/Empty file path/);
      expect(() => assertPathContained(tmpRoot, 'a\0b')).toThrow(/Null byte/);
      expect(() => assertPathContained(tmpRoot, '/etc/passwd')).toThrow(/Absolute path/);
      expect(() => assertPathContained(tmpRoot, '../escape.lean')).toThrow(/escapes workspace/);
      const linkPath = path.join(tmpRoot, 'sym-out');
      fs.symlinkSync(outsideDir, linkPath, 'dir');
      expect(() => assertPathContained(tmpRoot, 'sym-out/secret.lean')).toThrow(/Symlink escape/);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
      fs.rmSync(outsideDir, { recursive: true, force: true });
    }

    // verifyServerExecutionProvenance negative + positive branches
    const ring: ProvenanceKeyRing = {
      active: { keyId: 'active-1', secret: 'S'.repeat(32) },
      previous: { keyId: 'prev-0', secret: 'P'.repeat(32) },
    };
    const nowMs = 1_750_000_000_000;
    const req: VerificationRequestV1 = {
      protocolVersion: CANONICAL_VERIFICATION_PROTOCOL,
      requestId: 'req-adj-1',
      scope: 'project',
      sourceDigest: sha256Hex('theorem th : True := trivial'),
      contextDigest: sha256Hex('ctx'),
      targetIds: ['th'],
      environment: {
        leanToolchain: 'v4.35.0-rc4',
        kiminaImageDigest: 'kim-img',
        lakeRunnerImageDigest: 'lake-img',
        manifestDigest: sha256Hex('manifest'),
      },
      axiomPolicyId: STANDARD_AXIOM_POLICY,
      requireConsensus: true,
    };

    const kimValid = makeSignedEvidence('kimina', req, ring, {}, {}, nowMs);
    const lakeValid = makeSignedEvidence('lake', req, ring, {}, {}, nowMs);

    expect(verifyServerExecutionProvenance(kimValid, undefined, { keyRing: ring, nowMs }).valid).toBe(false);
    expect(verifyServerExecutionProvenance(kimValid, { ...kimValid.provenance!, schemaVersion: 'v1' as never }, { keyRing: ring, nowMs }).valid).toBe(false);
    expect(verifyServerExecutionProvenance(kimValid, { ...kimValid.provenance!, issuer: 'bad' as never }, { keyRing: ring, nowMs }).valid).toBe(false);
    expect(verifyServerExecutionProvenance({ ...kimValid, engine: 'simulator' }, kimValid.provenance, { keyRing: ring, nowMs }).valid).toBe(false);
    expect(verifyServerExecutionProvenance(kimValid, { ...kimValid.provenance!, engine: 'lake' }, { keyRing: ring, nowMs }).valid).toBe(false);
    expect(verifyServerExecutionProvenance(kimValid, { ...kimValid.provenance!, nonce: 'short' }, { keyRing: ring, nowMs }).valid).toBe(false);
    expect(verifyServerExecutionProvenance(kimValid, { ...kimValid.provenance!, issuedAt: 'bad-date' }, { keyRing: ring, nowMs }).valid).toBe(false);
    expect(verifyServerExecutionProvenance(kimValid, { ...kimValid.provenance!, expiresAt: new Date(nowMs - 2000).toISOString() }, { keyRing: ring, nowMs }).valid).toBe(false);
    expect(verifyServerExecutionProvenance(kimValid, kimValid.provenance, { keyRing: ring, nowMs: nowMs + 100_000 }).valid).toBe(false);
    expect(verifyServerExecutionProvenance(kimValid, { ...kimValid.provenance!, issuedAt: new Date(nowMs + 60_000).toISOString(), expiresAt: new Date(nowMs + 120_000).toISOString() }, { keyRing: ring, nowMs }).valid).toBe(false);
    expect(verifyServerExecutionProvenance(kimValid, { ...kimValid.provenance!, keyId: 'retired' }, { keyRing: ring, nowMs }).valid).toBe(false);
    expect(verifyServerExecutionProvenance(kimValid, { ...kimValid.provenance!, signature: 'not-hex!' }, { keyRing: ring, nowMs }).valid).toBe(false);
    expect(verifyServerExecutionProvenance(kimValid, { ...kimValid.provenance!, signature: '0'.repeat(64) }, { keyRing: ring, nowMs }).valid).toBe(false);

    // Previous key acceptance
    const kimPrevKey = makeSignedEvidence('kimina', req, ring, {}, { keyId: 'prev-0' }, nowMs);
    expect(verifyServerExecutionProvenance(kimPrevKey, kimPrevKey.provenance, { keyRing: ring, nowMs }).valid).toBe(true);

    // SingleInstanceAtomicReplayStore: collisions, pruning & eviction
    const replay = new SingleInstanceAtomicReplayStore(2);
    expect(replay.tryConsumePair(kimValid.provenance!, { ...lakeValid.provenance!, provenanceId: kimValid.provenance!.provenanceId }, nowMs).ok).toBe(false);
    expect(replay.tryConsumePair(kimValid.provenance!, { ...lakeValid.provenance!, engine: 'kimina', nonce: kimValid.provenance!.nonce }, nowMs).ok).toBe(false);
    expect(replay.tryConsumePair(kimValid.provenance!, lakeValid.provenance!, nowMs).ok).toBe(true);
    expect(replay.tryConsumePair(kimValid.provenance!, lakeValid.provenance!, nowMs).ok).toBe(false);

    // evaluateComparability mismatches
    expect(evaluateComparability({ ...req, protocolVersion: 'bad' as never, axiomPolicyId: 'bad' }, { ...kimValid, engine: 'lake', requestId: 'other', sourceDigest: 'bad', toolchain: 'old', contextDigest: 'x', manifestDigest: 'y', imageDigest: 'z', targetIds: ['other'] }, lakeValid).comparable).toBe(false);

    // auditAxioms
    expect(auditAxioms({ status: 'failed', observedAxioms: [], allowedAxioms: [] }).passed).toBe(false);
    expect(auditAxioms({ status: 'not_run', observedAxioms: [], allowedAxioms: [] }).passed).toBe(false);
    expect(auditAxioms({ status: 'passed', observedAxioms: ['sorryAx'], allowedAxioms: ['propext'] }).passed).toBe(false);

    // adjudicateHybridConsensus paths
    expect(adjudicateHybridConsensus(req, { ...kimValid, outcome: 'simulated' }, lakeValid).verdict).toBe('unconfirmed');
    expect(adjudicateHybridConsensus(req, { ...kimValid, outcome: 'unavailable' }, lakeValid).verdict).toBe('unconfirmed');
    expect(adjudicateHybridConsensus(req, kimValid, { ...lakeValid, outcome: 'inconclusive' }).verdict).toBe('unconfirmed');
    expect(adjudicateHybridConsensus(req, kimValid, { ...lakeValid, requestId: 'mismatch' }).verdict).toBe('unconfirmed');

    // Valid confirmed_valid -> toAdjudicationResultV1
    const okRes = adjudicateHybridConsensus(req, kimValid, lakeValid, { keyRing: ring, nowMs });
    expect(okRes.verdict).toBe('confirmed_valid');
    expect(toAdjudicationResultV1(okRes).seal).toBe('SEAL_KERNEL_VERIFIED_TIER5');

    // Replay rejection on reuse
    expect(adjudicateHybridConsensus(req, kimValid, lakeValid, { keyRing: ring, nowMs }).verdict).toBe('unconfirmed');

    // Non-zero exitCode, sorry diagnostic, disallowed axiom, confirmed_invalid, disagreement
    const kBadExit = makeSignedEvidence('kimina', req, ring, { exitCode: 1 }, {}, nowMs);
    const lOk2 = makeSignedEvidence('lake', req, ring, {}, {}, nowMs);
    expect(adjudicateHybridConsensus(req, kBadExit, lOk2, { keyRing: ring, nowMs }).verdict).toBe('unconfirmed');

    const kSorryDiag = makeSignedEvidence('kimina', req, ring, { diagnostics: [{ severity: 'warning', message: 'uses sorry' }] }, {}, nowMs);
    const lOk3 = makeSignedEvidence('lake', req, ring, {}, {}, nowMs);
    expect(adjudicateHybridConsensus(req, kSorryDiag, lOk3, { keyRing: ring, nowMs }).verdict).toBe('unconfirmed');

    const kBadAx = makeSignedEvidence('kimina', req, ring, { axiomAudit: { status: 'passed', observedAxioms: ['Lean.ofReduceBool'], allowedAxioms: [...STANDARD_AXIOM_ALLOWLIST] } }, {}, nowMs);
    const lOk4 = makeSignedEvidence('lake', req, ring, {}, {}, nowMs);
    expect(adjudicateHybridConsensus(req, kBadAx, lOk4, { keyRing: ring, nowMs }).verdict).toBe('unconfirmed');

    const kRej = makeSignedEvidence('kimina', req, ring, { outcome: 'rejected' }, {}, nowMs);
    const lRej = makeSignedEvidence('lake', req, ring, { outcome: 'rejected' }, {}, nowMs);
    const rejRes = adjudicateHybridConsensus(req, kRej, lRej, { keyRing: ring, nowMs });
    expect(rejRes.verdict).toBe('confirmed_invalid');
    expect(toAdjudicationResultV1(rejRes).consensusAchieved).toBe(true);

    const kDis = makeSignedEvidence('kimina', req, ring, { outcome: 'accepted' }, {}, nowMs);
    const lDis = makeSignedEvidence('lake', req, ring, { outcome: 'rejected' }, {}, nowMs);
    expect(adjudicateHybridConsensus(req, kDis, lDis, { keyRing: ring, nowMs }).verdict).toBe('unconfirmed');

    const adj = new HybridAdjudicator();
    expect(adj.adjudicate({ source: 'theorem x : True := sorry' }).reason).toMatch(/sorry/);
    expect(adj.adjudicate({ source: 'theorem x : True := trivial' }).verified).toBe(false);
  });

  it('covers error/edge branches on workspaces, files, workspace archive, projects, and auth routes', async () => {
    const app = express();
    app.use(express.json());
    const wsStore = new WorkspaceStore();
    wsStore.createWorkspace({ id: 'ws-e2e', name: 'E2E', description: '' });
    const simRunner = new LeanProjectRunner({ mode: 'simulator', runnerUrl: 'http://127.0.0.1:9999', timeoutMs: 500 });

    app.use('/api/v1/workspaces', createWorkspacesRouter(wsStore));
    app.use('/api/v1/files', createFilesRouter());
    app.use('/api/v1/workspace', createWorkspaceArchiveRouter());
    app.use('/api/v1/projects', createProjectsRouter(simRunner));
    app.use('/api/v1/auth', createPublicAuthRouter());
    app.use('/api/v1/auth', authMiddleware, createProtectedAuthRouter());
    app.use(centralErrorHandler);

    // workspaces error branches
    expect((await request(app).post('/api/v1/workspaces').send({})).status).toBe(400);
    expect((await request(app).get('/api/v1/workspaces/missing')).status).toBe(404);
    expect((await request(app).get('/api/v1/workspaces/missing/blueprint')).status).toBe(404);
    expect((await request(app).post('/api/v1/workspaces/ws-e2e/blueprint/extract').send({})).status).toBe(400);
    expect((await request(app).post('/api/v1/workspaces/ws-e2e/blueprint/claim').send({})).status).toBe(400);
    expect((await request(app).post('/api/v1/workspaces/ws-e2e/blueprint/release').send({})).status).toBe(400);
    expect((await request(app).post('/api/v1/workspaces/ws-e2e/blueprint/verify').send({})).status).toBe(400);
    expect((await request(app).get('/api/v1/workspaces/missing/ledger')).status).toBe(404);
    expect((await request(app).post('/api/v1/workspaces/missing/ledger').send({ author: 'a', type: 'note' })).status).toBe(404);

    // files validation & error branches
    expect((await request(app).post('/api/v1/files/archive').send({ files: [] })).status).toBe(400);
    expect((await request(app).post('/api/v1/files/preview').send({})).status).toBe(400);
    const badPrev = await request(app).post('/api/v1/files/preview').send({ archiveBase64: 'bm90LWEtemlw' });
    expect(badPrev.body.valid).toBe(false);
    expect((await request(app).post('/api/v1/files/extract').send({})).status).toBe(400);
    expect((await request(app).post('/api/v1/files/extract').send({ archiveBase64: 'bm90LWEtemlw' })).status).toBe(500);
    expect([404, 500]).toContain((await request(app).post('/api/v1/files/missing.py/restore').send({})).status);

    // workspace archive feature disabled & missing archive
    featureFlagRegistry.set('ENABLE_WORKSPACE_ARCHIVE', false);
    expect((await request(app).post('/api/v1/workspace/export').send({ workspaceId: 'w' })).status).toBe(404);
    expect((await request(app).post('/api/v1/workspace/inspect').send({ archiveBase64: 'abc' })).status).toBe(404);
    expect((await request(app).post('/api/v1/workspace/restore').send({ archiveBase64: 'abc' })).status).toBe(404);
    featureFlagRegistry.set('ENABLE_WORKSPACE_ARCHIVE', true);
    expect((await request(app).post('/api/v1/workspace/inspect').send({})).status).toBe(400);
    expect((await request(app).post('/api/v1/workspace/inspect').send({ archivePath: '/etc/passwd' })).status).toBe(403);
    expect((await request(app).post('/api/v1/workspace/inspect').send({ archivePath: '/tmp/polyglot-archives/missing.polyglot' })).status).toBe(404);
    expect((await request(app).post('/api/v1/workspace/restore').send({})).status).toBe(400);
    expect((await request(app).post('/api/v1/workspace/restore').send({ archivePath: '/tmp/polyglot-archives/missing.polyglot' })).status).toBe(404);

    // projects error branches
    expect((await request(app).post('/api/v1/projects/lean/upload').send({})).status).toBe(400);
    expect((await request(app).post('/api/v1/projects/lean/build').send({})).status).toBe(400);
    expect((await request(app).get('/api/v1/projects/lean/build-stream?sessionId=bad')).status).toBe(400);
    expect((await request(app).post('/api/v1/projects/lean/session/bad/pin').send({})).status).toBe(400);
    expect((await request(app).get('/api/v1/projects/lean/session/bad')).status).toBe(400);
    expect((await request(app).get('/api/v1/projects/lean/files?sessionId=bad')).status).toBe(400);
    expect((await request(app).delete('/api/v1/projects/bad')).status).toBe(400);
    featureFlagRegistry.set('ENABLE_LSPEC_CI_TEMPLATE', false);
    expect((await request(app).post('/api/v1/projects/proj1/lspec-ci-template').send({})).status).toBe(503);
    featureFlagRegistry.set('ENABLE_LSPEC_CI_TEMPLATE', true);
    expect((await request(app).post('/api/v1/projects/bad$id/lspec-ci-template').send({})).status).toBe(400);

    // auth validation error branches
    expect((await request(app).post('/api/v1/auth/bootstrap').send({ username: 'x' })).status).toBe(400);
    expect((await request(app).post('/api/v1/auth/login').send({ unexpected: true })).status).toBe(400);
  });
});
