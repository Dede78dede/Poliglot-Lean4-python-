# Feature Flag Governance & Audit Report (Phase 15 Pre-Flight 14.9.9)

**Date**: 2026-11-08 (re-verified live `2026-12-26T11:10:38Z`: `50/50` active, `14` archived module entries, `0` expired, `50/50` exact `.env.example` parity with `0` extra/`0` default diffs, `50/50` inventory rows matched against `shared/flags/feature-flag-registry.ts`)  
**Total Registered Flags**: 50  
**Flags with Assigned Owner**: 50 / 50 (100%)  
**Flags with Explicit behaviorWhenOff**: 50 / 50 (100%)  
**Flags Expiring within 90 Days**: 0  
**Status**: APPROVED & COMPLIANT  

---

## 1. Governance Policy (Pre-Flight 14.9.9 Invariant)

Every feature flag in Polyglot Code Studio adheres to the 4 governance pillars:
1. **Explicit Ownership**: Every flag is assigned to a responsible functional squad (`squad-runtime`, `squad-tooling`, `squad-experiment`, `squad-core`).
2. **Deterministic Off-Behavior**: When disabled, flags must explicitly state `behaviorWhenOff` (`503` for gated APIs/bridges, `404` for hidden resources, `noop` for non-breaking fallbacks).
3. **90-Day Expiry & Review Rule**: No feature flag may remain active indefinitely without review (new non-grandfathered flags obey the ADR-019 180-day maximum TTL). Once a feature is stabilized, the flag must be physically removed from codebase.
4. **CI Enforcement**: `npm run check-flag-expiry:strict` strictly fails build if any flag is expired, missing metadata, exceeds ADR-019 TTL, or sets an `experiment` flag to `true` by default.

---

## 2. Complete Inventory of Registered Flags (50 Flags)

| Flag Name | Owner | Phase | Category | Default | Behavior Off | Expires At | Audit Status |
|:---|:---|:---:|:---:|:---:|:---:|:---:|:---:|
| `ENABLE_FEMEV` | `squad-runtime` | 10.5 | runtime | `false` | `503` | 2027-12-31T00:00:00Z | Compliant |
| `ENABLE_PASTALEAN` | `squad-runtime` | 10.6 | runtime | `false` | `503` | 2027-12-31T00:00:00Z | Compliant |
| `ENABLE_LATEX_INGESTION` | `squad-runtime` | 10.7 | runtime | `false` | `503` | 2027-12-31T00:00:00Z | Compliant |
| `ENABLE_LEANCERT` | `squad-runtime` | 10.8 | runtime | `false` | `503` | 2027-12-31T00:00:00Z | Compliant |
| `ENABLE_PROVEPY` | `squad-tooling` | 10.8 | tooling | `false` | `503` | 2027-12-31T00:00:00Z | Compliant |
| `ENABLE_LEAN_FMT` | `squad-tooling` | 10.8 | tooling | `false` | `noop` | 2027-12-31T00:00:00Z | Compliant |
| `ENABLE_LEAN_FINDER_V2` | `squad-runtime` | 10.8 | runtime | `true` | `404` | 2027-12-31T00:00:00Z | Compliant |
| `ENABLE_LEANSEARCH_V2` | `squad-runtime` | 10.8 | runtime | `true` | `404` | 2027-12-31T00:00:00Z | Compliant |
| `ENABLE_LEANEXPLORE` | `squad-runtime` | 10.8 | runtime | `true` | `404` | 2027-12-31T00:00:00Z | Compliant |
| `ENABLE_LEAN_ATLAS` | `squad-tooling` | 10.8 | tooling | `false` | `404` | 2027-12-31T00:00:00Z | Compliant |
| `ENABLE_MCP_SERVER` | `squad-runtime` | 10.3 | runtime | `false` | `503` | 2027-12-31T00:00:00Z | Compliant |
| `ENABLE_MCP_HTTP_TRANSPORT` | `squad-runtime` | 10.3 | runtime | `false` | `503` | 2027-12-31T00:00:00Z | Compliant |
| `ENABLE_LEAN_RESERVOIR` | `squad-runtime` | 10.3 | runtime | `true` | `404` | 2027-12-31T00:00:00Z | Compliant |
| `ENABLE_PAPERPROOF` | `squad-runtime` | 10.9.5 | runtime | `false` | `404` | 2027-12-31T00:00:00Z | Compliant |
| `ENABLE_MATHESIS` | `squad-runtime` | 10.9.5 | runtime | `false` | `503` | 2027-12-31T00:00:00Z | Compliant |
| `ENABLE_EDUCATIONAL_MODE` | `squad-tooling` | 10.9.5 | tooling | `false` | `noop` | 2027-12-31T00:00:00Z | Compliant |
| `ENABLE_UNIFIED_SEARCH` | `squad-runtime` | 10.9.7 | runtime | `true` | `404` | 2027-12-31T00:00:00Z | Compliant |
| `ENABLE_LSPEC_CI_TEMPLATE` | `squad-tooling` | 10.9.7 | tooling | `false` | `noop` | 2027-12-31T00:00:00Z | Compliant |
| `ENABLE_MCP_DISCOVER` | `squad-runtime` | 10.10 | runtime | `true` | `503` | 2027-12-31T00:00:00Z | Compliant |
| `ENABLE_MCP_STATELESS` | `squad-runtime` | 10.10 | runtime | `true` | `503` | 2027-12-31T00:00:00Z | Compliant |
| `ENABLE_TOOL_SEARCH` | `squad-runtime` | 10.10 | runtime | `false` | `noop` | 2027-12-31T00:00:00Z | Compliant |
| `ENABLE_MCP_GATEWAY` | `squad-experiment` | 10.10 | experiment | `false` | `503` | 2027-12-31T00:00:00Z | Compliant |
| `ENABLE_SKILL_BUNDLES` | `squad-tooling` | 10.10 | tooling | `false` | `noop` | 2027-12-31T00:00:00Z | Compliant |
| `ENABLE_DEEPSEEK_KIMI_MINIMAX` | `squad-experiment` | 10.10 | experiment | `false` | `503` | 2027-12-31T00:00:00Z | Compliant |
| `ENABLE_ACTIVITY_BAR` | `squad-runtime` | 11.0.1 | runtime | `true` | `404` | 2027-12-31T00:00:00Z | Compliant |
| `ENABLE_FILE_MANAGER` | `squad-runtime` | 11.0.1 | runtime | `true` | `404` | 2027-12-31T00:00:00Z | Compliant |
| `ENABLE_DIFF_VIEWER` | `squad-runtime` | 11.0.1 | runtime | `true` | `404` | 2027-12-31T00:00:00Z | Compliant |
| `ENABLE_CONTEXT_ENGINE` | `squad-experiment` | 11.0.1 | experiment | `false` | `noop` | 2027-12-31T00:00:00Z | Compliant |
| `ENABLE_LLM_CHAT` | `squad-runtime` | 11.0.2 | runtime | `false` | `404` | 2027-12-31T00:00:00Z | Compliant |
| `ENABLE_SETTINGS_UI` | `squad-runtime` | 11.0.2 | runtime | `true` | `404` | 2027-12-31T00:00:00Z | Compliant |
| `ENABLE_AGENTIC_AUTOMATION` | `squad-experiment` | 11.0.2 | experiment | `false` | `noop` | 2027-12-31T00:00:00Z | Compliant |
| `ENABLE_PROJECT_SCAFFOLDING` | `squad-runtime` | 11.0.2 | runtime | `true` | `noop` | 2027-12-31T00:00:00Z | Compliant |
| `ENABLE_LEAN_BEAM` | `squad-experiment` | 11.1 | experiment | `false` | `noop` | 2027-12-31T00:00:00Z | Compliant |
| `ENABLE_WORKSPACE_ARCHIVE` | `squad-runtime` | 11.2 | runtime | `true` | `503` | 2027-12-31T00:00:00Z | Compliant |
| `ENABLE_PAPERPROOF_PLAYBACK` | `squad-tooling` | 11.2 | tooling | `false` | `404` | 2027-12-31T00:00:00Z | Compliant |
| `ENABLE_OTEL_BROWSER` | `squad-experiment` | 11.2 | experiment | `false` | `noop` | 2027-12-31T00:00:00Z | Compliant |
| `ENABLE_OTEL_NODE` | `squad-experiment` | 11.2 | experiment | `false` | `noop` | 2027-12-31T00:00:00Z | Compliant |
| `ENABLE_YJS_COLLABORATION` | `squad-experiment` | 11.2 | experiment | `false` | `noop` | 2027-12-31T00:00:00Z | Compliant |
| `ENABLE_REACT_COMPILER` | `squad-experiment` | 11.3 | experiment | `false` | `noop` | 2027-12-31T00:00:00Z | Compliant |
| `ENABLE_VIRTUALIZED_LISTS` | `squad-runtime` | 11.3 | runtime | `true` | `noop` | 2027-12-31T00:00:00Z | Compliant |
| `ENABLE_PROOF_REUSE` | `squad-runtime` | 12 | runtime | `true` | `noop` | 2027-12-31T00:00:00Z | Compliant |
| `ENABLE_PROPOSAL_LOOP` | `squad-experiment` | 12 | experiment | `false` | `503` | 2027-12-31T00:00:00Z | Compliant |
| `ENABLE_TRANSLATION_FIDELITY` | `squad-runtime` | 12 | runtime | `true` | `noop` | 2027-12-31T00:00:00Z | Compliant |
| `ENABLE_LP2` | `squad-experiment` | 12 | experiment | `false` | `503` | 2027-12-31T00:00:00Z | Compliant |
| `ENABLE_TREETHINK` | `squad-experiment` | 12 | experiment | `false` | `noop` | 2027-12-31T00:00:00Z | Compliant |
| `ENABLE_RESULT_ENVELOPE` | `squad-runtime` | 13 | runtime | `true` | `noop` | 2027-12-31T00:00:00Z | Compliant |
| `ENABLE_CONTRACT_PARITY` | `squad-runtime` | 13 | runtime | `true` | `noop` | 2027-12-31T00:00:00Z | Compliant |
| `ENABLE_NOTEBOOK` | `squad-runtime` | 13 | runtime | `true` | `404` | 2027-12-31T00:00:00Z | Compliant |
| `ENABLE_CONFIG_MANAGER` | `squad-runtime` | 13 | runtime | `true` | `noop` | 2027-12-31T00:00:00Z | Compliant |
| `PIPELINE_STRICT_GOALS` | `squad-core` | 10.5 | policy | `false` | `noop` | 2027-12-31T00:00:00Z | Compliant |

---

## 3. Activation Roadmap for Gated Flags (Phase 15 W1–W4)

| Wave | Feature Flag | Planned Action | Target Quarter |
|:---|:---|:---|:---:|
| **W1** | `ENABLE_OTEL_BROWSER`, `ENABLE_OTEL_NODE` | Connect to StructuredLogger & trace correlation | W1 |
| **W2** | `ENABLE_LEAN_BEAM` | Activate with HALF_OPEN circuit breaker validation | W2 |
| **W3** | `ENABLE_MATHESIS`, `ENABLE_LP2`, `ENABLE_TREETHINK` | Activate with runtime contract parity checks | W3 |
| **W4** | `ENABLE_YJS_COLLABORATION` | Activate with authenticated WebSocket signaling | W4 |
