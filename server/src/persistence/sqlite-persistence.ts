/**
 * Self-Hosted SQLite Multi-Tenant Persistence Adapter (Node 22 Built-in `node:sqlite`)
 *
 * Zero external native addons required. Enables WAL mode, strict foreign keys,
 * parameterized queries (`?`), and strict tenant scoping (`WHERE tenant_id = ?`).
 */

import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync as SqliteDatabaseSync } from 'node:sqlite';
import type { AppRole } from '../../../shared/auth/roles';
import {
  DEFAULT_TENANT_ID,
  resolveTenantId,
  type PersistedChatSessionRecord,
  type PersistedSettingsRecord,
  type PersistedUserRecord,
  type PersistenceDialect,
  type PersistenceHealth,
  type PersistenceStore,
  type SyncPersistenceBridge,
} from './persistence-types';

const SQLITE_SCHEMA_DDL = `
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;

CREATE TABLE IF NOT EXISTS tenants (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  plan_tier TEXT NOT NULL DEFAULT 'self-hosted',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  tenant_id TEXT NOT NULL,
  id TEXT NOT NULL,
  username TEXT NOT NULL,
  username_lower TEXT NOT NULL,
  display_name TEXT NOT NULL,
  role TEXT NOT NULL,
  password_salt TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_login_at TEXT,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, username_lower),
  FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_users_tenant_role ON users (tenant_id, role);

CREATE TABLE IF NOT EXISTS chat_sessions (
  tenant_id TEXT NOT NULL,
  id TEXT NOT NULL,
  title TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  model_id TEXT NOT NULL,
  messages_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_chat_sessions_tenant_updated
  ON chat_sessions (tenant_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS user_settings (
  tenant_id TEXT PRIMARY KEY,
  payload_json TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE
);
`;

interface SqliteUserRow {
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

interface SqliteChatRow {
  tenant_id: string;
  id: string;
  title: string;
  provider_id: string;
  model_id: string;
  messages_json: string;
  created_at: number;
  updated_at: number;
}

interface SqliteSettingsRow {
  tenant_id: string;
  payload_json: string;
  updated_at: string;
}

function mapUserRow(row: SqliteUserRow): PersistedUserRecord {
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

function mapChatRow(row: SqliteChatRow): PersistedChatSessionRecord {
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

function openSqliteDatabase(dbPath: string): SqliteDatabaseSync {
  const sqliteModule = (
    process as unknown as { getBuiltinModule?: (id: string) => unknown }
  ).getBuiltinModule?.('node:sqlite') as typeof import('node:sqlite') | undefined;
  if (!sqliteModule) {
    throw new Error('Built-in node:sqlite module is unavailable in this Node.js runtime.');
  }
  return new sqliteModule.DatabaseSync(dbPath);
}

export class SqlitePersistenceStore implements PersistenceStore, SyncPersistenceBridge {
  public readonly dialect: PersistenceDialect = 'sqlite';
  public readonly sync: SyncPersistenceBridge = this;
  public readonly dbPath: string;
  private readonly db: SqliteDatabaseSync;
  private closed = false;

  constructor(dbPath = path.resolve('data/polyglot.db')) {
    this.dbPath = dbPath;
    if (dbPath !== ':memory:') {
      const resolved = path.resolve(dbPath);
      const dir = path.dirname(resolved);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      this.dbPath = resolved;
    }

    this.db = openSqliteDatabase(this.dbPath);
    this.db.exec(SQLITE_SCHEMA_DDL);
    this.ensureTenantSync(DEFAULT_TENANT_ID, 'Default Workspace');
  }

  public getJournalMode(): string {
    const row = this.db.prepare('PRAGMA journal_mode').get() as { journal_mode?: string } | undefined;
    return String(row?.journal_mode ?? '').toLowerCase();
  }

  public ensureTenantSync(tenantId: string, name?: string): void {
    const tid = resolveTenantId(tenantId);
    this.db
      .prepare(
        `INSERT INTO tenants (id, name, plan_tier, created_at)
         VALUES (?, ?, 'self-hosted', ?)
         ON CONFLICT (id) DO NOTHING`,
      )
      .run(tid, name?.trim() || tid, new Date().toISOString());
  }

  public listUsersSync(tenantId: string): PersistedUserRecord[] {
    const tid = resolveTenantId(tenantId);
    const rows = this.db
      .prepare(
        `SELECT tenant_id, id, username, display_name, role, password_salt, password_hash,
                created_at, updated_at, last_login_at
         FROM users
         WHERE tenant_id = ?
         ORDER BY created_at ASC`,
      )
      .all(tid) as unknown as SqliteUserRow[];
    return rows.map(mapUserRow);
  }

  public upsertUserSync(record: PersistedUserRecord): void {
    const tid = resolveTenantId(record.tenantId);
    this.ensureTenantSync(tid);
    const usernameLower = record.username.trim().toLowerCase();
    try {
      this.db
        .prepare(
          `INSERT INTO users (
             tenant_id, id, username, username_lower, display_name, role,
             password_salt, password_hash, created_at, updated_at, last_login_at
           )
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (tenant_id, id) DO UPDATE SET
             username = excluded.username,
             username_lower = excluded.username_lower,
             display_name = excluded.display_name,
             role = excluded.role,
             password_salt = excluded.password_salt,
             password_hash = excluded.password_hash,
             updated_at = excluded.updated_at,
             last_login_at = excluded.last_login_at`,
        )
        .run(
          tid,
          record.id,
          record.username,
          usernameLower,
          record.displayName,
          record.role,
          record.passwordSalt,
          record.passwordHash,
          record.createdAt,
          record.updatedAt,
          record.lastLoginAt ?? null,
        );
    } catch (err: unknown) {
      if (err instanceof Error && /UNIQUE constraint failed/i.test(err.message)) {
        throw new Error('USERNAME_ALREADY_EXISTS', { cause: err });
      }
      throw err;
    }
  }

  public deleteUserSync(tenantId: string, userId: string): boolean {
    const tid = resolveTenantId(tenantId);
    const result = this.db
      .prepare('DELETE FROM users WHERE tenant_id = ? AND id = ?')
      .run(tid, userId);
    return Number(result.changes) > 0;
  }

  public listChatSessionsSync(tenantId: string): PersistedChatSessionRecord[] {
    const tid = resolveTenantId(tenantId);
    const rows = this.db
      .prepare(
        `SELECT tenant_id, id, title, provider_id, model_id, messages_json, created_at, updated_at
         FROM chat_sessions
         WHERE tenant_id = ?
         ORDER BY updated_at DESC`,
      )
      .all(tid) as unknown as SqliteChatRow[];
    return rows.map(mapChatRow);
  }

  public getChatSessionSync(tenantId: string, id: string): PersistedChatSessionRecord | null {
    const tid = resolveTenantId(tenantId);
    const row = this.db
      .prepare(
        `SELECT tenant_id, id, title, provider_id, model_id, messages_json, created_at, updated_at
         FROM chat_sessions
         WHERE tenant_id = ? AND id = ?`,
      )
      .get(tid, id) as unknown as SqliteChatRow | undefined;
    return row ? mapChatRow(row) : null;
  }

  public upsertChatSessionSync(record: PersistedChatSessionRecord): void {
    const tid = resolveTenantId(record.tenantId);
    this.ensureTenantSync(tid);
    this.db
      .prepare(
        `INSERT INTO chat_sessions (
           tenant_id, id, title, provider_id, model_id, messages_json, created_at, updated_at
         )
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (tenant_id, id) DO UPDATE SET
           title = excluded.title,
           provider_id = excluded.provider_id,
           model_id = excluded.model_id,
           messages_json = excluded.messages_json,
           updated_at = excluded.updated_at`,
      )
      .run(
        tid,
        record.id,
        record.title,
        record.providerId,
        record.modelId,
        record.messagesJson,
        record.createdAt,
        record.updatedAt,
      );
  }

  public deleteChatSessionSync(tenantId: string, id: string): boolean {
    const tid = resolveTenantId(tenantId);
    const result = this.db
      .prepare('DELETE FROM chat_sessions WHERE tenant_id = ? AND id = ?')
      .run(tid, id);
    return Number(result.changes) > 0;
  }

  public getSettingsSync(tenantId: string): PersistedSettingsRecord | null {
    const tid = resolveTenantId(tenantId);
    const row = this.db
      .prepare(
        `SELECT tenant_id, payload_json, updated_at
         FROM user_settings
         WHERE tenant_id = ?`,
      )
      .get(tid) as unknown as SqliteSettingsRow | undefined;
    if (!row) return null;
    return {
      tenantId: row.tenant_id,
      payloadJson: row.payload_json,
      updatedAt: row.updated_at,
    };
  }

  public saveSettingsSync(record: PersistedSettingsRecord): void {
    const tid = resolveTenantId(record.tenantId);
    this.ensureTenantSync(tid);
    this.db
      .prepare(
        `INSERT INTO user_settings (tenant_id, payload_json, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT (tenant_id) DO UPDATE SET
           payload_json = excluded.payload_json,
           updated_at = excluded.updated_at`,
      )
      .run(tid, record.payloadJson, record.updatedAt);
  }

  public async ensureTenant(tenantId: string, name?: string): Promise<void> {
    this.ensureTenantSync(tenantId, name);
  }

  public async listUsers(tenantId: string): Promise<PersistedUserRecord[]> {
    return this.listUsersSync(tenantId);
  }

  public async getUserById(tenantId: string, userId: string): Promise<PersistedUserRecord | null> {
    const tid = resolveTenantId(tenantId);
    const row = this.db
      .prepare(
        `SELECT tenant_id, id, username, display_name, role, password_salt, password_hash,
                created_at, updated_at, last_login_at
         FROM users
         WHERE tenant_id = ? AND id = ?`,
      )
      .get(tid, userId) as unknown as SqliteUserRow | undefined;
    return row ? mapUserRow(row) : null;
  }

  public async getUserByUsername(tenantId: string, username: string): Promise<PersistedUserRecord | null> {
    const tid = resolveTenantId(tenantId);
    const row = this.db
      .prepare(
        `SELECT tenant_id, id, username, display_name, role, password_salt, password_hash,
                created_at, updated_at, last_login_at
         FROM users
         WHERE tenant_id = ? AND username_lower = ?`,
      )
      .get(tid, username.trim().toLowerCase()) as unknown as SqliteUserRow | undefined;
    return row ? mapUserRow(row) : null;
  }

  public async upsertUser(record: PersistedUserRecord): Promise<void> {
    this.upsertUserSync(record);
  }

  public async deleteUser(tenantId: string, userId: string): Promise<boolean> {
    return this.deleteUserSync(tenantId, userId);
  }

  public async listChatSessions(tenantId: string): Promise<PersistedChatSessionRecord[]> {
    return this.listChatSessionsSync(tenantId);
  }

  public async getChatSession(tenantId: string, id: string): Promise<PersistedChatSessionRecord | null> {
    return this.getChatSessionSync(tenantId, id);
  }

  public async upsertChatSession(record: PersistedChatSessionRecord): Promise<void> {
    this.upsertChatSessionSync(record);
  }

  public async deleteChatSession(tenantId: string, id: string): Promise<boolean> {
    return this.deleteChatSessionSync(tenantId, id);
  }

  public async getSettings(tenantId: string): Promise<PersistedSettingsRecord | null> {
    return this.getSettingsSync(tenantId);
  }

  public async saveSettings(record: PersistedSettingsRecord): Promise<void> {
    this.saveSettingsSync(record);
  }

  public async healthcheck(): Promise<PersistenceHealth> {
    const started = Date.now();
    const row = this.db.prepare('SELECT COUNT(*) AS cnt FROM tenants').get() as { cnt?: number } | undefined;
    return {
      dialect: 'sqlite',
      ok: !this.closed,
      latencyMs: Date.now() - started,
      tenantCount: Number(row?.cnt ?? 0),
    };
  }

  public async close(): Promise<void> {
    if (!this.closed) {
      this.closed = true;
      this.db.close();
    }
  }
}
