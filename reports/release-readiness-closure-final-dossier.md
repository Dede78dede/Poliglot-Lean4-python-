# Polyglot Code Studio `2.3.0-rc` — Dossier Finale di Chiusura Release-Readiness

**Data verifica**: `2026-12-21T21:32Z` *(Checkpoint finale di salvataggio)*  
**Versione autorizzata**: **`2.3.0-rc` (HOLD — promozione a `2.3.0-ga` NON autorizzata)**  
**Commit baseline dichiarato**: `c54c945fc29eebe029915f5531bef3ffd277adb6` (directory `.git` assente nel sandbox → `gitSha: UNAVAILABLE_NO_GIT`)  
**Runtime verificato**: `node v22.24.0`, `npm 10.9.9`, `python3 3.11.2`  
**Runbook operativo CI / lockfile**: [`reports/ci-and-lockfile-remediation-runbook.md`](ci-and-lockfile-remediation-runbook.md)  
**Esclusione esplicita di perimetro**: **SonarCloud (`EXCLUDED`)** per decisione confermata dell'utente (nessuna modifica a config SonarCloud, nessuna soppressione, nessuna dichiarazione di risoluzione).

---

## 1. Decisione di Rilascio

| Elemento | Stato | Motivazione |
| :--- | :---: | :--- |
| Qualità software verificabile in locale (static, architettura, autorità epistemica, policy non mutanti, build, bundle, copertura V8 sharded completa `35/35` >= 90%, suite 134–204, MCP, test UI senza warning `act`) | **PASS** | Tutti i controlli eseguibili nel container isolato hanno restituito exit code `0`. |
| Lockfile SRI stretto (`npm run check:lockfile -- --strict-integrity`) | **FAIL (EXIT 1)** | **130 voci di `package-lock.json` sono prive di `integrity` e `resolved`** (es. `@jridgewell/*`, `@monaco-editor/react`, `tinykeys`, `zod`, `tsx`, `tailwindcss`, `typescript`). File mantenuto **read-only**; procedura di rigenerazione pulita documentata nel runbook (mai `npm install --package-lock-only`). |
| Gate esterni (`.git`, Docker, `KIMINA_SERVER_IMAGE`, PostgreSQL live, `ruff`/`mypy`/`pytest`, Playwright Chromium, Lean/Kimina/replay live) | **BLOCKED / SKIPPED-ENV** | Infrastruttura e binari esterni non presenti in questo container. |
| **Promozione a `2.3.0-ga`** | **HOLD (`2.3.0-rc`)** | Non autorizzata finché tutti i gate obbligatori (`G0`–`G5`, `W4`, `--strict-integrity`) non passano su un unico commit SHA immutabile in CI esterna. |

---

## 2. Riepilogo Sprint di Chiusura Completati

### 2.1 Sprint 1–5 (Chiusura Iniziale)
- **Sprint 1**: Corretti tutti i finding statici Python (9 file attivi); fix `e2e/collab-w4.spec.mjs` (rimosso `passcode`, sync binario Yjs); aggiunta regressione `tests/e2e/sprint1-w4-auth-collab-regression.test.ts`.
- **Sprint 2**: Separazione `scripts/ci-provenance-g0.sh` (G0) vs `scripts/ci-docker-gate.sh` (G1/G2); rimossi digest `@sha256:0{64}` e token statici; aggiunto `tests/unit/sprint2-docker-gate-contracts.test.ts`.
- **Sprint 3**: Hardening `lean-runner-daemon.ts` e `lean-project-runner.ts` (smoke probe `elan run ... lean --stdin`, `EPIPE`, `buildAxiomAuditEnvelope` multi-dichiarazione con SHA-256); rebuild `docker/lean-runner/server.mjs` e `docker/femev-runner/server.mjs`.
- **Sprint 4**: Editor cablato su `POST /api/v1/lean/consensus` (`hybrid-adjudicator.ts` resta unico certificatore); hardening `lean-external-replay` in CI; suite `sprint4-consensus-ui-wiring.test.tsx` e `sprint4-consensus-api-guards.test.ts`.
- **Sprint 5**: Aggiunti `check:node-toolchain`, `check:lockfile`, `test:security:lockfile-policy` (non mutanti); sincronizzata documentazione di rilascio.

### 2.2 Sprint A–D (Gap Residui & Runbook CI)
- **Sprint A — Igiene script e pulizia warning test UI (`DONE`)**:
  - `scripts/seal-integrity-sweep.sh` reso direttamente eseguibile (`-rwxr-xr-x`); `./scripts/seal-integrity-sweep.sh` esce con `0` e `0` violazioni.
  - Eliminati i warning React `act(...)`, suspended resource e `jsdom` navigation in `tests/integration/frontend-wave10d-ui-branches.test.tsx` e `tests/integration/frontend-ui-wave6-app-core.test.tsx` (`2/2` file, `19/19` test PASS, **zero warning**).
- **Sprint B — Splitting chunk bundle (`DONE`)**:
  - `shared-core` (`121.41 KB` gzip) suddiviso in `vite.config.ts` in 3 layer coesi: `shared-foundation` (`21.74 KB` gzip), `studio-services` (`54.49 KB` gzip) e `studio-shell` (`44.98 KB` gzip).
  - **`O1 Max Chunk` chiuso**: **`121.41 KB` → `55.65 KB` gzip** (`react-vendor`, limite advisory `<= 100 KB`).
  - **`O2 Init Load`**: **`217.53 KB` gzip** (`<= 220 KB`, 7 script iniziali). **`Main Entry`**: **`5.85 KB` gzip** (`<= 180 KB`). **`O3 Delta`**: **`0.01 KB`** (`<= 0.5 KB`).
  - **`Total JS`**: **`386.89 KB` gzip** (resta 1 solo advisory legacy `retired-full-workspace <= 290 KB`, dichiarato trasparentemente in `reports/bundle-post-15.json`).
- **Sprint C — Copertura V8 sharded completa & matrice governance (`DONE`)**:
  - Allineato il test residuo `tests/integration/frontend-app-views-coverage.test.tsx` al flusso consensus-first default (`/api/v1/lean/consensus`, asserzioni `CONSENSUS CERTIFIED (TIER-5)` / `CONSENSUS UNCONFIRMED`).
  - **`npm run test:coverage` completato su tutti i `35/35` shard** (`93` file di test, **`707/707` test PASS**):
    - **Statements**: **`96.15%`** (`22080/22964`) `>= 90%` **PASS**
    - **Branches**: **`90%`** (`15663/17402`) `>= 90%` **PASS**
    - **Functions**: **`94.78%`** (`4141/4369`) `>= 90%` **PASS**
    - **Lines**: **`97.17%`** (`20957/21567`) `>= 90%` **PASS**
    - **Critical Security Modules Gate (`12/12` moduli `>= 90%` per file)**: **PASS** (`hybrid-adjudicator.ts`: lines `100%`, stmts `100%`, fn `100%`, br `94.66%`).
- **Sprint D — Runbook CI/lockfile e aggiornamento dossier finale (`DONE`)**:
  - Pubblicato [`reports/ci-and-lockfile-remediation-runbook.md`](ci-and-lockfile-remediation-runbook.md) con procedura di rigenerazione pulita di `package-lock.json`, ordine di esecuzione CI su un unico SHA e criteri di promozione `2.3.0-rc` → `2.3.0-ga`.
  - Aggiornati `reports/release-2.3.0-ga-checklist.md`, `reports/INDEX.md` e questo dossier finale mantenendo `2.3.0-rc` in **`HOLD`**.

---

## 3. Matrice Completa di Verifica (evidenza live `2026-12-21`)

### 3.1 Controlli di Governance, Sicurezza, Policy e Contratti

| Controllo / Comando | Esito | Evidenza Osservata |
| :--- | :---: | :--- |
| `npm run check:version` | **PASS** | `2.3.0-rc` coerente su 7 artefatti |
| `npm run check:node-toolchain` | **PASS** | Runtime `v22.24.0` e pinning `22.23.3` verificati su 8 file |
| `npm run check:lockfile` | **PASS (con warning)** | 724 voci, 28 prod dep bloccate esattamente, `sha256:2d6140173b7e7354...`; warning su `bun.lock` locale gitignored e **130 voci senza `integrity`/`resolved`** |
| `npm run check:lockfile -- --strict-integrity` | **FAIL (EXIT 1)** | Conferma fail-closed sulle **130 voci** senza `integrity` e **130 voci** senza `resolved` |
| `npm run test:security:lockfile-policy` | **PASS** | `10/10` (policy repo, CI SHA-pinned, non-mutazione SHA-256, 7 fixture negative avversariali) |
| `npm run check:no-skips` | **PASS** | `0` skip/todo/focus o direttive coverage-ignore |
| `npm run scan:secrets` | **PASS** | `0` leak su 852 file tracciati |
| `npm run audit` (`--audit-level=high`) | **PASS** | `found 0 vulnerabilities` *(rieseguito al checkpoint `2026-12-21T21:32Z`)* |
| `npm run arch:check` | **PASS** | 505 moduli TS/TSX (1743 import) e 561 moduli `depcruise` (1471 dipendenze), 0 violazioni |
| `npm run arch:check-epistemic-authority` | **PASS** | 505 file di produzione: autorità certificante unica `server/src/services/verification/hybrid-adjudicator.ts` |
| `./scripts/seal-integrity-sweep.sh` | **PASS** | `0` violazioni su tutti i 6 invarianti *(nota: lo snapshot del container può resettare `+x`; `ci.yml` esegue già `chmod +x` prima del lancio)* |
| `npm run contracts:check` | **PASS** | Parità Zod v4 ↔ Pydantic v2 ↔ OpenAPI 3.1.0 |
| `npm run check-flag-expiry:strict` | **PASS** | 50 feature flag attivi, 14 moduli archiviati, 0 flag scaduti |
| `python3 scripts/check-python-pep.py` | **PASS** | 9 file Python attivi, 0 errori, 0 warning |
| `python3 scripts/verify-python-contracts.py` | **PASS** | `14/14` test `stdlib-ast-parity` superati |
| `node --check e2e/collab-w4.spec.mjs` | **PASS** | Sintassi JS valida (browser E2E reale resta `BLOCKED`) |

### 3.2 Build, Bundle, Coverage V8, Gate Provenance & Suite Software

| Controllo / Suite | Esito | Evidenza Osservata |
| :--- | :---: | :--- |
| `compile_applet` (Vite build client) | **PASS** | Build client completata |
| `lint_applet` (`tsc` + `eslint src server shared server.ts scripts`) | **PASS** | Zero errori TS e ESLint |
| `npm run build:server` | **PASS** | `dist-server/server.mjs` (`1087.9 KB`) |
| `npm run build:runners` | **PASS** | `docker/lean-runner/server.mjs` (`17.8 KB`), `docker/femev-runner/server.mjs` (`9.8 KB`) |
| `npm run bundle:measure` (`reports/bundle-post-15.json`) | **PASS (1 advisory legacy)** | Main entry `5.85 KB` (<= 180 KB), **O1 Max Chunk `55.65 KB` (<= 100 KB, CHIUSO)**, **O2 Init Load `217.53 KB` (<= 220 KB)**, O3 Delta `0.01 KB` (<= 0.5 KB), Total JS `386.89 KB` (advisory legacy `retired-full-workspace <= 290 KB`) |
| `npm run test:coverage` (V8 sharded completa) | **PASS** | **`35/35` shard, `93` file, `707/707` test**: Stmts `96.15%`, Branches `90%`, Functions `94.78%`, Lines `97.17%`; **`12/12` moduli critici sicurezza `>= 90%`** |
| `npm test` (Suites 134–172) | **PASS** | `39/39` suite, `232` verifiche |
| `npm run test:extended` (Suites 173–200) | **PASS** | `28/28` suite, `137` verifiche (`19587ms`) |
| `npm run test:phase15` (Suites 201–204) | **PASS** | `4/4` suite, `21` verifiche |
| `npm run test:mcp` (Suite 156) | **PASS** | `6/6` verifiche MCP 2026-07-28 stateless |
| Test UI Sprint A (`wave10d` + `wave6-app-core`) | **PASS** | `2/2` file, `19/19` test, **zero warning `act`/navigation** |
| `./scripts/ci-provenance-g0.sh --allow-no-git` | **BLOCKED (onesto)** | `reports/g0-provenance-summary.json`: `status=blocked_no_git`, `gitSha=UNAVAILABLE_NO_GIT`, `lockfileSha256=2d614017...`, CycloneDX 1.5 (173 comp.) & SPDX 2.3 (174 pkg) validati |
| `./scripts/ci-docker-gate.sh` | **BLOCKED (onesto)** | `reports/docker-gate-summary.json`: `overallStatus=blocked_no_docker` |

### 3.3 Dettaglio Critical Security Modules Gate (`12/12 >= 90%` per file — Sprint C)

| Modulo | Lines | Statements | Functions | Branches | Esito |
| :--- | :---: | :---: | :---: | :---: | :---: |
| `shared/utils/safe-regexp.ts` | 100% | 100% | 100% | 96.82% | **PASS** |
| `shared/security/mcp-origin.ts` | 98.14% | 98.14% | 100% | 91.66% | **PASS** |
| `server/src/middleware/auth.ts` | 100% | 100% | 100% | 98.37% | **PASS** |
| `server/src/middleware/error-classifiers.ts` | 100% | 100% | 100% | 91.3% | **PASS** |
| `server/src/middleware/error-handler.ts` | 100% | 100% | 100% | 90% | **PASS** |
| `server/src/middleware/ownership.ts` | 100% | 100% | 100% | 96% | **PASS** |
| `server/src/middleware/rate-limit.ts` | 100% | 100% | 100% | 96.15% | **PASS** |
| `server/src/middleware/security-headers.ts` | 95.34% | 95.34% | 100% | 95% | **PASS** |
| `server/src/middleware/validate-request.ts` | 100% | 100% | 100% | 100% | **PASS** |
| `server/src/services/verification/hybrid-adjudicator.ts` | 100% | 100% | 100% | 94.66% | **PASS** |
| `server/src/services/verification/adjudicator-comparability.ts` | 98.57% | 98.61% | 100% | 96.55% | **PASS** |
| `server/src/services/verification/server-provenance.ts` | 100% | 98.8% | 100% | 97.2% | **PASS** |

---

## 4. Matrice Gate di Rilascio (`G0`–`G5`, `W4`, Replay, SonarCloud)

| Gate | Stato Finale nel Sandbox | Causa / Requisito per Sblocco in CI Esterna |
| :--- | :---: | :--- |
| **G0** (Provenance, Git SHA, SBOM, Lockfile) | **BLOCKED** | `.git` assente (`UNAVAILABLE_NO_GIT`) e **130 voci di `package-lock.json` prive di `integrity`/`resolved`**. Richiede checkout Git pulito + rigenerazione lockfile autorizzata + `check:lockfile -- --strict-integrity`. |
| **G1** (Build & Topology Docker Compose) | **BLOCKED** | Binario `docker` assente. Richiede runner CI con Docker daemon. |
| **G2** (Kimina live, `lean-runner`, PostgreSQL RLS live) | **BLOCKED** | Docker, variabile `KIMINA_SERVER_IMAGE` (`@sha256:<64-hex>`), `PG_TEST_URL` e runner Lean assenti. |
| **G3** (Persistenza multi-tenant SQLite/Memory + contratto RLS) | **PASS (offline)** | SQLite/Memory/contratto superati; verifica PostgreSQL live legata a G2. |
| **G4** (Segreti, Audit, RBAC, Autorità Epistemica) | **PASS** | `scan:secrets`, `audit`, `arch:check-epistemic-authority`, `./scripts/seal-integrity-sweep.sh` e suite 199/202 verdi. |
| **G5** (Typecheck, ESLint, Policy, Python QA, Coverage >=90%) | **BLOCKED (parziale)** | TS/ESLint/Policy/Suite 134–204/Coverage V8 `35/35` (`>= 90%`)/Python-stdlib verdi; `ruff`, `mypy`, `pytest` assenti nel container. |
| **W4** (E2E Playwright due browser Yjs CRDT) | **BLOCKED** | `playwright` e browser Chromium assenti. Il test di regressione HTTP/WS reale (`sprint1-w4-auth-collab-regression.test.ts`) è **PASS**. |
| **Lean External Replay** (`elan`, `lake`, `leanchecker`, `SafeVerify`, `Comparator`) | **SKIPPED-ENV / BLOCKED** | Binari Lean/checker esterni assenti. Il workflow CI fallisce chiuso se `REQUIRE_LEAN_REPLAY=true`. |
| **SonarCloud** | **EXCLUDED** | Escluso esplicitamente per ambito confermato dall'utente. |

---

## 5. Elementi Fuori Perimetro, Limiti Dichiarati e Advisory Residui

1. **SonarCloud (`EXCLUDED`)**: escluso dal lavoro; nessuna configurazione modificata, nessuna soppressione introdotta, nessun esito dichiarato.
2. **130 voci di `package-lock.json` prive di `integrity`/`resolved`**: debito reale di provenance rilevato da `npm run check:lockfile -- --strict-integrity` (exit `1`). File mantenuto read-only qui; vedi procedura completa di rigenerazione pulita nel [runbook](ci-and-lockfile-remediation-runbook.md).
3. **File `bun.lock` locale su disco**: presente nel container AI Studio ma correttamente elencato in `.gitignore` (non è il lockfile canonico CI, che resta `package-lock.json`).
4. **Advisory legacy unico sul bundle (`reports/bundle-post-15.json`)**: `Total JS 386.89 KB` vs target legacy `<= 290 KB` (`enforcement: retired-full-workspace`). L'advisory `O1 Max Chunk` (`121.41 KB` → `55.65 KB` gzip `<= 100 KB`) è stato **chiuso nello Sprint B**.
5. **Runtime `node:sqlite` sperimentale / `UNDICI-EHPA` warning**: normali warning runtime di Node 22 nei test backend.
6. **Assenza di verifica runtime Lean/Kimina end-to-end e dei 6 kernel reali**: la certificazione reale (`SEAL_KERNEL_VERIFIED_TIER5`) richiede container `kimina` e `lean-runner` attivi con toolchain `elan`.
7. **Assenza di Git/GitHub CLI**: nessuna verifica dei log storici di GitHub Actions, né push/tag/branch protection o verifica di `vars.KIMINA_SERVER_IMAGE` e `vars.REQUIRE_LEAN_REPLAY`.

---

## 6. Test Non Eseguiti nel Sandbox (con Cause e Motivazioni)

| Test / Controllo Non Eseguito | Categoria | Causa / Motivazione Specifica |
| :--- | :---: | :--- |
| `ruff check .` | `BLOCKED` (ambiente) | Binario `ruff` assente; coperto parzialmente da `python3 scripts/check-python-pep.py`. |
| `mypy schemas/ server/src/services/leancert/ ...` | `BLOCKED` (ambiente) | Binario `mypy` assente; coperto parzialmente da audit AST in `verify-python-contracts.py`. |
| `pytest --cov=...` | `BLOCKED` (ambiente) | Binario `pytest` assente; coperto parzialmente dai 14 test `unittest` in `verify-python-contracts.py`. |
| `playwright test e2e/collab-w4.spec.mjs` (due browser Chromium) | `BLOCKED` (ambiente) | `playwright` e Chromium assenti; regressione reale HTTP/WS Yjs `sprint1-w4-auth-collab-regression.test.ts` **PASS**. |
| `RUN_COMPOSE_STACK=true ./scripts/ci-docker-gate.sh` (G1/G2 live) | `BLOCKED` (ambiente) | Binario `docker` assente e `KIMINA_SERVER_IMAGE` non valorizzato con digest `@sha256:...`. |
| `lake env leanchecker`, `SafeVerify`, `Comparator`, probe live `elan`/`lean` | `SKIPPED-ENV` (ambiente) | Binari Lean/checker esterni assenti. |
| Test live PostgreSQL RLS (`PG_TEST_URL`) | `BLOCKED` (ambiente) | `psql` e `PG_TEST_URL` assenti; coperti test offline SQLite/Memory e contratti SQL/RLS. |
| `semgrep` / SAST esterno / CodeQL | `BLOCKED` (ambiente) | `semgrep` assente; CodeQL gira solo su GitHub Actions. |
| `npm run audit:full` (wrapper completo) | `DEFERRED` (conservazione) | Eseguiti individualmente tutti i suoi controlli chiave senza sovrascrivere il baseline scorecard locale; da eseguire in CI (`verify`). |
| `npm run sbom` (rigenerazione live SBOM) | `SKIPPED` (conservazione) | `sbom.cdx.json` e `sbom.spdx.json` esistenti validati da `ci-provenance-g0.sh`; da rigenerare dopo la rigenerazione pulita di `package-lock.json`. |
| `npm install --package-lock-only` | `FORBIDDEN` (policy) | Vietato esplicitamente per non eludere `integrity`/`resolved` in `package-lock.json`. |
| SonarCloud Quality Gate | `EXCLUDED` (scope) | Escluso esplicitamente per decisione dell'utente. |

---

## 7. Checkpoint Finale di Salvataggio (`2026-12-21T21:32Z`)

- **Metadati**: `metadata.json`, `index.html` (`<title>`, `description`, `og:title`, `og:description`) e `package.json` (`description`) risultano perfettamente allineati (`Polyglot Code Studio`, `2.3.0-rc`).
- **Feature Flag**: `50/50` flag attivi con parità esatta su `.env.example` (`0` mancanti, `0` extra, `0` mismatch), `14` moduli archiviati, `0` scaduti (`check-flag-expiry:strict`).
- **Docstring, JSDoc e Type Hints**: `11/11` file Python completi (docstring di modulo e funzioni pubbliche + type hint PEP 484); `0` occorrenze di `TODO`/`FIXME`/`@ts-ignore`/`@ts-nocheck`/`@ts-expect-error`/`: any`/`as any` nel codice di produzione TS/JS; aggiunto header JSDoc mancante a `server/src/services/lean-project-runner.ts`.
- **Documentazione Riallineata**: `README.md`, `CHANGELOG.md`, `docs/architecture/status.md`, `docs/architecture/feature-flags.md` (fix path registro e `useSyncExternalStore`), `docs/tech-debt-dashboard.md`, `docs/INDEX.md`, `reports/feature-flag-audit.md`, `reports/release-2.3.0-ga-checklist.md`, `reports/INDEX.md` e questo dossier finale.
- **Postura di Rilascio**: **`2.3.0-rc` in `HOLD`** fino alla rigenerazione pulita di `package-lock.json` (`--strict-integrity`) e al passaggio dei gate CI esterni su un unico commit SHA immutabile (**SonarCloud `EXCLUDED`**).

---

## 8. Passi Obbligatori Prima di Promuovere `2.3.0-rc` → `2.3.0-ga`

Seguire integralmente il runbook operativo [`reports/ci-and-lockfile-remediation-runbook.md`](ci-and-lockfile-remediation-runbook.md):

1. Rigenerare `package-lock.json` in modo pulito su un host Node 22/npm autorizzato e verificare `npm run check:lockfile -- --strict-integrity --forbid-ignored-bun-lock` con exit `0`.
2. Su un unico commit SHA immutabile in GitHub Actions: eseguire verdi `verify`, `python-qa`, `release-provenance-g0`, `docker-integration-g1-g2` (con `KIMINA_SERVER_IMAGE` `@sha256:<64-hex>` reale e `PG_TEST_URL`), `playwright-w4-collab` e, se richiesto, `lean-external-replay` (`REQUIRE_LEAN_REPLAY=true`).
3. Solo dopo che tutti i gate obbligatori risultano verdi sullo stesso SHA, promuovere `2.3.0-rc` → `2.3.0-ga` ed emettere il tag.
