/**
 * Collaborative Blueprint Workspace Routes (`/api/v1/workspaces`)
 *
 * Provides workspace lifecycle CRUD, blueprint DAG extraction, node lease
 * claim/release, Lean 4 kernel seal verification, and ledger logging.
 */

import { Router, Request, Response } from 'express';
import { z } from 'zod';
import type { LedgerEntry, LedgerEntryType } from '../../../shared/types/blueprint';
import type { WorkspaceStore } from '../services/collaboration/workspace-store';
import { extractBlueprintDAG, type SourceFilePayload } from '../../../shared/collaboration/blueprint-extractor';
import { validateRequest, getValidated } from '../middleware/validate-request';
import { sendProblemCode } from '../middleware/error-handler';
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
    })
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
  userId: z.string().min(1),
  userName: z.string().min(1),
  userColor: z.string().optional(),
  agentType: z.enum(AGENT_TYPE_VALUES).optional(),
  notes: z.string().optional(),
});

const ReleaseNodeBodySchema = z.object({
  nodeId: z.string().min(1),
  userId: z.string().min(1),
});

const VerifyNodeBodySchema = z.object({
  nodeId: z.string().min(1),
  proofCode: z.string().optional(),
  userId: z.string().optional(),
  userName: z.string().optional(),
});

const AppendLedgerBodySchema = z.object({
  author: z.union([
    z.string().min(1),
    z.object({
      id: z.string().min(1),
      name: z.string().min(1),
      role: z.string().optional(),
      color: z.string().optional(),
      agentType: z.string().optional(),
    }),
  ]),
  type: z.string().min(1),
  nodeId: z.string().optional(),
  payload: z.record(z.string(), z.unknown()).optional(),
});

type WorkspaceIdParam = z.infer<typeof WorkspaceIdParamSchema>;
type CreateWorkspaceBody = z.infer<typeof CreateWorkspaceBodySchema>;
type ExtractBlueprintBody = z.infer<typeof ExtractBlueprintBodySchema>;
type ClaimNodeBody = z.infer<typeof ClaimNodeBodySchema>;
type ReleaseNodeBody = z.infer<typeof ReleaseNodeBodySchema>;
type VerifyNodeBody = z.infer<typeof VerifyNodeBodySchema>;
type AppendLedgerBody = z.infer<typeof AppendLedgerBodySchema>;

export function createWorkspacesRouter(store: WorkspaceStore): Router {
  const router = Router();

  // List all workspaces
  router.get('/', (req: Request, res: Response) => {
    try {
      const summaries = store.listWorkspaces();
      res.status(200).json({ workspaces: summaries });
    } catch (err: unknown) {
      sendProblemCode(req, res, 'INTERNAL_SERVER_ERROR', { detail: getErrorMessage(err) });
    }
  });

  // Create new workspace
  router.post(
    '/',
    validateRequest({ body: CreateWorkspaceBodySchema }),
    (req: Request, res: Response) => {
      try {
        const { body } = getValidated<Record<string, string>, Record<string, unknown>, CreateWorkspaceBody>(res);
        const ws = store.createWorkspace({
          id: body.id,
          name: body.name,
          description: body.description ?? '',
          toolchain: body.toolchain,
          nodes: body.nodes as Parameters<WorkspaceStore['createWorkspace']>[0]['nodes'],
          edges: body.edges as Parameters<WorkspaceStore['createWorkspace']>[0]['edges'],
        });

        res.status(201).json({ workspace: ws });
      } catch (err: unknown) {
        sendProblemCode(req, res, 'INTERNAL_SERVER_ERROR', { detail: getErrorMessage(err) });
      }
    }
  );

  // Get workspace details
  router.get(
    '/:id',
    validateRequest({ params: WorkspaceIdParamSchema }),
    (req: Request, res: Response) => {
      try {
        const { params } = getValidated<WorkspaceIdParam, Record<string, unknown>, unknown>(res);
        const ws = store.getWorkspace(params.id);
        if (!ws) {
          sendProblemCode(req, res, 'RESOURCE_NOT_FOUND', { detail: 'Workspace not found' });
          return;
        }
        res.status(200).json({ workspace: ws });
      } catch (err: unknown) {
        sendProblemCode(req, res, 'INTERNAL_SERVER_ERROR', { detail: getErrorMessage(err) });
      }
    }
  );

  // Get blueprint DAG
  router.get(
    '/:id/blueprint',
    validateRequest({ params: WorkspaceIdParamSchema }),
    (req: Request, res: Response) => {
      try {
        const { params } = getValidated<WorkspaceIdParam, Record<string, unknown>, unknown>(res);
        const ws = store.getWorkspace(params.id);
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
      } catch (err: unknown) {
        sendProblemCode(req, res, 'INTERNAL_SERVER_ERROR', { detail: getErrorMessage(err) });
      }
    }
  );

  // Extract blueprint DAG from provided files
  router.post(
    '/:id/blueprint/extract',
    validateRequest({ params: WorkspaceIdParamSchema, body: ExtractBlueprintBodySchema }),
    (req: Request, res: Response) => {
      try {
        const { body } = getValidated<WorkspaceIdParam, Record<string, unknown>, ExtractBlueprintBody>(res);
        const extracted = extractBlueprintDAG(body.files as SourceFilePayload[]);
        res.status(200).json(extracted);
      } catch (err: unknown) {
        sendProblemCode(req, res, 'INTERNAL_SERVER_ERROR', { detail: getErrorMessage(err) });
      }
    }
  );

  // Claim declaration node
  router.post(
    '/:id/blueprint/claim',
    validateRequest({ params: WorkspaceIdParamSchema, body: ClaimNodeBodySchema }),
    (req: Request, res: Response) => {
      try {
        const { params, body } = getValidated<WorkspaceIdParam, Record<string, unknown>, ClaimNodeBody>(res);
        const result = store.claimNode(
          params.id,
          body.nodeId,
          { id: body.userId, name: body.userName, color: body.userColor },
          body.agentType,
          body.notes
        );

        if (!result.success) {
          const statusCode = result.code === 'CONFLICT_ALREADY_CLAIMED' ? 409 : 400;
          res.status(statusCode).json(result);
          return;
        }

        res.status(200).json(result);
      } catch (err: unknown) {
        sendProblemCode(req, res, 'INTERNAL_SERVER_ERROR', { detail: getErrorMessage(err) });
      }
    }
  );

  // Release declaration node
  router.post(
    '/:id/blueprint/release',
    validateRequest({ params: WorkspaceIdParamSchema, body: ReleaseNodeBodySchema }),
    (req: Request, res: Response) => {
      try {
        const { params, body } = getValidated<WorkspaceIdParam, Record<string, unknown>, ReleaseNodeBody>(res);
        const result = store.releaseNode(params.id, body.nodeId, body.userId);
        if (!result.success) {
          res.status(400).json(result);
          return;
        }

        res.status(200).json(result);
      } catch (err: unknown) {
        sendProblemCode(req, res, 'INTERNAL_SERVER_ERROR', { detail: getErrorMessage(err) });
      }
    }
  );

  // Verify node with Lean 4 kernel seal
  router.post(
    '/:id/blueprint/verify',
    validateRequest({ params: WorkspaceIdParamSchema, body: VerifyNodeBodySchema }),
    (req: Request, res: Response) => {
      try {
        const { params, body } = getValidated<WorkspaceIdParam, Record<string, unknown>, VerifyNodeBody>(res);
        const result = store.verifyNode(
          params.id,
          body.nodeId,
          body.proofCode,
          body.userId && body.userName ? { id: body.userId, name: body.userName } : undefined
        );

        if (!result.success) {
          const statusCode = result.code === 'HAS_SORRY' ? 422 : 400;
          res.status(statusCode).json(result);
          return;
        }

        res.status(200).json(result);
      } catch (err: unknown) {
        sendProblemCode(req, res, 'INTERNAL_SERVER_ERROR', { detail: getErrorMessage(err) });
      }
    }
  );

  // Get ledger
  router.get(
    '/:id/ledger',
    validateRequest({ params: WorkspaceIdParamSchema }),
    (req: Request, res: Response) => {
      try {
        const { params } = getValidated<WorkspaceIdParam, Record<string, unknown>, unknown>(res);
        const ws = store.getWorkspace(params.id);
        if (!ws) {
          sendProblemCode(req, res, 'RESOURCE_NOT_FOUND', { detail: 'Workspace not found' });
          return;
        }
        res.status(200).json({
          ledger: ws.ledger,
          roadmap: ws.roadmap,
          budget: ws.budget,
        });
      } catch (err: unknown) {
        sendProblemCode(req, res, 'INTERNAL_SERVER_ERROR', { detail: getErrorMessage(err) });
      }
    }
  );

  // Append task / discussion to ledger
  router.post(
    '/:id/ledger',
    validateRequest({ params: WorkspaceIdParamSchema, body: AppendLedgerBodySchema }),
    (req: Request, res: Response) => {
      try {
        const { params, body } = getValidated<WorkspaceIdParam, Record<string, unknown>, AppendLedgerBody>(res);
        const rawRole = typeof body.author === 'string' ? undefined : body.author.role;
        const normalizedRole: LedgerEntry['author']['role'] =
          rawRole && VALID_ROLES.has(rawRole as LedgerEntry['author']['role'])
            ? (rawRole as LedgerEntry['author']['role'])
            : 'developer';
        const normalizedAuthor: LedgerEntry['author'] =
          typeof body.author === 'string'
            ? { id: body.author, name: body.author, role: 'developer' }
            : { id: body.author.id, name: body.author.name, role: normalizedRole };
        const normalizedType: LedgerEntryType = VALID_LEDGER_TYPES.has(body.type as LedgerEntryType)
          ? (body.type as LedgerEntryType)
          : 'task_created';
        const entry = store.appendLedgerEntry(params.id, {
          id: `custom-${Date.now().toString(36)}`,
          timestamp: Date.now(),
          author: normalizedAuthor,
          type: normalizedType,
          nodeId: body.nodeId,
          payload: body.payload ?? {},
        });

        if (!entry) {
          sendProblemCode(req, res, 'RESOURCE_NOT_FOUND', { detail: 'Workspace not found' });
          return;
        }

        res.status(201).json({ entry });
      } catch (err: unknown) {
        sendProblemCode(req, res, 'INTERNAL_SERVER_ERROR', { detail: getErrorMessage(err) });
      }
    }
  );

  return router;
}
