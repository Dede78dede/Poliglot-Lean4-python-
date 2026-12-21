# Release-readiness closure plan for Polyglot Code Studio

**Audience:** parallel development team  
**Repository:** `Dede78dede/Poliglot-Lean4-python-`  
**Baseline:** `main` at `c54c945fc29eebe029915f5531bef3ffd277adb6`  
**Version posture:** `2.3.0-rc`; keep the release on hold until all required gates pass on one final commit SHA.

## Decision and scope

Do not start another feature phase yet. Close the failing CI gates, prove the real Docker/runner path, and complete the Lean certification path from the editor through the server adjudicator before claiming release readiness.

**SonarCloud is excluded from this workstream.** Andrea will investigate and handle it separately. Do not change SonarCloud configuration, suppress its findings, or count it as resolved in this plan. The other failing gates remain release blockers independently.

This plan is based on the read-only audit of the GitHub `main` branch and the unchanged Sprint 4 ZIP. The ZIP SHA-256 is `25ddf18ef4ccf97a618a923f63f6b898317f405a6b43ec2cfcc2f10b1db9a4ff`. The inventory comparison found 378 files present only in GitHub, 96 only in the ZIP, 429 changed files, and 346 byte-identical files. The latest Git commit itself changes only `vite.config.ts`; most of the broader delta arrived in its parent commit. [1]

## Verified baseline

The GitHub Actions run for the baseline commit has a passing primary Build/Security/Architecture/Verification job. It reports passing typecheck and lint, secret scan, `npm audit`, architecture and contract checks, application/server/runner builds, bundle measurement, primary and extended test suites, Phase 15 suites, and seal sweep. CodeQL passed in its separate run. [2] [3]

The overall CI workflow is not green. Python QA fails at Ruff, so mypy, pytest, and Python parity tests are skipped. Playwright W4 fails. G0 SBOM/provenance and G1/G2 Docker gates fail. The external Lean kernel replay is skipped. SonarCloud also failed, but is explicitly outside this team's assignment. The public job-log download returned HTTP 403 during the audit, so use authenticated GitHub access to determine the exact causes. Do not infer root causes from exit-code annotations alone. [2]

The repository contains a real Lean runner implementation that invokes `elan run <toolchain> lake build`, with request authentication and project-path containment. The frontend execution path currently calls the single-engine `/execute` route, which deliberately returns non-certifying evidence. The browser-side multi-kernel verifier does not perform the server-side consensus request. No UI call to the existing consensus route was identified in the audited tree. [4] [7] [8] [9]

The Docker gate defaults `RUN_COMPOSE_STACK=false`. The workflow does not override it. In that mode, the script validates Compose configuration and builds the Studio image, but does not start the stack or test live runner readiness. Its validation configuration also uses a placeholder Kimina digest. [5] [12]

Two release documents are stale. `docs/architecture/status.md` still describes Phase 13.9 and package 2.1.0, while the active package and changelog identify the 2.3.0-rc line and Phase 15 work. The README prerequisites also state Node 20 and Lean 4.16.0, while the package requires Node 22 or newer and the runner defaults to Lean 4.35.0-rc4. [10] [11] [14]

The previously requested npm command names `check:node-toolchain`, `check:lockfile`, and `test:security:lockfile-policy` are not declared or invoked in the current package scripts or workflows. The CI does run `npm ci` and `npm audit`, but those do not substitute for the named policy checks if they remain release requirements. [2] [15]

## Execution plan

### Phase 0 — Capture the failing baseline

Before changing code, inspect the authenticated logs and artifacts for the failed Ruff, W4, G0, G1, and G2 jobs. Record the failing command, relevant trace, environment, and root cause for each. Preserve artifacts from the original run where available. Do not change thresholds, skip required tests, or treat a missing dependency as a pass.

**Exit criteria:** one concise issue record per failing gate, with a reproducible command or a clear explanation of the unavailable environment. Keep the baseline SHA and run URL attached to the records. [1] [2]

### Sprint 1 — Restore Python QA and W4 regression coverage

Fix Ruff findings at source. Then run and report Ruff, mypy, pytest, and Python parity tests so that none are skipped because an earlier check failed. For W4, inspect the Playwright trace and repair the underlying user-visible collaboration flow, authentication, origin policy, or test setup that caused the failure. Keep mocks only for dependencies that cannot be replaced in a bounded test; label that boundary and retain a real integration test for release-critical behavior.

**Acceptance criteria:** Python checks and parity tests execute and pass. W4 Playwright executes against the intended application path and passes. Test output records the exact commit SHA. No tests are deleted, weakened, or marked skipped to obtain a green run. [2]

### Sprint 2 — Make G0, G1, and G2 meaningful release gates

Repair SBOM and provenance generation so the gate validates artifacts tied to the exact commit and build. Remove placeholder digests from any release validation path. Pin external images by verified immutable digest and record the provenance that binds the image to the tested configuration.

For Docker validation, run the stack in the CI environment where Docker is available. Set the stack-execution option explicitly in the workflow rather than relying on a local default. Exercise Compose startup, health/readiness, runner connectivity, authentication, timeouts, and shutdown. Test the actual Lean and Kimina integration paths. If a required external service or credential is unavailable, report the gate as blocked; do not substitute a fake image digest or a simulated response and call it passed.

**Acceptance criteria:** G0 validates a generated SBOM and verifiable provenance for the exact build. G1/G2 start and test the intended services, including live health checks and runner requests. The CI summary makes clear which services were exercised. [2] [5] [12]

### Sprint 3 — Close the Lean execution and certification path

Keep the server-side adjudicator as the single authority for certification. Do not move certification decisions into browser code. Either connect the user-facing verification flow to the authenticated server-side consensus endpoint, or explicitly scope the product UI as execution-only and remove any user-facing implication that this path certifies proofs.

Make readiness report distinct facts. Toolchain presence must not be represented as a successful smoke build. Report the installed toolchains separately from a real build probe, and set `smokeBuildPassed` only after that probe succeeds. A failed or unavailable probe must fail readiness or return an explicit degraded state.

Replace the fragile axiom-audit inference from incidental build output with deterministic, versioned evidence produced by the Lean verification path. The evidence must identify the checked project or theorem, Lean toolchain, source digest, and audit status. `not_run`, missing telemetry, digest mismatch, simulation, `sorry`, timeout, or runner error must fail closed and must never produce a certified result.

Add an end-to-end suite that submits a real project from the UI/API through the runner and server adjudicator. Include a valid positive case and negative cases for a failed build, `sorry`, axiom-policy violation, missing telemetry, mismatched source digest, unavailable engine, timeout, and simulated output. Assert that only the valid policy-compliant consensus returns certified status. The external Lean kernel replay must execute rather than be skipped on the release path.

**Acceptance criteria:** the browser shows execution and certification as distinct typed states. A certification claim is produced only by server consensus with complete provenance and axiom evidence. The UI integration test proves both the successful path and fail-closed cases against real services. [4] [6] [7] [8] [9]

### Sprint 4 — Restore policy checks and synchronize release documentation

Add or formally replace the missing npm command aliases for Node toolchain and lockfile policy checks. Wire the chosen checks into CI and document their exact effects. Do not run `npm install --package-lock-only` as a verification step: it changes the lockfile. If a lockfile refresh is needed, do it as a deliberate dependency change on a branch, review the diff, then prove reproducibility with clean `npm ci` and the lockfile-policy checks.

Update `docs/architecture/status.md`, README prerequisites, changelog, and release checklist from one agreed status source. Document that single-engine editor execution is non-certifying until consensus is wired. Keep the 2.3.0-rc hold language until all mandatory gates pass. State the actual Node and Lean versions, runner deployment prerequisites, external-service requirements, and what is not certified in local/offline mode.

**Acceptance criteria:** every required command exists, has one documented purpose, and runs in CI. Documentation and package metadata agree on version, phase, runtime prerequisites, and certification behavior. [10] [11] [14] [15]

## Engineering rules for every sprint

- Do not add magic strings, placeholder digests, fake provenance, hidden fallbacks, or test bypasses to production or release paths.
- Keep test doubles only where the external dependency cannot reasonably be replaced in that test. Make their scope explicit and cover release-critical behavior with real integration tests.
- Use typed, versioned request and evidence envelopes across TypeScript, Python, and runner boundaries. Include explicit status, toolchain, source digest, provenance, and failure reason fields. Avoid ambiguous booleans that conflate “executed,” “verified,” and “certified.”
- Preserve one authoritative server-side certification decision. Enforce fail-closed behavior for missing, stale, untrusted, or incomparable evidence.
- Keep changes incremental. For each change, include the failing regression test first or with the implementation, then run the targeted test and the relevant full suite.
- Do not reduce coverage thresholds, weaken an assertion, or make a required job optional merely to produce a green badge.

## Release sign-off

Keep `2.3.0-rc` until all required jobs pass on the same final SHA, including Python QA, W4, G0, G1/G2, and external Lean replay. Required jobs must not be skipped. Retain run links and machine-readable artifacts for SBOM, provenance, test reports, coverage, and Lean evidence. Confirm that the Docker gate exercised the real stack and that the user-facing certification path is either fully integrated or clearly unavailable by design.

SonarCloud is not part of this team's sign-off. Andrea will handle it separately. A green result here does not replace that separate review.

## References

[1]: https://github.com/Dede78dede/Poliglot-Lean4-python-/commit/c54c945fc29eebe029915f5531bef3ffd277adb6 "Baseline commit c54c945"
[2]: https://github.com/Dede78dede/Poliglot-Lean4-python-/actions/runs/50796288824 "GitHub Actions CI run for baseline commit"
[3]: https://github.com/Dede78dede/Poliglot-Lean4-python-/actions/runs/50796288865 "CodeQL run for baseline commit"
[4]: https://github.com/Dede78dede/Poliglot-Lean4-python-/blob/main/server/src/runners/lean-runner-daemon.ts "Lean runner daemon"
[5]: https://github.com/Dede78dede/Poliglot-Lean4-python-/blob/main/scripts/ci-docker-gate.sh "Docker CI gate script"
[6]: https://github.com/Dede78dede/Poliglot-Lean4-python-/blob/main/server/src/services/lean-project-runner.ts "Lean project runner and evidence conversion"
[7]: https://github.com/Dede78dede/Poliglot-Lean4-python-/blob/main/src/services/lean-executor.ts "Frontend Lean executor"
[8]: https://github.com/Dede78dede/Poliglot-Lean4-python-/blob/main/src/hooks/useWorkbenchExecution.ts "Workbench execution hook"
[9]: https://github.com/Dede78dede/Poliglot-Lean4-python-/blob/main/src/services/verification/multi-kernel-verifier.ts "Frontend multi-kernel verifier"
[10]: https://github.com/Dede78dede/Poliglot-Lean4-python-/blob/main/docs/architecture/status.md "Architecture status document"
[11]: https://github.com/Dede78dede/Poliglot-Lean4-python-/blob/main/README.md "Project README"
[12]: https://github.com/Dede78dede/Poliglot-Lean4-python-/blob/main/.github/workflows/ci.yml "GitHub Actions workflow"
[14]: https://github.com/Dede78dede/Poliglot-Lean4-python-/blob/main/CHANGELOG.md "Project changelog"
[15]: https://github.com/Dede78dede/Poliglot-Lean4-python-/blob/main/package.json "NPM scripts and package metadata"
