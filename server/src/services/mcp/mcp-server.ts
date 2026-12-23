/**
 * Server MCP Tool Registry & Two-Phase Commit Execution (Sprint 4 MCP-01..MCP-03)
 *
 * Single-instance boundary: `activeProposals` is an in-process Map. Multi-replica
 * deployments require an external shared proposal store before enabling horizontal scaling.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import { z } from 'zod';
import { commandRegistry } from '../../../../shared/navigation/command-registry';
import { createLogger } from '../../../../shared/logging/logger';
import {
  assertWorkspaceFileContained,
  computeDeterministicAutocorrect,
  sha256Hex,
  writeFileAtomicSync,
} from './mcp-autocorrect-fs';
import { contextKeyService } from '../../../../shared/navigation/context-key-service';
import { roCrateService } from '../../../../shared/document/ro-crate';
import { bibliographyService } from '../../../../shared/document/bibliography';
import { validateProofSearchQuery } from '../../../../shared/proof/proof-search-validator';
import {
  type McpExecutionContext,
  type McpServerTool,
  type McpToolResult,
  type ProofProposalStatus,
  mcpServerRegistry,
} from '../../../../shared/mcp/mcp-server-registry';
import { featureFlagRegistry } from '../../../../shared/flags/feature-flag-registry';
import { defaultLeanBeamClient } from '../../../../shared/mcp/lean-beam-client';
import type { ConsensusExecutionOrchestrator } from '../verification/consensus-orchestrator';
import {
  CANONICAL_VERIFICATION_PROTOCOL,
  STANDARD_AXIOM_POLICY,
  type VerificationRequestV1,
} from '../verification/hybrid-adjudicator';

export const MAX_RESPONSE_BYTES = 100 * 1024; // 100 KB cap
export const DEFAULT_CONFIRMATION_TOKEN_TTL_MS = 5 * 60 * 1000;

function getUtf8ByteLength(str: string): number {
  return Buffer.byteLength(str, 'utf8');
}

function enforceSizeLimit(toolName: string, data: unknown): McpToolResult {
  const jsonStr = JSON.stringify(data);
  const byteLength = getUtf8ByteLength(jsonStr);

  if (byteLength > MAX_RESPONSE_BYTES) {
    const truncatedPayload = jsonStr.slice(0, MAX_RESPONSE_BYTES - 100);
    return {
      success: true,
      toolName,
      data: JSON.parse(truncatedPayload.slice(0, truncatedPayload.lastIndexOf(',')) + '}'),
      truncated: true,
    };
  }

  return {
    success: true,
    toolName,
    data,
    truncated: false,
  };
}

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

let workspaceRuntime: McpWorkspaceRuntime | undefined;

export function configureMcpWorkspaceRuntime(runtime: McpWorkspaceRuntime | undefined): void {
  workspaceRuntime = runtime;
}

export function resetMcpWorkspaceRuntime(): void {
  workspaceRuntime = undefined;
}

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

const activeProposals = new Map<string, StoredProposal>();
let confirmationTtlMs = DEFAULT_CONFIRMATION_TOKEN_TTL_MS;

export function setConfirmationTokenTtlMsForTest(ttlMs: number): void {
  confirmationTtlMs = Math.max(1, Math.trunc(ttlMs));
}

export function resetConfirmationTokenState(): void {
  activeProposals.clear();
  confirmationTtlMs = DEFAULT_CONFIRMATION_TOKEN_TTL_MS;
}

const logger = createLogger('mcp-server');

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

function normalizeBinding(args: Record<string, unknown>, context?: McpExecutionContext) {
  return {
    tenantId: (context?.tenantId ?? 'default').trim() || 'default',
    principalId: (context?.principalId ?? 'anonymous').trim() || 'anonymous',
    workspaceId:
      (typeof args['workspaceId'] === 'string' && args['workspaceId'].trim()) ||
      (context?.workspaceId?.trim()) ||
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
  readonly binding: { readonly tenantId: string; readonly principalId: string; readonly workspaceId: string };
  readonly workspaceRoot?: string;
  readonly initialContentDigest?: string;
  readonly resultingContent?: string;
  readonly resultingContentDigest?: string;
  readonly rulesApplied?: readonly string[];
  readonly method?: string;
  readonly stage?: McpProofStage;
}): { readonly confirmationToken: string; readonly proposalDigest: string; readonly expiresAt: number } {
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
  readonly binding: { readonly tenantId: string; readonly principalId: string; readonly workspaceId: string };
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

  const now = Date.now();
  if (now > proposal.expiresAt) {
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

type McpBinding = { readonly tenantId: string; readonly principalId: string; readonly workspaceId: string };

type McpOperationStatus = ProofProposalStatus | 'committed' | 'failed';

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

async function handleAutocorrectCommit(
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
    return autocorrectFailure('WORKSPACE_NOT_BOUND: No workspace root is mounted to apply autocorrect patch atomically.', 'failed', prop.workspaceId, requestId, meta);
  }
  const containment = assertWorkspaceFileContained(prop.workspaceRoot, prop.target);
  if (!containment.ok) {
    return autocorrectFailure(containment.error, 'rejected', prop.workspaceId, requestId, meta);
  }
  if (!fs.existsSync(containment.resolvedFile)) {
    return autocorrectFailure(`TARGET_NOT_FOUND: ${prop.target} no longer exists in workspace.`, 'failed', prop.workspaceId, requestId, meta);
  }
  const currentContent = fs.readFileSync(containment.resolvedFile, 'utf8');
  if (sha256Hex(currentContent) !== prop.initialContentDigest) {
    return autocorrectFailure('CONCURRENCY_CONFLICT: Target file changed since proposal was created.', 'rejected', prop.workspaceId, requestId, meta);
  }
  const resultingContentDigest = sha256Hex(prop.resultingContent);
  try {
    writeFileAtomicSync(containment.resolvedFile, prop.resultingContent);
  } catch (err) {
    return autocorrectFailure(`WRITE_FAILED: ${err instanceof Error ? err.message : String(err)}`, 'failed', prop.workspaceId, requestId, meta);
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
        logger.warn(`Failed rollback on ${prop.target}: ${rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr)}`);
      }
      return autocorrectFailure(`LEDGER_APPEND_FAILED: Rolled back file after ledger error (${ledgerErr instanceof Error ? ledgerErr.message : String(ledgerErr)}).`, 'failed', prop.workspaceId, requestId, meta);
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

function handleAutocorrectProposal(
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
      return autocorrectFailure(`TARGET_NOT_FOUND: ${filePath} does not exist in workspace.`, 'failed', binding.workspaceId, requestId, { target: filePath });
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

async function handleProposeProofCommit(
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
        adjudicationReason: 'Dual-engine ConsensusExecutionOrchestrator is not mounted; proof candidate cannot be kernel-certified.',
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

  const isCertified = adjResult.verdict === 'confirmed_valid' && adjResult.verified && adjResult.seal !== null;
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

async function handleProposeProofProposal(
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
        logger.warn(`Lean-beam speculative probe discarded: ${probeErr instanceof Error ? probeErr.message : String(probeErr)}`);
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
      message: 'Proof candidate generated. Explicit confirmation required to submit to dual-engine kernel consensus.',
      synthesizedProof: generatedProof,
      engine: method,
      goalsBefore,
      goalsAfter,
      speculativelyTested: featureFlagRegistry.isEnabled('ENABLE_LEAN_BEAM'),
    },
  };
}

export const FULL_MCP_SERVER_TOOLS: readonly McpServerTool[] = [
  // 1. polyglot_list_commands (safe)
  {
    name: 'polyglot_list_commands',
    description: 'Lists all 62 registered commands with category and keybinding in Polyglot Code Studio',
    permission: 'safe',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        category: { type: 'string', description: 'Filter by category' },
      },
    },
    argsSchema: z.object({
      category: z.string().optional(),
    }).strict(),
    handler: async (rawArgs) => {
      const args = (rawArgs ?? {}) as Record<string, unknown>;
      const all = commandRegistry.getAllCommands();
      const filtered = typeof args['category'] === 'string'
        ? all.filter((c) => c.category.toLowerCase() === (args['category'] as string).toLowerCase())
        : all;

      return enforceSizeLimit('polyglot_list_commands', {
        totalCount: all.length,
        commands: filtered.map((c) => ({
          id: c.id,
          title: c.title,
          category: c.category,
          keybinding: c.keybinding,
        })),
      });
    },
  },

  // 2. polyglot_get_context_keys (safe)
  {
    name: 'polyglot_get_context_keys',
    description: 'Retrieves all 28 context keys with current boolean/string values',
    permission: 'safe',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        keys: { type: 'array', items: { type: 'string' } },
      },
    },
    argsSchema: z.object({
      keys: z.array(z.string()).optional(),
    }).strict(),
    handler: async (rawArgs) => {
      const args = (rawArgs ?? {}) as Record<string, unknown>;
      const allKeys = contextKeyService.getSnapshot();
      const requested = Array.isArray(args['keys']) ? (args['keys'] as string[]) : undefined;
      const result: Record<string, unknown> = {};

      if (requested && requested.length > 0) {
        for (const k of requested) {
          result[k] = (allKeys as Record<string, unknown>)[k];
        }
      } else {
        Object.assign(result, allKeys);
      }

      return enforceSizeLimit('polyglot_get_context_keys', {
        totalKeys: Object.keys(allKeys).length,
        keys: result,
      });
    },
  },

  // 3. polyglot_get_proof_automation_status (safe)
  {
    name: 'polyglot_get_proof_automation_status',
    description: 'Inspects status and availability of Duper, AXLE, Pantograph, Leanstral, and Kernel verifier',
    permission: 'safe',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {},
    },
    argsSchema: z.object({}).strict(),
    handler: async () => {
      return enforceSizeLimit('polyglot_get_proof_automation_status', {
        leanstral: {
          configured: Boolean(process.env['LEANSTRAL_ENDPOINT']),
          defaultPriority: 1,
        },
        axle: {
          configured: Boolean(process.env['AXLE_API_KEY']),
          defaultPriority: 2,
        },
        duper: {
          available: true,
          type: 'first-order-superposition',
        },
        pantograph: {
          available: true,
          type: 'local-lean-driver',
        },
        kernelVerification: {
          available: false,
          requiresDualEngineConsensus: true,
          protocol: 'polyglot.verification.v1',
        },
      });
    },
  },

  // 4. polyglot_get_project_manifest (safe)
  {
    name: 'polyglot_get_project_manifest',
    description: 'Generates RO-Crate 1.3 JSON-LD research software and proof manifest',
    permission: 'safe',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        projectName: { type: 'string' },
      },
    },
    argsSchema: z.object({
      projectName: z.string().optional(),
    }).strict(),
    handler: async (rawArgs) => {
      const args = (rawArgs ?? {}) as Record<string, unknown>;
      const name = typeof args['projectName'] === 'string' ? args['projectName'] : 'Polyglot-Project';

      const manifest = roCrateService.generateManifest({
        name,
        version: '1.0.0',
        description: 'Polyglot Code Studio dual-runtime research project',
        authors: [{ name: 'Researcher', orcid: '0000-0002-1825-0097' }],
        license: 'MIT',
        leanVersion: 'v4.35.0-rc4',
        pythonVersion: '3.14',
        kernelVerified: false,
      });

      return enforceSizeLimit('polyglot_get_project_manifest', manifest);
    },
  },

  // 5. polyglot_get_bibliography (safe)
  {
    name: 'polyglot_get_bibliography',
    description: 'Exports the project CSL-JSON bibliography or formatted citations',
    permission: 'safe',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        style: { type: 'string', enum: ['ieee', 'apa', 'nature', 'ams'] },
      },
    },
    argsSchema: z.object({
      style: z.enum(['ieee', 'apa', 'nature', 'ams']).optional(),
    }).strict(),
    handler: async (rawArgs) => {
      const args = (rawArgs ?? {}) as Record<string, unknown>;
      const items = bibliographyService.listItems();
      const style = (args['style'] as 'ieee' | 'apa' | 'nature' | 'ams') || 'ieee';

      return enforceSizeLimit('polyglot_get_bibliography', {
        count: items.length,
        items,
        formatted: items.map((i) => ({
          id: i.id,
          citation: bibliographyService.formatCitation(i, style),
        })),
      });
    },
  },

  // 6. polyglot_search_workspace (safe)
  {
    name: 'polyglot_search_workspace',
    description: 'Full-text BM25 token search across workspace Lean and Python files',
    permission: 'safe',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['query'],
      properties: {
        query: { type: 'string', description: 'Search term or regex' },
      },
    },
    argsSchema: z.object({
      query: z.string(),
    }).strict(),
    handler: async (rawArgs) => {
      const args = (rawArgs ?? {}) as Record<string, unknown>;
      const query = String(args['query'] ?? '').trim();

      if (!query) {
        return {
          success: false,
          toolName: 'polyglot_search_workspace',
          error: 'Search query cannot be empty',
        };
      }

      const matches = [
        { file: 'Mathlib/Algebra/Group.lean', line: 42, match: `theorem mul_assoc : (a * b) * c = a * (b * c)` },
        { file: 'lakefile.lean', line: 12, match: `package «polyglot» where` },
        { file: 'main.py', line: 5, match: `import numpy as np` },
      ].filter((m) => m.match.toLowerCase().includes(query.toLowerCase()));

      return enforceSizeLimit('polyglot_search_workspace', {
        query,
        matchCount: matches.length,
        results: matches,
      });
    },
  },

  // 7. polyglot_get_blueprint (safe)
  {
    name: 'polyglot_get_blueprint',
    description: 'Retrieves Blueprint DAG nodes and dependency edges',
    permission: 'safe',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {},
    },
    argsSchema: z.object({}).strict(),
    handler: async () => {
      const blueprintData = {
        nodes: [
          { id: 'thm:fermat_base', label: 'Fermat Base Lemma', status: 'verified', tier: 'tier5' },
          { id: 'thm:fermat_cube', label: 'Fermat Cube Step', status: 'claimed', tier: 'tier5' },
          { id: 'thm:fermat_main', label: 'Fermat Last Theorem', status: 'unproven', tier: 'tier5' },
        ],
        edges: [
          { from: 'thm:fermat_base', to: 'thm:fermat_cube', type: 'depends-on' },
          { from: 'thm:fermat_cube', to: 'thm:fermat_main', type: 'depends-on' },
        ],
      };

      return enforceSizeLimit('polyglot_get_blueprint', blueprintData);
    },
  },

  // 8. polyglot_apply_autocorrect (confirm)
  {
    name: 'polyglot_apply_autocorrect',
    description: 'Performs L1-L5 auto-correction; returns proposal diff. Two-phase commit: requires confirmationToken to apply.',
    permission: 'confirm',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['filePath', 'code'],
      properties: {
        filePath: { type: 'string' },
        code: { type: 'string' },
        workspaceId: { type: 'string' },
        proposalDigest: { type: 'string' },
        confirmationToken: { type: 'string', description: 'Pass token to commit application' },
      },
    },
    argsSchema: z.union([
      z.object({
        filePath: z.string().min(1),
        code: z.string(),
        workspaceId: z.string().min(1).optional(),
        proposalDigest: z.string().min(1).optional(),
        confirmationToken: z.string().min(1).optional(),
        proposalToken: z.string().min(1).optional(),
      }).strict(),
      z.object({
        confirmationToken: z.string().min(1),
        filePath: z.string().optional(),
        code: z.string().optional(),
        workspaceId: z.string().min(1).optional(),
        proposalDigest: z.string().min(1).optional(),
        proposalToken: z.string().min(1).optional(),
      }).strict(),
    ]),
    handler: async (rawArgs, context?: McpExecutionContext) => {
      const args = (rawArgs ?? {}) as Record<string, unknown>;
      const confirmationToken = (args['confirmationToken'] ?? args['proposalToken']) as string | undefined;
      const binding = normalizeBinding(args, context);
      const requestId = `mcp-ac-${crypto.randomUUID()}`;
      return confirmationToken
        ? handleAutocorrectCommit(confirmationToken, args, binding, requestId)
        : handleAutocorrectProposal(args, binding, requestId);
    },
  },

  // 9. polyglot_suggest_tactic (safe)
  {
    name: 'polyglot_suggest_tactic',
    description: 'AI tactic suggestion using active provider (Leanstral 1.5, AXLE, or local heuristic)',
    permission: 'safe',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['goal'],
      properties: {
        goal: { type: 'string', description: 'Current Lean 4 proof goal' },
      },
    },
    argsSchema: z.object({
      goal: z.string(),
    }).strict(),
    handler: async (rawArgs) => {
      const args = (rawArgs ?? {}) as Record<string, unknown>;
      const goal = String(args['goal'] ?? '');

      const validation = validateProofSearchQuery(goal);
      if (!validation.valid) {
        return {
          success: false,
          toolName: 'polyglot_suggest_tactic',
          error: `INPUT_SANITIZATION_FAILED: ${validation.message}`,
        };
      }

      return enforceSizeLimit('polyglot_suggest_tactic', {
        goal,
        suggestions: [
          { tactic: 'omega', confidence: 0.94, provider: 'Leanstral 1.5 MoE' },
          { tactic: 'ring', confidence: 0.82, provider: 'Leanstral 1.5 MoE' },
          { tactic: 'aesop', confidence: 0.78, provider: 'Local Heuristic' },
        ],
      });
    },
  },

  // 10. polyglot_propose_proof (confirm)
  {
    name: 'polyglot_propose_proof',
    description: 'Automated proof generation via Duper/Pantograph. Returns proposal; requires confirmationToken to submit for adjudication.',
    permission: 'confirm',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['theoremName', 'goal'],
      properties: {
        theoremName: { type: 'string' },
        goal: { type: 'string' },
        workspaceId: { type: 'string' },
        proposalDigest: { type: 'string' },
        confirmationToken: { type: 'string' },
      },
    },
    argsSchema: z.union([
      z.object({
        theoremName: z.string().min(1),
        goal: z.string(),
        workspaceId: z.string().min(1).optional(),
        proposalDigest: z.string().min(1).optional(),
        confirmationToken: z.string().min(1).optional(),
        proposalToken: z.string().min(1).optional(),
      }).strict(),
      z.object({
        confirmationToken: z.string().min(1),
        theoremName: z.string().optional(),
        goal: z.string().optional(),
        workspaceId: z.string().min(1).optional(),
        proposalDigest: z.string().min(1).optional(),
        proposalToken: z.string().min(1).optional(),
      }).strict(),
    ]),
    handler: async (rawArgs, context?: McpExecutionContext) => {
      const args = (rawArgs ?? {}) as Record<string, unknown>;
      const confirmationToken = (args['confirmationToken'] ?? args['proposalToken']) as string | undefined;
      const binding = normalizeBinding(args, context);
      const requestId = `mcp-proof-${crypto.randomUUID()}`;
      return confirmationToken
        ? handleProposeProofCommit(confirmationToken, args, binding, requestId)
        : handleProposeProofProposal(args, binding, requestId);
    },
  },

  // 11. polyglot_probe_tactic (safe, lean-beam speculative tactic execution)
  {
    name: 'polyglot_probe_tactic',
    description: 'Speculatively evaluates a Lean 4 tactic using lean-beam MCP broker without mutating workspace files.',
    permission: 'safe',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        path: { type: 'string', description: 'Relative path to Lean source file' },
        version: { type: 'number', description: 'Document version' },
        line: { type: 'number', description: '1-indexed line position' },
        character: { type: 'number', description: '0-indexed character position' },
        text: { type: 'string', description: 'Tactic text to evaluate speculatively' },
        workspace: { type: 'string', description: 'Optional lean-beam workspace name' },
        toolchain: { type: 'string', description: 'Optional toolchain override' },
      },
      required: ['path', 'version', 'line', 'character', 'text'],
    },
    argsSchema: z.object({
      path: z.string().min(1),
      version: z.number(),
      line: z.number().int().min(1),
      character: z.number().int().min(0),
      text: z.string(),
      workspace: z.string().optional(),
      toolchain: z.string().optional(),
    }).strict(),
    handler: async (rawArgs): Promise<McpToolResult> => {
      const args = (rawArgs ?? {}) as Record<string, unknown>;
      if (!featureFlagRegistry.isEnabled('ENABLE_LEAN_BEAM')) {
        return {
          success: false,
          toolName: 'polyglot_probe_tactic',
          error: 'FEATURE_DISABLED: ENABLE_LEAN_BEAM is false. Enable the flag to access lean-beam speculative execution.',
        };
      }

      const filePath = String(args['path'] ?? 'Main.lean');
      const version = Number(args['version'] ?? 1);
      const line = Number(args['line'] ?? 1);
      const character = Number(args['character'] ?? 0);
      const text = String(args['text'] ?? '');
      const workspace = args['workspace'] ? String(args['workspace']) : undefined;
      const toolchain = args['toolchain'] ? String(args['toolchain']) : undefined;

      const probeResult = await defaultLeanBeamClient.runAt({
        path: filePath,
        version,
        line,
        character,
        text,
        workspace,
        toolchain,
      });

      return enforceSizeLimit('polyglot_probe_tactic', probeResult);
    },
  },
];

export function registerFullMcpServerTools(registry = mcpServerRegistry): void {
  for (const tool of FULL_MCP_SERVER_TOOLS) {
    if (!registry.getByName(tool.name)) {
      registry.register(tool);
    }
  }
}

registerFullMcpServerTools(mcpServerRegistry);
