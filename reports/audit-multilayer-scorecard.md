# Multilayer Audit Scorecard

- **Generated**: 2026-12-23T19:44:33.682Z
- **Mode**: `fast`
- **Overall Status**: **WARN**
- **Findings**: critical=0, high=0, medium=129, advisory=119

## Layer Summary

| Layer | Status | Time | Critical | High | Medium | Advisory | Key Notes |
| --- | --- | ---: | ---: | ---: | ---: | ---: | --- |
| L1 TS/TSX AST Structure & Complexity | **WARN** | 2138ms | 0 | 0 | 129 | 76 | 507 files (94208 LOC), 4365 fns. >80L=219, >150L=87, CC>15=117, CC>25=27, emptyCatch=75 (cleanup=7, expected=68, other=0), asyncEffectNoCancel=0. |
| L2 Strict Typing & Cast Discipline | **WARN** | 1426ms | 0 | 0 | 0 | 34 | any=0, asUnknownAs=0, nonNull=30, tsIgnore=0, eslintDisable=2 (0 unjustified), console=0, rawRegExp=0. |
| L3 Architecture & Business Separation | **WARN** | 11213ms | 0 | 0 | 0 | 9 | Zero dependency-cruiser or layer-boundary violations. Cross-layer imports: 0; fat routes: 7; fat hooks: 2. |
| L7 Governance, Security & Authority | **PASS** | 17567ms | 0 | 0 | 0 | 0 | Secret scan passed. Feature flag expiry passed. Version consistency passed. AST Epistemic authority passed. |

## Core Metrics & Ratchet Deltas

| Metric | Current | Delta vs Baseline |
| --- | ---: | ---: |
| `tsFiles` | 507 | +4 |
| `totalLoc` | 94208 | +2864 |
| `totalFns` | 4365 | +115 |
| `filesOver400` | 45 | +1 |
| `filesOver650` | 15 | 0 |
| `fnsOver80` | 219 | +8 |
| `fnsOver150` | 87 | 0 |
| `fnsCcOver15` | 117 | +10 |
| `fnsCcOver25` | 27 | -1 |
| `fnsParamsOver5` | 18 | +2 |
| `fnsParamsOver7` | 1 | +1 |
| `emptyCatchBlocks` | 75 | -1 |
| `emptyCatchUndocumented` | 0 | 0 |
| `emptyCatchCleanup` | 7 | 0 |
| `emptyCatchExpected` | 68 | -1 |
| `emptyCatchSwallowed` | 0 | 0 |
| `asyncUseEffectNoCleanup` | 0 | 0 |
| `anyNodes` | 0 | 0 |
| `asUnknownAs` | 0 | 0 |
| `nonNullAssertions` | 30 | -1 |
| `tsIgnoreCount` | 0 | 0 |
| `eslintDisableTotal` | 2 | 0 |
| `unjustifiedEslintDisable` | 0 | 0 |
| `consoleCalls` | 0 | 0 |
| `unsafeDynamicRegExp` | 0 | 0 |
| `tsconfigParityGaps` | 2 | 0 |
| `crossLayerImports` | 0 | 0 |

## Top 10 Risk Hotspots

| File | Layer | LOC | Max Fn | Max CC | Double Casts | `!` | Empty Catch | Risk |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `src/services/lean-executor.ts` | client | 292 | 171 | 31 | 0 | 0 | 3 | 111.7 |
| `src/workers/pyodide-opfs-cache.ts` | client | 532 | 56 | 13 | 0 | 0 | 9 | 106.4 |
| `src/components/chat/ChatPanel.tsx` | client | 770 | 349 | 26 | 0 | 0 | 0 | 104.4 |
| `server/src/runners/lean-runner-daemon.ts` | server | 979 | 122 | 43 | 0 | 0 | 0 | 104.3 |
| `src/components/debug/DebugModeDrawer.tsx` | client | 500 | 400 | 18 | 0 | 0 | 1 | 104 |
| `src/components/project/FileExplorer.tsx` | client | 492 | 472 | 16 | 0 | 0 | 0 | 102.8 |
| `src/components/OutputPane.tsx` | client | 243 | 233 | 33 | 0 | 0 | 0 | 100.9 |
| `src/hooks/useAutoCorrection.ts` | client | 480 | 379 | 11 | 0 | 1 | 2 | 98.9 |
| `shared/blueprint/blueprint-stub-generator.ts` | shared | 298 | 170 | 36 | 0 | 0 | 0 | 97.5 |
| `src/components/TopBar.tsx` | client | 402 | 353 | 22 | 0 | 0 | 0 | 96.9 |
