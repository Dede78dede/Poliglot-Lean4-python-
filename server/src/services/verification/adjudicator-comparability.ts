/**
 * Pure Comparability & Axiom Audit Helpers for HybridAdjudicator.
 *
 * Epistemic boundary: this module performs structural precondition checks only
 * and NEVER mints verification verdicts or Tier-5 seals.
 */

import { isImmutableImageDigest, isValidSha256Digest, normalizeSha256 } from './server-provenance';
import type {
  AxiomAuditReport,
  ComparabilityEvaluation,
  EngineEvidence,
  VerificationRequestV1,
} from './hybrid-adjudicator';

function checkDigests(
  req: VerificationRequestV1,
  kimina: EngineEvidence,
  lake: EngineEvidence,
  reasons: string[],
): void {
  if (!isValidSha256Digest(req.sourceDigest)) {
    reasons.push(`Invalid SHA-256 source digest format in request: ${req.sourceDigest}`);
  }

  if (!isValidSha256Digest(kimina.sourceDigest) || !isValidSha256Digest(lake.sourceDigest)) {
    reasons.push('Invalid SHA-256 source digest format in engine evidence');
  } else if (normalizeSha256(kimina.sourceDigest) !== normalizeSha256(lake.sourceDigest)) {
    reasons.push(
      `Source digest mismatch: Kimina (${kimina.sourceDigest}) vs Lake (${lake.sourceDigest})`,
    );
  }

  if (
    isValidSha256Digest(req.sourceDigest) &&
    isValidSha256Digest(kimina.sourceDigest) &&
    normalizeSha256(kimina.sourceDigest) !== normalizeSha256(req.sourceDigest)
  ) {
    reasons.push(
      `Request source digest mismatch: expected ${req.sourceDigest}, received ${kimina.sourceDigest}`,
    );
  }

  if (req.contextDigest) {
    if (kimina.contextDigest !== req.contextDigest || lake.contextDigest !== req.contextDigest) {
      reasons.push(
        `Context digest mismatch against request (${req.contextDigest}): Kimina (${kimina.contextDigest ?? 'missing'}) vs Lake (${lake.contextDigest ?? 'missing'})`,
      );
    }
  } else if (kimina.contextDigest !== lake.contextDigest) {
    reasons.push(
      `Context digest mismatch: Kimina (${kimina.contextDigest ?? 'missing'}) vs Lake (${lake.contextDigest ?? 'missing'})`,
    );
  }
}

function checkToolchainAndManifest(
  req: VerificationRequestV1,
  kimina: EngineEvidence,
  lake: EngineEvidence,
  reasons: string[],
): void {
  const reqToolchain = req.environment?.leanToolchain;
  if (!reqToolchain || !kimina.toolchain || !lake.toolchain) {
    reasons.push(
      `Toolchain required across request and both engines: req=${reqToolchain ?? 'missing'}, Kimina=${kimina.toolchain ?? 'missing'}, Lake=${lake.toolchain ?? 'missing'}`,
    );
  } else if (kimina.toolchain !== reqToolchain || lake.toolchain !== reqToolchain) {
    reasons.push(
      `Toolchain mismatch: requested (${reqToolchain}), Kimina (${kimina.toolchain}), Lake (${lake.toolchain})`,
    );
  }

  if (req.environment.manifestDigest) {
    if (
      kimina.manifestDigest !== req.environment.manifestDigest ||
      lake.manifestDigest !== req.environment.manifestDigest
    ) {
      reasons.push('Manifest digest mismatch between request and engine evidence');
    }
  } else if (kimina.manifestDigest !== lake.manifestDigest) {
    reasons.push(
      `Manifest digest mismatch: Kimina (${kimina.manifestDigest ?? 'missing'}) vs Lake (${lake.manifestDigest ?? 'missing'})`,
    );
  }
}

function checkImageDigests(
  req: VerificationRequestV1,
  kimina: EngineEvidence,
  lake: EngineEvidence,
  reasons: string[],
): void {
  if (req.environment.kiminaImageDigest && kimina.imageDigest !== req.environment.kiminaImageDigest) {
    reasons.push('Kimina runner image digest mismatch');
  }
  if (req.environment.lakeRunnerImageDigest && lake.imageDigest !== req.environment.lakeRunnerImageDigest) {
    reasons.push('Lake runner image digest mismatch');
  }
  if (process.env['NODE_ENV'] === 'production') {
    if (!isImmutableImageDigest(kimina.imageDigest)) {
      reasons.push(`Kimina image digest must be an immutable @sha256:<64-hex> reference in production (got "${kimina.imageDigest ?? 'missing'}")`);
    }
    if (!isImmutableImageDigest(lake.imageDigest)) {
      reasons.push(`Lake runner image digest must be an immutable @sha256:<64-hex> reference in production (got "${lake.imageDigest ?? 'missing'}")`);
    }
  }
}

function checkTargetIds(
  req: VerificationRequestV1,
  kimina: EngineEvidence,
  lake: EngineEvidence,
  reasons: string[],
): void {
  if (req.targetIds !== undefined) {
    const trimmedReq = req.targetIds.map((t) => t.trim()).filter(Boolean);
    const uniqueReq = Array.from(new Set(trimmedReq));
    if (trimmedReq.length !== uniqueReq.length) {
      reasons.push('Duplicate target IDs in verification request');
    }
    if (trimmedReq.length > 0) {
      const reqSorted = [...uniqueReq].sort().join(',');
      const kSorted = kimina.targetIds ? [...kimina.targetIds].sort().join(',') : '';
      const lSorted = lake.targetIds ? [...lake.targetIds].sort().join(',') : '';
      if (kSorted !== reqSorted || lSorted !== reqSorted) {
        reasons.push(`Target IDs mismatch: expected [${reqSorted}], Kimina [${kSorted}], Lake [${lSorted}]`);
      }
    }
  } else if (kimina.targetIds && lake.targetIds) {
    const kSorted = [...kimina.targetIds].sort().join(',');
    const lSorted = [...lake.targetIds].sort().join(',');
    if (kSorted !== lSorted) {
      reasons.push(`Target IDs mismatch: Kimina [${kSorted}] vs Lake [${lSorted}]`);
    }
  }
}

function checkEnvironmentAndTargets(
  req: VerificationRequestV1,
  kimina: EngineEvidence,
  lake: EngineEvidence,
  reasons: string[],
): void {
  checkToolchainAndManifest(req, kimina, lake, reasons);
  checkImageDigests(req, kimina, lake, reasons);
  checkTargetIds(req, kimina, lake, reasons);
}

export function checkComparabilityCore(
  req: VerificationRequestV1,
  kimina: EngineEvidence,
  lake: EngineEvidence,
  expectedProtocol: string,
  expectedPolicy: string,
): ComparabilityEvaluation {
  const reasons: string[] = [];

  if (req.protocolVersion !== expectedProtocol) {
    reasons.push(`Unsupported protocol version: ${String(req.protocolVersion)}`);
  }

  if (req.axiomPolicyId !== expectedPolicy) {
    reasons.push(`Unsupported axiom policy: ${req.axiomPolicyId}`);
  }

  if (kimina.engine !== 'kimina' || lake.engine !== 'lake') {
    reasons.push(`Distinct dual engines required (kimina & lake), got (${kimina.engine}, ${lake.engine})`);
  }

  if (kimina.requestId !== req.requestId || lake.requestId !== req.requestId) {
    reasons.push(
      `Request ID mismatch: expected ${req.requestId}, got Kimina (${kimina.requestId}) / Lake (${lake.requestId})`,
    );
  }

  checkDigests(req, kimina, lake, reasons);
  checkEnvironmentAndTargets(req, kimina, lake, reasons);

  return {
    comparable: reasons.length === 0,
    reasons,
  };
}

export function auditAxiomsCore(
  report: AxiomAuditReport | undefined,
  allowlist: readonly string[],
  expectedTargetIds?: readonly string[],
): { passed: boolean; violations: string[] } {
  if (!report || typeof report !== 'object' || !Array.isArray(report.observedAxioms)) {
    return { passed: false, violations: ['Axiom audit telemetry was missing or malformed'] };
  }

  if (report.status === 'failed') {
    const existing =
      report.violations && report.violations.length > 0
        ? [...report.violations]
        : ['Pre-existing axiom extraction failure'];
    return { passed: false, violations: existing };
  }

  if (report.status !== 'passed') {
    return { passed: false, violations: ['Axiom audit was not performed or not applicable'] };
  }

  const allowedSet = new Set(allowlist);
  const violations: string[] = [];

  for (const ax of report.observedAxioms) {
    if (ax === 'sorryAx' || !allowedSet.has(ax)) {
      violations.push(ax);
    }
  }

  if (report.missingTargets && report.missingTargets.length > 0) {
    violations.push(`AXIOM_AUDIT_MISSING_TARGETS:${report.missingTargets.join(',')}`);
  }
  if (report.duplicateTargets && report.duplicateTargets.length > 0) {
    violations.push(`AXIOM_AUDIT_DUPLICATE_TARGETS:${report.duplicateTargets.join(',')}`);
  }

  const hasExplicitExpected = expectedTargetIds !== undefined || report.expectedTargets !== undefined;
  if (hasExplicitExpected) {
    const rawExpected = expectedTargetIds ?? report.expectedTargets ?? [];
    const expectedList = rawExpected.map((t) => t.trim()).filter(Boolean);
    const uniqueExpected = Array.from(new Set(expectedList)).sort();
    if (uniqueExpected.length === 0) {
      violations.push('AXIOM_AUDIT_ZERO_TARGETS');
    } else if (expectedList.length !== uniqueExpected.length) {
      violations.push('AXIOM_AUDIT_DUPLICATE_EXPECTED_TARGETS');
    }
    if (report.auditedTargets !== undefined) {
      const uniqueAudited = new Set(report.auditedTargets.map((t) => t.trim()).filter(Boolean));
      const missing = uniqueExpected.filter((t) => !uniqueAudited.has(t));
      if (missing.length > 0) {
        violations.push(`AXIOM_AUDIT_MISSING_TARGETS:${missing.join(',')}`);
      }
      if (report.auditedTargets.length !== uniqueAudited.size) {
        violations.push('AXIOM_AUDIT_DUPLICATE_AUDITED_TARGETS');
      }
    }
  }

  return {
    passed: violations.length === 0,
    violations,
  };
}

export function checkAcceptedConsensusPreconditions(
  kimina: EngineEvidence,
  lake: EngineEvidence,
  axiomPassed: boolean,
  allViolations: readonly string[],
): { reason: string; axiomAuditStatus: 'passed' | 'failed' } | null {
  if (kimina.exitCode !== 0 || lake.exitCode !== 0) {
    return {
      reason: `Verdict not confirmed — Non-zero or missing exit code (Kimina=${kimina.exitCode}, Lake=${lake.exitCode}).`,
      axiomAuditStatus: axiomPassed ? 'passed' : 'failed',
    };
  }

  const allDiagnostics = [...kimina.diagnostics, ...lake.diagnostics];
  const hasDiagnosticError = allDiagnostics.some((d) => d.severity === 'error');
  const hasDiagnosticSorry = allDiagnostics.some((d) => /\b(sorry|admit|sorryAx)\b/i.test(d.message));
  if (hasDiagnosticError || hasDiagnosticSorry) {
    return {
      reason: 'Verdict not confirmed — Diagnostics contain errors or unproven sorry/admit markers.',
      axiomAuditStatus: 'failed',
    };
  }

  if (!axiomPassed) {
    return {
      reason: `Verdict not confirmed — Axiom policy violation detected: disallowed axioms [${allViolations.join(', ')}]`,
      axiomAuditStatus: 'failed',
    };
  }

  return null;
}
