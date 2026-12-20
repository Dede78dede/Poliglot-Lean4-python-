/**
 * Canonical Domain Constants & Derived Literal Types (SSOT)
 *
 * Centralizes high-frequency domain, protocol, verification, provider, and
 * error-code string literals previously repeated across dozens of runtime modules.
 */

/** Supported studio programming and formalization languages. */
export const CODE_LANGUAGES = Object.freeze({
  LEAN4: 'lean4',
  PYTHON: 'python',
  LATEX: 'latex',
} as const);

export type CodeLanguage = (typeof CODE_LANGUAGES)[keyof typeof CODE_LANGUAGES];

/** Canonical formal verification and proof states. */
export const VERIFICATION_STATUSES = Object.freeze({
  KERNEL_VERIFIED: 'kernel_verified',
  VERIFIED: 'verified',
  UNPROVEN: 'unproven',
  FAILED: 'failed',
  UNAVAILABLE: 'unavailable',
  SORRY: 'sorry',
} as const);

export type VerificationStatus = (typeof VERIFICATION_STATUSES)[keyof typeof VERIFICATION_STATUSES];

/** Formal mathematical declaration kinds used across blueprint and AST scanners. */
export const DECLARATION_KINDS = Object.freeze({
  THEOREM: 'theorem',
  LEMMA: 'lemma',
  DEFINITION: 'definition',
  AXIOM: 'axiom',
  EXAMPLE: 'example',
} as const);

export type DeclarationKind = (typeof DECLARATION_KINDS)[keyof typeof DECLARATION_KINDS];

/** Known AI and formal solver provider identifiers. */
export const AI_PROVIDER_IDS = Object.freeze({
  GEMINI: 'gemini',
  GROQ: 'groq',
  CEREBRAS: 'cerebras',
  OPENROUTER: 'openrouter',
  NVIDIA_NIM: 'nvidia-nim',
  MISTRAL: 'mistral',
  OPENAI: 'openai',
  ANTHROPIC: 'anthropic',
  DEEPSEEK: 'deepseek',
  KIMI: 'kimi',
  MINIMAX: 'minimax',
  AXLE: 'axle',
  LEANSTRAL_LOCAL: 'leanstral-local',
  NO_AI: 'no-ai',
} as const);

export type CanonicalAiProviderId = (typeof AI_PROVIDER_IDS)[keyof typeof AI_PROVIDER_IDS];

/** Canonical project configuration filenames referenced by resolvers and builders. */
export const CANONICAL_FILES = Object.freeze({
  LAKEFILE_LEAN: 'lakefile.lean',
  LAKEFILE_TOML: 'lakefile.toml',
  LEAN_TOOLCHAIN: 'lean-toolchain',
  PYPROJECT_TOML: 'pyproject.toml',
} as const);

export type CanonicalFileName = (typeof CANONICAL_FILES)[keyof typeof CANONICAL_FILES];

/** High-frequency RFC 9457 problem codes matching shared/errors/error-registry.ts. */
export const COMMON_ERROR_CODES = Object.freeze({
  INVALID_JSON_INPUT: 'INVALID_JSON_INPUT',
  FEATURE_DISABLED: 'FEATURE_DISABLED',
  RATE_LIMIT_EXCEEDED: 'RATE_LIMIT_EXCEEDED',
  RESOURCE_NOT_FOUND: 'RESOURCE_NOT_FOUND',
  FORBIDDEN_OPERATION: 'FORBIDDEN_OPERATION',
  UNAUTHORIZED_ACCESS: 'UNAUTHORIZED_ACCESS',
  INTERNAL_SERVER_ERROR: 'INTERNAL_SERVER_ERROR',
} as const);

export type CommonErrorCode = (typeof COMMON_ERROR_CODES)[keyof typeof COMMON_ERROR_CODES];

/** Runtime environment and persistence backend mode literals. */
export const RUNTIME_MODES = Object.freeze({
  PRODUCTION: 'production',
  DEVELOPMENT: 'development',
  TEST: 'test',
  MEMORY: 'memory',
} as const);

export type RuntimeMode = (typeof RUNTIME_MODES)[keyof typeof RUNTIME_MODES];

/** Canonical RBAC role literals re-exported from the single auth SSOT. */
export { APP_ROLES, type AppRole } from '../auth/roles';

/** Supported export formats for the real-time Debug Mode log drawer. */
export const DEBUG_LOG_FORMATS = Object.freeze({
  JSON: 'json',
  NDJSON: 'ndjson',
  TXT: 'txt',
} as const);

export type DebugLogFormat = (typeof DEBUG_LOG_FORMATS)[keyof typeof DEBUG_LOG_FORMATS];

/** Shared HTTP header names referenced across client and server tracing/auth layers. */
export const HTTP_HEADERS = Object.freeze({
  AUTHORIZATION: 'Authorization',
  CONTENT_TYPE: 'Content-Type',
  CORRELATION_ID: 'x-correlation-id',
  TRACEPARENT: 'traceparent',
} as const);

/** SSE lifecycle event names for real-time Debug Mode streaming. */
export const DEBUG_STREAM_EVENTS = Object.freeze({
  CONNECTED: 'connected',
  LOG: 'log',
  HEARTBEAT: 'heartbeat',
  CLEARED: 'cleared',
} as const);
