# Release `2.3.0-ga` External Readiness & Sprint 6 Signoff Checklist

**Release Target**: `2.3.0-ga`  
**Previous Candidate**: `2.3.0-rc`  
**Architecture Baseline**: Sprint 6 ("UX Focus, Flag Pruning & Blueprint Dinamico") + Hybrid Multi-Tenant Persistence (`SQLite WAL` + `PostgreSQL RLS`)

---

## 1. Sprint 6 Client & Workbench Deliverables

- [x] **Dead Bridge Archival & Flag Pruning (`62 -> 50`)**: Legacy unused flags pruned and governance metadata audited (`check-flag-expiry:strict` passing).
- [x] **Shell Hook Modularization & Dynamic Witness Nodes**: `useWorkbenchShellState` split into focused hooks (`useWorkbenchBuffers`, `useWorkbenchExecution`, `useWorkbenchOverlays`) and dynamic `python_witness` nodes wired into `useDynamicBlueprint`.
- [x] **Guided Core vs. Lab Banner**: `GuidedCoreLabBanner.tsx` provides clean guided UX onboarding while isolating Lab tools behind explicit opt-in toggle.
- [x] **Bundle Budget Compliance (`< 350.00 KB` gzip)**: Client bundle pruned (`tailwind-merge` replaced, `fflate` tree-shaken, PyPI snapshot registry & LeanBeam stubs compacted, `shared-core` chunk splitting tuned) down to **~346.87 KB gzip**, preserving `O1 <= 100 KB`, `O2 <= 220 KB`, and `O3 <= 0.50 KB`.

---

## 2. Hybrid Multi-Tenant Persistence Architecture

- [x] **Self-Hosted Zero-Dep SQLite (`node:sqlite`)**: WAL-enabled relational store (`server/src/persistence/sqlite-persistence.ts`) persisting tenant users, chat sessions, and AES-256-GCM encrypted settings.
- [x] **Cloud Multi-Tenant PostgreSQL + RLS (`server/src/persistence/postgres-persistence.ts`)**: Migration `001_multi_tenant_rls.sql` enables `FORCE ROW LEVEL SECURITY` scoped by `current_setting('app.tenant_id', true)` inside parameterized `$1..$n` transactions.
- [x] **Tenant Isolation Guard**: `X-Tenant-Id` validated via `^[a-zA-Z0-9._-]{1,64}$` in `authMiddleware` and propagated across `auth`, `chat`, and `settings` routes.

---

## 3. External Release Gate Matrix (`G0`–`G5`)

| Gate | Scope | Automation Harness | Status |
| :--- | :--- | :--- | :--- |
| **G0** | Git SHA + Lockfile SHA-256 + SBOM Provenance | `.github/workflows/ci.yml` (`release-provenance-g0`) + `scripts/ci-docker-gate.sh` | Configured for CI `main` runner |
| **G1/G2** | Kimina Lean Server + Isolated `lean-runner` / `pantograph` | `.github/workflows/ci.yml` (`docker-integration-g1-g2`) + `docker-compose.yml` | Configured (`RUN_COMPOSE_STACK=true` in Docker host) |
| **W4** | Two-Client / Two-Browser Real-Time Yjs CRDT Collab (`/collab`) | `tests/e2e/sprint6-yjs-collab-ga.test.ts` + `e2e/collab-w4.spec.mjs` (`playwright-w4-collab`) | Live WS/CRDT E2E green locally; Playwright wired for Chromium CI |
| **G4** | Supply Chain, AES-256-GCM Settings, Strict Security Headers | `npm run scan:secrets`, `npm audit --audit-level=high`, `settings.ts` | Verified |
| **G5** | Contracts, Express 5, Typecheck, ESLint, >=90% V8 Coverage, Epistemic Sweep | `npm run lint`, `npm run test:coverage`, `npm test`, `npm run test:extended`, `scripts/seal-integrity-sweep.sh` | Verified |

---

## 4. Promotion Runbook (`2.3.0-rc` -> `2.3.0-ga`)

```bash
# 1. Verify full local gate suite
npm run lint && npm run arch:check && npm run arch:check-epistemic-authority && npm run contracts:check

# 2. Validate bundle & V8 coverage (>= 90%)
npm run build && npm run bundle:measure && npm run test:coverage

# 3. Execute external Docker + Playwright gates on CI / Docker host
RUN_COMPOSE_STACK=true RUN_PLAYWRIGHT_W4=true ./scripts/ci-docker-gate.sh
```
