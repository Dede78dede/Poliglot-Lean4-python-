# Polyglot Code Studio — Specifica di consolidamento tecnico e chiusura release

**Documento:** `PCS-CONSOLIDATION-SPEC-5S-2026-12-22-001`  
**Versione:** `1.0.0`  
**Data:** 22 dicembre 2026  
**Stato:** Specifica operativa normativa per il team di sviluppo  
**Repository:** [Dede78dede/Poliglot-Lean4-python-](https://github.com/Dede78dede/Poliglot-Lean4-python-)  
**Release di riferimento:** `2.3.0-rc`  
**Baseline Git verificata:** `e0f04d462aa2be7ead62e71ff18b02f58fca59b7`  
**Commit di implementazione dei precedenti sprint di release-readiness:** `a55efd70fb1a1f3ddc387d251428900add5b4d97`  
**Decisione di release:** `HOLD` — nessuna promozione a `2.3.0-ga` finché i gate obbligatori non risultano superati sullo stesso commit immutabile.

---

## 0. Mandato e finalità

Questa specifica assegna cinque sprint sequenziali per completare il consolidamento di Polyglot Code Studio `2.3.0-rc`. Il lavoro parte dal repository attuale e conserva le implementazioni già integrate. Non è un piano per riscrivere il prodotto, sostituire l'architettura o ripristinare meccanicamente componenti storiche.

L'obiettivo è portare il repository a una baseline tecnicamente coerente, verificabile e pronta per una successiva release LTS/GA, chiudendo in particolare cinque aree:

1. **Epistemic Integrity:** rendere completa, autenticabile e non falsificabile l'evidenza usata per la certificazione Lean e la provenance dell'esecuzione.
2. **Legacy Migration:** applicare realmente la migrazione SHA-256 e la quarantena dei dati storici durante caricamento, importazione e recupero dei workspace.
3. **Persistence & Isolation:** rendere affidabile il recupero dei documenti Yjs, completare i percorsi di persistenza e provare l'isolamento multi-tenant su storage reale.
4. **MCP Operational Correctness:** rendere effettive le mutazioni richieste dagli strumenti MCP e collegare le proposte di prova al vero orchestratore di consenso.
5. **Release Closure:** eliminare le regressioni di qualità, completare i gate mancanti e produrre evidenza ripetibile sul medesimo SHA.

I cinque sprint sono una **fase di consolidamento successiva** al lavoro già presente nel commit `a55efd7`; non devono essere presentati come una nuova implementazione da zero dei cinque sprint precedenti.

### 0.1 Regola fondamentale

Una funzione è considerata realizzata soltanto quando:

- esiste nel percorso runtime effettivamente montato;
- opera sul dato e sul contesto corretti;
- preserva isolamento, autorizzazioni e consistenza;
- ha test positivi e negativi pertinenti;
- produce evidenza di esecuzione riproducibile.

La presenza di un modulo, di un'interfaccia, di un ADR, di uno script o di una checklist non dimostra da sola che la relativa funzionalità sia attiva e corretta.

### 0.2 Vincoli inderogabili

- Nessuna regressione funzionale rispetto alla baseline esistente.
- Nessuna perdita di API, contratti, componenti UI, feature attive o dati persistenti, salvo deprecazione formalmente approvata e migrata.
- Nessuna promozione automatica di stato `candidate`, `parsed`, `legacy_unverified`, `unproven` o equivalente a `kernel_verified`.
- Nessuna certificazione basata su simulatore, fallback, euristiche, output incompleto o singolo motore.
- Nessuna mutazione MCP dichiarata `committed` se non è stata realmente applicata e persistita.
- Nessun fallback silenzioso da PostgreSQL/SQLite a memoria o filesystem quando il database è stato configurato come storage autorevole.
- Nessun gate `SKIPPED`, `SKIPPED-ENV`, `BLOCKED`, `WARN` o non eseguito può essere trattato come `PASS`.
- Nessuna modifica diretta al branch principale senza PR, review e prove allegate.
- Ogni sprint si chiude con un gate documentato; lo sprint seguente non può essere promosso se quello precedente non è chiuso.

---

## 1. Baseline tecnica e stato verificato

### 1.1 Identità della baseline

| Elemento | Valore |
|---|---|
| Repository | `Dede78dede/Poliglot-Lean4-python-` |
| Branch di riferimento | branch predefinito del repository |
| HEAD | `e0f04d462aa2be7ead62e71ff18b02f58fca59b7` |
| Data commit HEAD | 21 dicembre 2026 |
| Commit feature precedente | `a55efd70fb1a1f3ddc387d251428900add5b4d97` |
| Versione package | `2.3.0-rc` |
| Node richiesto | `>=22.0.0` |
| Lean predefinito | `v4.35.0-rc4` |
| Decisione GA | HOLD |

Il controllo GitHub effettuato il 22 dicembre 2026 non ha rilevato commit successivi a `e0f04d4` nei cinque commit più recenti restituiti dal repository.

### 1.2 Implementazioni che devono essere conservate

La baseline include già, tra le altre, le seguenti componenti:

- React 19, TypeScript, Vite 8, Monaco Editor e build client/server separati;
- Pyodide Worker, OPFS e flussi di esecuzione frontend;
- Express 5 con `server/src/app.ts` come Application Factory e `server.ts` come bootstrap;
- contratti condivisi, REST, SSE, MCP e WebSocket;
- `KiminaClientProxy`, `LeanProjectRunner`, `ConsensusExecutionOrchestrator` e `hybrid-adjudicator.ts`;
- preflight lessicale Lean, digest SHA-256 sincrono condiviso e canonicalizzazione dei payload;
- token tenant-bound, ticket monouso per stream/WebSocket e middleware RBAC;
- adapter di persistenza in memoria, SQLite WAL e PostgreSQL con RLS;
- persistenza dei workspace, nodi Blueprint e ledger;
- cifratura AES-256-GCM delle impostazioni e quarantena dei payload non validi;
- MCP browser proxy e implementazione MCP server-side;
- collaborazione Yjs con snapshot, WebSocket e test Playwright a due contesti;
- route manifest, controlli architetturali, governance delle feature flag, controlli bundle e workflow CI.

L'inventario funzionale deve continuare a essere ricavato dinamicamente dal repository: non devono essere reintrodotti conteggi storici rigidi di moduli, componenti o route.

### 1.3 Evidenze CI della baseline

Le esecuzioni GitHub Actions più recenti disponibili alla verifica sono:

| Workflow | Run | Esito osservato | Interpretazione |
|---|---:|---|---|
| Polyglot Code Studio CI | `50904819055` | FAIL | Il gate multilivello si interrompe; altri gate dipendenti non vengono eseguiti. |
| CodeQL Advanced Security | `50904819152` | PASS | Analisi CodeQL conclusa con successo. |
| SonarCloud Quality Gate | `50904819035` | FAIL | Errore di autenticazione/configurazione del servizio esterno. SonarCloud è indicato come escluso dal workstream GA corrente nei documenti di release; non va trasformato in requisito GA senza nuova decisione di scope. |

Riferimenti:

- [CI principale — run 50904819055](https://github.com/Dede78dede/Poliglot-Lean4-python-/actions/runs/50904819055)
- [CodeQL — run 50904819152](https://github.com/Dede78dede/Poliglot-Lean4-python-/actions/runs/50904819152)
- [SonarCloud — run 50904819035](https://github.com/Dede78dede/Poliglot-Lean4-python-/actions/runs/50904819035)

Nel log del run CI corrente il multilayer audit riporta quattro regressioni rispetto al ratchet:

| Metrica | Baseline | Valore rilevato | Delta |
|---|---:|---:|---:|
| `emptyCatchBlocks` | 76 | 78 | +2 |
| `nonNullAssertions` | 31 | 32 | +1 |
| `fnsOver150` | 87 | 89 | +2 |
| `fnsCcOver25` | 28 | 29 | +1 |

Il medesimo audit riporta `L1`, `L2` e `L3` in `WARN`, `L4` in `PASS`, `L5` in `SKIPPED-ENV` per assenza degli strumenti Python nell'ambiente del multilayer audit, `L6` in `PASS` e `L7` in `PASS`. Il ratchet rende comunque l'esito complessivo `FAIL`.

Il job Python QA separato ha segnalato **122 violazioni Ruff**. Mypy e Pytest risultano verdi nel job Python consultato. Questi risultati non equivalgono a una chiusura della qualità Python perché Ruff resta fallito.

I job che dipendono dal gate `verify` — tra cui i controlli Docker/live stack e Playwright W4 — non possono essere considerati superati quando la dipendenza fallisce. Un job saltato per dipendenza non è un test fallito, ma nemmeno una prova positiva.

### 1.4 Documentazione di baseline da mantenere allineata

- `docs/architecture/status.md`
- `reports/release-2.3.0-ga-checklist.md`
- `reports/release-readiness-closure-final-dossier.md`
- `reports/ci-and-lockfile-remediation-runbook.md`
- `docs/adr/ADR-020-sha256-canonicalization-and-digest-migration.md`
- `docs/adr/ADR-022-tenant-bound-identity-and-token-model.md`
- `docs/adr/ADR-023-async-persistence-ports-and-postgres-rls.md`
- `docs/adr/ADR-024-workspace-and-ledger-durable-persistence.md`
- `docs/adr/ADR-032-release-gate-semantics-and-evidence-provenance.md`

La documentazione va aggiornata dopo la verifica delle implementazioni, mai anticipando esiti non ancora conseguiti.

---

## 2. Architettura target e invarianti condivisi

### 2.1 Autorità epistemica

`server/src/services/verification/hybrid-adjudicator.ts` rimane l'unica autorità che può produrre il verdetto di consenso certificante e il seal `SEAL_KERNEL_VERIFIED_TIER5`.

Tutti gli altri componenti possono:

- analizzare sintassi;
- eseguire controlli preliminari;
- generare suggerimenti;
- eseguire build o verifiche singole;
- produrre evidenza non certificante;
- proporre una modifica o una prova.

Non possono attribuire autonomamente `kernel_verified`, creare un certificato sintetico o asserire un commit certificato.

### 2.2 Separazione delle classi di evidenza

Il dominio deve distinguere almeno:

| Classe | Significato | Può produrre `kernel_verified`? |
|---|---|---:|
| `static_analysis` | Parsing, AST, lint, analisi euristica | No |
| `preflight` | Controlli lessicali e di policy prima dei motori | No |
| `simulated` | Esecuzione simulata o fallback locale | No |
| `single_engine` | Evidenza di un solo motore | No |
| `empirical_test` | Test empirici eseguiti e misurati | No; può produrre solo certificazione empirica specifica |
| `dual_engine_consensus` | Kimina e Lake reali, confrontabili, provenienza valida, audit assiomatico completo | Sì, solo se tutte le precondizioni sono vere |

Una certificazione empirica Python e una certificazione kernel Lean sono oggetti diversi, con claim e livelli diversi. Non devono essere confusi o intercambiati.

### 2.3 Provenance e identità dell'esecuzione

La firma HMAC del server prova che il server ha firmato una determinata evidenza. Non prova, da sola, che l'immagine del motore fosse quella dichiarata, che il report assiomatico sia completo o che il motore fosse realmente indipendente.

Per rendere certificante l'evidenza, i seguenti attributi devono provenire da configurazione/deployment attendibili o da risposta autenticata del servizio verificata dal server:

- digest immutabile dell'immagine Kimina;
- digest immutabile dell'immagine Lake runner;
- toolchain Lean effettivamente usata;
- digest del manifest di progetto e delle dipendenze rilevanti;
- digest del sorgente canonico;
- request ID e target effettivamente verificati;
- audit assiomatico completo;
- timestamp, nonce e firma di provenance.

I campi `kiminaImageDigest` e `lakeRunnerImageDigest` presenti in una richiesta client non sono attestazioni attendibili. Possono essere usati come vincoli di confronto richiesti dal client, ma non devono diventare la fonte della verità certificante.

In produzione non devono essere accettati valori sostitutivi come `kimina-live`, `lake-server-v1` o simili come identità di immagine. Un digest assente, non immutabile o non confrontabile deve produrre esito `unconfirmed`.

### 2.4 Modello tenant e identità

La fonte della tenant identity è il principal autenticato. `X-Tenant-Id` è soltanto un controllo di coerenza: se presente e diverso dal tenant del token deve essere rifiutato. Nessun handler deve usare un tenant proveniente dal body o dall'header per sostituire il tenant del principal.

Le operazioni di workspace devono derivare `actorId`, ruolo e tenant dal principal autenticato. Campi `userId`, `author`, `role` o `tenantId` inviati dal client non devono essere accettati come autorità.

### 2.5 Persistenza autorevole

Quando `POLYGLOT_DB_DIALECT=sqlite` o `postgres`, il database configurato è la fonte autorevole dei dati persistenti. Un errore di database non deve causare una scrittura alternativa silenziosa su RAM o filesystem che crei due versioni divergenti.

Il filesystem può essere usato come cache, export o snapshot operativo esplicitamente secondario; non deve essere presentato come replica autorevole senza un protocollo di sincronizzazione e recupero.

### 2.6 Compatibilità e zero-loss

Ogni cambiamento di schema o semantica deve includere:

- migrazione versionata e idempotente;
- backup o snapshot prima della trasformazione;
- test su dati legacy reali o fixture rappresentative;
- modalità di rollback o procedura di recovery;
- report di migrazione con contatori e identificativi;
- conservazione dei dati originali in caso di quarantena.

Non è ammesso correggere una catena di ledger riscrivendo la storia come se fosse stata originariamente prodotta dal nuovo algoritmo. Una migrazione del ledger deve essere registrata come evento di transizione verificabile.

---

# 3. Sprint 1 — Epistemic Integrity e provenance dell'esecuzione Lean

**Priorità:** P0 / bloccante per la certificazione  
**Goal:** garantire che un seal kernel sia emesso soltanto quando entrambi i motori reali hanno verificato lo stesso obbligo, con audit assiomatico completo e provenienza attendibile.

## 3.1 Baseline e moduli coinvolti

Moduli principali:

- `server/src/runners/lean-runner-daemon.ts`
- `server/src/services/lean-project-runner.ts`
- `server/src/services/kimina-client-proxy.ts`
- `server/src/services/kimina-response-parser.ts`
- `server/src/services/verification/adjudicator-comparability.ts`
- `server/src/services/verification/hybrid-adjudicator.ts`
- `server/src/services/verification/consensus-orchestrator.ts`
- `server/src/services/verification/server-provenance.ts`
- `server/src/routes/lean.ts`
- `shared/verification/lean-lexical-preflight.ts`
- `shared/crypto/sha256.ts`
- `scripts/check-epistemic-authority.ts`
- `scripts/seal-integrity-sweep.sh`

Implementazioni già presenti da conservare:

- `/api/v1/lean/execute` è non-certificante e restituisce `verified: false` e `certification: null`;
- `/api/v1/lean/consensus` valida il digest del payload, verifica la canonicalizzazione e rifiuta evidenza fornita dal client;
- il preflight lessicale viene eseguito prima del dispatch a Kimina e Lake;
- l'orchestratore interroga i due motori con `Promise.allSettled` e produce un verdetto di consenso;
- `hybrid-adjudicator.ts` è già il solo modulo certificante, verificato tramite AST check.

## 3.2 Problema da risolvere: audit assiomatico derivato da output testuale

`buildAxiomAuditEnvelope()` nel runner daemon individua le righe `depends on axioms: [...]` e `does not depend on any axioms` dentro `stdout`/`stderr`. Il report viene classificato `reported` se è stata trovata almeno una corrispondenza.

Questo meccanismo non dimostra che:

- tutte le dichiarazioni target siano state enumerate;
- ogni target abbia un risultato assiomatico corrispondente;
- il numero di dichiarazioni esaminate sia quello atteso;
- l'output riconosciuto provenga esclusivamente dal canale di audit del kernel e non da output generato durante la build;
- un report parziale o incompleto non venga interpretato come audit concluso.

Il digest SHA-256 del report protegge l'integrità dei campi serializzati rispetto a modifiche successive; non autentica l'origine del report e non dimostra la completezza dell'audit.

`auditAxiomsCore()` deve inoltre imporre una condizione esplicita di completezza, non limitandosi a verificare `status` e lista degli assiomi.

## 3.3 Decisione tecnica obbligatoria

Introdurre un **protocollo di audit strutturato e completo** generato dal runner fidato, separato dall'output ordinario del progetto.

Il protocollo deve:

1. Enumerare in modo deterministico tutti i target dichiarati dalla richiesta e risolverli rispetto all'ambiente Lean effettivamente compilato.
2. Eseguire il controllo assiomatico per ogni target richiesto usando l'ambiente/kernel Lean reale, senza inferire il risultato da output generico del progetto.
3. Produrre un record per ogni target con nome qualificato, esito, insieme degli assiomi transitivi rilevati e toolchain.
4. Produrre un riepilogo con `expectedTargets`, `auditedTargets`, `declarationsAudited`, elenco dei target mancanti e versione del protocollo.
5. Legare il report a `requestId`, `sourceDigest`, `manifestDigest`, `toolchain` e identità del runner.
6. Separare il canale machine-readable dall'output non attendibile della build. L'output testuale ordinario non deve essere sufficiente a generare un report valido.
7. Consentire la verifica crittografica del report e della sua provenienza da parte del server orchestratore.

Il team può scegliere l'implementazione concreta — per esempio un plugin/comando Lean controllato dal runner che interroga l'ambiente e serializza risultati deterministici — ma deve documentare il protocollo, la sua origine e il suo modello di minaccia prima di abilitare la certificazione.

Un report è `passed` soltanto se:

- il numero di target attesi è maggiore di zero;
- tutti i target attesi sono stati verificati esattamente una volta;
- nessun target è mancante, duplicato o inconcludente;
- non sono presenti assiomi fuori dalla allowlist approvata;
- `sorryAx` e ogni altra dipendenza non ammessa sono assenti;
- il digest e la firma sono validi;
- request, sorgente, manifest e toolchain coincidono con la richiesta sottoposta a consenso.

`not_reported`, `not_run`, audit parziale, report malformato, digest non valido o target non risolto devono produrre `unconfirmed` e impedire il seal.

## 3.4 Preflight Lean

Conservare il preflight esistente, verificando almeno:

- commenti lineari `--`;
- commenti a blocco annidati `/- ... -/`;
- stringhe escape e stringhe multilinea supportate dalla grammatica Lean;
- token completi e boundary corretti (`sorryAx` non va confuso con `sorry` lessicale);
- posizioni `path`, `line`, `column` deterministiche;
- scansione di tutti i file Lean della richiesta;
- nessun dispatch dei motori in caso di violazione.

Il preflight è un controllo preliminare, non sostituisce il kernel audit. Le dipendenze assiomatiche come `sorryAx` devono essere controllate nel report effettivo del kernel.

## 3.5 Comparabilità Kimina/Lake

Verificare e rafforzare i controlli già presenti in `adjudicator-comparability.ts` affinché i due risultati siano riferiti allo stesso:

- request ID;
- source digest;
- context/manifest digest;
- elenco ordinato dei target;
- toolchain e policy assiomatica;
- protocollo di verifica;
- ambiente di esecuzione previsto.

Un risultato positivo di un motore e un risultato positivo dell'altro non sono sufficienti se le evidenze non sono confrontabili.

La risposta Kimina deve essere analizzata con schema rigoroso. Assenza di `axioms`, assenza di dati strutturati, sorries segnalati o diagnostica di errore non devono essere interpretati come prova di assenza di assiomi.

## 3.6 Provenance e anti-replay

Correggere `consensus-orchestrator.ts` e `server-provenance.ts`:

- vietare i digest immagine sintetici usati come fallback certificante;
- non firmare come attendibili digest immagine forniti esclusivamente dal client;
- risolvere l'identità delle immagini dai deployment metadata/configurazione server-side e confrontarla con i dati riportati dai runner autenticati;
- richiedere digest immutabile `@sha256:<64 hex>` in produzione per entrambi i motori certificanti;
- non generare provenance certificante per `simulator`, `fallback`, `unavailable` o evidenza non reale;
- legare la provenance ai digest reali del sorgente, del manifest e all'audit assiomatico completo;
- mantenere HMAC, canonicalizzazione JSON, key rotation, scadenze e confronto timing-safe.

**Anti-replay multiistanza:** al momento è presente `SingleInstanceAtomicReplayStore` in memoria. Il controllo della variabile `POLYGLOT_ATOMIC_NONCE_STORE_URL` non equivale a un adapter effettivamente collegato. Scegliere una delle due strategie:

- implementare un adapter atomico condiviso (per esempio Redis `SET NX PX`) e provarne atomicità e TTL; oppure
- vietare esplicitamente il deployment multiistanza finché l'adapter condiviso non esiste.

Non consentire `POLYGLOT_MULTI_INSTANCE=true` soltanto perché la variabile URL è valorizzata.

## 3.7 Test richiesti

Creare/estendere suite di unità, integrazione e negative security test per:

1. report assiomatico completo con tutti i target;
2. un target mancante;
3. target duplicato;
4. zero target;
5. report `not_reported`;
6. report con digest alterato;
7. report riferito a un request ID diverso;
8. report riferito a un source digest diverso;
9. assioma non consentito;
10. `sorryAx` presente;
11. output utente che contiene stringhe simili a `depends on axioms`;
12. output utente che tenta di simulare un report completo;
13. sorgente con `sorry` in commento o stringa, da non bloccare;
14. sorgente con `sorry` come token Lean attivo, da bloccare;
15. un motore simulato e un motore reale;
16. un motore indisponibile;
17. toolchain non coincidente;
18. digest immagine assente o tag mutabile;
19. digest immagine fornito dal client ma diverso da quello configurato sul server;
20. provenance scaduta, replay dello stesso ID e replay di nonce;
21. due richieste concorrenti che tentano di consumare la stessa coppia di nonce;
22. modalità multiistanza senza store atomico effettivo.

## 3.8 Criteri di accettazione S1

- Nessuna API non certificante può emettere `verified: true` o `SEAL_KERNEL_VERIFIED_TIER5`.
- Solo il consenso reale di Kimina + Lake può produrre `confirmed_valid`.
- Ogni target richiesto dispone di un audit assiomatico completo e verificabile.
- Report parziali, assenti, non autenticati o non confrontabili producono `unconfirmed`.
- Nessun digest immagine sintetico o client-controlled è accettato come provenance certificante.
- Anti-replay realmente atomico per il deployment dichiarato, oppure multiistanza esplicitamente vietata.
- `arch:check-epistemic-authority`, `seal-integrity-sweep` e tutte le nuove suite negative passano.

**Gate S1:** `EPISTEMIC_INTEGRITY_PASS`. In caso contrario S2 può procedere solo su attività indipendenti, ma non può modificare o promuovere gli stati di certificazione.

---

# 4. Sprint 2 — Legacy Migration e quarantena SHA-256

**Priorità:** P1 / integrità e compatibilità dati  
**Goal:** rendere operativa, idempotente e verificabile la migrazione dei workspace e dei ledger storici verso la canonicalizzazione v2.

## 4.1 Baseline e moduli coinvolti

- `shared/crypto/sha256.ts`
- `shared/collaboration/hash-migration.ts`
- `shared/collaboration/blueprint-extractor.ts`
- `server/src/services/collaboration/workspace-store.ts`
- `server/src/services/collaboration/workspace-store.types.ts`
- `server/src/services/collaboration/workspace-ledger-service.ts`
- `server/src/services/collaboration/workspace-milestone-service.ts`
- `server/src/persistence/persistence-types.ts`
- `server/src/persistence/sqlite-persistence.ts`
- `server/src/persistence/postgres-persistence.ts`
- `server/src/services/workspace/workspace-archive-service.ts`
- `server/src/routes/workspace.ts`
- route/API di importazione e recupero workspace.

L'ADR-020 definisce già SHA-256 sincrono puro TypeScript, canonicalizzazione v2 e quarantena dei vecchi digest. Il modulo `hash-migration.ts` esiste, ma dall'analisi dei percorsi attivi non risulta dimostrato che venga invocato durante ogni caricamento/idratazione/importazione dei workspace.

## 4.2 Decisione tecnica obbligatoria

Integrare la migrazione nei confini di caricamento e persistenza, non lasciarla come utility opzionale.

La migrazione deve essere applicata almeno a:

- workspace letti da SQLite;
- workspace letti da PostgreSQL;
- workspace ricostruiti da snapshot o store persistente;
- workspace importati da archivio;
- workspace ripristinati da backup;
- workspace inizializzati da fixture/dati dimostrativi quando contengono hash precedenti.

Tutti i percorsi devono passare da un servizio di normalizzazione/migrazione comune, idempotente e testabile.

## 4.3 Classificazione dei record

Ogni nodo storico deve essere classificato almeno come:

- `canonical_v2_valid`: digest SHA-256 conforme e coincidente con il contenuto;
- `legacy_fnv_hash`: digest pseudo-SHA ripetuto a blocchi di 8 caratteri o identificato come formato legacy;
- `digest_mismatch`: digest formalmente valido ma non coincidente con il contenuto;
- `unverified_synthetic_certificate`: certificato o seal storico non supportato da evidenza reale verificabile;
- `malformed_or_unknown`: struttura non interpretabile o versione non supportata.

Per ogni record si deve ricalcolare il digest del contenuto con l'algoritmo canonico v2. Il nuovo digest viene registrato come digest corrente, ma il ricalcolo **non** costituisce una nuova verifica matematica.

## 4.4 Regole di quarantena

- Nessun record legacy deve essere promosso a `kernel_verified` solo perché ora possiede un hash SHA-256 corretto.
- I certificati sintetici o non verificabili vanno rimossi dall'autorità attiva e conservati nell'archivio/quarantena storica per audit.
- I nodi interessati devono assumere stato `legacy_unverified` o uno stato equivalente esplicitamente non certificante.
- Per `axiom` deve essere conservato lo stato epistemico `assumption`; non trasformarlo in teorema verificato.
- `definition` e `inductive` possono essere classificati `parsed` soltanto se il parsing è realmente avvenuto; il parsing non equivale a certificazione.
- La quarantena deve conservare almeno workspace/tenant/node ID, hash precedente, hash ricalcolato, stato precedente, motivo, data, versione migrazione e riferimento alla copia raw del record.

## 4.5 Migrazione del ledger

Non riscrivere retroattivamente la catena storica per farla apparire prodotta dalla canonicalizzazione v2.

Procedura richiesta:

1. verificare la catena legacy con il protocollo storico, quando possibile;
2. preservare gli entry raw e la loro integrità storica;
3. registrare un evento esplicito `ledger_migration_boundary` o schema equivalente;
4. includere digest della catena precedente, versione algoritmo precedente e nuova versione;
5. iniziare la nuova catena v2 da un checkpoint/genesis collegato alla boundary;
6. se la catena precedente è corrotta o non verificabile, indicarlo nel report e non dichiararla valida.

La procedura non deve alterare il contenuto degli entry preesistenti né inventare un'origine attendibile.

## 4.6 Import/export e backup

Il servizio di archivio deve:

- verificare manifest, checksum e dimensioni prima di importare;
- eseguire la migrazione in staging prima di rendere visibile il workspace;
- impedire path traversal e collisioni;
- preservare i dati raw in quarantena quando la migrazione rileva legacy o mismatch;
- esporre un report di importazione con nodi migrati, nodi quarantinati, certificati rimossi, anomalie ledger e versione canonicalizzazione;
- eseguire commit atomico dell'importazione, o rollback completo in caso di errore.

## 4.7 Test richiesti

- workspace interamente legacy FNV;
- workspace con digest SHA-256 v2 valido;
- workspace con digest formalmente valido ma contenuto modificato;
- workspace con certificato sintetico;
- workspace misto legacy/v2;
- importazione archive con hash legacy;
- importazione archive corrotta;
- ripristino backup e doppia esecuzione della migrazione;
- crash durante la migrazione e ripresa;
- tenant differenti con record aventi stessi ID;
- ledger legacy valido e ledger legacy corrotto;
- idempotenza: la seconda esecuzione non cambia il risultato né genera duplicati;
- nessun passaggio automatico a `kernel_verified`.

## 4.8 Criteri di accettazione S2

- Ogni percorso di read/import/restore applica la migrazione prima di esporre i dati al runtime.
- Ogni record storico è classificato e la migrazione è idempotente.
- Nessun certificato legacy non verificabile resta attivo.
- Tutti i raw data quarantinati sono recuperabili e associati al tenant corretto.
- Il ledger storico non viene riscritto retroattivamente; la boundary v2 è auditabile.
- I test su SQLite e PostgreSQL dimostrano lo stesso comportamento.

**Gate S2:** `LEGACY_MIGRATION_PASS`.

---

# 5. Sprint 3 — Persistence, Yjs Recovery e Tenant Isolation

**Priorità:** P1 / integrità dati e sicurezza  
**Goal:** garantire che i workspace e i documenti collaborativi possano essere recuperati dopo riavvio, perdita della cache locale o cambio di istanza, senza violare l'isolamento tenant.

## 5.1 Baseline e moduli coinvolti

- `server/src/persistence/persistence-types.ts`
- `server/src/persistence/persistence-factory.ts`
- `server/src/persistence/sqlite-persistence.ts`
- `server/src/persistence/postgres-persistence.ts`
- `server/src/persistence/migrations/001_multi_tenant_rls.sql`
- `server/src/persistence/migrations/002_sprint3_multi_tenant_rls.sql`
- `server/src/services/collaboration/workspace-store.ts`
- `server/src/services/collaboration/workspace-ledger-service.ts`
- `server/src/services/collaboration/hocuspocus-server.ts`
- `server/src/routes/workspaces.ts`
- `server/src/routes/workspace.ts`
- `server/src/routes/settings.ts`
- `server/src/services/auth/token-vault.ts`
- `server/src/middleware/auth.ts`
- `server.ts` e `server/src/app.ts`.

Le interfacce `PersistenceStore` e i metodi `getCollabSnapshot()` / `upsertCollabSnapshot()` sono presenti. Il problema principale è l'integrazione runtime del percorso di recupero Yjs: il server scrive snapshot e li replica nel database, ma il codice esaminato non utilizza `getCollabSnapshot()` per idratare una stanza al momento della creazione.

Inoltre `persistSnapshot()` effettua la scrittura locale e avvia l'upsert database in modalità non bloccante, ignorando l'errore del mirror. Questo non è sufficiente se il database è la fonte autorevole.

## 5.2 Decisione tecnica obbligatoria: database autorevole

Con persistence attiva:

- il recupero della stanza deve consultare prima lo snapshot database;
- il filesystem può essere usato come cache solo se versione e digest permettono di stabilire che non è più recente del record autorevole;
- un errore database non deve essere ignorato;
- la scrittura deve essere confermata dal database prima che il server dichiari persistito il nuovo snapshot;
- le versioni devono essere monotone e aggiornate con CAS/optimistic concurrency o transazione equivalente;
- il caricamento simultaneo dello stesso documento deve usare una singola operazione di idratazione per chiave tenant/workspace/documento.

Usare un servizio di persistenza asincrono dedicato. Il callback WebSocket non deve mascherare errori o perdere aggiornamenti: può accodare le modifiche, ma il flush deve essere osservabile, ordinato e gestito durante la chiusura del server.

## 5.3 Recupero Yjs

Implementare il percorso di bootstrap stanza:

1. autenticazione ticket e verifica tenant/resource;
2. validazione Origin e autorizzazione ACL;
3. risoluzione della chiave univoca `tenantId + workspaceKey + docId`;
4. caricamento snapshot autorevole tramite `getCollabSnapshot()`;
5. verifica formato, versione e stato Yjs;
6. applicazione di `ydocStateBase64` con `Y.applyUpdate()` oppure ricostruzione dallo snapshot testuale solo se è un fallback esplicitamente supportato e verificato;
7. confronto con cache locale senza consentire che una cache più vecchia sovrascriva il database;
8. apertura della stanza solo dopo idratazione completata.

Il server deve distinguere chiaramente:

- `loaded_from_database`;
- `loaded_from_verified_local_snapshot`;
- `initialized_empty`;
- `recovery_failed`.

Se la modalità DB è attiva e il recupero autorevole fallisce, non aprire una stanza vuota in modo silenzioso. Restituire errore operativo e preservare ogni copia recuperabile.

## 5.4 Consistenza e concorrenza

- Usare coda/serializzazione per aggiornamenti per singola stanza.
- Salvare versione e timestamp insieme allo stato Yjs.
- Usare transazione/compare-and-swap per evitare che uno snapshot vecchio sovrascriva uno nuovo.
- Gestire `update`, `close`, `SIGTERM` e shutdown ordinato con flush esplicito.
- Registrare metriche per update pending, flush completati, retry, conflitti, recovery e snapshot corruption.
- Impostare limiti di retention/compaction e verificare che la compaction non elimini aggiornamenti necessari alla ricostruzione.

Per deployment multiistanza è necessario anche un modello di sincronizzazione live tra istanze (pub/sub o servizio di collaborazione dedicato), oppure una policy esplicita di singola istanza/sticky routing. La sola persistenza degli snapshot non sincronizza le stanze in memoria su nodi differenti.

Finché il coordinamento live multiistanza non è implementato e testato, la documentazione di deployment deve dichiarare il limite a una sola istanza collaborativa attiva per workspace/room.

## 5.5 Origin e sicurezza WebSocket

`HocuspocusServer` usa attualmente una allowlist predefinita con `localhost:3000` e `127.0.0.1:3000`. Rendere gli Origin configurabili tramite la stessa fonte di configurazione centralizzata usata da CORS (`CORS_ORIGINS` o equivalente), mantenendo:

- allowlist esplicita;
- nessun wildcard in produzione;
- rifiuto dell'Origin mancante per i client browser;
- ticket breve, monouso e vincolato a tenant, principal, canale e resource ID;
- rifiuto di `?token=`;
- limiti di payload e rate limit;
- autorizzazione read/write per ruolo;
- prevenzione di path traversal e cross-tenant access.

La configurazione del WebSocket deve essere testata anche con URL HTTPS/WSS esterno, non solo in loopback locale.

## 5.6 PostgreSQL RLS e bootstrap

Conservare `createPersistenceStore()` asincrono nel bootstrap `server.ts` e l'iniezione della persistence già inizializzata in `createApp()`. Non rendere asincrona l'Application Factory se non necessario per l'architettura esistente.

Verificare che:

- tutte le tabelle tenant-scoped abbiano RLS attiva e `FORCE ROW LEVEL SECURITY` dove previsto;
- la connessione applicativa usi un ruolo non superuser e non `BYPASSRLS`;
- `app.tenant_id` sia impostato per transazione/contesto in modo sicuro e non persista tra richieste su connessioni pooled;
- le operazioni composite usino transazioni;
- le query di lettura e scrittura siano parametrizzate;
- errori di RLS producano errori espliciti, non fallback in memoria.

Il test PostgreSQL deve usare un'istanza reale e ruoli reali; i mock non dimostrano l'efficacia delle policy RLS.

## 5.7 Hardening TokenVault e Settings

Completare i percorsi di errore dei file legacy e delle chiavi:

- `TokenVault.loadFromStorage()` non deve trasformare un file corrotto/illeggibile in uno store vuoto inizializzato automaticamente;
- `saveToStorage()` non deve ignorare in modo silenzioso errori che compromettono persistenza di token o revoche;
- usare scrittura atomica, permessi restrittivi e quarantena del file corrotto;
- il recupero deve richiedere un'operazione amministrativa esplicita;
- una keyfile settings corrotta/illeggibile non deve provocare generazione silenziosa di una nuova chiave che renda i dati precedenti indecifrabili;
- mantenere AES-256-GCM, AAD tenant-bound, schema versionato e recovery esplicito.

Non modificare la semantica dei token tenant-bound: l'header `X-Tenant-Id` deve continuare a essere verificato rispetto al tenant estratto dal token/principal.

## 5.8 Test richiesti

1. Persistenza e recovery Yjs su SQLite.
2. Persistenza e recovery Yjs su PostgreSQL.
3. Avvio di un nuovo processo con filesystem locale vuoto e snapshot disponibile nel DB.
4. Recovery da snapshot corrotto e gestione esplicita dell'errore.
5. Crash durante flush e ripristino dopo riavvio.
6. Due update concorrenti e monotonicità della versione.
7. Due tenant con stesso workspace ID e stesso doc ID: isolamento completo.
8. Ticket scaduto, ticket già consumato, replay e resource mismatch.
9. Origin non autorizzato, Origin mancante e dominio HTTPS configurato.
10. Viewer read-only e collaborator write access.
11. PostgreSQL RLS con ruolo applicativo non privilegiato.
12. Connessioni pooled con tenant A e B alternate, senza contaminazione di `app.tenant_id`.
13. Errore database senza fallback RAM/filesystem.
14. TokenVault JSON corrotto e keyfile settings corrotta.
15. Backup/restore e compatibilità delle migrazioni.

## 5.9 Criteri di accettazione S3

- Snapshot DB recuperato e applicato prima dell'accettazione di nuove connessioni.
- Nessuna perdita di update confermati al client.
- Nessuna sovrascrittura con snapshot stale.
- Recovery dimostrato dopo riavvio e senza filesystem locale.
- Isolamento tenant verificato su PostgreSQL reale.
- Nessun fallback silenzioso in caso di errore persistente.
- Origin produzione configurabile e allowlist verificata.
- Token e impostazioni corrotte vengono quarantinati, non azzerati implicitamente.

**Gate S3:** `PERSISTENCE_AND_ISOLATION_PASS`.

---

# 6. Sprint 4 — MCP Operational Correctness e mutazioni reali

**Priorità:** P1 / correttezza funzionale e consistenza  
**Goal:** fare in modo che ogni strumento MCP dichiari esattamente ciò che ha realmente fatto, con autorizzazione, conferma, persistenza e audit coerenti.

## 6.1 Baseline e moduli coinvolti

- `src/services/mcp/mcp-server.ts`
- `src/services/mcp/mcp-hub-client.ts`
- `src/services/mcp/mcp-tool-catalog.ts`
- `server/src/services/mcp/mcp-server.ts`
- `server/src/services/mcp/streamable-http.ts`
- `server/src/routes/mcp-server-router.ts`
- `shared/mcp/mcp-server-registry.ts`
- `shared/mcp/*`
- `server/src/services/verification/consensus-orchestrator.ts`
- `server/src/services/verification/hybrid-adjudicator.ts`
- `server/src/services/collaboration/workspace-store.ts`
- servizi VFS/workspace e ledger effettivamente usati dall'applicazione.

La separazione client/server è già stata ripristinata: il proxy browser chiama `/api/v1/mcp` e il codice client non importa runtime del certificatore server-side. Questo confine deve essere preservato.

## 6.2 Problema A: `polyglot_apply_autocorrect` non applica la modifica

Nel percorso di conferma osservato, `polyglot_apply_autocorrect` consuma una proposta e restituisce `committed: true`, un percorso e un diff. Il percorso esaminato non effettua però la mutazione effettiva del file del workspace né la relativa persistenza.

Questa semantica è vietata: una proposta accettata non è un commit.

### Implementazione richiesta

1. Recuperare il contenuto corrente del file nel workspace autorizzato.
2. Generare la patch da un formatter/linter/servizio reale collegato al contenuto; eliminare diff dimostrativi hardcoded.
3. Validare il path rispetto alla root workspace e impedire traversal/symlink escape.
4. Calcolare digest e versione del file di partenza.
5. Registrare proposta con tenant, principal, workspace, target, digest file iniziale, digest patch, tool name, timestamp e scadenza.
6. Richiedere conferma esplicita con token monouso vincolato ai medesimi campi.
7. Al commit, verificare che il file non sia cambiato dal momento della proposta (optimistic concurrency).
8. Applicare la patch atomicamente sul VFS/storage corretto.
9. Eseguire i controlli di validazione richiesti dopo la modifica.
10. Persistire la modifica e appendere l'evento al workspace ledger.
11. Restituire `committed: true` solo dopo il completamento della transazione.

In caso di errore, file cambiato, autorizzazione non valida o persistenza fallita, il risultato deve essere `committed: false`. Lo stato del token/proposal deve evitare che una ripetizione produca una doppia mutazione.

La gestione proposal/confirmation oggi usa una `Map` in memoria: se si intende supportare più istanze o recovery dopo restart, spostare lo stato in uno store persistente e usare transazione/consumo atomico. Se non viene fatto in questo sprint, dichiarare esplicitamente il vincolo single-instance e impedire il deployment distribuito per questo flusso.

## 6.3 Problema B: `polyglot_propose_proof` non invoca il consenso reale

Il percorso di conferma attuale usa il metodo sincrono `HybridAdjudicator.adjudicate()`, che è volutamente non certificante e restituisce `unconfirmed`. Non richiama `ConsensusExecutionOrchestrator.executeConsensus()`.

Inoltre, i candidati di prova presenti nel codice sono euristici/statici e vengono sottoposti a lean-beam solo se la feature flag è attiva. Non si può dichiarare che una prova sia stata generata e validata da Duper/Pantograph quando il percorso effettivo non li ha invocati.

### Implementazione richiesta

- Separare `proof_suggestion`, `proof_candidate`, `proof_compilation` e `kernel_consensus`.
- Ogni candidato deve riportare il metodo che lo ha generato: provider reale, lean-beam, euristica locale o input utente.
- Un candidato euristico non va presentato come risultato di Duper/Pantograph.
- La proposta deve includere il contesto Lean completo necessario alla compilazione (file, dipendenze, toolchain, target, workspace version), non solo un frammento isolato quando il teorema dipende da dichiarazioni precedenti.
- La conferma deve verificare binding tenant/principal/workspace/target/digest e versione del documento.
- Dopo conferma, il server deve invocare il vero `ConsensusExecutionOrchestrator` con Kimina e Lake reali.
- Il certificato deve essere creato solo dal risultato `confirmed_valid` prodotto dal `hybrid-adjudicator` dopo il superamento di S1.
- La prova può essere applicata al workspace soltanto dopo consenso e autorizzazione; la mutazione deve essere atomica e registrata nel ledger.

Se l'esecuzione del consenso è pendente o non disponibile, usare status `adjudicating`, `unconfirmed` o `unavailable`, ma mai `committed: true` o `certified: true`.

## 6.4 Modello di stato MCP

Adottare transizioni esplicite, senza ambiguità semantica:

`draft -> pending_confirmation -> confirmed -> applying -> committed`

Stati alternativi:

- `rejected`;
- `expired`;
- `cancelled`;
- `adjudicating`;
- `unconfirmed`;
- `failed`.

`committed` significa che la mutazione è stata realmente persistita. `certified` significa che esiste una certificazione valida per quel contenuto. I due concetti sono separati: una mutazione può essere committed ma non certified, se l'operazione non richiede certificazione kernel.

Ogni risposta MCP deve esporre almeno:

- `success`;
- `toolName`;
- `status`;
- `committed`;
- `certified`;
- `proposalDigest`;
- `workspaceId`;
- `target`;
- `resultingContentDigest` quando è stata applicata una mutazione;
- `requestId`/correlation ID;
- dettaglio errore strutturato quando la transazione non è conclusa.

## 6.5 Sicurezza e binding

- Token di conferma monouso.
- TTL breve e verificato server-side.
- Binding a tenant, principal, workspace, tool, target e digest proposta.
- Nessun cambio di target/file tra proposta e conferma.
- Nessuna accettazione di `workspaceId`, `tenantId`, `principalId` o ruolo forniti dal client se discordanti con il contesto autenticato.
- Nessuna ripetizione della mutazione dopo commit.
- Nessuna risposta positiva se la scrittura DB/VFS fallisce.
- Rate limit per tenant/principal/session.
- Audit log e ledger per ogni mutazione effettiva.

## 6.6 Test richiesti

1. Autocorrect applicato a un file reale del workspace.
2. Autocorrect con file inesistente.
3. Autocorrect con path traversal e symlink escape.
4. File cambiato tra proposta e conferma.
5. Patch digest alterato.
6. Token scaduto, replay, token usato da altro principal o tenant.
7. Errore durante scrittura: nessun `committed: true`.
8. Riavvio server tra proposal e confirmation secondo la policy di persistenza scelta.
9. Ledger contiene la mutazione effettiva e digest risultante.
10. Generazione proof con provider disponibile e provider non disponibile.
11. Candidato euristico non etichettato come prova verificata.
12. Conferma proof che invoca realmente due motori.
13. Un solo motore disponibile: `unconfirmed`.
14. Consenso rifiutato: nessun seal e nessuna mutazione certificata.
15. Consenso confermato: certificato legato al digest del contenuto effettivamente applicato.
16. Workspace version conflict tra generazione e commit.
17. Tool MCP browser proxy senza dipendenze server-side.
18. Nessun tool browser in grado di importare o invocare direttamente il certificatore.

## 6.7 Criteri di accettazione S4

- `polyglot_apply_autocorrect` modifica realmente il file autorizzato e persiste la modifica prima di dichiarare commit.
- `polyglot_propose_proof` usa il vero orchestratore per ogni richiesta di certificazione.
- Nessuna euristica o simulazione viene etichettata come verifica reale.
- La separazione browser/server rimane valida e verificata da AST/build.
- Token proposal/confirmation sono monouso, vincolati e consistenti con lo stato persistente.
- Ledger e risposta API descrivono la stessa operazione effettivamente completata.

**Gate S4:** `MCP_OPERATIONAL_CORRECTNESS_PASS`.

---

# 7. Sprint 5 — Release Closure, CI, prove end-to-end e handover

**Priorità:** P1 / gate finale GA  
**Goal:** dimostrare sullo stesso commit che le correzioni dei quattro sprint precedenti, le funzioni esistenti e le policy di release sono tutte operative e senza regressioni.

## 7.1 Baseline CI e problemi da chiudere

### Multilayer audit / ratchet

Correggere le quattro regressioni rilevate nel run `50904819055`:

- `emptyCatchBlocks` da 78 a massimo 76, o motivare e approvare formalmente un'eccezione specifica;
- `nonNullAssertions` da 32 a massimo 31;
- `fnsOver150` da 89 a massimo 87;
- `fnsCcOver25` da 29 a massimo 28.

Non aggiornare il baseline del ratchet per assorbire regressioni senza review esplicita e motivazione tecnica. Il baseline si aggiorna solo dopo avere dimostrato che la variazione non aumenta il rischio o dopo refactoring approvato.

### Python QA

Eliminare le 122 violazioni Ruff del job Python QA. Non introdurre `noqa` globali, esclusioni arbitrarie o abbassamenti della policy per forzare il verde.

Mypy e Pytest devono essere rieseguiti insieme a Ruff sullo stesso SHA e sui percorsi realmente attivi. Il gate Python deve distinguere chiaramente strumenti non installati da controlli superati.

### Lockfile e supply chain

La checklist corrente riporta 130 entry di `package-lock.json` senza `resolved`/`integrity` compatibili con il controllo strict SRI. Seguire `reports/ci-and-lockfile-remediation-runbook.md` su host autorizzato Node 22/npm:

- rigenerazione pulita e controllata;
- diff review delle dipendenze;
- `npm ci` da lockfile rigenerato;
- `npm run check:lockfile -- --strict-integrity --forbid-ignored-bun-lock`;
- `npm run test:security:lockfile-policy`;
- nessuna invocazione di `npm install --package-lock-only` se vietata dalla policy del repository;
- lockfile SHA-256 registrato nell'attestazione finale.

### SonarCloud

La documentazione di release corrente indica SonarCloud come escluso da questo workstream. Il run SonarCloud disponibile risulta fallito per autenticazione. Non modificare la policy di scope implicitamente: se il team intende reincluderlo, aprire una decisione separata e trattare il token come configurazione CI, senza falsificare esiti o introdurre credenziali nel repository.

## 7.2 Gate richiesti

Tutti i gate obbligatori devono essere eseguiti sullo stesso SHA immutabile.

| Gate | Requisito | Evidenza minima |
|---|---|---|
| G0 | Provenance, Git SHA, lockfile SHA-256, SBOM CycloneDX/SPDX | Report G0 firmato/archiviato e SHA corrispondenti |
| G1 | Docker build e Compose topology | Build immagine riuscita, config valida, container non-root e rete isolata |
| G2 | Stack reale Kimina + Lean runner + persistenza PostgreSQL | `/healthz` e `/readyz` reali, digest immutabili, test di isolamento RLS |
| G3 | Workspace, SQLite WAL, PostgreSQL e migrazioni | Test reali backup/restore e contratti persistenza |
| G4 | Sicurezza, secrets, RBAC, authority e audit | Secret scan, `npm audit`, negative security tests, epistemic sweep |
| G5 | TypeScript, Python QA, test, coverage e governance | Build, lint, Ruff, Mypy, Pytest, test suite, coverage e policy |
| W4 | Collaborazione Yjs | Playwright Chromium a due contesti, convergenza, reconnect e recovery persistente |
| Lean Replay | Replay engine esterni | Pass se `REQUIRE_LEAN_REPLAY=true`; altrimenti dichiarare esplicitamente skipped/optional secondo policy |

Per G1/G2 è obbligatorio configurare `KIMINA_SERVER_IMAGE` con digest immutabile `@sha256:<64-hex>` verificato. Nessun tag flottante `latest` e nessun digest placeholder.

Per W4 non basta che il job sia presente nel workflow: deve essere eseguito, completato e allegare il risultato del test. Estendere il test esistente perché verifichi anche il collegamento al documento/workspace effettivo dell'applicazione e il recupero da persistenza autorevole, non solo la sincronizzazione dei due oggetti Yjs di test.

## 7.3 Sequenza di validazione obbligatoria

La pipeline finale deve seguire un ordine riproducibile:

1. verificare branch, tag e commit SHA;
2. installare dipendenze esclusivamente dal lockfile;
3. eseguire version/toolchain/lockfile policy;
4. secret scan e `npm audit`;
5. TypeScript typecheck, ESLint e controlli architetturali;
6. authority check e seal integrity sweep;
7. Ruff, Mypy e Pytest;
8. contract parity;
9. test unitari/integration/MCP/persistence/security;
10. build client, server e runner;
11. bundle measurements;
12. test coverage completo e test estesi;
13. multilayer audit e ratchet;
14. G0 provenance e SBOM;
15. G1/G2 Docker/live stack e PostgreSQL;
16. W4 Playwright reale;
17. Lean replay esterno quando richiesto;
18. ripetizione dei gate critici sul medesimo SHA dopo ogni eventuale correzione;
19. generazione del dossier finale con link agli artifact GitHub Actions.

Qualunque commit successivo a una prova invalida l'associazione di quella prova alla nuova baseline. I gate devono essere rieseguiti sul nuovo SHA.

## 7.4 Coverage e test di regressione

Conservare la soglia attuale di coverage almeno 90% per statements, branches, functions e lines, con report per moduli di sicurezza critici.

La precedente evidenza di 707/707 test e 35/35 shard è storica e deve essere ripetuta sul nuovo SHA. Non copiare i numeri nel report come se fossero il risultato della nuova run.

Aggiungere al piano di regressione tutte le suite S1–S4 e i percorsi funzionali principali già presenti:

- routing backend e route manifest;
- API Lean execute/consensus;
- workspace/Blueprint/ledger;
- autenticazione, token, ticket, RBAC e tenant;
- settings encryption/quarantine/recovery;
- MCP tool catalog, proposal, commit e browser/server boundary;
- chat SSE, fallback esplicito e persistenza sessioni;
- Yjs collaboration e W4;
- import/export/archive;
- contratti Zod/Pydantic/OpenAPI;
- feature flag attive e moduli archiviati;
- UI principali e component reachability;
- Pyodide/OPFS ed execution state;
- build e bundle.

## 7.5 Release dossier

Il dossier deve includere:

- SHA Git esatto;
- hash del lockfile;
- versione package;
- Node/npm e Lean toolchain;
- digest immagini Kimina, Lean runner e Studio;
- report SBOM;
- output di ogni gate G0–G5, W4 e Lean Replay;
- coverage report;
- esito Ruff/Mypy/Pytest;
- output `arch:check` e `arch:check-epistemic-authority`;
- risultati test PostgreSQL RLS;
- report migrazione legacy;
- report Yjs recovery;
- report MCP mutation/consensus;
- rischi residui e deroghe approvate;
- decisione release firmata dai responsabili.

## 7.6 Criteri di accettazione S5

- Nessun job obbligatorio fallito.
- Nessun job obbligatorio saltato o bloccato.
- Tutti i test S1–S4 superati.
- Nessuna regressione non approvata nel ratchet.
- Ruff, Mypy e Pytest verdi.
- Lockfile strict SRI superato.
- Coverage almeno 90% nei quattro indicatori stabiliti.
- Docker, PostgreSQL RLS e W4 eseguiti realmente.
- G0–G5 collegati allo stesso SHA.
- Nessun secret nel repository, negli artifact pubblici o nei log.
- Versioning, changelog, checklist, architecture status e release dossier coerenti.
- Nessuna dichiarazione GA finché anche un solo requisito obbligatorio è `SKIPPED`, `BLOCKED` o `FAIL`.

**Gate S5:** `RELEASE_CANDIDATE_READY`. La promozione a `2.3.0-ga` rimane una decisione separata e autorizzata, non un effetto automatico del completamento dei test.

---

## 8. Piano temporale e dipendenze tra sprint

| Ordine | Sprint | Dipendenze | Output verificabile |
|---:|---|---|---|
| 1 | Epistemic Integrity | Nessuna; baseline congelata | Audit assiomatico strutturato, provenance attendibile, gate epistemico |
| 2 | Legacy Migration | S1 definisce gli stati certificanti validi | Migrazione v2 integrata, quarantine report, test idempotenza |
| 3 | Persistence & Isolation | S2 per migrazione workspace e ledger | Recovery Yjs da DB, PostgreSQL RLS reale, test multi-tenant |
| 4 | MCP Operational Correctness | S1 per consensus/certificazione; S3 per write persistenti | Mutazioni reali, proof consensus, ledger e status corretti |
| 5 | Release Closure | S1–S4 completati | Release dossier e gate G0–G5/W4 sullo stesso SHA |

È possibile lavorare in parallelo su attività non dipendenti, ma l'integrazione e la chiusura devono rispettare quest'ordine. Un'attività parallela non può essere promossa a funzionalità stabile prima del superamento del gate del relativo sprint.

---

## 9. Definition of Done comune a tutti gli sprint

Ogni PR deve contenere:

1. problema e causa radice;
2. moduli/API/contratti interessati;
3. descrizione della soluzione implementata;
4. impatto su dati e compatibilità;
5. test positivi e negativi aggiunti;
6. output dei test eseguiti;
7. evidence del gate relativo;
8. eventuali ADR aggiornati;
9. aggiornamento changelog/documentazione;
10. dichiarazione esplicita di funzioni preservate e rischio di regressione.

Checklist PR:

- [ ] Nessuna API pubblica rimossa senza migrazione approvata.
- [ ] Nessun nuovo certificatore o percorso alternativo di authority.
- [ ] Nessun fallback silenzioso.
- [ ] Nessun `catch` vuoto non motivato e nessuna soppressione lint generalizzata.
- [ ] Nessun `any` o cast non necessario introdotto.
- [ ] Error handling e logging coerenti con il logger del progetto.
- [ ] Tenant/principal derivati dal contesto autenticato.
- [ ] Operazioni di mutazione persistite e auditabili.
- [ ] Test negativi di sicurezza inclusi.
- [ ] Nessun secret o token di test statico aggiunto.
- [ ] Nessun gate dichiarato PASS senza output verificabile.

---

## 10. Matrice di tracciabilità

| ID | Requisito | Sprint | Moduli principali | Evidenza obbligatoria |
|---|---|---:|---|---|
| EPI-01 | Audit assiomatico strutturato, completo per target | 1 | Lean runner daemon, adjudicator | Test completezza e report tampering |
| EPI-02 | Comparabilità Kimina/Lake | 1 | response parser, comparability, orchestrator | Test mismatched request/source/target/toolchain |
| EPI-03 | Solo authority server-side | 1 | hybrid-adjudicator, route Lean | AST authority check e seal sweep |
| EPI-04 | Image digest attendibile | 1, 5 | config, runners, provenance | Test digest assente/client supplied/mutable |
| EPI-05 | Anti-replay single/multi-instance | 1, 5 | server-provenance | Test concorrenza e store atomico reale |
| MIG-01 | Migrazione FNV e hash mismatch | 2 | hash-migration, workspace-store | Fixture legacy + report migrazione |
| MIG-02 | Quarantena certificati storici | 2 | workspace migration | Nessuna promozione kernel automatica |
| MIG-03 | Ledger boundary v2 | 2 | workspace-ledger-service | Verifica catena prima/dopo boundary |
| MIG-04 | Import/export senza perdita | 2, 5 | workspace archive service/routes | Test archive e rollback |
| PER-01 | DB snapshot Yjs usato in recovery | 3 | hocuspocus, persistence adapters | Restart recovery con DB autorevole |
| PER-02 | Flush affidabile e versioning | 3 | hocuspocus, persistence | Test crash/concorrenza/CAS |
| PER-03 | Origin WebSocket configurabile | 3 | hocuspocus, config security | Test WSS su dominio allowlisted |
| PER-04 | PostgreSQL RLS reale | 3, 5 | migrations, Postgres adapter | Test con ruolo DB non privilegiato |
| PER-05 | Token/settings fail-closed | 3 | token-vault, settings | Test file/key corruption |
| MCP-01 | Autocorrect applicato realmente | 4 | MCP server, workspace/VFS | Test mutation + ledger |
| MCP-02 | Proof proposal via dual-engine | 4 | MCP server, consensus orchestrator | Test Kimina+Lake real/fail closed |
| MCP-03 | Stato proposal/commit/certified coerente | 4 | MCP server/registry | Test replay, failure e idempotenza |
| REL-01 | Ruff/Mypy/Pytest e ratchet verdi | 5 | workflows/scripts/Python | Job CI e audit report |
| REL-02 | Lockfile strict integrity | 5 | package-lock/scripts | Report strict SRI |
| REL-03 | G0–G5 su stesso SHA | 5 | workflows/CI | Artifact con commit SHA coincidente |
| REL-04 | W4 reale | 5 | Playwright/Yjs | Report Playwright pass |
| REL-05 | Release dossier completo | 5 | reports/docs | Dossier versionato e firmabile |

---

## 11. ADR richiesti o da aggiornare

Aprire/aggiornare ADR solo dopo aver definito il comportamento effettivamente implementato:

- **ADR — Structured Lean Axiom Audit Protocol:** origine dei dati, enumerazione target, completezza, schema, firma e failure semantics.
- **ADR — Multi-engine Provenance & Immutable Runtime Identity:** come si risolvono/verificano digest immagine, toolchain e manifest; come si gestisce anti-replay multiistanza.
- **ADR-020:** aggiornare la parte di migrazione per specificare i punti runtime di invocazione, quarantena e boundary ledger.
- **ADR-023/024:** aggiornare il modello di persistence autorevole e il recovery Yjs.
- **ADR — MCP Proposal Transaction Lifecycle:** stato, token monouso, concorrenza, mutazione e persistenza.
- **ADR-032:** mantenere semantica dei gate ed evidence provenance, aggiornando i criteri di `PASS`, `FAIL`, `SKIPPED`, `BLOCKED`.

Non duplicare ADR già esistenti: estendere quello corretto e mantenere una sola decisione canonica per tema.

---

## 12. Rischi e mitigazioni

| Rischio | Impatto | Mitigazione obbligatoria |
|---|---|---|
| Report assiomatico parziale considerato completo | Certificazione non attendibile | Protocollo audit per-target e gate fail-closed |
| Output del progetto confuso con output audit | Possibile spoofing dell'evidenza | Canale strutturato isolato, binding request/source e autenticazione runner |
| Digest immagine client-controlled | Provenance non rappresentativa dell'ambiente | Identità runtime server-side e digest immutabile |
| Replay in deployment multiistanza | Doppia accettazione evidenza | Store atomico condiviso o divieto multiistanza |
| Migrazione hash non invocata | Stati legacy ancora attivi | Integrazione nei repository read/import/restore |
| Ricostruzione Yjs da cache locale stale | Perdita di dati o divergenza | DB autorevole, CAS e recovery versionato |
| Snapshot DB scritto in background e errore ignorato | Persistenza apparente ma non garantita | Flush osservabile, await/retry e failure esplicito |
| MCP dichiara commit senza mutazione | Corruzione semantica e perdita fiducia | Transazione reale, digest e ledger |
| Proposal state solo in RAM | Replay/consistenza dopo restart | Store persistente o limite single-instance documentato |
| Gate saltati interpretati come passati | Release GA ingiustificata | Stato gate tipizzato e policy fail-closed |

---

## 13. Regole di governance, branch e consegna

### 13.1 Strategia branch

Usare un branch di consolidamento dedicato, ad esempio:

`release/2.3.0-rc-consolidation`

Per ogni sprint usare branch/PR specifici, ad esempio:

- `fix/s1-epistemic-integrity`
- `fix/s2-legacy-migration`
- `fix/s3-persistence-isolation`
- `fix/s4-mcp-operational-correctness`
- `ci/s5-release-closure`

I nomi sono indicativi; il team può adeguarli alla convenzione già presente, mantenendo identificazione e tracciabilità.

### 13.2 Commit e release

- Non modificare la baseline `e0f04d4` retroattivamente.
- Non riscrivere la storia Git dei branch condivisi.
- Ogni sprint deve terminare in uno o più commit identificabili.
- I report CI devono essere associati al commit esatto.
- Il dossier finale deve indicare un solo SHA di release candidate.
- Qualunque modifica successiva richiede una nuova run dei gate interessati e dei gate dipendenti.

### 13.3 Sequenza operativa

1. Congelare e annotare la baseline.
2. Creare branch di consolidamento.
3. Aprire PR S1 e chiudere il gate epistemico.
4. Aprire PR S2 e chiudere il gate migrazione.
5. Aprire PR S3 e chiudere il gate persistenza/isolamento.
6. Aprire PR S4 e chiudere il gate MCP.
7. Aprire PR S5 e chiudere tutti i gate di release.
8. Preparare dossier e richiesta di autorizzazione GA separata.

---

## 14. Deliverable obbligatori finali

Il team deve consegnare:

1. cinque PR/merge identificabili o una sequenza equivalente che rispetti i gate;
2. protocolli e ADR aggiornati;
3. migrazioni DB e dati con report;
4. test unitari, integrazione, negativi e Playwright aggiornati;
5. report PostgreSQL RLS reali;
6. report audit Lean e provenance;
7. report MCP di mutazioni reali e conferme;
8. report multilayer audit e ratchet;
9. report Ruff/Mypy/Pytest e coverage;
10. report G0–G5, W4 ed eventuale Lean Replay;
11. SBOM e hash lockfile;
12. dossier finale con SHA unico e lista dei rischi residui;
13. changelog, status matrix e checklist di release allineati.

### 14.1 Stati finali ammessi

La chiusura deve usare uno dei seguenti stati:

- `PASS`: requisito verificato con test ed evidenza disponibile;
- `FAIL`: requisito eseguito e non superato;
- `BLOCKED`: requisito non eseguibile per dipendenza o infrastruttura mancante;
- `SKIPPED`: requisito non eseguito per policy/configurazione;
- `WAIVED`: requisito escluso da decisione formale, con responsabile, motivo, scope e data.

`SKIPPED` e `BLOCKED` non sono sinonimi di `PASS`. Un gate obbligatorio `WAIVED` richiede autorizzazione esplicita del responsabile release e non può derogare ai requisiti di sicurezza epistemica, isolamento tenant o integrità dati.

---

## 15. Direttiva finale al team

La baseline `2.3.0-rc` contiene già la maggior parte dei componenti architetturali necessari. Il compito non è aggiungere indiscriminatamente nuove funzionalità: è collegare correttamente i moduli esistenti, eliminare le discrepanze tra contratto e comportamento runtime, completare i percorsi di recupero e dimostrare con prove riproducibili che le garanzie dichiarate sono reali.

L'ordine di priorità è:

1. impedire qualsiasi certificazione Lean non supportata da evidenza completa e attendibile;
2. impedire che dati legacy o certificati sintetici vengano promossi automaticamente;
3. garantire persistenza e isolamento anche dopo riavvio e cambio di istanza;
4. garantire che MCP applichi soltanto operazioni effettive e autorizzate;
5. chiudere tutti i gate di qualità, sicurezza e release sullo stesso SHA.

**Non dichiarare completato uno sprint in base al solo codice aggiunto. Il completamento è determinato esclusivamente dal superamento del relativo gate e dalla disponibilità dell'evidenza richiesta.**

---

## Appendice A — Riferimenti diretti ai moduli della baseline

| Area | Riferimento |
|---|---|
| Lean routes | [`server/src/routes/lean.ts`](https://github.com/Dede78dede/Poliglot-Lean4-python-/blob/e0f04d462aa2be7ead62e71ff18b02f58fca59b7/server/src/routes/lean.ts) |
| Lean runner daemon | [`server/src/runners/lean-runner-daemon.ts`](https://github.com/Dede78dede/Poliglot-Lean4-python-/blob/e0f04d462aa2be7ead62e71ff18b02f58fca59b7/server/src/runners/lean-runner-daemon.ts) |
| Lean project runner | [`server/src/services/lean-project-runner.ts`](https://github.com/Dede78dede/Poliglot-Lean4-python-/blob/e0f04d462aa2be7ead62e71ff18b02f58fca59b7/server/src/services/lean-project-runner.ts) |
| Kimina parser | [`server/src/services/kimina-response-parser.ts`](https://github.com/Dede78dede/Poliglot-Lean4-python-/blob/e0f04d462aa2be7ead62e71ff18b02f58fca59b7/server/src/services/kimina-response-parser.ts) |
| Comparability | [`server/src/services/verification/adjudicator-comparability.ts`](https://github.com/Dede78dede/Poliglot-Lean4-python-/blob/e0f04d462aa2be7ead62e71ff18b02f58fca59b7/server/src/services/verification/adjudicator-comparability.ts) |
| Hybrid adjudicator | [`server/src/services/verification/hybrid-adjudicator.ts`](https://github.com/Dede78dede/Poliglot-Lean4-python-/blob/e0f04d462aa2be7ead62e71ff18b02f58fca59b7/server/src/services/verification/hybrid-adjudicator.ts) |
| Consensus orchestrator | [`server/src/services/verification/consensus-orchestrator.ts`](https://github.com/Dede78dede/Poliglot-Lean4-python-/blob/e0f04d462aa2be7ead62e71ff18b02f58fca59b7/server/src/services/verification/consensus-orchestrator.ts) |
| Provenance | [`server/src/services/verification/server-provenance.ts`](https://github.com/Dede78dede/Poliglot-Lean4-python-/blob/e0f04d462aa2be7ead62e71ff18b02f58fca59b7/server/src/services/verification/server-provenance.ts) |
| Hash migration | [`shared/collaboration/hash-migration.ts`](https://github.com/Dede78dede/Poliglot-Lean4-python-/blob/e0f04d462aa2be7ead62e71ff18b02f58fca59b7/shared/collaboration/hash-migration.ts) |
| SHA-256 | [`shared/crypto/sha256.ts`](https://github.com/Dede78dede/Poliglot-Lean4-python-/blob/e0f04d462aa2be7ead62e71ff18b02f58fca59b7/shared/crypto/sha256.ts) |
| Workspace store | [`server/src/services/collaboration/workspace-store.ts`](https://github.com/Dede78dede/Poliglot-Lean4-python-/blob/e0f04d462aa2be7ead62e71ff18b02f58fca59b7/server/src/services/collaboration/workspace-store.ts) |
| Hocuspocus | [`server/src/services/collaboration/hocuspocus-server.ts`](https://github.com/Dede78dede/Poliglot-Lean4-python-/blob/e0f04d462aa2be7ead62e71ff18b02f58fca59b7/server/src/services/collaboration/hocuspocus-server.ts) |
| MCP server | [`server/src/services/mcp/mcp-server.ts`](https://github.com/Dede78dede/Poliglot-Lean4-python-/blob/e0f04d462aa2be7ead62e71ff18b02f58fca59b7/server/src/services/mcp/mcp-server.ts) |
| MCP browser proxy | [`src/services/mcp/mcp-server.ts`](https://github.com/Dede78dede/Poliglot-Lean4-python-/blob/e0f04d462aa2be7ead62e71ff18b02f58fca59b7/src/services/mcp/mcp-server.ts) |
| MCP HTTP router | [`server/src/routes/mcp-server-router.ts`](https://github.com/Dede78dede/Poliglot-Lean4-python-/blob/e0f04d462aa2be7ead62e71ff18b02f58fca59b7/server/src/routes/mcp-server-router.ts) |
| Settings | [`server/src/routes/settings.ts`](https://github.com/Dede78dede/Poliglot-Lean4-python-/blob/e0f04d462aa2be7ead62e71ff18b02f58fca59b7/server/src/routes/settings.ts) |
| TokenVault | [`server/src/services/auth/token-vault.ts`](https://github.com/Dede78dede/Poliglot-Lean4-python-/blob/e0f04d462aa2be7ead62e71ff18b02f58fca59b7/server/src/services/auth/token-vault.ts) |
| Persistence factory | [`server/src/persistence/persistence-factory.ts`](https://github.com/Dede78dede/Poliglot-Lean4-python-/blob/e0f04d462aa2be7ead62e71ff18b02f58fca59b7/server/src/persistence/persistence-factory.ts) |
| PostgreSQL migrations | [`server/src/persistence/migrations/002_sprint3_multi_tenant_rls.sql`](https://github.com/Dede78dede/Poliglot-Lean4-python-/blob/e0f04d462aa2be7ead62e71ff18b02f58fca59b7/server/src/persistence/migrations/002_sprint3_multi_tenant_rls.sql) |
| Multilayer audit | [`scripts/audit-multilayer.ts`](https://github.com/Dede78dede/Poliglot-Lean4-python-/blob/e0f04d462aa2be7ead62e71ff18b02f58fca59b7/scripts/audit-multilayer.ts) |
| W4 Playwright | [`e2e/collab-w4.spec.mjs`](https://github.com/Dede78dede/Poliglot-Lean4-python-/blob/e0f04d462aa2be7ead62e71ff18b02f58fca59b7/e2e/collab-w4.spec.mjs) |
| CI workflow | [`.github/workflows/ci.yml`](https://github.com/Dede78dede/Poliglot-Lean4-python-/blob/e0f04d462aa2be7ead62e71ff18b02f58fca59b7/.github/workflows/ci.yml) |
| Release checklist | [`reports/release-2.3.0-ga-checklist.md`](https://github.com/Dede78dede/Poliglot-Lean4-python-/blob/e0f04d462aa2be7ead62e71ff18b02f58fca59b7/reports/release-2.3.0-ga-checklist.md) |

## Appendice B — Formato report di chiusura sprint

Ogni sprint deve allegare un report strutturato con almeno i seguenti campi:

```yaml
specification_id: PCS-CONSOLIDATION-SPEC-5S-2026-12-22-001
specification_version: 1.0.0
sprint_id: S1
sprint_name: epistemic-integrity
repository: Dede78dede/Poliglot-Lean4-python-
baseline_sha: e0f04d462aa2be7ead62e71ff18b02f58fca59b7
implementation_commits: []
pull_requests: []
status: BLOCKED
acceptance_criteria:
  total: 0
  passed: 0
  failed: 0
  blocked: 0
  skipped: 0
test_evidence: []
security_evidence: []
data_migration_evidence: []
ci_runs: []
artifacts: []
known_residual_risks: []
waivers: []
reviewers: []
closed_at: null
```

I valori sono un modello: il team deve inserire quelli reali, senza usare il template per simulare un esito positivo. `status` può assumere `PASS`, `FAIL`, `BLOCKED` o `SKIPPED`; un valore `PASS` richiede tutte le acceptance criteria obbligatorie superate e le relative evidenze collegate.

---

**Fine specifica — `PCS-CONSOLIDATION-SPEC-5S-2026-12-22-001`, versione `1.0.0`.**
