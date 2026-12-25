/**
 * Self-Hosted SQLite Multi-Tenant Persistence Adapter (Node 22 Built-in `node:sqlite`)
 *
 * Zero external native addons required. Enables WAL mode, strict foreign keys,
 * transactional writes (`BEGIN IMMEDIATE` / `COMMIT` / `ROLLBACK`),
 * parameterized queries (`?`), and strict tenant scoping (`WHERE tenant_id = ?`).
 *
 * Schema/mappers live in `./sqlite-schema`; normalized workspace DAO lives in `./sqlite-workspace-dao`.
 */

import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync as SqliteDatabaseSync, SQLInputValue } from 'node:sqlite';
import type { AppRole } from '../../../shared/auth/roles';
import type { ArchonWorkspace, LedgerEntry } from '../../../shared/types/blueprint';
import {
  DEFAULT_TENANT_ID,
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
import {
  SQLITE_SCHEMA_DDL,
  mapChatRow,
  mapTicketRow,
  mapTokenRow,
  mapUserRow,
  openSqliteDatabase,
  type SqliteChatRow,
  type SqliteCollabRow,
  type SqliteQuarantineRow,
  type SqliteSettingsRow,
  type SqliteStreamTicketRow,
  type SqliteTokenRow,
  type SqliteUserRow,
} from './sqlite-schema';
import {
  appendSqliteWorkspaceLedgerEntry,
  createSqliteWorkspace,
  getSqliteWorkspace,
  listSqliteWorkspaces,
  reconcileSqliteExpiredClaims,
  saveSqliteWorkspace,
  type SqliteDbContext,
} from './sqlite-workspace-dao';

export class SqlitePersistenceStore implements PersistenceStore {
  public readonly dialect: PersistenceDialect = 'sqlite';
  public readonly dbPath: string;
  private readonly db: SqliteDatabaseSync;
  private readonly ctx: SqliteDbContext;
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
    this.ctx = {
      db: this.db,
      queryRow: <T>(sql: string, ...params: readonly SQLInputValue[]) => this.queryRow<T>(sql, ...params),
      queryRows: <T>(sql: string, ...params: readonly SQLInputValue[]) => this.queryRows<T>(sql, ...params),
      withTransaction: <T>(fn: () => T) => this.withTransaction(fn),
      ensureTenantInternal: (tenantId: string, name?: string) => this.ensureTenantInternal(tenantId, name),
    };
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

  // Users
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
    const result = this.db.prepare('DELETE FROM users WHERE tenant_id = ? AND id = ?').run(tid, userId);
    return Number(result.changes) > 0;
  }

  // Tokens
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

  // Single-use stream/WS tickets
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
      if (!row || row.used_at) return null;
      if (Date.parse(row.expires_at) <= Date.parse(nowIso)) return null;
      if (row.resource_id && resourceId && row.resource_id !== resourceId) return null;

      const updated = this.db
        .prepare(
          `UPDATE stream_tickets
           SET used_at = ?
           WHERE tenant_id = ? AND id = ? AND used_at IS NULL`,
        )
        .run(nowIso, tid, row.id);
      if (Number(updated.changes) !== 1) return null;

      return { ...mapTicketRow(row), usedAt: nowIso };
    });
  }

  // Chat Sessions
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

  // Encrypted Settings & Quarantine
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

  // Durable Normalized Workspaces (delegated to sqlite-workspace-dao.ts)
  public async listWorkspaces(tenantId: string): Promise<PersistedWorkspaceSnapshot[]> {
    return listSqliteWorkspaces(this.ctx, tenantId);
  }

  public async getWorkspace(tenantId: string, workspaceId: string): Promise<PersistedWorkspaceSnapshot | null> {
    return getSqliteWorkspace(this.ctx, tenantId, workspaceId);
  }

  public async createWorkspace(tenantId: string, workspace: ArchonWorkspace): Promise<PersistedWorkspaceSnapshot> {
    return createSqliteWorkspace(this.ctx, tenantId, workspace);
  }

  public async saveWorkspace(
    tenantId: string,
    workspace: ArchonWorkspace,
    expectedVersion?: number,
  ): Promise<PersistedWorkspaceSnapshot> {
    return saveSqliteWorkspace(this.ctx, tenantId, workspace, expectedVersion);
  }

  public async reconcileExpiredClaims(tenantId: string, workspaceId?: string, nowMs = Date.now()): Promise<string[]> {
    return reconcileSqliteExpiredClaims(this.ctx, tenantId, workspaceId, nowMs);
  }

  public async appendWorkspaceLedgerEntry(
    tenantId: string,
    workspaceId: string,
    entry: LedgerEntry,
  ): Promise<LedgerEntry> {
    return appendSqliteWorkspaceLedgerEntry(this.ctx, tenantId, workspaceId, entry);
  }

  // Collab Snapshots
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
