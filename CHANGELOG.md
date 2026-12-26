# Changelog

All notable changes to Polyglot Code Studio will be documented in this file.

The format is based on [Keep a Changelog 1.1.0](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning 2.0.0](https://semver.org/spec/v2.0.0.html).

## [2.3.0-rc] - Release Candidate

### Post-CI #29 Production Startup Fix, Diagnostics Hardening, Coverage Buffer & Review Handover (`2026-12-26`)
- **Fixed critical production `EADDRINUSE` crash in `dist-server/server.mjs`**: redirected pure axiom-audit helper/type imports in `server/src/services/lean-axiom-audit.ts` and `server/src/services/lean-project-runner.ts` from `../runners/lean-runner-daemon` to `../runners/lean-runner-audit`, eliminating unintended bundling of `isMainEntry()` daemon auto-listen code (`1154.0 KB` → `1135.2 KB`). Added a fail-closed post-build isolation assertion in `scripts/build-server-and-runners.ts`, regression test `tests/unit/server-bundle-isolation.test.ts`, and verified live `NODE_ENV=production` loopback startup (REST auth, WS tickets, negative `401` checks, Yjs CRDT sync/reconnect/reload persistence).
- **Hardened G1/G2 & W4 CI diagnostics** (`.github/workflows/ci.yml`, `scripts/ci-docker-gate.sh`): added `npm run build:runners` before container builds, `df -h`/`free -h` host snapshots, `reports/docker-gate-diagnostics.log`, guaranteed `reports/docker-gate-summary.json` emission on early exits, and `reports/w4-smoke-summary.json` uploaded with `if: always()`.
- **Expanded V8 branch-coverage buffer**: added `tests/unit/branch-buffer-905.test.ts` (zero production edits, zero relaxed thresholds), passing **`41/41` shards** at **Statements `96.32%`, Branches `90.51%` (`16212/17910`, `+93` margin above `90.00%`), Functions `95.42%`, Lines `97.30%`**, and **`12/12` critical security modules `>= 90%`**.
- **Synchronized docs, metadata, flags & docstrings for review dispatch**: verified `metadata.json` / `index.html` / `package.json` (`2.3.0-rc`, `7/7`), Node toolchain (`8/8`), `50/50` active feature-flag parity with `.env.example` and `reports/feature-flag-audit.md` (`14` archived, `0` expired), and updated `CHANGELOG.md`, `docs/architecture/{status,ci-cd,feature-flags}.md`, `docs/INDEX.md`, `docs/tech-debt-dashboard.md`, and `reports/*` against fresh `audit:full` (`2026-12-26T10:22:15Z`: `552` files, `98025` LOC, `244` test files, `C:0 H:0 M:64 A:60`, `L3/L4/L6/L7 PASS`). `package-lock.json` remains strictly read-only (`sha256:2d6140173b7e7354...`), `SonarCloud` remains `EXCLUDED`, and `2.3.0-rc` remains on `HOLD` pending external Fasi 4–6 on one immutable SHA.

### Final Documentation, Metadata, Feature-Flag & Repository Consolidation (`2026-12-23`)
- Re-verified `metadata.json`, `index.html`, and `package.json` (`2.3.0-rc`) alignment, `50/50` active feature-flag parity with `.env.example` and `reports/feature-flag-audit.md` (`14` archived, `0` expired), and clean repository hygiene (`0` stray temp files, `0` prod `TODO`/`FIXME`/`HACK`/`XXX`, `data/tokens.json` empty and gitignored, `package-lock.json` strictly read-only).
- Fixed outdated module paths (`README.md`, `docs/architecture/secrets-management.md`, `docs/architecture/codebase-map.md`), squad owner names (`reports/feature-flag-audit.md`), and stale bundle/coverage/date claims (`docs/limitations.md`, `docs/tech-debt-dashboard.md`, `docs/architecture/status.md`, `docs/architecture/feature-flags.md`, `docs/INDEX.md`, `reports/INDEX.md`, `reports/release-2.3.0-ga-checklist.md`, `reports/release-readiness-closure-final-dossier.md`). Historical Sprint C V8 coverage (`2026-12-21`) is explicitly separated from Consolidation Spec v1.0.0 metrics; `2.3.0-rc` remains on `HOLD` and SonarCloud remains `EXCLUDED`.

### Consolidation Spec v1.0.0 — Epistemic, Migration, Persistence, MCP & Audit Closure (Sprints 1–5, SonarCloud Excluded)
- **Sprint 5 (`REL-01`–`REL-05`)**: Extracted focused helpers (`lean-axiom-audit.ts`, `mcp-autocorrect-fs.ts`, `token-vault-storage.ts`, `workspace-archive-migration.ts`) and split route/comparability handlers (`lean-runner-daemon.ts`, `adjudicator-comparability.ts`) to clear all `npm run audit:fast` ratchet regressions (exit `0`, unchanged baseline: `filesOver650=15`, `fnsOver150=87`, `fnsCcOver25=27`, `emptyCatchBlocks=75`, `nonNullAssertions=30`). Realigned stale test assertions to hardened Sprint 1–4 security invariants, fixed `VerificationRequestV1` shape and `{ cause: err }` lint compliance, added `reports/consolidation-s5-evidence-report.yaml`, and refreshed documentation while keeping `2.3.0-rc` on `HOLD` and `package-lock.json` read-only.
- **Sprint 4 (`MCP-01`–`MCP-03`)**: Upgraded `polyglot_apply_autocorrect` to real workspace-bound atomic writes with optimistic concurrency and ledger rollback, wired `polyglot_propose_proof` strictly to `ConsensusExecutionOrchestrator`, added `ADR-034`, `sprint4-mcp-operational-correctness.test.ts` (`18/18`), and `reports/consolidation-s4-evidence-report.yaml`.
- **Sprint 3 (`PER-01`–`PER-05`)**: Implemented DB-first single-flight Yjs room recovery, serialized per-room flush chains with monotonic versioning, dynamic fail-closed `CORS_ORIGINS`, corrupt `TokenVault` quarantine, and fail-closed `.settings.key` handling; updated `ADR-023`/`ADR-024`, added `sprint3-persistence-and-yjs-recovery.test.ts` (`15/15`) and `reports/consolidation-s3-evidence-report.yaml`.
- **Sprint 2 (`MIG-01`–`MIG-04`)**: Implemented fail-closed `legacy_unverified` quarantine for legacy FNV hashes and unverified synthetic certificates, staging archive migration, and v2 ledger migration boundaries; updated `ADR-020`, added `sprint2-legacy-migration.test.ts` (`13/13`) and `reports/consolidation-s2-evidence-report.yaml`.
- **Sprint 1 (`EPI-01`–`EPI-05`)**: Enforced `isolated_kernel_channel` axiom audit envelope binding, strict Kimina correlation checks, and server-side provenance with `hybrid-adjudicator.ts` as sole certifier; added `ADR-033`, `sprint1-epistemic-integrity.test.ts` (`22/22`), and `reports/consolidation-s1-evidence-report.yaml`.

### Release-Readiness Remaining Gaps, CI Runbooks & Checkpoint Audit (Sprints A–D, SonarCloud Excluded)
- **Sprint D & Checkpoint Audit — Runbooks, Metadata & Docs Reconciliation**: Published `reports/ci-and-lockfile-remediation-runbook.md` (clean Node 22/npm `package-lock.json` regeneration procedure forbidding `--package-lock-only`, GitHub Actions gate execution order, and `2.3.0-rc` → `2.3.0-ga` promotion criteria). Synchronized `README.md`, `docs/architecture/status.md`, `docs/architecture/feature-flags.md` (fixed registry path and `useSyncExternalStore` example), `docs/tech-debt-dashboard.md`, `docs/INDEX.md`, `reports/feature-flag-audit.md`, `reports/release-2.3.0-ga-checklist.md`, `reports/release-readiness-closure-final-dossier.md`, and `reports/INDEX.md`; verified `11/11` Python files have complete docstrings and PEP 484 type hints, and added missing module JSDoc header to `server/src/services/lean-project-runner.ts`.
- **Sprint C — Full Sharded V8 Coverage Certification (`>= 90%`)**: Aligned `tests/integration/frontend-app-views-coverage.test.tsx` with consensus-first Lean verification (`/api/v1/lean/consensus`). Passed all `35/35` coverage shards (`93` test files, `707/707` tests, `505` source files): **Statements `96.15%`, Branches `90.00%`, Functions `94.78%`, Lines `97.17%`**, and **`12/12` critical security modules `>= 90%`**.
- **Sprint B — Bundle Chunk Advisory Tightening**: Split `shared-core` (`121.41 KB` gzip) into `shared-foundation` (`21.74 KB`), `studio-services` (`54.49 KB`), and `studio-shell` (`44.98 KB`) in `vite.config.ts`. Closed `O1 Max Chunk` at **`55.65 KB` gzip** (`<= 100 KB`), `O2 Init Load` **`217.53 KB` gzip** (`<= 220 KB`), `Main Entry` **`5.85 KB`**, `O3 Delta` **`0.01 KB`**, and `Total JS` **`386.89 KB` gzip** (retired legacy `<= 290 KB` advisory).
- **Sprint A — Script Executability & UI Test Signal Cleanup**: Made `scripts/seal-integrity-sweep.sh` directly executable (`0` violations) and eliminated React `act(...)`, suspended resource, and jsdom navigation warnings in `frontend-wave10d-ui-branches.test.tsx` and `frontend-ui-wave6-app-core.test.tsx` (`19/19` tests, `0` warnings).

### Release-Readiness Closure Sprints 1–5 (SonarCloud Excluded)
- **Sprint 5 — Non-Mutating Policy Scripts & Documentation Reconciliation**: Added `scripts/check-node-toolchain.ts` (`check:node-toolchain`), `scripts/check-lockfile.ts` (`check:lockfile`), and `scripts/test-security-lockfile-policy.ts` (`test:security:lockfile-policy`) with zero lockfile mutation (`--package-lock-only` prohibited) and wired all three into `.github/workflows/ci.yml`. Synchronized `docs/architecture/status.md`, `README.md` (`Node >= 22.0.0`, default Lean `v4.35.0-rc4`, 28 pinned prod deps), and `reports/release-2.3.0-ga-checklist.md`. Flagged 130 `package-lock.json` entries missing `resolved`/`integrity` for clean regeneration on an authorized Node 22/npm host before GA.
- **Sprint 4 — Consensus-First Editor Wiring & Replay Gate Hardening**: Wired `useWorkbenchExecution`, `ExecutionStatusPane`, `OutputPane`, and `multiKernelVerifier` to authenticated server-side `POST /api/v1/lean/consensus` (`executeLeanConsensus`) with canonical SHA-256 `sourceDigest` and strict adjudication field verification (`hybrid-adjudicator.ts` remains sole certifier). Hardened CI `lean-external-replay` to emit `reports/lean-external-replay-summary.json` and fail closed when `REQUIRE_LEAN_REPLAY=true`.
- **Sprint 3 — Lean Runner Readiness & Multi-Declaration Axiom Audit**: Hardened `server/src/runners/lean-runner-daemon.ts` and `server/src/services/lean-project-runner.ts` with real bounded `elan run ... lean --stdin` smoke checks, global multi-declaration `buildAxiomAuditEnvelope` SHA-256 verification (closing single-match regex bypass), safe `EPIPE` stdin handling, and rebuilt `docker/lean-runner/server.mjs` and `docker/femev-runner/server.mjs`.
- **Sprint 2 — Split Docker G0 Provenance vs G1/G2 Integration Gates**: Created `scripts/ci-provenance-g0.sh` and rewrote `scripts/ci-docker-gate.sh` to remove placeholder all-zero Kimina digests and static fallback tokens, enforcing fail-closed `KIMINA_SERVER_IMAGE` `@sha256:` digest validation and honest `blocked_*` statuses when infra is unavailable.
- **Sprint 1 — Python QA & W4 Collaboration Auth Fixes**: Cleared all static Ruff/Mypy issues across all 9 active Python files with zero suppressions, removed disallowed `passcode` field from `e2e/collab-w4.spec.mjs` bootstrap flow, upgraded W4 collaboration test to real binary Yjs sync frames across two contexts, and hardened CI diagnostics.

### Consolidation Sprints 1–5 — Hardening, Release Provenance, Express 5, MCP 2026-07-28 & Pyodide v2
- **Sprint 5 — Release Hardening, Provenance, Mutation Testing & Honest `2.3.0-rc` Gate Decision**:
  - Added fail-closed Release Gate & Evidence Provenance Validator (`shared/release/release-gate-validator.ts`) implementing Spec §13 `GateStatus`, `NEG-024`, and GA promotion blocks when `UNAVAILABLE_NO_GIT` or external infra gates (`G0`/`G1`/`G2`/`W4`/`Sonar`) are blocked.
  - Wired isolated differential mutation testing (`scripts/run-mutation-tests.ts`, `scripts/verify-all.ts --mutation-subset`) achieving **10/10 killed (100% mutation score)** across critical crypto, preflight, 5-term verification formula, RBAC, and release-gate guards.
  - Expanded security & reliability E2E verification (`tests/e2e/sprint5-release-hardening.test.ts`: production CI-bypass rejection, RBAC matrix, readiness SLA latency, concurrent SQLite WAL claims, lease expiry recovery, ledger hash-chain verification, and SQLite binary backup/restore) plus unit tests (`tests/unit/sprint5-release-gate.test.ts`).
  - Published Sprint 1–5 ADRs (`ADR-020`–`ADR-026`, `ADR-032`), CycloneDX/SPDX SBOMs, provenance attestation, reconciled `release-2.3.0-ga-checklist.md`, and formal `2.3.0-rc` Hold Release Decision Record (`reports/sprint-5/`).
- **Sprint 4 — HTTP Security Headers, Express 5 Cleanup & Pyodide v2 Cancellation UI**:
  - Added configurable Express 5 + Vite HTTP security header middleware (`server/src/middleware/security-headers.ts`) disabling `X-Powered-By`, enforcing `X-Content-Type-Options: nosniff`, `Referrer-Policy`, and `Permissions-Policy`, with opt-in `COOP: same-origin` / `COEP: credentialless` (`POLYGLOT_ENABLE_CROSS_ORIGIN_ISOLATION=true`), `Content-Security-Policy` (`POLYGLOT_ENABLE_CSP`), `X-Frame-Options`, and `Strict-Transport-Security`.
  - Refactored redundant manual `try/catch` blocks across 12 Express 5 route modules (`proof-reuse`, `proposal-loop`, `telemetry`, `mcp-server-router`, `workspaces`, `workspace`, `github-auth`, `automation`, `autocorrect`, `projects`, `proof-automation`, `discovery`) to propagate natively to `centralErrorHandler` (RFC 9457 `application/problem+json` + `X-Correlation-ID`).
  - Surfaced live Pyodide Worker v2 posture (`SIGINT Ready` vs `Worker Reset Cancel`, `OPFS SHA-256`) and cooperative/fallback Cancel controls directly in the Python workbench UI (`src/App.tsx`, `src/hooks/usePyodide.ts`).
- **Sprint 3 — Protocol Security (MCP 2026-07-28, Express 5, Pyodide Worker v2)**:
  - Upgraded runtime to `express@5` with native async error propagation; enforced MCP 2026-07-28 `Origin` validation on `/mcp` and `/api/v1/mcp`, RFC 9728 `/.well-known/oauth-protected-resource` metadata, and strict `.strict()` Zod tool argument validation.
  - Upgraded `routes/contracts.ts` to validate dynamically against exported JSON Schemas and removed unsafe error casts in `routes/translation.ts`.
  - Upgraded `pyodide.worker.ts` + `pyodide-opfs-cache.ts` with `FileSystemSyncAccessHandle` OPFS caching, fail-closed SHA-256 digest verification, optional `SharedArrayBuffer` cooperative interrupts, and `VITE_PYODIDE_INDEX_URL` configuration.
- **Sprints 1–2 — Shared Architecture, Route Integrity & Server Secret Persistence**:
  - Consolidated shared error utilities/envelope helpers, protected MCP routes with Bearer authentication, encrypted/masked server-side secret persistence, and expanded CI/Vitest/fast-check coverage.

### Phase 15 — Waves 1–4 Real Protocols, Security Hardening & Bundle Discipline
- **Wave 1 (Observability)**:
  - Enabled browser OpenTelemetry tracing with standard W3C `traceparent` headers (`00-<traceId>-<spanId>-01`), OTLP HTTP export, and recursive attribute credential sanitization (`otel-browser.ts`).
  - Added distributed trace correlation and traceparent parsing in Node.js backend engine (`otel-backend.ts`).
  - Verified via Suite 195 (5 observed sub-test checks passing).
- **Wave 2 (Tactic Parallelism)**:
  - Upgraded LeanBeam to genuine HTTP JSON-RPC transport with `AbortController` timeout cancellation (`lean-beam-client.ts`) and `POST /api/v1/proof/speculative` returning RFC 9457 `503` when disabled (`proof-automation.ts`).
  - Upheld epistemic invariant: speculative probes never emit `verified: true` or `SEAL_KERNEL_VERIFIED_TIER5`.
  - Verified via Suite 196 (6 observed sub-test checks passing).
- **Wave 3 (Advanced Reasoners)**:
  - Upgraded Mathesis (`ENABLE_MATHESIS`) to real HTTP + Zod schema validation, LP² (`ENABLE_LP2`) to structural Python↔Lean AST transpilation with unsupported diagnostics, and TreeThink (`ENABLE_TREETHINK`) to bounded tree search with node-budget exhaustion.
  - Enforced RFC 9457 fail-closed responses when flags are disabled; tagged all reasoner outputs as heuristic/unverified.
  - Verified via Suite 197 (5 observed sub-test checks passing).
- **Wave 4 (Real-Time CRDT Collaboration)**:
  - Implemented live `Y.Doc` + `y-protocols` sync/awareness over `/collab` WebSocket (`hocuspocus-server.ts`), fail-closed origin & token authentication (`401`/`403`/`503`/`400`), workspace path containment, and collapsible Editor `Collab` drawer (`src/App.tsx`, `CollaborationPanel.tsx`).
  - Verified via Suite 198 (7 real HTTP/WS sub-test checks passing).
- **Bundle Optimization, Architecture & Release Governance (`2.3.0-rc`)**:
  - Eliminated duplicate `monaco-editor` client bundling (`646.81 KB` gzip) via `monaco-api-shim.ts`, reducing Total JS gzip from `1286.77 KB` to **`234.37 KB`** (`Main: 38.42 KB`, `O1: 55.67 KB`, `O2: 169.61 KB`, `O3: 0.01 KB`), and enforced exit code `1` on budget failure in `scripts/measure-bundle.ts`.
  - Created TS-aware `scripts/arch-check.ts` analyzing `354` TS/TSX modules (`401` ESM modules via `depcruise`) and resolved circular import in `result-envelope.ts` ↔ `with-envelope.ts`.
  - Added `scripts/scan-secrets.ts` (`npm run scan:secrets`), updated `scripts/check-flag-expiry.ts --strict` to evaluate live `new Date()`, replaced static runner totals with live dynamic accounting (**67/67 suites / 368 observed sub-test checks** across Suites 134–200), and pinned all 26 production dependencies to exact versions in `package.json`.
  - **Sharded V8 Coverage Certification & Hygiene**: Closed branch/function coverage across all 17 bounded-heap shards (45 Vitest test files, 363 source modules) to **96.24% Statements**, **90.11% Branches**, **93.33% Functions**, and **97.17% Lines** (`>= 90%` across all 4 metrics, zero skipped/todo/focused tests); retired `bun.lock`, cleaned runtime session/cache artifacts, synchronized `.env.example`, and added JSDoc module headers across backend routes and collaboration clients.

### Phase 14.9.9.2 — Verification Authority Containment & Prerequisite Repair
- **Verification Authority Containment (P0 Stop-Ship)**:
  - Contained Defect A: Excised synthetic synchronous certification from `HybridAdjudicator.adjudicate()`; all synchronous paths fail closed as `unconfirmed` with `verified: false` and null seal. Replaced truncated hex digest with standard SHA-256.
  - Contained Defect B: Hardened `/api/v1/lean/consensus` route; client-supplied `kiminaEvidence` and `lakeEvidence` fields are strictly forbidden by Invariant 2 and rejected with HTTP 400.
  - Remediated Defect C1: Eliminated hardcoded `v4.8.0` in `lean-project-runner.ts`; toolchain resolution now dynamically resolves against `AVAILABLE_LEAN_TOOLCHAINS`.
  - Remediated Defect C2: Created root `Dockerfile` for `studio` service and defined `kimina-backend` in `docker-compose.yml`.
  - Remediated Defect C3: Implemented minimal real HTTP Lake build runner in `docker/lean-runner/server.js` handling `POST /build` with integer `exitCode`.
- **Governance & Hygiene**:
  - G-H1: Removed empty committed files (`subfolder`, `theorem`, `file.lean`); rotated tokens, committed `data/tokens.template.json`, and added live store to `.gitignore`. Updated `README.md` §7 and §8.
  - G-H2: Repaired `json-schema-exporter.ts` and `export-schemas.ts` to emit populated JSON schemas in `schemas/contracts.json`.
  - G-D1 & ADR-019: Ratified `ADR-019-feature-flag-ttl-policy.md` grandfathering existing flags to 2027-12-31 with 180-day max TTL for new flags; added Suite 192 (5 sub-tests).
  - G-P11: Implemented deterministic rate-limiting burst tests with clock injection in Suite 193 (5 sub-tests).
  - G-P12: Implemented recursive redaction of credentials, cookies, and query strings in `security-events.ts`; added Suite 194 (5 sub-tests).
  - Active baseline reached: **61 suites / 392 sub-tests (100% pass rate)**.

## [2.3.0] - Phase 14.9.9.1 (2026-11-08)

### Added
- **ADR-016 (Phase 15 Scope, Epistemic Guarantees & Activation Waves)**: Formally codified roadmap from 172-suite baseline to 195-suite Phase 15 target, bundle ceilings (O1 $\le$ 100 KB, O2 $\le$ 220 KB, total $\le$ 290 KB), and activation waves (W1–W4).
- **ADR-018 (Removal of Client Seal Path)**: Documented excision of `certifyWithKernel` from client preflight syntax guard.
- **Feature Flag Governance (62/62 Flags Annotated)**: Codified squad ownership, fail-closed behaviors (`503`, `404`, `noop`), and expiry horizons across all 62 registered feature flags; created `reports/feature-flag-audit.md` and `docs/architecture/feature-flags.md`.
- **Master Indexes**: Created `docs/INDEX.md` and `reports/INDEX.md` indexing all architecture decisions, specifications, and audit reports.
- **Property-Based Contract Testing**: Implemented Suite 190 with `fast-check` executing 1000 randomized iterations across 4 contract properties.
- **Accessibility & Design Tokens**: Implemented Suite 191 validating WCAG 2.2 AA contrast rules, minimum 44px touch hitboxes, and `axe-core` rule engine integration.

### Changed & Hardened
- **Sole Epistemic Authority Invariant**: `server/src/services/verification/hybrid-adjudicator.ts:264` is verified as the exclusive site authorized to emit `verified: true` and `SEAL_KERNEL_VERIFIED_TIER5`.
- **Excision of `certifyWithKernel`**: Removed `certifyWithKernel` and direct server formula imports from `src/services/verification/preflight-syntax-guard.ts` and `verification-formula.ts`.
- **ProofOutcome Parity**: Added `NUMERIC_CERTIFICATE_UNVERIFIED` tier and `numeric-certificate` variant to `ProofOutcome`; updated Zod and Pydantic v2 schemas with `extra='forbid'`, `Discriminator('ok')`, and `Discriminator('kind')`.
- **FEMEV & LeanCert Adaptation**: Distinguish numerical bound computation (`numericStatus: 'computed'`, `NUMERIC_CERTIFICATE_UNVERIFIED`) from kernel formal verification, preventing false verification claims.
- **Supply Chain Security**: Pinned all 23 production dependencies in `package.json` to exact versions; codified `npm ci --ignore-scripts` in CI workflow.

### Phase 14.9.1 Reconciliation (FIX-A & FIX-B)
- **FIX-A: Bundle Reduction to 216.92 KB Total JS Gzip**: Resolved development runtime leak by defining `'process.env.NODE_ENV': JSON.stringify('production')` in `vite.config.ts`, added native Vite 8 / Rolldown `codeSplitting.groups` with priority hierarchy, applied route-level `React.lazy` + `Suspense`, and converted main entry to direct Lucide imports. Total JS gzip dropped from 274.63 KB to **216.92 KB** (budget ≤ 260.00 KB, +43.08 KB margin) and main entry dropped to **31.96 KB** (budget ≤ 180.00 KB). Validated via Suite 170 (6 sub-tests).
- **FIX-B: Single Certifier Epistemic Authority**: Introduced `ProofOutcome` discriminated union (`certified`, `transport`, `preflight`, `unavailable`, `metadata`). Refactored `lean-lsp-mcp-client.ts` (delegates to `hybridAdjudicator`), `lean-lsp-client.ts` (returns `unavailable: client_stub`), and `mcp-server.ts` (gates `kernelSeal` strictly behind adjudicator). Codified Epistemic Authority Matrix in ADR 015 Section 5. Validated via Suite 171 (6 sub-tests).
- **Cumulative Test Suite Expanded**: 171 test suites / 297 cumulative sub-tests with 100% pass rate.

### Phase 14.9.2 Architectural Hardening, Fallback Contracts & Antipattern Remediation
- **F7 Closed — Fallback Contracts & Circuit Breaker Architecture**: Codified `docs/architecture/fallback-contracts.md` defining 4 operational tiers (`FULL_DUAL`, `SINGLE_ENGINE_DEGRADED`, `SYNTAX_PREFLIGHT`, `UNAVAILABLE`), explicit failure thresholds and probe windows, and RFC 9457 error mappings (`FALLBACK_DEGRADED`).
- **F5 Closed — Pyodide Offline Integrity Lockfile**: Generated `public/pyodide/pyodide-lock.json` with pinned packages (`micropip`, `packaging`, `numpy`, `sympy`, `mpmath`) and SHA-256 cryptographic hashes for air-gapped / offline deterministic browser execution.
- **Bridge Antipattern Remediation**: Refactored `server/src/services/autocorrect/axle-repair.ts` to strictly return `verified: false`, eliminating heuristic mock verification from code rewriters. Confirmed auxiliary bridges (`leancert`, `provepy`, `pastalean`) emit 0 kernel seals.
- **Toolchain Modernization**: Cleansed `vitest.config.ts` replacing CommonJS `__dirname` with standard Vite 8 `import.meta.dirname` and removed `@ts-nocheck` directive.
- **Suite 172 Added**: Introduced 6 automated sub-tests in `tests/phase-14/suite-172-fallback-contracts-and-integrity.test.ts`. Cumulative test suite expanded to **172 test suites / 303 sub-tests with 100% pass rate**.

### Backlog Status
- Zero blocking technical debts or deferred items remaining in pre-Phase 15 backlog (F5 and F7 closed).

## [2.2.0] - 2026-11-05

### Added
- **Canonical Verification Protocol (`polyglot.verification.v1`) & ADR 015**: Codified immutable verification dispatch envelope, dual execution pathways (interactive Kimina snippet vs isolated Lake runner), and transitive foundational axiom allowlist (`propext`, `Classical.choice`, `Quot.sound`).
- **Hybrid Consensus Adjudication Engine**: Implemented `server/src/services/verification/hybrid-adjudicator.ts` with strict comparability predicates (source digest, context digest, toolchain digest) and binding consensus decision matrix (`confirmed_valid`, `confirmed_invalid`, `unconfirmed`).
- **Full Modular IDE Workspace Shell**: Assembled comprehensive workspace in `src/App.tsx` featuring `EditorTabsStore` with LIFO reopen stack (max 10 entries), split-view toggle, symbol `Breadcrumbs`, Ctrl+K `CommandPalette`, top-left `NavigationDrawer`, and live 3-zone `StatusBar` (`statusBarRegistry`).
- **Test Suites 166-169**:
  - Suite 166: Hybrid consensus adjudication, axiom policy violations, and process error types (7 sub-tests).
  - Suite 167: Worker request-ID correlation, concurrency duplicate guards, and security boundaries (6 sub-tests).
  - Suite 168: Modular IDE workspace shell, tab navigation, keyboard shortcuts, and WCAG 2.2 AA accessibility (6 sub-tests).
  - Suite 169: Mobile touch usability, top-left navigation drawer dialog, zero magic strings, and Alt+1..6 view switching (6 sub-tests).
- **Expanded Cumulative Test Suite**: 169 test suites / 285 sub-tests achieving 100% pass rate.

### Fixed & Epistemic Hardening
- **F-01 Remediation**: Eliminated client-side `setTimeout(..., 400)` mock verification and synthetic `verified: true` emissions in `src/App.tsx`; connected execution dispatch through `executionStore` and live backend APIs.
- **F-02 Remediation**: Eliminated heuristic string pattern matching (`goal.includes`) and fake kernel seals (`DUPER_KERNEL_SEAL_...`, `AESOP_KERNEL_SEAL_...`, `PANTOGRAPH_KERNEL_SEAL_...`) in `proof-coordinator.ts`.
- **F-04, F-07, F-11 Remediation**: Mounted canonical `/api/v1/lean` router (`KiminaClientProxy`) and `/api/v1/projects` router (`LeanProjectRunner`) on full-stack Express server; added `/healthz` and `/readyz` probes.
- **Kimina Contract Adapter**: Pinned `/api/check` upstream contract with UUID correlation ID checking, structured diagnostics, and `sorries` extraction.
- **Lake Runner Process Rigor**: Refactored `LeanProjectRunner` to require explicit integer process exit code, failing closed on missing exit codes.
- **Production Bundle Optimization**: Dynamic `React.lazy()` code-splitting for non-primary panels keeping initial main entry chunk gzip at 172.24 KB (well under the 180.00 KB budget).

## [2.1.0] - 2026-11-03

### Added
- **Unified Result Contracts (`ResultEnvelope<T>`)**: Strongly typed discriminated union on `ok: boolean` with RFC 9457 `SerializedBridgeError` across all 18 bridge services.
- **Contract Parity Automation**: Native `exportJsonSchema()` injecting `discriminator: { propertyName }` on `ZodDiscriminatedUnion` and synchronized Pydantic v2 boundary models enforcing `extra='forbid'`, `strict=True`, `Discriminator('ok')`.
- **Native Interactive Notebook**: In-memory persistent Python kernel (`notebook.worker.ts`) maintaining globals across cells without termination on timeout, with Jupyter `.ipynb` (nbformat v4) and `.polyglot-notebook` serialization.
- **Dynamic Config Discovery & Recommendation Manager**: 3-signal hardware/usage/benchmark adaptive proposal engine generating at most 3 non-intrusive recommendations, strictly requiring `userConfirmed: true`, with 90-day dismissal cooldown.
- **Verification Hardening & Dense Embeddings**: 384-dimensional dense embeddings (`all-MiniLM-L6-v2`) in proof retrieval memory with cosine similarity, complete archive SHA-256 roundtrip, and append-only hash-chain tamper-evidence.
- **Structural AST Diff Engine**: Lean 4 AST declaration parser distinguishing signature modifications (`epistemic_invalidation`) from proof-only alterations (`non_breaking`).
- **Unified Cross-Artifact Search Engine**: Sub-millisecond `MiniSearch` indexing 5 corpora (files, evidence, proofs, chat, notebooks) with snippet generation and match highlights.
- **Token Vault & Security Middleware**: Dedicated Token Vault (`data/tokens.json`) with opaque 32-byte base64 token validation, in-memory sliding-window rate limiting (100 req/min general, 30 req/min MCP), and CORS origin enforcement.
- **Security Observability**: Standalone security event logger emitting `auth_denied`, `rate_limited`, and `bypass_attempt` without leaking raw token values in logs.

### Changed
- **SemVer Justification**: Bumped minor version from `2.0.0` to `2.1.0` reflecting the addition of non-breaking features (Phase 13 ResultEnvelope, Notebook, Config Discovery, Diff, and Search) while maintaining strict backward-compatibility across all verification contracts.
- Consolidated cumulative test runner to execute 161 test suites (235 cumulative sub-tests) with 100% pass rate.

### Security
- Added CI test bypass guard restricting `X-Polyglot-Test-Secret` strictly to `NODE_ENV === "test"` and `ALLOW_CI_BYPASS === "true"`. Attempts in production return HTTP 401 and log a security alert.
- Feature-gated 8 optional engines (`LeanBeam`, `Mathesis`, `LP2`, `TreeThink`, `OTel Browser`, `OTel Node`, `Yjs`, `Paperproof`) returning HTTP 503 `FEATURE_DISABLED` when off.

## [2.0.0] - 2026-10-15

### Added
- Multi-kernel verification engine supporting 6-kernel paranoid pipeline, Tier 5 cold storage proof cache, and Archon Horizonal blueprint DAG.
- Lungo multi-language export runner and LeanCert numerical bounds checker.

## [1.1.0] - 2026-09-01

### Added
- Dual-runtime browser-based code studio for Python 3.14 and Lean 4.
- Monaco editor integration with synchronized diagnostic highlights and terminal emulator.
