/**
 * Proposal Loop Express Routes (Phase 12, Sprint 12.2 -> Sprint 4 Zod Middleware & RFC 9457)
 */

import { Router } from 'express';
import { z } from 'zod';
import { proposalLoop } from '../../../src/services/proof/proposal-loop/proposal-loop';
import { automationMetrics } from '../../../src/services/proof/metrics/automation-metrics';
import { validateRequest, getValidated } from '../middleware/validate-request';
import { sendProblemCode } from '../middleware/error-handler';
import { getErrorMessage } from '../../../shared/errors/error-utils';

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
  async (req, res) => {
    try {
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
    } catch (err: unknown) {
      sendProblemCode(req, res, 'INTERNAL_SERVER_ERROR', { detail: getErrorMessage(err) });
      return;
    }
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
      res.write(`data: ${JSON.stringify({ type: 'HEARTBEAT', timestamp: Date.now() })}\n\n`);
    }, 10000);

    req.on('close', () => {
      clearInterval(timer);
      res.end();
    });
  }
);
