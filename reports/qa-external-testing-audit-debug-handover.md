# Handover Team QA / Test / Security — Test, Scan, Audit e Debug Esterni (`2.3.0-rc`)

**Data**: `2026-12-23`  
**Versione corrente**: `2.3.0-rc` (**`HOLD`** — promozione a `2.3.0-ga` **non** autorizzata finché tutti i gate obbligatori non risultano verdi su un unico commit SHA immutabile)  
**Repository**: `Dede78dede/Poliglot-Lean4-python-`  
**Esclusione esplicita**: **SonarCloud è `EXCLUDED`** per decisione confermata dell'utente (non configurare soppressioni, token o claim di risoluzione in questo perimetro).  
**Documenti collegati**: [`ci-and-lockfile-remediation-runbook.md`](ci-and-lockfile-remediation-runbook.md) · [`release-2.3.0-ga-checklist.md`](release-2.3.0-ga-checklist.md) · [`release-readiness-closure-final-dossier.md`](release-readiness-closure-final-dossier.md) · [`consolidation-s5-evidence-report.yaml`](consolidation-s5-evidence-report.yaml)

> [!IMPORTANT]
> Questo documento raccoglie **tutti i test, scan, audit, verifiche di sicurezza e procedure di debug** che **non sono stati eseguibili nel container isolato di sviluppo** (o che richiedono una riesecuzione pulita sullo SHA CI finale). Non modificare `package-lock.json` tramite `npm install --package-lock-only` e non indebolire mai `scripts/check-lockfile.ts --strict-integrity`.
>
> **Aggiornamento Post-CI #29 (`2026-12-26`, SHA `670c2c60`, run `51833682618`)**: `verify`, `python-qa`, `release-provenance-g0` e `CodeQL #40` risultano già **PASS** su CI esterna (da riconfermare sul `TARGET_SHA` finale). La causa critica **`EADDRINUSE`** in `dist-server/server.mjs` è stata **risolta e verificata in `NODE_ENV=production`**; i job `docker-integration-g1-g2` e `playwright-w4-collab` emettono ora diagnostica estesa (`reports/docker-gate-diagnostics.log`, `reports/docker-gate-summary.json`, `reports/w4-smoke-summary.json`, `if: always()`); `audit:full` (`2026-12-26T10:22:15Z`) e **`41/41` shard V8 (`90.51%` branch / `+93`)** sono già verdi localmente. Per il pacchetto completo aggiornato di invio al team vedi [`parallel-review-team-handover-2026-12-25.md`](parallel-review-team-handover-2026-12-25.md).

---

## 1. Inventario Ambiente di Sviluppo vs. Ambiente Esterno Richiesto

| Componente | Stato nel container isolato | Requisito per il team QA / CI esterna |
| :--- | :---: | :--- |
| `node` (`v22.24.0`) / `npm` | Presente | Node `22.x` (`.nvmrc` / `.node-version`: `22.23.3`), `npm@10.8.2` |
| `python3` | Presente (stdlib) | Python `>= 3.11` con `pydantic>=2.9.0` e dipendenze dev di `pyproject.toml` |
| `.git` / Git CLI / GitHub CLI | **Assente** (`UNAVAILABLE_NO_GIT`) | Checkout Git completo (`fetch-depth: 0`) su un unico `TARGET_SHA` |
| `ruff`, `mypy`, `pytest`, `hypothesis` | **Assenti** | Job CI `python-qa` o virtualenv dev locale |
| `docker` / Docker Compose | **Assente** | Host CI/QA con Docker daemon (risorse stack: Studio 2G, Kimina 8G, lean-runner 16G, Pantograph 8G) |
| `KIMINA_SERVER_IMAGE` (`@sha256:...`) | **Assente** | Immagine immutabile pinzata a digest `@sha256:<64-hex>` |
| `elan`, `lake`, `lean`, `leanchecker`, `SafeVerify`, `Comparator` | **Assenti** | Toolchain Lean 4 (`v4.35.0-rc4` default; supportate `v4.28.0`–`v4.35.0`) o runner self-hosted |
| `playwright` + Chromium | **Assenti** | Job CI `playwright-w4-collab` o macchina QA con browser Chromium |
| PostgreSQL live (`PG_TEST_URL` / `psql`) | **Assente** | Istanza PostgreSQL reale con Row-Level Security (RLS) abilitata |
| `semgrep` / CodeQL / SAST esterno | **Assente** | Scanner SAST su GitHub Actions / host sicurezza |
| `package-lock.json` SRI (`--strict-integrity`) | **FAIL (read-only)** | Rigenerazione pulita su host Node 22/npm con registry HTTPS ufficiale (`130` voci senza `integrity`/`resolved`) |
| `SonarCloud` | **`EXCLUDED`** | Fuori perimetro confermato |

---

## 2. Matrice Completa di Test, Scan, Audit e Verifiche Pendenti

| ID | Controllo / Suite | Stato Attuale | Causa / Prerequisito Mancante | Job CI / Comando Principale | Criterio di PASS |
| :--- | :--- | :---: | :--- | :--- | :--- |
| **QA-01** | Rigenerazione pulita `package-lock.json` + `--strict-integrity` | `BLOCKED` / `FAIL` | `130` voci prive di `integrity`/`resolved` (file lasciato read-only); `bun.lock` locale gitignored presente | `npm run check:lockfile -- --strict-integrity --forbid-ignored-bun-lock` | Exit `0`, `0` voci mancanti, `lockfileVersion: 3`, 28 prod pin invariati |
| **QA-02** | Provenance `G0` + rigenerazione SBOM CycloneDX/SPDX | `BLOCKED` | `.git` assente (`gitSha=UNAVAILABLE_NO_GIT`); SBOM da rigenerare dopo **QA-01** | Job `release-provenance-g0` (`npm run sbom && ./scripts/ci-provenance-g0.sh`) | `status == "passed"`, `gitSha == TARGET_SHA`, `lockfileSha256` aggiornato |
| **QA-03** | Lint Python (`ruff`) | `BLOCKED` | Binario `ruff` assente | Job `python-qa` (`ruff check .`) | Exit `0`, zero errori |
| **QA-04** | Type check Python strict (`mypy`) | `BLOCKED` | Binario `mypy` assente | Job `python-qa` (`mypy schemas/ server/src/services/leancert/ scripts/verify-python-contracts.py tests/phase-14/python/`) | Exit `0`, zero errori strict |
| **QA-05** | Test Python + property (`pytest` + `hypothesis` + coverage) | `BLOCKED` | Binari `pytest` / `hypothesis` / `pydantic` assenti | Job `python-qa` (`pytest --cov=schemas --cov=server/src/services/leancert --cov-report=term-missing`) | Exit `0`, coverage `>= 80%` su file toccati |
| **QA-06** | Audit multilayer completo L1–L7 (`audit:full`) | `DEFERRED` | Eseguito localmente solo `audit:fast` (WARN, exit `0`, 0 regressioni ratchet) per non sovrascrivere il baseline | Job `verify` (`npm run audit:full`) | Exit `0`, `critical=0`, `high=0`, nessuna regressione ratchet vs baseline |
| **QA-07** | Riesecuzione completa copertura V8 sharded (`>= 90%`) | `DEFERRED` | I numeri `35/35` shard (`93` file, `707/707` test) dello Sprint C sono **storici (`2026-12-21`)** e vanno rieseguiti dopo Consolidation Spec v1.0.0 | Job `verify` (`npm run test:coverage`) | Exit `0`; stmts/branches/fns/lines `>= 90%` globali e su `12/12` moduli critici di sicurezza |
| **QA-08** | Run singola end-to-end Vitest (`97/97` file) | `DEFERRED` | In Sprint 5 eseguiti `96/97` + rerun mirato del 97° file (`sprint5-e2e-closure.test.ts`, `9/9`) | `npm run test:vitest` | `97/97` file e tutti i test verdi in una singola esecuzione pulita |
| **QA-09** | Mutation testing differenziale & negative tests | `DEFERRED` | Da rieseguire sullo SHA finale dopo gli helper rifattorizzati in Sprint 5 | `npx tsx scripts/run-mutation-tests.ts` e `npm run test:negative` | Exit `0`, mutation score atteso `100%` sui guard critici |
| **QA-10** | Suite Phase 15 (`201–204`) | `DEFERRED` | Verifica fresca dedicata sul commit SHA finale | `npm run test:phase15` | Exit `0`, tutte le suite verdi |
| **QA-11** | Docker build & topologia isolata (`G1`) + stack live (`G2`) | `BLOCKED` | Binario `docker` e digest reale `KIMINA_SERVER_IMAGE` assenti | Job `docker-integration-g1-g2` (`RUN_COMPOSE_STACK=true KIMINA_SERVER_IMAGE=... ./scripts/ci-docker-gate.sh`) | `overallStatus == "passed"`, `/healthz` e `/readyz` (`"status":"ready"`) verdi |
| **QA-12** | PostgreSQL live + Row-Level Security multi-tenant (`G3`) | `BLOCKED` | `PG_TEST_URL` / istanza PostgreSQL reale assenti | Test di persistenza/RLS puntati a `DATABASE_URL`/`PG_TEST_URL` reale | Isolamento tenant dimostrato live su PG (lettura/scrittura cross-tenant bloccata) |
| **QA-13** | Playwright `W4` due browser Chromium (Yjs CRDT + auth) | `BLOCKED` | `playwright` e browser Chromium assenti | Job `playwright-w4-collab` (`npx --yes playwright test --config=playwright.config.mjs e2e/collab-w4.spec.mjs`) | Exit `0`, zero `pageerror`, convergence CRDT e persistenza reload verificate |
| **QA-14** | Lean 4 External Kernel Replay (`leanchecker`, `SafeVerify`, `Comparator`) | `SKIPPED-ENV` | Binari `elan`/`lake`/`leanchecker`/`SafeVerify`/`Comparator` assenti | Job `lean-external-replay` (`ENABLE_LEAN_CI=true`, `REQUIRE_LEAN_REPLAY=true` se obbligatorio) | Se `REQUIRE_LEAN_REPLAY=true`: `overallStatus == "passed"` in `reports/lean-external-replay-summary.json` |
| **QA-15** | SAST esterno (`semgrep` / CodeQL) & container image scan (Trivy/Grype) | `BLOCKED` | Scanner esterni non presenti nel container | Pipeline sicurezza org / GitHub Actions CodeQL | Zero finding Critical/High non giustificati |
| **QA-16** | Adapter distribuiti multi-istanza (pre-scale) | `BLOCKED` | Attualmente attivi in modalità single-instance fail-closed (nonce store, Yjs pub/sub, MCP `activeProposals`) | Test di integrazione su ambiente multi-replica quando gli adapter Redis/PG saranno collegati | Anti-replay nonce, sync Yjs e lifecycle proposte MCP consistenti cross-replica |
| **QA-17** | `npm install --package-lock-only` | `FORBIDDEN` | Vietato per policy (rischio elusione `integrity`/`resolved`) | *Mai eseguire* | N/A |
| **QA-18** | SonarCloud Quality Gate | `EXCLUDED` | Esclusione esplicita di perimetro | *Fuori perimetro* | N/A |

---

## 3. Prerequisiti, Variabili di Repository e Segreti di Test

### 3.1 Variabili GitHub Actions (`Settings → Secrets and variables → Actions`)
| Nome | Formato / Valore | Usata da | Note |
| :--- | :--- | :--- | :--- |
| `KIMINA_SERVER_IMAGE` | `<registry>/kimina@sha256:<64-hex>` | `docker-integration-g1-g2` | **Obbligatoria**. Tag mutabili (`:latest`) e digest placeholder `0{64}` vengono rifiutati fail-closed. |
| `ENABLE_LEAN_CI` | `'true'` | `lean-external-replay` | Attiva il job su push/PR (altrimenti disponibile via `workflow_dispatch`). |
| `REQUIRE_LEAN_REPLAY` | `'true'` / `'false'` | `lean-external-replay` | Se `'true'`, il job fallisce se `lake` + `lakefile` + `leanchecker` non completano con `passed`. |

### 3.2 Variabili d'Ambiente Runtime per E2E / Docker / DB Test Host
Non usare mai chiavi di produzione reali nei test; generare segreti effimeri da almeno 32 caratteri (`node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"`):

- `POLYGLOT_PROVENANCE_SECRET` (`>= 32` caratteri, obbligatorio in produzione/Docker)
- `POLYGLOT_SETTINGS_ENCRYPTION_KEY` (`>= 32` caratteri / key-ring, obbligatorio in produzione/Docker; in assenza/corruzione il server fallisce chiuso)
- `CORS_ORIGINS` (es. `http://localhost:3000,http://127.0.0.1:3000`; validazione dinamica fail-closed in produzione)
- `LEAN_RUNNER_AUTH_TOKEN` e `KIMINA_AUTH_TOKEN` (obbligatori per lo stack Docker `G1`/`G2`)
- `POLYGLOT_DB_DIALECT`: `sqlite` (per E2E `W4` con `POLYGLOT_SQLITE_PATH=data/ci-e2e.db`) oppure `postgres` (per test live RLS con `DATABASE_URL` / `PG_TEST_URL`)
- `ENABLE_YJS_COLLABORATION=true` (necessario per `e2e/collab-w4.spec.mjs`)
- `X-Polyglot-Test-Secret` / `ALLOW_CI_BYPASS`: **solo** in `NODE_ENV=test` con `ALLOW_CI_BYPASS=true`; in `NODE_ENV=production` deve sempre restituire HTTP `401` ed emettere evento `bypass_attempt`.

---

## 4. Playbook Operativo Passo-Passo (Copia e Incolla)

### Step A — Lockfile SRI & Provenance `G0` (QA-01, QA-02)
Seguire integralmente la checklist di diff in [`reports/ci-and-lockfile-remediation-runbook.md`](ci-and-lockfile-remediation-runbook.md) Sezione 1:
```bash
node -v && npm -v && git rev-parse HEAD && git status --short
test ! -f bun.lock && test ! -f yarn.lock && test ! -f pnpm-lock.yaml

cp package-lock.json /tmp/package-lock.before.json
rm -rf node_modules package-lock.json
npm install --ignore-scripts

npm run check:lockfile -- --strict-integrity --forbid-ignored-bun-lock
npm run test:security:lockfile-policy
npm run check:node-toolchain
npm run check:version

rm -rf node_modules && npm ci --ignore-scripts
npm audit --audit-level=high
npm run sbom
chmod +x scripts/ci-provenance-g0.sh && ./scripts/ci-provenance-g0.sh
```
> Verifica nel diff che `lockfileVersion` resti `3`, i 28 pin di produzione siano invariati, `dompurify: 3.5.1` sia preservato e `package.json` non presenti modifiche involontarie.

### Step B — Python QA Completo (QA-03, QA-04, QA-05)
```bash
python3 -m pip install --upgrade pip
python3 -m pip install \
  "pydantic>=2.9.0" "pytest>=8.0.0" "pytest-asyncio>=0.23.0" \
  "pytest-cov>=5.0.0" "hypothesis>=6.100.0" "ruff>=0.6.0" "mypy>=1.11.0"

ruff check .
mypy schemas/ server/src/services/leancert/ scripts/verify-python-contracts.py tests/phase-14/python/
pytest --cov=schemas --cov=server/src/services/leancert --cov-report=term-missing
python3 scripts/verify-python-contracts.py
```
File test Python presenti nel repo: `tests/phase-14/python/test_generated_contracts.py` e `tests/phase-14/python/test_parity.py`.

### Step C — Build, Audit Multilayer L1–L7, Coverage V8 Sharded & Test Suite (QA-06 → QA-10)
```bash
npm run lint
npm run check:no-skips && npm run scan:secrets
npm run arch:check && npm run arch:check-epistemic-authority && npm run contracts:check
npm run check-flag-expiry:strict

npm run build && npm run build:server && npm run build:runners && npm run bundle:measure
npm run audit:full

npm run test:vitest
npm run test:coverage
npm test && npm run test:extended && npm run test:phase15 && npm run test:mcp
npm run test:negative
npx tsx scripts/run-mutation-tests.ts

chmod +x scripts/seal-integrity-sweep.sh && ./scripts/seal-integrity-sweep.sh
```
**Controlli mirati sui nuovi moduli critici (`PCS-CONSOLIDATION-SPEC-5S-2026-12-22-001`)**:
- `tests/unit/sprint1-epistemic-integrity.test.ts` (envelope `isolated_kernel_channel`, correlazione Kimina, provenance server-side)
- `tests/unit/sprint2-legacy-migration.test.ts` (quarantena `legacy_unverified`, migrazione archivio staging, ledger v2)
- `tests/unit/sprint3-persistence-and-yjs-recovery.test.ts` e `tests/unit/sprint3-db-contract.test.ts` (recovery Yjs DB-first, flush serializzati, `CORS_ORIGINS`, quarantena `TokenVault`, `.settings.key`)
- `tests/unit/sprint4-mcp-operational-correctness.test.ts` (autocorrect atomico workspace-bound con rollback ledger, delega `ConsensusExecutionOrchestrator`)
- `tests/e2e/sprint5-e2e-closure.test.ts` e `tests/e2e/sprint5-release-hardening.test.ts`

### Step D — Docker Stack Live (`G1`/`G2`) & PostgreSQL RLS (`G3`) (QA-11, QA-12)
```bash
export KIMINA_SERVER_IMAGE="<registry>/kimina@sha256:<64-hex>"
export RUN_COMPOSE_STACK=true
chmod +x scripts/ci-docker-gate.sh
./scripts/ci-docker-gate.sh
```
Verifiche aggiuntive consigliate su stack attivo:
1. Confermare isolamento di `lean-isolated-net` (`internal: true`), `cap_drop: [ALL]`, `no-new-privileges:true`, nessun uso di `:latest`.
2. Confermare `curl -fsS http://127.0.0.1:3000/healthz` e `curl -fsS http://127.0.0.1:3000/readyz` (`"status":"ready"`).
3. Eseguire un probe di verifica Lean reale via `POST /api/v1/lean/consensus` (con auth Bearer valida) e confermare che:
   - un teorema valido senza `sorry` e con soli assiomi standard (`propext`, `Classical.choice`, `Quot.sound`) restituisca `verified: true` e `SEAL_KERNEL_VERIFIED_TIER5` **solo** da `hybrid-adjudicator.ts`;
   - codice con `sorry`/`admit` venga respinto con HTTP `422` (`preflight_blocked`);
   - codice con `axiom` custom non venga mai certificato.
4. Eseguire suite di persistenza con `POLYGLOT_DB_DIALECT=postgres` e `DATABASE_URL` / `PG_TEST_URL` reali verificando che due tenant distinti non possano leggere/modificare record altrui via RLS.

### Step E — Playwright `W4`: Collaborazione Yjs a Due Browser (QA-13)
```bash
npm run build
npx --yes playwright install chromium

POLYGLOT_DB_DIALECT=sqlite \
POLYGLOT_SQLITE_PATH=data/ci-e2e.db \
POLYGLOT_SETTINGS_ENCRYPTION_KEY="$(node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))")" \
POLYGLOT_PROVENANCE_SECRET="$(node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))")" \
ENABLE_YJS_COLLABORATION=true \
npm start >/tmp/studio-server.log 2>&1 &
SERVER_PID=$!
trap "kill $SERVER_PID 2>/dev/null || true" EXIT

for i in $(seq 1 30); do curl -fsS http://127.0.0.1:3000/healthz && break; sleep 2; done
npx --yes playwright test --config=playwright.config.mjs e2e/collab-w4.spec.mjs
```
Cosa verifica effettivamente `e2e/collab-w4.spec.mjs`:
- Autenticazione bootstrap (`username` + `password`, senza `passcode` vietato) e login;
- Rifiuto fail-closed di `?token=` in query string WebSocket;
- Rifiuto del replay di un `ticket` monouso già consumato;
- Sync binario Yjs live `A → B`, edit concorrenti offline e riconnessione/convergenza CRDT;
- Chiusura socket, reload pagina A e ricaricamento dello snapshot persistito;
- Zero `pageerror` su entrambi i browser context.

### Step F — Lean 4 External Kernel Replay (QA-14)
Su un host con `elan` e `lake` installati (e `lakefile.lean`/`lakefile.toml`):
```bash
elan toolchain list
lake --version
lake env leanchecker
# Se disponibili sull'host:
which SafeVerify && which Comparator
```
In GitHub Actions, lanciare `workflow_dispatch` con `ENABLE_LEAN_CI=true` (e `REQUIRE_LEAN_REPLAY=true` se richiesto dalla policy di rilascio) e verificare `reports/lean-external-replay-summary.json` sullo stesso `TARGET_SHA`.

### Step G — Scan di Sicurezza Esterni & Test di Hardening Negativi (QA-15, QA-16)
- **SAST / CodeQL / Semgrep**: eseguire sulle directory `src/`, `server/`, `shared/`, `scripts/`, `schemas/` (escludendo `node_modules/`, `dist/`, `dist-server/`).
- **Image scan (Trivy / Grype)**: scansionare le immagini prodotte da `Dockerfile`, `docker/lean-runner/Dockerfile`, `docker/pantograph/Dockerfile` e l'immagine pinzata `KIMINA_SERVER_IMAGE`.
- **Negative runtime check su ambiente staging**:
  - Invio di `X-Polyglot-Test-Secret` con `NODE_ENV=production` → deve restituire HTTP `401` e loggare `bypass_attempt` senza stampare segreti.
  - Invio di `POST /api/v1/lean/consensus` con campi client `kiminaEvidence`/`lakeEvidence` → deve restituire HTTP `400`.
  - Avvio con `data/tokens.json` corrotto → deve mettere in quarantena il file e fallire chiuso (nessun reset silenzioso).
  - Avvio in produzione senza `POLYGLOT_SETTINGS_ENCRYPTION_KEY` o con `CORS_ORIGINS` mancante/non valido → deve fallire chiuso.
  - Se si pianifica deploy multi-replica: verificare la sostituzione degli store single-instance (nonce anti-replay, Yjs room pub/sub, MCP `activeProposals`) con adapter distribuiti atomici.

---

## 5. Guida al Debug e Troubleshooting Rapido

| Sintomo / Errore | Causa Probabile | Comando Diagnostico | Azione / Fix Corretto |
| :--- | :--- | :--- | :--- |
| `Permission denied` su `./scripts/seal-integrity-sweep.sh` | Alcuni snapshot perdono il bit eseguibile (`+x`) | `ls -l scripts/seal-integrity-sweep.sh` | Eseguire `chmod +x scripts/seal-integrity-sweep.sh` oppure `bash scripts/seal-integrity-sweep.sh` |
| `check:lockfile -- --strict-integrity` esce `1` (`130` voci) | `package-lock.json` generato incompleto senza `integrity`/`resolved` | `npm run check:lockfile` | Seguire lo **Step A** (rigenerazione pulita su Node 22 + registry HTTPS). **Mai** usare `--package-lock-only` |
| Warning `Local gitignored 'bun.lock' detected` | Residuo locale dell'ambiente AI Studio | `ls -la bun.lock` | Assicurarsi che **non** sia tracciato in Git né presente sull'host CI pulito (`--forbid-ignored-bun-lock`) |
| `ci-docker-gate.sh` fallisce su `KIMINA_SERVER_IMAGE` | Variabile vuota, tag `:latest`, o digest `0{64}` | `echo "$KIMINA_SERVER_IMAGE"` | Fornire un digest reale `@sha256:<64-hex>` verificato dal registry |
| Stack Docker non raggiunge `/readyz` entro 60s | Timeout avvio Kimina/Lean/Pantograph o RAM insufficiente | `docker compose ps && docker compose logs --tail=100` | Verificare RAM disponibile (stack fino a ~34G combinati), `LEAN_RUNNER_AUTH_TOKEN`, `KIMINA_AUTH_TOKEN`, salute di `lean-isolated-net` |
| Endpoint Lean restituiscono `verified: false` e `fallback: true` | Runner reale o Kimina irraggiungibile / mancante | Controllare header `X-Lean-Fallback: true`, `LEAN_RUNNER_MODE`, `KIMINA_MODE`, smoke probe `elan run ... lean --stdin` | Comportamento fail-closed intenzionale: **non** forzare mai `verified: true`; ripristinare il container kernel reale |
| `e2e/collab-w4.spec.mjs` fallisce su auth o WS | `ENABLE_YJS_COLLABORATION` non `'true'`, `CORS_ORIGINS` restrittivo, chiave settings mancante, o riuso di `ticket` monouso | Ispezionare `/tmp/studio-server.log` e artifact `test-results/` (`trace: retain-on-failure`) | Avviare con le env var dello **Step E**; verificare `http://127.0.0.1:3000/healthz` prima di lanciare Playwright |
| `audit:full` fallisce per regressione ratchet | Nuova violazione AST/complessità/catch vuoto/cast rispetto a baseline | Consultare `reports/audit-multilayer-scorecard.md` | Risolvere il debito nel codice. **Non** eseguire `npm run audit:baseline` per nascondere regressioni |
| `npm run test:coverage` va in OOM | Heap Node insufficiente per i 35+ shard V8 | Controllare `NODE_OPTIONS` e RAM host | `scripts/run-coverage-sharded.ts` imposta `--max-old-space-size=1536` sequenziale; eseguire su runner con `>= 4–8 GB` RAM libera |
| Warning runtime `node:sqlite` sperimentale / `UNDICI-EHPA` | Normali avvisi sperimentali Node 22 | `node -v` | Nessun bug bloccante su Node 22; tenere tracciati nei log |
| Errore startup su `.settings.key` o `tokens.json` | File corrotto o chiave crittografica mancante/errata | Controllare `data/` e log `TokenVault` | Comportamento fail-closed (quarantena Sprint 3 `PER-04`/`PER-05`); ripristinare backup o ruotare token via `npm run tokens:rotate` |

---

## 6. Pacchetto Evidenze da Consegnare per lo Sblocco `2.3.0-rc` → `2.3.0-ga`

Tutti gli artefatti devono riferirsi allo **stesso identico commit SHA immutabile (`TARGET_SHA`)**:

- [ ] Diff e output verde di `npm run check:lockfile -- --strict-integrity --forbid-ignored-bun-lock` (`0` voci mancanti)
- [ ] Artifact CI `release-provenance-g0`: `sbom.cdx.json`, `sbom.spdx.json`, `reports/g0-provenance-summary.json` (`status: "passed"`)
- [ ] Log verdi dei job `verify` (inclusi `audit:full`, `test:coverage >= 90%`, `test:vitest` `97/97`, `test:phase15`, `test:negative`, mutation tests, `seal-integrity-sweep.sh` `0` violazioni) e `python-qa` (`ruff`, `mypy`, `pytest`, `verify-python-contracts.py` tutti `success`)
- [ ] Artifact CI `docker-integration-g1-g2`: `reports/docker-gate-summary.json` (`overallStatus: "passed"`) + evidenza RLS live su PostgreSQL
- [ ] Esito verde di `playwright-w4-collab` (eventuali tracce `playwright-w4-diagnostics` archiviate in caso di retry/analisi)
- [ ] Artifact `lean-external-replay`: `reports/lean-external-replay-summary.json` (`passed` se `REQUIRE_LEAN_REPLAY=true`, altrimenti `skipped_env` firmato dal release owner)
- [ ] Report SAST / container image scan (Critical/High = `0` o mitigazioni firmate)
- [ ] Conferma finale: **SonarCloud resta `EXCLUDED`** in questo workstream; promozione a `2.3.0-ga` consentita **solo** quando tutti i checkbox obbligatori sono verdi sullo stesso `TARGET_SHA`.
