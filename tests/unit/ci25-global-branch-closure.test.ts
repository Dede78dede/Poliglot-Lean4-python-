/**
 * CI #25 Global Branch Closure Suite
 *
 * Exercises remaining real edge-case, error-handling, and fail-closed branches in:
 * 1. `server/src/routes/lean.ts`
 * 2. `server/src/runners/lean-runner-daemon.ts`
 * 3. `server/src/services/verification/consensus-orchestrator.ts`
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import http, { type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLeanRouter } from '../../server/src/routes/lean';
import {
  AXIOM_AUDIT_SCHEMA_VERSION,
  assertSafeSessionDirectory,
  buildAxiomAuditEnvelope,
  buildIsolatedAxiomAuditEnvelope,
  createLeanRunnerServer,
  defaultRunSmokeCheck,
  verifyAxiomAuditEnvelopeDigest,
  type LeanAxiomAuditEnvelope,
} from '../../server/src/runners/lean-runner-daemon';
import {
  KiminaClientProxy,
  KiminaTimeoutError,
} from '../../server/src/services/kimina-client-proxy';
import { LeanProjectRunner } from '../../server/src/services/lean-project-runner';
import { ConsensusExecutionOrchestrator } from '../../server/src/services/verification/consensus-orchestrator';
import {
  CANONICAL_VERIFICATION_PROTOCOL,
  STANDARD_AXIOM_ALLOWLIST,
  type EngineEvidence,
  type VerificationRequestV1,
} from '../../server/src/services/verification/hybrid-adjudicator';
import {
  PROVENANCE_ISSUER,
  PROVENANCE_MAX_AGE_MS,
  PROVENANCE_MAX_CLOCK_SKEW_MS,
  PROVENANCE_SCHEMA_VERSION,
  SingleInstanceAtomicReplayStore,
  assertPathContained,
  buildCanonicalProvenancePayload,
  sha256Hex,
  verifyServerExecutionProvenance,
  type ProvenanceKeyRing,
  type ProvenanceSubject,
  type ServerExecutionProvenance,
} from '../../server/src/services/verification/server-provenance';
import {
  evaluateStoredTokenRecord,
  readTokenVaultFileOrQuarantine,
  writeTokenVaultFileAtomic,
} from '../../server/src/services/auth/token-vault-storage';
import {
  applyStagedArchiveEntries,
  stageAndMigrateArchiveBlueprint,
  stageAndVerifyArchiveEntries,
} from '../../server/src/services/workspace/workspace-archive-migration';
import { createFemevRunnerServer } from '../../server/src/runners/femev-runner-daemon';
import { canonicalizeProjectPayload } from '../../shared/crypto/sha256';
import { ENGINE_MODES } from '../../shared/types/verification-ui';

const VALID_IMAGE_DIGEST_A = `ghcr.io/polyglot/lean-runner@sha256:${sha256Hex('lean-image-a')}`;
const VALID_IMAGE_DIGEST_B = `ghcr.io/polyglot/lean-runner@sha256:${sha256Hex('lean-image-b')}`;
const VALID_KIMINA_DIGEST = `ghcr.io/polyglot/kimina@sha256:${sha256Hex('kimina-image-a')}`;
const VALID_MANIFEST_DIGEST = sha256Hex('manifest-v1');
const VALID_CONTEXT_DIGEST = sha256Hex('context-v1');
const TEST_SECRET = sha256Hex('ci25-provenance-hmac-secret-key-material');

function withEnv(overrides: Record<string, string | undefined>, fn: () => Promise<void>): Promise<void> {
  const prev: Record<string, string | undefined> = {};
  for (const key of Object.keys(overrides)) {
    prev[key] = process.env[key];
    const next = overrides[key];
    if (next === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = next;
    }
  }
  return fn().finally(() => {
    for (const [key, value] of Object.entries(prev)) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  });
}

async function startHttpServer(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address() as AddressInfo;
  return `http://127.0.0.1:${addr.port}`;
}

function makeBaseConsensusBody(sourceDigest: string, overrides: Record<string, unknown> = {}) {
  return {
    protocolVersion: CANONICAL_VERIFICATION_PROTOCOL,
    requestId: 'req-ci25-001',
    scope: 'snippet',
    sourceDigest,
    environment: {
      leanToolchain: 'v4.35.0',
    },
    axiomPolicyId: 'polyglot.axioms.standard.v1',
    requireConsensus: true,
    ...overrides,
  };
}

function makeVerificationReq(sourceDigest: string, overrides: Partial<VerificationRequestV1> = {}): VerificationRequestV1 {
  return {
    protocolVersion: CANONICAL_VERIFICATION_PROTOCOL,
    requestId: 'req-orch-001',
    scope: 'project',
    sourceDigest,
    environment: {
      leanToolchain: 'v4.35.0',
    },
    axiomPolicyId: 'polyglot.axioms.standard.v1',
    requireConsensus: true,
    ...overrides,
  };
}

describe('CI #25 Branch Closure — Lean Router', () => {
  it('handles /execute correlationId header fallback, success/sorries/non-simulated, timeout, and empty upstream error', async () => {
    const proxy = new KiminaClientProxy({
      mode: ENGINE_MODES.REAL,
      baseUrl: 'http://127.0.0.1:1',
      timeoutMs: 1000,
    });
    const app = express();
    app.use(express.json());
    app.use('/api/v1/lean', createLeanRouter(proxy));

    const verifySpy = vi.spyOn(proxy, 'verify');

    // Non-simulated clean result with x-correlation-id fallback
    verifySpy.mockResolvedValueOnce({
      stdout: 'ok',
      stderr: '',
      exitCode: 0,
      durationMs: 12,
      verified: false,
      simulated: false,
      sorries: [],
      diagnostics: [],
    });
    const okRes = await request(app)
      .post('/api/v1/lean/execute')
      .set('x-correlation-id', 'corr-hdr-123')
      .send({ code: 'theorem t : True := trivial' });
    expect(okRes.status).toBe(200);
    expect(okRes.body.success).toBe(true);
    expect(okRes.body.engine).toBe('kimina');
    expect(okRes.body.requestId).toBe('corr-hdr-123');
    expect(okRes.body.verified).toBe(false);

    // Non-simulated result containing sorry -> success: false and generated UUID requestId
    verifySpy.mockResolvedValueOnce({
      stdout: '',
      stderr: 'warning: sorry',
      exitCode: 0,
      durationMs: 9,
      verified: false,
      simulated: false,
      sorries: [{ line: 1, column: 1, message: 'declaration uses sorry' }],
      diagnostics: [],
    });
    const sorryRes = await request(app)
      .post('/api/v1/lean/execute')
      .send({ code: 'theorem t : True := by sorry' });
    expect(sorryRes.status).toBe(200);
    expect(sorryRes.body.success).toBe(false);
    expect(typeof sorryRes.body.requestId).toBe('string');
    expect(sorryRes.body.requestId.length).toBeGreaterThan(10);

    // Timeout branch
    verifySpy.mockRejectedValueOnce(new KiminaTimeoutError(1000));
    const timeoutRes = await request(app)
      .post('/api/v1/lean/execute')
      .send({ code: 'theorem t : True := trivial', timeoutMs: 1000 });
    expect(timeoutRes.status).toBe(408);

    // Upstream error with empty message -> fallback detail
    verifySpy.mockRejectedValueOnce(new Error(''));
    const errRes = await request(app)
      .post('/api/v1/lean/execute')
      .send({ code: 'theorem t : True := trivial' });
    expect(errRes.status).toBe(502);
    expect(errRes.body.detail).toBe('Unknown error');
  });

  it('handles /consensus whitespace-only empty payload, invalid digest, canonicalization failure, digest mismatch, preflight reject, snippet and sorted project modes', async () => {
    const proxy = new KiminaClientProxy({
      mode: ENGINE_MODES.SIMULATED,
      baseUrl: 'http://127.0.0.1:1',
      timeoutMs: 2500,
    });
    const runner = new LeanProjectRunner({
      mode: ENGINE_MODES.SIMULATED,
      runnerUrl: 'http://127.0.0.1:1',
      timeoutMs: 2500,
    });
    const app = express();
    app.use(express.json());
    app.use('/api/v1/lean', createLeanRouter(proxy, runner));

    const validDigest = sha256Hex('theorem clean : True := trivial');

    // Whitespace-only code with no files -> rejected with RFC 9457 HTTP 400
    const emptyRes = await request(app)
      .post('/api/v1/lean/consensus')
      .send(makeBaseConsensusBody(validDigest, { code: '   ' }));
    expect(emptyRes.status).toBe(400);
    expect(emptyRes.body.type).toContain('invalid-consensus-payload');

    // Invalid SHA-256 digest format
    const badDigestRes = await request(app)
      .post('/api/v1/lean/consensus')
      .send(makeBaseConsensusBody('not-a-sha256', { code: 'theorem clean : True := trivial' }));
    expect(badDigestRes.status).toBe(400);

    // Duplicate/invalid project path triggers canonicalizeProjectPayload catch branch
    const badFiles = [
      { path: '../escape.lean', content: 'theorem a : True := trivial' },
    ];
    const badPathRes = await request(app)
      .post('/api/v1/lean/consensus')
      .send(makeBaseConsensusBody(validDigest, { scope: 'project', files: badFiles }));
    expect(badPathRes.status).toBe(400);
    expect(badPathRes.body.type).toContain('invalid-project-paths');

    // Digest mismatch in project mode
    const files = [
      { path: 'b.lean', content: 'theorem b : True := trivial' },
      { path: 'README.md', content: '# notes' },
      { path: 'a.lean', content: 'theorem a : True := trivial' },
    ];
    const projectDigest = sha256Hex(canonicalizeProjectPayload(files));
    const mismatchRes = await request(app)
      .post('/api/v1/lean/consensus')
      .send(makeBaseConsensusBody(sha256Hex('different-payload'), { scope: 'project', files }));
    expect(mismatchRes.status).toBe(400);
    expect(mismatchRes.body.type).toContain('digest-mismatch');

    // Preflight rejection in project mode (contains sorry)
    const sorryFiles = [{ path: 'Main.lean', content: 'theorem t : True := by sorry' }];
    const sorryDigest = sha256Hex(canonicalizeProjectPayload(sorryFiles));
    const preflightRes = await request(app)
      .post('/api/v1/lean/consensus')
      .send(makeBaseConsensusBody(sorryDigest, { scope: 'project', files: sorryFiles }));
    expect(preflightRes.status).toBe(422);

    // Valid snippet mode (sessionId + timeoutMs omitted)
    const snippetCode = 'theorem clean : True := trivial';
    const snippetRes = await request(app)
      .post('/api/v1/lean/consensus')
      .send(makeBaseConsensusBody(sha256Hex(snippetCode), { code: snippetCode }));
    expect(snippetRes.status).toBe(200);
    expect(snippetRes.body.consensusAchieved).toBe(false);

    // Valid sorted project mode with mixed .lean and non-.lean files
    const projRes = await request(app)
      .post('/api/v1/lean/consensus')
      .send(makeBaseConsensusBody(projectDigest, { scope: 'project', files, sessionId: crypto.randomUUID(), timeoutMs: 1200 }));
    expect(projRes.status).toBe(200);
    expect(projRes.body.enginesConsulted).toEqual(['kimina', 'lake']);
  });
});

describe('CI #25 Branch Closure — Lean Runner Daemon', () => {
  const servers: Server[] = [];
  const tempDirs: string[] = [];

  afterEach(async () => {
    while (servers.length > 0) {
      const s = servers.pop();
      if (s) await new Promise<void>((resolve) => s.close(() => resolve()));
    }
    while (tempDirs.length > 0) {
      const d = tempDirs.pop();
      if (d) fs.rmSync(d, { recursive: true, force: true });
    }
  });

  it('covers pure axiom envelope, digest validation, and safe session path edge cases', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ci25-safe-'));
    tempDirs.push(tmp);

    // assertSafeSessionDirectory rejects '.' (empty rel) and invalid ids
    expect(() => assertSafeSessionDirectory(tmp, '')).toThrow(/INVALID_SESSION_ID/);
    expect(() => assertSafeSessionDirectory(tmp, '..')).toThrow(/INVALID_SESSION_ID/);

    // buildIsolatedAxiomAuditEnvelope: empty target skipped, duplicate target, inconclusive status, empty axiom skipped
    const isolated = buildIsolatedAxiomAuditEnvelope(
      [
        { target: '   ', status: 'audited', axioms: ['propext'] },
        { target: 'thm_a', status: 'audited', axioms: ['propext', '  '] },
        { target: 'thm_a', status: 'inconclusive', axioms: ['Quot.sound'] },
      ],
      { expectedTargets: ['thm_a', 'thm_b', '  '] },
    );
    expect(isolated.status).toBe('incomplete');
    expect(isolated.source).toBe('isolated_kernel_channel');
    expect(isolated.duplicateTargets).toEqual(['thm_a']);
    expect(isolated.missingTargets).toEqual(['thm_b']);
    expect(isolated.observedAxioms).toEqual(['Quot.sound', 'propext']);
    expect(verifyAxiomAuditEnvelopeDigest(isolated)).toBe(true);

    // buildAxiomAuditEnvelope: unnamed axiom lines, trailing comma, duplicate named target, missing target
    const mixedOutput = [
      'depends on axioms: [propext, , Quot.sound]',
      'does not depend on any axioms',
      "'thm_dup' depends on axioms: [propext]",
      "'thm_dup' does not depend on any axioms",
    ].join('\n');
    const mixedEnv = buildAxiomAuditEnvelope(mixedOutput, {
      expectedTargets: ['thm_dup', 'thm_missing'],
      requestId: 'req-env-1',
      sourceDigest: sha256Hex('src'),
      manifestDigest: VALID_MANIFEST_DIGEST,
      toolchain: 'v4.35.0',
      runnerImageDigest: VALID_IMAGE_DIGEST_A,
    });
    expect(mixedEnv.status).toBe('incomplete');
    expect(mixedEnv.duplicateTargets).toEqual(['thm_dup']);
    expect(mixedEnv.missingTargets).toEqual(['thm_missing']);
    expect(verifyAxiomAuditEnvelopeDigest(mixedEnv)).toBe(true);

    // verifyAxiomAuditEnvelopeDigest guard clauses
    const badSchema: LeanAxiomAuditEnvelope = {
      ...mixedEnv,
      schemaVersion: 'wrong.version' as typeof AXIOM_AUDIT_SCHEMA_VERSION,
    };
    expect(verifyAxiomAuditEnvelopeDigest(badSchema)).toBe(false);

    const badArray: LeanAxiomAuditEnvelope = { ...mixedEnv };
    Reflect.set(badArray, 'observedAxioms', 'not-an-array');
    expect(verifyAxiomAuditEnvelopeDigest(badArray)).toBe(false);

    const badDeclCount: LeanAxiomAuditEnvelope = {
      ...mixedEnv,
      declarationsAudited: -1,
    };
    expect(verifyAxiomAuditEnvelopeDigest(badDeclCount)).toBe(false);

    const unreportedClaim: LeanAxiomAuditEnvelope = {
      ...mixedEnv,
      source: 'unreported',
      status: 'reported',
    };
    expect(verifyAxiomAuditEnvelopeDigest(unreportedClaim)).toBe(false);
  });

  it('covers /health, /readyz, /build error/auth/body/audit paths, 404, and 500 handler catch', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ci25-daemon-'));
    tempDirs.push(tmp);

    // Production fail-closed when authToken is empty
    const prodServer = createLeanRunnerServer({
      sessionStoreRoot: tmp,
      mathlibCacheDir: tmp,
      authToken: '',
      isProduction: true,
      imageDigest: VALID_IMAGE_DIGEST_A,
      installedToolchains: ['v4.35.0'],
      buildTimeoutMs: Number.NaN,
      runSmokeCheck: async () => ({
        ok: true,
        availableToolchains: ['v4.35.0'],
      }),
      executeBuild: async () => ({
        stdout: '',
        stderr: '',
        exitCode: 0,
        durationMs: 5,
      }),
    });
    servers.push(prodServer);
    const prodUrl = await startHttpServer(prodServer);

    // /health
    const healthRes = await fetch(`${prodUrl}/health`);
    expect(healthRes.status).toBe(200);

    // /readyz with default toolchainsAvailable/smokeBuildPassed derivation & imageDigest present
    const readyRes = await fetch(`${prodUrl}/readyz`);
    expect(readyRes.status).toBe(200);
    const readyJson = (await readyRes.json()) as Record<string, unknown>;
    expect(readyJson['imageDigestConfigured']).toBe(true);
    expect(readyJson['imageDigest']).toBe(VALID_IMAGE_DIGEST_A);

    // /build fails closed with 401 in production with no authToken
    const unauthRes = await fetch(`${prodUrl}/build`, { method: 'POST', body: '{}' });
    expect(unauthRes.status).toBe(401);

    // Unknown route -> 404
    const notFoundRes = await fetch(`${prodUrl}/nope`);
    expect(notFoundRes.status).toBe(404);

    // Authenticated server covering body validation, 409, 413, isolated audit, and expectedTargets fallback
    const server = createLeanRunnerServer({
      sessionStoreRoot: tmp,
      mathlibCacheDir: tmp,
      authToken: 'tok-ci25',
      imageDigest: VALID_IMAGE_DIGEST_A,
      installedToolchains: ['v4.35.0'],
      buildTimeoutMs: 0,
      runSmokeCheck: async () => ({
        ok: false,
        availableToolchains: [],
      }),
      executeBuild: async (req) => {
        if (req.target === 'isolated') {
          return {
            stdout: '',
            stderr: '',
            exitCode: 0,
            durationMs: 7,
            memoryBytes: 1024,
            isolatedAxiomAudit: {
              targetRecords: [{ target: 't1', status: 'audited', axioms: ['propext'] }],
            },
          };
        }
        return {
          stdout: 'build finished',
          stderr: '',
          exitCode: 0,
          durationMs: 4,
        };
      },
    });
    servers.push(server);
    const baseUrl = await startHttpServer(server);
    const authHeaders = {
      'Content-Type': 'application/json',
      Authorization: 'Bearer tok-ci25',
    };

    // /readyz not_ready fallback error message when detail is omitted
    const notReadyRes = await fetch(`${baseUrl}/readyz`);
    expect(notReadyRes.status).toBe(503);
    const notReadyJson = (await notReadyRes.json()) as { error: string };
    expect(notReadyJson.error).toContain('smoke verification failed');

    // Empty body -> invalid session path (400)
    const emptyBodyRes = await fetch(`${baseUrl}/build`, { method: 'POST', headers: authHeaders, body: '' });
    expect(emptyBodyRes.status).toBe(400);

    // Non-object JSON array -> 400
    const arrayBodyRes = await fetch(`${baseUrl}/build`, { method: 'POST', headers: authHeaders, body: '[]' });
    expect(arrayBodyRes.status).toBe(400);

    // Malformed JSON -> 400
    const badJsonRes = await fetch(`${baseUrl}/build`, { method: 'POST', headers: authHeaders, body: '{bad' });
    expect(badJsonRes.status).toBe(400);

    // Invalid target -> 400
    const badTargetRes = await fetch(`${baseUrl}/build`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ sessionId: 'sess-1', target: '../bad' }),
    });
    expect(badTargetRes.status).toBe(400);

    // Toolchain not installed -> 409
    const badTcRes = await fetch(`${baseUrl}/build`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ sessionId: 'sess-1', target: 'default', toolchain: 'v9.99.9' }),
    });
    expect(badTcRes.status).toBe(409);

    // Oversized payload -> 413
    const bigPayload = JSON.stringify({ sessionId: 'sess-1', pad: 'x'.repeat(2 * 1024 * 1024 + 32) });
    const bigRes = await new Promise<number>((resolve, reject) => {
      const parsed = new URL(`${baseUrl}/build`);
      const req = http.request(
        {
          hostname: parsed.hostname,
          port: Number(parsed.port),
          path: parsed.pathname,
          method: 'POST',
          headers: {
            ...authHeaders,
            'Content-Length': Buffer.byteLength(bigPayload),
          },
        },
        (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        },
      );
      req.on('error', reject);
      req.end(bigPayload);
    });
    expect(bigRes).toBe(413);

    // Isolated axiom audit channel + full binding fields + invalid expectedTargets entry filtered
    const isoRes = await fetch(`${baseUrl}/build`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        sessionId: 'sess-1',
        target: 'isolated',
        toolchain: 'v4.35.0',
        requestId: 'req-iso-1',
        sourceDigest: sha256Hex('src'),
        manifestDigest: VALID_MANIFEST_DIGEST,
        expectedTargets: ['t1', 123, '../bad'],
      }),
    });
    expect(isoRes.status).toBe(200);
    const isoJson = (await isoRes.json()) as {
      memoryBytes: number;
      axioms: string[];
      axiomAuditEnvelope: LeanAxiomAuditEnvelope;
    };
    expect(isoJson.memoryBytes).toBe(1024);
    expect(isoJson.axioms).toEqual(['propext']);
    expect(isoJson.axiomAuditEnvelope.source).toBe('isolated_kernel_channel');
    expect(isoJson.axiomAuditEnvelope.status).toBe('reported');

    // Missing isolated channel when expectedTargets provided -> fails closed as not_reported
    const fallbackIsoRes = await fetch(`${baseUrl}/build`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        sessionId: 'sess-1',
        target: 'default',
        toolchain: 'v4.35.0',
        expectedTargets: ['t1'],
      }),
    });
    expect(fallbackIsoRes.status).toBe(200);
    const fallbackIsoJson = (await fallbackIsoRes.json()) as { axiomAuditEnvelope: LeanAxiomAuditEnvelope };
    expect(fallbackIsoJson.axiomAuditEnvelope.status).toBe('not_reported');

    // createLeanRunnerServer catch branch (500 INTERNAL_RUNNER_ERROR)
    const crashServer = createLeanRunnerServer({
      sessionStoreRoot: tmp,
      mathlibCacheDir: tmp,
      authToken: 'tok-ci25',
      installedToolchains: ['v4.35.0'],
      runSmokeCheck: async () => {
        throw new Error('boom-smoke');
      },
    });
    servers.push(crashServer);
    const crashUrl = await startHttpServer(crashServer);
    const crashRes = await fetch(`${crashUrl}/readyz`);
    expect(crashRes.status).toBe(500);
    const crashJson = (await crashRes.json()) as { error: string; detail: string };
    expect(crashJson.error).toBe('INTERNAL_RUNNER_ERROR');
    expect(crashJson.detail).toBe('boom-smoke');
  });

  it('covers defaultRunSmokeCheck when elan toolchain list succeeds with no matching toolchain', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ci25-smoke-'));
    tempDirs.push(tmp);
    const binDir = path.join(tmp, 'bin');
    fs.mkdirSync(binDir, { recursive: true });
    fs.writeFileSync(
      path.join(binDir, 'elan'),
      '#!/bin/sh\necho "leanprover/lean4:v4.0.0"\nexit 0\n',
      { mode: 0o755 },
    );

    await withEnv({ PATH: binDir }, async () => {
      const smoke = await defaultRunSmokeCheck(['v4.35.0']);
      expect(smoke.ok).toBe(false);
      expect(smoke.toolchainsAvailable).toBe(false);
      expect(smoke.availableToolchains).toEqual([]);
    });
  });
});

describe('CI #25 Branch Closure — ConsensusExecutionOrchestrator', () => {
  const sourceDigest = sha256Hex('theorem ok : True := trivial');

  function makeAcceptedEvidence(
    engine: 'kimina' | 'lake',
    req: VerificationRequestV1,
    imageDigest?: string,
  ): Omit<EngineEvidence, 'provenance'> {
    return {
      engine,
      contractVersion: CANONICAL_VERIFICATION_PROTOCOL,
      outcome: 'accepted',
      requestId: req.requestId,
      sourceDigest: req.sourceDigest,
      ...(req.contextDigest !== undefined ? { contextDigest: req.contextDigest } : {}),
      ...(req.environment.manifestDigest !== undefined ? { manifestDigest: req.environment.manifestDigest } : {}),
      ...(req.targetIds !== undefined ? { targetIds: req.targetIds } : {}),
      toolchain: req.environment.leanToolchain,
      durationMs: 10,
      exitCode: 0,
      diagnostics: [],
      axiomAudit: {
        status: 'passed',
        observedAxioms: ['propext'],
        allowedAxioms: [...STANDARD_AXIOM_ALLOWLIST],
      },
      ...(imageDigest !== undefined ? { imageDigest } : {}),
    };
  }

  it('covers rejected promises (Error and non-Error), conflicting digests, missing digest, non-immutable prod digest, and valid provenance signing', async () => {
    const proxy = new KiminaClientProxy({
      mode: ENGINE_MODES.REAL,
      baseUrl: 'http://127.0.0.1:1',
      timeoutMs: 1000,
    });
    const runner = new LeanProjectRunner({
      mode: ENGINE_MODES.REAL,
      runnerUrl: 'http://127.0.0.1:1',
      timeoutMs: 1000,
    });
    const orchestrator = new ConsensusExecutionOrchestrator(proxy, runner);

    const verifySpy = vi.spyOn(proxy, 'verify');
    const buildSpy = vi.spyOn(runner, 'build');
    const kiminaEvSpy = vi.spyOn(proxy, 'toEngineEvidence');
    const lakeEvSpy = vi.spyOn(runner, 'toEngineEvidence');

    const reqWithMeta = makeVerificationReq(sourceDigest, {
      contextDigest: VALID_CONTEXT_DIGEST,
      environment: { leanToolchain: 'v4.35.0', manifestDigest: VALID_MANIFEST_DIGEST },
      targetIds: ['thm_main'],
    });

    // 1. Both rejected (Error and non-Error string)
    verifySpy.mockRejectedValueOnce(new Error('kimina down'));
    buildSpy.mockRejectedValueOnce('lake string failure');
    const bothRejected = await orchestrator.executeConsensus({
      verificationReq: reqWithMeta,
      kiminaSource: 'theorem ok : True := trivial',
      lakeFiles: [],
      sessionId: 'sess-orch-1',
      timeoutMs: 1000,
    });
    expect(bothRejected.consensusAchieved).toBe(false);
    expect(bothRejected.verdict).toBe('unconfirmed');

    // 2. Conflicting image digest & missing image digest in dev
    await withEnv(
      {
        NODE_ENV: 'test',
        KIMINA_SERVER_IMAGE: VALID_KIMINA_DIGEST,
        LEAN_RUNNER_IMAGE_DIGEST: undefined,
      },
      async () => {
        verifySpy.mockResolvedValueOnce({
          stdout: '',
          stderr: '',
          exitCode: 0,
          durationMs: 5,
          verified: true,
          simulated: false,
        });
        buildSpy.mockResolvedValueOnce({
          status: 'success',
          stdout: '',
          stderr: '',
          exitCode: 0,
          durationMs: 5,
          verified: true,
          fallback: false,
        });
        kiminaEvSpy.mockReturnValueOnce(makeAcceptedEvidence('kimina', reqWithMeta, VALID_IMAGE_DIGEST_B));
        lakeEvSpy.mockReturnValueOnce(makeAcceptedEvidence('lake', reqWithMeta, undefined));
        const res = await orchestrator.executeConsensus({
          verificationReq: reqWithMeta,
          kiminaSource: 'theorem ok : True := trivial',
          lakeFiles: [],
          sessionId: 'sess-orch-2',
          timeoutMs: 1000,
        });
        expect(res.consensusAchieved).toBe(false);
      },
    );

    // 3. Production rejects mutable tag digest
    await withEnv(
      {
        NODE_ENV: 'production',
        KIMINA_SERVER_IMAGE: 'ghcr.io/polyglot/kimina:v1',
        LEAN_RUNNER_IMAGE_DIGEST: undefined,
      },
      async () => {
        verifySpy.mockResolvedValueOnce({
          stdout: '',
          stderr: '',
          exitCode: 0,
          durationMs: 5,
          verified: true,
          simulated: false,
        });
        buildSpy.mockResolvedValueOnce({
          status: 'success',
          stdout: '',
          stderr: '',
          exitCode: 0,
          durationMs: 5,
          verified: true,
          fallback: false,
        });
        kiminaEvSpy.mockReturnValueOnce(makeAcceptedEvidence('kimina', reqWithMeta, 'ghcr.io/polyglot/kimina:v1'));
        lakeEvSpy.mockReturnValueOnce(makeAcceptedEvidence('lake', reqWithMeta, undefined));
        const res = await orchestrator.executeConsensus({
          verificationReq: reqWithMeta,
          kiminaSource: 'theorem ok : True := trivial',
          lakeFiles: [],
          sessionId: 'sess-orch-3',
          timeoutMs: 1000,
        });
        expect(res.consensusAchieved).toBe(false);
      },
    );

    // 4. Valid immutable digests sign real provenance (including manifestDigest fallback)
    await withEnv(
      {
        NODE_ENV: 'production',
        POLYGLOT_PROVENANCE_SECRET: TEST_SECRET,
        KIMINA_SERVER_IMAGE: VALID_KIMINA_DIGEST,
        LEAN_RUNNER_IMAGE_DIGEST: VALID_IMAGE_DIGEST_A,
      },
      async () => {
        const reqNoManifest = makeVerificationReq(sourceDigest);
        verifySpy.mockResolvedValueOnce({
          stdout: '',
          stderr: '',
          exitCode: 0,
          durationMs: 5,
          verified: true,
          simulated: false,
        });
        buildSpy.mockResolvedValueOnce({
          status: 'success',
          stdout: '',
          stderr: '',
          exitCode: 0,
          durationMs: 5,
          verified: true,
          fallback: false,
        });
        kiminaEvSpy.mockReturnValueOnce(makeAcceptedEvidence('kimina', reqNoManifest, undefined));
        lakeEvSpy.mockReturnValueOnce(makeAcceptedEvidence('lake', reqNoManifest, VALID_IMAGE_DIGEST_A));
        const res = await orchestrator.executeConsensus({
          verificationReq: reqNoManifest,
          kiminaSource: 'theorem ok : True := trivial',
          lakeFiles: [],
          sessionId: 'sess-orch-4',
          timeoutMs: 1000,
        });
        expect(res.enginesConsulted).toEqual(['kimina', 'lake']);
      },
    );
  });
});

describe('CI #25 Branch Closure — Server Provenance', () => {
  const activeKey = { keyId: 'k-active', secret: sha256Hex('active-secret-material-ci25') };
  const prevKey = { keyId: 'k-prev', secret: sha256Hex('prev-secret-material-ci25') };
  const keyRing: ProvenanceKeyRing = { active: activeKey, previous: prevKey };
  const baseSourceDigest = sha256Hex('theorem p : True := trivial');

  function makeSubject(overrides: Partial<ProvenanceSubject> = {}): ProvenanceSubject {
    return {
      engine: 'kimina',
      requestId: 'req-prov-1',
      sourceDigest: baseSourceDigest,
      outcome: 'accepted',
      exitCode: 0,
      ...overrides,
    };
  }

  function signProv(
    subject: ProvenanceSubject,
    key = activeKey,
    nowMs = Date.now(),
    overrides: Partial<ServerExecutionProvenance> = {},
  ): ServerExecutionProvenance {
    const issuedAt = overrides.issuedAt ?? new Date(nowMs).toISOString();
    const expiresAt = overrides.expiresAt ?? new Date(nowMs + PROVENANCE_MAX_AGE_MS).toISOString();
    const nonce = overrides.nonce ?? crypto.randomBytes(16).toString('hex');
    const provenanceId = overrides.provenanceId ?? `prov-${crypto.randomUUID()}`;
    const payload = buildCanonicalProvenancePayload(subject, {
      schemaVersion: PROVENANCE_SCHEMA_VERSION,
      provenanceId,
      keyId: key.keyId,
      issuer: PROVENANCE_ISSUER,
      issuedAt,
      expiresAt,
      nonce,
    });
    const signature = crypto.createHmac('sha256', key.secret).update(payload).digest('hex');
    return {
      schemaVersion: PROVENANCE_SCHEMA_VERSION,
      provenanceId,
      keyId: key.keyId,
      issuer: PROVENANCE_ISSUER,
      signature,
      issuedAt,
      expiresAt,
      nonce,
      engine: subject.engine === 'lake' ? 'lake' : 'kimina',
      imageDigest: subject.imageDigest ?? VALID_KIMINA_DIGEST,
      manifestDigest: subject.manifestDigest ?? subject.contextDigest ?? subject.sourceDigest,
      ...overrides,
    };
  }

  it('covers canonical payload normalization, key rotation, and all verifyServerExecutionProvenance rejection guards', async () => {
    const nowMs = Date.now();
    const richSubject = makeSubject({
      targetIds: ['z_thm', 'a_thm', 'a_thm'],
      contextDigest: VALID_CONTEXT_DIGEST,
      manifestDigest: VALID_MANIFEST_DIGEST,
      toolchain: 'v4.35.0',
      imageDigest: VALID_KIMINA_DIGEST,
      diagnostics: [
        { severity: 'warning', message: 'msg1', line: 2, column: 3 },
        { severity: 'info', message: 'msg2' },
      ],
      axiomAudit: {
        status: 'passed',
        observedAxioms: ['propext', 'Classical.choice'],
        allowedAxioms: ['Quot.sound', 'propext'],
        violations: ['v2', 'v1'],
        expectedTargets: ['b', 'a'],
        auditedTargets: ['b', 'a'],
        missingTargets: ['d', 'c'],
        duplicateTargets: ['f', 'e'],
      },
    });

    const prevProv = signProv(richSubject, prevKey, nowMs);
    expect(verifyServerExecutionProvenance(richSubject, prevProv, { nowMs, keyRing }).valid).toBe(true);

    // Numeric options overload & minimal subject without optional metadata fields
    const minSubject = makeSubject({ imageDigest: VALID_KIMINA_DIGEST });
    const minProv = signProv(minSubject, activeKey, nowMs);
    await withEnv({ NODE_ENV: 'test', POLYGLOT_PROVENANCE_SECRET: activeKey.secret, POLYGLOT_PROVENANCE_KEY_ID: activeKey.keyId }, async () => {
      expect(verifyServerExecutionProvenance(minSubject, minProv, nowMs).valid).toBe(true);
    });
    expect(verifyServerExecutionProvenance(minSubject, minProv, { nowMs, keyRing }).valid).toBe(true);

    // Invalid production key ring
    await withEnv({ NODE_ENV: 'production', POLYGLOT_PROVENANCE_SECRET: undefined }, async () => {
      const res = verifyServerExecutionProvenance(minSubject, minProv);
      expect(res.valid).toBe(false);
    });

    // Rejection guard matrix
    expect(verifyServerExecutionProvenance(minSubject, { ...minProv, schemaVersion: 'bad' as typeof PROVENANCE_SCHEMA_VERSION }, { nowMs, keyRing }).valid).toBe(false);
    expect(verifyServerExecutionProvenance(minSubject, { ...minProv, issuer: 'evil' as typeof PROVENANCE_ISSUER }, { nowMs, keyRing }).valid).toBe(false);
    expect(verifyServerExecutionProvenance(minSubject, { ...minProv, engine: 'lake' }, { nowMs, keyRing }).valid).toBe(false);
    expect(verifyServerExecutionProvenance(minSubject, { ...minProv, nonce: 'short' }, { nowMs, keyRing }).valid).toBe(false);
    expect(verifyServerExecutionProvenance(minSubject, { ...minProv, issuedAt: 'not-a-date' }, { nowMs, keyRing }).valid).toBe(false);
    expect(verifyServerExecutionProvenance(minSubject, { ...minProv, expiresAt: new Date(nowMs - 1000).toISOString() }, { nowMs, keyRing }).valid).toBe(false);
    expect(verifyServerExecutionProvenance(minSubject, { ...minProv, expiresAt: new Date(nowMs + PROVENANCE_MAX_AGE_MS + 10_000).toISOString() }, { nowMs, keyRing }).valid).toBe(false);
    expect(verifyServerExecutionProvenance(minSubject, minProv, { nowMs: nowMs + PROVENANCE_MAX_AGE_MS + 5000, keyRing }).valid).toBe(false);
    expect(verifyServerExecutionProvenance(minSubject, minProv, { nowMs: nowMs - PROVENANCE_MAX_CLOCK_SKEW_MS - 5000, keyRing }).valid).toBe(false);
    expect(verifyServerExecutionProvenance(minSubject, { ...minProv, keyId: 'unknown-key' }, { nowMs, keyRing }).valid).toBe(false);
    const flippedHex = (minProv.signature.endsWith('0') ? `${minProv.signature.slice(0, -1)}1` : `${minProv.signature.slice(0, -1)}0`);
    expect(verifyServerExecutionProvenance(minSubject, { ...minProv, signature: flippedHex }, { nowMs, keyRing }).valid).toBe(false);
  });

  it('covers SingleInstanceAtomicReplayStore pruning, maxEntries eviction, nonce collision, and assertPathContained symlink escape', () => {
    const store = new SingleInstanceAtomicReplayStore(1);
    const nowMs = Date.now();
    const kSub = makeSubject({ engine: 'kimina' });
    const lSub = makeSubject({ engine: 'lake' });

    const k1 = signProv(kSub, activeKey, nowMs, { nonce: '1111111111111111' });
    const l1 = signProv(lSub, activeKey, nowMs, { nonce: '2222222222222222' });
    expect(store.tryConsumePair(k1, l1, nowMs).ok).toBe(true);

    // Trigger maxEntries eviction & pruning
    const k2 = signProv(kSub, activeKey, nowMs, { nonce: '3333333333333333', expiresAt: 'invalid-date' });
    const l2 = signProv(lSub, activeKey, nowMs, { nonce: '4444444444444444', expiresAt: 'invalid-date' });
    expect(store.tryConsumePair(k2, l2, nowMs).ok).toBe(true);

    // Advance past expiration to prune expired IDs & nonces
    const futureMs = nowMs + PROVENANCE_MAX_AGE_MS * 2;
    const k3 = signProv(kSub, activeKey, futureMs, { nonce: '5555555555555555' });
    const l3 = signProv(lSub, activeKey, futureMs, { nonce: '6666666666666666' });
    expect(store.tryConsumePair(k3, l3, futureMs).ok).toBe(true);

    // Same engine + nonce collision
    const kDupA = signProv(kSub, activeKey, futureMs, { nonce: '7777777777777777' });
    const kDupB = signProv(kSub, activeKey, futureMs, { nonce: '7777777777777777' });
    expect(store.tryConsumePair(kDupA, kDupB, futureMs)).toEqual({
      ok: false,
      reason: 'Provenance nonce collision.',
    });

    // Symlink escape detection
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ci25-root-'));
    const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ci25-out-'));
    try {
      const linkPath = path.join(rootDir, 'escape');
      fs.symlinkSync(outsideDir, linkPath);
      expect(() => assertPathContained(rootDir, 'escape/secret.lean')).toThrow(/Symlink escape/);
    } finally {
      fs.rmSync(rootDir, { recursive: true, force: true });
      fs.rmSync(outsideDir, { recursive: true, force: true });
    }
  });
});

describe('CI #25 Branch Closure — TokenVault, Archive Migration & FEMEV Runner', () => {
  const tempDirs: string[] = [];
  const servers: Server[] = [];

  afterEach(async () => {
    while (servers.length > 0) {
      const s = servers.pop();
      if (s) await new Promise<void>((resolve) => s.close(() => resolve()));
    }
    while (tempDirs.length > 0) {
      const d = tempDirs.pop();
      if (d) fs.rmSync(d, { recursive: true, force: true });
    }
  });

  it('covers token-vault-storage default role/auth/tenant fallbacks, quarantine, and atomic persist', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ci25-tv-'));
    tempDirs.push(tmp);

    const hashHex = crypto.createHash('sha256').update('tok').digest('hex');
    const hashBuf = Buffer.from(hashHex, 'hex');
    const res = evaluateStoredTokenRecord(
      {
        id: 't-1',
        tokenHash: hashHex,
        role: 'collaborator',
        baseRole: 'INVALID_ROLE',
      },
      hashBuf,
      Date.now(),
      'tenant-default',
    );
    expect(res).toMatchObject({
      valid: true,
      tokenId: 't-1',
      userId: 't-1',
      role: 'collaborator',
      baseRole: 'collaborator',
      tenantId: 'tenant-default',
      authType: 'api-key',
    });

    // Non-array JSON triggers quarantine & throws TOKEN_VAULT_CORRUPTED
    const corruptPath = path.join(tmp, 'corrupt.json');
    fs.writeFileSync(corruptPath, '{"not":"array"}', 'utf8');
    expect(() => readTokenVaultFileOrQuarantine(corruptPath, 'tenant-default')).toThrow(/TOKEN_VAULT_CORRUPTED/);

    // Valid array skips malformed item & applies default tenantId
    const validPath = path.join(tmp, 'nested', 'tokens.json');
    writeTokenVaultFileAtomic(
      validPath,
      new Map<string, { id: string; tokenHash: string }>([['k1', { id: 'k1', tokenHash: hashHex }]]),
    );
    const loaded = readTokenVaultFileOrQuarantine(validPath, 'tenant-default');
    expect(loaded?.get('k1')?.tenantId).toBe('tenant-default');

    // Persisting into a file path occupied by a directory fails & throws TOKEN_VAULT_PERSIST_FAILED
    const dirCollision = path.join(tmp, 'dir-as-file');
    fs.mkdirSync(dirCollision, { recursive: true });
    expect(() => writeTokenVaultFileAtomic(dirCollision, new Map())).toThrow(/TOKEN_VAULT_PERSIST_FAILED/);
  });

  it('covers workspace-archive-migration defaults, checksum mismatch, and traversal rejection', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ci25-arch-'));
    tempDirs.push(tmp);
    const stagingDir = path.join(tmp, 'staging');
    const destDir = path.join(tmp, 'dest');
    fs.mkdirSync(stagingDir, { recursive: true });

    expect(stageAndMigrateArchiveBlueprint(undefined, 'ws-1', destDir, stagingDir, 'cid-1')).toBeUndefined();
    expect(stageAndMigrateArchiveBlueprint(new Uint8Array(0), 'ws-1', destDir, stagingDir, 'cid-1')).toBeUndefined();

    const minDag = Buffer.from(
      JSON.stringify({
        nodes: [],
        roadmap: [],
        budget: { maxTokens: 1000, usedTokens: 0, maxWallMs: 1000, usedWallMs: 0 },
      }),
      'utf8',
    );
    const report = stageAndMigrateArchiveBlueprint(minDag, 'ws-1', destDir, stagingDir, 'cid-1');
    expect(report).toBeDefined();

    // Checksum mismatch in stageAndVerifyArchiveEntries
    const fileData = Buffer.from('hello', 'utf8');
    expect(() =>
      stageAndVerifyArchiveEntries(
        { 'vfs/a.lean': fileData },
        [{ path: 'vfs/a.lean', sha256: sha256Hex('different') }],
        stagingDir,
        (d) => sha256Hex(d),
        'cid-2',
      ),
    ).toThrow(/WORKSPACE_ARCHIVE_CHECKSUM_MISMATCH|checksum/i);

    // Path traversal rejected in applyStagedArchiveEntries
    expect(() =>
      applyStagedArchiveEntries(
        { 'vfs/../escape.lean': fileData },
        stagingDir,
        destDir,
        'overwrite',
        'cid-3',
      ),
    ).toThrow(/malformed or corrupted/i);
  });

  it('covers femev-runner-daemon /readyz fallback, /run-at validation/413/422, and 500 catch handler', async () => {
    const server = createFemevRunnerServer({
      authToken: 'femev-tok',
      toolchains: ['v4.35.0'],
      probeReadiness: async () => ({
        ok: false,
        beamAvailable: false,
      }),
      executeRunAt: async (input) => ({
        stdout: input.code,
        stderr: '',
        exitCode: 0,
        durationMs: 3,
        usedBeam: false,
      }),
    });
    servers.push(server);
    const baseUrl = await startHttpServer(server);
    const headers = {
      'Content-Type': 'application/json',
      Authorization: 'Bearer femev-tok',
    };

    const notReady = await fetch(`${baseUrl}/readyz`);
    expect(notReady.status).toBe(503);

    expect((await fetch(`${baseUrl}/run-at`, { method: 'POST', headers, body: '' })).status).toBe(400);
    expect((await fetch(`${baseUrl}/run-at`, { method: 'POST', headers, body: '[]' })).status).toBe(400);
    expect((await fetch(`${baseUrl}/run-at`, { method: 'POST', headers, body: '{bad' })).status).toBe(400);
    expect(
      (
        await fetch(`${baseUrl}/run-at`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ code: 'theorem t : True := trivial', toolchain: 'v9.99.9' }),
        })
      ).status,
    ).toBe(422);

    const bigPayload = JSON.stringify({ code: 'x'.repeat(512 * 1024 + 64) });
    const status413 = await new Promise<number>((resolve, reject) => {
      const parsed = new URL(`${baseUrl}/run-at`);
      const req = http.request(
        {
          hostname: parsed.hostname,
          port: Number(parsed.port),
          path: parsed.pathname,
          method: 'POST',
          headers: { ...headers, 'Content-Length': Buffer.byteLength(bigPayload) },
        },
        (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        },
      );
      req.on('error', reject);
      req.end(bigPayload);
    });
    expect(status413).toBe(413);

    const okRes = await fetch(`${baseUrl}/run-at`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ code: 'theorem t : True := trivial', toolchain: 'leanprover/lean4:v4.35.0' }),
    });
    expect(okRes.status).toBe(200);

    const crashServer = createFemevRunnerServer({
      authToken: 'femev-tok',
      probeReadiness: async () => {
        throw new Error('femev-boom');
      },
    });
    servers.push(crashServer);
    const crashUrl = await startHttpServer(crashServer);
    const crashRes = await fetch(`${crashUrl}/readyz`);
    expect(crashRes.status).toBe(500);
  });
});
