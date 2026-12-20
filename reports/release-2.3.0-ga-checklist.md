# Release `2.3.0-ga` External Readiness & Sprint 5 Consolidation Checklist

**Current Authorized Version**: `2.3.0-rc` (Hold Decision — `2.3.0-ga` **NOT** authorized until external CI gates pass on an immutable Git commit SHA)  
**Target GA Release**: `2.3.0-ga`  
**Normative Specification**: `PCS-ENG-SPEC-5S-2026-12-14-001` (Sprints 1–5)  

---

## 1. Local & Sandbox Verification Deliverables (`G3` / `G4` / Offline `G5`)

- [x] **Sprints 1–4 Architectural & Security Remediation**: Canonical `RouteManifest` (27 routers / 49 entries), synchronous FIPS 180-4 SHA-256 & `legacy_unverified` quarantine, deterministic Lean lexical preflight, sole server-side certifier `hybrid-adjudicator.ts`, tenant-bound tokens & single-use stream tickets, SQLite WAL + PostgreSQL RLS async `PersistenceStore`, AES-256-GCM settings V2 quarantine, Express 5 native async error handling, MCP 2026-07-28 origin/boundary separation, and configurable COOP/COEP + Pyodide Worker v2 cancellation UI.
- [x] **Sprint 5 Release Validator, Mutation Suite & Negative Cases (`NEG-001`–`NEG-024`)**: `shared/release/release-gate-validator.ts` (`NEG-024` fail-closed gate validator), isolated differential mutation suite (`scripts/run-mutation-tests.ts`, 10/10 killed / 100%), RBAC/CORS/security-header surface & SQLite backup/restore reliability tests (`tests/e2e/sprint5-release-hardening.test.ts`).
- [x] **Supply Chain, Secret Scan & Coverage**: Zero `high`/`critical` `npm audit` findings, zero secret leaks (`npm run scan:secrets`), zero skipped/focused tests (`npm run check:no-skips`), strict flag governance (`npm run check-flag-expiry:strict`: 50 active, 14 archived), global merged V8 coverage `>= 90%` across all 4 metrics (`lines`, `branches`, `functions`, `statements`).

---

## 2. External Release Gate Matrix (`G0`–`G5` + `W4`)

Per `PCS-ENG-SPEC-5S-2026-12-14-001` §13 and `ADR-032`, gates depending on external CI/container/browser infrastructure remain **`blocked`** in the local sandbox (`BLOCKED_EXTERNAL_INFRA`):

| Gate | Scope | Automation Harness | Sandbox Status | Required for `2.3.0-ga` |
| :--- | :--- | :--- | :---: | :---: |
| **G0** | Immutable Git SHA + Lockfile SHA-256 + CycloneDX/SPDX SBOM | `.github/workflows/ci.yml` (`release-provenance-g0`) + `scripts/ci-docker-gate.sh` | **`blocked`** (`UNAVAILABLE_NO_GIT`; SBOM & lockfile SHA verified locally) | Yes |
| **G1** | Docker Multi-Stage Build & Compose Topology (non-root, isolated net) | `.github/workflows/ci.yml` (`docker-integration-g1-g2`) + `docker-compose.yml` | **`blocked`** (`docker` binary unavailable in sandbox) | Yes |
| **G2** | Live Kimina Server, `lean-runner`, & Live PostgreSQL RLS Runtime | `docker compose up` + `PG_TEST_URL` contract suite | **`blocked`** (external containers/PostgreSQL absent in sandbox) | Yes |
| **G3** | Multi-Tenant Persistence, SQLite WAL Backup/Restore, PG RLS Contract | `tests/unit/sprint3-db-contract.test.ts`, `tests/e2e/sprint5-release-hardening.test.ts` | **`passed`** (SQLite + Memory + SQL/RLS contract; live PG pending G2) | Yes |
| **G4** | Secrets, `npm audit`, RBAC, Epistemic Authority, Zero Client Certifier | `scan:secrets`, `audit`, `arch:check-epistemic-authority`, `sprint5-release-hardening.test.ts` | **`passed`** | Yes |
| **G5** | Typecheck, ESLint, Python QA (`ruff`/`mypy`/`pytest`), Coverage >=90%, W4, Sonar | Local TS/Vitest/Coverage/Stdlib-Python checks + CI W4/Sonar/Ruff | **`blocked`** (TS/Vitest/Coverage passed; Playwright `W4`, `Sonar`, `ruff`/`mypy`/`pytest` absent in sandbox) | Yes |
| **W4** | Two-Browser Isolated Chromium Yjs CRDT Convergence E2E | `e2e/collab-w4.spec.mjs` (`playwright-w4-collab`) | **`blocked`** (`playwright` & Chromium binaries absent in sandbox) | Yes |

---

## 3. Promotion Runbook (`2.3.0-rc` -> `2.3.0-ga`) on GitHub Actions / Docker Host

```bash
# 1. Verify full local gate suite on clean git commit SHA
npm ci --ignore-scripts
npm run check:version && npm run scan:secrets && npm audit --audit-level=high
npm run lint && npm run check:no-skips && npm run arch:check && npm run arch:check-epistemic-authority && npm run contracts:check
ruff check . && mypy schemas server/src/services/leancert && pytest

# 2. Validate builds, bundle, V8 coverage (>= 90%), mutation suite & Python boundary parity
npm run build && npm run build:server && npm run build:runners && npm run bundle:measure
npm run test:coverage && npm test && npm run test:extended && npm run test:phase15 && npm run test:mcp
npx tsx scripts/verify-all.ts --mutation-subset
python3 scripts/verify-python-contracts.py

# 3. Execute external PostgreSQL, Docker G1/G2 & Playwright W4 gates on CI host
RUN_COMPOSE_STACK=true RUN_PLAYWRIGHT_W4=true ./scripts/ci-docker-gate.sh
# Plus SonarCloud quality gate + CodeQL workflow green on the exact candidate commit SHA
```
