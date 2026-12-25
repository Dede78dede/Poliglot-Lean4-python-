# Verifica QA indipendente di Polyglot — 25 dicembre 2026

Il commit corrente **non è pronto per la promozione a `2.3.0-ga`**: resta in `HOLD`. Sullo SHA `552bcadb7d8a27627f9465c155af76b2a7412007` il gate CI V8 coverage fallisce e il controllo strict del lockfile trova ancora 130 entry senza `integrity` e 130 senza `resolved`. I test funzionali locali eseguiti sono verdi, ma non compensano questi gate bloccanti. Il runbook impone che tutti i gate obbligatori passino sullo stesso SHA immutabile. [1] [2] [3]

## Versione e perimetro verificati

Il branch remoto `main` è stato controllato con `git ls-remote` e punta allo SHA `552bcadb7d8a27627f9465c155af76b2a7412007`. È il commit successivo a `7a38c0c0be0156057ba108ba535e62a13a7bb1aa` e porta il messaggio `ci: pin action versions and enhance workflow test configs`. I test sono stati eseguiti in un worktree detached separato, senza push e senza modificare il repository remoto. Dopo la pulizia degli artefatti temporanei il worktree è risultato pulito; lo SHA remoto e locale sono rimasti invariati. [4]

La macchina disponibile è Linux ARM64 (`aarch64`), Node `v22.23.4` e npm `10.9.9`. Il runbook prescrive per la rigenerazione lockfile Linux x64, Node 22 e npm `10.8.2`; quella rigenerazione non è stata eseguita su una piattaforma diversa da quella autorizzata. [3]

## Esito della CI pubblica

La run Actions #28, ID `51827654585`, è riferita al nuovo SHA. Il job Python QA è riuscito. Il job principale è fallito al gate `Sharded V8 Coverage Gate (>= 90% Lines/Branches/Functions/Statements)`. Le suite successive, il seal sweep e i job G0, G1/G2, W4 e Lean replay risultavano skipped a valle del fallimento; non sono quindi esiti PASS. I log dettagliati del job non erano accessibili tramite l’API pubblica anonima. [1]

SonarCloud è esclusa da questa valutazione, come stabilito nel runbook. CodeQL risultava ancora in corso al momento del controllo. [3]

## Test e controlli riprodotti localmente

| Controllo | Esito | Evidenza e interpretazione |
|---|---|---|
| Coerenza versione | PASS | `2.3.0-rc` coerente in 7 artefatti. |
| Toolchain Node | PASS | Policy verificata con Node `v22.23.4`. npm locale è `10.9.9`, non la versione prescritta per la rigenerazione lockfile. |
| Policy sicurezza lockfile/toolchain | PASS | 10/10 casi passati. Include i controlli per entry mancanti in modalità strict, URL/SRI malformati, lockfile concorrenti e versioni Node non ammesse. |
| Installazione pulita | PASS | `npm ci --ignore-scripts`: 655 pacchetti installati. `npm audit --audit-level=high`: 0 vulnerabilità riportate. Il lockfile non è cambiato. |
| Lockfile strict | **FAIL** | `check:lockfile --strict-integrity --forbid-ignored-bun-lock` rileva 130 entry senza `integrity` e 130 senza `resolved`. SHA-256 invariato: `2d6140173b7e7354d957e4c9a62a9dce482edc4cd59e1e515549065b8941bcbf`. |
| Coverage V8 sharded | **FAIL** | Il runner si arresta allo shard 4 di 39 quando fallisce Suite 121. La suite cerca le classi responsive nel file `src/components/chat/ChatPanel.tsx`, ma il componente è stato estratto. Le stesse classi e i blocchi “Goals Before/Goals After” sono presenti in `src/components/chat/ChatPanelParts.tsx`. Il test legge solo il vecchio file e quindi produce un falso negativo dovuto al controllo source-based non aggiornato. [5] [6] |
| Metriche coverage aggregate | NON DISPONIBILI | Il runner interrompe l’esecuzione prima di completare gli shard. Non sono state prodotte metriche globali con cui valutare la soglia del 90%. Il fallimento locale corrisponde al gate CI bloccante, ma non dimostra quali sarebbero state le percentuali aggregate. |
| Test primari `npm test` | PASS | 39/39 suite; 232 controlli osservati. |
| Test estesi | PASS | 28/28 suite; 137 controlli osservati. |
| Phase 15 | PASS | 4/4 suite; 21 controlli osservati. |
| Test MCP | PASS | Comando completato con exit code 0. |
| Test mirati P0, Docker gate contract e runner | PASS | I tre file test selezionati sono terminati con exit code 0. |
| Build server | PASS | `dist-server/server.mjs` generato; dimensione riportata 1153,9 KB. |
| Build runner | PASS | Lean runner 26,7 KB e FEMEV runner 10,2 KB generati. |
| Build frontend | BLOCCATA DALL’AMBIENTE/LOCK | Fallisce perché manca `lightningcss-linux-arm64-gnu` e anche il fallback `lightningcss.linux-arm64-gnu.node`. Il lockfile dichiara l’optional dependency ARM64, ma non contiene la relativa entry installabile; contiene le entry Linux x64. Una `npm ci` pulita ARM64 riproduce la mancanza. La piattaforma prescritta dal runbook per lockfile e CI è Linux x64. |
| Bundle budget | NON MISURATO | Il primo tentativo fallisce perché `dist/` non esiste dopo il build frontend non riuscito. Non è un superamento documentato delle soglie O1/O2. |
| Seal integrity sweep | PASS | 0 violazioni rilevate. |

L’installazione pulita ha riportato zero vulnerabilità con `npm audit --audit-level=high`. Questo esito è specifico dello stato corrente delle dipendenze e non corregge la mancanza dei metadati strict nel lockfile. [3]

## Revisione statica indipendente

Nel perimetro runner Lean/FEMEV, bundle generati, persistenza SQLite/Postgres, DAO e controlli RLS non è stata identificata una regressione concreta rispetto al parent. Nel perimetro collaborazione Hocuspocus e MCP non è stato dimostrato un bypass introdotto dal refactor. Queste verifiche sono statiche e non sostituiscono i test runtime né le prove Docker/PostgreSQL.

È emerso un difetto minore di validazione della configurazione in `server.ts:24–30`: `Number.parseInt` accetta prefissi numerici. Per esempio `PORT=8080garbage` viene accettato come porta 8080 e `PORT=80.5` come 80. La funzione dovrebbe validare l’intera stringa e avere test per valori malformati, zero, valori oltre 65535 e porta valida. [7]

## Gate ancora necessari prima della release

1. Aggiornare Suite 121 perché verifichi il componente estratto, oppure sostituire l’asserzione testuale con un test di rendering/comportamento. Non rimuovere il test e non abbassare le soglie di coverage. Poi eseguire `npm run test:coverage` fino al completamento di tutti i 39 shard e registrare le percentuali aggregate e quelle dei moduli critici.
2. Rigenerare `package-lock.json` sull’host autorizzato Linux x64 con Node 22/npm 10.8.2, seguendo il runbook. Non usare `npm install --package-lock-only`; mantenere il controllo strict e revisionare il diff, i pin di produzione, gli URL HTTPS, gli hash SRI e le versioni transitive. Rieseguire `npm ci --ignore-scripts`, `npm audit --audit-level=high` e la generazione SBOM sul lockfile aggiornato. [3]
3. Sul nuovo SHA, completare build frontend, build server e runner, bundle budget e audit previsti. Verificare O1 ≤ 100 KB e O2 ≤ 220 KB, senza inferire il PASS del bundle dall’esito dei test o dai valori precedenti. [3]
4. Eseguire l’intera CI sullo stesso SHA: Python QA, G0 con SBOM/provenienza, G1/G2 con Docker, immagine Kimina immutabile e test PostgreSQL RLS, W4 con Chromium e convergenza Yjs. Attivare e valutare il replay Lean secondo la policy di release. Nel sandbox corrente il client Docker non è disponibile, quindi i gate container non sono stati eseguiti localmente. [2] [3]
5. Correggere la validazione completa di `PORT` e aggiungere test unitari per gli input citati; ripetere i gate sullo SHA che include la correzione.

La promozione resta **HOLD** finché coverage, lockfile strict, bundle e tutti i job richiesti dal runbook non risultano verdi sullo stesso commit. [3]

## Riferimenti

[1]: https://github.com/Dede78dede/Poliglot-Lean4-python-/actions/runs/51827654585 "GitHub Actions run 28 for commit 552bcadb"
[2]: https://github.com/Dede78dede/Poliglot-Lean4-python-/blob/552bcadb7d8a27627f9465c155af76b2a7412007/reports/parallel-review-team-handover-2026-12-25.md "Handover operativo 25 dicembre 2026"
[3]: https://github.com/Dede78dede/Poliglot-Lean4-python-/blob/552bcadb7d8a27627f9465c155af76b2a7412007/reports/ci-and-lockfile-remediation-runbook.md "Runbook CI e remediation lockfile"
[4]: https://github.com/Dede78dede/Poliglot-Lean4-python-/commit/552bcadb7d8a27627f9465c155af76b2a7412007 "Commit verificato"
[5]: https://github.com/Dede78dede/Poliglot-Lean4-python-/blob/552bcadb7d8a27627f9465c155af76b2a7412007/tests/phase-11.1/suite-121-mobile.test.ts#L59-L100 "Suite 121 mobile"
[6]: https://github.com/Dede78dede/Poliglot-Lean4-python-/blob/552bcadb7d8a27627f9465c155af76b2a7412007/src/components/chat/ChatPanelParts.tsx#L338-L359 "Layout di SpeculativeProbeCard"
[7]: https://github.com/Dede78dede/Poliglot-Lean4-python-/blob/552bcadb7d8a27627f9465c155af76b2a7412007/server.ts#L24-L31 "Validazione porta server"
