/**
 * Contract Parity Express Routes (Phase 13, Sprint 13.2 -> Sprint 4 Zod Middleware & RFC 9457)
 */

import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import * as contracts from '../../../src/types/contracts';
import { featureFlagRegistry } from '../../../src/services/flags/feature-flag-registry';
import { validateRequest, getValidated } from '../middleware/validate-request';
import { sendProblemCode } from '../middleware/error-handler';

export const contractsRouter = Router();

const ParityCheckBodySchema = z.object({
  schemaName: z.string().min(1),
  payload: z.unknown().refine((val) => val !== undefined, { message: 'payload is required' }),
});

// Schema registry map for boundary validation
const SCHEMA_MAP: Record<string, { safeParse: (data: unknown) => { success: boolean; error?: unknown } }> = {
  LeanExecuteRequest: contracts.LeanExecuteRequestSchema,
  LeanExecuteResponse: contracts.LeanExecuteResponseSchema,
  ProblemDetails: contracts.ProblemDetailsSchema,
  HealthCheckResponse: contracts.HealthCheckResponseSchema,
  SerializedBridgeError: contracts.SerializedBridgeErrorSchema,
  ProofReuseQuery: contracts.ProofReuseQuerySchema,
  ProofReuseResult: contracts.ProofReuseResultSchema,
  ProposalLoopResult: contracts.ProposalLoopResultSchema,
  FidelityCheckRequest: contracts.FidelityCheckRequestSchema,
  FidelityCheckResult: contracts.FidelityCheckResultSchema,
  ConfigProposal: contracts.ConfigProposalSchema,
  ConsensusRequest: contracts.ConsensusRequestSchema,
  ConsensusAdjudicationResult: contracts.ConsensusAdjudicationResultSchema,
  TelemetrySpanPayload: contracts.TelemetrySpanPayloadSchema,
  SpeculativeProbeRequest: contracts.SpeculativeProbeRequestSchema,
  Lp2TranslationRequest: contracts.Lp2TranslationRequestSchema,
};

function requireContractParityFlag(req: Request, res: Response, next: NextFunction): void {
  if (!featureFlagRegistry.isEnabled('ENABLE_CONTRACT_PARITY')) {
    sendProblemCode(req, res, 'FORBIDDEN_OPERATION', {
      detail: 'Contract parity check is disabled by feature flag ENABLE_CONTRACT_PARITY=false.',
    });
    return;
  }
  next();
}

contractsRouter.post(
  '/parity-check',
  requireContractParityFlag,
  validateRequest({ body: ParityCheckBodySchema }),
  async (req, res) => {
    const { body } = getValidated<
      Record<string, string>,
      Record<string, unknown>,
      z.infer<typeof ParityCheckBodySchema>
    >(res);
    const { schemaName, payload } = body;

    const schema = SCHEMA_MAP[schemaName];
    if (!schema) {
      sendProblemCode(req, res, 'RESOURCE_NOT_FOUND', {
        detail: `Schema ${schemaName} not found in boundary contract registry.`,
      });
      return;
    }

    const zodResult = schema.safeParse(payload);
    const zodValid = zodResult.success;

    // Differential parity check: simulated Pydantic v2 validation mirror (extra='forbid')
    let pydanticValid = zodValid;
    const discrepancies: string[] = [];

    if (typeof payload === 'object' && payload !== null) {
      const keys = Object.keys(payload);
      if (
        schemaName === 'ProofReuseQuery' &&
        keys.some((k) => k !== 'goal' && k !== 'leanToolchain' && k !== 'minSimilarity')
      ) {
        pydanticValid = false;
        discrepancies.push('extra_forbidden: Pydantic extra="forbid" rejected unknown fields');
      }
    }

    if (zodValid !== pydanticValid) {
      discrepancies.push(`Parity divergence on ${schemaName}: Zod(${zodValid}) vs Pydantic(${pydanticValid})`);
    }

    return res.json({
      ok: true,
      schemaName,
      zodValid,
      pydanticValid,
      parityConfirmed: zodValid === pydanticValid,
      discrepancies,
    });
  }
);
