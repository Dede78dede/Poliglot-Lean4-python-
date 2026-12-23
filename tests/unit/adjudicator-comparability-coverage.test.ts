import { describe, expect, it } from 'vitest';
import {
  auditAxiomsCore,
  checkAcceptedConsensusPreconditions,
  checkComparabilityCore,
} from '../../server/src/services/verification/adjudicator-comparability';
import {
  CANONICAL_VERIFICATION_PROTOCOL,
  STANDARD_AXIOM_ALLOWLIST,
  STANDARD_AXIOM_POLICY,
  type AxiomAuditReport,
  type EngineEvidence,
  type VerificationRequestV1,
} from '../../server/src/services/verification/hybrid-adjudicator';

import { sha256Hex } from '../../server/src/services/verification/server-provenance';

const VALID_DIGEST_A = sha256Hex('theorem alpha : True := trivial');
const VALID_DIGEST_B = sha256Hex('theorem beta : True := trivial');
const VALID_IMAGE_DIGEST = `ghcr.io/polyglot/runner@${sha256Hex('kimina-image-v1')}`;
const OTHER_IMAGE_DIGEST = `ghcr.io/polyglot/runner@${sha256Hex('lake-runner-image-v1')}`;

function makeRequest(overrides?: Partial<VerificationRequestV1>): VerificationRequestV1 {
  return {
    protocolVersion: CANONICAL_VERIFICATION_PROTOCOL,
    requestId: 'req-comp-001',
    scope: 'snippet',
    sourceDigest: VALID_DIGEST_A,
    environment: {
      leanToolchain: 'v4.35.0-rc4',
    },
    axiomPolicyId: STANDARD_AXIOM_POLICY,
    requireConsensus: true,
    ...overrides,
  };
}

function makeEvidence(engine: 'kimina' | 'lake' | 'simulator', overrides?: Partial<EngineEvidence>): EngineEvidence {
  return {
    engine,
    contractVersion: CANONICAL_VERIFICATION_PROTOCOL,
    outcome: 'accepted',
    requestId: 'req-comp-001',
    sourceDigest: VALID_DIGEST_A,
    toolchain: 'v4.35.0-rc4',
    durationMs: 10,
    exitCode: 0,
    diagnostics: [],
    axiomAudit: {
      status: 'passed',
      observedAxioms: ['propext'],
      allowedAxioms: STANDARD_AXIOM_ALLOWLIST,
    },
    error: null,
    ...overrides,
  };
}

describe('adjudicator-comparability branch coverage', () => {
  it('accepts a fully comparable dual-engine request', () => {
    const res = checkComparabilityCore(
      makeRequest({
        contextDigest: 'ctx-1',
        targetIds: ['thm_b', 'thm_a'],
        environment: {
          leanToolchain: 'v4.35.0-rc4',
          manifestDigest: 'man-1',
          kiminaImageDigest: VALID_IMAGE_DIGEST,
          lakeRunnerImageDigest: OTHER_IMAGE_DIGEST,
        },
      }),
      makeEvidence('kimina', {
        contextDigest: 'ctx-1',
        manifestDigest: 'man-1',
        imageDigest: VALID_IMAGE_DIGEST,
        targetIds: ['thm_a', 'thm_b'],
      }),
      makeEvidence('lake', {
        contextDigest: 'ctx-1',
        manifestDigest: 'man-1',
        imageDigest: OTHER_IMAGE_DIGEST,
        targetIds: ['thm_b', 'thm_a'],
      }),
      CANONICAL_VERIFICATION_PROTOCOL,
      STANDARD_AXIOM_POLICY,
    );

    expect(res.comparable).toBe(true);
    expect(res.reasons).toEqual([]);
  });

  it('rejects unsupported protocol, policy, engine pair, and requestId mismatches', () => {
    const req = makeRequest({
      protocolVersion: 'invalid.v0' as typeof CANONICAL_VERIFICATION_PROTOCOL,
      axiomPolicyId: 'custom.policy',
    });
    const res = checkComparabilityCore(
      req,
      makeEvidence('simulator', { requestId: 'other-k' }),
      makeEvidence('kimina', { requestId: 'other-l' }),
      CANONICAL_VERIFICATION_PROTOCOL,
      STANDARD_AXIOM_POLICY,
    );

    expect(res.comparable).toBe(false);
    expect(res.reasons.some((r) => r.includes('Unsupported protocol version'))).toBe(true);
    expect(res.reasons.some((r) => r.includes('Unsupported axiom policy'))).toBe(true);
    expect(res.reasons.some((r) => r.includes('Distinct dual engines required'))).toBe(true);
    expect(res.reasons.some((r) => r.includes('Request ID mismatch'))).toBe(true);
  });

  it('covers invalid and mismatched sourceDigest and contextDigest branches', () => {
    const invalidRes = checkComparabilityCore(
      makeRequest({ sourceDigest: 'not-a-digest', contextDigest: 'ctx-req' }),
      makeEvidence('kimina', { sourceDigest: 'bad-k', contextDigest: undefined }),
      makeEvidence('lake', { sourceDigest: 'bad-l', contextDigest: undefined }),
      CANONICAL_VERIFICATION_PROTOCOL,
      STANDARD_AXIOM_POLICY,
    );
    expect(invalidRes.reasons.some((r) => r.includes('Invalid SHA-256 source digest format in request'))).toBe(true);
    expect(invalidRes.reasons.some((r) => r.includes('Invalid SHA-256 source digest format in engine evidence'))).toBe(true);
    expect(invalidRes.reasons.some((r) => r.includes('Context digest mismatch against request'))).toBe(true);

    const mismatchRes = checkComparabilityCore(
      makeRequest({ sourceDigest: VALID_DIGEST_A }),
      makeEvidence('kimina', { sourceDigest: VALID_DIGEST_B, contextDigest: undefined }),
      makeEvidence('lake', { sourceDigest: VALID_DIGEST_A, contextDigest: 'ctx-only-lake' }),
      CANONICAL_VERIFICATION_PROTOCOL,
      STANDARD_AXIOM_POLICY,
    );
    expect(mismatchRes.reasons.some((r) => r.includes('Source digest mismatch'))).toBe(true);
    expect(mismatchRes.reasons.some((r) => r.includes('Request source digest mismatch'))).toBe(true);
    expect(mismatchRes.reasons.some((r) => r.includes('Context digest mismatch: Kimina (missing) vs Lake (ctx-only-lake)'))).toBe(true);

    const contextMissingLake = checkComparabilityCore(
      makeRequest(),
      makeEvidence('kimina', { contextDigest: 'ctx-only-kimina' }),
      makeEvidence('lake', { contextDigest: undefined }),
      CANONICAL_VERIFICATION_PROTOCOL,
      STANDARD_AXIOM_POLICY,
    );
    expect(contextMissingLake.reasons.some((r) => r.includes('Kimina (ctx-only-kimina) vs Lake (missing)'))).toBe(true);
  });

  it('covers toolchain, manifestDigest, and production imageDigest checks', () => {
    const missingRes = checkComparabilityCore(
      makeRequest({ environment: { leanToolchain: '' } }),
      makeEvidence('kimina', { toolchain: undefined, manifestDigest: undefined }),
      makeEvidence('lake', { toolchain: undefined, manifestDigest: 'man-l' }),
      CANONICAL_VERIFICATION_PROTOCOL,
      STANDARD_AXIOM_POLICY,
    );
    expect(missingRes.reasons.some((r) => r.includes('Toolchain required across request and both engines'))).toBe(true);
    expect(missingRes.reasons.some((r) => r.includes('Manifest digest mismatch: Kimina (missing) vs Lake (man-l)'))).toBe(true);

    const mismatchManifestKimina = checkComparabilityCore(
      makeRequest({ environment: { leanToolchain: 'v4.35.0-rc4' } }),
      makeEvidence('kimina', { toolchain: 'v4.34.0', manifestDigest: 'man-k' }),
      makeEvidence('lake', { toolchain: 'v4.35.0-rc4', manifestDigest: undefined }),
      CANONICAL_VERIFICATION_PROTOCOL,
      STANDARD_AXIOM_POLICY,
    );
    expect(mismatchManifestKimina.reasons.some((r) => r.includes('Toolchain mismatch'))).toBe(true);
    expect(mismatchManifestKimina.reasons.some((r) => r.includes('Kimina (man-k) vs Lake (missing)'))).toBe(true);

    const reqEnvMismatch = checkComparabilityCore(
      makeRequest({
        environment: {
          leanToolchain: 'v4.35.0-rc4',
          manifestDigest: 'man-req',
          kiminaImageDigest: VALID_IMAGE_DIGEST,
          lakeRunnerImageDigest: OTHER_IMAGE_DIGEST,
        },
      }),
      makeEvidence('kimina', { manifestDigest: 'man-other', imageDigest: 'tag:mutable' }),
      makeEvidence('lake', { manifestDigest: 'man-req', imageDigest: 'tag:other' }),
      CANONICAL_VERIFICATION_PROTOCOL,
      STANDARD_AXIOM_POLICY,
    );
    expect(reqEnvMismatch.reasons.some((r) => r.includes('Manifest digest mismatch between request'))).toBe(true);
    expect(reqEnvMismatch.reasons.some((r) => r.includes('Kimina runner image digest mismatch'))).toBe(true);
    expect(reqEnvMismatch.reasons.some((r) => r.includes('Lake runner image digest mismatch'))).toBe(true);

    const previousNodeEnv = process.env['NODE_ENV'];
    try {
      process.env['NODE_ENV'] = 'production';
      const prodFail = checkComparabilityCore(
        makeRequest(),
        makeEvidence('kimina', { imageDigest: undefined }),
        makeEvidence('lake', { imageDigest: 'latest' }),
        CANONICAL_VERIFICATION_PROTOCOL,
        STANDARD_AXIOM_POLICY,
      );
      expect(prodFail.reasons.some((r) => r.includes('Kimina image digest must be an immutable'))).toBe(true);
      expect(prodFail.reasons.some((r) => r.includes('Lake runner image digest must be an immutable'))).toBe(true);

      const prodPass = checkComparabilityCore(
        makeRequest(),
        makeEvidence('kimina', { imageDigest: VALID_IMAGE_DIGEST }),
        makeEvidence('lake', { imageDigest: OTHER_IMAGE_DIGEST }),
        CANONICAL_VERIFICATION_PROTOCOL,
        STANDARD_AXIOM_POLICY,
      );
      expect(prodPass.comparable).toBe(true);
    } finally {
      if (previousNodeEnv === undefined) {
        delete process.env['NODE_ENV'];
      } else {
        process.env['NODE_ENV'] = previousNodeEnv;
      }
    }
  });

  it('covers all targetIds comparison branches', () => {
    const dupAndMissing = checkComparabilityCore(
      makeRequest({ targetIds: [' t1 ', 't1', '  '] }),
      makeEvidence('kimina', { targetIds: undefined }),
      makeEvidence('lake', { targetIds: undefined }),
      CANONICAL_VERIFICATION_PROTOCOL,
      STANDARD_AXIOM_POLICY,
    );
    expect(dupAndMissing.reasons.some((r) => r.includes('Duplicate target IDs'))).toBe(true);
    expect(dupAndMissing.reasons.some((r) => r.includes('Target IDs mismatch: expected [t1]'))).toBe(true);

    const engineOnlyMismatch = checkComparabilityCore(
      makeRequest({ targetIds: undefined }),
      makeEvidence('kimina', { targetIds: ['t1'] }),
      makeEvidence('lake', { targetIds: ['t2'] }),
      CANONICAL_VERIFICATION_PROTOCOL,
      STANDARD_AXIOM_POLICY,
    );
    expect(engineOnlyMismatch.reasons.some((r) => r.includes('Kimina [t1] vs Lake [t2]'))).toBe(true);

    const emptyReqTargets = checkComparabilityCore(
      makeRequest({ targetIds: ['   '] }),
      makeEvidence('kimina', { targetIds: ['t1'] }),
      makeEvidence('lake', { targetIds: ['t1'] }),
      CANONICAL_VERIFICATION_PROTOCOL,
      STANDARD_AXIOM_POLICY,
    );
    expect(emptyReqTargets.comparable).toBe(true);

    const engineOnlyMatch = checkComparabilityCore(
      makeRequest({ targetIds: undefined }),
      makeEvidence('kimina', { targetIds: ['b', 'a'] }),
      makeEvidence('lake', { targetIds: ['a', 'b'] }),
      CANONICAL_VERIFICATION_PROTOCOL,
      STANDARD_AXIOM_POLICY,
    );
    expect(engineOnlyMatch.comparable).toBe(true);
  });

  it('covers all auditAxiomsCore branches', () => {
    expect(auditAxiomsCore(undefined, STANDARD_AXIOM_ALLOWLIST).passed).toBe(false);

    expect(
      auditAxiomsCore(
        { status: 'failed', observedAxioms: [], allowedAxioms: STANDARD_AXIOM_ALLOWLIST },
        STANDARD_AXIOM_ALLOWLIST,
      ),
    ).toEqual({ passed: false, violations: ['Pre-existing axiom extraction failure'] });

    expect(
      auditAxiomsCore(
        {
          status: 'failed',
          observedAxioms: [],
          allowedAxioms: STANDARD_AXIOM_ALLOWLIST,
          violations: ['CUSTOM_EXTRACTION_ERR'],
        },
        STANDARD_AXIOM_ALLOWLIST,
      ),
    ).toEqual({ passed: false, violations: ['CUSTOM_EXTRACTION_ERR'] });

    expect(
      auditAxiomsCore(
        { status: 'not_run', observedAxioms: [], allowedAxioms: STANDARD_AXIOM_ALLOWLIST },
        STANDARD_AXIOM_ALLOWLIST,
      ),
    ).toEqual({ passed: false, violations: ['Axiom audit was not performed or not applicable'] });

    const complexReport: AxiomAuditReport = {
      status: 'passed',
      observedAxioms: ['propext', 'sorryAx', 'MyUnsafeAxiom'],
      allowedAxioms: STANDARD_AXIOM_ALLOWLIST,
      missingTargets: ['t_miss'],
      duplicateTargets: ['t_dup'],
      expectedTargets: ['t_a', 't_a'],
      auditedTargets: ['t_other', 't_other'],
    };
    const complexRes = auditAxiomsCore(complexReport, STANDARD_AXIOM_ALLOWLIST);
    expect(complexRes.passed).toBe(false);
    expect(complexRes.violations).toContain('sorryAx');
    expect(complexRes.violations).toContain('MyUnsafeAxiom');
    expect(complexRes.violations).toContain('AXIOM_AUDIT_MISSING_TARGETS:t_miss');
    expect(complexRes.violations).toContain('AXIOM_AUDIT_DUPLICATE_TARGETS:t_dup');
    expect(complexRes.violations).toContain('AXIOM_AUDIT_DUPLICATE_EXPECTED_TARGETS');
    expect(complexRes.violations).toContain('AXIOM_AUDIT_MISSING_TARGETS:t_a');
    expect(complexRes.violations).toContain('AXIOM_AUDIT_DUPLICATE_AUDITED_TARGETS');

    const zeroTargetRes = auditAxiomsCore(
      { status: 'passed', observedAxioms: ['propext'], allowedAxioms: STANDARD_AXIOM_ALLOWLIST },
      STANDARD_AXIOM_ALLOWLIST,
      ['   '],
    );
    expect(zeroTargetRes.violations).toContain('AXIOM_AUDIT_ZERO_TARGETS');

    const cleanTargetRes = auditAxiomsCore(
      {
        status: 'passed',
        observedAxioms: ['propext'],
        allowedAxioms: STANDARD_AXIOM_ALLOWLIST,
        auditedTargets: ['t_a'],
      },
      STANDARD_AXIOM_ALLOWLIST,
      ['t_a'],
    );
    expect(cleanTargetRes).toEqual({ passed: true, violations: [] });
  });

  it('covers all checkAcceptedConsensusPreconditions branches', () => {
    const nonZeroPassed = checkAcceptedConsensusPreconditions(
      makeEvidence('kimina', { exitCode: 1 }),
      makeEvidence('lake', { exitCode: 0 }),
      true,
      [],
    );
    expect(nonZeroPassed?.axiomAuditStatus).toBe('passed');

    const nonZeroFailed = checkAcceptedConsensusPreconditions(
      makeEvidence('kimina', { exitCode: 0 }),
      makeEvidence('lake', { exitCode: 2 }),
      false,
      ['sorryAx'],
    );
    expect(nonZeroFailed?.axiomAuditStatus).toBe('failed');

    const diagErr = checkAcceptedConsensusPreconditions(
      makeEvidence('kimina', { diagnostics: [{ severity: 'error', message: 'type mismatch' }] }),
      makeEvidence('lake'),
      true,
      [],
    );
    expect(diagErr?.reason).toContain('Diagnostics contain errors');

    const diagSorry = checkAcceptedConsensusPreconditions(
      makeEvidence('kimina'),
      makeEvidence('lake', { diagnostics: [{ severity: 'warning', message: 'declaration uses sorry' }] }),
      true,
      [],
    );
    expect(diagSorry?.reason).toContain('sorry/admit');

    const axiomFail = checkAcceptedConsensusPreconditions(
      makeEvidence('kimina'),
      makeEvidence('lake'),
      false,
      ['badAxiom'],
    );
    expect(axiomFail?.reason).toContain('badAxiom');

    expect(
      checkAcceptedConsensusPreconditions(makeEvidence('kimina'), makeEvidence('lake'), true, []),
    ).toBeNull();
  });
});
