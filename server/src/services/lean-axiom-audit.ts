/**
 * Structured Axiom Audit Envelope Evaluator for LeanProjectRunner (EPI-01)
 *
 * Pure validation helper ensuring that explicit targetIds always require an
 * isolated, digest-verified kernel channel envelope without falling back to
 * flat axiom arrays or stdout scraping. Imports pure helpers/types from
 * `../runners/lean-runner-audit` (never `lean-runner-daemon`) to preserve
 * `dist-server/server.mjs` bundle isolation.
 */

import {
  STANDARD_AXIOM_ALLOWLIST,
  type AxiomAuditReport,
  type VerificationRequestV1,
} from './verification/hybrid-adjudicator';
import {
  buildAxiomAuditEnvelope,
  verifyAxiomAuditEnvelopeDigest,
  type LeanAxiomAuditEnvelope,
} from '../runners/lean-runner-audit';

export interface LeanAxiomAuditInput {
  readonly fallback: boolean;
  readonly axioms?: readonly string[];
  readonly axiomAuditEnvelope?: LeanAxiomAuditEnvelope;
}

interface AuditMetadata {
  expectedTargets?: readonly string[];
  auditedTargets?: readonly string[];
  missingTargets?: readonly string[];
  duplicateTargets?: readonly string[];
}

function validateEnvelopeBindings(
  env: LeanAxiomAuditEnvelope,
  req: VerificationRequestV1,
  resolvedImageDigest: string | undefined,
  reqHasDuplicateTargets: boolean,
  violations: string[],
): void {
  if (env.requestId !== undefined && env.requestId !== req.requestId) {
    violations.push('AXIOM_AUDIT_REQUEST_MISMATCH');
  }
  if (env.sourceDigest !== undefined && env.sourceDigest !== req.sourceDigest) {
    violations.push('AXIOM_AUDIT_SOURCE_MISMATCH');
  }
  if (
    env.manifestDigest !== undefined &&
    req.environment.manifestDigest !== undefined &&
    env.manifestDigest !== req.environment.manifestDigest
  ) {
    violations.push('AXIOM_AUDIT_MANIFEST_MISMATCH');
  }
  if (env.toolchain !== undefined && env.toolchain !== req.environment.leanToolchain) {
    violations.push('AXIOM_AUDIT_TOOLCHAIN_MISMATCH');
  }
  if (
    env.runnerImageDigest !== undefined &&
    resolvedImageDigest !== undefined &&
    env.runnerImageDigest !== resolvedImageDigest
  ) {
    violations.push('AXIOM_AUDIT_RUNNER_IMAGE_MISMATCH');
  }
  if (reqHasDuplicateTargets) {
    violations.push('AXIOM_AUDIT_DUPLICATE_REQUEST_TARGETS');
  }
}

function validateEnvelopeTargets(
  env: LeanAxiomAuditEnvelope,
  reqTargets: readonly string[],
  auditMeta: AuditMetadata,
  violations: string[],
): AuditMetadata {
  if (reqTargets.length > 0) {
    if (env.source !== 'isolated_kernel_channel') {
      violations.push('AXIOM_AUDIT_UNTRUSTED_CHANNEL');
    }
    const missingFromEnv = reqTargets.filter((t) => !env.auditedTargets.includes(t));
    if (
      env.status === 'incomplete' ||
      missingFromEnv.length > 0 ||
      env.missingTargets.length > 0 ||
      env.duplicateTargets.length > 0
    ) {
      violations.push('AXIOM_AUDIT_INCOMPLETE');
      return {
        ...auditMeta,
        expectedTargets: reqTargets,
        missingTargets: Array.from(new Set([...env.missingTargets, ...missingFromEnv])).sort(),
      };
    }
  } else if (env.status === 'incomplete') {
    violations.push('AXIOM_AUDIT_INCOMPLETE');
  }
  return auditMeta;
}

export function evaluateLeanAxiomAudit(
  req: VerificationRequestV1,
  result: LeanAxiomAuditInput,
  output: string,
  hasSorry: boolean,
  resolvedImageDigest: string | undefined,
): AxiomAuditReport {
  if (result.fallback) {
    return { status: 'not_run', observedAxioms: [], allowedAxioms: [...STANDARD_AXIOM_ALLOWLIST] };
  }

  const trimmedReq = (req.targetIds ?? []).map((t) => t.trim()).filter(Boolean);
  const reqTargets = Array.from(new Set(trimmedReq)).sort();
  const reqHasDuplicateTargets = trimmedReq.length !== reqTargets.length;
  const auditViolations: string[] = [];
  let auditMeta: AuditMetadata = {};
  let observedAxioms: string[] = [];
  let extracted = false;

  if (result.axiomAuditEnvelope !== undefined) {
    const env = result.axiomAuditEnvelope;
    if (!verifyAxiomAuditEnvelopeDigest(env)) {
      auditViolations.push('AXIOM_AUDIT_DIGEST_MISMATCH');
    } else {
      auditMeta = {
        expectedTargets: env.expectedTargets,
        auditedTargets: env.auditedTargets,
        missingTargets: env.missingTargets,
        duplicateTargets: env.duplicateTargets,
      };
      validateEnvelopeBindings(env, req, resolvedImageDigest, reqHasDuplicateTargets, auditViolations);
      auditMeta = validateEnvelopeTargets(env, reqTargets, auditMeta, auditViolations);
      if (auditViolations.length === 0 && env.status === 'reported') {
        observedAxioms = Array.from(new Set(env.observedAxioms.map((a) => a.trim()).filter(Boolean))).sort();
        extracted = true;
      }
    }
  } else if (reqTargets.length > 0) {
    // Security invariant (EPI-01): never fall back to parsing raw stdout/stderr
    // or flat axiom arrays when explicit targetIds require a structured envelope.
    auditMeta = {
      expectedTargets: reqTargets,
      auditedTargets: [],
      missingTargets: reqTargets,
      duplicateTargets: [],
    };
    auditViolations.push('AXIOM_AUDIT_UNTRUSTED_CHANNEL');
  } else if (Array.isArray(result.axioms)) {
    observedAxioms = Array.from(new Set(result.axioms.map((a) => a.trim()).filter(Boolean))).sort();
    extracted = true;
  } else {
    const parsedEnvelope = buildAxiomAuditEnvelope(output);
    if (parsedEnvelope.status === 'reported') {
      observedAxioms = [...parsedEnvelope.observedAxioms];
      extracted = true;
    }
  }

  if (auditViolations.length > 0) {
    return {
      status: 'failed',
      observedAxioms,
      allowedAxioms: [...STANDARD_AXIOM_ALLOWLIST],
      violations: auditViolations,
      ...auditMeta,
    };
  }
  if (!extracted) {
    return {
      status: 'not_run',
      observedAxioms: [],
      allowedAxioms: [...STANDARD_AXIOM_ALLOWLIST],
      violations: ['Axiom audit telemetry not reported by Lake build output.'],
      ...auditMeta,
    };
  }
  const disallowedAxioms = observedAxioms.filter((ax) => !STANDARD_AXIOM_ALLOWLIST.includes(ax));
  if (disallowedAxioms.length > 0 || hasSorry) {
    return {
      status: 'failed',
      observedAxioms,
      allowedAxioms: [...STANDARD_AXIOM_ALLOWLIST],
      violations: [...disallowedAxioms, ...(hasSorry ? ['sorryAx'] : [])],
      ...auditMeta,
    };
  }
  return {
    status: 'passed',
    observedAxioms,
    allowedAxioms: [...STANDARD_AXIOM_ALLOWLIST],
    ...auditMeta,
  };
}
