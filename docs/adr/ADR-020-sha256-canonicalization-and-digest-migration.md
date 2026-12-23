# ADR-020: Synchronous SHA-256 Canonicalization and Legacy Digest Migration

- **Status**: Accepted
- **Date**: 2026-12-18
- **Spec Reference**: `PCS-ENG-SPEC-5S-2026-12-14-001` (§11.4, S2.1, S2.2)
- **Deciders**: Security Lead, Verification Architect, Platform Engineering

## Context
Historically, Blueprint nodes and workspace ledgers used truncated FNV pseudo-SHA strings (repeating 8-hex patterns) or non-canonical JSON serialization for digest comparison. Browser components also lacked a synchronous SHA-256 primitive (`crypto.subtle` is async only), encouraging fallback hashing that failed cross-runtime parity and tamper-evidence invariants.

## Decision
1. Adopt pure-TypeScript synchronous FIPS 180-4 SHA-256 in `shared/crypto/sha256.ts` (`computeContentHash`), returning canonical lowercase `sha256-<64-hex>` digests identically across Node.js and browser bundles.
2. Version canonicalization rules (`canonicalizationVersion: 'v2'`) across snippets, project file trees (locale-independent POSIX sorting and path-traversal rejection), manifests, and hash-chained ledger entries with explicit domain separation.
3. Enforce fail-closed migration via `shared/collaboration/hash-migration.ts`: repeated 8-hex FNV digests, digest mismatches, malformed records, and unverified historical seals (`LEAN4_KERNEL_SEAL_*`) are quarantined as `legacy_unverified` (preserving `assumption` on `axiom` nodes) and never promoted to `kernel_verified`.

## Sprint 2 Consolidation — Runtime Enforcement (`PCS-CONSOLIDATION-SPEC-5S-2026-12-22-001`)
1. **Mandatory read/hydrate/restore call sites:** `migrateWorkspaceHashesToV2()` is invoked automatically across `InMemoryPersistenceStore` (`getWorkspace`, `listWorkspaces`), `SqlitePersistenceStore.hydrateWorkspaceRow()`, `PostgresPersistenceStore.hydrateWorkspace()`, `WorkspaceStore` (fixture seeding, sync and async reads), and `WorkspaceArchiveService.restoreWorkspace()` (staging migration of `blueprint/dag.json` before exposing restored files).
2. **Audit-grade quarantine records:** Every quarantined node retains `workspaceId`, `tenantId`, `previousHash`, `migratedHash`, `previousStatus`, `resultingStatus`, `reason`, `migratedAt`, `migrationVersion: 'v2'`, `certificateRemoved`, and the full `rawRecord`.
3. **Non-destructive ledger boundary:** Historical ledger entries are never rewritten. `migrateWorkspaceLedgerToV2()` appends an explicit `ledger_migration_boundary` entry containing `previousAlgorithm`, `newAlgorithm`, `previousChainDigest`, `previousEntryCount`, `previousChainValid`, and `corruptedSeqs`. `WorkspaceLedgerService.verifyChain()` recognizes the boundary and validates post-boundary v2 entries strictly.
4. **Strict idempotency:** Re-running migration on an already migrated workspace returns `idempotentNoOp: true` without mutating `updatedAt`, duplicating quarantine entries, or appending redundant boundaries.

## Consequences
- Cryptographic digest checks pass full NIST FIPS 180-4 test vectors (Suite 202) and avalanche/boundary fuzzing.
- Modifying even one byte invalidates both content digest and attached kernel certificate.
- Legacy data cannot bypass quarantine via SQLite, PostgreSQL, fixture seeding, or archive restore.
