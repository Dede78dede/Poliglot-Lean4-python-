/**
 * Automation API Routes (Sprint 11.0.2 -> Sprint 4 Zod Middleware & RFC 9457)
 *
 * Implements:
 * - POST /api/v1/automation/archive (trigger auto-archive)
 * - POST /api/v1/automation/scaffold (create project from template)
 * - GET /api/v1/automation/scheduled (list scheduled workflows)
 * - POST /api/v1/automation/scheduled/:id/enable and /disable
 * - POST /api/v1/projects/:id/export-bundle (RO-Crate .polyglot bundle)
 */

import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { SCAFFOLD_TEMPLATES } from '../../../src/services/automation/scaffold-templates';
import { createProjectExportBundle } from '../../../src/services/automation/project-export-bundle';
import { validateRequest, getValidated } from '../middleware/validate-request';
import { sendProblemCode } from '../middleware/error-handler';
import { getErrorMessage } from '../../../shared/errors/error-utils';

const ArchiveBodySchema = z.object({
  files: z.record(z.string(), z.string()).optional().default({}),
});

const ScaffoldBodySchema = z.object({
  templateId: z.string().trim().min(1).max(128),
  projectName: z.string().trim().min(1).max(128).optional().default('scaffolded-project'),
});

const ExportBundleBodySchema = z.object({
  files: z.record(z.string(), z.string()).optional().default({}),
  name: z.string().trim().min(1).max(128).optional(),
  settings: z.record(z.string(), z.unknown()).optional(),
  flags: z.record(z.string(), z.boolean()).optional(),
  auditLog: z.array(z.unknown()).optional(),
  bibliography: z.array(z.unknown()).optional(),
  blueprintDag: z.record(z.string(), z.unknown()).optional(),
});

const ScheduledWorkflowIdParamSchema = z.object({
  id: z.string().trim().min(1).max(128),
});

// Shared handler for POST /api/v1/projects/:id/export-bundle & /api/v1/automation/projects/:id/export-bundle
export async function exportProjectBundleHandler(req: Request, res: Response): Promise<void> {
  const id = String(req.params.id || 'project').replace(/[^a-zA-Z0-9_-]/g, '_');
  const parsed = ExportBundleBodySchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    sendProblemCode(req, res, 'INVALID_JSON_INPUT', {
      detail: 'Invalid export-bundle payload.',
      validationErrors: parsed.error.issues,
    });
    return;
  }

  const { files, name, settings, flags, auditLog, bibliography, blueprintDag } = parsed.data;
  const safeFilename = (name || `project-${id}`).replace(/[^a-zA-Z0-9._-]/g, '_') || 'project-bundle';

  try {
    const bundle = await createProjectExportBundle({
      projectId: id,
      projectName: name || `project-${id}`,
      vfsFiles: files,
      settings,
      flags,
      auditLog,
      bibliography,
      blueprintDag,
    });

    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('X-Bundle-Sha256', bundle.sha256);
    res.setHeader('X-Bundle-Size', String(bundle.sizeBytes));
    res.setHeader('Content-Disposition', `attachment; filename="${safeFilename}.polyglot"`);
    res.status(200).send(Buffer.from(bundle.zipBytes));
  } catch (err: unknown) {
    sendProblemCode(req, res, 'INTERNAL_SERVER_ERROR', {
      error: 'BUNDLE_EXPORT_FAILED',
      detail: getErrorMessage(err),
    });
  }
}

export function createAutomationRouter(): Router {
  const router = Router();

  // POST /api/v1/automation/archive
  router.post(
    '/archive',
    validateRequest({ body: ArchiveBodySchema }),
    async (_req: Request, res: Response): Promise<void> => {
      const { body } = getValidated<
        Record<string, string>,
        Record<string, unknown>,
        z.infer<typeof ArchiveBodySchema>
      >(res);

      const bundle = await createProjectExportBundle({
        projectId: 'auto-archive-workspace',
        projectName: 'Workspace Auto-Archive',
        vfsFiles: body.files,
      });

      res.status(200).json({
        success: true,
        sha256: bundle.sha256,
        sizeBytes: bundle.sizeBytes,
        fileCount: bundle.fileCount,
      });
    }
  );

  // POST /api/v1/automation/scaffold
  router.post(
    '/scaffold',
    validateRequest({ body: ScaffoldBodySchema }),
    (req: Request, res: Response): void => {
      const { body } = getValidated<
        Record<string, string>,
        Record<string, unknown>,
        z.infer<typeof ScaffoldBodySchema>
      >(res);

      const { templateId, projectName } = body;
      const template = SCAFFOLD_TEMPLATES.find((t) => t.id === templateId);

      if (!template) {
        sendProblemCode(req, res, 'SCAFFOLD_TEMPLATE_NOT_FOUND', {
          detail: `Template '${templateId}' was not found in the registry.`,
        });
        return;
      }

      res.status(200).json({
        success: true,
        projectName,
        template: {
          id: template.id,
          name: template.name,
          category: template.category,
          files: template.files,
        },
      });
    }
  );

  // GET /api/v1/automation/scheduled
  router.get('/scheduled', (_req: Request, res: Response) => {
    res.status(200).json({
      workflows: [
        {
          id: 'nightly-proof-check',
          name: 'Nightly Proof Verification',
          scheduleCron: '0 2 * * *',
          enabled: false,
        },
        {
          id: 'weekly-vfs-archive',
          name: 'Weekly VFS Snapshot Archive',
          scheduleCron: '0 3 * * 0',
          enabled: false,
        },
        {
          id: 'weekly-dependency-audit',
          name: 'Weekly Dependency Vulnerability & Version Audit',
          scheduleCron: '0 4 * * 1',
          enabled: false,
        },
      ],
    });
  });

  // POST /api/v1/automation/scheduled/:id/enable
  router.post(
    '/scheduled/:id/enable',
    validateRequest({ params: ScheduledWorkflowIdParamSchema }),
    (req: Request, res: Response) => {
      res.status(200).json({
        success: true,
        workflowId: req.params.id,
        enabled: true,
      });
    }
  );

  // POST /api/v1/automation/scheduled/:id/disable
  router.post(
    '/scheduled/:id/disable',
    validateRequest({ params: ScheduledWorkflowIdParamSchema }),
    (req: Request, res: Response) => {
      res.status(200).json({
        success: true,
        workflowId: req.params.id,
        enabled: false,
      });
    }
  );

  router.post('/projects/:id/export-bundle', exportProjectBundleHandler);
  router.post('/export-bundle/:id', exportProjectBundleHandler);

  return router;
}
