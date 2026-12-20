/**
 * Canonical Release Gate Semantics & Provenance Validator (Spec §13, §15.7, Appendix B NEG-024, Appendix C)
 *
 * Enforces fail-closed release gate rules:
 * - `skipped_with_approved_reason` and `blocked` are NEVER promoted to `passed`.
 * - Gates relying on external infra (`G0`, `G1`, `G2`, `W4`) cannot claim `passed`
 *   when `executed === false`, `simulatedOrMockOnly === true`, or `commitSha === 'UNAVAILABLE_NO_GIT'`.
 * - GA (`2.3.0-ga`) promotion requires valid provenance SHA AND all mandatory gates `passed`.
 */

import { CANDIDATE_VERSION } from '../version';

export type GateStatus =
  | 'not_started'
  | 'running'
  | 'passed'
  | 'failed'
  | 'skipped_with_approved_reason'
  | 'blocked';

export const ALLOWED_GATE_STATUSES: ReadonlySet<GateStatus> = new Set<GateStatus>([
  'not_started',
  'running',
  'passed',
  'failed',
  'skipped_with_approved_reason',
  'blocked',
]);

export const MANDATORY_RELEASE_GATES = ['G0', 'G1', 'G2', 'G3', 'G4', 'G5'] as const;
export type MandatoryGateId = (typeof MANDATORY_RELEASE_GATES)[number];

export interface GateExecutionRecord {
  readonly gateId: string;
  readonly status: GateStatus;
  readonly command: string;
  readonly executed: boolean;
  readonly externalInfraRequired?: boolean;
  readonly simulatedOrMockOnly?: boolean;
  readonly approvedReason?: string;
  readonly evidence?: readonly string[];
  readonly notes?: string;
}

export interface SprintTaskRecord {
  readonly taskId: string;
  readonly status: 'passed' | 'failed' | 'blocked' | 'deferred';
  readonly pullRequests: readonly string[];
  readonly evidence: readonly string[];
  readonly notes: string;
}

export interface SprintEvidenceReport {
  readonly documentId: 'PCS-ENG-SPEC-5S-2026-12-14-001';
  readonly specVersion: '1.0.0';
  readonly sprint: 1 | 2 | 3 | 4 | 5;
  readonly commitSha: string;
  readonly startedAt: string;
  readonly completedAt: string;
  readonly tasks: readonly SprintTaskRecord[];
  readonly gates: Readonly<Record<string, GateStatus>>;
  readonly regressions: readonly string[];
  readonly migrations: readonly string[];
  readonly acceptedDeviations: readonly string[];
  readonly unresolvedRisks: readonly string[];
  readonly nextSprintEntryCriteria: readonly string[];
}

export interface GateIntegrityViolation {
  readonly code:
    | 'INVALID_GATE_STATUS'
    | 'UNEXECUTED_GATE_CLAIMED_PASSED'
    | 'STATIC_OR_MOCK_CANNOT_PASS_INFRA_GATE'
    | 'INVALID_COMMIT_SHA_FOR_PASSED_GATE'
    | 'SKIPPED_MISSING_REASON'
    | 'REPORT_GATE_MISMATCH'
    | 'DEFERRED_TASK_MISSING_RATIONALE';
  readonly gateId?: string;
  readonly detail: string;
}

export interface GateIntegrityValidationResult {
  readonly valid: boolean;
  readonly violations: readonly GateIntegrityViolation[];
}

export interface ReleaseDecisionResult {
  readonly candidateVersion: string;
  readonly requestedTarget: '2.3.0-rc' | '2.3.0-ga';
  readonly authorizedVersion: '2.3.0-rc' | '2.3.0-ga';
  readonly decision: 'PROMOTE_GA' | 'HOLD_RC' | 'REJECT_GA_PROMOTION';
  readonly allowed: boolean;
  readonly integrityValid: boolean;
  readonly blockingGates: readonly string[];
  readonly reasons: readonly string[];
}

const VALID_GIT_SHA_RE = /^[0-9a-f]{7,64}$/i;

export function isValidCommitSha(commitSha: string): boolean {
  const trimmed = commitSha.trim();
  if (!trimmed || trimmed === 'UNAVAILABLE_NO_GIT') return false;
  return VALID_GIT_SHA_RE.test(trimmed);
}

export function validateGateReportIntegrity(input: {
  readonly report: SprintEvidenceReport;
  readonly gateRecords: readonly GateExecutionRecord[];
}): GateIntegrityValidationResult {
  const violations: GateIntegrityViolation[] = [];
  const recordMap = new Map<string, GateExecutionRecord>();

  for (const rec of input.gateRecords) {
    recordMap.set(rec.gateId, rec);

    if (!ALLOWED_GATE_STATUSES.has(rec.status)) {
      violations.push({
        code: 'INVALID_GATE_STATUS',
        gateId: rec.gateId,
        detail: `Gate '${rec.gateId}' has non-normative status '${String(rec.status)}'.`,
      });
      continue;
    }

    if (rec.status === 'passed' && !rec.executed) {
      violations.push({
        code: 'UNEXECUTED_GATE_CLAIMED_PASSED',
        gateId: rec.gateId,
        detail: `Gate '${rec.gateId}' cannot report 'passed' when executed=false (NEG-024).`,
      });
    }

    if (rec.status === 'passed' && rec.simulatedOrMockOnly) {
      violations.push({
        code: 'STATIC_OR_MOCK_CANNOT_PASS_INFRA_GATE',
        gateId: rec.gateId,
        detail: `Gate '${rec.gateId}' cannot report 'passed' from static or mock verification alone (Spec §13).`,
      });
    }

    if (rec.status === 'passed' && rec.gateId === 'G0' && !isValidCommitSha(input.report.commitSha)) {
      violations.push({
        code: 'INVALID_COMMIT_SHA_FOR_PASSED_GATE',
        gateId: rec.gateId,
        detail: `Gate 'G0' requires a real immutable Git SHA, found '${input.report.commitSha}'.`,
      });
    }

    if (rec.status === 'skipped_with_approved_reason' && !rec.approvedReason?.trim()) {
      violations.push({
        code: 'SKIPPED_MISSING_REASON',
        gateId: rec.gateId,
        detail: `Gate '${rec.gateId}' marked skipped_with_approved_reason without approvedReason.`,
      });
    }
  }

  for (const [gateId, summaryStatus] of Object.entries(input.report.gates)) {
    if (!ALLOWED_GATE_STATUSES.has(summaryStatus)) {
      violations.push({
        code: 'INVALID_GATE_STATUS',
        gateId,
        detail: `Report gate '${gateId}' has invalid status '${String(summaryStatus)}'.`,
      });
      continue;
    }

    const rec = recordMap.get(gateId);
    if (rec && rec.status !== summaryStatus) {
      violations.push({
        code: 'REPORT_GATE_MISMATCH',
        gateId,
        detail: `Report gate '${gateId}' status '${summaryStatus}' mismatches execution record '${rec.status}'.`,
      });
    } else if (!rec && summaryStatus === 'passed') {
      violations.push({
        code: 'UNEXECUTED_GATE_CLAIMED_PASSED',
        gateId,
        detail: `Report claims gate '${gateId}' passed without any execution record (NEG-024).`,
      });
    }
  }

  for (const task of input.report.tasks) {
    if (task.status === 'deferred' && !task.notes.trim()) {
      violations.push({
        code: 'DEFERRED_TASK_MISSING_RATIONALE',
        detail: `Deferred task '${task.taskId}' must include non-empty owner/rationale/risk notes.`,
      });
    }
  }

  return {
    valid: violations.length === 0,
    violations,
  };
}

export function evaluateReleaseDecision(input: {
  readonly report: SprintEvidenceReport;
  readonly gateRecords: readonly GateExecutionRecord[];
  readonly requestedTarget?: '2.3.0-rc' | '2.3.0-ga';
}): ReleaseDecisionResult {
  const requestedTarget = input.requestedTarget ?? '2.3.0-rc';
  const integrity = validateGateReportIntegrity({
    report: input.report,
    gateRecords: input.gateRecords,
  });

  const blockingGates: string[] = [];
  const reasons: string[] = [];

  for (const v of integrity.violations) {
    reasons.push(v.detail);
  }

  if (!isValidCommitSha(input.report.commitSha)) {
    reasons.push(`Missing immutable commit SHA ('${input.report.commitSha}').`);
  }

  for (const gateId of MANDATORY_RELEASE_GATES) {
    const status = input.report.gates[gateId];
    if (status !== 'passed') {
      blockingGates.push(gateId);
      reasons.push(`Mandatory gate '${gateId}' is '${status ?? 'missing'}' (must be 'passed').`);
    }
  }

  const w4Status = input.report.gates['W4'];
  if (w4Status && w4Status !== 'passed') {
    blockingGates.push('W4');
    reasons.push(`Browser gate 'W4' is '${w4Status}' (must be 'passed').`);
  }

  const canPromoteGa =
    integrity.valid &&
    isValidCommitSha(input.report.commitSha) &&
    blockingGates.length === 0;

  if (requestedTarget === '2.3.0-ga') {
    if (canPromoteGa) {
      return {
        candidateVersion: CANDIDATE_VERSION,
        requestedTarget,
        authorizedVersion: '2.3.0-ga',
        decision: 'PROMOTE_GA',
        allowed: true,
        integrityValid: true,
        blockingGates: [],
        reasons: ['All integrity checks, immutable Git SHA, and G0–G5 + W4 gates passed.'],
      };
    }

    return {
      candidateVersion: CANDIDATE_VERSION,
      requestedTarget,
      authorizedVersion: '2.3.0-rc',
      decision: 'REJECT_GA_PROMOTION',
      allowed: false,
      integrityValid: integrity.valid,
      blockingGates,
      reasons,
    };
  }

  return {
    candidateVersion: CANDIDATE_VERSION,
    requestedTarget,
    authorizedVersion: '2.3.0-rc',
    decision: 'HOLD_RC',
    allowed: integrity.valid,
    integrityValid: integrity.valid,
    blockingGates,
    reasons: reasons.length > 0 ? reasons : ['Held at 2.3.0-rc by explicit policy request.'],
  };
}
