# Polyglot Code Studio `2.3.0-rc` — External CI & Lockfile Remediation Runbook

**Current Authorized Version**: `2.3.0-rc` (**HOLD** — promotion to `2.3.0-ga` requires all mandatory gates green on **one single immutable Git commit SHA**)  
**Target GA Release**: `2.3.0-ga`  
**Node.js Toolchain**: `>= 22.0.0` (`.nvmrc` / `.node-version`: `22.23.3`) · **Package Manager**: `npm@10.8.2` (`packageManager` in `package.json`)  
**Scope Exclusion**: **SonarCloud is explicitly `EXCLUDED`** from this closure workstream (no config edits, suppressions, or resolution claims).

> [!IMPORTANT]
> This runbook is designed for execution on an **authorized external Node 22 / Git / Docker / CI host (`linux-x64`)**. Never run `npm install --package-lock-only` blindly, never weaken `scripts/check-lockfile.ts --strict-integrity`, and never fabricate container digests or provenance artifacts.
>
> **Post-CI #29 (`670c2c60`, run `51833682618`) Local Remediation Baseline (`2026-12-26`)**:
> - Fixed a critical production startup crash (`EADDRINUSE`) in `dist-server/server.mjs` caused by `lean-axiom-audit.ts` / `lean-project-runner.ts` importing from `lean-runner-daemon.ts` instead of `lean-runner-audit.ts`; guarded via build-time assertion in `scripts/build-server-and-runners.ts` and `tests/unit/server-bundle-isolation.test.ts` (server bundle `1154.0 KB` → `1135.2 KB`).
> - Hardened `docker-integration-g1-g2` (`npm run build:runners`, `df -h`/`free -h`, `docker-gate-diagnostics.log`, guaranteed `docker-gate-summary.json` on early exit) and `playwright-w4-collab` (`reports/w4-smoke-summary.json` uploaded `if: always()`).
> - Added branch-coverage buffer (`tests/unit/branch-buffer-905.test.ts`): V8 coverage **`41/41` shards PASS**, **Branches `90.51%`** (`+93` margin above `90.00%`).

---

## 1. Clean `package-lock.json` Regeneration Procedure (Closing 130 Missing SRI/Resolved Entries)

**Observed Debt (read-only audit in sandbox)**:
- `npm run check:lockfile` exits `0` with warnings (`724` entries, `28` exact production pins, `lockfileSha256: 2d6140173b7e7354d957e4c9a62a9dce482edc4cd59e1e515549065b8941bcbf`).
- `npm run check:lockfile -- --strict-integrity` **fails closed (exit `1`)**: **`130` entries lack `integrity` and `130` entries lack `resolved`** (samples: `node_modules/@jridgewell/gen-mapping`, `node_modules/@jridgewell/remapping`, `node_modules/@jridgewell/resolve-uri`, `node_modules/@jridgewell/sourcemap-codec`, `node_modules/@jridgewell/trace-mapping`, plus entries such as `@monaco-editor/react`, `tinykeys`, `zod`, `tsx`, `tailwindcss`, `typescript`).
- Local AI Studio container also contains a gitignored `bun.lock` file; it is **not** canonical and must **not** exist on the clean CI/regeneration host.

### 1.1 Preconditions
- Clean Git checkout on the authorized host (`git status` clean, no untracked `bun.lock` / `yarn.lock` / `pnpm-lock.yaml`).
- Node.js `22.x` matching `.nvmrc` (`22.23.3`) and `npm >= 10.8.2`.
- Official HTTPS npm registry configured (`https://registry.npmjs.org/`).
- Confirm you are **not** running inside an offline sandbox or using `npm install --package-lock-only`.

### 1.2 Step-by-Step Regeneration
```bash
# 1. Confirm clean toolchain and repo state
node -v
npm -v
git rev-parse HEAD
git status --short
test ! -f bun.lock && test ! -f yarn.lock && test ! -f pnpm-lock.yaml

# 2. Keep a backup outside the repo for full diff auditing
cp package-lock.json /tmp/package-lock.before.json

# 3. Perform a clean dependency install with lifecycle scripts disabled
#    (FORBIDDEN: npm install --package-lock-only)
#    On linux-x64 (Node 22 / npm@10.8.2), also pin Playwright as an exact devDependency
#    so W4 stops relying on `npx --yes playwright` at CI runtime:
rm -rf node_modules package-lock.json
npm install --ignore-scripts
npm install --save-dev --save-exact --ignore-scripts @playwright/test

# 4. Verify strict lockfile provenance & policy (zero missing integrity/resolved)
npm run check:lockfile -- --strict-integrity --forbid-ignored-bun-lock
npm run test:security:lockfile-policy
npm run check:node-toolchain
npm run check:version

# 5. Verify clean reproducible reinstall from the regenerated lockfile
rm -rf node_modules
npm ci --ignore-scripts

# 6. Audit supply chain vulnerabilities and refresh SBOMs on the new lockfile
npm audit --audit-level=high
npm run sbom
```

### 1.3 Mandatory Diff Review Checklist Before Committing
Inspect `git diff --stat package-lock.json` and review changes against `/tmp/package-lock.before.json`:
- [ ] `lockfileVersion` remains `3`.
- [ ] Root `version` and `packages[""].version` match `package.json` (`2.3.0-rc` until promotion step).
- [ ] Root `engines.node` remains `>=22.0.0`.
- [ ] All `28` production dependencies retain **exact SemVer pins** identical to `package.json`.
- [ ] Security override `dompurify: 3.5.1` is preserved.
- [ ] Every non-link entry under `packages` has an `https://` `resolved` URL and a valid `sha512-` or `sha256-` `integrity` SRI hash.
- [ ] Zero unexpected major-version upgrades or untrusted registry hosts introduced.
- [ ] `package.json` contains only the approved exact `@playwright/test` devDependency pin (zero unintended edits elsewhere).

### 1.4 Commit & Post-Regeneration Hardening
1. Commit the regenerated `package-lock.json`, exact `@playwright/test` pin in `package.json` (and, if tracked as release artifacts, regenerated `sbom.cdx.json` / `sbom.spdx.json`) in a dedicated reviewable commit/PR.
2. Promote the `verify` job line in `.github/workflows/ci.yml` from `npm run check:lockfile` to `npm run check:lockfile -- --strict-integrity --forbid-ignored-bun-lock` so future PRs fail closed on missing SRI/resolved metadata or stray `bun.lock`.
3. Switch `playwright-w4-collab` in `.github/workflows/ci.yml` from `npx --yes playwright` to the local pinned binary (`npx --no-install playwright install chromium`, `npx --no-install playwright install-deps chromium`, `npx --no-install playwright test --config=playwright.config.mjs e2e/collab-w4.spec.mjs`).
4. Re-run **all** CI jobs below on that single resulting immutable commit SHA.

---

## 2. GitHub Actions CI Execution Order & Artifact Verification Sheet

All required jobs are defined in `.github/workflows/ci.yml` (SHA-pinned actions, `permissions: contents: read`). Execute them on **one single immutable commit SHA** (`TARGET_SHA`) and confirm every artifact records that exact `commitSha`.

### 2.1 Repository Variables Required Before Dispatch
| Variable | Required Format | Used By | Purpose |
| :--- | :--- | :--- | :--- |
| `KIMINA_SERVER_IMAGE` | `<registry>/kimina@sha256:<64-hex>` | `docker-integration-g1-g2` | Immutable digest for live Kimina server container (mutable tags & `0{64}` placeholders rejected fail-closed) |
| `ENABLE_LEAN_CI` | `'true'` (or use `workflow_dispatch`) | `lean-external-replay` | Enables the external Lean kernel replay job |
| `REQUIRE_LEAN_REPLAY` | `'true'` / `'false'` | `lean-external-replay` | When `'true'`, job fails closed unless `lake` + `lakefile` + `leanchecker` pass |
| `PG_TEST_URL` *(runtime secret/env on Docker/DB test host)* | `postgres://...` | Live G2/G3 PG RLS verification | Executes live PostgreSQL RLS multi-tenant tests (not mocked) |

### 2.2 Job Execution Sequence & Verification Checklist

| Order | GitHub Actions Job | Depends On | Key Commands Inside Job | Expected Artifact(s) | Pass Condition |
| :---: | :--- | :---: | :--- | :--- | :--- |
| **1** | `verify` | — | `npm ci --ignore-scripts`, `check:version`, `check:node-toolchain`, `check:lockfile -- --strict-integrity --forbid-ignored-bun-lock`, `test:security:lockfile-policy`, `lint`, `check:no-skips`, `scan:secrets`, `npm audit --audit-level=high`, `arch:check`, `arch:check-epistemic-authority`, `contracts:check`, `check-flag-expiry.ts --strict`, `build`, `build:server`, `build:runners`, `bundle:measure`, `test:legacy`, `test:coverage` (`41/41` shards; local baseline `90.51%` branches / `+93` margin), `audit:full`, `npm test`, `test:extended`, `test:phase15`, `test:mcp`, `./scripts/seal-integrity-sweep.sh` | Job logs | Exit `0`; global V8 coverage `>= 90%` (stmts/branches/funcs/lines); all 12 critical security modules `>= 90%`; `seal-integrity-sweep.sh` `0` violations |
| **2** | `python-qa` | — | `ruff check .`, `mypy schemas/ server/src/services/leancert/ scripts/verify-python-contracts.py tests/phase-14/python/`, `pytest --cov=schemas --cov=server/src/services/leancert --cov-report=term-missing`, `python3 scripts/verify-python-contracts.py` | Job logs | All 4 outcomes explicitly equal `success` (enforced by final gate step) |
| **3** | `release-provenance-g0` | `verify` | `npm ci --ignore-scripts`, `npm run sbom`, `./scripts/ci-provenance-g0.sh` (with `fetch-depth: 0`) | `release-provenance-g0`: `sbom.cdx.json`, `sbom.spdx.json`, `reports/g0-provenance-summary.json` | `status` is passed (not `blocked_no_git`), `gitSha == TARGET_SHA`, `lockfileSha256` matches regenerated `package-lock.json`, valid CycloneDX 1.5 & SPDX 2.3 |
| **4** | `docker-integration-g1-g2` | `verify` | `npm ci --ignore-scripts && npm run build:runners`, then `CI_RESOURCE_PROFILE=true READYZ_TIMEOUT_SEC=120 RUN_COMPOSE_STACK=true KIMINA_SERVER_IMAGE=<digest> ./scripts/ci-docker-gate.sh` piped via `tee reports/docker-gate-diagnostics.log` | `docker-integration-g1-g2`: `reports/docker-gate-summary.json`, `reports/docker-gate-diagnostics.log` (`if: always()`) | `overallStatus == "passed"` (not `blocked_no_docker`), compose isolation & non-root verified, Kimina digest verified, `lean-runner` healthy, live PostgreSQL RLS checks pass |
| **5** | `playwright-w4-collab` | `verify` | `npm run build && npm run build:server`, pinned Playwright Chromium (`npx --no-install playwright` post-Fase 4), live `node dist-server/server.mjs` (`NODE_ENV=production`, `CORS_ORIGINS=http://127.0.0.1:3000`, 4 random ephemeral tokens) on `:3000` (`/healthz`), `e2e/collab-w4.spec.mjs` | `playwright-w4-diagnostics` (`if: always()`): `reports/w4-smoke-summary.json`, `test-results/`, `/tmp/studio-server.log` | Two isolated Chromium contexts converge via real binary Yjs CRDT frames without disallowed `passcode` |
| **6** | `lean-external-replay` | `workflow_dispatch` or `ENABLE_LEAN_CI=true` | Probes `lake`, `leanchecker`, `SafeVerify`, `Comparator`; runs `lake env leanchecker` when `lakefile.lean`/`lakefile.toml` present | `lean-external-replay`: `reports/lean-external-replay-summary.json` | `commitSha == TARGET_SHA`; optional unless `REQUIRE_LEAN_REPLAY=true` (when `true`, `overallStatus == "passed"`, no `skipped_env`) |

### 2.3 Local Mirror Commands on an Authorized Docker / Lean Host
```bash
# Exact G0–G2 + W4 mirror commands for manual pre-flight on a clean checkout
git rev-parse HEAD
npm ci --ignore-scripts
npm run check:lockfile -- --strict-integrity --forbid-ignored-bun-lock
npm run build && npm run build:server && npm run build:runners
npm run sbom
./scripts/ci-provenance-g0.sh
RUN_COMPOSE_STACK=true KIMINA_SERVER_IMAGE=<registry>/kimina@sha256:<64-hex> ./scripts/ci-docker-gate.sh
npx --yes playwright test --config=playwright.config.mjs e2e/collab-w4.spec.mjs
./scripts/seal-integrity-sweep.sh
```

---

## 3. Formal Promotion Criteria (`2.3.0-rc` → `2.3.0-ga`)

Promotion is authorized **ONLY** when **every** condition below is satisfied on the **same immutable Git commit SHA**:

- [ ] **Clean Lockfile SRI Gate**: `package-lock.json` regenerated cleanly (without `--package-lock-only`), diff reviewed, and `npm run check:lockfile -- --strict-integrity --forbid-ignored-bun-lock` exits `0` (`0` missing `integrity`, `0` missing `resolved`).
- [ ] **Job `verify`**: Green on `TARGET_SHA` (including `audit:full`, `test:coverage >= 90%`, primary/extended/phase15/MCP suites, `bundle:measure` PASS with `O1 <= 100 KB` & `O2 <= 220 KB`, and `./scripts/seal-integrity-sweep.sh` `0` violations).
- [ ] **Job `python-qa`**: Green on `TARGET_SHA` (`ruff`, `mypy`, `pytest`, and `verify-python-contracts.py` all `success`).
- [ ] **Job `release-provenance-g0`**: Green on `TARGET_SHA` with real `gitSha`, verified `lockfileSha256`, and archived CycloneDX/SPDX SBOMs.
- [ ] **Job `docker-integration-g1-g2`**: Green on `TARGET_SHA` with immutable `KIMINA_SERVER_IMAGE` `@sha256:<64-hex>` digest and live PostgreSQL RLS verification.
- [ ] **Job `playwright-w4-collab`**: Green on `TARGET_SHA` (two-browser Chromium Yjs convergence E2E).
- [ ] **Job `lean-external-replay`**: Green if release policy sets `REQUIRE_LEAN_REPLAY=true`; otherwise explicitly recorded as `skipped_env` with release owner sign-off.
- [ ] **Epistemic Invariant Preserved**: `server/src/services/verification/hybrid-adjudicator.ts` remains the sole certifier (`verified: true` + `SEAL_KERNEL_VERIFIED_TIER5`).
- [ ] **Version Bump & Tag**: Bump `2.3.0-rc` → `2.3.0-ga` cleanly, re-run `npm run check:version`, re-run required CI on the tagged SHA, and archive all JSON reports alongside the release tag.
- [ ] **Out-of-Scope Confirmation**: **SonarCloud remains `EXCLUDED`** from this closure track; track separately under organization quality policy if required.

### Hold Rule
If **any** mandatory gate above reports `failed`, `blocked`, `blocked_no_git`, `blocked_no_docker`, or non-zero exit (including `check:lockfile -- --strict-integrity`), **`2.3.0-rc` stays on `HOLD`** and promotion to `2.3.0-ga` is **not** permitted.
