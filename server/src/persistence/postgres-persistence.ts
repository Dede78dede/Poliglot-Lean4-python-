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

interface PgTokenRow {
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

interface PgStreamTicketRow {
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

interface PgQuarantineRow {
  tenant_id: string;
  id: string;
  reason: string;
  raw_payload: string;
  version_detected: number | string;
  detected_at: string;
  recovered_at: string | null;
}

interface PgWorkspaceRow {
  tenant_id: string;
  id: string;
  name: string;
  description: string;
  root_path: string;
  toolchain: string;
  budget_json: string;
  version: number | string;
  created_at: number | string;
  updated_at: number | string;
}

interface PgCollabRow {
  tenant_id: string;
  workspace_key: string;
  doc_id: string;
  content: string;
  ydoc_state_base64: string | null;
  version: number | string;
  updated_at: number | string;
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

function mapPgToken(row: PgTokenRow): PersistedTokenRecord {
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

function mapPgTicket(row: PgStreamTicketRow): PersistedStreamTicketRecord {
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

function __dirname_fallback(): string {
  try {
    return path.dirname(new URL(import.meta.url).pathname);
  } catch {
    return path.resolve(process.cwd(), 'server/src/persistence');
  }
}

export function listMigrationFiles(): string[] {
  const localDir = path.resolve(__dirname_fallback(), 'migrations');
  const fallbackDir = path.resolve(process.cwd(), 'server/src/persistence/migrations');
  const dir = fs.existsSync(localDir) ? localDir : fallbackDir;
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort()
    .map((f) => path.join(dir, f));
}

export function loadRlsMigrationSql(): string {
  const files = listMigrationFiles();
  return files.map((filePath) => fs.readFileSync(filePath, 'utf-8')).join('\n\n');
}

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

  // =========================================================================
  // Users
  // =========================================================================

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

  // =========================================================================
  // Tokens
  // =========================================================================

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
      if (Number(revoked.rowCount ?? 0) === 0) {
        return false;
      }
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

  // =========================================================================
  // Single-use stream/WS tickets
  // =========================================================================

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
      if (!row) return null;
      if (row.used_at) return null;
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

  // =========================================================================
  // Chat Sessions
  // =========================================================================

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

  // =========================================================================
  // Encrypted Settings & Quarantine
  // =========================================================================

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

  // =========================================================================
  // Durable Workspaces
  // =========================================================================

  private async hydrateWorkspace(
    tx: PgQueryExecutor,
    tid: string,
    row: PgWorkspaceRow,
  ): Promise<PersistedWorkspaceSnapshot> {
    const nodeRes = await tx.query<{ payload_json: string }>(
      `SELECT payload_json FROM blueprint_nodes
       WHERE tenant_id = $1 AND workspace_id = $2
       ORDER BY sort_order ASC`,
      [tid, row.id],
    );
    const claimRes = await tx.query<{
      node_id: string;
      user_id: string;
      user_name: string;
      user_color: string;
      claimed_at: number | string;
      expires_at: number | string;
      agent_type: AgentType;
      notes: string | null;
    }>(
      `SELECT node_id, user_id, user_name, user_color, claimed_at, expires_at, agent_type, notes
       FROM node_claims
       WHERE tenant_id = $1 AND workspace_id = $2`,
      [tid, row.id],
    );
    const claimMap = new Map(claimRes.rows.map((c) => [c.node_id, c]));

    const nodes: BlueprintNode[] = nodeRes.rows.map((nr) => {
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

    const edgeRes = await tx.query<{
      id: string;
      from_node: string;
      to_node: string;
      role: EdgeRole;
      description: string | null;
    }>(
      `SELECT id, from_node, to_node, role, description FROM blueprint_edges
       WHERE tenant_id = $1 AND workspace_id = $2`,
      [tid, row.id],
    );
    const edges: BlueprintEdge[] = edgeRes.rows.map((er) => ({
      id: er.id,
      from: er.from_node,
      to: er.to_node,
      role: er.role,
      ...(er.description !== null ? { description: er.description } : {}),
    }));

    const roadmapRes = await tx.query<{
      id: string;
      title: string;
      description: string;
      target_node_ids_json: string;
      completed: boolean;
      sort_order: number | string;
    }>(
      `SELECT id, title, description, target_node_ids_json, completed, sort_order
       FROM workspace_roadmap
       WHERE tenant_id = $1 AND workspace_id = $2
       ORDER BY sort_order ASC`,
      [tid, row.id],
    );
    const roadmap: RoadmapMilestone[] = roadmapRes.rows.map((rr) => ({
      id: rr.id,
      title: rr.title,
      description: rr.description,
      targetNodeIds: JSON.parse(rr.target_node_ids_json) as string[],
      completed: Boolean(rr.completed),
      order: Number(rr.sort_order),
    }));

    const collabRes = await tx.query<{
      user_id: string;
      user_name: string;
      user_color: string;
      status: CollaboratorPresence['status'];
      active_node_id: string | null;
      last_seen: number | string;
      client_type: CollaboratorPresence['clientType'];
    }>(
      `SELECT user_id, user_name, user_color, status, active_node_id, last_seen, client_type
       FROM workspace_collaborators
       WHERE tenant_id = $1 AND workspace_id = $2`,
      [tid, row.id],
    );
    const collaborators: CollaboratorPresence[] = collabRes.rows.map((cr) => ({
      userId: cr.user_id,
      userName: cr.user_name,
      userColor: cr.user_color,
      status: cr.status,
      ...(cr.active_node_id ? { activeNodeId: cr.active_node_id } : {}),
      lastSeen: Number(cr.last_seen),
      clientType: cr.client_type,
    }));

    const ledgerRes = await tx.query<{
      seq: number | string;
      id: string;
      timestamp: number | string;
      author_json: string;
      type: LedgerEntryType;
      node_id: string | null;
      payload_json: string;
      prev_hash: string;
      integrity_hash: string;
    }>(
      `SELECT seq, id, timestamp, author_json, type, node_id, payload_json, prev_hash, integrity_hash
       FROM workspace_ledger
       WHERE tenant_id = $1 AND workspace_id = $2
       ORDER BY seq ASC`,
      [tid, row.id],
    );
    const ledger: LedgerEntry[] = ledgerRes.rows.map((lr) => ({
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

    const hydrated: ArchonWorkspace = {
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
    const migrated = migrateWorkspaceHashesToV2(hydrated, { tenantId: tid });
    return {
      workspace: migrated.workspace,
      version: Number(row.version),
      lastMigrationReport: migrated.report,
    };
  }

  private async writeWorkspaceParts(
    tx: PgQueryExecutor,
    tid: string,
    workspace: ArchonWorkspace,
    nextVersion: number,
  ): Promise<void> {
    await tx.query(
      `INSERT INTO workspaces (
         tenant_id, id, name, description, root_path, toolchain, budget_json, version, created_at, updated_at
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       ON CONFLICT (tenant_id, id) DO UPDATE SET
         name = EXCLUDED.name,
         description = EXCLUDED.description,
         root_path = EXCLUDED.root_path,
         toolchain = EXCLUDED.toolchain,
         budget_json = EXCLUDED.budget_json,
         version = EXCLUDED.version,
         updated_at = EXCLUDED.updated_at`,
      [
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
      ],
    );

    await tx.query('DELETE FROM blueprint_nodes WHERE tenant_id = $1 AND workspace_id = $2', [tid, workspace.id]);
    await tx.query('DELETE FROM node_claims WHERE tenant_id = $1 AND workspace_id = $2', [tid, workspace.id]);

    for (let idx = 0; idx < workspace.nodes.length; idx++) {
      const node = workspace.nodes[idx]!;
      const { claim, ...nodeWithoutClaim } = node;
      await tx.query(
        `INSERT INTO blueprint_nodes (tenant_id, workspace_id, id, payload_json, sort_order)
         VALUES ($1, $2, $3, $4, $5)`,
        [tid, workspace.id, node.id, JSON.stringify(nodeWithoutClaim), idx],
      );
      if (claim) {
        const expiresAt = claim.expiresAt ?? claim.claimedAt + 1_800_000;
        await tx.query(
          `INSERT INTO node_claims (
             tenant_id, workspace_id, node_id, user_id, user_name, user_color,
             claimed_at, expires_at, agent_type, notes
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
          [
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
          ],
        );
      }
    }

    await tx.query('DELETE FROM blueprint_edges WHERE tenant_id = $1 AND workspace_id = $2', [tid, workspace.id]);
    for (const edge of workspace.edges) {
      await tx.query(
        `INSERT INTO blueprint_edges (tenant_id, workspace_id, id, from_node, to_node, role, description)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [tid, workspace.id, edge.id, edge.from, edge.to, edge.role, edge.description ?? null],
      );
    }

    await tx.query('DELETE FROM workspace_roadmap WHERE tenant_id = $1 AND workspace_id = $2', [tid, workspace.id]);
    for (const [idx, m] of workspace.roadmap.entries()) {
      await tx.query(
        `INSERT INTO workspace_roadmap (
           tenant_id, workspace_id, id, title, description, target_node_ids_json, completed, sort_order
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [
          tid,
          workspace.id,
          m.id,
          m.title,
          m.description,
          JSON.stringify(m.targetNodeIds),
          Boolean(m.completed),
          m.order ?? idx,
        ],
      );
    }

    await tx.query('DELETE FROM workspace_collaborators WHERE tenant_id = $1 AND workspace_id = $2', [tid, workspace.id]);
    for (const c of workspace.collaborators) {
      await tx.query(
        `INSERT INTO workspace_collaborators (
           tenant_id, workspace_id, user_id, user_name, user_color, status, active_node_id, last_seen, client_type
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          tid,
          workspace.id,
          c.userId,
          c.userName,
          c.userColor,
          c.status,
          c.activeNodeId ?? null,
          c.lastSeen,
          c.clientType,
        ],
      );
    }

    for (const entry of workspace.ledger) {
      await tx.query(
        `INSERT INTO workspace_ledger (
           tenant_id, workspace_id, seq, id, timestamp, author_json, type, node_id, payload_json, prev_hash, integrity_hash
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
         ON CONFLICT (tenant_id, workspace_id, seq) DO NOTHING`,
        [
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
        ],
      );
    }
  }

  public async listWorkspaces(tenantId: string): Promise<PersistedWorkspaceSnapshot[]> {
    return this.withTenantTransaction(tenantId, async (tx, tid) => {
      const res = await tx.query<PgWorkspaceRow>(
        'SELECT * FROM workspaces WHERE tenant_id = $1 ORDER BY created_at ASC',
        [tid],
      );
      const out: PersistedWorkspaceSnapshot[] = [];
      for (const row of res.rows) {
        out.push(await this.hydrateWorkspace(tx, tid, row));
      }
      return out;
    });
  }

  public async getWorkspace(
    tenantId: string,
    workspaceId: string,
  ): Promise<PersistedWorkspaceSnapshot | null> {
    return this.withTenantTransaction(tenantId, async (tx, tid) => {
      const res = await tx.query<PgWorkspaceRow>(
        'SELECT * FROM workspaces WHERE tenant_id = $1 AND id = $2',
        [tid, workspaceId],
      );
      const row = res.rows[0];
      return row ? this.hydrateWorkspace(tx, tid, row) : null;
    });
  }

  public async createWorkspace(
    tenantId: string,
    workspace: ArchonWorkspace,
  ): Promise<PersistedWorkspaceSnapshot> {
    await this.ensureTenant(tenantId);
    return this.withTenantTransaction(tenantId, async (tx, tid) => {
      const check = await tx.query<{ version: number | string }>(
        'SELECT version FROM workspaces WHERE tenant_id = $1 AND id = $2',
        [tid, workspace.id],
      );
      if (check.rows[0]) {
        throw new Error('WORKSPACE_ALREADY_EXISTS');
      }
      await this.writeWorkspaceParts(tx, tid, workspace, DEFAULT_WORKSPACE_VERSION_FALLBACK);
      const saved = await tx.query<PgWorkspaceRow>(
        'SELECT * FROM workspaces WHERE tenant_id = $1 AND id = $2',
        [tid, workspace.id],
      );
      if (saved.rows[0]) {
        return this.hydrateWorkspace(tx, tid, saved.rows[0]);
      }
      return { workspace, version: DEFAULT_WORKSPACE_VERSION_FALLBACK };
    });
  }

  public async saveWorkspace(
    tenantId: string,
    workspace: ArchonWorkspace,
    expectedVersion?: number,
  ): Promise<PersistedWorkspaceSnapshot> {
    await this.ensureTenant(tenantId);
    return this.withTenantTransaction(tenantId, async (tx, tid) => {
      const existing = await tx.query<{ version: number | string }>(
        'SELECT version FROM workspaces WHERE tenant_id = $1 AND id = $2 FOR UPDATE',
        [tid, workspace.id],
      );
      const currentVersion = existing.rows[0] ? Number(existing.rows[0].version) : 0;
      if (expectedVersion !== undefined && currentVersion !== expectedVersion) {
        throw new Error('WORKSPACE_VERSION_CONFLICT');
      }
      const nextVersion = currentVersion + 1;
      await this.writeWorkspaceParts(tx, tid, workspace, nextVersion);
      const saved = await tx.query<PgWorkspaceRow>(
        'SELECT * FROM workspaces WHERE tenant_id = $1 AND id = $2',
        [tid, workspace.id],
      );
      if (saved.rows[0]) {
        return this.hydrateWorkspace(tx, tid, saved.rows[0]);
      }
      return { workspace, version: nextVersion };
    });
  }

  public async reconcileExpiredClaims(
    tenantId: string,
    workspaceId?: string,
    nowMs = Date.now(),
  ): Promise<string[]> {
    return this.withTenantTransaction(tenantId, async (tx, tid) => {
      const rowsRes = workspaceId
        ? await tx.query<{ workspace_id: string; node_id: string; payload_json: string }>(
            `SELECT nc.workspace_id, nc.node_id, bn.payload_json
             FROM node_claims nc
             JOIN blueprint_nodes bn
               ON bn.tenant_id = nc.tenant_id AND bn.workspace_id = nc.workspace_id AND bn.id = nc.node_id
             WHERE nc.tenant_id = $1 AND nc.workspace_id = $2 AND nc.expires_at <= $3`,
            [tid, workspaceId, nowMs],
          )
        : await tx.query<{ workspace_id: string; node_id: string; payload_json: string }>(
            `SELECT nc.workspace_id, nc.node_id, bn.payload_json
             FROM node_claims nc
             JOIN blueprint_nodes bn
               ON bn.tenant_id = nc.tenant_id AND bn.workspace_id = nc.workspace_id AND bn.id = nc.node_id
             WHERE nc.tenant_id = $1 AND nc.expires_at <= $2`,
            [tid, nowMs],
          );

      const expired: string[] = [];
      const touched = new Set<string>();
      for (const r of rowsRes.rows) {
        expired.push(`${r.workspace_id}:${r.node_id}`);
        touched.add(r.workspace_id);
        const nodeObj = JSON.parse(r.payload_json) as BlueprintNode;
        const resetNode: BlueprintNode = {
          ...nodeObj,
          status: nodeObj.status === 'kernel_verified' ? 'kernel_verified' : 'unproven',
        };
        await tx.query(
          'UPDATE blueprint_nodes SET payload_json = $1 WHERE tenant_id = $2 AND workspace_id = $3 AND id = $4',
          [JSON.stringify(resetNode), tid, r.workspace_id, r.node_id],
        );
        await tx.query(
          'DELETE FROM node_claims WHERE tenant_id = $1 AND workspace_id = $2 AND node_id = $3',
          [tid, r.workspace_id, r.node_id],
        );
      }

      for (const wsId of touched) {
        await tx.query(
          'UPDATE workspaces SET updated_at = $1, version = version + 1 WHERE tenant_id = $2 AND id = $3',
          [nowMs, tid, wsId],
        );
      }
      return expired;
    });
  }

  public async appendWorkspaceLedgerEntry(
    tenantId: string,
    workspaceId: string,
    entry: LedgerEntry,
  ): Promise<LedgerEntry> {
    return this.withTenantTransaction(tenantId, async (tx, tid) => {
      const wsRes = await tx.query<{ id: string }>(
        'SELECT id FROM workspaces WHERE tenant_id = $1 AND id = $2 FOR UPDATE',
        [tid, workspaceId],
      );
      if (!wsRes.rows[0]) {
        throw new Error('WORKSPACE_NOT_FOUND');
      }
      await tx.query(
        `INSERT INTO workspace_ledger (
           tenant_id, workspace_id, seq, id, timestamp, author_json, type, node_id, payload_json, prev_hash, integrity_hash
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [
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
        ],
      );
      await tx.query(
        'UPDATE workspaces SET updated_at = $1, version = version + 1 WHERE tenant_id = $2 AND id = $3',
        [entry.timestamp, tid, workspaceId],
      );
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
