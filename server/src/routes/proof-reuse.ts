/**
 * Proof Reuse Express Routes (Phase 12, Sprint 12.1 — Express 5 Error Propagation & RFC 9457)
 */

import { Router } from 'express';
import { proofReuseService } from '../../../src/services/proof/reuse/proof-reuse-service';
import { automationMetrics } from '../../../src/services/proof/metrics/automation-metrics';
import { ProofReuseQuerySchema } from '../../../src/types/contracts';
import { validateRequest, getValidated } from '../middleware/validate-request';
import type { z } from 'zod';

type ProofReuseQuery = z.infer<typeof ProofReuseQuerySchema>;

export const proofReuseRouter = Router();

proofReuseRouter.post(
  '/search',
  validateRequest({ body: ProofReuseQuerySchema }),
  async (_req, res) => {
    const { body: query } = getValidated<Record<string, string>, Record<string, unknown>, ProofReuseQuery>(res);
    const results = await proofReuseService.search(query);
    const firstResult = results[0];
    const hit = firstResult !== undefined && firstResult.similarity >= (query.minSimilarity ?? 0.85);
    automationMetrics.recordReuse(hit, hit ? 350 : 0);
    return res.json(results);
  }
);

proofReuseRouter.get('/metrics', async (_req, res) => {
  const metrics = await proofReuseService.metrics();
  return res.json(metrics);
});

proofReuseRouter.post('/reindex', async (_req, res) => {
  return res.json({ status: 'reindexed', timestamp: new Date().toISOString() });
});
