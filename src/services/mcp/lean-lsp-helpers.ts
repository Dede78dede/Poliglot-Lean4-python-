import type {
  McpToolCallRequest,
  McpToolCallResult,
  McpToolDeclaration,
} from '../../../shared/mcp/mcp-client-types';
import { mcpExternalSearchRateLimiter } from '../../../shared/mcp/mcp-rate-limiter';
import { validateProofSearchQuery } from '../proof/proof-search-validator';
import { semanticSearchRegistry } from '../search/semantic-search-provider';
import type { ProofOutcome } from '../../../shared/types/proof-outcome';

function validateQueryField(
  request: McpToolCallRequest,
  field: 'goal' | 'code',
  startTime: number
): McpToolCallResult | null {
  const raw = request.arguments[field];
  if (typeof raw !== 'string') {
    return null;
  }
  const val = validateProofSearchQuery(raw);
  if (val.valid) {
    return null;
  }
  return {
    success: false,
    toolName: request.toolName,
    error: `INPUT_SANITIZATION_FAILED: ${val.message ?? `Invalid syntax in ${field}`}`,
    durationMs: Date.now() - startTime,
  };
}

export function validateToolCallRequest(
  tool: McpToolDeclaration,
  request: McpToolCallRequest,
  startTime: number
): McpToolCallResult | null {
  if (tool.isExternalSearch) {
    const limitResult = mcpExternalSearchRateLimiter.checkLimit();
    if (!limitResult.allowed) {
      return {
        success: false,
        toolName: request.toolName,
        rateLimited: true,
        error: `RATE_LIMITED: External search exceeded limit (3 req / 30s). Retry after ${limitResult.retryAfterMs ?? 30000}ms.`,
        durationMs: Date.now() - startTime,
      };
    }
  }

  return (
    validateQueryField(request, 'goal', startTime) ??
    validateQueryField(request, 'code', startTime)
  );
}

export function buildClientStubVerifyOutcome(
  toolName: string,
  startTime: number
): McpToolCallResult {
  const outcome: ProofOutcome = {
    kind: 'unavailable',
    certificationTier: 'UNAVAILABLE',
    verified: false,
    reason: 'client_stub',
  };
  return {
    success: true,
    toolName,
    data: outcome,
    error: 'Verification requires the server adjudicator.',
    durationMs: Date.now() - startTime,
  };
}

export function isSemanticSearchTool(tool: McpToolDeclaration, toolName: string): boolean {
  return (
    tool.category === 'search' ||
    toolName === 'lean_leansearch' ||
    toolName === 'lean_loogle'
  );
}

export async function trySemanticSearchFallback(
  tool: McpToolDeclaration,
  request: McpToolCallRequest,
  startTime: number
): Promise<McpToolCallResult | null> {
  if (!isSemanticSearchTool(tool, request.toolName)) {
    return null;
  }
  const query = String(request.arguments['query'] ?? request.arguments['goal'] ?? 'Continuous');
  try {
    const results = await semanticSearchRegistry.searchWithFallback(query);
    return {
      success: true,
      toolName: request.toolName,
      data: {
        query,
        count: results.length,
        results,
        provider: results[0]?.source ?? 'lean-finder',
      },
      durationMs: Date.now() - startTime,
    };
  } catch {
    return null;
  }
}
