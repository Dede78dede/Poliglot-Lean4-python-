# Multilayer Audit Scorecard

- **Generated**: 2026-12-20T17:04:39.085Z
- **Mode**: `full`
- **Overall Status**: **WARN**
- **Findings**: critical=0, high=0, medium=130, advisory=120

## Layer Summary

| Layer | Status | Time | Critical | High | Medium | Advisory | Key Notes |
| --- | --- | ---: | ---: | ---: | ---: | ---: | --- |
| L1 TS/TSX AST Structure & Complexity | **WARN** | 1304ms | 0 | 0 | 130 | 76 | 503 files (91344 LOC), 4250 fns. >80L=211, >150L=87, CC>15=107, CC>25=28, emptyCatch=76 (cleanup=7, expected=69, other=0), asyncEffectNoCancel=0. |
| L2 Strict Typing & Cast Discipline | **WARN** | 870ms | 0 | 0 | 0 | 35 | any=0, asUnknownAs=0, nonNull=31, tsIgnore=0, eslintDisable=2 (0 unjustified), console=0, rawRegExp=0. |
| L3 Architecture & Business Separation | **WARN** | 6178ms | 0 | 0 | 0 | 9 | Zero dependency-cruiser or layer-boundary violations. Cross-layer imports: 0; fat routes: 7; fat hooks: 2. |
| L4 Compiled Artifacts (Client + Server) | **PASS** | 56ms | 0 | 0 | 0 | 0 | Client dist/: 20 JS chunks, O1=94.3KB, O2=190.58KB, total=359.82KB gzip. Server dist-server/ artifact verified. |
| L5 Python PEP, Ruff & Mypy | **SKIPPED-ENV** | 114ms | 0 | 0 | 0 | 0 | Checked 7 Python files: 0 error(s), 0 warning(s). SKIPPED-ENV optional tools not installed: ruff, mypy, pytest. |
| L6 Tests, Contracts & Scripts | **PASS** | 3321ms | 0 | 0 | 0 | 0 | Zero-skip policy passed. Contract parity (Zod <-> Pydantic <-> OpenAPI) passed. Inventory: 228 test files, 33 automation scripts. Coverage snapshot: stmts=96.2% branch=90.14% fn=94.76% lines=97.23%. |
| L7 Governance, Security & Authority | **PASS** | 9317ms | 0 | 0 | 0 | 0 | Secret scan passed. Feature flag expiry passed. Version consistency passed. AST Epistemic authority passed. |

## Core Metrics & Ratchet Deltas

| Metric | Current | Delta vs Baseline |
| --- | ---: | ---: |
| `tsFiles` | 503 | 0 |
| `totalLoc` | 91344 | 0 |
| `totalFns` | 4250 | 0 |
| `filesOver400` | 44 | 0 |
| `filesOver650` | 15 | 0 |
| `fnsOver80` | 211 | 0 |
| `fnsOver150` | 87 | 0 |
| `fnsCcOver15` | 107 | 0 |
| `fnsCcOver25` | 28 | 0 |
| `fnsParamsOver5` | 16 | 0 |
| `fnsParamsOver7` | 0 | 0 |
| `emptyCatchBlocks` | 76 | 0 |
| `emptyCatchUndocumented` | 0 | 0 |
| `emptyCatchCleanup` | 7 | 0 |
| `emptyCatchExpected` | 69 | 0 |
| `emptyCatchSwallowed` | 0 | 0 |
| `asyncUseEffectNoCleanup` | 0 | 0 |
| `anyNodes` | 0 | 0 |
| `asUnknownAs` | 0 | 0 |
| `nonNullAssertions` | 31 | 0 |
| `tsIgnoreCount` | 0 | 0 |
| `eslintDisableTotal` | 2 | 0 |
| `unjustifiedEslintDisable` | 0 | 0 |
| `consoleCalls` | 0 | 0 |
| `unsafeDynamicRegExp` | 0 | 0 |
| `tsconfigParityGaps` | 2 | 0 |
| `crossLayerImports` | 0 | 0 |
| `maxChunkGzipKb` | 94.3 | 0 |
| `initLoadGzipKb` | 190.58 | 0 |
| `clientBundleLeaks` | 0 | 0 |

## Top 10 Risk Hotspots

| File | Layer | LOC | Max Fn | Max CC | Double Casts | `!` | Empty Catch | Risk |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `src/workers/pyodide-opfs-cache.ts` | client | 532 | 56 | 13 | 0 | 0 | 9 | 106.4 |
| `src/components/chat/ChatPanel.tsx` | client | 770 | 349 | 26 | 0 | 0 | 0 | 104.4 |
| `src/components/debug/DebugModeDrawer.tsx` | client | 500 | 400 | 18 | 0 | 0 | 1 | 104 |
| `src/components/project/FileExplorer.tsx` | client | 492 | 472 | 16 | 0 | 0 | 0 | 102.8 |
| `src/hooks/useAutoCorrection.ts` | client | 480 | 379 | 11 | 0 | 1 | 2 | 98.9 |
| `shared/blueprint/blueprint-stub-generator.ts` | shared | 298 | 170 | 36 | 0 | 0 | 0 | 97.5 |
| `src/components/TopBar.tsx` | client | 402 | 353 | 22 | 0 | 0 | 0 | 96.9 |
| `server/src/runners/lean-runner-daemon.ts` | server | 442 | 145 | 37 | 0 | 0 | 0 | 95.8 |
| `shared/notebook/persistent-notebook-kernel.ts` | shared | 494 | 145 | 35 | 0 | 1 | 0 | 95.8 |
| `src/components/femev/TranslationPanel.tsx` | client | 312 | 274 | 27 | 0 | 0 | 0 | 95.1 |
