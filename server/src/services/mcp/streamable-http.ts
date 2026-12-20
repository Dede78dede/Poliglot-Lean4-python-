/**
 * Server-Side MCP 2026-07-28 Stateless HTTP Transport (Sprint 4 S4.1)
 */

import crypto from 'node:crypto';
import {
  mcpServerRegistry,
  type McpExecutionContext,
  type McpToolResult,
  validateMcpToolArgs,
} from '../../../../shared/mcp/mcp-server-registry';
import { getMcpDiscoverPayload } from '../../../../shared/mcp/mcp-discover';
import { VIRTUAL_TOOL_DEFINITIONS } from '../../../../shared/mcp/virtual-tools';
import {
  buildWwwAuthenticateHeader,
  isAllowedOrigin,
} from '../../../../shared/security/mcp-origin';
import { registerFullMcpServerTools } from './mcp-server';

export interface StreamableHttpRequest {
  readonly method: string;
  readonly path: string;
  readonly headers: Record<string, string | string[] | undefined>;
  readonly body: unknown;
}

export interface StreamableHttpResponse {
  readonly status: number;
  readonly headers: Record<string, string>;
  readonly body: unknown;
}

export interface StreamableHttpRateLimiterStatus {
  readonly allowed: boolean;
  readonly remaining: number;
  readonly resetMs: number;
}

export class StreamableHttpRateLimiter {
  private tokens: number = 100;
  private lastRefill: number = Date.now();
  private readonly capacity: number = 100;
  private readonly refillIntervalMs: number = 60_000;

  public checkLimit(): StreamableHttpRateLimiterStatus {
    const now = Date.now();
    const elapsed = now - this.lastRefill;

    if (elapsed >= this.refillIntervalMs) {
      this.tokens = this.capacity;
      this.lastRefill = now;
    }

    if (this.tokens > 0) {
      this.tokens--;
      return {
        allowed: true,
        remaining: this.tokens,
        resetMs: Math.max(0, this.refillIntervalMs - (now - this.lastRefill)),
      };
    }

    return {
      allowed: false,
      remaining: 0,
      resetMs: Math.max(0, this.refillIntervalMs - (now - this.lastRefill)),
    };
  }

  public reset(): void {
    this.tokens = this.capacity;
    this.lastRefill = Date.now();
  }
}

function constantTimeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    crypto.timingSafeEqual(bufA, bufA);
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

export interface StreamableHttpHandleOptions {
  readonly preAuthenticated?: boolean;
  readonly executionContext?: McpExecutionContext;
}

export class StreamableHttpServerHandler {
  private readonly rateLimiter = new StreamableHttpRateLimiter();
  private readonly pinnedToken: string | undefined;

  constructor(serverToken?: string) {
    this.pinnedToken = serverToken;
  }

  private getRequiredToken(): string | undefined {
    if (this.pinnedToken !== undefined) {
      return this.pinnedToken;
    }
    const envTok = process.env['POLYGLOT_MCP_SERVER_TOKEN']?.trim();
    return envTok || undefined;
  }

  private readHeaderCaseInsensitive(
    headers: Record<string, string | string[] | undefined>,
    name: string
  ): string | undefined {
    const lower = name.toLowerCase();
    for (const [key, val] of Object.entries(headers)) {
      if (key.toLowerCase() === lower) {
        return Array.isArray(val) ? val[0] : val;
      }
    }
    return undefined;
  }

  private buildStandardHeaders(): Record<string, string> {
    return {
      'Content-Type': 'application/json',
      'MCP-Protocol-Version': '2026-07-28',
      'X-Mcp-Spec-Version': '2026-07-28',
    };
  }

  private jsonRpcResult(
    id: unknown,
    result: unknown,
    headers: Record<string, string>,
    status: number = 200
  ): StreamableHttpResponse {
    return {
      status,
      headers,
      body: {
        jsonrpc: '2.0',
        id: id ?? 1,
        result,
      },
    };
  }

  private jsonRpcError(
    id: unknown,
    code: number,
    message: string,
    headers: Record<string, string>,
    status: number,
    data?: unknown
  ): StreamableHttpResponse {
    const errorObj: Record<string, unknown> = { code, message };
    if (data !== undefined) {
      errorObj['data'] = data;
    }
    return {
      status,
      headers,
      body: {
        jsonrpc: '2.0',
        id: id ?? 1,
        error: errorObj,
      },
    };
  }

  private validateOriginAndMethod(
    req: StreamableHttpRequest,
    standardHeaders: Record<string, string>,
    hostHeader: string | undefined
  ): StreamableHttpResponse | null {
    const originHeader = this.readHeaderCaseInsensitive(req.headers, 'origin');
    if (originHeader !== undefined && !isAllowedOrigin(originHeader, hostHeader)) {
      return {
        status: 403,
        headers: standardHeaders,
        body: { error: 'Forbidden: Untrusted Origin header rejected on MCP endpoint.' },
      };
    }

    if (req.method === 'DELETE') {
      return {
        status: 405,
        headers: { ...standardHeaders, Allow: 'POST' },
        body: { error: 'Method Not Allowed: Stateless MCP server does not support session deletion.' },
      };
    }

    if (req.method === 'GET') {
      return {
        status: 405,
        headers: { ...standardHeaders, Allow: 'POST' },
        body: { error: 'Method Not Allowed: GET stream endpoint was removed in MCP 2026-07-28. Use POST for all interactions.' },
      };
    }

    if (req.method !== 'POST') {
      return {
        status: 405,
        headers: { ...standardHeaders, Allow: 'POST' },
        body: { error: `Method Not Allowed: ${req.method}` },
      };
    }

    return null;
  }

  private checkRateLimit(standardHeaders: Record<string, string>): StreamableHttpResponse | null {
    const rateCheck = this.rateLimiter.checkLimit();
    standardHeaders['X-RateLimit-Limit'] = '100';
    standardHeaders['X-RateLimit-Remaining'] = String(rateCheck.remaining);
    standardHeaders['X-RateLimit-Reset'] = String(Math.ceil(rateCheck.resetMs / 1000));

    if (!rateCheck.allowed) {
      return {
        status: 429,
        headers: { ...standardHeaders, 'Retry-After': String(Math.ceil(rateCheck.resetMs / 1000)) },
        body: {
          error: 'Rate limit exceeded: Max 100 requests per minute allowed on /mcp endpoint.',
          retryAfterMs: rateCheck.resetMs,
        },
      };
    }

    return null;
  }

  private authorizeRequest(
    req: StreamableHttpRequest,
    standardHeaders: Record<string, string>,
    hostHeader: string | undefined,
    options?: StreamableHttpHandleOptions
  ): StreamableHttpResponse | null {
    const isProd = process.env['NODE_ENV'] === 'production';
    const requiredToken = this.getRequiredToken();
    if ((!requiredToken && !isProd) || options?.preAuthenticated === true) {
      return null;
    }

    const wwwAuthenticate = buildWwwAuthenticateHeader({ host: hostHeader });
    if (isProd && !requiredToken) {
      return {
        status: 401,
        headers: { ...standardHeaders, 'WWW-Authenticate': wwwAuthenticate },
        body: { error: 'Unauthorized: POLYGLOT_MCP_SERVER_TOKEN must be configured in production.' },
      };
    }

    const authHeader = this.readHeaderCaseInsensitive(req.headers, 'authorization');
    const mcpHeader = this.readHeaderCaseInsensitive(req.headers, 'x-mcp-token');
    const bearer =
      typeof authHeader === 'string' && authHeader.startsWith('Bearer ')
        ? authHeader.slice(7).trim()
        : undefined;
    const token = mcpHeader?.trim() || bearer;

    if (!token || !requiredToken || !constantTimeEqual(token, requiredToken)) {
      return {
        status: 401,
        headers: { ...standardHeaders, 'WWW-Authenticate': wwwAuthenticate },
        body: { error: 'Unauthorized: Valid Bearer token required for MCP server.' },
      };
    }

    return null;
  }

  private handleToolsList(
    requestId: unknown,
    isToolSearchEnabled: boolean,
    standardHeaders: Record<string, string>
  ): StreamableHttpResponse {
    const sourceTools = isToolSearchEnabled ? VIRTUAL_TOOL_DEFINITIONS : mcpServerRegistry.list();
    const tools = sourceTools.map((t) => ({
      name: t.name,
      description: t.description,
      inputSchema: t.inputSchema,
      permission: t.permission,
    }));
    return this.jsonRpcResult(requestId, { tools }, standardHeaders);
  }

  private async handleToolsCall(
    bodyObj: Record<string, unknown>,
    effectiveToolName: string,
    isToolSearchEnabled: boolean,
    getHeader: (h: string) => string | undefined,
    standardHeaders: Record<string, string>,
    options?: StreamableHttpHandleOptions
  ): Promise<StreamableHttpResponse> {
    const params = (bodyObj['params'] ?? {}) as Record<string, unknown>;
    const toolName = effectiveToolName || String(params['name'] || '');
    const rawToolArgs = params['arguments'];

    let tool = mcpServerRegistry.getByName(toolName);
    if (!tool && isToolSearchEnabled) {
      tool = VIRTUAL_TOOL_DEFINITIONS.find((vt) => vt.name === toolName);
    }

    if (!tool) {
      return this.jsonRpcError(bodyObj['id'], -32601, `Tool not found: ${toolName}`, standardHeaders, 404);
    }

    const validation = validateMcpToolArgs(tool, rawToolArgs);
    if (!validation.valid) {
      return this.jsonRpcError(
        bodyObj['id'],
        -32602,
        `Invalid tool arguments for ${toolName}: ${validation.message}`,
        standardHeaders,
        400,
        { toolName, issues: validation.issues }
      );
    }

    const execCtx: McpExecutionContext = options?.executionContext ?? {
      tenantId: getHeader('x-tenant-id') ?? 'default',
      principalId: getHeader('x-principal-id') ?? 'anonymous',
      workspaceId: getHeader('x-workspace-id') ?? 'default',
    };

    const result: McpToolResult = await tool.handler(validation.data, execCtx);
    return this.jsonRpcResult(
      bodyObj['id'],
      {
        content: [
          {
            type: 'text',
            text: JSON.stringify(result.data ?? result),
          },
        ],
        isError: !result.success,
        truncated: result.truncated ?? false,
        proposalToken: result.proposalToken,
        confirmationToken: result.confirmationToken ?? result.proposalToken,
        requiresConfirmation: result.requiresConfirmation,
      },
      standardHeaders
    );
  }

  private resolveMethodName(
    bodyObj: Record<string, unknown>,
    getHeader: (h: string) => string | undefined
  ): string {
    const mcpMethodHeader = getHeader('Mcp-Method');
    return (mcpMethodHeader || String(bodyObj['method'] || '')).trim();
  }

  private resolveToolName(
    bodyObj: Record<string, unknown>,
    getHeader: (h: string) => string | undefined
  ): { mcpNameHeader: string | undefined; paramName: unknown; effectiveToolName: string } {
    const mcpNameHeader = getHeader('Mcp-Name');
    const paramName =
      bodyObj['params'] && typeof bodyObj['params'] === 'object'
        ? (bodyObj['params'] as Record<string, unknown>)['name']
        : undefined;
    const effectiveToolName = (mcpNameHeader || (typeof paramName === 'string' ? paramName : '')).trim();
    return { mcpNameHeader, paramName, effectiveToolName };
  }

  private async dispatchMcpMethod(
    effectiveMethod: string,
    bodyObj: Record<string, unknown>,
    effectiveToolName: string,
    isToolSearchEnabled: boolean,
    getHeader: (h: string) => string | undefined,
    standardHeaders: Record<string, string>,
    options?: StreamableHttpHandleOptions
  ): Promise<StreamableHttpResponse> {
    if (effectiveMethod === 'server/discover') {
      return this.jsonRpcResult(bodyObj['id'], getMcpDiscoverPayload(), standardHeaders);
    }
    if (effectiveMethod === 'tools/list') {
      return this.handleToolsList(bodyObj['id'], isToolSearchEnabled, standardHeaders);
    }
    if (effectiveMethod === 'tools/call') {
      return this.handleToolsCall(bodyObj, effectiveToolName, isToolSearchEnabled, getHeader, standardHeaders, options);
    }
    if (effectiveMethod === 'resources/list') {
      return this.jsonRpcResult(bodyObj['id'], { resources: [] }, standardHeaders);
    }
    if (effectiveMethod === 'prompts/list') {
      return this.jsonRpcResult(bodyObj['id'], { prompts: [] }, standardHeaders);
    }
    if (effectiveMethod === 'subscriptions/listen') {
      return {
        status: 200,
        headers: {
          ...standardHeaders,
          'Content-Type': 'application/x-ndjson',
          'Cache-Control': 'no-cache',
        },
        body: {
          event: 'connected',
          timestamp: Date.now(),
          subscription: 'active',
        },
      };
    }

    return this.jsonRpcError(
      bodyObj['id'],
      -32600,
      `Unsupported MCP method: ${effectiveMethod}`,
      standardHeaders,
      400
    );
  }

  public async handleRequest(
    req: StreamableHttpRequest,
    options?: StreamableHttpHandleOptions
  ): Promise<StreamableHttpResponse> {
    registerFullMcpServerTools(mcpServerRegistry);

    const standardHeaders = this.buildStandardHeaders();
    const hostHeader = this.readHeaderCaseInsensitive(req.headers, 'host');

    const methodError = this.validateOriginAndMethod(req, standardHeaders, hostHeader);
    if (methodError) return methodError;

    const rateError = this.checkRateLimit(standardHeaders);
    if (rateError) return rateError;

    const authError = this.authorizeRequest(req, standardHeaders, hostHeader, options);
    if (authError) return authError;

    const getHeader = (h: string): string | undefined => this.readHeaderCaseInsensitive(req.headers, h);
    const bodyObj = (typeof req.body === 'object' && req.body !== null ? req.body : {}) as Record<string, unknown>;

    if (req.path.endsWith('/discover')) {
      return this.jsonRpcResult(bodyObj['id'], getMcpDiscoverPayload(), standardHeaders);
    }

    const effectiveMethod = this.resolveMethodName(bodyObj, getHeader);
    if (!effectiveMethod) {
      return {
        status: 400,
        headers: standardHeaders,
        body: {
          error: 'Mcp-Method header missing',
          detail: 'MCP 2026-07-28 requires Mcp-Method header on every POST request.',
        },
      };
    }

    const { mcpNameHeader, paramName, effectiveToolName } = this.resolveToolName(bodyObj, getHeader);
    if (effectiveMethod === 'tools/call' && !mcpNameHeader && !paramName) {
      return {
        status: 400,
        headers: standardHeaders,
        body: {
          error: 'Mcp-Name header missing for tools/call',
          detail: 'MCP 2026-07-28 requires Mcp-Name header specifying the target tool for tools/call.',
        },
      };
    }

    const isToolSearchEnabled = process.env['ENABLE_TOOL_SEARCH'] === 'true';
    return this.dispatchMcpMethod(
      effectiveMethod,
      bodyObj,
      effectiveToolName,
      isToolSearchEnabled,
      getHeader,
      standardHeaders,
      options
    );
  }
}

export const streamableHttpServerHandler = new StreamableHttpServerHandler();
