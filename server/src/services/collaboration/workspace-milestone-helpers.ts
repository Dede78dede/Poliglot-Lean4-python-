/**
 * WorkspaceMilestoneService Pure Helpers
 *
 * Extracted from workspace-milestone-service.ts to keep verification request
 * assembly, post-mutation status resolution, and roadmap aggregation cohesive
 * and free of non-null assertions.
 */

import type {
  ArchonWorkspace,
  BlueprintNode,
  RoadmapMilestone,
  VerificationStatus,
} from '../../../../shared/types/blueprint';
import {
  CANONICAL_VERIFICATION_PROTOCOL,
  STANDARD_AXIOM_POLICY,
  type VerificationRequestV1,
} from '../verification/hybrid-adjudicator';
import type { LeanProjectFile } from '../lean-project-runner';

export function buildMilestoneVerificationRequest(params: {
  readonly requestId: string;
  readonly sourceDigest: string;
  readonly nodeId: string;
  readonly toolchain: string;
}): VerificationRequestV1 {
  return {
    protocolVersion: CANONICAL_VERIFICATION_PROTOCOL,
    requestId: params.requestId,
    scope: 'snippet',
    sourceDigest: params.sourceDigest,
    targetIds: [params.nodeId],
    environment: { leanToolchain: params.toolchain },
    axiomPolicyId: STANDARD_AXIOM_POLICY,
    requireConsensus: true,
  };
}

export function buildConsensusLakeFiles(
  toolchain: string,
  codeToVerify: string,
): LeanProjectFile[] {
  return [
    { path: 'lean-toolchain', content: `${toolchain}\n` },
    {
      path: 'lakefile.toml',
      content: 'name = "consensus"\ndefaultTargets = ["Consensus"]\n[[lean_lib]]\nname = "Consensus"\n',
    },
    { path: 'Consensus.lean', content: codeToVerify },
  ];
}

export function resolvePostMutationStatus(
  node: BlueprintNode,
  preflightOk: boolean,
): VerificationStatus {
  if (node.kind === 'axiom') return 'assumption';
  if (!preflightOk) return 'unproven';
  if (node.kind === 'definition' || node.kind === 'inductive') return 'parsed';
  return 'candidate';
}

export function isNodeValidlyVerified(node: BlueprintNode | undefined): boolean {
  if (!node) return false;
  if (node.status === 'legacy_unverified') return false;
  if (node.status === 'kernel_verified') {
    if (!node.kernelCertificate) return false;
    if (
      node.kernelCertificate.contentHash &&
      node.kernelCertificate.contentHash !== node.contentHash
    ) {
      return false;
    }
    return true;
  }
  return node.status === 'empirically_validated';
}

export function computeRoadmapProgress(
  roadmap: readonly RoadmapMilestone[],
  nodes: BlueprintNode[],
): RoadmapMilestone[] {
  return roadmap.map((m: RoadmapMilestone) => {
    const allTargetsVerified =
      m.targetNodeIds.length > 0 &&
      m.targetNodeIds.every((targetId: string) =>
        isNodeValidlyVerified(nodes.find((n: BlueprintNode) => n.id === targetId)),
      );
    return { ...m, completed: allTargetsVerified };
  });
}

export function countValidlyVerifiedNodes(nodes: readonly BlueprintNode[]): number {
  return nodes.filter((n) => isNodeValidlyVerified(n)).length;
}

export function buildFailedVerificationUpdate(
  ws: ArchonWorkspace,
  nodeIndex: number,
  node: BlueprintNode,
  codeToVerify: string,
  contentHash: string,
  nextStatus: VerificationStatus,
): { failedNode: BlueprintNode; updatedWs: ArchonWorkspace } {
  const failedNode: BlueprintNode = {
    ...node,
    code: codeToVerify,
    contentHash,
    status: nextStatus,
    kernelCertificate: undefined,
  };
  const updatedNodes = [...ws.nodes];
  updatedNodes[nodeIndex] = failedNode;
  const updatedRoadmap = computeRoadmapProgress(ws.roadmap, updatedNodes);

  return {
    failedNode,
    updatedWs: {
      ...ws,
      nodes: updatedNodes,
      roadmap: updatedRoadmap,
      budget: {
        ...ws.budget,
        proofsCompleted: countValidlyVerifiedNodes(updatedNodes),
      },
      updatedAt: Date.now(),
    },
  };
}
