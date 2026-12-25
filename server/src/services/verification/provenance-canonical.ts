import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { isRepeated8HexPseudoSha256 } from '../../../../shared/crypto/sha256';

export const PROVENANCE_SCHEMA_VERSION = 'polyglot.provenance.v2' as const;
export const PROVENANCE_ISSUER = 'polyglot-server-executor' as const;
export const PROVENANCE_MAX_AGE_MS = 5 * 60_000;
export const PROVENANCE_MAX_CLOCK_SKEW_MS = 30_000;
export const MIN_PRODUCTION_SECRET_CHARS = 32;
export const SHA256_DIGEST_REGEX = /^(?:sha256[-:])?[a-f0-9]{64}$/i;
export const IMMUTABLE_IMAGE_DIGEST_REGEX = /^[^@\s]+@sha256:([a-f0-9]{64})$/i;

const SYNTHETIC_IMAGE_DIGEST_SET = new Set([
  'unknown-image',
  'kimina-live',
  'kimina-server-v1',
  'lake-server-v1',
  'lake-runner-live',
  'simulator',
]);

export interface AtomicReplayStore {
  tryConsumePair(
    kiminaProv: ServerExecutionProvenance,
    lakeProv: ServerExecutionProvenance,
    nowMs?: number
  ): { ok: true } | { ok: false; reason: string };
}

export interface ProvenanceDiagnosticRecord {
  readonly severity: 'error' | 'warning' | 'info';
  readonly message: string;
  readonly line?: number;
  readonly column?: number;
}

export interface ProvenanceAxiomAuditRecord {
  readonly status: 'passed' | 'failed' | 'not_run' | 'not_applicable';
  readonly observedAxioms: readonly string[];
  readonly allowedAxioms: readonly string[];
  readonly violations?: readonly string[];
  readonly expectedTargets?: readonly string[];
  readonly auditedTargets?: readonly string[];
  readonly missingTargets?: readonly string[];
  readonly duplicateTargets?: readonly string[];
}

export interface ServerExecutionProvenance {
  readonly schemaVersion: typeof PROVENANCE_SCHEMA_VERSION;
  readonly provenanceId: string;
  readonly keyId: string;
  readonly issuer: typeof PROVENANCE_ISSUER;
  readonly signature: string;
  readonly issuedAt: string;
  readonly expiresAt: string;
  readonly nonce: string;
  readonly engine: 'kimina' | 'lake';
  readonly imageDigest: string;
  readonly manifestDigest: string;
}

export interface ProvenanceSubject {
  readonly requestId: string;
  readonly engine: 'kimina' | 'lake' | 'simulator';
  readonly sourceDigest: string;
  readonly contextDigest?: string;
  readonly manifestDigest?: string;
  readonly toolchain?: string;
  readonly imageDigest?: string;
  readonly targetIds?: readonly string[];
  readonly outcome: string;
  readonly exitCode: number | null;
  readonly diagnostics?: readonly ProvenanceDiagnosticRecord[];
  readonly axiomAudit?: ProvenanceAxiomAuditRecord;
}

export interface ProvenanceKey {
  readonly keyId: string;
  readonly secret: string;
}

export interface ProvenanceKeyRing {
  readonly active: ProvenanceKey;
  readonly previous?: ProvenanceKey;
}

export interface ProvenanceClaimMeta {
  readonly schemaVersion: typeof PROVENANCE_SCHEMA_VERSION;
  readonly provenanceId: string;
  readonly keyId: string;
  readonly issuer: typeof PROVENANCE_ISSUER;
  readonly issuedAt: string;
  readonly expiresAt: string;
  readonly nonce: string;
}

export interface VerifyProvenanceOptions {
  readonly nowMs?: number;
  readonly keyRing?: ProvenanceKeyRing;
}

/**
 * Validates that a container image reference is pinned to a real immutable `@sha256:<64-hex>` digest.
 * Rejects mutable tags, empty strings, synthetic labels, all-zero digests, and pseudo-SHA repeats.
 */
export function isImmutableImageDigest(digest: string | undefined): boolean {
  if (typeof digest !== 'string') return false;
  const trimmed = digest.trim();
  if (!trimmed || SYNTHETIC_IMAGE_DIGEST_SET.has(trimmed.toLowerCase())) return false;
  const match = IMMUTABLE_IMAGE_DIGEST_REGEX.exec(trimmed);
  if (!match || !match[1]) return false;
  const hex = match[1].toLowerCase();
  if (/^0+$/.test(hex) || isRepeated8HexPseudoSha256(hex)) return false;
  return true;
}

function compareLex(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sortedStrings(values: readonly string[] | undefined): string[] {
  return [...(values ?? [])].sort(compareLex);
}

/**
 * RFC 8785 JSON Canonicalization Scheme (JCS) subset serializer.
 */
export function canonicalizeJsonJcs(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new Error('CANONICAL_JSON_ERROR: Non-finite numbers are not valid JSON.');
    }
    return Object.is(value, -0) ? '0' : JSON.stringify(value);
  }
  if (typeof value === 'string') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => (item === undefined ? 'null' : canonicalizeJsonJcs(item))).join(',')}]`;
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const pairs: string[] = [];
    for (const key of Object.keys(record).sort(compareLex)) {
      const propVal = record[key];
      if (propVal === undefined || typeof propVal === 'function' || typeof propVal === 'symbol') {
        continue;
      }
      pairs.push(`${JSON.stringify(key)}:${canonicalizeJsonJcs(propVal)}`);
    }
    return `{${pairs.join(',')}}`;
  }
  throw new Error(`CANONICAL_JSON_ERROR: Unsupported value type "${typeof value}".`);
}

export function normalizeSha256(digest: string): string {
  if (digest.startsWith('sha256:') || digest.startsWith('sha256-')) {
    return digest.slice(7).toLowerCase();
  }
  return digest.toLowerCase();
}

export function isValidSha256Digest(digest: string | undefined): boolean {
  return (
    typeof digest === 'string' &&
    SHA256_DIGEST_REGEX.test(digest) &&
    !isRepeated8HexPseudoSha256(digest)
  );
}

export function sha256Hex(content: string | Uint8Array): string {
  return `sha256:${crypto.createHash('sha256').update(content).digest('hex')}`;
}

function normalizeAxiomAuditRecord(audit: ProvenanceAxiomAuditRecord | undefined) {
  if (!audit) return null;
  return {
    status: audit.status,
    observedAxioms: sortedStrings(audit.observedAxioms),
    allowedAxioms: sortedStrings(audit.allowedAxioms),
    violations: sortedStrings(audit.violations),
    ...(audit.expectedTargets !== undefined ? { expectedTargets: sortedStrings(audit.expectedTargets) } : {}),
    ...(audit.auditedTargets !== undefined ? { auditedTargets: sortedStrings(audit.auditedTargets) } : {}),
    ...(audit.missingTargets !== undefined ? { missingTargets: sortedStrings(audit.missingTargets) } : {}),
    ...(audit.duplicateTargets !== undefined ? { duplicateTargets: sortedStrings(audit.duplicateTargets) } : {}),
  };
}

export function buildCanonicalProvenancePayload(
  subject: ProvenanceSubject,
  meta: ProvenanceClaimMeta
): string {
  const normalizedDiagnostics = (subject.diagnostics ?? []).map((d) => ({
    severity: d.severity,
    message: d.message,
    line: d.line ?? null,
    column: d.column ?? null,
  }));

  const claimEnvelope = {
    schemaVersion: meta.schemaVersion,
    provenanceId: meta.provenanceId,
    keyId: meta.keyId,
    issuer: meta.issuer,
    issuedAt: meta.issuedAt,
    expiresAt: meta.expiresAt,
    nonce: meta.nonce,
    requestId: subject.requestId,
    engine: subject.engine,
    sourceDigest: normalizeSha256(subject.sourceDigest),
    contextDigest: subject.contextDigest ?? null,
    manifestDigest: subject.manifestDigest ?? subject.contextDigest ?? subject.sourceDigest,
    toolchain: subject.toolchain ?? '',
    imageDigest: subject.imageDigest ?? 'unknown-image',
    targetIds: sortedStrings(subject.targetIds),
    outcome: subject.outcome,
    exitCode: subject.exitCode,
    diagnostics: normalizedDiagnostics,
    axiomAudit: normalizeAxiomAuditRecord(subject.axiomAudit),
  };

  return canonicalizeJsonJcs(claimEnvelope);
}

/**
 * Containment guard against path traversal, null bytes, absolute path injection, and symlink escapes.
 */
export function assertPathContained(rootDir: string, relativePath: string): string {
  if (!relativePath || typeof relativePath !== 'string') {
    throw new Error('PATH_TRAVERSAL_REJECTED: Empty file path.');
  }
  if (relativePath.includes('\0')) {
    throw new Error('PATH_TRAVERSAL_REJECTED: Null byte detected in path.');
  }
  if (path.isAbsolute(relativePath) || /^[a-zA-Z]:/.test(relativePath)) {
    throw new Error(`PATH_TRAVERSAL_REJECTED: Absolute path prohibited ("${relativePath}").`);
  }

  const normalizedRoot = path.resolve(rootDir);
  const resolvedTarget = path.resolve(normalizedRoot, relativePath);
  const rel = path.relative(normalizedRoot, resolvedTarget);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`PATH_TRAVERSAL_REJECTED: Path escapes workspace root ("${relativePath}").`);
  }

  if (fs.existsSync(normalizedRoot)) {
    const realRoot = fs.realpathSync(normalizedRoot);
    let checkPath = resolvedTarget;
    while (!fs.existsSync(checkPath) && checkPath !== normalizedRoot && checkPath !== path.dirname(checkPath)) {
      checkPath = path.dirname(checkPath);
    }
    if (fs.existsSync(checkPath)) {
      const realCheck = fs.realpathSync(checkPath);
      const realRel = path.relative(realRoot, realCheck);
      if (realRel.startsWith('..') || path.isAbsolute(realRel)) {
        throw new Error(`PATH_TRAVERSAL_REJECTED: Symlink escape detected ("${relativePath}").`);
      }
    }
  }

  return resolvedTarget;
}
