/**
 * Fail-Closed Legacy Hash Quarantine & v2 Migration (`shared/collaboration/hash-migration.ts`)
 *
 * Guarantees zero silent promotion of legacy FNV pseudo-hashes or unverified
 * synthetic seals (`LEAN4_KERNEL_SEAL_*`) when migrating historical workspaces.
 */

import type { ArchonWorkspace, BlueprintNode } from '../types/blueprint';
import {
  computeContentHash,
  isRepeated8HexPseudoSha256,
  isValidCanonicalSha256Digest,
} from '../crypto/sha256';

export interface QuarantinedNodeRecord {
  readonly nodeId: string;
  readonly previousHash: string;
  readonly migratedHash: string;
  readonly previousStatus: BlueprintNode['status'];
  readonly reason: 'legacy_fnv_hash' | 'digest_mismatch' | 'unverified_synthetic_certificate';
}

export interface HashMigrationReport {
  readonly totalNodes: number;
  readonly migratedNodesCount: number;
  readonly quarantinedNodesCount: number;
  readonly preservedVerifiedCount: number;
  readonly quarantinedNodes: readonly QuarantinedNodeRecord[];
}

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

/**
 * Re-computes deterministic v2 SHA-256 content hashes for workspace nodes and
 * quarantines any node whose previous hash was a legacy FNV repeated-8-hex
 * digest, mismatched `node.code`, or held a synthetic legacy seal as
 * `'legacy_unverified'` — never auto-promoting legacy records to verified.
 */
export function migrateWorkspaceHashesToV2(workspace: ArchonWorkspace): {
  readonly workspace: ArchonWorkspace;
  readonly report: HashMigrationReport;
} {
  const quarantinedNodes: QuarantinedNodeRecord[] = [];
  let migratedNodesCount = 0;
  let preservedVerifiedCount = 0;

  const updatedNodes: BlueprintNode[] = workspace.nodes.map((node) => {
    const recomputedHash = computeContentHash(node.code);
    const hasLegacyFnv = isRepeated8HexPseudoSha256(node.contentHash);
    const validShaFormat = isValidCanonicalSha256Digest(node.contentHash);
    const hashMatchesCode = validShaFormat && node.contentHash === recomputedHash;
    const certMatchesCode =
      !node.kernelCertificate?.contentHash ||
      node.kernelCertificate.contentHash === recomputedHash;
    const hasSyntheticSeal = isSyntheticStaticSeal(node);

    const needsQuarantine =
      hasLegacyFnv ||
      !hashMatchesCode ||
      !certMatchesCode ||
      hasSyntheticSeal;

    if (!needsQuarantine) {
      if (node.status === 'kernel_verified' || node.status === 'empirically_validated') {
        preservedVerifiedCount++;
      }
      return node;
    }

    migratedNodesCount++;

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

    if (shouldQuarantineStatus) {
      quarantinedNodes.push({
        nodeId: node.id,
        previousHash: node.contentHash,
        migratedHash: recomputedHash,
        previousStatus: node.status,
        reason,
      });
    }

    const { kernelCertificate: _kc, empiricalCertificate: _ec, ...restNode } = node;
    return {
      ...restNode,
      contentHash: recomputedHash,
      status: shouldQuarantineStatus ? ('legacy_unverified' as const) : node.status,
    };
  });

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
      roadmap: updatedRoadmap,
      budget: {
        ...workspace.budget,
        proofsCompleted: validVerifiedCount,
      },
      updatedAt: Date.now(),
    },
    report: {
      totalNodes: workspace.nodes.length,
      migratedNodesCount,
      quarantinedNodesCount: quarantinedNodes.length,
      preservedVerifiedCount,
      quarantinedNodes,
    },
  };
}
