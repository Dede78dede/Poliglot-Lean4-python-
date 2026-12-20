/**
 * Multi-Tenant Token & Stream-Ticket Vault (Sprint 3 S3.1 / S3.2)
 *
 * Implements:
 * - Tenant-bound high-entropy opaque Bearer tokens (`pgt.<b64url(tenantId)>.<secret>`)
 * - SHA-256 constant-time hash verification & single-use stream/WS tickets (`pgtk.<b64url(tenantId)>.<secret>`)
 * - Strict fail-closed RBAC validation (ZERO silent fallbacks to APP_ROLES.ADMIN)
 * - Async PersistenceStore integration (PostgreSQL RLS / SQLite WAL / In-Memory)
 *   with zero silent fallback to JSON files when DB persistence is configured.
 */

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { securityEvents } from './auth-security-events';
import { APP_ROLES, isValidAppRole, type AppRole } from '../../../../shared/auth/roles';
import {
  DEFAULT_TENANT_ID,
  TENANT_ID_REGEX,
  resolveDefaultTenantId,
  resolveTenantId,
  type PersistedStreamTicketRecord,
  type PersistenceStore,
  type StreamTicketChannel,
} from '../../persistence/persistence-types';

const TOKEN_PREFIX = 'pgt.';
const TICKET_PREFIX = 'pgtk.';
const DEFAULT_STREAM_TICKET_TTL_MS = 15_000;
const MAX_STREAM_TICKET_TTL_MS = 30_000;
const MIN_STREAM_TICKET_TTL_MS = 1_000;

export interface StoredTokenRecord {
  readonly id: string;
  readonly name: string;
  readonly tokenHash: string; // SHA-256 hash in hex
  readonly createdAt: string;
  readonly tenantId?: string;
  readonly userId?: string;
  readonly role?: AppRole;
  readonly baseRole?: AppRole;
  readonly authType?: 'session' | 'api-key';
  readonly expiresAt?: string;
  readonly revokedAt?: string;
  readonly lastUsedAt?: string;
}

export interface CreateTokenOptions {
  readonly userId?: string;
  readonly role?: AppRole;
  readonly baseRole?: AppRole;
  readonly authType?: 'session' | 'api-key';
  readonly expiresInMs?: number;
  readonly tenantId?: string;
}

export interface TokenValidationResult {
  readonly valid: boolean;
  readonly tokenId?: string;
  readonly userId?: string;
  readonly role?: AppRole;
  readonly baseRole?: AppRole;
  readonly tenantId?: string;
  readonly authType?: 'session' | 'api-key';
  readonly expiresAt?: string;
  readonly expired?: boolean;
}

export interface IssueStreamTicketOptions {
  readonly tenantId?: string;
  readonly userId: string;
  readonly role: AppRole;
  readonly baseRole?: AppRole;
  readonly channel: StreamTicketChannel;
  readonly resourceId?: string;
  readonly ttlMs?: number;
}

export interface IssuedStreamTicket {
  readonly ticket: string;
  readonly ticketId: string;
  readonly expiresAt: string;
  readonly ttlMs: number;
  readonly channel: StreamTicketChannel;
  readonly resourceId: string | null;
  readonly tenantId: string;
}

export interface TokenVaultOptions {
  readonly storagePath?: string;
  readonly persistence?: PersistenceStore;
  readonly defaultTenantId?: string;
}

export function extractTenantHintFromPrefixedSecret(
  rawSecret: string,
  prefix: string,
): string | undefined {
  if (!rawSecret || typeof rawSecret !== 'string') {
    return undefined;
  }
  const trimmed = rawSecret.trim();
  if (!trimmed.startsWith(prefix)) {
    return undefined;
  }
  const rest = trimmed.slice(prefix.length);
  const dotIdx = rest.indexOf('.');
  if (dotIdx <= 0) {
    return undefined;
  }
  const encodedTenant = rest.slice(0, dotIdx);
  try {
    const decoded = Buffer.from(encodedTenant, 'base64url').toString('utf8');
    return TENANT_ID_REGEX.test(decoded) ? decoded : undefined;
  } catch {
    return undefined;
  }
}

export function extractTokenTenantHint(rawToken: string): string | undefined {
  return extractTenantHintFromPrefixedSecret(rawToken, TOKEN_PREFIX);
}

export function extractTicketTenantHint(rawTicket: string): string | undefined {
  return extractTenantHintFromPrefixedSecret(rawTicket, TICKET_PREFIX);
}

export class TokenVault {
  private readonly storagePath: string;
  private readonly persistence?: PersistenceStore;
  private readonly defaultTenantId: string;
  private tokens: Map<string, StoredTokenRecord> = new Map();
  private standaloneTickets: Map<string, PersistedStreamTicketRecord> = new Map();

  constructor(storagePathOrOptions: string | TokenVaultOptions = path.resolve('data/tokens.json')) {
    if (typeof storagePathOrOptions === 'string') {
      this.storagePath = storagePathOrOptions;
      this.defaultTenantId = DEFAULT_TENANT_ID;
      this.loadFromStorage();
      return;
    }

    this.storagePath = storagePathOrOptions.storagePath ?? path.resolve('data/tokens.json');
    this.persistence = storagePathOrOptions.persistence;
    this.defaultTenantId = resolveTenantId(
      storagePathOrOptions.defaultTenantId ?? resolveDefaultTenantId(),
    );
    if (!this.persistence) {
      this.loadFromStorage();
    }
  }

  public hasAsyncPersistence(): boolean {
    return Boolean(this.persistence);
  }

  public getPersistence(): PersistenceStore | undefined {
    return this.persistence;
  }

  private assertStandaloneMode(): void {
    if (this.persistence) {
      throw new Error(
        'ASYNC_PERSISTENCE_REQUIRED: Sync TokenVault methods cannot be used when PersistenceStore is active.',
      );
    }
  }

  private hashSecret(rawSecret: string): string {
    return createHash('sha256').update(rawSecret.trim(), 'utf-8').digest('hex');
  }

  private mintPrefixedSecret(prefix: string, tenantId: string): string {
    const encodedTenant = Buffer.from(tenantId, 'utf8').toString('base64url');
    const secret = randomBytes(32).toString('base64url');
    return `${prefix}${encodedTenant}.${secret}`;
  }

  private loadFromStorage(): void {
    try {
      if (fs.existsSync(this.storagePath)) {
        const data = fs.readFileSync(this.storagePath, 'utf-8');
        const list = JSON.parse(data) as StoredTokenRecord[];
        this.tokens.clear();
        if (Array.isArray(list)) {
          for (const item of list) {
            if (item && typeof item.id === 'string' && typeof item.tokenHash === 'string') {
              this.tokens.set(item.id, {
                ...item,
                tenantId: item.tenantId ?? this.defaultTenantId,
              });
            }
          }
        }
        this.ensureEnvBootstrapToken();
      } else {
        this.initDefaultStorage();
      }
    } catch {
      this.initDefaultStorage();
    }
  }

  private saveToStorage(): void {
    if (this.persistence) return;
    try {
      const dir = path.dirname(this.storagePath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      const list = Array.from(this.tokens.values());
      fs.writeFileSync(this.storagePath, JSON.stringify(list, null, 2), 'utf-8');
    } catch {
      // Best-effort in read-only / test environments
    }
  }

  private static readonly MIN_BOOTSTRAP_TOKEN_CHARS = 16;

  public ensureEnvBootstrapToken(): void {
    if (this.persistence) return;
    const envBootstrap = process.env.POLYGLOT_BOOTSTRAP_TOKEN?.trim();
    if (!envBootstrap || envBootstrap.length < TokenVault.MIN_BOOTSTRAP_TOKEN_CHARS) return;
    const tokenHash = this.hashSecret(envBootstrap);
    const existing = this.tokens.get('env-bootstrap');
    if (existing && existing.tokenHash === tokenHash && !existing.revokedAt) {
      return;
    }
    this.tokens.set('env-bootstrap', {
      id: 'env-bootstrap',
      name: 'Environment Bootstrap Token',
      tokenHash,
      tenantId: this.defaultTenantId,
      createdAt: new Date().toISOString(),
      userId: 'env-admin',
      role: APP_ROLES.ADMIN,
      baseRole: APP_ROLES.ADMIN,
      authType: 'api-key',
    });
    this.saveToStorage();
  }

  private async ensureEnvBootstrapTokenAsync(tenantId = this.defaultTenantId): Promise<void> {
    if (!this.persistence) {
      this.ensureEnvBootstrapToken();
      return;
    }
    const envBootstrap = process.env.POLYGLOT_BOOTSTRAP_TOKEN?.trim();
    if (!envBootstrap || envBootstrap.length < TokenVault.MIN_BOOTSTRAP_TOKEN_CHARS) return;
    const tid = resolveTenantId(tenantId);
    const tokenHash = this.hashSecret(envBootstrap);
    const existing = await this.persistence.getTokenById(tid, 'env-bootstrap');
    if (existing && existing.tokenHash === tokenHash && !existing.revokedAt) {
      return;
    }
    await this.persistence.upsertToken({
      tenantId: tid,
      id: 'env-bootstrap',
      name: 'Environment Bootstrap Token',
      tokenHash,
      userId: 'env-admin',
      role: APP_ROLES.ADMIN,
      baseRole: APP_ROLES.ADMIN,
      authType: 'api-key',
      createdAt: new Date().toISOString(),
    });
  }

  private initDefaultStorage(): void {
    this.tokens.clear();
    this.ensureEnvBootstrapToken();
    this.saveToStorage();
  }

  private resolveValidatedRolePair(
    role: AppRole | undefined,
    baseRole: AppRole | undefined,
  ): { role: AppRole; baseRole: AppRole } {
    // Least-privilege default when caller omits options.role (never ADMIN).
    const resolvedRole = role === undefined ? APP_ROLES.VIEWER : role;
    if (!isValidAppRole(resolvedRole)) {
      throw new Error('INVALID_ROLE');
    }
    const resolvedBaseRole = baseRole === undefined ? resolvedRole : baseRole;
    if (!isValidAppRole(resolvedBaseRole)) {
      throw new Error('INVALID_ROLE');
    }
    return { role: resolvedRole, baseRole: resolvedBaseRole };
  }

  public createToken(
    name: string,
    id = `token-${Date.now()}-${randomBytes(4).toString('hex')}`,
    options: CreateTokenOptions = {},
  ): { id: string; rawToken: string; expiresAt?: string; tenantId: string } {
    this.assertStandaloneMode();
    const tenantId = resolveTenantId(options.tenantId ?? this.defaultTenantId);
    const { role, baseRole } = this.resolveValidatedRolePair(options.role, options.baseRole);
    const rawToken = this.mintPrefixedSecret(TOKEN_PREFIX, tenantId);
    const tokenHash = this.hashSecret(rawToken);
    const createdAt = new Date().toISOString();
    const expiresAt =
      typeof options.expiresInMs === 'number' && options.expiresInMs > 0
        ? new Date(Date.now() + options.expiresInMs).toISOString()
        : undefined;

    this.tokens.set(id, {
      id,
      name,
      tokenHash,
      tenantId,
      createdAt,
      userId: options.userId,
      role,
      baseRole,
      authType: options.authType ?? 'api-key',
      ...(expiresAt ? { expiresAt } : {}),
    });

    this.saveToStorage();
    return { id, rawToken, expiresAt, tenantId };
  }

  public async createTokenAsync(
    name: string,
    id = `token-${Date.now()}-${randomBytes(4).toString('hex')}`,
    options: CreateTokenOptions = {},
  ): Promise<{ id: string; rawToken: string; expiresAt?: string; tenantId: string }> {
    if (!this.persistence) {
      return this.createToken(name, id, options);
    }

    const tenantId = resolveTenantId(options.tenantId ?? this.defaultTenantId);
    const { role, baseRole } = this.resolveValidatedRolePair(options.role, options.baseRole);
    const rawToken = this.mintPrefixedSecret(TOKEN_PREFIX, tenantId);
    const tokenHash = this.hashSecret(rawToken);
    const createdAt = new Date().toISOString();
    const expiresAt =
      typeof options.expiresInMs === 'number' && options.expiresInMs > 0
        ? new Date(Date.now() + options.expiresInMs).toISOString()
        : undefined;

    await this.persistence.upsertToken({
      tenantId,
      id,
      name,
      tokenHash,
      createdAt,
      userId: options.userId,
      role,
      baseRole,
      authType: options.authType ?? 'api-key',
      ...(expiresAt ? { expiresAt } : {}),
    });

    return { id, rawToken, expiresAt, tenantId };
  }

  private evaluateStoredRecord(
    record: {
      id: string;
      tenantId?: string;
      tokenHash: string;
      userId?: string;
      role?: unknown;
      baseRole?: unknown;
      authType?: 'session' | 'api-key';
      expiresAt?: string;
      revokedAt?: string;
    },
    testHashBuffer: Buffer,
    now: number,
  ): TokenValidationResult | null {
    if (record.revokedAt) return null;

    const recordBuffer = Buffer.from(record.tokenHash, 'hex');
    if (testHashBuffer.length !== recordBuffer.length || !timingSafeEqual(testHashBuffer, recordBuffer)) {
      return null;
    }

    const tenantId = resolveTenantId(record.tenantId ?? this.defaultTenantId);

    if (record.expiresAt && Number.isFinite(Date.parse(record.expiresAt)) && now > Date.parse(record.expiresAt)) {
      return {
        valid: false,
        tokenId: record.id,
        userId: record.userId,
        tenantId,
        expired: true,
      };
    }

    // Fail closed if persisted role is missing or corrupted — never fall back to ADMIN
    if (!isValidAppRole(record.role)) {
      return {
        valid: false,
        tokenId: record.id,
        userId: record.userId,
        tenantId,
      };
    }

    const baseRole = isValidAppRole(record.baseRole) ? record.baseRole : record.role;
    return {
      valid: true,
      tokenId: record.id,
      userId: record.userId ?? record.id,
      role: record.role,
      baseRole,
      tenantId,
      authType: record.authType ?? 'api-key',
      expiresAt: record.expiresAt,
    };
  }

  public validateToken(rawToken: string): TokenValidationResult {
    this.assertStandaloneMode();
    if (!rawToken || typeof rawToken !== 'string') {
      return { valid: false };
    }

    const testHashHex = this.hashSecret(rawToken);
    const testHashBuffer = Buffer.from(testHashHex, 'hex');
    const now = Date.now();

    for (const record of this.tokens.values()) {
      const evaluated = this.evaluateStoredRecord(record, testHashBuffer, now);
      if (evaluated) {
        return evaluated;
      }
    }

    return { valid: false };
  }

  public async validateTokenAsync(
    rawToken: string,
    explicitTenantHint?: string,
  ): Promise<TokenValidationResult> {
    if (!this.persistence) {
      return this.validateToken(rawToken);
    }
    if (!rawToken || typeof rawToken !== 'string') {
      return { valid: false };
    }

    const tokenTenantHint = extractTokenTenantHint(rawToken);
    const lookupTenant = tokenTenantHint ?? resolveTenantId(explicitTenantHint ?? this.defaultTenantId);
    const testHashHex = this.hashSecret(rawToken);
    const testHashBuffer = Buffer.from(testHashHex, 'hex');

    await this.ensureEnvBootstrapTokenAsync(lookupTenant);

    const record = await this.persistence.getTokenByHash(lookupTenant, testHashHex);
    if (!record) {
      return { valid: false };
    }

    return this.evaluateStoredRecord(record, testHashBuffer, Date.now()) ?? { valid: false };
  }

  public updateTokenRole(id: string, nextRole: AppRole): boolean {
    this.assertStandaloneMode();
    if (!isValidAppRole(nextRole)) {
      return false;
    }
    const existing = this.tokens.get(id);
    if (!existing || existing.revokedAt) return false;
    this.tokens.set(id, {
      ...existing,
      role: nextRole,
    });
    this.saveToStorage();
    return true;
  }

  public async updateTokenRoleAsync(
    id: string,
    nextRole: AppRole,
    tenantId = this.defaultTenantId,
  ): Promise<boolean> {
    if (!this.persistence) {
      return this.updateTokenRole(id, nextRole);
    }
    if (!isValidAppRole(nextRole)) {
      return false;
    }
    return this.persistence.updateTokenRole(resolveTenantId(tenantId), id, nextRole);
  }

  public rotateToken(id: string): { id: string; newRawToken: string; expiresAt?: string; tenantId: string } {
    this.assertStandaloneMode();
    const existing = this.tokens.get(id);
    if (!existing) {
      throw new Error(`Token with ID ${id} not found in Token Vault.`);
    }

    const tenantId = resolveTenantId(existing.tenantId ?? this.defaultTenantId);
    if (!isValidAppRole(existing.role)) {
      throw new Error(`Token ${id} holds invalid role metadata and cannot be rotated.`);
    }

    this.tokens.set(id, {
      ...existing,
      revokedAt: new Date().toISOString(),
    });

    securityEvents.emitTokenLifecycle('token_rotated', id);

    const newId = `${id}-rotated-${Date.now()}`;
    const created = this.createToken(existing.name, newId, {
      tenantId,
      userId: existing.userId,
      role: existing.role,
      baseRole: isValidAppRole(existing.baseRole) ? existing.baseRole : existing.role,
      authType: existing.authType,
      expiresInMs: existing.expiresAt ? Math.max(60_000, Date.parse(existing.expiresAt) - Date.now()) : undefined,
    });
    return { id: newId, newRawToken: created.rawToken, expiresAt: created.expiresAt, tenantId };
  }

  public async rotateTokenAsync(
    id: string,
    tenantId = this.defaultTenantId,
  ): Promise<{ id: string; newRawToken: string; expiresAt?: string; tenantId: string }> {
    if (!this.persistence) {
      return this.rotateToken(id);
    }
    const tid = resolveTenantId(tenantId);
    const existing = await this.persistence.getTokenById(tid, id);
    if (!existing) {
      throw new Error(`Token with ID ${id} not found in Token Vault.`);
    }
    if (!isValidAppRole(existing.role)) {
      throw new Error(`Token ${id} holds invalid role metadata and cannot be rotated.`);
    }

    const newId = `${id}-rotated-${Date.now()}`;
    const newRawToken = this.mintPrefixedSecret(TOKEN_PREFIX, tid);
    const nowIso = new Date().toISOString();
    const expiresAt = existing.expiresAt
      ? new Date(Date.now() + Math.max(60_000, Date.parse(existing.expiresAt) - Date.now())).toISOString()
      : undefined;

    const ok = await this.persistence.rotateToken(
      tid,
      id,
      {
        tenantId: tid,
        id: newId,
        name: existing.name,
        tokenHash: this.hashSecret(newRawToken),
        userId: existing.userId,
        role: existing.role,
        baseRole: existing.baseRole,
        authType: existing.authType,
        createdAt: nowIso,
        ...(expiresAt ? { expiresAt } : {}),
      },
      nowIso,
    );
    if (!ok) {
      throw new Error(`Token with ID ${id} could not be rotated.`);
    }

    securityEvents.emitTokenLifecycle('token_rotated', id);
    return { id: newId, newRawToken, expiresAt, tenantId: tid };
  }

  public revokeToken(id: string): boolean {
    this.assertStandaloneMode();
    const existing = this.tokens.get(id);
    if (!existing) return false;

    this.tokens.set(id, {
      ...existing,
      revokedAt: new Date().toISOString(),
    });

    this.saveToStorage();
    securityEvents.emitTokenLifecycle('token_revoked', id);
    return true;
  }

  public async revokeTokenAsync(id: string, tenantId = this.defaultTenantId): Promise<boolean> {
    if (!this.persistence) {
      return this.revokeToken(id);
    }
    const ok = await this.persistence.revokeToken(resolveTenantId(tenantId), id, new Date().toISOString());
    if (ok) {
      securityEvents.emitTokenLifecycle('token_revoked', id);
    }
    return ok;
  }

  public revokeTokensForUser(userId: string): number {
    this.assertStandaloneMode();
    let count = 0;
    const nowIso = new Date().toISOString();
    for (const [id, record] of this.tokens.entries()) {
      if (record.userId === userId && !record.revokedAt) {
        this.tokens.set(id, { ...record, revokedAt: nowIso });
        securityEvents.emitTokenLifecycle('token_revoked', id);
        count++;
      }
    }
    if (count > 0) {
      this.saveToStorage();
    }
    return count;
  }

  public async revokeTokensForUserAsync(userId: string, tenantId = this.defaultTenantId): Promise<number> {
    if (!this.persistence) {
      return this.revokeTokensForUser(userId);
    }
    const count = await this.persistence.revokeTokensForUser(
      resolveTenantId(tenantId),
      userId,
      new Date().toISOString(),
    );
    if (count > 0) {
      securityEvents.emitTokenLifecycle('token_revoked', `user:${userId}`);
    }
    return count;
  }

  public listTokens(userId?: string): readonly Omit<StoredTokenRecord, 'tokenHash'>[] {
    this.assertStandaloneMode();
    return Array.from(this.tokens.values())
      .filter((record) => (!userId ? true : record.userId === userId))
      .map(({ tokenHash: _omit, ...rest }) => rest);
  }

  public async listTokensAsync(
    userId?: string,
    tenantId = this.defaultTenantId,
  ): Promise<readonly Omit<StoredTokenRecord, 'tokenHash'>[]> {
    if (!this.persistence) {
      return this.listTokens(userId);
    }
    const rows = await this.persistence.listTokens(resolveTenantId(tenantId), userId);
    return rows.map(({ tokenHash: _omit, ...rest }) => rest);
  }

  public async issueStreamTicketAsync(options: IssueStreamTicketOptions): Promise<IssuedStreamTicket> {
    const tenantId = resolveTenantId(options.tenantId ?? this.defaultTenantId);
    if (!isValidAppRole(options.role)) {
      throw new Error('INVALID_ROLE');
    }
    const baseRole = options.baseRole ?? options.role;
    if (!isValidAppRole(baseRole)) {
      throw new Error('INVALID_ROLE');
    }
    const rawTtl = options.ttlMs ?? DEFAULT_STREAM_TICKET_TTL_MS;
    const ttlMs = Math.max(MIN_STREAM_TICKET_TTL_MS, Math.min(MAX_STREAM_TICKET_TTL_MS, rawTtl));
    const ticketId = `stk-${Date.now().toString(36)}-${randomBytes(6).toString('hex')}`;
    const ticket = this.mintPrefixedSecret(TICKET_PREFIX, tenantId);
    const createdAt = new Date().toISOString();
    const expiresAt = new Date(Date.now() + ttlMs).toISOString();

    const record: PersistedStreamTicketRecord = {
      tenantId,
      id: ticketId,
      ticketHash: this.hashSecret(ticket),
      channel: options.channel,
      ...(options.resourceId ? { resourceId: options.resourceId } : {}),
      userId: options.userId,
      role: options.role,
      baseRole,
      expiresAt,
      createdAt,
    };

    if (this.persistence) {
      await this.persistence.createStreamTicket(record);
    } else {
      this.standaloneTickets.set(ticketId, record);
    }

    return {
      ticket,
      ticketId,
      expiresAt,
      ttlMs,
      channel: options.channel,
      resourceId: options.resourceId ?? null,
      tenantId,
    };
  }

  public async consumeStreamTicketAsync(
    rawTicket: string,
    channel: StreamTicketChannel,
    resourceId?: string,
    explicitTenantHint?: string,
  ): Promise<PersistedStreamTicketRecord | null> {
    if (!rawTicket || typeof rawTicket !== 'string') {
      return null;
    }

    const tenantHint = extractTicketTenantHint(rawTicket) ?? explicitTenantHint ?? this.defaultTenantId;
    const tenantId = resolveTenantId(tenantHint);
    const ticketHash = this.hashSecret(rawTicket);
    const nowIso = new Date().toISOString();

    if (this.persistence) {
      return this.persistence.consumeStreamTicket(tenantId, ticketHash, channel, resourceId, nowIso);
    }

    const nowMs = Date.parse(nowIso);
    for (const [id, rec] of this.standaloneTickets.entries()) {
      if (rec.tenantId !== tenantId || rec.channel !== channel || rec.ticketHash !== ticketHash) {
        continue;
      }
      if (rec.usedAt || Date.parse(rec.expiresAt) <= nowMs) {
        return null;
      }
      if (rec.resourceId && rec.resourceId !== (resourceId ?? '')) {
        return null;
      }
      const consumed: PersistedStreamTicketRecord = { ...rec, usedAt: nowIso };
      this.standaloneTickets.set(id, consumed);
      return { ...consumed };
    }
    return null;
  }
}

export const tokenVault = new TokenVault();
