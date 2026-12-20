# Feature Inventory — Polyglot Code Studio (2.3.0-rc)

- **Generated**: 2026-12-14T13:05:07.556Z
- **Registered Feature Flags**: 50 (20 active by default, 30 opt-in/guarded)
- **Zero-Loss Convergence Policy**: Active and guarded modules remain cataloged and reachable.

| Flag | Default | Category | Phase | Owner | Behavior When Off | Expires At | Description |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `ENABLE_FEMEV` | `false` | `runtime` | 10.5 | `squad-runtime` | `503` | 2027-12-31T00:00:00Z | Framework Epistemologico per la Matematica Experimental-Visual |
| `ENABLE_PASTALEAN` | `false` | `runtime` | 10.6 | `squad-runtime` | `503` | 2027-12-31T00:00:00Z | Python to Lean 4 gradual typing transpiler |
| `ENABLE_LATEX_INGESTION` | `false` | `runtime` | 10.7 | `squad-runtime` | `503` | 2027-12-31T00:00:00Z | LaTeX mathematical statement ingestion |
| `ENABLE_LEANCERT` | `false` | `runtime` | 10.8 | `squad-runtime` | `503` | 2027-12-31T00:00:00Z | Certified numerical interval arithmetic verifier |
| `ENABLE_PROVEPY` | `false` | `tooling` | 10.8 | `squad-tooling` | `503` | 2027-12-31T00:00:00Z | Decorator-based Python function verification |
| `ENABLE_LEAN_FMT` | `false` | `tooling` | 10.8 | `squad-tooling` | `noop` | 2027-12-31T00:00:00Z | Lean source formatting service |
| `ENABLE_LEAN_FINDER_V2` | `true` | `runtime` | 10.8 | `squad-runtime` | `404` | 2027-12-31T00:00:00Z | Lean theorem declaration finder service |
| `ENABLE_LEANSEARCH_V2` | `true` | `runtime` | 10.8 | `squad-runtime` | `404` | 2027-12-31T00:00:00Z | Semantic search engine across Mathlib declarations |
| `ENABLE_LEANEXPLORE` | `true` | `runtime` | 10.8 | `squad-runtime` | `404` | 2027-12-31T00:00:00Z | Lean interactive explorer and navigation |
| `ENABLE_LEAN_ATLAS` | `false` | `tooling` | 10.8 | `squad-tooling` | `404` | 2027-12-31T00:00:00Z | Interactive blueprint atlas visualizer |
| `ENABLE_MCP_SERVER` | `false` | `runtime` | 10.3 | `squad-runtime` | `503` | 2027-12-31T00:00:00Z | Model Context Protocol server daemon |
| `ENABLE_MCP_HTTP_TRANSPORT` | `false` | `runtime` | 10.3 | `squad-runtime` | `503` | 2027-12-31T00:00:00Z | HTTP transport adapter for MCP messages |
| `ENABLE_LEAN_RESERVOIR` | `true` | `runtime` | 10.3 | `squad-runtime` | `404` | 2027-12-31T00:00:00Z | Lean package reservoir package discovery |
| `ENABLE_PAPERPROOF` | `false` | `runtime` | 10.9.5 | `squad-runtime` | `404` | 2027-12-31T00:00:00Z | Paperproof visual interactive proof graph |
| `ENABLE_MATHESIS` | `false` | `runtime` | 10.9.5 | `squad-runtime` | `503` | 2027-12-31T00:00:00Z | Mathesis automated reasoning provider |
| `ENABLE_EDUCATIONAL_MODE` | `false` | `tooling` | 10.9.5 | `squad-tooling` | `noop` | 2027-12-31T00:00:00Z | Educational scaffolding and tutor hints |
| `ENABLE_UNIFIED_SEARCH` | `true` | `runtime` | 10.9.7 | `squad-runtime` | `404` | 2027-12-31T00:00:00Z | Unified multi-runtime symbol and theorem search |
| `ENABLE_LSPEC_CI_TEMPLATE` | `false` | `tooling` | 10.9.7 | `squad-tooling` | `noop` | 2027-12-31T00:00:00Z | LSpec continuous integration workflow template |
| `ENABLE_MCP_DISCOVER` | `true` | `runtime` | 10.10 | `squad-runtime` | `503` | 2027-12-31T00:00:00Z | MCP tool and resource capability discovery |
| `ENABLE_MCP_STATELESS` | `true` | `runtime` | 10.10 | `squad-runtime` | `503` | 2027-12-31T00:00:00Z | Stateless execution mode for MCP tool invocation |
| `ENABLE_TOOL_SEARCH` | `false` | `runtime` | 10.10 | `squad-runtime` | `noop` | 2027-12-31T00:00:00Z | Dynamic tool search index for LLM agents |
| `ENABLE_MCP_GATEWAY` | `false` | `experiment` | 10.10 | `squad-experiment` | `503` | 2027-12-31T00:00:00Z | Multi-tenant MCP gateway proxy |
| `ENABLE_SKILL_BUNDLES` | `false` | `tooling` | 10.10 | `squad-tooling` | `noop` | 2027-12-31T00:00:00Z | Modular agent skill bundles loader |
| `ENABLE_DEEPSEEK_KIMI_MINIMAX` | `false` | `experiment` | 10.10 | `squad-experiment` | `503` | 2027-12-31T00:00:00Z | External frontier LLM provider connectors |
| `ENABLE_ACTIVITY_BAR` | `true` | `runtime` | 11.0.1 | `squad-runtime` | `404` | 2027-12-31T00:00:00Z | Left primary activity bar navigation |
| `ENABLE_FILE_MANAGER` | `true` | `runtime` | 11.0.1 | `squad-runtime` | `404` | 2027-12-31T00:00:00Z | Virtual file tree workspace manager |
| `ENABLE_DIFF_VIEWER` | `true` | `runtime` | 11.0.1 | `squad-runtime` | `404` | 2027-12-31T00:00:00Z | Side-by-side structural syntax diff viewer |
| `ENABLE_CONTEXT_ENGINE` | `false` | `experiment` | 11.0.1 | `squad-experiment` | `noop` | 2027-12-31T00:00:00Z | IDE context extraction and embedding engine |
| `ENABLE_LLM_CHAT` | `false` | `runtime` | 11.0.2 | `squad-runtime` | `404` | 2027-12-31T00:00:00Z | Assistant sidebar panel |
| `ENABLE_SETTINGS_UI` | `true` | `runtime` | 11.0.2 | `squad-runtime` | `404` | 2027-12-31T00:00:00Z | User settings and preferences modal |
| `ENABLE_AGENTIC_AUTOMATION` | `false` | `experiment` | 11.0.2 | `squad-experiment` | `noop` | 2027-12-31T00:00:00Z | Autonomous multi-step code refactoring loop |
| `ENABLE_PROJECT_SCAFFOLDING` | `true` | `runtime` | 11.0.2 | `squad-runtime` | `noop` | 2027-12-31T00:00:00Z | Lakefile and pyproject project template scaffolder |
| `ENABLE_LEAN_BEAM` | `false` | `experiment` | 11.1 | `squad-experiment` | `noop` | 2027-12-31T00:00:00Z | Speculative parallel tactic execution engine |
| `ENABLE_WORKSPACE_ARCHIVE` | `true` | `runtime` | 11.2 | `squad-runtime` | `503` | 2027-12-31T00:00:00Z | ZIP export and import for workspace sessions |
| `ENABLE_PAPERPROOF_PLAYBACK` | `false` | `tooling` | 11.2 | `squad-tooling` | `404` | 2027-12-31T00:00:00Z | Step-by-step interactive tactic replay |
| `ENABLE_OTEL_BROWSER` | `false` | `experiment` | 11.2 | `squad-experiment` | `noop` | 2027-12-31T00:00:00Z | OpenTelemetry browser telemetry collector |
| `ENABLE_OTEL_NODE` | `false` | `experiment` | 11.2 | `squad-experiment` | `noop` | 2027-12-31T00:00:00Z | OpenTelemetry Node.js server collector |
| `ENABLE_YJS_COLLABORATION` | `false` | `experiment` | 11.2 | `squad-experiment` | `noop` | 2027-12-31T00:00:00Z | Real-time collaborative CRDT editor sync |
| `ENABLE_REACT_COMPILER` | `false` | `experiment` | 11.3 | `squad-experiment` | `noop` | 2027-12-31T00:00:00Z | React 19 compiler automatic memoization |
| `ENABLE_VIRTUALIZED_LISTS` | `true` | `runtime` | 11.3 | `squad-runtime` | `noop` | 2027-12-31T00:00:00Z | Virtualized DOM list rendering for large datasets |
| `ENABLE_PROOF_REUSE` | `true` | `runtime` | 12 | `squad-runtime` | `noop` | 2027-12-31T00:00:00Z | Lemma cache and proof recycling index |
| `ENABLE_PROPOSAL_LOOP` | `false` | `experiment` | 12 | `squad-experiment` | `503` | 2027-12-31T00:00:00Z | Multi-agent proof generation proposal loop |
| `ENABLE_TRANSLATION_FIDELITY` | `true` | `runtime` | 12 | `squad-runtime` | `noop` | 2027-12-31T00:00:00Z | Formal fidelity checker for transpiled code |
| `ENABLE_LP2` | `false` | `experiment` | 12 | `squad-experiment` | `503` | 2027-12-31T00:00:00Z | Lean-Python-Polyglot intermediate representation |
| `ENABLE_TREETHINK` | `false` | `experiment` | 12 | `squad-experiment` | `noop` | 2027-12-31T00:00:00Z | Tree-search tactic exploration backend |
| `ENABLE_RESULT_ENVELOPE` | `true` | `runtime` | 13 | `squad-runtime` | `noop` | 2027-12-31T00:00:00Z | Standard RFC 9457 error and success envelope |
| `ENABLE_CONTRACT_PARITY` | `true` | `runtime` | 13 | `squad-runtime` | `noop` | 2027-12-31T00:00:00Z | TypeScript Zod to Python Pydantic contract parity check |
| `ENABLE_NOTEBOOK` | `true` | `runtime` | 13 | `squad-runtime` | `404` | 2027-12-31T00:00:00Z | Interactive dual-runtime notebook interface |
| `ENABLE_CONFIG_MANAGER` | `true` | `runtime` | 13 | `squad-runtime` | `noop` | 2027-12-31T00:00:00Z | Hierarchical configuration loader |
| `PIPELINE_STRICT_GOALS` | `false` | `policy` | 10.5 | `squad-core` | `noop` | 2027-12-31T00:00:00Z | Policy flag enforcing strict non-empty goal count in verification pipeline |
