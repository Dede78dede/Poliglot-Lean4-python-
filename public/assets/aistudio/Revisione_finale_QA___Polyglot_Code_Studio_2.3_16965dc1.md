# Revisione finale QA — Polyglot Code Studio 2.3.0-rc

**Data della revisione:** 24 dicembre 2026  
**Repository esaminato:** `Dede78dede/Poliglot-Lean4-python-`  
**Branch:** `main`  
**Commit esaminato:** `7a38c0c0be0156057ba108ba535e62a13a7bb1aa`  
**Run CI associata:** #27, GitHub Actions run `51628789321`  
**Esito complessivo:** **HOLD per la promozione/release**. Il nucleo di verifiche TypeScript/Node e Python, la coverage V8, le verifiche di sicurezza e provenienza passano in larga misura. Non è però dimostrata una release pronta: la CI sullo SHA esaminato è rossa per Ruff, il gate Docker G1/G2 e il gate Playwright W4; il lockfile strict è incompleto; il replay Lean esterno non è stato eseguito. La verifica locale ARM64, inoltre, non ha potuto completare frontend build e gate negativi a causa di binari opzionali mancanti nell’installazione locale.

## 1. Sintesi esecutiva e verdetto

Ho clonato e verificato il branch remoto `main` in una copia temporanea e separata. Il commit corrente è `7a38c0c0be0156057ba108ba535e62a13a7bb1aa`, discendente del commit QA precedente `bff6d2d457953a6c29abc2abcb0c07fb6107b892`. Nessun commit, push o modifica è stato effettuato sul repository remoto. Dopo le prove locali, i file generati sono stati rimossi o ripristinati: il checkout temporaneo è risultato pulito e il suo `HEAD` è rimasto sullo SHA esaminato.

La valutazione è **positiva sul progresso tecnico, ma non sufficiente per dichiarare la versione pronta alla release**. Sono confermati risultati solidi su test automatici, controlli statici, audit, coverage, Python QA non-Ruff, provenienza/SBOM e CodeQL. Rimangono però failure CI effettivi, non meri avvisi: Ruff fallisce per violazioni di stile nel repository, G1/G2 non completa la validazione Docker live e W4 non completa il smoke Playwright a due browser. Non è corretto dichiarare tali aree “verdi” né dedurre una causa specifica per G1/G2 o W4 senza i log diagnostici non accessibili in lettura anonima.

Il lockfile è un rilievo di supply chain verificabile separatamente: il controllo strict trova 130 entry senza `integrity` e 130 senza `resolved`. La policy generale del lockfile passa, ma non sostituisce il controllo di completezza strict richiesto prima di GA. La coverage V8 corrente è stata invece ripetuta dopo le modifiche: **90,29% di branch su 509 file sorgente**, sopra la soglia globale e sopra il gate dei moduli di sicurezza critici. Questo dato aggiornato non va confuso con la coverage precedente al refactoring citata in altri report.

### Decisione

- **Accettabile come checkpoint di sviluppo / release candidate sotto controllo:** sì, con rischi e gate aperti espliciti.
- **Accettabile come release definitiva o GA:** no, finché i gate P0/P1 indicati nel report non risultano verdi sul medesimo SHA candidato.
- **Conclusione che i test dimostrino un prodotto integralmente corretto o “completo”:** non supportata. I test dimostrano copertura e comportamenti specifici; non provano da soli l’assenza di difetti né sostituiscono i gate di integrazione live, il replay esterno o la revisione delle dipendenze.

## 2. Ambito, metodo e provenienza delle evidenze

L’analisi combina quattro tipi di evidenza, mantenuti distinti nel testo:

1. **Stato Git e contenuto del commit:** checkout remoto `main`, SHA, genitore noto, file tracciati e controlli statici sul codice corrente.
2. **Esecuzione locale:** installazione e gate Node, test Vitest, harness estesi, coverage, audit, controlli di governance e verifiche Python eseguite nella copia temporanea.
3. **CI remota:** conclusioni e step dei job pubblici di GitHub Actions associati allo SHA esaminato. Gli esiti dei job sono citati come osservati; le cause interne sono dichiarate solo quando un log pubblico le dimostra.
4. **Revisione tecnica:** lettura mirata dei contratti, dei test relativi al fix Docker e del contratto XOR `code`/`files`; controllo della coerenza tra ciò che i test verificano e ciò che il contratto dichiara di richiedere.

Non ho modificato il codice di prodotto né rigenerato `package-lock.json`. Non ho eseguito una release, una pubblicazione, una migrazione o una scrittura sul repository remoto. I conteggi locali si riferiscono ai test lanciati nella copia temporanea al commit indicato; conteggi di harness diversi non vanno sommati come se fossero una sola suite.

### Ambiente di verifica

| Ambiente | Versione/osservazione |
|---|---|
| Checkout locale | Linux ARM64 (`aarch64`), Node `22.23.4`, npm `10.9.9`, Python `3.12.3` |
| CI del repository | Node 22 e Python 3.11 secondo i workflow del commit |
| Installazione Node | `npm ci --ignore-scripts`: completata, 655 pacchetti installati; `npm audit --audit-level=high`: exit code 0 |
| Python | venv temporaneo con dipendenze allineate ai pin della CI, inclusa Ruff `0.6.9`; venv rimosso dopo i test |
| Container e servizi live | Nessun run Docker G1/G2 locale è incluso in questa batteria; l’esito G1/G2 valutato è quello del job CI remoto |
| Stato al termine | SHA invariato, worktree temporaneo pulito; nessuna modifica remota |

## 3. Risultati locali — matrice dei controlli

**Legenda:** PASS = comando completato e gate superato; FAIL = comando terminato non zero; NON ESEGUITO/INDETERMINATO = manca prova adeguata o l’esecuzione non è stata completata. Un errore del toolchain/ambiente non è classificato come fallimento del codice applicativo se non ne dimostra un difetto.

| Area / comando | Esito osservato | Risultato e interpretazione |
|---|---|---|
| `npm ci --ignore-scripts` | **PASS** | Installazione completata con 655 pacchetti. È prova che l’installazione npm corrente termina su questa macchina, non che tutte le dipendenze native opzionali siano disponibili per ARM64. |
| `npm run check:version` | **PASS** | Coerenza versione verificata. |
| `npm run check:node-toolchain` | **PASS** | Controllo toolchain Node completato. |
| `npm run test:security:lockfile-policy` | **PASS** | Policy lockfile: 10/10 controlli. |
| `npm run check:lockfile -- --strict-integrity` | **FAIL** | 130 entry prive di `integrity` e 130 prive di `resolved`; il controllo strict ha indicato entry esemplificative sotto `node_modules/@jridgewell/`. Nessuna rigenerazione eseguita. |
| `npm audit --audit-level=high` | **PASS** | Nessun advisory con severità almeno high ha fatto fallire questo gate. Non equivale a “zero vulnerabilità di ogni livello” e non sostituisce il controllo delle immagini container. |
| `npm test` | **PASS** | Harness locale completato: 39/39 suite dichiarate dal runner e 232 verifiche. È un conteggio del runner, non va sommato ai conteggi Vitest separati. |
| `npm run test:vitest` (invocato nella batteria locale) | **PASS** | 101 file di test e 807 test Vitest passati. Sono inoltre presenti warning React `act(...)` e messaggi di navigazione non implementata del DOM di test; non hanno causato failure. |
| `npm run test:extended` | **PASS** | Harness esteso completato. La suite estesa include le suite fino alla 200 e le verifiche registrate dal runner; i gate di compilazione e bundle sono valutati separatamente. |
| `npm run test:phase15` | **PASS** | Verifiche Phase 15 completate. |
| `npm run test:mcp` | **PASS** | Suite MCP 156 completata. |
| `npm run test:coverage` | **PASS** | Coverage V8 aggregata su 509 file sorgente: branch **90,29% (16.306/18.059)**; soglia globale ≥90% superata. I moduli critici elencati nello script superano anch’essi il gate ≥90%; per `hybrid-adjudicator.ts` i branch risultano 94,66%, per `server-provenance.ts` 94,18%. |
| `npm run check:no-skips` | **PASS** | Nessun test skip vietato rilevato dal controllo. |
| `npm run arch:check` | **PASS** | Controllo architetturale superato. |
| Controllo autorità epistemica | **PASS** | Nessuna violazione rilevata dal gate locale. |
| `npm run contracts:check` | **PASS** | Gate contratti esistente superato; non copre il caso semantico `code` e `files` entrambi assenti rilevato in revisione. |
| Verifica feature flag strict | **PASS** | 50 flag attivi, 14 archiviati, zero flag scaduti. |
| Secret scan | **PASS** | Zero leak rilevati su 1.389 file tracciati. |
| Audit multilayer rapido | **PASS con warning** | Exit code 0; audit segnala 119 finding medium e 108 advisory; il livello critico/high riportato è zero. Sono debito/avvisi da governare, non equivalgono a zero problemi. |
| Full-repo seal-integrity sweep | **PASS** | Zero violazioni nello sweep; verificata la separazione dell’autorità di certificazione. |
| `npm run build:server` | **PASS** | Server compilato (`dist-server/server.mjs`). Artefatto rimosso dopo il test. |
| `npm run build:runners` | **PASS** | Daemon Lean e FEMEV compilati. Bundle tracciati ripristinati esattamente al contenuto del commit dopo il controllo. |
| `npm run build` (frontend Vite) | **FAIL, causa ambientale/toolchain locale dimostrata** | Vite non riesce a caricare `lightningcss`: manca il binario nativo `lightningcss.linux-arm64-gnu.node` nel pacchetto installato. Non dimostra una regressione sorgente. |
| `npm run bundle:measure` | **FAIL conseguente** | `dist/` non esiste perché il build frontend locale precedente non è arrivato alla produzione dell’output. Il risultato non misura il bundle e non contraddice il gate bundle verde in CI. |
| `npm run lint` / typecheck locale | **FAIL prima del typecheck del progetto** | Il launcher TypeScript non trova `@typescript/typescript-linux-arm64`. Di conseguenza l’ESLint concatenato non viene raggiunto; il risultato locale non è un finding di lint applicativo. La CI sullo stesso SHA ha superato typecheck/ESLint nel job principale. |
| `npm run test:negative` | **FAIL non conclusivo** | Il test negativo non trova il binario TypeScript ARM64 e quindi non vede gli error code attesi `TS7006`, `TS18047`, `TS2322`. Non prova che quei casi siano accettati dal codice; indica che la precondizione del compilatore manca. |

### Risultati Python locali

| Gate | Esito | Dettaglio |
|---|---|---|
| Ruff `0.6.9` sul solo repository | **FAIL** | 184 finding in 6 file: PT009 79, E501 45, N815 36, ANN101 17, PT027 5, RUF100 2. Il selettore `TCH` in `pyproject.toml` è valido e non è la causa del failure; i finding sono violazioni residue reali. |
| `mypy` | **PASS** | Nessun problema in 7 file sorgente controllati. |
| `pytest` con coverage | **PASS** | 16/16 test; coverage Python 99% (205 statements, 3 non coperti nel wrapper LeanCert; altri moduli elencati al 100%). |
| Parità contrattuale Python | **PASS** | 14/14 test. |
| Controllo PEP locale | **PASS** | 9 file Python, zero errori e zero warning secondo `scripts/check-python-pep.py`. |

**Qualità del dato Ruff.** Una prima invocazione locale di Ruff dalla root ha incluso il virtualenv `.venv-qa` e prodotto 103.975 finding: quel conteggio non descrive il repository e non è usato nel verdetto. È stata eseguita un’analisi filtrata sul solo codice/progetto; i 184 finding qui riportati, ripartiti per codice sopra, sono il dato valido. La CI non ha un venv locale da incorporare nel checkout: ha fallito il passo Ruff stesso. La scelta corretta è correggere i 184 problemi di progetto e, separatamente, assicurare che gli ambienti di sviluppo escludano i virtualenv dalla scansione, senza nascondere directory sorgente o disattivare regole.

## 4. CI GitHub sul commit corrente

Run pubblica: [GitHub Actions #27 — run 51628789321](https://github.com/Dede78dede/Poliglot-Lean4-python-/actions/runs/51628789321).

| Job / gate | Stato CI | Evidenza disponibile | Interpretazione |
|---|---|---|---|
| Build, Security, Architecture & Verification Suites | **SUCCESS** | Job principale verde. Passano typecheck/ESLint, build, bundle, audit multilayer, coverage V8 globale, suite primarie/estese, Phase 15, MCP e seal sweep secondo gli step del workflow. | Forte evidenza positiva sul percorso primario Node in runner CI; non annulla gli altri job rossi. |
| Python Contracts, Ruff Lint, Mypy Strict & Pytest Coverage | **FAILURE** | Annotazione del gate aggregato: `ruff step outcome=failure`. Le verifiche locali indipendenti confermano 184 finding Ruff nel codice. Mypy, pytest e parity risultano superati. | Correggere i finding e rendere verde il gate aggregato; non basta che i tre sottogate Python non-Ruff siano verdi. |
| G0 Release Provenance & SBOM | **SUCCESS** | Job pubblico verde. | Evidenza positiva di generazione/verifica di provenienza e SBOM secondo il job configurato; non sostituisce i test live. |
| G1/G2 Docker Compose & Container Isolation | **FAILURE** | Lo step pubblico “Validate Compose Topology & Run Live G1/G2 Stack” è fallito. Il workflow richiede `RUN_COMPOSE_STACK=true` e una variabile `KIMINA_SERVER_IMAGE` con digest immutabile `@sha256:<64-hex>`. | È accertato il failure del gate. Non è accertato che la causa effettiva sia la variabile assente, il digest, Compose, l’avvio del servizio o il test di isolamento: i log diagnostici non sono accessibili anonimamente. Non classificare come pass o come semplice “Docker non disponibile”. |
| W4 Real-Time Collaboration Playwright | **FAILURE** | Step “Run W4 Two-Browser Playwright Smoke Against Live Studio Server” fallito; artefatto `playwright-w4-diagnostics` presente ma non scaricabile con accesso anonimo (API 401). | La failure è certa; causa e assertion fallita non sono confermate. Servono log completi e riproduzione contro server live. |
| Replay esterno Lean 4 | **SKIPPED** | Job di replay `leanchecker / SafeVerify / Comparator` skipped. | Non è un successo né un failure: la validazione kernel esterna non è stata eseguita. |
| CodeQL | **SUCCESS** | Run pubblica associata `51628789107` verde. | Evidenza positiva SAST CodeQL per il workflow configurato. |
| SonarCloud | **FAILURE, fuori perimetro** | Run `51628789166` rossa. | Escluso dalla valutazione di readiness come richiesto nel perimetro precedente; non dichiarato superato. Il responsabile del controllo deve esaminarlo prima del rilascio se è un requisito del progetto. |

Il workflow e i job mostrano inoltre avvisi di manutenzione sulle action che usano runtime Node 20 forzato a Node 24. Non è la causa dimostrata dei failure correnti, ma è una voce di aggiornamento preventivo: verificare versioni e compatibilità delle action con il runtime previsto da GitHub Actions.

## 5. Revisione tecnica e rilievi

### 5.1 Contratto consensus `code` / `files` — gap verificato

In `shared/contracts/api-contracts.ts`, la logica `superRefine` respinge quando `code` e `files` sono entrambi presenti. Il test aggiunto in `tests/unit/p0-consensus-xor-and-runner-env.test.ts` verifica snippet solo, progetto solo e entrambi presenti (incluso caso vuoto). La richiesta dell’operazione è però “uno e uno solo”: il caso in cui **nessuno dei due campi** sia presente non è vietato dalla condizione implementata e non è coperto dal test. Ho eseguito un `safeParse` diretto con tutti gli altri campi obbligatori validi: il payload senza `code` e senza `files` viene accettato (`success: true`).

**Valutazione:** rilievo contrattuale reale, non regressione dimostrata dei refactoring recenti. La validazione di route può eventualmente introdurre una seconda protezione; questa possibilità non rende corretto lo schema condiviso e va dimostrata con test di route prima di considerare risolto il difetto.

**Scelta tecnica raccomandata:** definire un’unica regola contrattuale per i due casi validi (snippet con `code` oppure project con `files`) e rifiutare esplicitamente sia il caso “nessuno” sia “entrambi”. Collegare la presenza del campo a `scope` (`snippet` → solo `code`; `project` → solo `files`) se questa è la semantica di dominio, così non si accetta anche una combinazione formalmente singola ma incoerente. Aggiungere test schema e HTTP per tutti e quattro i casi: solo `code`, solo `files`, nessuno, entrambi; per le richieste invalide verificare risposta RFC 9457 400 e che nessun engine venga invocato. Mantenere messaggi ed error code tipizzati, senza magic string sparse o bypass del validator.

### 5.2 Lockfile e riproducibilità della supply chain

`package-lock.json` è il lockfile canonico indicato dai controlli di progetto; la policy generale rileva 10/10 controlli passati, ma il controllo strict continua a segnalare 130 entry senza `integrity` e 130 senza `resolved`. Il file è rimasto invariato durante questa revisione (SHA-256 verificato: `2d6140173b7e7354d957e4c9a62a9dce482edc4cd59e1e515549065b8941bcbf`). Non è stato modificato per tentare di “far passare” il gate.

**Scelta tecnica raccomandata:** rigenerare il lockfile in un checkout pulito e controllato con versione npm dichiarata dal progetto, verificando prima package manager canonico e dipendenze intenzionalmente local/file/URL. Confrontare il diff per pacchetto e versione, assicurare `resolved` e `integrity` per ogni dipendenza registry applicabile, poi eseguire `npm ci --ignore-scripts`, `npm ls --all`, policy e strict check, audit completo e build/test. Non usare `npm install --package-lock-only` alla cieca come sostituto della revisione: una modifica automatica può aggiornare il grafo senza prova che le versioni/pin attesi siano conservati. Non introdurre un secondo lockfile in competizione.

### 5.3 Ruff e qualità Python

La CI usa Ruff `0.6.9`; il selettore `TCH` corretto rimuove il problema di configurazione visto in una versione precedente, ma la scansione del codice trova ancora 184 violazioni. Le classi più numerose sono asserzioni `unittest` usate nei test (`PT009`), righe oltre limite (`E501`), naming di campi (`N815`) e annotazioni (`ANN101`). La remediation non deve limitarsi a cambiare o allentare i selettori.

**Scelta tecnica raccomandata:** assegnare i sei gruppi ai file effettivi e correggere progressivamente con review semantica. Priorità: sostituire gli assert `unittest` con assert/pytest secondo la configurazione del progetto; rispettare line length senza spezzare in modo opaco le stringhe/asserzioni; rinominare campi non standard solo se non cambia il wire format, altrimenti mantenere alias/serializzazione espliciti e test di parità TS↔Pydantic; rimuovere gli ignore Ruff inutilizzati invece di sopprimere la regola. Aggiungere un controllo che non includa la directory del venv locale e mantenere la scansione CI sulla repository intera.

### 5.4 Docker G1/G2 — non diagnosticabile dai log anonimi

Il workflow rende espliciti digest immutabile dell’immagine Kimina e avvio Compose. Il job remoto fallisce nello step che valida topologia e avvia lo stack G1/G2; non è stata ottenuta la traccia diagnostica. Pertanto **non** è possibile asserire che manchi `KIMINA_SERVER_IMAGE`, che il digest sia errato, che Compose sia malformato o che il container abbia fallito healthcheck. Sarebbe scorretto fissare uno di questi scenari come causa senza log.

**Scelta tecnica raccomandata:** recuperare il log completo dello step e l’artefatto diagnostico con permessi del maintainer; registrare commit SHA e digest immutabile utilizzati; riprodurre sulla stessa immagine e versione Docker/Compose; separare gli step in output leggibile (validazione YAML/topology, pull/build, boot, health/readiness, autenticazione, isolamento, teardown). Verificare least privilege, filesystem/utente, rete, capability, env allowlist, token non propagati e cleanup, oltre ai criteri funzionali G1/G2. In CI, ogni prerequisito mancante deve produrre un errore esplicito e diagnosticabile; non sostituire il gate con un test di stub né trasformare l’assenza di Docker in skip silenzioso. Se il requisito del progetto è che G1/G2 blocchi la release, il workflow deve rimanere required.

### 5.5 W4 Playwright e collaborazione — failure reale, dettaglio mancante

Il job W4 fallisce durante lo smoke a due browser contro il server live. Il relativo artefatto diagnostico esiste ma non è accessibile anonimamente. I test Node locali che esercitano Yjs, ACL e WebSocket non equivalgono a un test browser end-to-end e non cancellano il failure CI.

**Scelta tecnica raccomandata:** recuperare trace/video/screenshot, console e log server del run; classificare prima l’assertion fallita (bootstrap/auth, token, origin, websocket handshake, sincronizzazione, permessi o teardown). Correggere solo dopo aver riprodotto; quindi eseguire il test con due contesti browser reali, includendo almeno convergenza su edit concorrenti, rifiuto origin non allowlisted, token invalido/riuso, ruolo read-only, riconnessione e assenza di leakage di credenziali nei log. Conservare test deterministici senza ridurre le asserzioni o sostituire il server live con mock per ottenere un verde artificiale.

### 5.6 Ambiente locale ARM64 e interpretazione corretta dei gate

La CI primaria ha superato typecheck, build e bundle; il runner locale ARM64 ha invece binari nativi mancanti: TypeScript cerca `@typescript/typescript-linux-arm64`, mentre Vite/Tailwind non trova il modulo Lightning CSS ARM64. Il test negativo fallisce per lo stesso motivo di TypeScript e il bundle fallisce perché il build non ha prodotto `dist/`. La correlazione dimostra una precondizione d’installazione mancante; non permette di attribuire un errore di compilazione o bundle al codice.

**Scelta tecnica raccomandata:** definire formalmente le piattaforme Node supportate e verificare installazione/build su ciascuna piattaforma dichiarata. Su ARM64, controllare la risoluzione delle optionalDependencies e del lockfile con la stessa versione npm; in ambienti CI, includere un job ARM64 solo se la piattaforma è supportata in produzione o sviluppo. Se ARM64 non è supportata, documentare il limite e non presentare quel run come validazione di build. In ogni caso i gate di rilascio vanno ripetuti su ambiente pulito equivalente al runner CI, non dedotti da una macchina con moduli binari mancanti.

### 5.7 Audit, warning e qualità dei test

L’audit rapido termina con exit code 0 e riporta zero critical/high, ma lascia 119 medium e 108 advisory. I test di integrazione passano, pur stampando warning React `act(...)`; il DOM di test riporta anche navigazioni non implementate. Sono elementi di manutenzione e qualità, non failure corrente. Non vanno però “puliti” sopprimendo output o abbassando livelli: prima identificare le cause e verificare che l’asserzione rimanga significativa.

Lo sweep dei sigilli, secret scan, architettura, contratti esistenti, governance feature flag e provenienza/SBOM sono segnali positivi. Restano inoltre non dimostrati dalla run corrente il replay Lean esterno e i gate live Docker/Playwright. Ogni prova non eseguita deve mantenere tale stato esplicito.

## 6. Piano di risoluzione: priorità, scelta e criterio di chiusura

| Priorità | Problema / scelta | Criterio verificabile di chiusura |
|---|---|---|
| **P0 — release gate** | Correggere i 184 finding Ruff senza allentare regole o omettere file sorgente. | `ruff check .` con versione CI fissata, exit code 0; job Python aggregato verde sullo SHA candidato. |
| **P0 — release gate** | Ottenere diagnosi completa G1/G2 e correggere la causa reale, mantenendo stack e test effettivi. | Topology e live stack validati; health/readiness, controlli isolamento e teardown passano in CI con immagine pin a digest immutabile. |
| **P0 — release gate** | Ottenere diagnosi completa W4 e correggere il test/runtime senza indebolire le asserzioni. | Playwright W4 verde su due browser e server live, con evidenze dei principali requisiti di collaborazione e sicurezza. |
| **P0 — supply chain** | Risolvere il lockfile strict in checkout pulito, preservando il grafo approvato. | `check:lockfile --strict-integrity`, policy, `npm ci`, audit e installazione da lockfile passano; diff del lockfile revisionato e motivato. |
| **P1 — correttezza contratto** | Imporre XOR esatto tra `code` e `files`, includendo coerenza con `scope` e test HTTP. | Schema rifiuta nessuno/entrambi/incoerenza scope; accetta solo i due casi validi; test dimostra 400 RFC 9457 senza chiamata ai motori per input invalido. |
| **P1 — riproducibilità** | Stabilire il supporto ufficiale ARM64 e correggere/installare le optionalDependencies se supportato. | Clean install e build ripetibili su ogni target dichiarato, oppure limite ARM64 formalmente documentato e CI allineata ai target supportati. |
| **P1 — prova kernel** | Eseguire il replay Lean esterno in un runner qualificato, oppure dichiarare il gate non richiesto con motivazione approvata. | Replay Lean verde e artefatto associato allo SHA, oppure decisione esplicita che lo mantiene fuori dalla release; mai convertire `skipped` in `passed`. |
| **P2 — manutenzione** | Ridurre warning React `act`, navigazioni mockate non implementate e finding audit medium/advisory per priorità/rischio. | Warning classificati e backlog con proprietario/criterio; nessuna soppressione globale; ratchet che impedisce regressioni. |
| **P2 — manutenzione CI** | Aggiornare/verificare le action che usano runtime Node 20 e allineare alla policy corrente di GitHub. | Workflow senza warning deprecazione o con eccezione motivata, testato su run verde. |
| **Fuori perimetro esplicito** | SonarCloud non valutato come gate di questa revisione su richiesta precedente; run #28 è rossa. | Analisi svolta dal responsabile SonarCloud e risultato documentato, se SonarCloud resta requisito di rilascio. |

**Regola di merge e release:** eseguire tutti i gate required su un solo commit SHA immutabile. Se il fix produce un nuovo commit, la run precedente non certifica il nuovo SHA. Conservare URL run, SHA, artefatti, versioni toolchain, digest immagini e output dei gate; non affidarsi a test eseguiti su commit diversi.

## 7. Riferimenti verificabili

Questo report contiene i risultati e le conclusioni essenziali e non richiede la lettura di report precedenti. I seguenti riferimenti servono a riprodurre o contestualizzare i controlli, non sostituiscono i dati riportati qui:

- Repository esaminato: [run CI #27](https://github.com/Dede78dede/Poliglot-Lean4-python-/actions/runs/51628789321); [CodeQL run](https://github.com/Dede78dede/Poliglot-Lean4-python-/actions/runs/51628789107); [SonarCloud run #28, fuori perimetro](https://github.com/Dede78dede/Poliglot-Lean4-python-/actions/runs/51628789166).
- File del repository da usare per riprodurre i controlli: `.github/workflows/ci.yml`, `package.json`, `pyproject.toml`, `scripts/check-lockfile.ts`, `shared/contracts/api-contracts.ts`, `tests/unit/p0-consensus-xor-and-runner-env.test.ts`, `scripts/run-coverage-sharded.ts` e `scripts/check-python-pep.py`.
- NIST, *Secure Software Development Framework (SSDF) Version 1.1*, SP 800-218: https://csrc.nist.gov/pubs/sp/800/218/final.
- GitHub, *Secure use reference* per GitHub Actions: https://docs.github.com/en/actions/reference/security/secure-use.
- Docker, *Docker Engine security*: https://docs.docker.com/engine/security/.
- Lean Language Reference, *Validating a Lean proof*: https://lean-lang.org/doc/reference/latest/ValidatingProofs/.
- Lean Language Reference, *Lake build tool*: https://lean-lang.org/doc/reference/latest/Build-Tools-and-Distribution/Lake/.

Le fonti ufficiali supportano principi generali — sviluppo sicuro e verificabile, hardening delle pipeline CI, isolamento Docker e validazione delle prove — ma non certificano questa specifica versione del progetto. La certificazione del commit dipende dai gate e dalle evidenze sopra descritti.

## 8. Roadmap verso una versione definitiva, consolidata e conforme alle best practice

La roadmap è deliberatamente ordinata per dipendenze: prima correggere e verificare i gate di release, poi consolidare contratti e riproducibilità, infine ridurre debito e introdurre governance durevole. Non presuppone date o stime non verificate.

### Fase A — Chiusura dei blocchi di release

1. **Baseline riproducibile:** creare un candidato immutabile con Node/npm e Python della CI, acquisire lo SHA, le versioni e i log; verificare che non vi siano working tree changes o artefatti non tracciati che alterino l’esecuzione.
2. **Lockfile e dipendenze:** rigenerare/revisionare `package-lock.json` in ambiente pulito e coerente con il package manager canonico; convalidare pin, URL e integrity; eseguire policy e strict check, installazione da lockfile, audit e controllo dell’albero installato. Non modificare le versioni senza motivazione e revisione.
3. **Qualità Python:** risolvere i 184 Ruff finding in incrementi piccoli, preservando serializzazione, alias e parità Pydantic/TypeScript. Mantenere Ruff, mypy strict, pytest, parity e PEP check attivi; non aggiungere esclusioni generalizzate né `noqa` per far passare il gate.
4. **Diagnosi e chiusura G1/G2:** accedere ai log e agli artefatti, verificare input/digest/Compose/runtime, correggere la causa dimostrata, eseguire stack container reale e conservare prova di isolamento, readiness, auth e cleanup.
5. **Diagnosi e chiusura W4:** recuperare trace e log browser/server, riprodurre failure e correggere la causa; mantenere due client browser contro server live e tutti i controlli ACL/auth/origin/riconnessione.
6. **Esecuzione CI completa:** includere tutti i job required sullo stesso commit, compresi G0, Python, G1/G2, W4 e replay Lean ove richiesto. Nessuno `skipped`, warning o failure va trasformato in pass implicito.
7. **Decisione release:** promuovere a GA soltanto se tutti i gate P0 richiesti sono verdi, i risultati sono associati allo stesso SHA e chi detiene il rilascio approva le eventuali esclusioni residue. SonarCloud resta un’attività del suo responsabile, non un risultato attribuito a questa revisione.

### Fase B — Correttezza dei confini e resilienza

1. Formalizzare in schema il contratto XOR `code`/`files` e la relazione con `scope`; aggiungere test negativi schema/HTTP ed evitare logica duplicata divergente tra client, API e modelli Python.
2. Definire piattaforme ufficialmente supportate; costruire matrice di installazione/build per Node, npm e Python e coprire le dipendenze native opzionali per ciascun target supportato.
3. Validare integrazioni esterne reali: Docker e runner con immagini immutabili, database quando richiesto, browser end-to-end, toolchain Lean qualificata. Separare test di contratto/mocked tests dalle prove live senza confonderne il valore.
4. Verificare la semantica dei confini di sicurezza: autenticazione, tenant/RBAC, origin, token monouso, subprocess environment allowlist, redazione log, limiti risorsa, retry/timeouts, error envelope RFC 9457 e fail-closed. Ogni test deve verificare anche che un rifiuto non invochi motori o side effect.
5. Stabilire contratti API versionati e generazione/parità deterministica TypeScript↔Python; coprire round-trip, campi sconosciuti, versioni, valori limite e canonicalizzazione con fixture controllate e senza dati segreti.

### Fase C — Consolidamento ingegneristico e operabilità

1. Usare l’audit multilayer come backlog ordinato per rischio, non come obiettivo di conteggio. Ridurre prima i finding medium/advisory con impatto runtime, sicurezza o manutenzione; mantenere il gate critico/high e introdurre un ratchet che non consenta regressione.
2. Ridurre i warning React `act(...)` e rendere esplicito cosa è simulato nei test DOM; i mock ammessi devono avere confini, assunzioni e test di contratto documentati e non sostituire le integrazioni live essenziali.
3. Consolidare code ownership e modularità nei componenti, route e runner più complessi; ogni refactoring deve includere test caratterizzanti, parity comportamentale, coverage non regressiva e aggiornamento coordinato degli artefatti generati quando questi sono parte del repository.
4. Aggiornare action e dipendenze con policy di pinning, verifica delle release, digest per container, SBOM, audit e controllo vulnerabilità; pianificare il ritiro delle versioni runtime deprecate senza aggiornamenti non testati.
5. Tenere documentazione operativa, architettura, toolchain matrix, error registry, feature flag e runbook sincronizzati con il comportamento implementato; ogni decisione di esclusione deve avere proprietario, motivazione, scadenza/revisione e criterio di rimozione.

### Fase D — Criteri durevoli per definire “definitiva”

La versione può essere considerata definitiva e consolidata solo quando: i gate required sono verdi sul commit di rilascio; il lockfile riproduce un’installazione completa e verificabile; lint e controlli statici non sono aggirati; test unitari, integrazione e browser hanno significato distinto e copertura adeguata; container, servizi e toolchain di prova sono reali quando il requisito è live; i contratti impongono gli invarianti dichiarati; secret scan, SAST, SBOM e controlli di supply chain sono conservati come artefatti; i limiti non verificati sono espliciti e approvati; e la documentazione descrive esattamente il prodotto rilasciato. Fino al raggiungimento di questi criteri, mantenere lo stato **release hold** anziché dichiarare completamento sulla base dei soli test verdi del job principale.
