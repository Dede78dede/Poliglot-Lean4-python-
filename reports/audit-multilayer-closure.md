# Multilayer Audit Plan — Report di Chiusura

- **Stato Piano**: **CONCLUITO (with documented deferred structural & env items)**
- **Data Chiusura**: 2026-12-19
- **Versione Applicazione**: `2.3.0-rc`
- **Gate CLI**: `npm run audit:full` | `npm run audit:fast` | `npm run audit:baseline`
- **Baseline Iniziale Preservata**: `reports/audit-multilayer-baseline-initial.json`
- **Baseline Ratchet Attiva**: `reports/audit-multilayer-baseline.json`
- **Scorecard Live**: `reports/audit-multilayer-scorecard.md`

---

## 1. Confronto Metrico Iniziale → Finale

| Metrica | Baseline Iniziale | Finale | Delta | Target Piano | Stato |
| --- | ---: | ---: | ---: | --- | --- |
| `overallStatus` | `FAIL` | `WARN` | `critical=0, high=0` | `exit 0` | **PASS** |
| Findings `critical` | 0 | **0** | 0 | 0 | **PASS** |
| Findings `high` | 2 | **0** | **-2** | 0 | **PASS** |
| Findings `medium` | 207 | **151** | **-56** | Ratchet in discesa | **PASS** |
| Findings `advisory` | 218 | **130** | **-88** | Ratchet in discesa | **PASS** |
| `anyNodes` | 1 | **0** | **-1 (-100%)** | 0 assoluto | **PASS** |
| `asUnknownAs` | 52 | **0** | **-52 (-100%)** | ≤ 15 (-60%) | **PASS** |
| `nonNullAssertions` | 121 | **34** | **-87 (-71.9%)** | ≤ 40 (-60%) | **PASS** |
| `unjustifiedEslintDisable` | 1 | **0** | **-1 (-100%)** | 0 | **PASS** |
| `eslintDisableTotal` | 3 | **2** (entrambi giustificati) | -1 | Solo motivati | **PASS** |
| `tsIgnoreCount` | 0 | **0** | 0 | 0 assoluto | **PASS** |
| `consoleCalls` | 0 | **0** | 0 | 0 assoluto | **PASS** |
| `emptyCatchUndocumented` | 0 | **0** (83/83 documentati) | 0 | 0 non giustificati | **PASS** |
| `crossLayerImports` / cicli | 0 | **0** | 0 | 0 | **PASS** |
| `clientBundleLeaks` / segreti | 0 | **0** | 0 | 0 | **PASS** |
| `maxChunkGzipKb` (`O1`) | 107.91 KB | **88.95 KB** | **-18.96 KB** | ≤ 100 KB | **PASS** |
| `initLoadGzipKb` (`O2`) | 221.63 KB | **196.91 KB** | **-24.72 KB** | ≤ 220 KB | **PASS** |
| `fnsOver80` / `fnsOver150` | 210 / 92 | **205 / 91** | -5 / -1 | Ratchet | **PASS** |
| `fnsCcOver15` / `fnsCcOver25` | 110 / 43 | **109 / 40** | -1 / -3 | Riduzione hotspot puri | **DEFERRED** (UI/router residui) |

---

## 2. Stato per Layer (L1–L7)

| Layer | Stato Finale | Note Sintetiche |
| --- | --- | --- |
| **L1** TS/TSX AST Structure & Complexity | `WARN` (C:0 H:0) | 473 file (89.769 LOC), 4.137 funzioni; hotspot puri `settings-store.ts` (CC 108), `json-schema-exporter.ts` (CC 68), `streamable-http.ts` (CC 63), `contracts.ts` (CC 62) scomposti e usciti dalla Top 10. |
| **L2** Strict Typing & Cast Discipline | `WARN` (C:0 H:0 M:0) | `any=0`, `asUnknownAs=0`, `nonNull=34`, `tsIgnore=0`, `eslintDisable=2` (0 ingiustificati), `console=0`. |
| **L3** Architecture & Business Separation | `WARN` (C:0 H:0 M:0) | 0 violazioni `dependency-cruiser` e 0 import cross-layer. Advisory su 6 fat route e 2 fat hook. |
| **L4** Compiled Artifacts (Client + Server) | `PASS` (0/0/0/0) | `dist/` client: 20 chunk JS, `O1=88.95 KB`, `O2=196.91 KB`, totale `358.37 KB` gzip; `dist-server/server.mjs` (`1065.8 KB`) compilato e verificato. |
| **L5** Python PEP, Ruff & Mypy | `SKIPPED-ENV` | 7 moduli Python verificati con `scripts/check-python-pep.py` (0 errori, 0 warning); binari opzionali `ruff`, `mypy`, `pytest` non installati nel container. |
| **L6** Tests, Contracts & Scripts | `PASS` (0/0/0/0) | Policy zero-skip verde; parità contratti Zod ↔ Pydantic ↔ OpenAPI verde; 222 file test e 32 script censiti. |
| **L7** Governance, Security & Authority | `PASS` (0/0/0/0) | Secret scan verde, feature flag expiry verde, coerenza versione `2.3.0-rc` verde, AST epistemic authority verde. |

---

## 3. Verifiche Eseguite in Chiusura

- `compile_applet` (build produzione client Vite): **PASS**
- `lint_applet` (`tsc` su root + `tsconfig.app.json` + `tsconfig.server.json` + `eslint`): **PASS**
- `npm run build:server` (`dist-server/server.mjs`): **PASS** (`1065.8 KB`)
- `npm run audit:full` & `npm run audit:fast`: **PASS** (exit code `0`, zero regressioni)
- Suite Vitest eseguite nella sessione finale:
  - Unit / Architecture / Security / DB / Extended Suites 173–200 (chiusura): **10 file, 126 test PASS**
  - E2E / Property / Phase 15 (Suites 201–204) / Testing Discipline / When Operators (chiusura): **21 file, 103 test PASS**
  - Integration UI (`EditorPane`, `DiffViewer`, `FileExplorer`, `RecommendationsPanel`, pannelli/modali): **4 file, 16 test PASS**

---

## 4. Voci Residue Documentate (Fuori Perimetro di Refactoring Non Distruttivo)

1. **Strumenti Python opzionali (`L5`)**: `ruff`, `mypy` e `pytest` non sono presenti in questo container (eseguibili in CI/venv dedicato tramite `npm run lint:py` e `npm run test:py`).
2. **Parità `tsconfig` (`tsconfigParityGaps=3`)**: abilitare `exactOptionalPropertyTypes` su `tsconfig.server.json` produce oggi 104 errori di tipo; su root `tsconfig.json`, `noUncheckedIndexedAccess` e `exactOptionalPropertyTypes` producono rispettivamente 171 e 38 errori — lasciato invariato per evitare modifiche ampie non richieste.
3. **Hotspot strutturali UI / router (`CC > 25`)**: `src/App.tsx`, `StorageModal.tsx`, `AuthModal.tsx`, `WorkspaceGrid.tsx`, `SettingsModal.tsx`, `FileExplorer.tsx`, `server/src/routes/discovery.ts`, `server/src/routes/chat.ts`, `src/services/chat/chat-store.ts`, `src/workers/pyodide-opfs-cache.ts` (bloccati dal ratchet contro ulteriori crescite, pronti per sprint di split dedicato).
4. **Refresh `coverage-summary.json`**: `npm run test:coverage` è disponibile ma non rieseguito in chiusura per evitare timeout lunghi su shard multipli; la copertura V8 storica è referenziata in `reports/coverage-detailed.json`.
