import assert from 'node:assert/strict';
import { femevEngine } from '../../src/services/femev/femev-engine';
import { defaultLeanLspClient } from '../../src/services/mcp/lean-lsp-client';
import { leanCertBridge } from '../../server/src/services/leancert/leancert-bridge';
import { leanArchitectBridge } from '../../server/src/services/blueprint/leanarchitect-bridge';
import type { BlueprintNode, BlueprintEdge } from '../../shared/types/blueprint';

export async function runSuite73(): Promise<void> {
  console.log('\n--- Test Suite 73: Cross-Layer Automation & Best Practices ---');

  const prevFetch = globalThis.fetch;
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    const reqBody = typeof init?.body === 'string' ? JSON.parse(init.body) : {};
    const res = await leanCertBridge.verifyNumeric(reqBody);
    return new Response(JSON.stringify(res), {
      status: res.outcome.kind === 'unavailable' ? 503 : 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof globalThis.fetch;

  try {
    // 73.1: LeanCert pre-check runs before FEMEV formalization for numeric claims
    const validCheck = await femevEngine.preCheckNumericClaim(
      'decl_sin_bound',
      'sin(x) < 1 for all x in [0, 2]'
    );
    assert.equal(validCheck.canPromote, true);
    assert.equal(validCheck.declaration.status, 'numerically_verified');
    assert.ok(validCheck.declaration.evidences.some((e) => e.kind === 'numeric-certificate'));

    const invalidCheck = await femevEngine.preCheckNumericClaim(
      'decl_sin_false',
      'sin(x) > 2 for all x in [0, 2]'
    );
    assert.equal(invalidCheck.canPromote, false);
    assert.equal(invalidCheck.declaration.status, 'rejected');
    console.log('  ✓ 73.1 LeanCert pre-check automatically gates FEMEV formalization on numerical claims');
  } finally {
    globalThis.fetch = prevFetch;
  }

  // 73.2: lean-lsp-mcp uses SemanticSearchProvider
  const mcpSearchRes = await defaultLeanLspClient.callTool({
    toolName: 'lean_leansearch',
    arguments: { query: 'Continuous' },
  });
  assert.equal(mcpSearchRes.success, true);
  const data = mcpSearchRes.data as { results?: readonly unknown[]; provider?: string };
  assert.ok(Array.isArray(data.results));
  assert.equal(data.provider, 'lean-finder');
  console.log('  ✓ 73.2 lean-lsp-mcp queries the unified SemanticSearchProvider registry with provider provenance');

  // 73.3: LeanArchitect sync adds nodes to the Blueprint DAG
  const initialNodes: readonly BlueprintNode[] = [
    {
      id: 'ExistingNode',
      name: 'ExistingNode',
      kind: 'definition',
      language: 'lean4',
      filePath: 'Mathlib/Core.lean',
      lineRange: { start: 1, end: 3 },
      signature: 'def ExistingNode : Nat := 0',
      status: 'kernel_verified',
      code: 'def ExistingNode : Nat := 0',
      contentHash: 'hash-0',
      complexityWeight: 1,
      layer: 0,
    },
  ];
  const initialEdges: readonly BlueprintEdge[] = [];

  const extractedNewItems = [
    {
      id: 'DiscoveredTheorem',
      name: 'DiscoveredTheorem',
      kind: 'theorem' as const,
      statement: 'theorem DiscoveredTheorem : ExistingNode = 0',
      dependencies: ['ExistingNode'],
      filePath: 'Mathlib/Theorem.lean',
      line: 25,
    },
  ];

  const updatedDag = leanArchitectBridge.syncWithBlueprintDag(
    { nodes: initialNodes, edges: initialEdges },
    extractedNewItems
  );

  assert.equal(updatedDag.nodes.length, 2);
  assert.ok(updatedDag.nodes.some((n) => n.id === 'DiscoveredTheorem'));
  assert.equal(updatedDag.edges.length, 1);
  assert.equal(updatedDag.edges[0]!.from, 'ExistingNode');
  assert.equal(updatedDag.edges[0]!.to, 'DiscoveredTheorem');
  console.log('  ✓ 73.3 LeanArchitect automatically inserts newly extracted @[blueprint] nodes and dependencies into DAG');
}
