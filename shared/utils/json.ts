/**
 * Safe JSON Parsing & Deep Cloning Utilities
 *
 * Centralizes schema-validated JSON decoding and replaces brittle
 * `JSON.parse(JSON.stringify(...))` deep clones with `structuredClone`.
 */

import type { ZodType } from 'zod';

export type SafeJsonResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: string };

/**
 * Safely parses a JSON string without throwing on malformed input.
 */
export function safeParseJson(raw: string): SafeJsonResult<unknown> {
  try {
    return { ok: true, value: JSON.parse(raw) };
  } catch (err: unknown) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Parses a JSON string and validates it strictly against a Zod schema.
 */
export function parseJsonWithSchema<T>(raw: string, schema: ZodType<T>): SafeJsonResult<T> {
  const parsed = safeParseJson(raw);
  if (!parsed.ok) {
    return parsed;
  }
  const validated = schema.safeParse(parsed.value);
  if (!validated.success) {
    return {
      ok: false,
      error: validated.error.issues.map((i) => `${i.path.join('.') || '<root>'}: ${i.message}`).join('; '),
    };
  }
  return { ok: true, value: validated.data };
}

/**
 * Produces a deep clone of a structured value using native `structuredClone`,
 * preserving Date, Map, Set, TypedArray, and undefined properties without
 * `JSON.parse(JSON.stringify(...))` lossiness.
 */
export function deepCloneValue<T>(value: T): T {
  return structuredClone(value);
}
