import {
  LEAN_LSP_MCP_TOOLS,
  type McpClientConfig,
  type McpClientInterface,
  type McpToolCallRequest,
  type McpToolCallResult,
  type McpToolCategory,
  type McpToolDeclaration,
} from '../../../shared/mcp/mcp-client-types';
import { createMcpTransport, type McpTransport } from '../../../shared/mcp/mcp-transports';
import {
  buildClientStubVerifyOutcome,
  trySemanticSearchFallback,
  validateToolCallRequest,
} from './lean-lsp-helpers';

export type { McpClientInterface };

export class LeanLspClient implements McpClientInterface {
  public readonly id = 'lean-lsp-mcp';
  public readonly name = 'Lean 4 LSP MCP Client';
  private readonly transportInstance: McpTransport;
  private readonly toolMap = new Map<string, McpToolDeclaration>();
  private readonly hoverCache = new Map<string, unknown>();
  private readonly listeners = new Set<() => void>();
  private cachedSnapshot: { readonly isConnected: boolean; readonly transport: string; readonly toolsCount: number } | null = null;

  constructor(config: McpClientConfig) {
    this.transportInstance = createMcpTransport(config);
    for (const tool of LEAN_LSP_MCP_TOOLS) {
      this.toolMap.set(tool.name, tool);
    }
  }

  public get transport(): string {
    return this.transportInstance.type;
  }

  public subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private notify(): void {
    this.cachedSnapshot = null;
    for (const listener of this.listeners) {
      listener();
    }
  }

  public getSnapshot = (): { readonly isConnected: boolean; readonly transport: string; readonly toolsCount: number } => {
    if (this.cachedSnapshot) {
      return this.cachedSnapshot;
    }
    this.cachedSnapshot = Object.freeze({
      isConnected: this.isConnected(),
      transport: this.transport,
      toolsCount: this.toolMap.size,
    });
    return this.cachedSnapshot;
  };

  public async connect(): Promise<void> {
    await this.transportInstance.connect();
    this.notify();
  }

  public async disconnect(): Promise<void> {
    await this.transportInstance.disconnect();
    this.hoverCache.clear();
    this.notify();
  }

  public isConnected(): boolean {
    return this.transportInstance.isConnected();
  }

  public listTools(): readonly McpToolDeclaration[] {
    return Array.from(this.toolMap.values());
  }

  public getTool(name: string): McpToolDeclaration | undefined {
    return this.toolMap.get(name);
  }

  public getToolsByCategory(category: McpToolCategory): readonly McpToolDeclaration[] {
    return this.listTools().filter((t) => t.category === category);
  }

  public async callTool(request: McpToolCallRequest): Promise<McpToolCallResult> {
    const startTime = Date.now();
    const tool = this.toolMap.get(request.toolName);
    if (!tool) {
      return {
        success: false,
        toolName: request.toolName,
        error: `Unknown MCP tool: ${request.toolName}`,
        durationMs: Date.now() - startTime,
      };
    }

    const hoverKey = request.toolName === 'lean_hover_info' ? JSON.stringify(request.arguments) : null;
    if (hoverKey !== null && this.hoverCache.has(hoverKey)) {
      return {
        success: true,
        toolName: request.toolName,
        data: this.hoverCache.get(hoverKey),
        durationMs: Date.now() - startTime,
      };
    }

    const validationError = validateToolCallRequest(tool, request, startTime);
    if (validationError) {
      return validationError;
    }

    try {
      if (!this.isConnected()) {
        await this.connect();
      }
      if (request.toolName === 'lean_verify_kernel') {
        return buildClientStubVerifyOutcome(request.toolName, startTime);
      }

      const fallbackResult = await trySemanticSearchFallback(tool, request, startTime);
      if (fallbackResult) {
        return fallbackResult;
      }

      const result = await this.transportInstance.sendRequest(`tools/${request.toolName}`, request.arguments);
      if (hoverKey !== null) {
        this.hoverCache.set(hoverKey, result);
      }
      return {
        success: true,
        toolName: request.toolName,
        data: result,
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
}

export const defaultLeanLspClient = new LeanLspClient({
  transport: 'stdio',
  command: 'lean-lsp-mcp',
  projectPath: (typeof process !== 'undefined' && process.env?.['LEAN_PROJECT_PATH']) || '.',
  logLevel: 'info',
});
