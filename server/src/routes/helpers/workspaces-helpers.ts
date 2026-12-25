/**
 * Zod schemas, actor resolution, and store/error helpers for Workspace routes (`/api/v1/workspaces`).
 */

import type { Request, Response } from 'express';
import { z } from 'zod';
import type { LedgerEntry, LedgerEntryType } from '../../../../shared/types/blueprint';
import type { WorkspaceStore } from '../../services/collaboration/workspace-store';
import { sendProblemCode } from '../../middleware/error-handler';
import type { AuthenticatedRequest } from '../../middleware/auth';
import { getErrorMessage } from '../../../../shared/errors/error-utils';

export const WorkspaceIdParamSchema = z.object({
  id: z.string().min(1),
});

export const CreateWorkspaceBodySchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  description: z.string().optional(),
  toolchain: z.string().optional(),
  nodes: z.array(z.unknown()).optional(),
  edges: z.array(z.unknown()).optional(),
});

export const ExtractBlueprintBodySchema = z.object({
  files: z.array(
    z.object({
      path: z.string().min(1),
      content: z.string(),
    })
  ),
});

const AGENT_TYPE_VALUES = ['human', 'claude', 'leanstral', 'axle', 'heuristic', 'pyfixer'] as const;
const VALID_ROLES = new Set<LedgerEntry['author']['role']>([
  'mathematician',
  'developer',
  'agent',
  'verifier',
]);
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

export const ClaimNodeBodySchema = z.object({
  nodeId: z.string().min(1),
  userId: z.string().min(1).optional(),
  userName: z.string().min(1).optional(),
  userColor: z.string().optional(),
  agentType: z.enum(AGENT_TYPE_VALUES).optional(),
  notes: z.string().optional(),
  expectedVersion: z.number().int().min(1).optional(),
});

export const ReleaseNodeBodySchema = z.object({
  nodeId: z.string().min(1),
  userId: z.string().min(1).optional(),
  expectedVersion: z.number().int().min(1).optional(),
});

export const VerifyNodeBodySchema = z.object({
  nodeId: z.string().min(1),
  proofCode: z.string().optional(),
  userId: z.string().optional(),
  userName: z.string().optional(),
  expectedVersion: z.number().int().min(1).optional(),
});

export const AppendLedgerBodySchema = z.object({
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

export type WorkspaceIdParam = z.infer<typeof WorkspaceIdParamSchema>;
export type CreateWorkspaceBody = z.infer<typeof CreateWorkspaceBodySchema>;
export type ExtractBlueprintBody = z.infer<typeof ExtractBlueprintBodySchema>;
export type ClaimNodeBody = z.infer<typeof ClaimNodeBodySchema>;
export type ReleaseNodeBody = z.infer<typeof ReleaseNodeBodySchema>;
export type VerifyNodeBody = z.infer<typeof VerifyNodeBodySchema>;
export type AppendLedgerBody = z.infer<typeof AppendLedgerBodySchema>;

export function isAsyncStore(store: WorkspaceStore): boolean {
  const candidate: WorkspaceStore & { hasAsyncPersistence?: () => boolean } = store;
  return typeof candidate.hasAsyncPersistence === 'function' && candidate.hasAsyncPersistence();
}

export async function loadTenantWorkspace(
  store: WorkspaceStore,
  workspaceId: string,
  tenantId: string
): Promise<ReturnType<WorkspaceStore['getWorkspace']>> {
  return isAsyncStore(store)
    ? await store.getWorkspaceAsync(workspaceId, tenantId)
    : store.getWorkspace(workspaceId);
}

export function extractWorkspaceVersion(ws: unknown): { version?: number } {
  if (typeof ws === 'object' && ws !== null) {
    const version = (ws as { version?: unknown }).version;
    if (typeof version === 'number') {
      return { version };
    }
  }
  return {};
}

export function resolveAuthoritativeActor(
  req: Request,
  suppliedId?: string,
  suppliedName?: string
): { id: string; name: string } | null {
  const authReq = req as AuthenticatedRequest;
  const principal = authReq.principal;
  if (principal && principal.authType !== 'ci-test-bypass') {
    const id = principal.userId;
    const name =
      suppliedName && (!suppliedId || suppliedId === id) ? suppliedName : principal.userId;
    return { id, name };
  }

  if (suppliedId && suppliedId.trim().length > 0) {
    return {
      id: suppliedId.trim(),
      name: suppliedName?.trim() || suppliedId.trim(),
    };
  }
  return null;
}

export function handleVersionConflict(req: Request, res: Response, err: unknown): boolean {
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

export function resolveVerifyFailureStatus(code: string | undefined): number {
  if (code === 'HAS_SORRY' || code === 'VERIFICATION_UNCONFIRMED') return 422;
  if (code === 'ENGINE_UNAVAILABLE') return 503;
  return 400;
}

export function buildLedgerEntryPayload(
  actor: { id: string; name: string },
  body: AppendLedgerBody
): Parameters<WorkspaceStore['appendLedgerEntry']>[1] {
  const rawRole = typeof body.author === 'object' && body.author ? body.author.role : undefined;
  const normalizedRole: LedgerEntry['author']['role'] =
    rawRole && VALID_ROLES.has(rawRole as LedgerEntry['author']['role'])
      ? (rawRole as LedgerEntry['author']['role'])
      : 'developer';
  const normalizedType: LedgerEntryType = VALID_LEDGER_TYPES.has(body.type as LedgerEntryType)
    ? (body.type as LedgerEntryType)
    : 'task_created';

  return {
    id: `custom-${Date.now().toString(36)}`,
    timestamp: Date.now(),
    author: {
      id: actor.id,
      name: actor.name,
      role: normalizedRole,
    },
    type: normalizedType,
    nodeId: body.nodeId,
    payload: body.payload ?? {},
  };
}

export async function handleCreateWorkspace(
  store: WorkspaceStore,
  req: Request,
  res: Response,
  tenantId: string,
  body: CreateWorkspaceBody
): Promise<void> {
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
}

export async function handleClaimNode(
  store: WorkspaceStore,
  req: Request,
  res: Response,
  tenantId: string,
  workspaceId: string,
  body: ClaimNodeBody
): Promise<void> {
  const actor = resolveAuthoritativeActor(req, body.userId, body.userName);
  if (!actor) {
    sendProblemCode(req, res, 'INVALID_JSON_INPUT', {
      detail: 'Actor userId is required when unauthenticated.',
    });
    return;
  }

  try {
    const result = isAsyncStore(store)
      ? await store.claimNodeAsync(
          workspaceId,
          body.nodeId,
          { id: actor.id, name: actor.name, color: body.userColor },
          body.agentType,
          body.notes,
          tenantId,
          body.expectedVersion
        )
      : store.claimNode(
          workspaceId,
          body.nodeId,
          { id: actor.id, name: actor.name, color: body.userColor },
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
    if (handleVersionConflict(req, res, err)) return;
    throw err;
  }
}

export async function handleReleaseNode(
  store: WorkspaceStore,
  req: Request,
  res: Response,
  tenantId: string,
  workspaceId: string,
  body: ReleaseNodeBody
): Promise<void> {
  const actor = resolveAuthoritativeActor(req, body.userId);
  if (!actor) {
    sendProblemCode(req, res, 'INVALID_JSON_INPUT', {
      detail: 'Actor userId is required when unauthenticated.',
    });
    return;
  }

  try {
    const result = isAsyncStore(store)
      ? await store.releaseNodeAsync(workspaceId, body.nodeId, actor.id, tenantId, body.expectedVersion)
      : store.releaseNode(workspaceId, body.nodeId, actor.id);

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
}

export async function handleVerifyNode(
  store: WorkspaceStore,
  req: Request,
  res: Response,
  tenantId: string,
  workspaceId: string,
  body: VerifyNodeBody
): Promise<void> {
  const actor = resolveAuthoritativeActor(req, body.userId, body.userName) ?? undefined;
  try {
    const result = isAsyncStore(store)
      ? await store.verifyNodeAsync(
          workspaceId,
          body.nodeId,
          body.proofCode,
          actor,
          tenantId,
          body.expectedVersion
        )
      : await store.verifyNode(workspaceId, body.nodeId, body.proofCode, actor);

    if (!result.success) {
      res.status(resolveVerifyFailureStatus(result.code)).json(result);
      return;
    }
    res.status(200).json(result);
  } catch (err: unknown) {
    if (handleVersionConflict(req, res, err)) return;
    throw err;
  }
}

export async function handleAppendLedger(
  store: WorkspaceStore,
  req: Request,
  res: Response,
  tenantId: string,
  workspaceId: string,
  body: AppendLedgerBody
): Promise<void> {
  const rawAuthorId = typeof body.author === 'string' ? body.author : body.author?.id;
  const rawAuthorName = typeof body.author === 'string' ? body.author : body.author?.name;
  const actor = resolveAuthoritativeActor(req, rawAuthorId, rawAuthorName);
  if (!actor) {
    sendProblemCode(req, res, 'INVALID_JSON_INPUT', {
      detail: 'Author identity is required when unauthenticated.',
    });
    return;
  }

  const newEntryPayload = buildLedgerEntryPayload(actor, body);
  try {
    if (isAsyncStore(store)) {
      const added = await store.appendLedgerEntryAsync(
        workspaceId,
        newEntryPayload,
        tenantId,
        body.expectedVersion
      );
      if (!added) {
        sendProblemCode(req, res, 'RESOURCE_NOT_FOUND', { detail: 'Workspace not found' });
        return;
      }
      res.status(201).json({ entry: added.entry, version: added.version });
      return;
    }

    const entry = store.appendLedgerEntry(workspaceId, newEntryPayload);
    if (!entry) {
      sendProblemCode(req, res, 'RESOURCE_NOT_FOUND', { detail: 'Workspace not found' });
      return;
    }
    res.status(201).json({ entry });
  } catch (err: unknown) {
    if (handleVersionConflict(req, res, err)) return;
    throw err;
  }
}
