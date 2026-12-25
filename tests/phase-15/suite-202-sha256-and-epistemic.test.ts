/**
 * Test Suite 202: Cryptographic SHA-256, Canonicalization v2, Lean Preflight & Single Certifying Authority
 * (Sprint 2 S2.1–S2.6, NEG-004 through NEG-015)
 */

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import request from 'supertest';
import { describe, it, expect } from 'vitest';
import {
  CANONICALIZATION_VERSION,
  canonicalizeJsonStable,
  canonicalizePosixPath,
  canonicalizeProjectPayload,
  computeContentHash,
  computeLedgerHashV2,
  isRepeated8HexPseudoSha256,
  isValidCanonicalSha256Digest,
  sha256HexSync,
} from '../../shared/crypto/sha256';
import { migrateWorkspaceHashesToV2 } from '../../shared/collaboration/hash-migration';
import {
  scanLeanProjectPreflight,
  scanLeanSnippetPreflight,
} from '../../shared/verification/lean-lexical-preflight';
import {
  extractBlueprintDAG,
  extractPythonWitnesses,
} from '../../shared/collaboration/blueprint-extractor';
import { WorkspaceLedgerService } from '../../server/src/services/collaboration/workspace-ledger-service';
import { WorkspaceMilestoneService } from '../../server/src/services/collaboration/workspace-milestone-service';
import {
  WorkspaceStore,
} from '../../server/src/services/collaboration/workspace-store';
import {
  CANONICAL_VERIFICATION_PROTOCOL,
  STANDARD_AXIOM_ALLOWLIST,
  STANDARD_AXIOM_POLICY,
  adjudicateHybridConsensus,
  hybridAdjudicator,
  type EngineEvidence,
  type VerificationRequestV1,
} from '../../server/src/services/verification/hybrid-adjudicator';
import {
  PROVENANCE_ISSUER,
  PROVENANCE_MAX_AGE_MS,
  PROVENANCE_SCHEMA_VERSION,
  buildCanonicalProvenancePayload,
  resolveServerProvenanceKeyRing,
  sha256Hex,
} from '../../server/src/services/verification/server-provenance';
import { createApp } from '../../server/src/app';
import { KiminaClientProxy } from '../../server/src/services/kimina-client-proxy';
import { LeanProjectRunner } from '../../server/src/services/lean-project-runner';
import { InMemoryPersistenceStore } from '../../server/src/persistence/persistence-types';
import type { ArchonWorkspace } from '../../shared/types/blueprint';

function signEvidence(
  evidence: Omit<EngineEvidence, 'provenance'>,
): EngineEvidence {
  const keyRing = resolveServerProvenanceKeyRing(process.env);
  const now = Date.now();
  const issuedAt = new Date(now).toISOString();
  const expiresAt = new Date(now + PROVENANCE_MAX_AGE_MS).toISOString();
  const provenanceId = `prov-${crypto.randomUUID()}`;
  const nonce = crypto.randomBytes(16).toString('hex');
  const imageDigest = evidence.imageDigest ?? `${evidence.engine}-test-v1`;
  const manifestDigest = evidence.manifestDigest ?? evidence.sourceDigest;

  const payload = buildCanonicalProvenancePayload(
    { ...evidence, imageDigest, manifestDigest },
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

  return {
    ...evidence,
    provenance: {
      schemaVersion: PROVENANCE_SCHEMA_VERSION,
      provenanceId,
      keyId: keyRing.active.keyId,
      issuer: PROVENANCE_ISSUER,
      signature,
      issuedAt,
      expiresAt,
      nonce,
      engine: evidence.engine as 'kimina' | 'lake',
      imageDigest,
      manifestDigest,
    },
  };
}

async function createHttpHarness() {
  const prevPasscode = process.env.POLYGLOT_ADMIN_PASSCODE;
  process.env.POLYGLOT_ADMIN_PASSCODE = 'suite-202-passcode-123456789';

  const persistence = new InMemoryPersistenceStore();
  let kiminaCalls = 0;
  let lakeCalls = 0;

  const proxy = new KiminaClientProxy({ mode: 'simulator', timeoutMs: 5000 });
  const origKiminaVerify = proxy.verify.bind(proxy);
  proxy.verify = async (code: string, timeoutMs: number) => {
    kiminaCalls++;
    return origKiminaVerify(code, timeoutMs);
  };

  const runner = new LeanProjectRunner({
    mode: 'simulator',
    runnerUrl: 'http://127.0.0.1:4999',
    timeoutMs: 5000,
  });
  const origRunnerBuild = runner.build.bind(runner);
  runner.build = async (sessionId, files) => {
    lakeCalls++;
    return origRunnerBuild(sessionId, files);
  };

  const app = createApp({
    kiminaProxy: proxy,
    leanRunner: runner,
    persistence,
  });

  const login = await request(app)
    .post('/api/v1/auth/login')
    .send({
      passcode: process.env.POLYGLOT_ADMIN_PASSCODE,
    });
  assert.equal(login.status, 200);
  const adminToken = login.body.token as string;

  return {
    app,
    adminToken,
    getCallCounts: () => ({ kiminaCalls, lakeCalls }),
    resetCallCounts: () => {
      kiminaCalls = 0;
      lakeCalls = 0;
    },
    cleanup() {
      if (prevPasscode === undefined) delete process.env.POLYGLOT_ADMIN_PASSCODE;
      else process.env.POLYGLOT_ADMIN_PASSCODE = prevPasscode;
    },
  };
}

export async function runSuite202(): Promise<void> {
  console.log('Running Suite 202: SHA-256, Canonicalization v2, Preflight & Epistemic Invariants...');

  // 202.1 NIST FIPS 180-4 test vectors & cross-check against node:crypto
  assert.equal(
    sha256HexSync(''),
    'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
  );
  assert.equal(
    sha256HexSync('abc'),
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
  );
  assert.equal(
    sha256HexSync('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq'),
    '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1',
  );
  assert.equal(
    sha256HexSync('a'.repeat(1000)),
    crypto.createHash('sha256').update('a'.repeat(1000)).digest('hex'),
  );
  console.log('  ✓ 202.1 NIST FIPS 180-4 SHA-256 vectors verified synchronously');

  // 202.2 Block boundary padding, Unicode/UTF-8, avalanche & NEG-015 pseudo-SHA rejection
  for (const len of [0, 1, 55, 56, 57, 63, 64, 65, 119, 120, 128, 129]) {
    const sample = 'X'.repeat(len);
    assert.equal(
      sha256HexSync(sample),
      crypto.createHash('sha256').update(sample, 'utf8').digest('hex'),
      `SHA-256 boundary mismatch at length ${len}`,
    );
  }
  const utf8Sample = '∀ n : ℕ, n + 0 = n 🚀 αβγ {"key":"val"}';
  assert.equal(
    sha256HexSync(utf8Sample),
    crypto.createHash('sha256').update(utf8Sample, 'utf8').digest('hex'),
  );
  const hashA = computeContentHash('theorem t : 1 = 1 := rfl');
  const hashB = computeContentHash('theorem t : 1 = 2 := rfl');
  assert.notEqual(hashA, hashB);
  assert.ok(isValidCanonicalSha256Digest(hashA));

  // Reject repeated-8-hex legacy FNV pseudo-digests (NEG-015)
  const fakeFnv = `sha256-${'deadbeef'.repeat(8)}`;
  assert.equal(isRepeated8HexPseudoSha256(fakeFnv), true);
  assert.equal(isValidCanonicalSha256Digest(fakeFnv), false);
  console.log('  ✓ 202.2 Boundary padding (55..129 bytes), UTF-8, avalanche & NEG-015 pseudo-SHA rejection verified');

  // 202.3 Canonicalization v2 POSIX paths, duplicate collisions, traversal rejection, ledger tamper & FNV quarantine
  assert.equal(CANONICALIZATION_VERSION, 'v2');
  const p1 = canonicalizeProjectPayload([
    { path: 'B/Main.lean', content: 'b' },
    { path: 'A/Init.lean', content: 'a' },
  ]);
  const p2 = canonicalizeProjectPayload([
    { path: 'A\\Init.lean', content: 'a' },
    { path: 'B/Main.lean', content: 'b' },
  ]);
  assert.equal(p1, p2);
  assert.throws(() => canonicalizePosixPath('../secret.lean'));
  assert.throws(() => canonicalizePosixPath('/etc/passwd'));
  assert.throws(() => canonicalizePosixPath('C:\\Users\\a.lean'));
  assert.throws(() => canonicalizePosixPath('a\0b.lean'));
  assert.throws(() =>
    canonicalizeProjectPayload([
      { path: 'Main.lean', content: '1' },
      { path: 'Main.lean', content: '2' },
    ]),
  );

  // Ledger chain tamper detection
  const store = new WorkspaceStore();
  assert.equal(store.verifyLedgerChain('ws-liquid-tensor').valid, true);
  const ws = store.getWorkspace('ws-liquid-tensor')!;
  const tamperedWs: ArchonWorkspace = {
    ...ws,
    ledger: ws.ledger.map((e, idx) =>
      idx === 1 ? { ...e, payload: { ...e.payload, tampered: true } } : e,
    ),
  };
  const ledgerSvc = new WorkspaceLedgerService();
  assert.equal(ledgerSvc.verifyChain(tamperedWs).valid, false);
  assert.equal(ledgerSvc.verifyChain(tamperedWs).brokenSeq, 2);

  // Legacy FNV + synthetic seal quarantine (fail-closed -> legacy_unverified)
  const legacyWs: ArchonWorkspace = {
    ...ws,
    nodes: [
      {
        ...ws.nodes[0]!,
        status: 'kernel_verified',
        contentHash: `sha256-${'811c9dc5'.repeat(8)}`,
        kernelCertificate: {
          verifiedAt: 1000,
          contentHash: `sha256-${'811c9dc5'.repeat(8)}`,
          signatureSeal: 'LEAN4_KERNEL_SEAL_LEGACY_FAKE',
        },
      },
    ],
  };
  const migrated = migrateWorkspaceHashesToV2(legacyWs);
  assert.equal(migrated.report.quarantinedNodesCount, 1);
  assert.equal(migrated.workspace.nodes[0]!.status, 'legacy_unverified');
  assert.equal(migrated.workspace.nodes[0]!.kernelCertificate, undefined);
  assert.ok(isValidCanonicalSha256Digest(migrated.workspace.nodes[0]!.contentHash));
  console.log('  ✓ 202.3 Canonicalization v2, ledger chain integrity & fail-closed FNV quarantine verified');

  // 202.4 Lean lexical preflight state-machine scanner (NEG-004, NEG-005, NEG-006)
  const neg004 = scanLeanSnippetPreflight('theorem foo : True := by\n  sorry\n', 'Foo.lean');
  assert.equal(neg004.ok, false);
  assert.equal(neg004.issues[0]?.token, 'sorry');
  assert.equal(neg004.issues[0]?.line, 2);
  assert.equal(neg004.issues[0]?.column, 3);

  const neg005 = scanLeanProjectPreflight([
    { path: 'lakefile.lean', content: '-- sorry\npackage p where\n-- admit\nsorry' },
    { path: 'Main.lean', content: 'theorem main_ok : 1 = 1 := rfl' },
    { path: 'Aux/Sub.lean', content: 'lemma helper : False := by admit' },
  ]);
  assert.equal(neg005.ok, false);
  assert.equal(neg005.issues.length, 1);
  assert.equal(neg005.issues[0]?.path, 'Aux/Sub.lean');
  assert.equal(neg005.issues[0]?.token, 'admit');

  const neg006 = scanLeanSnippetPreflight(
    [
      '-- comment containing sorry and admit',
      '/- outer /- nested sorry comment -/ still comment admit -/',
      'def msg : String := "escaped \\"sorry\\" and admit"',
      'def my_sorry : Nat := 1',
      'theorem clean_thm : my_sorry = 1 := rfl',
    ].join('\n'),
    'Clean.lean',
  );
  assert.equal(neg006.ok, true);
  assert.equal(neg006.issues.length, 0);
  console.log('  ✓ 202.4 Deterministic Lean lexical preflight scanner verified (NEG-004..006)');

  // 202.5 Blueprint extraction epistemic rigor & cycle diagnostics (S2.4 + NEG-014)
  const extracted = extractBlueprintDAG([
    {
      path: 'Core.lean',
      content: [
        'axiom choice_ax : Prop',
        'def helper_val : Nat := 42',
        'theorem prove_me : True := by trivial',
        'lemma unproved_lem : False := by',
        '  sorry',
      ].join('\n'),
    },
    {
      path: 'test_witness.py',
      content: 'def test_invariant():\n    # Witness for: prove_me\n    assert 1 + 1 == 2\n',
    },
  ]);
  const byId = new Map(extracted.nodes.map((n) => [n.id, n]));
  assert.equal(byId.get('choice_ax')?.status, 'assumption');
  assert.equal(byId.get('helper_val')?.status, 'parsed');
  assert.equal(byId.get('prove_me')?.status, 'candidate');
  assert.equal(byId.get('unproved_lem')?.status, 'unproven');
  assert.equal(byId.get('test_invariant')?.status, 'candidate');
  for (const n of extracted.nodes) {
    assert.notEqual(n.status, 'kernel_verified');
    assert.notEqual(n.status, 'empirically_validated');
    assert.equal(n.kernelCertificate, undefined);
    assert.equal(n.empiricalCertificate, undefined);
    assert.ok(isValidCanonicalSha256Digest(n.contentHash));
  }
  const pyOnly = extractPythonWitnesses('w.py', 'def verify_eq():\n  assert 2 == 2\n');
  assert.equal(pyOnly[0]?.status, 'candidate');
  assert.equal(pyOnly[0]?.empiricalCertificate, undefined);

  const cycleRes = extractBlueprintDAG([
    { path: 'A.lean', content: 'theorem cycA : True := cycB\ntheorem cycB : True := cycA\n' },
  ]);
  assert.equal(cycleRes.acyclic, false);
  assert.ok(cycleRes.cycles.length >= 1);
  assert.ok(cycleRes.cycleEdges.length >= 1);

  // Segregated seed workspace ws-liquid-tensor does NOT start kernel_verified
  const seedWs = store.getWorkspace('ws-liquid-tensor')!;
  for (const seedNode of seedWs.nodes) {
    assert.notEqual(seedNode.status, 'kernel_verified');
    assert.equal(seedNode.kernelCertificate, undefined);
    assert.equal(seedNode.contentHash, computeContentHash(seedNode.code));
  }
  console.log('  ✓ 202.5 Blueprint extractor, cycle diagnostics & segregated seed workspace verified');

  // 202.6 Consensus adjudicator & HTTP endpoint epistemic guards (NEG-007..013, S2.5, S2.6)
  const testCode = 'theorem one_eq : 1 = 1 := rfl';
  const digestHex = sha256HexSync(testCode);
  const reqV1: VerificationRequestV1 = {
    protocolVersion: CANONICAL_VERIFICATION_PROTOCOL,
    requestId: 'req-neg-007',
    scope: 'snippet',
    sourceDigest: `sha256:${digestHex}`,
    environment: { leanToolchain: 'v4.35.0-rc4' },
    axiomPolicyId: STANDARD_AXIOM_POLICY,
    requireConsensus: true,
  };

  // NEG-007: sorryAx in axiomAudit rejected
  const evKiminaSorryAx = signEvidence({
    engine: 'kimina',
    contractVersion: CANONICAL_VERIFICATION_PROTOCOL,
    outcome: 'accepted',
    requestId: reqV1.requestId,
    sourceDigest: reqV1.sourceDigest,
    toolchain: 'v4.35.0-rc4',
    durationMs: 10,
    exitCode: 0,
    diagnostics: [],
    axiomAudit: {
      status: 'passed',
      observedAxioms: ['sorryAx'],
      allowedAxioms: [...STANDARD_AXIOM_ALLOWLIST],
    },
    error: null,
  });
  const evLakeClean = signEvidence({
    engine: 'lake',
    contractVersion: CANONICAL_VERIFICATION_PROTOCOL,
    outcome: 'accepted',
    requestId: reqV1.requestId,
    sourceDigest: reqV1.sourceDigest,
    toolchain: 'v4.35.0-rc4',
    durationMs: 15,
    exitCode: 0,
    diagnostics: [],
    axiomAudit: {
      status: 'passed',
      observedAxioms: ['propext'],
      allowedAxioms: [...STANDARD_AXIOM_ALLOWLIST],
    },
    error: null,
  });
  const neg007 = adjudicateHybridConsensus(reqV1, evKiminaSorryAx, evLakeClean);
  assert.equal(neg007.verified, false);
  assert.equal(neg007.verdict, 'unconfirmed');

  // NEG-008: missing axiom list -> not_run -> unconfirmed
  const req008: VerificationRequestV1 = { ...reqV1, requestId: 'req-neg-008' };
  const neg008 = adjudicateHybridConsensus(
    req008,
    signEvidence({
      engine: 'kimina',
      contractVersion: CANONICAL_VERIFICATION_PROTOCOL,
      outcome: 'accepted',
      requestId: req008.requestId,
      sourceDigest: req008.sourceDigest,
      toolchain: 'v4.35.0-rc4',
      durationMs: 10,
      exitCode: 0,
      diagnostics: [],
      axiomAudit: {
        status: 'not_run',
        observedAxioms: [],
        allowedAxioms: [...STANDARD_AXIOM_ALLOWLIST],
      },
      error: null,
    }),
    signEvidence({
      engine: 'lake',
      contractVersion: CANONICAL_VERIFICATION_PROTOCOL,
      outcome: 'accepted',
      requestId: req008.requestId,
      sourceDigest: req008.sourceDigest,
      toolchain: 'v4.35.0-rc4',
      durationMs: 15,
      exitCode: 0,
      diagnostics: [],
      axiomAudit: {
        status: 'passed',
        observedAxioms: [],
        allowedAxioms: [...STANDARD_AXIOM_ALLOWLIST],
      },
      error: null,
    }),
  );
  assert.equal(neg008.verified, false);
  assert.equal(neg008.verdict, 'unconfirmed');
  assert.equal(neg008.axiomAuditStatus, 'failed');
  assert.ok(neg008.reason.includes('not performed'));

  // NEG-009 & NEG-010: simulated / unavailable engine -> unconfirmed
  const neg009 = adjudicateHybridConsensus(
    { ...reqV1, requestId: 'req-neg-009' },
    { ...evKiminaSorryAx, requestId: 'req-neg-009', engine: 'simulator', outcome: 'simulated' },
    { ...evLakeClean, requestId: 'req-neg-009' },
  );
  assert.equal(neg009.verified, false);

  const neg010 = adjudicateHybridConsensus(
    { ...reqV1, requestId: 'req-neg-010' },
    { ...evKiminaSorryAx, requestId: 'req-neg-010', outcome: 'unavailable' },
    { ...evLakeClean, requestId: 'req-neg-010' },
  );
  assert.equal(neg010.verified, false);

  // HTTP /execute non-certifying + /consensus preflight short-circuit
  const harness = await createHttpHarness();
  try {
    const execRes = await request(harness.app)
      .post('/api/v1/lean/execute')
      .set('Authorization', `Bearer ${harness.adminToken}`)
      .send({ code: testCode, timeoutMs: 5000 });
    assert.equal(execRes.status, 200);
    assert.equal(execRes.body.verified, false);
    assert.equal(execRes.body.certification, null);
    assert.equal(execRes.body.executionLevel, 'single_engine_non_certifying');

    // NEG-004/005 via HTTP /consensus: sorry triggers 422 BEFORE invoking Kimina or Lake
    harness.resetCallCounts();
    const sorryCode = 'theorem cheat : False := by\n  sorry\n';
    const sorryCons = await request(harness.app)
      .post('/api/v1/lean/consensus')
      .set('Authorization', `Bearer ${harness.adminToken}`)
      .send({
        protocolVersion: CANONICAL_VERIFICATION_PROTOCOL,
        requestId: 'req-http-sorry',
        scope: 'snippet',
        sourceDigest: sha256Hex(sorryCode),
        environment: { leanToolchain: 'v4.35.0-rc4' },
        axiomPolicyId: STANDARD_AXIOM_POLICY,
        requireConsensus: true,
        code: sorryCode,
      });
    assert.equal(sorryCons.status, 422);
    assert.deepEqual(harness.getCallCounts(), { kiminaCalls: 0, lakeCalls: 0 });

    // NEG-011: Digest mismatch -> 400
    const badDigestRes = await request(harness.app)
      .post('/api/v1/lean/consensus')
      .set('Authorization', `Bearer ${harness.adminToken}`)
      .send({
        protocolVersion: CANONICAL_VERIFICATION_PROTOCOL,
        requestId: 'req-http-mismatch',
        scope: 'snippet',
        sourceDigest: sha256Hex('different code'),
        environment: { leanToolchain: 'v4.35.0-rc4' },
        axiomPolicyId: STANDARD_AXIOM_POLICY,
        requireConsensus: true,
        code: testCode,
      });
    assert.equal(badDigestRes.status, 400);

    // NEG-012: Forged evidence -> 400
    const forgedRes = await request(harness.app)
      .post('/api/v1/lean/consensus')
      .set('Authorization', `Bearer ${harness.adminToken}`)
      .send({
        protocolVersion: CANONICAL_VERIFICATION_PROTOCOL,
        requestId: 'req-http-forged',
        scope: 'snippet',
        sourceDigest: sha256Hex(testCode),
        environment: { leanToolchain: 'v4.35.0-rc4' },
        axiomPolicyId: STANDARD_AXIOM_POLICY,
        requireConsensus: true,
        code: testCode,
        kiminaEvidence: { outcome: 'accepted' },
      });
    assert.equal(forgedRes.status, 400);
  } finally {
    harness.cleanup();
  }

  // S2.6 WorkspaceMilestoneService + 1-byte mutation certificate invalidation
  const mockOrchestrator = {
    executeConsensus: async (input: { verificationReq: VerificationRequestV1 }) => ({
      protocolVersion: CANONICAL_VERIFICATION_PROTOCOL,
      requestId: input.verificationReq.requestId,
      verdict: 'confirmed_valid' as const,
      verified: true,
      seal: 'SEAL_KERNEL_VERIFIED_TIER5' as const,
      axiomPolicyCompliance: true,
      enginesConsulted: ['kimina', 'lake'],
      consensusAchieved: true,
      reason: 'Confirmed by mock consensus for S2.6 unit verification.',
      diagnostics: [],
    }),
  };
  const wsStore = new WorkspaceStore({ orchestrator: mockOrchestrator as never });
  wsStore.createWorkspace({
    id: 'ws-s26',
    name: 'S2.6 Workspace',
    description: 'Cert + mutation test',
    nodes: [
      {
        id: 'thm1',
        name: 'thm1',
        kind: 'theorem',
        language: 'lean4',
        filePath: 'Main.lean',
        lineRange: { start: 1, end: 1 },
        signature: 'theorem thm1 : 1 = 1',
        status: 'candidate',
        code: testCode,
        contentHash: computeContentHash(testCode),
        complexityWeight: 1,
        layer: 0,
      },
    ],
    edges: [],
  });

  // Fail-closed on sorry before consensus even starts
  const sorryAttempt = await wsStore.verifyNode('ws-s26', 'thm1', 'theorem thm1 : 1 = 1 := by sorry');
  assert.equal(sorryAttempt.success, false);
  assert.equal(sorryAttempt.code, 'HAS_SORRY');

  // Succeeds via consensus orchestrator
  const okAttempt = await wsStore.verifyNode('ws-s26', 'thm1', testCode, { id: 'u1', name: 'Verifier' });
  assert.equal(okAttempt.success, true);
  assert.equal(okAttempt.node?.status, 'kernel_verified');
  assert.equal(okAttempt.certificate?.seal, 'SEAL_KERNEL_VERIFIED_TIER5');

  // 1-byte mutation invalidates certificate & status immediately
  const mutated = wsStore.updateNodeContent('ws-s26', 'thm1', `${testCode} `, { id: 'u2', name: 'Editor' });
  assert.equal(mutated.invalidated, true);
  assert.equal(mutated.node?.status, 'candidate');
  assert.equal(mutated.node?.kernelCertificate, undefined);

  // HybridAdjudicator synchronous preflight ignores comment sorry but blocks real sorry
  assert.equal(hybridAdjudicator.adjudicate({ source: '-- sorry\ntheorem x : True := rfl' }).verified, false);
  assert.match(
    hybridAdjudicator.adjudicate({ source: 'theorem x : True := by sorry' }).reason,
    /contains unproven sorry/,
  );

  console.log('  ✓ 202.6 Dual-engine invariants, HTTP non-certifying /execute, preflight /consensus & mutation invalidation verified');
}

if (process.env.VITEST) {
  describe('Suite 202: SHA-256, Canonicalization v2, Preflight & Epistemic Authority', () => {
    it('passes all Sprint 2 cryptographic and epistemic invariant assertions', async () => {
      await runSuite202();
      expect(CANONICALIZATION_VERSION).toBe('v2');
    });

    it('closes Sprint 2 branches across sha256, hash-migration, milestone service, and lean consensus routes', async () => {
      // 1. Canonical JSON & POSIX path edge cases
      expect(canonicalizeJsonStable([null, undefined, NaN, -0, true, 42, 'hi', { b: 1, a: 2, skip: undefined }])).toBe(
        '[null,null,null,0,true,42,"hi",{"a":2,"b":1}]',
      );
      expect(canonicalizePosixPath('a\\b/c')).toBe('a/b/c');
      expect(() => canonicalizePosixPath('./a/b')).toThrow(/Invalid or traversal segment/);
      expect(() => canonicalizePosixPath('')).toThrow(/Empty file path/);
      expect(() => canonicalizePosixPath('a\0b')).toThrow(/Null byte/);
      expect(() => canonicalizePosixPath('C:\\temp\\a.lean')).toThrow(/Absolute path/);
      expect(() =>
        canonicalizeProjectPayload([{ path: 'a/B.lean', content: '1' }, { path: 'a\\B.lean', content: '2' }]),
      ).toThrow(/Duplicate file path/);
      const ledgerHashA = computeLedgerHashV2({
        seq: 1,
        prevHash: 'sha256-' + '0'.repeat(64),
        timestamp: 100,
        authorId: 'u1',
        type: 'note',
        payload: { ok: true },
      });
      const ledgerHashB = computeLedgerHashV2({
        seq: 1,
        prevHash: 'sha256-' + '0'.repeat(64),
        timestamp: 100,
        authorId: 'u1',
        type: 'note',
        nodeId: 'n1',
        payload: {},
      });
      expect(ledgerHashA).not.toBe(ledgerHashB);

      // 2. Hash migration edge branches (synthetic seal, cert hash mismatch, preserved verified, empty roadmap targets)
      const validCode = 'theorem clean : True := trivial';
      const validHash = computeContentHash(validCode);
      const empCode = 'def w_emp(): assert True';
      const migWs: ArchonWorkspace = {
        id: 'ws-mig-edges',
        name: 'Mig',
        description: '',
        rootPath: '/tmp/mig',
        toolchain: 'v4.35.0-rc4',
        collaborators: [],
        nodes: [
          {
            id: 'ok-kv',
            name: 'ok-kv',
            kind: 'theorem',
            language: 'lean4',
            filePath: 'A.lean',
            lineRange: { start: 1, end: 1 },
            signature: 'theorem clean : True',
            status: 'kernel_verified',
            code: validCode,
            contentHash: validHash,
            kernelCertificate: {
              seal: 'SEAL_KERNEL_VERIFIED_TIER5',
              tier: 'SEAL_KERNEL_VERIFIED_TIER5',
              contentHash: validHash,
              verifiedAt: 1,
              toolchain: 'v4.35.0-rc4',
              durationMs: 1,
              signatureSeal: 'SEAL_KERNEL_VERIFIED_TIER5',
            },
            complexityWeight: 1,
            layer: 0,
          },
          {
            id: 'ok-emp',
            name: 'ok-emp',
            kind: 'python_witness',
            language: 'python',
            filePath: 'w.py',
            lineRange: { start: 1, end: 1 },
            signature: 'def w_emp():',
            status: 'empirically_validated',
            code: empCode,
            contentHash: computeContentHash(empCode),
            complexityWeight: 1,
            layer: 0,
          },
          {
            id: 'synth-seal',
            name: 'synth-seal',
            kind: 'theorem',
            language: 'lean4',
            filePath: 'A.lean',
            lineRange: { start: 2, end: 2 },
            signature: 'theorem synth : True',
            status: 'kernel_verified',
            code: validCode,
            contentHash: validHash,
            kernelCertificate: {
              contentHash: validHash,
              verifiedAt: 1,
              toolchain: 'v4.35.0-rc4',
              durationMs: 1,
              signatureSeal: 'LEAN4_KERNEL_SEAL_' + 'static',
            },
            complexityWeight: 1,
            layer: 0,
          },
          {
            id: 'cert-mismatch',
            name: 'cert-mismatch',
            kind: 'theorem',
            language: 'lean4',
            filePath: 'A.lean',
            lineRange: { start: 3, end: 3 },
            signature: 'theorem mm : True',
            status: 'kernel_verified',
            code: validCode,
            contentHash: validHash,
            kernelCertificate: {
              seal: 'SEAL_KERNEL_VERIFIED_TIER5',
              tier: 'SEAL_KERNEL_VERIFIED_TIER5',
              contentHash: 'sha256-' + 'f'.repeat(64),
              verifiedAt: 1,
              toolchain: 'v4.35.0-rc4',
              durationMs: 1,
              signatureSeal: 'SEAL_KERNEL_VERIFIED_TIER5',
            },
            complexityWeight: 1,
            layer: 0,
          },
          {
            id: 'parsed-clean',
            name: 'parsed-clean',
            kind: 'definition',
            language: 'lean4',
            filePath: 'A.lean',
            lineRange: { start: 4, end: 4 },
            signature: 'def p : Nat',
            status: 'parsed',
            code: 'def p : Nat := 1',
            contentHash: computeContentHash('def p : Nat := 1'),
            complexityWeight: 1,
            layer: 0,
          },
        ],
        edges: [],
        ledger: [],
        roadmap: [
          { id: 'r-empty', title: 'Empty', description: '', targetNodeIds: [], completed: false, order: 1 },
          { id: 'r-ok', title: 'Valid', description: '', targetNodeIds: ['ok-kv', 'ok-emp'], completed: false, order: 2 },
        ],
        budget: {
          computeSecondsUsed: 0,
          computeSecondsLimit: 3600,
          tokensUsed: 0,
          proofsCompleted: 0,
          totalProofObligations: 5,
          hybridComplexityScore: 0,
        },
        createdAt: 1,
        updatedAt: 1,
      };
      const migrated = migrateWorkspaceHashesToV2(migWs);
      expect(migrated.report.preservedVerifiedCount).toBe(2);
      expect(migrated.report.quarantinedNodesCount).toBe(2);
      expect(migrated.workspace.roadmap[0]?.completed).toBe(false);
      expect(migrated.workspace.roadmap[1]?.completed).toBe(true);

      // 3. WorkspaceMilestoneService & mutation invalidation branches
      const ledger = new WorkspaceLedgerService();
      const unconfOrch = {
        executeConsensus: async () => ({
          protocolVersion: CANONICAL_VERIFICATION_PROTOCOL,
          requestId: 'r-unconf',
          verdict: 'unconfirmed' as const,
          verified: false,
          comparable: false,
          badge: 'Unverified',
          reason: '',
          axiomAuditStatus: 'not_run' as const,
          seal: null,
          engines: { kimina: { engine: 'simulator', outcome: 'simulated' }, lake: { engine: 'simulator', outcome: 'simulated' } },
        }),
      };
      const msUnconf = new WorkspaceMilestoneService(ledger, unconfOrch as never);
      const baseWs: ArchonWorkspace = {
        ...migWs,
        toolchain: '',
        nodes: [
          migWs.nodes[0]!,
          migWs.nodes[3]!, // mismatched cert hash
          {
            ...migWs.nodes[0]!,
            id: 'kv-nocert',
            kernelCertificate: undefined,
          },
          {
            ...migWs.nodes[0]!,
            id: 'leg-unv',
            status: 'legacy_unverified',
          },
          {
            ...migWs.nodes[4]!,
            id: 'ax-node',
            kind: 'axiom',
            status: 'assumption',
            code: 'axiom ax1 : Prop',
            contentHash: computeContentHash('axiom ax1 : Prop'),
          },
        ],
        roadmap: [
          {
            id: 'r-mix',
            title: 'Mix',
            description: '',
            targetNodeIds: ['ok-kv', 'cert-mismatch', 'kv-nocert', 'leg-unv'],
            completed: false,
            order: 1,
          },
        ],
      };

      const unconfRes = await msUnconf.verifyNode(baseWs, 'ok-kv');
      expect(unconfRes.result.success).toBe(false);
      expect(unconfRes.result.code).toBe('VERIFICATION_UNCONFIRMED');

      // Mutate branches: undefined ws, missing node, unchanged code, axiom, definition, unproven sorry
      expect(msUnconf.invalidateNodeCertificateOnMutation(undefined, 'x', 'a').invalidated).toBe(false);
      expect(msUnconf.invalidateNodeCertificateOnMutation(baseWs, 'missing', 'a').invalidated).toBe(false);
      expect(msUnconf.invalidateNodeCertificateOnMutation(baseWs, 'ax-node', 'axiom ax1 : Prop').invalidated).toBe(false);
      const mutAx = msUnconf.invalidateNodeCertificateOnMutation(baseWs, 'ax-node', 'axiom ax1 : Type');
      expect(mutAx.node?.status).toBe('assumption');
      const mutDef = msUnconf.invalidateNodeCertificateOnMutation(migWs, 'parsed-clean', 'def p : Nat := 2');
      expect(mutDef.node?.status).toBe('parsed');
      const mutSorry = msUnconf.invalidateNodeCertificateOnMutation(baseWs, 'ok-kv', 'theorem clean : True := by sorry');
      expect(mutSorry.node?.status).toBe('unproven');
      expect(mutSorry.invalidated).toBe(true);

      // 4. HTTP /api/v1/lean/consensus additional validation branches
      const harness = await createHttpHarness();
      try {
        const emptyCons = await request(harness.app)
          .post('/api/v1/lean/consensus')
          .set('Authorization', `Bearer ${harness.adminToken}`)
          .send({
            protocolVersion: CANONICAL_VERIFICATION_PROTOCOL,
            requestId: 'req-empty',
            scope: 'snippet',
            sourceDigest: sha256Hex('x'),
            environment: { leanToolchain: 'v4.35.0-rc4' },
          });
        expect(emptyCons.status).toBe(400);
        expect(emptyCons.body.type).toBe('https://polyglot.dev/errors/invalid-consensus-payload');

        const badDigestCons = await request(harness.app)
          .post('/api/v1/lean/consensus')
          .set('Authorization', `Bearer ${harness.adminToken}`)
          .send({
            protocolVersion: CANONICAL_VERIFICATION_PROTOCOL,
            requestId: 'req-baddig',
            scope: 'snippet',
            code: 'theorem t : True := trivial',
            sourceDigest: 'not-a-sha256',
            environment: { leanToolchain: 'v4.35.0-rc4' },
          });
        expect(badDigestCons.status).toBe(400);

        const mismatchDigestCons = await request(harness.app)
          .post('/api/v1/lean/consensus')
          .set('Authorization', `Bearer ${harness.adminToken}`)
          .send({
            protocolVersion: CANONICAL_VERIFICATION_PROTOCOL,
            requestId: 'req-mismdig',
            scope: 'snippet',
            code: 'theorem t : True := trivial',
            sourceDigest: `sha256:${'0123456789abcdef'.repeat(4)}`,
            environment: { leanToolchain: 'v4.35.0-rc4' },
          });
        expect(mismatchDigestCons.status).toBe(400);

        const projFiles = [
          { path: 'B.lean', content: 'def b := 2' },
          { path: 'A.lean', content: 'def a := 1' },
        ];
        const projDigest = sha256Hex(canonicalizeProjectPayload(projFiles));
        const filesCons = await request(harness.app)
          .post('/api/v1/lean/consensus')
          .set('Authorization', `Bearer ${harness.adminToken}`)
          .send({
            protocolVersion: CANONICAL_VERIFICATION_PROTOCOL,
            requestId: 'req-files-ok',
            scope: 'project',
            files: projFiles,
            sourceDigest: projDigest,
            environment: { leanToolchain: 'v4.35.0-rc4' },
          });
        expect(filesCons.status).toBe(200);
        expect(filesCons.body.verified).toBe(false);
      } finally {
        harness.cleanup();
      }
    });
  });
}

if (process.argv[1]?.endsWith('suite-202-sha256-and-epistemic.test.ts')) {
  runSuite202()
    .then(() => {
      console.log('Suite 202 passed.');
      process.exit(0);
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
