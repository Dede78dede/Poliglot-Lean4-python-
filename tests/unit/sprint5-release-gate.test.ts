/**
 * Sprint 5 Unit Suite — Release Gate Integrity (NEG-024) & Mutation Killers
 *
 * Covers 100% of branches in `shared/release/release-gate-validator.ts` and
 * serves as the fast differential mutation target for `scripts/run-mutation-tests.ts`.
 */

import { describe, it, expect } from 'vitest';
import {
  evaluateReleaseDecision,
  isValidCommitSha,
  validateGateReportIntegrity,
  type GateExecutionRecord,
  type GateStatus,
  type SprintEvidenceReport,
} from '../../shared/release/release-gate-validator';
import { computeContentHash } from '../../shared/crypto/sha256';
import { scanLeanSnippetPreflight } from '../../shared/verification/lean-lexical-preflight';
import { evaluateFormalVerification } from '../../server/src/services/verification-formula';
import { APP_ROLES, hasRole } from '../../shared/auth/roles';

function buildValidReport(
  overrides: Partial<SprintEvidenceReport> = {},
): SprintEvidenceReport {
  return {
    documentId: 'PCS-ENG-SPEC-5S-2026-12-14-001',
    specVersion: '1.0.0',
    sprint: 5,
    commitSha: 'a1b2c3d4e5f6789012345678901234567890abcd',
    startedAt: '2026-12-18T10:00:00.000Z',
    completedAt: '2026-12-18T11:00:00.000Z',
    tasks: [
      {
        taskId: 'S5.1',
        status: 'passed',
        pullRequests: ['PR-S5-1'],
        evidence: ['reports/sprint-5/SPRINT_5_REPORT.md'],
        notes: 'All offline gates passed',
      },
    ],
    gates: {
      G0: 'passed',
      G1: 'passed',
      G2: 'passed',
      G3: 'passed',
      G4: 'passed',
      G5: 'passed',
      W4: 'passed',
    },
    regressions: [],
    migrations: ['001_multi_tenant_rls.sql', '002_sprint3_multi_tenant_rls.sql'],
    acceptedDeviations: [],
    unresolvedRisks: [],
    nextSprintEntryCriteria: [],
    ...overrides,
  };
}

function buildValidRecords(): GateExecutionRecord[] {
  return [
    { gateId: 'G0', status: 'passed', command: 'git rev-parse HEAD && npm run sbom', executed: true },
    { gateId: 'G1', status: 'passed', command: 'docker compose config && docker build', executed: true, externalInfraRequired: true },
    { gateId: 'G2', status: 'passed', command: 'kimina + lake readiness', executed: true, externalInfraRequired: true },
    { gateId: 'G3', status: 'passed', command: 'db contract + tenant isolation', executed: true },
    { gateId: 'G4', status: 'passed', command: 'security + epistemic check', executed: true },
    { gateId: 'G5', status: 'passed', command: 'coverage + lint + tests', executed: true },
    { gateId: 'W4', status: 'passed', command: 'playwright collab-w4.spec.mjs', executed: true, externalInfraRequired: true },
  ];
}

describe('Sprint 5 Release Gate & Provenance Validator (NEG-024)', () => {
  it('validates real hex commit SHAs and rejects UNAVAILABLE_NO_GIT or empty strings', () => {
    expect(isValidCommitSha('UNAVAILABLE_NO_GIT')).toBe(false);
    expect(isValidCommitSha('')).toBe(false);
    expect(isValidCommitSha('not-a-hex-sha!')).toBe(false);
    expect(isValidCommitSha('deadbeef')).toBe(true);
    expect(isValidCommitSha('0123456789abcdef0123456789abcdef01234567')).toBe(true);
  });

  it('NEG-024: fails closed when an unexecuted, mock-only, or UNAVAILABLE_NO_GIT gate claims passed', () => {
    const baseReport = buildValidReport({ commitSha: 'UNAVAILABLE_NO_GIT' });
    const badRecords: GateExecutionRecord[] = [
      { gateId: 'G0', status: 'passed', command: 'git rev-parse HEAD', executed: true },
      { gateId: 'G1', status: 'passed', command: 'docker compose up', executed: false },
      { gateId: 'W4', status: 'passed', command: 'in-process ws mock', executed: true, simulatedOrMockOnly: true },
      {
        gateId: 'G2',
        status: 'skipped_with_approved_reason',
        command: 'kimina live',
        executed: false,
        approvedReason: '',
      },
      { gateId: 'G9', status: 'bogus_status' as unknown as GateStatus, command: 'noop', executed: false },
    ];

    const reportWithBadMap = buildValidReport({
      commitSha: 'UNAVAILABLE_NO_GIT',
      gates: {
        G0: 'passed',
        G1: 'passed',
        G2: 'blocked',
        G3: 'passed',
        G4: 'passed',
        G5: 'passed',
        G8: 'not_valid' as unknown as GateStatus,
      },
      tasks: [
        {
          taskId: 'S5.X',
          status: 'deferred',
          pullRequests: [],
          evidence: [],
          notes: '   ',
        },
      ],
    });

    const validation = validateGateReportIntegrity({
      report: reportWithBadMap,
      gateRecords: badRecords,
    });
    expect(validation.valid).toBe(false);
    const codes = new Set(validation.violations.map((v) => v.code));
    expect(codes.has('UNEXECUTED_GATE_CLAIMED_PASSED')).toBe(true);
    expect(codes.has('STATIC_OR_MOCK_CANNOT_PASS_INFRA_GATE')).toBe(true);
    expect(codes.has('INVALID_COMMIT_SHA_FOR_PASSED_GATE')).toBe(true);
    expect(codes.has('SKIPPED_MISSING_REASON')).toBe(true);
    expect(codes.has('INVALID_GATE_STATUS')).toBe(true);
    expect(codes.has('REPORT_GATE_MISMATCH')).toBe(true);
    expect(codes.has('DEFERRED_TASK_MISSING_RATIONALE')).toBe(true);

    const decision = evaluateReleaseDecision({
      report: baseReport,
      gateRecords: badRecords,
      requestedTarget: '2.3.0-ga',
    });
    expect(decision.allowed).toBe(false);
    expect(decision.decision).toBe('REJECT_GA_PROMOTION');
    expect(decision.authorizedVersion).toBe('2.3.0-rc');
    expect(decision.integrityValid).toBe(false);
  });

  it('holds 2.3.0-rc when external infra gates are honestly blocked and allows GA only when all G0–G5 + W4 pass', () => {
    const honestBlockedReport = buildValidReport({
      commitSha: 'UNAVAILABLE_NO_GIT',
      gates: {
        G0: 'blocked',
        G1: 'blocked',
        G2: 'blocked',
        G3: 'passed',
        G4: 'passed',
        G5: 'blocked',
        W4: 'blocked',
      },
    });
    const honestRecords: GateExecutionRecord[] = [
      { gateId: 'G0', status: 'blocked', command: 'git rev-parse HEAD', executed: true, externalInfraRequired: true },
      { gateId: 'G1', status: 'blocked', command: 'docker build', executed: false, externalInfraRequired: true },
      { gateId: 'G2', status: 'blocked', command: 'kimina+lake', executed: false, externalInfraRequired: true },
      { gateId: 'G3', status: 'passed', command: 'sqlite+pg-contract', executed: true },
      { gateId: 'G4', status: 'passed', command: 'audit+secrets+epistemic', executed: true },
      { gateId: 'G5', status: 'blocked', command: 'sonar+w4', executed: false, externalInfraRequired: true },
      { gateId: 'W4', status: 'blocked', command: 'playwright', executed: false, externalInfraRequired: true },
    ];

    const holdDecision = evaluateReleaseDecision({
      report: honestBlockedReport,
      gateRecords: honestRecords,
      requestedTarget: '2.3.0-rc',
    });
    expect(holdDecision.allowed).toBe(true);
    expect(holdDecision.decision).toBe('HOLD_RC');
    expect(holdDecision.authorizedVersion).toBe('2.3.0-rc');
    expect(holdDecision.blockingGates).toEqual(['G0', 'G1', 'G2', 'G5', 'W4']);

    const rejectGa = evaluateReleaseDecision({
      report: honestBlockedReport,
      gateRecords: honestRecords,
      requestedTarget: '2.3.0-ga',
    });
    expect(rejectGa.allowed).toBe(false);
    expect(rejectGa.decision).toBe('REJECT_GA_PROMOTION');
    expect(rejectGa.authorizedVersion).toBe('2.3.0-rc');

    const promoteGa = evaluateReleaseDecision({
      report: buildValidReport(),
      gateRecords: buildValidRecords(),
      requestedTarget: '2.3.0-ga',
    });
    expect(promoteGa.allowed).toBe(true);
    expect(promoteGa.decision).toBe('PROMOTE_GA');
    expect(promoteGa.authorizedVersion).toBe('2.3.0-ga');
    expect(promoteGa.blockingGates).toEqual([]);

    // Isolated MUT-GATE-01 killer: complete records where only G3 claims passed with executed=false
    const isolatedUnexecuted = buildValidRecords().map((r) =>
      r.gateId === 'G3' ? { ...r, executed: false } : r,
    );
    const unexecCheck = validateGateReportIntegrity({
      report: buildValidReport(),
      gateRecords: isolatedUnexecuted,
    });
    expect(unexecCheck.valid).toBe(false);
    expect(unexecCheck.violations.map((v) => v.code)).toContain('UNEXECUTED_GATE_CLAIMED_PASSED');

    // Isolated MUT-GATE-02 killer: G0 passed with invalid/missing commit SHA must emit INVALID_COMMIT_SHA_FOR_PASSED_GATE
    const g0ShaCheck = validateGateReportIntegrity({
      report: buildValidReport({ commitSha: 'UNAVAILABLE_NO_GIT' }),
      gateRecords: buildValidRecords(),
    });
    expect(g0ShaCheck.valid).toBe(false);
    expect(g0ShaCheck.violations.map((v) => v.code)).toContain('INVALID_COMMIT_SHA_FOR_PASSED_GATE');

    const explicitHoldClean = evaluateReleaseDecision({
      report: buildValidReport(),
      gateRecords: buildValidRecords(),
    });
    expect(explicitHoldClean.decision).toBe('HOLD_RC');
    expect(explicitHoldClean.allowed).toBe(true);

    const missingMandatoryGate = evaluateReleaseDecision({
      report: buildValidReport({
        gates: { G0: 'passed', G1: 'passed', G2: 'passed', G3: 'passed', G4: 'passed' },
      }),
      gateRecords: buildValidRecords(),
      requestedTarget: '2.3.0-ga',
    });
    expect(missingMandatoryGate.decision).toBe('REJECT_GA_PROMOTION');
    expect(missingMandatoryGate.blockingGates).toContain('G5');
  });

  it('kills cryptographic, preflight, 5-term verification formula, and RBAC mutants deterministically', () => {
    // MUT-HASH-01 & MUT-HASH-02: exact NIST FIPS 180-4 empty & abc SHA-256 vectors
    expect(computeContentHash('')).toBe(
      'sha256-e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    );
    expect(computeContentHash('abc')).toBe(
      'sha256-ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );

    // MUT-PREFLIGHT-01 & MUT-PREFLIGHT-02
    const blocked = scanLeanSnippetPreflight('theorem t : True := by sorry');
    expect(blocked.ok).toBe(false);
    const nested = scanLeanSnippetPreflight('/- outer /- inner -/ sorry -/\ntheorem t : True := by trivial');
    expect(nested.ok).toBe(true);
    const afterClosedNested = scanLeanSnippetPreflight('/- outer /- inner -/ -/\ntheorem t : True := by sorry');
    expect(afterClosedNested.ok).toBe(false);

    // MUT-FORMULA-01 & MUT-FORMULA-02
    const simResult = evaluateFormalVerification({
      codeOrFiles: 'theorem t : 1 = 1 := by rfl',
      stdout: '',
      stderr: '',
      exitCode: 0,
      simulated: true,
    });
    expect(simResult.verified).toBe(false);
    expect(simResult.hasProofObligation).toBe(false);
    expect(simResult.reason).toContain('simulated');

    const sorryResult = evaluateFormalVerification({
      codeOrFiles: 'theorem t : 1 = 1 := by rfl',
      stdout: "warning: declaration uses 'sorry'",
      stderr: '',
      exitCode: 0,
      simulated: false,
    });
    expect(sorryResult.verified).toBe(false);

    // MUT-ROLES-01
    expect(hasRole(APP_ROLES.VIEWER, [APP_ROLES.ADMIN])).toBe(false);
    expect(hasRole(APP_ROLES.ADMIN, [APP_ROLES.ADMIN])).toBe(true);
  });
});
