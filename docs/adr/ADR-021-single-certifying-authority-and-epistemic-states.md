# ADR-021: Single Certifying Authority and Epistemic Blueprint States

- **Status**: Accepted
- **Date**: 2026-12-18
- **Spec Reference**: `PCS-ENG-SPEC-5S-2026-12-14-001` (§4.1, §11.4, S2.4, S2.5)
- **Deciders**: Verification Architect, Epistemic Lead

## Context
Single-engine runs, static Blueprint extractors, seed fixtures, and heuristic Python witnesses previously had pathways that could emit `verified: true` or attach synthetic `kernelCertificate` payloads. In addition, `/api/v1/lean/execute` risked conflating snippet compilation with formal certification.

## Decision
1. Designate `server/src/services/verification/hybrid-adjudicator.ts` as the **sole certifying authority** authorized to emit `verified: true`, `SEAL_KERNEL_VERIFIED_TIER5`, or `KernelVerificationCertificate`.
2. Partition `/api/v1/lean/execute` as strictly single-engine non-certifying (`verified: false`) and mandate `/api/v1/lean/consensus` for dual-engine certification requiring comparability digests, server provenance nonces (anti-replay), transitive axiom audits (rejecting `sorryAx`, treating missing audits as `not_run`), and strict goal closure.
3. Enforce lexical preflight (`shared/verification/lean-lexical-preflight.ts`) blocking `sorry`/`admit` before Kimina/Lake dispatch while exempting comments and string literals.
4. Enforce via TypeScript AST check (`scripts/check-epistemic-authority.ts`).

## Consequences
- Zero synthetic certificates in Blueprint extraction, Python witnesses, or seed fixtures.
- Simulated or degraded executions always settle as `unconfirmed` with `verified: false`.
