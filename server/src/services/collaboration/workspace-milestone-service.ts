import crypto from 'node:crypto';
import type {
  ArchonWorkspace,
  BlueprintNode,
  RoadmapMilestone,
} from '../../../../shared/types/blueprint';
import { computeContentHash } from '../../../../shared/crypto/sha256';
import { scanLeanSnippetPreflight } from '../../../../shared/verification/lean-lexical-preflight';
import {
  buildKernelVerificationCertificateFromAdjudication,
  deriveNodeStatusFromAdjudication,
} from '../verification/hybrid-adjudicator';
import type { ConsensusExecutionOrchestrator } from '../verification/consensus-orchestrator';
import type { VerifyNodeResult } from './workspace-store.types';
import { WorkspaceLedgerService } from './workspace-ledger-service';
import {
  buildConsensusLakeFiles,
  buildFailedVerificationUpdate,
  buildMilestoneVerificationRequest,
  computeRoadmapProgress,
  countValidlyVerifiedNodes,
  resolvePostMutationStatus,
} from './workspace-milestone-helpers';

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
        result: { success: false, code: 'WORKSPACE_NOT_FOUND', message: 'Workspace does not exist' },
      };
    }

    const nodeIndex = ws.nodes.findIndex((n: BlueprintNode) => n.id === nodeId);
    const node = nodeIndex === -1 ? undefined : ws.nodes[nodeIndex];
    if (!node) {
      return { result: { success: false, code: 'NODE_NOT_FOUND', message: 'Node not found' } };
    }

    const codeToVerify = proofCode ?? node.code;
    if (!codeToVerify || codeToVerify.trim().length === 0) {
      return { result: { success: false, code: 'VERIFICATION_FAILED', message: 'Proof code is empty' } };
    }

    const preflight = scanLeanSnippetPreflight(codeToVerify, node.filePath || 'Consensus.lean');
    if (!preflight.ok) {
      const issue = preflight.issues[0];
      const detail = issue
        ? `contains unproven ${issue.token} at line ${issue.line}, col ${issue.column}.`
        : 'failed lexical preflight check.';
      return {
        result: {
          success: false,
          code: 'HAS_SORRY',
          message: `Formal proof obligation rejected by preflight: ${detail}`,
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

    return this.executeAdjudicatedVerification(ws, nodeIndex, node, nodeId, codeToVerify, user);
  }

  private async executeAdjudicatedVerification(
    ws: ArchonWorkspace,
    nodeIndex: number,
    node: BlueprintNode,
    nodeId: string,
    codeToVerify: string,
    user?: { id: string; name: string },
  ): Promise<{ updatedWs?: ArchonWorkspace; result: VerifyNodeResult }> {
    if (!this.orchestrator) {
      return {
        result: {
          success: false,
          code: 'ENGINE_UNAVAILABLE',
          message: 'Dual-engine consensus orchestrator is unavailable.',
        },
      };
    }

    const startedAt = Date.now();
    const contentHash = computeContentHash(codeToVerify);
    const sourceDigest = contentHash.slice(7);
    const requestId = `ws-ver-${crypto.randomUUID()}`;
    const toolchain = ws.toolchain || 'leanprover/lean4:v4.35.0-rc4';
    const verificationReq = buildMilestoneVerificationRequest({
      requestId,
      sourceDigest,
      nodeId,
      toolchain,
    });

    const adjudication = await this.orchestrator.executeConsensus({
      verificationReq,
      kiminaSource: codeToVerify,
      lakeFiles: buildConsensusLakeFiles(toolchain, codeToVerify),
      sessionId: crypto.randomUUID(),
      timeoutMs: 30_000,
    });

    const nextStatus = deriveNodeStatusFromAdjudication(adjudication);
    const certificate = buildKernelVerificationCertificateFromAdjudication({
      adjudication,
      contentHash,
      sourceDigest: `sha256:${sourceDigest}`,
      toolchain,
      durationMs: Date.now() - startedAt,
    });

    if (!certificate || !adjudication.verified || adjudication.verdict !== 'confirmed_valid') {
      const { failedNode, updatedWs } = buildFailedVerificationUpdate(
        ws,
        nodeIndex,
        node,
        codeToVerify,
        contentHash,
        nextStatus,
      );
      return {
        updatedWs,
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

    const { updatedWs: ledgerUpdatedWs } = this.ledgerService.appendEntry(
      { ...ws, nodes: updatedNodes },
      {
        id: `ver-${now}-${(ws.ledger[ws.ledger.length - 1]?.seq || 0) + 1}`,
        timestamp: now,
        author: {
          id: user?.id || node.claim?.userId || 'hybrid-adjudicator',
          name: user?.name || node.claim?.userName || 'Lean 4 Consensus Adjudicator',
          role: 'verifier',
        },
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

    const verifiedCount = countValidlyVerifiedNodes(updatedNodes);
    const totalCount = updatedNodes.length || 1;
    const finalWs: ArchonWorkspace = {
      ...ledgerUpdatedWs,
      roadmap: computeRoadmapProgress(ws.roadmap, updatedNodes),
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
    if (!ws) return { invalidated: false };

    const nodeIndex = ws.nodes.findIndex((n) => n.id === nodeId);
    const node = nodeIndex === -1 ? undefined : ws.nodes[nodeIndex];
    if (!node) return { invalidated: false };

    const newHash = computeContentHash(newCode);
    if (newCode === node.code && newHash === node.contentHash) {
      return { updatedWs: ws, node, invalidated: false };
    }

    const preflight = scanLeanSnippetPreflight(newCode, node.filePath || 'Consensus.lean');
    const wasCertified = Boolean(node.kernelCertificate || node.empiricalCertificate);
    const updatedNode: BlueprintNode = {
      ...node,
      code: newCode,
      contentHash: newHash,
      status: resolvePostMutationStatus(node, preflight.ok),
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

    return {
      updatedWs: {
        ...ledgerWs,
        roadmap: computeRoadmapProgress(ws.roadmap, updatedNodes),
        budget: {
          ...ws.budget,
          proofsCompleted: countValidlyVerifiedNodes(updatedNodes),
        },
        updatedAt: now,
      },
      node: updatedNode,
      invalidated: wasCertified,
    };
  }

  public updateRoadmapProgress(
    roadmap: readonly RoadmapMilestone[],
    nodes: BlueprintNode[],
  ): RoadmapMilestone[] {
    return computeRoadmapProgress(roadmap, nodes);
  }
}
