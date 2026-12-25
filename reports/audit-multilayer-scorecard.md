# Multilayer Audit Scorecard

- **Generated**: 2026-12-25T18:04:48.745Z
- **Mode**: `full`
- **Overall Status**: **WARN**
- **Findings**: critical=0, high=0, medium=64, advisory=60

## Layer Summary

| Layer | Status | Time | Critical | High | Medium | Advisory | Key Notes |
| --- | --- | ---: | ---: | ---: | ---: | ---: | --- |
| L1 TS/TSX AST Structure & Complexity | **WARN** | 910ms | 0 | 0 | 64 | 56 | 551 files (98010 LOC), 4805 fns. >80L=184, >150L=55, CC>15=70, CC>25=0, emptyCatch=56 (cleanup=0, expected=56, other=0), asyncEffectNoCancel=0. |
| L2 Strict Typing & Cast Discipline | **WARN** | 606ms | 0 | 0 | 0 | 4 | any=0, asUnknownAs=0, nonNull=0, tsIgnore=0, eslintDisable=2 (0 unjustified), console=0, rawRegExp=0. |
| L3 Architecture & Business Separation | **PASS** | 5336ms | 0 | 0 | 0 | 0 | Zero dependency-cruiser or layer-boundary violations. Cross-layer imports: 0; fat routes: 0; fat hooks: 0. |
| L4 Compiled Artifacts (Client + Server) | **PASS** | 63ms | 0 | 0 | 0 | 0 | Client dist/: 22 JS chunks, O1=55.65KB, O2=218.11KB, total=391.71KB gzip. Server dist-server/ artifact verified. |
| L5 Python PEP, Ruff & Mypy | **SKIPPED-ENV** | 113ms | 0 | 0 | 0 | 0 | Checked 9 Python files: 0 error(s), 0 warning(s). SKIPPED-ENV optional tools not installed: ruff, mypy, pytest. |
| L6 Tests, Contracts & Scripts | **PASS** | 3007ms | 0 | 0 | 0 | 0 | Zero-skip policy passed. Contract parity (Zod <-> Pydantic <-> OpenAPI) passed. Inventory: 241 test files, 36 automation scripts. No live coverage-summary.json found (run npm run test:coverage to refresh). |
| L7 Governance, Security & Authority | **PASS** | 7794ms | 0 | 0 | 0 | 0 | Secret scan passed. Feature flag expiry passed. Version consistency passed. AST Epistemic authority passed. |

## Core Metrics & Ratchet Deltas

| Metric | Current | Delta vs Baseline |
| --- | ---: | ---: |
| `tsFiles` | 551 | +48 |
| `totalLoc` | 98010 | +6666 |
| `totalFns` | 4805 | +555 |
| `filesOver400` | 43 | -1 |
| `filesOver650` | 9 | -6 |
| `fnsOver80` | 184 | -27 |
| `fnsOver150` | 55 | -32 |
| `fnsCcOver15` | 70 | -37 |
| `fnsCcOver25` | 0 | -28 |
| `fnsParamsOver5` | 31 | +15 |
| `fnsParamsOver7` | 0 | 0 |
| `emptyCatchBlocks` | 56 | -20 |
| `emptyCatchUndocumented` | 0 | 0 |
| `emptyCatchCleanup` | 0 | -7 |
| `emptyCatchExpected` | 56 | -13 |
| `emptyCatchSwallowed` | 0 | 0 |
| `asyncUseEffectNoCleanup` | 0 | 0 |
| `anyNodes` | 0 | 0 |
| `asUnknownAs` | 0 | 0 |
| `nonNullAssertions` | 0 | -31 |
| `tsIgnoreCount` | 0 | 0 |
| `eslintDisableTotal` | 2 | 0 |
| `unjustifiedEslintDisable` | 0 | 0 |
| `consoleCalls` | 0 | 0 |
| `unsafeDynamicRegExp` | 0 | 0 |
| `tsconfigParityGaps` | 2 | 0 |
| `crossLayerImports` | 0 | 0 |
| `maxChunkGzipKb` | 55.65 | -38.65 |
| `initLoadGzipKb` | 218.11 | +27.53 |
| `clientBundleLeaks` | 0 | 0 |

## Top 10 Risk Hotspots

| File | Layer | LOC | Max Fn | Max CC | Double Casts | `!` | Empty Catch | Risk |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `src/components/auth/AuthModal.tsx` | client | 181 | 155 | 24 | 0 | 0 | 0 | 71.3 |
| `src/components/discovery/ProjectDiscoveryModal.tsx` | client | 335 | 305 | 12 | 0 | 0 | 0 | 69.8 |
| `src/components/project/FileExplorer.tsx` | client | 587 | 299 | 12 | 0 | 0 | 0 | 68.9 |
| `src/workers/pyodide.worker.ts` | client | 251 | 77 | 24 | 0 | 0 | 1 | 67.6 |
| `src/components/Layout/DesktopWorkspaceLayout.tsx` | client | 171 | 140 | 23 | 0 | 0 | 0 | 67 |
| `src/hooks/useWorkbenchOverlays.ts` | client | 208 | 193 | 19 | 0 | 0 | 0 | 67 |
| `src/components/navigation/CommandPalette.tsx` | client | 345 | 266 | 9 | 0 | 0 | 1 | 65.9 |
| `src/components/EditorPane.tsx` | client | 310 | 276 | 12 | 0 | 0 | 0 | 65.4 |
| `server/src/services/verification-formula.ts` | server | 224 | 116 | 24 | 0 | 0 | 0 | 65.4 |
| `src/services/memory/tier5-cold-storage.ts` | client | 319 | 74 | 15 | 0 | 0 | 3 | 65.1 |
