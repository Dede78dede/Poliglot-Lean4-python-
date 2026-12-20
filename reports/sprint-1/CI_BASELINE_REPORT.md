# Sprint 1 CI Baseline Report (2.3.0-rc)

- **Generated**: 2026-12-14T13:05:07.557Z
- **Node Runtime**: `v22.23.5`
- **Git SHA**: `UNAVAILABLE_NO_GIT`
- **Lockfile SHA-256**: `2d6140173b7e7354d957e4c9a62a9dce482edc4cd59e1e515549065b8941bcbf`

## Sprint 1 Gates & Verification Results

| Check | Status | Notes |
| :--- | :--- | :--- |
| `npm ci --dry-run --ignore-scripts` | `PASS` | Lockfile synchronized (`pg@8.23.1`, `@google/genai@3.9.0`, `@testing-library/dom@10.4.2`) |
| `npm run check:version` | `PASS` | Single candidate version `2.3.0-rc` verified across 7 artifacts |
| `npm run lint` | `PASS` | `tsc --noEmit` (root, app, server) + ESLint 0 errors |
| `npm run check:no-skips` | `PASS` | Zero `.skip`/`.only`/`.todo` |
| `npm run scan:secrets` | `PASS` | Zero committed secrets |
| `npm audit --audit-level=high` | `PASS` | 0 vulnerabilities |
| `npm run arch:check` | `PASS` | Architecture & dependency-cruiser invariants passed |
| `npm run arch:check-epistemic-authority` | `PASS` | Baseline static sweep passed (AST upgrade scheduled in Sprint 2) |
| `npm run contracts:check` | `PASS` | TS Zod <-> JSON Schema <-> OpenAPI parity passed |
| `npm run test:phase15` (Suite 201) | `PASS` | 6/6 sub-tests passed across all 39 RouteManifest probes & 28 router modules |
| `npm test` (Suites 134–172) | `PASS` | Primary verification suite passed |
| `npm run test:extended` (Suites 173–200) | `PASS` | 28/28 suites, 137 checks passed |
| `npm run test:mcp` (Suite 156) | `PASS` | 6/6 MCP stateless compliance checks passed |
| `npm run test:coverage` | `PASS` | 400 source files — Stmts 96.14%, Branches 90.13%, Fn 93.77%, Lines 97.18% |
| Bundle Build & Measure | `PASS` | Main: 10.65 KB, Total JS: 346.96 KB, O2 Init: 195.66 KB |
| `npm run sbom` | `PASS` | CycloneDX (`sbom.cdx.json`) & SPDX (`sbom.spdx.json`) generated |
| Docker Compose Live Stack (`G1`/`G2`) | `BLOCKED_EXTERNAL_INFRA` | Docker daemon unavailable in sandbox; validated on CI host |
| Live PostgreSQL RLS (`G2`) | `BLOCKED_EXTERNAL_INFRA` | PostgreSQL daemon unavailable locally; scheduled in Sprint 3 + CI |
| Live Playwright Two-Browser (`W4`) | `BLOCKED_EXTERNAL_INFRA` | Chromium Playwright job scheduled in Sprint 4 CI workflow |
| Remote SonarCloud Scan (`S1.4`) | `BLOCKED_EXTERNAL_INFRA` | Workflow hardened (`npm ci --ignore-scripts`); awaits remote CI `SONAR_TOKEN` |
