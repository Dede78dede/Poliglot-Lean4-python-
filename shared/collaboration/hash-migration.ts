/**
 * Fail-Closed Legacy Hash Quarantine & v2 Migration (`shared/collaboration/hash-migration.ts`)
 *
 * Guarantees zero silent promotion of legacy FNV pseudo-hashes or unverified
 * synthetic seals (`LEAN4_KERNEL_SEAL_*`) when migrating historical workspaces,
 * preserves raw quarantined node records for audit, and appends an explicit
 * `ledger_migration_boundary` entry without rewriting historical ledger records.
 */

import type { ArchonWorkspace, BlueprintNode, LedgerEntry } from '../types/blueprint';
import {
  computeContentHash,
  isRepeated8HexPseudoSha256,
  isValidCanonicalSha256Digest,
} from '../crypto/sha256';

export const HASH_MIGRATION_VERSION = 'v2' as const;

export type NodeMigrationClassification =
  | 'canonical_v2_valid'
  | 'legacy_fnv_hash'
  | 'digest_mismatch'
  | 'unverified_synthetic_certificate'
  | 'malformed_or_unknown';

export interface QuarantinedNodeRecord {
  readonly nodeId: string;
  readonly workspaceId?: string;
  readonly tenantId?: string;
  readonly previousHash: string;
  readonly migratedHash: string;
  readonly previousStatus: BlueprintNode['status'];
  readonly resultingStatus: BlueprintNode['status'];
  readonly reason: Exclude<NodeMigrationClassification, 'canonical_v2_valid'>;
  readonly migratedAt: string;
  readonly migrationVersion: typeof HASH_MIGRATION_VERSION;
  readonly certificateRemoved: boolean;
  readonly rawRecord: BlueprintNode;
}

export interface HashMigrationReport {
  readonly migrationVersion: typeof HASH_MIGRATION_VERSION;
  readonly workspaceId?: string;
  readonly tenantId?: string;
  readonly totalNodes: number;
  readonly migratedNodesCount: number;
  readonly quarantinedNodesCount: number;
  readonly preservedVerifiedCount: number;
  readonly removedCertificatesCount: number;
  readonly idempotentNoOp: boolean;
  readonly ledgerLegacyStatus: 'empty' | 'valid' | 'corrupt' | 'already_v2';
  readonly ledgerBoundaryCreated: boolean;
  readonly quarantinedNodes: readonly QuarantinedNodeRecord[];
}

export interface HashMigrationOptions {
  readonly tenantId?: string;
  readonly migrateLedger?: boolean;
  readonly nowMs?: number;
}

const GENESIS_PREV_HASH = '0'.repeat(64);

function isSyntheticStaticSeal(node: BlueprintNode): boolean {
  const seal = node.kernelCertificate?.signatureSeal;
  if (typeof seal === 'string' && seal.startsWith('LEAN4_KERNEL_SEAL_')) {
    return true;
  }
  return Boolean(
    node.kernelCertificate &&
      !node.kernelCertificate.seal &&
      !node.kernelCertificate.tier &&
      node.kernelCertificate.signatureSeal
  );
}

function computeBoundaryIntegrityHash(
  seq: number,
  prevHash: string,
  timestamp: number,
  authorId: string,
  type: LedgerEntry['type'],
  payload: Record<string, unknown>,
): string {
  const material = JSON.stringify({
    seq,
    prevHash,
    timestamp,
    authorId,
    type,
    payload,
  });
  return computeContentHash(material);
}

/**
 * Inspects a workspace ledger for legacy FNV or invalid integrity hashes and,
 * without rewriting historical entries, appends an explicit `ledger_migration_boundary`
 * checkpoint when legacy or corrupt history precedes the v2 chain.
 */
export function migrateWorkspaceLedgerToV2(
  workspace: ArchonWorkspace,
  options: { readonly tenantId?: string; readonly nowMs?: number } = {},
): {
  readonly ledger: readonly LedgerEntry[];
  readonly status: HashMigrationReport['ledgerLegacyStatus'];
  readonly boundaryCreated: boolean;
} {
  const existing = workspace.ledger;
  if (!Array.isArray(existing) || existing.length === 0) {
    return { ledger: existing, status: 'empty', boundaryCreated: false };
  }

  let lastBoundaryIdx = -1;
  for (let i = existing.length - 1; i >= 0; i--) {
    if (existing[i]?.type === 'ledger_migration_boundary') {
      lastBoundaryIdx = i;
      break;
    }
  }

  const tailStart = lastBoundaryIdx >= 0 ? lastBoundaryIdx + 1 : 0;
  const legacyOrInvalidSeqs: number[] = [];
  for (let i = tailStart; i < existing.length; i++) {
    const entry = existing[i];
    if (!entry) continue;
    if (
      !isValidCanonicalSha256Digest(entry.integrityHash) ||
      isRepeated8HexPseudoSha256(entry.integrityHash)
    ) {
      legacyOrInvalidSeqs.push(entry.seq);
    }
  }

  if (legacyOrInvalidSeqs.length === 0) {
    return {
      ledger: existing,
      status: lastBoundaryIdx >= 0 ? 'already_v2' : 'valid',
      boundaryCreated: false,
    };
  }

  const lastEntry = existing[existing.length - 1];
  const nextSeq = (lastEntry?.seq ?? 0) + 1;
  const prevHash = lastEntry?.integrityHash ?? GENESIS_PREV_HASH;
  const timestamp = options.nowMs ?? Date.now();
  const previousChainDigest = computeContentHash(
    JSON.stringify(existing.map((e) => ({ seq: e.seq, integrityHash: e.integrityHash, type: e.type }))),
  );
  const payload: Record<string, unknown> = {
    migrationVersion: HASH_MIGRATION_VERSION,
    previousAlgorithm: 'legacy_v1_or_fnv',
    newAlgorithm: 'sha256_canonical_v2',
    previousChainDigest,
    previousEntryCount: existing.length,
    previousChainValid: false,
    corruptedSeqs: legacyOrInvalidSeqs,
    ...(options.tenantId ? { tenantId: options.tenantId } : {}),
  };

  const boundaryEntry: LedgerEntry = {
    seq: nextSeq,
    id: `ledger-boundary-v2-${nextSeq}`,
    timestamp,
    author: {
      id: 'system:hash-migration-v2',
      name: 'SHA-256 v2 Migration Service',
      role: 'verifier',
    },
    type: 'ledger_migration_boundary',
    payload,
    prevHash,
    integrityHash: computeBoundaryIntegrityHash(
      nextSeq,
      prevHash,
      timestamp,
      'system:hash-migration-v2',
      'ledger_migration_boundary',
      payload,
    ),
  };

  return {
    ledger: [...existing, boundaryEntry],
    status: 'corrupt',
    boundaryCreated: true,
  };
}

interface SingleNodeMigrationResult {
  readonly node: BlueprintNode;
  readonly migrated: boolean;
  readonly preservedVerified: boolean;
  readonly certificateRemoved: boolean;
  readonly quarantineRecord?: QuarantinedNodeRecord;
}

function quarantineMalformedNode(
  node: BlueprintNode,
  workspaceId: string,
  tenantId: string | undefined,
  migratedAt: string,
): SingleNodeMigrationResult {
  const emptyHash = computeContentHash('');
  return {
    node: { ...node, contentHash: emptyHash, status: 'legacy_unverified' as const },
    migrated: true,
    preservedVerified: false,
    certificateRemoved: false,
    quarantineRecord: {
      nodeId: typeof node?.id === 'string' ? node.id : 'unknown-node',
      workspaceId,
      ...(tenantId ? { tenantId } : {}),
      previousHash: typeof node?.contentHash === 'string' ? node.contentHash : '',
      migratedHash: emptyHash,
      previousStatus: 'unparsed',
      resultingStatus: 'legacy_unverified',
      reason: 'malformed_or_unknown',
      migratedAt,
      migrationVersion: HASH_MIGRATION_VERSION,
      certificateRemoved: false,
      rawRecord: node,
    },
  };
}

function classifyAndMigrateNode(
  node: BlueprintNode,
  workspaceId: string,
  tenantId: string | undefined,
  migratedAt: string,
): SingleNodeMigrationResult {
  if (!node || typeof node !== 'object' || typeof node.id !== 'string' || typeof node.code !== 'string') {
    return quarantineMalformedNode(node, workspaceId, tenantId, migratedAt);
  }

  const recomputedHash = computeContentHash(node.code);
  const hasLegacyFnv = isRepeated8HexPseudoSha256(node.contentHash);
  const hashMatchesCode = isValidCanonicalSha256Digest(node.contentHash) && node.contentHash === recomputedHash;
  const certMatchesCode = !node.kernelCertificate?.contentHash || node.kernelCertificate.contentHash === recomputedHash;
  const hasSyntheticSeal = isSyntheticStaticSeal(node);

  if (!hasLegacyFnv && hashMatchesCode && certMatchesCode && !hasSyntheticSeal) {
    const isVerified = node.status === 'kernel_verified' || node.status === 'empirically_validated';
    return { node, migrated: false, preservedVerified: isVerified, certificateRemoved: false };
  }

  const reason: QuarantinedNodeRecord['reason'] = hasLegacyFnv
    ? 'legacy_fnv_hash'
    : hasSyntheticSeal
      ? 'unverified_synthetic_certificate'
      : 'digest_mismatch';

  const shouldQuarantineStatus =
    node.status === 'kernel_verified' ||
    node.status === 'empirically_validated' ||
    hasLegacyFnv ||
    !hashMatchesCode ||
    hasSyntheticSeal;

  // Epistemic rule (spec §4.4): axioms retain `assumption` epistemic class.
  const resultingStatus: BlueprintNode['status'] =
    node.kind === 'axiom' ? 'assumption' : shouldQuarantineStatus ? ('legacy_unverified' as const) : node.status;
  const certificateRemoved = Boolean(node.kernelCertificate || node.empiricalCertificate);
  const { kernelCertificate: _kc, empiricalCertificate: _ec, ...restNode } = node;

  return {
    node: { ...restNode, contentHash: recomputedHash, status: resultingStatus },
    migrated: true,
    preservedVerified: false,
    certificateRemoved,
    ...(shouldQuarantineStatus
      ? {
          quarantineRecord: {
            nodeId: node.id,
            workspaceId,
            ...(tenantId ? { tenantId } : {}),
            previousHash: node.contentHash,
            migratedHash: recomputedHash,
            previousStatus: node.status,
            resultingStatus,
            reason,
            migratedAt,
            migrationVersion: HASH_MIGRATION_VERSION,
            certificateRemoved,
            rawRecord: node,
          },
        }
      : {}),
  };
}

/**
 * Re-computes deterministic v2 SHA-256 content hashes for workspace nodes and
 * quarantines any node whose previous hash was a legacy FNV repeated-8-hex
 * digest, mismatched `node.code`, held a synthetic legacy seal, or was malformed
 * — never auto-promoting legacy records to `kernel_verified`.
 *
 * Strictly idempotent: running a second time on an already migrated workspace
 * returns `idempotentNoOp: true` with zero mutations or duplicate boundaries.
 */
export function migrateWorkspaceHashesToV2(
  workspace: ArchonWorkspace,
  options: HashMigrationOptions = {},
): {
  readonly workspace: ArchonWorkspace;
  readonly report: HashMigrationReport;
} {
  const quarantinedNodes: QuarantinedNodeRecord[] = [];
  let migratedNodesCount = 0;
  let preservedVerifiedCount = 0;
  let removedCertificatesCount = 0;
  const migratedAt = new Date(options.nowMs ?? Date.now()).toISOString();

  const updatedNodes: BlueprintNode[] = workspace.nodes.map((node) => {
    const res = classifyAndMigrateNode(node, workspace.id, options.tenantId, migratedAt);
    if (res.migrated) migratedNodesCount++;
    if (res.preservedVerified) preservedVerifiedCount++;
    if (res.certificateRemoved) removedCertificatesCount++;
    if (res.quarantineRecord) quarantinedNodes.push(res.quarantineRecord);
    return res.node;
  });

  const ledgerMigration =
    options.migrateLedger === false
      ? {
          ledger: workspace.ledger,
          status: (workspace.ledger.length === 0 ? 'empty' : 'valid') as HashMigrationReport['ledgerLegacyStatus'],
          boundaryCreated: false,
        }
      : migrateWorkspaceLedgerToV2(workspace, {
          ...(options.tenantId ? { tenantId: options.tenantId } : {}),
          ...(options.nowMs !== undefined ? { nowMs: options.nowMs } : {}),
        });

  const idempotentNoOp =
    migratedNodesCount === 0 &&
    quarantinedNodes.length === 0 &&
    !ledgerMigration.boundaryCreated;

  if (idempotentNoOp) {
    return {
      workspace,
      report: {
        migrationVersion: HASH_MIGRATION_VERSION,
        workspaceId: workspace.id,
        ...(options.tenantId ? { tenantId: options.tenantId } : {}),
        totalNodes: workspace.nodes.length,
        migratedNodesCount: 0,
        quarantinedNodesCount: 0,
        preservedVerifiedCount,
        removedCertificatesCount: 0,
        idempotentNoOp: true,
        ledgerLegacyStatus: ledgerMigration.status,
        ledgerBoundaryCreated: false,
        quarantinedNodes: [],
      },
    };
  }

  const validVerifiedCount = updatedNodes.filter(
    (n) => n.status === 'kernel_verified' || n.status === 'empirically_validated'
  ).length;

  const updatedRoadmap = workspace.roadmap.map((m) => ({
    ...m,
    completed:
      m.targetNodeIds.length > 0 &&
      m.targetNodeIds.every((id) => {
        const target = updatedNodes.find((n) => n.id === id);
        return target?.status === 'kernel_verified' || target?.status === 'empirically_validated';
      }),
  }));

  return {
    workspace: {
      ...workspace,
      nodes: updatedNodes,
      ledger: ledgerMigration.ledger,
      roadmap: updatedRoadmap,
      budget: {
        ...workspace.budget,
        proofsCompleted: validVerifiedCount,
      },
      updatedAt: options.nowMs ?? Date.now(),
    },
    report: {
      migrationVersion: HASH_MIGRATION_VERSION,
      workspaceId: workspace.id,
      ...(options.tenantId ? { tenantId: options.tenantId } : {}),
      totalNodes: workspace.nodes.length,
      migratedNodesCount,
      quarantinedNodesCount: quarantinedNodes.length,
      preservedVerifiedCount,
      removedCertificatesCount,
      idempotentNoOp: false,
      ledgerLegacyStatus: ledgerMigration.status,
      ledgerBoundaryCreated: ledgerMigration.boundaryCreated,
      quarantinedNodes,
    },
  };
}
