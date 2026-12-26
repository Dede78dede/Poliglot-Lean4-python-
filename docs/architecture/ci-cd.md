# CI/CD Pipeline & Supply-Chain Hardening (Phase 14.9.3 / Phase 15 `2.3.0-rc`)

**Status**: ACTIVE  
**Engine**: GitHub Actions (`ubuntu-latest`, Node.js 22, Python 3.11)  

---

## 1. Architectural Gates & Workflow Stages

The CI workflow (`.github/workflows/ci.yml`) executes deterministic verification gates across 6 jobs (`verify`, `python-qa`, `release-provenance-g0`, `docker-integration-g1-g2`, `playwright-w4-collab`, and optional `lean-external-replay`; `SonarCloud` is `EXCLUDED`):

```
Job 1: verify (Node.js 22, linux-x64)
[npm ci --ignore-scripts]
          │
          ├──> [Policy Checks] (check:version, check:node-toolchain, check:lockfile, test:security:lockfile-policy)
          ├──> [Typecheck & ESLint] (npm run lint)
          ├──> [Testing Discipline & Secrets] (check:no-skips, scan:secrets, npm audit --audit-level=high)
          ├──> [Architecture & Epistemic] (arch:check, arch:check-epistemic-authority, contracts:check, check-flag-expiry:strict)
          ├──> [Builds & Bundle Guard] (build, build:server [daemon-isolation asserted], build:runners, bundle:measure)
          ├──> [Legacy Suites 69–133] (npm run test:legacy)
          ├──> [Sharded V8 Coverage Gate >= 90%] (npm run test:coverage — 41 shards)
          ├──> [Multilayer Audit Post-Coverage] (npm run audit:full)
          ├──> [Verification Suites] (npm test, test:extended, test:phase15, test:mcp)
          └──> [Epistemic Seal Integrity Sweep] (./scripts/seal-integrity-sweep.sh)

Job 2: python-qa (Python 3.11)
[pip install pydantic pytest pytest-asyncio pytest-cov hypothesis ruff==0.6.9 mypy]
          │
          ├──> [Ruff Lint] (ruff check .)
          ├──> [Mypy Strict] (mypy schemas/ server/src/services/leancert/ ...)
          ├──> [Pytest + Coverage] (pytest --cov=schemas --cov=server/src/services/leancert)
          └──> [Standalone Contract Runner] (python3 scripts/verify-python-contracts.py)

Job 3: release-provenance-g0 (depends on verify)
  └─> npm run sbom + ./scripts/ci-provenance-g0.sh (CycloneDX 1.5, SPDX 2.3, reports/g0-provenance-summary.json)

Job 4: docker-integration-g1-g2 (depends on verify)
  └─> npm run build:runners + CI_RESOURCE_PROFILE=true (14 GB / 4 vCPU) + READYZ_TIMEOUT_SEC=120
      ./scripts/ci-docker-gate.sh -> uploads docker-gate-summary.json & docker-gate-diagnostics.log (if: always())

Job 5: playwright-w4-collab (depends on verify)
  └─> build client+server -> node dist-server/server.mjs (NODE_ENV=production, 4 random ephemeral tokens)
      e2e/collab-w4.spec.mjs -> uploads reports/w4-smoke-summary.json, test-results/, /tmp/studio-server.log (if: always())

Job 6: lean-external-replay (optional unless REQUIRE_LEAN_REPLAY=true)
  └─> Probes lake/leanchecker/SafeVerify/Comparator -> reports/lean-external-replay-summary.json
```

---

## 2. Supply-Chain Security Controls

1. **Deterministic Dependency Installation & Canonical Lockfile**:
   - Canonical package manager is `npm` (`package-lock.json`); secondary lockfiles (`bun.lock`) are retired.
   - `npm ci --ignore-scripts` prevents untrusted pre/post-install lifecycle scripts from executing during installation.
2. **Exact Version Pinning & SHA-Pinned GitHub Actions**:
   - All runtime production dependencies in `package.json` are pinned to exact SemVer versions without wildcard ranges (`^` or `~`), eliminating supply-chain drift.
   - All GitHub Actions (`actions/checkout`, `actions/setup-node`, `actions/setup-python`) are pinned to verified 40-character commit SHAs with minimal `permissions: { contents: read }`.
3. **Architecture & Epistemic Boundary Enforcement**:
   - `npm run arch:check` transpiles `src/` and `server/src/` via `esbuild` for `depcruise` and validates TypeScript imports directly against `.dependency-cruiser.cjs` rules, preventing circular imports and layer leaks.
   - `npm run contracts:check` enforces 1:1 parity across canonical Zod schemas (`src/contracts/index.ts`), `schemas/generated_contracts.py` (Pydantic v2), and `schemas/openapi.json` (OpenAPI 3.1.0).
4. **Bounded-Heap Coverage & Zero-Skip Discipline**:
   - `npm run check:no-skips` forbids `.skip`, `.todo`, and `.only` directives across `tests/`.
   - `npm run test:coverage` executes all Vitest suites across sequential bounded-heap shards and merges V8/Istanbul maps to enforce global `>= 90%` thresholds on lines, branches, functions, and statements.
5. **Secretless Auditing & Logging**:
   - `npm run scan:secrets` scans tracked source/config files for unmasked keys or tokens; in-memory secrets are never exposed in runner logs or telemetry payloads.
   - `npm audit --audit-level=high` runs unmasked in CI (never silenced).
