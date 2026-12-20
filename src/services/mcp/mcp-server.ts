/**
 * Client-Side MCP Hub Proxy Compatibility Layer (Sprint 4 S4.1)
 *
 * Replaces legacy client-bundled server tools with a pure browser proxy facade
 * targeting `/api/v1/mcp`. Server-side tool execution and verification consensus
 * live exclusively in `server/src/services/mcp/mcp-server.ts`.
 */

import { MCP_SERVER_TOOL_CATALOG } from './mcp-tool-catalog';
import { mcpHubClient } from './mcp-hub-client';
import {
  type McpServerTool,
  mcpServerRegistry,
} from '../../../shared/mcp/mcp-server-registry';

export const MAX_RESPONSE_BYTES = 100 * 1024;
export { mcpHubClient, McpHubClient } from './mcp-hub-client';

export const FULL_MCP_SERVER_TOOLS: readonly McpServerTool[] = MCP_SERVER_TOOL_CATALOG.map((summary) => ({
  name: summary.name,
  description: summary.description,
  permission: summary.permission,
  inputSchema: summary.inputSchema,
  handler: async (rawArgs) => mcpHubClient.callTool(summary.name, (rawArgs ?? {}) as Record<string, unknown>),
}));

export function registerFullMcpServerTools(registry = mcpServerRegistry): void {
  for (const tool of FULL_MCP_SERVER_TOOLS) {
    if (!registry.getByName(tool.name)) {
      registry.register(tool);
    }
  }
}
