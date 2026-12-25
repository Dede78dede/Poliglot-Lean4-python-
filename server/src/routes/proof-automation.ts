/**
 * Proof Automation & Speculative Verification Routes (`/api/v1/proof`)
 *
 * Coordinates automated proof tactics, Axle repair workflows, blueprint sync,
 * and feature-gated speculative LeanBeam probes under strict epistemic bounds.
 */

import { Router, type Request, type Response } from 'express';
import { ProofCoordinator } from '../services/proof/proof-coordinator';
import { AxleAdvancedService } from '../services/proof/axle-advanced';
import { BlueprintSyncService } from '../services/proof/blueprint-sync';
import type { WorkspaceStore } from '../services/collaboration/workspace-store';
import { validateRequest, getValidated, extractCorrelationId } from '../middleware/validate-request';
import { sendProblemCode } from '../middleware/error-handler';
import { automationMetrics } from '../../../shared/metrics/automation-metrics';
import {
  BlueprintSyncBodySchema,
  BlueprintSyncParamSchema,
  BlueprintSyncWithIdBodySchema,
  CodeConsentBodySchema,
  DisproveBodySchema,
  DuperBodySchema,
  PaperproofBodySchema,
  ProbeBodySchema,
  SpeculativeBatchBodySchema,
  ensureLeanBeamEnabled,
  getRequestTenantId,
  runSpeculativeTacticBatch,
  storeHasAsyncPersistence,
  type BlueprintSyncBody,
  type BlueprintSyncParam,
  type BlueprintSyncWithIdBody,
  type CodeConsentBody,
  type DisproveBody,
  type DuperBody,
  type PaperproofBody,
  type ProbeBody,
  type SpeculativeBatchBody,
} from './helpers/proof-automation-helpers';

async function executeBlueprintSync(
  req: Request,
  res: Response,
  workspaceStore: WorkspaceStore,
  syncService: BlueprintSyncService,
  workspaceId: string,
  body: BlueprintSyncBody
): Promise<void> {
  const tenantId = getRequestTenantId(req);
  const ws = storeHasAsyncPersistence(workspaceStore)
    ? await workspaceStore.getWorkspaceAsync(workspaceId, tenantId)
    : workspaceStore.getWorkspace(workspaceId);
  if (!ws) {
    sendProblemCode(req, res, 'RESOURCE_NOT_FOUND', { detail: 'Workspace not found' });
    return;
  }

  const result = syncService.syncWorkspace(ws, {
    mode: body.mode,
    files: body.files,
    targetLeanFilePath: body.targetLeanFilePath,
  });

  res.status(200).json(result);
}

async function handlePaperproofRequest(req: Request, res: Response): Promise<void> {
  const { body } = getValidated<Record<string, string>, Record<string, unknown>, PaperproofBody>(res);
  const isEnabled = process.env.ENABLE_PAPERPROOF_PLAYBACK === 'true' || body.force === true;
  if (!isEnabled && process.env.NODE_ENV === 'production') {
    sendProblemCode(req, res, 'PAPERPROOF_UNAVAILABLE', {
      error: 'PAPERPROOF_DISABLED',
      detail: 'Paperproof playback is disabled by feature flag ENABLE_PAPERPROOF_PLAYBACK=false',
    });
    return;
  }

  const { defaultPaperproofClient } = await import('../../../shared/mcp/paperproof-mcp-client');
  const toolName = body.action === 'steps' ? 'lean_proof_steps' : 'lean_proof_structure';
  const result = await defaultPaperproofClient.callTool({
    toolName,
    arguments: {
      path: String(body.path || 'Main.lean'),
      theoremName: body.theoremName,
    },
  });

  if (!result.success) {
    sendProblemCode(req, res, 'INVALID_JSON_INPUT', {
      error: 'PAPERPROOF_ERROR',
      detail: result.error,
    });
    return;
  }

  res.status(200).json(result.data);
}

export function createProofAutomationRouter(
  coordinator: ProofCoordinator,
  axle: AxleAdvancedService,
  syncService: BlueprintSyncService,
  workspaceStore: WorkspaceStore
): Router {
  const router = Router();

  router.get('/metrics', (_req: Request, res: Response) => {
    res.status(200).json(automationMetrics.getMetrics());
  });

  // Task P8-1: Duper Auto-Prove with Fallback Chain
  router.post('/duper', validateRequest({ body: DuperBodySchema }), async (req: Request, res: Response) => {
    const { body } = getValidated<Record<string, string>, Record<string, unknown>, DuperBody>(res);
    if (!coordinator.isDuperEnabled()) {
      sendProblemCode(req, res, 'FEATURE_DISABLED', {
        error: 'DUPER_DISABLED',
        detail: 'Duper automated prover is disabled by feature flag ENABLE_DUPER=false',
      });
      return;
    }
    const result = await coordinator.autoProve({
      goal: body.goal,
      contextCode: body.contextCode,
      timeoutMs: body.timeoutMs !== undefined ? Number(body.timeoutMs) : undefined,
    });
    res.status(200).json(result);
  });

  // Task P8-2: AXLE Disprove, Extract Proof States, Simplify Theorem
  router.post('/disprove', validateRequest({ body: DisproveBodySchema }), async (_req: Request, res: Response) => {
    const { body } = getValidated<Record<string, string>, Record<string, unknown>, DisproveBody>(res);
    res.status(200).json(await axle.disprove({ statement: body.statement, consentGiven: Boolean(body.consentGiven) }));
  });

  router.post('/extract-states', validateRequest({ body: CodeConsentBodySchema }), async (_req: Request, res: Response) => {
    const { body } = getValidated<Record<string, string>, Record<string, unknown>, CodeConsentBody>(res);
    res.status(200).json(await axle.extractProofStates({ code: body.code, consentGiven: Boolean(body.consentGiven) }));
  });

  router.post('/simplify', validateRequest({ body: CodeConsentBodySchema }), async (_req: Request, res: Response) => {
    const { body } = getValidated<Record<string, string>, Record<string, unknown>, CodeConsentBody>(res);
    res.status(200).json(await axle.simplifyTheorem({ code: body.code, consentGiven: Boolean(body.consentGiven) }));
  });

  // Task P8-3: LeanArchitect Blueprint Sync (body and parameterized aliases)
  router.post('/blueprint/sync', validateRequest({ body: BlueprintSyncWithIdBodySchema }), async (req: Request, res: Response) => {
    const { body } = getValidated<Record<string, string>, Record<string, unknown>, BlueprintSyncWithIdBody>(res);
    await executeBlueprintSync(req, res, workspaceStore, syncService, body.workspaceId, body);
  });

  router.post(
    '/workspaces/:id/blueprint/sync',
    validateRequest({ params: BlueprintSyncParamSchema, body: BlueprintSyncBodySchema }),
    async (req: Request, res: Response) => {
      const { params, body } = getValidated<BlueprintSyncParam, Record<string, unknown>, BlueprintSyncBody>(res);
      await executeBlueprintSync(req, res, workspaceStore, syncService, params.id, body);
    }
  );

  // Phase 11.1 & Phase 15 Wave 2: Speculative Tactic Execution via lean-beam
  router.post('/probe', ensureLeanBeamEnabled, validateRequest({ body: ProbeBodySchema }), async (_req: Request, res: Response) => {
    const { body } = getValidated<Record<string, string>, Record<string, unknown>, ProbeBody>(res);
    const { defaultLeanBeamClient } = await import('../../../shared/mcp/lean-beam-client');
    const result = await defaultLeanBeamClient.runAt({
      path: String(body.path || 'Main.lean'),
      version: Number(body.version || 1),
      line: Number(body.line || 1),
      character: Number(body.character || 0),
      text: body.text,
      workspace: body.workspace,
      toolchain: body.toolchain,
    });
    res.status(200).json(result);
  });

  // Phase 15 Wave 2: Parallel Speculative Tactic Beam Search
  router.post('/speculative', ensureLeanBeamEnabled, validateRequest({ body: SpeculativeBatchBodySchema }), async (req: Request, res: Response) => {
    const correlationId = extractCorrelationId(req);
    const { body } = getValidated<Record<string, string>, Record<string, unknown>, SpeculativeBatchBody>(res);
    await runSpeculativeTacticBatch(res, body, correlationId);
  });

  // Task PP-1: Paperproof Playback
  router.post('/paperproof', validateRequest({ body: PaperproofBodySchema }), handlePaperproofRequest);

  return router;
}
