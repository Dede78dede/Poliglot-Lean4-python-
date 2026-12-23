/**
 * Self-Hosted SQLite Multi-Tenant Persistence Adapter (Node 22 Built-in `node:sqlite`)
 *
 * Zero external native addons required. Enables WAL mode, strict foreign keys,
 * transactional writes (`BEGIN IMMEDIATE` / `COMMIT` / `ROLLBACK`),
 * parameterized queries (`?`), and strict tenant scoping (`WHERE tenant_id = ?`).
 */

import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync as SqliteDatabaseSync, SQLInputValue } from 'node:sqlite';
import type { AppRole } from '../../../shared/auth/roles';
import type {
  AgentType,
  ArchonWorkspace,
  BlueprintEdge,
  BlueprintNode,
  CollaboratorPresence,
  EdgeRole,
  LedgerEntry,
  LedgerEntryType,
  RoadmapMilestone,
} from '../../../shared/types/blueprint';
import { migrateWorkspaceHashesToV2 } from '../../../shared/collaboration/hash-migration';
import {
  DEFAULT_TENANT_ID,
  DEFAULT_WORKSPACE_VERSION_FALLBACK,
  normalizeNodeRowToBlueprintNode,
  resolveTenantId,
  type PersistedChatSessionRecord,
  type PersistedCollabSnapshot,
  type PersistedSettingsQuarantineRecord,
  type PersistedSettingsRecord,
  type PersistedStreamTicketRecord,
  type PersistedTokenRecord,
  type PersistedUserRecord,
  type PersistedWorkspaceSnapshot,
  type PersistenceDialect,
  type PersistenceHealth,
  type PersistenceStore,
  type StreamTicketChannel,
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

CREATE TABLE IF NOT EXISTS tokens (
  tenant_id TEXT NOT NULL,
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL,
  user_id TEXT,
  role TEXT NOT NULL,
  base_role TEXT NOT NULL,
  auth_type TEXT NOT NULL DEFAULT 'api-key',
  created_at TEXT NOT NULL,
  expires_at TEXT,
  revoked_at TEXT,
  last_used_at TEXT,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, token_hash),
  FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_tokens_tenant_user ON tokens (tenant_id, user_id);
CREATE INDEX IF NOT EXISTS idx_tokens_tenant_hash ON tokens (tenant_id, token_hash);

CREATE TABLE IF NOT EXISTS stream_tickets (
  tenant_id TEXT NOT NULL,
  id TEXT NOT NULL,
  ticket_hash TEXT NOT NULL,
  channel TEXT NOT NULL,
  resource_id TEXT,
  user_id TEXT NOT NULL,
  role TEXT NOT NULL,
  base_role TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  used_at TEXT,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, ticket_hash),
  FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_stream_tickets_lookup ON stream_tickets (tenant_id, ticket_hash, channel);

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

CREATE TABLE IF NOT EXISTS settings_quarantine (
  tenant_id TEXT NOT NULL,
  id TEXT NOT NULL,
  reason TEXT NOT NULL,
  raw_payload TEXT NOT NULL,
  version_detected INTEGER NOT NULL,
  detected_at TEXT NOT NULL,
  recovered_at TEXT,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS workspaces (
  tenant_id TEXT NOT NULL,
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  root_path TEXT NOT NULL,
  toolchain TEXT NOT NULL,
  budget_json TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS blueprint_nodes (
  tenant_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  id TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, workspace_id, id),
  FOREIGN KEY (tenant_id, workspace_id) REFERENCES workspaces(tenant_id, id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS blueprint_edges (
  tenant_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  id TEXT NOT NULL,
  from_node TEXT NOT NULL,
  to_node TEXT NOT NULL,
  role TEXT NOT NULL,
  description TEXT,
  PRIMARY KEY (tenant_id, workspace_id, id),
  FOREIGN KEY (tenant_id, workspace_id) REFERENCES workspaces(tenant_id, id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS workspace_roadmap (
  tenant_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  id TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  target_node_ids_json TEXT NOT NULL,
  completed INTEGER NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, workspace_id, id),
  FOREIGN KEY (tenant_id, workspace_id) REFERENCES workspaces(tenant_id, id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS workspace_collaborators (
  tenant_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  user_name TEXT NOT NULL,
  user_color TEXT NOT NULL,
  status TEXT NOT NULL,
  active_node_id TEXT,
  last_seen INTEGER NOT NULL,
  client_type TEXT NOT NULL,
  PRIMARY KEY (tenant_id, workspace_id, user_id),
  FOREIGN KEY (tenant_id, workspace_id) REFERENCES workspaces(tenant_id, id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS node_claims (
  tenant_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  node_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  user_name TEXT NOT NULL,
  user_color TEXT NOT NULL,
  claimed_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  agent_type TEXT NOT NULL,
  notes TEXT,
  PRIMARY KEY (tenant_id, workspace_id, node_id),
  FOREIGN KEY (tenant_id, workspace_id) REFERENCES workspaces(tenant_id, id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_node_claims_expires ON node_claims (tenant_id, expires_at);

CREATE TABLE IF NOT EXISTS workspace_ledger (
  tenant_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  id TEXT NOT NULL,
  timestamp INTEGER NOT NULL,
  author_json TEXT NOT NULL,
  type TEXT NOT NULL,
  node_id TEXT,
  payload_json TEXT NOT NULL,
  prev_hash TEXT NOT NULL,
  integrity_hash TEXT NOT NULL,
  PRIMARY KEY (tenant_id, workspace_id, seq),
  FOREIGN KEY (tenant_id, workspace_id) REFERENCES workspaces(tenant_id, id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS collab_snapshots (
  tenant_id TEXT NOT NULL,
  workspace_key TEXT NOT NULL,
  doc_id TEXT NOT NULL,
  content TEXT NOT NULL,
  ydoc_state_base64 TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, workspace_key, doc_id),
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

interface SqliteTokenRow {
  tenant_id: string;
  id: string;
  name: string;
  token_hash: string;
  user_id: string | null;
  role: AppRole;
  base_role: AppRole;
  auth_type: 'session' | 'api-key';
  created_at: string;
  expires_at: string | null;
  revoked_at: string | null;
  last_used_at: string | null;
}

interface SqliteStreamTicketRow {
  tenant_id: string;
  id: string;
  ticket_hash: string;
  channel: StreamTicketChannel;
  resource_id: string | null;
  user_id: string;
  role: AppRole;
  base_role: AppRole;
  expires_at: string;
  created_at: string;
  used_at: string | null;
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

interface SqliteQuarantineRow {
  tenant_id: string;
  id: string;
  reason: string;
  raw_payload: string;
  version_detected: number;
  detected_at: string;
  recovered_at: string | null;
}

interface SqliteWorkspaceRow {
  tenant_id: string;
  id: string;
  name: string;
  description: string;
  root_path: string;
  toolchain: string;
  budget_json: string;
  version: number;
  created_at: number;
  updated_at: number;
}

interface SqliteCollabRow {
  tenant_id: string;
  workspace_key: string;
  doc_id: string;
  content: string;
  ydoc_state_base64: string | null;
  version: number;
  updated_at: number;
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

function mapTokenRow(row: SqliteTokenRow): PersistedTokenRecord {
  return {
    tenantId: row.tenant_id,
    id: row.id,
    name: row.name,
    tokenHash: row.token_hash,
    ...(row.user_id ? { userId: row.user_id } : {}),
    role: row.role,
    baseRole: row.base_role,
    authType: row.auth_type,
    createdAt: row.created_at,
    ...(row.expires_at ? { expiresAt: row.expires_at } : {}),
    ...(row.revoked_at ? { revokedAt: row.revoked_at } : {}),
    ...(row.last_used_at ? { lastUsedAt: row.last_used_at } : {}),
  };
}

function mapTicketRow(row: SqliteStreamTicketRow): PersistedStreamTicketRecord {
  return {
    tenantId: row.tenant_id,
    id: row.id,
    ticketHash: row.ticket_hash,
    channel: row.channel,
    ...(row.resource_id ? { resourceId: row.resource_id } : {}),
    userId: row.user_id,
    role: row.role,
    baseRole: row.base_role,
    expiresAt: row.expires_at,
    createdAt: row.created_at,
    ...(row.used_at ? { usedAt: row.used_at } : {}),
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
  const nodeProc: typeof process & { getBuiltinModule?: (id: string) => unknown } = process;
  const sqliteModule = nodeProc.getBuiltinModule?.('node:sqlite') as typeof import('node:sqlite') | undefined;
  if (!sqliteModule) {
    throw new Error('Built-in node:sqlite module is unavailable in this Node.js runtime.');
  }
  return new sqliteModule.DatabaseSync(dbPath);
}

export class SqlitePersistenceStore implements PersistenceStore {
  public readonly dialect: PersistenceDialect = 'sqlite';
  public readonly dbPath: string;
  private readonly db: SqliteDatabaseSync;
  private closed = false;
  private migrated = false;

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
    this.applySchemaInternal();
  }

  private applySchemaInternal(): void {
    this.db.exec(SQLITE_SCHEMA_DDL);
    this.migrated = true;
    this.ensureTenantInternal(DEFAULT_TENANT_ID, 'Default Workspace');
  }

  private ensureTenantInternal(tenantId: string, name?: string): string {
    const tid = resolveTenantId(tenantId);
    this.db
      .prepare(
        `INSERT INTO tenants (id, name, plan_tier, created_at)
         VALUES (?, ?, 'self-hosted', ?)
         ON CONFLICT (id) DO NOTHING`,
      )
      .run(tid, name?.trim() || tid, new Date().toISOString());
    return tid;
  }

  private withTransaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // ignore rollback error when surfacing root cause
      }
      throw err;
    }
  }

  private queryRow<T>(sql: string, ...params: readonly SQLInputValue[]): T | undefined {
    const row: unknown = this.db.prepare(sql).get(...params);
    return row as T | undefined;
  }

  private queryRows<T>(sql: string, ...params: readonly SQLInputValue[]): T[] {
    const rows: unknown = this.db.prepare(sql).all(...params);
    return rows as T[];
  }

  public getJournalMode(): string {
    const row = this.queryRow<{ journal_mode?: string }>('PRAGMA journal_mode');
    return String(row?.journal_mode ?? '').toLowerCase();
  }

  public async migrate(): Promise<void> {
    this.applySchemaInternal();
  }

  public async ensureTenant(tenantId: string, name?: string): Promise<void> {
    this.ensureTenantInternal(tenantId, name);
  }

  // =========================================================================
  // Users
  // =========================================================================

  public async listUsers(tenantId: string): Promise<PersistedUserRecord[]> {
    const tid = resolveTenantId(tenantId);
    const rows = this.queryRows<SqliteUserRow>(
      `SELECT tenant_id, id, username, display_name, role, password_salt, password_hash,
              created_at, updated_at, last_login_at
       FROM users
       WHERE tenant_id = ?
       ORDER BY created_at ASC`,
      tid,
    );
    return rows.map(mapUserRow);
  }

  public async getUserById(tenantId: string, userId: string): Promise<PersistedUserRecord | null> {
    const tid = resolveTenantId(tenantId);
    const row = this.queryRow<SqliteUserRow>(
      `SELECT tenant_id, id, username, display_name, role, password_salt, password_hash,
              created_at, updated_at, last_login_at
       FROM users
       WHERE tenant_id = ? AND id = ?`,
      tid,
      userId,
    );
    return row ? mapUserRow(row) : null;
  }

  public async getUserByUsername(tenantId: string, username: string): Promise<PersistedUserRecord | null> {
    const tid = resolveTenantId(tenantId);
    const row = this.queryRow<SqliteUserRow>(
      `SELECT tenant_id, id, username, display_name, role, password_salt, password_hash,
              created_at, updated_at, last_login_at
       FROM users
       WHERE tenant_id = ? AND username_lower = ?`,
      tid,
      username.trim().toLowerCase(),
    );
    return row ? mapUserRow(row) : null;
  }

  public async upsertUser(record: PersistedUserRecord): Promise<void> {
    const tid = this.ensureTenantInternal(record.tenantId);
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

  public async deleteUser(tenantId: string, userId: string): Promise<boolean> {
    const tid = resolveTenantId(tenantId);
    const result = this.db
      .prepare('DELETE FROM users WHERE tenant_id = ? AND id = ?')
      .run(tid, userId);
    return Number(result.changes) > 0;
  }

  // =========================================================================
  // Tokens
  // =========================================================================

  public async listTokens(tenantId: string, userId?: string): Promise<PersistedTokenRecord[]> {
    const tid = resolveTenantId(tenantId);
    const rows = userId
      ? this.queryRows<SqliteTokenRow>(
          'SELECT * FROM tokens WHERE tenant_id = ? AND user_id = ? ORDER BY created_at DESC',
          tid,
          userId,
        )
      : this.queryRows<SqliteTokenRow>(
          'SELECT * FROM tokens WHERE tenant_id = ? ORDER BY created_at DESC',
          tid,
        );
    return rows.map(mapTokenRow);
  }

  public async getTokenById(tenantId: string, tokenId: string): Promise<PersistedTokenRecord | null> {
    const tid = resolveTenantId(tenantId);
    const row = this.queryRow<SqliteTokenRow>(
      'SELECT * FROM tokens WHERE tenant_id = ? AND id = ?',
      tid,
      tokenId,
    );
    return row ? mapTokenRow(row) : null;
  }

  public async getTokenByHash(tenantId: string, tokenHash: string): Promise<PersistedTokenRecord | null> {
    const tid = resolveTenantId(tenantId);
    const row = this.queryRow<SqliteTokenRow>(
      'SELECT * FROM tokens WHERE tenant_id = ? AND token_hash = ?',
      tid,
      tokenHash,
    );
    return row ? mapTokenRow(row) : null;
  }

  public async upsertToken(record: PersistedTokenRecord): Promise<void> {
    const tid = this.ensureTenantInternal(record.tenantId);
    this.db
      .prepare(
        `INSERT INTO tokens (
           tenant_id, id, name, token_hash, user_id, role, base_role, auth_type,
           created_at, expires_at, revoked_at, last_used_at
         )
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (tenant_id, id) DO UPDATE SET
           name = excluded.name,
           token_hash = excluded.token_hash,
           user_id = excluded.user_id,
           role = excluded.role,
           base_role = excluded.base_role,
           auth_type = excluded.auth_type,
           expires_at = excluded.expires_at,
           revoked_at = excluded.revoked_at,
           last_used_at = excluded.last_used_at`,
      )
      .run(
        tid,
        record.id,
        record.name,
        record.tokenHash,
        record.userId ?? null,
        record.role,
        record.baseRole,
        record.authType,
        record.createdAt,
        record.expiresAt ?? null,
        record.revokedAt ?? null,
        record.lastUsedAt ?? null,
      );
  }

  public async updateTokenRole(tenantId: string, tokenId: string, nextRole: AppRole): Promise<boolean> {
    const tid = resolveTenantId(tenantId);
    const res = this.db
      .prepare('UPDATE tokens SET role = ? WHERE tenant_id = ? AND id = ? AND revoked_at IS NULL')
      .run(nextRole, tid, tokenId);
    return Number(res.changes) > 0;
  }

  public async revokeToken(tenantId: string, tokenId: string, revokedAtIso: string): Promise<boolean> {
    const tid = resolveTenantId(tenantId);
    const res = this.db
      .prepare('UPDATE tokens SET revoked_at = COALESCE(revoked_at, ?) WHERE tenant_id = ? AND id = ?')
      .run(revokedAtIso, tid, tokenId);
    return Number(res.changes) > 0;
  }

  public async revokeTokensForUser(tenantId: string, userId: string, revokedAtIso: string): Promise<number> {
    const tid = resolveTenantId(tenantId);
    const res = this.db
      .prepare('UPDATE tokens SET revoked_at = ? WHERE tenant_id = ? AND user_id = ? AND revoked_at IS NULL')
      .run(revokedAtIso, tid, userId);
    return Number(res.changes);
  }

  public async rotateToken(
    tenantId: string,
    oldTokenId: string,
    replacement: PersistedTokenRecord,
    revokedAtIso: string,
  ): Promise<boolean> {
    const tid = resolveTenantId(tenantId);
    return this.withTransaction(() => {
      const revoked = this.db
        .prepare('UPDATE tokens SET revoked_at = COALESCE(revoked_at, ?) WHERE tenant_id = ? AND id = ?')
        .run(revokedAtIso, tid, oldTokenId);
      if (Number(revoked.changes) === 0) {
        return false;
      }
      this.ensureTenantInternal(tid);
      this.db
        .prepare(
          `INSERT INTO tokens (
             tenant_id, id, name, token_hash, user_id, role, base_role, auth_type,
             created_at, expires_at, revoked_at, last_used_at
           )
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          tid,
          replacement.id,
          replacement.name,
          replacement.tokenHash,
          replacement.userId ?? null,
          replacement.role,
          replacement.baseRole,
          replacement.authType,
          replacement.createdAt,
          replacement.expiresAt ?? null,
          replacement.revokedAt ?? null,
          replacement.lastUsedAt ?? null,
        );
      return true;
    });
  }

  // =========================================================================
  // Single-use stream/WS tickets
  // =========================================================================

  public async createStreamTicket(record: PersistedStreamTicketRecord): Promise<void> {
    const tid = this.ensureTenantInternal(record.tenantId);
    this.db
      .prepare(
        `INSERT INTO stream_tickets (
           tenant_id, id, ticket_hash, channel, resource_id, user_id,
           role, base_role, expires_at, created_at, used_at
         )
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        tid,
        record.id,
        record.ticketHash,
        record.channel,
        record.resourceId ?? null,
        record.userId,
        record.role,
        record.baseRole,
        record.expiresAt,
        record.createdAt,
        record.usedAt ?? null,
      );
  }

  public async consumeStreamTicket(
    tenantId: string,
    ticketHash: string,
    channel: StreamTicketChannel,
    resourceId?: string,
    nowIso = new Date().toISOString(),
  ): Promise<PersistedStreamTicketRecord | null> {
    const tid = resolveTenantId(tenantId);
    return this.withTransaction(() => {
      const row = this.queryRow<SqliteStreamTicketRow>(
        `SELECT * FROM stream_tickets
         WHERE tenant_id = ? AND ticket_hash = ? AND channel = ?`,
        tid,
        ticketHash,
        channel,
      );

      if (!row) return null;
      if (row.used_at) return null;
      if (Date.parse(row.expires_at) <= Date.parse(nowIso)) return null;
      if (row.resource_id && resourceId && row.resource_id !== resourceId) return null;

      const updated = this.db
        .prepare(
          `UPDATE stream_tickets
           SET used_at = ?
           WHERE tenant_id = ? AND id = ? AND used_at IS NULL`,
        )
        .run(nowIso, tid, row.id);
      if (Number(updated.changes) !== 1) {
        return null;
      }

      return {
        ...mapTicketRow(row),
        usedAt: nowIso,
      };
    });
  }

  // =========================================================================
  // Chat Sessions
  // =========================================================================

  public async listChatSessions(tenantId: string): Promise<PersistedChatSessionRecord[]> {
    const tid = resolveTenantId(tenantId);
    const rows = this.queryRows<SqliteChatRow>(
      `SELECT tenant_id, id, title, provider_id, model_id, messages_json, created_at, updated_at
       FROM chat_sessions
       WHERE tenant_id = ?
       ORDER BY updated_at DESC`,
      tid,
    );
    return rows.map(mapChatRow);
  }

  public async getChatSession(tenantId: string, id: string): Promise<PersistedChatSessionRecord | null> {
    const tid = resolveTenantId(tenantId);
    const row = this.queryRow<SqliteChatRow>(
      `SELECT tenant_id, id, title, provider_id, model_id, messages_json, created_at, updated_at
       FROM chat_sessions
       WHERE tenant_id = ? AND id = ?`,
      tid,
      id,
    );
    return row ? mapChatRow(row) : null;
  }

  public async upsertChatSession(record: PersistedChatSessionRecord): Promise<void> {
    const tid = this.ensureTenantInternal(record.tenantId);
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

  public async deleteChatSession(tenantId: string, id: string): Promise<boolean> {
    const tid = resolveTenantId(tenantId);
    const result = this.db
      .prepare('DELETE FROM chat_sessions WHERE tenant_id = ? AND id = ?')
      .run(tid, id);
    return Number(result.changes) > 0;
  }

  // =========================================================================
  // Encrypted Settings & Quarantine
  // =========================================================================

  public async getSettings(tenantId: string): Promise<PersistedSettingsRecord | null> {
    const tid = resolveTenantId(tenantId);
    const row = this.queryRow<SqliteSettingsRow>(
      `SELECT tenant_id, payload_json, updated_at
       FROM user_settings
       WHERE tenant_id = ?`,
      tid,
    );
    if (!row) return null;
    return {
      tenantId: row.tenant_id,
      payloadJson: row.payload_json,
      updatedAt: row.updated_at,
    };
  }

  public async saveSettings(record: PersistedSettingsRecord): Promise<void> {
    const tid = this.ensureTenantInternal(record.tenantId);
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

  public async quarantineSettings(record: PersistedSettingsQuarantineRecord): Promise<void> {
    const tid = this.ensureTenantInternal(record.tenantId);
    this.db
      .prepare(
        `INSERT INTO settings_quarantine (
           tenant_id, id, reason, raw_payload, version_detected, detected_at, recovered_at
         )
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (tenant_id, id) DO NOTHING`,
      )
      .run(
        tid,
        record.id,
        record.reason,
        record.rawPayload,
        record.versionDetected,
        record.detectedAt,
        record.recoveredAt ?? null,
      );
  }

  public async getQuarantinedSettings(
    tenantId: string,
  ): Promise<PersistedSettingsQuarantineRecord | null> {
    const tid = resolveTenantId(tenantId);
    const row = this.queryRow<SqliteQuarantineRow>(
      `SELECT tenant_id, id, reason, raw_payload, version_detected, detected_at, recovered_at
       FROM settings_quarantine
       WHERE tenant_id = ? AND recovered_at IS NULL
       ORDER BY detected_at DESC
       LIMIT 1`,
      tid,
    );
    if (!row) return null;
    return {
      tenantId: row.tenant_id,
      id: row.id,
      reason: row.reason,
      rawPayload: row.raw_payload,
      versionDetected: Number(row.version_detected),
      detectedAt: row.detected_at,
      ...(row.recovered_at ? { recoveredAt: row.recovered_at } : {}),
    };
  }

  public async markQuarantineRecovered(
    tenantId: string,
    quarantineId: string,
    recoveredAtIso: string,
  ): Promise<boolean> {
    const tid = resolveTenantId(tenantId);
    const res = this.db
      .prepare('UPDATE settings_quarantine SET recovered_at = ? WHERE tenant_id = ? AND id = ?')
      .run(recoveredAtIso, tid, quarantineId);
    return Number(res.changes) > 0;
  }

  // =========================================================================
  // Durable Normalized Workspaces
  // =========================================================================

  private hydrateWorkspaceRow(tid: string, row: SqliteWorkspaceRow): PersistedWorkspaceSnapshot {
    const nodeRows = this.queryRows<{ payload_json: string }>(
      `SELECT payload_json FROM blueprint_nodes
       WHERE tenant_id = ? AND workspace_id = ?
       ORDER BY sort_order ASC`,
      tid,
      row.id,
    );

    const claimRows = this.queryRows<{
      node_id: string;
      user_id: string;
      user_name: string;
      user_color: string;
      claimed_at: number;
      expires_at: number;
      agent_type: AgentType;
      notes: string | null;
    }>(
      `SELECT node_id, user_id, user_name, user_color, claimed_at, expires_at, agent_type, notes
       FROM node_claims
       WHERE tenant_id = ? AND workspace_id = ?`,
      tid,
      row.id,
    );
    const claimMap = new Map(claimRows.map((c) => [c.node_id, c]));

    const nodes: BlueprintNode[] = nodeRows.map((nr) => {
      const parsed = JSON.parse(nr.payload_json) as BlueprintNode;
      const claimRow = claimMap.get(parsed.id);
      if (!claimRow) {
        const { claim: _dropped, ...withoutClaim } = parsed;
        void _dropped;
        return withoutClaim;
      }
      return normalizeNodeRowToBlueprintNode(parsed, {
        userId: claimRow.user_id,
        userName: claimRow.user_name,
        userColor: claimRow.user_color,
        claimedAt: Number(claimRow.claimed_at),
        expiresAt: Number(claimRow.expires_at),
        agentType: claimRow.agent_type,
        ...(claimRow.notes !== null ? { notes: claimRow.notes } : {}),
      });
    });

    const edgeRows = this.queryRows<{
      id: string;
      from_node: string;
      to_node: string;
      role: EdgeRole;
      description: string | null;
    }>(
      `SELECT id, from_node, to_node, role, description FROM blueprint_edges
       WHERE tenant_id = ? AND workspace_id = ?`,
      tid,
      row.id,
    );
    const edges: BlueprintEdge[] = edgeRows.map((er) => ({
      id: er.id,
      from: er.from_node,
      to: er.to_node,
      role: er.role,
      ...(er.description !== null ? { description: er.description } : {}),
    }));

    const roadmapRows = this.queryRows<{
      id: string;
      title: string;
      description: string;
      target_node_ids_json: string;
      completed: number;
      sort_order: number;
    }>(
      `SELECT id, title, description, target_node_ids_json, completed, sort_order
       FROM workspace_roadmap
       WHERE tenant_id = ? AND workspace_id = ?
       ORDER BY sort_order ASC`,
      tid,
      row.id,
    );
    const roadmap: RoadmapMilestone[] = roadmapRows.map((rr) => ({
      id: rr.id,
      title: rr.title,
      description: rr.description,
      targetNodeIds: JSON.parse(rr.target_node_ids_json) as string[],
      completed: Boolean(rr.completed),
      order: Number(rr.sort_order),
    }));

    const collabRows = this.queryRows<{
      user_id: string;
      user_name: string;
      user_color: string;
      status: CollaboratorPresence['status'];
      active_node_id: string | null;
      last_seen: number;
      client_type: CollaboratorPresence['clientType'];
    }>(
      `SELECT user_id, user_name, user_color, status, active_node_id, last_seen, client_type
       FROM workspace_collaborators
       WHERE tenant_id = ? AND workspace_id = ?`,
      tid,
      row.id,
    );
    const collaborators: CollaboratorPresence[] = collabRows.map((cr) => ({
      userId: cr.user_id,
      userName: cr.user_name,
      userColor: cr.user_color,
      status: cr.status,
      ...(cr.active_node_id ? { activeNodeId: cr.active_node_id } : {}),
      lastSeen: Number(cr.last_seen),
      clientType: cr.client_type,
    }));

    const ledgerRows = this.queryRows<{
      seq: number;
      id: string;
      timestamp: number;
      author_json: string;
      type: LedgerEntryType;
      node_id: string | null;
      payload_json: string;
      prev_hash: string;
      integrity_hash: string;
    }>(
      `SELECT seq, id, timestamp, author_json, type, node_id, payload_json, prev_hash, integrity_hash
       FROM workspace_ledger
       WHERE tenant_id = ? AND workspace_id = ?
       ORDER BY seq ASC`,
      tid,
      row.id,
    );
    const ledger: LedgerEntry[] = ledgerRows.map((lr) => ({
      seq: Number(lr.seq),
      id: lr.id,
      timestamp: Number(lr.timestamp),
      author: JSON.parse(lr.author_json) as LedgerEntry['author'],
      type: lr.type,
      ...(lr.node_id ? { nodeId: lr.node_id } : {}),
      payload: JSON.parse(lr.payload_json) as Record<string, unknown>,
      prevHash: lr.prev_hash,
      integrityHash: lr.integrity_hash,
    }));

    const workspace: ArchonWorkspace = {
      id: row.id,
      name: row.name,
      description: row.description,
      rootPath: row.root_path,
      toolchain: row.toolchain,
      budget: JSON.parse(row.budget_json) as ArchonWorkspace['budget'],
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at),
      nodes,
      edges,
      roadmap,
      collaborators,
      ledger,
    };

    const migrated = migrateWorkspaceHashesToV2(workspace, { tenantId: tid });
    return {
      workspace: migrated.workspace,
      version: Number(row.version),
      lastMigrationReport: migrated.report,
    };
  }

  private writeWorkspacePartsInternal(
    tid: string,
    workspace: ArchonWorkspace,
    nextVersion: number,
  ): void {
    this.db
      .prepare(
        `INSERT INTO workspaces (
           tenant_id, id, name, description, root_path, toolchain, budget_json, version, created_at, updated_at
         )
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (tenant_id, id) DO UPDATE SET
           name = excluded.name,
           description = excluded.description,
           root_path = excluded.root_path,
           toolchain = excluded.toolchain,
           budget_json = excluded.budget_json,
           version = excluded.version,
           updated_at = excluded.updated_at`,
      )
      .run(
        tid,
        workspace.id,
        workspace.name,
        workspace.description,
        workspace.rootPath,
        workspace.toolchain,
        JSON.stringify(workspace.budget),
        nextVersion,
        workspace.createdAt,
        workspace.updatedAt,
      );

    this.db
      .prepare('DELETE FROM blueprint_nodes WHERE tenant_id = ? AND workspace_id = ?')
      .run(tid, workspace.id);
    this.db
      .prepare('DELETE FROM node_claims WHERE tenant_id = ? AND workspace_id = ?')
      .run(tid, workspace.id);

    const insertNodeStmt = this.db.prepare(
      `INSERT INTO blueprint_nodes (tenant_id, workspace_id, id, payload_json, sort_order)
       VALUES (?, ?, ?, ?, ?)`,
    );
    const insertClaimStmt = this.db.prepare(
      `INSERT INTO node_claims (
         tenant_id, workspace_id, node_id, user_id, user_name, user_color,
         claimed_at, expires_at, agent_type, notes
       )
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );

    workspace.nodes.forEach((node, idx) => {
      const { claim, ...nodeWithoutClaim } = node;
      insertNodeStmt.run(tid, workspace.id, node.id, JSON.stringify(nodeWithoutClaim), idx);
      if (claim) {
        const expiresAt = claim.expiresAt ?? claim.claimedAt + 1_800_000;
        insertClaimStmt.run(
          tid,
          workspace.id,
          node.id,
          claim.userId,
          claim.userName,
          claim.userColor,
          claim.claimedAt,
          expiresAt,
          claim.agentType,
          claim.notes ?? null,
        );
      }
    });

    this.db
      .prepare('DELETE FROM blueprint_edges WHERE tenant_id = ? AND workspace_id = ?')
      .run(tid, workspace.id);
    const insertEdgeStmt = this.db.prepare(
      `INSERT INTO blueprint_edges (tenant_id, workspace_id, id, from_node, to_node, role, description)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const edge of workspace.edges) {
      insertEdgeStmt.run(tid, workspace.id, edge.id, edge.from, edge.to, edge.role, edge.description ?? null);
    }

    this.db
      .prepare('DELETE FROM workspace_roadmap WHERE tenant_id = ? AND workspace_id = ?')
      .run(tid, workspace.id);
    const insertRoadmapStmt = this.db.prepare(
      `INSERT INTO workspace_roadmap (
         tenant_id, workspace_id, id, title, description, target_node_ids_json, completed, sort_order
       )
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const [idx, m] of workspace.roadmap.entries()) {
      insertRoadmapStmt.run(
        tid,
        workspace.id,
        m.id,
        m.title,
        m.description,
        JSON.stringify(m.targetNodeIds),
        m.completed ? 1 : 0,
        m.order ?? idx,
      );
    }

    this.db
      .prepare('DELETE FROM workspace_collaborators WHERE tenant_id = ? AND workspace_id = ?')
      .run(tid, workspace.id);
    const insertCollabStmt = this.db.prepare(
      `INSERT INTO workspace_collaborators (
         tenant_id, workspace_id, user_id, user_name, user_color, status, active_node_id, last_seen, client_type
       )
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const c of workspace.collaborators) {
      insertCollabStmt.run(
        tid,
        workspace.id,
        c.userId,
        c.userName,
        c.userColor,
        c.status,
        c.activeNodeId ?? null,
        c.lastSeen,
        c.clientType,
      );
    }

    const insertLedgerStmt = this.db.prepare(
      `INSERT INTO workspace_ledger (
         tenant_id, workspace_id, seq, id, timestamp, author_json, type, node_id, payload_json, prev_hash, integrity_hash
       )
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (tenant_id, workspace_id, seq) DO NOTHING`,
    );
    for (const entry of workspace.ledger) {
      insertLedgerStmt.run(
        tid,
        workspace.id,
        entry.seq,
        entry.id,
        entry.timestamp,
        JSON.stringify(entry.author),
        entry.type,
        entry.nodeId ?? null,
        JSON.stringify(entry.payload),
        entry.prevHash,
        entry.integrityHash,
      );
    }
  }

  public async listWorkspaces(tenantId: string): Promise<PersistedWorkspaceSnapshot[]> {
    const tid = resolveTenantId(tenantId);
    const rows = this.queryRows<SqliteWorkspaceRow>(
      'SELECT * FROM workspaces WHERE tenant_id = ? ORDER BY created_at ASC',
      tid,
    );
    return rows.map((row) => this.hydrateWorkspaceRow(tid, row));
  }

  public async getWorkspace(
    tenantId: string,
    workspaceId: string,
  ): Promise<PersistedWorkspaceSnapshot | null> {
    const tid = resolveTenantId(tenantId);
    const row = this.queryRow<SqliteWorkspaceRow>(
      'SELECT * FROM workspaces WHERE tenant_id = ? AND id = ?',
      tid,
      workspaceId,
    );
    return row ? this.hydrateWorkspaceRow(tid, row) : null;
  }

  public async createWorkspace(
    tenantId: string,
    workspace: ArchonWorkspace,
  ): Promise<PersistedWorkspaceSnapshot> {
    const tid = this.ensureTenantInternal(tenantId);
    return this.withTransaction(() => {
      const existing = this.queryRow<{ version: number }>(
        'SELECT version FROM workspaces WHERE tenant_id = ? AND id = ?',
        tid,
        workspace.id,
      );
      if (existing) {
        throw new Error('WORKSPACE_ALREADY_EXISTS');
      }
      this.writeWorkspacePartsInternal(tid, workspace, DEFAULT_WORKSPACE_VERSION_FALLBACK);
      const row = this.queryRow<SqliteWorkspaceRow>(
        'SELECT * FROM workspaces WHERE tenant_id = ? AND id = ?',
        tid,
        workspace.id,
      );
      if (!row) {
        throw new Error('WORKSPACE_CREATION_FAILED');
      }
      return this.hydrateWorkspaceRow(tid, row);
    });
  }

  public async saveWorkspace(
    tenantId: string,
    workspace: ArchonWorkspace,
    expectedVersion?: number,
  ): Promise<PersistedWorkspaceSnapshot> {
    const tid = this.ensureTenantInternal(tenantId);
    return this.withTransaction(() => {
      const existing = this.queryRow<{ version: number }>(
        'SELECT version FROM workspaces WHERE tenant_id = ? AND id = ?',
        tid,
        workspace.id,
      );
      const currentVersion = existing ? Number(existing.version) : 0;
      if (expectedVersion !== undefined && currentVersion !== expectedVersion) {
        throw new Error('WORKSPACE_VERSION_CONFLICT');
      }
      const nextVersion = currentVersion + 1;
      this.writeWorkspacePartsInternal(tid, workspace, nextVersion);
      const row = this.queryRow<SqliteWorkspaceRow>(
        'SELECT * FROM workspaces WHERE tenant_id = ? AND id = ?',
        tid,
        workspace.id,
      );
      if (!row) {
        throw new Error('WORKSPACE_SAVE_FAILED');
      }
      return this.hydrateWorkspaceRow(tid, row);
    });
  }

  public async reconcileExpiredClaims(
    tenantId: string,
    workspaceId?: string,
    nowMs = Date.now(),
  ): Promise<string[]> {
    const tid = resolveTenantId(tenantId);
    return this.withTransaction(() => {
      type ExpiredClaimRow = {
        workspace_id: string;
        node_id: string;
        payload_json: string;
      };
      const rows = workspaceId
        ? this.queryRows<ExpiredClaimRow>(
            `SELECT nc.workspace_id, nc.node_id, bn.payload_json
             FROM node_claims nc
             JOIN blueprint_nodes bn
               ON bn.tenant_id = nc.tenant_id AND bn.workspace_id = nc.workspace_id AND bn.id = nc.node_id
             WHERE nc.tenant_id = ? AND nc.workspace_id = ? AND nc.expires_at <= ?`,
            tid,
            workspaceId,
            nowMs,
          )
        : this.queryRows<ExpiredClaimRow>(
            `SELECT nc.workspace_id, nc.node_id, bn.payload_json
             FROM node_claims nc
             JOIN blueprint_nodes bn
               ON bn.tenant_id = nc.tenant_id AND bn.workspace_id = nc.workspace_id AND bn.id = nc.node_id
             WHERE nc.tenant_id = ? AND nc.expires_at <= ?`,
            tid,
            nowMs,
          );

      const expired: string[] = [];
      const touchedWs = new Set<string>();
      for (const r of rows) {
        expired.push(`${r.workspace_id}:${r.node_id}`);
        touchedWs.add(r.workspace_id);
        const nodeObj = JSON.parse(r.payload_json) as BlueprintNode;
        const resetNode: BlueprintNode = {
          ...nodeObj,
          status: nodeObj.status === 'kernel_verified' ? 'kernel_verified' : 'unproven',
        };
        this.db
          .prepare('UPDATE blueprint_nodes SET payload_json = ? WHERE tenant_id = ? AND workspace_id = ? AND id = ?')
          .run(JSON.stringify(resetNode), tid, r.workspace_id, r.node_id);
        this.db
          .prepare('DELETE FROM node_claims WHERE tenant_id = ? AND workspace_id = ? AND node_id = ?')
          .run(tid, r.workspace_id, r.node_id);
      }

      for (const wsId of touchedWs) {
        this.db
          .prepare('UPDATE workspaces SET updated_at = ?, version = version + 1 WHERE tenant_id = ? AND id = ?')
          .run(nowMs, tid, wsId);
      }
      return expired;
    });
  }

  public async appendWorkspaceLedgerEntry(
    tenantId: string,
    workspaceId: string,
    entry: LedgerEntry,
  ): Promise<LedgerEntry> {
    const tid = resolveTenantId(tenantId);
    return this.withTransaction(() => {
      const ws = this.db
        .prepare('SELECT id FROM workspaces WHERE tenant_id = ? AND id = ?')
        .get(tid, workspaceId) as { id: string } | undefined;
      if (!ws) {
        throw new Error('WORKSPACE_NOT_FOUND');
      }
      this.db
        .prepare(
          `INSERT INTO workspace_ledger (
             tenant_id, workspace_id, seq, id, timestamp, author_json, type, node_id, payload_json, prev_hash, integrity_hash
           )
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          tid,
          workspaceId,
          entry.seq,
          entry.id,
          entry.timestamp,
          JSON.stringify(entry.author),
          entry.type,
          entry.nodeId ?? null,
          JSON.stringify(entry.payload),
          entry.prevHash,
          entry.integrityHash,
        );
      this.db
        .prepare('UPDATE workspaces SET updated_at = ?, version = version + 1 WHERE tenant_id = ? AND id = ?')
        .run(entry.timestamp, tid, workspaceId);
      return entry;
    });
  }

  // =========================================================================
  // Collab Snapshots
  // =========================================================================

  public async getCollabSnapshot(
    tenantId: string,
    workspaceKey: string,
    docId: string,
  ): Promise<PersistedCollabSnapshot | null> {
    const tid = resolveTenantId(tenantId);
    const row = this.queryRow<SqliteCollabRow>(
      `SELECT tenant_id, workspace_key, doc_id, content, ydoc_state_base64, version, updated_at
       FROM collab_snapshots
       WHERE tenant_id = ? AND workspace_key = ? AND doc_id = ?`,
      tid,
      workspaceKey,
      docId,
    );
    if (!row) return null;
    return {
      tenantId: row.tenant_id,
      workspaceKey: row.workspace_key,
      docId: row.doc_id,
      content: row.content,
      ...(row.ydoc_state_base64 ? { ydocStateBase64: row.ydoc_state_base64 } : {}),
      version: Number(row.version),
      updatedAt: Number(row.updated_at),
    };
  }

  public async upsertCollabSnapshot(snapshot: PersistedCollabSnapshot): Promise<void> {
    const tid = this.ensureTenantInternal(snapshot.tenantId);
    this.db
      .prepare(
        `INSERT INTO collab_snapshots (
           tenant_id, workspace_key, doc_id, content, ydoc_state_base64, version, updated_at
         )
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (tenant_id, workspace_key, doc_id) DO UPDATE SET
           content = excluded.content,
           ydoc_state_base64 = excluded.ydoc_state_base64,
           version = excluded.version,
           updated_at = excluded.updated_at`,
      )
      .run(
        tid,
        snapshot.workspaceKey,
        snapshot.docId,
        snapshot.content,
        snapshot.ydocStateBase64 ?? null,
        snapshot.version,
        snapshot.updatedAt,
      );
  }

  public async healthcheck(): Promise<PersistenceHealth> {
    const started = Date.now();
    const row = this.db.prepare('SELECT COUNT(*) AS cnt FROM tenants').get() as { cnt?: number } | undefined;
    return {
      dialect: 'sqlite',
      ok: !this.closed && this.migrated,
      latencyMs: Date.now() - started,
      tenantCount: Number(row?.cnt ?? 0),
      migrationsApplied: this.migrated ? 2 : 0,
    };
  }

  public async close(): Promise<void> {
    if (!this.closed) {
      this.closed = true;
      this.db.close();
    }
  }
}
