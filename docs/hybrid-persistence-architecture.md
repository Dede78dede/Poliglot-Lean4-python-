# Hybrid Multi-Tenant Persistence Architecture

Polyglot Code Studio supports both **single-node Self-Hosted deployments** (zero external dependencies) and **Cloud Multi-Tenant deployments** behind a single tenant-aware repository contract (`server/src/persistence/persistence-types.ts`).

## Supported Dialects

| Dialect | Environment Config | Isolation Guarantee | Primary Use Case |
| --- | --- | --- | --- |
| `sqlite` | `POLYGLOT_DB_DIALECT=sqlite`, `POLYGLOT_SQLITE_PATH=data/polyglot.db` | Parameterized `?` SQL + `WHERE tenant_id = ?` + `PRAGMA foreign_keys = ON` + WAL mode | Self-hosted Docker, local desktop, edge VPS |
| `postgres` | `POLYGLOT_DB_DIALECT=postgres`, `DATABASE_URL=postgres://...` | Composite PK `(tenant_id, id)` + transaction-local `set_config('app.tenant_id', $1, true)` + PostgreSQL `FORCE ROW LEVEL SECURITY` | Managed Cloud multi-tenant & HA clusters |
| `memory` | `POLYGLOT_DB_DIALECT=memory` | Per-tenant Map buckets (`tenantId`) | Ephemeral CI / unit verification |

## Tenant Resolution & Validation

- Every authenticated request extracts `X-Tenant-Id` (or falls back to `POLYGLOT_DEFAULT_TENANT_ID`, default `default`).
- Tenant slugs are validated strictly against `^[a-zA-Z0-9._-]{1,64}$`; malformed headers are rejected with `400 Bad Request` (`RFC 9457`).
- User accounts, chat sessions, and encrypted AES-256-GCM settings envelopes are all partitioned by `tenant_id`.

## PostgreSQL Row-Level Security (RLS)

The migration in `server/src/persistence/migrations/001_multi_tenant_rls.sql` enables and forces RLS on `users`, `chat_sessions`, and `user_settings`:

```sql
CREATE POLICY tenant_isolation_users ON users
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
```

Every `PostgresPersistenceStore` operation runs inside `withTenantTransaction(tenantId, fn)`:

1. `BEGIN`
2. `SELECT set_config('app.tenant_id', $1, true)` (transaction-local, positional parameter `$1`)
3. Parameterized query (`$1..$n`) with explicit `tenant_id` predicates (defense in depth)
4. `COMMIT` (or `ROLLBACK` on error)
