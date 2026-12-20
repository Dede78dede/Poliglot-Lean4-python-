/**
 * Browser-Safe MCP Hub HTTP Client Proxy (Sprint 4 S4.1)
 *
 * Strictly browser-side transport client delegating all MCP server tools,
 * confirmation token workflows, and proof adjudication to `/api/v1/mcp`.
 * Zero server/hybridAdjudicator runtime dependencies.
 */

import { authorizedFetch } from '../auth/api-client';
import { MCP_SERVER_TOOL_CATALOG, type McpServerToolSummary } from './mcp-tool-catalog';
import type { McpDiscoverResponse } from '../../../shared/mcp/mcp-discover';
import type { McpToolResult } from '../../../shared/mcp/mcp-server-registry';

export interface McpHubCallOptions {
  readonly endpoint?: string;
  readonly workspaceId?: string;
}

export class McpHubClient {
  private readonly defaultEndpoint: string;

  constructor(endpoint = '/api/v1/mcp') {
    this.defaultEndpoint = endpoint;
  }

  public listCatalog(): readonly McpServerToolSummary[] {
    return MCP_SERVER_TOOL_CATALOG;
  }

  public async discover(endpoint = this.defaultEndpoint): Promise<McpDiscoverResponse> {
    const res = await authorizedFetch(`${endpoint}/discover`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Mcp-Method': 'server/discover',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'server/discover' }),
    });
    if (!res.ok) {
      throw new Error(`MCP server/discover failed with status ${res.status}`);
    }
    const body = (await res.json()) as { result: McpDiscoverResponse };
    return body.result;
  }

  public async callTool(
    toolName: string,
    args: Record<string, unknown>,
    options?: McpHubCallOptions
  ): Promise<McpToolResult> {
    const endpoint = options?.endpoint ?? this.defaultEndpoint;
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'Mcp-Method': 'tools/call',
      'Mcp-Name': toolName,
    };
    if (options?.workspaceId) {
      headers['x-workspace-id'] = options.workspaceId;
    }

    const res = await authorizedFetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: Date.now(),
        method: 'tools/call',
        params: { name: toolName, arguments: args },
      }),
    });

    const payload = (await res.json().catch(() => ({}))) as {
      result?: {
        content?: Array<{ text?: string }>;
        isError?: boolean;
        truncated?: boolean;
        proposalToken?: string;
        confirmationToken?: string;
        requiresConfirmation?: boolean;
      };
      error?: { message?: string };
    };

    if (!res.ok || payload.error) {
      return {
        success: false,
        toolName,
        error: payload.error?.message ?? `MCP request failed with HTTP ${res.status}`,
      };
    }

    const text = payload.result?.content?.[0]?.text;
    let parsedData: unknown = undefined;
    if (typeof text === 'string') {
      try {
        parsedData = JSON.parse(text);
      } catch {
        parsedData = text;
      }
    }

    return {
      success: !payload.result?.isError,
      toolName,
      data: parsedData,
      truncated: payload.result?.truncated,
      proposalToken: payload.result?.proposalToken,
      confirmationToken: payload.result?.confirmationToken ?? payload.result?.proposalToken,
      requiresConfirmation: payload.result?.requiresConfirmation,
    };
  }
}

export const mcpHubClient = new McpHubClient();
