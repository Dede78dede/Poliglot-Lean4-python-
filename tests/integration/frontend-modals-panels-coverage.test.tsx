// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, act } from '@testing-library/react';
import { AuthProvider } from '../../src/context/AuthContext';
import { PyodideProvider } from '../../src/context/PyodideContext';
import { ProjectProvider, useProjectContext } from '../../src/context/ProjectContext';
import { StorageProvider, useStorageProvider } from '../../src/context/StorageContext';
import { AutoCorrectionPanel } from '../../src/components/autocorrect/AutoCorrectionPanel';
import { ProofAutomationPanel } from '../../src/components/proof/ProofAutomationPanel';
import { FemevDrawer } from '../../src/components/femev/FemevDrawer';
import { LungoExportModal } from '../../src/components/femev/LungoExportModal';
import { ProposalLoopPanel } from '../../src/components/femev/ProposalLoopPanel';
import { TranslationPanel } from '../../src/components/femev/TranslationPanel';
import { MathesisPanel } from '../../src/components/femev/MathesisPanel';
import { PaperproofPanel } from '../../src/components/femev/PaperproofPanel';
import { EvidenceTimelinePanel } from '../../src/components/femev/EvidenceTimelinePanel';
import { BlueprintWorkspaceModal } from '../../src/components/collaboration/BlueprintWorkspaceModal';
import { BlueprintCanvas } from '../../src/components/blueprint/BlueprintCanvas';
import { LeanAtlasViewer } from '../../src/components/blueprint/LeanAtlasViewer';
import { CollaborationPanel } from '../../src/components/collaboration/CollaborationPanel';
import { ProjectDiscoveryModal } from '../../src/components/discovery/ProjectDiscoveryModal';
import { PyodideBuildConfirmationModal } from '../../src/components/discovery/PyodideBuildConfirmationModal';
import { LSpecPanel } from '../../src/components/lean-tooling/LSpecPanel';
import { InteractionPanel } from '../../src/components/interaction/InteractionPanel';
import { ChatPanel } from '../../src/components/chat/ChatPanel';
import { StorageModal } from '../../src/components/storage/StorageModal';
import { SecretsManager } from '../../src/components/secrets/SecretsManager';
import { FiveTierMemoryDrawer } from '../../src/components/memory/FiveTierMemoryDrawer';
import { RecommendationsPanel } from '../../src/components/config/RecommendationsPanel';
import GalleryModal from '../../src/components/gallery/GalleryModal';
import { NewProjectModal } from '../../src/components/scaffold/NewProjectModal';
import { ArchonPanel } from '../../src/components/orchestration/ArchonPanel';
import { McpToolsDrawer } from '../../src/components/mcp/McpToolsDrawer';
import { ROLE_PERMISSIONS } from '../../src/services/auth/roles';
import { setSessionBearerToken } from '../../src/services/auth/api-client';
import { featureFlagRegistry } from '../../src/services/flags/feature-flag-registry';
import { pyodideBuildService } from '../../src/services/discovery/pyodide-build-service';
import { discoveryEngine } from '../../src/services/discovery/DiscoveryEngine';
import type { BlueprintNode, BlueprintEdge } from '../../shared/types/blueprint';
import type { Project } from '../../src/types/projects';

class FakeResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

class FakeWorker {
  public onmessage: ((ev: MessageEvent) => void) | null = null;
  public onerror: ((ev: ErrorEvent) => void) | null = null;
  private readonly listeners = new Set<(ev: MessageEvent) => void>();

  constructor(_url: string | URL) {
    setTimeout(() => {
      this.emit({ type: 'PYODIDE_READY' });
    }, 0);
  }

  private emit(data: unknown) {
    const ev = { data } as MessageEvent;
    this.onmessage?.(ev);
    for (const listener of this.listeners) {
      listener(ev);
    }
  }

  addEventListener(type: string, fn: (ev: MessageEvent) => void) {
    if (type === 'message') this.listeners.add(fn);
  }

  removeEventListener(type: string, fn: (ev: MessageEvent) => void) {
    if (type === 'message') this.listeners.delete(fn);
  }

  postMessage(msg: { type: string }) {
    if (msg.type === 'EXECUTE') {
      setTimeout(() => {
        this.emit({
          type: 'EXECUTION_RESULT',
          payload: {
            stdout: '{"x": 1, "verified": true}',
            stderr: '',
            exitCode: 0,
            durationMs: 4,
            simulated: false,
          },
        });
      }, 0);
    } else if (msg.type === 'WRITE_FILES') {
      setTimeout(() => this.emit({ type: 'FILES_WRITTEN_SUCCESS' }), 0);
    } else if (msg.type === 'MOUNT_ZIP') {
      setTimeout(() => this.emit({ type: 'ZIP_MOUNTED_SUCCESS' }), 0);
    }
  }

  terminate() {}
}

class FakeWebSocket {
  public static readonly CONNECTING = 0;
  public static readonly OPEN = 1;
  public static readonly CLOSING = 2;
  public static readonly CLOSED = 3;
  public readyState = FakeWebSocket.OPEN;
  public onopen: (() => void) | null = null;
  public onmessage: ((ev: { data: string }) => void) | null = null;
  public onclose: (() => void) | null = null;
  public onerror: ((ev: unknown) => void) | null = null;
  private readonly msgListeners = new Set<(ev: { data: string }) => void>();

  constructor(public readonly url: string) {
    setTimeout(() => {
      this.onopen?.();
    }, 0);
  }

  addEventListener(type: string, fn: (ev: { data: string }) => void) {
    if (type === 'message') this.msgListeners.add(fn);
  }

  removeEventListener(type: string, fn: (ev: { data: string }) => void) {
    if (type === 'message') this.msgListeners.delete(fn);
  }

  send(_data: unknown) {}

  close() {
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.();
  }
}

function AllProviders({ children }: { readonly children: React.ReactNode }) {
  return (
    <AuthProvider>
      <PyodideProvider>
        <ProjectProvider>
          <StorageProvider>{children}</StorageProvider>
        </ProjectProvider>
      </PyodideProvider>
    </AuthProvider>
  );
}

const SAMPLE_PROJECT: Project = {
  id: 'proj-wave3c-1',
  name: 'EulerPrime',
  type: 'mixed',
  files: [
    { path: 'Main.lean', content: 'theorem t (a b : Nat) : a + b = b + a := Nat.add_comm a b\n', language: 'lean4', isDirty: true },
    { path: 'app.py', content: 'def f(x=[]):\n  return x\n', language: 'python', isDirty: false },
  ],
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
};

const SAMPLE_NODES: readonly BlueprintNode[] = [
  {
    id: 'axiom-base',
    name: 'Base Axiom',
    kind: 'definition',
    layer: 0,
    status: 'kernel_verified',
    signature: 'def base : Nat := 1',
    filePath: 'src/Base.lean',
    lineRange: { start: 1, end: 5 },
    code: 'def base : Nat := 1',
    language: 'lean4',
    statement: 'Base constant definition',
    kernelCertificate: {
      verified: true,
      durationMs: 14,
      toolchain: 'v4.35.0',
      signatureSeal: 'SEAL_KERNEL_VERIFIED_TIER5_BASE',
    } as BlueprintNode['kernelCertificate'],
  },
  {
    id: 'lemma-prime-gap',
    name: 'Prime Gap Lemma',
    kind: 'lemma',
    layer: 1,
    status: 'unproven',
    signature: 'lemma prime_gap (n : Nat) : n >= 0',
    filePath: 'src/Prime.lean',
    lineRange: { start: 10, end: 18 },
    code: 'lemma prime_gap (n : Nat) : n >= 0 := by sorry',
    language: 'lean4',
    statement: 'Non-negative prime gap bound',
  },
  {
    id: 'thm-main',
    name: 'Main Theorem',
    kind: 'theorem',
    layer: 2,
    status: 'claimed',
    signature: 'theorem main_thm : True',
    filePath: 'src/Main.lean',
    lineRange: { start: 20, end: 30 },
    code: 'theorem main_thm : True := trivial',
    language: 'lean4',
    statement: 'Culminating result',
    claim: {
      userId: 'u1',
      userName: 'Ada Lovelace',
      claimedAt: '2026-01-01T12:00:00Z',
      notes: 'Working on induction case',
    } as BlueprintNode['claim'],
  },
];

const SAMPLE_EDGES: readonly BlueprintEdge[] = [
  { from: 'axiom-base', to: 'lemma-prime-gap', kind: 'uses' } as unknown as BlueprintEdge,
  { from: 'lemma-prime-gap', to: 'thm-main', kind: 'uses' } as unknown as BlueprintEdge,
];

function createWave3cFetchMock(overrides?: {
  proposalLoop503?: boolean;
  fidelity503?: boolean;
  autocorrect429?: boolean;
  cas503?: boolean;
  mathesisOk?: boolean;
}) {
  const sampleWorkspace = {
    id: 'ws-liquid-tensor',
    name: 'Liquid Tensor Experiment',
    toolchain: 'v4.35.0-rc4',
    nodes: SAMPLE_NODES.map((n) => ({ ...n })),
    edges: [...SAMPLE_EDGES],
    collaborators: [
      { userId: 'u1', userName: 'Ada Lovelace', userColor: '#3b82f6', status: 'online', activeNodeId: 'lemma-prime-gap' },
    ],
    roadmap: [
      {
        id: 'm1',
        title: 'Foundations Milestone',
        description: 'Prove core axioms and gap bounds',
        completed: false,
        targetNodeIds: ['axiom-base', 'lemma-prime-gap'],
      },
    ],
    ledger: [
      {
        seq: 1,
        type: 'node_verified',
        nodeId: 'axiom-base',
        timestamp: '2026-01-01T00:00:00Z',
        author: { name: 'Ada Lovelace', role: 'admin' },
        integrityHash: 'sha256:abc123def456',
      },
    ],
  };

  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const method = (init?.method ?? 'GET').toUpperCase();
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
      });

    if (url.includes('/api/v1/auth/status')) {
      return json({ requiresBootstrap: false, envPasscodeConfigured: true, userCount: 1 });
    }
    if (url.includes('/api/v1/auth/me')) {
      return json({
        authenticated: true,
        requiresBootstrap: false,
        user: { id: 'u1', username: 'admin', displayName: 'Admin', role: 'admin', createdAt: '2026-01-01T00:00:00Z' },
        activeRole: 'admin',
        baseRole: 'admin',
        tokenId: 'tok-1',
        permissions: ROLE_PERMISSIONS.admin,
      });
    }
    if (url.includes('/api/v1/settings')) {
      return json({ settings: undefined, editable: true });
    }
    if (url.includes('/api/v1/autocorrect/deterministic')) {
      return json({
        result: {
          correctedCode: 'def f(x=None):\n    return x\n',
          appliedRules: ['B006'],
          engine: 'ruff-cli',
        },
      });
    }
    if (url.includes('/api/v1/autocorrect/python-feedback')) {
      return json({
        result: {
          repairedCode: 'def f(x: list | None = None) -> list:\n    return x or []\n',
          appliedFixes: ['ANN201'],
          diagnostics: [{ line: 1, message: 'Added return annotation', fix: '-> list' }],
        },
      });
    }
    if (url.includes('/api/v1/autocorrect/feedback-loop')) {
      return json({
        result: {
          repairedCode: 'theorem t : True := by trivial',
          attempts: 1,
          closedBy: 'trivial',
        },
      });
    }
    if (url.includes('/api/v1/autocorrect/python-specialized')) {
      return json({
        result: {
          repairedCode: 'def f(x: list | None = None) -> list:\n    return [] if x is None else x\n',
          contractGatePassed: true,
          workerReports: [{ workerName: 'Security Guard', description: 'Removed mutable default' }],
        },
      });
    }
    if (url.includes('/api/v1/autocorrect/specialized')) {
      return json({
        result: {
          repairedProof: 'theorem t : 1 + 1 = 2 := by omega',
        },
      });
    }
    if (url.includes('/api/v1/autocorrect/cloud')) {
      if (overrides?.autocorrect429) {
        return json({ retryAfter: 30 }, 429);
      }
      return json({
        result: {
          repairedProof: 'theorem t : 1 = 1 := rfl',
          passesApplied: [{ name: 'remove_unknown_options' }],
        },
      });
    }
    if (url.includes('/api/v1/autocorrect/certified-cas')) {
      if (overrides?.cas503) {
        return json({ error: 'UNAVAILABLE' }, 503);
      }
      return json({
        result: {
          kernelVerified: true,
          synthesizedTacticBlock: 'by ring',
        },
      });
    }
    if (url.includes('/api/v1/proof/duper')) {
      return json({
        proved: true,
        durationMs: 18,
        kernelVerified: true,
        stepsEvaluated: 1,
        proofTerm: 'theorem t : 1 = 1 := rfl',
        certificate: {
          verified: true,
          signatureSeal: 'SEAL_KERNEL_VERIFIED_TIER5',
          timestamp: '2026-01-01T00:00:00Z',
        },
        chainLog: [{ tier: 'duper', status: 'proved', durationMs: 18 }],
      });
    }
    if (url.includes('/api/v1/proof/disprove')) {
      return json({ hasCounterexample: true, timeMs: 12, counterexample: '1 != 2', negationProof: 'by decide' });
    }
    if (url.includes('/api/v1/proof/extract-states')) {
      return json({ totalLines: 1, perLineStates: [{ line: 1, codeLine: 'theorem t : True := trivial', state: 'no goals' }] });
    }
    if (url.includes('/api/v1/proof/simplify')) {
      return json({ tacticsRemoved: 1, originalLength: 42, simplifiedLength: 28, simplifiedCode: 'theorem t : True := trivial' });
    }
    if (url.includes('/api/v1/proof/blueprint/sync')) {
      const parsedBody = init?.body ? JSON.parse(String(init.body)) : {};
      const mode = parsedBody.mode || 'reconcile';
      return json({
        mode,
        timeMs: 9,
        driftDetected: mode === 'reconcile',
        discrepancies: mode === 'reconcile' ? [{ id: 'lemma-prime-gap', type: 'missing_proof', details: 'Node contains sorry' }] : [],
        generatedStubs: mode === 'push' ? 'lemma prime_gap : True := by sorry\n' : undefined,
        skippedFrozenNodes: ['axiom-base'],
      });
    }
    if (url.includes('/api/v1/proof/proposal-loop')) {
      if (overrides?.proposalLoop503) {
        return json({ title: 'FEATURE_DISABLED', detail: 'Proposal loop disabled' }, 503);
      }
      return json({
        proved: true,
        terminationReason: 'PROVED',
        totalIterations: 2,
        totalCostUsd: 0.04,
        totalTimeMs: 1200,
        candidateProof: 'theorem add_comm_polyglot (n m : Nat) : n + m = m + n := Nat.add_comm n m',
        lessons: [{ id: 'l1', iteration: 1, errorClass: 'omega', lesson: 'Use Nat.add_comm directly' }],
      });
    }
    if (url.includes('/api/v1/translation/lp2')) {
      return json({
        translatedCode: 'def double_val (n : Int) : Int := n * 2',
        lossyWarning: 'Lossy LP2 round-trip detected.',
      });
    }
    if (url.includes('/api/v1/translation/fidelity-check')) {
      if (overrides?.fidelity503) {
        return json({ title: 'FEATURE_DISABLED', detail: 'Fidelity gate disabled' }, 503);
      }
      return json({
        passed: true,
        checks: { definitionalRfl: true, lungoAssurance: true, differentialPassed: 20, differentialTotal: 20 },
        differentialRows: [{ input: 3, py: '6', lean: '6', match: true }],
      });
    }
    if (url.includes('/mathesis')) {
      if (overrides?.mathesisOk) {
        return json({
          leanCode: 'theorem nat_nonneg (n : Nat) : n >= 0 := Nat.zero_le n',
          declarations: ['nat_nonneg'],
          leanScorerScore: 0.94,
          candidates: [
            {
              declarationName: 'nat_nonneg',
              leanCode: 'theorem nat_nonneg (n : Nat) : n >= 0 := Nat.zero_le n',
              leanScorerScore: 0.94,
            },
          ],
        });
      }
      return json({ message: 'unavailable' }, 503);
    }
    if (url.includes('/api/v1/workspaces/ws-liquid-tensor/blueprint/claim')) {
      return json({ success: true, node: { ...SAMPLE_NODES[1], status: 'claimed', claim: { userId: 'u1', userName: 'Mathematician', claimedAt: '2026-01-01T00:00:00Z' } } });
    }
    if (url.includes('/api/v1/workspaces/ws-liquid-tensor/blueprint/release')) {
      return json({ success: true, node: { ...SAMPLE_NODES[1], status: 'unproven', claim: undefined } });
    }
    if (url.includes('/api/v1/workspaces/ws-liquid-tensor/blueprint/verify')) {
      return json({
        success: true,
        node: {
          ...SAMPLE_NODES[1],
          status: 'kernel_verified',
          kernelCertificate: { verified: true, durationMs: 22, toolchain: 'v4.35.0', signatureSeal: 'SEAL_TIER5_OK' },
        },
      });
    }
    if (url.includes('/api/v1/workspaces/ws-liquid-tensor')) {
      return json({ workspace: sampleWorkspace });
    }
    if (url.includes('/api/v1/workspaces')) {
      return json({
        workspaces: [
          { id: 'ws-liquid-tensor', name: 'Liquid Tensor Experiment', completionPercent: 33 },
        ],
      });
    }
    if (url.includes('/api/v1/discovery/search')) {
      return json({ packages: [], total: 0 }, 503);
    }
    if (url.includes('/api/v1/auth/github/device/code')) {
      return json({
        device_code: 'dev-code-123',
        user_code: 'ABCD-EFGH',
        verification_uri: 'https://github.com/login/device',
        expires_in: 900,
        interval: 5,
      });
    }
    if (url.includes('/api/v1/auth/github/device/token')) {
      return json({ error: 'authorization_pending' });
    }
    if (url.includes('/api/v1/lean/verify') || url.includes('/api/v1/verify')) {
      return json({ verified: true, simulated: false, diagnostics: [], stdout: 'verified', exitCode: 0 });
    }
    if (url.includes('/api/v1/llm') || url.includes('/api/v1/chat')) {
      return json({ content: 'Proof suggestion: use `exact Nat.add_comm n m`', ok: true });
    }
    if (method === 'POST') {
      return json({ ok: true });
    }
    return json({ ok: true });
  });
}

describe('Frontend Modals & Panels Wave 3C Coverage', () => {
  beforeEach(() => {
    setSessionBearerToken('pg_admin_session');
    featureFlagRegistry.reset();
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
    vi.stubGlobal('Worker', FakeWorker);
    vi.stubGlobal('WebSocket', FakeWebSocket);
    vi.stubGlobal('fetch', createWave3cFetchMock());
    Element.prototype.scrollIntoView = vi.fn();
    URL.createObjectURL = vi.fn(() => 'blob:wave3c');
    URL.revokeObjectURL = vi.fn();
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
      configurable: true,
    });
  });

  afterEach(() => {
    cleanup();
    featureFlagRegistry.reset();
    pyodideBuildService.setFeatureEnabled(false);
    setSessionBearerToken(null);
    delete process.env.MATHESIS_ENDPOINT;
    vi.unstubAllGlobals();
  });

  it('exercises AutoCorrectionPanel, ProofAutomationPanel, FemevDrawer, LungoExportModal, ProposalLoopPanel, TranslationPanel, MathesisPanel, PaperproofPanel & EvidenceTimelinePanel', async () => {
    const onApplyFix = vi.fn();
    const onApplyCode = vi.fn();
    const onApplyFemev = vi.fn();

    // 1. AutoCorrectionPanel (Python mode across L1-L5)
    const { rerender } = render(
      <AutoCorrectionPanel
        isOpen={true}
        onClose={vi.fn()}
        currentCode={'def f(x=[]):\n  return x\n'}
        language="python"
        onApplyFix={onApplyFix}
      />
    );

    fireEvent.click(screen.getByLabelText(/Allow Unsafe Fixes/i));
    fireEvent.click(screen.getByRole('button', { name: /Run Deterministic Ruff Fixer/i }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Apply Fix to Workspace/i })).toBeTruthy();
    });
    fireEvent.click(screen.getByRole('button', { name: /Apply Fix to Workspace/i }));
    expect(onApplyFix).toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: /L2\s*Feedback-Loop/i }));
    fireEvent.click(screen.getByRole('button', { name: /Run Feedback-Loop Auto-Repair/i }));
    await waitFor(() => expect(screen.getByText(/L2 Python:/i)).toBeTruthy());

    fireEvent.click(screen.getByRole('button', { name: /L3\s*Specialized Models/i }));
    fireEvent.click(screen.getByRole('button', { name: /Run Specialized Model Repair/i }));
    await waitFor(() => expect(screen.getByText(/Behavioral Contract Gate:/i)).toBeTruthy());

    fireEvent.click(screen.getByRole('button', { name: /L4\s*Cloud Metaprogramming/i }));
    fireEvent.click(screen.getByLabelText(/I consent to sending this proof buffer/i));
    fireEvent.click(screen.getByRole('button', { name: /Execute AXLE Cloud Repair/i }));
    await waitFor(() => expect(screen.getByText(/Passes applied:/i)).toBeTruthy());

    fireEvent.click(screen.getByRole('button', { name: /L5\s*Certified CAS/i }));
    fireEvent.click(screen.getByRole('button', { name: /Certify Algebraic Goal via Veriphy/i }));
    await waitFor(() => expect(screen.getByText(/No sorry, standard axioms only/i)).toBeTruthy());

    // Switch AutoCorrectionPanel to Lean4 mode with Try this suggestion
    rerender(
      <AutoCorrectionPanel
        isOpen={true}
        onClose={vi.fn()}
        currentCode={'theorem t : True := by\n  sorry\n'}
        language="lean4"
        compilerOutput={'Try this: trivial'}
        onApplyFix={onApplyFix}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: /L1\s*Deterministic/i }));
    fireEvent.click(screen.getByRole('button', { name: /Fix All in File/i }));
    await waitFor(() => expect(screen.getByText(/L1 Lean 4:/i)).toBeTruthy());
    cleanup();

    // 2. ProofAutomationPanel across all 4 tabs
    render(
      <ProofAutomationPanel
        isOpen={true}
        onClose={vi.fn()}
        currentCode={'theorem t : 1 = 1 := rfl'}
        language="lean4"
        onApplyCode={onApplyCode}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: /Run Auto-Prove/i }));
    await waitFor(() => expect(screen.getByRole('button', { name: /Inject Proof/i })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /Inject Proof/i }));
    expect(onApplyCode).toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: /AXLE Cloud/i }));
    fireEvent.click(screen.getByRole('button', { name: /Grant Consent/i }));
    fireEvent.click(screen.getByRole('button', { name: /Run AXLE Metaprogramming/i }));
    await waitFor(() => expect(screen.getByText(/Counterexample Identified/i)).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /Extract States/i }));
    fireEvent.click(screen.getByRole('button', { name: /Run AXLE Metaprogramming/i }));
    await waitFor(() => expect(screen.getByText(/Line-by-Line Proof States/i)).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /Simplify Proof/i }));
    fireEvent.click(screen.getByRole('button', { name: /Run AXLE Metaprogramming/i }));
    await waitFor(() => expect(screen.getByRole('button', { name: /Apply Simplified Code/i })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /Apply Simplified Code/i }));

    fireEvent.click(screen.getByRole('button', { name: /Blueprint Sync/i }));
    fireEvent.click(screen.getByRole('button', { name: /Execute Sync/i }));
    await waitFor(() => expect(screen.getByText(/Drift Detected:/i)).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /Generate Lean Stubs/i }));
    fireEvent.click(screen.getByRole('button', { name: /Execute Sync/i }));
    await waitFor(() => expect(screen.getByRole('button', { name: /Append Stubs to Buffer/i })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /Append Stubs to Buffer/i }));

    fireEvent.click(screen.getByRole('button', { name: /Veriphy CAS/i }));
    fireEvent.click(screen.getByRole('button', { name: /Factor Polynomial/i }));
    fireEvent.click(screen.getByRole('button', { name: /Extract Coefficients/i }));
    await waitFor(() => expect(screen.getAllByText(/Kernel-Verified/i).length).toBeGreaterThan(0));
    cleanup();

    // 3. FemevDrawer + LungoExportModal + Paperproof + Timeline + ProposalLoop + Translation + Mathesis
    featureFlagRegistry.set('ENABLE_PAPERPROOF', true);
    featureFlagRegistry.set('ENABLE_MATHESIS', true);
    process.env.MATHESIS_ENDPOINT = 'http://localhost:8088/v1/mathesis';
    vi.stubGlobal('fetch', createWave3cFetchMock({ mathesisOk: true }));

    render(
      <>
        <FemevDrawer isOpen={true} onClose={vi.fn()} onApplyCodeToEditor={onApplyFemev} />
        <ProposalLoopPanel />
        <TranslationPanel />
        <MathesisPanel onInsertCode={onApplyFemev} />
      </>
    );

    // Workflow 4-phase progression
    fireEvent.click(screen.getByRole('button', { name: /Run Python Simulation/i }));
    await waitFor(() => expect(screen.getByRole('button', { name: /Advance to Conjecture/i })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /Advance to Conjecture/i }));
    await waitFor(() => expect(screen.getByRole('button', { name: /Validate via Veriphy CAS/i })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /Validate via Veriphy CAS/i }));
    await waitFor(() => expect(screen.getByRole('button', { name: /Verify 6-Kernel Consensus/i })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /Verify 6-Kernel Consensus/i }));

    // LungoExportModal open -> compile -> export
    fireEvent.click(screen.getByRole('button', { name: /^Lungo$/i }));
    await waitFor(() => expect(screen.getByRole('button', { name: /Compile Bridge IR/i })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /Compile Bridge IR/i }));
    await waitFor(() => expect(screen.getByText(/PROOF-CARRYING CLAIMS:/i)).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /^rust$/i }));
    fireEvent.click(screen.getByRole('button', { name: /Export ZIP Bundle/i }));
    // Exercise active code Copy button then close Lungo modal via its top-right X button
    const lungoCopyBtn = screen.queryByRole('button', { name: /^Copy$/i });
    if (lungoCopyBtn) fireEvent.click(lungoCopyBtn);
    const lungoHeading = screen.getByText(/Lungo Multi-Target Bridge & Codegen/i);
    const lungoHeaderClose = lungoHeading.closest('.justify-between')!.querySelector('button')!;
    fireEvent.click(lungoHeaderClose);

    // LeanFlow & LaTeX tab
    fireEvent.click(screen.getByRole('button', { name: /LeanFlow & LaTeX/i }));
    fireEvent.click(screen.getAllByRole('button', { name: /^Formalize$/i })[0]!);
    await waitFor(() => expect(screen.getByText(/span Alignment Ledger/i)).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /AutoProve/i }));
    fireEvent.click(screen.getByRole('button', { name: /Deep Screen/i }));
    fireEvent.click(screen.getByRole('button', { name: /Apply to Editor/i }));

    // PastaLean tab
    fireEvent.click(screen.getByRole('button', { name: /^PastaLean$/i }));
    fireEvent.click(screen.getByRole('button', { name: /Translate AST/i }));
    await waitFor(() => expect(screen.getByRole('button', { name: /Apply Generated\.lean to Editor/i })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /Apply Generated\.lean to Editor/i }));

    // LeanCert tab
    fireEvent.click(screen.getByRole('button', { name: /^LeanCert$/i }));
    fireEvent.click(screen.getByLabelText(/taylor-model/i));
    fireEvent.click(screen.getByRole('button', { name: /Verify Bounds/i }));
    await waitFor(() => expect(screen.getByText(/Certificate Inspection:/i)).toBeTruthy());

    // Paperproof tab
    fireEvent.click(screen.getByRole('button', { name: /^Paperproof$/i }));
    fireEvent.click(screen.getByRole('button', { name: /Trace Proof Tree/i }));
    await waitFor(() => expect(screen.getByRole('button', { name: /Next Step/i })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /Next Step/i }));
    fireEvent.click(screen.getByRole('button', { name: /Prev Step/i }));
    fireEvent.click(screen.getByRole('button', { name: /^Reset$/i }));

    // Timeline & 6-Kernel tabs
    fireEvent.click(screen.getByRole('button', { name: /^Timeline$/i }));
    fireEvent.click(screen.getByRole('button', { name: /Export JSON/i }));
    fireEvent.click(screen.getByRole('button', { name: /6-Kernel/i }));
    expect(screen.getByText(/Lean 4\.35\.0 Multi-Kernel Matrix/i)).toBeTruthy();

    // ProposalLoopPanel, TranslationPanel, MathesisPanel
    fireEvent.click(screen.getByRole('button', { name: /Run Proposal Loop/i }));
    await waitFor(() => expect(screen.getByText(/CANDIDATE_CLOSED/i)).toBeTruthy());

    fireEvent.click(screen.getByRole('button', { name: /Using PastaLean\/Lungo/i }));
    fireEvent.click(screen.getByRole('button', { name: /Check Fidelity/i }));
    await waitFor(() => expect(screen.getByText(/FIDELITY_CONFIRMED/i)).toBeTruthy());

    const mathesisInput = screen.getByPlaceholderText(/Every natural number is greater than/i);
    fireEvent.change(mathesisInput, { target: { value: 'Every natural number is non-negative' } });
    // Two Formalize buttons may exist when tab switched away from leanflow -> safe single match
    fireEvent.click(screen.getByRole('button', { name: /^Formalize$/i }));
    await waitFor(() => expect(screen.getByRole('button', { name: /Insert into active file/i })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /Insert into active file/i }));
  });

  it('exercises BlueprintWorkspaceModal, BlueprintCanvas, LeanAtlasViewer, CollaborationPanel, ProjectDiscoveryModal, PyodideBuildConfirmationModal, LSpecPanel & InteractionPanel', async () => {
    const onOpenInEditor = vi.fn();
    const onImportProject = vi.fn();
    const onAddToProject = vi.fn();
    featureFlagRegistry.set('ENABLE_YJS_COLLABORATION', true);
    pyodideBuildService.setFeatureEnabled(true);

    // 1. BlueprintWorkspaceModal (DAG claim/release/verify/zoom + Ledger + Agent Seam)
    render(
      <>
        <BlueprintWorkspaceModal isOpen={true} onClose={vi.fn()} onOpenInEditor={onOpenInEditor} />
        <BlueprintCanvas
          nodes={SAMPLE_NODES}
          edges={SAMPLE_EDGES}
          onSelectNode={vi.fn()}
          onOpenGeneratedFile={onAddToProject}
          isEnabled={true}
        />
        <LeanAtlasViewer nodes={SAMPLE_NODES} edges={SAMPLE_EDGES} isEnabled={false} />
      </>
    );

    await waitFor(() => {
      expect(screen.getAllByText('Prime Gap Lemma').length).toBeGreaterThan(0);
    });

    // Click Prime Gap Lemma in BlueprintWorkspaceModal DAG
    fireEvent.click(screen.getAllByText('Prime Gap Lemma')[0]!);
    await waitFor(() => expect(screen.getByRole('button', { name: /Claim Obligation/i })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /Claim Obligation/i }));
    await waitFor(() => expect(screen.getByRole('button', { name: /Release Claim/i })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /Release Claim/i }));
    await waitFor(() => expect(screen.getByRole('button', { name: /Verify in Kernel/i })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /Verify in Kernel/i }));
    await waitFor(() => expect(screen.getByText(/Kernel verified/i)).toBeTruthy());

    fireEvent.change(screen.getByPlaceholderText(/Search theorems & lemmas/i), { target: { value: 'Main' } });
    fireEvent.click(screen.getByRole('button', { name: /All Nodes/i }));
    fireEvent.click(screen.getByRole('button', { name: /^\+$/ }));
    fireEvent.click(screen.getByRole('button', { name: /^-\s*$/ }));
    fireEvent.click(screen.getByRole('button', { name: /^Reset$/i }));
    fireEvent.click(screen.getByRole('button', { name: /Open in Monaco Editor/i }));
    expect(onOpenInEditor).toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: /Shared Ledger & Roadmap/i }));
    expect(screen.getByText(/Foundations Milestone/i)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /AI Agent Seam/i }));
    expect(screen.getByText(/Leanstral 1\.5 Local MoE/i)).toBeTruthy();

    // BlueprintCanvas generate stubs + Copy + Apply
    fireEvent.click(screen.getByRole('button', { name: /Generate Lean Stubs/i }));
    await waitFor(() => expect(screen.getByRole('button', { name: /Copy to Clipboard/i })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /Copy to Clipboard/i }));
    fireEvent.click(screen.getByRole('button', { name: /Apply to Editor \(Blueprint\/Main\.lean\)/i }));
    expect(onAddToProject).toHaveBeenCalled();
    expect(screen.getByText(/Lean Atlas Viewer Disabled/i)).toBeTruthy();
    cleanup();

    // 2. CollaborationPanel, ProjectDiscoveryModal + PyodideBuildConfirmationModal, LSpecPanel, InteractionPanel
    render(
      <AllProviders>
        <CollaborationPanel activeDocId="Main.lean" bufferContent="theorem x : True := trivial" onRemoteBufferChange={vi.fn()} />
        <ProjectDiscoveryModal isOpen={true} onClose={vi.fn()} onImportProject={onImportProject} />
        <PyodideBuildConfirmationModal isOpen={true} packageName="numpy" version="2.1.0" onClose={vi.fn()} onBuildComplete={vi.fn()} />
        <LSpecPanel onAddToProject={onAddToProject} />
        <InteractionPanel />
      </AllProviders>
    );

    // CollaborationPanel
    fireEvent.click(screen.getByRole('button', { name: /^Connect$/i }));
    await waitFor(() => {
      const disconnectBtn = screen.queryByRole('button', { name: /^Disconnect$/i });
      if (disconnectBtn) {
        fireEvent.click(disconnectBtn);
      }
      expect(screen.getByText(/Real-Time CRDT Collaboration/i)).toBeTruthy();
    });

    // PyodideBuildConfirmationModal
    fireEvent.click(screen.getByRole('button', { name: /cibuildwheel/i }));
    expect(screen.getByText(/Toolchain Warning:/i)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^Build WASM Wheel$/i }));
    await waitFor(() => expect(screen.getByText(/COMPLETED \(200 OK\)/i)).toBeTruthy());

    // ProjectDiscoveryModal
    await waitFor(() => expect(screen.getAllByText('sympy-formal-geometry-cas').length).toBeGreaterThan(0));
    fireEvent.click(screen.getAllByRole('button', { name: /Ispeziona dipendenze/i })[0]!);
    expect(screen.getByText(/Analisi Dipendenze e Requisiti Toolchain/i)).toBeTruthy();
    fireEvent.click(screen.getAllByRole('button', { name: /Importa Progetto/i })[0]!);
    expect(onImportProject).toHaveBeenCalled();

    // LSpecPanel
    fireEvent.click(screen.getByRole('button', { name: /Run LSpec Tests/i }));
    await waitFor(() => expect(screen.getByText(/Test Execution Summary/i)).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /Generate LSpec CI/i }));
    await waitFor(() => expect(screen.getByRole('button', { name: /Add to Project/i })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /^Copy$/i }));
    fireEvent.click(screen.getByRole('button', { name: /Download/i }));
    fireEvent.click(screen.getByRole('button', { name: /Add to Project/i }));

    // InteractionPanel
    fireEvent.click(screen.getByRole('button', { name: /Run Pipeline/i }));
    await waitFor(() => expect(screen.getByRole('status')).toBeTruthy(), { timeout: 3000 });
    fireEvent.click(screen.getByRole('button', { name: /Session Data/i }));
    expect(screen.getByText(/IndexedDB Session Data Keys:/i)).toBeTruthy();

    // Exercise discoveryEngine.getPackageById helper directly
    expect(discoveryEngine.getPackageById('mathlib4-topology-sample')?.ecosystem).toBe('lean4');
  });

  it('exercises ChatPanel, StorageModal Vault & GitHub tabs, SecretsManager, FiveTierMemoryDrawer, RecommendationsPanel, GalleryModal, NewProjectModal, ArchonPanel & McpToolsDrawer', async () => {
    const onSelectExample = vi.fn();
    const onRestoreProject = vi.fn();
    const onProjectCreated = vi.fn();

    function StorageVaultHarness() {
      const storage = useStorageProvider();
      const project = useProjectContext();
      React.useEffect(() => {
        if (!project.currentProject) {
          void project.loadProject(SAMPLE_PROJECT);
        }
        storage.openStorageModal();
      }, [project, storage]);
      return <StorageModal />;
    }

    featureFlagRegistry.set('ENABLE_AGENTIC_AUTOMATION', true);

    render(
      <AllProviders>
        <ChatPanel />
        <StorageVaultHarness />
        <SecretsManager isOpen={true} onClose={vi.fn()} />
        <FiveTierMemoryDrawer isOpen={true} onClose={vi.fn()} currentProject={SAMPLE_PROJECT} onRestoreProject={onRestoreProject} />
        <RecommendationsPanel />
        <GalleryModal isOpen={true} onClose={vi.fn()} onSelectExample={onSelectExample} />
        <NewProjectModal isOpen={true} onClose={vi.fn()} onProjectCreated={onProjectCreated} />
        <ArchonPanel />
        <McpToolsDrawer isOpen={true} onClose={vi.fn()} />
      </AllProviders>
    );

    await waitFor(() => {
      expect(screen.getByText(/Project Persistence & Version Control/i)).toBeTruthy();
    });

    // StorageModal tabs: GitHub Auth & Vault + Device Flow + PAT Vault + Commit tab notice
    fireEvent.click(screen.getByRole('button', { name: /GitHub Auth & Vault/i }));
    fireEvent.click(screen.getByRole('button', { name: /Start Device Login/i }));
    await waitFor(() => expect(screen.getByText('ABCD-EFGH')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /Copy Code/i }));
    fireEvent.click(screen.getByRole('button', { name: /^Cancel$/i }));

    fireEvent.change(screen.getByPlaceholderText(/GitHub Token/i), { target: { value: 'ghp_test_token_123456' } });
    fireEvent.change(screen.getByPlaceholderText(/Choose Master Passphrase/i), { target: { value: 'passphrase123' } });
    fireEvent.click(screen.getByRole('button', { name: /Encrypt & Save into Vault/i }));
    await waitFor(() => {
      // Tab switches or vault locks cleanly
      expect(screen.getByRole('button', { name: /GitHub Sync & Commit/i })).toBeTruthy();
    });
    fireEvent.click(screen.getByRole('button', { name: /GitHub Sync & Commit/i }));

    // SecretsManager: invalid passphrase -> valid unlock -> store secret -> export JSON -> budgets -> profiles
    fireEvent.change(screen.getByPlaceholderText(/Master passphrase \(min 4 chars\)/i), { target: { value: '12' } });
    fireEvent.click(screen.getByRole('button', { name: /Unlock Vault/i }));
    expect(screen.getByText(/Passphrase must be at least 4 characters/i)).toBeTruthy();
    fireEvent.change(screen.getByPlaceholderText(/Master passphrase \(min 4 chars\)/i), { target: { value: 'secret-pass' } });
    fireEvent.click(screen.getByRole('button', { name: /Unlock Vault/i }));
    await waitFor(() => expect(screen.getByRole('button', { name: /Encrypt & Save to Vault/i })).toBeTruthy());

    fireEvent.change(screen.getByPlaceholderText(/Enter API key or Bearer token/i), { target: { value: 'nvapi-key-999' } });
    fireEvent.click(screen.getByRole('button', { name: /Encrypt & Save to Vault/i }));
    await waitFor(() => expect(screen.getByTitle(/Delete secret/i)).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /Export JSON \(Safe\)/i }));
    fireEvent.click(screen.getByTitle(/Delete secret/i));

    fireEvent.click(screen.getByRole('button', { name: /Token Budgets/i }));
    fireEvent.click(screen.getByRole('button', { name: /Export CSV/i }));
    fireEvent.click(screen.getByRole('button', { name: /AI Resource Profiles/i }));
    await waitFor(() => expect(screen.getByText(/Hardware-Aware AI Profile/i)).toBeTruthy());

    // ChatPanel: toggle sessions, provider/model select, send message, export
    fireEvent.click(screen.getByTitle(/Show Sessions/i));
    fireEvent.click(screen.getByTitle(/New Conversation/i));
    fireEvent.change(screen.getByLabelText(/Select AI Provider/i), { target: { value: 'no-ai' } });
    const chatBox = screen.getByPlaceholderText(/Message assistant|Ask about Lean|Type a message|\//i);
    fireEvent.change(chatBox, { target: { value: '/prove 1 + 1 = 2' } });
    fireEvent.keyDown(chatBox, { key: 'Enter', shiftKey: false });
    fireEvent.click(screen.getByTitle(/Export Conversation JSON/i));

    // FiveTierMemoryDrawer: clear cache + archive current + restore
    await waitFor(() => expect(screen.getByRole('button', { name: /Archivia "EulerPrime"/i })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /Svuota Cache AST/i }));
    fireEvent.click(screen.getByRole('button', { name: /Archivia "EulerPrime"/i }));
    await waitFor(() => expect(screen.getByRole('button', { name: /Ripristina nel Workspace/i })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /Ripristina nel Workspace/i }));
    await waitFor(() => expect(onRestoreProject).toHaveBeenCalled());

    // RecommendationsPanel: rescan, dismiss, review & apply -> confirm
    fireEvent.click(screen.getByRole('button', { name: /Rescan Signals/i }));
    const reviewBtns = screen.queryAllByRole('button', { name: /Review & Apply/i });
    if (reviewBtns.length > 0) {
      fireEvent.click(reviewBtns[0]!);
      fireEvent.click(screen.getByRole('button', { name: /Confirm & Apply/i }));
    }

    // GalleryModal: search & filter & select
    fireEvent.change(screen.getByPlaceholderText(/Search by topic, tactic, tag/i), { target: { value: '' } });
    fireEvent.click(screen.getAllByRole('button', { name: /^Python$/i })[0]!);
    fireEvent.click(screen.getAllByRole('button', { name: /^All$/i })[0]!);
    fireEvent.click(screen.getAllByRole('button', { name: /Load into Studio/i })[0]!);
    expect(onSelectExample).toHaveBeenCalled();

    // NewProjectModal: category tab + create
    fireEvent.click(screen.getByRole('button', { name: /^lean4$/i }));
    fireEvent.click(screen.getByRole('button', { name: /Create & Initialize Project/i }));
    await waitFor(() => expect(onProjectCreated).toHaveBeenCalled());

    // ArchonPanel: checkbox + toggle enable/disable
    fireEvent.click(screen.getByLabelText(/may cost up to \$600\/week/i));
    fireEvent.click(screen.getByRole('button', { name: /Enable Archon Horizon/i }));
    expect(screen.getByText(/Archon Horizon active/i)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Disable Archon Horizon/i }));

    // McpToolsDrawer: switch tabs, search, inspect schema
    fireEvent.change(screen.getByPlaceholderText(/Search client tools/i), { target: { value: 'goal' } });
    const inspectBtns = screen.queryAllByRole('button', { name: /Ispeziona schema/i });
    if (inspectBtns.length > 0) fireEvent.click(inspectBtns[0]!);
    fireEvent.click(screen.getByRole('button', { name: /Server Hub Tools/i }));
    const serverInspectBtns = screen.queryAllByRole('button', { name: /Ispeziona schema/i });
    if (serverInspectBtns.length > 0) fireEvent.click(serverInspectBtns[0]!);
  });
});
