/**
 * Fail-Closed Atomic Storage Helper for TokenVault Standalone Mode (Sprint 3 PER-05)
 */

import { randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createLogger } from '../../../../shared/logging/logger';
import { isValidAppRole, type AppRole } from '../../../../shared/auth/roles';
import { TENANT_ID_REGEX, resolveTenantId } from '../../persistence/persistence-types';

const logger = createLogger('token-vault-storage');

export interface TokenStorageEntry {
  readonly id: string;
  readonly tokenHash: string;
  readonly tenantId?: string;
}

export interface EvaluatableTokenRecord {
  readonly id: string;
  readonly tenantId?: string;
  readonly tokenHash: string;
  readonly userId?: string;
  readonly role?: unknown;
  readonly baseRole?: unknown;
  readonly authType?: 'session' | 'api-key';
  readonly expiresAt?: string;
  readonly revokedAt?: string;
}

export interface EvaluatedTokenResult {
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

export function evaluateStoredTokenRecord(
  record: EvaluatableTokenRecord,
  testHashBuffer: Buffer,
  now: number,
  defaultTenantId: string,
): EvaluatedTokenResult | null {
  if (record.revokedAt) return null;

  const recordBuffer = Buffer.from(record.tokenHash, 'hex');
  if (testHashBuffer.length !== recordBuffer.length || !timingSafeEqual(testHashBuffer, recordBuffer)) {
    return null;
  }

  const tenantId = resolveTenantId(record.tenantId ?? defaultTenantId);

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

export function readTokenVaultFileOrQuarantine<T extends TokenStorageEntry>(
  storagePath: string,
  defaultTenantId: string,
): Map<string, T> | null {
  if (!fs.existsSync(storagePath)) {
    return null;
  }

  let parsed: unknown;
  try {
    const data = fs.readFileSync(storagePath, 'utf-8');
    parsed = JSON.parse(data);
    if (!Array.isArray(parsed)) {
      throw new Error('Token vault storage root must be a JSON array');
    }
  } catch (err) {
    const quarantinePath = `${storagePath}.corrupt-${Date.now()}`;
    try {
      fs.renameSync(storagePath, quarantinePath);
    } catch (renameErr) {
      logger.warn(
        `Failed to quarantine corrupt token file ${storagePath}: ${renameErr instanceof Error ? renameErr.message : String(renameErr)}`,
      );
    }
    throw new Error(
      `TOKEN_VAULT_CORRUPTED: Failed to parse ${storagePath} (${err instanceof Error ? err.message : String(err)}). Quarantined at ${quarantinePath}.`,
      { cause: err },
    );
  }

  const tokens = new Map<string, T>();
  for (const item of parsed as T[]) {
    if (item && typeof item.id === 'string' && typeof item.tokenHash === 'string') {
      tokens.set(item.id, {
        ...item,
        tenantId: item.tenantId ?? defaultTenantId,
      });
    }
  }
  return tokens;
}

export function writeTokenVaultFileAtomic<T>(storagePath: string, tokens: Map<string, T>): void {
  const dir = path.dirname(storagePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const tmpPath = `${storagePath}.tmp-${process.pid}-${randomBytes(6).toString('hex')}`;
  const list = Array.from(tokens.values());
  try {
    fs.writeFileSync(tmpPath, JSON.stringify(list, null, 2), { encoding: 'utf-8', mode: 0o600 });
    fs.renameSync(tmpPath, storagePath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) {
        fs.unlinkSync(tmpPath);
      }
    } catch (cleanupErr) {
      logger.warn(
        `Failed to clean temp token file ${tmpPath}: ${cleanupErr instanceof Error ? cleanupErr.message : String(cleanupErr)}`,
      );
    }
    throw new Error(
      `TOKEN_VAULT_PERSIST_FAILED: Unable to persist ${storagePath} (${err instanceof Error ? err.message : String(err)})`,
      { cause: err },
    );
  }
}
