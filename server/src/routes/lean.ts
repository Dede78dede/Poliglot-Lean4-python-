/**
 * Lean 4 Execution & Consensus Verification Routes (`/api/v1/lean`)
 *
 * Validates snippet execution and hybrid consensus requests via Zod schemas,
 * strictly enforcing:
 * - Single-engine `/execute` NEVER marks outputs as kernel-certified or mints certificates.
 * - `/consensus` performs canonicalization v2 validation, digest verification,
 *   forged-evidence rejection, and deterministic lexical preflight BEFORE calling engines.
 */

import { Router, type Request, type Response } from 'express';
import {
  ConsensusRequestSchema,
  LeanExecuteRequestSchema,
} from '../../../shared/contracts/api-contracts';
import type { KiminaClientProxy } from '../services/kimina-client-proxy';
import type { LeanProjectRunner } from '../services/lean-project-runner';
import { ConsensusExecutionOrchestrator } from '../services/verification/consensus-orchestrator';
import { validateRequest } from '../middleware/validate-request';
import {
  handleLeanConsensusRequest,
  handleLeanExecuteRequest,
  rejectForgedEvidence,
  validateConsensusPayloadContract,
} from './helpers/lean-helpers';

export function createLeanRouter(proxy: KiminaClientProxy, runner?: LeanProjectRunner): Router {
  const router = Router();
  const orchestrator = new ConsensusExecutionOrchestrator(proxy, runner);

  // POST /api/v1/lean/execute — strictly non-certifying single-engine check
  router.post(
    '/execute',
    validateRequest({ body: LeanExecuteRequestSchema }),
    (req: Request, res: Response): Promise<void> => handleLeanExecuteRequest(req, res, proxy),
  );

  // POST /api/v1/lean/consensus — dual-engine adjudication authority
  router.post(
    '/consensus',
    rejectForgedEvidence,
    validateConsensusPayloadContract,
    validateRequest({ body: ConsensusRequestSchema }),
    (req: Request, res: Response): Promise<void> =>
      handleLeanConsensusRequest(req, res, proxy, orchestrator),
  );

  return router;
}
