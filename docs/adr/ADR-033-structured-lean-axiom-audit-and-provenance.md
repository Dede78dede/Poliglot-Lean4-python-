# ADR-033: Structured Lean Axiom Audit Protocol, Immutable Runtime Identity, and Anti-Replay Provenance

- **Status:** Accepted (Sprint 1 Consolidation — `PCS-CONSOLIDATION-SPEC-5S-2026-12-22-001`)
- **Date:** 2026-12-22
- **Requirements Covered:** `EPI-01`, `EPI-02`, `EPI-03`, `EPI-04`, `EPI-05`
- **Related ADRs:** ADR-020 (SHA-256 canonicalization), ADR-032 (Release gate semantics & evidence provenance)

## Context

Prior to Sprint 1 consolidation, three epistemic hardening gaps remained in the Lean certification pipeline:

1. **Textual stdout/stderr axiom scraping (`EPI-01`):** `buildAxiomAuditEnvelope()` relied on regex matches of `depends on axioms: [...]` inside raw build logs, without proving that every requested target declaration was audited exactly once or isolating the audit channel from untrusted project output.
2. **Client-supplied or synthetic image digests (`EPI-04`):** `LeanProjectRunner`, `kimina-response-parser.ts`, and `consensus-orchestrator.ts` fell back to client-supplied request digests or synthetic placeholders (`${engine}-server-v1`) when authenticating execution provenance.
3. **URL-only multi-instance anti-replay guard (`EPI-05`):** Setting `POLYGLOT_MULTI_INSTANCE=true` with a non-empty `POLYGLOT_ATOMIC_NONCE_STORE_URL` allowed startup even when the runtime only mounted the in-memory `SingleInstanceAtomicReplayStore`.

## Decision

### 1. Structured Per-Target Axiom Audit Protocol (`polyglot.axiom-audit.v2`)

- `server/src/runners/lean-runner-daemon.ts` upgrades `AXIOM_AUDIT_SCHEMA_VERSION` to `polyglot.axiom-audit.v2` and introduces `buildIsolatedAxiomAuditEnvelope()`.
- Every envelope records `source` (`'isolated_kernel_channel' | 'structured_kernel_output' | 'unreported'`), `status` (`'reported' | 'not_reported' | 'incomplete'`), `expectedTargets`, `auditedTargets`, `missingTargets`, `duplicateTargets`, per-target `targetRecords`, and optional binding fields (`requestId`, `sourceDigest`, `manifestDigest`, `toolchain`, `runnerImageDigest`), all covered by `computeAxiomAuditDigest()`.
- When `expectedTargets` are specified on `POST /build`, the daemon **refuses** to parse raw `stdout`/`stderr` if `result.isolatedAxiomAudit` is absent, emitting `source: 'unreported'` / `status: 'not_reported'`.
- `LeanProjectRunner.toEngineEvidence()` verifies the envelope digest, rejects mismatched binding fields (`AXIOM_AUDIT_REQUEST_MISMATCH`, `AXIOM_AUDIT_SOURCE_MISMATCH`, `AXIOM_AUDIT_MANIFEST_MISMATCH`, `AXIOM_AUDIT_TOOLCHAIN_MISMATCH`, `AXIOM_AUDIT_RUNNER_IMAGE_MISMATCH`), rejects missing/duplicate targets (`AXIOM_AUDIT_INCOMPLETE`), and refuses flat/stdout fallback whenever `req.targetIds` is non-empty (`AXIOM_AUDIT_UNTRUSTED_CHANNEL`).
- `adjudicator-comparability.ts` (`auditAxiomsCore`) explicitly requires `status === 'passed'`, unconditionally forbids `sorryAx`, rejects zero expected targets (`AXIOM_AUDIT_ZERO_TARGETS`), and rejects missing or duplicate targets.

### 2. Server-Side Immutable Runtime Identity

- `server/src/services/verification/server-provenance.ts` defines `isImmutableImageDigest()`, requiring `@sha256:<64-hex>` and rejecting mutable tags, empty strings, all-zero digests, pseudo-SHA repeats, and synthetic labels (`kimina-live`, `kimina-server-v1`, `lake-server-v1`, `lake-runner-live`, `unknown-image`, `simulator`).
- `kimina-response-parser.ts` and `lean-project-runner.ts` never treat client `req.environment.*ImageDigest` fields as truth; conflicts between runner-reported digests and server env (`KIMINA_SERVER_IMAGE` / `LEAN_RUNNER_IMAGE_DIGEST`) downgrade evidence to `inconclusive`.
- `consensus-orchestrator.ts` removes the `${engine}-server-v1` fallback, refuses to sign provenance for `simulated`, `unavailable`, or `inconclusive` outcomes, and requires valid immutable digests in production.
- `adjudicator-comparability.ts` enforces `isImmutableImageDigest()` for both engines in production, checks `manifestDigest` parity even when omitted from the request envelope, and rejects duplicate `targetIds`.

### 3. Fail-Closed Anti-Replay & Multi-Instance Constraint

- `server-provenance.ts` defines `AtomicReplayStore` with `registerSharedAtomicReplayStore()`, `clearSharedAtomicReplayStore()`, and `hasConnectedSharedAtomicReplayStore()`.
- `serverReplayStore` delegates to the registered shared adapter when present and falls back to `SingleInstanceAtomicReplayStore` only in single-instance mode.
- In production, `resolveServerProvenanceKeyRing()` rejects `POLYGLOT_MULTI_INSTANCE=true` unless **both** `POLYGLOT_ATOMIC_NONCE_STORE_URL` is configured **and** a live connected `AtomicReplayStore` adapter is registered.

## Threat Model & Residual Risk

- **Prevented:** Stdout axiom spoofing, partial multi-theorem audits, tampered envelopes, cross-request/cross-source replay, synthetic/client-controlled image digests, mutable container tags in production, and split-brain multi-instance nonce reuse without a real shared store.
- **Residual Risk (tracked for Sprint 5 / G2):** Live Docker execution against pinned `@sha256:<64-hex>` Kimina and Lean runner images emitting `isolatedAxiomAudit` directly from a real Lean kernel plugin remains `BLOCKED` in this container (no Docker/Elan/Kimina runtime). A production distributed Redis `SET NX PX` adapter is not yet shipped; deployments remain strictly single-instance until connected and tested.
