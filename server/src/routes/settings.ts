/**
 * Settings API Routes (Sprint 11.0.2 + AES-256-GCM Encrypted Persistence & RBAC Guard)
 *
 * Implements:
 * - GET /api/v1/settings
 * - PUT /api/v1/settings (Zod-validated, Admin RBAC, preserves masked server secrets)
 * - POST /api/v1/settings/export (Masked secrets)
 * - POST /api/v1/settings/import (Zod-validated, Admin RBAC, preserves masked server secrets)
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Router, type Request, type Response } from 'express';
import { PolyglotSettingsSchema } from '../../../shared/settings/settings-schema';
import {
  DEFAULT_SETTINGS,
  SETTINGS_MASKED_SECRET_PLACEHOLDER,
  type AiProviderConfig,
  type PolyglotSettings,
} from '../../../shared/settings/settings-types';
import { featureFlagRegistry } from '../../../shared/flags/feature-flag-registry';
import { APP_ROLES } from '../../../shared/auth/roles';
import { extractRequestTenantId, requireRole, type AuthenticatedRequest } from '../middleware/auth';
import { validateRequest, getValidated } from '../middleware/validate-request';
import type { PersistenceStore, SyncPersistenceBridge } from '../persistence/persistence-types';

export interface CreateSettingsRouterOptions {
  readonly storagePath?: string;
  readonly persistence?: PersistenceStore;
}

const SETTINGS_STORAGE_PATH = path.resolve('data/settings.json');
const SETTINGS_KEY_SALT = 'polyglot-settings-aes256-gcm-v1';

interface EncryptedSettingsEnvelope {
  readonly encrypted: true;
  readonly alg: 'aes-256-gcm';
  readonly iv: string;
  readonly tag: string;
  readonly ciphertext: string;
}

let cachedEnvSeed: string | undefined;
let cachedEnvKey: Buffer | undefined;
const fallbackEphemeralKeyMap = new Map<string, Buffer>();

function resolveKeyfilePath(storagePath: string): { dir: string; keyPath: string } {
  const resolvedStorage = path.resolve(storagePath);
  const dir = path.dirname(resolvedStorage);
  const keyPath = path.resolve(dir, '.settings.key');
  if (!keyPath.startsWith(dir + path.sep)) {
    throw new Error('SETTINGS_KEYFILE_PATH_ESCAPE');
  }
  return { dir, keyPath };
}

function getEncryptionKey(storagePath = SETTINGS_STORAGE_PATH): Buffer {
  const configured = process.env['POLYGLOT_SETTINGS_ENCRYPTION_KEY']?.trim();
  if (configured) {
    if (cachedEnvKey && cachedEnvSeed === configured) {
      return cachedEnvKey;
    }
    cachedEnvSeed = configured;
    cachedEnvKey = crypto.scryptSync(configured, SETTINGS_KEY_SALT, 32);
    return cachedEnvKey;
  }

  if (process.env['NODE_ENV'] === 'production') {
    throw new Error(
      'CRITICAL SECURITY VIOLATION: POLYGLOT_SETTINGS_ENCRYPTION_KEY is required in production.',
    );
  }

  const { dir, keyPath } = resolveKeyfilePath(storagePath);

  try {
    if (fs.existsSync(keyPath)) {
      const hex = fs.readFileSync(keyPath, 'utf-8').trim();
      if (/^[0-9a-f]{64}$/i.test(hex)) {
        return Buffer.from(hex, 'hex');
      }
    }
  } catch {
    // Fall through to generate a fresh local keyfile
  }

  const fallbackCached = fallbackEphemeralKeyMap.get(keyPath);
  if (fallbackCached) {
    return fallbackCached;
  }

  const generated = crypto.randomBytes(32);
  try {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(keyPath, generated.toString('hex'), {
      encoding: 'utf-8',
      mode: 0o600,
    });
    fs.chmodSync(keyPath, 0o600);
    return generated;
  } catch {
    // Best-effort in read-only test contexts; keep cached in RAM for that path
    fallbackEphemeralKeyMap.set(keyPath, generated);
    return generated;
  }
}

function isEncryptedEnvelope(value: unknown): value is EncryptedSettingsEnvelope {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    record['encrypted'] === true &&
    record['alg'] === 'aes-256-gcm' &&
    typeof record['iv'] === 'string' &&
    typeof record['tag'] === 'string' &&
    typeof record['ciphertext'] === 'string'
  );
}

export function encryptSettingsPayload(
  settings: PolyglotSettings,
  storagePath = SETTINGS_STORAGE_PATH,
): string {
  const key = getEncryptionKey(storagePath);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const plaintext = Buffer.from(JSON.stringify(settings), 'utf-8');
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();

  const envelope: EncryptedSettingsEnvelope = {
    encrypted: true,
    alg: 'aes-256-gcm',
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    ciphertext: ciphertext.toString('base64'),
  };
  return JSON.stringify(envelope, null, 2);
}

export function decryptSettingsPayload(
  rawJson: unknown,
  storagePath = SETTINGS_STORAGE_PATH,
): PolyglotSettings | null {
  if (isEncryptedEnvelope(rawJson)) {
    const key = getEncryptionKey(storagePath);
    const iv = Buffer.from(rawJson.iv, 'base64');
    const tag = Buffer.from(rawJson.tag, 'base64');
    const ciphertext = Buffer.from(rawJson.ciphertext, 'base64');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf-8');
    const parsed = PolyglotSettingsSchema.safeParse(JSON.parse(plaintext));
    return parsed.success ? parsed.data : null;
  }

  // Backward-compatible load for legacy unencrypted JSON payloads
  const parsed = PolyglotSettingsSchema.safeParse(rawJson);
  return parsed.success ? parsed.data : null;
}

export function mergePreservingSecrets(
  incoming: PolyglotSettings,
  existing: PolyglotSettings
): PolyglotSettings {
  const mergedProviders: Record<string, AiProviderConfig> = {};
  for (const [id, prov] of Object.entries(incoming.providers)) {
    if (prov.apiKey === SETTINGS_MASKED_SECRET_PLACEHOLDER) {
      const existingKey = existing.providers[id]?.apiKey;
      if (existingKey !== undefined) {
        mergedProviders[id] = { ...prov, apiKey: existingKey };
      } else {
        const { apiKey: _dropped, ...rest } = prov;
        mergedProviders[id] = rest;
      }
    } else {
      mergedProviders[id] = prov;
    }
  }

  const resolvedBearer =
    incoming.mcp.bearerToken === SETTINGS_MASKED_SECRET_PLACEHOLDER
      ? (existing.mcp.bearerToken ?? '')
      : incoming.mcp.bearerToken;

  return {
    ...incoming,
    providers: mergedProviders,
    mcp: {
      ...incoming.mcp,
      bearerToken: resolvedBearer,
    },
  };
}

export function sanitizeSettingsForResponse(settings: PolyglotSettings): PolyglotSettings {
  const providers = { ...settings.providers };
  for (const [id, prov] of Object.entries(providers)) {
    if (prov?.apiKey) {
      providers[id] = { ...prov, apiKey: SETTINGS_MASKED_SECRET_PLACEHOLDER };
    }
  }
  return {
    ...settings,
    providers,
    mcp: {
      ...settings.mcp,
      bearerToken: settings.mcp.bearerToken ? SETTINGS_MASKED_SECRET_PLACEHOLDER : '',
    },
  };
}

function loadSettingsFromDisk(storagePath = SETTINGS_STORAGE_PATH): PolyglotSettings {
  const fallback: PolyglotSettings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
  try {
    if (!fs.existsSync(storagePath)) {
      return fallback;
    }
    const raw = fs.readFileSync(storagePath, 'utf-8');
    const decrypted = decryptSettingsPayload(JSON.parse(raw), storagePath);
    if (decrypted) {
      return decrypted;
    }
  } catch {
    // Ignore decrypt/parse error and fall back to defaults
  }
  return fallback;
}

function saveSettingsToDisk(settings: PolyglotSettings, storagePath = SETTINGS_STORAGE_PATH): void {
  try {
    const dir = path.dirname(storagePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(storagePath, encryptSettingsPayload(settings, storagePath), {
      encoding: 'utf-8',
      mode: 0o600,
    });
  } catch {
    // Best-effort in read-only test contexts
  }
}

function syncFlagsToRegistry(flags: Readonly<Record<string, boolean>>): void {
  for (const [k, v] of Object.entries(flags)) {
    try {
      featureFlagRegistry.set(k as Parameters<typeof featureFlagRegistry.set>[0], Boolean(v));
    } catch {
      // Ignore unknown flags gracefully
    }
  }
}

function loadTenantSettings(
  tenantId: string,
  storagePath: string,
  persistenceSync?: SyncPersistenceBridge,
): PolyglotSettings {
  if (persistenceSync) {
    const fallback: PolyglotSettings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
    try {
      const row = persistenceSync.getSettingsSync(tenantId);
      if (!row) return fallback;
      const decrypted = decryptSettingsPayload(JSON.parse(row.payloadJson), storagePath);
      return decrypted ?? fallback;
    } catch {
      return fallback;
    }
  }
  return loadSettingsFromDisk(storagePath);
}

function saveTenantSettings(
  tenantId: string,
  settings: PolyglotSettings,
  storagePath: string,
  persistenceSync?: SyncPersistenceBridge,
): void {
  if (persistenceSync) {
    persistenceSync.saveSettingsSync({
      tenantId,
      payloadJson: encryptSettingsPayload(settings, storagePath),
      updatedAt: new Date().toISOString(),
    });
    return;
  }
  saveSettingsToDisk(settings, storagePath);
}

export function createSettingsRouter(
  storagePathOrOptions: string | CreateSettingsRouterOptions = SETTINGS_STORAGE_PATH,
): Router {
  const router = Router();
  const storagePath =
    typeof storagePathOrOptions === 'string'
      ? storagePathOrOptions
      : (storagePathOrOptions.storagePath ?? SETTINGS_STORAGE_PATH);
  const persistenceSync =
    typeof storagePathOrOptions === 'string' ? undefined : storagePathOrOptions.persistence?.sync;

  let diskSettingsCache: PolyglotSettings | null = persistenceSync
    ? null
    : loadSettingsFromDisk(storagePath);

  const readSettingsGuard = requireRole(
    APP_ROLES.ADMIN,
    APP_ROLES.VERIFIER,
    APP_ROLES.COLLABORATOR,
    APP_ROLES.VIEWER
  );

  // GET /api/v1/settings
  router.get('/', readSettingsGuard, (req: Request, res: Response) => {
    const authReq = req as AuthenticatedRequest;
    const tenantId = extractRequestTenantId(req);
    const activeSettings = persistenceSync
      ? loadTenantSettings(tenantId, storagePath, persistenceSync)
      : (diskSettingsCache ?? loadSettingsFromDisk(storagePath));
    res.status(200).json({
      settings: sanitizeSettingsForResponse(activeSettings),
      editable: authReq.userRole === APP_ROLES.ADMIN,
    });
  });

  // PUT /api/v1/settings
  router.put(
    '/',
    requireRole(APP_ROLES.ADMIN),
    validateRequest({ body: PolyglotSettingsSchema }),
    (req: Request, res: Response): void => {
      const tenantId = extractRequestTenantId(req);
      const { body } = getValidated<Record<string, string>, Record<string, unknown>, PolyglotSettings>(res);
      const previous = persistenceSync
        ? loadTenantSettings(tenantId, storagePath, persistenceSync)
        : (diskSettingsCache ?? loadSettingsFromDisk(storagePath));
      const merged = mergePreservingSecrets(body, previous);
      syncFlagsToRegistry(merged.flags);
      if (!persistenceSync) {
        diskSettingsCache = merged;
      }
      saveTenantSettings(tenantId, merged, storagePath, persistenceSync);
      res.status(200).json({
        success: true,
        settings: sanitizeSettingsForResponse(merged),
      });
    }
  );

  // POST /api/v1/settings/export (always returns masked secrets)
  router.post('/export', readSettingsGuard, (req: Request, res: Response) => {
    const tenantId = extractRequestTenantId(req);
    const activeSettings = persistenceSync
      ? loadTenantSettings(tenantId, storagePath, persistenceSync)
      : (diskSettingsCache ?? loadSettingsFromDisk(storagePath));
    const sanitized = sanitizeSettingsForResponse(activeSettings);
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Content-Disposition', 'attachment; filename="polyglot-settings.json"');
    res.status(200).send(JSON.stringify(sanitized, null, 2));
  });

  // POST /api/v1/settings/import
  router.post(
    '/import',
    requireRole(APP_ROLES.ADMIN),
    validateRequest({ body: PolyglotSettingsSchema }),
    (req: Request, res: Response): void => {
      const tenantId = extractRequestTenantId(req);
      const { body } = getValidated<Record<string, string>, Record<string, unknown>, PolyglotSettings>(res);
      const previous = persistenceSync
        ? loadTenantSettings(tenantId, storagePath, persistenceSync)
        : (diskSettingsCache ?? loadSettingsFromDisk(storagePath));
      const merged = mergePreservingSecrets(body, previous);
      syncFlagsToRegistry(merged.flags);
      if (!persistenceSync) {
        diskSettingsCache = merged;
      }
      saveTenantSettings(tenantId, merged, storagePath, persistenceSync);
      res.status(200).json({
        success: true,
        settings: sanitizeSettingsForResponse(merged),
      });
    }
  );

  return router;
}
