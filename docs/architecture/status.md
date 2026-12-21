# Polyglot Code Studio — Architectural Status Matrix

**Release Candidate**: `2.3.0-rc` (Hold Decision — `2.3.0-ga` pending strict lockfile regeneration and external CI gates on a single final Git commit SHA)  
**Date**: 2026-12-21  
**Node.js Toolchain**: `>=22.0.0` (`.nvmrc` / `.node-version` pinned to `22.23.3`, Docker `node:22-slim`)  
**Default Lean 4 Toolchain**: `v4.35.0-rc4` (`shared/config/toolchain-policy.ts`, supporting `v4.28.0`–`v4.35.0`)  
**Production Dependencies**: 28 pinned to exact SemVer versions (`package.json`)  
**Feature Flags**: `50` active flags (`50/50` exact parity with `.env.example`) + `14` archived module entries (`0` expired)  
**Operator Runbook**: [`reports/ci-and-lockfile-remediation-runbook.md`](../../reports/ci-and-lockfile-remediation-runbook.md)  
**SonarCloud**: `EXCLUDED` from this release-readiness workstream  

---

## 1. Executive Summary

Release-readiness closure Sprints 1–5 and Sprints A–D harden Polyglot Code Studio `2.3.0-rc` without fabricating provenance or bypassing external gates: Python QA static hygiene and strict W4 Yjs auth/ticket flows are restored, Docker G0 provenance is split from G1/G2 live integration without placeholder digests, Lean runner readiness enforces live smoke builds and multi-declaration SHA-256 axiom audit envelopes, the editor defaults to authenticated server-side `/api/v1/lean/consensus` with `hybrid-adjudicator.ts` as sole certifying authority, non-mutating Node/lockfile policy checks are wired into CI, the seal sweep script is directly executable, UI test warnings are eliminated, `O1 Max Chunk` is closed (`55.65 KB` gzip `<= 100 KB`), full sharded V8 coverage passes (`35/35` shards, `707/707` tests, `>= 90%` across all 4 metrics and `12/12` critical security modules), and external CI/lockfile remediation runbooks are published.

---

## 2. Release-Readiness Closure Sprints (1–5 & A–D)

| Sprint | Deliverable | Local Status | External Gate Posture |
| :--- | :--- | :---: | :--- |
| **Sprint 1** | Python QA static fixes (9 active files), `e2e/collab-w4.spec.mjs` strict bootstrap fix, W4 auth/collab regression suite | **PASS** (stdlib/Vitest) | `ruff`, `mypy`, `pytest`, Playwright Chromium **`BLOCKED`** locally |
| **Sprint 2** | Split `scripts/ci-provenance-g0.sh` (G0) vs `scripts/ci-docker-gate.sh` (G1/G2); removed all-zero Kimina digest & static tokens | **PASS** (contract tests) | Docker daemon, `.git`, immutable `KIMINA_SERVER_IMAGE` **`BLOCKED`** locally |
| **Sprint 3** | Lean runner real smoke probe (`elan run ... lean --stdin`), `buildAxiomAuditEnvelope` multi-declaration SHA-256 audit, rebuilt runner bundles | **PASS** (unit/runner tests) | Live `elan`/`lean`/`lake` kernel probe **`BLOCKED`** locally |
| **Sprint 4** | Editor, `ExecutionStatusPane`, `OutputPane`, and `multiKernelVerifier` wired to `/api/v1/lean/consensus`; `lean-external-replay` fails closed when required | **PASS** (UI/API tests + AST sweep) | Live Kimina/Lean consensus & `leanchecker`/`SafeVerify`/`Comparator` **`BLOCKED` / `SKIPPED-ENV`** |
| **Sprint 5** | Non-mutating `check:node-toolchain`, `check:lockfile`, `test:security:lockfile-policy` scripts wired into CI; docs & checklist reconciled | **PASS** (non-mutating policy suite) | 130 `package-lock.json` entries missing `resolved`/`integrity` kept read-only for clean regeneration |
| **Sprint A** | Direct executable bit on `scripts/seal-integrity-sweep.sh`; eliminated React `act(...)`/navigation warnings in UI tests | **PASS** (`0` violations, `0` warnings) | Complete locally |
| **Sprint B** | Split `shared-core` (`121.41 KB`) into `shared-foundation`, `studio-services`, `studio-shell` | **PASS** (`O1: 55.65 KB`, `O2: 217.53 KB`) | `Total JS: 386.89 KB` legacy retired advisory (`<= 290 KB`) |
| **Sprint C** | Full sharded V8 coverage (`35/35` shards, `93` files, `707/707` tests) + aligned consensus UI test | **PASS** (`96.15% / 90% / 94.78% / 97.17%`, `12/12` sec `>= 90%`) | Re-run on final immutable CI SHA |
| **Sprint D** | Published `reports/ci-and-lockfile-remediation-runbook.md` & refreshed final closure dossier/checklist | **PASS** | `2.3.0-rc` held until external CI gates pass on one SHA |

---

## 3. Epistemic Verification Invariants

1. **Sole Certifying Authority**: `server/src/services/verification/hybrid-adjudicator.ts` is the exclusive authority allowed to emit `verified: true` and `SEAL_KERNEL_VERIFIED_TIER5` (verified by `npm run arch:check-epistemic-authority` and `./scripts/seal-integrity-sweep.sh`).
2. **Consensus-First Editor Wiring**: Default Lean execution calls `POST /api/v1/lean/consensus`. Single-engine `executeLean` and simulated runs are strictly labeled non-certifying.
3. **Zero Sorry Invariant**: Lexical preflight rejects `sorry`/`admit` with HTTP `422` (`preflight_blocked`) before invoking engines.
4. **Zero Secret Leakage & Non-Mutating Policy**: Security events redact sensitive payloads; `check:node-toolchain`, `check:lockfile`, and `test:security:lockfile-policy` never invoke `npm install --package-lock-only`.
5. **CI Bypass Guard**: `X-Polyglot-Test-Secret` is restricted to `NODE_ENV === "test"` and `ALLOW_CI_BYPASS === "true"`.
