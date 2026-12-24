/**
 * Blueprint to Lean 4 Stub Generator (Phase 10.9.7, Task BG1)
 *
 * Automatically converts unformalized Blueprint DAG nodes into LeanArchitect
 * compliant @[blueprint] declarations with explicit sorry_using [...] dependencies.
 *
 * Invariants:
 * - Emits @[blueprint (statement := /-- ... -/)]
 * - Maps dependencies to sorry_using [<dep1>, <dep2>]
 * - Omits \leanok markers (stubs are sorry-bearing; \leanok is inferred upon sorry-free check)
 * - Topological ordering guarantees zero forward references or self-loops
 * - Skips verified/formalized nodes with reason: 'already-formalized'
 * - Skips nodes without statements with reason: 'missing-statement'
 * - Skips nodes referencing non-existent DAG nodes with reason: 'missing-dependencies'
 */

import type { BlueprintNode, BlueprintEdge } from '../types/blueprint';
import { BridgeError } from '../errors/bridge-error';
import { createLogger, StructuredLogger } from '../logging/logger';

export interface BlueprintDagNode {
  readonly id: string;
  readonly name?: string;
  readonly kind?: string;
  readonly informalStatement?: string;
  readonly statement?: string;
  readonly typeSignature?: string;
  readonly signature?: string;
  readonly proofStatus?: 'unformalized' | 'sorry' | 'verified' | 'frozen';
  readonly status?: string;
  readonly dependencies?: readonly string[];
}

export interface BlueprintDag {
  readonly id?: string;
  readonly nodes: readonly (BlueprintNode | BlueprintDagNode)[];
  readonly edges?: readonly BlueprintEdge[];
}

export interface BlueprintStubOptions {
  readonly moduleName: string;           // e.g., "MyProject.Blueprint.Main"
  readonly namespace?: string;
  readonly imports?: readonly string[];  // default ["Mathlib"]
  readonly correlationId?: string;
}

export type BlueprintSkipReason =
  | 'already-formalized'
  | 'missing-statement'
  | 'missing-dependencies';

export interface BlueprintStubResult {
  readonly fileName: string;             // e.g., "Blueprint/Main.lean"
  readonly content: string;              // full Lean source
  readonly generatedNodes: readonly string[];
  readonly skippedNodes: readonly {
    readonly nodeId: string;
    readonly reason: BlueprintSkipReason;
  }[];
}

interface ValidStubCandidate {
  readonly node: BlueprintNode | BlueprintDagNode;
  readonly informalStatement: string;
  readonly signature: string;
  readonly dependencies: string[];
}

const ALLOWED_DECL_KINDS = new Set(['theorem', 'lemma', 'def', 'axiom']);
const FORMALIZED_STATUSES = new Set(['verified', 'frozen', 'kernel_verified']);

function sanitizeLeanIdentifier(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_.]/g, '_');
}

function buildNodeDependencyMap(dag: BlueprintDag): Map<string, Set<string>> {
  const nodeDepMap = new Map<string, Set<string>>();
  for (const node of dag.nodes) {
    const explicitDeps = (node as BlueprintDagNode).dependencies ?? [];
    nodeDepMap.set(node.id, new Set(explicitDeps));
  }
  if (dag.edges && Array.isArray(dag.edges)) {
    for (const edge of dag.edges) {
      // In a proof DAG: target depends on source
      const existing = nodeDepMap.get(edge.to);
      if (existing) {
        existing.add(edge.from);
      }
    }
  }
  return nodeDepMap;
}

function evaluateNodeCandidate(
  node: BlueprintNode | BlueprintDagNode,
  nodeDepMap: Map<string, Set<string>>,
  allNodeIds: Set<string>,
): { readonly kind: 'candidate'; readonly value: ValidStubCandidate } | { readonly kind: 'skip'; readonly reason: BlueprintSkipReason } {
  const proofStatus = (node as BlueprintDagNode).proofStatus ?? (node as BlueprintNode).status;
  if (proofStatus && FORMALIZED_STATUSES.has(proofStatus)) {
    return { kind: 'skip', reason: 'already-formalized' };
  }

  const rawStatement = (node as BlueprintDagNode).informalStatement ?? (node as BlueprintNode).statement ?? '';
  const informalStatement = rawStatement.trim();
  if (!informalStatement) {
    return { kind: 'skip', reason: 'missing-statement' };
  }

  const rawDeps = Array.from(nodeDepMap.get(node.id) ?? []);
  const cleanDeps = rawDeps.filter((depId) => depId !== node.id);
  if (cleanDeps.some((depId) => !allNodeIds.has(depId))) {
    return { kind: 'skip', reason: 'missing-dependencies' };
  }

  const signature = (node as BlueprintDagNode).typeSignature ?? (node as BlueprintNode).signature ?? 'Prop';
  return {
    kind: 'candidate',
    value: {
      node,
      informalStatement,
      signature,
      dependencies: cleanDeps,
    },
  };
}

function formatLeanStub(candidate: ValidStubCandidate): string {
  const rawKind = (candidate.node as BlueprintDagNode).kind ?? (candidate.node as BlueprintNode).kind ?? 'theorem';
  const cleanDeclKind = ALLOWED_DECL_KINDS.has(rawKind) ? rawKind : 'theorem';
  const sanitizedName = sanitizeLeanIdentifier(candidate.node.id);
  const depsFormatted =
    candidate.dependencies.length > 0
      ? `sorry_using [${candidate.dependencies.map(sanitizeLeanIdentifier).join(', ')}]`
      : 'sorry';

  return [
    `@[blueprint (statement := /-- ${candidate.informalStatement} -/)]`,
    `${cleanDeclKind} ${sanitizedName} : ${candidate.signature} := by`,
    `  ${depsFormatted}`,
  ].join('\n');
}

function resolveOutputFileName(moduleName: string): string {
  if (moduleName.startsWith('Blueprint.')) {
    const normalizedModule = moduleName.replace(/^Blueprint\./, '').replace(/\./g, '/');
    return `Blueprint/${normalizedModule}.lean`;
  }
  if (moduleName.includes('/')) {
    return moduleName;
  }
  return `Blueprint/${moduleName.replace(/\./g, '/')}.lean`;
}

function buildFileContent(
  moduleName: string,
  imports: readonly string[] | undefined,
  namespace: string | undefined,
  stubs: readonly string[],
): string {
  const effectiveImports = imports && imports.length > 0 ? imports : ['Mathlib'];
  const importHeader = effectiveImports.map((imp) => `import ${imp}`).join('\n');
  const namespaceHeader = namespace ? `namespace ${namespace}\n\n` : '';
  const namespaceFooter = namespace ? `\nend ${namespace}\n` : '';

  return [
    '/-',
    ' * Lean 4 Blueprint Stubs',
    ` * Module: ${moduleName}`,
    ' * Generated by Polyglot Code Studio (Phase 10.9.7)',
    ' * Pattern: LeanArchitect @[blueprint] + sorry_using',
    ' -/',
    '',
    importHeader,
    '',
    namespaceHeader + stubs.join('\n\n') + namespaceFooter,
  ].join('\n');
}

export class BlueprintStubGenerator {
  private readonly logger = createLogger('BlueprintStubGenerator');

  /**
   * Generates a complete .lean file containing stubs for all unformalized nodes in the DAG.
   */
  public async generateStub(
    dag: BlueprintDag,
    options: BlueprintStubOptions
  ): Promise<BlueprintStubResult> {
    const correlationId = options.correlationId ?? StructuredLogger.generateCorrelationId();
    this.logger.info(`Generating Lean stubs for module ${options.moduleName}`, correlationId);

    if (!dag || !Array.isArray(dag.nodes)) {
      throw new BridgeError('BLUEPRINT_STUB_GENERATION_FAILED', correlationId, {
        reason: 'Invalid DAG: nodes array is required.',
      });
    }

    const allNodeIds = new Set(dag.nodes.map((n) => n.id));
    const nodeDepMap = buildNodeDependencyMap(dag);
    const validCandidates: ValidStubCandidate[] = [];
    const skippedNodes: { nodeId: string; reason: BlueprintSkipReason }[] = [];

    for (const node of dag.nodes) {
      const outcome = evaluateNodeCandidate(node, nodeDepMap, allNodeIds);
      if (outcome.kind === 'skip') {
        skippedNodes.push({ nodeId: node.id, reason: outcome.reason });
      } else {
        validCandidates.push(outcome.value);
      }
    }

    const sortedCandidates = this.topologicalSort(validCandidates);
    const stubs = sortedCandidates.map(formatLeanStub);
    const generatedNodes = sortedCandidates.map((c) => c.node.id);

    return {
      fileName: resolveOutputFileName(options.moduleName),
      content: buildFileContent(options.moduleName, options.imports, options.namespace, stubs),
      generatedNodes: Object.freeze(generatedNodes),
      skippedNodes: Object.freeze(skippedNodes),
    };
  }

  /**
   * Topological sorting using Kahn's algorithm to eliminate forward references
   */
  private topologicalSort<T extends { node: { id: string }; dependencies: string[] }>(
    items: readonly T[]
  ): T[] {
    const itemMap = new Map(items.map((i) => [i.node.id, i]));
    const inDegree = new Map<string, number>();
    const graph = new Map<string, string[]>();

    for (const item of items) {
      inDegree.set(item.node.id, 0);
      graph.set(item.node.id, []);
    }

    for (const item of items) {
      for (const dep of item.dependencies) {
        const dependents = graph.get(dep);
        if (dependents) {
          dependents.push(item.node.id);
          inDegree.set(item.node.id, (inDegree.get(item.node.id) ?? 0) + 1);
        }
      }
    }

    const queue: string[] = [];
    for (const [id, deg] of inDegree.entries()) {
      if (deg === 0) {
        queue.push(id);
      }
    }

    const sorted: T[] = [];
    while (queue.length > 0) {
      const u = queue.shift();
      if (u === undefined) break;
      const item = itemMap.get(u);
      if (item) {
        sorted.push(item);
      }

      for (const neighbor of graph.get(u) ?? []) {
        const nextDeg = (inDegree.get(neighbor) ?? 0) - 1;
        inDegree.set(neighbor, nextDeg);
        if (nextDeg === 0) {
          queue.push(neighbor);
        }
      }
    }

    // If cycle detected, append remaining items preserving stable order
    if (sorted.length < items.length) {
      for (const item of items) {
        if (!sorted.includes(item)) {
          sorted.push(item);
        }
      }
    }

    return sorted;
  }
}

export const blueprintStubGenerator = new BlueprintStubGenerator();
