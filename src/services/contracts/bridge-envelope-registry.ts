/**
 * Bridge Envelope Registry (Sprint 4 S4.1 Client/Server Boundary Clean)
 *
 * Implements the Unified ResultEnvelope<T> layer across all 12 active bridges.
 * Server-only bridges (PastaLean, LeanCert, ProvePy, Span, LeanBlueprint, LeanArchitect)
 * dispatch over authenticated HTTP to `/api/v1/contracts/bridge/:bridgeName/:action`
 * so zero `server/src/` code enters the browser bundle.
 */

import { type ResultEnvelope, withEnvelope } from '../../../shared/contracts/result-envelope';
import { BridgeError } from '../../../shared/errors/bridge-error';
import { StructuredLogger } from '../../../shared/logging/logger';
import { API_ENDPOINTS } from '../../../shared/config/api-endpoints';
import type { BlueprintEdge, BlueprintNode } from '../../../shared/types/blueprint';
import type {
  LeanArchitectExtractedItem,
  LeanArchitectExtractionResult,
  LeanBlueprintRenderOptions,
  LeanCertVerifyRequest,
  LeanCertVerifyResult,
  LatexEnvironment,
  NablaOperatorResult,
  PastaLeanProofAttempt,
  PastaLeanTranslation,
  PastaLeanTranslationRequest,
  ProvepyRequest,
  ProvepyResult,
  SpanAlignmentLedger,
  SymPyTranslationResult,
  TwoFileWorkspaceResult,
} from '../../../shared/types/bridge-dtos';
import { authorizedFetch } from '../auth/api-client';

// 7. ProofReuseService
import { proofReuseService, type ProofReuseQuery, type ProofReuseResult } from '../proof/reuse/proof-reuse-service';

// 8. ProposalLoop
import { proposalLoop, type ProposalLoopResult, type ProposalLoopConfig } from '../proof/proposal-loop/proposal-loop';

// 9. TranslationFidelityGate
import { translationFidelityGate, type FidelityCheckRequest, type FidelityCheckResult } from '../translation/fidelity-gate';

// 10. LP2Adapter
import { lp2Adapter, type LP2TranslationResult } from '../translation/lp2-adapter';

// 11. MathesisProvider
import { mathesisProvider, type MathesisFormalizeRequest, type MathesisFormalizeResult } from '../formalization/mathesis-provider';

// 12. TreeThinkProvider
import { treeThinkProvider, type TreeSearchRequest, type TreeSearchResult } from '../proof/treethink/treethink-provider';

async function invokeRemoteBridgeEnvelope<T>(
  bridgeName: string,
  action: string,
  args: readonly unknown[],
  correlationId: string
): Promise<ResultEnvelope<T>> {
  try {
    const res = await authorizedFetch(API_ENDPOINTS.contracts.bridge(bridgeName, action), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Correlation-ID': correlationId,
      },
      body: JSON.stringify({ args, correlationId }),
    });
    const parsed = (await res.json()) as ResultEnvelope<T>;
    if (parsed && typeof parsed.ok === 'boolean' && typeof parsed.correlationId === 'string') {
      return parsed;
    }
    return withEnvelope(async () => {
      throw new BridgeError('INTERNAL_SERVER_ERROR', correlationId, {
        bridgeName,
        action,
        status: res.status,
      });
    }, correlationId);
  } catch (err: unknown) {
    return withEnvelope(async () => {
      if (err instanceof BridgeError) throw err;
      throw new BridgeError('BAD_GATEWAY', correlationId, {
        bridgeName,
        action,
        reason: err instanceof Error ? err.message : String(err),
      });
    }, correlationId);
  }
}

export interface BridgeEnvelopeAdapters {
  pastaLean: {
    translate(request: PastaLeanTranslationRequest, correlationId?: string): Promise<ResultEnvelope<PastaLeanTranslation>>;
    attemptProof(leanCode: string, theoremName: string, correlationId?: string): Promise<ResultEnvelope<PastaLeanProofAttempt>>;
    generateTwoFileBundle(request: PastaLeanTranslationRequest, correlationId?: string): Promise<ResultEnvelope<TwoFileWorkspaceResult>>;
  };
  leanCert: {
    verifyNumeric(request: LeanCertVerifyRequest, correlationId?: string): Promise<ResultEnvelope<LeanCertVerifyResult>>;
  };
  provepy: {
    verifyFunction(request: ProvepyRequest, correlationId?: string): Promise<ResultEnvelope<ProvepyResult>>;
  };
  span: {
    extractEnvironments(latexSource: string, correlationId?: string): Promise<ResultEnvelope<readonly LatexEnvironment[]>>;
    generateSpanLedger(
      paperName: string,
      environments: readonly LatexEnvironment[],
      formalizedDeclarations?: Readonly<Record<string, { fqn: string; hasSorry: boolean }>>,
      correlationId?: string
    ): Promise<ResultEnvelope<SpanAlignmentLedger>>;
    translateLatexToSympy(latex: string, correlationId?: string): Promise<ResultEnvelope<SymPyTranslationResult>>;
    parseNablaOperator(latex: string, coords?: readonly string[], correlationId?: string): Promise<ResultEnvelope<NablaOperatorResult>>;
  };
  leanBlueprint: {
    exportToLatexBlueprint(nodes: readonly BlueprintNode[], edges: readonly BlueprintEdge[], correlationId?: string): Promise<ResultEnvelope<string>>;
    renderGraph(
      dag: { readonly nodes: readonly BlueprintNode[]; readonly edges: readonly BlueprintEdge[] },
      options?: LeanBlueprintRenderOptions,
      correlationId?: string
    ): Promise<ResultEnvelope<string>>;
  };
  leanArchitect: {
    extractBlueprintFromLean(leanSource: string, filePath?: string, correlationId?: string): Promise<ResultEnvelope<LeanArchitectExtractionResult>>;
    syncWithBlueprintDag(
      existingDag: { readonly nodes: readonly BlueprintNode[]; readonly edges: readonly BlueprintEdge[] },
      extracted: readonly LeanArchitectExtractedItem[],
      correlationId?: string
    ): Promise<ResultEnvelope<{ nodes: readonly BlueprintNode[]; edges: readonly BlueprintEdge[] }>>;
  };
  proofReuse: {
    search(query: ProofReuseQuery, correlationId?: string): Promise<ResultEnvelope<readonly ProofReuseResult[]>>;
  };
  proposalLoop: {
    run(declarationId: string, goal: string, options?: { config?: Partial<ProposalLoopConfig>; toolchain?: string }, correlationId?: string): Promise<ResultEnvelope<ProposalLoopResult>>;
  };
  translationFidelity: {
    check(request: FidelityCheckRequest, correlationId?: string): Promise<ResultEnvelope<FidelityCheckResult>>;
  };
  lp2: {
    pyToLean(code: string, correlationId?: string): Promise<ResultEnvelope<LP2TranslationResult>>;
    leanToPy(code: string, correlationId?: string): Promise<ResultEnvelope<LP2TranslationResult>>;
  };
  mathesis: {
    formalize(req: MathesisFormalizeRequest, correlationId?: string): Promise<ResultEnvelope<MathesisFormalizeResult>>;
  };
  treeThink: {
    treeSearch(req: TreeSearchRequest, correlationId?: string): Promise<ResultEnvelope<TreeSearchResult>>;
  };
}

export const bridgeAdapters: BridgeEnvelopeAdapters = {
  pastaLean: {
    translate: async (request, correlationId = StructuredLogger.generateCorrelationId()) =>
      invokeRemoteBridgeEnvelope('pastaLean', 'translate', [request], correlationId),
    attemptProof: async (leanCode, theoremName, correlationId = StructuredLogger.generateCorrelationId()) =>
      invokeRemoteBridgeEnvelope('pastaLean', 'attemptProof', [leanCode, theoremName], correlationId),
    generateTwoFileBundle: async (request, correlationId = StructuredLogger.generateCorrelationId()) =>
      invokeRemoteBridgeEnvelope('pastaLean', 'generateTwoFileBundle', [request], correlationId),
  },
  leanCert: {
    verifyNumeric: async (request, correlationId = StructuredLogger.generateCorrelationId()) =>
      invokeRemoteBridgeEnvelope('leanCert', 'verifyNumeric', [request], correlationId),
  },
  provepy: {
    verifyFunction: async (request, correlationId = StructuredLogger.generateCorrelationId()) =>
      invokeRemoteBridgeEnvelope('provepy', 'verifyFunction', [request], correlationId),
  },
  span: {
    extractEnvironments: async (latexSource, correlationId = StructuredLogger.generateCorrelationId()) =>
      invokeRemoteBridgeEnvelope('span', 'extractEnvironments', [latexSource], correlationId),
    generateSpanLedger: async (
      paperName,
      environments,
      formalizedDeclarations,
      correlationId = StructuredLogger.generateCorrelationId()
    ) =>
      invokeRemoteBridgeEnvelope(
        'span',
        'generateSpanLedger',
        [paperName, environments, formalizedDeclarations],
        correlationId
      ),
    translateLatexToSympy: async (latex, correlationId = StructuredLogger.generateCorrelationId()) =>
      invokeRemoteBridgeEnvelope('span', 'translateLatexToSympy', [latex], correlationId),
    parseNablaOperator: async (latex, coords, correlationId = StructuredLogger.generateCorrelationId()) =>
      invokeRemoteBridgeEnvelope('span', 'parseNablaOperator', [latex, coords], correlationId),
  },
  leanBlueprint: {
    exportToLatexBlueprint: async (nodes, edges, correlationId = StructuredLogger.generateCorrelationId()) =>
      invokeRemoteBridgeEnvelope('leanBlueprint', 'exportToLatexBlueprint', [nodes, edges], correlationId),
    renderGraph: async (dag, options, correlationId = StructuredLogger.generateCorrelationId()) =>
      invokeRemoteBridgeEnvelope('leanBlueprint', 'renderGraph', [dag, options], correlationId),
  },
  leanArchitect: {
    extractBlueprintFromLean: async (leanSource, filePath, correlationId = StructuredLogger.generateCorrelationId()) =>
      invokeRemoteBridgeEnvelope('leanArchitect', 'extractBlueprintFromLean', [leanSource, filePath], correlationId),
    syncWithBlueprintDag: async (existingDag, extracted, correlationId = StructuredLogger.generateCorrelationId()) =>
      invokeRemoteBridgeEnvelope('leanArchitect', 'syncWithBlueprintDag', [existingDag, extracted], correlationId),
  },
  proofReuse: {
    search: async (query, correlationId = StructuredLogger.generateCorrelationId()) =>
      withEnvelope(() => proofReuseService.search(query), correlationId),
  },
  proposalLoop: {
    run: async (declarationId, goal, options, correlationId = StructuredLogger.generateCorrelationId()) =>
      withEnvelope(() => proposalLoop.run(declarationId, goal, options), correlationId),
  },
  translationFidelity: {
    check: async (request, correlationId = StructuredLogger.generateCorrelationId()) =>
      withEnvelope(() => translationFidelityGate.check(request), correlationId),
  },
  lp2: {
    pyToLean: async (code, correlationId = StructuredLogger.generateCorrelationId()) =>
      withEnvelope(() => lp2Adapter.pyToLean(code), correlationId),
    leanToPy: async (code, correlationId = StructuredLogger.generateCorrelationId()) =>
      withEnvelope(() => lp2Adapter.leanToPy(code), correlationId),
  },
  mathesis: {
    formalize: async (req, correlationId = StructuredLogger.generateCorrelationId()) =>
      withEnvelope(() => mathesisProvider.formalize(req), correlationId),
  },
  treeThink: {
    treeSearch: async (req, correlationId = StructuredLogger.generateCorrelationId()) =>
      withEnvelope(() => treeThinkProvider.treeSearch(req), correlationId),
  },
};

export const MIGRATED_BRIDGES = [
  'PastaLeanBridge',
  'LeanCertBridge',
  'ProvePyBridge',
  'SpanBridge',
  'LeanBlueprintClient',
  'LeanArchitectBridge',
  'ProofReuseService',
  'ProposalLoop',
  'TranslationFidelityGate',
  'LP2Adapter',
  'MathesisProvider',
  'TreeThinkProvider',
] as const;

export type MigratedBridgeName = (typeof MIGRATED_BRIDGES)[number];
