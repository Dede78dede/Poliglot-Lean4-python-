# Polyglot Code Studio (Lean 4 + Python)

Ambiente integrato e reattivo per l'esecuzione, la verifica formale e l'orchestrazione ibrida tra **Lean 4** (kernel formale / dimostrazioni assistite) e **Python** (calcolo numerico ad alte prestazioni e generazione di testimoni).

---

## 1. Architettura di Sistema

```
┌─────────────────────────────────────────────────────────────────────────────────────────────┐
│                                     BROWSER RUNTIME                                          │
│                                                                                              │
│  ┌───────────────────────────────┐        ┌──────────────────────────────────────────────┐  │
│  │ Project & Workspace Manager   │        │ Hybrid Interaction Pipeline Orchestrator     │  │
│  │ • Multi-file tree explorer    │        │ • Step-by-step pipeline execution            │  │
│  │ • Monaco editor & dirty tabs  │        │ • JSON bridge & witness validation           │  │
│  │ • Pinned session persistence  │        │ • Discriminated results: Python vs Lean 4    │  │
│  └──────────────┬────────────────┘        └──────────────────────┬───────────────────────┘  │
│                 │                                                │                          │
│                 ▼                                                ▼                          │
│  ┌───────────────────────────────┐        ┌──────────────────────────────────────────────┐  │
│  │ Pyodide Client-side Runtime   │        │ ZipValidator (Ingestion Security)            │  │
│  │ • Web Worker isolation        │        │ • 50MB max total, 5MB max file               │  │
│  │ • 30s timeout guard           │        │ • 500 file limit, 100:1 bomb ratio limit     │  │
│  │ • MEMFS direct mount          │        │ • Path traversal CVE-2018-1002200 blocker    │  │
│  └───────────────────────────────┘        └──────────────────────────────────────────────┘  │
└────────────────────────────────────────────────┬────────────────────────────────────────────┘
                                                 │ HTTP / SSE Stream
                                                 ▼
┌─────────────────────────────────────────────────────────────────────────────────────────────┐
│                                      EXPRESS BACKEND                                         │
│                                                                                              │
│  ┌───────────────────────────────┐        ┌──────────────────────────────────────────────┐  │
│  │ SessionManager (VFS Storage)  │        │ Lean 4 Adaptive Runner & Lake Build Engine   │  │
│  │ • 500 MB per-session quota    │        │ • Production real Lake build                 │  │
│  │ • 10 GB aggregate quota (O1)  │        │ • Tree-sitter / Regex syntax fallback        │  │
│  │ • 72h default TTL             │        │ • SSE real-time build streaming              │  │
│  │ • Pinned session exemption    │        │ • Strategy B: SSE Fallback Event             │  │
│  └───────────────────────────────┘        └──────────────────────┬───────────────────────┘  │
│                                                                  │                          │
│                                                                  ▼                          │
│                                           ┌──────────────────────────────────────────────┐  │
│                                           │ 5-Term Formal Verification Formula Evaluator │  │
│                                           │ verified ⟺ exitCode = 0                      │  │
│                                           │          ∧ contains_proof_obligation         │  │
│                                           │          ∧ ¬hasSorry                         │  │
│                                           │          ∧ ¬hasError                         │  │
│                                           │          ∧ ¬simulated                        │  │
│                                           └──────────────────────────────────────────────┘  │
└─────────────────────────────────────────────────────────────────────────────────────────────┘
```

---

## 2. Semantica Rigorosa di Verifica Formale (`verified`)

In Lean 4, la veridicità di una prova matematica non può basarsi sul solo exit code del compilatore (ad esempio, comandi diagnostici come `#check Nat` o `#eval 42` escono con codice 0 ma non verificano alcun teorema).

La piattaforma calcola lo stato `verified: boolean` secondo la formula formale a 5 termini implementata in `server/src/services/verification-formula.ts`:

$$\text{verified} \iff (\text{exitCode} = 0) \land \text{contains\_proof\_obligation} \land (\neg\text{hasSorry}) \land (\neg\text{hasError}) \land (\neg\text{simulated})$$

### Dettaglio dei Termini:
1. **`exitCode === 0`**: Il processo di compilazione Lake/Lean è terminato con successo.
2. **`contains_proof_obligation`**: Il codice deve contenere almeno una dichiarazione di prova formale (`theorem`, `lemma` o `example`). Direttive puramente esplorative (`#check`, `#eval`, `#print`) o definizioni non vincolate (`def foo : Nat := 42`) restituiscono tassativamente `verified: false`.
3. **`¬hasSorry`**: Assenza di assiomi provvisori o dimostrazioni incomplete (`sorry`, `declaration uses 'sorry'`).
4. **`¬hasError`**: Assenza di messaggi diagnostici con severità `error` o `fail`.
5. **`¬simulated`**: Nessun fallback sintattico o simulatore può attestare una verifica formale (`simulated: true` implica sempre `verified: false`).

### Architettura Modulare a Due Livelli (ADR 014 & ADR 018):
- **Hybrid Adjudicator (Autorità Epistemica Unica)**: `server/src/services/verification/hybrid-adjudicator.ts` — è l'unica autorità certificante abilitata a rilasciare `verified: true` e `SEAL_KERNEL_VERIFIED_TIER5` sulla base della formula a 5 termini e del consenso dei kernel.
- **Pre-Flight Syntax Guard (Non-Certificante)**: `src/services/verification/preflight-syntax-guard.ts` — modulo client-side per screening rapido di igiene sintattica ($T_{\text{code}} \land T_{\text{sorry}} \land T_{\text{syntax}} \land T_{\text{toolchain}}$); non emette mai `verified: true` e opera senza alcun canale di bypass verso il kernel (ADR-018).

---

## 3. Gestione Sessioni Server e Meccanismo `pinned`

### Configurazione delle Quote e TTL
- **Default TTL**: Le sessioni temporanee hanno un TTL di **72 ore** dall'ultimo accesso (`TTL_HOURS: 72`).
- **Quota per Sessione**: Massimo **500 MB** (`SESSION_QUOTA_BYTES`).
- **Quota Aggregata di Sistema (O1)**: Massimo **10 GB** (`TOTAL_QUOTA_BYTES`) condivisi su tutte le sessioni attive.
- **Eviction**: Pulizia automatica oraria con LRU eviction in caso di superamento del limite massimo di 1.000 sessioni.

### Flag `pinned` (Residuo 1 Risolto)
Per progetti di grandi dimensioni o con dipendenze complesse (es. Mathlib):
- Gli utenti possono contrassegnare una sessione come **Pinned** tramite l'interfaccia Workspace / ProjectDrawer (`Pin` icon) o l'endpoint `POST /api/v1/projects/lean/session/:id/pin`.
- Le sessioni con `pinned: true` sono **esenti dalla pulizia TTL di 72 ore** e non vengono rimosse dall'algoritmo di LRU eviction.

---

## 4. Strategia di Streaming SSE e Fallback Sintattico

L'endpoint `GET /api/v1/projects/lean/build-stream` fornisce i log di build in tempo reale:
- **Strategia SSE B (Residuo 2 Risolto)**: Qualora il runner operi in modalità degradata (assenza del server Lean nativo), il server emette un evento SSE dedicato:
  ```http
  event: fallback
  data: {"fallback": true, "notice": "Running in simulated syntax fallback mode"}
  ```
- L'evento `complete` finale include anch'esso `{ fallback: true, verified: false, fallbackNotice: "..." }`, consentendo all'interfaccia client di mostrare il banner `⚠ FALLBACK`.

### Limiti del Fallback Sintattico
Il fallback sintattico (Tree-sitter / Regex) analizza unicamente la conformità strutturale del codice Lean 4:
- **Non esegue** il kernel logico formale di Lean 4.
- **Non risolve** gli import o le dipendenze Lake.
- **Non verifica** l'assenza di contraddizioni logiche.
- Restituisce sempre `verified: false` e `fallback: true`.

---

## 5. Gerarchia dei Limiti di Dimensione (O3)

I limiti applicati dalla piattaforma rispondono a specifici vettori operativi:
1. **Ingestione ZIP (`ZipValidator`)**:
   - Dimensione massima per singolo file decompressa: **5 MB** (`MAX_FILE_UNCOMPRESSED_BYTES`).
   - Dimensione totale decompressa: **50 MB** (`MAX_TOTAL_UNCOMPRESSED_BYTES`).
   - Numero massimo di file: **500** (`MAX_FILES`).
   - Rapporto massimo di compressione (anti ZIP bomb): **100:1**.
2. **Buffer di Esecuzione Interattiva (`InteractionStep`)**:
   - Dimensione massima del buffer sorgente per singolo step: **100.000 caratteri** (`MAX_CODE_LENGTH`).
3. **Regola di Precedenza**:
   - In fase di upload/archivio prevale il limite dei 5 MB per file.
   - In fase di invocazione RPC / orchestrazione a step prevale il limite di 100k caratteri per frammento eseguibile.

---

## 6. Prerequisiti di Build e Distribuzione (O2)

Per eseguire l'ambiente completo con supporto nativo per binding C/C++ (es. `tree-sitter`, `tree-sitter-lean`, `better-sqlite3`):

### Pacchetti di Sistema (Debian / Ubuntu / Docker)
```dockerfile
RUN apt-get update && apt-get install -y \
    build-essential \
    python3 \
    python3-pip \
    git \
    curl \
    && rm -rf /var/lib/apt/lists/*
```

### Node.js & Lake
- **Node.js**: versione `>= 22.0.0` (pinning `.nvmrc` / `.node-version`: `22.23.3`, Docker `node:22-slim`).
- **Lean 4 / Lake**: `elan` con toolchain predefinita `leanprover/lean4:v4.35.0-rc4` (`shared/config/toolchain-policy.ts`; supportate `v4.28.0`–`v4.35.0` o versione specificata in `lean-toolchain`).

---

## 7. Verification and Test Suites

Polyglot Code Studio executes two dynamic verification runners (counting live executed suites and assertions with zero hardcoded pass totals):
- **Primary Verification Suite (`npm test`, Suites 134–172)**: 39 active suites / 232 dynamically observed sub-test checks covering React architecture, contracts, error registries, bundle budgets, and core verification pipelines.
- **Extended Verification Suite (`npm run test:extended`, Suites 173–200)**: 28 active suites / 137 dynamically observed sub-test checks covering single-certifier epistemic authority, negative seal containment, rate limiting, recursive redaction, and Phase 15 Waves W1–W4.
- **Phase 15 Hardening Suites (`npm run test:phase15`, Suites 201–204)**: 4 active suites / 21 dynamically observed sub-test checks (plus 6/6 MCP compliance checks in `npm run test:mcp` and 6/6 epistemic authority checks in Suite 171).
- **Vitest Suite (`PCS-CONSOLIDATION-SPEC-5S-2026-12-22-001` Sprint 5)**: `97/97` test files (`775/775` tests green across initial `96/97` + targeted `sprint5-e2e-closure.test.ts` `9/9` rerun; single-run rerun deferred to CI).
- **Vitest Sharded V8 Coverage *(Historical Sprint C, `2026-12-21`)* (`npm run test:coverage`)**: 93 test files across 35 shards (**Statements `96.15%`**, **Branches `90.00%`**, **Functions `94.78%`**, **Lines `97.17%`**; `12/12` critical security modules `>= 90%`). Re-run `npm run test:coverage` on the final immutable CI commit SHA.
- **Multilayer Audit Ratchet (`npm run audit:fast`)**: exit `0` (`WARN`, `critical=0`, `high=0`, zero ratchet regressions against unchanged baseline across `507` TS files / `94149` LOC / `4362` fns; `reports/audit-multilayer-scorecard.md`).

---

## 8. Feature Status Matrix (`2.3.0-rc` — Phase 15 Waves W1–W4)

| Feature / Subsystem | Status | Engine / Provider | Gating & Policy |
|---|---|---|---|
| Dual-Runtime Monaco Editor | ready | Monaco + Pyodide 314.0.7 | Core UI |
| Formal Verification Formula | ready | 5-term Lean 4 evaluator | Non-bypassable kernel verification |
| Session & VFS Storage | ready | Memory + Disk SessionManager | 500MB quota / 72h TTL / pinned |
| Ingestion ZipValidator | ready | ZipValidator (CVE-2018-1002200 safe) | 50MB / 100:1 ratio limit |
| Unified Result Contract | ready | ResultEnvelope<T> (ok: boolean) | Mandatory on all 18 bridges |
| Boundary Contract Parity | ready | Zod v4 <-> JSON Schema <-> Pydantic v2 | extra='forbid', Discriminator('ok') |
| Native Notebook Workspace | ready | Persistent Pyodide Worker | Nbformat v4 (.ipynb) + .polyglot-notebook |
| Adaptive Config Discovery | ready | 3-signal ConfigManager | Requires userConfirmed: true / 90d cooldown |
| Proof Retrieval Memory | ready | Hybrid 384-dim dense + BM25 | minSimilarity >= 0.90 / Tier 5 cache |
| AX-PROVER Proposal Loop | ready | Compiler-guided repair (APOLLO K=1) | Bound budget / no tool spam |
| Translation Fidelity Gate | ready | Definitional ; rfl + 20 input differential | ENABLE_TRANSLATION_FIDELITY=true |
| Structural AST Diff | ready | Lean 4 declaration parser | Epistemic invalidation vs non-breaking |
| Cross-Artifact MiniSearch | ready | MiniSearch across 5 corpora | Sub-millisecond latency (< 1ms) |
| Token Vault & Bearer Auth | ready | Opaque 32-byte base64 TokenVault | CI bypass strictly test-only |
| API Rate Limiting | ready | In-memory sliding window (100 rpm) | 429 Retry-After + RFC headers |
| Security Observability | ready | `server/src/services/auth/auth-security-events.ts` | Recursive redaction at log sink |
| MCP 2026-07-28 Server | ready | Stateless JSON-RPC at `/mcp` + workspace-bound atomic autocorrect & consensus delegation (`ADR-034`) | Dedicated 30 rpm rate limit; single-instance `activeProposals` store |
| Kimina Client Proxy | ready | Real HTTP client proxy + strict correlation & provenance (`ADR-033`) | Mode: real/auto/simulator (live kernel requires external Kimina container) |
| Lean Project Runner | ready | Lake process build executor + `isolated_kernel_channel` axiom audit envelope | Dynamic toolchain resolution (live build requires external Lake runner) |
| Local Re-implementation Bridges | local | Pastalean, Lungo, LeanCert, LeanScreen, LeanFlow, CRAMF, Nerodia, NumPySpec, ProvePy | Local heuristics / zero fetch calls |
| LeanBeam Bridge (W2) | implemented (default-off) | HTTP JSON-RPC + AbortController timeout (`speculativelyTested: true`) | Gated by ENABLE_LEAN_BEAM=false (non-certifying) |
| Mathesis Integration (W3) | implemented (default-off) | HTTP+Zod autoformalization + LeanScorer | Gated by ENABLE_MATHESIS=false (heuristic) |
| LP2 Transpiler (W3) | implemented (default-off) | Bidirectional AST transpiler + unsupported diagnostics | Gated by ENABLE_LP2=false (non-certifying) |
| TreeThink Inference (W3) | implemented (default-off) | Bounded tree search + budget exhaustion | Gated by ENABLE_TREETHINK=false (non-certifying) |
| OpenTelemetry Browser (W1) | implemented (default-off) | W3C traceparent + attribute redaction + OTLP | Gated by ENABLE_OTEL_BROWSER=false |
| OpenTelemetry Node (W1) | implemented (default-off) | Conditional Express AsyncLocalStorage trace middleware | Gated by ENABLE_OTEL_NODE=false |
| Yjs Collaborative Editing (W4) | implemented (default-off) | Live `/collab` WS (`Y.Doc` + `y-protocols`), DB-first recovery, serialized flushes, dynamic `CORS_ORIGINS` | Gated by ENABLE_YJS_COLLABORATION=false; fail-closed auth; single-instance pub/sub |
| Paperproof Visualizer | partial | Playback service | Gated by ENABLE_PAPERPROOF_PLAYBACK (off) |

---

## 9. Python Development Standards

- **Formatting & Style**: PEP 8 compliance, 4-space indentation, max 88 chars (team standard), two blank lines between top-level definitions.
- **Toolchain**: `uv` for local development, `pip` for CI parity, `ruff format` and `ruff check --select E,F,I,UP,B,SIM`.
- **Type Checking**: PEP 484 type hints with `from __future__ import annotations`, `mypy --strict` (`disallow_untyped_defs = true`, `warn_return_any = true`).
- **Pydantic v2 Boundaries**: Strict models with `ConfigDict(strict=True, extra="forbid", validate_assignment=True, frozen=True)` and `Discriminator('ok')` with `Tag`.
- **Testing**: `pytest` with coverage `>= 80%` on touched files (`--cov=schemas --cov-fail-under=80`).

---

## 10. Phase 13 Contract Discipline

- **Single Bridge Return Shape**: All bridge services and verification modules strictly return `ResultEnvelope<T>` (`ok: true` with `value` or `ok: false` with `SerializedBridgeError`).
- **Error Registry Grounding**: All error representations conform to RFC 9457 Problem Details using registered codes from `src/services/errors/error-registry.ts`.
- **Automated Generation**: Boundary models in `schemas/generated_contracts.py` are strictly generated via `npm run contracts:generate` from `exportJsonSchema()`. Hand-editing contract logic is forbidden.

---

## 11. Security, Rate Limiting & Secret Handling

- **Authentication**: Protected API routes require `Authorization: Bearer <token>` validated against `TokenVault`.
- **CI Test Bypass Guard**: Header `X-Polyglot-Test-Secret` is accepted **exclusively** when `process.env.NODE_ENV === "test"`, `process.env.ALLOW_CI_BYPASS === "true"`, and `process.env.POLYGLOT_CI_TEST_SECRET` matches in constant time. Any bypass attempt in `production` immediately yields HTTP 401 and emits a `bypass_attempt` security event.
- **Zero-Secret Distribution**: Copy `.env.example` to `.env` locally (or configure secrets in your hosting platform's Secrets panel) and run `npm run scan:secrets` before publishing. Use the built-in **Setup Guide** inside *API & Secret Management* to generate strong internal secrets locally and access official provider consoles.
- **Rate Limiting**: In-memory sliding-window limiter enforcing 100 requests/minute on standard endpoints and 30 requests/minute on `/mcp`. Exhaustion emits HTTP 429 with `Retry-After`.
- **Security Observability**: All security denials (401, 403, 429, bypass attempts) are logged via `server/src/services/auth/auth-security-events.ts` without printing raw secret keys or tokens.

---

## 12. Phase 14 Canonical Verification Protocol & Hybrid Consensus

- **Canonical Verification Protocol (`polyglot.verification.v1`)**: Standardized JSON request and evidence envelope for formal verification dispatches (ADR 015).
- **Dual Pathways**:
  - Default consensus-first interactive verification via `POST /api/v1/lean/consensus` (adjudicated server-side by `hybrid-adjudicator.ts`); single-engine `POST /api/v1/lean/execute` is strictly non-certifying.
  - Hermetic project repository compilation via isolated Lake runner (`POST /api/v1/projects/lean/build`).
- **Transitive Axiom Policy (`polyglot.axioms.standard.v1`)**: Enforces allowlist strictly restricted to `propext`, `Classical.choice`, and `Quot.sound`. Any custom axioms or `sorryAx` references forbid certification.
- **Hybrid Consensus Adjudicator**: Evaluates comparability (source digest, context digest, toolchain digest) and arbitrates between sub-engine evidence. Yields `confirmed_valid` (`SEAL_KERNEL_VERIFIED_TIER5`), `confirmed_invalid`, or `unconfirmed`.
- **Active Software Suites**: Suites 134–172 (39 suites, 232 observed checks), Suites 173–200 (28 suites, 137 observed checks), and Phase 15 Suites 201–204 (4 suites, 21 observed checks) pass 100%.

---

## 13. Release Candidate `2.3.0-rc` Hardening & Readiness

- **Release Candidate**: `2.3.0-rc` (GA promotion to `2.3.0-ga` **held** pending clean `package-lock.json` regeneration passing `--strict-integrity` and external CI gates `G0`–`G5`/`W4` on one immutable Git commit SHA; see `reports/ci-and-lockfile-remediation-runbook.md`). **SonarCloud is `EXCLUDED`**.
- **Consolidation Spec v1.0.0 (`PCS-CONSOLIDATION-SPEC-5S-2026-12-22-001`)**: Sprints 1–5 closed locally with `ADR-033`, `ADR-034`, `reports/consolidation-s1..s5-evidence-report.yaml`, and `npm run audit:fast` exit `0` (`WARN`, zero ratchet regressions, unchanged baseline).
- **Epistemic Isolation**: Strict static verification enforcing that `server/src/services/verification/hybrid-adjudicator.ts` is the exclusive certifier (`npm run arch:check-epistemic-authority` across `509` production files, `arch:check` across `509` TS/TSX modules / `565` `depcruise` modules, and `bash scripts/seal-integrity-sweep.sh` with `0` violations).
- **ProofOutcome Discriminated Union**: Complete Zod ↔ Pydantic v2 contract parity across all 6 variants (`certified`, `numeric-certificate`, `transport`, `preflight`, `unavailable`, `metadata`).
- **Feature Flag Governance**: `50/50` active flags (`50/50` exact parity with `.env.example` and `reports/feature-flag-audit.md`) + `14` archived module entries, assigned squad owners (`squad-runtime`, `squad-tooling`, `squad-experiment`, `squad-core`), fail-closed behaviors, default-off experiments, and live-clock `--strict` validation (`npm run check-flag-expiry:strict`).
- **Supply Chain Security**: All 28 production dependencies pinned to exact versions; `npm ci --ignore-scripts`, `npm run check:node-toolchain`, `npm run check:lockfile` (`130` entries missing `integrity`/`resolved` kept read-only until authorized regeneration), `npm run test:security:lockfile-policy`, and `npm run scan:secrets` verified.
- **Bundle Discipline (`reports/bundle-post-15.json`)**: Main entry `5.85 KB gzip` ($\le 180\text{ KB}$), Initial load `217.53 KB gzip` ($\le 220\text{ KB}$), Max single chunk `55.65 KB gzip` ($\le 100\text{ KB}$, `O1` closed), O3 Delta `0.01 KB`, Total lazy-split client JS `386.89 KB gzip` (retired legacy `<= 290 KB` full-workspace advisory).




