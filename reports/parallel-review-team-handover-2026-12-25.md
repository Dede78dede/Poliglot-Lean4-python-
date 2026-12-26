# Handover per il Team di Revisione e Controllo Parallelo — Post-CI #29 (`2.3.0-rc`)

- **Data / Ultimo aggiornamento**: `2026-12-26` *(pronto per invio al team)*
- **Repository**: `Dede78dede/Poliglot-Lean4-python-` (Polyglot Code Studio)
- **Versione corrente**: `2.3.0-rc`
- **Stato di rilascio**: **`HOLD`** (nessun rilascio GA fino al superamento delle **Fasi 4–6** su un unico commit SHA immutabile)
- **Target di piattaforma ufficiale**: `linux-x64`
- **`SonarCloud`**: **`EXCLUDED`** (non toccato `.github/workflows/sonar.yml`; nessuna suppression o claim Sonar)
- **Governance metadati & feature flag**: `metadata.json` / `index.html` / `package.json` (`2.3.0-rc`, `7/7`), Node toolchain (`8/8`), `50/50` flag attivi + `14` archiviati + `0` scaduti (parità esatta `.env.example` verificata `2026-12-26T11:10:38Z`)
- **`package-lock.json`**: **100% read-only / invariato**
  - SHA-256 verificato: `2d6140173b7e7354d957e4c9a62a9dce482edc4cd59e1e515549065b8941bcbf`
  - Stato corrente: `lockfileVersion: 3`, `724` entry, `28` pin di produzione esatti, `130` entry prive di `integrity`/`resolved` (da rigenerare esclusivamente in **Fase 4** su `linux-x64` senza `--package-lock-only`)
- **Replay Lean esterno**: opzionale salvo `REQUIRE_LEAN_REPLAY=true`

---

## 1. Riepilogo Esecutivo

Tutte le attività locali previste dalle **Fasi 0–4**, inclusa la remediation **Post-CI #29** (`EADDRINUSE` risolto in `dist-server/server.mjs`, diagnostica G1/G2 & W4 estesa e buffer branch coverage `41/41` shard **`90.51%`**), sono **completate, verificate localmente e documentate**. Il repository è pronto per:

1. **Analisi indipendente del team di revisione e controllo parallelo** sulle modifiche strutturali, isolamento bundle server/runner, sicurezza, persistenza, collaborazione, MCP e CI.
2. **Esecuzione esterna di Fase 4** (rigenerazione pulita di `package-lock.json` su `linux-x64` Node 22 / `npm@10.8.2` + pin esatto `@playwright/test` + rigenerazione SBOM + promozione `--strict-integrity --forbid-ignored-bun-lock` in CI).
3. **Esecuzione esterna di Fasi 5–6** (esecuzione completa di tutti i job CI e gate Docker/Playwright/coverage su un unico `TARGET_SHA` immutabile).

---

## 2. Riepilogo delle Modifiche (Fasi 0–4)

### Fase 0 — Fix CI, Audit, Collaborazione e Bundle
- **`/server/src/services/collaboration/hocuspocus-server.ts`**: corretti i riferimenti diretti a `options.*` in `createInternalRoomShell` (`fnsParamsOver7: 2 → 0`).
- **`/scripts/audit-multilayer.ts`**: escluso `server/src/routes/helpers/` dal conteggio `fatRoutes`; allineati i target `mypy` del Layer 5 con il job `python-qa` di `ci.yml`.
- **`/.github/workflows/meta-scan.yml`, `mutation.yml`, `codeql.yml`**: pinnati `actions/checkout` e `actions/setup-node` usando gli SHA già verificati in `ci.yml`:
  - `actions/checkout@11bd71901bbe5b1630ceea73d27597364c9af683 # v4.2.2`
  - `actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020 # v4.4.0`
  - Aggiunto step di build client+server prima di `audit:full` in `meta-scan.yml`.
- **`/.github/workflows/ci.yml` (`playwright-w4-collab`)**: aggiunto `CORS_ORIGINS: http://127.0.0.1:3000` e `npx --yes playwright install-deps chromium`.
- **`/server.ts`**: aggiunto `resolveServerPort(rawPort = process.env.PORT)` (validazione range `1..65535`, fallback `3000`).

### Fase 1 — Eliminazione Non-Null Assertion e Cleanup Catch Vuoti
- Eliminati tutti i **`22`** `nonNullAssertions` (`22 → 0`): `9` client, `7` server, `6` shared.
- Corretto codice errore in `server/src/routes/notebook.ts:91` (`'RESOURCE_NOT_FOUND'`).
- Eliminati entrambi i blocchi `emptyCatchCleanup` (`2 → 0`): `src/components/debug/DebugModeDrawer.tsx`, `server/src/services/session-manager.ts`.
- Mantenuti i 2 commenti `eslint-disable` WAI-ARIA giustificati (`DesktopWorkspaceLayout.tsx:99`, `SidePanel.tsx:167`).
- **Misurazione `exactOptionalPropertyTypes: true` (dry run, NON attivato su root/server)**:
  - `server`: **`106`** errori
  - `root`: **`147`** errori
  - Totale debito post-GA: **`253`** errori
  - Mantenuti `strict: true` e `noUncheckedIndexedAccess: true` su tutte e 3 le configurazioni tsconfig; `exactOptionalPropertyTypes: true` resta attivo su `tsconfig.app.json`.

### Fase 2 — Riduzione Complessità (`CC > 25`), Fat Hooks e Fat Routes
- Estratti helper per eliminare tutte le funzioni con `CC > 25` (`CC>25 → 0`):
  - `lean-parser-fallback.ts`, `config-repository.ts`, `lean-lexical-preflight.ts`, `symbol-service.ts`, `lean-project-runner.ts`, `bridge-envelope-registry.ts`.
- Decomposti hook e route pesanti (`fatHooks: 2 → 0`, `fatRoutes: 5 → 0`):
  - `useAutoCorrection.ts` → `autoCorrectionHelpers.ts`
  - `usePyodide.ts` → `pyodideWorkerController.ts`
  - `server/src/routes/chat.ts` → `helpers/chat-helpers.ts`
  - `server/src/routes/contracts.ts` → `helpers/contracts-helpers.ts`

### Fase 3 — Decomposizione dei Moduli Monolitici Principali
- `src/components/chat/ChatPanel.tsx` (`461`L) → `ChatPanelParts.tsx` (`423`L)
- `src/services/storage/github-provider.ts` (`397`L) → `github-git-ops.ts` (`297`L)
- `shared/mcp/lean-beam-client.ts` (`509`L) → `lean-beam-protocol.ts` (`415`L)
- `server/src/services/collaboration/hocuspocus-server.ts` (`617`L) → `hocuspocus-persistence.ts` (`224`L) + spostati `wireCollabSocket` e `attachCollabUpgradeHandler` in `hocuspocus-helpers.ts` (`650`L)
- `server/src/services/mcp/mcp-server.ts` (`528`L) → `mcp-proposals.ts` (`739`L; tutti gli export pubblici riesportati da `mcp-server.ts`)
- `server/src/persistence/sqlite-persistence.ts` (`678`L) → `sqlite-schema.ts` (`394`L) + `sqlite-workspace-dao.ts` (`540`L)
- `server/src/persistence/postgres-persistence.ts` (`705`L) → `postgres-mappers.ts` (`210`L) + `postgres-workspace-dao.ts` (`517`L; preservati al 100% i boundary RLS `withTenantTransaction` con `SELECT set_config('app.tenant_id', $1, true)`)
- Aggiornati **3 test di source-scanning** per includere i nuovi file estratti:
  - `/tests/phase-14/suite-168-modular-ide-workspace.test.ts` (`src/components/shell/AppShellSections.tsx`)
  - `/tests/phase-14/suite-169-touch-usability-and-navigation.test.ts` (`AppShellSections.tsx`, `NavigationDrawerParts.tsx`)
  - `/tests/phase-14/suite-171-epistemic-authority.test.ts` (`server/src/services/mcp/mcp-proposals.ts`)

### Fase 4 — Refactoring Runner Daemon e Profilo Compose CI
- **`/server/src/runners/lean-runner-daemon.ts`** (CC `43 → <15`):
  - Estratto `/server/src/runners/lean-runner-audit.ts`.
  - Decomposta `handleBuildRequest` in `authorizeBuildRequest`, `parseAndValidateBuildRequest`, `parseExpectedTargets`, `resolveBuildAxiomEnvelope`.
  - Mantenuta strict allowlist in `buildLeanSubprocessEnv` (zero forwarding dell'environment padre).
  - Risolti `normalizeExitCode` (`ExecFileException.code` nullable) e `ValidatedBuildRequest.expectedTargets` per `exactOptionalPropertyTypes`.
  - Rigenerato bundle `docker/lean-runner/server.mjs` (`26.7 KB`).
- **`/server/src/runners/femev-runner-daemon.ts`** (CC `35 → <10`):
  - Estratti `authorizeFemevRequest`, `parseRunAtRequest`, `handleFemevHealth`, `handleFemevReadyz`, `handleFemevRunAt`.
  - Rigenerato bundle `docker/femev-runner/server.mjs` (`10.2 KB`).
- **`/docker-compose.ci.yml`**: aggiunto override dimensionato per runner GitHub `ubuntu-latest` (`16 GB` RAM / `4 vCPU`):
  - `studio`: `1536M / 1.0 vCPU`
  - `kimina-backend`: `4G / 1.0 vCPU`
  - `lean-runner`: `5G / 1.5 vCPU`
  - `pantograph`: `3584M / 0.5 vCPU`
  - Totale allocato: `14 GB / 4.0 vCPU` (documentata l'opzione self-hosted `34 GB` / 8 toolchain per parità di produzione).
- **`/scripts/ci-docker-gate.sh`**: aggiunto `READYZ_TIMEOUT_SEC` (default `120`s invece di `60`s) e flag opzionale `CI_RESOURCE_PROFILE=true` che applica `-f docker-compose.ci.yml`.

---

## 3. Confronto Metriche Prima / Dopo (`audit:full`)

| Metrica | Baseline Pre-Fase 0 (`2026-12-25T15:30:11.643Z`) | Finale Post-CI #29 (`2026-12-26T10:22:15.394Z`) | Delta |
| --- | ---: | ---: | ---: |
| Stato globale | `WARN` | `WARN` | Invariato (debito residuo advisory/medium) |
| Critical | `0` | `0` | `0` |
| High | `0` | `0` | `0` |
| Medium | `75` | **`64`** | **`-11`** |
| Advisory | `93` | **`60`** | **`-33`** |
| Layer 1 (Complessità / Struttura) | `M:75 A:60` | `M:64 A:56` | `M:-11, A:-4` |
| Layer 2 (Tipi / Igiene) | `A:26` | **`A:4`** | **`-22`** |
| Layer 3 (Architettura / Coupling) | `A:7` | **`PASS (0)`** | **`-7`** |
| Layer 4 (Build & Bundle) | — | **`PASS (0)`** | Verde |
| Layer 5 (Python QA esteso) | — | **`SKIPPED-ENV`** | `ruff`/`mypy`/`pytest` assenti localmente (`PASS` live CI #28/#29) |
| Layer 6 (Contratti & Test Inventory) | — | **`PASS (0)`** | Verde (`244` file test, `36` script; V8 `90.51%` br) |
| Layer 7 (Governance & Sicurezza) | `PASS` | **`PASS (0)`** | Verde |
| `filesOver650` | `12` | **`9`** | `-3` (inclusi i 4 registri SSOT dichiarativi) |
| `fnsCcOver25` | `8` | **`0`** | **`-8`** |
| `fnsParamsOver7` | `2` | **`0`** | **`-2`** |
| `nonNullAssertions` | `22` | **`0`** | **`-22`** |
| `emptyCatchCleanup` | `2` | **`0`** | **`-2`** |
| `fatRoutes` | `5` | **`0`** | **`-5`** |
| `fatHooks` | `2` | **`0`** | **`-2`** |

### Dettaglio Layer Finale (`2026-12-26T10:22:15.394Z`)
- **Layer 1**: `552` file (`98025` LOC), `4805` funzioni, `>80L=184`, `>150L=55`, `CC>15=70`, `CC>25=0`, `emptyCatch=56` (`cleanup=0`, `expected=56`, `other=0`, `swallowed=0`, `undocumented=0`), `asyncEffectNoCancel=0`, `fnsParamsOver7=0`, `filesOver400=43`, `filesOver650=9`.
- **Layer 2**: `any=0`, `asUnknownAs=0`, `nonNull=0`, `tsIgnore=0`, `eslintDisable=2` (`0` unjustified), `console=0`, `rawRegExp=0`, `tsconfigParityGaps=2` (`exactOptionalPropertyTypes` disattivato su `root` e `server`).
- **Layer 3**: `crossLayerImports=0`, `fatRoutes=0`, `fatHooks=0`.
- **Layer 4 (`reports/bundle-post-15.json`)**: **PASS**
  - Main Entry: `3.53 KB` gzip (`<= 180 KB`)
  - Total JS: `391.71 KB` gzip (`22` chunk JS, `17` route chunk; legacy `290 KB` advisory ritirato)
  - O1 Max Chunk: `55.65 KB` gzip (`<= 100 KB`)
  - O2 Init Load: `218.1 KB` / audit `218.11 KB` gzip (`<= 220 KB`, `7` script iniziali)
  - O3 Delta: `0 KB` (`<= 0.5 KB`)
  - Client bundle leaks: `0`
  - Artifact server/runner: `dist-server/server.mjs` (`1135.2 KB`, isolato post-fix `EADDRINUSE`), `docker/lean-runner/server.mjs` (`26.7 KB`), `docker/femev-runner/server.mjs` (`10.2 KB`).
- **Top 10 Hotspot residui** (nessuna funzione oltre `CC=25`, max `CC=24`):
  `AuthModal.tsx` (`71.3`), `ProjectDiscoveryModal.tsx` (`69.8`), `FileExplorer.tsx` (`68.9`), `pyodide.worker.ts` (`67.6`), `DesktopWorkspaceLayout.tsx` (`67`), `useWorkbenchOverlays.ts` (`67`), `CommandPalette.tsx` (`65.9`), `EditorPane.tsx` (`65.4`), `verification-formula.ts` (`65.4`), `tier5-cold-storage.ts` (`65.1`).

---

## 4. Matrice Verifiche Locali Eseguite vs Pendenti Esterne

### Verificato Localmente (PASS — `2026-12-26`, Post-CI #29)
| Verifica | Esito | Dettagli |
| --- | --- | --- |
| `compile_applet` | **PASS** | Compilazione pulita |
| `lint_applet` | **PASS** | `tsc --noEmit` (root/app/server) + `eslint src server shared server.ts scripts`, 0 errori |
| `npm run build && npm run build:server && npm run build:runners && npm run bundle:measure` | **PASS** | Client, server (**`1135.2 KB`**, daemon guard attiva), lean-runner (`26.7 KB`), femev-runner (`10.2 KB`), budget PASS |
| `bash -n scripts/ci-docker-gate.sh` | **PASS** | Sintassi shell valida |
| Target regression unit tests (`3` file mirati) | **PASS** | `branch-buffer-905`, `server-bundle-isolation`, `sprint2-docker-gate-contracts` (`19/19`) |
| Live production loopback probe (`node dist-server/server.mjs`, `NODE_ENV=production`) | **PASS** | `INDEX_STATUS: 200`, `BOOTSTRAP_STATUS: 201`, `LOGIN_STATUS: 200`, `NEG_QUERY_TOKEN: 401`, `NEG_REPLAY: 401`, `WS_OPEN: true/true`, `CONVERGED: true`, `RELOAD_PERSISTED: true` |
| `npm run test:legacy` | **PASS** | Exit 0 (Suite 69–133, inclusa `Suite 121` aggiornata) |
| `npm run test:coverage` (**`41/41` shard, merged**) | **PASS** | Stmts **`96.32%`**, **Branches `90.51%`** (`16212/17910`, **`+93` branch margine**), Funcs **`95.42%`**, Lines **`97.30%`**; **`12/12` critical security modules `>= 90%`** |
| `npm test` | **PASS** | Exit 0, incluse suite aggiornate `168`, `169`, `171` |
| `npm run test:extended` | **PASS** | `28/28` suite, `137` check |
| `npm run test:phase15` | **PASS** | `4/4` suite, `21` check (Suite 203: `285` moduli, `0` orfani; Suite 204: `420/554` module-load, `0` `server.listen`) |
| `npm run test:mcp` | **PASS** | `6/6` sub-test (Suite 156) |
| `npm run check:version` | **PASS** | `2.3.0-rc`, `7` artefatti allineati |
| `npm run check:node-toolchain` | **PASS** | `v22.24.0`, `8` file allineati |
| `npm run check-flag-expiry:strict` | **PASS** | `50` flag attivi, `14` archiviati, `0` scaduti |
| `npm run check:py-pep` | **PASS** | `9` file Python, `0` errori, `0` warning |
| `python3 scripts/verify-python-contracts.py` | **PASS** | `14/14` (`0.065s`, `stdlib-ast-parity`) |
| `npm run contracts:check` | **PASS** | Zod ↔ Pydantic v2 ↔ OpenAPI 3.1.0 |
| `npm run check:no-skips` | **PASS** | `0` skip/todo/focused/coverage-ignore |
| `npm run scan:secrets` | **PASS** | `0` leak su **`920`** file tracciati |
| `npm run test:security:lockfile-policy` | **PASS** | `10/10` |
| `bash scripts/seal-integrity-sweep.sh` | **PASS** | `0` violazioni |
| `npm run audit:full` (post-`coverage`) | **WARN (exit 0)** | `L1 C:0 H:0 M:64 A:56`, `L2 C:0 H:0 M:0 A:4`, `L3/L4/L6/L7 PASS`, `L5 SKIPPED-ENV` (nota: `python-qa` già **PASS** live su Actions #28 e #29) |
| `sha256sum package-lock.json` | **PASS** | `2d6140173b7e7354d957e4c9a62a9dce482edc4cd59e1e515549065b8941bcbf` |

### Correzioni Post-CI #29 (`670c2c60`, run `51833682618`)
- **Stato CI #29 remoto (pre-fix)**: `verify`, `python-qa`, `release-provenance-g0` e `CodeQL #40` risultavano **PASS**; `SonarCloud #30` **`EXCLUDED`**; **`docker-integration-g1-g2` FAIL** e **`playwright-w4-collab` FAIL**. Gli artifact remoti non erano scaricabili anonimamente (HTTP `401`).
- **Root cause critica trovata e corretta (`EADDRINUSE` su `node dist-server/server.mjs`)**: `server/src/services/lean-axiom-audit.ts` e `server/src/services/lean-project-runner.ts` importavano helper/tipi puri da `../runners/lean-runner-daemon` anziché `../runners/lean-runner-audit`. Nel bundle `dist-server/server.mjs`, `isMainEntry()` di `lean-runner-daemon.ts` risultava `true`, quindi `lean-runner` apriva la porta `3000` (o `PORT`) prima di `server.ts`, causando `Error: listen EADDRINUSE` all'avvio in produzione (impattando sia `playwright-w4-collab` sia il container `studio` in `docker-integration-g1-g2`).
  - Import reindirizzati a `../runners/lean-runner-audit`.
  - Aggiunta asserzione fail-closed post-build in `scripts/build-server-and-runners.ts` (fallisce se `dist-server/server.mjs` contiene `service: 'lean-runner'` o `'femev-runner'`).
  - Aggiunto test di regressione `tests/unit/server-bundle-isolation.test.ts` (`2/2` PASS).
  - Riverificato live in modalità `NODE_ENV=production` con loopback probe end-to-end (`PASS`: auth REST, ticket WS, controlli negativi `401`, sync Yjs, reconnect e persistenza post-reload).
- **Hardening diagnostica G1/G2 & W4 (`ci.yml` + `scripts/ci-docker-gate.sh`)**:
  - Nota trasparenza: non avendo accesso ai log HTTP `401` di CI #29, non è verificabile al 100% se `EADDRINUSE` fosse l'unica causa in `docker-integration-g1-g2` (es. digest `KIMINA_SERVER_IMAGE` o limiti RAM/disco `ubuntu-latest`). Il prossimo run ora cattura `npm run build:runners`, `df -h`, `free -h`, `reports/docker-gate-diagnostics.log`, `reports/docker-gate-summary.json` (anche su exit anticipato) e `reports/w4-smoke-summary.json` con upload `if: always()`.
- **Margine Branch Coverage ampliato (`90.02%` → `90.51%`, `+93` branch)**: aggiunto `tests/unit/branch-buffer-905.test.ts` (`12/12` PASS) su 10 moduli esistenti senza toccare codice di produzione né soglie.

### Correzioni Post-QA Actions #28 (`552bcadb`, run `51827654585`)
- **`Suite 121` (`tests/phase-11.1/suite-121-mobile.test.ts`)**: aggiornata per verificare `ChatPanel.tsx` (privato dei commenti) per i vincoli del composer e `ChatPanelParts.tsx` per il layout responsive di `SpeculativeProbeCard` (`grid grid-cols-1 sm:grid-cols-2`, `Goals Before`/`Goals After`). *Nota trasparenza*: l'aggiunta esplicita di `role="textbox"` su `<textarea>` è stata rifiutata da ESLint `jsx-a11y/no-redundant-roles` perché `<textarea>` possiede già il ruolo implicito `textbox`; la suite verifica quindi `<textarea>`, `aria-multiline="true"` e `aria-label` nel JSX reale senza soppressioni.
- **`server/src/config/server-port.ts` + `tests/unit/server-port.test.ts`**: validazione stretta dell'intera stringa (`^[1-9]\d{0,4}$`, range `1..65535`, fallback `3000`); rifiuta `8080garbage`, `80.5`, `0`, `65536`, segni, zeri iniziali e spazi.
- **`tests/unit/p0-consensus-xor-and-runner-env.test.ts`**: estesa la guardia anti-`...process.env` anche a `server/src/runners/lean-runner-audit.ts`.
- **Nuovo script `npm run test:legacy`** (`package.json`): esegue esplicitamente le Suite 69–133 e viene lanciato nel job `verify` di `ci.yml` prima di `test:coverage`.
- **Allineamento `.github/workflows/ci.yml`**: `audit:full` spostato dopo `test:coverage` (così Layer 6 legge `coverage/coverage-summary.json` live); aggiunti `CI_RESOURCE_PROFILE: 'true'` e `READYZ_TIMEOUT_SEC: '120'` in `docker-integration-g1-g2`; `playwright-w4-collab` esegue ora `npm run build && npm run build:server` e avvia `node dist-server/server.mjs` in `NODE_ENV=production` con `KIMINA_MODE=real`, `LEAN_RUNNER_MODE=real` e 4 token effimeri generati casualmente a runtime.
- **Conferma CI pubblica**: il job `python-qa` è risultato **PASS** live su SHA `552bcadb` (run `51827654585`); andrà rieseguito sul nuovo SHA immutabile finale insieme a tutti gli altri job.

### Pendente Esterno (Fasi 4–6)
- **Fase 4 (host `linux-x64`, Node 22, `npm@10.8.2`)**: rigenerazione pulita di `package-lock.json` (rimozione delle `130` entry senza `integrity`/`resolved`), pin esatto `@playwright/test`, switch di `playwright-w4-collab` al binario locale, SBOM rigenerato (`npm run sbom`), promozione `--strict-integrity --forbid-ignored-bun-lock` in `ci.yml`.
- **Fase 5–6 (nuovo SHA immutabile)**: `verify` (con `--strict-integrity` e `41` shard), `python-qa`, `release-provenance-g0`, `docker-integration-g1-g2` (con nuovi log diagnostici), `playwright-w4-collab`, `CodeQL` completato verde e opzionale `lean-external-replay`.

---

## 5. Checklist per il Team di Revisione Parallelo

Verificare in modalità read-only e indipendente i seguenti perimetri critici:

1. **Sicurezza Runner & Env Allowlist**
   - `server/src/runners/lean-runner-daemon.ts` e `server/src/runners/lean-runner-audit.ts`: confermare allowlist rigorosa in `buildLeanSubprocessEnv`, autorizzazione fail-closed (`authorizeBuildRequest`), validazione target (`parseExpectedTargets`) e integrità di `docker/lean-runner/server.mjs`.
   - `server/src/runners/femev-runner-daemon.ts`: confermare auth, validazione payload in `parseRunAtRequest`, handler `/health`, `/readyz`, `/run-at` e integrità di `docker/femev-runner/server.mjs`.
2. **Persistenza SQLite / PostgreSQL & Isolamento Multi-Tenant RLS**
   - `server/src/persistence/sqlite-persistence.ts`, `sqlite-schema.ts`, `sqlite-workspace-dao.ts`: verifica transazioni, schema parity e assenza di regressioni nelle query DAO.
   - `server/src/persistence/postgres-persistence.ts`, `postgres-mappers.ts`, `postgres-workspace-dao.ts`: confermare che **ogni** percorso di accesso tenant esegua `withTenantTransaction` con `SELECT set_config('app.tenant_id', $1, true)` e che nessun mapper perda campi/nullability.
3. **Collaborazione Realtime (WebSocket / Hocuspocus)**
   - `server/src/services/collaboration/hocuspocus-server.ts`, `hocuspocus-persistence.ts`, `hocuspocus-helpers.ts`: verifica ticket auth, controllo `Origin` / `CORS_ORIGINS`, ACL room, upgrade handler e cleanup socket.
   - `server.ts`: verifica `resolveServerPort` su input invalidi, vuoti e fuori range (`1..65535`).
4. **MCP Two-Phase Commit & Barriera Epistemica**
   - `server/src/services/mcp/mcp-server.ts` e `mcp-proposals.ts`: verifica che tutti gli export pubblici restino compatibili, che le proposte rispettino la barriera epistemica (Suite 171) e che non vi siano bypass nel commit handler.
5. **Workflow CI & Compose Resource Profile**
   - `.github/workflows/meta-scan.yml`, `mutation.yml`, `codeql.yml`, `ci.yml`: confermare pin SHA coerenti, `CORS_ORIGINS` e `install-deps chromium` in `playwright-w4-collab`, assenza di modifiche a `.github/workflows/sonar.yml`.
   - `docker-compose.ci.yml` e `scripts/ci-docker-gate.sh`: verificare limiti memoria/CPU (`14 GB / 4.0 vCPU` totali), `READYZ_TIMEOUT_SEC` default `120`s e attivazione opt-in tramite `CI_RESOURCE_PROFILE=true`.
6. **Qualità Code Split & Test Aggiornati**
   - Campionare i file estratti in Fase 2–3 (`ChatPanelParts.tsx`, `github-git-ops.ts`, `lean-beam-protocol.ts`, `chat-helpers.ts`, `contracts-helpers.ts`, `autoCorrectionHelpers.ts`, `pyodideWorkerController.ts`).
   - Confermare che gli aggiornamenti ai test `suite-168`, `suite-169`, `suite-171` riflettano fedelmente i file reali senza indebolire le asserzioni.
7. **Isolamento Bundle Server/Runner & Buffer Coverage Post-CI #29**
   - `server/src/services/lean-axiom-audit.ts`, `server/src/services/lean-project-runner.ts`, `server/src/runners/lean-runner-audit.ts`: confermare zero import da `lean-runner-daemon` / `femev-runner-daemon` fuori da `server/src/runners/`.
   - `scripts/build-server-and-runners.ts` e `tests/unit/server-bundle-isolation.test.ts`: confermare la guardia fail-closed su `dist-server/server.mjs` (`1135.2 KB`).
   - `tests/unit/branch-buffer-905.test.ts`: confermare assenza di modifiche di produzione o abbassamento soglie (`41/41` shard, **`90.51%` branch** / `+93` margine).

---

## 6. Playbook Operativo — Fase 4 (Lockfile Pulito & Pin `@playwright/test`)

> **Divieto assoluto**: NON usare `npm install --package-lock-only`. Usare esclusivamente Node 22 / `npm@10.8.2` su `linux-x64` in ambiente pulito con accesso al registry npm.

```bash
# 1. Verifica prerequisiti toolchain
node -v   # atteso v22.x (reference: v22.24.0)
npm -v    # atteso 10.8.2

# 2. Backup hash del lockfile pre-rigenerazione
sha256sum package-lock.json
# atteso: 2d6140173b7e7354d957e4c9a62a9dce482edc4cd59e1e515549065b8941bcbf

# 3. Rigenerazione pulita completa + pin esatto @playwright/test (senza --package-lock-only)
rm -rf node_modules package-lock.json
npm install --ignore-scripts
npm install --save-dev --save-exact --ignore-scripts @playwright/test

# 4. Controllo diff e assenza entry prive di integrity/resolved
git diff --stat package.json package-lock.json
node -e "const l=require('./package-lock.json'); const miss=Object.entries(l.packages||{}).filter(([k,v])=>k!==''&&(!v.integrity||!v.resolved)); console.log('missing integrity/resolved:', miss.length);"

# 5. Verifica installazione deterministica + policy lockfile strict
rm -rf node_modules
npm ci --ignore-scripts
npm run check:lockfile -- --strict-integrity --forbid-ignored-bun-lock
npm run test:security:lockfile-policy

# 6. Rigenerazione SBOM (script canonico in package.json)
npm run sbom
```

7. **Aggiornamento `ci.yml`**: promuovere lo step di verifica lockfile nel job `verify` aggiungendo `--strict-integrity --forbid-ignored-bun-lock`, e passare `playwright-w4-collab` da `npx --yes playwright` a `npx --no-install playwright`.
8. **Commit unico**: committare `package.json` (solo pin `@playwright/test`), `package-lock.json`, eventuale SBOM e aggiornamento `ci.yml` su branch di release e registrare il **`TARGET_SHA`** immutabile per le Fasi 5–6.

---

## 7. Playbook Operativo — Fase 6 (Gate CI su un Unico `TARGET_SHA`)

Eseguire **tutti** i seguenti job/controlli sullo stesso identico commit SHA (`TARGET_SHA`):

| Job / Gate | Comando / Workflow | Note & Criteri di Passaggio |
| --- | --- | --- |
| `verify` | `.github/workflows/ci.yml` (`verify`) | Include `check:lockfile -- --strict-integrity --forbid-ignored-bun-lock`, `test:legacy` (69–133), build client/server/runners, `test:coverage` (`41` shard, baseline locale `90.51%` branch / `+93` margine), `audit:full`, lint, suite, seal sweep |
| `python-qa` | `.github/workflows/ci.yml` (`python-qa`) | `ruff`, `mypy`, `pytest` reali (chiude `L5 SKIPPED-ENV`; già **PASS** su Actions #28 e #29, da riconfermare sul `TARGET_SHA` finale) |
| `test:coverage` | `npm run test:coverage` | Produce `coverage-summary.json` reale prima di `audit:full` (`>= 90%` globale e `12/12` sicurezza) |
| `release-provenance-g0` | `.github/workflows/ci.yml` (job `release-provenance-g0`) | Provenance, `npm run sbom` (CycloneDX/SPDX) e `scripts/ci-provenance-g0.sh` su `TARGET_SHA` (già **PASS** su CI #29) |
| `docker-integration-g1-g2` | `.github/workflows/ci.yml` (job `docker-integration-g1-g2`) | Configurato con `build:runners`, `CI_RESOURCE_PROFILE=true` (`14 GB / 4 vCPU`), `READYZ_TIMEOUT_SEC=120`, log `df -h`/`free -h`, `docker-gate-diagnostics.log` e `docker-gate-summary.json` (`if: always()`) |
| `playwright-w4-collab` | `.github/workflows/ci.yml` (`playwright-w4-collab`) | Build client+server (`dist-server/server.mjs` fixato da `EADDRINUSE`), `NODE_ENV=production` con token effimeri random, `CORS_ORIGINS: http://127.0.0.1:3000`, `reports/w4-smoke-summary.json` (`if: always()`) |
| `CodeQL` | `.github/workflows/codeql.yml` | Già **PASS** (#40) su CI #29; riconfermare verde sullo stesso `TARGET_SHA` |
| `lean-external-replay` | `.github/workflows/ci.yml` (`lean-external-replay`) | **Opzionale** salvo `REQUIRE_LEAN_REPLAY=true` |

Solo dopo che tutti i gate obbligatori risultano **`PASS`** sullo stesso `TARGET_SHA`, rimuovere lo stato `HOLD` dalla release `2.3.0`.

---

## 8. Esclusioni Permanenti e Vincoli

- **`SonarCloud`: `EXCLUDED`** — fuori scope permanente; `.github/workflows/sonar.yml` invariato, nessuna suppression o claim di copertura Sonar.
- **Target piattaforma**: `linux-x64`.
- **`package-lock.json`**: non modificato nelle Fasi 0–4 (`sha256:2d6140173b7e7354d957e4c9a62a9dce482edc4cd59e1e515549065b8941bcbf`).
- **Stato corrente**: `2.3.0-rc` resta su **`HOLD`** finché Fase 5 e Fase 6 non risultano `PASS` su un singolo commit SHA immutabile.
- **Debito post-GA noto e tracciato**: abilitazione di `exactOptionalPropertyTypes: true` su `server` (`106` errori) e `root` (`147` errori), più hotspot residui sotto `CC=25`.

---

## 9. Template Return-Report (da Compilare dal Team)

```markdown
# Return Report — Team di Revisione Parallelo & Fase 5–6 (`2.3.0-rc`)

- **Data revisione**: YYYY-MM-DD
- **Revisori**:
- **`TARGET_SHA` immutabile**: `<40-char git sha>`
- **Esito complessivo**: `[ ] PASS (pronto per rimozione HOLD)` / `[ ] FAIL` / `[ ] BLOCKED`

## 1. Revisione Statica & Sicurezza (Fasi 0–4)
| Area | Esito (`PASS`/`FAIL`/`BLOCKED`) | Note / Evidenze |
| --- | --- | --- |
| Runner daemon & env allowlist (`lean-runner`, `femev-runner`) | | |
| SQLite / Postgres & RLS `withTenantTransaction` | | |
| Collab WS / Hocuspocus / `resolveServerPort` | | |
| MCP two-phase commit & barriera epistemica | | |
| Workflow CI & `docker-compose.ci.yml` | | |
| Test aggiornati (`168`, `169`, `171`) & split Fase 2–3 | | |
| Isolamento bundle `dist-server/server.mjs` & `branch-buffer-905` | | |

## 2. Fase 4 — Lockfile, Pin `@playwright/test` & SBOM
- **Node / npm utilizzati**:
- **Versione `@playwright/test` pinnata esatta**:
- **Nuovo `sha256sum package-lock.json`**:
- **Entry prive di `integrity`/`resolved`**: `0` (atteso `0`)
- **`npm ci --ignore-scripts`**: `[ ] PASS` / `[ ] FAIL`
- **`check:lockfile -- --strict-integrity --forbid-ignored-bun-lock`**: `[ ] PASS` / `[ ] FAIL`
- **SBOM rigenerato (link/path)**:

## 3. Fasi 5–6 — Gate CI su `TARGET_SHA`
| Job | Esito | URL Run CI | Note |
| --- | --- | --- | --- |
| `verify` (con `--strict-integrity` e `41` shard) | | | |
| `python-qa` (`ruff`, `mypy`, `pytest`) | | | |
| `test:coverage` (`coverage-summary.json`) | | | |
| `release-provenance-g0` | | | |
| `docker-integration-g1-g2` (`build:runners` + `CI_RESOURCE_PROFILE=true` + diagnostica) | | | |
| `playwright-w4-collab` (`w4-smoke-summary.json`) | | | |
| `CodeQL` | | | |
| `lean-external-replay` (opzionale) | | | |

## 4. Osservazioni, Blocchi e Raccomandazione Finale
- **Esclusioni confermate**: `SonarCloud: EXCLUDED`, `linux-x64`.
- **Decisione `HOLD`**: `[ ] Mantenere HOLD` / `[ ] Rimuovere HOLD per 2.3.0 GA`
- **Azioni correttive richieste (se presenti)**:
```

---

## 10. Messaggio di Invio Pronto per il Team di Revisione e Controllo (Copy-Paste)

> **Oggetto**: Polyglot Code Studio `2.3.0-rc` — Pacchetto pronto per revisione parallela e Fasi 4–6 (`HOLD` attivo, `SonarCloud: EXCLUDED`)
>
> Ciao team, il repository `Dede78dede/Poliglot-Lean4-python-` (`2.3.0-rc`, checkpoint `2026-12-26`) è pronto per la vostra revisione indipendente read-only e l'esecuzione esterna delle **Fasi 4–6**:
>
> - **Fix critico Post-CI #29**: individuato e corretto il crash `EADDRINUSE` in `dist-server/server.mjs` (import accidentale di `lean-runner-daemon` tramite `lean-axiom-audit.ts`/`lean-project-runner.ts`, ora su `lean-runner-audit.ts`), protetto da asserzione post-build (`scripts/build-server-and-runners.ts`) e test `tests/unit/server-bundle-isolation.test.ts`, e verificato live in `NODE_ENV=production` (auth REST, ticket WS, controlli negativi `401`, sync Yjs e persistenza reload: tutto PASS).
> - **Diagnostica CI rafforzata**: `docker-integration-g1-g2` esegue ora `build:runners`, logga `df -h`/`free -h`, salva `docker-gate-diagnostics.log` e garantisce `docker-gate-summary.json` anche su exit anticipato; `playwright-w4-collab` carica `w4-smoke-summary.json` sempre (`if: always()`).
> - **Qualità, coverage e governance locali (PASS)**: `compile_applet`, `lint_applet`, build client/server (`1135.2 KB`)/runner, `test:legacy`, `npm test`, `test:extended` (`28/28`), `test:phase15` (`4/4`), `test:mcp` (`6/6`), `scan:secrets` (`0/920`), `seal-integrity-sweep.sh` (`0` violazioni), `check:version` (`7/7`), `check:node-toolchain` (`8/8`), `check-flag-expiry:strict` (`50/50` attivi, `14` archiviati, `0` scaduti, parità `.env.example` verificata `2026-12-26`), `audit:full` (`2026-12-26T10:22:15Z`, `552` file / `98025` LOC / `244` test, `C:0 H:0 M:64 A:60`, `L3/L4/L6/L7 PASS`), e **`41/41` shard V8** (**Stmts `96.32%`**, **Branches `90.51%` / `+93` margine**, Funcs `95.42%`, Lines `97.30%`, `12/12` sicurezza `>= 90%`).
> - **Vincoli invariati**: `package-lock.json` read-only (`sha256:2d6140173b7e7354d957e4c9a62a9dce482edc4cd59e1e515549065b8941bcbf`), `SonarCloud: EXCLUDED`, target `linux-x64`, replay Lean opzionale, **`2.3.0-rc` su `HOLD`** fino a Fasi 4–6 verdi su un unico `TARGET_SHA`.
> - **Documenti di riferimento**: `reports/parallel-review-team-handover-2026-12-25.md` (checklist + template Return Report Sez. 9), `reports/ci-and-lockfile-remediation-runbook.md`, `reports/release-2.3.0-ga-checklist.md`, `reports/qa-external-testing-audit-debug-handover.md`, `reports/audit-multilayer-scorecard.md`, `docs/tech-debt-dashboard.md`.
>
> **Azione richiesta**: completare la checklist di revisione (Sez. 5), eseguire la Fase 4 (`@playwright/test` pin esatto + rigenerazione pulita lockfile `linux-x64` Node 22 / `npm@10.8.2` senza `--package-lock-only` + `--strict-integrity`), lanciare i gate di Fase 5–6 sullo stesso `TARGET_SHA` e restituire il Return Report compilato (Sez. 9).
