/**
 * Encryption, keyfile confinement, quarantine, and secret-preservation helpers
 * for `/api/v1/settings` routes.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { PolyglotSettingsSchema } from '../../../../shared/settings/settings-schema';
import {
  DEFAULT_SETTINGS,
  SETTINGS_MASKED_SECRET_PLACEHOLDER,
  type AiProviderConfig,
  type PolyglotSettings,
} from '../../../../shared/settings/settings-types';
import { featureFlagRegistry } from '../../../../shared/flags/feature-flag-registry';
import { createLogger } from '../../../../shared/logging/logger';
import { deepCloneValue, safeParseJson } from '../../../../shared/utils/json';
import { sendProblem } from '../../middleware/error-handler';
import { extractCorrelationId } from '../../middleware/validate-request';
import {
  DEFAULT_TENANT_ID,
  resolveTenantId,
  type PersistedSettingsQuarantineRecord,
  type PersistenceStore,
} from '../../persistence/persistence-types';

const logger = createLogger('settings-route');

export interface CreateSettingsRouterOptions {
  readonly storagePath?: string;
  readonly persistence?: PersistenceStore;
}

export interface EncryptedSettingsEnvelopeV2 {
  readonly version: 2;
  readonly algorithm: 'AES-256-GCM';
  readonly kdf: 'scrypt';
  readonly kdfSalt: string;
  readonly nonce: string;
  readonly authTag: string;
  readonly ciphertext: string;
  readonly tenantId: string;
  readonly schemaVersion: 1;
  readonly createdAt: string;
}

export const SETTINGS_STORAGE_PATH = path.resolve('data/settings.json');
const SETTINGS_KEY_LENGTH = 32;
const SETTINGS_SCRYPT_PARAMS = { N: 16384, r: 8, p: 1 } as const;

export const RecoverSettingsSchema = z
  .object({
    action: z.enum(['reset_to_defaults', 'restore_payload']),
    payload: PolyglotSettingsSchema.optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.action === 'restore_payload' && !val.payload) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['payload'],
        message: 'payload is required when action is restore_payload',
      });
    }
  });

export type RecoverSettingsBody = z.infer<typeof RecoverSettingsSchema>;

const fallbackEphemeralSeedMap = new Map<string, string>();

export function cloneDefaultSettings(): PolyglotSettings {
  return deepCloneValue(DEFAULT_SETTINGS);
}

function resolveKeyfilePath(storagePath: string): { dir: string; keyPath: string } {
  const resolvedStorage = path.resolve(storagePath);
  const dir = path.dirname(resolvedStorage);
  const keyPath = path.resolve(dir, '.settings.key');
  if (!keyPath.startsWith(dir + path.sep)) {
    throw new Error('SETTINGS_KEYFILE_PATH_ESCAPE');
  }
  return { dir, keyPath };
}

function resolveQuarantineFilePath(storagePath: string): string {
  const resolvedStorage = path.resolve(storagePath);
  const dir = path.dirname(resolvedStorage);
  const qPath = path.resolve(`${resolvedStorage}.quarantine.json`);
  if (!qPath.startsWith(dir + path.sep)) {
    throw new Error('SETTINGS_QUARANTINE_PATH_ESCAPE');
  }
  return qPath;
}

export function writeFileAtomicSync(targetPath: string, content: string, mode = 0o600): void {
  const resolved = path.resolve(targetPath);
  const dir = path.dirname(resolved);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const tmpPath = `${resolved}.tmp-${process.pid}-${crypto.randomBytes(6).toString('hex')}`;
  try {
    fs.writeFileSync(tmpPath, content, { encoding: 'utf-8', mode });
    fs.renameSync(tmpPath, resolved);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) {
        fs.unlinkSync(tmpPath);
      }
    } catch (cleanupErr) {
      logger.warn(
        `Failed to remove temp settings file ${tmpPath}: ${cleanupErr instanceof Error ? cleanupErr.message : String(cleanupErr)}`,
      );
    }
    throw err;
  }
}

function getMasterSecretSeed(storagePath = SETTINGS_STORAGE_PATH): string {
  const configured = process.env['POLYGLOT_SETTINGS_ENCRYPTION_KEY']?.trim();
  if (configured) {
    return configured;
  }
  if (process.env['NODE_ENV'] === 'production') {
    throw new Error(
      'CRITICAL SECURITY VIOLATION: POLYGLOT_SETTINGS_ENCRYPTION_KEY is required in production.',
    );
  }

  const { keyPath } = resolveKeyfilePath(storagePath);
  if (fs.existsSync(keyPath)) {
    let hex: string;
    try {
      hex = fs.readFileSync(keyPath, 'utf-8').trim();
    } catch (err) {
      throw new Error(
        `SETTINGS_KEYFILE_CORRUPTED: Existing settings keyfile ${keyPath} is unreadable (${err instanceof Error ? err.message : String(err)}).`,
        { cause: err },
      );
    }
    if (/^[0-9a-f]{64}$/i.test(hex)) {
      return hex;
    }
    throw new Error(
      `SETTINGS_KEYFILE_CORRUPTED: Existing settings keyfile ${keyPath} does not contain a valid 64-hex key.`,
    );
  }

  const fallbackCached = fallbackEphemeralSeedMap.get(keyPath);
  if (fallbackCached) {
    return fallbackCached;
  }

  const generated = crypto.randomBytes(32).toString('hex');
  try {
    writeFileAtomicSync(keyPath, generated, 0o600);
    return generated;
  } catch {
    fallbackEphemeralSeedMap.set(keyPath, generated);
    return generated;
  }
}

function deriveEnvelopeKey(masterSeed: string, kdfSaltBase64: string): Buffer {
  const salt = Buffer.from(kdfSaltBase64, 'base64');
  if (salt.length < 8) {
    throw new Error('INVALID_SETTINGS_KDF_SALT');
  }
  return crypto.scryptSync(masterSeed, salt, SETTINGS_KEY_LENGTH, SETTINGS_SCRYPT_PARAMS);
}

function buildSettingsAad(tenantId: string, version = 2, schemaVersion = 1): Buffer {
  return Buffer.from(
    `polyglot-settings:v${version}:tenant:${tenantId}:schema:${schemaVersion}`,
    'utf-8',
  );
}

function isEncryptedEnvelopeV2(value: unknown): value is EncryptedSettingsEnvelopeV2 {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    record['version'] === 2 &&
    record['algorithm'] === 'AES-256-GCM' &&
    record['kdf'] === 'scrypt' &&
    typeof record['kdfSalt'] === 'string' &&
    typeof record['nonce'] === 'string' &&
    typeof record['authTag'] === 'string' &&
    typeof record['ciphertext'] === 'string' &&
    typeof record['tenantId'] === 'string' &&
    record['schemaVersion'] === 1 &&
    typeof record['createdAt'] === 'string'
  );
}

function isLegacyV1Envelope(value: unknown): boolean {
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

export interface SettingsDecryptInspection {
  readonly ok: boolean;
  readonly settings?: PolyglotSettings;
  readonly reason?: string;
  readonly versionDetected: number;
}

export function inspectAndDecryptSettings(
  rawJsonOrString: unknown,
  storagePath = SETTINGS_STORAGE_PATH,
  expectedTenantId = DEFAULT_TENANT_ID,
): SettingsDecryptInspection {
  const tid = resolveTenantId(expectedTenantId);
  let parsedObj: unknown = rawJsonOrString;
  if (typeof rawJsonOrString === 'string') {
    const parsed = safeParseJson(rawJsonOrString);
    if (!parsed.ok) {
      return { ok: false, reason: 'CORRUPT_SETTINGS_JSON', versionDetected: 0 };
    }
    parsedObj = parsed.value;
  }

  if (isLegacyV1Envelope(parsedObj)) {
    return { ok: false, reason: 'LEGACY_V1_ENVELOPE_UNSUPPORTED', versionDetected: 1 };
  }
  if (!isEncryptedEnvelopeV2(parsedObj)) {
    return {
      ok: false,
      reason: 'UNSUPPORTED_OR_PLAINTEXT_SETTINGS_PAYLOAD',
      versionDetected:
        typeof (parsedObj as Record<string, unknown> | null)?.['version'] === 'number'
          ? Number((parsedObj as Record<string, unknown>)['version'])
          : 0,
    };
  }
  if (parsedObj.tenantId !== tid) {
    return {
      ok: false,
      reason: `SETTINGS_TENANT_AAD_MISMATCH: expected '${tid}', got '${parsedObj.tenantId}'`,
      versionDetected: 2,
    };
  }

  try {
    const masterSeed = getMasterSecretSeed(storagePath);
    const key = deriveEnvelopeKey(masterSeed, parsedObj.kdfSalt);
    const nonce = Buffer.from(parsedObj.nonce, 'base64');
    const authTag = Buffer.from(parsedObj.authTag, 'base64');
    const ciphertext = Buffer.from(parsedObj.ciphertext, 'base64');
    if (nonce.length !== 12 || authTag.length !== 16) {
      return { ok: false, reason: 'INVALID_GCM_NONCE_OR_TAG_LENGTH', versionDetected: 2 };
    }
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, nonce);
    decipher.setAAD(buildSettingsAad(parsedObj.tenantId, parsedObj.version, parsedObj.schemaVersion));
    decipher.setAuthTag(authTag);
    const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf-8');
    const validated = PolyglotSettingsSchema.safeParse(JSON.parse(plaintext));
    if (!validated.success) {
      return { ok: false, reason: 'DECRYPTED_SETTINGS_SCHEMA_INVALID', versionDetected: 2 };
    }
    return { ok: true, settings: validated.data, versionDetected: 2 };
  } catch {
    return { ok: false, reason: 'SETTINGS_GCM_VERIFICATION_FAILED', versionDetected: 2 };
  }
}

export function encryptSettingsPayload(
  settings: PolyglotSettings,
  storagePath = SETTINGS_STORAGE_PATH,
  tenantId = DEFAULT_TENANT_ID,
): string {
  const tid = resolveTenantId(tenantId);
  const masterSeed = getMasterSecretSeed(storagePath);
  const kdfSalt = crypto.randomBytes(16).toString('base64');
  const key = deriveEnvelopeKey(masterSeed, kdfSalt);
  const nonce = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(buildSettingsAad(tid, 2, 1));
  const plaintext = Buffer.from(JSON.stringify(settings), 'utf-8');
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();

  const envelope: EncryptedSettingsEnvelopeV2 = {
    version: 2,
    algorithm: 'AES-256-GCM',
    kdf: 'scrypt',
    kdfSalt,
    nonce: nonce.toString('base64'),
    authTag: authTag.toString('base64'),
    ciphertext: ciphertext.toString('base64'),
    tenantId: tid,
    schemaVersion: 1,
    createdAt: new Date().toISOString(),
  };
  return JSON.stringify(envelope, null, 2);
}

export function decryptSettingsPayload(
  rawJson: unknown,
  storagePath = SETTINGS_STORAGE_PATH,
  expectedTenantId = DEFAULT_TENANT_ID,
): PolyglotSettings | null {
  const result = inspectAndDecryptSettings(rawJson, storagePath, expectedTenantId);
  return result.ok && result.settings ? result.settings : null;
}

export function mergePreservingSecrets(
  incoming: PolyglotSettings,
  existing: PolyglotSettings,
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
    mcp: { ...incoming.mcp, bearerToken: resolvedBearer },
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

export function syncFlagsToRegistry(flags: Readonly<Record<string, boolean>>): void {
  for (const [k, v] of Object.entries(flags)) {
    try {
      featureFlagRegistry.set(k as Parameters<typeof featureFlagRegistry.set>[0], Boolean(v));
    } catch {
      // Ignore unknown flags gracefully
    }
  }
}

export class SettingsQuarantinedError extends Error {
  public readonly quarantine: PersistedSettingsQuarantineRecord;

  constructor(quarantine: PersistedSettingsQuarantineRecord) {
    super(`SETTINGS_QUARANTINED: ${quarantine.reason}`);
    this.name = 'SettingsQuarantinedError';
    this.quarantine = quarantine;
  }
}

export function readDiskQuarantine(storagePath: string): PersistedSettingsQuarantineRecord | null {
  const qPath = resolveQuarantineFilePath(storagePath);
  if (!fs.existsSync(qPath)) {
    return null;
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(qPath, 'utf-8')) as PersistedSettingsQuarantineRecord;
    if (parsed && typeof parsed.id === 'string' && !parsed.recoveredAt) {
      return parsed;
    }
    return null;
  } catch {
    return {
      tenantId: DEFAULT_TENANT_ID,
      id: 'sq-corrupt-quarantine',
      reason: 'QUARANTINE_FILE_UNREADABLE',
      rawPayload: '',
      versionDetected: 0,
      detectedAt: new Date().toISOString(),
    };
  }
}

export function writeDiskQuarantine(
  storagePath: string,
  record: PersistedSettingsQuarantineRecord,
): void {
  writeFileAtomicSync(resolveQuarantineFilePath(storagePath), JSON.stringify(record, null, 2), 0o600);
}

export function createQuarantineRecord(
  tenantId: string,
  reason: string,
  rawPayload: string,
  versionDetected: number,
): PersistedSettingsQuarantineRecord {
  return {
    tenantId,
    id: `sq-${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}`,
    reason,
    rawPayload,
    versionDetected,
    detectedAt: new Date().toISOString(),
  };
}

export async function loadTenantSettingsStrict(
  tenantId: string,
  storagePath: string,
  persistence?: PersistenceStore,
): Promise<PolyglotSettings> {
  const tid = resolveTenantId(tenantId);

  if (persistence) {
    const activeQuarantine = await persistence.getQuarantinedSettings(tid);
    if (activeQuarantine) {
      throw new SettingsQuarantinedError(activeQuarantine);
    }
    const row = await persistence.getSettings(tid);
    if (!row) {
      return cloneDefaultSettings();
    }
    const inspected = inspectAndDecryptSettings(row.payloadJson, storagePath, tid);
    if (inspected.ok && inspected.settings) {
      return inspected.settings;
    }
    const record = createQuarantineRecord(
      tid,
      inspected.reason ?? 'SETTINGS_VERIFICATION_FAILED',
      row.payloadJson,
      inspected.versionDetected,
    );
    await persistence.quarantineSettings(record);
    throw new SettingsQuarantinedError(record);
  }

  const diskQuarantine = readDiskQuarantine(storagePath);
  if (diskQuarantine) {
    throw new SettingsQuarantinedError(diskQuarantine);
  }
  if (!fs.existsSync(storagePath)) {
    return cloneDefaultSettings();
  }
  const rawText = fs.readFileSync(storagePath, 'utf-8');
  const inspected = inspectAndDecryptSettings(rawText, storagePath, tid);
  if (inspected.ok && inspected.settings) {
    return inspected.settings;
  }
  const record = createQuarantineRecord(
    tid,
    inspected.reason ?? 'SETTINGS_VERIFICATION_FAILED',
    rawText,
    inspected.versionDetected,
  );
  writeDiskQuarantine(storagePath, record);
  throw new SettingsQuarantinedError(record);
}

export async function saveTenantSettings(
  tenantId: string,
  settings: PolyglotSettings,
  storagePath: string,
  persistence?: PersistenceStore,
): Promise<void> {
  const tid = resolveTenantId(tenantId);
  const encryptedJson = encryptSettingsPayload(settings, storagePath, tid);

  if (persistence) {
    await persistence.saveSettings({
      tenantId: tid,
      payloadJson: encryptedJson,
      updatedAt: new Date().toISOString(),
    });
    return;
  }
  writeFileAtomicSync(storagePath, encryptedJson, 0o600);
}

export function sendQuarantinedResponse(
  req: Request,
  res: Response,
  err: SettingsQuarantinedError,
): void {
  sendProblem(res, {
    type: 'https://polyglot.dev/errors/settings-quarantined',
    title: 'SETTINGS_QUARANTINED',
    status: 409,
    detail: `Settings payload failed strict V2 verification and has been quarantined (${err.quarantine.reason}). Admin recovery via POST /api/v1/settings/recover is required.`,
    code: 'SETTINGS_QUARANTINED',
    correlationId: extractCorrelationId(req),
    retryable: false,
    category: 'policy',
    quarantineId: err.quarantine.id,
    reason: err.quarantine.reason,
    versionDetected: err.quarantine.versionDetected,
    detectedAt: err.quarantine.detectedAt,
  });
}

export async function resolveActiveQuarantineForRecovery(
  tid: string,
  storagePath: string,
  persistence?: PersistenceStore,
): Promise<PersistedSettingsQuarantineRecord | null> {
  if (persistence) {
    const existing = await persistence.getQuarantinedSettings(tid);
    if (existing) return existing;
    const row = await persistence.getSettings(tid);
    if (!row) return null;
    const inspected = inspectAndDecryptSettings(row.payloadJson, storagePath, tid);
    if (inspected.ok) return null;
    const created = createQuarantineRecord(
      tid,
      inspected.reason ?? 'SETTINGS_VERIFICATION_FAILED',
      row.payloadJson,
      inspected.versionDetected,
    );
    await persistence.quarantineSettings(created);
    return created;
  }

  const existingDisk = readDiskQuarantine(storagePath);
  if (existingDisk) return existingDisk;
  if (!fs.existsSync(storagePath)) return null;
  const rawText = fs.readFileSync(storagePath, 'utf-8');
  const inspected = inspectAndDecryptSettings(rawText, storagePath, tid);
  if (inspected.ok) return null;
  const created = createQuarantineRecord(
    tid,
    inspected.reason ?? 'SETTINGS_VERIFICATION_FAILED',
    rawText,
    inspected.versionDetected,
  );
  writeDiskQuarantine(storagePath, created);
  return created;
}
