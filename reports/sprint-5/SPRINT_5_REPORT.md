# Sprint 5 Hardening, Provenance & Release Decision Report (2.3.0-rc)

- **Spec Reference**: `PCS-ENG-SPEC-5S-2026-12-14-001` (Sprint 5: `S5.1`–`S5.5`)
- **Generated**: 2026-12-18T11:50:26.263Z
- **Authorized Version**: `2.3.0-rc` (**Decision**: `HOLD_RC`)
- **Git SHA**: `UNAVAILABLE_NO_GIT`
- **Node / npm / Python**: `v22.24.0` / `npm 10.9.9` / `Python 3.11.2`
- **Lockfile SHA-256**: `2d6140173b7e7354d957e4c9a62a9dce482edc4cd59e1e515549065b8941bcbf`
- **CycloneDX SBOM SHA-256**: `f4edfd5ca37d333be4644a721bad7e85035279448348063ef165c8de55cbb925` (212272 bytes)
- **SPDX SBOM SHA-256**: `824c8e4759d2c75b006b758bd003747b81356921d6d17701202daf89aa9a77f2` (179625 bytes)

## 1. Local Offline Gates & Metrics Verified

- **V8 Merged Coverage (>= 90%)**: Stmts 95.94% (20438/21301), Branches 90.07% (14635/16248), Fn 94.1% (3767/4003), Lines 96.94% (19438/20050) across 417 files
- **Mutation Testing (`--mutation-subset`)**: 10/10 killed (100%), survived=0, errors=0
- **Client Bundle**: Main `10.67 KB`, Total JS `347.54 KB`, O1 Max `85.15 KB`, O2 Init `198.8 KB`, O3 Delta `0.01 KB` (PASS)
- **Load Benchmark (/api/v1/verify)**: 377100.78 req/s at 50 concurrent workers, error rate 0%, p95=0.153ms

## 2. Gate Disposition (`G0`–`G5` & `W4`)

| Gate | Status | Command | Notes |
| :--- | :---: | :--- | :--- |
| **G0** | `blocked` | `git rev-parse HEAD && npm run check:version && npm run sbom` | BLOCKED_EXTERNAL_INFRA: Sandbox workspace lacks .git repository; lockfile SHA-256 and SBOMs verified cleanly. |
| **G1** | `blocked` | `docker compose config -q && docker build -t polyglot-code-studio:rc .` | BLOCKED_EXTERNAL_INFRA: Docker daemon/CLI absent in sandbox. |
| **G2** | `blocked` | `RUN_COMPOSE_STACK=true ./scripts/ci-docker-gate.sh` | BLOCKED_EXTERNAL_INFRA: Live Kimina Server, Lean Runner, and PostgreSQL daemon absent in sandbox. |
| **G3** | `passed` | `npx vitest run tests/unit/sprint3-db-contract.test.ts tests/e2e/sprint5-release-hardening.test.ts` | SQLite WAL, InMemory, and PostgreSQL RLS transaction contracts verified locally (live PG host execution deferred to G2 CI). |
| **G4** | `passed` | `npm run scan:secrets && npm audit --audit-level=high && npm run arch:check && npm run arch:check-epistemic-authority && bash scripts/seal-integrity-sweep.sh` | 0 secret leaks, 0 high/critical CVEs, sole epistemic certifier invariant & zero client->server leaks verified. |
| **G5** | `blocked` | `npm run lint && npm run test:coverage && npm test && npm run test:extended && npm run test:phase15 && npm run test:mcp && npx tsx scripts/verify-all.ts --mutation-subset` | All local TS/Vitest/Coverage (>=90%)/Mutation/Stdlib-Python suites passed; Playwright W4, SonarCloud, ruff/mypy/pytest require external CI runner. |
| **W4** | `blocked` | `RUN_PLAYWRIGHT_W4=true npx playwright test --config=playwright.config.mjs e2e/collab-w4.spec.mjs` | BLOCKED_EXTERNAL_INFRA: @playwright/test & Chromium binaries absent in sandbox. |

## 3. Security, Reliability & Documentation Artifacts Delivered

- `shared/release/release-gate-validator.ts` (`NEG-024` fail-closed integrity validator)
- `scripts/run-mutation-tests.ts` & `scripts/verify-all.ts --mutation-subset`
- `tests/unit/sprint5-release-gate.test.ts` & `tests/e2e/sprint5-release-hardening.test.ts`
- ADRs `ADR-020` through `ADR-026` & `ADR-032` in `docs/adr/`, indexed in `docs/INDEX.md`
- `reports/sprint-5/provenance-attestation.json`, `sbom.cdx.json`, `sbom.spdx.json`, `release-decision-record.md`
- Reconciled `reports/release-2.3.0-ga-checklist.md`, `reports/INDEX.md`, and `CHANGELOG.md`
