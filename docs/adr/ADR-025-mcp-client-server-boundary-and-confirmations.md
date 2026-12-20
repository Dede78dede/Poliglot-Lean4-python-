# ADR-025: MCP 2026-07-28 Server-Only Certification and Client/Server Boundary

- **Status**: Accepted
- **Date**: 2026-12-18
- **Spec Reference**: `PCS-ENG-SPEC-5S-2026-12-14-001` (§6.1, §11.4, S4.1)
- **Deciders**: MCP Architect, Security Lead

## Context
Browser code importing server-side MCP handlers or certification logic risks leaking Node-only modules into client bundles and weakens confirmation/authority boundaries.

## Decision
1. Isolate server-side MCP Streamable HTTP execution in `server/src/services/mcp/` and `server/src/routes/mcp-server-router.ts`, enforcing strict `Origin` header validation, RFC 9728 `/.well-known/oauth-protected-resource` metadata, and `.strict()` Zod tool schemas.
2. Restrict client-side MCP code (`src/services/mcp/`) strictly to proposal generation and HTTP transport delegation, enforcing `0` runtime `src/ -> server/src/` imports via `scripts/arch-check.ts`.
3. Enforce single-use, expiring, CSPRNG `confirmationToken` binding across `(tenantId, principalId, workspaceId, contentDigest, toolName)` before executing state-changing verification tools.

## Consequences
- Browser production bundles (`dist/assets/*.js`) are statically and dynamically guaranteed free of Node internals and certifying authorities.
