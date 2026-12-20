/**
 * Client-Side Browser Transport for MCP 2026-07-28 (`/api/v1/mcp`)
 *
 * Delegates stateless HTTP JSON-RPC requests from browser components to the server router.
 */

import { authorizedFetch } from '../../auth/api-client';
import { getMcpDiscoverPayload, type McpDiscoverResponse } from '../../../../shared/mcp/mcp-discover';

export class StreamableHttpBrowserTransport {
  private readonly endpoint: string;

  constructor(endpoint = '/api/v1/mcp') {
    this.endpoint = endpoint;
  }

  public async discover(): Promise<McpDiscoverResponse> {
    const res = await authorizedFetch(`${this.endpoint}/discover`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Mcp-Method': 'server/discover',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'server/discover' }),
    });
    if (!res.ok) {
      return getMcpDiscoverPayload();
    }
    const json = (await res.json()) as { result?: McpDiscoverResponse };
    return json.result ?? getMcpDiscoverPayload();
  }

  public async callTool(toolName: string, args: Record<string, unknown>): Promise<unknown> {
    const res = await authorizedFetch(this.endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Mcp-Method': 'tools/call',
        'Mcp-Name': toolName,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: Date.now(),
        method: 'tools/call',
        params: { name: toolName, arguments: args },
      }),
    });
    if (!res.ok) {
      throw new Error(`MCP call ${toolName} failed (${res.status})`);
    }
    return res.json();
  }
}

export const streamableHttpBrowserTransport = new StreamableHttpBrowserTransport();
