/**
 * Proof Reuse Express Routes (Phase 12, Sprint 12.1 -> Sprint 4 Zod Middleware & RFC 9457)
 */

import { Router } from 'express';
import { proofReuseService } from '../../../src/services/proof/reuse/proof-reuse-service';
import { automationMetrics } from '../../../src/services/proof/metrics/automation-metrics';
import { ProofReuseQuerySchema } from '../../../src/types/contracts';
import { validateRequest, getValidated } from '../middleware/validate-request';
import { sendProblemCode } from '../middleware/error-handler';
import { getErrorMessage } from '../../../shared/errors/error-utils';
import type { z } from 'zod';

type ProofReuseQuery = z.infer<typeof ProofReuseQuerySchema>;

export const proofReuseRouter = Router();

proofReuseRouter.post(
  '/search',
  validateRequest({ body: ProofReuseQuerySchema }),
  async (req, res) => {
    try {
      const { body: query } = getValidated<Record<string, string>, Record<string, unknown>, ProofReuseQuery>(res);
      const results = await proofReuseService.search(query);
      const firstResult = results[0];
      const hit = firstResult !== undefined && firstResult.similarity >= (query.minSimilarity ?? 0.85);
      automationMetrics.recordReuse(hit, hit ? 350 : 0);
      return res.json(results);
    } catch (err: unknown) {
      sendProblemCode(req, res, 'INTERNAL_SERVER_ERROR', { detail: getErrorMessage(err) });
      return;
    }
  }
);

proofReuseRouter.get('/metrics', async (req, res) => {
  try {
    const metrics = await proofReuseService.metrics();
    return res.json(metrics);
  } catch (err: unknown) {
    sendProblemCode(req, res, 'INTERNAL_SERVER_ERROR', { detail: getErrorMessage(err) });
    return;
  }
});

proofReuseRouter.post('/reindex', async (_req, res) => {
  return res.json({ status: 'reindexed', timestamp: new Date().toISOString() });
});
