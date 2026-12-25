/**
 * PostgreSQL Persistence Row Types, Mappers, and Migration Loaders
 */

import fs from 'node:fs';
import path from 'node:path';
import type { AppRole } from '../../../shared/auth/roles';
import type {
  PersistedChatSessionRecord,
  PersistedStreamTicketRecord,
  PersistedTokenRecord,
  PersistedUserRecord,
  StreamTicketChannel,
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

export interface PgUserRow {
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

export interface PgTokenRow {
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

export interface PgStreamTicketRow {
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

export interface PgChatRow {
  tenant_id: string;
  id: string;
  title: string;
  provider_id: string;
  model_id: string;
  messages_json: string;
  created_at: number | string;
  updated_at: number | string;
}

export interface PgSettingsRow {
  tenant_id: string;
  payload_json: string;
  updated_at: string;
}

export interface PgQuarantineRow {
  tenant_id: string;
  id: string;
  reason: string;
  raw_payload: string;
  version_detected: number | string;
  detected_at: string;
  recovered_at: string | null;
}

export interface PgWorkspaceRow {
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

export interface PgCollabRow {
  tenant_id: string;
  workspace_key: string;
  doc_id: string;
  content: string;
  ydoc_state_base64: string | null;
  version: number | string;
  updated_at: number | string;
}

export function mapPgUser(row: PgUserRow): PersistedUserRecord {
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

export function mapPgToken(row: PgTokenRow): PersistedTokenRecord {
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

export function mapPgTicket(row: PgStreamTicketRow): PersistedStreamTicketRecord {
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

export function mapPgChat(row: PgChatRow): PersistedChatSessionRecord {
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

function getMigrationsBaseDir(): string {
  try {
    return path.dirname(new URL(import.meta.url).pathname);
  } catch {
    return path.resolve(process.cwd(), 'server/src/persistence');
  }
}

export function listMigrationFiles(): string[] {
  const localDir = path.resolve(getMigrationsBaseDir(), 'migrations');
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
