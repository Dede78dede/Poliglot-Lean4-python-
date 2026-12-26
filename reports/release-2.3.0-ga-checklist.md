# Release `2.3.0-ga` External Readiness & Release-Readiness Closure Checklist

**Current Authorized Version**: `2.3.0-rc` (Hold Decision — `2.3.0-ga` **NOT** authorized until required external CI gates pass on one immutable Git commit SHA)  
**Last Consolidated**: `2026-12-26` *(Fasi 0–4 + Post-CI #29 `EADDRINUSE` fix & diagnostics complete locally; `audit:full` `2026-12-26T10:22:15Z` `552` files / `98025` LOC `C:0 H:0 M:64 A:60`, `L3/L4/L6/L7 PASS`; **`41/41` shards `90.51%` branches / `+93` margin**; `50` active flags / `0` expired; ready for parallel review & Fasi 4–6)*  
**Target GA Release**: `2.3.0-ga`  
**Node.js / Platform / Lean Default**: `Node >= 22.0.0` (`.nvmrc`/`.node-version`: `22.23.3`) · Official target **`linux-x64`** · Lean `v4.35.0-rc4` (`shared/config/toolchain-policy.ts`, external replay optional)  
**Operator Runbook**: [`reports/ci-and-lockfile-remediation-runbook.md`](ci-and-lockfile-remediation-runbook.md)  
**Scope Exclusion**: **SonarCloud is explicitly EXCLUDED** from this closure workstream (no config edits, suppressions, or resolution claims).  

---

## 1. Completed Local Closure Deliverables (Sprints 1–5 + Sprints A–D)

- [x] **Sprint 1 — Python QA & W4 Collaboration**: Static Ruff/Mypy findings cleared across 9 active Python files (zero suppressions); `e2e/collab-w4.spec.mjs` fixed for strict `BootstrapSchema` (removed disallowed `passcode`) and upgraded to binary Yjs sync; `tests/e2e/sprint1-w4-auth-collab-regression.test.ts` passing.
- [x] **Sprint 2 — Split Docker G0 vs G1/G2 Gates**: `scripts/ci-provenance-g0.sh` (non-Docker G0 provenance/SBOM) separated from `scripts/ci-docker-gate.sh` (G1/G2 live stack with fail-closed `KIMINA_SERVER_IMAGE` `@sha256:` validation and zero placeholder digests/tokens); `tests/unit/sprint2-docker-gate-contracts.test.ts` passing.
- [x] **Sprint 3 — Lean Runner Readiness & Evidence**: Bounded `elan run ... lean --stdin` smoke probe, global multi-declaration `buildAxiomAuditEnvelope` with SHA-256 digest validation, safe `EPIPE` handling, rebuilt `docker/lean-runner/server.mjs` and `docker/femev-runner/server.mjs`.
- [x] **Sprint 4 — Consensus-First Editor Wiring**: Default Lean flow wired to authenticated `POST /api/v1/lean/consensus`; distinct badges/banners for `consensus_certified`, `consensus_rejected`, `consensus_unconfirmed`, `preflight_blocked`, and single-engine non-certifying; `arch:check-epistemic-authority` (`509` current production files; `505` at initial Sprint 4) and `seal-integrity-sweep.sh` (0 violations) passing; `lean-external-replay` CI job fails closed when `REQUIRE_LEAN_REPLAY=true`.
- [x] **Sprint 5 — Non-Mutating Policy Scripts & Docs Sync**: Implemented `check:node-toolchain`, `check:lockfile`, and `test:security:lockfile-policy` (zero lockfile mutation, `--package-lock-only` prohibited) wired into `.github/workflows/ci.yml`; synchronized `docs/architecture/status.md`, `README.md`, `CHANGELOG.md`, and this checklist.
- [x] **Sprint A — Script Executability & UI Test Warning Cleanup**: `scripts/seal-integrity-sweep.sh` marked directly executable (`-rwxr-xr-x`, direct `./scripts/seal-integrity-sweep.sh` exits `0` with `0` violations); React `act(...)`, suspended resource, and jsdom navigation warnings eliminated in `frontend-wave10d-ui-branches.test.tsx` and `frontend-ui-wave6-app-core.test.tsx` (`19/19` passing, zero warnings).
- [x] **Sprint B — Bundle Chunk Advisory Tightening**: Split `shared-core` (`121.41 KB` gzip) into `shared-foundation` (`21.74 KB`), `studio-services` (`54.49 KB`), and `studio-shell` (`44.98 KB`). **`O1 Max Chunk` closed at `55.65 KB` gzip (`<= 100 KB`)**, `O2 Init Load` `217.53 KB` gzip (`<= 220 KB`), `Main Entry` `5.85 KB` (`<= 180 KB`), `O3 Delta` `0.01 KB`; `Total JS` `386.89 KB` gzip (retired legacy full-workspace advisory `<= 290 KB`).
- [x] **Sprint C — Full Sharded V8 Coverage & Governance Pass**: Aligned `tests/integration/frontend-app-views-coverage.test.tsx` with consensus-first UI (`/api/v1/lean/consensus`); full `npm run test:coverage` passed **`35/35` shards, `93` test files, `707/707` tests** (`96.15%` statements, `90%` branches, `94.78%` functions, `97.17%` lines; **`12/12` critical security modules `>= 90%`**); all 12 governance/policy/epistemic checks and `test:extended` (`28/28`, `137` checks) green.
- [x] **Sprint D — CI & Lockfile Remediation Runbook + Dossier Refresh**: Published [`reports/ci-and-lockfile-remediation-runbook.md`](ci-and-lockfile-remediation-runbook.md) and refreshed [`reports/release-readiness-closure-final-dossier.md`](release-readiness-closure-final-dossier.md) while keeping `2.3.0-rc` on `HOLD`.
- [x] **Consolidation Spec v1.0.0 (`PCS-CONSOLIDATION-SPEC-5S-2026-12-22-001`, Sprints 1–5)**: Completed epistemic/provenance hardening (`EPI-01`–`EPI-05`, `ADR-033`), legacy SHA-256 quarantine migration (`MIG-01`–`MIG-04`), DB-first Yjs recovery + dynamic `CORS_ORIGINS` + fail-closed `TokenVault`/`.settings.key` (`PER-01`–`PER-05`), honest MCP two-phase autocorrect & consensus delegation (`MCP-01`–`MCP-03`, `ADR-034`), multilayer audit ratchet clearance (`audit:fast` exit `0`, zero regressions, unchanged baseline), builds, and YAML evidence reports (`consolidation-s1..s5-evidence-report.yaml`). Full sharded V8 coverage (`npm run test:coverage`) is deferred to the final immutable CI SHA (do not treat historical Sprint C coverage as fresh Sprint 5 output).
- [x] **Fasi 0–4 Structural, CI & Runner Hardening (Pre-Fase 5 Checkpoint, `2026-12-25`)**: Pinned `actions/checkout` & `actions/setup-node` SHAs in `meta-scan.yml`, `mutation.yml`, `codeql.yml`; added `CORS_ORIGINS` & Chromium deps to `playwright-w4-collab` and `resolveServerPort` to `server.ts`; eliminated `22` non-null assertions, `2` empty cleanup catches, all `CC>25` functions, `fatRoutes`, `fatHooks`, and `fnsParamsOver7`; decomposed top monoliths (incl. SQLite/Postgres with RLS preserved, Hocuspocus, MCP) and updated source-scanning suites `168`/`169`/`171`; refactored `lean-runner-daemon.ts` / `femev-runner-daemon.ts` with rebuilt bundles; added `docker-compose.ci.yml` (`14 GB / 4.0 vCPU` profile) and `READYZ_TIMEOUT_SEC` (`120`s) in `scripts/ci-docker-gate.sh`. Full local suite & `audit:full` verified (`package-lock.json` untouched).
- [x] **Post-CI #29 Production Startup Fix, CI Diagnostics & Coverage Buffer (`2026-12-26`)**: Fixed critical `EADDRINUSE` crash in `dist-server/server.mjs` (`1154.0 KB` → `1135.2 KB`) by redirecting `lean-axiom-audit.ts` / `lean-project-runner.ts` imports to `lean-runner-audit.ts`; added build-time assertion (`scripts/build-server-and-runners.ts`), regression test (`tests/unit/server-bundle-isolation.test.ts`), and verified live `NODE_ENV=production` loopback W4 probe (`PASS`). Hardened G1/G2 (`build:runners`, `df -h`/`free -h`, `docker-gate-diagnostics.log`, guaranteed `docker-gate-summary.json`) and W4 (`w4-smoke-summary.json` uploaded `if: always()`). Added `tests/unit/branch-buffer-905.test.ts`: **`41/41` shards PASS** (`96.32%` stmts, **`90.51%` branches / `+93` margin**, `95.42%` funcs, `97.30%` lines, `12/12` security modules `>= 90%`). Handover: [`reports/parallel-review-team-handover-2026-12-25.md`](parallel-review-team-handover-2026-12-25.md).
- [ ] **Lockfile SRI Remediation + Playwright Pin (External Fase 4)**: `npm run check:lockfile -- --strict-integrity` fails closed (exit `1`) on **130 `package-lock.json` entries missing `resolved`/`integrity`**. Follow Section 1 of [`ci-and-lockfile-remediation-runbook.md`](ci-and-lockfile-remediation-runbook.md) on `linux-x64` Node 22 / `npm@10.8.2` (pin `@playwright/test` exact, never `--package-lock-only`) and promote `--strict-integrity --forbid-ignored-bun-lock` before GA promotion.

---

## 2. External Release Gate Matrix (`G0`–`G5` + `W4` + Replay)

| Gate | Scope | Automation Harness | Sandbox Status | Required for `2.3.0-ga` |
| :--- | :--- | :--- | :---: | :---: |
| **G0** | Immutable Git SHA + Lockfile SHA-256 + CycloneDX/SPDX SBOM + Node/Lockfile Policy | `.github/workflows/ci.yml` (`release-provenance-g0`) + `scripts/ci-provenance-g0.sh` | **`blocked`** (`.git` absent; 130 lockfile entries missing `resolved`/`integrity`) | Yes |
| **G1** | Docker Multi-Stage Build & Compose Topology (non-root, isolated net) | `.github/workflows/ci.yml` (`docker-integration-g1-g2`) + `scripts/ci-docker-gate.sh` | **`blocked`** (`docker` binary unavailable) | Yes |
| **G2** | Live Kimina Server (`@sha256:...`), `lean-runner`, & Live PostgreSQL RLS | `RUN_COMPOSE_STACK=true KIMINA_SERVER_IMAGE=... ./scripts/ci-docker-gate.sh` | **`blocked`** (Docker & immutable `KIMINA_SERVER_IMAGE` digest absent) | Yes |
| **G3** | Multi-Tenant Persistence, SQLite WAL Backup/Restore, PG RLS Contract | `tests/unit/sprint3-db-contract.test.ts`, `tests/e2e/sprint5-release-hardening.test.ts` | **`passed`** (SQLite + Memory + contract; live PG pending G2) | Yes |
| **G4** | Secrets, `npm audit`, RBAC, Epistemic Authority, Zero Client Certifier | `scan:secrets`, `audit`, `arch:check-epistemic-authority`, `./scripts/seal-integrity-sweep.sh` | **`passed`** | Yes |
| **G5** | Typecheck, ESLint, Policy Scripts, Python QA (`ruff`/`mypy`/`pytest`), Coverage >=90% | Local TS/Vitest/Policy/Stdlib-Python + **`41/41` shards (`90.51%` br)** + CI `python-qa` PASS (#28/#29) | **`pending rerun`** (confirm on final immutable SHA with `--strict-integrity`) | Yes |
| **W4** | Two-Browser Isolated Chromium Yjs CRDT Convergence E2E | `e2e/collab-w4.spec.mjs` (`playwright-w4-collab`, `w4-smoke-summary.json`) | **`fix verified locally`** (live `NODE_ENV=production` loopback PASS post-`EADDRINUSE` fix; CI rerun pending) | Yes |
| **Lean Replay** | External `elan`/`lake`/`leanchecker`/`SafeVerify`/`Comparator` | `.github/workflows/ci.yml` (`lean-external-replay`) | **`skipped_env`** / **`optional`** locally | Optional unless `REQUIRE_LEAN_REPLAY=true` |
| **SonarCloud** | External SonarCloud analysis | Excluded by user scope decision | **`excluded`** | No (excluded) |

---

## 3. Promotion Runbook (`2.3.0-rc` -> `2.3.0-ga`) on GitHub Actions / Docker Host

See [`reports/ci-and-lockfile-remediation-runbook.md`](ci-and-lockfile-remediation-runbook.md) for the complete clean lockfile regeneration procedure, diff review checklist, GitHub Actions artifact sheet, and promotion sign-off criteria.

```bash
# 1. Verify full local & supply-chain policy gates on a clean git commit SHA
npm ci --ignore-scripts
npm run check:version && npm run check:node-toolchain
npm run check:lockfile -- --strict-integrity --forbid-ignored-bun-lock && npm run test:security:lockfile-policy
npm run scan:secrets && npm audit --audit-level=high
npm run lint && npm run check:no-skips && npm run arch:check && npm run arch:check-epistemic-authority && npm run contracts:check
ruff check . && mypy schemas/ server/src/services/leancert/ scripts/verify-python-contracts.py tests/phase-14/python/ && pytest

# 2. Validate builds, bundle, V8 coverage (>= 90%), suites & epistemic seal sweep
npm run build && npm run build:server && npm run build:runners && npm run bundle:measure
npm run test:coverage && npm test && npm run test:extended && npm run test:phase15 && npm run test:mcp
./scripts/seal-integrity-sweep.sh

# 3. Execute G0 provenance, G1/G2 Docker stack (with verified immutable digest) & W4 Playwright
./scripts/ci-provenance-g0.sh
RUN_COMPOSE_STACK=true KIMINA_SERVER_IMAGE=<registry>/kimina@sha256:<64-hex> ./scripts/ci-docker-gate.sh
npx --yes playwright test --config=playwright.config.mjs e2e/collab-w4.spec.mjs
```
