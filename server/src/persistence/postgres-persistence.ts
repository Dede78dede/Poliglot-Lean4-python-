/**
 * PostgreSQL Multi-Tenant Persistence Adapter (RLS + Parameterized Queries)
 *
 * Uses `$1..$n` positional query parameters exclusively and wraps every
 * tenant-scoped operation inside a transaction that binds `app.tenant_id`
 * locally via `SELECT set_config('app.tenant_id', $1, true)` to enforce
 * PostgreSQL Row-Level Security (RLS) policies in cloud multi-tenant deployments.
 */

import fs from 'node:fs';
import path from 'node:path';
import type { AppRole } from '../../../shared/auth/roles';
import {
  resolveTenantId,
  type PersistedChatSessionRecord,
  type PersistedSettingsRecord,
  type PersistedUserRecord,
  type PersistenceDialect,
  type PersistenceHealth,
  type PersistenceStore,
} from './persistence-types';

export interface PgQueryResult<R = Record<string, unknown>> {
  readonly rows: readonly R[];
  readonly rowCount?: number | null;
}

export interface PgQueryExecutor {
  query<R = Record<string, unknown>>(sql: string, params?: readonly unknown[]): Promise<PgQueryResult<R>>;
}

export interface PgClientLike extends PgQueryExecutor {
  release(): void;
}

export interface PgPoolLike extends PgQueryExecutor {
  connect?: () => Promise<PgClientLike>;
  end?: () => Promise<void>;
}

interface PgUserRow {
  tenant_id: string;
  id: string;
  username: string;
  display_name: string;
  role: AppRole;
  password_salt: string;
  password_hash: string;
  created_at: string;
  updated_at: string;
  last_login_at: string | null;
}

interface PgChatRow {
  tenant_id: string;
  id: string;
  title: string;
  provider_id: string;
  model_id: string;
  messages_json: string;
  created_at: number | string;
  updated_at: number | string;
}

interface PgSettingsRow {
  tenant_id: string;
  payload_json: string;
  updated_at: string;
}

function mapPgUser(row: PgUserRow): PersistedUserRecord {
  return {
    tenantId: row.tenant_id,
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    role: row.role,
    passwordSalt: row.password_salt,
    passwordHash: row.password_hash,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(row.last_login_at ? { lastLoginAt: row.last_login_at } : {}),
  };
}

function mapPgChat(row: PgChatRow): PersistedChatSessionRecord {
  return {
    tenantId: row.tenant_id,
    id: row.id,
    title: row.title,
    providerId: row.provider_id,
    modelId: row.model_id,
    messagesJson: row.messages_json,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

export function loadRlsMigrationSql(): string {
  const migrationPath = path.resolve(__dirname_fallback(), 'migrations/001_multi_tenant_rls.sql');
  if (fs.existsSync(migrationPath)) {
    return fs.readFileSync(migrationPath, 'utf-8');
  }
  const fallback = path.resolve(process.cwd(), 'server/src/persistence/migrations/001_multi_tenant_rls.sql');
  return fs.readFileSync(fallback, 'utf-8');
}

function __dirname_fallback(): string {
  try {
    return path.dirname(new URL(import.meta.url).pathname);
  } catch {
    return path.resolve(process.cwd(), 'server/src/persistence');
  }
}

export class PostgresPersistenceStore implements PersistenceStore {
  public readonly dialect: PersistenceDialect = 'postgres';
  private readonly pool: PgPoolLike;

  constructor(pool: PgPoolLike) {
    this.pool = pool;
  }

  public async applyMigrations(): Promise<void> {
    const sql = loadRlsMigrationSql();
    await this.pool.query(sql);
  }

  public async withTenantTransaction<T>(
    tenantId: string,
    fn: (tx: PgQueryExecutor, resolvedTenantId: string) => Promise<T>,
  ): Promise<T> {
    const tid = resolveTenantId(tenantId);
    if (typeof this.pool.connect !== 'function') {
      await this.pool.query("SELECT set_config('app.tenant_id', $1, true)", [tid]);
      return fn(this.pool, tid);
    }

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [tid]);
      const result = await fn(client, tid);
      await client.query('COMMIT');
      return result;
    } catch (err: unknown) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  public async ensureTenant(tenantId: string, name?: string): Promise<void> {
    const tid = resolveTenantId(tenantId);
    await this.pool.query(
      `INSERT INTO tenants (id, name, plan_tier)
       VALUES ($1, $2, 'cloud-multi-tenant')
       ON CONFLICT (id) DO NOTHING`,
      [tid, name?.trim() || tid],
    );
  }

  public async listUsers(tenantId: string): Promise<PersistedUserRecord[]> {
    return this.withTenantTransaction(tenantId, async (tx, tid) => {
      const res = await tx.query<PgUserRow>(
        `SELECT tenant_id, id, username, display_name, role, password_salt, password_hash,
                created_at, updated_at, last_login_at
         FROM users
         WHERE tenant_id = $1
         ORDER BY created_at ASC`,
        [tid],
      );
      return res.rows.map(mapPgUser);
    });
  }

  public async getUserById(tenantId: string, userId: string): Promise<PersistedUserRecord | null> {
    return this.withTenantTransaction(tenantId, async (tx, tid) => {
      const res = await tx.query<PgUserRow>(
        `SELECT tenant_id, id, username, display_name, role, password_salt, password_hash,
                created_at, updated_at, last_login_at
         FROM users
         WHERE tenant_id = $1 AND id = $2`,
        [tid, userId],
      );
      return res.rows[0] ? mapPgUser(res.rows[0]) : null;
    });
  }

  public async getUserByUsername(tenantId: string, username: string): Promise<PersistedUserRecord | null> {
    return this.withTenantTransaction(tenantId, async (tx, tid) => {
      const res = await tx.query<PgUserRow>(
        `SELECT tenant_id, id, username, display_name, role, password_salt, password_hash,
                created_at, updated_at, last_login_at
         FROM users
         WHERE tenant_id = $1 AND username_lower = $2`,
        [tid, username.trim().toLowerCase()],
      );
      return res.rows[0] ? mapPgUser(res.rows[0]) : null;
    });
  }

  public async upsertUser(record: PersistedUserRecord): Promise<void> {
    await this.ensureTenant(record.tenantId);
    await this.withTenantTransaction(record.tenantId, async (tx, tid) => {
      await tx.query(
        `INSERT INTO users (
           tenant_id, id, username, username_lower, display_name, role,
           password_salt, password_hash, created_at, updated_at, last_login_at
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
         ON CONFLICT (tenant_id, id) DO UPDATE SET
           username = EXCLUDED.username,
           username_lower = EXCLUDED.username_lower,
           display_name = EXCLUDED.display_name,
           role = EXCLUDED.role,
           password_salt = EXCLUDED.password_salt,
           password_hash = EXCLUDED.password_hash,
           updated_at = EXCLUDED.updated_at,
           last_login_at = EXCLUDED.last_login_at`,
        [
          tid,
          record.id,
          record.username,
          record.username.trim().toLowerCase(),
          record.displayName,
          record.role,
          record.passwordSalt,
          record.passwordHash,
          record.createdAt,
          record.updatedAt,
          record.lastLoginAt ?? null,
        ],
      );
    });
  }

  public async deleteUser(tenantId: string, userId: string): Promise<boolean> {
    return this.withTenantTransaction(tenantId, async (tx, tid) => {
      const res = await tx.query('DELETE FROM users WHERE tenant_id = $1 AND id = $2', [tid, userId]);
      return Number(res.rowCount ?? 0) > 0;
    });
  }

  public async listChatSessions(tenantId: string): Promise<PersistedChatSessionRecord[]> {
    return this.withTenantTransaction(tenantId, async (tx, tid) => {
      const res = await tx.query<PgChatRow>(
        `SELECT tenant_id, id, title, provider_id, model_id, messages_json, created_at, updated_at
         FROM chat_sessions
         WHERE tenant_id = $1
         ORDER BY updated_at DESC`,
        [tid],
      );
      return res.rows.map(mapPgChat);
    });
  }

  public async getChatSession(tenantId: string, id: string): Promise<PersistedChatSessionRecord | null> {
    return this.withTenantTransaction(tenantId, async (tx, tid) => {
      const res = await tx.query<PgChatRow>(
        `SELECT tenant_id, id, title, provider_id, model_id, messages_json, created_at, updated_at
         FROM chat_sessions
         WHERE tenant_id = $1 AND id = $2`,
        [tid, id],
      );
      return res.rows[0] ? mapPgChat(res.rows[0]) : null;
    });
  }

  public async upsertChatSession(record: PersistedChatSessionRecord): Promise<void> {
    await this.ensureTenant(record.tenantId);
    await this.withTenantTransaction(record.tenantId, async (tx, tid) => {
      await tx.query(
        `INSERT INTO chat_sessions (
           tenant_id, id, title, provider_id, model_id, messages_json, created_at, updated_at
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (tenant_id, id) DO UPDATE SET
           title = EXCLUDED.title,
           provider_id = EXCLUDED.provider_id,
           model_id = EXCLUDED.model_id,
           messages_json = EXCLUDED.messages_json,
           updated_at = EXCLUDED.updated_at`,
        [
          tid,
          record.id,
          record.title,
          record.providerId,
          record.modelId,
          record.messagesJson,
          record.createdAt,
          record.updatedAt,
        ],
      );
    });
  }

  public async deleteChatSession(tenantId: string, id: string): Promise<boolean> {
    return this.withTenantTransaction(tenantId, async (tx, tid) => {
      const res = await tx.query('DELETE FROM chat_sessions WHERE tenant_id = $1 AND id = $2', [tid, id]);
      return Number(res.rowCount ?? 0) > 0;
    });
  }

  public async getSettings(tenantId: string): Promise<PersistedSettingsRecord | null> {
    return this.withTenantTransaction(tenantId, async (tx, tid) => {
      const res = await tx.query<PgSettingsRow>(
        `SELECT tenant_id, payload_json, updated_at
         FROM user_settings
         WHERE tenant_id = $1`,
        [tid],
      );
      const row = res.rows[0];
      if (!row) return null;
      return {
        tenantId: row.tenant_id,
        payloadJson: row.payload_json,
        updatedAt: row.updated_at,
      };
    });
  }

  public async saveSettings(record: PersistedSettingsRecord): Promise<void> {
    await this.ensureTenant(record.tenantId);
    await this.withTenantTransaction(record.tenantId, async (tx, tid) => {
      await tx.query(
        `INSERT INTO user_settings (tenant_id, payload_json, updated_at)
         VALUES ($1, $2, $3)
         ON CONFLICT (tenant_id) DO UPDATE SET
           payload_json = EXCLUDED.payload_json,
           updated_at = EXCLUDED.updated_at`,
        [tid, record.payloadJson, record.updatedAt],
      );
    });
  }

  public async healthcheck(): Promise<PersistenceHealth> {
    const started = Date.now();
    const res = await this.pool.query<{ cnt: string | number }>('SELECT COUNT(*) AS cnt FROM tenants');
    return {
      dialect: 'postgres',
      ok: true,
      latencyMs: Date.now() - started,
      tenantCount: Number(res.rows[0]?.cnt ?? 0),
    };
  }

  public async close(): Promise<void> {
    if (typeof this.pool.end === 'function') {
      await this.pool.end();
    }
  }
}

interface PgModuleLike {
  Pool: new (opts: { connectionString: string; max?: number }) => PgPoolLike;
}

export async function createPostgresPoolFromUrl(connectionString: string): Promise<PgPoolLike> {
  if (!connectionString.trim()) {
    throw new Error('DATABASE_URL_REQUIRED');
  }
  const dynamicImport = new Function('specifier', 'return import(specifier)') as (
    specifier: string,
  ) => Promise<PgModuleLike>;
  const pgMod = await dynamicImport('pg');
  return new pgMod.Pool({
    connectionString,
    max: 10,
  });
}
