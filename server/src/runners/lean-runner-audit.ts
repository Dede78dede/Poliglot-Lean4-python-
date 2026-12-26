/**
 * Isolated Lean 4 Runner Axiom Audit Envelope Helpers
 *
 * Extracted from `lean-runner-daemon.ts` to keep HTTP request handling and
 * subprocess execution separate from canonical axiom audit hashing.
 * Non-runner server modules MUST import shared audit helpers and types from
 * here (never from `lean-runner-daemon.ts`) so `dist-server/server.mjs`
 * never bundles standalone daemon auto-listen code.
 */

import crypto from 'node:crypto';

export const AXIOM_AUDIT_SCHEMA_VERSION = 'polyglot.axiom-audit.v2' as const;

export interface AxiomAuditTargetRecord {
  readonly target: string;
  readonly status: 'audited' | 'missing' | 'inconclusive';
  readonly axioms: readonly string[];
}

export interface AxiomAuditBindingOptions {
  readonly expectedTargets?: readonly string[];
  readonly requestId?: string;
  readonly sourceDigest?: string;
  readonly manifestDigest?: string;
  readonly toolchain?: string;
  readonly runnerImageDigest?: string;
}

export interface LeanAxiomAuditEnvelope {
  readonly schemaVersion: typeof AXIOM_AUDIT_SCHEMA_VERSION;
  readonly source: 'isolated_kernel_channel' | 'structured_kernel_output' | 'unreported';
  readonly status: 'reported' | 'not_reported' | 'incomplete';
  readonly declarationsAudited: number;
  readonly observedAxioms: readonly string[];
  readonly expectedTargets: readonly string[];
  readonly auditedTargets: readonly string[];
  readonly missingTargets: readonly string[];
  readonly duplicateTargets: readonly string[];
  readonly targetRecords: readonly AxiomAuditTargetRecord[];
  readonly requestId?: string;
  readonly sourceDigest?: string;
  readonly manifestDigest?: string;
  readonly toolchain?: string;
  readonly runnerImageDigest?: string;
  readonly digestSha256: string;
}

export function computeAxiomAuditDigest(input: {
  readonly schemaVersion: typeof AXIOM_AUDIT_SCHEMA_VERSION;
  readonly source: 'isolated_kernel_channel' | 'structured_kernel_output' | 'unreported';
  readonly status: 'reported' | 'not_reported' | 'incomplete';
  readonly declarationsAudited: number;
  readonly observedAxioms: readonly string[];
  readonly expectedTargets: readonly string[];
  readonly auditedTargets: readonly string[];
  readonly missingTargets: readonly string[];
  readonly duplicateTargets: readonly string[];
  readonly targetRecords: readonly AxiomAuditTargetRecord[];
  readonly requestId?: string;
  readonly sourceDigest?: string;
  readonly manifestDigest?: string;
  readonly toolchain?: string;
  readonly runnerImageDigest?: string;
}): string {
  const canonicalRecords = [...input.targetRecords]
    .map((r) => ({
      target: r.target,
      status: r.status,
      axioms: [...r.axioms].sort(),
    }))
    .sort((a, b) => (a.target < b.target ? -1 : a.target > b.target ? 1 : 0));

  const canonical = JSON.stringify({
    schemaVersion: input.schemaVersion,
    source: input.source,
    status: input.status,
    declarationsAudited: input.declarationsAudited,
    observedAxioms: [...input.observedAxioms].sort(),
    expectedTargets: [...input.expectedTargets].sort(),
    auditedTargets: [...input.auditedTargets].sort(),
    missingTargets: [...input.missingTargets].sort(),
    duplicateTargets: [...input.duplicateTargets].sort(),
    targetRecords: canonicalRecords,
    requestId: input.requestId ?? null,
    sourceDigest: input.sourceDigest ?? null,
    manifestDigest: input.manifestDigest ?? null,
    toolchain: input.toolchain ?? null,
    runnerImageDigest: input.runnerImageDigest ?? null,
  });
  return crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
}

function finalizeAxiomAuditEnvelope(params: {
  readonly source: 'isolated_kernel_channel' | 'structured_kernel_output' | 'unreported';
  readonly status: 'reported' | 'not_reported' | 'incomplete';
  readonly declarationsAudited: number;
  readonly observedAxioms: readonly string[];
  readonly expectedTargets: readonly string[];
  readonly auditedTargets: readonly string[];
  readonly missingTargets: readonly string[];
  readonly duplicateTargets: readonly string[];
  readonly targetRecords: readonly AxiomAuditTargetRecord[];
  readonly binding?: AxiomAuditBindingOptions;
}): LeanAxiomAuditEnvelope {
  const b = params.binding;
  const bindingFields = {
    ...(b?.requestId !== undefined ? { requestId: b.requestId } : {}),
    ...(b?.sourceDigest !== undefined ? { sourceDigest: b.sourceDigest } : {}),
    ...(b?.manifestDigest !== undefined ? { manifestDigest: b.manifestDigest } : {}),
    ...(b?.toolchain !== undefined ? { toolchain: b.toolchain } : {}),
    ...(b?.runnerImageDigest !== undefined ? { runnerImageDigest: b.runnerImageDigest } : {}),
  };
  const digestSha256 = computeAxiomAuditDigest({
    schemaVersion: AXIOM_AUDIT_SCHEMA_VERSION,
    source: params.source,
    status: params.status,
    declarationsAudited: params.declarationsAudited,
    observedAxioms: params.observedAxioms,
    expectedTargets: params.expectedTargets,
    auditedTargets: params.auditedTargets,
    missingTargets: params.missingTargets,
    duplicateTargets: params.duplicateTargets,
    targetRecords: params.targetRecords,
    ...bindingFields,
  });
  return {
    schemaVersion: AXIOM_AUDIT_SCHEMA_VERSION,
    source: params.source,
    status: params.status,
    declarationsAudited: params.declarationsAudited,
    observedAxioms: [...params.observedAxioms],
    expectedTargets: [...params.expectedTargets],
    auditedTargets: [...params.auditedTargets],
    missingTargets: [...params.missingTargets],
    duplicateTargets: [...params.duplicateTargets],
    targetRecords: [...params.targetRecords],
    ...bindingFields,
    digestSha256,
  };
}

/**
 * Builds a structured per-target axiom audit envelope from the runner's isolated
 * machine-readable kernel channel (preferred over raw build stdout/stderr).
 */
export function buildIsolatedAxiomAuditEnvelope(
  records: readonly AxiomAuditTargetRecord[],
  binding: AxiomAuditBindingOptions = {},
): LeanAxiomAuditEnvelope {
  const expectedTargets = Array.from(
    new Set((binding.expectedTargets ?? []).map((t) => t.trim()).filter(Boolean)),
  ).sort();
  const seenCounts = new Map<string, number>();
  const observed = new Set<string>();
  const normalizedRecords: AxiomAuditTargetRecord[] = [];
  let hasInconclusive = false;

  for (const rec of records) {
    const target = rec.target.trim();
    if (!target) continue;
    seenCounts.set(target, (seenCounts.get(target) ?? 0) + 1);
    const cleanedAxioms = Array.from(
      new Set(rec.axioms.map((a) => a.trim()).filter(Boolean)),
    ).sort();
    for (const ax of cleanedAxioms) {
      observed.add(ax);
    }
    if (rec.status !== 'audited') {
      hasInconclusive = true;
    }
    normalizedRecords.push({
      target,
      status: rec.status,
      axioms: cleanedAxioms,
    });
  }

  const duplicateTargets = [...seenCounts.entries()]
    .filter(([, count]) => count > 1)
    .map(([target]) => target)
    .sort();
  const auditedTargets = normalizedRecords
    .filter((r) => r.status === 'audited')
    .map((r) => r.target)
    .sort();
  const uniqueAuditedSet = new Set(auditedTargets);
  const missingTargets = expectedTargets.filter((t) => !uniqueAuditedSet.has(t));
  const observedAxioms = Array.from(observed).sort();
  const declarationsAudited = normalizedRecords.filter((r) => r.status === 'audited').length;

  const isComplete =
    expectedTargets.length > 0 &&
    missingTargets.length === 0 &&
    duplicateTargets.length === 0 &&
    !hasInconclusive &&
    uniqueAuditedSet.size === expectedTargets.length &&
    normalizedRecords.every((r) => expectedTargets.includes(r.target));

  const status: 'reported' | 'not_reported' | 'incomplete' =
    normalizedRecords.length === 0
      ? 'not_reported'
      : isComplete
        ? 'reported'
        : 'incomplete';

  return finalizeAxiomAuditEnvelope({
    source: status === 'not_reported' ? 'unreported' : 'isolated_kernel_channel',
    status,
    declarationsAudited,
    observedAxioms,
    expectedTargets,
    auditedTargets: [...uniqueAuditedSet].sort(),
    missingTargets,
    duplicateTargets,
    targetRecords: normalizedRecords,
    binding,
  });
}

export function buildAxiomAuditEnvelope(
  output: string,
  binding?: AxiomAuditBindingOptions,
): LeanAxiomAuditEnvelope {
  const observed = new Set<string>();
  const targetRecords: AxiomAuditTargetRecord[] = [];
  const seenCounts = new Map<string, number>();
  let declarationsAudited = 0;

  const listRe = /(?:'([^']+)'\s+)?depends on axioms:\s*\[([^\]]*)\]/gi;
  let match: RegExpExecArray | null;
  while ((match = listRe.exec(output)) !== null) {
    declarationsAudited += 1;
    const rawTarget = (match[1] ?? '').trim();
    const rawList = match[2] ?? '';
    const declAxioms: string[] = [];
    for (const item of rawList.split(',')) {
      const cleaned = item.trim();
      if (cleaned) {
        observed.add(cleaned);
        declAxioms.push(cleaned);
      }
    }
    if (rawTarget) {
      seenCounts.set(rawTarget, (seenCounts.get(rawTarget) ?? 0) + 1);
      targetRecords.push({
        target: rawTarget,
        status: 'audited',
        axioms: Array.from(new Set(declAxioms)).sort(),
      });
    }
  }

  const zeroRe = /(?:'([^']+)'\s+)?does not depend on any axioms/gi;
  while ((match = zeroRe.exec(output)) !== null) {
    declarationsAudited += 1;
    const rawTarget = (match[1] ?? '').trim();
    if (rawTarget) {
      seenCounts.set(rawTarget, (seenCounts.get(rawTarget) ?? 0) + 1);
      targetRecords.push({
        target: rawTarget,
        status: 'audited',
        axioms: [],
      });
    }
  }

  const observedAxioms = Array.from(observed).sort();
  const expectedTargets = Array.from(
    new Set((binding?.expectedTargets ?? []).map((t) => t.trim()).filter(Boolean)),
  ).sort();
  const auditedTargets = Array.from(new Set(targetRecords.map((r) => r.target))).sort();
  const duplicateTargets = [...seenCounts.entries()]
    .filter(([, count]) => count > 1)
    .map(([target]) => target)
    .sort();
  const missingTargets = expectedTargets.filter((t) => !auditedTargets.includes(t));

  let status: 'reported' | 'not_reported' | 'incomplete';
  if (declarationsAudited === 0) {
    status = 'not_reported';
  } else if (
    expectedTargets.length > 0 &&
    (missingTargets.length > 0 || duplicateTargets.length > 0)
  ) {
    status = 'incomplete';
  } else {
    status = 'reported';
  }

  const source: 'structured_kernel_output' | 'unreported' =
    declarationsAudited > 0 ? 'structured_kernel_output' : 'unreported';

  return finalizeAxiomAuditEnvelope({
    source,
    status,
    declarationsAudited,
    observedAxioms,
    expectedTargets,
    auditedTargets,
    missingTargets,
    duplicateTargets,
    targetRecords,
    ...(binding !== undefined ? { binding } : {}),
  });
}

export function verifyAxiomAuditEnvelopeDigest(envelope: LeanAxiomAuditEnvelope): boolean {
  if (envelope.schemaVersion !== AXIOM_AUDIT_SCHEMA_VERSION) {
    return false;
  }
  if (
    !Array.isArray(envelope.observedAxioms) ||
    !Array.isArray(envelope.expectedTargets) ||
    !Array.isArray(envelope.auditedTargets) ||
    !Array.isArray(envelope.missingTargets) ||
    !Array.isArray(envelope.duplicateTargets) ||
    !Array.isArray(envelope.targetRecords)
  ) {
    return false;
  }
  if (!Number.isInteger(envelope.declarationsAudited) || envelope.declarationsAudited < 0) {
    return false;
  }
  if (envelope.source === 'unreported' && envelope.status === 'reported') {
    return false;
  }
  const expected = computeAxiomAuditDigest({
    schemaVersion: envelope.schemaVersion,
    source: envelope.source,
    status: envelope.status,
    declarationsAudited: envelope.declarationsAudited,
    observedAxioms: envelope.observedAxioms,
    expectedTargets: envelope.expectedTargets,
    auditedTargets: envelope.auditedTargets,
    missingTargets: envelope.missingTargets,
    duplicateTargets: envelope.duplicateTargets,
    targetRecords: envelope.targetRecords,
    ...(envelope.requestId !== undefined ? { requestId: envelope.requestId } : {}),
    ...(envelope.sourceDigest !== undefined ? { sourceDigest: envelope.sourceDigest } : {}),
    ...(envelope.manifestDigest !== undefined ? { manifestDigest: envelope.manifestDigest } : {}),
    ...(envelope.toolchain !== undefined ? { toolchain: envelope.toolchain } : {}),
    ...(envelope.runnerImageDigest !== undefined ? { runnerImageDigest: envelope.runnerImageDigest } : {}),
  });
  return envelope.digestSha256 === expected;
}

export function extractObservedAxioms(output: string): string[] | undefined {
  const envelope = buildAxiomAuditEnvelope(output);
  if (envelope.status !== 'reported') {
    return undefined;
  }
  return [...envelope.observedAxioms];
}
