/**
 * Isomorphic Bridge Data Transfer Objects (DTOs)
 *
 * Shared pure-type contract module separating frontend browser clients
 * (`src/`) from Node-only bridge implementations (`server/src/services/`).
 */

import type { ProofOutcome } from './proof-outcome';
import type { BlueprintEdge, BlueprintNode, DeclarationKind } from './blueprint';

// LeanCert Bridge DTOs
export type LeanCertVerifyMethod = 'interval' | 'taylor-model' | 'solver';

export interface LeanCertVerifyRequest {
  readonly claim: string;
  readonly pythonCode?: string;
  readonly method: LeanCertVerifyMethod;
}

export interface LeanCertVerifyResult {
  readonly outcome: ProofOutcome;
  readonly certificate?: string;
  readonly certificateChecker: 'leancert';
  readonly bounds?: { readonly lower: number; readonly upper: number };
  readonly durationMs: number;
  readonly error?: string;
  readonly methodUsed: LeanCertVerifyMethod;
  readonly toolchain: string;
}

// Veriphy CAS DTOs
export interface VeriphyOracleResult {
  readonly ok: boolean;
  readonly goal: string;
  readonly synthesizedTacticBlock: string;
  readonly kernelVerified: boolean;
  readonly oracle: 'sagemath-10' | 'simulated-skeptical-oracle';
  readonly standardAxiomsOnly: boolean;
  readonly error?: string;
}

export interface VeriphyFactorResult {
  readonly ok: boolean;
  readonly polynomial: string;
  readonly factorization: string;
  readonly kernelVerified: boolean;
  readonly synthesizedProof: string;
  readonly error?: string;
}

export interface VeriphyCoeffResult {
  readonly ok: boolean;
  readonly polynomial: string;
  readonly degree: number;
  readonly coefficients: Record<number, number>;
  readonly kernelVerified: boolean;
  readonly synthesizedProof: string;
  readonly error?: string;
}

// PastaLean Bridge DTOs
export interface PastaLeanTranslationRequest {
  readonly pythonCode: string;
  readonly target: 'term' | 'command';
  readonly functionName?: string;
}

export interface PastaLeanTranslation {
  readonly provableFunction: string;
  readonly computableFunction: string;
  readonly hoareTheorem: string;
  readonly typeInference: Readonly<Record<string, string>>;
  readonly pyAnySlots: readonly string[];
  readonly rawLeanOutput: string;
}

export interface PastaLeanProofAttempt {
  readonly proved: boolean;
  readonly proofTerm?: string;
  readonly goalState?: string;
  readonly tacticsUsed: readonly string[];
  readonly durationMs: number;
}

export interface TwoFileWorkspaceResult {
  readonly generatedLeanPath: string;
  readonly generatedLeanCode: string;
  readonly proofsLeanPath: string;
  readonly proofsLeanCode: string;
  readonly fidelityVerified: boolean;
  readonly fidelityDiagnostic?: string;
  readonly outcome: ProofOutcome;
}

export interface PastaLeanBridgeConfig {
  readonly serverUrl?: string;
  readonly timeoutMs?: number;
  readonly defaultTarget?: 'term' | 'command';
}

// ProvePy Bridge DTOs
export interface ProvepyRequest {
  readonly pythonSource: string;
  readonly functionName: string;
}

export interface ProvepyResult {
  readonly outcome: ProofOutcome;
  readonly formalLeanCode: string;
  readonly functionName: string;
  readonly enabled: boolean;
  readonly isEducationalDemo: boolean;
  readonly error?: string;
}

// LaTeX Ingestion & Span Alignment DTOs
export interface LatexEnvironment {
  readonly kind: 'theorem' | 'lemma' | 'proposition' | 'corollary' | 'definition' | 'remark' | 'example';
  readonly label: string;
  readonly title?: string;
  readonly content: string;
  readonly startLine: number;
  readonly endLine: number;
}

export interface SpanLedgerEntry {
  readonly label: string;
  readonly leanDeclaration: string;
  readonly kind: string;
  readonly informalStatement: string;
  readonly status: 'unformalized' | 'drafted' | 'proved' | 'flagged';
  readonly proofHoles: number;
  readonly dependencies: readonly string[];
  readonly verifiedTier5: boolean;
}

export interface SpanAlignmentLedger {
  readonly paperName: string;
  readonly generatedAt: string;
  readonly filePath: string;
  readonly entries: readonly SpanLedgerEntry[];
  readonly totalTheorems: number;
  readonly formalizedCount: number;
  readonly provedCount: number;
  readonly formalizationCoveragePct: number;
}

export interface SymPyTranslationResult {
  readonly rawLatex: string;
  readonly sympyExpression: string;
  readonly pythonCode: string;
  readonly freeSymbols: readonly string[];
  readonly isEquation: boolean;
  readonly lhs?: string;
  readonly rhs?: string;
}

export interface NablaOperatorResult {
  readonly rawLatex: string;
  readonly operatorType: 'gradient' | 'divergence' | 'curl' | 'laplacian' | 'partial_derivative';
  readonly targetFunction: string;
  readonly coordinates: readonly string[];
  readonly symbolicForm: string;
  readonly pythonExecutable: string;
}

// LeanBlueprint & LeanArchitect DTOs
export interface LeanBlueprintRenderOptions {
  readonly title?: string;
  readonly theme?: 'dark' | 'light';
  readonly showLegend?: boolean;
}

export interface LeanArchitectExtractedItem {
  readonly id: string;
  readonly name: string;
  readonly kind: DeclarationKind;
  readonly statement: string;
  readonly dependencies: readonly string[];
  readonly filePath: string;
  readonly line: number;
}

export interface LeanArchitectExtractionResult {
  readonly items: readonly LeanArchitectExtractedItem[];
  readonly latexArtifactPath: string;
  readonly totalExtracted: number;
  readonly durationMs: number;
}

export interface BridgeDagPayload {
  readonly nodes: readonly BlueprintNode[];
  readonly edges: readonly BlueprintEdge[];
}
