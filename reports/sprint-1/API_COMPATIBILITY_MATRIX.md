# API Compatibility Matrix — Polyglot Code Studio (2.3.0-rc)

- **Generated**: 2026-12-14T13:05:07.556Z
- **Protocol Version**: `polyglot.verification.v1`
- **Error Format**: RFC 9457 `application/problem+json` + `X-Correlation-ID`
- **MCP Transport**: MCP 2026-07-28 Stateless + RFC 9728 Protected Resource Metadata

| Surface / Prefix | Auth Mechanism | Role Requirement | Unauthenticated Code | Compatibility Note |
| :--- | :--- | :--- | :--- | :--- |
| `/healthz` | None (Public) | Any | `200` | Kubernetes/Docker liveness probe |
| `/readyz` | None (Public) | Any | `200/503` | Kimina + Lake runner upstream readiness probe |
| `/api/health` | None (Public) | Any | `200` | Legacy diagnostics endpoint reporting mountedRoutesCount=27 |
| `/api/v1/health` | None (Public) | Any | `200` | Canonical v1 health status endpoint |
| `/api/v1/ready` | None (Public) | Any | `200/503` | Canonical v1 readiness check |
| `/.well-known/oauth-protected-resource` | None (Public) | Any | `200` | RFC 9728 OAuth 2.0 protected resource metadata for /mcp |
| `/.well-known/oauth-protected-resource/mcp` | None (Public) | Any | `200` | RFC 9728 OAuth 2.0 metadata path alias for /mcp |
| `/.well-known/oauth-protected-resource/api/v1/mcp` | None (Public) | Any | `200` | RFC 9728 OAuth 2.0 metadata path alias for /api/v1/mcp |
| `/mcp` | Strict Origin + Bearer / X-Mcp-Token | admin / verifier | `401` | MCP 2026-07-28 primary JSON-RPC & discovery endpoint |
| `/api/v1/mcp` | Strict Origin + Bearer / X-Mcp-Token | admin / verifier | `401` | MCP 2026-07-28 versioned API path alias |
| `/api/v1/auth` | None (Public) | Any | `200` | Public auth bootstrap/status/login router |
| `/api/v1/auth` | Bearer Token + RBAC | admin / verifier / collaborator / viewer | `401` | Protected session, profile, user management, and token rotation endpoints |
| `/api/v1/lean` | Bearer Token + RBAC | admin / verifier | `401` | Kimina snippet elaboration (/execute) & dual-engine adjudication (/consensus) |
| `/api/v1/projects/:id/export-bundle` | Bearer Token + RBAC | admin / verifier | `401` | Export evidence bundle restricted to ADMIN | VERIFIER |
| `/api/v1/projects` | Bearer Token + RBAC | admin / verifier / collaborator | `401` | Lake project management and Lean toolchain catalog |
| `/api/v1/proof/reuse` | Bearer Token + RBAC | admin / verifier / collaborator | `401` | Dense proof retrieval index and metrics |
| `/api/v1/proof/proposal-loop` | Bearer Token + RBAC | admin / verifier / collaborator | `401` | Bounded proof-repair proposal loop |
| `/api/v1/translation` | Bearer Token + RBAC | admin / verifier / collaborator | `401` | NL/Python <-> Lean translation fidelity & LP2 bridge |
| `/api/v1/contracts` | Bearer Token + RBAC | admin / verifier / collaborator | `401` | Schema parity verification across TS/Python contracts |
| `/api/v1/notebook` | Bearer Token + RBAC | admin / verifier / collaborator | `401` | Native Python notebook kernel sessions |
| `/api/v1/config` | Bearer Token + RBAC | admin | `401` | Hardware/usage discovery proposals (writes restricted to ADMIN) |
| `/api/v1/search` | Bearer Token + RBAC | admin / verifier / collaborator | `401` | Cross-artifact MiniSearch query & reindex endpoints |
| `/api/v1/diff` | Bearer Token + RBAC | admin / verifier / collaborator | `401` | Structural AST diff analysis |
| `/api/v1/proof` | Bearer Token + RBAC | admin / verifier / collaborator | `401` | Speculative probing, Duper/Axle/Blueprint proof automation |
| `/api/v1/telemetry` | Bearer Token + RBAC | admin / verifier / collaborator | `401` | Feature-flagged OpenTelemetry span ingestion & trace lookup |
| `/api/v1/ai` | Bearer Token + RBAC | admin / verifier / collaborator | `401` | AI provider capabilities and repair endpoints |
| `/api/v1/autocorrect` | Bearer Token + RBAC | admin / verifier / collaborator | `401` | L1-L5 automated repair endpoints |
| `/api/v1/automation` | Bearer Token + RBAC | admin / verifier | `401` | Scheduled verification tasks & bundle export handlers |
| `/api/v1/blueprint` | Bearer Token + RBAC | admin / verifier / collaborator | `401` | Blueprint stub generation endpoints |
| `/api/v1/chat` | Bearer Token + RBAC | admin / verifier / collaborator | `401` | Chat providers, SSE completions, and tenant-scoped sessions |
| `/api/v1/discovery` | Bearer Token + RBAC | admin / verifier / collaborator | `401` | Curated package discovery and search |
| `/api/v1/femev` | Bearer Token + RBAC | admin / verifier / collaborator | `401` | Feature-flagged Paperproof / FEMEV visualizer bridge |
| `/api/v1/files` | Bearer Token + RBAC | admin / verifier / collaborator | `401` | Workspace VFS tree, write, and soft-delete trash endpoints |
| `/api/v1/auth/github` | Bearer Token + RBAC | admin / verifier / collaborator | `401` | GitHub device-flow authentication proxy |
| `/api/v1/settings` | Bearer Token + RBAC | admin / verifier / collaborator / viewer | `401` | Encrypted multi-tenant settings storage & export |
| `/api/v1/workspace` | Bearer Token + RBAC | admin / verifier | `401` | Workspace archive export, inspect, and restore |
| `/api/v1/workspaces` | Bearer Token + RBAC | admin / verifier / collaborator | `401` | Single canonical mount for collaborative workspaces, claims, ledger & verify guard |
| `/api/v1/workspaces/:id/blueprint/verify` | Bearer Token + RBAC | admin / verifier | `401` | Elevated ADMIN | VERIFIER guard preceding single /api/v1/workspaces mount |
| `/api/v1` | Bearer Token + RBAC | admin / verifier / collaborator | `401` | Interactive Lean step & proof premise search routes |
