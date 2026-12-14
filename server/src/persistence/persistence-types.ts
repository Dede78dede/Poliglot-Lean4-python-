/**
 * Hybrid Multi-Tenant Persistence Contracts & In-Memory Reference Store
 *
 * Unifies Self-Hosted SQLite (`node:sqlite`), Self-Hosted/Cloud PostgreSQL
 * with Row-Level Security (`app.tenant_id`), and In-Memory test persistence
 * under a single tenant-scoped repository contract.
 */

import type { AppRole } from '../../../shared/auth/roles';

export type PersistenceDialect = 'memory' | 'sqlite' | 'postgres';

export const DEFAULT_TENANT_ID = 'default';
export const TENANT_ID_REGEX = /^[a-zA-Z0-9._-]{1,64}$/;

export function resolveDefaultTenantId(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env['POLYGLOT_DEFAULT_TENANT_ID']?.trim();
  if (!configured) {
    return DEFAULT_TENANT_ID;
  }
  if (!TENANT_ID_REGEX.test(configured)) {
    throw new Error('INVALID_TENANT_ID');
  }
  return configured;
}

export function resolveTenantId(
  rawTenantId?: string | string[] | null,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const raw = Array.isArray(rawTenantId) ? rawTenantId[0] : rawTenantId;
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    return resolveDefaultTenantId(env);
  }
  const trimmed = raw.trim();
  if (!TENANT_ID_REGEX.test(trimmed)) {
    throw new Error('INVALID_TENANT_ID');
  }
  return trimmed;
}

export interface PersistedUserRecord {
  readonly tenantId: string;
  readonly id: string;
  readonly username: string;
  readonly displayName: string;
  readonly role: AppRole;
  readonly passwordSalt: string;
  readonly passwordHash: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly lastLoginAt?: string;
}

export interface PersistedChatSessionRecord {
  readonly tenantId: string;
  readonly id: string;
  readonly title: string;
  readonly providerId: string;
  readonly modelId: string;
  readonly messagesJson: string;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface PersistedSettingsRecord {
  readonly tenantId: string;
  readonly payloadJson: string;
  readonly updatedAt: string;
}

export interface PersistenceHealth {
  readonly dialect: PersistenceDialect;
  readonly ok: boolean;
  readonly latencyMs: number;
  readonly tenantCount: number;
}

/**
 * Synchronous bridge exposed by SQLite and In-Memory adapters so existing
 * synchronous Express stores (`UserStore`, `ChatSessionDiskStore`, settings)
 * persist immediately without breaking call signatures.
 */
export interface SyncPersistenceBridge {
  ensureTenantSync(tenantId: string, name?: string): void;
  listUsersSync(tenantId: string): PersistedUserRecord[];
  upsertUserSync(record: PersistedUserRecord): void;
  deleteUserSync(tenantId: string, userId: string): boolean;
  listChatSessionsSync(tenantId: string): PersistedChatSessionRecord[];
  getChatSessionSync(tenantId: string, id: string): PersistedChatSessionRecord | null;
  upsertChatSessionSync(record: PersistedChatSessionRecord): void;
  deleteChatSessionSync(tenantId: string, id: string): boolean;
  getSettingsSync(tenantId: string): PersistedSettingsRecord | null;
  saveSettingsSync(record: PersistedSettingsRecord): void;
}

export interface PersistenceStore {
  readonly dialect: PersistenceDialect;
  readonly sync?: SyncPersistenceBridge;

  ensureTenant(tenantId: string, name?: string): Promise<void>;
  listUsers(tenantId: string): Promise<PersistedUserRecord[]>;
  getUserById(tenantId: string, userId: string): Promise<PersistedUserRecord | null>;
  getUserByUsername(tenantId: string, username: string): Promise<PersistedUserRecord | null>;
  upsertUser(record: PersistedUserRecord): Promise<void>;
  deleteUser(tenantId: string, userId: string): Promise<boolean>;

  listChatSessions(tenantId: string): Promise<PersistedChatSessionRecord[]>;
  getChatSession(tenantId: string, id: string): Promise<PersistedChatSessionRecord | null>;
  upsertChatSession(record: PersistedChatSessionRecord): Promise<void>;
  deleteChatSession(tenantId: string, id: string): Promise<boolean>;

  getSettings(tenantId: string): Promise<PersistedSettingsRecord | null>;
  saveSettings(record: PersistedSettingsRecord): Promise<void>;

  healthcheck(): Promise<PersistenceHealth>;
  close(): Promise<void>;
}

export class InMemoryPersistenceStore implements PersistenceStore, SyncPersistenceBridge {
  public readonly dialect: PersistenceDialect = 'memory';
  public readonly sync: SyncPersistenceBridge = this;

  private readonly tenants = new Map<string, { id: string; name: string; createdAt: string }>();
  private readonly users = new Map<string, Map<string, PersistedUserRecord>>();
  private readonly chatSessions = new Map<string, Map<string, PersistedChatSessionRecord>>();
  private readonly settings = new Map<string, PersistedSettingsRecord>();

  public ensureTenantSync(tenantId: string, name?: string): void {
    const tid = resolveTenantId(tenantId);
    if (!this.tenants.has(tid)) {
      this.tenants.set(tid, {
        id: tid,
        name: name?.trim() || tid,
        createdAt: new Date().toISOString(),
      });
    }
  }

  public listUsersSync(tenantId: string): PersistedUserRecord[] {
    const tid = resolveTenantId(tenantId);
    const bucket = this.users.get(tid);
    return bucket ? Array.from(bucket.values()) : [];
  }

  public upsertUserSync(record: PersistedUserRecord): void {
    const tid = resolveTenantId(record.tenantId);
    this.ensureTenantSync(tid);
    let bucket = this.users.get(tid);
    if (!bucket) {
      bucket = new Map();
      this.users.set(tid, bucket);
    }
    const lower = record.username.trim().toLowerCase();
    for (const existing of bucket.values()) {
      if (existing.id !== record.id && existing.username.toLowerCase() === lower) {
        throw new Error('USERNAME_ALREADY_EXISTS');
      }
    }
    bucket.set(record.id, { ...record, tenantId: tid });
  }

  public deleteUserSync(tenantId: string, userId: string): boolean {
    const tid = resolveTenantId(tenantId);
    return this.users.get(tid)?.delete(userId) ?? false;
  }

  public listChatSessionsSync(tenantId: string): PersistedChatSessionRecord[] {
    const tid = resolveTenantId(tenantId);
    const bucket = this.chatSessions.get(tid);
    if (!bucket) return [];
    return Array.from(bucket.values()).sort((a, b) => b.updatedAt - a.updatedAt);
  }

  public getChatSessionSync(tenantId: string, id: string): PersistedChatSessionRecord | null {
    const tid = resolveTenantId(tenantId);
    return this.chatSessions.get(tid)?.get(id) ?? null;
  }

  public upsertChatSessionSync(record: PersistedChatSessionRecord): void {
    const tid = resolveTenantId(record.tenantId);
    this.ensureTenantSync(tid);
    let bucket = this.chatSessions.get(tid);
    if (!bucket) {
      bucket = new Map();
      this.chatSessions.set(tid, bucket);
    }
    bucket.set(record.id, { ...record, tenantId: tid });
  }

  public deleteChatSessionSync(tenantId: string, id: string): boolean {
    const tid = resolveTenantId(tenantId);
    return this.chatSessions.get(tid)?.delete(id) ?? false;
  }

  public getSettingsSync(tenantId: string): PersistedSettingsRecord | null {
    const tid = resolveTenantId(tenantId);
    return this.settings.get(tid) ?? null;
  }

  public saveSettingsSync(record: PersistedSettingsRecord): void {
    const tid = resolveTenantId(record.tenantId);
    this.ensureTenantSync(tid);
    this.settings.set(tid, { ...record, tenantId: tid });
  }

  public async ensureTenant(tenantId: string, name?: string): Promise<void> {
    this.ensureTenantSync(tenantId, name);
  }

  public async listUsers(tenantId: string): Promise<PersistedUserRecord[]> {
    return this.listUsersSync(tenantId);
  }

  public async getUserById(tenantId: string, userId: string): Promise<PersistedUserRecord | null> {
    const tid = resolveTenantId(tenantId);
    return this.users.get(tid)?.get(userId) ?? null;
  }

  public async getUserByUsername(tenantId: string, username: string): Promise<PersistedUserRecord | null> {
    const normalized = username.trim().toLowerCase();
    for (const user of this.listUsersSync(tenantId)) {
      if (user.username.toLowerCase() === normalized) {
        return user;
      }
    }
    return null;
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
    return {
      dialect: 'memory',
      ok: true,
      latencyMs: 0,
      tenantCount: this.tenants.size,
    };
  }

  public async close(): Promise<void> {
    // No external handles to release
  }
}
