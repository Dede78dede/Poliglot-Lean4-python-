/**
 * Proposal Loop Express Routes (Phase 12, Sprint 12.2 — Express 5 Error Propagation & RFC 9457)
 */

import { Router } from 'express';
import { z } from 'zod';
import { proposalLoop } from '../../../shared/proof/proposal-loop';
import { automationMetrics } from '../../../shared/metrics/automation-metrics';
import { validateRequest, getValidated } from '../middleware/validate-request';

const ProposalLoopRequestSchema = z.object({
  declarationId: z.string().min(1),
  goal: z.string().min(1),
  config: z.record(z.string(), z.unknown()).optional(),
  toolchain: z.string().min(1).optional(),
});

const DeclarationIdParamSchema = z.object({
  declarationId: z.string().min(1),
});

export const proposalLoopRouter = Router();

proposalLoopRouter.post(
  '/',
  validateRequest({ body: ProposalLoopRequestSchema }),
  async (_req, res) => {
    const { body } = getValidated<
      Record<string, string>,
      Record<string, unknown>,
      z.infer<typeof ProposalLoopRequestSchema>
    >(res);

    const result = await proposalLoop.run(body.declarationId, body.goal, {
      config: body.config,
      toolchain: body.toolchain,
    });

    automationMetrics.recordProposal(result.proved, result.totalCostUsd);
    return res.json(result);
  }
);

proposalLoopRouter.get(
  '/events/:declarationId',
  validateRequest({ params: DeclarationIdParamSchema }),
  (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');

    const { declarationId } = req.params;
    res.write(`data: ${JSON.stringify({ type: 'LOOP_INIT', declarationId, timestamp: Date.now() })}\n\n`);

    const timer = setInterval(() => {
      if (!res.writableEnded) {
        res.write(`data: ${JSON.stringify({ type: 'HEARTBEAT', timestamp: Date.now() })}\n\n`);
      }
    }, 10000);
    timer.unref?.();

    let cleaned = false;
    const cleanup = (): void => {
      if (cleaned) return;
      cleaned = true;
      clearInterval(timer);
      if (!res.writableEnded) {
        res.end();
      }
    };

    req.on('close', cleanup);
    res.on('close', cleanup);
  }
);
