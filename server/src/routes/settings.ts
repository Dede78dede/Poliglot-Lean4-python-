/**
 * Settings API Routes (Sprint 3 S3.5: AES-256-GCM V2 + Scrypt KDF + AAD + Fail-Closed Quarantine)
 *
 * Implements:
 * - GET /api/v1/settings
 * - PUT /api/v1/settings (Zod-validated, Admin RBAC, preserves masked server secrets)
 * - POST /api/v1/settings/export (Masked secrets)
 * - POST /api/v1/settings/import (Zod-validated, Admin RBAC, preserves masked server secrets)
 * - POST /api/v1/settings/recover (Admin RBAC, manual quarantine recovery)
 */

import { Router, type Request, type Response } from 'express';
import { PolyglotSettingsSchema } from '../../../shared/settings/settings-schema';
import type { PolyglotSettings } from '../../../shared/settings/settings-types';
import { APP_ROLES } from '../../../shared/auth/roles';
import { extractRequestTenantId, requireRole, type AuthenticatedRequest } from '../middleware/auth';
import { validateRequest, getValidated } from '../middleware/validate-request';
import { sendProblemCode } from '../middleware/error-handler';
import { resolveTenantId, type PersistenceStore } from '../persistence/persistence-types';
import {
  RecoverSettingsSchema,
  SETTINGS_STORAGE_PATH,
  SettingsQuarantinedError,
  cloneDefaultSettings,
  loadTenantSettingsStrict,
  mergePreservingSecrets,
  resolveActiveQuarantineForRecovery,
  sanitizeSettingsForResponse,
  saveTenantSettings,
  sendQuarantinedResponse,
  syncFlagsToRegistry,
  writeDiskQuarantine,
  type CreateSettingsRouterOptions,
  type RecoverSettingsBody,
} from './helpers/settings-helpers';

export type {
  CreateSettingsRouterOptions,
  EncryptedSettingsEnvelopeV2,
} from './helpers/settings-helpers';
export {
  encryptSettingsPayload,
  decryptSettingsPayload,
  mergePreservingSecrets,
  sanitizeSettingsForResponse,
} from './helpers/settings-helpers';

async function handleSaveOrImportSettings(
  req: Request,
  res: Response,
  storagePath: string,
  persistence?: PersistenceStore,
): Promise<void> {
  const tenantId = extractRequestTenantId(req);
  const { body } = getValidated<Record<string, string>, Record<string, unknown>, PolyglotSettings>(res);
  try {
    const previous = await loadTenantSettingsStrict(tenantId, storagePath, persistence);
    const merged = mergePreservingSecrets(body, previous);
    syncFlagsToRegistry(merged.flags);
    await saveTenantSettings(tenantId, merged, storagePath, persistence);
    res.status(200).json({
      success: true,
      settings: sanitizeSettingsForResponse(merged),
    });
  } catch (err) {
    if (err instanceof SettingsQuarantinedError) {
      sendQuarantinedResponse(req, res, err);
      return;
    }
    throw err;
  }
}

export function createSettingsRouter(
  storagePathOrOptions: string | CreateSettingsRouterOptions = SETTINGS_STORAGE_PATH,
): Router {
  const router = Router();
  const storagePath =
    typeof storagePathOrOptions === 'string'
      ? storagePathOrOptions
      : (storagePathOrOptions.storagePath ?? SETTINGS_STORAGE_PATH);
  const persistence =
    typeof storagePathOrOptions === 'string' ? undefined : storagePathOrOptions.persistence;

  const readSettingsGuard = requireRole(
    APP_ROLES.ADMIN,
    APP_ROLES.VERIFIER,
    APP_ROLES.COLLABORATOR,
    APP_ROLES.VIEWER,
  );

  router.get('/', readSettingsGuard, async (req: Request, res: Response): Promise<void> => {
    const authReq = req as AuthenticatedRequest;
    const tenantId = extractRequestTenantId(req);
    try {
      const activeSettings = await loadTenantSettingsStrict(tenantId, storagePath, persistence);
      res.status(200).json({
        settings: sanitizeSettingsForResponse(activeSettings),
        editable: authReq.userRole === APP_ROLES.ADMIN,
      });
    } catch (err) {
      if (err instanceof SettingsQuarantinedError) {
        sendQuarantinedResponse(req, res, err);
        return;
      }
      throw err;
    }
  });

  router.put(
    '/',
    requireRole(APP_ROLES.ADMIN),
    validateRequest({ body: PolyglotSettingsSchema }),
    (req: Request, res: Response): Promise<void> =>
      handleSaveOrImportSettings(req, res, storagePath, persistence),
  );

  router.post('/export', readSettingsGuard, async (req: Request, res: Response): Promise<void> => {
    const tenantId = extractRequestTenantId(req);
    try {
      const activeSettings = await loadTenantSettingsStrict(tenantId, storagePath, persistence);
      const sanitized = sanitizeSettingsForResponse(activeSettings);
      res.setHeader('Content-Type', 'application/json');
      res.setHeader('Content-Disposition', 'attachment; filename="polyglot-settings.json"');
      res.status(200).send(JSON.stringify(sanitized, null, 2));
    } catch (err) {
      if (err instanceof SettingsQuarantinedError) {
        sendQuarantinedResponse(req, res, err);
        return;
      }
      throw err;
    }
  });

  router.post(
    '/import',
    requireRole(APP_ROLES.ADMIN),
    validateRequest({ body: PolyglotSettingsSchema }),
    (req: Request, res: Response): Promise<void> =>
      handleSaveOrImportSettings(req, res, storagePath, persistence),
  );

  router.post(
    '/recover',
    requireRole(APP_ROLES.ADMIN),
    validateRequest({ body: RecoverSettingsSchema }),
    async (req: Request, res: Response): Promise<void> => {
      const tid = resolveTenantId(extractRequestTenantId(req));
      const { body } = getValidated<Record<string, string>, Record<string, unknown>, RecoverSettingsBody>(res);
      const activeQuarantine = await resolveActiveQuarantineForRecovery(tid, storagePath, persistence);

      if (!activeQuarantine) {
        sendProblemCode(req, res, 'RESOURCE_NOT_FOUND', {
          detail: `No quarantined settings record found for tenant '${tid}'.`,
        });
        return;
      }

      const nextSettings: PolyglotSettings =
        body.action === 'restore_payload' && body.payload
          ? body.payload
          : cloneDefaultSettings();
      const recoveredAtIso = new Date().toISOString();

      await saveTenantSettings(tid, nextSettings, storagePath, persistence);
      if (persistence) {
        await persistence.markQuarantineRecovered(tid, activeQuarantine.id, recoveredAtIso);
      } else {
        writeDiskQuarantine(storagePath, { ...activeQuarantine, recoveredAt: recoveredAtIso });
      }
      syncFlagsToRegistry(nextSettings.flags);

      res.status(200).json({
        recovered: true,
        quarantineId: activeQuarantine.id,
        action: body.action,
        recoveredAt: recoveredAtIso,
        settings: sanitizeSettingsForResponse(nextSettings),
      });
    },
  );

  return router;
}
