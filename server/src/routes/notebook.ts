/**
 * Notebook Express Routes (Phase 13, Sprint 13.3 — Express 5 Error Propagation & RFC 9457)
 */

import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { featureFlagRegistry } from '../../../shared/flags/feature-flag-registry';
import { notebookKernel } from '../../../shared/notebook/persistent-notebook-kernel';
import { validateRequest, getValidated } from '../middleware/validate-request';
import { sendProblemCode } from '../middleware/error-handler';

export const notebookRouter = Router();

interface SessionData {
  readonly id: string;
  readonly name: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

const activeSessions = new Map<string, SessionData>();

const CreateNotebookSessionSchema = z.object({
  name: z.string().trim().min(1).max(128).optional(),
});

const SessionIdParamSchema = z.object({
  id: z.string().min(1),
});

const ExecuteNotebookCellSchema = z.object({
  cellId: z.string().min(1),
  code: z.string(),
  timeoutMs: z.number().int().positive().max(60_000).optional(),
});

function requireNotebookFlag(req: Request, res: Response, next: NextFunction): void {
  if (!featureFlagRegistry.isEnabled('ENABLE_NOTEBOOK')) {
    sendProblemCode(req, res, 'FORBIDDEN_OPERATION', {
      detail: 'Native notebook is disabled by feature flag ENABLE_NOTEBOOK=false.',
    });
    return;
  }
  next();
}

function ensureSessionExists(req: Request, res: Response, next: NextFunction): void {
  const id = typeof req.params.id === 'string' ? req.params.id : '';
  if (!id || !activeSessions.has(id)) {
    sendProblemCode(req, res, 'RESOURCE_NOT_FOUND', {
      detail: `Notebook session ${id} not found.`,
    });
    return;
  }
  next();
}

notebookRouter.post(
  '/sessions',
  requireNotebookFlag,
  validateRequest({ body: CreateNotebookSessionSchema }),
  async (_req, res) => {
    const { body } = getValidated<
      Record<string, string>,
      Record<string, unknown>,
      z.infer<typeof CreateNotebookSessionSchema>
    >(res);
    const id = `session-${Date.now()}`;
    const now = new Date().toISOString();

    const session: SessionData = {
      id,
      name: body.name ?? 'Untitled Notebook',
      createdAt: now,
      updatedAt: now,
    };

    activeSessions.set(id, session);
    return res.status(201).json(session);
  }
);

notebookRouter.get(
  '/sessions/:id',
  validateRequest({ params: SessionIdParamSchema }),
  ensureSessionExists,
  async (req, res) => {
    const { id } = req.params as { id: string };
    const session = activeSessions.get(id);
    if (!session) {
      return sendProblemCode(req, res, 'RESOURCE_NOT_FOUND', {
        detail: `Notebook session "${id}" was not found.`,
      });
    }

    return res.json({
      ...session,
      kernelState: notebookKernel.getState(),
    });
  }
);

notebookRouter.delete(
  '/sessions/:id',
  validateRequest({ params: SessionIdParamSchema }),
  ensureSessionExists,
  async (req, res) => {
    const { id } = req.params as { id: string };
    activeSessions.delete(id);
    notebookKernel.restartKernel();
    return res.json({ deleted: true, id });
  }
);

notebookRouter.post(
  '/sessions/:id/cells',
  validateRequest({ params: SessionIdParamSchema }),
  ensureSessionExists,
  validateRequest({ body: ExecuteNotebookCellSchema }),
  async (_req, res) => {
    const { body } = getValidated<
      { id: string },
      Record<string, unknown>,
      z.infer<typeof ExecuteNotebookCellSchema>
    >(res);

    const result = await notebookKernel.executeCell(body.cellId, body.code, body.timeoutMs ?? 10_000);
    return res.json(result);
  }
);
