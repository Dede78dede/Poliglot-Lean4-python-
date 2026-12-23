/**
 * Sprint 1 — Epistemic Integrity & Provenance Negative/Positive Security Suite
 * Spec: PCS-CONSOLIDATION-SPEC-5S-2026-12-22-001 §3.7 (all 22 required scenarios)
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  AXIOM_AUDIT_SCHEMA_VERSION,
  buildIsolatedAxiomAuditEnvelope,
  createLeanRunnerServer,
  verifyAxiomAuditEnvelopeDigest,
} from '../../server/src/runners/lean-runner-daemon';
import { LeanProjectRunner } from '../../server/src/services/lean-project-runner';
import { KiminaClientProxy, type LeanServerResult } from '../../server/src/services/kimina-client-proxy';
import { buildKiminaEngineEvidence } from '../../server/src/services/kimina-response-parser';
import {
  CANONICAL_VERIFICATION_PROTOCOL,
  STANDARD_AXIOM_ALLOWLIST,
  STANDARD_AXIOM_POLICY,
  adjudicateHybridConsensus,
  auditAxioms,
  type EngineEvidence,
  type VerificationRequestV1,
} from '../../server/src/services/verification/hybrid-adjudicator';
import { ConsensusExecutionOrchestrator } from '../../server/src/services/verification/consensus-orchestrator';
import {
  PROVENANCE_ISSUER,
  PROVENANCE_MAX_AGE_MS,
  PROVENANCE_SCHEMA_VERSION,
  SingleInstanceAtomicReplayStore,
  buildCanonicalProvenancePayload,
  clearSharedAtomicReplayStore,
  isImmutableImageDigest,
  registerSharedAtomicReplayStore,
  resolveServerProvenanceKeyRing,
  sha256Hex,
  type ProvenanceKeyRing,
  type ServerExecutionProvenance,
} from '../../server/src/services/verification/server-provenance';
import { scanLeanSnippetPreflight } from '../../shared/verification/lean-lexical-preflight';
import { ENGINE_MODES } from '../../shared/types/verification-ui';

const VALID_KIMINA_DIGEST = `ghcr.io/polyglot/kimina@sha256:4a7f2c9e1b8d3056f4e2a9c7d8b1035f6e8a4c2d9b7f1e3a5c8d0b2f4e6a9c13`;
const VALID_LAKE_DIGEST = `ghcr.io/polyglot/lean-runner@sha256:9c3e5a7b2d4f6081a3c5e7b9d1f3057a9c2e4b6d8f0a1c3e5b7d9f2a4c6e8b04`;
const ALT_IMAGE_DIGEST = `ghcr.io/polyglot/lean-runner@sha256:7b1d3f5a9c2e4680b2d4f6a8c0e2468a1c3e5b7d9f0a2c4e6b8d1f3a5c7e9b25`;
const SOURCE_TEXT = 'theorem alpha : True := by trivial\ntheorem beta : 1 = 1 := rfl\n';
const SOURCE_DIGEST = sha256Hex(SOURCE_TEXT);
const MANIFEST_DIGEST = sha256Hex('lake-manifest-v1');
const TEST_SECRET = 's'.repeat(40);
const TEST_KEY_RING: ProvenanceKeyRing = {
  active: { keyId: 's1-test-key', secret: TEST_SECRET },
};

function makeRequest(overrides?: Partial<VerificationRequestV1>): VerificationRequestV1 {
  return {
    protocolVersion: CANONICAL_VERIFICATION_PROTOCOL,
    requestId: 'req-s1-001',
    scope: 'project',
    sourceDigest: SOURCE_DIGEST,
    contextDigest: SOURCE_DIGEST,
    targetIds: ['alpha', 'beta'],
    environment: {
      leanToolchain: 'v4.35.0',
      manifestDigest: MANIFEST_DIGEST,
      kiminaImageDigest: VALID_KIMINA_DIGEST,
      lakeRunnerImageDigest: VALID_LAKE_DIGEST,
    },
    axiomPolicyId: STANDARD_AXIOM_POLICY,
    requireConsensus: true,
    ...overrides,
  };
}

function signEvidence(
  ev: Omit<EngineEvidence, 'provenance'> & { readonly engine: 'kimina' | 'lake' },
  opts?: {
    keyRing?: ProvenanceKeyRing;
    nowMs?: number;
    issuedOffsetMs?: number;
    provenanceId?: string;
    nonce?: string;
  },
): EngineEvidence {
  const keyRing = opts?.keyRing ?? TEST_KEY_RING;
  const nowMs = opts?.nowMs ?? Date.now();
  const issuedMs = nowMs + (opts?.issuedOffsetMs ?? 0);
  const issuedAt = new Date(issuedMs).toISOString();
  const expiresAt = new Date(issuedMs + PROVENANCE_MAX_AGE_MS).toISOString();
  const provenanceId = opts?.provenanceId ?? `prov-${crypto.randomUUID()}`;
  const nonce = opts?.nonce ?? crypto.randomBytes(16).toString('hex');
  const imageDigest = ev.imageDigest ?? (ev.engine === 'kimina' ? VALID_KIMINA_DIGEST : VALID_LAKE_DIGEST);
  const manifestDigest = ev.manifestDigest ?? MANIFEST_DIGEST;

  const payload = buildCanonicalProvenancePayload(
    { ...ev, imageDigest, manifestDigest },
    {
      schemaVersion: PROVENANCE_SCHEMA_VERSION,
      provenanceId,
      keyId: keyRing.active.keyId,
      issuer: PROVENANCE_ISSUER,
      issuedAt,
      expiresAt,
      nonce,
    },
  );
  const signature = crypto
    .createHmac('sha256', keyRing.active.secret)
    .update(payload)
    .digest('hex');

  const provenance: ServerExecutionProvenance = {
    schemaVersion: PROVENANCE_SCHEMA_VERSION,
    provenanceId,
    keyId: keyRing.active.keyId,
    issuer: PROVENANCE_ISSUER,
    signature,
    issuedAt,
    expiresAt,
    nonce,
    engine: ev.engine,
    imageDigest,
    manifestDigest,
  };

  return { ...ev, imageDigest, manifestDigest, provenance };
}

function makeCleanEvidence(
  engine: 'kimina' | 'lake',
  req: VerificationRequestV1,
  overrides?: Partial<Omit<EngineEvidence, 'provenance'>>,
): Omit<EngineEvidence, 'provenance'> & { readonly engine: 'kimina' | 'lake' } {
  const targets = req.targetIds ? [...req.targetIds] : ['alpha', 'beta'];
  return {
    engine,
    contractVersion: CANONICAL_VERIFICATION_PROTOCOL,
    outcome: 'accepted',
    requestId: req.requestId,
    sourceDigest: req.sourceDigest,
    ...(req.contextDigest !== undefined ? { contextDigest: req.contextDigest } : {}),
    ...(req.environment.manifestDigest !== undefined ? { manifestDigest: req.environment.manifestDigest } : {}),
    imageDigest: engine === 'kimina' ? VALID_KIMINA_DIGEST : VALID_LAKE_DIGEST,
    targetIds: targets,
    toolchain: req.environment.leanToolchain,
    durationMs: 12,
    exitCode: 0,
    diagnostics: [],
    axiomAudit: {
      status: 'passed',
      observedAxioms: ['propext'],
      allowedAxioms: [...STANDARD_AXIOM_ALLOWLIST],
      expectedTargets: targets,
      auditedTargets: targets,
      missingTargets: [],
      duplicateTargets: [],
    },
    error: null,
    ...overrides,
  };
}

function makeRunner(): LeanProjectRunner {
  return new LeanProjectRunner({
    mode: ENGINE_MODES.REAL,
    runnerUrl: 'http://127.0.0.1:18080',
    authToken: 's1-token',
    timeoutMs: 3000,
  });
}

async function startHttpServer(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address() as AddressInfo;
  return `http://127.0.0.1:${addr.port}`;
}

describe('Sprint 1 — Epistemic Integrity & Provenance (EPI-01..EPI-05)', () => {
  const origEnv = { ...process.env };
  const servers: Server[] = [];
  const tempDirs: string[] = [];

  beforeEach(() => {
    process.env = { ...origEnv };
    clearSharedAtomicReplayStore();
  });

  afterEach(async () => {
    process.env = { ...origEnv };
    clearSharedAtomicReplayStore();
    while (servers.length > 0) {
      const s = servers.pop();
      if (s) await new Promise<void>((resolve) => s.close(() => resolve()));
    }
    while (tempDirs.length > 0) {
      const d = tempDirs.pop();
      if (d) fs.rmSync(d, { recursive: true, force: true });
    }
  });

  it('1. accepts complete structured per-target axiom audit envelope and produces confirmed_valid', () => {
    const req = makeRequest();
    const env = buildIsolatedAxiomAuditEnvelope(
      [
        { target: 'alpha', status: 'audited', axioms: ['propext'] },
        { target: 'beta', status: 'audited', axioms: [] },
      ],
      {
        expectedTargets: req.targetIds,
        requestId: req.requestId,
        sourceDigest: req.sourceDigest,
        manifestDigest: req.environment.manifestDigest,
        toolchain: req.environment.leanToolchain,
        runnerImageDigest: VALID_LAKE_DIGEST,
      },
    );

    expect(env.schemaVersion).toBe(AXIOM_AUDIT_SCHEMA_VERSION);
    expect(env.source).toBe('isolated_kernel_channel');
    expect(env.status).toBe('reported');
    expect(env.missingTargets).toEqual([]);
    expect(env.duplicateTargets).toEqual([]);
    expect(verifyAxiomAuditEnvelopeDigest(env)).toBe(true);

    const runner = makeRunner();
    const lakeBase = runner.toEngineEvidence(req, {
      status: 'success',
      stdout: 'ok',
      stderr: '',
      exitCode: 0,
      durationMs: 20,
      verified: true,
      fallback: false,
      imageDigest: VALID_LAKE_DIGEST,
      toolchain: 'v4.35.0',
      axiomAuditEnvelope: env,
    });
    expect(lakeBase.outcome).toBe('accepted');
    expect(lakeBase.axiomAudit.status).toBe('passed');

    const kEv = signEvidence(makeCleanEvidence('kimina', req));
    const lEv = signEvidence({ ...lakeBase, engine: 'lake' });
    const verdict = adjudicateHybridConsensus(req, kEv, lEv, { keyRing: TEST_KEY_RING });
    expect(verdict.verdict).toBe('confirmed_valid');
    expect(verdict.verified).toBe(true);
    expect(verdict.badge).toBe('SEAL_KERNEL_VERIFIED_TIER5');
  });

  it('2. rejects report with a missing target', () => {
    const req = makeRequest();
    const env = buildIsolatedAxiomAuditEnvelope(
      [{ target: 'alpha', status: 'audited', axioms: ['propext'] }],
      {
        expectedTargets: req.targetIds,
        requestId: req.requestId,
        sourceDigest: req.sourceDigest,
        manifestDigest: req.environment.manifestDigest,
        toolchain: req.environment.leanToolchain,
      },
    );
    expect(env.status).toBe('incomplete');
    expect(env.missingTargets).toEqual(['beta']);

    const lakeEv = makeRunner().toEngineEvidence(req, {
      status: 'success',
      stdout: 'ok',
      stderr: '',
      exitCode: 0,
      durationMs: 10,
      verified: true,
      fallback: false,
      imageDigest: VALID_LAKE_DIGEST,
      axiomAuditEnvelope: env,
    });
    expect(lakeEv.outcome).toBe('rejected');
    expect(lakeEv.axiomAudit.status).toBe('failed');
    expect(lakeEv.axiomAudit.violations).toContain('AXIOM_AUDIT_INCOMPLETE');
  });

  it('3. rejects report with duplicate target entries', () => {
    const req = makeRequest();
    const env = buildIsolatedAxiomAuditEnvelope(
      [
        { target: 'alpha', status: 'audited', axioms: ['propext'] },
        { target: 'alpha', status: 'audited', axioms: [] },
        { target: 'beta', status: 'audited', axioms: [] },
      ],
      { expectedTargets: req.targetIds },
    );
    expect(env.status).toBe('incomplete');
    expect(env.duplicateTargets).toEqual(['alpha']);

    const check = auditAxioms({
      status: 'passed',
      observedAxioms: ['propext'],
      allowedAxioms: [...STANDARD_AXIOM_ALLOWLIST],
      expectedTargets: ['alpha', 'beta'],
      auditedTargets: ['alpha', 'beta'],
      duplicateTargets: ['alpha'],
    });
    expect(check.passed).toBe(false);
    expect(check.violations.some((v) => v.includes('AXIOM_AUDIT_DUPLICATE_TARGETS'))).toBe(true);
  });

  it('4. rejects zero expected targets', () => {
    const env = buildIsolatedAxiomAuditEnvelope([], { expectedTargets: [] });
    expect(env.status).toBe('not_reported');

    const check = auditAxioms(
      {
        status: 'passed',
        observedAxioms: [],
        allowedAxioms: [...STANDARD_AXIOM_ALLOWLIST],
        expectedTargets: [],
        auditedTargets: [],
      },
      STANDARD_AXIOM_ALLOWLIST,
      [],
    );
    expect(check.passed).toBe(false);
    expect(check.violations).toContain('AXIOM_AUDIT_ZERO_TARGETS');
  });

  it('5. rejects not_reported axiom audit envelope', () => {
    const req = makeRequest();
    const env = buildIsolatedAxiomAuditEnvelope([], { expectedTargets: req.targetIds });
    expect(env.status).toBe('not_reported');
    expect(env.source).toBe('unreported');

    const lakeEv = makeRunner().toEngineEvidence(req, {
      status: 'success',
      stdout: 'compiled cleanly',
      stderr: '',
      exitCode: 0,
      durationMs: 10,
      verified: true,
      fallback: false,
      imageDigest: VALID_LAKE_DIGEST,
      axiomAuditEnvelope: env,
    });
    expect(lakeEv.outcome).toBe('rejected');
    expect(lakeEv.axiomAudit.status).toBe('failed');
  });

  it('6. rejects report with tampered digest', () => {
    const req = makeRequest();
    const env = buildIsolatedAxiomAuditEnvelope(
      [
        { target: 'alpha', status: 'audited', axioms: ['propext'] },
        { target: 'beta', status: 'audited', axioms: [] },
      ],
      { expectedTargets: req.targetIds },
    );
    const tampered = { ...env, observedAxioms: [] };
    expect(verifyAxiomAuditEnvelopeDigest(tampered)).toBe(false);

    const lakeEv = makeRunner().toEngineEvidence(req, {
      status: 'success',
      stdout: 'ok',
      stderr: '',
      exitCode: 0,
      durationMs: 10,
      verified: true,
      fallback: false,
      imageDigest: VALID_LAKE_DIGEST,
      axiomAuditEnvelope: tampered,
    });
    expect(lakeEv.axiomAudit.violations).toContain('AXIOM_AUDIT_DIGEST_MISMATCH');
  });

  it('7. rejects report bound to a different requestId', () => {
    const req = makeRequest();
    const env = buildIsolatedAxiomAuditEnvelope(
      [
        { target: 'alpha', status: 'audited', axioms: [] },
        { target: 'beta', status: 'audited', axioms: [] },
      ],
      {
        expectedTargets: req.targetIds,
        requestId: 'req-different-id',
        sourceDigest: req.sourceDigest,
      },
    );
    const lakeEv = makeRunner().toEngineEvidence(req, {
      status: 'success',
      stdout: 'ok',
      stderr: '',
      exitCode: 0,
      durationMs: 10,
      verified: true,
      fallback: false,
      imageDigest: VALID_LAKE_DIGEST,
      axiomAuditEnvelope: env,
    });
    expect(lakeEv.axiomAudit.violations).toContain('AXIOM_AUDIT_REQUEST_MISMATCH');
    expect(lakeEv.outcome).toBe('rejected');
  });

  it('8. rejects report bound to a different sourceDigest', () => {
    const req = makeRequest();
    const env = buildIsolatedAxiomAuditEnvelope(
      [
        { target: 'alpha', status: 'audited', axioms: [] },
        { target: 'beta', status: 'audited', axioms: [] },
      ],
      {
        expectedTargets: req.targetIds,
        requestId: req.requestId,
        sourceDigest: sha256Hex('different source'),
      },
    );
    const lakeEv = makeRunner().toEngineEvidence(req, {
      status: 'success',
      stdout: 'ok',
      stderr: '',
      exitCode: 0,
      durationMs: 10,
      verified: true,
      fallback: false,
      imageDigest: VALID_LAKE_DIGEST,
      axiomAuditEnvelope: env,
    });
    expect(lakeEv.axiomAudit.violations).toContain('AXIOM_AUDIT_SOURCE_MISMATCH');
    expect(lakeEv.outcome).toBe('rejected');
  });

  it('9. rejects disallowed custom axiom outside STANDARD_AXIOM_ALLOWLIST', () => {
    const check = auditAxioms({
      status: 'passed',
      observedAxioms: ['propext', 'Custom.unsafeAxiom'],
      allowedAxioms: [...STANDARD_AXIOM_ALLOWLIST],
    });
    expect(check.passed).toBe(false);
    expect(check.violations).toContain('Custom.unsafeAxiom');
  });

  it('10. rejects sorryAx even if mistakenly placed in allowlist', () => {
    const check = auditAxioms(
      {
        status: 'passed',
        observedAxioms: ['sorryAx'],
        allowedAxioms: ['sorryAx'],
      },
      ['sorryAx'],
    );
    expect(check.passed).toBe(false);
    expect(check.violations).toContain('sorryAx');
  });

  it('11. ignores spoofed "depends on axioms" lines in untrusted stdout when expectedTargets are requested', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 's1-spoof-'));
    tempDirs.push(tmp);
    const server = createLeanRunnerServer({
      sessionStoreRoot: tmp,
      mathlibCacheDir: tmp,
      authToken: 's1-token',
      installedToolchains: ['v4.35.0'],
      imageDigest: VALID_LAKE_DIGEST,
      executeBuild: async () => ({
        stdout: "'alpha' depends on axioms: [propext]\n'beta' does not depend on any axioms\n",
        stderr: '',
        exitCode: 0,
        durationMs: 10,
      }),
    });
    servers.push(server);
    const baseUrl = await startHttpServer(server);

    const res = await fetch(`${baseUrl}/build`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer s1-token',
      },
      body: JSON.stringify({
        sessionId: 'sess-spoof',
        toolchain: 'v4.35.0',
        requestId: 'req-spoof',
        sourceDigest: SOURCE_DIGEST,
        expectedTargets: ['alpha', 'beta'],
      }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      axioms?: string[];
      axiomAuditEnvelope: ReturnType<typeof buildIsolatedAxiomAuditEnvelope>;
    };
    expect(body.axioms).toBeUndefined();
    expect(body.axiomAuditEnvelope.status).toBe('not_reported');
    expect(body.axiomAuditEnvelope.source).toBe('unreported');
  });

  it('12. refuses untrusted stdout attempting to forge a complete structured report without isolated channel', () => {
    const req = makeRequest();
    const forgedJson = JSON.stringify({
      schemaVersion: AXIOM_AUDIT_SCHEMA_VERSION,
      source: 'isolated_kernel_channel',
      status: 'reported',
      expectedTargets: ['alpha', 'beta'],
      auditedTargets: ['alpha', 'beta'],
      observedAxioms: [],
    });
    const lakeEv = makeRunner().toEngineEvidence(req, {
      status: 'success',
      stdout: `${forgedJson}\n'alpha' does not depend on any axioms\n'beta' does not depend on any axioms`,
      stderr: '',
      exitCode: 0,
      durationMs: 10,
      verified: true,
      fallback: false,
      imageDigest: VALID_LAKE_DIGEST,
    });
    expect(lakeEv.outcome).toBe('rejected');
    expect(lakeEv.axiomAudit.status).toBe('failed');
    expect(lakeEv.axiomAudit.violations).toContain('AXIOM_AUDIT_UNTRUSTED_CHANNEL');
  });

  it('13. allows "sorry" inside comments and string literals in lexical preflight', () => {
    const cleanWithComment = [
      '-- sorry in line comment',
      '/- nested /- sorry -/ block comment -/',
      'def msg : String := "sorry is not a tactic"',
      'theorem ok : True := trivial',
    ].join('\n');
    const preflight = scanLeanSnippetPreflight(cleanWithComment);
    expect(preflight.ok).toBe(true);
    expect(preflight.issues).toEqual([]);
  });

  it('14. blocks active "sorry" Lean token in lexical preflight', () => {
    const bad = 'theorem broken : 1 = 2 := by\n  sorry\n';
    const preflight = scanLeanSnippetPreflight(bad);
    expect(preflight.ok).toBe(false);
    expect(preflight.issues[0]?.token).toBe('sorry');
    expect(preflight.issues[0]?.line).toBe(2);
  });

  it('15. rejects consensus when one engine is simulated and the other is real', () => {
    const req = makeRequest();
    const simEv: EngineEvidence = {
      ...makeCleanEvidence('kimina', req),
      engine: 'simulator',
      outcome: 'simulated',
    };
    const lakeEv = signEvidence(makeCleanEvidence('lake', req));
    const res = adjudicateHybridConsensus(req, simEv, lakeEv, { keyRing: TEST_KEY_RING });
    expect(res.verdict).toBe('unconfirmed');
    expect(res.verified).toBe(false);
  });

  it('16. rejects consensus when one engine is unavailable', () => {
    const req = makeRequest();
    const unavailEv: EngineEvidence = {
      ...makeCleanEvidence('lake', req),
      outcome: 'unavailable',
      exitCode: null,
      durationMs: null,
    };
    const kEv = signEvidence(makeCleanEvidence('kimina', req));
    const res = adjudicateHybridConsensus(req, kEv, unavailEv, { keyRing: TEST_KEY_RING });
    expect(res.verdict).toBe('unconfirmed');
    expect(res.verified).toBe(false);
  });

  it('17. rejects consensus when toolchains do not match', () => {
    const req = makeRequest();
    const kEv = signEvidence(makeCleanEvidence('kimina', req, { toolchain: 'v4.35.0' }));
    const lEv = signEvidence(makeCleanEvidence('lake', req, { toolchain: 'v4.14.0' }));
    const res = adjudicateHybridConsensus(req, kEv, lEv, { keyRing: TEST_KEY_RING });
    expect(res.verdict).toBe('unconfirmed');
    expect(res.comparable).toBe(false);
  });

  it('18. rejects missing or mutable image digest in production', () => {
    expect(isImmutableImageDigest('ghcr.io/polyglot/kimina:latest')).toBe(false);
    expect(isImmutableImageDigest('kimina-live')).toBe(false);
    expect(isImmutableImageDigest(undefined)).toBe(false);
    expect(isImmutableImageDigest(VALID_KIMINA_DIGEST)).toBe(true);

    process.env['NODE_ENV'] = 'production';
    process.env['POLYGLOT_PROVENANCE_SECRET'] = TEST_SECRET;
    process.env['POLYGLOT_PROVENANCE_KEY_ID'] = 's1-test-key';
    const req = makeRequest({
      environment: {
        leanToolchain: 'v4.35.0',
        manifestDigest: MANIFEST_DIGEST,
      },
    });
    const kEv = signEvidence(makeCleanEvidence('kimina', req, { imageDigest: 'ghcr.io/polyglot/kimina:latest' }));
    const lEv = signEvidence(makeCleanEvidence('lake', req, { imageDigest: VALID_LAKE_DIGEST }));
    const res = adjudicateHybridConsensus(req, kEv, lEv);
    expect(res.verdict).toBe('unconfirmed');
    expect(res.comparable).toBe(false);
  });

  it('19. ignores client-supplied imageDigest and marks mismatch vs server config as inconclusive', async () => {
    process.env['KIMINA_SERVER_IMAGE'] = VALID_KIMINA_DIGEST;
    process.env['LEAN_RUNNER_IMAGE_DIGEST'] = VALID_LAKE_DIGEST;
    const req = makeRequest({
      environment: {
        leanToolchain: 'v4.35.0',
        manifestDigest: MANIFEST_DIGEST,
        kiminaImageDigest: ALT_IMAGE_DIGEST,
        lakeRunnerImageDigest: ALT_IMAGE_DIGEST,
      },
    });

    const kiminaResult: LeanServerResult = {
      verified: true,
      simulated: false,
      exitCode: 0,
      stdout: '',
      stderr: '',
      durationMs: 10,
      diagnostics: [],
      sorries: [],
      axioms: ['propext'],
      imageDigest: ALT_IMAGE_DIGEST,
    };
    const kEvidence = buildKiminaEngineEvidence(req, kiminaResult);
    expect(kEvidence.outcome).toBe('inconclusive');

    const lakeEv = makeRunner().toEngineEvidence(req, {
      status: 'success',
      stdout: 'ok',
      stderr: '',
      exitCode: 0,
      durationMs: 10,
      verified: true,
      fallback: false,
      imageDigest: ALT_IMAGE_DIGEST,
    });
    expect(lakeEv.outcome).toBe('inconclusive');

    // Orchestrator must not mint synthetic image digests when server env & runner omit digest
    delete process.env['KIMINA_SERVER_IMAGE'];
    delete process.env['LEAN_RUNNER_IMAGE_DIGEST'];
    const fakeProxy = {
      verify: async () => ({ ...kiminaResult, imageDigest: undefined }),
      toEngineEvidence: (r: VerificationRequestV1, res: LeanServerResult) => buildKiminaEngineEvidence(r, res),
    } as unknown as KiminaClientProxy;
    const fakeRunner = {
      build: async () => ({
        status: 'success' as const,
        stdout: 'ok',
        stderr: '',
        exitCode: 0,
        durationMs: 10,
        verified: true,
        fallback: false,
        axiomAuditEnvelope: buildIsolatedAxiomAuditEnvelope(
          [
            { target: 'alpha', status: 'audited', axioms: ['propext'] },
            { target: 'beta', status: 'audited', axioms: [] },
          ],
          { expectedTargets: req.targetIds, requestId: req.requestId, sourceDigest: req.sourceDigest },
        ),
      }),
      toEngineEvidence: makeRunner().toEngineEvidence.bind(makeRunner()),
    } as unknown as LeanProjectRunner;
    const orch = new ConsensusExecutionOrchestrator(fakeProxy, fakeRunner);
    const orchRes = await orch.executeConsensus({
      verificationReq: req,
      kiminaSource: SOURCE_TEXT,
      lakeFiles: [],
      sessionId: 's1-orch',
      timeoutMs: 2000,
    });
    expect(orchRes.verdict).toBe('unconfirmed');
    expect(orchRes.verified).toBe(false);
    expect(orchRes.seal).toBeNull();
  });

  it('20. rejects expired provenance, provenanceId replay, and nonce replay', () => {
    const req = makeRequest();
    const now = Date.now();
    const expiredK = signEvidence(makeCleanEvidence('kimina', req), {
      nowMs: now,
      issuedOffsetMs: -(PROVENANCE_MAX_AGE_MS + 10_000),
    });
    const freshL = signEvidence(makeCleanEvidence('lake', req), { nowMs: now });
    const expRes = adjudicateHybridConsensus(req, expiredK, freshL, { keyRing: TEST_KEY_RING, nowMs: now });
    expect(expRes.verdict).toBe('unconfirmed');

    const k1 = signEvidence(makeCleanEvidence('kimina', req), {
      nowMs: now,
      provenanceId: 'prov-replay-k1',
      nonce: 'a'.repeat(32),
    });
    const l1 = signEvidence(makeCleanEvidence('lake', req), {
      nowMs: now,
      provenanceId: 'prov-replay-l1',
      nonce: 'b'.repeat(32),
    });
    expect(adjudicateHybridConsensus(req, k1, l1, { keyRing: TEST_KEY_RING, nowMs: now }).verdict).toBe('confirmed_valid');

    // Exact replay (same ID and nonce)
    expect(adjudicateHybridConsensus(req, k1, l1, { keyRing: TEST_KEY_RING, nowMs: now }).verdict).toBe('unconfirmed');

    // New IDs, same nonce -> still rejected
    const k2 = signEvidence(makeCleanEvidence('kimina', req), {
      nowMs: now,
      provenanceId: 'prov-replay-k2',
      nonce: 'a'.repeat(32),
    });
    const l2 = signEvidence(makeCleanEvidence('lake', req), {
      nowMs: now,
      provenanceId: 'prov-replay-l2',
      nonce: 'c'.repeat(32),
    });
    expect(adjudicateHybridConsensus(req, k2, l2, { keyRing: TEST_KEY_RING, nowMs: now }).verdict).toBe('unconfirmed');
  });

  it('21. allows only one of two concurrent requests attempting to consume the same nonce pair', async () => {
    const req = makeRequest();
    const now = Date.now();
    const sharedStore = new SingleInstanceAtomicReplayStore();
    registerSharedAtomicReplayStore(sharedStore);

    const kEv = signEvidence(makeCleanEvidence('kimina', req), {
      nowMs: now,
      provenanceId: 'prov-conc-k',
      nonce: 'd'.repeat(32),
    });
    const lEv = signEvidence(makeCleanEvidence('lake', req), {
      nowMs: now,
      provenanceId: 'prov-conc-l',
      nonce: 'e'.repeat(32),
    });

    const [r1, r2] = await Promise.all([
      Promise.resolve().then(() => adjudicateHybridConsensus(req, kEv, lEv, { keyRing: TEST_KEY_RING, nowMs: now })),
      Promise.resolve().then(() => adjudicateHybridConsensus(req, kEv, lEv, { keyRing: TEST_KEY_RING, nowMs: now })),
    ]);

    const confirmedCount = [r1, r2].filter((r) => r.verdict === 'confirmed_valid').length;
    const rejectedCount = [r1, r2].filter((r) => r.verdict === 'unconfirmed').length;
    expect(confirmedCount).toBe(1);
    expect(rejectedCount).toBe(1);
  });

  it('22. forbids POLYGLOT_MULTI_INSTANCE=true in production without a genuinely connected shared AtomicReplayStore', () => {
    clearSharedAtomicReplayStore();
    expect(() =>
      resolveServerProvenanceKeyRing({
        NODE_ENV: 'production',
        POLYGLOT_PROVENANCE_SECRET: TEST_SECRET,
        POLYGLOT_MULTI_INSTANCE: 'true',
        POLYGLOT_ATOMIC_NONCE_STORE_URL: 'redis://prod-redis:6379',
      }),
    ).toThrow(/live connected shared AtomicReplayStore/i);
  });
});
