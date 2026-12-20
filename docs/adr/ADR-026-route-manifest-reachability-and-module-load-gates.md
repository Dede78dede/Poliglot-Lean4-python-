# ADR-026: Typed Route Manifest, UI Reachability, and Isolated Module-Load Smoke Gates

- **Status**: Accepted
- **Date**: 2026-12-18
- **Spec Reference**: `PCS-ENG-SPEC-5S-2026-12-14-001` (§11.4, S1.3, S4.2–S4.4)
- **Deciders**: Architecture Owner, Frontend Lead

## Context
Large multi-sprint consolidation risks orphaned routers, dangling frontend API calls, unreachable React components, or modules executing side effects (`listen()`, file writes) upon import.

## Decision
1. Centralize all Express router registrations, RBAC requirements, rate limits, and feature flags in `server/src/routes/route-manifest.ts` and verify mount/frontend prefix parity dynamically via **Suite 201**.
2. Verify that every active React UI module is reachable from `src/main.tsx` / `src/App.tsx` (with explicitly justified exclusions documented) via **Suite 203**.
3. Dynamically import all production modules inside isolated child processes with sandboxed temp data directories via **Suite 204**, failing if any import throws or triggers side-effect port listeners (`server.listen`).

## Consequences
- Zero shadowed routes, zero dangling frontend endpoints, zero unreachable active panels, and zero import-time server port side effects.
