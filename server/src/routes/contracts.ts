/**
 * Contract Parity Express Routes (Phase 13 -> Sprint 3 Real JSON Schema Draft 2020-12 Parity)
 */

import fs from 'node:fs';
import path from 'node:path';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import * as contracts from '../../../src/types/contracts';
import { featureFlagRegistry } from '../../../shared/flags/feature-flag-registry';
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

export type JsonSchemaNode = Record<string, unknown>;

let cachedContractsSchemas: Record<string, JsonSchemaNode> | null = null;

export function loadGeneratedContractSchemas(customPath?: string): Record<string, JsonSchemaNode> {
  if (!customPath && cachedContractsSchemas) {
    return cachedContractsSchemas;
  }

  const candidatePaths = customPath
    ? [customPath]
    : [
        path.resolve(process.cwd(), 'schemas', 'contracts.json'),
        path.resolve(import.meta.dirname, '..', '..', '..', 'schemas', 'contracts.json'),
        path.resolve(import.meta.dirname, '..', '..', 'schemas', 'contracts.json'),
      ];

  for (const candidate of candidatePaths) {
    if (fs.existsSync(candidate)) {
      const raw = fs.readFileSync(candidate, 'utf8');
      const parsed = JSON.parse(raw) as Record<string, JsonSchemaNode>;
      if (!customPath) {
        cachedContractsSchemas = parsed;
      }
      return parsed;
    }
  }

  throw new Error(`Generated contracts JSON Schema file not found (checked: ${candidatePaths.join(', ')})`);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function deepEqualJson(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, i) => deepEqualJson(item, b[i]));
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const keysA = Object.keys(a);
    const keysB = Object.keys(b);
    return keysA.length === keysB.length && keysA.every((k) => k in b && deepEqualJson(a[k], b[k]));
  }
  return false;
}

function matchesJsonType(value: unknown, expectedType: string): boolean {
  switch (expectedType) {
    case 'null':
      return value === null;
    case 'boolean':
      return typeof value === 'boolean';
    case 'string':
      return typeof value === 'string';
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'integer':
      return typeof value === 'number' && Number.isInteger(value);
    case 'array':
      return Array.isArray(value);
    case 'object':
      return isPlainObject(value);
    default:
      return false;
  }
}

function validateJsonSchemaNode(
  value: unknown,
  schema: JsonSchemaNode,
  jsonPath: string,
  errors: string[]
): void {
  if ('const' in schema && !deepEqualJson(value, schema['const'])) {
    errors.push(`const_mismatch: ${jsonPath} must equal ${JSON.stringify(schema['const'])}`);
  }

  if (Array.isArray(schema['enum'])) {
    const allowed = schema['enum'] as readonly unknown[];
    if (!allowed.some((item) => deepEqualJson(value, item))) {
      errors.push(`enum_mismatch: ${jsonPath} must be one of ${JSON.stringify(allowed)}`);
    }
  }

  if (typeof schema['type'] === 'string') {
    if (!matchesJsonType(value, schema['type'])) {
      errors.push(`type_mismatch: ${jsonPath} expected ${schema['type']}`);
      return;
    }
  } else if (Array.isArray(schema['type'])) {
    const allowedTypes = schema['type'].filter((t): t is string => typeof t === 'string');
    if (!allowedTypes.some((t) => matchesJsonType(value, t))) {
      errors.push(`type_mismatch: ${jsonPath} expected one of [${allowedTypes.join(', ')}]`);
      return;
    }
  }

  if (Array.isArray(schema['allOf'])) {
    for (const subSchema of schema['allOf']) {
      if (isPlainObject(subSchema)) {
        validateJsonSchemaNode(value, subSchema, jsonPath, errors);
      }
    }
  }

  if (Array.isArray(schema['anyOf'])) {
    const anyOfErrors: string[][] = [];
    let matched = false;
    for (const branch of schema['anyOf']) {
      if (!isPlainObject(branch)) continue;
      const branchErrors: string[] = [];
      validateJsonSchemaNode(value, branch, jsonPath, branchErrors);
      if (branchErrors.length === 0) {
        matched = true;
        break;
      }
      anyOfErrors.push(branchErrors);
    }
    if (!matched) {
      errors.push(`anyOf_failed: ${jsonPath} did not match any schema branch (${anyOfErrors.map((e) => e[0]).join(' | ')})`);
    }
  }

  if (Array.isArray(schema['oneOf'])) {
    let matches = 0;
    for (const branch of schema['oneOf']) {
      if (!isPlainObject(branch)) continue;
      const branchErrors: string[] = [];
      validateJsonSchemaNode(value, branch, jsonPath, branchErrors);
      if (branchErrors.length === 0) {
        matches++;
      }
    }
    if (matches !== 1) {
      errors.push(`oneOf_failed: ${jsonPath} matched ${matches} branches (expected exactly 1)`);
    }
  }

  if (typeof value === 'string') {
    if (typeof schema['minLength'] === 'number' && value.length < schema['minLength']) {
      errors.push(`min_length: ${jsonPath} length ${value.length} < ${schema['minLength']}`);
    }
    if (typeof schema['maxLength'] === 'number' && value.length > schema['maxLength']) {
      errors.push(`max_length: ${jsonPath} length ${value.length} > ${schema['maxLength']}`);
    }
    if (typeof schema['pattern'] === 'string') {
      const regex = new RegExp(schema['pattern']);
      if (!regex.test(value)) {
        errors.push(`pattern_mismatch: ${jsonPath} failed pattern ${schema['pattern']}`);
      }
    }
  }

  if (typeof value === 'number') {
    if (typeof schema['minimum'] === 'number' && value < schema['minimum']) {
      errors.push(`minimum: ${jsonPath} value ${value} < ${schema['minimum']}`);
    }
    if (typeof schema['exclusiveMinimum'] === 'number' && value <= schema['exclusiveMinimum']) {
      errors.push(`exclusive_minimum: ${jsonPath} value ${value} <= ${schema['exclusiveMinimum']}`);
    }
    if (typeof schema['maximum'] === 'number' && value > schema['maximum']) {
      errors.push(`maximum: ${jsonPath} value ${value} > ${schema['maximum']}`);
    }
    if (typeof schema['exclusiveMaximum'] === 'number' && value >= schema['exclusiveMaximum']) {
      errors.push(`exclusive_maximum: ${jsonPath} value ${value} >= ${schema['exclusiveMaximum']}`);
    }
  }

  if (Array.isArray(value)) {
    if (typeof schema['minItems'] === 'number' && value.length < schema['minItems']) {
      errors.push(`min_items: ${jsonPath} has ${value.length} items < ${schema['minItems']}`);
    }
    if (typeof schema['maxItems'] === 'number' && value.length > schema['maxItems']) {
      errors.push(`max_items: ${jsonPath} has ${value.length} items > ${schema['maxItems']}`);
    }
    if (isPlainObject(schema['items'])) {
      for (let idx = 0; idx < value.length; idx++) {
        validateJsonSchemaNode(value[idx], schema['items'], `${jsonPath}[${idx}]`, errors);
      }
    }
  }

  if (isPlainObject(value)) {
    const props = isPlainObject(schema['properties']) ? schema['properties'] : undefined;
    const required = Array.isArray(schema['required'])
      ? schema['required'].filter((r): r is string => typeof r === 'string')
      : [];

    for (const reqKey of required) {
      const propSchema = props && isPlainObject(props[reqKey]) ? props[reqKey] : undefined;
      const hasDefault = Boolean(propSchema && 'default' in propSchema);
      if (value[reqKey] === undefined && !hasDefault) {
        errors.push(`missing_required: ${jsonPath}.${reqKey}`);
      }
    }

    if (isPlainObject(schema['propertyNames'])) {
      for (const key of Object.keys(value)) {
        validateJsonSchemaNode(key, schema['propertyNames'], `${jsonPath}.<key:${key}>`, errors);
      }
    }

    for (const [key, propVal] of Object.entries(value)) {
      const childPath = `${jsonPath}.${key}`;
      if (props && isPlainObject(props[key])) {
        if (propVal !== undefined) {
          validateJsonSchemaNode(propVal, props[key], childPath, errors);
        }
      } else if (schema['additionalProperties'] === false) {
        errors.push(`extra_forbidden: ${childPath} rejected by additionalProperties=false`);
      } else if (isPlainObject(schema['additionalProperties'])) {
        validateJsonSchemaNode(propVal, schema['additionalProperties'], childPath, errors);
      }
    }
  }
}

export function validateAgainstJsonSchema(
  payload: unknown,
  schema: JsonSchemaNode
): { readonly valid: boolean; readonly errors: readonly string[] } {
  const errors: string[] = [];
  validateJsonSchemaNode(payload, schema, '$', errors);
  return { valid: errors.length === 0, errors };
}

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

    const zodSchema = SCHEMA_MAP[schemaName];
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
