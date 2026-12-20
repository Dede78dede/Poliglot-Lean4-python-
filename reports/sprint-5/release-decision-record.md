# Release Decision Record — `2.3.0-rc`

- **Decision**: **HOLD AT `2.3.0-rc`** (`2.3.0-ga` Promotion Rejected by Policy Gate Validator)
- **Date**: 2026-12-18T11:50:26.263Z
- **Spec Rule**: `PCS-ENG-SPEC-5S-2026-12-14-001` §9 S5.5 & §13 (`ADR-032`)
- **Automated Verdict**: `HOLD_RC` (GA attempt -> `REJECT_GA_PROMOTION`, allowed=`false`)

## Why `2.3.0-ga` Is Honestly Held at `2.3.0-rc`

While every offline, build, cryptographic, RBAC, reliability, architectural, V8 coverage (`>= 90%`), and mutation check passes cleanly in the current environment, Spec §13 forbids claiming `passed` on external checks not executed against an immutable commit SHA:

- **Blocked Gate `G0`**: `blocked`
- **Blocked Gate `G1`**: `blocked`
- **Blocked Gate `G2`**: `blocked`
- **Blocked Gate `G5`**: `blocked`
- **Blocked Gate `W4`**: `blocked`

## Exit Steps for Promoting `2.3.0-rc` -> `2.3.0-ga`

1. Commit & push candidate tree to GitHub repository (`G0` immutable Commit SHA).
2. Execute `.github/workflows/ci.yml` including `docker-integration-g1-g2` (`RUN_COMPOSE_STACK=true`), live PostgreSQL RLS tests (`PG_TEST_URL`), `playwright-w4-collab` (`RUN_PLAYWRIGHT_W4=true`), Python `ruff`/`mypy`/`pytest`, `.github/workflows/codeql.yml`, and `.github/workflows/sonar.yml`.
3. Re-run `npx tsx scripts/generate-sprint5-evidence.ts` on the clean CI runner, confirm `evaluateReleaseDecision(..., "2.3.0-ga").allowed === true`, and only then tag `2.3.0-ga`.
