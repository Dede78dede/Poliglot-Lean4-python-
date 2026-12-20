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
3. Enforce fail-closed migration via `shared/collaboration/hash-migration.ts`: repeated 8-hex FNV digests and unverified historical seals are quarantined as `legacy_unverified` and never promoted to `kernel_verified`.

## Consequences
- Cryptographic digest checks pass full NIST FIPS 180-4 test vectors (Suite 202) and avalanche/boundary fuzzing.
- Modifying even one byte invalidates both content digest and attached kernel certificate.
