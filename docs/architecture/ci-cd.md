# CI/CD Pipeline & Supply-Chain Hardening (Phase 14.9.3 / Phase 15 `2.3.0-rc`)

**Status**: ACTIVE  
**Engine**: GitHub Actions (`ubuntu-latest`, Node.js 22, Python 3.11)  

---

## 1. Architectural Gates & Workflow Stages

The CI workflow (`.github/workflows/ci.yml`) executes deterministic verification gates across two jobs (`verify` and `python-qa`):

```
Job 1: verify (Node.js 22)
[npm ci --ignore-scripts]
          │
          ├──> [Typecheck] (npx tsc --noEmit)
          ├──> [Testing Discipline] (npm run check:no-skips)
          ├──> [Secret Scan] (npm run scan:secrets)
          ├──> [Vulnerability Audit] (npm audit --audit-level=high)
          ├──> [Architecture Check] (npm run arch:check -> tsx scripts/arch-check.ts)
          ├──> [Epistemic Authority Check] (npm run arch:check-epistemic-authority)
          ├──> [Contract Parity Check] (npm run contracts:check)
          ├──> [Feature Flag Governance (Strict)] (scripts/check-flag-expiry.ts --strict)
          ├──> [Build Application] (npm run build)
          ├──> [Bundle Budget Guard] (npm run bundle:measure -> exit 1 on FAIL)
          ├──> [Sharded V8 Coverage Gate >= 90%] (npm run test:coverage)
          ├──> [Primary Verification Suite] (npm test — Suites 134–172)
          ├──> [Extended Verification Suite] (npm run test:extended — Suites 173–200)
          └──> [Epistemic Seal Integrity Sweep] (./scripts/seal-integrity-sweep.sh)

Job 2: python-qa (Python 3.11)
[pip install pydantic pytest pytest-asyncio pytest-cov hypothesis ruff mypy]
          │
          ├──> [Ruff Lint] (ruff check .)
          ├──> [Mypy Strict] (mypy schemas/ server/src/services/leancert/ ...)
          ├──> [Pytest + Coverage] (pytest --cov=schemas --cov=server/src/services/leancert)
          └──> [Standalone Contract Runner] (python3 scripts/verify-python-contracts.py)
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
