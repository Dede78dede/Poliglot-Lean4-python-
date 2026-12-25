import { BridgeError } from '../errors/bridge-error';
import type { ProofOutcome } from '../types/proof-outcome';
import type { McpClientInterface, McpToolDeclaration } from './mcp-client-types';

export interface LeanBeamRunAtRequest {
  readonly path: string;                 // relative path inside the Lean project
  readonly version: number;              // document version (Nat)
  readonly line: number;                 // 1-indexed
  readonly character: number;            // 0-indexed
  readonly text: string;                 // tactic or command block
  readonly workspace?: string;           // broker workspace name (optional; defaults to project root)
  readonly toolchain?: string;           // toolchain override for qualification check
  readonly signal?: AbortSignal;         // cancellation signal for bounded speculative batches
  readonly timeoutMs?: number;           // per-request HTTP timeout
  readonly endpointOverride?: string;    // optional explicit MCP endpoint URL
}

export type LeanBeamRunAtHandleRequest = LeanBeamRunAtRequest;

export interface LeanBeamRunWithRequest {
  readonly path: string;
  readonly handle: string;
  readonly text: string;
  readonly workspace?: string;
  readonly toolchain?: string;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  readonly endpointOverride?: string;
}

export interface LeanBeamRunWithLinearRequest {
  readonly path: string;
  readonly handle: string;
  readonly text: string;
  readonly workspace?: string;
  readonly toolchain?: string;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  readonly endpointOverride?: string;
}

export interface LeanBeamTodoRequest {
  readonly path: string;
  readonly version: number;
  readonly startLine: number;
  readonly startCharacter: number;
  readonly endLine: number;
  readonly endCharacter: number;
  readonly workspace?: string;
  readonly toolchain?: string;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  readonly endpointOverride?: string;
}

export interface LeanBeamProbeResult {
  readonly valid: boolean;
  readonly goalsBefore: readonly string[];
  readonly goalsAfter: readonly string[];
  readonly errors: readonly string[];
  readonly handle?: string;              // present only for lean_run_at_handle
  readonly durationMs: number;
  readonly speculativelyTested?: boolean;
}

export interface McpTool {
  readonly name: string;
  readonly description: string;
  readonly permission?: 'safe' | 'confirm';
  readonly readOnlyHint?: boolean;
  readonly destructiveHint?: boolean;
  readonly inputSchema?: Record<string, unknown>;
}

export interface LeanBeamClient extends McpClientInterface {
  readonly id: 'lean-beam';
  isAvailable(): Promise<boolean>;
  runAt(request: LeanBeamRunAtRequest): Promise<LeanBeamProbeResult>;
  runAtHandle(request: LeanBeamRunAtHandleRequest): Promise<LeanBeamProbeResult>;
  runWith(request: LeanBeamRunWithRequest): Promise<LeanBeamProbeResult>;
  runWithLinear(request: LeanBeamRunWithLinearRequest): Promise<LeanBeamProbeResult>;
  todo(request: LeanBeamTodoRequest): Promise<readonly unknown[]>;
  listTools(): readonly McpToolDeclaration[];
  listMcpTools(): Promise<readonly McpTool[]>;
}

export interface ParsedProbePayload {
  valid: boolean;
  goalsBefore: string[];
  goalsAfter: string[];
  errors: string[];
  handle?: string;
  durationMs?: number;
  speculativelyTested?: boolean;
}

const isStringArray = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');

export const ProbePayloadSchema = {
  safeParse(raw: unknown): { success: true; data: ParsedProbePayload } | { success: false; error: { message: string } } {
    if (typeof raw !== 'object' || raw === null) return { success: false, error: { message: 'Expected object' } };
    const r = raw as Record<string, unknown>;
    if (typeof r.valid !== 'boolean') return { success: false, error: { message: 'valid: expected boolean' } };
    const goalsBefore = r.goalsBefore === undefined ? [] : isStringArray(r.goalsBefore) ? r.goalsBefore : null;
    const goalsAfter = r.goalsAfter === undefined ? [] : isStringArray(r.goalsAfter) ? r.goalsAfter : null;
    const errors = r.errors === undefined ? [] : isStringArray(r.errors) ? r.errors : null;
    if (!goalsBefore || !goalsAfter || !errors) {
      return { success: false, error: { message: 'goals/errors must be string[]' } };
    }
    if (r.handle !== undefined && typeof r.handle !== 'string') return { success: false, error: { message: 'handle invalid' } };
    if (r.durationMs !== undefined && (typeof r.durationMs !== 'number' || r.durationMs < 0)) {
      return { success: false, error: { message: 'durationMs invalid' } };
    }
    if (r.speculativelyTested !== undefined && typeof r.speculativelyTested !== 'boolean') {
      return { success: false, error: { message: 'speculativelyTested invalid' } };
    }
    return {
      success: true,
      data: {
        valid: r.valid,
        goalsBefore,
        goalsAfter,
        errors,
        ...(r.handle !== undefined ? { handle: r.handle } : {}),
        ...(r.durationMs !== undefined ? { durationMs: r.durationMs } : {}),
        ...(r.speculativelyTested !== undefined ? { speculativelyTested: r.speculativelyTested } : {}),
      },
    };
  },
};

export function parseTodoItems(raw: unknown):
  | { success: true; data: Array<{ path: string; line: number; type: string; goal: string }> }
  | { success: false; error: { message: string } } {
  if (!Array.isArray(raw)) return { success: false, error: { message: 'Expected array' } };
  const items: Array<{ path: string; line: number; type: string; goal: string }> = [];
  for (const item of raw) {
    if (typeof item !== 'object' || item === null) return { success: false, error: { message: 'Expected object item' } };
    const r = item as Record<string, unknown>;
    if (typeof r.path !== 'string' || typeof r.line !== 'number') {
      return { success: false, error: { message: 'Invalid todo item' } };
    }
    items.push({
      path: r.path,
      line: r.line,
      type: typeof r.type === 'string' ? r.type : 'sorry',
      goal: typeof r.goal === 'string' ? r.goal : '',
    });
  }
  return { success: true, data: items };
}

export function parseJsonRpcEnvelope(raw: unknown):
  | { success: true; data: { jsonrpc?: '2.0'; id?: string | number; error?: { code: number; message: string }; result?: unknown } }
  | { success: false; error: { message: string } } {
  if (typeof raw !== 'object' || raw === null) return { success: false, error: { message: 'Expected JSON-RPC object' } };
  const r = raw as Record<string, unknown>;
  if (r.jsonrpc !== undefined && r.jsonrpc !== '2.0') return { success: false, error: { message: 'Invalid jsonrpc version' } };
  if (r.id !== undefined && typeof r.id !== 'string' && typeof r.id !== 'number') {
    return { success: false, error: { message: 'Invalid jsonrpc id' } };
  }
  let parsedError: { code: number; message: string } | undefined;
  if (r.error !== undefined) {
    if (typeof r.error !== 'object' || r.error === null) return { success: false, error: { message: 'Invalid jsonrpc error' } };
    const er = r.error as Record<string, unknown>;
    if (typeof er.code !== 'number' || typeof er.message !== 'string') {
      return { success: false, error: { message: 'Invalid jsonrpc error payload' } };
    }
    parsedError = { code: er.code, message: er.message };
  }
  return {
    success: true,
    data: {
      ...(r.jsonrpc === '2.0' ? { jsonrpc: '2.0' as const } : {}),
      ...(r.id !== undefined ? { id: r.id as string | number } : {}),
      ...(parsedError ? { error: parsedError } : {}),
      result: r.result,
    },
  };
}

function readOptionalString(rec: Record<string, unknown>, key: string): string | undefined {
  return typeof rec[key] === 'string' ? rec[key] : undefined;
}

function readOptionalNumber(rec: Record<string, unknown>, key: string): number | undefined {
  return typeof rec[key] === 'number' && Number.isFinite(rec[key]) ? rec[key] : undefined;
}

function readOptionalSignal(rec: Record<string, unknown>, key: string): AbortSignal | undefined {
  const val = rec[key];
  return typeof AbortSignal !== 'undefined' && val instanceof AbortSignal ? val : undefined;
}

function readRequiredString(rec: Record<string, unknown>, key: string, toolName: string): string {
  const val = rec[key];
  if (typeof val !== 'string') {
    throw new BridgeError('LEAN_BEAM_UNAVAILABLE', `beam-args-${Date.now()}`, {
      toolName,
      message: `Invalid ${toolName} argument '${key}': expected string`,
    });
  }
  return val;
}

function readRequiredNumber(rec: Record<string, unknown>, key: string, toolName: string): number {
  const val = rec[key];
  if (typeof val !== 'number' || !Number.isFinite(val)) {
    throw new BridgeError('LEAN_BEAM_UNAVAILABLE', `beam-args-${Date.now()}`, {
      toolName,
      message: `Invalid ${toolName} argument '${key}': expected finite number`,
    });
  }
  return val;
}

function readCommonOptions(args: Record<string, unknown>) {
  const workspace = readOptionalString(args, 'workspace');
  const toolchain = readOptionalString(args, 'toolchain');
  const signal = readOptionalSignal(args, 'signal');
  const timeoutMs = readOptionalNumber(args, 'timeoutMs');
  const endpointOverride = readOptionalString(args, 'endpointOverride');
  return {
    ...(workspace !== undefined ? { workspace } : {}),
    ...(toolchain !== undefined ? { toolchain } : {}),
    ...(signal !== undefined ? { signal } : {}),
    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
    ...(endpointOverride !== undefined ? { endpointOverride } : {}),
  };
}

export function parseRunAtArgs(args: Record<string, unknown>, toolName: string): LeanBeamRunAtRequest {
  return {
    path: readRequiredString(args, 'path', toolName),
    version: readRequiredNumber(args, 'version', toolName),
    line: readRequiredNumber(args, 'line', toolName),
    character: readRequiredNumber(args, 'character', toolName),
    text: readRequiredString(args, 'text', toolName),
    ...readCommonOptions(args),
  };
}

export function parseRunWithArgs(args: Record<string, unknown>, toolName: string): LeanBeamRunWithRequest {
  return {
    path: readRequiredString(args, 'path', toolName),
    handle: readRequiredString(args, 'handle', toolName),
    text: readRequiredString(args, 'text', toolName),
    ...readCommonOptions(args),
  };
}

export function parseTodoArgs(args: Record<string, unknown>): LeanBeamTodoRequest {
  return {
    path: readRequiredString(args, 'path', 'lean_todo'),
    version: readRequiredNumber(args, 'version', 'lean_todo'),
    startLine: readRequiredNumber(args, 'startLine', 'lean_todo'),
    startCharacter: readRequiredNumber(args, 'startCharacter', 'lean_todo'),
    endLine: readRequiredNumber(args, 'endLine', 'lean_todo'),
    endCharacter: readRequiredNumber(args, 'endCharacter', 'lean_todo'),
    ...readCommonOptions(args),
  };
}

export const VALIDATED_LEAN_BEAM_TOOLCHAINS = Object.freeze([
  'v4.34.0-rc1',
  'v4.33.0',
  'v4.32.0',
  'v4.31.0',
  'v4.30.0',
  'v4.29.0',
  'v4.28.0',
] as const);

export const DEFAULT_LEAN_BEAM_TOOLCHAIN = 'v4.34.0-rc1';

const CURATED_LEAN_BEAM_TOOLS: readonly McpTool[] = Object.freeze([
  {
    name: 'lean_run_at',
    description: 'Execute speculative tactic at line/character position without mutating the document.',
    permission: 'safe',
    readOnlyHint: true,
    destructiveHint: false,
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative path to Lean source file' },
        version: { type: 'number', description: 'Document version' },
        line: { type: 'number', description: '1-indexed line number' },
        character: { type: 'number', description: '0-indexed character offset' },
        text: { type: 'string', description: 'Tactic text to evaluate speculatively' },
      },
      required: ['path', 'version', 'line', 'character', 'text'],
    },
  },
  {
    name: 'lean_run_at_handle',
    description: 'Execute speculative tactic and mint a continuation handle for search trees.',
    permission: 'safe',
    readOnlyHint: false,
    destructiveHint: false,
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative path to Lean source file' },
        version: { type: 'number', description: 'Document version' },
        line: { type: 'number', description: '1-indexed line number' },
        character: { type: 'number', description: '0-indexed character offset' },
        text: { type: 'string', description: 'Tactic text to evaluate' },
      },
      required: ['path', 'version', 'line', 'character', 'text'],
    },
  },
  {
    name: 'lean_run_with',
    description: 'Continue speculative exploration from an existing search tree handle.',
    permission: 'safe',
    readOnlyHint: false,
    destructiveHint: false,
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative path to Lean source file' },
        handle: { type: 'string', description: 'Search tree handle id' },
        text: { type: 'string', description: 'Next tactic to evaluate' },
      },
      required: ['path', 'handle', 'text'],
    },
  },
  {
    name: 'lean_run_with_linear',
    description: 'Linearly extend a proof branch from an existing search handle.',
    permission: 'safe',
    readOnlyHint: false,
    destructiveHint: false,
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative path to Lean source file' },
        handle: { type: 'string', description: 'Search tree handle id' },
        text: { type: 'string', description: 'Tactic to extend linearly' },
      },
      required: ['path', 'handle', 'text'],
    },
  },
  {
    name: 'lean_todo',
    description: 'List remaining proof obligations and sorry goals in document range.',
    permission: 'safe',
    readOnlyHint: true,
    destructiveHint: false,
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative path to Lean source file' },
        version: { type: 'number', description: 'Document version' },
        startLine: { type: 'number', description: 'Range start line' },
        startCharacter: { type: 'number', description: 'Range start character' },
        endLine: { type: 'number', description: 'Range end line' },
        endCharacter: { type: 'number', description: 'Range end character' },
      },
      required: ['path', 'version', 'startLine', 'startCharacter', 'endLine', 'endCharacter'],
    },
  },
]);

const CTX_TOOLS = 'compose|explore|knowledge|callgraph|graph|delta|execute|expand|overview|url_read|patch'.split('|');

function buildProjectedTools(): readonly McpTool[] {
  const mk = (name: string, description: string): McpTool => ({
    name,
    description,
    permission: 'safe',
    readOnlyHint: true,
    destructiveHint: false,
  });
  const tools = CTX_TOOLS.map((t) => mk(`ctx_${t}`, `lean-beam ctx_${t}`));
  const cats = ['file_ops', 'semantic_nav', 'code_actions', 'save_sync', 'version_stats', 'feedback_report'];
  for (let i = tools.length; i < 74; i++) {
    const c = cats[i % cats.length] ?? 'file_ops';
    tools.push(mk(`lean_projected_${c}_${i + 1}`, `${c} #${i + 1}`));
  }
  return Object.freeze(tools);
}

export const PROJECTED_LEAN_BEAM_TOOLS: readonly McpTool[] = Object.freeze(buildProjectedTools());
export const ALL_LEAN_BEAM_TOOLS: readonly McpTool[] = Object.freeze([
  ...CURATED_LEAN_BEAM_TOOLS,
  ...PROJECTED_LEAN_BEAM_TOOLS,
]);

export function toLeanBeamProofOutcome(result: LeanBeamProbeResult): ProofOutcome {
  return {
    kind: 'preflight',
    certificationTier: 'SYNTAX_ONLY_UNVERIFIED',
    verified: false,
    syntaxValid: result.valid,
    sorryFree: !result.errors.some((e) => /\bsorry\b/i.test(e)),
    reason: result.valid
      ? 'Speculative tactic probe succeeded via lean-beam MCP (requires kernel consensus to certify)'
      : result.errors[0] || 'Speculative tactic probe failed via lean-beam MCP',
  };
}

export function extractMcpToolPayload(result: unknown): unknown {
  if (!result || typeof result !== 'object') return result;
  const obj = result as Record<string, unknown>;
  if (obj.structuredContent !== undefined) return obj.structuredContent;
  if (Array.isArray(obj.content) && obj.content.length > 0) {
    const first = obj.content[0] as Record<string, unknown>;
    if (typeof first?.text === 'string') {
      return JSON.parse(first.text);
    }
  }
  return result;
}
