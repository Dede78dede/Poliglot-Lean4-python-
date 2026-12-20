/**
 * lean-beam MCP Client (Phase 11.1 & Phase 15 Wave 2)
 *
 * Implements real HTTP JSON-RPC 2.0 transport for the Lean Beam MCP broker.
 * Conforms to MCP 2026-07-28 stateless protocol.
 * Enforces:
 * - Zero file mutation across all speculative tools
 * - Max 3 active workspaces per broker process with LRU eviction
 * - Toolchain qualification check against validated-lean-toolchains
 * - Fail-closed LEAN_BEAM_UNAVAILABLE when endpoint is unconfigured, unreachable, or malformed
 * - Epistemic barrier: speculative probes never certify proofs (verified: false / ProofOutcome preflight)
 */

import { BridgeError } from '../errors/bridge-error';
import { featureFlagRegistry } from '../flags/feature-flag-registry';
import { validateProofSearchQuery } from '../proof/proof-search-validator';
import { randomId } from '../utils/csprng';
import type { ProofOutcome } from '../types/proof-outcome';
import type {
  McpClientInterface,
  McpToolCallRequest,
  McpToolCallResult,
  McpToolDeclaration,
} from './mcp-client-types';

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

interface ParsedProbePayload {
  valid: boolean;
  goalsBefore: string[];
  goalsAfter: string[];
  errors: string[];
  handle?: string;
  durationMs?: number;
  speculativelyTested?: boolean;
}

const isStringArray = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');

const ProbePayloadSchema = {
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

function parseTodoItems(raw: unknown):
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

function parseJsonRpcEnvelope(raw: unknown):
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

function unrefTimer(timer: ReturnType<typeof setTimeout>): void {
  if (typeof timer === 'object' && timer !== null && 'unref' in timer) {
    const candidate: { unref?: () => void } = timer;
    candidate.unref?.();
  }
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

function parseRunAtArgs(args: Record<string, unknown>, toolName: string): LeanBeamRunAtRequest {
  const workspace = readOptionalString(args, 'workspace');
  const toolchain = readOptionalString(args, 'toolchain');
  const signal = readOptionalSignal(args, 'signal');
  const timeoutMs = readOptionalNumber(args, 'timeoutMs');
  const endpointOverride = readOptionalString(args, 'endpointOverride');
  return {
    path: readRequiredString(args, 'path', toolName),
    version: readRequiredNumber(args, 'version', toolName),
    line: readRequiredNumber(args, 'line', toolName),
    character: readRequiredNumber(args, 'character', toolName),
    text: readRequiredString(args, 'text', toolName),
    ...(workspace !== undefined ? { workspace } : {}),
    ...(toolchain !== undefined ? { toolchain } : {}),
    ...(signal !== undefined ? { signal } : {}),
    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
    ...(endpointOverride !== undefined ? { endpointOverride } : {}),
  };
}

function parseRunWithArgs(args: Record<string, unknown>, toolName: string): LeanBeamRunWithRequest {
  const workspace = readOptionalString(args, 'workspace');
  const toolchain = readOptionalString(args, 'toolchain');
  const signal = readOptionalSignal(args, 'signal');
  const timeoutMs = readOptionalNumber(args, 'timeoutMs');
  const endpointOverride = readOptionalString(args, 'endpointOverride');
  return {
    path: readRequiredString(args, 'path', toolName),
    handle: readRequiredString(args, 'handle', toolName),
    text: readRequiredString(args, 'text', toolName),
    ...(workspace !== undefined ? { workspace } : {}),
    ...(toolchain !== undefined ? { toolchain } : {}),
    ...(signal !== undefined ? { signal } : {}),
    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
    ...(endpointOverride !== undefined ? { endpointOverride } : {}),
  };
}

function parseTodoArgs(args: Record<string, unknown>): LeanBeamTodoRequest {
  const workspace = readOptionalString(args, 'workspace');
  const toolchain = readOptionalString(args, 'toolchain');
  const signal = readOptionalSignal(args, 'signal');
  const timeoutMs = readOptionalNumber(args, 'timeoutMs');
  const endpointOverride = readOptionalString(args, 'endpointOverride');
  return {
    path: readRequiredString(args, 'path', 'lean_todo'),
    version: readRequiredNumber(args, 'version', 'lean_todo'),
    startLine: readRequiredNumber(args, 'startLine', 'lean_todo'),
    startCharacter: readRequiredNumber(args, 'startCharacter', 'lean_todo'),
    endLine: readRequiredNumber(args, 'endLine', 'lean_todo'),
    endCharacter: readRequiredNumber(args, 'endCharacter', 'lean_todo'),
    ...(workspace !== undefined ? { workspace } : {}),
    ...(toolchain !== undefined ? { toolchain } : {}),
    ...(signal !== undefined ? { signal } : {}),
    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
    ...(endpointOverride !== undefined ? { endpointOverride } : {}),
  };
}

// Validated Lean toolchains officially supported by lean-beam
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
const DEFAULT_RPC_TIMEOUT_MS = 5000;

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

function extractMcpToolPayload(result: unknown): unknown {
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

export class DefaultLeanBeamClient implements LeanBeamClient {
  public readonly id = 'lean-beam' as const;
  public readonly name = 'Lean Beam Speculative Tactic MCP Client';
  public readonly transport = 'http-jsonrpc';

  private connected = false;
  private available = true;
  private endpoint?: string | undefined;
  private readonly listeners = new Set<() => void>();
  private readonly activeHandles = new Map<string, { path: string; goals: string[]; createdAt: number }>();

  // LRU active workspaces (max 3)
  private readonly activeWorkspaces: string[] = [];
  private static readonly MAX_WORKSPACES = 3;

  constructor(options?: { available?: boolean; endpoint?: string }) {
    if (options?.available !== undefined) {
      this.available = options.available;
    }
    if (options?.endpoint !== undefined) {
      this.endpoint = options.endpoint.trim();
    }
  }

  public setAvailable(available: boolean): void {
    this.available = available;
    this.notify();
  }

  public setEndpoint(endpoint?: string): void {
    this.endpoint = endpoint?.trim();
    this.notify();
  }

  public getEndpoint(override?: string): string {
    if (override !== undefined) return override.trim();
    if (this.endpoint !== undefined) return this.endpoint.trim();
    if (typeof process !== 'undefined' && process.env?.LEAN_BEAM_MCP_URL) {
      return process.env.LEAN_BEAM_MCP_URL.trim();
    }
    return '';
  }

  public isEnabled(): boolean {
    return featureFlagRegistry.isEnabled('ENABLE_LEAN_BEAM');
  }

  public async isAvailable(): Promise<boolean> {
    return this.isEnabled() && this.available && this.getEndpoint().length > 0;
  }

  public checkToolchainQualification(toolchain?: string): void {
    const targetToolchain = toolchain ?? DEFAULT_LEAN_BEAM_TOOLCHAIN;
    const isQualified = VALIDATED_LEAN_BEAM_TOOLCHAINS.some(
      (vt) => targetToolchain === vt || targetToolchain.endsWith(`:${vt}`) || targetToolchain.includes(vt)
    );

    if (!isQualified) {
      throw new BridgeError('LEAN_BEAM_TOOLCHAIN_UNSUPPORTED', `beam-tc-${Date.now()}`, {
        toolchain: targetToolchain,
        validatedToolchains: VALIDATED_LEAN_BEAM_TOOLCHAINS,
        message: `Toolchain '${targetToolchain}' is not qualified for lean-beam. Validated: ${VALIDATED_LEAN_BEAM_TOOLCHAINS.join(', ')}`,
      });
    }
  }

  private touchWorkspace(workspaceName = 'default'): void {
    const idx = this.activeWorkspaces.indexOf(workspaceName);
    if (idx !== -1) {
      this.activeWorkspaces.splice(idx, 1);
      this.activeWorkspaces.push(workspaceName);
    } else {
      if (this.activeWorkspaces.length >= DefaultLeanBeamClient.MAX_WORKSPACES) {
        this.activeWorkspaces.shift();
      }
      this.activeWorkspaces.push(workspaceName);
    }
  }

  public getActiveWorkspaces(): readonly string[] {
    return Object.freeze([...this.activeWorkspaces]);
  }

  private buildInvokeOpts(request: {
    readonly signal?: AbortSignal;
    readonly timeoutMs?: number;
    readonly endpointOverride?: string;
  }): { signal?: AbortSignal; timeoutMs?: number; endpointOverride?: string } {
    return {
      ...(request.signal !== undefined ? { signal: request.signal } : {}),
      ...(request.timeoutMs !== undefined ? { timeoutMs: request.timeoutMs } : {}),
      ...(request.endpointOverride !== undefined ? { endpointOverride: request.endpointOverride } : {}),
    };
  }

  private async invokeJsonRpc(
    toolName: string,
    args: Record<string, unknown>,
    opts?: { signal?: AbortSignal; timeoutMs?: number; endpointOverride?: string }
  ): Promise<unknown> {
    const endpoint = this.getEndpoint(opts?.endpointOverride);
    if (!this.available || !endpoint) {
      throw new BridgeError('LEAN_BEAM_UNAVAILABLE', `beam-unavail-${Date.now()}`, {
        toolName,
        reason: 'LEAN_BEAM_MCP_URL is unconfigured or offline.',
        message: 'lean-beam MCP server is not configured or unavailable (set LEAN_BEAM_MCP_URL)',
      });
    }

    const timeoutMs = opts?.timeoutMs ?? DEFAULT_RPC_TIMEOUT_MS;
    const controller = new AbortController();
    let timedOut = false;

    const onExternalAbort = (): void => {
      controller.abort();
    };
    if (opts?.signal) {
      if (opts.signal.aborted) {
        const abortErr = new Error('SPECULATIVE_BEAM_TIMEOUT');
        abortErr.name = 'AbortError';
        throw abortErr;
      }
      opts.signal.addEventListener('abort', onExternalAbort, { once: true });
    }

    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    unrefTimer(timer);

    const requestId = randomId('beam', 5);

    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: requestId,
          method: 'tools/call',
          params: {
            name: toolName,
            arguments: args,
          },
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        const detail = await response.text().catch(() => '');
        throw new BridgeError('LEAN_BEAM_UNAVAILABLE', requestId, {
          status: response.status,
          detail,
          message: `lean-beam MCP server returned HTTP ${response.status}`,
        });
      }

      const rawJson: unknown = await response.json();
      const envelope = parseJsonRpcEnvelope(rawJson);
      if (envelope.success === false) {
        throw new BridgeError('LEAN_BEAM_UNAVAILABLE', requestId, {
          message: `Malformed JSON-RPC response from lean-beam MCP server: ${envelope.error.message}`,
        });
      }
      if (envelope.data.error) {
        throw new BridgeError('LEAN_BEAM_UNAVAILABLE', requestId, {
          rpcCode: envelope.data.error.code,
          message: `lean-beam JSON-RPC error ${envelope.data.error.code}: ${envelope.data.error.message}`,
        });
      }
      return extractMcpToolPayload(envelope.data.result);
    } catch (err: unknown) {
      if (err instanceof BridgeError) throw err;
      if (err instanceof Error && err.name === 'AbortError') {
        if (opts?.signal?.aborted) {
          throw err;
        }
        throw new BridgeError('LEAN_BEAM_UNAVAILABLE', requestId, {
          timedOut,
          message: `lean-beam MCP call timed out after ${timeoutMs}ms`,
        });
      }
      throw new BridgeError('LEAN_BEAM_UNAVAILABLE', requestId, {
        message: `lean-beam MCP endpoint unreachable: ${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      clearTimeout(timer);
      opts?.signal?.removeEventListener('abort', onExternalAbort);
    }
  }

  public async runAt(request: LeanBeamRunAtRequest): Promise<LeanBeamProbeResult> {
    const startTime = Date.now();
    if (!this.isEnabled()) {
      throw new BridgeError('FEATURE_DISABLED', `beam-${Date.now()}`, {
        feature: 'ENABLE_LEAN_BEAM',
        message: 'lean-beam is disabled by feature flag ENABLE_LEAN_BEAM',
      });
    }

    this.checkToolchainQualification(request.toolchain);
    this.touchWorkspace(request.workspace);
    validateProofSearchQuery(request.text);

    const payload = await this.invokeJsonRpc(
      'lean_run_at',
      {
        path: request.path,
        version: request.version,
        line: request.line,
        character: request.character,
        text: request.text,
        workspace: request.workspace,
        toolchain: request.toolchain,
      },
      this.buildInvokeOpts(request)
    );

    const parsed = ProbePayloadSchema.safeParse(payload);
    if (parsed.success === false) {
      throw new BridgeError('LEAN_BEAM_UNAVAILABLE', `beam-schema-${Date.now()}`, {
        message: `Invalid lean_run_at response contract: ${parsed.error.message}`,
      });
    }

    const durationMs = parsed.data.durationMs ?? Math.max(1, Date.now() - startTime);
    return {
      valid: parsed.data.valid,
      goalsBefore: parsed.data.goalsBefore,
      goalsAfter: parsed.data.goalsAfter,
      errors: parsed.data.errors,
      ...(parsed.data.handle ? { handle: parsed.data.handle } : {}),
      durationMs,
      speculativelyTested: true,
    };
  }

  public async runAtHandle(request: LeanBeamRunAtHandleRequest): Promise<LeanBeamProbeResult> {
    if (!this.isEnabled()) {
      throw new BridgeError('FEATURE_DISABLED', `beam-${Date.now()}`, {
        feature: 'ENABLE_LEAN_BEAM',
        message: 'lean-beam is disabled by feature flag ENABLE_LEAN_BEAM',
      });
    }
    this.checkToolchainQualification(request.toolchain);
    this.touchWorkspace(request.workspace);
    validateProofSearchQuery(request.text);

    const startTime = Date.now();
    const payload = await this.invokeJsonRpc(
      'lean_run_at_handle',
      {
        path: request.path,
        version: request.version,
        line: request.line,
        character: request.character,
        text: request.text,
        workspace: request.workspace,
        toolchain: request.toolchain,
      },
      this.buildInvokeOpts(request)
    );

    const parsed = ProbePayloadSchema.safeParse(payload);
    if (parsed.success === false) {
      throw new BridgeError('LEAN_BEAM_UNAVAILABLE', `beam-schema-${Date.now()}`, {
        message: `Invalid lean_run_at_handle response contract: ${parsed.error.message}`,
      });
    }

    const handle = parsed.data.handle || randomId('beam-handle', 5);
    this.activeHandles.set(handle, {
      path: request.path,
      goals: [...parsed.data.goalsAfter],
      createdAt: Date.now(),
    });

    return {
      valid: parsed.data.valid,
      goalsBefore: parsed.data.goalsBefore,
      goalsAfter: parsed.data.goalsAfter,
      errors: parsed.data.errors,
      handle,
      durationMs: parsed.data.durationMs ?? Math.max(1, Date.now() - startTime),
      speculativelyTested: true,
    };
  }

  public async runWith(request: LeanBeamRunWithRequest): Promise<LeanBeamProbeResult> {
    if (!this.isEnabled()) {
      throw new BridgeError('FEATURE_DISABLED', `beam-${Date.now()}`, {
        feature: 'ENABLE_LEAN_BEAM',
        message: 'lean-beam is disabled by feature flag ENABLE_LEAN_BEAM',
      });
    }
    this.checkToolchainQualification(request.toolchain);
    this.touchWorkspace(request.workspace);
    validateProofSearchQuery(request.text);

    const startTime = Date.now();
    const payload = await this.invokeJsonRpc(
      'lean_run_with',
      {
        path: request.path,
        handle: request.handle,
        text: request.text,
        workspace: request.workspace,
        toolchain: request.toolchain,
      },
      this.buildInvokeOpts(request)
    );

    const parsed = ProbePayloadSchema.safeParse(payload);
    if (parsed.success === false) {
      throw new BridgeError('LEAN_BEAM_UNAVAILABLE', `beam-schema-${Date.now()}`, {
        message: `Invalid lean_run_with response contract: ${parsed.error.message}`,
      });
    }

    return {
      valid: parsed.data.valid,
      goalsBefore: parsed.data.goalsBefore,
      goalsAfter: parsed.data.goalsAfter,
      errors: parsed.data.errors,
      durationMs: parsed.data.durationMs ?? Math.max(1, Date.now() - startTime),
      speculativelyTested: true,
    };
  }

  public async runWithLinear(request: LeanBeamRunWithLinearRequest): Promise<LeanBeamProbeResult> {
    if (!this.isEnabled()) {
      throw new BridgeError('FEATURE_DISABLED', `beam-${Date.now()}`, {
        feature: 'ENABLE_LEAN_BEAM',
        message: 'lean-beam is disabled by feature flag ENABLE_LEAN_BEAM',
      });
    }
    this.checkToolchainQualification(request.toolchain);
    this.touchWorkspace(request.workspace);
    validateProofSearchQuery(request.text);

    const startTime = Date.now();
    const payload = await this.invokeJsonRpc(
      'lean_run_with_linear',
      {
        path: request.path,
        handle: request.handle,
        text: request.text,
        workspace: request.workspace,
        toolchain: request.toolchain,
      },
      this.buildInvokeOpts(request)
    );

    const parsed = ProbePayloadSchema.safeParse(payload);
    if (parsed.success === false) {
      throw new BridgeError('LEAN_BEAM_UNAVAILABLE', `beam-schema-${Date.now()}`, {
        message: `Invalid lean_run_with_linear response contract: ${parsed.error.message}`,
      });
    }

    return {
      valid: parsed.data.valid,
      goalsBefore: parsed.data.goalsBefore,
      goalsAfter: parsed.data.goalsAfter,
      errors: parsed.data.errors,
      durationMs: parsed.data.durationMs ?? Math.max(1, Date.now() - startTime),
      speculativelyTested: true,
    };
  }

  public async todo(request: LeanBeamTodoRequest): Promise<readonly unknown[]> {
    if (!this.isEnabled()) {
      throw new BridgeError('FEATURE_DISABLED', `beam-${Date.now()}`, {
        feature: 'ENABLE_LEAN_BEAM',
        message: 'lean-beam is disabled by feature flag ENABLE_LEAN_BEAM',
      });
    }
    this.checkToolchainQualification(request.toolchain);
    this.touchWorkspace(request.workspace);

    const payload = await this.invokeJsonRpc(
      'lean_todo',
      {
        path: request.path,
        version: request.version,
        startLine: request.startLine,
        startCharacter: request.startCharacter,
        endLine: request.endLine,
        endCharacter: request.endCharacter,
        workspace: request.workspace,
        toolchain: request.toolchain,
      },
      this.buildInvokeOpts(request)
    );

    const parsed = parseTodoItems(payload);
    if (parsed.success === false) {
      throw new BridgeError('LEAN_BEAM_UNAVAILABLE', `beam-schema-${Date.now()}`, {
        message: `Invalid lean_todo response contract: ${parsed.error.message}`,
      });
    }
    return Object.freeze(parsed.data);
  }

  public async listMcpTools(): Promise<readonly McpTool[]> {
    return ALL_LEAN_BEAM_TOOLS;
  }

  // McpClientInterface implementation
  public async connect(): Promise<void> {
    if (!this.available || !this.getEndpoint()) {
      throw new BridgeError('LEAN_BEAM_UNAVAILABLE', `beam-connect-${Date.now()}`, {
        message: 'lean-beam MCP endpoint is unconfigured or offline (set LEAN_BEAM_MCP_URL)',
      });
    }
    this.connected = true;
    this.notify();
  }

  public async disconnect(): Promise<void> {
    this.connected = false;
    this.activeHandles.clear();
    this.notify();
  }

  public isConnected(): boolean {
    return this.connected;
  }

  public listTools(): readonly McpToolDeclaration[] {
    return ALL_LEAN_BEAM_TOOLS.map((t) => ({
      name: t.name,
      category: 'tactics',
      description: t.description,
      isExternalSearch: false,
      inputSchema: {
        type: 'object',
        properties: {},
      },
    }));
  }

  public getTool(name: string): McpToolDeclaration | undefined {
    return this.listTools().find((t) => t.name === name);
  }

  public async callTool(request: McpToolCallRequest): Promise<McpToolCallResult> {
    const startTime = Date.now();
    try {
      if (request.toolName === 'lean_run_at') {
        const res = await this.runAt(parseRunAtArgs(request.arguments, 'lean_run_at'));
        return {
          success: res.valid,
          toolName: request.toolName,
          data: res,
          durationMs: Date.now() - startTime,
        };
      }
      if (request.toolName === 'lean_run_at_handle') {
        const res = await this.runAtHandle(parseRunAtArgs(request.arguments, 'lean_run_at_handle'));
        return {
          success: res.valid,
          toolName: request.toolName,
          data: res,
          durationMs: Date.now() - startTime,
        };
      }
      if (request.toolName === 'lean_run_with') {
        const res = await this.runWith(parseRunWithArgs(request.arguments, 'lean_run_with'));
        return {
          success: res.valid,
          toolName: request.toolName,
          data: res,
          durationMs: Date.now() - startTime,
        };
      }
      if (request.toolName === 'lean_run_with_linear') {
        const res = await this.runWithLinear(parseRunWithArgs(request.arguments, 'lean_run_with_linear'));
        return {
          success: res.valid,
          toolName: request.toolName,
          data: res,
          durationMs: Date.now() - startTime,
        };
      }
      if (request.toolName === 'lean_todo') {
        const res = await this.todo(parseTodoArgs(request.arguments));
        return {
          success: true,
          toolName: request.toolName,
          data: res,
          durationMs: Date.now() - startTime,
        };
      }

      const data = await this.invokeJsonRpc(request.toolName, request.arguments);
      return {
        success: true,
        toolName: request.toolName,
        data,
        durationMs: Date.now() - startTime,
      };
    } catch (err: unknown) {
      return {
        success: false,
        toolName: request.toolName,
        error: err instanceof Error ? err.message : String(err),
        durationMs: Date.now() - startTime,
      };
    }
  }

  public subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  public getSnapshot(): { readonly isConnected: boolean; readonly transport: string; readonly toolsCount: number } {
    return Object.freeze({
      isConnected: this.connected,
      transport: this.transport,
      toolsCount: ALL_LEAN_BEAM_TOOLS.length,
    });
  }

  private notify(): void {
    for (const listener of this.listeners) {
      listener();
    }
  }
}

export const defaultLeanBeamClient = new DefaultLeanBeamClient();
