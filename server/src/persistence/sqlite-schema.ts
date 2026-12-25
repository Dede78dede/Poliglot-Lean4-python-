/**
 * SQLite Schema DDL, Row Types, Mappers, and Connection Opener
 */

import type { DatabaseSync as SqliteDatabaseSync } from 'node:sqlite';
import type { AppRole } from '../../../shared/auth/roles';
import type {
  PersistedChatSessionRecord,
  PersistedStreamTicketRecord,
  PersistedTokenRecord,
  PersistedUserRecord,
  StreamTicketChannel,
} from './persistence-types';

export const SQLITE_SCHEMA_DDL = `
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

export interface SqliteUserRow {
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

export interface SqliteTokenRow {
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

export interface SqliteStreamTicketRow {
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

export interface SqliteChatRow {
  tenant_id: string;
  id: string;
  title: string;
  provider_id: string;
  model_id: string;
  messages_json: string;
  created_at: number;
  updated_at: number;
}

export interface SqliteSettingsRow {
  tenant_id: string;
  payload_json: string;
  updated_at: string;
}

export interface SqliteQuarantineRow {
  tenant_id: string;
  id: string;
  reason: string;
  raw_payload: string;
  version_detected: number;
  detected_at: string;
  recovered_at: string | null;
}

export interface SqliteWorkspaceRow {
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

export interface SqliteCollabRow {
  tenant_id: string;
  workspace_key: string;
  doc_id: string;
  content: string;
  ydoc_state_base64: string | null;
  version: number;
  updated_at: number;
}

export function mapUserRow(row: SqliteUserRow): PersistedUserRecord {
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

export function mapTokenRow(row: SqliteTokenRow): PersistedTokenRecord {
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

export function mapTicketRow(row: SqliteStreamTicketRow): PersistedStreamTicketRecord {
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

export function mapChatRow(row: SqliteChatRow): PersistedChatSessionRecord {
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

export function openSqliteDatabase(dbPath: string): SqliteDatabaseSync {
  const nodeProc: typeof process & { getBuiltinModule?: (id: string) => unknown } = process;
  const sqliteModule = nodeProc.getBuiltinModule?.('node:sqlite') as
    | typeof import('node:sqlite')
    | undefined;
  if (!sqliteModule) {
    throw new Error('Built-in node:sqlite module is unavailable in this Node.js runtime.');
  }
  return new sqliteModule.DatabaseSync(dbPath);
}
