/**
 * Collaborative Blueprint Workspace Routes (`/api/v1/workspaces`)
 *
 * Provides tenant-scoped workspace lifecycle CRUD, blueprint DAG extraction,
 * durable node lease claim/release with optimistic concurrency (`409 Conflict`),
 * authoritative server-side actor identity derived from `req.principal`,
 * Lean 4 kernel seal verification, and SHA-256 hash-chained ledger logging.
 */

import { Router, type Request, type Response } from 'express';
import type { WorkspaceStore } from '../services/collaboration/workspace-store';
import {
  extractBlueprintDAG,
  type SourceFilePayload,
} from '../../../shared/collaboration/blueprint-extractor';
import { validateRequest, getValidated } from '../middleware/validate-request';
import { sendProblemCode } from '../middleware/error-handler';
import { extractRequestTenantId } from '../middleware/auth';
import {
  AppendLedgerBodySchema,
  ClaimNodeBodySchema,
  CreateWorkspaceBodySchema,
  ExtractBlueprintBodySchema,
  ReleaseNodeBodySchema,
  VerifyNodeBodySchema,
  WorkspaceIdParamSchema,
  extractWorkspaceVersion,
  handleAppendLedger,
  handleClaimNode,
  handleCreateWorkspace,
  handleReleaseNode,
  handleVerifyNode,
  isAsyncStore,
  loadTenantWorkspace,
  type AppendLedgerBody,
  type ClaimNodeBody,
  type CreateWorkspaceBody,
  type ExtractBlueprintBody,
  type ReleaseNodeBody,
  type VerifyNodeBody,
  type WorkspaceIdParam,
} from './helpers/workspaces-helpers';

export function createWorkspacesRouter(store: WorkspaceStore): Router {
  const router = Router();

  router.get('/', async (req: Request, res: Response) => {
    const tenantId = extractRequestTenantId(req);
    const summaries = isAsyncStore(store)
      ? await store.listWorkspacesAsync(tenantId)
      : store.listWorkspaces();
    res.status(200).json({ workspaces: summaries });
  });

  router.post(
    '/',
    validateRequest({ body: CreateWorkspaceBodySchema }),
    async (req: Request, res: Response) => {
      const tenantId = extractRequestTenantId(req);
      const { body } = getValidated<Record<string, string>, Record<string, unknown>, CreateWorkspaceBody>(res);
      await handleCreateWorkspace(store, req, res, tenantId, body);
    }
  );

  router.get(
    '/:id',
    validateRequest({ params: WorkspaceIdParamSchema }),
    async (req: Request, res: Response) => {
      const tenantId = extractRequestTenantId(req);
      const { params } = getValidated<WorkspaceIdParam, Record<string, unknown>, unknown>(res);
      const ws = await loadTenantWorkspace(store, params.id, tenantId);
      if (!ws) {
        sendProblemCode(req, res, 'RESOURCE_NOT_FOUND', { detail: 'Workspace not found' });
        return;
      }
      res.status(200).json({ workspace: ws, ...extractWorkspaceVersion(ws) });
    }
  );

  router.get(
    '/:id/blueprint',
    validateRequest({ params: WorkspaceIdParamSchema }),
    async (req: Request, res: Response) => {
      const tenantId = extractRequestTenantId(req);
      const { params } = getValidated<WorkspaceIdParam, Record<string, unknown>, unknown>(res);
      const ws = await loadTenantWorkspace(store, params.id, tenantId);
      if (!ws) {
        sendProblemCode(req, res, 'RESOURCE_NOT_FOUND', { detail: 'Workspace not found' });
        return;
      }
      res.status(200).json({
        nodes: ws.nodes,
        edges: ws.edges,
        budget: ws.budget,
        roadmap: ws.roadmap,
      });
    }
  );

  router.post(
    '/:id/blueprint/extract',
    validateRequest({ params: WorkspaceIdParamSchema, body: ExtractBlueprintBodySchema }),
    (_req: Request, res: Response) => {
      const { body } = getValidated<WorkspaceIdParam, Record<string, unknown>, ExtractBlueprintBody>(res);
      res.status(200).json(extractBlueprintDAG(body.files as SourceFilePayload[]));
    }
  );

  router.post(
    '/:id/blueprint/claim',
    validateRequest({ params: WorkspaceIdParamSchema, body: ClaimNodeBodySchema }),
    async (req: Request, res: Response) => {
      const tenantId = extractRequestTenantId(req);
      const { params, body } = getValidated<WorkspaceIdParam, Record<string, unknown>, ClaimNodeBody>(res);
      await handleClaimNode(store, req, res, tenantId, params.id, body);
    }
  );

  router.post(
    '/:id/blueprint/release',
    validateRequest({ params: WorkspaceIdParamSchema, body: ReleaseNodeBodySchema }),
    async (req: Request, res: Response) => {
      const tenantId = extractRequestTenantId(req);
      const { params, body } = getValidated<WorkspaceIdParam, Record<string, unknown>, ReleaseNodeBody>(res);
      await handleReleaseNode(store, req, res, tenantId, params.id, body);
    }
  );

  router.post(
    '/:id/blueprint/verify',
    validateRequest({ params: WorkspaceIdParamSchema, body: VerifyNodeBodySchema }),
    async (req: Request, res: Response): Promise<void> => {
      const tenantId = extractRequestTenantId(req);
      const { params, body } = getValidated<WorkspaceIdParam, Record<string, unknown>, VerifyNodeBody>(res);
      await handleVerifyNode(store, req, res, tenantId, params.id, body);
    }
  );

  router.get(
    '/:id/ledger',
    validateRequest({ params: WorkspaceIdParamSchema }),
    async (req: Request, res: Response) => {
      const tenantId = extractRequestTenantId(req);
      const { params } = getValidated<WorkspaceIdParam, Record<string, unknown>, unknown>(res);
      const ws = await loadTenantWorkspace(store, params.id, tenantId);
      if (!ws) {
        sendProblemCode(req, res, 'RESOURCE_NOT_FOUND', { detail: 'Workspace not found' });
        return;
      }
      res.status(200).json({
        ledger: ws.ledger,
        roadmap: ws.roadmap,
        budget: ws.budget,
        ...extractWorkspaceVersion(ws),
      });
    }
  );

  router.post(
    '/:id/ledger',
    validateRequest({ params: WorkspaceIdParamSchema, body: AppendLedgerBodySchema }),
    async (req: Request, res: Response) => {
      const tenantId = extractRequestTenantId(req);
      const { params, body } = getValidated<WorkspaceIdParam, Record<string, unknown>, AppendLedgerBody>(res);
      await handleAppendLedger(store, req, res, tenantId, params.id, body);
    }
  );

  return router;
}
