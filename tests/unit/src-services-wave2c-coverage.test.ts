// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LlmRouter, llmRouter } from '../../src/services/ai/llm-router';
import { tokenBudgetManager } from '../../src/services/ai/token-budget-manager';
import { ProfileDetector, profileDetector } from '../../src/services/ai/profile-detector';
import { ClawContainerSandbox, clawContainerSandbox } from '../../src/services/sandbox/claw-container';
import { CitationCffService, citationCffService } from '../../src/services/document/citation-cff';
import { executeLean } from '../../src/services/lean-executor';
import { ExecutionError } from '../../src/types/execution';
import { runDeterministicPythonFixer } from '../../src/services/autocorrect/python-deterministic-fixer';
import { extractLeanCodeActions, applyAllLeanFixes } from '../../src/services/autocorrect/lean-lsp-actions';
import { FemevEngine, FEMEV_PHASES, femevEngine } from '../../src/services/femev/femev-engine';
import { ScheduledWorkflowsService, scheduledWorkflowsService } from '../../src/services/automation/scheduled-workflows';
import { ProofAutomationClient, proofAutomationClient } from '../../src/services/proof/proof-automation-client';
import { Range, Selection, SelectionDirection } from '../../src/services/collaboration/monaco-api-shim';
import { LeanLspClient, defaultLeanLspClient } from '../../src/services/mcp/lean-lsp-client';
import { McpServerSkeleton, SKELETON_TOOLS, mcpServerSkeleton } from '../../src/services/mcp/mcp-server-skeleton';
import { ArchonHorizonService, archonHorizonService } from '../../src/services/archon/archon-horizon';
import { GracefulShutdownManager, gracefulShutdownManager } from '../../src/services/lifecycle/graceful-shutdown';
import {
  parseLeanToolchain,
  parseLakefile,
  parseLakeManifest,
  evaluateLeanCompatibility,
  STUDIO_LEAN_DEFAULT_VERSION,
} from '../../src/services/discovery/LeanDependencyResolver';
import { PyodideBuildService, pyodideBuildService } from '../../src/services/discovery/pyodide-build-service';
import { CURATED_PACKAGES, DiscoveryEngine, discoveryEngine } from '../../src/services/discovery/DiscoveryEngine';
import { LeanReservoirClient, RESERVOIR_OFFLINE_PACKAGES, leanReservoirClient } from '../../src/services/packages/lean-reservoir';
import { ConfigRepository, DEFAULT_PROVIDER_CONFIGS, configRepository } from '../../src/services/config/config-repository';
import { exportAllBoundarySchemas, exportJsonSchema } from '../../src/services/contracts/json-schema-exporter';
import { activityBarStore } from '../../src/services/shell/activity-bar-store';
import { editorTabsStore } from '../../src/services/shell/editor-tabs-store';
import { sidePanelStore, SIDE_PANEL_LIMITS } from '../../src/services/shell/side-panel-store';
import { BackendOtelEngine, backendOtelEngine } from '../../src/services/telemetry/otel-backend';
import { Tier1AstCache } from '../../src/services/memory/tier1-ast-cache';
import { Tier2InteractiveBuffer } from '../../src/services/memory/tier2-interactive-buffer';
import { Tier5ColdStorage, computeCanonicalProjectHash } from '../../src/services/memory/tier5-cold-storage';
import { MemoryManager } from '../../src/services/memory/MemoryManager';
import { leanCertBridge } from '../../server/src/services/leancert/leancert-bridge';
import { featureFlagRegistry } from '../../shared/flags/feature-flag-registry';
import { semanticSearchRegistry } from '../../src/services/search/semantic-search-provider';
import { z } from 'zod';

describe('Wave 2C Client Services & Stores Coverage', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    localStorage.clear();
    featureFlagRegistry.reset();
    profileDetector.setMockResources(null);
    backendOtelEngine.clear();
    activityBarStore.reset();
    editorTabsStore.reset();
    sidePanelStore.reset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    profileDetector.setMockResources(null);
    featureFlagRegistry.reset();
    leanCertBridge.setContainerRunning(true);
    for (const key of Object.keys(process.env)) {
      if (!(key in originalEnv)) {
        delete process.env[key];
      }
    }
    Object.assign(process.env, originalEnv);
  });

  it('covers LlmRouter routing, fallback, circuit breaker, and budget exhaustion', async () => {
    const router = new LlmRouter();
    expect(llmRouter.listProviders().length).toBeGreaterThanOrEqual(6);
    expect(router.getSnapshot()).toContain('nvidia-nim');
    expect(router.getProvider('groq')).toBeDefined();

    // Failure & circuit breaker cooldown
    for (let i = 0; i < 5; i++) {
      router.recordFailure('nvidia-nim');
    }
    expect(router.isCircuitOpen('nvidia-nim')).toBe(true);
    router.recordSuccess('nvidia-nim');
    expect(router.isCircuitOpen('nvidia-nim')).toBe(false);

    // Exhausted budget short-circuit
    vi.spyOn(tokenBudgetManager, 'isExhausted').mockReturnValue(true);
    const exhaustedRes = await router.routeSuggestion({
      language: 'python',
      codeContext: 'x = 1',
      cursorLine: 1,
      cursorColumn: 1,
    });
    expect(exhaustedRes.success).toBe(false);
    expect(exhaustedRes.error?.code).toBe('RATE_LIMITED');

    // Candidate fallback: nim fails, groq succeeds
    vi.spyOn(tokenBudgetManager, 'isExhausted').mockImplementation((id) => id === 'cerebras');
    const nim = router.getProvider('nvidia-nim')!;
    const groq = router.getProvider('groq')!;
    vi.spyOn(nim, 'isAvailable').mockResolvedValue(true);
    vi.spyOn(nim, 'suggest').mockResolvedValue({
      success: false,
      error: { code: 'UNKNOWN', message: 'fail' },
    });
    vi.spyOn(groq, 'isAvailable').mockResolvedValue(true);
    vi.spyOn(groq, 'suggest').mockResolvedValue({
      success: true,
      data: [{ text: 'print(1)', confidence: 0.9, source: 'groq', model: 'llama' }],
    });

    const okRes = await router.routeSuggestion({
      language: 'python',
      codeContext: 'x = 1',
      cursorLine: 1,
      cursorColumn: 1,
    });
    expect(okRes.success).toBe(true);

    // Provider throws & all unavailable path
    for (const p of router.listProviders()) {
      vi.spyOn(p, 'isAvailable').mockResolvedValue(p.id === 'groq');
      vi.spyOn(p, 'suggest').mockRejectedValue(new Error('network down'));
    }
    const allFail = await router.routeSuggestion({
      language: 'python',
      codeContext: 'x = 1',
      cursorLine: 1,
      cursorColumn: 1,
    });
    expect(allFail.success).toBe(false);
    expect(allFail.error?.details).toEqual({ reason: 'ALL_PROVIDERS_UNAVAILABLE' });
  });

  it('covers ProfileDetector hardware probing across lite, standard, full and navigator/env paths', async () => {
    const detector = new ProfileDetector();
    detector.setMockResources({ ramGb: 2, vramGb: 0 });
    expect(await detector.recommendProfile()).toBe('lite');

    detector.setMockResources({ ramGb: 16, vramGb: 8 });
    expect(await detector.recommendProfile()).toBe('standard');

    detector.setMockResources({ ramGb: 64, vramGb: 80 });
    expect(await detector.recommendProfile()).toBe('full');

    // Probe via navigator + WebGPU mock
    detector.setMockResources(null);
    Object.defineProperty(navigator, 'deviceMemory', { value: 8, configurable: true });
    Object.defineProperty(navigator, 'gpu', {
      value: { requestAdapter: async () => ({ name: 'mock-gpu' }) },
      configurable: true,
    });
    const hw = await detector.probeHardware();
    expect(hw.ramGb).toBe(8);
    expect(hw.vramGb).toBe(6);

    // WebGPU error branch
    Object.defineProperty(navigator, 'gpu', {
      value: {
        requestAdapter: async () => {
          throw new Error('no webgpu');
        },
      },
      configurable: true,
    });
    const hwErr = await detector.probeHardware();
    expect(hwErr.vramGb).toBe(0);
  });

  it('covers ClawContainerSandbox policy checks, execute, subscribe, and WebMCP trial check', async () => {
    const sb = new ClawContainerSandbox({ allowNetworkEgress: false });
    const listener = vi.fn();
    const unsub = sb.subscribe(listener);

    expect(clawContainerSandbox.getPolicy().maxMemoryMb).toBe(512);
    expect(sb.evaluatePolicy('network_request', 'https://pypi.org').allowed).toBe(false);

    sb.updatePolicy({ allowNetworkEgress: true });
    expect(listener).toHaveBeenCalledTimes(1);
    expect(sb.evaluatePolicy('network_request', 'https://pypi.org/simple').allowed).toBe(true);
    expect(sb.evaluatePolicy('network_request', 'https://evil.example.com').allowed).toBe(false);

    expect(sb.evaluatePolicy('fs_write', '/workspace/main.py').allowed).toBe(true);
    expect(sb.evaluatePolicy('fs_write', '/etc/passwd').allowed).toBe(false);
    sb.updatePolicy({ allowFileSystemWrite: false });
    expect(sb.evaluatePolicy('fs_write', '/workspace/main.py').allowed).toBe(false);

    const execOk = await sb.execute('python3', ['main.py']);
    expect(execOk.success).toBe(true);
    expect(sb.getAuditLog().length).toBe(1);

    // Denied execution branch
    vi.spyOn(sb, 'evaluatePolicy').mockReturnValueOnce({ allowed: false, reason: 'Blocked command' });
    const execDenied = await sb.execute('rm', ['-rf', '/']);
    expect(execDenied.success).toBe(false);
    expect(execDenied.exitCode).toBe(126);

    expect(typeof sb.isWebMcpTrialActive()).toBe('boolean');
    unsub();
  });

  it('covers CitationCffService generation, YAML serialization, and validation', () => {
    const valid = citationCffService.generateCff({
      title: 'Polyglot "Prover"',
      version: '1.0.0',
      dateReleased: '2026-01-01',
      authors: [
        {
          givenNames: 'Ada',
          familyNames: 'Lovelace',
          email: 'ada@example.org',
          orcid: '0000-0000-0000-0001',
          affiliation: 'Math Inst',
        },
      ],
      license: 'MIT',
    });

    const yaml = citationCffService.serializeYaml(valid);
    expect(yaml).toContain('cff-version: "1.2.0"');
    expect(yaml).toContain('orcid: "0000-0000-0000-0001"');
    expect(citationCffService.validateCff(valid).valid).toBe(true);

    const svc = new CitationCffService();
    const invalid = svc.validateCff({
      'cff-version': '1.0.0' as '1.2.0',
      message: '',
      title: '',
      version: '',
      'date-released': '2026-01-01',
      authors: [{ 'family-names': '', 'given-names': '' }],
      license: 'MIT',
    });
    expect(invalid.valid).toBe(false);
    expect(invalid.errors.length).toBeGreaterThanOrEqual(4);

    const emptyAuthors = svc.validateCff({ ...valid, authors: [] });
    expect(emptyAuthors.valid).toBe(false);
  });

  it('covers executeLean success, simulated header, timeout, HTTP error, schema failure, and abort', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            stdout: 'ok',
            stderr: '',
            exitCode: 0,
            durationMs: 12,
            simulated: false,
            verified: true,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json', 'X-Kimina-Simulated': 'true' } },
        ),
      ),
    );
    const simRes = await executeLean({ code: '#check 1', language: 'lean4', timeoutMs: 2000 });
    expect(simRes.simulated).toBe(true);
    expect(simRes.verified).toBe(false);

    // 408 timeout
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('timeout', { status: 408 })));
    await expect(executeLean({ code: '#check 1', language: 'lean4', timeoutMs: 100 })).rejects.toMatchObject({
      code: 'LEAN_TIMEOUT',
    });

    // 500 problem details JSON
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response(JSON.stringify({ detail: 'Kernel crash' }), { status: 500 })),
    );
    await expect(executeLean({ code: '#check 1', language: 'lean4', timeoutMs: 100 })).rejects.toMatchObject({
      code: 'LEAN_EXECUTION_FAILED',
    });

    // Invalid schema response
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response(JSON.stringify({ bad: true }), { status: 200 })),
    );
    await expect(executeLean({ code: '#check 1', language: 'lean4', timeoutMs: 100 })).rejects.toBeInstanceOf(
      ExecutionError,
    );

    // AbortError
    const abortErr = new Error('aborted');
    abortErr.name = 'AbortError';
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(abortErr));
    await expect(executeLean({ code: '#check 1', language: 'lean4', timeoutMs: 100 })).rejects.toMatchObject({
      code: 'LEAN_TIMEOUT',
    });

    // Network unreachable
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('ECONNREFUSED')));
    await expect(executeLean({ code: '#check 1', language: 'lean4', timeoutMs: 100 })).rejects.toMatchObject({
      code: 'LEAN_BACKEND_UNREACHABLE',
    });
  });

  it('covers python-deterministic-fixer & lean-lsp-actions', () => {
    const dirtyPython = [
      'import os',
      'from typing import List',
      'import sys',
      '   ',
      'if sys.version_info: print(List[int])',
      'def append_bad(x=[]):',
      '    return x',
    ].join('\n');

    const safeFix = runDeterministicPythonFixer(dirtyPython, { allowUnsafe: false });
    expect(safeFix.appliedRules).toContain('W293');
    expect(safeFix.appliedRules).toContain('E701');
    expect(safeFix.appliedRules).toContain('UP006');
    expect(safeFix.appliedRules).toContain('F401'); // os unused
    expect(safeFix.appliedRules).toContain('W292');
    expect(safeFix.unsafeApplied).toBe(false);

    const unsafeFix = runDeterministicPythonFixer('import b\nimport a\ndef f(arr=[]):\n    return a.x + b.y\n', {
      allowUnsafe: true,
    });
    expect(unsafeFix.appliedRules).toContain('I001');
    expect(unsafeFix.appliedRules).toContain('B006');
    expect(unsafeFix.unsafeApplied).toBe(true);

    const leanCode = 'theorem demo : 1 = 1 := by\n  sorry\ntheorem second : 2 = 2 := by\n  sorry';
    const actions = extractLeanCodeActions(leanCode, 'line 2: Try this: rfl\nline 4: Try this: simp');
    expect(actions.length).toBeGreaterThanOrEqual(2);
    const applied = applyAllLeanFixes(leanCode, actions);
    expect(applied.appliedCount).toBe(2);
    expect(applied.updatedCode).toContain('rfl');
    expect(applied.updatedCode).toContain('simp');

    const fallbackActions = extractLeanCodeActions('theorem d : True := by\n  exact?', 'hint: exact rfl works');
    expect(fallbackActions[0]?.replacementText).toContain('rfl');
    expect(applyAllLeanFixes('abc', []).appliedCount).toBe(0);
  });

  it('covers FemevEngine full 4-phase lifecycle + numeric LeanCert pre-check', async () => {
    expect(FEMEV_PHASES).toHaveLength(4);
    const engine = new FemevEngine();
    const sub = vi.fn();
    const unsub = engine.subscribe(sub);

    engine.setPhase('visual_exploration');
    const p1 = await engine.executePhase1Simulation();
    expect(p1.deltaEstimate).toBeCloseTo(4.6692);
    expect(engine.generatePythonExplorationCode()).toContain('simulate_logistic_bifurcations');

    engine.transitionToPhase('phase2_conjecture');
    expect(engine.getState().phase2Conjecture).toBeDefined();
    engine.transitionToPhase('heuristic_validation');
    const p3 = await engine.runHeuristicValidation();
    expect(p3.veriphyOracleCertified).toBe(true);

    engine.transitionToPhase('formal_proof');
    const p4 = await engine.executeFormalProofVerification('theorem ok : 1 = 1 := by rfl');
    expect(p4.phase4?.verified).toBe(false); // Fail-closed without server adjudicator

    // Numeric claims via LeanCert HTTP API
    vi.stubGlobal('fetch', async (_url: RequestInfo | URL, init?: RequestInit) => {
      const reqBody = typeof init?.body === 'string' ? JSON.parse(init.body) : {};
      const out = await leanCertBridge.verifyNumeric(reqBody);
      return new Response(JSON.stringify(out), {
        status: out.outcome.kind === 'unavailable' ? 503 : 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    const nonNumeric = await engine.preCheckNumericClaim('decl-1', 'forall n, n = n');
    expect(nonNumeric.canPromote).toBe(true);

    const numericOk = await engine.preCheckNumericClaim('decl-2', 'sin(x) < 1 for x in [0, 2]');
    expect(numericOk.canPromote).toBe(true);
    expect(engine.getDeclaration('decl-2')?.status).toBe('numerically_verified');

    leanCertBridge.setContainerRunning(false);
    const numericFail = await engine.preCheckNumericClaim('decl-3', 'cos(x) in [-1, 1]');
    expect(numericFail.canPromote).toBe(false);
    expect(numericFail.declaration.status).toBe('rejected');

    femevEngine.registerDeclaration(numericOk.declaration);
    expect(femevEngine.getDeclaration('decl-2')).toBeDefined();
    engine.reset();
    unsub();
  });

  it('covers ScheduledWorkflowsService and ProofAutomationClient', async () => {
    const svc = new ScheduledWorkflowsService();
    expect(scheduledWorkflowsService.getSnapshot().workflows).toHaveLength(3);
    expect(svc.enableWorkflow('nightly-proof-check')).toBe(true);
    expect(svc.enableWorkflow('nonexistent')).toBe(false);
    expect(svc.disableWorkflow('nightly-proof-check')).toBe(true);
    expect(svc.disableWorkflow('nonexistent')).toBe(false);

    const nightly = await svc.runNightlyProofCheck();
    expect(nightly.success).toBe(true);
    for (let i = 0; i < 6; i++) {
      const arch = svc.runWeeklyArchive(1000 + i);
      expect(arch.keptCount).toBeLessThanOrEqual(4);
    }
    const audit = svc.runWeeklyDependencyAudit();
    expect(audit.success).toBe(true);

    // ProofAutomationClient HTTP flows
    const client = new ProofAutomationClient('http://localhost:3000');
    expect(proofAutomationClient).toBeInstanceOf(ProofAutomationClient);

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValueOnce(
        new Response(JSON.stringify({ error: 'DUPER_DISABLED' }), { status: 503 }),
      ),
    );
    const duperOff = await client.autoProve({ code: 'theorem t : True := by trivial', language: 'lean4' } as never);
    expect(duperOff.proved).toBe(false);
    expect(duperOff.error).toContain('DUPER_DISABLED');

    vi.stubGlobal(
      'fetch',
      vi.fn()
        .mockResolvedValueOnce(new Response(JSON.stringify({ proved: true, durationMs: 5, kernelVerified: false, stepsEvaluated: 1, chainLog: [] }), { status: 200 }))
        .mockResolvedValueOnce(new Response(JSON.stringify({ disproved: false }), { status: 200 }))
        .mockResolvedValueOnce(new Response(JSON.stringify({ states: [] }), { status: 200 }))
        .mockResolvedValueOnce(new Response(JSON.stringify({ simplifiedCode: 'rfl' }), { status: 200 }))
        .mockResolvedValueOnce(new Response(JSON.stringify({ synced: true }), { status: 200 })),
    );
    expect((await client.autoProve({ code: 'x', language: 'lean4' } as never)).proved).toBe(true);
    expect((await client.disprove('1=2', true)).disproved).toBe(false);
    expect((await client.extractProofStates('x', true)).states).toEqual([]);
    expect((await client.simplifyProof('x', true)).simplifiedCode).toBe('rfl');
    expect((await client.syncBlueprint('ws-1', { direction: 'extract' } as never))).toMatchObject({ synced: true });

    // Error paths
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ message: 'denied', error: 'CONSENT_REQUIRED' }), { status: 403 })),
    );
    await expect(client.disprove('x', false)).rejects.toThrow('denied');
    await expect(client.extractProofStates('x', false)).rejects.toThrow('denied');
    await expect(client.simplifyProof('x', false)).rejects.toThrow('denied');
    await expect(client.syncBlueprint('ws-1', { direction: 'extract' } as never)).rejects.toThrow('denied');
    await expect(client.autoProve({ code: 'x', language: 'lean4' } as never)).rejects.toThrow('denied');
  });

  it('covers monaco-api-shim, LeanLspClient, and McpServerSkeleton', async () => {
    // Shim standalone without globalThis.monaco
    const r = new Range(1, 2, 3, 4);
    expect(r.endColumn).toBe(4);
    const sFwd = Selection.createWithDirection(1, 1, 2, 5, SelectionDirection.LTR);
    expect(sFwd.startLineNumber).toBe(1);
    const sRev = Selection.createWithDirection(1, 1, 2, 5, SelectionDirection.RTL);
    expect(sRev.selectionStartLineNumber).toBe(2);
    expect(sRev.startLineNumber).toBe(1);

    // Delegation with globalThis.monaco
    class MockRange {
      constructor(
        public startLineNumber: number,
        public startColumn: number,
        public endLineNumber: number,
        public endColumn: number,
      ) {}
    }
    class MockSelection {
      static createWithDirection = vi.fn(() => ({ custom: true }));
    }
    (globalThis as { monaco?: unknown }).monaco = { Range: MockRange, Selection: MockSelection };
    expect(new Range(1, 1, 1, 1)).toBeInstanceOf(MockRange);
    expect(Selection.createWithDirection(1, 1, 1, 2, 0)).toEqual({ custom: true });
    delete (globalThis as { monaco?: unknown }).monaco;

    // LeanLspClient
    const lsp = new LeanLspClient({ transport: 'stdio', command: 'lean-lsp-mcp', projectPath: '.', logLevel: 'info' });
    expect(defaultLeanLspClient.listTools().length).toBeGreaterThan(0);
    expect(lsp.getToolsByCategory('search').length).toBeGreaterThan(0);
    expect(lsp.getTool('lean_hover_info')).toBeDefined();

    const snapListener = vi.fn();
    const unsubLsp = lsp.subscribe(snapListener);
    await lsp.connect();
    expect(lsp.getSnapshot().isConnected).toBe(true);

    const unknownTool = await lsp.callTool({ toolName: 'nonexistent', arguments: {} });
    expect(unknownTool.success).toBe(false);

    const unsafeGoal = await lsp.callTool({
      toolName: 'lean_goal',
      arguments: { goal: 'unbalanced (goal' },
    });
    expect(unsafeGoal.success).toBe(false);

    const verifyKernel = await lsp.callTool({
      toolName: 'lean_verify_kernel',
      arguments: { code: 'theorem a : True := by trivial' },
    });
    expect((verifyKernel.data as { kind: string }).kind).toBe('unavailable');

    vi.spyOn(semanticSearchRegistry, 'searchWithFallback').mockResolvedValueOnce([
      { name: 'Nat.add_comm', type: '∀ n m, n + m = m + n', source: 'loogle', module: 'Init.Data.Nat' } as never,
    ]);
    const searchRes = await lsp.callTool({
      toolName: 'lean_loogle',
      arguments: { query: 'Nat.add_comm' },
    });
    expect(searchRes.success).toBe(true);

    // Hover info + cache hit
    const hover1 = await lsp.callTool({
      toolName: 'lean_hover_info',
      arguments: { file: 'Main.lean', line: 1, col: 1 },
    });
    const hover2 = await lsp.callTool({
      toolName: 'lean_hover_info',
      arguments: { file: 'Main.lean', line: 1, col: 1 },
    });
    expect(hover1.success).toBe(true);
    expect(hover2.success).toBe(true);

    await lsp.disconnect();
    unsubLsp();

    // McpServerSkeleton
    expect(SKELETON_TOOLS).toHaveLength(3);
    expect(mcpServerSkeleton.getTool('polyglot_list_commands')).toBeDefined();
    expect((await mcpServerSkeleton.executeTool('polyglot_list_commands', { category: 'Navigation' })).success).toBe(true);
    expect((await mcpServerSkeleton.executeTool('polyglot_get_context_keys', { keys: ['editorLangId'] })).success).toBe(true);
    expect((await mcpServerSkeleton.executeTool('polyglot_get_proof_automation_status', {})).success).toBe(true);
    expect((await mcpServerSkeleton.executeTool('unknown_tool', {})).success).toBe(false);
  });

  it('covers ArchonHorizonService & GracefulShutdownManager', async () => {
    expect(() => new ArchonHorizonService({ dashboardPort: 9999 })).toThrow();
    const archon = new ArchonHorizonService({ dashboardPort: 8088 });
    expect(archon.getConfig().dashboardPort).toBe(8088);
    expect(archon.isDashboardPortValid(8085)).toBe(true);
    expect(archon.isDashboardPortValid(3000)).toBe(false);
    expect(archonHorizonService.getState()).toBe('idle');

    const badStmt = await archon.formalizeTheorem({
      goalId: 'g1',
      theoremName: 'bad',
      statement: 'unbalanced (x',
    });
    expect(badStmt.success).toBe(false);

    const sorryStmt = await archon.formalizeTheorem(
      { goalId: 'g2', theoremName: 's', statement: '1 + 1 = 2' },
      'by sorry',
    );
    expect(sorryStmt.success).toBe(false);
    expect(archon.getState()).toBe('failed');

    const okStmt = await archon.formalizeTheorem(
      { goalId: 'g3', theoremName: 'ok', statement: '∀ n : Nat, n + 0 = n' },
      'by intro n; simp -- sorry in comment is ignored',
    );
    expect(okStmt.success).toBe(true);
    expect(okStmt.kernelVerified).toBe(false);
    expect(okStmt.kernelSeal).toBeUndefined();
    expect(archon.getState()).toBe('idle');

    const shutdown = new GracefulShutdownManager();
    expect(gracefulShutdownManager.getRegisteredTasks().length).toBe(3);
    const customTask = vi.fn().mockRejectedValue(new Error('checkpoint err'));
    shutdown.registerTask({ id: 'custom', name: 'Custom', timeoutMs: 50, handler: customTask });
    await shutdown.handleSignal('SIGTERM');
    expect(shutdown.isInShutdown()).toBe(true);
    expect(customTask).toHaveBeenCalledTimes(1);
    await shutdown.handleSignal('SIGINT'); // Idempotent once shutting down
  });

  it('covers LeanDependencyResolver, PyodideBuildService, DiscoveryEngine, LeanReservoirClient, ConfigRepository', async () => {
    // LeanDependencyResolver
    expect(parseLeanToolchain('  ')).toBeNull();
    expect(parseLeanToolchain('leanprover/lean4:v4.8.0')).toBe('v4.8.0');
    expect(parseLeanToolchain('4.13.0')).toBe('v4.13.0');
    expect(parseLeanToolchain('nightly-2026-01-01')).toBe('nightly-2026-01-01');

    const lakeRes = parseLakefile('require mathlib from git "https://github.com/leanprover-community/mathlib4" @ "v4.8.0"\nrequire batteries');
    expect(lakeRes.mathlibDependency?.revision).toBe('v4.8.0');
    const lakeToml = parseLakefile('[[require]]\nname = "mathlib"\ngit = "https://github.com/leanprover-community/mathlib4"\nrev = "v4.35.0"');
    expect(lakeToml.mathlibDependency?.name).toBe('mathlib');

    const manifest = parseLakeManifest(JSON.stringify({ packages: [{ name: 'mathlib', url: 'https://x', rev: 'v4.8.0' }] }));
    expect(manifest.mathlibDependency?.revision).toBe('v4.8.0');
    expect(parseLakeManifest('not-json').dependencies).toEqual([]);

    const compat = evaluateLeanCompatibility(
      [
        { path: 'lean-toolchain', content: 'leanprover/lean4:v4.8.0' },
        { path: 'lakefile.lean', content: 'require mathlib' },
      ],
      STUDIO_LEAN_DEFAULT_VERSION,
    );
    expect(compat.verifiedAllowed).toBe(true);

    const mismatch = evaluateLeanCompatibility(
      [{ path: 'lean-toolchain', content: 'leanprover/lean4:v4.13.0' }],
      STUDIO_LEAN_DEFAULT_VERSION,
    );
    expect(mismatch.verifiedAllowed).toBe(false);

    // PyodideBuildService
    const buildSvc = new PyodideBuildService();
    expect(pyodideBuildService).toBeInstanceOf(PyodideBuildService);
    expect(buildSvc.evaluateToolchain('cibuildwheel', '4.1.0').isRecommended).toBe(false);
    expect(buildSvc.evaluateToolchain('pyodide-build-cli').isRecommended).toBe(true);

    buildSvc.setFeatureEnabled(false);
    expect(buildSvc.isFeatureEnabled()).toBe(false);
    expect((await buildSvc.buildPackage({ packageName: 'my-pkg', toolchain: 'pyodide-build-cli' })).success).toBe(false);

    buildSvc.setFeatureEnabled(true);
    expect(
      (await buildSvc.buildPackage({ packageName: 'my-pkg', toolchain: 'cibuildwheel', cibuildwheelVersion: '4.0.0', simulateFailure: true })).success,
    ).toBe(false);
    const buildOk = await buildSvc.buildPackage({ packageName: 'my-pkg', version: '1.2.3', toolchain: 'pyodide-build-cli' });
    expect(buildOk.success).toBe(true);
    expect(buildOk.wheelFilename).toContain('my_pkg-1.2.3');

    // DiscoveryEngine
    const disc = new DiscoveryEngine();
    expect(CURATED_PACKAGES.length).toBeGreaterThanOrEqual(8);
    expect(discoveryEngine.getPackageById('lean4-logic-foundations')).toBeDefined();
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
    const searchCurated = await disc.search('sympy', 'python');
    expect(searchCurated.source).toBe('curated-cache');
    expect(searchCurated.packages.length).toBeGreaterThanOrEqual(1);
    const cachedSearch = await disc.search('sympy', 'python');
    expect(cachedSearch).toEqual(searchCurated);

    const topologyPkg = disc.getPackageById('mathlib4-topology-sample')!;
    expect(disc.evaluatePackageCompatibility(topologyPkg).ecosystem).toBe('lean4');
    const sympyPkg = disc.getPackageById('sympy-formal-geometry-cas')!;
    expect(disc.evaluatePackageCompatibility(sympyPkg).ecosystem).toBe('python');

    // LeanReservoirClient
    expect(RESERVOIR_OFFLINE_PACKAGES.length).toBeGreaterThanOrEqual(6);
    expect(leanReservoirClient.getHeaders()['X-Reservoir-Api-Version']).toBe('1.0.0');
    const rSearch = await leanReservoirClient.searchPackages('mathlib');
    expect(rSearch.packages.length).toBeGreaterThanOrEqual(1);
    expect(leanReservoirClient.generateLakefileRequirement('mathlib')).toContain('mathlib4');
    expect(leanReservoirClient.generateLakefileRequirement('custom-pkg', 'v1.0')).toContain('custom-pkg');
    expect(leanReservoirClient.generateLakeManifestEntry('aesop').name).toBe('aesop');

    // ConfigRepository
    const repo = new ConfigRepository();
    expect(configRepository.listConfigs().length).toBe(DEFAULT_PROVIDER_CONFIGS.length);
    repo.setConfig({
      providerId: 'custom',
      name: 'Custom',
      defaultModel: 'm1',
      priority: 10,
      secretRef: 'vault:custom',
      enabled: true,
    });
    expect(repo.getConfig('custom')?.name).toBe('Custom');
    const exported = repo.exportConfig('full');
    expect(exported.resourceProfile).toBe('full');
    expect(repo.importConfig(exported).success).toBe(true);
    expect(repo.importConfig({ bad: true }).success).toBe(false);
  });

  it('covers json-schema-exporter, shell stores, BackendOtelEngine, and 5-tier memory stores', async () => {
    const allSchemas = exportAllBoundarySchemas();
    expect(allSchemas.LeanExecuteRequest).toBeDefined();
    expect(allSchemas.ProblemDetails).toBeDefined();

    const customSchema = z.object({
      tag: z.literal('ok'),
      items: z.array(z.string().min(1).max(10)),
      count: z.number().int().min(0).max(5).nonnegative().optional(),
      opt: z.enum(['a', 'b']).nullable().default(null),
      meta: z.record(z.string(), z.unknown()),
      union: z.discriminatedUnion('kind', [
        z.object({ kind: z.literal('a'), a: z.boolean() }),
        z.object({ kind: z.literal('b'), b: z.string() }),
      ]),
      anyUnion: z.union([z.string(), z.number()]),
    });
    const exportedSchema = exportJsonSchema(customSchema, { target: 'openapi-3.1', emitDiscriminators: true });
    expect(exportedSchema.type).toBe('object');

    // Shell stores
    activityBarStore.setActiveActivity('proof');
    activityBarStore.toggleActivity('proof');
    activityBarStore.toggleSize();
    activityBarStore.togglePosition();
    activityBarStore.toggleZenMode();
    activityBarStore.setBadge('chat', 3);
    expect(activityBarStore.getSnapshot().badges.chat).toBe(3);

    editorTabsStore.pushClosedTab('a.lean');
    editorTabsStore.pushClosedTab('b.lean');
    editorTabsStore.setTabOrder(['a.lean', 'b.lean', 'c.lean']);
    expect(editorTabsStore.moveTab(0, 2)).toEqual(['b.lean', 'c.lean', 'a.lean']);
    expect(editorTabsStore.popClosedTab()).toBe('b.lean');
    editorTabsStore.toggleSplit('a.lean');
    expect(editorTabsStore.getSnapshot().splitMode).toBe('side-by-side');
    editorTabsStore.toggleSplit();

    sidePanelStore.setWidth(999);
    expect(sidePanelStore.getSnapshot().width).toBe(SIDE_PANEL_LIMITS.MAX_WIDTH);
    sidePanelStore.setViewMode('explorer', 'changes');
    expect(sidePanelStore.getViewMode('explorer')).toBe('changes');
    sidePanelStore.toggleCollapsed();
    expect(sidePanelStore.getSnapshot().collapsed).toBe(true);

    // BackendOtelEngine
    const otel = new BackendOtelEngine();
    expect(() => otel.checkEnabled()).toThrow();
    otel.setEnabled(true);
    otel.checkEnabled();
    expect(otel.getVersion()).toBeTruthy();
    expect(otel.getEndpoint()).toContain('http');
    expect(otel.parseTracestate('k1=v1,k2=v2')).toEqual({ k1: 'v1', k2: 'v2' });
    const ctx = otel.createChildSpanContext(
      otel.parseTraceparent('00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01'),
      'vendor=1',
    );
    expect(ctx.parentSpanId).toBe('00f067aa0ba902b7');

    process.env['OTEL_EXPORTER_OTLP_ENDPOINT'] = 'http://127.0.0.1:4318/v1/traces';
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('', { status: 200 })));
    otel.recordSpan({
      traceId: ctx.traceId,
      spanId: ctx.spanId,
      name: 'lean.verify',
      kind: 'server',
      startTime: 100,
      endTime: 250,
      status: 'ok',
      attributes: { apiKey: 'secret-value' },
      events: [{ name: 'done', timestamp: 200, attributes: { token: 'secret' } }],
    });
    await otel.drainExportQueue();
    expect(otel.getExportMetrics().exported).toBeGreaterThanOrEqual(1);

    otel.recordLog({
      timestamp: new Date().toISOString(),
      level: 'info',
      service: 'test',
      message: 'correlated log',
      correlationId: 'corr-1',
      traceId: ctx.traceId,
      spanId: ctx.spanId,
    });
    const trace = otel.getTrace(ctx.traceId);
    expect(trace?.totalSpans).toBe(1);
    expect(trace?.correlatedLogs).toHaveLength(1);
    expect(otel.getTrace('missing-trace')).toBeNull();

    // 5-Tier Memory Stores
    const tier1 = new Tier1AstCache(100);
    tier1.set('k1', 'a'.repeat(30), 60);
    expect(tier1.has('k1')).toBe(true);
    expect(tier1.get('k1')).toBeDefined();
    expect(tier1.get('missing')).toBeUndefined();
    tier1.set('k2', 'b'.repeat(30), 60); // triggers LRU eviction
    expect(tier1.has('k1')).toBe(false);
    expect(tier1.delete('k2')).toBe(true);
    tier1.clear();

    const tier2 = new Tier2InteractiveBuffer(10);
    const synced = vi.fn().mockResolvedValue(undefined);
    tier2.setSyncCallback(synced);
    tier2.registerBuffer('Main.lean', 'def x := 1');
    tier2.updateContent('Main.lean', 'def x := 2');
    expect(tier2.isDirty('Main.lean')).toBe(true);
    expect(tier2.getContent('Main.lean')).toBe('def x := 2');
    await tier2.flushSync();
    expect(synced).toHaveBeenCalledTimes(1);
    expect(tier2.isDirty('Main.lean')).toBe(false);
    tier2.removeBuffer('Main.lean');
    tier2.clear();

    const tier5 = new Tier5ColdStorage();
    const project = {
      id: '11111111-1111-4111-8111-111111111111',
      name: 'ColdProj',
      type: 'lean4' as const,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      isPinned: true,
      files: [
        { path: 'Main.lean', content: 'theorem t : True := by trivial', language: 'lean4' as const, isDirty: false },
        { path: 'helper.py', content: 'print(1)', language: 'python' as const, isDirty: false },
      ],
    };
    const h1 = await computeCanonicalProjectHash(project.files);
    expect(h1).toHaveLength(64);
    const meta1 = await tier5.archiveProject(project);
    const meta2 = await tier5.archiveProject(project);
    expect(meta2.isDeduplicated).toBe(true);
    expect(meta2.bytesStored).toBe(0);
    const restored = await tier5.restoreProject(meta1.id);
    expect(restored.files.length).toBe(2);
    const stats = await tier5.getStats();
    expect(stats.snapshotCount).toBeGreaterThanOrEqual(2);

    const mm = new MemoryManager();
    expect(mm.verifyDataIntegrity(project, restored)).toBe(true);
    expect(mm.verifyDataIntegrity(project, { ...restored, name: 'Different' })).toBe(false);
    await mm.promoteTier3ToTier4(project);
    const mMeta = await mm.promoteTier4ToTier5(project);
    const mRestored = await mm.demoteTier5ToTier3(mMeta.id);
    expect(mRestored.id).toBe(project.id);
    expect((await mm.listColdSnapshots()).length).toBeGreaterThanOrEqual(1);
    mm.clearTier1Cache();
    const overall = await mm.getOverallStatus();
    expect(overall.tier4ServerWorkspace.ttlHours).toBe(72);
  });
});
