# Polyglot Code Studio `2.3.0-rc` — Dossier Finale di Chiusura Release-Readiness

**Data verifica**: `2026-12-21T17:29Z`  
**Versione autorizzata**: **`2.3.0-rc` (HOLD — promozione a `2.3.0-ga` NON autorizzata)**  
**Commit baseline dichiarato**: `c54c945fc29eebe029915f5531bef3ffd277adb6` (directory `.git` assente nel sandbox → `gitSha: UNAVAILABLE_NO_GIT`)  
**Runtime verificato**: `node v22.24.0`, `npm 10.9.9`, `python3 3.11.2`  
**Esclusione esplicita di perimetro**: **SonarCloud (`EXCLUDED`)** per decisione confermata dell'utente (nessuna modifica a config SonarCloud, nessuna soppressione, nessuna dichiarazione di risoluzione).

---

## 1. Decisione di Rilascio

| Elemento | Stato | Motivazione |
| :--- | :---: | :--- |
| Qualità software verificabile in locale (static, architettura, autorità epistemica, policy non mutanti, build, suite 134–204, regressioni Sprint 1–4) | **PASS** | Tutti i controlli eseguibili nel container isolato hanno restituito exit code `0`. |
| Lockfile SRI stretto (`npm run check:lockfile -- --strict-integrity`) | **FAIL (EXIT 1)** | **130 voci di `package-lock.json` sono prive di `integrity` e `resolved`** (es. `@jridgewell/*`, `@monaco-editor/react`, `tinykeys`, `zod`, `tsx`, `tailwindcss`, `typescript`). Richiede rigenerazione pulita su host Node 22/npm autorizzato (mai `npm install --package-lock-only`). |
| Gate esterni (`.git`, Docker, `KIMINA_SERVER_IMAGE`, PostgreSQL live, `ruff`/`mypy`/`pytest`, Playwright Chromium, Lean/Kimina/replay live) | **BLOCKED / SKIPPED-ENV** | Infrastruttura e binari esterni non presenti in questo container. |
| **Promozione a `2.3.0-ga`** | **HOLD (`2.3.0-rc`)** | Non autorizzata finché tutti i gate obbligatori (`G0`–`G5`, `W4`, `--strict-integrity`) non passano su un unico commit SHA immutabile in CI esterna. |

---

## 2. Matrice Completa di Verifica (esecuzione live 2026-12-21)

### 2.1 Controlli di Governance, Sicurezza, Policy e Contratti

| Controllo / Comando | Esito | Evidenza Osservata |
| :--- | :---: | :--- |
| `npm run check:version` | **PASS** | `2.3.0-rc` coerente su 7 artefatti |
| `npm run check:node-toolchain` | **PASS** | Runtime `v22.24.0` e pinning `22.23.3` verificati su 8 file (`.nvmrc`, `.node-version`, Dockerfile x3, `package.json`, `package-lock.json`, `ci.yml`) |
| `npm run check:lockfile` | **PASS (con warning)** | 724 voci, 28 prod dep bloccate esattamente, `sha256:2d6140173b7e7354...`; warning su `bun.lock` locale gitignored e **130 voci senza `integrity`/`resolved`** |
| `npm run check:lockfile -- --strict-integrity` | **FAIL (EXIT 1)** | Conferma fail-closed sulle 130 voci senza `integrity`/`resolved` |
| `npm run test:security:lockfile-policy` | **PASS** | `10/10` (policy repo, CI SHA-pinned, non-mutazione SHA-256, 7 fixture negative avversariali) |
| `npm run check:no-skips` | **PASS** | `0` skip/todo/focus o direttive coverage-ignore (`tests/`, `e2e/`, `src/`, `server/`, `shared/`) |
| `npm run scan:secrets` | **PASS** | `0` leak su 853 file tracciati |
| `npm run audit` (`--audit-level=high`) | **PASS** | `found 0 vulnerabilities` |
| `npm run arch:check` | **PASS** | 505 moduli TS/TSX (1743 import) e 561 moduli `depcruise` (1471 dipendenze), 0 violazioni |
| `npm run arch:check-epistemic-authority` | **PASS** | 505 file di produzione: autorità certificante unica `server/src/services/verification/hybrid-adjudicator.ts` |
| `bash scripts/seal-integrity-sweep.sh` | **PASS** | `0` violazioni su tutti i 6 invarianti del sigillo epistemico |
| `npm run contracts:check` | **PASS** | Parità Zod v4 ↔ Pydantic v2 ↔ OpenAPI 3.1.0 |
| `npm run check-flag-expiry:strict` | **PASS** | 50 feature flag attivi, 14 moduli archiviati, 0 flag scaduti |
| `python3 scripts/check-python-pep.py` | **PASS** | 9 file Python attivi, 0 errori, 0 warning |
| `python3 scripts/verify-python-contracts.py` | **PASS** | `14/14` test `stdlib-ast-parity` superati |
| `node --check e2e/collab-w4.spec.mjs` | **PASS** | Sintassi JS valida (browser E2E reale resta `BLOCKED`) |

### 2.2 Build, Bundle, Gate Provenance & Suite Software

| Controllo / Suite | Esito | Evidenza Osservata |
| :--- | :---: | :--- |
| `compile_applet` (Vite build client) | **PASS** | Build client completata |
| `lint_applet` (`tsc` + `eslint src server shared server.ts scripts`) | **PASS** | Zero errori TS e ESLint |
| `npm run build:server` | **PASS** | `dist-server/server.mjs` (`1087.9 KB`) |
| `npm run build:runners` | **PASS** | `docker/lean-runner/server.mjs` (`17.8 KB`), `docker/femev-runner/server.mjs` (`9.8 KB`) |
| `npm run bundle:measure` | **PASS (2 advisory legacy)** | Main entry `5.8 KB` (<= 180 KB), Total JS `386.92 KB` (advisory legacy <= 290 KB), O1 Max Chunk `121.41 KB` (advisory <= 100 KB), O2 Init Load `217.68 KB` (<= 220 KB), O3 Delta `0.01 KB` (<= 0.5 KB) |
| `npm test` (Suites 134–172) | **PASS** | `39/39` suite, `232` verifiche osservate (`584ms`) |
| `npm run test:extended` (Suites 173–200) | **PASS** | `28/28` suite, `137` verifiche osservate (`10992ms`) |
| `npm run test:phase15` (Suites 201–204) | **PASS** | `4/4` suite, `21` verifiche osservate (`197355ms`) |
| `npm run test:mcp` (Suite 156) | **PASS** | `6/6` verifiche MCP 2026-07-28 stateless |
| Vitest mirato Sprint 1–4 (10 file) | **PASS** | `10/10` file, `62/62` test (`41.08s`): `sprint1-w4-auth-collab-regression`, `sprint2-docker-gate-contracts`, `sprint3-lean-runner-hardening`, `backend-runners-and-docker`, `sprint4-consensus-ui-wiring`, `sprint4-consensus-api-guards`, `sprint7-hooks-and-ui-coverage`, `frontend-wave10c-ui-branches`, `frontend-wave10d-ui-branches`, `frontend-ui-wave6-app-core` |
| `bash scripts/ci-provenance-g0.sh --allow-no-git` | **BLOCKED (onesto)** | `reports/g0-provenance-summary.json`: `status=blocked_no_git`, `gitSha=UNAVAILABLE_NO_GIT`, `lockfileSha256=2d614017...`, CycloneDX 1.5 (173 comp.) & SPDX 2.3 (174 pkg) validati |
| `bash scripts/ci-docker-gate.sh` | **BLOCKED (onesto)** | `reports/docker-gate-summary.json`: `overallStatus=blocked_no_docker` (nessun daemon Docker né `KIMINA_SERVER_IMAGE`) |

---

## 3. Matrice Gate di Rilascio (`G0`–`G5`, `W4`, Replay, SonarCloud)

| Gate | Stato Finale nel Sandbox | Causa / Requisito per Sblocco in CI Esterna |
| :--- | :---: | :--- |
| **G0** (Provenance, Git SHA, SBOM, Lockfile) | **BLOCKED** | `.git` assente (`UNAVAILABLE_NO_GIT`) e 130 voci di `package-lock.json` prive di `integrity`/`resolved`. Richiede checkout Git pulito + rigenerazione lockfile autorizzata + `check:lockfile -- --strict-integrity`. |
| **G1** (Build & Topology Docker Compose) | **BLOCKED** | Binario `docker` assente. Richiede runner CI con Docker daemon. |
| **G2** (Kimina live, `lean-runner`, PostgreSQL RLS live) | **BLOCKED** | Docker, variabile `KIMINA_SERVER_IMAGE` (`@sha256:<64-hex>`), `PG_TEST_URL` e runner Lean assenti. |
| **G3** (Persistenza multi-tenant SQLite/Memory + contratto RLS) | **PASS (offline)** | SQLite/Memory/contratto superati; verifica PostgreSQL live legata a G2. |
| **G4** (Segreti, Audit, RBAC, Autorità Epistemica) | **PASS** | `scan:secrets`, `audit`, `arch:check-epistemic-authority`, `seal-integrity-sweep.sh` e suite 199/202 verdi. |
| **G5** (Typecheck, ESLint, Policy, Python QA, Coverage >=90%) | **BLOCKED (parziale)** | TS/ESLint/Policy/Suite 134–204/Python-stdlib verdi; `ruff`, `mypy`, `pytest` assenti nel container. |
| **W4** (E2E Playwright due browser Yjs CRDT) | **BLOCKED** | `playwright` e browser Chromium assenti. Il test di regressione HTTP/WS reale (`sprint1-w4-auth-collab-regression.test.ts`) è **PASS**. |
| **Lean External Replay** (`elan`, `lake`, `leanchecker`, `SafeVerify`, `Comparator`) | **SKIPPED-ENV / BLOCKED** | Binari Lean/checker esterni assenti. Il workflow CI fallisce chiuso se `REQUIRE_LEAN_REPLAY=true`. |
| **SonarCloud** | **EXCLUDED** | Escluso esplicitamente per ambito confermato dall'utente. |

---

## 4. Elementi Fuori Perimetro, Limiti Dichiarati e Advisory

1. **SonarCloud (`EXCLUDED`)**: escluso dal lavoro; nessuna configurazione modificata, nessuna soppressione introdotta, nessun esito dichiarato.
2. **130 voci di `package-lock.json` prive di `integrity`/`resolved`**: limite reale di provenance rilevato da `npm run check:lockfile` (es. `@jridgewell/*`, `@monaco-editor/react`, `tinykeys`, `zod`, `tsx`, `tailwindcss`, `typescript`). Per policy di sicurezza non è stato eseguito `npm install --package-lock-only`; va rigenerato in modo pulito su host Node 22/npm autorizzato e validato con `npm run check:lockfile -- --strict-integrity`.
3. **File `bun.lock` locale su disco**: presente nel container AI Studio ma correttamente elencato in `.gitignore` (non è il lockfile canonico CI, che resta `package-lock.json`).
4. **Advisory legacy sul bundle (`reports/bundle-post-15.json`)**: `Total JS 386.92 KB` (advisory legacy `<= 290 KB`, enforcement `retired-full-workspace`) e `O1 Max Chunk 121.41 KB` (advisory legacy `<= 100 KB`). Lo stato di `bundle:measure` resta `PASS` perché `Main Entry 5.8 KB <= 180 KB`, `O2 Init Load 217.68 KB <= 220 KB` e `O3 Delta 0.01 KB <= 0.5 KB`.
5. **Runtime `node:sqlite` sperimentale**: i test backend SQLite emettono il normale `ExperimentalWarning: SQLite is an experimental feature` di Node 22.
6. **Warning React `act(...)` e `jsdom` navigation nei test UI legacy**: `frontend-wave10d-ui-branches.test.tsx` e `frontend-ui-wave6-app-core.test.tsx` emettono warning non bloccanti di `act(...)` su caricamenti asincroni/sospesi già esistenti; non mascherati né toccati fuori ambito.
7. **Permesso eseguibile su `scripts/seal-integrity-sweep.sh`**: invocato con `bash scripts/seal-integrity-sweep.sh` (non eseguibile direttamente con `./...` nel filesystem del container; il workflow CI esegue `chmod +x` prima di lanciarlo).
8. **Assenza di verifica runtime Lean/Kimina end-to-end e dei 6 kernel reali**: la correttezza end-to-end del percorso server `/api/v1/lean/consensus` è provata con mock/guardie fail-closed; la certificazione reale (`SEAL_KERNEL_VERIFIED_TIER5`) richiede container `kimina` e `lean-runner` attivi con toolchain `elan`.
9. **Assenza di Git/GitHub CLI**: nessuna verifica dei log storici di GitHub Actions, né push/tag/branch protection o verifica di `vars.KIMINA_SERVER_IMAGE` e `vars.REQUIRE_LEAN_REPLAY`.

---

## 5. Test Finora Evitati o Non Eseguiti in Questa Sessione (con Cause e Motivazioni)

| Test / Controllo Non Eseguito | Categoria | Causa / Motivazione Specifica |
| :--- | :---: | :--- |
| `ruff check .` | `BLOCKED` (ambiente) | Binario `ruff` non installato nel container isolato (`ABSENT` all'env probe). Sostituito parzialmente da `python3 scripts/check-python-pep.py`. |
| `mypy schemas/ server/src/services/leancert/ ...` | `BLOCKED` (ambiente) | Binario `mypy` non installato nel container. Sostituito parzialmente da audit AST strict in `verify-python-contracts.py`. |
| `pytest --cov=...` | `BLOCKED` (ambiente) | Binario `pytest` non installato nel container. Sostituito parzialmente dai 14 test `unittest` autonomi in `verify-python-contracts.py`. |
| `playwright test e2e/collab-w4.spec.mjs` (due browser Chromium) | `BLOCKED` (ambiente) | `playwright` e browser Chromium assenti. Sostituito a livello protocollo dal test reale HTTP/WS Yjs `tests/e2e/sprint1-w4-auth-collab-regression.test.ts` (**PASS**). |
| `RUN_COMPOSE_STACK=true ./scripts/ci-docker-gate.sh` (G1/G2 live) | `BLOCKED` (ambiente) | Binario `docker` assente e `KIMINA_SERVER_IMAGE` non valorizzato con digest `@sha256:...`. |
| `lake env leanchecker`, `SafeVerify`, `Comparator`, probe live `elan`/`lean` | `SKIPPED-ENV` (ambiente) | Binari Lean/checker esterni assenti nel container. |
| Test live PostgreSQL RLS (`PG_TEST_URL`) | `BLOCKED` (ambiente) | `psql` e variabile `PG_TEST_URL` assenti; coperti solo i test offline SQLite/Memory e i contratti SQL/RLS. |
| `semgrep` / analisi statica esterna SAST / CodeQL | `BLOCKED` (ambiente) | `semgrep` assente; CodeQL gira solo su GitHub Actions. |
| `npm run test:coverage` (sharded V8 coverage completa) | `DEFERRED` (tempo/risorse) | Non rieseguito integralmente in questo turno finale per evitare un'esecuzione molto lunga su 17 shard già certificati nella sessione precedente (nessun file sorgente modificato dopo Sprint 4/5 oltre ai nuovi script in `scripts/` e test mirati). Da rieseguire sul commit SHA finale in CI. |
| Suite completa `npm run test:vitest` (tutti i file fuori dai 10 eseguiti) | `DEFERRED` (mirato) | In questo turno sono state eseguite integralmente tutte le suite di verifica primarie/estese/Phase 15 (`71/71`, 390 controlli), MCP (`6/6`), e le 10 suite Vitest impattate da Sprint 1–4 (`62/62`). La run completa `vitest run` va eseguita su CI prima della GA. |
| `npm run audit:full` (multilayer audit completo) | `DEFERRED` (mirato) | Eseguiti individualmente i suoi componenti chiave (`check:version`, `check:node-toolchain`, `check:lockfile`, `test:security:lockfile-policy`, `check:no-skips`, `scan:secrets`, `audit`, `arch:check`, `arch:check-epistemic-authority`, `contracts:check`, `check-flag-expiry:strict`, `bundle:measure`, `seal-integrity-sweep.sh`). Non lanciato il wrapper `audit:full` per evitare riscrittura del baseline scorecard locale. |
| `npm run sbom` (rigenerazione live SBOM) | `SKIPPED` (conservazione) | Gli artefatti `sbom.cdx.json` e `sbom.spdx.json` esistenti sono già stati validati da `ci-provenance-g0.sh` (CycloneDX 1.5, 173 componenti; SPDX 2.3, 174 pacchetti); non rigenerati per non sovrascrivere hash/firme esistenti senza commit Git. |
| `npm install --package-lock-only` | `FORBIDDEN` (policy) | Vietato esplicitamente per non introdurre mutazioni non verificate o eludere `integrity`/`resolved` in `package-lock.json`. |
| SonarCloud Quality Gate | `EXCLUDED` (scope) | Escluso esplicitamente per decisione dell'utente. |

---

## 6. Passi Obbligatori Prima di Promuovere `2.3.0-rc` → `2.3.0-ga`

1. Rigenerare `package-lock.json` in modo pulito su un host Node 22/npm autorizzato e verificare `npm run check:lockfile -- --strict-integrity` con exit `0`.
2. Su un unico commit SHA pulito in GitHub Actions: eseguire verdi `verify` (inclusi `test:coverage`, `vitest run`, `audit:full`), `python-qa` (`ruff`, `mypy`, `pytest`), `release-provenance-g0`, `docker-integration-g1-g2` (con `KIMINA_SERVER_IMAGE` `@sha256:<64-hex>` reale e `PG_TEST_URL`), `playwright-w4-collab` e, se richiesto per release, `lean-external-replay` con `REQUIRE_LEAN_REPLAY=true`.
3. Solo dopo che tutti i gate obbligatori risultano verdi sullo stesso SHA, promuovere la versione da `2.3.0-rc` a `2.3.0-ga` ed emettere il tag.
