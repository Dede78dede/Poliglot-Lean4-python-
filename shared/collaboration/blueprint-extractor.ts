/**
 * Blueprint DAG Extractor (`shared/collaboration/blueprint-extractor.ts`)
 *
 * Parses Lean 4 and Python source files into declaration nodes, dependency edges,
 * topological layers, cycle diagnostics, and SHA-256 content hashes.
 *
 * Epistemic Invariant:
 * Static extraction NEVER mints `kernel_verified`, `empirically_validated`,
 * `kernelCertificate`, or `empiricalCertificate`. Only dual-engine kernel
 * consensus (via HybridAdjudicator) or executed witness runs may certify nodes.
 */

import type {
  BlueprintNode,
  BlueprintEdge,
  DeclarationKind,
  EdgeRole,
  VerificationStatus,
} from '../types/blueprint';
import { computeContentHash, compareCodeUnits } from '../crypto/sha256';
import { compileEscapedWordRegExp, escapeRegExp, safeCompileRegExp } from '../utils/safe-regexp';
import { scanLeanSnippetPreflight } from '../verification/lean-lexical-preflight';

export { computeContentHash };

export interface SourceFilePayload {
  readonly path: string;
  readonly content: string;
  readonly language?: 'lean4' | 'python';
}

export interface ExtractionResult {
  readonly nodes: readonly BlueprintNode[];
  readonly edges: readonly BlueprintEdge[];
  readonly layersCount: number;
  readonly acyclic: boolean;
  readonly cycles: readonly (readonly string[])[];
  readonly cycleEdges: readonly string[];
  readonly hybridComplexityScore: number;
}

export function extractLeanDeclarations(filePath: string, content: string): BlueprintNode[] {
  const nodes: BlueprintNode[] = [];
  const lines = content.split('\n');

  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const line = lines[lineIdx] ?? '';
    const trimmed = line.trimStart();

    const declRegex =
      /^(?:@\[[^\]]+\]\s*)?(?:(?:noncomputable|private|protected)\s+)?(theorem|lemma|def|axiom|inductive)\s+([A-Za-z0-9_.'’]+)/;
    if (declRegex.test(trimmed)) {
      const startLine = lineIdx + 1;
      const match = trimmed.match(declRegex);
      if (!match || !match[2]) continue;

      const kindRaw = match[1];
      const name = match[2];
      const kind: DeclarationKind =
        kindRaw === 'theorem'
          ? 'theorem'
          : kindRaw === 'lemma'
            ? 'lemma'
            : kindRaw === 'axiom'
              ? 'axiom'
              : kindRaw === 'inductive'
                ? 'inductive'
                : 'definition';

      let endLine = startLine;
      const declLines: string[] = [line];
      for (let lookahead = lineIdx + 1; lookahead < lines.length; lookahead++) {
        const nextLine = lines[lookahead] ?? '';
        if (
          !/^\s+/.test(nextLine) &&
          /^(?:@\[[^\]]+\]\s*)?(?:(?:noncomputable|private|protected)\s+)?(theorem|lemma|def|axiom|inductive)\s+/.test(
            nextLine,
          )
        ) {
          break;
        }
        declLines.push(nextLine);
        endLine = lookahead + 1;
        if (nextLine.trim() === '' && declLines.length > 2) {
          break;
        }
      }

      const declCode = declLines.join('\n');
      const signatureMatch = declCode.match(/^([\s\S]*?)(?::=|\bby\b|\n\s*:=)/);
      const signature = (signatureMatch?.[1] ?? declLines[0] ?? '').trim();

      // Use deterministic lexical preflight scanner instead of naive regex
      const preflight = scanLeanSnippetPreflight(declCode, filePath);
      const hasSorry = !preflight.ok;

      let status: VerificationStatus;
      const openGoals: string[] = [];

      if (kind === 'axiom') {
        status = 'assumption';
      } else if (hasSorry) {
        status = 'unproven';
        for (const issue of preflight.issues) {
          openGoals.push(
            `Unproven proof obligation in ${name} (contains ${issue.token} at line ${issue.line}, col ${issue.column})`,
          );
        }
      } else if (kind === 'definition' || kind === 'inductive') {
        status = 'parsed';
      } else {
        status = 'candidate';
      }

      let statement: string | undefined;
      const prevLine = lineIdx > 0 ? (lines[lineIdx - 1] ?? '') : '';
      if (lineIdx > 0 && (prevLine.trim().endsWith('/-') || prevLine.trim().startsWith('--'))) {
        statement = prevLine.replace(/^[-\s/]+/, '').trim();
      }

      const contentHash = computeContentHash(declCode);

      nodes.push({
        id: name,
        name: name.split('.').pop() || name,
        kind,
        language: 'lean4',
        filePath,
        lineRange: { start: startLine, end: endLine },
        signature,
        ...(statement !== undefined ? { statement } : {}),
        status,
        code: declCode,
        contentHash,
        ...(openGoals.length > 0 ? { openGoals } : {}),
        complexityWeight: Math.min(10, Math.max(1, Math.round(declLines.length / 3) + (hasSorry ? 3 : 0))),
        layer: 0,
      });
    }
  }

  return nodes;
}

export function extractPythonWitnesses(filePath: string, content: string): BlueprintNode[] {
  const nodes: BlueprintNode[] = [];
  const lines = content.split('\n');

  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const line = lines[lineIdx] ?? '';
    if (/^\s+/.test(line)) continue;
    const trimmed = line.trimStart();

    const match = trimmed.match(/^def\s+([A-Za-z0-9_]+)\s*\(([^)]*)\)(?:\s*->\s*[^:]+)?:/);
    if (match && match[1]) {
      const funcName = match[1];
      const startLine = lineIdx + 1;
      let endLine = startLine;
      const funcLines: string[] = [line];

      for (let lookahead = lineIdx + 1; lookahead < lines.length; lookahead++) {
        const nextLine = lines[lookahead] ?? '';
        const nextTrimmed = nextLine.trimStart();
        if (lookahead > lineIdx + 1 && nextTrimmed.length > 0 && !/^\s+/.test(nextLine)) {
          break;
        }
        funcLines.push(nextLine);
        endLine = lookahead + 1;
      }

      const funcCode = funcLines.join('\n');
      const isPrefixedWitness = /^(test_|verify_|witness_|check_)/.test(funcName);
      const hasInlineAssert = /\bassert\b/.test(funcCode);
      const fileAssertRegex = safeCompileRegExp(`\\bassert\\b[^\\n]*\\b${escapeRegExp(funcName)}\\b`);
      const hasFileAssert = fileAssertRegex.ok && fileAssertRegex.regex.test(content);

      if (!isPrefixedWitness && !hasInlineAssert && !hasFileAssert) {
        continue;
      }

      const contentHash = computeContentHash(funcCode);
      const witnessTargetMatch = funcCode.match(/(?:witness\s+for|targets?|validates?):\s*([A-Za-z0-9_.]+)/i);
      const targetStatement = witnessTargetMatch?.[1]
        ? `Validates invariant for ${witnessTargetMatch[1]}`
        : hasFileAssert || hasInlineAssert
          ? `Candidate Python witness (${funcName})`
          : 'Empirical Python test harness candidate';

      nodes.push({
        id: funcName,
        name: funcName.startsWith('check_') ? funcName : funcName.replace(/^(test_|verify_|witness_)/, ''),
        kind: 'python_witness',
        language: 'python',
        filePath,
        lineRange: { start: startLine, end: endLine },
        signature: `def ${funcName}(${match[2] ?? ''}):`,
        statement: targetStatement,
        status: 'candidate',
        code: funcCode,
        contentHash,
        complexityWeight: 2,
        layer: 0,
      });
    }
  }

  return nodes;
}

export function deriveBlueprintEdges(nodes: readonly BlueprintNode[]): BlueprintEdge[] {
  const edges: BlueprintEdge[] = [];
  const nodeMap = new Map<string, BlueprintNode>(nodes.map((n) => [n.id, n]));

  for (const node of nodes) {
    if (node.language === 'python') {
      const match = node.code.match(/(?:witness\s+for|targets?|validates?):\s*([A-Za-z0-9_.]+)/i);
      const targetId = match?.[1];
      if (targetId && nodeMap.has(targetId)) {
        edges.push({
          id: `${node.id}->${targetId}:witness_dependency`,
          from: node.id,
          to: targetId,
          role: 'witness_dependency',
          description: `Python test witness candidate references ${targetId}`,
        });
      }
    } else {
      for (const other of nodes) {
        if (other.id === node.id || other.language === 'python') continue;

        const compiled = compileEscapedWordRegExp(other.name);

        if (compiled.ok && compiled.regex.test(node.code)) {
          let role: EdgeRole = 'theorem_dependency';
          if (other.kind === 'definition' || other.kind === 'inductive') {
            role = node.signature.includes(other.name) ? 'type_dependency' : 'value_dependency';
          } else if (other.kind === 'axiom') {
            role = 'type_dependency';
          } else if (node.name.includes('spec') || node.name.includes('inst')) {
            role = 'specializes';
          }

          edges.push({
            id: `${other.id}->${node.id}:${role}`,
            from: other.id,
            to: node.id,
            role,
            description: `${node.name} relies on ${other.name} (${role})`,
          });
        }
      }
    }
  }

  const seen = new Set<string>();
  const uniqueEdges: BlueprintEdge[] = [];
  for (const edge of edges) {
    if (!seen.has(edge.id)) {
      seen.add(edge.id);
      uniqueEdges.push(edge);
    }
  }

  return uniqueEdges;
}

function detectDirectedCycles(
  nodes: readonly BlueprintNode[],
  edges: readonly BlueprintEdge[],
): { readonly cycles: readonly (readonly string[])[]; readonly cycleEdges: readonly string[] } {
  const adjacency = new Map<string, BlueprintEdge[]>();
  for (const node of nodes) {
    adjacency.set(node.id, []);
  }
  for (const edge of edges) {
    const list = adjacency.get(edge.from);
    if (list && adjacency.has(edge.to)) {
      list.push(edge);
    }
  }

  const state = new Map<string, 0 | 1 | 2>();
  const stack: string[] = [];
  const cycles: string[][] = [];
  const seenCycleSigs = new Set<string>();
  const cycleEdgeSet = new Set<string>();

  function dfs(u: string): void {
    state.set(u, 1);
    stack.push(u);

    for (const edge of adjacency.get(u) ?? []) {
      const v = edge.to;
      const vState = state.get(v) ?? 0;
      if (vState === 0) {
        dfs(v);
      } else if (vState === 1) {
        const startIdx = stack.indexOf(v);
        const cycle = [...stack.slice(startIdx), v];
        const canonicalSig = [...cycle.slice(0, -1)].sort(compareCodeUnits).join('->');
        if (!seenCycleSigs.has(canonicalSig)) {
          seenCycleSigs.add(canonicalSig);
          cycles.push(cycle);
        }
        cycleEdgeSet.add(edge.id);
      }
    }

    stack.pop();
    state.set(u, 2);
  }

  const sortedNodeIds = nodes.map((n) => n.id).sort(compareCodeUnits);
  for (const id of sortedNodeIds) {
    if ((state.get(id) ?? 0) === 0) {
      dfs(id);
    }
  }

  return {
    cycles,
    cycleEdges: Array.from(cycleEdgeSet).sort(compareCodeUnits),
  };
}

export function assignTopologicalLayers(
  nodes: readonly BlueprintNode[],
  edges: readonly BlueprintEdge[],
): {
  readonly nodes: readonly BlueprintNode[];
  readonly acyclic: boolean;
  readonly maxLayer: number;
  readonly cycles: readonly (readonly string[])[];
  readonly cycleEdges: readonly string[];
} {
  const inDegree = new Map<string, number>();
  const adjacency = new Map<string, string[]>();

  for (const node of nodes) {
    inDegree.set(node.id, 0);
    adjacency.set(node.id, []);
  }

  for (const edge of edges) {
    const adjList = adjacency.get(edge.from);
    if (inDegree.has(edge.to) && adjList) {
      inDegree.set(edge.to, (inDegree.get(edge.to) || 0) + 1);
      adjList.push(edge.to);
    }
  }

  const queue: Array<{ id: string; layer: number }> = [];
  for (const [id, deg] of inDegree.entries()) {
    if (deg === 0) {
      queue.push({ id, layer: 0 });
    }
  }

  const assignedLayers = new Map<string, number>();
  let visitedCount = 0;
  let maxLayer = 0;

  while (queue.length > 0) {
    const current = queue.shift();
    if (!current) break;
    const { id, layer } = current;
    visitedCount++;
    const currentMax = assignedLayers.get(id) || 0;
    const finalLayer = Math.max(currentMax, layer);
    assignedLayers.set(id, finalLayer);
    if (finalLayer > maxLayer) maxLayer = finalLayer;

    for (const neighbor of adjacency.get(id) || []) {
      const remainingDeg = (inDegree.get(neighbor) || 1) - 1;
      inDegree.set(neighbor, remainingDeg);
      const neighborLayer = Math.max(assignedLayers.get(neighbor) || 0, finalLayer + 1);
      assignedLayers.set(neighbor, neighborLayer);

      if (remainingDeg === 0) {
        queue.push({ id: neighbor, layer: neighborLayer });
      }
    }
  }

  const acyclic = visitedCount === nodes.length;
  const cycleDiag = acyclic ? { cycles: [], cycleEdges: [] } : detectDirectedCycles(nodes, edges);

  const updatedNodes = nodes.map((node) => ({
    ...node,
    layer: assignedLayers.get(node.id) ?? (node.kind === 'axiom' || node.kind === 'definition' ? 0 : 1),
  }));

  return {
    nodes: updatedNodes,
    acyclic,
    maxLayer,
    cycles: cycleDiag.cycles,
    cycleEdges: cycleDiag.cycleEdges,
  };
}

export function extractBlueprintDAG(files: readonly SourceFilePayload[]): ExtractionResult {
  const allNodes: BlueprintNode[] = [];

  for (const file of files) {
    if (file.path.endsWith('.lean') || file.language === 'lean4') {
      allNodes.push(...extractLeanDeclarations(file.path, file.content));
    } else if (file.path.endsWith('.py') || file.language === 'python') {
      allNodes.push(...extractPythonWitnesses(file.path, file.content));
    }
  }

  const edges = deriveBlueprintEdges(allNodes);
  const { nodes: layeredNodes, acyclic, maxLayer, cycles, cycleEdges } = assignTopologicalLayers(allNodes, edges);

  const verifiedCount = layeredNodes.filter(
    (n) => n.status === 'kernel_verified' || n.status === 'empirically_validated',
  ).length;
  const totalCount = layeredNodes.length || 1;
  const ratio = verifiedCount / totalCount;
  const hybridComplexityScore = Math.round((ratio * 60 + maxLayer * 10 + edges.length * 2) * 10) / 10;

  return {
    nodes: layeredNodes,
    edges,
    layersCount: maxLayer + 1,
    acyclic,
    cycles,
    cycleEdges,
    hybridComplexityScore,
  };
}
