import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { structuralDiffEngine } from '../../src/services/diff/structural-diff';
import {
  ContextEngineService,
  CONTEXT_ENGINE_LANGUAGES,
  CONTEXT_ENGINE_PROVIDERS,
} from '../../src/services/editor/context-engine-service';
import { CrossArtifactSearchEngine } from '../../src/services/search/cross-artifact-search';
import {
  BrowserOpfsAdapter,
  MemoryOpfsAdapter,
  PYODIDE_VERSION,
  fetchPyodideAssetWithFallback,
  invalidatePyodideCache,
} from '../../src/workers/pyodide-opfs-cache';
import {
  extractBlueprintDAG,
  extractLeanDeclarations,
  extractPythonWitnesses,
  deriveBlueprintEdges,
  assignTopologicalLayers,
} from '../../src/services/collaboration/blueprint-extractor';
import { FemevEngine, FEMEV_PHASES } from '../../src/services/femev/femev-engine';
import {
  NvidiaNimProvider,
  GroqProvider,
  CerebrasProvider,
  GeminiProvider,
  OpenRouterProvider,
  MistralProvider,
} from '../../src/services/ai/providers/free-providers';
import { tokenBudgetManager } from '../../src/services/ai/token-budget-manager';
import { featureFlagRegistry } from '../../src/services/flags/feature-flag-registry';

describe('Wave 9A-extras: Diff, Context Engine, Search, Pyodide OPFS/Worker, Blueprint, FEMEV & Free Providers', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    featureFlagRegistry.resetToDefaults?.();
  });

  it('exercises StructuralDiffEngine across binder add/remove, signature drift, \\nby proofs, declaration add/remove', () => {
    const orig = [
      'theorem t1 (a : Nat) : a = a := by rfl',
      'lemma l1 (a : Nat) (b : Nat) : a + b = b + a',
      'by omega',
      'def d1 (x : Int) : Int := x + 1',
      'axiom a1 : True',
    ].join('\n');

    const mod = [
      'theorem t1 (a : Nat) (b : Nat) : a = a := by simp',
      'lemma l1 (a : Nat) : a = a := by rfl',
      'def d1 (x : Int) : Int := x + 2',
      'theorem t_new : 1 = 1 := by rfl',
    ].join('\n');

    const res = structuralDiffEngine.diff(orig, mod);
    expect(res.success).toBe(true);
    expect(res.hasSignatureChanges).toBe(true);
    expect(res.requiresReVerification).toBe(true);
    const types = res.items.map((i) => i.changeType);
    expect(types).toContain('binder_added');
    expect(types).toContain('binder_removed');
    expect(types).toContain('signature_modified');
    expect(types).toContain('proof_modified');
    expect(types).toContain('declaration_added');
    expect(types).toContain('declaration_removed');

    // No-colon declaration fallback
    const noAssign = structuralDiffEngine.parseDeclarations('axiom customAx : ∀ x : Nat, x = x');
    expect(noAssign[0]?.typeAnnotation).toContain('Nat');
  });

  it('exercises ContextEngineService enabled/disabled paths, completions, code lenses, and inlay hints', async () => {
    const svc = new ContextEngineService();
    expect(CONTEXT_ENGINE_LANGUAGES.length).toBeGreaterThan(50);
    expect(CONTEXT_ENGINE_PROVIDERS.length).toBeGreaterThan(10);

    // Fallback when flag disabled
    vi.spyOn(featureFlagRegistry, 'isEnabled').mockReturnValue(false);
    const disabledStatus = await svc.getEngineStatus();
    expect(disabledStatus.enabled).toBe(false);
    expect(disabledStatus.activeProvider).toBe('monaco-vfs-fallback');

    const pyFallback = await svc.getCompletions('def foo():', 'python');
    expect(pyFallback.some((c) => c.source === 'monaco-vfs-fallback')).toBe(true);
    const leanFallback = await svc.getCompletions('theorem a :', 'lean4');
    expect(leanFallback.some((c) => c.source === 'monaco-vfs-fallback')).toBe(true);
    const otherFallback = await svc.getCompletions('', 'rust');
    expect(otherFallback.length).toBe(0);

    // Enabled path
    vi.spyOn(featureFlagRegistry, 'isEnabled').mockReturnValue(true);
    const enabledStatus = await svc.getEngineStatus();
    expect(enabledStatus.enabled).toBe(true);
    expect(enabledStatus.activeProvider).toBe('enjoys-context-engine');

    const enabledComp = await svc.getCompletions('theorem x', 'lean4', 'copilot');
    expect(enabledComp.length).toBe(2);
    const unknownProv = await svc.getCompletions('', 'unknownlang', 'unknownprov');
    expect(unknownProv[1]?.detail).toContain('monaco-vfs');

    // Code lenses & inlay hints
    expect(svc.generateLeanCodeLenses('')).toEqual([]);
    const lenses = svc.generateLeanCodeLenses('theorem foo : True := by\n  sorry');
    expect(lenses.length).toBe(6);

    expect(svc.generateInlayHints('', 'python')).toEqual([]);
    const pyHints = svc.generateInlayHints('for i in range(10):\n  pass', 'python');
    expect(pyHints[0]?.label).toBe('stop: ');
    const leanHints = svc.generateInlayHints('def myVal := 42', 'lean4');
    expect(leanHints[0]?.label).toBe(': Nat');
  });

  it('exercises CrossArtifactSearchEngine batch indexing, discard-on-replace, snippets, filtering, and export', () => {
    const engine = new CrossArtifactSearchEngine();
    engine.indexDocument({
      id: 'd1',
      corpus: 'files',
      title: 'Main Theorem',
      content: 'This is a long formal theorem proof using omega tactic in Lean 4 verification pipeline.',
      path: 'Main.lean',
    });
    engine.indexDocument({
      id: 'd1',
      corpus: 'files',
      title: 'Main Theorem Updated',
      content: 'Short content',
      path: 'Main.lean',
    });

    engine.indexBatch([
      {
        id: 'd1',
        corpus: 'files',
        title: 'Main Theorem Updated',
        content: 'Updated batch content for omega tactic and FormalProof checks.',
        path: 'Main.lean',
      },
      {
        id: 'd2',
        corpus: 'evidence',
        title: 'Proof Certificate',
        content: 'A'.repeat(200) + ' targetword ' + 'B'.repeat(200),
      },
    ]);

    expect(engine.getDocumentCount()).toBe(2);
    expect(engine.generateSnippet('', 'omega')).toEqual({ snippet: '', highlights: [] });
    const noMatch = engine.generateSnippet('hello world', 'missingtoken', 5);
    expect(noMatch.snippet).toBe('hello...');
    const midMatch = engine.generateSnippet('A'.repeat(100) + ' targetword ' + 'B'.repeat(100), 'targetword', 40);
    expect(midMatch.snippet.startsWith('...')).toBe(true);
    expect(midMatch.highlights.length).toBe(1);

    const hits = engine.search('targetword', { corpora: ['evidence'], limit: 5, fuzzy: 0, prefix: false });
    expect(hits.length).toBe(1);
    const exported = JSON.parse(engine.exportIndex());
    expect(exported.docCount).toBe(2);
    engine.clear();
    expect(engine.getDocumentCount()).toBe(0);
  });

  it('exercises MemoryOpfsAdapter, BrowserOpfsAdapter, and fetchPyodideAssetWithFallback (OPFS, Cache API, CDN, error)', async () => {
    const mem = new MemoryOpfsAdapter();
    expect(await mem.readFile('a.wasm', '1.0')).toBeNull();
    await mem.writeFile('a.wasm', new Uint8Array([1, 2, 3]), PYODIDE_VERSION);

    // 1. Hit OPFS
    const opfsHit = await fetchPyodideAssetWithFallback('a.wasm', 'https://example.com/a.wasm', PYODIDE_VERSION, mem);
    expect(opfsHit.source).toBe('opfs');

    // 2. Hit Cache API
    const mockCachePut = vi.fn(async () => {});
    const mockCacheMatch = vi.fn(async () => new Response(new Uint8Array([9, 8]), { status: 200 }));
    vi.stubGlobal('caches', {
      open: vi.fn(async () => ({ match: mockCacheMatch, put: mockCachePut })),
      delete: vi.fn(async () => true),
    });

    const cacheHit = await fetchPyodideAssetWithFallback('b.wasm', 'https://example.com/b.wasm', PYODIDE_VERSION, mem);
    expect(cacheHit.source).toBe('cache-api');

    // 3. Miss OPFS + Cache API -> CDN fetch -> populates OPFS + Cache API
    mockCacheMatch.mockResolvedValueOnce(undefined as any);
    const okFetch = vi.fn(async () => new Response(new Uint8Array([4, 5]), { status: 200 }));
    const cdnHit = await fetchPyodideAssetWithFallback(
      'c.wasm',
      'https://example.com/c.wasm',
      PYODIDE_VERSION,
      mem,
      okFetch as unknown as typeof fetch,
    );
    expect(cdnHit.source).toBe('cdn');
    expect(mockCachePut).toHaveBeenCalled();

    // 4. Failed CDN fetch throws
    mockCacheMatch.mockResolvedValueOnce(undefined as any);
    const failFetch = vi.fn(async () => new Response('Not Found', { status: 404 }));
    await expect(
      fetchPyodideAssetWithFallback(
        'missing.wasm',
        'https://example.com/missing.wasm',
        PYODIDE_VERSION,
        mem,
        failFetch as unknown as typeof fetch,
      ),
    ).rejects.toThrow(/HTTP 404/);

    // 5. Invalidate cache (both matching & non-matching)
    await invalidatePyodideCache(PYODIDE_VERSION, mem);
    await mem.invalidateVersion('other-v');
    mem.clear();

    // 6. BrowserOpfsAdapter with mocked navigator.storage.getDirectory
    const written: Uint8Array[] = [];
    const mockDir = {
      getFileHandle: vi.fn(async (_name: string, opts?: { create?: boolean }) => ({
        getFile: async () => ({ arrayBuffer: async () => new Uint8Array([7, 7]).buffer }),
        createWritable: async () => ({
          write: async (d: Uint8Array) => { written.push(d); },
          close: async () => {},
        }),
      })),
    };
    const removeEntry = vi.fn(async () => {});
    vi.stubGlobal('navigator', {
      storage: {
        getDirectory: vi.fn(async () => ({
          getDirectoryHandle: vi.fn(async () => mockDir),
          removeEntry,
        })),
      },
    });
    const browserAdapter = new BrowserOpfsAdapter();
    expect(await browserAdapter.readFile('x.wasm', '1.0')).toEqual(new Uint8Array([7, 7]));
    await browserAdapter.writeFile('x.wasm', new Uint8Array([3]), '1.0');
    expect(written.length).toBe(1);
    await browserAdapter.invalidateVersion('1.0');
    expect(removeEntry).toHaveBeenCalled();

    // BrowserOpfsAdapter fallback when getDirectory throws
    vi.stubGlobal('navigator', {
      storage: {
        getDirectory: vi.fn(async () => {
          throw new Error('denied');
        }),
      },
    });
    expect(await browserAdapter.readFile('x.wasm', '1.0')).toBeNull();
    await browserAdapter.writeFile('x.wasm', new Uint8Array([1]), '1.0');
    await browserAdapter.invalidateVersion('1.0');
  });

  it('exercises pyodide.worker message handlers with stubbed worker globals', async () => {
    const messages: unknown[] = [];
    const selfMock: any = {
      postMessage: vi.fn((msg: unknown) => { messages.push(msg); }),
      onmessage: null,
    };
    vi.stubGlobal('self', selfMock);
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 500 })));

    // Import triggers initial loadPyodideRuntime() which rejects cleanly to PYODIDE_ERROR
    await import('../../src/workers/pyodide.worker');
    await new Promise((r) => setTimeout(r, 30));

    expect(typeof selfMock.onmessage).toBe('function');

    // Invalid / non-object events
    await selfMock.onmessage({ data: null } as MessageEvent);
    // PING before ready
    await selfMock.onmessage({ data: { type: 'PING' } } as MessageEvent);
    // EXECUTE before pyodide ready -> EXECUTION_ERROR
    await selfMock.onmessage({ data: { type: 'EXECUTE', payload: { code: 'print(1)' } } } as MessageEvent);
    // WRITE_FILES when pyodide is null
    await selfMock.onmessage({ data: { type: 'WRITE_FILES', payload: { files: [{ path: 'a/b.py', content: 'x=1' }] } } } as MessageEvent);
    // MOUNT_ZIP when pyodide is null
    await selfMock.onmessage({ data: { type: 'MOUNT_ZIP', payload: { buffer: new Uint8Array([1]) } } } as MessageEvent);

    expect(messages.some((m: any) => m.type === 'PONG')).toBe(true);
    expect(messages.some((m: any) => m.type === 'EXECUTION_ERROR')).toBe(true);
    expect(messages.some((m: any) => m.type === 'FILES_WRITTEN_SUCCESS')).toBe(true);
    expect(messages.some((m: any) => m.type === 'ZIP_MOUNTED_SUCCESS')).toBe(true);
  });

  it('exercises blueprint-extractor, FemevEngine, and free AI providers', async () => {
    const leanCode = [
      '-- Base axiom for graph',
      'axiom baseAx : True',
      '',
      'def helper (n : Nat) : Nat := n + 1',
      '',
      'theorem thm_spec (n : Nat) : helper n = n + 1 := by',
      '  sorry',
      '',
      'lemma thm_ok : True := by rfl',
    ].join('\n');
    const pyCode = [
      'def test_helper():',
      '    """Witness for: helper"""',
      '    assert True',
      'def witness_thm():',
      '    """Targets: thm_ok"""',
      '    pass',
    ].join('\n');

    const extracted = extractBlueprintDAG([
      { path: 'Main.lean', content: leanCode },
      { path: 'test_main.py', content: pyCode },
    ]);
    expect(extracted.nodes.length).toBeGreaterThanOrEqual(5);
    expect(extracted.edges.length).toBeGreaterThan(0);

    // Cycle detection in assignTopologicalLayers
    const cycleRes = assignTopologicalLayers(
      extractLeanDeclarations('a.lean', 'theorem a : True := by rfl\ntheorem b : True := by rfl'),
      [
        { id: 'e1', from: 'a', to: 'b', role: 'theorem_dependency', description: 'a->b' },
        { id: 'e2', from: 'b', to: 'a', role: 'theorem_dependency', description: 'b->a' },
      ],
    );
    expect(cycleRes.acyclic).toBe(false);
    expect(extractPythonWitnesses('t.py', 'def normal_fn():\n  pass')).toEqual([]);
    expect(deriveBlueprintEdges([])).toEqual([]);

    // FemevEngine
    expect(FEMEV_PHASES.length).toBe(4);
    const femev = new FemevEngine();
    const unsub = femev.subscribe(() => {
      throw new Error('listener failure ignored');
    });
    femev.transitionToPhase('quantitative_conjecture');
    femev.transitionToPhase('heuristic_validation');
    femev.transitionToPhase('formal_proof');
    femev.setPhase('visual_exploration');
    await femev.executePhase1Simulation();
    femev.formulateConjecture();
    await femev.runHeuristicValidation();
    const ph4 = await femev.executeFormalProofVerification();
    expect(ph4.phase4?.verified).toBe(false);
    expect(femev.generatePythonExplorationCode()).toContain('simulate_logistic_bifurcations');
    const nonNumeric = await femev.preCheckNumericClaim('pure_logic', 'forall x, x = x');
    expect(nonNumeric.canPromote).toBe(true);
    const numeric = await femev.preCheckNumericClaim('sin_bound', 'sin(0) = 0');
    expect(femev.getDeclaration('sin_bound')).toBeDefined();
    expect(typeof numeric.canPromote).toBe('boolean');
    femev.registerDeclaration({
      id: 'manual',
      name: 'manual',
      statement: 'True',
      isNumericClaim: false,
      evidences: [],
      status: 'draft',
    });
    femev.reset();
    unsub();

    // Free AI providers (available + exhausted/rate-limited branches)
    const nim = new NvidiaNimProvider();
    const groq = new GroqProvider();
    const cerebras = new CerebrasProvider();
    const gemini = new GeminiProvider();
    const openrouter = new OpenRouterProvider();
    const mistral = new MistralProvider();

    for (const p of [nim, groq, cerebras, gemini, openrouter, mistral]) {
      p.recordFailure();
      expect(p.getConsecutiveFailures()).toBe(1);
      p.resetFailures();
      expect(await p.isAvailable()).toBe(true);
      const res = await p.suggest({ goal: 'True', code: 'theorem t : True := by trivial' });
      expect(res.success).toBe(true);
    }

    vi.spyOn(tokenBudgetManager, 'isExhausted').mockReturnValue(true);
    for (const p of [nim, groq, cerebras, gemini, openrouter, mistral]) {
      expect(await p.isAvailable()).toBe(false);
      const limited = await p.suggest({ goal: 'True', code: '' });
      expect(limited.success).toBe(false);
    }
  });
});
