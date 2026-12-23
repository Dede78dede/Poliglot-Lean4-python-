/**
 * Hybrid Consensus Adjudicator for Polyglot Code Studio.
 * Protocol: polyglot.verification.v1
 * Axiom Policy: polyglot.axioms.standard.v1
 *
 * Epistemic Invariant:
 * Only identical proof obligations validated by both Kimina and Lake
 * with server-owned execution provenance, zero sorry axioms, exitCode === 0,
 * zero error diagnostics, and conforming to the standard foundational allowlist
 * may yield confirmed_valid and mint SEAL_KERNEL_VERIFIED_TIER5.
 */

import {
  serverReplayStore,
  verifyServerExecutionProvenance,
  type VerifyProvenanceOptions,
  type ServerExecutionProvenance,
} from './server-provenance';
import {
  auditAxiomsCore,
  checkAcceptedConsensusPreconditions,
  checkComparabilityCore,
} from './adjudicator-comparability';
import { EPISTEMIC_BADGES } from '../../../../shared/types/verification-ui';
import { scanLeanSnippetPreflight } from '../../../../shared/verification/lean-lexical-preflight';
import type { KernelVerificationCertificate, VerificationStatus } from '../../../../shared/types/blueprint';

export const CANONICAL_VERIFICATION_PROTOCOL = 'polyglot.verification.v1' as const;
export const STANDARD_AXIOM_POLICY = 'polyglot.axioms.standard.v1' as const;

export const STANDARD_AXIOM_ALLOWLIST: readonly string[] = Object.freeze([
  'propext',
  'Classical.choice',
  'Quot.sound',
]);

export type EngineKind = 'kimina' | 'lake' | 'simulator';

export type EngineOutcome =
  | 'accepted'
  | 'rejected'
  | 'inconclusive'
  | 'unavailable'
  | 'simulated';

export type HybridVerdict = 'confirmed_valid' | 'confirmed_invalid' | 'unconfirmed';

export interface VerificationRequestV1 {
  readonly protocolVersion: typeof CANONICAL_VERIFICATION_PROTOCOL;
  readonly requestId: string;
  readonly scope: 'snippet' | 'project';
  readonly sourceDigest: string;
  readonly contextDigest?: string;
  readonly targetIds?: readonly string[];
  readonly environment: {
    readonly leanToolchain: string;
    readonly kiminaImageDigest?: string;
    readonly lakeRunnerImageDigest?: string;
    readonly manifestDigest?: string;
  };
  readonly axiomPolicyId: typeof STANDARD_AXIOM_POLICY | string;
  readonly requireConsensus: boolean;
}

export interface EngineDiagnostic {
  readonly severity: 'error' | 'warning' | 'info';
  readonly message: string;
  readonly line?: number;
  readonly column?: number;
}

export interface AxiomAuditReport {
  readonly status: 'passed' | 'failed' | 'not_run' | 'not_applicable';
  readonly observedAxioms: readonly string[];
  readonly allowedAxioms: readonly string[];
  readonly violations?: readonly string[];
  readonly expectedTargets?: readonly string[];
  readonly auditedTargets?: readonly string[];
  readonly missingTargets?: readonly string[];
  readonly duplicateTargets?: readonly string[];
}

export interface EngineEvidence {
  readonly engine: EngineKind;
  readonly contractVersion: string;
  readonly outcome: EngineOutcome;
  readonly requestId: string;
  readonly sourceDigest: string;
  readonly contextDigest?: string;
  readonly manifestDigest?: string;
  readonly imageDigest?: string;
  readonly targetIds?: readonly string[];
  readonly toolchain?: string;
  readonly durationMs: number | null;
  readonly exitCode: number | null;
  readonly diagnostics: readonly EngineDiagnostic[];
  readonly axiomAudit: AxiomAuditReport;
  readonly error: string | null;
  readonly provenance?: ServerExecutionProvenance;
}

export interface ComparabilityEvaluation {
  readonly comparable: boolean;
  readonly reasons: readonly string[];
}

export interface HybridAdjudicationResult {
  readonly protocolVersion: typeof CANONICAL_VERIFICATION_PROTOCOL;
  readonly requestId: string;
  readonly verdict: HybridVerdict;
  /**
   * Derived backward-compatible property.
   * verified ⟺ verdict === 'confirmed_valid'
   */
  readonly verified: boolean;
  readonly comparable: boolean;
  readonly badge: string;
  readonly reason: string;
  readonly axiomAuditStatus: 'passed' | 'failed' | 'not_run';
  readonly engines: {
    readonly kimina: EngineEvidence;
    readonly lake: EngineEvidence;
  };
}

export type AdjudicationResultV1 = {
  readonly protocolVersion: typeof CANONICAL_VERIFICATION_PROTOCOL;
  readonly requestId: string;
  readonly verdict: HybridVerdict;
  readonly verified: boolean;
  readonly seal: 'SEAL_KERNEL_VERIFIED_TIER5' | null;
  readonly axiomPolicyCompliance: boolean;
  readonly enginesConsulted: readonly string[];
  readonly consensusAchieved: boolean;
  readonly reason: string;
  readonly diagnostics: readonly unknown[];
};

export function evaluateComparability(
  req: VerificationRequestV1,
  kimina: EngineEvidence,
  lake: EngineEvidence,
): ComparabilityEvaluation {
  return checkComparabilityCore(
    req,
    kimina,
    lake,
    CANONICAL_VERIFICATION_PROTOCOL,
    STANDARD_AXIOM_POLICY,
  );
}

export function auditAxioms(
  report: AxiomAuditReport | undefined,
  allowlist: readonly string[] = STANDARD_AXIOM_ALLOWLIST,
  expectedTargetIds?: readonly string[],
): { passed: boolean; violations: string[] } {
  return auditAxiomsCore(report, allowlist, expectedTargetIds);
}

function unconfirmedResult(
  req: VerificationRequestV1,
  kimina: EngineEvidence,
  lake: EngineEvidence,
  options: {
    comparable: boolean;
    badge: string;
    reason: string;
    axiomAuditStatus: 'passed' | 'failed' | 'not_run';
  },
): HybridAdjudicationResult {
  return {
    protocolVersion: CANONICAL_VERIFICATION_PROTOCOL,
    requestId: req.requestId,
    verdict: 'unconfirmed',
    verified: false,
    comparable: options.comparable,
    badge: options.badge,
    reason: options.reason,
    axiomAuditStatus: options.axiomAuditStatus,
    engines: { kimina, lake },
  };
}

function checkAvailabilityGuards(
  req: VerificationRequestV1,
  kimina: EngineEvidence,
  lake: EngineEvidence,
): HybridAdjudicationResult | null {
  if (kimina.outcome === 'simulated' || lake.outcome === 'simulated') {
    return unconfirmedResult(req, kimina, lake, {
      comparable: false,
      badge: EPISTEMIC_BADGES.SIMULATED_NON_CERTIFYING,
      reason: 'Simulation detected in verification evidence. No formal kernel certification was performed.',
      axiomAuditStatus: 'not_run',
    });
  }

  if (kimina.outcome === 'unavailable' || lake.outcome === 'unavailable') {
    const unavail = kimina.outcome === 'unavailable' ? 'Kimina server' : 'Lake runner';
    return unconfirmedResult(req, kimina, lake, {
      comparable: false,
      badge: EPISTEMIC_BADGES.UNVERIFIED,
      reason: `Verification engine unavailable: ${unavail} did not respond.`,
      axiomAuditStatus: 'not_run',
    });
  }

  if (kimina.outcome === 'inconclusive' || lake.outcome === 'inconclusive') {
    return unconfirmedResult(req, kimina, lake, {
      comparable: false,
      badge: EPISTEMIC_BADGES.UNVERIFIED,
      reason: 'Verification engine returned inconclusive evidence.',
      axiomAuditStatus: 'not_run',
    });
  }

  return null;
}

/**
 * Adjudicates dual verification evidence into a binding hybrid consensus verdict.
 */
export function adjudicateHybridConsensus(
  req: VerificationRequestV1,
  kimina: EngineEvidence,
  lake: EngineEvidence,
  provenanceOptions?: VerifyProvenanceOptions,
): HybridAdjudicationResult {
  const guardFailure = checkAvailabilityGuards(req, kimina, lake);
  if (guardFailure) return guardFailure;

  const compEval = evaluateComparability(req, kimina, lake);
  if (!compEval.comparable) {
    return unconfirmedResult(req, kimina, lake, {
      comparable: false,
      badge: EPISTEMIC_BADGES.UNVERIFIED,
      reason: `Verdict not confirmed — Context not comparable: ${compEval.reasons.join('; ')}`,
      axiomAuditStatus: 'not_run',
    });
  }

  const kProv = verifyServerExecutionProvenance(kimina, kimina.provenance, provenanceOptions);
  const lProv = verifyServerExecutionProvenance(lake, lake.provenance, provenanceOptions);
  if (!kProv.valid || !lProv.valid || !kimina.provenance || !lake.provenance) {
    return unconfirmedResult(req, kimina, lake, {
      comparable: false,
      badge: EPISTEMIC_BADGES.UNVERIFIED,
      reason: `Verdict not confirmed — Invalid server execution provenance: ${kProv.reason ?? lProv.reason}`,
      axiomAuditStatus: 'not_run',
    });
  }

  const isProd = process.env['NODE_ENV'] === 'production';
  const replayCheckNow = isProd ? Date.now() : (provenanceOptions?.nowMs ?? Date.now());
  const replayResult = serverReplayStore.tryConsumePair(
    kimina.provenance,
    lake.provenance,
    replayCheckNow,
  );
  if (!replayResult.ok) {
    return unconfirmedResult(req, kimina, lake, {
      comparable: false,
      badge: EPISTEMIC_BADGES.UNVERIFIED,
      reason: `Verdict not confirmed — ${replayResult.reason}`,
      axiomAuditStatus: 'not_run',
    });
  }

  const kiminaAxioms = auditAxioms(kimina.axiomAudit, STANDARD_AXIOM_ALLOWLIST, req.targetIds);
  const lakeAxioms = auditAxioms(lake.axiomAudit, STANDARD_AXIOM_ALLOWLIST, req.targetIds);
  const axiomPassed = kiminaAxioms.passed && lakeAxioms.passed;
  const allViolations = [...kiminaAxioms.violations, ...lakeAxioms.violations];

  if (kimina.outcome === 'accepted' && lake.outcome === 'accepted') {
    const precondFailure = checkAcceptedConsensusPreconditions(
      kimina,
      lake,
      axiomPassed,
      allViolations,
    );
    if (precondFailure) {
      return unconfirmedResult(req, kimina, lake, {
        comparable: true,
        badge: EPISTEMIC_BADGES.UNVERIFIED,
        reason: precondFailure.reason,
        axiomAuditStatus: precondFailure.axiomAuditStatus,
      });
    }

    return {
      protocolVersion: CANONICAL_VERIFICATION_PROTOCOL,
      requestId: req.requestId,
      verdict: 'confirmed_valid',
      verified: true,
      comparable: true,
      badge: 'SEAL_KERNEL_VERIFIED_TIER5',
      reason: 'Verified — Kimina and Lake agree with server provenance and zero unproved axioms.',
      axiomAuditStatus: 'passed',
      engines: { kimina, lake },
    };
  }

  if (kimina.outcome === 'rejected' && lake.outcome === 'rejected') {
    return {
      protocolVersion: CANONICAL_VERIFICATION_PROTOCOL,
      requestId: req.requestId,
      verdict: 'confirmed_invalid',
      verified: false,
      comparable: true,
      badge: EPISTEMIC_BADGES.UNVERIFIED,
      reason: 'Rejected — Both engines rejected the proof obligation.',
      axiomAuditStatus: axiomPassed ? 'passed' : 'failed',
      engines: { kimina, lake },
    };
  }

  return unconfirmedResult(req, kimina, lake, {
    comparable: true,
    badge: EPISTEMIC_BADGES.UNVERIFIED,
    reason: `Verdict not confirmed — Engines disagree: Kimina reported "${kimina.outcome}", Lake reported "${lake.outcome}".`,
    axiomAuditStatus: axiomPassed ? 'passed' : 'not_run',
  });
}

export interface AdjudicateInput {
  readonly source: string;
  readonly stdout?: string;
  readonly stderr?: string;
  readonly exitCode?: number | null;
  readonly toolchain?: string;
}

export interface AdjudicateOutput {
  readonly verdict: HybridVerdict;
  readonly verified: boolean;
  readonly seal: 'SEAL_KERNEL_VERIFIED_TIER5' | null;
  readonly reason: string;
  readonly axioms: readonly string[];
}

export class HybridAdjudicator {
  adjudicate(input: AdjudicateInput): AdjudicateOutput {
    const preflight = scanLeanSnippetPreflight(input.source);
    return {
      verdict: 'unconfirmed',
      verified: false,
      seal: null,
      reason: !preflight.ok
        ? `Proof contains unproven ${preflight.issues[0]?.token ?? 'sorry/admit'} at line ${preflight.issues[0]?.line ?? 1}.`
        : 'Non-certifying synchronous preflight: dual-engine consensus execution required for verification.',
      axioms: [],
    };
  }
}

export function deriveNodeStatusFromAdjudication(
  adjudication: Pick<AdjudicationResultV1, 'verdict' | 'verified' | 'seal'>,
): VerificationStatus {
  if (
    adjudication.verdict === 'confirmed_valid' &&
    adjudication.verified &&
    adjudication.seal === 'SEAL_KERNEL_VERIFIED_TIER5'
  ) {
    return 'kernel_verified';
  }
  return 'verification_failed';
}

export function buildKernelVerificationCertificateFromAdjudication(params: {
  readonly adjudication: AdjudicationResultV1;
  readonly contentHash: string;
  readonly sourceDigest: string;
  readonly toolchain: string;
  readonly axiomsUsed?: readonly string[];
  readonly durationMs?: number;
}): KernelVerificationCertificate | null {
  const { adjudication } = params;
  if (
    adjudication.verdict !== 'confirmed_valid' ||
    !adjudication.verified ||
    adjudication.seal !== 'SEAL_KERNEL_VERIFIED_TIER5'
  ) {
    return null;
  }

  return {
    seal: 'SEAL_KERNEL_VERIFIED_TIER5',
    tier: 'SEAL_KERNEL_VERIFIED_TIER5',
    protocolVersion: adjudication.protocolVersion,
    requestId: adjudication.requestId,
    verifiedAt: Date.now(),
    contentHash: params.contentHash,
    sourceDigest: params.sourceDigest,
    toolchain: params.toolchain,
    toolchainVersion: params.toolchain,
    zeroSorryVerified: true,
    sorriesFound: 0,
    strictGoalsTerm: true,
    axiomsUsed: params.axiomsUsed ?? [],
    durationMs: params.durationMs ?? 0,
    signatureSeal: adjudication.seal,
  };
}

export function toAdjudicationResultV1(result: HybridAdjudicationResult): AdjudicationResultV1 {
  const isCertified = result.verdict === 'confirmed_valid' && result.verified;
  return {
    protocolVersion: result.protocolVersion,
    requestId: result.requestId,
    verdict: result.verdict,
    verified: result.verified,
    seal: isCertified ? 'SEAL_KERNEL_VERIFIED_TIER5' : null,
    axiomPolicyCompliance: result.axiomAuditStatus === 'passed',
    enginesConsulted: ['kimina', 'lake'],
    consensusAchieved: result.verdict === 'confirmed_valid' || result.verdict === 'confirmed_invalid',
    reason: result.reason,
    diagnostics: [
      ...result.engines.kimina.diagnostics,
      ...result.engines.lake.diagnostics,
    ],
  };
}

export const hybridAdjudicator = new HybridAdjudicator();
