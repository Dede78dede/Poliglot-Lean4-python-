/**
 * MCP Two-Phase Commit Proposal Store & Mutation Handlers (Sprint 4 MCP-01..MCP-03)
 *
 * Single-instance boundary: `activeProposals` is an in-process Map. Multi-replica
 * deployments require an external shared proposal store before enabling horizontal scaling.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import { createLogger } from '../../../../shared/logging/logger';
import {
  assertWorkspaceFileContained,
  computeDeterministicAutocorrect,
  sha256Hex,
  writeFileAtomicSync,
} from './mcp-autocorrect-fs';
import { validateProofSearchQuery } from '../../../../shared/proof/proof-search-validator';
import type {
  McpExecutionContext,
  McpToolResult,
  ProofProposalStatus,
} from '../../../../shared/mcp/mcp-server-registry';
import { featureFlagRegistry } from '../../../../shared/flags/feature-flag-registry';
import { defaultLeanBeamClient } from '../../../../shared/mcp/lean-beam-client';
import type { ConsensusExecutionOrchestrator } from '../verification/consensus-orchestrator';
import {
  CANONICAL_VERIFICATION_PROTOCOL,
  STANDARD_AXIOM_POLICY,
  type VerificationRequestV1,
} from '../verification/hybrid-adjudicator';

export const DEFAULT_CONFIRMATION_TOKEN_TTL_MS = 5 * 60 * 1000;

export type McpProofStage =
  | 'proof_suggestion'
  | 'proof_candidate'
  | 'proof_compilation'
  | 'kernel_consensus';

export interface McpLedgerAppendInput {
  readonly tenantId: string;
  readonly workspaceId: string;
  readonly principalId: string;
  readonly toolName: 'polyglot_apply_autocorrect' | 'polyglot_propose_proof';
  readonly target: string;
  readonly proposalDigest: string;
  readonly initialContentDigest?: string;
  readonly resultingContentDigest: string;
  readonly requestId: string;
}

export interface McpWorkspaceRuntime {
  resolveWorkspaceRoot(workspaceId: string, tenantId: string): string | null;
  appendLedgerEntry?(entry: McpLedgerAppendInput): Promise<void> | void;
  readonly consensusOrchestrator?: ConsensusExecutionOrchestrator;
}

export interface McpBinding {
  readonly tenantId: string;
  readonly principalId: string;
  readonly workspaceId: string;
}

export type McpOperationStatus = ProofProposalStatus | 'committed' | 'failed';

interface StoredProposal {
  readonly tokenHash: string;
  readonly toolName: 'polyglot_apply_autocorrect' | 'polyglot_propose_proof';
  readonly tenantId: string;
  readonly principalId: string;
  readonly workspaceId: string;
  readonly proposalDigest: string;
  readonly diffOrProof: string;
  readonly target: string;
  readonly createdAt: number;
  readonly expiresAt: number;
  readonly workspaceRoot?: string;
  readonly initialContentDigest?: string;
  readonly resultingContent?: string;
  readonly resultingContentDigest?: string;
  readonly rulesApplied?: readonly string[];
  readonly method?: string;
  readonly stage?: McpProofStage;
  status: ProofProposalStatus;
  consumed: boolean;
}

let workspaceRuntime: McpWorkspaceRuntime | undefined;
const activeProposals = new Map<string, StoredProposal>();
let confirmationTtlMs = DEFAULT_CONFIRMATION_TOKEN_TTL_MS;

const logger = createLogger('mcp-server');

export function configureMcpWorkspaceRuntime(runtime: McpWorkspaceRuntime | undefined): void {
  workspaceRuntime = runtime;
}

export function resetMcpWorkspaceRuntime(): void {
  workspaceRuntime = undefined;
}

export function setConfirmationTokenTtlMsForTest(ttlMs: number): void {
  confirmationTtlMs = Math.max(1, Math.trunc(ttlMs));
}

export function resetConfirmationTokenState(): void {
  activeProposals.clear();
  confirmationTtlMs = DEFAULT_CONFIRMATION_TOKEN_TTL_MS;
}

function hashConfirmationToken(rawToken: string): string {
  return sha256Hex(rawToken);
}

function computeProposalDigest(payload: {
  readonly toolName: string;
  readonly target: string;
  readonly diffOrProof: string;
  readonly workspaceId: string;
  readonly initialContentDigest?: string;
}): string {
  return crypto
    .createHash('sha256')
    .update(
      JSON.stringify([
        payload.toolName,
        payload.workspaceId,
        payload.target,
        payload.initialContentDigest ?? '',
        payload.diffOrProof,
      ]),
    )
    .digest('hex');
}

export function normalizeBinding(
  args: Record<string, unknown>,
  context?: McpExecutionContext,
): McpBinding {
  return {
    tenantId: (context?.tenantId ?? 'default').trim() || 'default',
    principalId: (context?.principalId ?? 'anonymous').trim() || 'anonymous',
    workspaceId:
      (typeof args['workspaceId'] === 'string' && args['workspaceId'].trim()) ||
      context?.workspaceId?.trim() ||
      'default',
  };
}

function purgeExpiredProposals(nowMs = Date.now()): void {
  for (const [key, entry] of activeProposals.entries()) {
    if (entry.expiresAt + 60_000 < nowMs) {
      activeProposals.delete(key);
    }
  }
}

function issueConfirmationProposal(params: {
  readonly toolName: 'polyglot_apply_autocorrect' | 'polyglot_propose_proof';
  readonly target: string;
  readonly diffOrProof: string;
  readonly binding: McpBinding;
  readonly workspaceRoot?: string;
  readonly initialContentDigest?: string;
  readonly resultingContent?: string;
  readonly resultingContentDigest?: string;
  readonly rulesApplied?: readonly string[];
  readonly method?: string;
  readonly stage?: McpProofStage;
}): {
  readonly confirmationToken: string;
  readonly proposalDigest: string;
  readonly expiresAt: number;
} {
  purgeExpiredProposals();
  const rawToken = `mcptok_${crypto.randomBytes(24).toString('base64url')}`;
  const tokenHash = hashConfirmationToken(rawToken);
  const proposalDigest = computeProposalDigest({
    toolName: params.toolName,
    target: params.target,
    diffOrProof: params.diffOrProof,
    workspaceId: params.binding.workspaceId,
    initialContentDigest: params.initialContentDigest,
  });
  const now = Date.now();
  const expiresAt = now + confirmationTtlMs;

  activeProposals.set(tokenHash, {
    tokenHash,
    toolName: params.toolName,
    tenantId: params.binding.tenantId,
    principalId: params.binding.principalId,
    workspaceId: params.binding.workspaceId,
    proposalDigest,
    diffOrProof: params.diffOrProof,
    target: params.target,
    createdAt: now,
    expiresAt,
    workspaceRoot: params.workspaceRoot,
    initialContentDigest: params.initialContentDigest,
    resultingContent: params.resultingContent,
    resultingContentDigest: params.resultingContentDigest,
    rulesApplied: params.rulesApplied,
    method: params.method,
    stage: params.stage,
    status: 'pending_confirmation',
    consumed: false,
  });

  return { confirmationToken: rawToken, proposalDigest, expiresAt };
}

function consumeConfirmationProposal(params: {
  readonly rawToken: string;
  readonly expectedToolName: 'polyglot_apply_autocorrect' | 'polyglot_propose_proof';
  readonly args: Record<string, unknown>;
  readonly binding: McpBinding;
}):
  | { readonly ok: true; readonly proposal: StoredProposal }
  | { readonly ok: false; readonly error: string; readonly status?: ProofProposalStatus } {
  const tokenHash = hashConfirmationToken(params.rawToken);
  const proposal = activeProposals.get(tokenHash);

  if (!proposal) {
    return {
      ok: false,
      error: 'INVALID_CONFIRMATION_TOKEN: Confirmation token expired or not found.',
    };
  }
  if (proposal.consumed) {
    return {
      ok: false,
      error: 'CONFIRMATION_TOKEN_REPLAYED: Single-use confirmation token was already consumed.',
    };
  }
  if (Date.now() > proposal.expiresAt) {
    proposal.consumed = true;
    activeProposals.delete(tokenHash);
    return {
      ok: false,
      status: 'expired',
      error: 'CONFIRMATION_TOKEN_EXPIRED: Confirmation token expired before commit.',
    };
  }
  if (proposal.toolName !== params.expectedToolName) {
    return {
      ok: false,
      error: `CONFIRMATION_TOKEN_BINDING_MISMATCH: Token bound to ${proposal.toolName}, not ${params.expectedToolName}.`,
    };
  }
  if (proposal.tenantId !== params.binding.tenantId || proposal.principalId !== params.binding.principalId) {
    return {
      ok: false,
      error: 'CONFIRMATION_TOKEN_BINDING_MISMATCH: Token principal or tenant mismatch.',
    };
  }

  const explicitWorkspace =
    typeof params.args['workspaceId'] === 'string' ? params.args['workspaceId'].trim() : undefined;
  const effectiveWorkspace = explicitWorkspace ?? params.binding.workspaceId;
  if (effectiveWorkspace !== proposal.workspaceId) {
    return {
      ok: false,
      error: 'CONFIRMATION_TOKEN_BINDING_MISMATCH: Token workspaceId mismatch.',
    };
  }
  if (
    typeof params.args['proposalDigest'] === 'string' &&
    params.args['proposalDigest'].trim() !== proposal.proposalDigest
  ) {
    return {
      ok: false,
      error: 'CONFIRMATION_TOKEN_BINDING_MISMATCH: Proposal digest mismatch.',
    };
  }

  const overrideTarget =
    params.expectedToolName === 'polyglot_propose_proof'
      ? params.args['theoremName']
      : params.args['filePath'];
  if (typeof overrideTarget === 'string' && overrideTarget !== proposal.target) {
    return {
      ok: false,
      error: 'CONFIRMATION_TOKEN_BINDING_MISMATCH: Target mismatch against signed proposal.',
    };
  }

  // Atomic single-use invalidation
  proposal.consumed = true;
  activeProposals.delete(tokenHash);

  return { ok: true, proposal };
}

function autocorrectFailure(
  error: string,
  status: McpOperationStatus,
  workspaceId: string,
  requestId: string,
  extras?: { readonly proposalDigest?: string; readonly target?: string },
): McpToolResult {
  return {
    success: false,
    toolName: 'polyglot_apply_autocorrect',
    error,
    data: {
      status,
      committed: false,
      certified: false,
      kernelSeal: null,
      workspaceId,
      requestId,
      ...(extras?.proposalDigest ? { proposalDigest: extras.proposalDigest } : {}),
      ...(extras?.target ? { target: extras.target } : {}),
    },
  };
}

export async function handleAutocorrectCommit(
  confirmationToken: string,
  args: Record<string, unknown>,
  binding: McpBinding,
  requestId: string,
): Promise<McpToolResult> {
  const consumed = consumeConfirmationProposal({
    rawToken: confirmationToken,
    expectedToolName: 'polyglot_apply_autocorrect',
    args,
    binding,
  });
  if (!consumed.ok) {
    return autocorrectFailure(consumed.error, consumed.status ?? 'rejected', binding.workspaceId, requestId);
  }
  const prop = consumed.proposal;
  const meta = { proposalDigest: prop.proposalDigest, target: prop.target };
  if (!prop.workspaceRoot || prop.resultingContent === undefined || !prop.initialContentDigest) {
    return autocorrectFailure(
      'WORKSPACE_NOT_BOUND: No workspace root is mounted to apply autocorrect patch atomically.',
      'failed',
      prop.workspaceId,
      requestId,
      meta,
    );
  }
  const containment = assertWorkspaceFileContained(prop.workspaceRoot, prop.target);
  if (!containment.ok) {
    return autocorrectFailure(containment.error, 'rejected', prop.workspaceId, requestId, meta);
  }
  if (!fs.existsSync(containment.resolvedFile)) {
    return autocorrectFailure(
      `TARGET_NOT_FOUND: ${prop.target} no longer exists in workspace.`,
      'failed',
      prop.workspaceId,
      requestId,
      meta,
    );
  }
  const currentContent = fs.readFileSync(containment.resolvedFile, 'utf8');
  if (sha256Hex(currentContent) !== prop.initialContentDigest) {
    return autocorrectFailure(
      'CONCURRENCY_CONFLICT: Target file changed since proposal was created.',
      'rejected',
      prop.workspaceId,
      requestId,
      meta,
    );
  }
  const resultingContentDigest = sha256Hex(prop.resultingContent);
  try {
    writeFileAtomicSync(containment.resolvedFile, prop.resultingContent);
  } catch (err) {
    return autocorrectFailure(
      `WRITE_FAILED: ${err instanceof Error ? err.message : String(err)}`,
      'failed',
      prop.workspaceId,
      requestId,
      meta,
    );
  }
  if (workspaceRuntime?.appendLedgerEntry) {
    try {
      await workspaceRuntime.appendLedgerEntry({
        tenantId: prop.tenantId,
        workspaceId: prop.workspaceId,
        principalId: prop.principalId,
        toolName: 'polyglot_apply_autocorrect',
        target: prop.target,
        proposalDigest: prop.proposalDigest,
        initialContentDigest: prop.initialContentDigest,
        resultingContentDigest,
        requestId,
      });
    } catch (ledgerErr) {
      try {
        writeFileAtomicSync(containment.resolvedFile, currentContent);
      } catch (rollbackErr) {
        logger.warn(
          `Failed rollback on ${prop.target}: ${rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr)}`,
        );
      }
      return autocorrectFailure(
        `LEDGER_APPEND_FAILED: Rolled back file after ledger error (${ledgerErr instanceof Error ? ledgerErr.message : String(ledgerErr)}).`,
        'failed',
        prop.workspaceId,
        requestId,
        meta,
      );
    }
  }
  return {
    success: true,
    toolName: 'polyglot_apply_autocorrect',
    data: {
      status: 'committed' satisfies McpOperationStatus,
      committed: true,
      certified: false,
      kernelSeal: null,
      filePath: prop.target,
      target: prop.target,
      workspaceId: prop.workspaceId,
      appliedDiff: prop.diffOrProof,
      proposalDigest: prop.proposalDigest,
      initialContentDigest: prop.initialContentDigest,
      resultingContentDigest,
      rulesApplied: prop.rulesApplied ?? [],
      requestId,
    },
  };
}

export function handleAutocorrectProposal(
  args: Record<string, unknown>,
  binding: McpBinding,
  requestId: string,
): McpToolResult {
  const filePath = String(args['filePath'] ?? '');
  const workspaceRoot = workspaceRuntime?.resolveWorkspaceRoot(binding.workspaceId, binding.tenantId) ?? null;
  let sourceCode = String(args['code'] ?? '');
  let initialContentDigest: string | undefined;
  let resolvedRoot: string | undefined;

  if (workspaceRoot) {
    const containment = assertWorkspaceFileContained(workspaceRoot, filePath);
    if (!containment.ok) {
      return autocorrectFailure(containment.error, 'rejected', binding.workspaceId, requestId, { target: filePath });
    }
    if (!fs.existsSync(containment.resolvedFile)) {
      return autocorrectFailure(
        `TARGET_NOT_FOUND: ${filePath} does not exist in workspace.`,
        'failed',
        binding.workspaceId,
        requestId,
        { target: filePath },
      );
    }
    resolvedRoot = containment.resolvedRoot;
    sourceCode = fs.readFileSync(containment.resolvedFile, 'utf8');
    initialContentDigest = sha256Hex(sourceCode);
  }

  const computed = computeDeterministicAutocorrect(sourceCode, filePath);
  const resultingContentDigest = sha256Hex(computed.nextContent);
  const issued = issueConfirmationProposal({
    toolName: 'polyglot_apply_autocorrect',
    target: filePath,
    diffOrProof: computed.diff,
    binding,
    workspaceRoot: resolvedRoot,
    initialContentDigest,
    resultingContent: computed.nextContent,
    resultingContentDigest,
    rulesApplied: computed.rulesApplied,
  });

  return {
    success: true,
    toolName: 'polyglot_apply_autocorrect',
    requiresConfirmation: true,
    confirmationToken: issued.confirmationToken,
    proposalToken: issued.confirmationToken,
    data: {
      confirmationToken: issued.confirmationToken,
      proposalToken: issued.confirmationToken,
      proposalDigest: issued.proposalDigest,
      expiresAt: issued.expiresAt,
      status: 'pending_confirmation' satisfies ProofProposalStatus,
      committed: false,
      certified: false,
      kernelSeal: null,
      workspaceId: binding.workspaceId,
      target: filePath,
      ...(initialContentDigest ? { initialContentDigest } : {}),
      resultingContentDigest,
      applyMode: resolvedRoot ? 'workspace_atomic' : 'unbound_proposal_only',
      message: resolvedRoot
        ? 'Autocorrect patch computed from workspace file. Explicit confirmation required to write atomically.'
        : 'Autocorrect patch computed from inline code only (no workspace root bound; commit will not mutate disk).',
      diff: computed.diff,
      rulesApplied: computed.rulesApplied,
      requestId,
    },
  };
}

export async function handleProposeProofCommit(
  confirmationToken: string,
  args: Record<string, unknown>,
  binding: McpBinding,
  requestId: string,
): Promise<McpToolResult> {
  const consumed = consumeConfirmationProposal({
    rawToken: confirmationToken,
    expectedToolName: 'polyglot_propose_proof',
    args,
    binding,
  });
  if (!consumed.ok) {
    return {
      success: false,
      toolName: 'polyglot_propose_proof',
      error: consumed.error,
      data: {
        committed: false,
        certified: false,
        kernelSeal: null,
        workspaceId: binding.workspaceId,
        requestId,
        status: (consumed.status ?? 'rejected') satisfies ProofProposalStatus,
        stage: 'kernel_consensus' satisfies McpProofStage,
      },
    };
  }
  const prop = consumed.proposal;
  prop.status = 'adjudicating';
  const proofDigest = sha256Hex(prop.diffOrProof);
  const orchestrator = workspaceRuntime?.consensusOrchestrator;
  if (!orchestrator) {
    return {
      success: true,
      toolName: 'polyglot_propose_proof',
      data: {
        committed: false,
        certified: false,
        acceptedProposal: true,
        theoremName: prop.target,
        target: prop.target,
        workspaceId: prop.workspaceId,
        proofScript: prop.diffOrProof,
        proposalDigest: prop.proposalDigest,
        resultingContentDigest: proofDigest,
        kernelSeal: null,
        status: 'adjudicating' satisfies ProofProposalStatus,
        stage: 'kernel_consensus' satisfies McpProofStage,
        method: prop.method ?? 'heuristic_local',
        requestId,
        adjudicationReason:
          'Dual-engine ConsensusExecutionOrchestrator is not mounted; proof candidate cannot be kernel-certified.',
      },
    };
  }

  const verificationReq: VerificationRequestV1 = {
    protocolVersion: CANONICAL_VERIFICATION_PROTOCOL,
    requestId,
    scope: 'snippet',
    sourceDigest: proofDigest.startsWith('sha256:') ? proofDigest : `sha256:${proofDigest}`,
    targetIds: [prop.target],
    environment: {
      leanToolchain: process.env['LEAN_TOOLCHAIN'] ?? 'leanprover/lean4:v4.35.0-rc4',
    },
    axiomPolicyId: STANDARD_AXIOM_POLICY,
    requireConsensus: true,
  };

  let adjResult;
  try {
    adjResult = await orchestrator.executeConsensus({
      verificationReq,
      kiminaSource: prop.diffOrProof,
      lakeFiles: [{ path: 'Main.lean', content: prop.diffOrProof }],
      sessionId: requestId,
      timeoutMs: 30_000,
    });
  } catch (err) {
    return {
      success: false,
      toolName: 'polyglot_propose_proof',
      error: `CONSENSUS_EXECUTION_FAILED: ${err instanceof Error ? err.message : String(err)}`,
      data: {
        committed: false,
        certified: false,
        kernelSeal: null,
        workspaceId: prop.workspaceId,
        target: prop.target,
        proposalDigest: prop.proposalDigest,
        resultingContentDigest: proofDigest,
        status: 'failed' satisfies McpOperationStatus,
        stage: 'kernel_consensus' satisfies McpProofStage,
        requestId,
      },
    };
  }

  const isCertified =
    adjResult.verdict === 'confirmed_valid' && adjResult.verified && adjResult.seal !== null;
  const status: ProofProposalStatus = isCertified
    ? 'certified'
    : adjResult.verdict === 'confirmed_invalid'
      ? 'rejected'
      : 'adjudicating';

  return {
    success: true,
    toolName: 'polyglot_propose_proof',
    data: {
      committed: false,
      certified: isCertified,
      acceptedProposal: true,
      theoremName: prop.target,
      target: prop.target,
      workspaceId: prop.workspaceId,
      proofScript: prop.diffOrProof,
      proposalDigest: prop.proposalDigest,
      resultingContentDigest: proofDigest,
      kernelSeal: isCertified ? adjResult.seal : null,
      status,
      stage: 'kernel_consensus' satisfies McpProofStage,
      method: prop.method ?? 'heuristic_local',
      requestId,
      adjudicationReason: adjResult.reason,
    },
  };
}

export async function handleProposeProofProposal(
  args: Record<string, unknown>,
  binding: McpBinding,
  requestId: string,
): Promise<McpToolResult> {
  const theoremName = String(args['theoremName'] ?? 'example_theorem');
  const goal = String(args['goal'] ?? '');
  const validation = validateProofSearchQuery(goal);
  if (!validation.valid) {
    return {
      success: false,
      toolName: 'polyglot_propose_proof',
      error: `INPUT_SANITIZATION_FAILED: ${validation.message}`,
      data: {
        status: 'rejected' satisfies ProofProposalStatus,
        committed: false,
        certified: false,
        kernelSeal: null,
        workspaceId: binding.workspaceId,
        target: theoremName,
        requestId,
      },
    };
  }

  let candidates = ['intro a b h\n  linarith', 'intro a b h\n  omega', 'unknown_tactic_fail'];
  let goalsBefore: readonly string[] = [`1 goal\n⊢ ${goal}`];
  let goalsAfter: readonly string[] = [];
  let method = 'heuristic_local';
  let stage: McpProofStage = 'proof_suggestion';

  if (featureFlagRegistry.isEnabled('ENABLE_LEAN_BEAM')) {
    const validatedCandidates: string[] = [];
    for (const candidate of candidates) {
      try {
        const probe = await defaultLeanBeamClient.runAt({
          path: 'Proof.lean',
          version: 1,
          line: 1,
          character: 0,
          text: candidate,
        });
        if (probe.valid) {
          validatedCandidates.push(candidate);
          goalsBefore = probe.goalsBefore;
          goalsAfter = probe.goalsAfter;
        }
      } catch (probeErr) {
        logger.warn(
          `Lean-beam speculative probe discarded: ${probeErr instanceof Error ? probeErr.message : String(probeErr)}`,
        );
      }
    }
    candidates = validatedCandidates;
    if (validatedCandidates.length > 0) {
      method = 'lean_beam_speculative';
      stage = 'proof_candidate';
    }
  }

  const chosenTactic = candidates[0] ?? 'intro a b h\n  linarith';
  const generatedProof = `theorem ${theoremName} : ${goal} := by\n  ${chosenTactic}\n`;
  const proofDigest = sha256Hex(generatedProof);
  const issued = issueConfirmationProposal({
    toolName: 'polyglot_propose_proof',
    target: theoremName,
    diffOrProof: generatedProof,
    binding,
    resultingContent: generatedProof,
    resultingContentDigest: proofDigest,
    method,
    stage,
  });

  return {
    success: true,
    toolName: 'polyglot_propose_proof',
    requiresConfirmation: true,
    confirmationToken: issued.confirmationToken,
    proposalToken: issued.confirmationToken,
    data: {
      confirmationToken: issued.confirmationToken,
      proposalToken: issued.confirmationToken,
      proposalDigest: issued.proposalDigest,
      resultingContentDigest: proofDigest,
      expiresAt: issued.expiresAt,
      status: 'pending_confirmation' satisfies ProofProposalStatus,
      committed: false,
      certified: false,
      kernelSeal: null,
      workspaceId: binding.workspaceId,
      target: theoremName,
      stage,
      method,
      requestId,
      message:
        'Proof candidate generated. Explicit confirmation required to submit to dual-engine kernel consensus.',
      synthesizedProof: generatedProof,
      engine: method,
      goalsBefore,
      goalsAfter,
      speculativelyTested: featureFlagRegistry.isEnabled('ENABLE_LEAN_BEAM'),
    },
  };
}
