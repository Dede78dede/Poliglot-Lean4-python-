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
import type {
  McpToolCallRequest,
  McpToolCallResult,
  McpToolDeclaration,
} from './mcp-client-types';
import {
  ALL_LEAN_BEAM_TOOLS,
  DEFAULT_LEAN_BEAM_TOOLCHAIN,
  PROJECTED_LEAN_BEAM_TOOLS,
  ProbePayloadSchema,
  VALIDATED_LEAN_BEAM_TOOLCHAINS,
  extractMcpToolPayload,
  parseJsonRpcEnvelope,
  parseRunAtArgs,
  parseRunWithArgs,
  parseTodoArgs,
  parseTodoItems,
  toLeanBeamProofOutcome,
  type LeanBeamClient,
  type LeanBeamProbeResult,
  type LeanBeamRunAtHandleRequest,
  type LeanBeamRunAtRequest,
  type LeanBeamRunWithLinearRequest,
  type LeanBeamRunWithRequest,
  type LeanBeamTodoRequest,
  type McpTool,
} from './lean-beam-protocol';

export {
  ALL_LEAN_BEAM_TOOLS,
  DEFAULT_LEAN_BEAM_TOOLCHAIN,
  PROJECTED_LEAN_BEAM_TOOLS,
  VALIDATED_LEAN_BEAM_TOOLCHAINS,
  toLeanBeamProofOutcome,
  type LeanBeamClient,
  type LeanBeamProbeResult,
  type LeanBeamRunAtHandleRequest,
  type LeanBeamRunAtRequest,
  type LeanBeamRunWithLinearRequest,
  type LeanBeamRunWithRequest,
  type LeanBeamTodoRequest,
  type McpTool,
};

const DEFAULT_RPC_TIMEOUT_MS = 5000;

function unrefTimer(timer: ReturnType<typeof setTimeout>): void {
  if (typeof timer === 'object' && timer !== null && 'unref' in timer) {
    const candidate: { unref?: () => void } = timer;
    candidate.unref?.();
  }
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

  private assertEnabledAndPrepare(
    request: { readonly toolchain?: string; readonly workspace?: string },
    queryText?: string,
  ): void {
    if (!this.isEnabled()) {
      throw new BridgeError('FEATURE_DISABLED', `beam-${Date.now()}`, {
        feature: 'ENABLE_LEAN_BEAM',
        message: 'lean-beam is disabled by feature flag ENABLE_LEAN_BEAM',
      });
    }
    this.checkToolchainQualification(request.toolchain);
    this.touchWorkspace(request.workspace);
    if (queryText !== undefined) {
      validateProofSearchQuery(queryText);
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
          params: { name: toolName, arguments: args },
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

      const envelope = parseJsonRpcEnvelope(await response.json());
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
        if (opts?.signal?.aborted) throw err;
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

  private async runProbeTool(
    toolName: string,
    args: Record<string, unknown>,
    request: { readonly toolchain?: string; readonly workspace?: string; readonly signal?: AbortSignal; readonly timeoutMs?: number; readonly endpointOverride?: string },
    queryText: string,
    startTime: number,
  ): Promise<LeanBeamProbeResult> {
    this.assertEnabledAndPrepare(request, queryText);
    const payload = await this.invokeJsonRpc(toolName, args, this.buildInvokeOpts(request));
    const parsed = ProbePayloadSchema.safeParse(payload);
    if (parsed.success === false) {
      throw new BridgeError('LEAN_BEAM_UNAVAILABLE', `beam-schema-${Date.now()}`, {
        message: `Invalid ${toolName} response contract: ${parsed.error.message}`,
      });
    }
    return {
      valid: parsed.data.valid,
      goalsBefore: parsed.data.goalsBefore,
      goalsAfter: parsed.data.goalsAfter,
      errors: parsed.data.errors,
      ...(parsed.data.handle ? { handle: parsed.data.handle } : {}),
      durationMs: parsed.data.durationMs ?? Math.max(1, Date.now() - startTime),
      speculativelyTested: true,
    };
  }

  public async runAt(request: LeanBeamRunAtRequest): Promise<LeanBeamProbeResult> {
    return this.runProbeTool(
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
      request,
      request.text,
      Date.now(),
    );
  }

  public async runAtHandle(request: LeanBeamRunAtHandleRequest): Promise<LeanBeamProbeResult> {
    const result = await this.runProbeTool(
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
      request,
      request.text,
      Date.now(),
    );
    const handle = result.handle || randomId('beam-handle', 5);
    this.activeHandles.set(handle, {
      path: request.path,
      goals: [...result.goalsAfter],
      createdAt: Date.now(),
    });
    return { ...result, handle };
  }

  public async runWith(request: LeanBeamRunWithRequest): Promise<LeanBeamProbeResult> {
    return this.runProbeTool(
      'lean_run_with',
      {
        path: request.path,
        handle: request.handle,
        text: request.text,
        workspace: request.workspace,
        toolchain: request.toolchain,
      },
      request,
      request.text,
      Date.now(),
    );
  }

  public async runWithLinear(request: LeanBeamRunWithLinearRequest): Promise<LeanBeamProbeResult> {
    return this.runProbeTool(
      'lean_run_with_linear',
      {
        path: request.path,
        handle: request.handle,
        text: request.text,
        workspace: request.workspace,
        toolchain: request.toolchain,
      },
      request,
      request.text,
      Date.now(),
    );
  }

  public async todo(request: LeanBeamTodoRequest): Promise<readonly unknown[]> {
    this.assertEnabledAndPrepare(request);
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
      inputSchema: { type: 'object', properties: {} },
    }));
  }

  public getTool(name: string): McpToolDeclaration | undefined {
    return this.listTools().find((t) => t.name === name);
  }

  public async callTool(request: McpToolCallRequest): Promise<McpToolCallResult> {
    const startTime = Date.now();
    try {
      const dispatch = await this.dispatchNamedTool(request.toolName, request.arguments);
      return {
        success: dispatch.success,
        toolName: request.toolName,
        data: dispatch.data,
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

  private async dispatchNamedTool(
    toolName: string,
    args: Record<string, unknown>,
  ): Promise<{ success: boolean; data: unknown }> {
    switch (toolName) {
      case 'lean_run_at': {
        const res = await this.runAt(parseRunAtArgs(args, 'lean_run_at'));
        return { success: res.valid, data: res };
      }
      case 'lean_run_at_handle': {
        const res = await this.runAtHandle(parseRunAtArgs(args, 'lean_run_at_handle'));
        return { success: res.valid, data: res };
      }
      case 'lean_run_with': {
        const res = await this.runWith(parseRunWithArgs(args, 'lean_run_with'));
        return { success: res.valid, data: res };
      }
      case 'lean_run_with_linear': {
        const res = await this.runWithLinear(parseRunWithArgs(args, 'lean_run_with_linear'));
        return { success: res.valid, data: res };
      }
      case 'lean_todo':
        return { success: true, data: await this.todo(parseTodoArgs(args)) };
      default:
        return { success: true, data: await this.invokeJsonRpc(toolName, args) };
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
