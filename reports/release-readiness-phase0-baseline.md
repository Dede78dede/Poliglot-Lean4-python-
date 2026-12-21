# Phase 0 — Release-Readiness Failing Baseline Dossier (`2.3.0-rc`)

- **Repository**: `Dede78dede/Poliglot-Lean4-python-`
- **Audited Baseline Commit SHA**: `c54c945fc29eebe029915f5531bef3ffd277adb6`
- **GitHub Actions CI Run**: `https://github.com/Dede78dede/Poliglot-Lean4-python-/actions/runs/50796288824`
- **CodeQL Run (Passing)**: `https://github.com/Dede78dede/Poliglot-Lean4-python-/actions/runs/50796288865`
- **Version Posture**: `2.3.0-rc` (**ON HOLD** — do not promote to GA until all mandatory gates pass on one final commit SHA)
- **Captured Locally**: `2026-12-21` (Node `v22.24.0`, npm `10.9.9`, Python `3.11.2`; container has no `.git` metadata)

---

## 1. Environment Availability Probe

| Binary / Resource | Status | Notes |
| --- | --- | --- |
| `node` (`v22.24.0`) / `npm` (`10.9.9`) | **FOUND** | Matches `package.json` `engines.node >= 22.0.0`. |
| `python3` (`3.11.2`) | **FOUND** | Runs `scripts/check-python-pep.py` (`7 Python files: 0 error(s), 0 warning(s)`). |
| `.git` / `gh` (authenticated GitHub CLI) | **MISSING** | Authenticated GitHub Actions job logs for run `50796288824` cannot be fetched from this container (`BLOCKED`). |
| `ruff`, `mypy`, `pytest` | **MISSING** | Optional Python QA binaries absent locally; must be fixed by source inspection + verified in CI. |
| `playwright` | **MISSING** | Browser binary & runner absent locally; W4 flow can be fixed and tested against real Express/WebSocket server via Node/Vitest, while Chromium execution requires CI. |
| `docker` | **MISSING** | Live Compose stack execution (`G1/G2`) cannot run in this container; script contracts & workflow wiring are testable locally. |
| `elan`, `lake`, `lean`, `leanchecker`, `SafeVerify`, `Comparator` | **MISSING** | Live Lean kernel builds and external kernel replay require CI/self-hosted Lean runner. |
| `semgrep` | **MISSING** | External SAST scanner absent locally. |

---

## 2. Per-Gate Baseline Issue Records

### Issue 0.1 — Python QA (`Ruff`, `Mypy`, `Pytest`, Parity)
- **CI Status (Run `50796288824`)**: **FAIL** at `ruff check .` (subsequent `mypy`, `pytest`, and `verify-python-contracts.py` steps skipped because Ruff failed).
- **Local Environment Status**: **BLOCKED** (`ruff`, `mypy`, `pytest` not installed; `python3 scripts/check-python-pep.py` passed 7/7 files with 0 errors/warnings).
- **Python Inventory**: 11 files (`schemas/`, `server/src/services/leancert/`, `scripts/`, `tests/phase-14/python/`).
- **Root Cause**: Exact CI Ruff diagnostic requires authenticated log access (or running `ruff check .` in Sprint 1 against a Ruff-enabled environment). Local source inspection must audit all 11 `.py` files against `pyproject.toml` Ruff/Mypy rules in Sprint 1.
- **Repro Command**: `ruff check . && mypy schemas/ server/src/services/leancert/ scripts/verify-python-contracts.py tests/phase-14/python/ && pytest --cov=schemas --cov=server/src/services/leancert --cov-report=term-missing && python3 scripts/verify-python-contracts.py`

### Issue 0.2 — Playwright W4 Real-Time Collaboration Gate
- **CI Status (Run `50796288824`)**: **FAIL** in `playwright-w4-collab`.
- **Local Environment Status**: **BLOCKED** (`playwright` & Chromium not installed in container).
- **Observed Code Findings**:
  - `e2e/collab-w4.spec.mjs:13` sends `passcode: process.env.POLYGLOT_ADMIN_PASSCODE ?? ''`, while `.github/workflows/ci.yml` never sets `POLYGLOT_ADMIN_PASSCODE`.
  - The spec only verifies WebSocket `onopen` and page reload visibility — it does not yet assert actual Yjs CRDT concurrent edit convergence, offline buffer replay, or reload persistence.
  - `.github/workflows/ci.yml:217` runs `npm start` without explicit readiness failure check if the loop times out after 30 attempts.
- **Repro Command**: `npx playwright test --config=playwright.config.mjs e2e/collab-w4.spec.mjs`

### Issue 0.3 — G0 Release Provenance & SBOM Gate
- **CI Status (Run `50796288824`)**: **FAIL** in `release-provenance-g0`.
- **Observed Code Findings**:
  - `.github/workflows/ci.yml:168-170` calls `npm run sbom` then runs `scripts/ci-docker-gate.sh` (the exact same script used by G1/G2, coupling SBOM validation with Docker image build!).
  - `scripts/ci-docker-gate.sh:61` defaults `KIMINA_SERVER_IMAGE` to placeholder digest `projectnumina/kimina-lean-server@sha256:0000...0000`.
  - G0 does not validate generated `sbom.cdx.json` / `sbom.spdx.json` structure, digests, or commit binding, and does not upload them as machine-readable CI artifacts.
- **Repro Command**: `npm run sbom && ./scripts/ci-docker-gate.sh`

### Issue 0.4 — G1/G2 Docker Compose & Live Runner Gate
- **CI Status (Run `50796288824`)**: **FAIL** in `docker-integration-g1-g2`.
- **Local Environment Status**: **BLOCKED** (Docker daemon and verified immutable Kimina image digest absent locally).
- **Observed Code Findings**:
  - `scripts/ci-docker-gate.sh:13` defaults `RUN_COMPOSE_STACK="${RUN_COMPOSE_STACK:-false}"` and `.github/workflows/ci.yml:185-188` never overrides it.
  - Placeholder digest `sha256:0000...0000` in `scripts/ci-docker-gate.sh:61` violates zero-placeholder release rules.
  - No live negative auth/timeout verification or explicit per-service exercise summary in the gate report.
- **Repro Command**: `RUN_COMPOSE_STACK=true KIMINA_SERVER_IMAGE=<verified-digest> ./scripts/ci-docker-gate.sh`

### Issue 0.5 — Lean Runner Readiness, Axiom Evidence & Frontend Consensus Path
- **CI Status (Run `50796288824`)**: `lean-external-replay` **SKIPPED** (conditional on `workflow_dispatch || vars.ENABLE_LEAN_CI == 'true'`).
- **Local Environment Status**: **BLOCKED** for real Lean binary execution; **READY** for local architecture, contract, daemon, UI wiring, and integration tests.
- **Observed Code Findings**:
  - `server/src/runners/lean-runner-daemon.ts:171-200,292`: `defaultRunSmokeCheck` only invokes `elan toolchain list` (not a real build probe), yet `/readyz` unconditionally emits `smokeBuildPassed: true`.
  - `server/src/runners/lean-runner-daemon.ts:104-116,380` & `server/src/services/lean-project-runner.ts:205-214`: axiom audit relies on regex extraction from stdout/stderr instead of a deterministic, versioned axiom-audit evidence envelope.
  - `server/src/runners/lean-runner-daemon.ts:267` & `server/src/services/lean-project-runner.ts:283`: static fallback image digest strings (`'lean-runner-node22'`, `'lake-runner-live'`).
  - `src/hooks/useWorkbenchExecution.ts` only calls `/api/v1/lean/execute` (non-certifying), and `src/services/verification/multi-kernel-verifier.ts` never invokes `/api/v1/lean/consensus`.
- **Repro Command**: `npx vitest run tests/unit/backend-runners-and-docker.test.ts`

### Issue 0.6 — Missing Policy Scripts & Stale Release Documentation
- **Missing `package.json` Scripts**:
  - `check:node-toolchain`: **MISSING**
  - `check:lockfile`: **MISSING**
  - `test:security:lockfile-policy`: **MISSING**
- **Stale Documentation**:
  - `docs/architecture/status.md` still reports `Phase 13.9`, `2026-11-03`, and `Package Version: 2.1.0` (actual: `2.3.0-rc`, Phase 15+).
  - `README.md:142-143` lists `Node.js >= 20.x` and `leanprover/lean4:v4.16.0` (actual: `Node.js >= 22.0.0`, default Lean toolchain `v4.35.0-rc4` in `shared/config/toolchain-policy.ts:107`).
- **Repro Command**: `npm run check:version` (plus new scripts to be added in Sprint 5)

---

## 3. Explicitly Excluded Track

- **SonarCloud**: **EXCLUDED** from this workstream (handled separately by Andrea). Zero SonarCloud configuration changes, suppressions, or claims of resolution are included in this plan.

---

## 4. Phase 0 Exit Check

- Zero application source files, test suites, thresholds, or CI configurations modified in Phase 0.
- All 6 release-blocker records captured with exact paths, line numbers, observed root causes, and honest `BLOCKED` / environment boundaries.
- Ready to proceed to **Sprint 1 — Restore Python QA & W4 Real-Time Collaboration Regression Coverage** upon user confirmation.
