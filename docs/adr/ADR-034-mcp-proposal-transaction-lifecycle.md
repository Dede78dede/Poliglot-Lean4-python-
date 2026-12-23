# ADR-034: MCP Proposal Transaction Lifecycle & Kernel Consensus Boundary

- **Status**: Accepted
- **Date**: 2026-12-22
- **Spec Reference**: `PCS-CONSOLIDATION-SPEC-5S-2026-12-22-001` (`MCP-01`–`MCP-03`)
- **Deciders**: Platform Engineering, Verification Architect, Security Lead

## Context
Earlier implementations of `polyglot_apply_autocorrect` returned `committed: true` with a hardcoded demo diff without mutating any file or ledger entry, while `polyglot_propose_proof` invoked the synchronous non-certifying `hybridAdjudicator.adjudicate()` helper rather than the real dual-engine `ConsensusExecutionOrchestrator.executeConsensus()`.

## Decision
1. **Atomic workspace-bound autocorrect (`polyglot_apply_autocorrect`)**:
   - Proposals read the target file under strict containment (`path.relative` + `realpathSync` symlink checks).
   - Patches and unified diffs are deterministically computed from real content (`L1_NORMALIZE_EOL`, `L1_TRIM_TRAILING_WHITESPACE`, `L2_IMPORT_SPLIT_AND_SORT`, `L1_TRAILING_NEWLINE`).
   - Single-use confirmation tokens bind `(tenantId, principalId, workspaceId, target, initialContentDigest, proposalDigest, toolName, expiresAt)`.
   - Commit verifies optimistic concurrency (`sha256(current) === initialContentDigest`), writes atomically (`tmp` + `renameSync`, mode `0o600`), appends a ledger entry via `McpWorkspaceRuntime.appendLedgerEntry`, and rolls back on ledger failure.
   - When no workspace root is mounted, commit fails closed with `WORKSPACE_NOT_BOUND` and `committed: false` (never claiming a mutation occurred). `certified` is always `false`.
2. **Honest proof proposal & consensus delegation (`polyglot_propose_proof`)**:
   - Clearly labels `stage` (`proof_suggestion` | `proof_candidate` | `kernel_consensus`) and `method` (`heuristic_local` | `lean_beam_speculative`).
   - Confirmation delegates strictly to `ConsensusExecutionOrchestrator.executeConsensus()` when mounted; when absent, returns `status: 'adjudicating'`, `committed: false`, `certified: false`, `kernelSeal: null`.
   - `hybrid-adjudicator.ts` remains the sole authority capable of emitting `verified: true` and `SEAL_KERNEL_VERIFIED_TIER5`.
3. **Single-instance boundary**:
   - `activeProposals` is an in-process `Map`. Horizontal multi-replica scaling remains `BLOCKED` until a shared atomic proposal store is wired.

## Consequences
- Zero synthetic diffs, false `committed: true` responses, or synchronous bypasses of dual-engine consensus remain in server MCP tools.
- Live dual-engine proof certification from MCP stays `BLOCKED` in environments lacking Docker/Kimina/Lean containers.
