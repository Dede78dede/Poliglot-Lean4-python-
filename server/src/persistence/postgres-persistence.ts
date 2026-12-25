/**
 * PostgreSQL Multi-Tenant Persistence Adapter (RLS + Parameterized Queries)
 *
 * Uses `$1..$n` positional query parameters exclusively and wraps every
 * tenant-scoped operation inside a transaction that binds `app.tenant_id`
 * locally via `SELECT set_config('app.tenant_id', $1, true)` to enforce
 * PostgreSQL Row-Level Security (RLS) policies in cloud multi-tenant deployments.
 *
 * Row types/mappers live in `./postgres-mappers`; workspace DAO lives in `./postgres-workspace-dao`.
 */

import fs from 'node:fs';
import type { AppRole } from '../../../shared/auth/roles';
import type { ArchonWorkspace, LedgerEntry } from '../../../shared/types/blueprint';
import {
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
  listMigrationFiles,
  loadRlsMigrationSql,
  mapPgChat,
  mapPgTicket,
  mapPgToken,
  mapPgUser,
  type PgChatRow,
  type PgClientLike,
  type PgCollabRow,
  type PgPoolLike,
  type PgQuarantineRow,
  type PgQueryExecutor,
  type PgQueryResult,
  type PgSettingsRow,
  type PgStreamTicketRow,
  type PgTokenRow,
  type PgUserRow,
} from './postgres-mappers';
import {
  appendPgWorkspaceLedgerEntryInTx,
  createPgWorkspaceInTx,
  getPgWorkspaceInTx,
  listPgWorkspacesInTx,
  reconcilePgExpiredClaimsInTx,
  savePgWorkspaceInTx,
} from './postgres-workspace-dao';

export {
  listMigrationFiles,
  loadRlsMigrationSql,
  type PgClientLike,
  type PgPoolLike,
  type PgQueryExecutor,
  type PgQueryResult,
};

export class PostgresPersistenceStore implements PersistenceStore {
  public readonly dialect: PersistenceDialect = 'postgres';
  private readonly pool: PgPoolLike;
  private appliedMigrationsCount = 0;

  constructor(pool: PgPoolLike) {
    this.pool = pool;
  }

  public async migrate(): Promise<void> {
    const files = listMigrationFiles();
    for (const filePath of files) {
      const sql = fs.readFileSync(filePath, 'utf-8');
      await this.pool.query(sql);
    }
    this.appliedMigrationsCount = files.length;
  }

  public async applyMigrations(): Promise<void> {
    await this.migrate();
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

  // Users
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
      try {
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
      } catch (err: unknown) {
        if (
          err instanceof Error &&
          (/duplicate key value violates unique constraint/i.test(err.message) ||
            err.message === 'USERNAME_ALREADY_EXISTS')
        ) {
          throw new Error('USERNAME_ALREADY_EXISTS', { cause: err });
        }
        throw err;
      }
    });
  }

  public async deleteUser(tenantId: string, userId: string): Promise<boolean> {
    return this.withTenantTransaction(tenantId, async (tx, tid) => {
      const res = await tx.query('DELETE FROM users WHERE tenant_id = $1 AND id = $2', [tid, userId]);
      return Number(res.rowCount ?? 0) > 0;
    });
  }

  // Tokens
  public async listTokens(tenantId: string, userId?: string): Promise<PersistedTokenRecord[]> {
    return this.withTenantTransaction(tenantId, async (tx, tid) => {
      const res = userId
        ? await tx.query<PgTokenRow>(
            'SELECT * FROM tokens WHERE tenant_id = $1 AND user_id = $2 ORDER BY created_at DESC',
            [tid, userId],
          )
        : await tx.query<PgTokenRow>(
            'SELECT * FROM tokens WHERE tenant_id = $1 ORDER BY created_at DESC',
            [tid],
          );
      return res.rows.map(mapPgToken);
    });
  }

  public async getTokenById(tenantId: string, tokenId: string): Promise<PersistedTokenRecord | null> {
    return this.withTenantTransaction(tenantId, async (tx, tid) => {
      const res = await tx.query<PgTokenRow>(
        'SELECT * FROM tokens WHERE tenant_id = $1 AND id = $2',
        [tid, tokenId],
      );
      return res.rows[0] ? mapPgToken(res.rows[0]) : null;
    });
  }

  public async getTokenByHash(tenantId: string, tokenHash: string): Promise<PersistedTokenRecord | null> {
    return this.withTenantTransaction(tenantId, async (tx, tid) => {
      const res = await tx.query<PgTokenRow>(
        'SELECT * FROM tokens WHERE tenant_id = $1 AND token_hash = $2',
        [tid, tokenHash],
      );
      return res.rows[0] ? mapPgToken(res.rows[0]) : null;
    });
  }

  public async upsertToken(record: PersistedTokenRecord): Promise<void> {
    await this.ensureTenant(record.tenantId);
    await this.withTenantTransaction(record.tenantId, async (tx, tid) => {
      await tx.query(
        `INSERT INTO tokens (
           tenant_id, id, name, token_hash, user_id, role, base_role, auth_type,
           created_at, expires_at, revoked_at, last_used_at
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
         ON CONFLICT (tenant_id, id) DO UPDATE SET
           name = EXCLUDED.name,
           token_hash = EXCLUDED.token_hash,
           user_id = EXCLUDED.user_id,
           role = EXCLUDED.role,
           base_role = EXCLUDED.base_role,
           auth_type = EXCLUDED.auth_type,
           expires_at = EXCLUDED.expires_at,
           revoked_at = EXCLUDED.revoked_at,
           last_used_at = EXCLUDED.last_used_at`,
        [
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
        ],
      );
    });
  }

  public async updateTokenRole(tenantId: string, tokenId: string, nextRole: AppRole): Promise<boolean> {
    return this.withTenantTransaction(tenantId, async (tx, tid) => {
      const res = await tx.query(
        'UPDATE tokens SET role = $1 WHERE tenant_id = $2 AND id = $3 AND revoked_at IS NULL',
        [nextRole, tid, tokenId],
      );
      return Number(res.rowCount ?? 0) > 0;
    });
  }

  public async revokeToken(tenantId: string, tokenId: string, revokedAtIso: string): Promise<boolean> {
    return this.withTenantTransaction(tenantId, async (tx, tid) => {
      const res = await tx.query(
        'UPDATE tokens SET revoked_at = COALESCE(revoked_at, $1) WHERE tenant_id = $2 AND id = $3',
        [revokedAtIso, tid, tokenId],
      );
      return Number(res.rowCount ?? 0) > 0;
    });
  }

  public async revokeTokensForUser(tenantId: string, userId: string, revokedAtIso: string): Promise<number> {
    return this.withTenantTransaction(tenantId, async (tx, tid) => {
      const res = await tx.query(
        'UPDATE tokens SET revoked_at = $1 WHERE tenant_id = $2 AND user_id = $3 AND revoked_at IS NULL',
        [revokedAtIso, tid, userId],
      );
      return Number(res.rowCount ?? 0);
    });
  }

  public async rotateToken(
    tenantId: string,
    oldTokenId: string,
    replacement: PersistedTokenRecord,
    revokedAtIso: string,
  ): Promise<boolean> {
    await this.ensureTenant(tenantId);
    return this.withTenantTransaction(tenantId, async (tx, tid) => {
      const revoked = await tx.query(
        'UPDATE tokens SET revoked_at = COALESCE(revoked_at, $1) WHERE tenant_id = $2 AND id = $3',
        [revokedAtIso, tid, oldTokenId],
      );
      if (Number(revoked.rowCount ?? 0) === 0) return false;
      await tx.query(
        `INSERT INTO tokens (
           tenant_id, id, name, token_hash, user_id, role, base_role, auth_type,
           created_at, expires_at, revoked_at, last_used_at
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
        [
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
        ],
      );
      return true;
    });
  }

  // Single-use stream/WS tickets
  public async createStreamTicket(record: PersistedStreamTicketRecord): Promise<void> {
    await this.ensureTenant(record.tenantId);
    await this.withTenantTransaction(record.tenantId, async (tx, tid) => {
      await tx.query(
        `INSERT INTO stream_tickets (
           tenant_id, id, ticket_hash, channel, resource_id, user_id,
           role, base_role, expires_at, created_at, used_at
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [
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
        ],
      );
    });
  }

  public async consumeStreamTicket(
    tenantId: string,
    ticketHash: string,
    channel: StreamTicketChannel,
    resourceId?: string,
    nowIso = new Date().toISOString(),
  ): Promise<PersistedStreamTicketRecord | null> {
    return this.withTenantTransaction(tenantId, async (tx, tid) => {
      const sel = await tx.query<PgStreamTicketRow>(
        `SELECT * FROM stream_tickets
         WHERE tenant_id = $1 AND ticket_hash = $2 AND channel = $3
         FOR UPDATE`,
        [tid, ticketHash, channel],
      );
      const row = sel.rows[0];
      if (!row || row.used_at) return null;
      if (Date.parse(row.expires_at) <= Date.parse(nowIso)) return null;
      if (row.resource_id && resourceId && row.resource_id !== resourceId) return null;

      const upd = await tx.query(
        `UPDATE stream_tickets
         SET used_at = $1
         WHERE tenant_id = $2 AND id = $3 AND used_at IS NULL`,
        [nowIso, tid, row.id],
      );
      if (Number(upd.rowCount ?? 0) !== 1) return null;
      return { ...mapPgTicket(row), usedAt: nowIso };
    });
  }

  // Chat Sessions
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

  // Encrypted Settings & Quarantine
  public async getSettings(tenantId: string): Promise<PersistedSettingsRecord | null> {
    return this.withTenantTransaction(tenantId, async (tx, tid) => {
      const res = await tx.query<PgSettingsRow>(
        'SELECT tenant_id, payload_json, updated_at FROM user_settings WHERE tenant_id = $1',
        [tid],
      );
      const row = res.rows[0];
      if (!row) return null;
      return { tenantId: row.tenant_id, payloadJson: row.payload_json, updatedAt: row.updated_at };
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

  public async quarantineSettings(record: PersistedSettingsQuarantineRecord): Promise<void> {
    await this.ensureTenant(record.tenantId);
    await this.withTenantTransaction(record.tenantId, async (tx, tid) => {
      await tx.query(
        `INSERT INTO settings_quarantine (
           tenant_id, id, reason, raw_payload, version_detected, detected_at, recovered_at
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (tenant_id, id) DO NOTHING`,
        [
          tid,
          record.id,
          record.reason,
          record.rawPayload,
          record.versionDetected,
          record.detectedAt,
          record.recoveredAt ?? null,
        ],
      );
    });
  }

  public async getQuarantinedSettings(
    tenantId: string,
  ): Promise<PersistedSettingsQuarantineRecord | null> {
    return this.withTenantTransaction(tenantId, async (tx, tid) => {
      const res = await tx.query<PgQuarantineRow>(
        `SELECT tenant_id, id, reason, raw_payload, version_detected, detected_at, recovered_at
         FROM settings_quarantine
         WHERE tenant_id = $1 AND recovered_at IS NULL
         ORDER BY detected_at DESC
         LIMIT 1`,
        [tid],
      );
      const row = res.rows[0];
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
    });
  }

  public async markQuarantineRecovered(
    tenantId: string,
    quarantineId: string,
    recoveredAtIso: string,
  ): Promise<boolean> {
    return this.withTenantTransaction(tenantId, async (tx, tid) => {
      const res = await tx.query(
        'UPDATE settings_quarantine SET recovered_at = $1 WHERE tenant_id = $2 AND id = $3',
        [recoveredAtIso, tid, quarantineId],
      );
      return Number(res.rowCount ?? 0) > 0;
    });
  }

  // Durable Workspaces (all executed strictly inside withTenantTransaction for RLS)
  public async listWorkspaces(tenantId: string): Promise<PersistedWorkspaceSnapshot[]> {
    return this.withTenantTransaction(tenantId, (tx, tid) => listPgWorkspacesInTx(tx, tid));
  }

  public async getWorkspace(
    tenantId: string,
    workspaceId: string,
  ): Promise<PersistedWorkspaceSnapshot | null> {
    return this.withTenantTransaction(tenantId, (tx, tid) => getPgWorkspaceInTx(tx, tid, workspaceId));
  }

  public async createWorkspace(
    tenantId: string,
    workspace: ArchonWorkspace,
  ): Promise<PersistedWorkspaceSnapshot> {
    await this.ensureTenant(tenantId);
    return this.withTenantTransaction(tenantId, (tx, tid) => createPgWorkspaceInTx(tx, tid, workspace));
  }

  public async saveWorkspace(
    tenantId: string,
    workspace: ArchonWorkspace,
    expectedVersion?: number,
  ): Promise<PersistedWorkspaceSnapshot> {
    await this.ensureTenant(tenantId);
    return this.withTenantTransaction(tenantId, (tx, tid) =>
      savePgWorkspaceInTx(tx, tid, workspace, expectedVersion),
    );
  }

  public async reconcileExpiredClaims(
    tenantId: string,
    workspaceId?: string,
    nowMs = Date.now(),
  ): Promise<string[]> {
    return this.withTenantTransaction(tenantId, (tx, tid) =>
      reconcilePgExpiredClaimsInTx(tx, tid, workspaceId, nowMs),
    );
  }

  public async appendWorkspaceLedgerEntry(
    tenantId: string,
    workspaceId: string,
    entry: LedgerEntry,
  ): Promise<LedgerEntry> {
    return this.withTenantTransaction(tenantId, (tx, tid) =>
      appendPgWorkspaceLedgerEntryInTx(tx, tid, workspaceId, entry),
    );
  }

  // Collab Snapshots
  public async getCollabSnapshot(
    tenantId: string,
    workspaceKey: string,
    docId: string,
  ): Promise<PersistedCollabSnapshot | null> {
    return this.withTenantTransaction(tenantId, async (tx, tid) => {
      const res = await tx.query<PgCollabRow>(
        `SELECT tenant_id, workspace_key, doc_id, content, ydoc_state_base64, version, updated_at
         FROM collab_snapshots
         WHERE tenant_id = $1 AND workspace_key = $2 AND doc_id = $3`,
        [tid, workspaceKey, docId],
      );
      const row = res.rows[0];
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
    });
  }

  public async upsertCollabSnapshot(snapshot: PersistedCollabSnapshot): Promise<void> {
    await this.ensureTenant(snapshot.tenantId);
    await this.withTenantTransaction(snapshot.tenantId, async (tx, tid) => {
      await tx.query(
        `INSERT INTO collab_snapshots (
           tenant_id, workspace_key, doc_id, content, ydoc_state_base64, version, updated_at
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (tenant_id, workspace_key, doc_id) DO UPDATE SET
           content = EXCLUDED.content,
           ydoc_state_base64 = EXCLUDED.ydoc_state_base64,
           version = EXCLUDED.version,
           updated_at = EXCLUDED.updated_at`,
        [
          tid,
          snapshot.workspaceKey,
          snapshot.docId,
          snapshot.content,
          snapshot.ydocStateBase64 ?? null,
          snapshot.version,
          snapshot.updatedAt,
        ],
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
      migrationsApplied: this.appliedMigrationsCount,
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
