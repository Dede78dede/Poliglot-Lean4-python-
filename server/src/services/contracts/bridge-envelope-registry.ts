/**
 * Server-Side Bridge Envelope Registry
 *
 * Hosts direct in-process ResultEnvelope<T> adapters for Node server routes
 * and backend/contract test suites so `src/` stays decoupled from `server/src/`.
 */

import { type ResultEnvelope, withEnvelope } from '../../../../shared/contracts/result-envelope';
import { BridgeError } from '../../../../shared/errors/bridge-error';
import { StructuredLogger } from '../../../../shared/logging/logger';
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
} from '../../../../shared/types/bridge-dtos';
import type { BlueprintEdge, BlueprintNode } from '../../../../shared/types/blueprint';

import { pastaLeanBridge } from '../pastalean/pastalean-bridge';
import { leanCertBridge } from '../leancert/leancert-bridge';
import { provepyBridge } from '../provepy/provepy-bridge';
import { latexIngestionService } from '../latex/latex-ingestion';
import { leanBlueprintClient } from '../blueprint/leanblueprint-client';
import { leanArchitectBridge } from '../blueprint/leanarchitect-bridge';

import { proofReuseService, type ProofReuseQuery, type ProofReuseResult } from '../../../../shared/proof/proof-reuse-service';
import { proposalLoop, type ProposalLoopConfig, type ProposalLoopResult } from '../../../../shared/proof/proposal-loop';
import { translationFidelityGate, type FidelityCheckRequest, type FidelityCheckResult } from '../../../../shared/translation/fidelity-gate';
import { lp2Adapter, type LP2TranslationResult } from '../../../../shared/translation/lp2-adapter';
import { mathesisProvider, type MathesisFormalizeRequest, type MathesisFormalizeResult } from '../../../../shared/formalization/mathesis-provider';
import { treeThinkProvider, type TreeSearchRequest, type TreeSearchResult } from '../../../../shared/proof/treethink-provider';

export interface ServerBridgeEnvelopeAdapters {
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

export const bridgeAdapters: ServerBridgeEnvelopeAdapters = {
  pastaLean: {
    translate: async (request, correlationId = StructuredLogger.generateCorrelationId()) =>
      withEnvelope(() => pastaLeanBridge.translate(request), correlationId),
    attemptProof: async (leanCode, theoremName, correlationId = StructuredLogger.generateCorrelationId()) =>
      withEnvelope(() => pastaLeanBridge.attemptProof(leanCode, theoremName), correlationId),
    generateTwoFileBundle: async (request, correlationId = StructuredLogger.generateCorrelationId()) =>
      withEnvelope(() => pastaLeanBridge.generateTwoFileBundle(request), correlationId),
  },
  leanCert: {
    verifyNumeric: async (request, correlationId = StructuredLogger.generateCorrelationId()) =>
      withEnvelope(() => leanCertBridge.verifyNumeric(request), correlationId),
  },
  provepy: {
    verifyFunction: async (request, correlationId = StructuredLogger.generateCorrelationId()) =>
      withEnvelope(() => provepyBridge.verifyFunction(request), correlationId),
  },
  span: {
    extractEnvironments: async (latexSource, correlationId = StructuredLogger.generateCorrelationId()) =>
      withEnvelope(async () => latexIngestionService.extractEnvironments(latexSource), correlationId),
    generateSpanLedger: async (
      paperName,
      environments,
      formalizedDeclarations,
      correlationId = StructuredLogger.generateCorrelationId()
    ) =>
      withEnvelope(
        async () => latexIngestionService.generateSpanLedger(paperName, environments, formalizedDeclarations),
        correlationId
      ),
    translateLatexToSympy: async (latex, correlationId = StructuredLogger.generateCorrelationId()) =>
      withEnvelope(async () => latexIngestionService.translateLatexToSympy(latex), correlationId),
    parseNablaOperator: async (latex, coords, correlationId = StructuredLogger.generateCorrelationId()) =>
      withEnvelope(async () => latexIngestionService.parseNablaOperator(latex, coords), correlationId),
  },
  leanBlueprint: {
    exportToLatexBlueprint: async (nodes, edges, correlationId = StructuredLogger.generateCorrelationId()) =>
      withEnvelope(async () => leanBlueprintClient.exportToLatexBlueprint(nodes, edges), correlationId),
    renderGraph: async (dag, options, correlationId = StructuredLogger.generateCorrelationId()) =>
      withEnvelope(() => leanBlueprintClient.renderGraph(dag, options), correlationId),
  },
  leanArchitect: {
    extractBlueprintFromLean: async (leanSource, filePath, correlationId = StructuredLogger.generateCorrelationId()) =>
      withEnvelope(() => leanArchitectBridge.extractBlueprintFromLean(leanSource, filePath), correlationId),
    syncWithBlueprintDag: async (existingDag, extracted, correlationId = StructuredLogger.generateCorrelationId()) =>
      withEnvelope(async () => leanArchitectBridge.syncWithBlueprintDag(existingDag, extracted), correlationId),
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

type ServerBridgeActionHandler = (
  args: readonly unknown[],
  correlationId: string,
) => Promise<ResultEnvelope<unknown>>;

const SERVER_BRIDGE_ACTION_HANDLERS: Readonly<Record<string, ServerBridgeActionHandler>> = {
  'pastaLean.translate': (args, correlationId) =>
    bridgeAdapters.pastaLean.translate(args[0] as PastaLeanTranslationRequest, correlationId),
  'pastaLean.attemptProof': (args, correlationId) =>
    bridgeAdapters.pastaLean.attemptProof(String(args[0] ?? ''), String(args[1] ?? ''), correlationId),
  'pastaLean.generateTwoFileBundle': (args, correlationId) =>
    bridgeAdapters.pastaLean.generateTwoFileBundle(args[0] as PastaLeanTranslationRequest, correlationId),
  'leanCert.verifyNumeric': (args, correlationId) =>
    bridgeAdapters.leanCert.verifyNumeric(args[0] as LeanCertVerifyRequest, correlationId),
  'provepy.verifyFunction': (args, correlationId) =>
    bridgeAdapters.provepy.verifyFunction(args[0] as ProvepyRequest, correlationId),
  'span.extractEnvironments': (args, correlationId) =>
    bridgeAdapters.span.extractEnvironments(String(args[0] ?? ''), correlationId),
  'span.generateSpanLedger': (args, correlationId) =>
    bridgeAdapters.span.generateSpanLedger(
      String(args[0] ?? ''),
      (args[1] ?? []) as readonly LatexEnvironment[],
      args[2] as Readonly<Record<string, { fqn: string; hasSorry: boolean }>> | undefined,
      correlationId,
    ),
  'span.translateLatexToSympy': (args, correlationId) =>
    bridgeAdapters.span.translateLatexToSympy(String(args[0] ?? ''), correlationId),
  'span.parseNablaOperator': (args, correlationId) =>
    bridgeAdapters.span.parseNablaOperator(
      String(args[0] ?? ''),
      args[1] as readonly string[] | undefined,
      correlationId,
    ),
  'leanBlueprint.exportToLatexBlueprint': (args, correlationId) =>
    bridgeAdapters.leanBlueprint.exportToLatexBlueprint(
      (args[0] ?? []) as readonly BlueprintNode[],
      (args[1] ?? []) as readonly BlueprintEdge[],
      correlationId,
    ),
  'leanBlueprint.renderGraph': (args, correlationId) =>
    bridgeAdapters.leanBlueprint.renderGraph(
      args[0] as { readonly nodes: readonly BlueprintNode[]; readonly edges: readonly BlueprintEdge[] },
      args[1] as LeanBlueprintRenderOptions | undefined,
      correlationId,
    ),
  'leanArchitect.extractBlueprintFromLean': (args, correlationId) =>
    bridgeAdapters.leanArchitect.extractBlueprintFromLean(
      String(args[0] ?? ''),
      typeof args[1] === 'string' ? args[1] : undefined,
      correlationId,
    ),
  'leanArchitect.syncWithBlueprintDag': (args, correlationId) =>
    bridgeAdapters.leanArchitect.syncWithBlueprintDag(
      args[0] as { readonly nodes: readonly BlueprintNode[]; readonly edges: readonly BlueprintEdge[] },
      (args[1] ?? []) as readonly LeanArchitectExtractedItem[],
      correlationId,
    ),
};

export async function dispatchServerBridgeAction(
  bridgeName: string,
  action: string,
  args: readonly unknown[],
  correlationId: string
): Promise<ResultEnvelope<unknown>> {
  const handler = SERVER_BRIDGE_ACTION_HANDLERS[`${bridgeName}.${action}`];
  if (handler) {
    return handler(args, correlationId);
  }
  return withEnvelope(async () => {
    throw new BridgeError('RESOURCE_NOT_FOUND', correlationId, {
      reason: `Unknown server bridge action: ${bridgeName}.${action}`,
    });
  }, correlationId);
}
