/**
 * Blueprint DAG Edge Derivation, Cycle Detection, and Topological Layering
 *
 * Extracted from shared/collaboration/blueprint-extractor.ts to separate
 * graph analysis algorithms from Lean/Python lexical extraction.
 */

import type { BlueprintNode, BlueprintEdge, EdgeRole } from '../types/blueprint';
import { compareCodeUnits } from '../crypto/sha256';
import { compileEscapedWordRegExp } from '../utils/safe-regexp';

const WITNESS_TARGET_RE = /(?:witness\s+for|targets?|validates?):\s*([A-Za-z0-9_.]+)/i;

function resolveLeanEdgeRole(node: BlueprintNode, other: BlueprintNode): EdgeRole {
  if (other.kind === 'definition' || other.kind === 'inductive') {
    return node.signature.includes(other.name) ? 'type_dependency' : 'value_dependency';
  }
  if (other.kind === 'axiom') return 'type_dependency';
  if (node.name.includes('spec') || node.name.includes('inst')) return 'specializes';
  return 'theorem_dependency';
}

function deduplicateEdges(edges: readonly BlueprintEdge[]): BlueprintEdge[] {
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

export function deriveBlueprintEdges(nodes: readonly BlueprintNode[]): BlueprintEdge[] {
  const edges: BlueprintEdge[] = [];
  const nodeMap = new Map<string, BlueprintNode>(nodes.map((n) => [n.id, n]));

  for (const node of nodes) {
    if (node.language === 'python') {
      const targetId = node.code.match(WITNESS_TARGET_RE)?.[1];
      if (targetId && nodeMap.has(targetId)) {
        edges.push({
          id: `${node.id}->${targetId}:witness_dependency`,
          from: node.id,
          to: targetId,
          role: 'witness_dependency',
          description: `Python test witness candidate references ${targetId}`,
        });
      }
      continue;
    }

    for (const other of nodes) {
      if (other.id === node.id || other.language === 'python') continue;
      const compiled = compileEscapedWordRegExp(other.name);
      if (!compiled.ok || !compiled.regex.test(node.code)) continue;
      const role = resolveLeanEdgeRole(node, other);
      edges.push({
        id: `${other.id}->${node.id}:${role}`,
        from: other.id,
        to: node.id,
        role,
        description: `${node.name} relies on ${other.name} (${role})`,
      });
    }
  }

  return deduplicateEdges(edges);
}

function detectDirectedCycles(
  nodes: readonly BlueprintNode[],
  edges: readonly BlueprintEdge[],
): { readonly cycles: readonly (readonly string[])[]; readonly cycleEdges: readonly string[] } {
  const adjacency = new Map<string, BlueprintEdge[]>();
  for (const node of nodes) adjacency.set(node.id, []);
  for (const edge of edges) {
    const list = adjacency.get(edge.from);
    if (list && adjacency.has(edge.to)) list.push(edge);
  }

  const state = new Map<string, 0 | 1 | 2>();
  const stack: string[] = [];
  const cycles: string[][] = [];
  const seenCycleSigs = new Set<string>();
  const cycleEdgeSet = new Set<string>();

  const dfs = (u: string): void => {
    state.set(u, 1);
    stack.push(u);
    for (const edge of adjacency.get(u) ?? []) {
      const v = edge.to;
      const vState = state.get(v) ?? 0;
      if (vState === 0) {
        dfs(v);
      } else if (vState === 1) {
        const cycle = [...stack.slice(stack.indexOf(v)), v];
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
  };

  for (const id of nodes.map((n) => n.id).sort(compareCodeUnits)) {
    if ((state.get(id) ?? 0) === 0) dfs(id);
  }

  return { cycles, cycleEdges: Array.from(cycleEdgeSet).sort(compareCodeUnits) };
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
    if (deg === 0) queue.push({ id, layer: 0 });
  }

  const assignedLayers = new Map<string, number>();
  let visitedCount = 0;
  let maxLayer = 0;

  while (queue.length > 0) {
    const current = queue.shift();
    if (!current) break;
    visitedCount++;
    const finalLayer = Math.max(assignedLayers.get(current.id) || 0, current.layer);
    assignedLayers.set(current.id, finalLayer);
    maxLayer = Math.max(maxLayer, finalLayer);

    for (const neighbor of adjacency.get(current.id) || []) {
      const remainingDeg = (inDegree.get(neighbor) || 1) - 1;
      inDegree.set(neighbor, remainingDeg);
      const neighborLayer = Math.max(assignedLayers.get(neighbor) || 0, finalLayer + 1);
      assignedLayers.set(neighbor, neighborLayer);
      if (remainingDeg === 0) queue.push({ id: neighbor, layer: neighborLayer });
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
