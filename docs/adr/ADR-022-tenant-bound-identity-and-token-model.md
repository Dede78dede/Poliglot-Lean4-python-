# ADR-022: Tenant-Bound Identity, RBAC Fail-Closed Policy, and Stream Tickets

- **Status**: Accepted
- **Date**: 2026-12-18
- **Spec Reference**: `PCS-ENG-SPEC-5S-2026-12-14-001` (§5, §11.4, S3.2)
- **Deciders**: Security Lead, Backend Architect

## Context
Multi-tenant isolation requires cryptographic binding between bearer credentials, authenticated principal records, request headers, and real-time EventSource/WebSocket channels. Legacy `?token=` query parameters leaked credentials in HTTP access logs and referrer headers, and missing roles historically risked overly permissive fallbacks.

## Decision
1. Bind every user account, opaque token (`pgt.<b64url(tenantId)>.<secret>`), and request strictly to a single validated `tenantId` (`^[a-zA-Z0-9._-]{1,64}$`). Any token/header mismatch rejects fail-closed with HTTP `403 TENANT_MISMATCH`.
2. Eliminate silent `ADMIN` fallbacks across token validation and authentication middleware (`APP_ROLES.VIEWER` is the strictest fallback or corrupted tokens reject `401`).
3. Ban generic `?token=` query authentication (`401`) across REST, SSE, MCP, and WebSocket `/collab` endpoints; replace with short-lived single-use cryptographic stream tickets (`pgtk.*`) minted via `POST /api/v1/auth/stream-ticket`.
4. Prohibit static CI bypass headers (`X-Polyglot-Test-Secret`) whenever `NODE_ENV=production` or `ALLOW_CI_BYPASS !== 'true'`.

## Consequences
- Zero cross-tenant token replay across REST or WebSocket channels.
- Complete elimination of URL-borne long-lived bearer credentials.
