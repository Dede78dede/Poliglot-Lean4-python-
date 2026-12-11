/**
 * Bridge Envelope Registry (Phase 13, Sprint 13.1 — Full 18/18 Coverage)
 *
 * Implements the Unified ResultEnvelope<T> layer across all 18 bridge services.
 * Ensures consistent serialization of successes, typed BridgeErrors,
 * and correlationId propagation.
 */

import { type ResultEnvelope, withEnvelope } from '../../../shared/contracts/result-envelope';
import { StructuredLogger } from '../../../shared/logging/logger';
import type { BlueprintEdge, BlueprintNode } from '../../../shared/types/blueprint';

// 1. PastaLeanBridge
import {
  pastaLeanBridge,
  type PastaLeanProofAttempt,
  type PastaLeanTranslation,
  type PastaLeanTranslationRequest,
  type TwoFileWorkspaceResult,
} from '../../../server/src/services/pastalean/pastalean-bridge';

// 2. LungoBridge
import {
  lungoBridge,
  type LungoBridgeIrOutput,
  type LungoCheckedClaim,
  type LungoCodegenRequest,
  type LungoCodegenResult,
  type LungoMultiTargetBundle,
} from '../../../server/src/services/lungo/lungo-bridge';

// 3. LeanFlowBridge
import {
  leanFlowBridge,
  type LeanFlowFormalizeRequest,
  type LeanFlowFormalizeResult,
  type LeanFlowProveRequest,
  type LeanFlowProveResult,
  type LeanFlowStatus,
} from '../../../server/src/services/leanflow/leanflow-bridge';

// 4. LeanCertBridge
import {
  leanCertBridge,
  type LeanCertVerifyRequest,
  type LeanCertVerifyResult,
} from '../../../server/src/services/leancert/leancert-bridge';

// 5. NumpySpecBridge
import {
  numpySpecBridge,
  type MatrixOperation,
  type MatrixVerificationResult,
} from '../../../server/src/services/numpyspec/numpyspec-bridge';

// 6. NerodiaBridge
import {
  nerodiaBridge,
  type NerodiaCompilationResult,
  type NerodiaModuleRequest,
} from '../../../server/src/services/nerodia/nerodia-bridge';

// 7. ProvePyBridge
import {
  provepyBridge,
  type ProvepyRequest,
  type ProvepyResult,
} from '../../../server/src/services/provepy/provepy-bridge';

// 8. FaithfulnessGate (LeanScreenBridge)
import {
  leanScreenBridge,
  type LeanScreenDeepResult,
  type LeanScreenFastResult,
  type LeanScreenPair,
} from '../../../server/src/services/leanscreen/leanscreen-bridge';

// 9. SpanBridge (LatexIngestionService)
import {
  latexIngestionService,
  type LatexEnvironment,
  type NablaOperatorResult,
  type SpanAlignmentLedger,
  type SymPyTranslationResult,
} from '../../../server/src/services/latex/latex-ingestion';

// 10. LeanBlueprintClient
import {
  leanBlueprintClient,
  type LeanBlueprintRenderOptions,
} from '../../../server/src/services/blueprint/leanblueprint-client';

// 11. LeanArchitectBridge
import {
  leanArchitectBridge,
  type LeanArchitectExtractedItem,
  type LeanArchitectExtractionResult,
} from '../../../server/src/services/blueprint/leanarchitect-bridge';

// 12. CramfBridge
import {
  cramfBridge,
  type CramfRetrievalResult,
} from '../../../server/src/services/cramf/cramf-bridge';

// 13. ProofReuseService
import { proofReuseService, type ProofReuseQuery, type ProofReuseResult } from '../proof/reuse/proof-reuse-service';

// 14. ProposalLoop
import { proposalLoop, type ProposalLoopResult, type ProposalLoopConfig } from '../proof/proposal-loop/proposal-loop';

// 15. TranslationFidelityGate
import { translationFidelityGate, type FidelityCheckRequest, type FidelityCheckResult } from '../translation/fidelity-gate';

// 16. LP2Adapter
import { lp2Adapter, type LP2TranslationResult } from '../translation/lp2-adapter';

// 17. MathesisProvider
import { mathesisProvider, type MathesisFormalizeRequest, type MathesisFormalizeResult } from '../formalization/mathesis-provider';

// 18. TreeThinkProvider
import { treeThinkProvider, type TreeSearchRequest, type TreeSearchResult } from '../proof/treethink/treethink-provider';

export interface BridgeEnvelopeAdapters {
  pastaLean: {
    translate(request: PastaLeanTranslationRequest, correlationId?: string): Promise<ResultEnvelope<PastaLeanTranslation>>;
    attemptProof(leanCode: string, theoremName: string, correlationId?: string): Promise<ResultEnvelope<PastaLeanProofAttempt>>;
    generateTwoFileBundle(request: PastaLeanTranslationRequest, correlationId?: string): Promise<ResultEnvelope<TwoFileWorkspaceResult>>;
  };
  lungo: {
    generateBridgeIr(leanCode: string, claimsToCarry?: readonly LungoCheckedClaim[], correlationId?: string): Promise<ResultEnvelope<LungoBridgeIrOutput>>;
    generateCode(request: LungoCodegenRequest, correlationId?: string): Promise<ResultEnvelope<LungoCodegenResult>>;
    exportMultiTargetBundle(request: LungoCodegenRequest, correlationId?: string): Promise<ResultEnvelope<LungoMultiTargetBundle>>;
  };
  leanFlow: {
    formalize(request: LeanFlowFormalizeRequest, correlationId?: string): Promise<ResultEnvelope<LeanFlowFormalizeResult>>;
    prove(request: LeanFlowProveRequest, correlationId?: string): Promise<ResultEnvelope<LeanFlowProveResult>>;
    getStatus(runId: string, correlationId?: string): Promise<ResultEnvelope<LeanFlowStatus>>;
  };
  leanCert: {
    verifyNumeric(request: LeanCertVerifyRequest, correlationId?: string): Promise<ResultEnvelope<LeanCertVerifyResult>>;
  };
  numpySpec: {
    checkMatrixOperation(op: MatrixOperation, correlationId?: string): Promise<ResultEnvelope<MatrixVerificationResult>>;
  };
  nerodia: {
    compileModule(request: NerodiaModuleRequest, currentToolchain?: string, correlationId?: string): Promise<ResultEnvelope<NerodiaCompilationResult>>;
  };
  provepy: {
    verifyFunction(request: ProvepyRequest, correlationId?: string): Promise<ResultEnvelope<ProvepyResult>>;
  };
  faithfulnessGate: {
    checkFast(pair: LeanScreenPair, correlationId?: string): Promise<ResultEnvelope<LeanScreenFastResult>>;
    checkDeep(pair: LeanScreenPair, budgetUsd?: number, correlationId?: string): Promise<ResultEnvelope<LeanScreenDeepResult>>;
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
  cramf: {
    augmentLeanFlow(conceptKeywords: string, correlationId?: string): Promise<ResultEnvelope<CramfRetrievalResult>>;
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
      withEnvelope(() => pastaLeanBridge.translate(request), correlationId),
    attemptProof: async (leanCode, theoremName, correlationId = StructuredLogger.generateCorrelationId()) =>
      withEnvelope(() => pastaLeanBridge.attemptProof(leanCode, theoremName), correlationId),
    generateTwoFileBundle: async (request, correlationId = StructuredLogger.generateCorrelationId()) =>
      withEnvelope(() => pastaLeanBridge.generateTwoFileBundle(request), correlationId),
  },
  lungo: {
    generateBridgeIr: async (leanCode, claimsToCarry, correlationId = StructuredLogger.generateCorrelationId()) =>
      withEnvelope(() => lungoBridge.generateBridgeIr(leanCode, claimsToCarry), correlationId),
    generateCode: async (request, correlationId = StructuredLogger.generateCorrelationId()) =>
      withEnvelope(() => lungoBridge.generateCode(request), correlationId),
    exportMultiTargetBundle: async (request, correlationId = StructuredLogger.generateCorrelationId()) =>
      withEnvelope(() => lungoBridge.exportMultiTargetBundle(request), correlationId),
  },
  leanFlow: {
    formalize: async (request, correlationId = StructuredLogger.generateCorrelationId()) =>
      withEnvelope(() => leanFlowBridge.formalize(request), correlationId),
    prove: async (request, correlationId = StructuredLogger.generateCorrelationId()) =>
      withEnvelope(() => leanFlowBridge.prove(request), correlationId),
    getStatus: async (runId, correlationId = StructuredLogger.generateCorrelationId()) =>
      withEnvelope(() => leanFlowBridge.getStatus(runId), correlationId),
  },
  leanCert: {
    verifyNumeric: async (request, correlationId = StructuredLogger.generateCorrelationId()) =>
      withEnvelope(() => leanCertBridge.verifyNumeric(request), correlationId),
  },
  numpySpec: {
    checkMatrixOperation: async (op, correlationId = StructuredLogger.generateCorrelationId()) =>
      withEnvelope(() => numpySpecBridge.checkMatrixOperation(op), correlationId),
  },
  nerodia: {
    compileModule: async (request, currentToolchain, correlationId = StructuredLogger.generateCorrelationId()) =>
      withEnvelope(() => nerodiaBridge.compileModule(request, currentToolchain), correlationId),
  },
  provepy: {
    verifyFunction: async (request, correlationId = StructuredLogger.generateCorrelationId()) =>
      withEnvelope(() => provepyBridge.verifyFunction(request), correlationId),
  },
  faithfulnessGate: {
    checkFast: async (pair, correlationId = StructuredLogger.generateCorrelationId()) =>
      withEnvelope(() => leanScreenBridge.checkFast(pair), correlationId),
    checkDeep: async (pair, budgetUsd, correlationId = StructuredLogger.generateCorrelationId()) =>
      withEnvelope(() => leanScreenBridge.checkDeep(pair, budgetUsd), correlationId),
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
  cramf: {
    augmentLeanFlow: async (conceptKeywords, correlationId = StructuredLogger.generateCorrelationId()) =>
      withEnvelope(() => cramfBridge.augmentLeanFlow(conceptKeywords), correlationId),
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

/**
 * Static registry of all 18 bridge services migrated to ResultEnvelope<T>
 */
export const MIGRATED_BRIDGES = [
  'PastaLeanBridge',
  'LungoBridge',
  'LeanFlowBridge',
  'LeanCertBridge',
  'NumpySpecBridge',
  'NerodiaBridge',
  'ProvePyBridge',
  'FaithfulnessGate',
  'SpanBridge',
  'LeanBlueprintClient',
  'LeanArchitectBridge',
  'CramfBridge',
  'ProofReuseService',
  'ProposalLoop',
  'TranslationFidelityGate',
  'LP2Adapter',
  'MathesisProvider',
  'TreeThinkProvider',
] as const;

export type MigratedBridgeName = typeof MIGRATED_BRIDGES[number];
