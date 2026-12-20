# ADR-032: Release Gate Semantics and Evidence Provenance (`G0`–`G5`)

- **Status**: Accepted
- **Date**: 2026-12-18
- **Spec Reference**: `PCS-ENG-SPEC-5S-2026-12-14-001` (§11.4 `ADR-027` renumbered cleanly to slot `032` because `ADR-0027` is already occupied by LeanCert Authority Model; §9 S5.4–S5.5, §13, Appendix B `NEG-024`, Appendix C)
- **Deciders**: Release Manager, Security Lead, Quality Owner

## Context
Prior checklists risked conflating local/static passes with external CI container, Git SHA, live PostgreSQL, Playwright Chromium, and SonarCloud gates. In isolated sandboxes without `.git`, Docker daemons, or Playwright Chromium, honest reporting must never misclassify unrun external checks as `passed` or promote a candidate build to General Availability (`2.3.0-ga`).

## Decision
1. Enforce the canonical `GateStatus` algebra (`not_started | running | passed | failed | skipped_with_approved_reason | blocked`) in `shared/release/release-gate-validator.ts`.
2. Fail closed (`NEG-024`) whenever any gate claims `passed` while `executed === false`, `simulatedOrMockOnly === true`, or `commitSha === 'UNAVAILABLE_NO_GIT'`.
3. Authorize `2.3.0-ga` promotion **only** when `commitSha` is a real immutable hex SHA, provenance integrity passes, and **all** mandatory gates (`G0`–`G5` + `W4`) equal `passed`. Until then, releases strictly hold at `2.3.0-rc`.

## Consequences
- Every sprint evidence report is schema-validated against Appendix C (`SprintEvidenceReport`) with cryptographic lockfile SHA-256 and SBOM provenance.
- Sandbox builds cannot forge GA readiness.
