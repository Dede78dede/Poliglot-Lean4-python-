# Multilayer Audit Scorecard

- **Generated**: 2026-12-24T16:48:38.114Z
- **Mode**: `fast`
- **Overall Status**: **WARN**
- **Findings**: critical=0, high=0, medium=119, advisory=108

## Layer Summary

| Layer | Status | Time | Critical | High | Medium | Advisory | Key Notes |
| --- | --- | ---: | ---: | ---: | ---: | ---: | --- |
| L1 TS/TSX AST Structure & Complexity | **WARN** | 907ms | 0 | 0 | 119 | 65 | 507 files (94426 LOC), 4409 fns. >80L=215, >150L=82, CC>15=111, CC>25=22, emptyCatch=64 (cleanup=4, expected=60, other=0), asyncEffectNoCancel=0. |
| L2 Strict Typing & Cast Discipline | **WARN** | 604ms | 0 | 0 | 0 | 34 | any=0, asUnknownAs=0, nonNull=30, tsIgnore=0, eslintDisable=2 (0 unjustified), console=0, rawRegExp=0. |
| L3 Architecture & Business Separation | **WARN** | 5016ms | 0 | 0 | 0 | 9 | Zero dependency-cruiser or layer-boundary violations. Cross-layer imports: 0; fat routes: 7; fat hooks: 2. |
| L7 Governance, Security & Authority | **PASS** | 7377ms | 0 | 0 | 0 | 0 | Secret scan passed. Feature flag expiry passed. Version consistency passed. AST Epistemic authority passed. |

## Core Metrics & Ratchet Deltas

| Metric | Current | Delta vs Baseline |
| --- | ---: | ---: |
| `tsFiles` | 507 | +4 |
| `totalLoc` | 94426 | +3082 |
| `totalFns` | 4409 | +159 |
| `filesOver400` | 45 | +1 |
| `filesOver650` | 15 | 0 |
| `fnsOver80` | 215 | +4 |
| `fnsOver150` | 82 | -5 |
| `fnsCcOver15` | 111 | +4 |
| `fnsCcOver25` | 22 | -6 |
| `fnsParamsOver5` | 18 | +2 |
| `fnsParamsOver7` | 1 | +1 |
| `emptyCatchBlocks` | 64 | -12 |
| `emptyCatchUndocumented` | 0 | 0 |
| `emptyCatchCleanup` | 4 | -3 |
| `emptyCatchExpected` | 60 | -9 |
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
| `src/components/chat/ChatPanel.tsx` | client | 770 | 349 | 26 | 0 | 0 | 0 | 104.4 |
| `server/src/runners/lean-runner-daemon.ts` | server | 979 | 122 | 43 | 0 | 0 | 0 | 104.3 |
| `src/components/project/FileExplorer.tsx` | client | 492 | 472 | 16 | 0 | 0 | 0 | 102.8 |
| `src/hooks/useAutoCorrection.ts` | client | 480 | 379 | 11 | 0 | 1 | 2 | 98.9 |
| `src/components/TopBar.tsx` | client | 402 | 353 | 22 | 0 | 0 | 0 | 96.9 |
| `shared/notebook/persistent-notebook-kernel.ts` | shared | 494 | 145 | 35 | 0 | 1 | 0 | 95.8 |
| `shared/proof/proposal-loop.ts` | shared | 322 | 260 | 27 | 0 | 0 | 0 | 93 |
| `shared/translation/lp2-adapter.ts` | shared | 865 | 177 | 33 | 0 | 0 | 0 | 92.6 |
| `src/components/secrets/SetupHelperPanel.tsx` | client | 371 | 324 | 15 | 0 | 1 | 1 | 90.6 |
| `src/components/memory/FiveTierMemoryDrawer.tsx` | client | 409 | 383 | 16 | 0 | 0 | 0 | 89.4 |
