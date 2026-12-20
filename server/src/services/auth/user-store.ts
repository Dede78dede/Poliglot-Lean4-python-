/**
 * Persistent Multi-Tenant User & RBAC Account Store (Sprint 3 S3.1 / S3.2)
 *
 * Uses per-user CSPRNG salts and Node.js scrypt password derivation.
 * Delegates exclusively to the async PersistenceStore when configured (never
 * falling back to data/users.json on DB errors). Preserves standalone JSON
 * file mode only for explicit local/unit-test invocations without PersistenceStore.
 */

import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  APP_ROLES,
  isValidAppRole,
  type AppRole,
  type PublicUserAccount,
} from '../../../../shared/auth/roles';
import {
  DEFAULT_TENANT_ID,
  resolveTenantId,
  type PersistedUserRecord,
  type PersistenceStore,
} from '../../persistence/persistence-types';

interface StoredUserRecord {
  readonly id: string;
  readonly username: string;
  readonly displayName: string;
  readonly role: AppRole;
  readonly tenantId?: string;
  readonly passwordSalt: string;
  readonly passwordHash: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly lastLoginAt?: string;
}

export interface UserStoreOptions {
  readonly storagePath?: string;
  readonly persistence?: PersistenceStore;
  readonly tenantId?: string;
}

const SCRYPT_KEYLEN = 64;
const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1 } as const;
const DUMMY_SALT = '00112233445566778899aabbccddeeff';
const DUMMY_HASH = scryptSync('polyglot-dummy-timing-guard', DUMMY_SALT, SCRYPT_KEYLEN, SCRYPT_PARAMS).toString('hex');

export class UserStore {
  private readonly storagePath: string;
  private readonly persistence?: PersistenceStore;
  private readonly defaultTenantId: string;
  private users: Map<string, StoredUserRecord> = new Map();

  constructor(storagePathOrOptions: string | UserStoreOptions = path.resolve('data/users.json')) {
    if (typeof storagePathOrOptions === 'string') {
      this.storagePath = storagePathOrOptions;
      this.defaultTenantId = DEFAULT_TENANT_ID;
      this.loadFromStorage();
      return;
    }

    this.storagePath = storagePathOrOptions.storagePath ?? path.resolve('data/users.json');
    this.persistence = storagePathOrOptions.persistence;
    this.defaultTenantId = resolveTenantId(storagePathOrOptions.tenantId);
    if (!this.persistence) {
      this.loadFromStorage();
    }
  }

  public hasAsyncPersistence(): boolean {
    return Boolean(this.persistence);
  }

  private assertStandaloneMode(): void {
    if (this.persistence) {
      throw new Error(
        'ASYNC_PERSISTENCE_REQUIRED: Sync UserStore methods cannot be used when PersistenceStore is active.',
      );
    }
  }

  private hashPassword(password: string, saltHex: string): string {
    return scryptSync(password, saltHex, SCRYPT_KEYLEN, SCRYPT_PARAMS).toString('hex');
  }

  private verifyPasswordHash(password: string, saltHex: string, expectedHashHex: string): boolean {
    const derived = scryptSync(password, saltHex, SCRYPT_KEYLEN, SCRYPT_PARAMS);
    const expected = Buffer.from(expectedHashHex, 'hex');
    if (derived.length !== expected.length) {
      return false;
    }
    return timingSafeEqual(derived, expected);
  }

  private toPublicUser(
    record: StoredUserRecord | PersistedUserRecord,
    fallbackTenantId = this.defaultTenantId,
  ): PublicUserAccount {
    return {
      id: record.id,
      username: record.username,
      displayName: record.displayName,
      role: record.role,
      tenantId: resolveTenantId(record.tenantId ?? fallbackTenantId),
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      ...(record.lastLoginAt ? { lastLoginAt: record.lastLoginAt } : {}),
    };
  }

  private getStandaloneRecords(tenantId = this.defaultTenantId): StoredUserRecord[] {
    this.assertStandaloneMode();
    const tid = resolveTenantId(tenantId);
    return Array.from(this.users.values()).filter(
      (u) => resolveTenantId(u.tenantId ?? this.defaultTenantId) === tid,
    );
  }

  private loadFromStorage(): void {
    try {
      if (!fs.existsSync(this.storagePath)) {
        this.users.clear();
        return;
      }
      const raw = fs.readFileSync(this.storagePath, 'utf-8');
      const parsed = JSON.parse(raw) as StoredUserRecord[];
      this.users.clear();
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (item && typeof item.id === 'string' && typeof item.username === 'string' && isValidAppRole(item.role)) {
            this.users.set(item.id, {
              ...item,
              tenantId: resolveTenantId(item.tenantId ?? this.defaultTenantId),
            });
          }
        }
      }
    } catch {
      this.users.clear();
    }
  }

  private saveToStorage(): void {
    if (this.persistence) return;
    try {
      const dir = path.dirname(this.storagePath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      const list = Array.from(this.users.values());
      fs.writeFileSync(this.storagePath, JSON.stringify(list, null, 2), 'utf-8');
    } catch {
      // Best-effort in read-only test contexts
    }
  }

  // ── Synchronous standalone methods (blocked when PersistenceStore is active) ──

  public isBootstrapRequired(tenantId = this.defaultTenantId): boolean {
    return !this.getStandaloneRecords(tenantId).some((u) => u.role === APP_ROLES.ADMIN);
  }

  public countUsers(tenantId = this.defaultTenantId): number {
    return this.getStandaloneRecords(tenantId).length;
  }

  public listUsers(tenantId = this.defaultTenantId): readonly PublicUserAccount[] {
    return this.getStandaloneRecords(tenantId).map((u) => this.toPublicUser(u, tenantId));
  }

  public getUserById(id: string, tenantId = this.defaultTenantId): PublicUserAccount | null {
    const found = this.getStandaloneRecords(tenantId).find((u) => u.id === id);
    return found ? this.toPublicUser(found, tenantId) : null;
  }

  public getUserByUsername(username: string, tenantId = this.defaultTenantId): PublicUserAccount | null {
    const normalized = username.trim().toLowerCase();
    for (const u of this.getStandaloneRecords(tenantId)) {
      if (u.username.toLowerCase() === normalized) {
        return this.toPublicUser(u, tenantId);
      }
    }
    return null;
  }

  public bootstrapAdmin(input: {
    username: string;
    displayName?: string;
    password: string;
    tenantId?: string;
  }): PublicUserAccount {
    this.assertStandaloneMode();
    const tid = resolveTenantId(input.tenantId ?? this.defaultTenantId);
    if (!this.isBootstrapRequired(tid)) {
      throw new Error('BOOTSTRAP_ALREADY_COMPLETED');
    }
    return this.createUser({
      username: input.username,
      displayName: input.displayName ?? 'Workspace Administrator',
      password: input.password,
      role: APP_ROLES.ADMIN,
      tenantId: tid,
    });
  }

  private validateNewUserInput(input: {
    username: string;
    password: string;
    role: AppRole;
  }): string {
    const username = input.username.trim();
    if (username.length < 2 || username.length > 64 || !/^[a-zA-Z0-9._-]+$/.test(username)) {
      throw new Error('INVALID_USERNAME');
    }
    if (!input.password || input.password.length < 8) {
      throw new Error('PASSWORD_TOO_SHORT');
    }
    if (!isValidAppRole(input.role)) {
      throw new Error('INVALID_ROLE');
    }
    return username;
  }

  public createUser(input: {
    username: string;
    displayName?: string;
    password: string;
    role: AppRole;
    tenantId?: string;
  }): PublicUserAccount {
    this.assertStandaloneMode();
    const tid = resolveTenantId(input.tenantId ?? this.defaultTenantId);
    const username = this.validateNewUserInput(input);

    const normalized = username.toLowerCase();
    for (const existing of this.getStandaloneRecords(tid)) {
      if (existing.username.toLowerCase() === normalized) {
        throw new Error('USERNAME_ALREADY_EXISTS');
      }
    }

    const id = `usr-${Date.now().toString(36)}-${randomBytes(4).toString('hex')}`;
    const salt = randomBytes(16).toString('hex');
    const passwordHash = this.hashPassword(input.password, salt);
    const now = new Date().toISOString();

    const record: StoredUserRecord = {
      id,
      username,
      displayName: (input.displayName ?? username).trim() || username,
      role: input.role,
      tenantId: tid,
      passwordSalt: salt,
      passwordHash,
      createdAt: now,
      updatedAt: now,
    };

    this.users.set(id, record);
    this.saveToStorage();
    return this.toPublicUser(record, tid);
  }

  public authenticate(
    username: string,
    password: string,
    tenantId = this.defaultTenantId,
  ): PublicUserAccount | null {
    this.assertStandaloneMode();
    const tid = resolveTenantId(tenantId);
    const normalized = username.trim().toLowerCase();
    let matched: StoredUserRecord | undefined;
    for (const record of this.getStandaloneRecords(tid)) {
      if (record.username.toLowerCase() === normalized) {
        matched = record;
        break;
      }
    }

    if (!matched) {
      this.verifyPasswordHash(password || '', DUMMY_SALT, DUMMY_HASH);
      return null;
    }

    if (!this.verifyPasswordHash(password, matched.passwordSalt, matched.passwordHash)) {
      return null;
    }

    const updated: StoredUserRecord = {
      ...matched,
      lastLoginAt: new Date().toISOString(),
    };
    this.users.set(updated.id, updated);
    this.saveToStorage();
    return this.toPublicUser(updated, tid);
  }

  public updateUserRole(
    userId: string,
    newRole: AppRole,
    tenantId = this.defaultTenantId,
  ): PublicUserAccount {
    this.assertStandaloneMode();
    const tid = resolveTenantId(tenantId);
    if (!isValidAppRole(newRole)) {
      throw new Error('INVALID_ROLE');
    }
    const records = this.getStandaloneRecords(tid);
    const existing = records.find((u) => u.id === userId);
    if (!existing) {
      throw new Error('USER_NOT_FOUND');
    }
    if (existing.role === APP_ROLES.ADMIN && newRole !== APP_ROLES.ADMIN) {
      const adminCount = records.filter((u) => u.role === APP_ROLES.ADMIN).length;
      if (adminCount <= 1) {
        throw new Error('CANNOT_DEMOTE_LAST_ADMIN');
      }
    }
    const updated: StoredUserRecord = {
      ...existing,
      role: newRole,
      updatedAt: new Date().toISOString(),
    };
    this.users.set(userId, updated);
    this.saveToStorage();
    return this.toPublicUser(updated, tid);
  }

  public deleteUser(userId: string, tenantId = this.defaultTenantId): boolean {
    this.assertStandaloneMode();
    const tid = resolveTenantId(tenantId);
    const records = this.getStandaloneRecords(tid);
    const existing = records.find((u) => u.id === userId);
    if (!existing) return false;
    if (existing.role === APP_ROLES.ADMIN) {
      const adminCount = records.filter((u) => u.role === APP_ROLES.ADMIN).length;
      if (adminCount <= 1) {
        throw new Error('CANNOT_DELETE_LAST_ADMIN');
      }
    }
    this.users.delete(userId);
    this.saveToStorage();
    return true;
  }

  // ── Asynchronous PersistenceStore-backed methods ─────────────────────────

  public async isBootstrapRequiredAsync(tenantId = this.defaultTenantId): Promise<boolean> {
    if (!this.persistence) {
      return this.isBootstrapRequired(tenantId);
    }
    const records = await this.persistence.listUsers(resolveTenantId(tenantId));
    return !records.some((u) => u.role === APP_ROLES.ADMIN);
  }

  public async countUsersAsync(tenantId = this.defaultTenantId): Promise<number> {
    if (!this.persistence) {
      return this.countUsers(tenantId);
    }
    const records = await this.persistence.listUsers(resolveTenantId(tenantId));
    return records.length;
  }

  public async listUsersAsync(tenantId = this.defaultTenantId): Promise<readonly PublicUserAccount[]> {
    if (!this.persistence) {
      return this.listUsers(tenantId);
    }
    const tid = resolveTenantId(tenantId);
    const records = await this.persistence.listUsers(tid);
    return records.map((u) => this.toPublicUser(u, tid));
  }

  public async getUserByIdAsync(id: string, tenantId = this.defaultTenantId): Promise<PublicUserAccount | null> {
    if (!this.persistence) {
      return this.getUserById(id, tenantId);
    }
    const tid = resolveTenantId(tenantId);
    const found = await this.persistence.getUserById(tid, id);
    return found ? this.toPublicUser(found, tid) : null;
  }

  public async getUserByUsernameAsync(
    username: string,
    tenantId = this.defaultTenantId,
  ): Promise<PublicUserAccount | null> {
    if (!this.persistence) {
      return this.getUserByUsername(username, tenantId);
    }
    const tid = resolveTenantId(tenantId);
    const found = await this.persistence.getUserByUsername(tid, username);
    return found ? this.toPublicUser(found, tid) : null;
  }

  public async bootstrapAdminAsync(input: {
    username: string;
    displayName?: string;
    password: string;
    tenantId?: string;
  }): Promise<PublicUserAccount> {
    if (!this.persistence) {
      return this.bootstrapAdmin(input);
    }
    const tid = resolveTenantId(input.tenantId ?? this.defaultTenantId);
    const required = await this.isBootstrapRequiredAsync(tid);
    if (!required) {
      throw new Error('BOOTSTRAP_ALREADY_COMPLETED');
    }
    return this.createUserAsync({
      username: input.username,
      displayName: input.displayName ?? 'Workspace Administrator',
      password: input.password,
      role: APP_ROLES.ADMIN,
      tenantId: tid,
    });
  }

  public async createUserAsync(input: {
    username: string;
    displayName?: string;
    password: string;
    role: AppRole;
    tenantId?: string;
  }): Promise<PublicUserAccount> {
    if (!this.persistence) {
      return this.createUser(input);
    }
    const tid = resolveTenantId(input.tenantId ?? this.defaultTenantId);
    const username = this.validateNewUserInput(input);

    const existing = await this.persistence.getUserByUsername(tid, username);
    if (existing) {
      throw new Error('USERNAME_ALREADY_EXISTS');
    }

    const id = `usr-${Date.now().toString(36)}-${randomBytes(4).toString('hex')}`;
    const salt = randomBytes(16).toString('hex');
    const passwordHash = this.hashPassword(input.password, salt);
    const now = new Date().toISOString();

    const record: PersistedUserRecord = {
      tenantId: tid,
      id,
      username,
      displayName: (input.displayName ?? username).trim() || username,
      role: input.role,
      passwordSalt: salt,
      passwordHash,
      createdAt: now,
      updatedAt: now,
    };

    await this.persistence.upsertUser(record);
    return this.toPublicUser(record, tid);
  }

  public async authenticateAsync(
    username: string,
    password: string,
    tenantId = this.defaultTenantId,
  ): Promise<PublicUserAccount | null> {
    if (!this.persistence) {
      return this.authenticate(username, password, tenantId);
    }
    const tid = resolveTenantId(tenantId);
    const matched = await this.persistence.getUserByUsername(tid, username);

    if (!matched) {
      this.verifyPasswordHash(password || '', DUMMY_SALT, DUMMY_HASH);
      return null;
    }

    if (!this.verifyPasswordHash(password, matched.passwordSalt, matched.passwordHash)) {
      return null;
    }

    const updated: PersistedUserRecord = {
      ...matched,
      lastLoginAt: new Date().toISOString(),
    };
    await this.persistence.upsertUser(updated);
    return this.toPublicUser(updated, tid);
  }

  public async updateUserRoleAsync(
    userId: string,
    newRole: AppRole,
    tenantId = this.defaultTenantId,
  ): Promise<PublicUserAccount> {
    if (!this.persistence) {
      return this.updateUserRole(userId, newRole, tenantId);
    }
    const tid = resolveTenantId(tenantId);
    if (!isValidAppRole(newRole)) {
      throw new Error('INVALID_ROLE');
    }
    const records = await this.persistence.listUsers(tid);
    const existing = records.find((u) => u.id === userId);
    if (!existing) {
      throw new Error('USER_NOT_FOUND');
    }
    if (existing.role === APP_ROLES.ADMIN && newRole !== APP_ROLES.ADMIN) {
      const adminCount = records.filter((u) => u.role === APP_ROLES.ADMIN).length;
      if (adminCount <= 1) {
        throw new Error('CANNOT_DEMOTE_LAST_ADMIN');
      }
    }
    const updated: PersistedUserRecord = {
      ...existing,
      role: newRole,
      updatedAt: new Date().toISOString(),
    };
    await this.persistence.upsertUser(updated);
    return this.toPublicUser(updated, tid);
  }

  public async deleteUserAsync(userId: string, tenantId = this.defaultTenantId): Promise<boolean> {
    if (!this.persistence) {
      return this.deleteUser(userId, tenantId);
    }
    const tid = resolveTenantId(tenantId);
    const records = await this.persistence.listUsers(tid);
    const existing = records.find((u) => u.id === userId);
    if (!existing) return false;
    if (existing.role === APP_ROLES.ADMIN) {
      const adminCount = records.filter((u) => u.role === APP_ROLES.ADMIN).length;
      if (adminCount <= 1) {
        throw new Error('CANNOT_DELETE_LAST_ADMIN');
      }
    }
    return this.persistence.deleteUser(tid, userId);
  }
}

export const userStore = new UserStore();
