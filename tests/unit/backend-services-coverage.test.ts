import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import WebSocket from 'ws';

import { BlueprintRelay } from '../../server/src/services/collaboration/blueprint-relay';
import { WorkspaceStore } from '../../server/src/services/collaboration/workspace-store';
import { WorkspaceLedgerService } from '../../server/src/services/collaboration/workspace-ledger-service';
import { WorkspaceLeaseService } from '../../server/src/services/collaboration/workspace-lease-service';
import { latexIngestionService } from '../../server/src/services/latex/latex-ingestion';
import { AutoLeanServer, LeanServerPool } from '../../server/src/services/lean/lean-interact-bridge';
import { VeriphyClient } from '../../server/src/services/autocorrect/veriphy-client';
import { lungoBridge } from '../../server/src/services/lungo/lungo-bridge';
import { ProofCoordinator } from '../../server/src/services/proof/proof-coordinator';
import { AxleAdvancedService } from '../../server/src/services/proof/axle-advanced';
import { BlueprintSyncService } from '../../server/src/services/proof/blueprint-sync';
import { leanFlowBridge } from '../../server/src/services/leanflow/leanflow-bridge';
import { leanScreenBridge } from '../../server/src/services/leanscreen/leanscreen-bridge';
import { LeanProbeClient, classifyLeanError } from '../../server/src/services/autocorrect/leanprobe-client';
import { pastaLeanBridge } from '../../server/src/services/pastalean/pastalean-bridge';
import { classifyPythonTypeDiagnostic, analyzePythonFeedback } from '../../server/src/services/autocorrect/python-feedback';
import {
  KiminaClientProxy,
  KiminaTimeoutError,
  KiminaCorrelationMismatchError,
  parseObservedAxioms,
} from '../../server/src/services/kimina-client-proxy';
import { KiminaSimulator } from '../../server/src/services/kimina-simulator';
import { LeanProjectRunner, ToolchainNotInstalledError, LakeProcessExecutionError } from '../../server/src/services/lean-project-runner';
import { SessionManager, resolveSessionStoreRoot } from '../../server/src/services/session-manager';
import { ConsensusExecutionOrchestrator } from '../../server/src/services/verification/consensus-orchestrator';
import {
  NoAiProvider,
  AxleAiProvider,
  LeanstralLocalProvider,
  AiProviderRegistry,
  resolveDefaultProvider,
} from '../../server/src/services/ai/ai-provider';
import {
  StdioMcpTransport,
  HttpMcpTransport,
  SseMcpTransport,
  createMcpTransport,
} from '../../server/src/services/mcp/mcp-transports';
import { LeanLspMcpClient } from '../../server/src/services/mcp/lean-lsp-mcp-client';
import { leanCertBridge } from '../../server/src/services/leancert/leancert-bridge';
import {
  canonicalizeJsonJcs,
  resolveServerProvenanceKeyRing,
  verifyServerExecutionProvenance,
  SingleInstanceAtomicReplayStore,
  assertPathContained,
  sha256Hex,
  PROVENANCE_SCHEMA_VERSION,
  PROVENANCE_ISSUER,
  PROVENANCE_MAX_AGE_MS,
  buildCanonicalProvenancePayload,
} from '../../server/src/services/verification/server-provenance';
import {
  adjudicateHybridConsensus,
  auditAxioms,
  evaluateComparability,
  hybridAdjudicator,
  CANONICAL_VERIFICATION_PROTOCOL,
  STANDARD_AXIOM_POLICY,
  STANDARD_AXIOM_ALLOWLIST,
  type VerificationRequestV1,
  type EngineEvidence,
} from '../../server/src/services/verification/hybrid-adjudicator';
import { UserStore } from '../../server/src/services/auth/user-store';
import { APP_ROLES } from '../../src/services/auth/roles';

describe('Backend Services Coverage Suite', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  describe('LatexIngestionService', () => {
    it('extracts environments, generates span ledger, translates sympy and parses nabla operators', () => {
      const tex = [
        '\\begin{theorem}[Main Result]\\label{thm:main}',
        'For all $x$, $x^2 \\ge 0$.',
        '\\end{theorem}',
        '\\begin{lemma}',
        'Helper lemma without label.',
        '\\end{lemma}',
      ].join('\n');

      const envs = latexIngestionService.extractEnvironments(tex);
      expect(envs.length).toBe(2);
      expect(envs[0]!.label).toBe('thm:main');
      expect(envs[1]!.label).toMatch(/^auto:lemma:/);

      const fallbackEnvs = latexIngestionService.extractEnvironments('Plain statement without begin block.');
      expect(fallbackEnvs.length).toBe(1);
      expect(fallbackEnvs[0]!.label).toBe('thm:inferred_main');

      const emptyEnvs = latexIngestionService.extractEnvironments('   ');
      expect(emptyEnvs.length).toBe(0);

      const ledger = latexIngestionService.generateSpanLedger('My Paper!', envs, {
        'thm:main': { fqn: 'MyPaper.main', hasSorry: false },
      });
      expect(ledger.provedCount).toBe(1);
      expect(ledger.formalizedCount).toBe(1);
      expect(ledger.filePath).toBe('build/My_Paper_.lea');

      const draftedLedger = latexIngestionService.generateSpanLedger('DraftPaper', envs, {
        'thm:main': { fqn: 'DraftPaper.main', hasSorry: true },
      });
      expect(draftedLedger.entries[0]!.status).toBe('drafted');
      expect(latexIngestionService.generateSpanLedger('Empty', []).formalizationCoveragePct).toBe(0);

      const sympyEq = latexIngestionService.translateLatexToSympy('\\frac{a + b}{2} \\cdot \\sin(x) + \\sqrt{y}^{2} = \\pi');
      expect(sympyEq.isEquation).toBe(true);
      expect(sympyEq.pythonCode).toContain('import sympy as sp');
      expect(sympyEq.sympyExpression).toContain('sqrt(y)');

      expect(latexIngestionService.parseNablaOperator('\\nabla \\cdot F').operatorType).toBe('divergence');
      expect(latexIngestionService.parseNablaOperator('\\nabla \\times F').operatorType).toBe('curl');
      expect(latexIngestionService.parseNablaOperator('\\Delta u').operatorType).toBe('laplacian');
      expect(latexIngestionService.parseNablaOperator('\\frac{\\partial f}{\\partial x}').operatorType).toBe('partial_derivative');
      expect(latexIngestionService.parseNablaOperator('\\nabla f').operatorType).toBe('gradient');
    });
  });

  describe('AutoLeanServer & LeanServerPool', () => {
    it('supports initialization, commands, crash recovery, pool acquire/release, and disposal', async () => {
      const server1 = new AutoLeanServer('srv-1', 'v4.32.2');
      const server2 = new AutoLeanServer({ toolchain: 'v4.32.2', maxRestarts: 2 });
      expect((await server1.init()).success).toBe(true);
      expect((await server2.init()).success).toBe(true);
      expect(server1.getStatus()).toBe('ready');
      expect(server1.getId()).toBe('srv-1');
      expect(server1.getToolchain()).toBe('v4.32.2');
      expect(server1.isHealthy()).toBe(true);

      const okRes = await server1.evaluateCommand('#check Nat');
      expect(okRes.success).toBe(true);
      const crashRes = await server1.executeCommand('SIMULATE_LEAN_SERVER_CRASH');
      expect(crashRes.restartCount).toBe(1);

      const withRes = await server1.withServer(async (s) => s.getId());
      expect(withRes).toBe('srv-1');
      await expect(
        server1.withServer(async () => {
          throw new Error('boom');
        }),
      ).rejects.toThrow('boom');
      expect(server1.getRestartCount()).toBe(2);
      await server1.dispose();
      expect(server1.isHealthy()).toBe(false);

      const pool = new LeanServerPool({ poolSize: 2 });
      await pool.initialize();
      expect(pool.getPoolSize()).toBe(2);
      expect(pool.getConfig().poolSize).toBe(2);
      expect(pool.getServer(0)).toBeDefined();
      expect(pool.getServer()).toBeDefined();
      const s1 = await pool.acquire();
      const s2 = await pool.acquire();
      const s3 = await pool.acquire(); // creates extra
      expect(pool.getPoolSize()).toBe(3);
      pool.release(s1);
      pool.release(s1);
      pool.release(s2);
      pool.release(s3);

      const batch = await pool.executeParallel(['def a := 1', 'SIMULATE_LEAN_SERVER_CRASH']);
      expect(batch.length).toBe(2);
      expect(pool.getTotalRestarts()).toBe(1);
      await pool.disposeAll();
    });
  });

  describe('VeriphyClient', () => {
    it('compiles sage macros, performs skeptical verify, certifies goals, factors and extracts coefficients', async () => {
      const client = new VeriphyClient('/usr/bin/sage', 'sage');
      expect(client.isAvailable()).toBe(true);
      expect(client.getSageCommand()).toBe('sage');
      expect(client.getLakefileRequirement()).toContain('veriphy');

      expect(String(client.compileSageRun({ sageCode: 'x^2', leanGoal: 'sq_identity' }))).toContain('ring');
      expect(String(client.compileSageRun({ sageCode: 'linear_solve', leanGoal: 'lin_bound' }))).toContain('linarith');
      expect(String(client.compileSageRun('4.6692016'))).toContain('norm_num');
      expect(String(client.compileSageRun({ sageCode: '4.6692016', leanGoal: 'feigenbaum_delta' }))).toContain('norm_num');

      const sv = await client.skepticalVerify({ sageCode: '4.6692' });
      expect(sv.heuristicPass).toBe(true);
      expect(sv.trustLevel).toBe('skeptical_oracle_untrusted');

      const sorryCert = await client.certifyAlgebraicGoal('sorry');
      expect(sorryCert.ok).toBe(false);
      await expect(client.certifyAlgebraicGoal('x = x', true)).rejects.toThrow(/SageMath/);

      const ringCert = await client.certifyAlgebraicGoal('(a + b)^2 = a^2 + 2*a*b + b^2');
      expect(ringCert.synthesizedTacticBlock).toContain('ring');
      const linCert = await client.certifyAlgebraicGoal('a <= a + b');
      expect(linCert.synthesizedTacticBlock).toContain('linarith');

      expect((await client.factorPolynomial('sorry')).ok).toBe(false);
      expect((await client.factorPolynomial('x^2 - y^2')).factorization).toBe('(x - y) * (x + y)');
      expect((await client.factorPolynomial('x^2 + 2*x + 1')).factorization).toBe('(x + 1)^2');
      expect((await client.factorPolynomial('x^2 - 4')).factorization).toBe('(x - 2) * (x + 2)');
      expect((await client.factorPolynomial('a^3 - b^3')).factorization).toContain('a^2');
      expect((await client.factorPolynomial('z')).factorization).toBe('z');

      expect((await client.computeCoefficients('sorry')).ok).toBe(false);
      expect((await client.computeCoefficients('3 * x^2 + 5 * x + 2')).degree).toBe(2);
      expect((await client.computeCoefficients('x^2 - 4')).coefficients[0]).toBe(-4);
      expect((await client.computeCoefficients('x^2 + 2*x + 1')).coefficients[1]).toBe(2);
      expect((await client.computeCoefficients('x + 1')).degree).toBe(1);
    });
  });

  describe('LungoBridge & PastaLeanBridge & LeanFlow & LeanScreen', () => {
    it('generates multi-target code, IR, and zip bundle via LungoBridge', async () => {
      const bundle = await lungoBridge.exportMultiTargetBundle({
        leanCode: 'theorem id_thm (x : Int) : x = x := rfl\ndef compute (x : Int) := x * 2',
        packageName: 'demo_pkg',
        moduleName: 'DemoMod',
      });
      expect(bundle.totalFiles).toBeGreaterThanOrEqual(8);
      expect(bundle.bundleZip.byteLength).toBeGreaterThan(100);
      expect(lungoBridge.verifyIntegrity(bundle.runtimeDigestSha256, bundle.runtimeDigestSha256).valid).toBe(true);
      expect(lungoBridge.verifyIntegrity('abc', bundle.runtimeDigestSha256).valid).toBe(false);
    });

    it('translates Python to dual Lean 4 modules via PastaLeanBridge', async () => {
      const py = [
        'def add_vals(a: int, b, c: float, s: str, flag: bool, li: list[int], ls: List[str], d: Dict) -> int:',
        '    n = 42',
        '    txt = "hi"',
        '    ok = True',
        '    arr = [1, 2]',
        '    dyn = unknown_expr()',
        '    return a + n',
      ].join('\n');
      const bundle = await pastaLeanBridge.generateTwoFileBundle({ pythonCode: py, target: 'command' });
      expect(bundle.fidelityVerified).toBe(true);
      expect(bundle.generatedLeanCode).toContain('add_vals_computable');
      expect(await pastaLeanBridge.attemptProof('theorem t (x : Int) : x = x', 't_spec')).toMatchObject({ proved: true });
      expect(await pastaLeanBridge.attemptProof('theorem t : a * b ^ 2 - 1 = 0', 'ring_thm')).toMatchObject({ proved: true });
      expect(await pastaLeanBridge.attemptProof('theorem t : True', 'simple')).toMatchObject({ proved: true });
      expect(await pastaLeanBridge.getGoalState('sorry', 'h')).toContain('case h1');
      expect(await pastaLeanBridge.getGoalState('rfl', 'h')).toBeUndefined();
      expect((await pastaLeanBridge.verifyFidelity('def x := 1', 'theorem y := rfl')).fidelityPassed).toBe(false);

      const boolRes = await pastaLeanBridge.translate({ pythonCode: 'def check() -> bool:\n  return True', target: 'term' });
      expect(boolRes.provableFunction).toContain('Bool');
    });

    it('runs LeanFlowBridge formalize, prove, resume, and status lifecycle', async () => {
      const form1 = await leanFlowBridge.autoformalize({
        sourcePath: 'paper.tex',
        projectName: 'PrimeProj',
        latexSource: '\\begin{theorem}[Primes]\\label{thm:p}\nInfinite primes.\n\\end{theorem}',
      });
      expect(form1.residualSorries).toBe(1);
      const formFallback = await leanFlowBridge.formalize({
        sourcePath: 'paper.tex',
        projectName: 'DefaultProj',
        latexSource: 'No environments here',
      });
      expect(formFallback.declarations.length).toBe(1);
      const formMock = await leanFlowBridge.formalize({ sourcePath: 'mock.tex', projectName: 'MockProj' });
      expect(formMock.declarations.length).toBe(1);

      const proveRes = await leanFlowBridge.autoprove({ projectPath: form1.projectPath, researchWorkers: 2 });
      expect(proveRes.proved).toBe(1);
      const resumed = await leanFlowBridge.resume('r1');
      expect(resumed.proved).toBe(1);
      expect((await leanFlowBridge.getStatus('unknown-run')).status).toBe('idle');
    });

    it('runs LeanScreenBridge fast and deep faithfulness checks', async () => {
      const vacuous = await leanScreenBridge.checkFast({
        informal: 'Trivial claim',
        lean: 'theorem vac (unused : Nat) : x = x := by sorry',
      });
      expect(vacuous.passed).toBe(false);
      expect(vacuous.lintWarnings.length).toBeGreaterThan(0);

      const natUnderflow = await leanScreenBridge.checkFast({
        informal: 'Subtraction on Nat',
        lean: 'theorem sub (n m : Nat) : ∃ k, n - m = k ∧ True := by trivial',
      });
      expect(natUnderflow.passed).toBe(true);
      expect(natUnderflow.lintWarnings.length).toBeGreaterThanOrEqual(2);

      const cleanDeep = await leanScreenBridge.checkDeep({
        informal: 'Positivity',
        lean: 'theorem pos (n : Nat) : n + 1 > 0 := by omega',
      }, 2.0);
      expect(cleanDeep.passed).toBe(true);
      expect(cleanDeep.judgesConsensus).toBe(true);

      const overBudget = await leanScreenBridge.checkDeep({
        informal: 'Positivity',
        lean: 'theorem pos (n : Nat) : n + 1 > 0 := by omega',
      }, 0.05);
      expect(overBudget.budgetExceeded).toBe(true);
      expect(overBudget.exitCode).toBe(2);

      const failDeep = await leanScreenBridge.checkDeep({
        informal: 'Vacuous',
        lean: 'theorem vac : True := trivial',
      }, 2.0);
      expect(failDeep.counterexampleFound).toBe(true);
    });
  });

  describe('ProofCoordinator, AxleAdvancedService, BlueprintSyncService', () => {
    it('executes ProofCoordinator multi-tier fallback chain and guards', async () => {
      const coord = new ProofCoordinator({ enableDuper: false, defaultTimeoutMs: 5000, maxTimeoutMs: 10000 });
      expect(coord.isDuperEnabled()).toBe(false);
      coord.setDuperEnabled(true);
      expect(coord.isDuperEnabled()).toBe(true);

      await expect(coord.autoProve({ goal: 'unbalanced (' })).rejects.toThrow(/VALIDATION_FAILED/);

      const duperHit = await coord.autoProve({ goal: '2 + 2 = 4' });
      expect(duperHit.fallbackUsed).toBe('duper');

      const aesopHit = await coord.autoProve({ goal: 'Complex ∧ B' });
      expect(aesopHit.fallbackUsed).toBe('aesop');

      const pantoOmega = await coord.autoProve({ goal: 'x < y' });
      expect(pantoOmega.fallbackUsed).toBe('pantograph');

      const pantoDecide = await coord.autoProve({ goal: 'a = b' });
      expect(pantoDecide.fallbackUsed).toBe('pantograph');

      const exhausted = await coord.autoProve({ goal: 'someOpaqueProp' });
      expect(exhausted.proved).toBe(false);
      expect(exhausted.stepsEvaluated).toBe(3);

      coord.setDuperEnabled(false);
      const skippedDuper = await coord.autoProve({ goal: 'someOpaqueProp' });
      expect(skippedDuper.chainLog[0]!.status).toBe('skipped');
      expect(coord.verifyWithKernel('True', 'trivial')).toBe(false);
    });

    it('runs AxleAdvancedService disprove, extractProofStates, and simplifyTheorem', async () => {
      const axle = new AxleAdvancedService();
      await expect(axle.disprove({ statement: '1 = 2', consentGiven: false })).rejects.toThrow(/consent/i);
      await expect(axle.disprove({ statement: 'unbalanced (', consentGiven: true })).rejects.toThrow(/VALIDATION_FAILED/);
      await expect(axle.disprove({ statement: 'RATE_LIMIT_TRIGGER', consentGiven: true })).rejects.toThrow(/rate limit/i);

      expect((await axle.disprove({ statement: '1 = 2', consentGiven: true })).hasCounterexample).toBe(true);
      expect((await axle.disprove({ statement: '2 + 2 = 4', consentGiven: true })).hasCounterexample).toBe(false);

      await expect(axle.extractProofStates({ code: 'theorem t : True', consentGiven: false })).rejects.toThrow(/consent/i);
      const states = await axle.extractProofStates({
        code: 'theorem t : A → B := by\nintro h\nhave h2 : True := trivial\nrfl',
        consentGiven: true,
      });
      expect(states.totalLines).toBe(4);

      await expect(axle.simplifyProof({ code: 'skip', consentGiven: false })).rejects.toThrow(/consent/i);
      const simp = await axle.simplifyProof({
        code: 'skip\nid\nhave h_unused := rfl\nhave h : 2 + 2 = 4 := by rfl\nrfl',
        consentGiven: true,
      });
      expect(simp.tacticsRemoved).toBeGreaterThanOrEqual(4);
    });

    it('synchronizes workspace blueprint across extract, reconcile, and push modes', () => {
      const store = new WorkspaceStore();
      const ws = store.createWorkspace({
        id: 'bp-sync-ws',
        name: 'Sync WS',
        description: 'test',
        nodes: [
          { id: 'n_frozen', name: 'n_frozen', label: 'n_frozen', kind: 'theorem', status: 'kernel_verified', signature: 'theorem n_frozen : True', filePath: 'Main.lean', language: 'lean4' } as any,
          { id: 'n_lean', name: 'n_lean', label: 'n_lean', kind: 'theorem', status: 'unproven', statement: 'doc', signature: 'theorem n_lean : True', filePath: 'Main.lean', language: 'lean4' } as any,
          { id: 'n_py', name: 'n_py', label: 'n_py', kind: 'definition', status: 'unproven', signature: 'def n_py()', filePath: 'main.py', language: 'python' } as any,
        ],
        edges: [],
      });

      const sync = new BlueprintSyncService();
      const ext = sync.syncWorkspace(ws, { mode: 'extract', files: [{ path: 'Main.lean', content: 'theorem foo : True := trivial' }] });
      expect(ext.mode).toBe('extract');

      const rec = sync.syncWorkspace(ws, {
        mode: 'reconcile',
        files: [
          { path: 'Main.lean', content: 'theorem n_lean : False := sorry\ntheorem extra_thm : True := trivial' },
          { path: 'script.py', content: 'def py_fn():\n  return 1\n' },
        ],
      });
      expect(rec.driftDetected).toBe(true);

      const pushed = sync.syncWorkspace(ws, { mode: 'push' });
      expect(pushed.skippedFrozenNodes).toContain('n_frozen');
      expect(pushed.generatedStubs).toContain('n_lean');
      expect(pushed.generatedStubs).toContain('def n_py()');
    });
  });

  describe('WorkspaceLeaseService, WorkspaceLedgerService, BlueprintRelay (WebSocket)', () => {
    it('covers lease edge cases, crash recovery, and tamper detection in ledger', () => {
      const ledger = new WorkspaceLedgerService();
      const lease = new WorkspaceLeaseService(1000, ledger);
      expect(lease.getClaimTtlMs()).toBe(1000);
      lease.setClaimTtlMs(2000);
      expect(lease.getClaimTtlMs()).toBe(2000);

      expect(lease.claimNode(undefined, 'x', { id: 'u1', name: 'A' }).result.code).toBe('WORKSPACE_NOT_FOUND');
      expect(lease.releaseNode(undefined, 'x', 'u1').result.code).toBe('WORKSPACE_NOT_FOUND');
      expect(ledger.getLedgerSync(undefined, 0)).toEqual([]);
      expect(ledger.verifyChain(undefined).valid).toBe(false);

      const store = new WorkspaceStore({ claimTtlMs: 100 });
      const ws = store.createWorkspace({
        id: 'lease-ws',
        name: 'Lease',
        description: 'd',
        nodes: [{ id: 'n1', label: 'n1', name: 'n1', kind: 'theorem', status: 'unproven', filePath: 'Main.lean' } as any],
        edges: [],
      });
      expect(ledger.verifyChain(ws).valid).toBe(true);
      expect(lease.claimNode(ws, 'missing', { id: 'u1', name: 'A' }).result.code).toBe('NODE_NOT_FOUND');
      expect(lease.releaseNode(ws, 'missing', 'u1').result.code).toBe('NODE_NOT_FOUND');

      store.claimNode('lease-ws', 'n1', { id: 'u1', name: 'Ada' }, 'agent', 'working');
      const expired = store.reconcileExpiredClaims('lease-ws', Date.now() + 5000);
      expect(expired).toContain('lease-ws:n1');

      store.claimNode('lease-ws', 'n1', { id: 'u1', name: 'Ada' });
      const crash = store.reconcilePostCrashState();
      expect(crash.releasedClaimsCount).toBeGreaterThanOrEqual(1);

      const tampered = store.getWorkspace('lease-ws')!;
      store.appendLedgerEntry('lease-ws', { id: 'e1', timestamp: Date.now(), author: { id: 'u1', name: 'Ada', role: 'mathematician' }, type: 'note', payload: {} });
      const wsAfter = store.getWorkspace('lease-ws')!;
      const broken = {
        ...wsAfter,
        ledger: wsAfter.ledger.map((e, i) => (i === 0 ? { ...e, prevHash: 'bad-genesis' } : e)),
      };
      expect(ledger.verifyChain(broken).error).toBe('INVALID_GENESIS_PREV_HASH');
      const brokenHash = {
        ...wsAfter,
        ledger: wsAfter.ledger.map((e, i) => (i === 0 ? { ...e, integrityHash: 'tampered' } : e)),
      };
      expect(ledger.verifyChain(brokenHash).error).toBe('INTEGRITY_HASH_MISMATCH');
      expect(tampered).toBeDefined();
    });

    it('handles live WebSocket collaboration room events via BlueprintRelay', async () => {
      const store = new WorkspaceStore({ claimTtlMs: 60_000 });
      const ws = store.createWorkspace({
        id: 'ws-relay',
        name: 'Relay WS',
        description: 'live relay',
        nodes: [
          { id: 'thm1', label: 'thm1', name: 'thm1', kind: 'theorem', status: 'unproven', filePath: 'Main.lean' } as any,
        ],
        edges: [],
      });
      expect(ws.id).toBe('ws-relay');

      const httpServer = http.createServer();
      new BlueprintRelay(httpServer, store);
      await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
      const port = (httpServer.address() as { port: number }).port;
      const url = `ws://127.0.0.1:${port}/ws/collaboration`;

      const client1 = new WebSocket(url);
      const client2 = new WebSocket(url);
      const msgs1: Array<{ type: string; [k: string]: unknown }> = [];
      const msgs2: Array<{ type: string; [k: string]: unknown }> = [];
      client1.on('message', (d) => msgs1.push(JSON.parse(d.toString())));
      client2.on('message', (d) => msgs2.push(JSON.parse(d.toString())));

      await Promise.all([
        new Promise<void>((res) => client1.once('open', res)),
        new Promise<void>((res) => client2.once('open', res)),
      ]);

      const waitUntil = async (pred: () => boolean, timeoutMs = 1500) => {
        const deadline = Date.now() + timeoutMs;
        while (!pred() && Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 10));
        }
      };

      client1.send('not-valid-json');
      client1.send(JSON.stringify({ type: 'join_workspace', workspaceId: '', payload: {} }));
      client1.send(JSON.stringify({ type: 'join_workspace', workspaceId: 'ws-relay', payload: { userId: 'u1', userName: 'Ada', sinceSeq: 1 } }));
      client2.send(JSON.stringify({ type: 'join_workspace', workspaceId: 'ws-relay', payload: { userId: 'u2', userName: 'Bob' } }));
      await waitUntil(() => msgs1.some((m) => m.type === 'workspace_snapshot') && msgs2.some((m) => m.type === 'workspace_snapshot'));

      client1.send(JSON.stringify({ type: 'cursor_move', workspaceId: 'ws-relay', payload: { activeNodeId: 'thm1' } }));
      client1.send(JSON.stringify({ type: 'claim_node', workspaceId: 'ws-relay', payload: { nodeId: 'thm1', agentType: 'human', notes: 'mine' } }));
      await waitUntil(() => msgs1.some((m) => m.type === 'node_claimed'));
      client2.send(JSON.stringify({ type: 'claim_node', workspaceId: 'ws-relay', payload: { nodeId: 'thm1' } })); // conflict
      await waitUntil(() => msgs2.some((m) => m.type === 'claim_rejected'));
      client1.send(JSON.stringify({ type: 'release_node', workspaceId: 'ws-relay', payload: { nodeId: 'thm1' } }));
      client1.send(JSON.stringify({ type: 'verify_node', workspaceId: 'ws-relay', payload: { nodeId: 'thm1', proofCode: 'theorem thm1 : True := by sorry' } }));
      client1.send(JSON.stringify({ type: 'verify_node', workspaceId: 'ws-relay', payload: { nodeId: 'thm1', proofCode: 'theorem thm1 : True := by exact True.intro' } }));
      client1.send(JSON.stringify({ type: 'chat_message', workspaceId: 'ws-relay', payload: { text: 'Hello!', nodeId: 'thm1' } }));
      client1.send(JSON.stringify({ type: 'chat_message', workspaceId: 'ws-relay', payload: { text: '   ' } }));
      client1.send(JSON.stringify({ type: 'sync_ledger', workspaceId: 'ws-relay', payload: { sinceSeq: 0 } }));
      client1.send(JSON.stringify({ type: 'unknown_action' as never, workspaceId: 'ws-relay', payload: {} }));
      await waitUntil(() => msgs1.some((m) => m.type === 'warning') && msgs1.some((m) => m.type === 'node_verified'));

      expect(msgs1.some((m) => m.type === 'error' && m.error === 'MALFORMED_MESSAGE')).toBe(true);
      expect(msgs1.some((m) => m.type === 'error' && m.error === 'MISSING_WORKSPACE_ID')).toBe(true);
      expect(msgs1.some((m) => m.type === 'workspace_snapshot')).toBe(true);
      expect(msgs1.some((m) => m.type === 'node_claimed')).toBe(true);
      expect(msgs2.some((m) => m.type === 'claim_rejected')).toBe(true);
      expect(msgs1.some((m) => m.type === 'verification_failed')).toBe(true);
      expect(msgs1.some((m) => m.type === 'node_verified')).toBe(true);
      expect(msgs1.some((m) => m.type === 'ledger_sync_result')).toBe(true);
      expect(msgs1.some((m) => m.type === 'warning')).toBe(true);

      client1.close();
      client2.close();
      await new Promise((r) => setTimeout(r, 30));
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    });
  });

  describe('LeanProbeClient, PythonFeedback, AiProvider, MCP & LeanCert', () => {
    it('covers LeanProbeClient error classifier, live fetch, local simulation, and repair loop', async () => {
      expect(classifyLeanError("unknown identifier 'plus'").suggestedFix).toBe('+');
      expect(classifyLeanError("unknown identifier 'bar'").errorClass).toBe('unknown_identifier');
      expect(classifyLeanError('type mismatch: has type A but is expected to have type B').errorClass).toBe('type_mismatch');
      expect(classifyLeanError("unsolved goals").errorClass).toBe('unsolved_goal');
      expect(classifyLeanError('lemma is deprecated').errorClass).toBe('deprecated_lemma');
      expect(classifyLeanError('unexpected token near end').errorClass).toBe('syntax_error');
      expect(classifyLeanError('weird problem').errorClass).toBe('unknown');

      const client = new LeanProbeClient('http://127.0.0.1:59999', 200);
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('{}', { status: 200 }));
      expect(await client.isAvailable()).toBe(true);
      vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new Error('offline'));
      expect(await client.isAvailable()).toBe(false);

      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: false, diagnostics: [{ line: 1, message: 'type mismatch', severity: 'error' }], rawOutput: 'bad' }), { status: 200 })
      );
      const remoteCheck = await client.checkDeclaration('def a := 1');
      expect(remoteCheck.simulated).toBe(false);
      expect(remoteCheck.ok).toBe(false);

      vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('offline'));
      expect((await client.repairLoop('theorem a : 1 = 1 := sorry')).ok).toBe(true);
      expect((await client.repairLoop('def x := myUnknownLemma')).steps.length).toBeGreaterThan(0);
      expect((await client.repairLoop('def y : Nat := type_mismatch_trigger')).repairedCode).toContain('42');
    });

    it('covers python-feedback diagnostics & auto-repair', () => {
      expect(classifyPythonTypeDiagnostic('Function is missing a return type annotation').errorClass).toBe('missing_return_annotation');
      expect(classifyPythonTypeDiagnostic('Argument has incompatible type').errorClass).toBe('type_mismatch');
      expect(classifyPythonTypeDiagnostic('Name "foo" is not defined').errorClass).toBe('undefined_variable');
      expect(classifyPythonTypeDiagnostic('other').errorClass).toBe('unknown');

      const fb = analyzePythonFeedback('def f(x):\n    return undefined_var\n');
      expect(fb.ok).toBe(false);
      expect(fb.repairedCode).toContain('-> None:');
      expect(fb.repairedCode).toContain('undefined_var = None');
    });

    it('covers AiProviderRegistry, NoAiProvider, AxleAiProvider, LeanstralLocalProvider', async () => {
      expect(resolveDefaultProvider({ LEANSTRAL_ENDPOINT: 'http://x' })).toBe('leanstral');
      expect(resolveDefaultProvider({ AXLE_API_KEY: 'k' })).toBe('axle');
      expect(resolveDefaultProvider({})).toBe('no-ai');

      const reg = new AiProviderRegistry({ AI_PROOF_PROVIDER: 'no-ai' });
      expect(reg.getActive().id).toBe('no-ai');
      expect(reg.setActive('missing')).toBe(false);
      expect(reg.setActive('axle')).toBe(true);
      expect(reg.get('no-ai')).toBeDefined();

      const noAi = new NoAiProvider();
      expect((await noAi.suggest({ goal: 'unbalanced (' })).success).toBe(false);
      const s = await noAi.suggest({ goal: '∀ x : Nat, x + 0 = x ∧ (⊢ 2 + 2 = 4) → True' });
      expect(s.success).toBe(true);
      expect((await noAi.repair('theorem t := sorry')).data).toContain('rfl');

      const axleUnauth = new AxleAiProvider('https://axle.local', '');
      expect((await axleUnauth.isAvailable())).toBe(false);
      expect((await axleUnauth.suggest({ goal: 'True' })).success).toBe(false);
      expect((await axleUnauth.repair('sorry')).success).toBe(false);

      const axle = new AxleAiProvider('https://axle.local', 'key-123');
      expect((await axle.suggest({ goal: 'unbalanced (' })).success).toBe(false);
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
        new Response(JSON.stringify({ suggestions: [{ tactic: 'omega' }] }), { status: 200 })
      );
      expect((await axle.suggest({ goal: 'n < n + 1' })).success).toBe(true);
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('err', { status: 500 }));
      expect((await axle.suggest({ goal: 'n < n + 1' })).success).toBe(false);
      vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new Error('net'));
      expect((await axle.suggest({ goal: 'n < n + 1' })).success).toBe(false);

      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(JSON.stringify({ repairedProof: 'rfl' }), { status: 200 }));
      expect((await axle.repair('sorry')).data).toBe('rfl');
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('bad', { status: 502 }));
      expect((await axle.repair('sorry')).success).toBe(false);
      vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new Error('down'));
      expect((await axle.repair('sorry')).success).toBe(false);

      const vllm = new LeanstralLocalProvider('http://localhost:8000/v1/completions');
      expect(vllm.getProfile()).toBe('vllm');
      expect((await vllm.suggest({ goal: 'unbalanced (' })).success).toBe(false);
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('{}', { status: 200 }));
      expect(await vllm.isAvailable()).toBe(true);
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
        new Response(JSON.stringify({ choices: [{ text: 'by omega' }] }), { status: 200 })
      );
      expect((await vllm.suggest({ goal: 'n >= 0' })).data![0]!.tactic).toBe('omega');
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('fail', { status: 503 }));
      expect((await vllm.suggest({ goal: 'n >= 0' })).success).toBe(false);

      const ollama = new LeanstralLocalProvider('http://localhost:11434/api/generate', 'ollama');
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(JSON.stringify({ response: 'rfl' }), { status: 200 }));
      expect((await ollama.suggest({ goal: '1 = 1' })).success).toBe(true);
      vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new Error('offline'));
      expect((await ollama.suggest({ goal: '1 = 1' })).success).toBe(false);
    });

    it('covers MCP transports, LeanLspMcpClient, and LeanCertBridge', async () => {
      const stdio = createMcpTransport({ transport: 'stdio', command: 'lean-lsp-mcp', projectPath: '.' });
      await expect(stdio.sendRequest('ping')).rejects.toThrow(/not connected/);
      await stdio.connect();
      expect(stdio.isConnected()).toBe(true);
      expect(await stdio.sendRequest('ping', { a: 1 })).toMatchObject({ transport: 'stdio' });
      await stdio.disconnect();

      const httpBad = new HttpMcpTransport({ transport: 'streamable-http', projectPath: '.' });
      await expect(httpBad.connect()).rejects.toThrow(/endpoint URL/);
      const httpT = createMcpTransport({ transport: 'streamable-http', endpoint: 'http://localhost:9000', authToken: 'tok', projectPath: '.' });
      await expect(httpT.sendRequest('ping')).rejects.toThrow(/not connected/);
      await httpT.connect();
      expect(await httpT.sendRequest('ping')).toMatchObject({ transport: 'streamable-http', authenticated: true });
      await httpT.disconnect();

      const sseBad = new SseMcpTransport({ transport: 'sse', projectPath: '.' });
      await expect(sseBad.connect()).rejects.toThrow(/endpoint URL/);
      const sseT = createMcpTransport({ transport: 'sse', endpoint: 'http://localhost:9001', authToken: 'tok', projectPath: '.' });
      await expect(sseT.sendRequest('ping')).rejects.toThrow(/not connected/);
      await sseT.connect();
      expect(await sseT.sendRequest('ping')).toMatchObject({ transport: 'sse', authenticated: true });
      await sseT.disconnect();

      const mcp = new LeanLspMcpClient({ transport: 'stdio', projectPath: '.' });
      let notified = 0;
      const unsub = mcp.subscribe(() => { notified++; });
      expect(mcp.getSnapshot().isConnected).toBe(false);
      await mcp.connect();
      expect(mcp.getSnapshot().isConnected).toBe(true);
      expect(notified).toBe(1);
      expect(mcp.listTools().length).toBeGreaterThan(0);
      expect(mcp.getTool('unknown_tool')).toBeUndefined();
      expect((await mcp.callTool({ toolName: 'unknown_tool', arguments: {} })).success).toBe(false);
      expect((await mcp.callTool({ toolName: 'lean_goal', arguments: { goal: 'unbalanced (' } })).success).toBe(false);
      expect((await mcp.callTool({ toolName: 'lean_verify_kernel', arguments: { code: 'unbalanced (' } })).success).toBe(false);
      expect((await mcp.callTool({ toolName: 'lean_verify_kernel', arguments: { code: 'theorem t : True := sorry' } })).success).toBe(false);
      expect((await mcp.callTool({ toolName: 'lean_verify_kernel', arguments: { code: 'theorem t : True := trivial' } })).success).toBe(true);
      await mcp.disconnect();
      unsub();

      leanCertBridge.setContainerRunning(false);
      expect((await leanCertBridge.verifyNumeric({ claim: 'sin(x) < 1', method: 'interval' })).outcome.kind).toBe('unavailable');
      leanCertBridge.setContainerRunning(true);
      expect((await leanCertBridge.verifyNumeric({ claim: 'bad (', method: 'interval' })).error).toContain('INVALID_CLAIM');
      expect((await leanCertBridge.verifyNumeric({ claim: 'sin(x) < 1', pythonCode: 'bad (', method: 'interval' })).error).toContain('INVALID_CODE');
      expect((await leanCertBridge.verifyNumeric({ claim: 'sin(x) > 2', method: 'taylor-model' })).error).toContain('CLAIM_REFUTED');
      expect((await leanCertBridge.verifyNumeric({ claim: 'cos(x) <= 1', method: 'taylor-model' })).bounds?.lower).toBe(-1);
      expect((await leanCertBridge.verifyNumeric({ claim: 'exp(x) >= 1', method: 'solver' })).bounds?.upper).toBeGreaterThan(7);
      expect((await leanCertBridge.verifyNumeric({ claim: 'sin(x) <= 1', method: 'interval' })).certificate).toBeDefined();
    });
  });

  describe('KiminaClientProxy, KiminaSimulator, LeanProjectRunner, Consensus, Provenance, SessionManager, UserStore', () => {
    it('covers KiminaSimulator and parseObservedAxioms and KiminaClientProxy real/auto/simulator/error paths', async () => {
      const sim = new KiminaSimulator();
      expect(sim.verify('   ').exitCode).toBe(1);
      expect(sim.verify('#check Nat').stdout).toContain('Nat : Type');
      expect(sim.verify('#check True').stdout).toContain('Prop');
      expect(sim.verify('#check 42').stdout).toContain('Nat');
      expect(sim.verify('#check "hi"').stdout).toContain('String');
      expect(sim.verify('#check Nat -> Nat').stdout).toContain('Type');
      expect(sim.verify('#eval 2 + 3 * 4').stdout).toContain('14');
      expect(sim.verify('#eval unknown_expr').stdout).toContain('simulated evaluation');
      expect(sim.verify('theorem a : True := sorry').stdout).toContain("declaration uses 'sorry'");
      expect(sim.verify('theorem a : True := trivial').stdout).toContain('syntactic structure');
      expect(sim.verify('just comments').stdout).toContain('Simulated syntax parser');

      expect(parseObservedAxioms(['propext'], [])).toEqual({ observed: ['propext'], extracted: true });
      expect(parseObservedAxioms(undefined, [{ severity: 'info', message: "depends on axioms: [propext, Classical.choice]" }]).observed).toEqual(['propext', 'Classical.choice']);
      expect(parseObservedAxioms(undefined, [{ severity: 'info', message: "does not depend on any axioms" }]).extracted).toBe(true);
      expect(parseObservedAxioms(undefined, []).extracted).toBe(false);

      const simProxy = new KiminaClientProxy({ mode: 'simulator', baseUrl: 'http://localhost:8000', timeoutMs: 500 });
      expect(await simProxy.checkReady()).toBe(false);
      expect((await simProxy.verify('theorem t : True := trivial', 500)).simulated).toBe(true);
      expect(simProxy.getConfig().mode).toBe('simulator');

      const realProxy = new KiminaClientProxy({ mode: 'real', baseUrl: 'http://localhost:8000', authToken: 'secret', timeoutMs: 500 });
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('ok', { status: 200 }));
      expect(await realProxy.checkReady()).toBe(true);
      vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new Error('down'));
      expect(await realProxy.checkReady()).toBe(false);

      // Verify single-item /api/check success + axioms
      vi.spyOn(globalThis, 'fetch').mockImplementationOnce(async (_url, init) => {
        const body = JSON.parse(String(init?.body));
        return new Response(
          JSON.stringify({ id: body.id, exitCode: 0, axioms: ['propext'], messages: [{ severity: 'info', data: 'ok' }] }),
          { status: 200 }
        );
      });
      const okCheck = await realProxy.verify('theorem t : True := trivial', 1000);
      expect(okCheck.verified).toBe(true);

      // Verify 404 fallback to /verify batch endpoint + correlation mismatch + invalid schema
      vi.spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(new Response('not found', { status: 404 }))
        .mockResolvedValueOnce(new Response(JSON.stringify({ results: [{ custom_id: 'other', response: { messages: [], sorries: [{ line: 1 }] } }] }), { status: 200 }));
      const batchRes = await realProxy.verify('theorem t : True := trivial', 1000);
      expect(batchRes.verified).toBe(false);

      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('err', { status: 500 }));
      await expect(realProxy.verify('x', 1000)).rejects.toThrow(/HTTP 500/);

      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(JSON.stringify({ id: 'wrong-id' }), { status: 200 }));
      await expect(realProxy.verify('x', 1000)).rejects.toThrow(KiminaCorrelationMismatchError);

      vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
      await expect(realProxy.verify('x', 50)).rejects.toThrow(KiminaTimeoutError);

      const autoProxy = new KiminaClientProxy({ mode: 'auto', baseUrl: 'http://localhost:8000', timeoutMs: 200 });
      vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new Error('unreachable'));
      expect((await autoProxy.verify('theorem a : True := trivial', 200)).simulated).toBe(true);
    });

    it('covers LeanProjectRunner, SessionManager, ConsensusExecutionOrchestrator, ServerProvenance, and UserStore', async () => {
      const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'polyglot-srv-unit-'));
      try {
        expect(resolveSessionStoreRoot({ SESSION_STORE_ROOT: tmpRoot })).toBe(path.resolve(tmpRoot));
        const sm = new SessionManager(tmpRoot);
        await sm.init();
        const sid = crypto.randomUUID();
        await sm.createOrTouchSession(sid, true);
        sm.updateSessionBytes(sid, 1024, 1);
        expect(sm.getTotalBytesUsed()).toBe(1024);
        expect(sm.setPinned(sid, false)).toBe(true);
        expect(sm.setPinned(crypto.randomUUID(), true)).toBe(false);
        expect(await sm.checkQuota(sid, 10)).toBe(true);
        await sm.cleanupExpiredSessions();
        await sm.deleteSession(sid);
        sm.destroy();

        const runner = new LeanProjectRunner({ mode: 'real', runnerUrl: 'http://localhost:9099', authToken: 'tok', timeoutMs: 500 });
        vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(JSON.stringify({ status: 'ready', smokeBuildPassed: true }), { status: 200 }));
        expect(await runner.checkReady()).toBe(true);
        vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('no', { status: 503 }));
        expect(await runner.checkReady()).toBe(false);

        const buildSid = crypto.randomUUID();
        await expect(
          runner.build(buildSid, [{ path: 'lean-toolchain', content: 'leanprover/lean4:v99.99.99' }])
        ).rejects.toThrow(ToolchainNotInstalledError);

        vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(JSON.stringify({ stdout: 'ok' }), { status: 200 }));
        await expect(runner.build(buildSid, [{ path: 'Main.lean', content: 'theorem t : True := trivial' }])).rejects.toThrow(LakeProcessExecutionError);

        vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
          new Response(JSON.stringify({ stdout: 'does not depend on any axioms', stderr: '', exitCode: 0, toolchain: 'v4.35.0-rc4' }), { status: 200 })
        );
        const buildOk = await runner.build(buildSid, [{ path: 'Main.lean', content: 'theorem t : True := trivial' }]);
        expect(buildOk.verified).toBe(true);

        // Consensus orchestrator full real-mode consensus -> confirmed_valid
        const realProxy = new KiminaClientProxy({ mode: 'real', baseUrl: 'http://localhost:8000', timeoutMs: 1000 });
        const orchestrator = new ConsensusExecutionOrchestrator(realProxy, runner);
        const src = 'theorem c : True := trivial';
        const reqV1: VerificationRequestV1 = {
          protocolVersion: CANONICAL_VERIFICATION_PROTOCOL,
          requestId: 'req-cons-1',
          scope: 'snippet',
          sourceDigest: sha256Hex(src),
          contextDigest: 'ctx-1',
          targetIds: ['c'],
          environment: { leanToolchain: 'v4.35.0-rc4' },
          axiomPolicyId: STANDARD_AXIOM_POLICY,
          requireConsensus: true,
        };

        vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
          const urlStr = String(input);
          if (urlStr.includes('/api/check')) {
            const body = JSON.parse(String(init?.body));
            return new Response(JSON.stringify({ id: body.id, exitCode: 0, axioms: ['propext'], messages: [] }), { status: 200 });
          }
          return new Response(JSON.stringify({ stdout: 'depends on axioms: [propext]', stderr: '', exitCode: 0, toolchain: 'v4.35.0-rc4' }), { status: 200 });
        });
        const consResult = await orchestrator.executeConsensus({
          verificationReq: reqV1,
          kiminaSource: src,
          lakeFiles: [{ path: 'Main.lean', content: src }],
          sessionId: buildSid,
          timeoutMs: 1000,
        });
        expect(consResult.verified).toBe(true);
        expect(consResult.seal).toBe('SEAL_KERNEL_VERIFIED_TIER5');

        const noRunnerOrch = new ConsensusExecutionOrchestrator(realProxy);
        expect((await noRunnerOrch.executeConsensus({
          verificationReq: reqV1,
          kiminaSource: src,
          lakeFiles: [],
          sessionId: buildSid,
          timeoutMs: 1000,
        })).verdict).toBe('unconfirmed');

        // Server provenance edge cases
        expect(canonicalizeJsonJcs({ b: -0, a: [true, undefined] })).toBe('{"a":[true,null],"b":0}');
        expect(() => canonicalizeJsonJcs(Infinity)).toThrow(/Non-finite/);
        expect(() =>
          resolveServerProvenanceKeyRing({ NODE_ENV: 'production', POLYGLOT_PROVENANCE_SECRET: 'short' })
        ).toThrow(/POLYGLOT_PROVENANCE_SECRET/);
        expect(() =>
          resolveServerProvenanceKeyRing({
            NODE_ENV: 'production',
            POLYGLOT_PROVENANCE_SECRET: 'a'.repeat(32),
            POLYGLOT_MULTI_INSTANCE: 'true',
          })
        ).toThrow(/POLYGLOT_ATOMIC_NONCE_STORE_URL/);

        const ring = resolveServerProvenanceKeyRing({
          POLYGLOT_PROVENANCE_SECRET: 'active-secret-32-chars-minimum-xx',
          POLYGLOT_PROVENANCE_KEY_ID: 'k-act',
          POLYGLOT_PROVENANCE_PREVIOUS_SECRET: 'prev-secret-32-chars-minimum-yyyy',
          POLYGLOT_PROVENANCE_PREVIOUS_KEY_ID: 'k-prev',
        });
        expect(ring.previous?.keyId).toBe('k-prev');

        const nowMs = Date.now();
        const subject = {
          requestId: 'r1',
          engine: 'kimina' as const,
          sourceDigest: sha256Hex('abc'),
          contextDigest: 'ctx',
          manifestDigest: sha256Hex('abc'),
          toolchain: 'v4.35.0',
          imageDigest: 'img',
          targetIds: ['t'],
          outcome: 'accepted',
          exitCode: 0,
        };
        const meta = {
          schemaVersion: PROVENANCE_SCHEMA_VERSION,
          provenanceId: 'p1',
          keyId: 'k-prev',
          issuer: PROVENANCE_ISSUER,
          issuedAt: new Date(nowMs).toISOString(),
          expiresAt: new Date(nowMs + PROVENANCE_MAX_AGE_MS).toISOString(),
          nonce: '0123456789abcdef',
        };
        const sig = crypto
          .createHmac('sha256', ring.previous!.secret)
          .update(buildCanonicalProvenancePayload(subject, meta))
          .digest('hex');
        const validProv = { ...meta, signature: sig, engine: 'kimina' as const, imageDigest: 'img', manifestDigest: sha256Hex('abc') };
        expect(verifyServerExecutionProvenance(subject, validProv, { nowMs, keyRing: ring }).valid).toBe(true);
        expect(verifyServerExecutionProvenance(subject, undefined).valid).toBe(false);
        expect(verifyServerExecutionProvenance(subject, { ...validProv, signature: 'bad' }, { nowMs, keyRing: ring }).valid).toBe(false);

        const replayStore = new SingleInstanceAtomicReplayStore(2);
        const provLake = { ...validProv, provenanceId: 'p2', engine: 'lake' as const, nonce: 'fedcba9876543210' };
        expect(replayStore.tryConsumePair(validProv, validProv, nowMs).ok).toBe(false);
        expect(replayStore.tryConsumePair(validProv, provLake, nowMs).ok).toBe(true);
        expect(replayStore.tryConsumePair(validProv, provLake, nowMs).ok).toBe(false);

        expect(() => assertPathContained(tmpRoot, '')).toThrow(/PATH_TRAVERSAL_REJECTED/);
        expect(() => assertPathContained(tmpRoot, 'a\0b')).toThrow(/PATH_TRAVERSAL_REJECTED/);
        expect(() => assertPathContained(tmpRoot, '/etc/passwd')).toThrow(/PATH_TRAVERSAL_REJECTED/);
        expect(() => assertPathContained(tmpRoot, '../escape')).toThrow(/PATH_TRAVERSAL_REJECTED/);

        // Hybrid adjudicator helpers & rejections
        expect(hybridAdjudicator.adjudicate({ source: 'sorry' }).verdict).toBe('unconfirmed');
        expect(auditAxioms({ status: 'failed', observedAxioms: [], allowedAxioms: [...STANDARD_AXIOM_ALLOWLIST] }).passed).toBe(false);
        expect(auditAxioms({ status: 'not_run', observedAxioms: [], allowedAxioms: [...STANDARD_AXIOM_ALLOWLIST] }).passed).toBe(false);
        expect(auditAxioms({ status: 'passed', observedAxioms: ['customAx'], allowedAxioms: [...STANDARD_AXIOM_ALLOWLIST] }).violations).toContain('customAx');

        const baseEv: EngineEvidence = {
          engine: 'kimina',
          contractVersion: CANONICAL_VERIFICATION_PROTOCOL,
          outcome: 'inconclusive',
          requestId: reqV1.requestId,
          sourceDigest: reqV1.sourceDigest,
          contextDigest: reqV1.contextDigest,
          manifestDigest: reqV1.sourceDigest,
          targetIds: ['c'],
          toolchain: 'v4.35.0-rc4',
          durationMs: 10,
          exitCode: 0,
          diagnostics: [],
          axiomAudit: { status: 'passed', observedAxioms: [], allowedAxioms: [] },
          error: null,
        };
        const compCheck = evaluateComparability(reqV1, { ...baseEv, requestId: 'other' }, { ...baseEv, engine: 'lake', toolchain: 'v4.0' });
        expect(compCheck.comparable).toBe(false);
        expect(adjudicateHybridConsensus(reqV1, baseEv, { ...baseEv, engine: 'lake' }).verdict).toBe('unconfirmed');

        // UserStore isolated path
        const userStore = new UserStore(path.join(tmpRoot, 'users.json'));
        expect(userStore.isBootstrapRequired()).toBe(true);
        const admin = userStore.bootstrapAdmin({ username: 'alice', password: 'StrongPassword123!' });
        expect(() => userStore.bootstrapAdmin({ username: 'bob', password: 'StrongPassword123!' })).toThrow(/BOOTSTRAP_ALREADY_COMPLETED/);
        expect(() => userStore.createUser({ username: 'a', password: 'StrongPassword123!', role: APP_ROLES.VIEWER })).toThrow(/INVALID_USERNAME/);
        expect(() => userStore.createUser({ username: 'alice', password: 'StrongPassword123!', role: APP_ROLES.VIEWER })).toThrow(/USERNAME_ALREADY_EXISTS/);
        expect(() => userStore.updateUserRole(admin.id, APP_ROLES.VIEWER)).toThrow(/CANNOT_DEMOTE_LAST_ADMIN/);
        expect(() => userStore.deleteUser(admin.id)).toThrow(/CANNOT_DELETE_LAST_ADMIN/);

        const bob = userStore.createUser({ username: 'bob', password: 'StrongPassword123!', role: APP_ROLES.COLLABORATOR });
        expect(userStore.getUserByUsername('BOB')?.id).toBe(bob.id);
        expect(userStore.authenticate('bob', 'WrongPassword123!')).toBeNull();
        expect(userStore.authenticate('nobody', 'StrongPassword123!')).toBeNull();
        expect(userStore.authenticate('bob', 'StrongPassword123!')?.username).toBe('bob');
        userStore.updateUserRole(bob.id, APP_ROLES.VERIFIER);
        expect(userStore.deleteUser(bob.id)).toBe(true);
        expect(userStore.deleteUser('missing-id')).toBe(false);
      } finally {
        fs.rmSync(tmpRoot, { recursive: true, force: true });
      }
    });
  });
});
