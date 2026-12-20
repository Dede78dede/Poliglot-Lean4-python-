/**
 * JSON Schema Exporter (Phase 13, Sprint 13.2 — Zod v4 Native)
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

function getCanonicalZodType(def: ZodDefLike | undefined): string | undefined {
  if (!def) return undefined;
  return typeof def.type === 'string' ? def.type : def.typeName;
}

function getUnionOptions(def: ZodDefLike): readonly unknown[] {
  return def.options ?? (def.optionsMap ? Array.from(def.optionsMap.values()) : []);
}

function isWrapperType(type: string | undefined): boolean {
  return type === 'optional' || type === 'ZodOptional' || type === 'default' || type === 'ZodDefault';
}

function isUnionType(type: string | undefined): boolean {
  return (
    type === 'union' ||
    type === 'ZodUnion' ||
    type === 'discriminatedUnion' ||
    type === 'ZodDiscriminatedUnion'
  );
}

function isDiscriminatedUnionDef(type: string | undefined, def: ZodDefLike): boolean {
  return type === 'discriminatedUnion' || type === 'ZodDiscriminatedUnion' || (type === 'union' && Boolean(def.discriminator));
}

function postProcessNullableNode(
  def: ZodDefLike,
  out: Record<string, unknown>,
  options: ExportOptions,
  isRoot: boolean
): unknown {
  const innerType = getCanonicalZodType(getZodDef(def.innerType));
  if (isUnionType(innerType) && Array.isArray(out.type) && out.type.includes('null')) {
    const nonNullTypes = out.type.filter((t): t is string => t !== 'null');
    return {
      anyOf: [
        { anyOf: nonNullTypes.map((t) => ({ type: t })) },
        { type: 'null' },
      ],
    };
  }
  return postProcessZodJsonSchema(def.innerType, out, options, isRoot);
}

function postProcessObjectNode(
  def: ZodDefLike,
  out: Record<string, unknown>,
  options: ExportOptions
): Record<string, unknown> {
  const shape = typeof def.shape === 'function' ? def.shape() : def.shape;
  if (!isRecord(out.properties) || !shape) return out;
  const nextProps: Record<string, unknown> = { ...out.properties };
  for (const [key, propSchema] of Object.entries(shape)) {
    if (key in nextProps) {
      nextProps[key] = postProcessZodJsonSchema(propSchema, nextProps[key], options, false);
    }
  }
  out.properties = nextProps;
  return out;
}

function postProcessDiscriminatedUnionNode(
  def: ZodDefLike,
  out: Record<string, unknown>,
  options: ExportOptions
): Record<string, unknown> {
  const optList = getUnionOptions(def);
  const branches = Array.isArray(out.oneOf) ? out.oneOf : Array.isArray(out.anyOf) ? out.anyOf : null;
  if (branches) {
    out.oneOf = branches.map((branch, idx) =>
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

function postProcessUnionNode(
  def: ZodDefLike,
  out: Record<string, unknown>,
  options: ExportOptions
): Record<string, unknown> {
  const optList = getUnionOptions(def);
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
  if (!isRecord(jsonNode)) return jsonNode;

  const out: Record<string, unknown> = { ...jsonNode };
  if (isRoot && options.target === 'openapi-3.1' && '$schema' in out) {
    delete out.$schema;
  }

  const def = getZodDef(zodNode);
  const type = getCanonicalZodType(def);
  if (!def || !type) return out;

  if (isWrapperType(type)) {
    return postProcessZodJsonSchema(def.innerType, out, options, isRoot);
  }
  if (type === 'nullable' || type === 'ZodNullable') {
    return postProcessNullableNode(def, out, options, isRoot);
  }
  if (type === 'object' || type === 'ZodObject') {
    return postProcessObjectNode(def, out, options);
  }
  if (type === 'array' || type === 'ZodArray') {
    const element = def.element ?? def.type;
    if (element && 'items' in out) {
      out.items = postProcessZodJsonSchema(element, out.items, options, false);
    }
    return out;
  }
  if (isDiscriminatedUnionDef(type, def)) {
    return postProcessDiscriminatedUnionNode(def, out, options);
  }
  if (type === 'union' || type === 'ZodUnion') {
    return postProcessUnionNode(def, out, options);
  }
  return out;
}

function convertLegacyString(def: ZodDefLike): Record<string, unknown> {
  const res: Record<string, unknown> = { type: 'string' };
  for (const check of def.checks ?? []) {
    if (check.kind === 'min' || check.kind === 'minLength') res.minLength = check.value;
    if (check.kind === 'max' || check.kind === 'maxLength') res.maxLength = check.value;
  }
  return res;
}

function convertLegacyNumber(def: ZodDefLike): Record<string, unknown> {
  const res: Record<string, unknown> = { type: 'number' };
  for (const check of def.checks ?? []) {
    if (check.kind === 'int') res.type = 'integer';
    else if (check.kind === 'min') res.minimum = check.value;
    else if (check.kind === 'max') res.maximum = check.value;
    else if (check.kind === 'nonnegative') res.minimum = 0;
  }
  return res;
}

function convertLegacyObject(def: ZodDefLike, options: ExportOptions): Record<string, unknown> {
  const shape = typeof def.shape === 'function' ? def.shape() : def.shape;
  const properties: Record<string, unknown> = {};
  const required: string[] = [];

  for (const [key, propSchema] of Object.entries(shape ?? {})) {
    properties[key] = convertZodToJsonSchema(propSchema, options);
    const pType = getCanonicalZodType(getZodDef(propSchema));
    if (!isWrapperType(pType)) required.push(key);
  }

  return {
    type: 'object',
    properties,
    additionalProperties: false,
    ...(required.length > 0 ? { required } : {}),
  };
}

function convertLegacyUnion(def: ZodDefLike, options: ExportOptions): Record<string, unknown> {
  const optionsRes = getUnionOptions(def).map((opt) => convertZodToJsonSchema(opt, options));
  if (!def.discriminator) return { anyOf: optionsRes };
  return {
    oneOf: optionsRes,
    ...(options.emitDiscriminators !== false ? { discriminator: { propertyName: def.discriminator } } : {}),
  };
}

type LegacyDefConverter = (
  def: ZodDefLike,
  schemaObj: ZodSchemaLike,
  options: ExportOptions
) => Record<string, unknown>;

const LEGACY_DEF_CONVERTERS: Readonly<Record<string, LegacyDefConverter>> = {
  string: (def) => convertLegacyString(def),
  ZodString: (def) => convertLegacyString(def),
  number: (def) => convertLegacyNumber(def),
  ZodNumber: (def) => convertLegacyNumber(def),
  boolean: () => ({ type: 'boolean' }),
  ZodBoolean: () => ({ type: 'boolean' }),
  literal: (def, schemaObj) => ({ const: def.values ? def.values[0] : (def.value ?? schemaObj.value) }),
  ZodLiteral: (def, schemaObj) => ({ const: def.values ? def.values[0] : (def.value ?? schemaObj.value) }),
  enum: (def) => ({ type: 'string', enum: def.entries ? Object.values(def.entries) : (def.values ?? []) }),
  ZodEnum: (def) => ({ type: 'string', enum: def.entries ? Object.values(def.entries) : (def.values ?? []) }),
  array: (def, _s, options) => ({ type: 'array', items: convertZodToJsonSchema(def.element ?? def.type, options) }),
  ZodArray: (def, _s, options) => ({ type: 'array', items: convertZodToJsonSchema(def.element ?? def.type, options) }),
  optional: (def, _s, options) => convertZodToJsonSchema(def.innerType, options),
  ZodOptional: (def, _s, options) => convertZodToJsonSchema(def.innerType, options),
  nullable: (def, _s, options) => {
    const inner = convertZodToJsonSchema(def.innerType, options);
    return typeof inner.type === 'string'
      ? { ...inner, type: [inner.type, 'null'] }
      : { anyOf: [inner, { type: 'null' }] };
  },
  ZodNullable: (def, _s, options) => {
    const inner = convertZodToJsonSchema(def.innerType, options);
    return typeof inner.type === 'string'
      ? { ...inner, type: [inner.type, 'null'] }
      : { anyOf: [inner, { type: 'null' }] };
  },
  default: (def, _s, options) => {
    const inner = convertZodToJsonSchema(def.innerType, options);
    const defVal = typeof def.defaultValue === 'function' ? (def.defaultValue as () => unknown)() : def.defaultValue;
    return { ...inner, default: defVal };
  },
  ZodDefault: (def, _s, options) => {
    const inner = convertZodToJsonSchema(def.innerType, options);
    const defVal = typeof def.defaultValue === 'function' ? (def.defaultValue as () => unknown)() : def.defaultValue;
    return { ...inner, default: defVal };
  },
  object: (def, _s, options) => convertLegacyObject(def, options),
  ZodObject: (def, _s, options) => convertLegacyObject(def, options),
  discriminatedUnion: (def, _s, options) => convertLegacyUnion(def, options),
  ZodDiscriminatedUnion: (def, _s, options) => convertLegacyUnion(def, options),
  union: (def, _s, options) => convertLegacyUnion(def, options),
  ZodUnion: (def, _s, options) => convertLegacyUnion(def, options),
};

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
  const type = getCanonicalZodType(def);
  if (!def || !type) return {};
  const converter = LEGACY_DEF_CONVERTERS[type];
  return converter ? converter(def, schemaObj, options) : { type: 'object' };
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
