/**
 * Collaborative Blueprint Workspace Routes (`/api/v1/workspaces`)
 *
 * Provides tenant-scoped workspace lifecycle CRUD, blueprint DAG extraction,
 * durable node lease claim/release with optimistic concurrency (`409 Conflict`),
 * authoritative server-side actor identity derived from `req.principal`,
 * Lean 4 kernel seal verification, and SHA-256 hash-chained ledger logging.
 */

import { Router, Request, Response } from 'express';
import { z } from 'zod';
import type { LedgerEntry, LedgerEntryType } from '../../../shared/types/blueprint';
import type { WorkspaceStore } from '../services/collaboration/workspace-store';
import { extractBlueprintDAG, type SourceFilePayload } from '../../../shared/collaboration/blueprint-extractor';
import { validateRequest, getValidated } from '../middleware/validate-request';
import { sendProblemCode } from '../middleware/error-handler';
import { extractRequestTenantId, type AuthenticatedRequest } from '../middleware/auth';
import { getErrorMessage } from '../../../shared/errors/error-utils';

const WorkspaceIdParamSchema = z.object({
  id: z.string().min(1),
});

const CreateWorkspaceBodySchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  description: z.string().optional(),
  toolchain: z.string().optional(),
  nodes: z.array(z.unknown()).optional(),
  edges: z.array(z.unknown()).optional(),
});

const ExtractBlueprintBodySchema = z.object({
  files: z.array(
    z.object({
      path: z.string().min(1),
      content: z.string(),
    }),
  ),
});

const AGENT_TYPE_VALUES = ['human', 'claude', 'leanstral', 'axle', 'heuristic', 'pyfixer'] as const;
const VALID_ROLES = new Set<LedgerEntry['author']['role']>(['mathematician', 'developer', 'agent', 'verifier']);
const VALID_LEDGER_TYPES = new Set<LedgerEntryType>([
  'node_claimed',
  'node_released',
  'node_verified',
  'node_added',
  'node_updated',
  'witness_validated',
  'task_created',
  'budget_allocated',
  'milestone_reached',
  'artifact_sealed',
]);

const ClaimNodeBodySchema = z.object({
  nodeId: z.string().min(1),
  userId: z.string().min(1).optional(),
  userName: z.string().min(1).optional(),
  userColor: z.string().optional(),
  agentType: z.enum(AGENT_TYPE_VALUES).optional(),
  notes: z.string().optional(),
  expectedVersion: z.number().int().min(1).optional(),
});

const ReleaseNodeBodySchema = z.object({
  nodeId: z.string().min(1),
  userId: z.string().min(1).optional(),
  expectedVersion: z.number().int().min(1).optional(),
});

const VerifyNodeBodySchema = z.object({
  nodeId: z.string().min(1),
  proofCode: z.string().optional(),
  userId: z.string().optional(),
  userName: z.string().optional(),
  expectedVersion: z.number().int().min(1).optional(),
});

const AppendLedgerBodySchema = z.object({
  author: z
    .union([
      z.string().min(1),
      z.object({
        id: z.string().min(1).optional(),
        name: z.string().min(1).optional(),
        role: z.string().optional(),
        color: z.string().optional(),
        agentType: z.string().optional(),
      }),
    ])
    .optional(),
  type: z.string().min(1),
  nodeId: z.string().optional(),
  payload: z.record(z.string(), z.unknown()).optional(),
  expectedVersion: z.number().int().min(1).optional(),
});

type WorkspaceIdParam = z.infer<typeof WorkspaceIdParamSchema>;
type CreateWorkspaceBody = z.infer<typeof CreateWorkspaceBodySchema>;
type ExtractBlueprintBody = z.infer<typeof ExtractBlueprintBodySchema>;
type ClaimNodeBody = z.infer<typeof ClaimNodeBodySchema>;
type ReleaseNodeBody = z.infer<typeof ReleaseNodeBodySchema>;
type VerifyNodeBody = z.infer<typeof VerifyNodeBodySchema>;
type AppendLedgerBody = z.infer<typeof AppendLedgerBodySchema>;

function isAsyncStore(store: WorkspaceStore): boolean {
  const candidate: WorkspaceStore & { hasAsyncPersistence?: () => boolean } = store;
  return typeof candidate.hasAsyncPersistence === 'function' && candidate.hasAsyncPersistence();
}

function resolveAuthoritativeActor(
  req: Request,
  suppliedId?: string,
  suppliedName?: string,
): { id: string; name: string } | null {
  const authReq = req as AuthenticatedRequest;
  const principal = authReq.principal;
  if (principal && principal.authType !== 'ci-test-bypass') {
    const id = principal.userId;
    const name =
      suppliedName && (!suppliedId || suppliedId === id)
        ? suppliedName
        : principal.userId;
    return { id, name };
  }

  if (suppliedId && suppliedId.trim().length > 0) {
    return {
      id: suppliedId.trim(),
      name: (suppliedName?.trim() || suppliedId.trim()),
    };
  }
  return null;
}

function handleVersionConflict(req: Request, res: Response, err: unknown): boolean {
  if (getErrorMessage(err) === 'WORKSPACE_VERSION_CONFLICT') {
    sendProblemCode(req, res, 'WORKSPACE_RESTORE_CONFLICT', {
      type: 'https://polyglot.dev/errors/workspace-version-conflict',
      title: 'WORKSPACE_VERSION_CONFLICT',
      code: 'WORKSPACE_VERSION_CONFLICT',
      status: 409,
      detail: 'Workspace was modified concurrently by another request; reload latest version and retry.',
    });
    return true;
  }
  return false;
}

export function createWorkspacesRouter(store: WorkspaceStore): Router {
  const router = Router();

  // List all tenant-scoped workspaces
  router.get('/', async (req: Request, res: Response) => {
    const tenantId = extractRequestTenantId(req);
    const summaries = isAsyncStore(store)
      ? await store.listWorkspacesAsync(tenantId)
      : store.listWorkspaces();
    res.status(200).json({ workspaces: summaries });
  });

  // Create new tenant-scoped workspace
  router.post(
    '/',
    validateRequest({ body: CreateWorkspaceBodySchema }),
    async (req: Request, res: Response) => {
      const tenantId = extractRequestTenantId(req);
      const { body } = getValidated<Record<string, string>, Record<string, unknown>, CreateWorkspaceBody>(res);
      const payload = {
        id: body.id,
        name: body.name,
        description: body.description ?? '',
        toolchain: body.toolchain,
        nodes: body.nodes as Parameters<WorkspaceStore['createWorkspace']>[0]['nodes'],
        edges: body.edges as Parameters<WorkspaceStore['createWorkspace']>[0]['edges'],
      };

      if (isAsyncStore(store)) {
        try {
          const { workspace, version } = await store.createWorkspaceAsync(payload, tenantId);
          res.status(201).json({ workspace, version });
          return;
        } catch (err: unknown) {
          if (getErrorMessage(err) === 'WORKSPACE_ALREADY_EXISTS') {
            sendProblemCode(req, res, 'WORKSPACE_RESTORE_CONFLICT', {
              type: 'https://polyglot.dev/errors/workspace-already-exists',
              title: 'WORKSPACE_ALREADY_EXISTS',
              code: 'WORKSPACE_ALREADY_EXISTS',
              status: 409,
              detail: `Workspace '${payload.id}' already exists in tenant '${tenantId}'.`,
            });
            return;
          }
          throw err;
        }
      }

      const ws = store.createWorkspace(payload);
      res.status(201).json({ workspace: ws });
    },
  );

  // Get workspace details
  router.get(
    '/:id',
    validateRequest({ params: WorkspaceIdParamSchema }),
    async (req: Request, res: Response) => {
      const tenantId = extractRequestTenantId(req);
      const { params } = getValidated<WorkspaceIdParam, Record<string, unknown>, unknown>(res);
      const ws = isAsyncStore(store)
        ? await store.getWorkspaceAsync(params.id, tenantId)
        : store.getWorkspace(params.id);
      if (!ws) {
        sendProblemCode(req, res, 'RESOURCE_NOT_FOUND', { detail: 'Workspace not found' });
        return;
      }
      res.status(200).json({ workspace: ws, ...(typeof (ws as { version?: number }).version === 'number' ? { version: (ws as { version?: number }).version } : {}) });
    },
  );

  // Get blueprint DAG
  router.get(
    '/:id/blueprint',
    validateRequest({ params: WorkspaceIdParamSchema }),
    async (req: Request, res: Response) => {
      const tenantId = extractRequestTenantId(req);
      const { params } = getValidated<WorkspaceIdParam, Record<string, unknown>, unknown>(res);
      const ws = isAsyncStore(store)
        ? await store.getWorkspaceAsync(params.id, tenantId)
        : store.getWorkspace(params.id);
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
    },
  );

  // Extract blueprint DAG from provided files
  router.post(
    '/:id/blueprint/extract',
    validateRequest({ params: WorkspaceIdParamSchema, body: ExtractBlueprintBodySchema }),
    (_req: Request, res: Response) => {
      const { body } = getValidated<WorkspaceIdParam, Record<string, unknown>, ExtractBlueprintBody>(res);
      const extracted = extractBlueprintDAG(body.files as SourceFilePayload[]);
      res.status(200).json(extracted);
    },
  );

  // Claim declaration node
  router.post(
    '/:id/blueprint/claim',
    validateRequest({ params: WorkspaceIdParamSchema, body: ClaimNodeBodySchema }),
    async (req: Request, res: Response) => {
      const tenantId = extractRequestTenantId(req);
      const { params, body } = getValidated<WorkspaceIdParam, Record<string, unknown>, ClaimNodeBody>(res);
      const actor = resolveAuthoritativeActor(req, body.userId, body.userName);
      if (!actor) {
        sendProblemCode(req, res, 'INVALID_JSON_INPUT', { detail: 'Actor userId is required when unauthenticated.' });
        return;
      }

      try {
        const result = isAsyncStore(store)
          ? await store.claimNodeAsync(
              params.id,
              body.nodeId,
              { id: actor.id, name: actor.name, color: body.userColor },
              body.agentType,
              body.notes,
              tenantId,
              body.expectedVersion,
            )
          : store.claimNode(
              params.id,
              body.nodeId,
              { id: actor.id, name: actor.name, color: body.userColor },
              body.agentType,
              body.notes,
            );

        if (!result.success) {
          const statusCode = result.code === 'CONFLICT_ALREADY_CLAIMED' ? 409 : 400;
          res.status(statusCode).json(result);
          return;
        }

        res.status(200).json(result);
      } catch (err: unknown) {
        if (handleVersionConflict(req, res, err)) return;
        throw err;
      }
    },
  );

  // Release declaration node
  router.post(
    '/:id/blueprint/release',
    validateRequest({ params: WorkspaceIdParamSchema, body: ReleaseNodeBodySchema }),
    async (req: Request, res: Response) => {
      const tenantId = extractRequestTenantId(req);
      const { params, body } = getValidated<WorkspaceIdParam, Record<string, unknown>, ReleaseNodeBody>(res);
      const actor = resolveAuthoritativeActor(req, body.userId);
      if (!actor) {
        sendProblemCode(req, res, 'INVALID_JSON_INPUT', { detail: 'Actor userId is required when unauthenticated.' });
        return;
      }

      try {
        const result = isAsyncStore(store)
          ? await store.releaseNodeAsync(params.id, body.nodeId, actor.id, tenantId, body.expectedVersion)
          : store.releaseNode(params.id, body.nodeId, actor.id);

        if (!result.success) {
          const statusCode = result.code === 'CONFLICT_ALREADY_CLAIMED' ? 403 : 400;
          res.status(statusCode).json(result);
          return;
        }

        res.status(200).json(result);
      } catch (err: unknown) {
        if (handleVersionConflict(req, res, err)) return;
        throw err;
      }
    },
  );

  // Verify node with Lean 4 kernel consensus seal
  router.post(
    '/:id/blueprint/verify',
    validateRequest({ params: WorkspaceIdParamSchema, body: VerifyNodeBodySchema }),
    async (req: Request, res: Response): Promise<void> => {
      const tenantId = extractRequestTenantId(req);
      const { params, body } = getValidated<WorkspaceIdParam, Record<string, unknown>, VerifyNodeBody>(res);
      const actor = resolveAuthoritativeActor(req, body.userId, body.userName) ?? undefined;

      try {
        const result = isAsyncStore(store)
          ? await store.verifyNodeAsync(
              params.id,
              body.nodeId,
              body.proofCode,
              actor,
              tenantId,
              body.expectedVersion,
            )
          : await store.verifyNode(params.id, body.nodeId, body.proofCode, actor);

        if (!result.success) {
          const statusCode =
            result.code === 'HAS_SORRY' || result.code === 'VERIFICATION_UNCONFIRMED'
              ? 422
              : result.code === 'ENGINE_UNAVAILABLE'
                ? 503
                : 400;
          res.status(statusCode).json(result);
          return;
        }

        res.status(200).json(result);
      } catch (err: unknown) {
        if (handleVersionConflict(req, res, err)) return;
        throw err;
      }
    },
  );

  // Get ledger
  router.get(
    '/:id/ledger',
    validateRequest({ params: WorkspaceIdParamSchema }),
    async (req: Request, res: Response) => {
      const tenantId = extractRequestTenantId(req);
      const { params } = getValidated<WorkspaceIdParam, Record<string, unknown>, unknown>(res);
      const ws = isAsyncStore(store)
        ? await store.getWorkspaceAsync(params.id, tenantId)
        : store.getWorkspace(params.id);
      if (!ws) {
        sendProblemCode(req, res, 'RESOURCE_NOT_FOUND', { detail: 'Workspace not found' });
        return;
      }
      res.status(200).json({
        ledger: ws.ledger,
        roadmap: ws.roadmap,
        budget: ws.budget,
        ...(typeof (ws as { version?: number }).version === 'number' ? { version: (ws as { version?: number }).version } : {}),
      });
    },
  );

  // Append task / discussion to ledger
  router.post(
    '/:id/ledger',
    validateRequest({ params: WorkspaceIdParamSchema, body: AppendLedgerBodySchema }),
    async (req: Request, res: Response) => {
      const tenantId = extractRequestTenantId(req);
      const { params, body } = getValidated<WorkspaceIdParam, Record<string, unknown>, AppendLedgerBody>(res);
      const rawAuthorId = typeof body.author === 'string' ? body.author : body.author?.id;
      const rawAuthorName = typeof body.author === 'string' ? body.author : body.author?.name;
      const actor = resolveAuthoritativeActor(req, rawAuthorId, rawAuthorName);
      if (!actor) {
        sendProblemCode(req, res, 'INVALID_JSON_INPUT', { detail: 'Author identity is required when unauthenticated.' });
        return;
      }

      const rawRole = typeof body.author === 'object' && body.author ? body.author.role : undefined;
      const normalizedRole: LedgerEntry['author']['role'] =
        rawRole && VALID_ROLES.has(rawRole as LedgerEntry['author']['role'])
          ? (rawRole as LedgerEntry['author']['role'])
          : 'developer';
      const normalizedAuthor: LedgerEntry['author'] = {
        id: actor.id,
        name: actor.name,
        role: normalizedRole,
      };
      const normalizedType: LedgerEntryType = VALID_LEDGER_TYPES.has(body.type as LedgerEntryType)
        ? (body.type as LedgerEntryType)
        : 'task_created';

      const newEntryPayload = {
        id: `custom-${Date.now().toString(36)}`,
        timestamp: Date.now(),
        author: normalizedAuthor,
        type: normalizedType,
        nodeId: body.nodeId,
        payload: body.payload ?? {},
      };

      try {
        if (isAsyncStore(store)) {
          const added = await store.appendLedgerEntryAsync(
            params.id,
            newEntryPayload,
            tenantId,
            body.expectedVersion,
          );
          if (!added) {
            sendProblemCode(req, res, 'RESOURCE_NOT_FOUND', { detail: 'Workspace not found' });
            return;
          }
          res.status(201).json({ entry: added.entry, version: added.version });
          return;
        }

        const entry = store.appendLedgerEntry(params.id, newEntryPayload);
        if (!entry) {
          sendProblemCode(req, res, 'RESOURCE_NOT_FOUND', { detail: 'Workspace not found' });
          return;
        }
        res.status(201).json({ entry });
      } catch (err: unknown) {
        if (handleVersionConflict(req, res, err)) return;
        throw err;
      }
    },
  );

  return router;
}
