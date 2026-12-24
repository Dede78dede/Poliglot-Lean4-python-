# Polyglot — report di esecuzione dei test mancanti

**Destinatario:** team di sviluppo  
**Data di verifica:** 23 dicembre 2026  
**Repository:** `Dede78dede/Poliglot-Lean4-python-`  
**Branch e commit esaminati:** `main` — `be982b9f043460c4d897a04b29337eb1b4f14893`  
**Esito complessivo:** **HOLD**. Le suite applicative eseguibili passano, ma la CI ufficiale resta rossa per il gate di coverage. Il lockfile strict fallisce e restano verifiche d’integrazione non eseguite per indisponibilità dell’infrastruttura richiesta.

## Scopo e perimetro

Questo report registra i test eseguiti dopo la richiesta di completare, per quanto possibile in ambiente isolato, i controlli mancanti indicati nei documenti QA del repository. L’esecuzione è stata effettuata su una copia usa-e-getta del repository, allineata allo SHA indicato sopra. Il clone storico e il repository remoto non sono stati modificati.

Il riferimento operativo principale è [`reports/qa-external-testing-audit-debug-handover.md`](https://github.com/Dede78dede/Poliglot-Lean4-python-/blob/be982b9f043460c4d897a04b29337eb1b4f14893/reports/qa-external-testing-audit-debug-handover.md). Sono pertinenti anche `reports/ci-and-lockfile-remediation-runbook.md`, `reports/release-2.3.0-ga-checklist.md`, `reports/test-gaps.md` e `reports/coverage-gaps.md` allo stesso commit.

I test locali verificano il comportamento possibile nel sandbox. Non sostituiscono i gate eseguiti nel runner GitHub, né attestano il funzionamento di servizi esterni non avviati.

## Ambiente e riproducibilità

La copia di test si trovava in `/home/ubuntu/workspace/polyglot-audit-current-2026-12-23/test-run`.

| Componente | Ambiente locale | Rilevanza |
|---|---|---|
| Sistema/architettura | Linux ARM64 (`aarch64`) | Il runner GitHub usato dalla CI non è la stessa architettura. |
| Node.js | 22.23.4 | Toolchain Node verificata localmente. |
| npm | 10.9.9 | Versione locale; non coincide con la versione 10.8.2 indicata nel contesto del progetto. |
| Python | 3.12.3 | Il runner CI indicato usa Python 3.11. |
| Ruff locale | 0.17.8 | La run GitHub sul medesimo SHA riporta lo step Ruff superato; la divergenza resta da diagnosticare. |
| Installazione JS | `npm ci --ignore-scripts` | Installati 655 pacchetti; npm non ha riportato vulnerabilità durante l’installazione. |

A installazione avvenuta, alcuni strumenti JavaScript non hanno potuto risolvere i binari specifici ARM64 di TypeScript e Lightning CSS. Gli errori impediscono di usare il lint/typecheck integrato e di produrre il bundle frontend nel sandbox. Le suite indipendenti da tali binari sono state comunque eseguite.

## Risultati locali

### Test superati

| Controllo | Risultato | Evidenza |
|---|---|---|
| `npm run check:node-toolchain` | PASS | Il controllo della toolchain Node è terminato con successo. |
| `npm run check:version` | PASS | Il controllo di versione è terminato con successo. |
| `npm ci --ignore-scripts` | PASS | Installazione completata; 655 pacchetti. |
| `npm run test:security:lockfile-policy` | PASS | 10/10 controlli della policy superati. |
| `npm audit --audit-level=high` | PASS | Zero vulnerabilità riportate al livello richiesto. |
| `npm run test:vitest` | PASS | 97/97 file di test e 775/775 test superati. |
| `npm test` | PASS | 39/39 suite, 232 verifiche. |
| `npm run test:extended` | PASS | 28/28 suite, 137 verifiche. |
| `npm run test:phase15` | PASS | 4/4 suite, 21 verifiche. |
| `npm run test:mcp` | PASS | 6 test superati. |
| Mutation testing | PASS | 17/17 mutanti uccisi; tasso riportato 100%. |
| Seal integrity sweep | PASS | Nessuna violazione rilevata. |
| Mypy | PASS | Il type check Python locale è terminato con successo. |
| Pytest | PASS | 16/16 test; coverage Python complessiva riportata al 99%. |
| `verify-python-contracts.py` | PASS | 14 verifiche superate. |
| G0 provenance locale | PASS locale | Dopo la generazione SBOM, il controllo ha restituito `status=passed` sullo SHA esaminato. |
| Build server | PASS | Generato `dist-server/server.mjs` (circa 1.148,9 KB). |
| Build runner | PASS | Generati i bundle Lean runner e FEMEV runner. |

Il risultato G0 è limitato a questa esecuzione locale. Lo script non applica il controllo strict di completezza dei campi `integrity` e `resolved`; il suo esito positivo non annulla il fallimento del lockfile strict. Inoltre la run GitHub associata non ha prodotto artifact utilizzabili.

### Controlli falliti

| Controllo | Risultato | Evidenza e interpretazione |
|---|---|---|
| Lockfile strict (`npm run check:lockfile`) | FAIL | Sono riportate 130 entry senza `integrity` e 130 senza `resolved`. È un fallimento distinto dai 10 controlli della policy lockfile, che passano. |
| `npm run test:coverage` | FAIL | Coverage branches globale **89,63%**, sotto la soglia del 90%. `server/src/services/verification/adjudicator-comparability.ts` ha **86,87%** di branches, sotto la soglia critica del 90%. Il gate richiede test aggiuntivi sui rami mancanti. |
| Ruff locale | FAIL locale | Ruff 0.17.8 ha riportato 122 errori. La CI dello stesso commit indica lo step Ruff individuale come superato. Questa discrepanza non è stata risolta e non consente di attribuire con certezza il risultato al sorgente. |

### Controlli bloccati o non conclusivi nel sandbox

| Controllo | Stato | Blocco e conseguenza |
|---|---|---|
| `npm run lint` / typecheck | BLOCKED | `tsc` non risolve `@typescript/typescript-linux-arm64`; il controllo integrato si interrompe prima di completare lint e typecheck. |
| Build frontend | BLOCKED | Lightning CSS non trova `lightningcss.linux-arm64-gnu.node`. Non è stato generato `dist/`. |
| `npm run bundle:measure` | BLOCKED | Fallisce perché `dist/` non esiste dopo il blocco della build frontend. Il budget bundle locale non è stato misurato. |
| `npm run test:negative` | BLOCKED | Richiede il binario TypeScript ARM64 non risolto; l’esito non è conclusivo sul codice. |
| `audit:full` locale | NON CONCLUSIVO | Il gate sugli artifact compilati fallisce perché la build frontend non ha prodotto `dist/`. Non è una diagnosi autonoma della qualità del sorgente. |

Le build server e runner passate non compensano la mancata build frontend. Per tale ragione bundle e audit multilayer non possono essere dichiarati superati localmente.

## Risultati della CI GitHub sullo stesso commit

La run associata a `main` e allo SHA esaminato è [GitHub Actions run 51409630436](https://github.com/Dede78dede/Poliglot-Lean4-python-/actions/runs/51409630436), run #24. La run risulta **failed** e riporta **zero artifact**.

- Il job `verify` fallisce al gate di coverage. Questo è coerente con il risultato locale che riporta il coverage branches sotto soglia.
- Il job `python-qa` fallisce al gate aggregato. Gli step individuali Ruff, mypy, pytest e parity risultano invece superati nella run. La causa precisa del fallimento aggregato non è dimostrata dai risultati disponibili.
- I gate G0, G1/G2, W4 e replay Lean risultano skipped nella run. Non vanno considerati superati.
- La scansione CodeQL associata allo SHA, run `51409630123`, risulta success. Questo è un risultato remoto della CI, non un controllo lanciato nel sandbox.

Il fallimento Ruff locale e il successo dello step Ruff in CI devono rimanere distinti nel triage. Prima di modificare il sorgente, confrontare versioni, configurazione, dipendenze e comando effettivo dei due ambienti. Non applicare un autofix massivo sulla sola base del risultato locale.

## Verifiche non eseguite

I seguenti controlli non sono stati avviati o completati nel sandbox:

- Docker/Compose, isolamento del runner e gate G1/G2: Docker non è disponibile.
- PostgreSQL RLS: nessun server/credenziale PostgreSQL è stato configurato.
- Lean esterno, `elan`/`lake` e replay Kimina: toolchain e servizi necessari non sono disponibili.
- Playwright live/E2E: non è stato avviato uno stack applicativo utilizzabile, perché la build frontend è bloccata. La presenza del comando o del browser, se disponibile, non equivale a un test E2E eseguito.
- Scansioni di immagini/container: non eseguite.
- SonarCloud: escluso dal perimetro operativo corrente e non eseguito.

Questi elementi sono **pendenti**, non pass.

## Interpretazione e priorità per il team

### P0 — Sbloccare coverage e gate CI

Aggiungere test mirati per i rami non coperti in `adjudicator-comparability.ts`. Rieseguire coverage e gate globale sullo stesso commit di modifica. Criteri di accettazione: soglia branches globale almeno 90%, soglia del modulo critico almeno 90% e job `verify` verde nella CI ufficiale.

### P0 — Correggere e verificare il lockfile strict

Ricostruire il lockfile in un branch dedicato secondo il runbook del repository. Esaminare il diff prima del merge e verificare che tutte le entry richieste contengano `integrity` e `resolved`. Eseguire sia il controllo strict sia la policy security, seguiti da installazione pulita e audit. Il pass del solo test policy non è sufficiente.

### P1 — Rendere riproducibile la QA Python

Ripetere Ruff in un ambiente allineato a CI, registrando versione e configurazione. Spiegare perché l’ambiente locale produce 122 segnalazioni mentre lo step remoto sullo stesso SHA passa. Far terminare il job Python con un esito aggregato esplicito e coerente con i sottostep.

### P1 — Validare installazione e build su architettura supportata

Ripetere `npm ci`, lint/typecheck, build frontend, bundle e audit multilayer sul runner supportato dalla CI. Separatamente, decidere se ARM64 deve essere supportato: in tal caso, verificare che lockfile e dipendenze opzionali forniscano i binari richiesti e aggiungere un job ARM64. Non considerare l’errore locale ARM64 una prova di difetto del sorgente senza riproduzione su un ambiente supportato.

### P1 — Eseguire i gate runtime pendenti

Su runner con servizi disponibili, eseguire Compose/G1/G2, PostgreSQL RLS, Lean replay, Kimina e test E2E. Pubblicare i log e gli artifact previsti. I job attualmente skipped devono essere riattivati o marcati esplicitamente non richiesti con decisione documentata; non devono essere riportati come verificati.

## Rilievi tecnici preesistenti da tenere nel triage

I seguenti rilievi provengono dall’audit/handover del progetto e non sono stati convalidati né risolti da questa esecuzione dei test:

1. `shared/contracts/api-contracts.ts` permette la presenza simultanea di `code` e `files`. Nel percorso `server/src/routes/lean.ts`, il digest può derivare da `code` mentre il Lake può ricevere `files`. Il contratto dovrebbe definire un’unica rappresentazione canonica o rifiutare esplicitamente il payload ambiguo, con test di regressione.
2. La verifica statica dell’audit axiom v2 non dimostra da sola l’autenticità dell’evidenza a runtime. L’handover segnala che l’identity binding sessione/owner non è stabilito nel percorso daemon e che il runner eredita `process.env`. Tali proprietà richiedono test runtime e confini espliciti per identità e variabili d’ambiente.

Questi punti vanno tracciati separatamente dal risultato delle suite appena eseguite. Non sono stati modificati codice o configurazioni per correggerli.

## Integrità della copia di test e limiti dell’esecuzione

I report e gli SBOM generati dai comandi locali sono stati ripristinati al termine. È stato ripristinato anche il mode bit di `scripts/ci-provenance-g0.sh`, cambiato temporaneamente dal comando di esecuzione. `git status --short` nella copia di test finale era vuoto e l’HEAD era ancora `be982b9f043460c4d897a04b29337eb1b4f14893`.

Non è stato eseguito alcun push, commit o modifica al repository remoto. Non sono stati applicati fix al codice, al lockfile o ai workflow. Le conclusioni si limitano ai comandi realmente eseguiti e agli esiti CI riportati sopra; servizi esterni e gate skipped restano da verificare in un ambiente adatto.

## Riferimenti

- [Run GitHub Actions 51409630436](https://github.com/Dede78dede/Poliglot-Lean4-python-/actions/runs/51409630436)
- Repository al commit verificato: `https://github.com/Dede78dede/Poliglot-Lean4-python-/tree/be982b9f043460c4d897a04b29337eb1b4f14893`
- Handover QA: `reports/qa-external-testing-audit-debug-handover.md`
- Runbook lockfile/CI: `reports/ci-and-lockfile-remediation-runbook.md`
- Checklist release: `reports/release-2.3.0-ga-checklist.md`
- Gap test e coverage: `reports/test-gaps.md`, `reports/coverage-gaps.md`


---

# Addendum — ripetizione QA sul commit successivo

**Data:** 23 dicembre 2026  
**Commit verificato:** `main` — `bff6d2d457953a6c29abc2abcb0c07fb6107b892`  
**Commit QA precedente:** `be982b9f043460c4d897a04b29337eb1b4f14893`  
**CI GitHub:** [run #25, 51424747263](https://github.com/Dede78dede/Poliglot-Lean4-python-/actions/runs/51424747263)  
**Esito aggiornato:** **HOLD**.

Questo addendum aggiorna il quadro del report sopra: i risultati della sezione originaria si riferiscono esclusivamente al commit precedente e non devono essere attribuiti al nuovo SHA. Il commit nuovo è stato verificato come discendente diretto del precedente, tramite una copia usa-e-getta in `/home/ubuntu/workspace/polyglot-audit-current-2026-12-23/test-run-bff6d2d`. Non sono stati applicati fix, commit o push.

## Ambiente della ripetizione

Linux ARM64 (`aarch64`), Node.js 22.23.4, npm 10.9.9 e Python 3.12.3. Per la riproduzione Python è stato usato Ruff 0.6.9, in linea col pin del repository; la CI GitHub usa Python 3.11. L’installazione `npm ci --ignore-scripts` si è conclusa: 655 pacchetti e zero vulnerabilità segnalate durante l’installazione.

## Risultati locali sul nuovo SHA

| Controllo | Esito | Evidenza |
|---|---|---|
| `npm run check:node-toolchain`, `npm run check:version` | PASS | Entrambi i controlli completati. |
| `npm ci --ignore-scripts` | PASS | Installazione completata, 655 pacchetti. |
| `npm run test:security:lockfile-policy` | PASS | 10/10 controlli. |
| `npm run test:vitest` | PASS | 99/99 file; 788/788 test. |
| `npm test` | PASS | 39/39 suite; 232 verifiche. |
| `npm run test:extended` | PASS | 28/28 suite; 137 verifiche osservate. |
| `npm run test:phase15` | PASS | 4/4 suite; 21 verifiche osservate. Include Suite 203 e Suite 204. |
| `npm run test:mcp` | PASS | Suite 156: 6/6 verifiche. |
| Modulo `adjudicator-comparability` (test mirati) | PASS | Branches 98,12%; statements/lines/functions 100%. |
| Mypy | PASS | Nessun problema in 7 file sorgente. |
| Pytest | PASS | 16/16; coverage Python complessiva 99% (205 statement, 3 mancanti). |
| Parità contratti Python | PASS | 14/14 verifiche. |
| Check PEP Python | PASS | 9 file, zero errori e zero warning. |
| Build server e runner | PASS | Server e runner Lean/FEMEV compilati. |
| Seal-integrity sweep | PASS | Zero violazioni. |
| `npm audit --audit-level=high` | PASS | Zero vulnerabilità segnalate. |
| `npm run audit:fast` | WARN, exit 0 | Critical 0, high 0, medium 129, advisory 119; non equivale a un esito PASS senza rilievi. |

La coverage V8 aggregata, sui 509 file sorgente, **fallisce**: statements 95,94% (22.716/23.676), branches 89,74% (16.240/18.096), functions 94,76% (4.240/4.474), lines 96,93% (21.555/22.237). La soglia globale branches è 90%. Il modulo mirato ora supera la sua soglia, ma non porta il totale globale oltre il gate; questo è distinto dal fallimento globale.

## Fallimenti e blocchi locali

| Controllo | Esito | Dettaglio |
|---|---|---|
| Ruff 0.6.9 | FAIL | `pyproject.toml` seleziona il rule selector `TC`, non riconosciuto da questa versione: errore di parsing alla linea 36. È un risultato riprodotto, non un limite ARM64. |
| `npm run check:lockfile` strict | FAIL | 130 entry senza `integrity` e 130 senza `resolved`. La policy lockfile non-strict continua a passare. |
| Lint/typecheck e `npm run test:negative` | BLOCKED | TypeScript non risolve `@typescript/typescript-linux-arm64` nell’ambiente ARM64. Non è conclusione sul codice TypeScript. |
| Build frontend | BLOCKED | Manca `lightningcss.linux-arm64-gnu.node`. |
| `npm run bundle:measure` | BLOCKED | Non esiste `dist/`, conseguenza della build frontend bloccata; bundle non misurato localmente. |
| Coverage V8 globale | FAIL | Branches 89,74%, sotto il 90%. |

## Raffronto con la CI GitHub #25

La run #25, sul nuovo SHA, è **failure**. La CI conferma il fallimento dello step Ruff per il selector `TC` e il fallimento del gate V8 sharded coverage. Fallisce inoltre `tests/unit/sprint2-docker-gate-contracts.test.ts`, test “emits honest non-passed status in static mode…”: atteso exit/status `0`, ricevuto `1`. Evidenza tecnica riportata: `scripts/ci-docker-gate.sh` scrive il report sotto `reports/`, ma nel caso del test il path fornito è sotto una directory temporanea il cui parent non viene creato; il team deve verificare la correzione del comportamento e mantenere il test di regressione.

Sono passati nella CI typecheck/ESLint, lockfile non-strict, audit npm, architettura, contracts, flag, build app/server/runners, bundle e audit multilayer. Le suite downstream, seal sweep, G0, G1/G2, W4 e Lean replay sono stati **skipped** a valle del fallimento coverage: non vanno descritti come pass. La CI e il test locale non sono perfettamente sovrapponibili: in locale restano i limiti delle dipendenze native ARM64, mentre il runner CI completa i relativi step.

La differenza rispetto al commit precedente è significativa: sul vecchio SHA gli step Ruff individuali della CI risultavano pass; sul nuovo SHA è stato introdotto/pinnato Ruff 0.6.9 e ora la configurazione fallisce esplicitamente durante il parsing del selector `TC`. Il pin e la configurazione Ruff vanno resi compatibili e quindi validati sia localmente sia in CI.

## Modifiche del nuovo commit pertinenti ai rilievi

Il commit nuovo aggiunge test per `adjudicator-comparability`, il contratto XOR tra `code` e `files`, un’allowlist ambientale per il subprocess Lean e il pin Ruff 0.6.9. La nuova copertura mirata sul modulo comparability è positiva; non basta però a soddisfare la soglia globale. La CI segnala un nuovo difetto del contratto del test Docker statico e il problema di compatibilità Ruff sopra descritto. Nessun codice è stato modificato durante questa verifica.

## Chiusura della copia temporanea e limiti

Dopo i test, nella copia usa-e-getta sono stati ripristinati i soli file tracciati modificati dai report automatici e rimossi `.venv/` e `src/polyglot_lean4_python.egg-info/`. Verifica finale: HEAD invariato a `bff6d2d457953a6c29abc2abcb0c07fb6107b892` e `git status --short` vuoto.

Docker/G1/G2, PostgreSQL RLS, servizi/toolchain Lean esterni e replay Kimina non sono stati convalidati localmente; i gate downstream CI menzionati sono skipped. SonarCloud resta escluso dal perimetro. I limiti ARM64 impediscono di dichiarare validati localmente frontend build, typecheck/lint e bundle. Nessuna modifica è stata inviata al repository remoto.

## Priorità proposte al team

1. Risolvere il fallimento CI del test Docker statico gestendo correttamente la creazione/verifica del parent del report path temporaneo, con test che copra il caso.
2. Allineare il pin Ruff con i selettori supportati dalla versione, poi far passare Ruff sia localmente sia in CI senza rimuovere regole intenzionalmente richieste.
3. Portare i branches globali V8 almeno al 90% e rieseguire il gate completo sul nuovo commit.
4. Rigenerare/verificare il lockfile strict su host autorizzato e ottenere 0 entry mancanti per `integrity` e `resolved`.
5. Riattivare e completare i job downstream skipped (G0, G1/G2, W4, Lean replay e sweep) e conservare gli artifact; non promuovere il commit finché i gate richiesti non sono verdi.

## Riferimenti

- [GitHub Actions run #25](https://github.com/Dede78dede/Poliglot-Lean4-python-/actions/runs/51424747263)
- [Repository al commit verificato](https://github.com/Dede78dede/Poliglot-Lean4-python-/tree/bff6d2d457953a6c29abc2abcb0c07fb6107b892)
- Report precedente nel presente documento: commit `be982b9f043460c4d897a04b29337eb1b4f14893`.
