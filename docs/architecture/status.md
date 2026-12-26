# Polyglot Code Studio — Architectural Status Matrix

**Release Candidate**: `2.3.0-rc` (Hold Decision — `2.3.0-ga` pending strict lockfile regeneration and external CI gates on a single final Git commit SHA)  
**Date**: 2026-12-26 *(Post-CI #29 local remediation & review dispatch ready)*  
**Node.js Toolchain**: `>=22.0.0` (`.nvmrc` / `.node-version` pinned to `22.23.3`, Docker `node:22-slim`)  
**Default Lean 4 Toolchain**: `v4.35.0-rc4` (`shared/config/toolchain-policy.ts`, supporting `v4.28.0`–`v4.35.0`)  
**Production Dependencies**: 28 pinned to exact SemVer versions (`package.json`)  
**Feature Flags**: `50` active flags (`50/50` exact parity with `.env.example`, verified `2026-12-26`) + `14` archived module entries (`0` expired)  
**Operator Runbook**: [`reports/ci-and-lockfile-remediation-runbook.md`](../../reports/ci-and-lockfile-remediation-runbook.md)  
**SonarCloud**: `EXCLUDED` from this release-readiness workstream  

---

## 1. Executive Summary

Consolidation workstreams (`PCS-CONSOLIDATION-SPEC-5S-2026-12-22-001` v1.0.0 Sprints 1–5, earlier release-readiness Sprints 1–5 & A–D, Fasi 0–4 structural hardening, and Post-CI #29 remediation on `2026-12-26`) harden Polyglot Code Studio `2.3.0-rc` without fabricating provenance or bypassing external gates: structured Lean axiom audit envelopes and strict Kimina correlation/provenance are enforced with `hybrid-adjudicator.ts` as sole certifier; `dist-server/server.mjs` (`1135.2 KB`) is isolated fail-closed from standalone runner daemons (`EADDRINUSE` root cause fixed & loopback-verified in `NODE_ENV=production`); legacy FNV hashes and unverified synthetic certificates are quarantined as `legacy_unverified`; Yjs room recovery is DB-first with serialized flushes, dynamic `CORS_ORIGINS`, and fail-closed `TokenVault`/`.settings.key` quarantine; MCP `polyglot_apply_autocorrect` and `polyglot_propose_proof` execute honest workspace-bound two-phase flows; fresh `npm run audit:full` (`2026-12-26T10:22:15Z`, `552` files / `98025` LOC / `244` test files) reports `C:0 H:0 M:64 A:60`, `L3/L4/L6/L7 PASS`, `L5 SKIPPED-ENV`; and fresh **`41/41` shard V8 coverage passes** at **Statements `96.32%`, Branches `90.51%` (`+93` margin), Functions `95.42%`, Lines `97.30%`** (`12/12` security modules `>= 90%`). `2.3.0-rc` remains on **`HOLD`** pending clean `linux-x64` lockfile regeneration, exact `@playwright/test` pin, and all mandatory CI jobs green on one immutable SHA.

---

## 2. Consolidation Spec v1.0.0 Sprints (`PCS-CONSOLIDATION-SPEC-5S-2026-12-22-001`)

| Sprint | Gate / Deliverable | Local Status | External Gate Posture |
| :--- | :--- | :---: | :--- |
| **Sprint 1 (`EPI-01`–`EPI-05`)** | `isolated_kernel_channel` axiom audit envelope binding, strict Kimina correlation, server-side provenance, `ADR-033`, `sprint1-epistemic-integrity.test.ts` (`22/22`) | **PASS** | Live Kimina/Lean/replay **`BLOCKED` / `SKIPPED-ENV`** |
| **Sprint 2 (`MIG-01`–`MIG-04`)** | Fail-closed `legacy_unverified` quarantine for legacy FNV hashes/synthetic certs, staging archive migration, v2 ledger boundary, `ADR-020` updated, `sprint2-legacy-migration.test.ts` (`13/13`) | **PASS** | Live PG migration **`BLOCKED`** |
| **Sprint 3 (`PER-01`–`PER-05`)** | DB-first single-flight Yjs recovery, serialized per-room flushes, dynamic fail-closed `CORS_ORIGINS`, corrupt `TokenVault` quarantine, fail-closed `.settings.key`, `ADR-023`/`ADR-024`, `sprint3-persistence-and-yjs-recovery.test.ts` (`15/15`) | **PASS** | Single-instance fail-closed; distributed adapters & live PG **`BLOCKED`** |
| **Sprint 4 (`MCP-01`–`MCP-03`)** | Workspace-bound atomic `polyglot_apply_autocorrect` with concurrency check & ledger rollback; `ConsensusExecutionOrchestrator` delegation for `polyglot_propose_proof`; `ADR-034`, `sprint4-mcp-operational-correctness.test.ts` (`18/18`) | **PASS** | Single-instance `activeProposals` store |
| **Sprint 5 (`REL-01`–`REL-05`)** | Helper extractions clearing all `npm run audit:fast` ratchet regressions (`exit 0`, WARN, baseline unchanged), builds, governance/policy/epistemic suites (`509` modules), `97/97` Vitest files (`775/775` tests), `consolidation-s1..s5-evidence-report.yaml` | **PASS (WARN)** | `.git`, `130` lockfile SRI entries (read-only), `ruff`/`mypy`/`pytest`, Docker, Playwright **`BLOCKED`**; V8 coverage rerun deferred to CI |

---

## 3. Earlier Release-Readiness Closure Sprints (1–5 & A–D)

| Sprint | Deliverable | Local Status | External Gate Posture |
| :--- | :--- | :---: | :--- |
| **Sprint 1** | Python QA static fixes (9 active files), `e2e/collab-w4.spec.mjs` strict bootstrap fix, W4 auth/collab regression suite | **PASS** (stdlib/Vitest) | `ruff`, `mypy`, `pytest`, Playwright Chromium **`BLOCKED`** locally |
| **Sprint 2** | Split `scripts/ci-provenance-g0.sh` (G0) vs `scripts/ci-docker-gate.sh` (G1/G2); removed all-zero Kimina digest & static tokens | **PASS** (contract tests) | Docker daemon, `.git`, immutable `KIMINA_SERVER_IMAGE` **`BLOCKED`** locally |
| **Sprint 3** | Lean runner real smoke probe (`elan run ... lean --stdin`), `buildAxiomAuditEnvelope` multi-declaration SHA-256 audit, rebuilt runner bundles | **PASS** (unit/runner tests) | Live `elan`/`lean`/`lake` kernel probe **`BLOCKED`** locally |
| **Sprint 4** | Editor, `ExecutionStatusPane`, `OutputPane`, and `multiKernelVerifier` wired to `/api/v1/lean/consensus`; `lean-external-replay` fails closed when required | **PASS** (UI/API tests + AST sweep) | Live Kimina/Lean consensus & `leanchecker`/`SafeVerify`/`Comparator` **`BLOCKED` / `SKIPPED-ENV`** |
| **Sprint 5** | Non-mutating `check:node-toolchain`, `check:lockfile`, `test:security:lockfile-policy` scripts wired into CI; docs & checklist reconciled | **PASS** (non-mutating policy suite) | 130 `package-lock.json` entries missing `resolved`/`integrity` kept read-only for clean regeneration |
| **Sprint A** | Direct executable bit on `scripts/seal-integrity-sweep.sh`; eliminated React `act(...)`/navigation warnings in UI tests | **PASS** (`0` violations, `0` warnings) | Complete locally |
| **Sprint B** | Split `shared-core` (`121.41 KB`) into `shared-foundation`, `studio-services`, `studio-shell` | **PASS** (`O1: 55.65 KB`, `O2: 217.53 KB`) | `Total JS: 386.89 KB` legacy retired advisory (`<= 290 KB`) |
| **Sprint C** | Historical sharded V8 coverage (`35/35` shards, `93` files, `707/707` tests) + aligned consensus UI test | **PASS (historical `2026-12-21`)** | Re-run on final immutable CI SHA |
| **Sprint D** | Published `reports/ci-and-lockfile-remediation-runbook.md` & refreshed final closure dossier/checklist | **PASS** | `2.3.0-rc` held until external CI gates pass on one SHA |

---

## 3. Epistemic Verification Invariants

1. **Sole Certifying Authority**: `server/src/services/verification/hybrid-adjudicator.ts` is the exclusive authority allowed to emit `verified: true` and `SEAL_KERNEL_VERIFIED_TIER5` (verified by `npm run arch:check-epistemic-authority` and `./scripts/seal-integrity-sweep.sh`).
2. **Consensus-First Editor Wiring**: Default Lean execution calls `POST /api/v1/lean/consensus`. Single-engine `executeLean` and simulated runs are strictly labeled non-certifying.
3. **Zero Sorry Invariant**: Lexical preflight rejects `sorry`/`admit` with HTTP `422` (`preflight_blocked`) before invoking engines.
4. **Zero Secret Leakage & Non-Mutating Policy**: Security events redact sensitive payloads; `check:node-toolchain`, `check:lockfile`, and `test:security:lockfile-policy` never invoke `npm install --package-lock-only`.
5. **CI Bypass Guard**: `X-Polyglot-Test-Secret` is restricted to `NODE_ENV === "test"` and `ALLOW_CI_BYPASS === "true"`.
