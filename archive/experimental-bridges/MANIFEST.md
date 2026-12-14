# Archived Experimental Bridges & Legacy UI Components

Archived during **Sprint 6 — "UX Focus, Flag Pruning & Blueprint Dinamico"** (`2.3.0 GA`) to remove unused experimental scaffolding from active production bundles and prune dead feature flags (`62 -> 50`).

All archived modules remain preserved outside `src/`, `server/`, `shared/`, and active test globs for historical reference and can be restored selectively when backed by dedicated runner infrastructure.

## Inventory

### 1. Experimental Server Bridges (`server-bridges/`)
- `server-bridges/cramf/` — Experimental CRAMF retrieval augmentation bridge (`ENABLE_CRAMF`).
- `server-bridges/numpyspec/` — Early-stage NumPy dimension specification bridge (`ENABLE_NUMPYSPEC`).
- `server-bridges/nerodia/` — Experimental Nerodia Lean-Python C-extension bridge (`ENABLE_NERODIA`).
- `server-bridges/leanflow/` — LeanFlow multi-worker autoformalization prototype (`ENABLE_LEANFLOW`).
- `server-bridges/leanscreen/` — Pre-flight LeanScreen faithfulness heuristic prototype (`ENABLE_LEANSCREEN`).
- `server-bridges/lungo/` — Lungo multi-language codegen/export prototype (`ENABLE_LUNGO`).

### 2. Experimental Extensions (`duper-extension/`)
- `duper-extension/` — Standalone Duper Lean extension experiment (`ENABLE_DUPER` registry flag pruned; backend `ProofCoordinator` still honors env `ENABLE_DUPER` cleanly when enabled).

### 3. Legacy/Unused Frontend UI (`ui/`, `femev/`)
- `ui/MenuBar.tsx` + `ui/menu-bar.fixture.ts` — Legacy desktop MenuBar superseded by the streamlined 3-zone header + Command Palette (`Ctrl+K`) + Guided Core vs. Lab workflow bar.
- `femev/FemevLeanFlowTab.tsx`, `femev/FemevPastaLeanTab.tsx`, `femev/FemevNumericTab.tsx`, `femev/LungoExportModal.tsx` — Experimental drawer tabs/modal that pulled server-side bridge modules into the client bundle. Active FEMEV tabs retained: `Workflow`, `Paperproof`, `Timeline`, and `6-Kernel`.

### 4. Unused Client Tooling & Blueprint Exporters (`tooling/`)
- `tooling/linter.ts` — Heron linter client wrapper (`ENABLE_HERON`).
- `tooling/verso.ts` & `tooling/verso-blueprint-export.ts` — Verso literate blueprint exporter (`ENABLE_VERSO`).

### 5. Experimental Docker Stubs (`docker/`)
- `docker/heron-runner/` (`ENABLE_HERON`)
- `docker/leanflow-runner/` (`ENABLE_LEANFLOW`)

### 6. Historical Standalone Test Scripts (`tests/`)
- `tests/pastalean-lungo.test.ts` (Phase 10.6 Lungo coverage)
- `tests/leanflow-leanscreen.test.ts` (Phase 10.7 LeanFlow/LeanScreen coverage)
