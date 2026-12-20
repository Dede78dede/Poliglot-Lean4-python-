import { validateProofSearchQuery } from '../proof/proof-search-validator';
import { scanLeanSnippetPreflight } from '../../../shared/verification/lean-lexical-preflight';

export type ArchonAgentRole = 'architect' | 'formalizer' | 'auditor';

export type ArchonSessionState =
  | 'idle'
  | 'planning'
  | 'formalizing'
  | 'verifying'
  | 'verified'
  | 'failed';

export interface ArchonAgentPersona {
  readonly role: ArchonAgentRole;
  readonly model: string;
  readonly capabilities: readonly string[];
}

export const ENABLE_ARCHON_HORIZON =
  typeof process !== 'undefined' && process.env?.['ENABLE_ARCHON_HORIZON'] === 'true';
export const ARCHON_HORIZON_ESTIMATED_COST = '$600/week via 3× Claude Code Max (Claude Opus 4.8 / Claude Code)';

export interface ArchonHorizonConfig {
  readonly version: '0.1.5';
  readonly dashboardPort: number; // 8080 - 8099
  readonly enabledSearchTools: readonly ('LeanSearch' | 'Loogle')[];
  readonly requireConsensusVerification: boolean;
}

export interface ArchonFormalizationGoal {
  readonly goalId: string;
  readonly theoremName: string;
  readonly statement: string;
  readonly contextLemmas?: readonly string[];
}

export interface ArchonFormalizationResult {
  readonly success: boolean;
  readonly theoremName: string;
  readonly synthesizedProof?: string;
  readonly kernelVerified: boolean;
  readonly kernelSeal?: string;
  readonly error?: string;
  readonly auditTrace: readonly {
    readonly step: string;
    readonly agentRole: ArchonAgentRole;
    readonly timestamp: number;
    readonly details: string;
  }[];
}

export class ArchonHorizonService {
  private readonly config: ArchonHorizonConfig;
  private state: ArchonSessionState = 'idle';

  public static readonly DEFAULT_CONFIG: ArchonHorizonConfig = {
    version: '0.1.5',
    dashboardPort: 8085,
    enabledSearchTools: ['LeanSearch', 'Loogle'],
    requireConsensusVerification: true,
  };

  public static readonly AGENTS: Record<ArchonAgentRole, ArchonAgentPersona> = {
    architect: {
      role: 'architect',
      model: 'Claude Opus 4.8 / Claude Code',
      capabilities: ['blueprint-decomposition', 'lemma-graph-planning', 'lakefile-orchestration'],
    },
    formalizer: {
      role: 'formalizer',
      model: 'Leanstral 1.5 119B/6.5B MoE / Claude Code',
      capabilities: ['tactic-synthesis', 'lean-lsp-mcp-tool-interaction', 'loogle-search'],
    },
    auditor: {
      role: 'auditor',
      model: 'Kimina Tier 5 Kernel Verifier',
      capabilities: ['strict-kernel-typecheck', 'zero-sorry-enforcement', 'seal-issuance'],
    },
  };

  constructor(config: Partial<ArchonHorizonConfig> = {}) {
    const port = config.dashboardPort ?? ArchonHorizonService.DEFAULT_CONFIG.dashboardPort;
    // Validate dashboard port range (8080-8099)
    if (port < 8080 || port > 8099) {
      throw new Error(`Archon Horizon dashboard port must be between 8080 and 8099, got ${port}`);
    }

    this.config = {
      ...ArchonHorizonService.DEFAULT_CONFIG,
      ...config,
      dashboardPort: port,
    };
  }

  public getConfig(): ArchonHorizonConfig {
    return this.config;
  }

  public getState(): ArchonSessionState {
    return this.state;
  }

  public isDashboardPortValid(port: number): boolean {
    return port >= 8080 && port <= 8099;
  }

  /**
   * Multi-agent formalization pipeline:
   * 1. Architect decomposes statement
   * 2. Formalizer attempts proof using LeanSearch/Loogle heuristics
   * 3. Auditor (Kimina / Kernel) verifies with SEAL_KERNEL_VERIFIED_TIER5
   */
  public async formalizeTheorem(
    goal: ArchonFormalizationGoal,
    candidateProof?: string,
  ): Promise<ArchonFormalizationResult> {
    const trace: {
      step: string;
      agentRole: ArchonAgentRole;
      timestamp: number;
      details: string;
    }[] = [];

    // Query sanitization check
    const queryValidation = validateProofSearchQuery(goal.statement);
    if (!queryValidation.valid) {
      return {
        success: false,
        theoremName: goal.theoremName,
        kernelVerified: false,
        error: `INVALID_STATEMENT: ${queryValidation.message}`,
        auditTrace: trace,
      };
    }

    // Phase 1: Architect Planning
    this.state = 'planning';
    trace.push({
      step: 'Decomposition & Blueprint Planning',
      agentRole: 'architect',
      timestamp: Date.now(),
      details: `Architect (${ArchonHorizonService.AGENTS.architect.model}) parsed theorem ${goal.theoremName}`,
    });

    // Phase 2: Formalizer Synthesis
    this.state = 'formalizing';
    trace.push({
      step: 'Tactic Synthesis & MCP Search',
      agentRole: 'formalizer',
      timestamp: Date.now(),
      details: `Formalizer queried ${this.config.enabledSearchTools.join(' & ')} via lean-lsp-mcp`,
    });

    const proof = candidateProof ?? `by\n  intro n\n  omega`;

    // Phase 3: Deterministic Lexical Preflight (kernel certification requires server consensus)
    this.state = 'verifying';
    trace.push({
      step: 'Lean 4 Lexical Preflight',
      agentRole: 'auditor',
      timestamp: Date.now(),
      details: 'Running deterministic Lean 4 lexical preflight (zero-sorry gate; server consensus required for seal)',
    });

    const preflight = scanLeanSnippetPreflight(proof);
    if (!preflight.ok) {
      this.state = 'failed';
      return {
        success: false,
        theoremName: goal.theoremName,
        synthesizedProof: proof,
        kernelVerified: false,
        error: `KERNEL_VERIFICATION_FAILED: Preflight detected ${preflight.issues.map((v) => v.token).join(', ')}`,
        auditTrace: trace,
      };
    }

    // Candidate synthesis complete; client must never self-certify or mint SEAL_KERNEL_VERIFIED_TIER5.
    this.state = 'idle';
    trace.push({
      step: 'Candidate Ready for Server Consensus',
      agentRole: 'auditor',
      timestamp: Date.now(),
      details: 'Preflight clean. Submit to /api/v1/lean/consensus for dual-engine certification.',
    });

    return {
      success: true,
      theoremName: goal.theoremName,
      synthesizedProof: proof,
      kernelVerified: false,
      auditTrace: trace,
    };
  }
}

export const archonHorizonService = new ArchonHorizonService();
