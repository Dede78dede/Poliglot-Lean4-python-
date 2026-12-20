import crypto from 'node:crypto';
import type {
  ArchonWorkspace,
  BlueprintNode,
  RoadmapMilestone,
  VerificationStatus,
} from '../../../../shared/types/blueprint';
import { computeContentHash } from '../../../../shared/crypto/sha256';
import { scanLeanSnippetPreflight } from '../../../../shared/verification/lean-lexical-preflight';
import {
  CANONICAL_VERIFICATION_PROTOCOL,
  STANDARD_AXIOM_POLICY,
  buildKernelVerificationCertificateFromAdjudication,
  deriveNodeStatusFromAdjudication,
  type VerificationRequestV1,
} from '../verification/hybrid-adjudicator';
import type { ConsensusExecutionOrchestrator } from '../verification/consensus-orchestrator';
import type { LeanProjectFile } from '../lean-project-runner';
import type { VerifyNodeResult } from './workspace-store.types';
import { WorkspaceLedgerService } from './workspace-ledger-service';

export class WorkspaceMilestoneService {
  constructor(
    private readonly ledgerService: WorkspaceLedgerService,
    private readonly orchestrator?: ConsensusExecutionOrchestrator,
  ) {}

  public async verifyNode(
    ws: ArchonWorkspace | undefined,
    nodeId: string,
    proofCode?: string,
    user?: { id: string; name: string },
  ): Promise<{ updatedWs?: ArchonWorkspace; result: VerifyNodeResult }> {
    if (!ws) {
      return {
        result: {
          success: false,
          code: 'WORKSPACE_NOT_FOUND',
          message: 'Workspace does not exist',
        },
      };
    }

    const nodeIndex = ws.nodes.findIndex((n: BlueprintNode) => n.id === nodeId);
    if (nodeIndex === -1) {
      return {
        result: {
          success: false,
          code: 'NODE_NOT_FOUND',
          message: 'Node not found',
        },
      };
    }

    const node = ws.nodes[nodeIndex];
    if (!node) {
      return {
        result: {
          success: false,
          code: 'NODE_NOT_FOUND',
          message: 'Node not found',
        },
      };
    }

    const codeToVerify = proofCode ?? node.code;
    if (!codeToVerify || codeToVerify.trim().length === 0) {
      return {
        result: {
          success: false,
          code: 'VERIFICATION_FAILED',
          message: 'Proof code is empty',
        },
      };
    }

    // Deterministic lexical preflight before calling any verification engine
    const preflight = scanLeanSnippetPreflight(codeToVerify, node.filePath || 'Consensus.lean');
    if (!preflight.ok) {
      const issue = preflight.issues[0]!;
      return {
        result: {
          success: false,
          code: 'HAS_SORRY',
          message: `Formal proof obligation rejected by preflight: contains unproven ${issue.token} at line ${issue.line}, col ${issue.column}.`,
        },
      };
    }

    if (!this.orchestrator) {
      return {
        result: {
          success: false,
          code: 'ENGINE_UNAVAILABLE',
          message:
            'Dual-engine consensus orchestrator is unavailable; node verification requires real Kimina + Lake consensus.',
        },
      };
    }

    const startedAt = Date.now();
    const contentHash = computeContentHash(codeToVerify);
    const sourceDigest = contentHash.slice(7); // 64 lowercase hex
    const requestId = `ws-ver-${crypto.randomUUID()}`;
    const toolchain = ws.toolchain || 'leanprover/lean4:v4.35.0-rc4';

    const verificationReq: VerificationRequestV1 = {
      protocolVersion: CANONICAL_VERIFICATION_PROTOCOL,
      requestId,
      scope: 'snippet',
      sourceDigest,
      targetIds: [nodeId],
      environment: { leanToolchain: toolchain },
      axiomPolicyId: STANDARD_AXIOM_POLICY,
      requireConsensus: true,
    };

    const lakeFiles: LeanProjectFile[] = [
      { path: 'lean-toolchain', content: `${toolchain}\n` },
      {
        path: 'lakefile.toml',
        content: 'name = "consensus"\ndefaultTargets = ["Consensus"]\n[[lean_lib]]\nname = "Consensus"\n',
      },
      { path: 'Consensus.lean', content: codeToVerify },
    ];

    const adjudication = await this.orchestrator.executeConsensus({
      verificationReq,
      kiminaSource: codeToVerify,
      lakeFiles,
      sessionId: crypto.randomUUID(),
      timeoutMs: 30_000,
    });

    const durationMs = Date.now() - startedAt;
    const nextStatus = deriveNodeStatusFromAdjudication(adjudication);
    const certificate = buildKernelVerificationCertificateFromAdjudication({
      adjudication,
      contentHash,
      sourceDigest: `sha256:${sourceDigest}`,
      toolchain,
      durationMs,
    });

    if (!certificate || !adjudication.verified || adjudication.verdict !== 'confirmed_valid') {
      const failedNode: BlueprintNode = {
        ...node,
        code: codeToVerify,
        contentHash,
        status: nextStatus,
        kernelCertificate: undefined,
      };
      const updatedNodes = [...ws.nodes];
      updatedNodes[nodeIndex] = failedNode;
      const updatedRoadmap = this.updateRoadmapProgress(ws.roadmap, updatedNodes);
      const validVerifiedCount = updatedNodes.filter((n) => this.isNodeValidlyVerified(n)).length;

      return {
        updatedWs: {
          ...ws,
          nodes: updatedNodes,
          roadmap: updatedRoadmap,
          budget: {
            ...ws.budget,
            proofsCompleted: validVerifiedCount,
          },
          updatedAt: Date.now(),
        },
        result: {
          success: false,
          code: 'VERIFICATION_UNCONFIRMED',
          message: adjudication.reason || 'Dual-engine consensus could not confirm proof validity.',
          node: failedNode,
        },
      };
    }

    const now = Date.now();
    const updatedNode: BlueprintNode = {
      ...node,
      code: codeToVerify,
      contentHash,
      status: nextStatus,
      claim: undefined,
      openGoals: undefined,
      kernelCertificate: certificate,
    };

    const updatedNodes = [...ws.nodes];
    updatedNodes[nodeIndex] = updatedNode;

    const authorName = user?.name || node.claim?.userName || 'Lean 4 Consensus Adjudicator';
    const authorId = user?.id || node.claim?.userId || 'hybrid-adjudicator';

    const { updatedWs: ledgerUpdatedWs } = this.ledgerService.appendEntry(
      { ...ws, nodes: updatedNodes },
      {
        id: `ver-${now}-${(ws.ledger[ws.ledger.length - 1]?.seq || 0) + 1}`,
        timestamp: now,
        author: { id: authorId, name: authorName, role: 'verifier' },
        type: 'node_verified',
        nodeId,
        payload: {
          certificate,
          requestId,
          durationMs: certificate.durationMs,
          seal: certificate.signatureSeal,
        },
      },
    );

    const updatedRoadmap = this.updateRoadmapProgress(ws.roadmap, updatedNodes);
    const verifiedCount = updatedNodes.filter((n) => this.isNodeValidlyVerified(n)).length;
    const totalCount = updatedNodes.length || 1;

    const finalWs: ArchonWorkspace = {
      ...ledgerUpdatedWs,
      roadmap: updatedRoadmap,
      budget: {
        ...ws.budget,
        proofsCompleted: verifiedCount,
        hybridComplexityScore: Math.round(((verifiedCount / totalCount) * 80 + 20) * 10) / 10,
      },
      updatedAt: now,
    };

    return {
      updatedWs: finalWs,
      result: { success: true, code: 'OK', certificate, node: updatedNode },
    };
  }

  /**
   * Invalidates existing verification certificates immediately upon even a 1-byte
   * source mutation, reverting the node to candidate/parsed/unproven and updating roadmap.
   */
  public invalidateNodeCertificateOnMutation(
    ws: ArchonWorkspace | undefined,
    nodeId: string,
    newCode: string,
    user?: { id: string; name: string },
  ): { updatedWs?: ArchonWorkspace; node?: BlueprintNode; invalidated: boolean } {
    if (!ws) {
      return { invalidated: false };
    }

    const nodeIndex = ws.nodes.findIndex((n) => n.id === nodeId);
    if (nodeIndex === -1) {
      return { invalidated: false };
    }

    const node = ws.nodes[nodeIndex]!;
    const newHash = computeContentHash(newCode);
    const codeChanged = newCode !== node.code || newHash !== node.contentHash;
    if (!codeChanged) {
      return { updatedWs: ws, node, invalidated: false };
    }

    const preflight = scanLeanSnippetPreflight(newCode, node.filePath || 'Consensus.lean');
    let nextStatus: VerificationStatus;
    if (node.kind === 'axiom') {
      nextStatus = 'assumption';
    } else if (!preflight.ok) {
      nextStatus = 'unproven';
    } else if (node.kind === 'definition' || node.kind === 'inductive') {
      nextStatus = 'parsed';
    } else {
      nextStatus = 'candidate';
    }

    const wasCertified = Boolean(node.kernelCertificate || node.empiricalCertificate);
    const updatedNode: BlueprintNode = {
      ...node,
      code: newCode,
      contentHash: newHash,
      status: nextStatus,
      kernelCertificate: undefined,
      empiricalCertificate: undefined,
    };

    const updatedNodes = [...ws.nodes];
    updatedNodes[nodeIndex] = updatedNode;

    const now = Date.now();
    const { updatedWs: ledgerWs } = this.ledgerService.appendEntry(
      { ...ws, nodes: updatedNodes },
      {
        id: `upd-${now}-${(ws.ledger[ws.ledger.length - 1]?.seq || 0) + 1}`,
        timestamp: now,
        author: {
          id: user?.id || 'collaborator',
          name: user?.name || 'Collaborator',
          role: 'developer',
        },
        type: 'node_updated',
        nodeId,
        payload: {
          previousHash: node.contentHash,
          newHash,
          certificateInvalidated: wasCertified,
        },
      },
    );

    const updatedRoadmap = this.updateRoadmapProgress(ws.roadmap, updatedNodes);
    const verifiedCount = updatedNodes.filter((n) => this.isNodeValidlyVerified(n)).length;

    return {
      updatedWs: {
        ...ledgerWs,
        roadmap: updatedRoadmap,
        budget: {
          ...ws.budget,
          proofsCompleted: verifiedCount,
        },
        updatedAt: now,
      },
      node: updatedNode,
      invalidated: wasCertified,
    };
  }

  private isNodeValidlyVerified(node: BlueprintNode | undefined): boolean {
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

  public updateRoadmapProgress(
    roadmap: readonly RoadmapMilestone[],
    nodes: BlueprintNode[],
  ): RoadmapMilestone[] {
    return roadmap.map((m: RoadmapMilestone) => {
      const allTargetsVerified =
        m.targetNodeIds.length > 0 &&
        m.targetNodeIds.every((targetId: string) => {
          const targetNode = nodes.find((n: BlueprintNode) => n.id === targetId);
          return this.isNodeValidlyVerified(targetNode);
        });
      return { ...m, completed: allTargetsVerified };
    });
  }
}
