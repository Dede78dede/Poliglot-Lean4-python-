/**
 * Workspace Archive & Backup/Restore Router (Sprint 11.2.1, Task WA2)
 *
 * Implements endpoints:
 * - POST /api/v1/workspace/export
 * - POST /api/v1/workspace/inspect
 * - POST /api/v1/workspace/restore
 * Strictly adheres to Manifesto: no any, no enum, RFC 9457 errors.
 */

import { Router, type NextFunction, type Request, type Response } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { workspaceArchiveService } from '../services/workspace/workspace-archive-service';
import { featureFlagRegistry } from '../../../src/services/flags/feature-flag-registry';
import { BridgeError } from '../../../src/services/errors/bridge-error';
import { formatElanToolchain, TOOLCHAIN_VERSIONS } from '../../../shared/config/toolchain-policy';
import { getErrorMessage } from '../../../shared/errors/error-utils';
import { validateRequest, getValidated, extractCorrelationId } from '../middleware/validate-request';
import { sendProblem, sendProblemCode } from '../middleware/error-handler';

const ARCHIVE_BASE_DIR = path.resolve('/tmp/polyglot-archives');

const WorkspaceArchiveExportSchema = z.object({
  workspaceId: z.string().min(1),
  includeCollaboration: z.boolean().optional(),
  files: z.record(z.string(), z.union([z.string(), z.instanceof(Uint8Array)])).optional(),
});

const WorkspaceArchiveInspectSchema = z
  .object({
    archivePath: z.string().min(1).optional(),
    archiveBase64: z.string().min(1).optional(),
  })
  .refine((d) => Boolean(d.archiveBase64 || d.archivePath), {
    message: 'archivePath or archiveBase64 is required',
  });

const WorkspaceArchiveRestoreSchema = z
  .object({
    archivePath: z.string().min(1).optional(),
    archiveBase64: z.string().min(1).optional(),
    dryRun: z.boolean().optional(),
    conflictPolicy: z.enum(['overwrite', 'rename', 'fail', 'skip']).optional(),
    targetWorkspaceId: z.string().optional(),
  })
  .refine((d) => Boolean(d.archiveBase64 || d.archivePath), {
    message: 'archivePath or archiveBase64 is required',
  });

type WorkspaceExportBody = z.infer<typeof WorkspaceArchiveExportSchema>;
type WorkspaceInspectBody = z.infer<typeof WorkspaceArchiveInspectSchema>;
type WorkspaceRestoreBody = z.infer<typeof WorkspaceArchiveRestoreSchema>;

function ensureWorkspaceArchiveEnabled(req: Request, res: Response, next: NextFunction): void {
  if (!featureFlagRegistry.isEnabled('ENABLE_WORKSPACE_ARCHIVE')) {
    sendProblemCode(req, res, 'RESOURCE_NOT_FOUND', {
      error: 'FEATURE_DISABLED',
      detail: 'Workspace archive operation is disabled by feature flag ENABLE_WORKSPACE_ARCHIVE=false',
    });
    return;
  }
  next();
}

function resolveContainedArchivePath(rawPath: string, correlationId: string): string {
  const resolved = path.resolve(rawPath);
  if (resolved !== ARCHIVE_BASE_DIR && !resolved.startsWith(ARCHIVE_BASE_DIR + path.sep)) {
    throw new BridgeError('SANDBOX_POLICY_VIOLATION', correlationId, {
      detail: 'Archive path must reside strictly inside /tmp/polyglot-archives.',
    });
  }
  return resolved;
}

export function createWorkspaceArchiveRouter(): Router {
  const router = Router();

  // POST /api/v1/workspace/export
  router.post(
    '/export',
    ensureWorkspaceArchiveEnabled,
    validateRequest({ body: WorkspaceArchiveExportSchema }),
    async (req: Request, res: Response) => {
      const correlationId = extractCorrelationId(req);
      try {
        const { body } = getValidated<Record<string, string>, Record<string, unknown>, WorkspaceExportBody>(res);
        const { workspaceId, includeCollaboration, files } = body;
        const safeWorkspaceId = workspaceId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64) || 'workspace';

        const vfsFiles: Record<string, string | Uint8Array> = files ?? {
          'Main.lean': 'def hello : String := "world"',
          'lakefile.lean': 'import Lake\nopen Lake DSL\npackage test',
          'lean-toolchain': formatElanToolchain(TOOLCHAIN_VERSIONS.archiveDefault),
          'README.md': `# Workspace ${safeWorkspaceId}\nExported by Polyglot Code Studio`,
        };

        const result = workspaceArchiveService.exportWorkspace(
          { workspaceId: safeWorkspaceId, includeCollaboration: Boolean(includeCollaboration) },
          vfsFiles,
          {},
          correlationId
        );

        if (!fs.existsSync(ARCHIVE_BASE_DIR)) {
          fs.mkdirSync(ARCHIVE_BASE_DIR, { recursive: true });
        }
        const archiveFile = resolveContainedArchivePath(
          path.join(ARCHIVE_BASE_DIR, `${safeWorkspaceId}-${result.sha256.slice(0, 8)}.polyglot`),
          correlationId
        );
        fs.writeFileSync(archiveFile, result.archiveData);

        res.status(200).json({
          archivePath: archiveFile,
          sizeBytes: result.sizeBytes,
          sha256: result.sha256,
          fileCount: result.fileCount,
          manifest: result.manifest,
        });
      } catch (err: unknown) {
        if (err instanceof BridgeError) {
          sendProblem(res, err.toProblemDetails());
          return;
        }
        sendProblemCode(req, res, 'INTERNAL_SERVER_ERROR', { detail: getErrorMessage(err) });
      }
    }
  );

  // POST /api/v1/workspace/inspect
  router.post(
    '/inspect',
    ensureWorkspaceArchiveEnabled,
    validateRequest({ body: WorkspaceArchiveInspectSchema }),
    async (req: Request, res: Response) => {
      const correlationId = extractCorrelationId(req);
      try {
        const { body } = getValidated<Record<string, string>, Record<string, unknown>, WorkspaceInspectBody>(res);
        const { archivePath, archiveBase64 } = body;
        let archiveData: Uint8Array;

        if (archiveBase64) {
          archiveData = Buffer.from(archiveBase64, 'base64');
        } else if (archivePath) {
          const safePath = resolveContainedArchivePath(archivePath, correlationId);
          if (!fs.existsSync(safePath)) {
            sendProblemCode(req, res, 'RESOURCE_NOT_FOUND', {
              error: 'FILE_NOT_FOUND',
              detail: 'Archive file not found',
            });
            return;
          }
          archiveData = fs.readFileSync(safePath);
        } else {
          sendProblemCode(req, res, 'INVALID_JSON_INPUT', { detail: 'archivePath or archiveBase64 is required' });
          return;
        }

        const result = workspaceArchiveService.inspectArchive(archiveData, correlationId);
        if (!result.valid) {
          if (result.errors.some((e) => e.includes('newer than supported'))) {
            sendProblem(res, new BridgeError('WORKSPACE_ARCHIVE_SCHEMA_TOO_NEW', correlationId, { errors: result.errors }).toProblemDetails());
            return;
          }
          if (result.errors.some((e) => e.includes('Checksum mismatch'))) {
            sendProblem(res, new BridgeError('WORKSPACE_ARCHIVE_CHECKSUM_MISMATCH', correlationId, { errors: result.errors }).toProblemDetails());
            return;
          }
          sendProblem(res, new BridgeError('WORKSPACE_ARCHIVE_INVALID', correlationId, { errors: result.errors }).toProblemDetails());
          return;
        }

        res.status(200).json(result);
      } catch (err: unknown) {
        if (err instanceof BridgeError) {
          sendProblem(res, err.toProblemDetails());
          return;
        }
        sendProblemCode(req, res, 'INTERNAL_SERVER_ERROR', { detail: getErrorMessage(err) });
      }
    }
  );

  // POST /api/v1/workspace/restore
  router.post(
    '/restore',
    ensureWorkspaceArchiveEnabled,
    validateRequest({ body: WorkspaceArchiveRestoreSchema }),
    async (req: Request, res: Response) => {
      const correlationId = extractCorrelationId(req);
      try {
        const { body } = getValidated<Record<string, string>, Record<string, unknown>, WorkspaceRestoreBody>(res);
        const { archivePath, archiveBase64, dryRun, conflictPolicy, targetWorkspaceId } = body;
        let archiveData: Uint8Array;
        let resolvedPath = 'memory';

        if (archiveBase64) {
          archiveData = Buffer.from(archiveBase64, 'base64');
        } else if (archivePath) {
          const safePath = resolveContainedArchivePath(archivePath, correlationId);
          if (!fs.existsSync(safePath)) {
            sendProblemCode(req, res, 'RESOURCE_NOT_FOUND', {
              error: 'FILE_NOT_FOUND',
              detail: 'Archive file not found',
            });
            return;
          }
          resolvedPath = safePath;
          archiveData = fs.readFileSync(safePath);
        } else {
          sendProblemCode(req, res, 'INVALID_JSON_INPUT', { detail: 'archivePath or archiveBase64 is required' });
          return;
        }

        const safeTargetId =
          typeof targetWorkspaceId === 'string' && targetWorkspaceId.trim()
            ? targetWorkspaceId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64)
            : undefined;

        const result = workspaceArchiveService.restoreWorkspace(
          {
            archivePath: resolvedPath,
            targetWorkspaceId: safeTargetId,
            dryRun: dryRun !== false,
            conflictPolicy:
              conflictPolicy === 'overwrite' || conflictPolicy === 'rename'
                ? conflictPolicy
                : conflictPolicy === 'skip'
                  ? 'rename'
                  : 'fail',
          },
          archiveData,
          '/tmp/polyglot-workspaces',
          correlationId
        );

        res.status(200).json(result);
      } catch (err: unknown) {
        if (err instanceof BridgeError) {
          sendProblem(res, err.toProblemDetails());
          return;
        }
        sendProblemCode(req, res, 'INTERNAL_SERVER_ERROR', { detail: getErrorMessage(err) });
      }
    }
  );

  return router;
}
