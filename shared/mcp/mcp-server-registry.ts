import type { ZodTypeAny } from 'zod';
import { ExternalStoreBase } from '../stores/external-store-base';

export interface Disposable {
  dispose(): void;
}

export type ProofProposalStatus =
  | 'draft'
  | 'pending_confirmation'
  | 'adjudicating'
  | 'certified'
  | 'rejected'
  | 'expired';

export interface McpExecutionContext {
  readonly tenantId?: string;
  readonly principalId?: string;
  readonly workspaceId?: string;
}

export interface McpToolResult {
  readonly success: boolean;
  readonly toolName: string;
  readonly data?: unknown;
  readonly error?: string;
  readonly truncated?: boolean;
  readonly proposalToken?: string;
  readonly confirmationToken?: string;
  readonly requiresConfirmation?: boolean;
}

export type McpToolPermission = 'safe' | 'confirm' | 'dangerous';

export interface McpServerTool {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
  readonly argsSchema?: ZodTypeAny;
  readonly permission: McpToolPermission;
  readonly handler: (args: unknown, context?: McpExecutionContext) => Promise<McpToolResult>;
}

export interface McpToolValidationIssue {
  readonly path: string;
  readonly code: string;
  readonly message: string;
}

export type McpToolArgsValidationResult =
  | { readonly valid: true; readonly data: Record<string, unknown> }
  | {
      readonly valid: false;
      readonly message: string;
      readonly issues: readonly McpToolValidationIssue[];
    };

export function validateMcpToolArgs(
  tool: McpServerTool,
  rawArgs: unknown
): McpToolArgsValidationResult {
  if (rawArgs !== undefined && (typeof rawArgs !== 'object' || rawArgs === null || Array.isArray(rawArgs))) {
    return {
      valid: false,
      message: `Tool "${tool.name}" arguments must be a JSON object.`,
      issues: [
        {
          path: '',
          code: 'invalid_type',
          message: 'Expected object for tool arguments',
        },
      ],
    };
  }

  const candidate = (rawArgs ?? {}) as Record<string, unknown>;
  if (!tool.argsSchema) {
    return { valid: true, data: candidate };
  }

  const parsed = tool.argsSchema.safeParse(candidate);
  if (!parsed.success) {
    const issues: McpToolValidationIssue[] = parsed.error.issues.map((issue) => ({
      path: issue.path.map(String).join('.'),
      code: issue.code,
      message: issue.message,
    }));
    return {
      valid: false,
      message: issues.map((i) => (i.path ? `${i.path}: ${i.message}` : i.message)).join('; '),
      issues,
    };
  }

  const normalized =
    typeof parsed.data === 'object' && parsed.data !== null && !Array.isArray(parsed.data)
      ? (parsed.data as Record<string, unknown>)
      : candidate;
  return { valid: true, data: normalized };
}

export interface McpServerSnapshot {
  readonly toolNames: readonly string[];
  readonly toolsCount: number;
  readonly tools: readonly McpServerTool[];
}

export interface McpServerRegistry {
  register(tool: McpServerTool): Disposable;
  list(): readonly McpServerTool[];
  getByName(name: string): McpServerTool | undefined;
  subscribe(listener: () => void): () => void;
  getSnapshot(): McpServerSnapshot;
}

export class DefaultMcpServerRegistry extends ExternalStoreBase<McpServerSnapshot> implements McpServerRegistry {
  private readonly tools = new Map<string, McpServerTool>();

  constructor() {
    super({ id: 'mcpServerRegistry', multiTabSync: true });
  }

  public register(tool: McpServerTool): Disposable {
    this.tools.set(tool.name, tool);
    this.notify();

    return {
      dispose: () => {
        this.tools.delete(tool.name);
        this.notify();
      },
    };
  }

  public list(): readonly McpServerTool[] {
    return Array.from(this.tools.values());
  }

  public getByName(name: string): McpServerTool | undefined {
    return this.tools.get(name);
  }

  protected computeSnapshot(): McpServerSnapshot {
    return Object.freeze({
      toolNames: Object.freeze(Array.from(this.tools.keys())),
      toolsCount: this.tools.size,
      tools: Object.freeze(Array.from(this.tools.values())),
    });
  }
}

export const mcpServerRegistry = new DefaultMcpServerRegistry();
