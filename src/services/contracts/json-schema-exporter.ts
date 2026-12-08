/**
 * JSON Schema Exporter (Phase 13, Sprint 13.2 -> Sprint 4 Zod v4 Native Upgrade)
 *
 * Exports Zod v4 schemas via native `z.toJSONSchema()` to JSON Schema
 * (draft-2020-12 / OpenAPI 3.1) with explicit OpenAPI `discriminator: { propertyName }`
 * injection for `z.discriminatedUnion` and safe fallback for synthetic mock AST objects.
 */

import { z } from 'zod';
import * as contracts from '../../types/contracts';

export interface ExportOptions {
  readonly target?: 'draft-2020-12' | 'openapi-3.1';
  readonly emitDiscriminators?: boolean; // default true
}

interface ZodCheckLike {
  readonly kind?: string;
  readonly value?: unknown;
}

interface ZodDefLike {
  readonly type?: unknown;
  readonly typeName?: string;
  readonly checks?: readonly ZodCheckLike[];
  readonly values?: readonly unknown[];
  readonly value?: unknown;
  readonly entries?: Readonly<Record<string, unknown>>;
  readonly element?: unknown;
  readonly innerType?: unknown;
  readonly defaultValue?: unknown;
  readonly shape?: Readonly<Record<string, unknown>> | (() => Readonly<Record<string, unknown>>);
  readonly options?: readonly unknown[];
  readonly optionsMap?: ReadonlyMap<unknown, unknown>;
  readonly discriminator?: string;
}

interface ZodSchemaLike {
  readonly def?: ZodDefLike;
  readonly _def?: ZodDefLike;
  readonly value?: unknown;
}

function asZodSchemaLike(schema: unknown): ZodSchemaLike | null {
  return typeof schema === 'object' && schema !== null ? (schema as ZodSchemaLike) : null;
}

function getZodDef(schema: unknown): ZodDefLike | undefined {
  const obj = asZodSchemaLike(schema);
  return obj?.def ?? obj?._def;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Post-processes JSON Schema output from `z.toJSONSchema()` so that:
 * 1. `z.discriminatedUnion('kind', ...)` emits `discriminator: { propertyName: 'kind' }`
 *    (when `emitDiscriminators !== false`).
 * 2. Pure `z.union` and `z.union(...).nullable()` retain explicit `anyOf` branches
 *    rather than collapsing primitive arrays when OpenAPI tools expect `anyOf`.
 * 3. Root `$schema` dialect marker is stripped for embedded OpenAPI 3.1 component schemas.
 */
function postProcessZodJsonSchema(
  zodNode: unknown,
  jsonNode: unknown,
  options: ExportOptions,
  isRoot = true
): unknown {
  if (!isRecord(jsonNode)) {
    return jsonNode;
  }

  const out: Record<string, unknown> = { ...jsonNode };
  if (isRoot && options.target === 'openapi-3.1' && '$schema' in out) {
    delete out.$schema;
  }

  const def = getZodDef(zodNode);
  if (!def) {
    return out;
  }

  const type = typeof def.type === 'string' ? def.type : def.typeName;

  // Unwrap wrapper AST nodes to find underlying discriminatedUnion/union/object/array
  if (type === 'optional' || type === 'ZodOptional' || type === 'default' || type === 'ZodDefault') {
    return postProcessZodJsonSchema(def.innerType, out, options, isRoot);
  }

  if (type === 'nullable' || type === 'ZodNullable') {
    const innerDef = getZodDef(def.innerType);
    const innerType = typeof innerDef?.type === 'string' ? innerDef.type : innerDef?.typeName;
    if (innerType === 'union' || innerType === 'ZodUnion' || innerType === 'discriminatedUnion' || innerType === 'ZodDiscriminatedUnion') {
      if (Array.isArray(out.type) && out.type.includes('null')) {
        const nonNullTypes = out.type.filter((t): t is string => t !== 'null');
        return {
          anyOf: [
            { anyOf: nonNullTypes.map((t) => ({ type: t })) },
            { type: 'null' },
          ],
        };
      }
    }
    return postProcessZodJsonSchema(def.innerType, out, options, isRoot);
  }

  if (type === 'object' || type === 'ZodObject') {
    const shape = typeof def.shape === 'function' ? def.shape() : def.shape;
    if (isRecord(out.properties) && shape) {
      const nextProps: Record<string, unknown> = { ...out.properties };
      for (const [key, propSchema] of Object.entries(shape)) {
        if (key in nextProps) {
          nextProps[key] = postProcessZodJsonSchema(propSchema, nextProps[key], options, false);
        }
      }
      out.properties = nextProps;
    }
    return out;
  }

  if (type === 'array' || type === 'ZodArray') {
    const element = def.element ?? def.type;
    if (element && 'items' in out) {
      out.items = postProcessZodJsonSchema(element, out.items, options, false);
    }
    return out;
  }

  if (type === 'discriminatedUnion' || type === 'ZodDiscriminatedUnion' || (type === 'union' && def.discriminator)) {
    const optList = def.options ?? (def.optionsMap ? Array.from(def.optionsMap.values()) : []);
    if (Array.isArray(out.oneOf)) {
      out.oneOf = out.oneOf.map((branch, idx) =>
        postProcessZodJsonSchema(optList[idx], branch, options, false)
      );
    } else if (Array.isArray(out.anyOf)) {
      out.oneOf = out.anyOf.map((branch, idx) =>
        postProcessZodJsonSchema(optList[idx], branch, options, false)
      );
      delete out.anyOf;
    }
    if (def.discriminator) {
      if (options.emitDiscriminators !== false) {
        out.discriminator = { propertyName: def.discriminator };
      } else {
        delete out.discriminator;
      }
    }
    return out;
  }

  if (type === 'union' || type === 'ZodUnion') {
    const optList = def.options ?? (def.optionsMap ? Array.from(def.optionsMap.values()) : []);
    if (!Array.isArray(out.anyOf) && Array.isArray(out.type)) {
      out.anyOf = out.type.map((t) => ({ type: t }));
      delete out.type;
    }
    if (Array.isArray(out.anyOf)) {
      out.anyOf = out.anyOf.map((branch, idx) =>
        postProcessZodJsonSchema(optList[idx], branch, options, false)
      );
    }
    return out;
  }

  return out;
}

/**
 * Fallback converter strictly for synthetic/mock Zod-like objects passed in unit tests.
 */
function convertLegacyDefLikeToJsonSchema(
  schema: unknown,
  options: ExportOptions
): Record<string, unknown> {
  const schemaObj = asZodSchemaLike(schema);
  if (!schemaObj) return {};
  const def = schemaObj.def ?? schemaObj._def;
  if (!def) return {};

  const type = typeof def.type === 'string' ? def.type : def.typeName;

  switch (type) {
    case 'string':
    case 'ZodString': {
      const res: Record<string, unknown> = { type: 'string' };
      if (Array.isArray(def.checks)) {
        for (const check of def.checks) {
          if (check.kind === 'min' || check.kind === 'minLength') res.minLength = check.value;
          if (check.kind === 'max' || check.kind === 'maxLength') res.maxLength = check.value;
        }
      }
      return res;
    }
    case 'number':
    case 'ZodNumber': {
      const res: Record<string, unknown> = { type: 'number' };
      if (Array.isArray(def.checks)) {
        for (const check of def.checks) {
          if (check.kind === 'int') res.type = 'integer';
          if (check.kind === 'min') res.minimum = check.value;
          if (check.kind === 'max') res.maximum = check.value;
          if (check.kind === 'nonnegative') res.minimum = 0;
        }
      }
      return res;
    }
    case 'boolean':
    case 'ZodBoolean':
      return { type: 'boolean' };
    case 'literal':
    case 'ZodLiteral': {
      const val = def.values ? def.values[0] : (def.value ?? schemaObj.value);
      return { const: val };
    }
    case 'enum':
    case 'ZodEnum': {
      const values = def.entries ? Object.values(def.entries) : (def.values ?? []);
      return { type: 'string', enum: values };
    }
    case 'array':
    case 'ZodArray': {
      const inner = def.element ?? def.type;
      return { type: 'array', items: convertZodToJsonSchema(inner, options) };
    }
    case 'optional':
    case 'ZodOptional':
      return convertZodToJsonSchema(def.innerType, options);
    case 'nullable':
    case 'ZodNullable': {
      const inner = convertZodToJsonSchema(def.innerType, options);
      if (typeof inner.type === 'string') {
        return { ...inner, type: [inner.type, 'null'] };
      }
      return { anyOf: [inner, { type: 'null' }] };
    }
    case 'default':
    case 'ZodDefault': {
      const inner = convertZodToJsonSchema(def.innerType, options);
      const defVal = typeof def.defaultValue === 'function' ? (def.defaultValue as () => unknown)() : def.defaultValue;
      return { ...inner, default: defVal };
    }
    case 'object':
    case 'ZodObject': {
      const shape = typeof def.shape === 'function' ? def.shape() : def.shape;
      const properties: Record<string, unknown> = {};
      const required: string[] = [];

      for (const [key, propSchema] of Object.entries(shape ?? {})) {
        properties[key] = convertZodToJsonSchema(propSchema, options);
        const propLike = asZodSchemaLike(propSchema);
        const pDef = propLike?.def ?? propLike?._def;
        const pType = typeof pDef?.type === 'string' ? pDef.type : pDef?.typeName;
        if (pType !== 'optional' && pType !== 'ZodOptional' && pType !== 'default' && pType !== 'ZodDefault') {
          required.push(key);
        }
      }

      const res: Record<string, unknown> = {
        type: 'object',
        properties,
        additionalProperties: false,
      };
      if (required.length > 0) {
        res.required = required;
      }
      return res;
    }
    case 'discriminatedUnion':
    case 'ZodDiscriminatedUnion':
    case 'union':
    case 'ZodUnion': {
      const optList = def.options ?? (def.optionsMap ? Array.from(def.optionsMap.values()) : []);
      const optionsRes = optList.map((opt) => convertZodToJsonSchema(opt, options));
      if (def.discriminator) {
        const res: Record<string, unknown> = { oneOf: optionsRes };
        if (options.emitDiscriminators !== false) {
          res.discriminator = { propertyName: def.discriminator };
        }
        return res;
      }
      return { anyOf: optionsRes };
    }
    case 'record':
    case 'any':
    case 'unknown':
    case 'ZodRecord':
    case 'ZodAny':
    case 'ZodUnknown':
      return { type: 'object' };
    default:
      return { type: 'object' };
  }
}

export function convertZodToJsonSchema(
  schema: unknown,
  options: ExportOptions = { emitDiscriminators: true }
): Record<string, unknown> {
  if (schema instanceof z.ZodType) {
    const raw = z.toJSONSchema(schema, {
      target: 'draft-2020-12',
      unrepresentable: 'any',
    });
    const processed = postProcessZodJsonSchema(schema, raw, options, true);
    return isRecord(processed) ? processed : {};
  }

  return convertLegacyDefLikeToJsonSchema(schema, options);
}

export function exportJsonSchema<T extends z.ZodTypeAny>(
  schema: T,
  options: ExportOptions = { target: 'draft-2020-12', emitDiscriminators: true }
): Record<string, unknown> {
  return convertZodToJsonSchema(schema, options);
}

/**
 * Returns a catalog of all exported boundary schemas for Pydantic v2 / OpenAPI 3.1 sync.
 */
export function exportAllBoundarySchemas(): Record<string, Record<string, unknown>> {
  return {
    LeanExecuteRequest: exportJsonSchema(contracts.LeanExecuteRequestSchema),
    LeanExecuteResponse: exportJsonSchema(contracts.LeanExecuteResponseSchema),
    ProblemDetails: exportJsonSchema(contracts.ProblemDetailsSchema),
    HealthCheckResponse: exportJsonSchema(contracts.HealthCheckResponseSchema),
    SerializedBridgeError: exportJsonSchema(contracts.SerializedBridgeErrorSchema),
    ProofReuseQuery: exportJsonSchema(contracts.ProofReuseQuerySchema),
    ProofReuseResult: exportJsonSchema(contracts.ProofReuseResultSchema),
    ProposalLoopResult: exportJsonSchema(contracts.ProposalLoopResultSchema),
    FidelityCheckRequest: exportJsonSchema(contracts.FidelityCheckRequestSchema),
    FidelityCheckResult: exportJsonSchema(contracts.FidelityCheckResultSchema),
    ConfigProposal: exportJsonSchema(contracts.ConfigProposalSchema),
    ConsensusRequest: exportJsonSchema(contracts.ConsensusRequestSchema),
    ConsensusAdjudicationResult: exportJsonSchema(contracts.ConsensusAdjudicationResultSchema),
    TelemetrySpanPayload: exportJsonSchema(contracts.TelemetrySpanPayloadSchema),
    SpeculativeProbeRequest: exportJsonSchema(contracts.SpeculativeProbeRequestSchema),
    Lp2TranslationRequest: exportJsonSchema(contracts.Lp2TranslationRequestSchema),
  };
}
