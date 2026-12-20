# Route Manifest — Polyglot Code Studio (2.3.0-rc)

- **Generated**: 2026-12-14T13:05:07.554Z
- **Mounted Domain Router Groups (/api/health)**: 27
- **Total Manifest Entries**: 39
- **Workspaces Mount Policy**: Single mount at `/api/v1/workspaces` with elevated `ADMIN | VERIFIER` guard on `POST /api/v1/workspaces/:id/blueprint/verify`.

| ID | Mount Path | Router Module | Category | Auth Level | Write Roles | Probe |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `probe-healthz` | `/healthz` | `app.ts (inline-probe)` | `probe` | `public` | Public / All | `GET /healthz` |
| `probe-readyz` | `/readyz` | `app.ts (inline-probe)` | `probe` | `public` | Public / All | `GET /readyz` |
| `probe-api-health` | `/api/health` | `app.ts (inline-probe)` | `probe` | `public` | Public / All | `GET /api/health` |
| `probe-api-v1-health` | `/api/v1/health` | `routes/health.ts` | `probe` | `public` | Public / All | `GET /api/v1/health` |
| `probe-api-v1-ready` | `/api/v1/ready` | `routes/health.ts` | `probe` | `public` | Public / All | `GET /api/v1/ready` |
| `discovery-oauth-root` | `/.well-known/oauth-protected-resource` | `app.ts (inline-well-known)` | `discovery` | `public` | Public / All | `GET /.well-known/oauth-protected-resource` |
| `discovery-oauth-mcp` | `/.well-known/oauth-protected-resource/mcp` | `app.ts (inline-well-known)` | `discovery` | `public` | Public / All | `GET /.well-known/oauth-protected-resource/mcp` |
| `discovery-oauth-api-v1-mcp` | `/.well-known/oauth-protected-resource/api/v1/mcp` | `app.ts (inline-well-known)` | `discovery` | `public` | Public / All | `GET /.well-known/oauth-protected-resource/api/v1/mcp` |
| `mcp-root` | `/mcp` | `routes/mcp-server-router.ts` | `mcp` | `mcp` | admin, verifier | `POST /mcp/discover` |
| `mcp-api-v1` | `/api/v1/mcp` | `routes/mcp-server-router.ts` | `mcp` | `mcp` | admin, verifier | `POST /api/v1/mcp/discover` |
| `auth-public` | `/api/v1/auth` | `routes/auth.ts (createPublicAuthRouter)` | `auth_public` | `public` | Public / All | `GET /api/v1/auth/status` |
| `auth-protected` | `/api/v1/auth` | `routes/auth.ts (createProtectedAuthRouter)` | `auth_protected` | `authenticated` | admin, verifier, collaborator, viewer | `GET /api/v1/auth/me` |
| `domain-lean` | `/api/v1/lean` | `routes/lean.ts` | `domain_router` | `authenticated` | admin, verifier | `POST /api/v1/lean/execute` |
| `subroute-projects-export-bundle` | `/api/v1/projects/:id/export-bundle` | `routes/automation.ts (exportProjectBundleHandler)` | `sub_route` | `authenticated` | admin, verifier | `POST /api/v1/projects/smoke-proj/export-bundle` |
| `domain-projects` | `/api/v1/projects` | `routes/projects.ts` | `domain_router` | `authenticated` | admin, verifier, collaborator | `GET /api/v1/projects` |
| `domain-proof-reuse` | `/api/v1/proof/reuse` | `routes/proof-reuse.ts` | `domain_router` | `authenticated` | admin, verifier, collaborator | `GET /api/v1/proof/reuse/metrics` |
| `domain-proposal-loop` | `/api/v1/proof/proposal-loop` | `routes/proposal-loop.ts` | `domain_router` | `authenticated` | admin, verifier, collaborator | `POST /api/v1/proof/proposal-loop` |
| `domain-translation` | `/api/v1/translation` | `routes/translation.ts` | `domain_router` | `authenticated` | admin, verifier, collaborator | `POST /api/v1/translation/fidelity-check` |
| `domain-contracts` | `/api/v1/contracts` | `routes/contracts.ts` | `domain_router` | `authenticated` | admin, verifier, collaborator | `POST /api/v1/contracts/parity-check` |
| `domain-notebook` | `/api/v1/notebook` | `routes/notebook.ts` | `domain_router` | `authenticated` | admin, verifier, collaborator | `POST /api/v1/notebook/sessions` |
| `domain-config` | `/api/v1/config` | `routes/config.ts` | `domain_router` | `authenticated` | admin | `GET /api/v1/config/proposals` |
| `domain-search` | `/api/v1/search` | `routes/search.ts` | `domain_router` | `authenticated` | admin, verifier, collaborator | `GET /api/v1/search/cross?q=lemma` |
| `domain-diff` | `/api/v1/diff` | `routes/diff.ts` | `domain_router` | `authenticated` | admin, verifier, collaborator | `POST /api/v1/diff/structural` |
| `domain-proof-automation` | `/api/v1/proof` | `routes/proof-automation.ts` | `domain_router` | `authenticated` | admin, verifier, collaborator | `GET /api/v1/proof/metrics` |
| `domain-telemetry` | `/api/v1/telemetry` | `routes/telemetry.ts` | `domain_router` | `authenticated` | admin, verifier, collaborator | `POST /api/v1/telemetry/spans` |
| `domain-ai` | `/api/v1/ai` | `routes/ai.ts` | `domain_router` | `authenticated` | admin, verifier, collaborator | `GET /api/v1/ai/providers` |
| `domain-autocorrect` | `/api/v1/autocorrect` | `routes/autocorrect.ts` | `domain_router` | `authenticated` | admin, verifier, collaborator | `GET /api/v1/autocorrect/levels` |
| `domain-automation` | `/api/v1/automation` | `routes/automation.ts` | `domain_router` | `authenticated` | admin, verifier | `GET /api/v1/automation/scheduled` |
| `domain-blueprint` | `/api/v1/blueprint` | `routes/blueprint.ts` | `domain_router` | `authenticated` | admin, verifier, collaborator | `POST /api/v1/blueprint/ws-liquid-tensor/generate-stubs` |
| `domain-chat` | `/api/v1/chat` | `routes/chat.ts` | `domain_router` | `authenticated` | admin, verifier, collaborator | `GET /api/v1/chat/providers` |
| `domain-discovery` | `/api/v1/discovery` | `routes/discovery.ts` | `domain_router` | `authenticated` | admin, verifier, collaborator | `GET /api/v1/discovery/curated` |
| `domain-femev` | `/api/v1/femev` | `routes/femev.ts` | `domain_router` | `authenticated` | admin, verifier, collaborator | `POST /api/v1/femev/smoke-doc/paperproof` |
| `domain-files` | `/api/v1/files` | `routes/files.ts` | `domain_router` | `authenticated` | admin, verifier, collaborator | `GET /api/v1/files/tree` |
| `domain-github-auth` | `/api/v1/auth/github` | `routes/github-auth.ts` | `domain_router` | `authenticated` | admin, verifier, collaborator | `POST /api/v1/auth/github/device/code` |
| `domain-settings` | `/api/v1/settings` | `routes/settings.ts` | `domain_router` | `authenticated` | admin, verifier, collaborator, viewer | `GET /api/v1/settings` |
| `domain-workspace-archive` | `/api/v1/workspace` | `routes/workspace.ts` | `domain_router` | `authenticated` | admin, verifier | `POST /api/v1/workspace/export` |
| `domain-workspaces` | `/api/v1/workspaces` | `routes/workspaces.ts` | `domain_router` | `authenticated` | admin, verifier, collaborator | `GET /api/v1/workspaces` |
| `subroute-workspace-blueprint-verify` | `/api/v1/workspaces/:id/blueprint/verify` | `routes/workspaces.ts (guard-middleware)` | `sub_route` | `authenticated` | admin, verifier | `POST /api/v1/workspaces/ws-liquid-tensor/blueprint/verify` |
| `domain-interact` | `/api/v1` | `routes/interact.ts` | `domain_router` | `authenticated` | admin, verifier, collaborator | `GET /api/v1/proof/search?q=add_comm` |
