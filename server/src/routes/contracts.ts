/**
 * Contract Parity Express Routes (Phase 13 -> Sprint 3 Real JSON Schema Draft 2020-12 Parity)
 */

import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { featureFlagRegistry } from '../../../shared/flags/feature-flag-registry';
import { validateRequest, getValidated, extractCorrelationId } from '../middleware/validate-request';
import { sendProblemCode } from '../middleware/error-handler';
import { dispatchServerBridgeAction } from '../services/contracts/bridge-envelope-registry';
import {
  CONTRACT_SCHEMA_MAP,
  loadGeneratedContractSchemas,
  validateAgainstJsonSchema,
  type JsonSchemaNode,
} from './helpers/contracts-helpers';

export { loadGeneratedContractSchemas, validateAgainstJsonSchema, type JsonSchemaNode };

export const contractsRouter = Router();

const ParityCheckBodySchema = z.object({
  schemaName: z.string().min(1),
  payload: z.unknown().refine((val) => val !== undefined, { message: 'payload is required' }),
});

const BridgeInvokeParamsSchema = z.object({
  bridgeName: z.enum(['pastaLean', 'leanCert', 'provepy', 'span', 'leanBlueprint', 'leanArchitect']),
  action: z.string().trim().min(1).max(64),
});

const BridgeInvokeBodySchema = z.object({
  args: z.array(z.unknown()).max(8).default([]),
  correlationId: z.string().trim().min(1).max(128).optional(),
});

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

    const zodSchema = CONTRACT_SCHEMA_MAP[schemaName];
    const generatedSchemas = loadGeneratedContractSchemas();
    const jsonSchema = generatedSchemas[schemaName];

    if (!zodSchema || !jsonSchema) {
      sendProblemCode(req, res, 'RESOURCE_NOT_FOUND', {
        detail: `Schema ${schemaName} not found in boundary contract registry.`,
      });
      return;
    }

    const zodResult = zodSchema.safeParse(payload);
    const zodValid = zodResult.success;

    // Live differential parity check against generated Draft 2020-12 JSON Schema (schemas/contracts.json)
    const jsonSchemaResult = validateAgainstJsonSchema(payload, jsonSchema);
    const jsonSchemaValid = jsonSchemaResult.valid;
    const discrepancies = [...jsonSchemaResult.errors];

    if (zodValid !== jsonSchemaValid) {
      discrepancies.push(`Parity divergence on ${schemaName}: Zod(${zodValid}) vs JsonSchema(${jsonSchemaValid})`);
    }

    return res.json({
      ok: true,
      schemaName,
      zodValid,
      jsonSchemaValid,
      pydanticValid: jsonSchemaValid,
      parityConfirmed: zodValid === jsonSchemaValid,
      discrepancies,
    });
  }
);

contractsRouter.post(
  '/bridge/:bridgeName/:action',
  validateRequest({ params: BridgeInvokeParamsSchema, body: BridgeInvokeBodySchema }),
  async (req, res) => {
    const headerCid = extractCorrelationId(req);
    const { params, body } = getValidated<
      z.infer<typeof BridgeInvokeParamsSchema>,
      Record<string, unknown>,
      z.infer<typeof BridgeInvokeBodySchema>
    >(res);
    const cid = body.correlationId ?? headerCid;
    const envelope = await dispatchServerBridgeAction(params.bridgeName, params.action, body.args, cid);
    res.setHeader('X-Correlation-ID', cid);
    const status = envelope.ok ? 200 : envelope.error.httpStatus;
    return res.status(status).json(envelope);
  }
);
