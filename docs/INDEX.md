# Polyglot Code Studio — Architectural Documentation Index

**Milestone**: `2.3.0-rc` Release Candidate (`HOLD`, post-CI #29 remediation verified `2026-12-26`, ready for parallel review, SonarCloud `EXCLUDED`)  
**System Architecture**: Dual-Runtime IDE & Formal Verification Studio (Python 3.14 + Lean 4)

---

## 1. Core Architecture Decisions (ADRs)

| ADR | Title | Status | Scope |
| :--- | :--- | :---: | :--- |
| **[ADR-0001](adr/ADR-0001-pyodide-python-runtime.md)** | Pyodide In-Browser Python Runtime | Accepted | Client-side Python execution |
| **[ADR-0002](adr/ADR-0002-kimina-lean-server.md)** | Kimina Lean 4 Server Subsystem | Accepted | Lean 4 language server daemon |
| **[ADR-0003](adr/ADR-0003-five-tier-memory-architecture.md)** | Five-Tier Memory Hierarchy | Accepted | Context caching and session state |
| **[ADR-0014](architecture/verification-formula.md)** | Verification Formula Canonicalization | Accepted | 5-term verification formula |
| **[ADR-0015](architecture/epistemic-authority.md)** | Epistemic Authority Isolation | Accepted | Single certifying authority |
| **[ADR-0016](adr/ADR-016-phase-15-scope.md)** | Phase 15 Scope & Activation Waves | Accepted | Roadmap from 172 to 200 suites |
| **[ADR-0017](adr/ADR-017-bundle-budget-revision.md)** | Bundle Budget Revision for Phase 15 | Accepted | O1–O3 bundle budget limits |
| **[ADR-0018](adr/ADR-018-removal-of-client-seal-path.md)** | Removal of Client Seal Path | Accepted | Total excision of certifyWithKernel |
| **[ADR-0019](adr/ADR-019-feature-flag-ttl-policy.md)** | Feature Flag TTL & Retirement Policy | Accepted | 180-day maximum TTL and mandatory metadata |
| **[ADR-020](adr/ADR-020-sha256-canonicalization-and-digest-migration.md)** | Synchronous SHA-256 Canonicalization & Migration | Accepted | FIPS 180-4 SHA-256 + `legacy_unverified` quarantine |
| **[ADR-021](adr/ADR-021-single-certifying-authority-and-epistemic-states.md)** | Single Certifying Authority & Epistemic States | Accepted | Sole certifier `hybrid-adjudicator.ts` + preflight |
| **[ADR-022](adr/ADR-022-tenant-bound-identity-and-token-model.md)** | Tenant-Bound Identity & Stream Tickets | Accepted | Single-tenant binding + `pgtk.*` stream tickets |
| **[ADR-023](adr/ADR-023-async-persistence-ports-and-postgres-rls.md)** | Async Persistence Ports & PostgreSQL RLS | Accepted | Memory / SQLite WAL / Postgres RLS parity |
| **[ADR-024](adr/ADR-024-workspace-and-ledger-durable-persistence.md)** | Durable Workspace & Hash-Chained Ledger | Accepted | Optimistic concurrency + lease TTL recovery |
| **[ADR-025](adr/ADR-025-mcp-client-server-boundary-and-confirmations.md)** | MCP 2026-07-28 Server-Only Boundary | Accepted | Origin validation + single-use confirmations |
| **[ADR-026](adr/ADR-026-route-manifest-reachability-and-module-load-gates.md)** | Route Manifest, UI Reachability & Module Smoke | Accepted | Suites 201, 203, and 204 enforcement |
| **[ADR-0027](adr/ADR-0027-leancert-authority-model.md)** | LeanCert Certified Numerical Authority | Accepted | Numerical interval verification |
| **[ADR-0031](adr/ADR-0031-cross-layer-automation.md)** | Cross-Layer Pre-Check Automation | Accepted | FEMEV pre-check before proof |
| **[ADR-032](adr/ADR-032-release-gate-semantics-and-evidence-provenance.md)** | Release Gate Semantics & Evidence Provenance | Accepted | G0–G5 gates, `NEG-024`, honest RC hold rules |
| **[ADR-033](adr/ADR-033-structured-lean-axiom-audit-and-provenance.md)** | Structured Lean Axiom Audit & Provenance | Accepted | `isolated_kernel_channel` envelope, correlation, provenance |
| **[ADR-034](adr/ADR-034-mcp-proposal-transaction-lifecycle.md)** | MCP Proposal Transaction Lifecycle | Accepted | Workspace-bound atomic patch, rollback, single-instance store |

---

## 2. Architecture Specifications (`docs/architecture/`)

- **[Codebase Map](architecture/codebase-map.md)**: Honest classification of live vs dormant paths, epistemic authority, and layout.
- **[Architectural Status Matrix](architecture/status.md)**: Consolidation Spec v1.0.0 Sprints 1–5, earlier Sprints 1–5 & A–D, and epistemic invariants.
- **[Feature Flags](architecture/feature-flags.md)**: Governance, fail-closed behavior, `50` active flags + `14` archived module entries.
- **[CI/CD & Supply Chain](architecture/ci-cd.md)**: Pipeline security, exact dependency pinning, and `--ignore-scripts`.
- **[Fallback Contracts](architecture/fallback-contracts.md)**: 4-tier degradation strategy and RFC 9457 error mappings.
- **[MCP Architecture](mcp-architecture.md)**: Model Context Protocol client-server integration.
- **[Memory Architecture](memory-architecture.md)**: Virtual file system, session caches, and persistence.
- **[Design System](design-system/index.md)**: Design system token specifications, typography, and color scales.

---

## 3. Operations and Reference

- **[Limitations](limitations.md)**: Known constraints and operational boundaries (including container sandbox scope).
- **[Deployment](deployment-self-hosted.md)**: Containerized and standalone deployment guides.
- **[Tech Debt Dashboard](tech-debt-dashboard.md)**: Live `audit:full` ratchet metrics (`2026-12-26T10:22:15Z`, `552` TS files / `98025` LOC, `244` test files, `M:64 A:60`, `CC>25=0`, `nonNull=0`, `fatRoutes=0`, `fatHooks=0`, `L3/L4/L6/L7 PASS`, `L5 SKIPPED-ENV`), `50` active flags (`0` expired), and fresh **`41/41` shard** V8 coverage (branches **`90.51%`**, `16212/17910`, **`+93` margin**, CI rerun required on final SHA).
- **[End-of-Development Declaration (`2026-12-24`)](../reports/end-of-development-declaration-2026-12-24.md)**: Formal closure of local `2.3.0-rc` scope, Wave 1 Ruff/Consensus/CI prep, 15-batch Fase B refactoring (Waves 1–3, 49 hotspots), post-CI #29 `2026-12-26` addendum, known limits, and remaining roadmap (`Fase A`–`C`).
- **[Final Compiled Health & PEP Report](../reports/final-compiled-health-and-pep-report-2026-12-23.md)**: Complete `2026-12-23` compilation of health tests, PEP compliance, P0 remediation outcomes, `audit:fast` scorecard, and `2.3.0-rc` `HOLD` / `SonarCloud EXCLUDED` posture.
- **[Final Closure Dossier](../reports/release-readiness-closure-final-dossier.md)**: Verified `2.3.0-rc` matrix, limits, exclusions (SonarCloud), and unrun checks.
- **[GA Readiness Checklist](../reports/release-2.3.0-ga-checklist.md)**: Live `G0`–`G5` + `W4` external gate checklist (updated `2026-12-26` post-CI #29).
- **[CI & Lockfile Remediation Runbook](../reports/ci-and-lockfile-remediation-runbook.md)**: Clean `linux-x64` `package-lock.json` regeneration + exact `@playwright/test` pin and GitHub Actions promotion flow.
- **[QA External Testing, Audit & Debug Handover](../reports/qa-external-testing-audit-debug-handover.md)**: Operational playbook for all external tests, scans, audits, and troubleshooting blocked/deferred in the container.
- **[Parallel Review Team Handover (Post-CI #29, Ready for Review)](../reports/parallel-review-team-handover-2026-12-25.md)**: Complete Fasi 0–4 + Post-CI #29 (`EADDRINUSE` fix, CI diagnostics, `90.51%` branches) summary, security/RLS/MCP/collab/CI review checklist, Fasi 4–6 playbook, return-report template, and ready-to-send dispatch brief.
- **[Phase 15 Sign-Off](../reports/phase-15-activation-signoff.md)**: Release candidate verification matrix and gate disposition.
