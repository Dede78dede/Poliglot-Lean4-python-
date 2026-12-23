# ADR-024: Durable Workspace, Lease Concurrency, and Hash-Chained Ledger Persistence

- **Status**: Accepted
- **Date**: 2026-12-18
- **Spec Reference**: `PCS-ENG-SPEC-5S-2026-12-14-001` (§11.4, S3.4, S2.6)
- **Deciders**: Collaboration Lead, Backend Architect

## Context
Storing collaborative workspaces, node claims, and verification ledgers exclusively in process memory caused state loss across restarts and permitted conflicting concurrent edits.

## Decision
1. Persist normalized workspaces (`workspaces`, `blueprint_nodes`, `node_claims`, `blueprint_edges`, `workspace_roadmap`, `workspace_collaborators`, `workspace_ledger`, `collab_snapshots`) through `PersistenceStore` with optimistic concurrency (`expectedVersion` -> `409 WORKSPACE_VERSION_CONFLICT`).
2. Reconcile expired lease claims on initialization and query without revoking completed `kernel_verified` nodes.
3. Enforce authoritative `req.principal.userId` attribution for ledger entries and append monotonic SHA-256 hash-chained records verified by `WorkspaceLedgerService.verifyChain()`.

## Consequences
- Node claims, leases, Yjs CRDT snapshots, and tamper-evident ledger chains survive clean restarts and SQLite binary backup/restore workflows.

## Sprint 3 Consolidation Hardening (`PCS-CONSOLIDATION-SPEC-5S-2026-12-22-001`)
- `HocuspocusServer.hydrateRoomAsync()` performs DB-first, single-flight room hydration before WebSocket upgrade (`attachUpgradeHandler()` returns HTTP `503` if persistence fails or snapshot is corrupt — never silently opening an empty room or stale local file).
- `persistSnapshotAsync()` serializes writes per room via `flushChain` with monotonic versioning, atomic local file writes (`mode: 0o600`), explicit error propagation, metrics (`getPersistenceMetrics()`), and `flushAll()`/`shutdown()` drain support.
- WebSocket Origin validation dynamically reads `CORS_ORIGINS` (stripping trailing slashes and rejecting wildcard `*` in production).
- Single-instance room boundary: distributed multi-replica Yjs pub/sub remains `BLOCKED` until a shared room adapter is wired and tested.

