# Polyglot Code Studio — Architectural Documentation Index

**Milestone**: Phase 15 (`2.3.0-rc` Release Candidate)  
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
| **[ADR-0027](adr/ADR-0027-leancert-authority-model.md)** | LeanCert Certified Numerical Authority | Accepted | Numerical interval verification |
| **[ADR-0031](adr/ADR-0031-cross-layer-automation.md)** | Cross-Layer Pre-Check Automation | Accepted | FEMEV pre-check before proof |

---

## 2. Architecture Specifications (`docs/architecture/`)

- **[Codebase Map](architecture/codebase-map.md)**: Honest classification of live vs dormant paths, epistemic authority, and layout.
- **[Feature Flags](architecture/feature-flags.md)**: Governance, fail-closed behavior, and 62-flag inventory.
- **[CI/CD & Supply Chain](architecture/ci-cd.md)**: Pipeline security, exact dependency pinning, and `--ignore-scripts`.
- **[Fallback Contracts](architecture/fallback-contracts.md)**: 4-tier degradation strategy and RFC 9457 error mappings.
- **[MCP Architecture](mcp-architecture.md)**: Model Context Protocol client-server integration.
- **[Memory Architecture](memory-architecture.md)**: Virtual file system, session caches, and persistence.
- **[Design System](design-system/index.md)**: Design system token specifications, typography, and color scales.

---

## 3. Operations and Reference

- **[Limitations](limitations.md)**: Known constraints and operational boundaries (including container sandbox scope).
- **[Deployment](deployment-self-hosted.md)**: Containerized and standalone deployment guides.
- **[Tech Debt Dashboard](tech-debt-dashboard.md)**: Active debt metrics, V8 >= 90% coverage, and remediation status.
- **[Phase 15 Sign-Off](../reports/phase-15-activation-signoff.md)**: Release candidate verification matrix and gate disposition.
