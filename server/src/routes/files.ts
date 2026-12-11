import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { archiveService } from '../../../src/services/files/archive-service';
import { trashService } from '../../../src/services/files/trash-service';
import { previewService } from '../../../src/services/files/preview-service';
import { BridgeError } from '../../../shared/errors/bridge-error';
import { validateRequest, getValidated } from '../middleware/validate-request';
import { sendProblem, sendProblemCode } from '../middleware/error-handler';
import { getErrorMessage } from '../../../shared/errors/error-utils';

const ArchiveRequestSchema = z.object({
  files: z
    .array(
      z.object({
        path: z.string().min(1),
        content: z.string(),
      })
    )
    .min(1),
});

const ArchivePayloadSchema = z.object({
  archiveBase64: z.string().min(1),
});

const SoftDeleteBodySchema = z.object({
  content: z.string().optional().default(''),
});

function extractWildcardPath(param: string | readonly string[] | undefined): string {
  if (Array.isArray(param)) {
    return param.join('/');
  }
  return typeof param === 'string' ? param : '';
}

export function createFilesRouter(): Router {
  const router = Router();

  // GET /api/v1/files/tree - List active VFS tree & status
  router.get('/tree', (_req: Request, res: Response) => {
    res.status(200).json({
      status: 'ok',
      timestamp: new Date().toISOString(),
      trashCount: trashService.listTrash().length,
    });
  });

  // POST /api/v1/files/archive - Create ZIP archive
  router.post(
    '/archive',
    validateRequest({ body: ArchiveRequestSchema }),
    (req: Request, res: Response): void => {
      const { body } = getValidated<
        Record<string, string>,
        Record<string, unknown>,
        z.infer<typeof ArchiveRequestSchema>
      >(res);

      try {
        const bytes = archiveService.createArchive(body.files);
        const base64 = Buffer.from(bytes).toString('base64');
        res.status(200).json({
          archiveBase64: base64,
          sizeBytes: bytes.byteLength,
          fileCount: body.files.length,
        });
      } catch (err: unknown) {
        if (err instanceof BridgeError) {
          sendProblem(res, err.toProblemDetails());
          return;
        }
        sendProblemCode(req, res, 'ARCHIVE_OPERATION_FAILED', {
          detail: err instanceof Error ? err.message : 'Unknown archive error',
        });
      }
    }
  );

  // POST /api/v1/files/preview - Preview ZIP archive
  router.post(
    '/preview',
    validateRequest({ body: ArchivePayloadSchema }),
    (req: Request, res: Response): void => {
      const { body } = getValidated<
        Record<string, string>,
        Record<string, unknown>,
        z.infer<typeof ArchivePayloadSchema>
      >(res);

      try {
        const bytes = new Uint8Array(Buffer.from(body.archiveBase64, 'base64'));
        const preview = previewService.previewArchiveBytes(bytes);
        res.status(200).json(preview);
      } catch (err: unknown) {
        sendProblemCode(req, res, 'INVALID_JSON_INPUT', {
          detail: err instanceof Error ? err.message : 'Invalid archive data',
        });
      }
    }
  );

  // POST /api/v1/files/extract - Extract ZIP archive
  router.post(
    '/extract',
    validateRequest({ body: ArchivePayloadSchema }),
    (req: Request, res: Response): void => {
      const { body } = getValidated<
        Record<string, string>,
        Record<string, unknown>,
        z.infer<typeof ArchivePayloadSchema>
      >(res);

      try {
        const bytes = new Uint8Array(Buffer.from(body.archiveBase64, 'base64'));
        const result = archiveService.extractArchive(bytes);
        res.status(200).json(result);
      } catch (err: unknown) {
        if (err instanceof BridgeError) {
          sendProblem(res, err.toProblemDetails());
          return;
        }
        sendProblemCode(req, res, 'ARCHIVE_OPERATION_FAILED', {
          detail: err instanceof Error ? err.message : 'Failed to extract archive',
        });
      }
    }
  );

  // DELETE /api/v1/files/trash - Empty entire trash
  router.delete('/trash', (_req: Request, res: Response) => {
    const result = trashService.emptyTrash();
    res.status(200).json({
      status: 'emptied',
      deletedCount: result.deletedCount,
    });
  });

  // GET /api/v1/files/trash - List all trash items
  router.get('/trash', (_req: Request, res: Response) => {
    const items = trashService.listTrash();
    res.status(200).json({ items });
  });

  // POST /api/v1/files/*path/restore - Restore a trashed file
  router.post('/*path/restore', (req: Request, res: Response): void => {
    const targetPath = extractWildcardPath(req.params['path']);
    try {
      const restored = trashService.restoreFromTrash(targetPath);
      res.status(200).json({
        restored: true,
        originalPath: restored.originalPath,
        content: restored.content,
      });
    } catch (err: unknown) {
      if (err instanceof BridgeError) {
        sendProblem(res, err.toProblemDetails());
        return;
      }
      sendProblemCode(req, res, 'RESOURCE_NOT_FOUND', {
        detail: err instanceof Error ? err.message : 'File not found in trash',
      });
    }
  });

  // DELETE /api/v1/files/*path - Soft delete file to trash
  router.delete(
    '/*path',
    validateRequest({ body: SoftDeleteBodySchema }),
    (req: Request, res: Response): void => {
      const targetPath = extractWildcardPath(req.params['path']);
      const { body } = getValidated<
        Record<string, string>,
        Record<string, unknown>,
        z.infer<typeof SoftDeleteBodySchema>
      >(res);

      try {
        const item = trashService.moveToTrash(targetPath, body.content);
        res.status(200).json({
          trashed: true,
          item,
        });
      } catch (err: unknown) {
        if (err instanceof BridgeError) {
          sendProblem(res, err.toProblemDetails());
          return;
        }
        sendProblemCode(req, res, 'TRASH_OPERATION_FAILED', {
          detail: getErrorMessage(err),
        });
      }
    }
  );

  return router;
}
