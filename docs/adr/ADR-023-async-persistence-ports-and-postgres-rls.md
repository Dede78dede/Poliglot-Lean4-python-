# ADR-023: Asynchronous Persistence Ports and PostgreSQL Row-Level Security

- **Status**: Accepted
- **Date**: 2026-12-18
- **Spec Reference**: `PCS-ENG-SPEC-5S-2026-12-14-001` (§2.3, §11.4, S3.1, S3.3, S3.6)
- **Deciders**: Platform Engineering, Database Architect

## Context
Earlier persistence adapters relied on synchronous filesystem helpers or in-memory fallbacks that diverged between local SQLite and cloud PostgreSQL deployments.

## Decision
1. Standardize all backend data stores behind the unified asynchronous `PersistenceStore` port (`server/src/persistence/persistence-types.ts`) implemented parity-identically by `InMemoryPersistenceStore`, Node 22 WAL `SqlitePersistenceStore`, and `PostgresPersistenceStore`.
2. Execute idempotent SQL migrations (`001_multi_tenant_rls.sql`, `002_sprint3_multi_tenant_rls.sql`) enabling `FORCE ROW LEVEL SECURITY` scoped per transaction via `SET LOCAL app.tenant_id` (`set_config('app.tenant_id', $1, true)`).
3. Propagate storage and decryption errors explicitly fail-closed (`500`/`503`/`409 SETTINGS_QUARANTINED`) without silently falling back to in-memory stores or overwriting corrupted ciphertexts with defaults.

## Consequences
- Self-hosted SQLite and cloud PostgreSQL share one contract verified by cross-dialect contract suites.
- Ciphertext or corrupt legacy V1 settings quarantine safely for explicit Admin recovery via `/api/v1/settings/recover`.

## Sprint 3 Consolidation Hardening (`PCS-CONSOLIDATION-SPEC-5S-2026-12-22-001`)
- `TokenVault.loadFromStorage()` quarantines corrupt `tokens.json` files (`*.corrupt-<ts>`) and throws `TOKEN_VAULT_CORRUPTED` instead of wiping credentials; `saveToStorage()` writes atomically (`mode: 0o600`) and propagates I/O errors.
- `getMasterSecretSeed()` in `server/src/routes/settings.ts` fails closed with `SETTINGS_KEYFILE_CORRUPTED` when an existing `.settings.key` file is unreadable or fails 64-hex validation instead of silently generating a replacement key.
- Live PostgreSQL RLS integration remains `BLOCKED` pending an external PostgreSQL 15+ instance (`DATABASE_URL`).

