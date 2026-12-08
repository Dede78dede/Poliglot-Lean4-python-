// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, act } from '@testing-library/react';
import * as fflate from 'fflate';
import { AuthProvider } from '../../src/context/AuthContext';
import { PyodideProvider } from '../../src/context/PyodideContext';
import { ProjectProvider, useProjectContext } from '../../src/context/ProjectContext';
import { StorageProvider, useStorageProvider } from '../../src/context/StorageContext';
import { FemevDrawer } from '../../src/components/femev/FemevDrawer';
import { FileExplorer } from '../../src/components/project/FileExplorer';
import { MonacoTabs } from '../../src/components/project/MonacoTabs';
import { BlueprintWorkspaceModal } from '../../src/components/collaboration/BlueprintWorkspaceModal';
import { AutoCorrectionPanel } from '../../src/components/autocorrect/AutoCorrectionPanel';
import { ChatPanel } from '../../src/components/chat/ChatPanel';
import { CollaborationPanel } from '../../src/components/collaboration/CollaborationPanel';
import { InteractionPanel } from '../../src/components/interaction/InteractionPanel';
import { McpToolsDrawer } from '../../src/components/mcp/McpToolsDrawer';
import { ProjectDiscoveryModal } from '../../src/components/discovery/ProjectDiscoveryModal';
import { StorageModal } from '../../src/components/storage/StorageModal';
import { sharedWorkspaceClient } from '../../src/services/collaboration/blueprint-workspace-client';
import { MonacoYjsAdapter } from '../../src/services/collaboration/monaco-yjs-adapter';
import { multiKernelVerifier, PARANOID_KERNELS } from '../../src/services/verification/multi-kernel-verifier';
import { chatStore } from '../../src/services/chat/chat-store';
import { featureFlagRegistry } from '../../src/services/flags/feature-flag-registry';
import { sidePanelStore } from '../../src/services/shell/side-panel-store';
import { projectRepository } from '../../src/services/project-repository';
import { pyodideBuildService } from '../../src/services/discovery/pyodide-build-service';
import { archiveService } from '../../src/services/files/archive-service';
import { localFsProvider } from '../../src/services/storage/local-fs-provider';
import { githubProvider } from '../../src/services/storage/github-provider';
import { tokenVault } from '../../src/services/storage/webcrypto-keystore';
import type { Project } from '../../src/types/projects';
import type { ArchonWorkspace, BlueprintNode } from '../../shared/types/blueprint';

vi.mock('@monaco-editor/react', () => ({
  __esModule: true,
  default: ({ value, onChange }: { value?: string; onChange?: (v: string) => void }) => (
    <textarea data-testid="mock-monaco-panels" value={value ?? ''} onChange={(e) => onChange?.(e.target.value)} />
  ),
}));

class FakeResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

class FakeWorker {
  public onmessage: ((ev: MessageEvent) => void) | null = null;
  public onerror: ((ev: ErrorEvent) => void) | null = null;
  private readonly listeners = new Set<(ev: MessageEvent) => void>();
  constructor() {
    setTimeout(() => this.emit({ type: 'PYODIDE_READY' }), 0);
  }
  private emit(data: unknown) {
    const ev = { data } as MessageEvent;
    this.onmessage?.(ev);
    for (const l of this.listeners) l(ev);
  }
  addEventListener(t: string, fn: (ev: MessageEvent) => void) {
    if (t === 'message') this.listeners.add(fn);
  }
  removeEventListener(t: string, fn: (ev: MessageEvent) => void) {
    if (t === 'message') this.listeners.delete(fn);
  }
  postMessage(msg: { type: string }) {
    if (msg.type === 'EXECUTE') {
      setTimeout(
        () =>
          this.emit({
            type: 'EXECUTION_RESULT',
            payload: { stdout: 'pipeline py ok\n', stderr: '', exitCode: 0, durationMs: 2, simulated: false },
          }),
        0,
      );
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
  constructor() {
    setTimeout(() => this.onopen?.(), 0);
  }
  addEventListener() {}
  removeEventListener() {}
  send() {}
  close() {
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.();
  }
}

const SAMPLE_PROJECT: Project = {
  id: 'proj-wave6-panels',
  name: 'Wave6Panels',
  type: 'mixed',
  files: [
    { path: 'src/Main.lean', content: 'theorem t : 1 + 1 = 2 := by sorry\n', language: 'lean4', isDirty: true },
    { path: 'src/util.py', content: 'def square(x):\n    return x * x\n', language: 'python', isDirty: false },
    { path: 'notes.txt', content: 'plain text notes', language: 'text', isDirty: false },
  ],
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
};

function Providers({ children }: { readonly children: React.ReactNode }) {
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

describe('Frontend Wave 6 Panels, Modals, Drawers & Contexts Closure', () => {
  beforeEach(() => {
    featureFlagRegistry.reset();
    sidePanelStore.setViewMode('explorer', 'tree');
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
    vi.stubGlobal('Worker', FakeWorker);
    vi.stubGlobal('WebSocket', FakeWebSocket);
    URL.createObjectURL = vi.fn(() => 'blob:panels-wave6');
    URL.revokeObjectURL = vi.fn();
    Element.prototype.scrollIntoView = vi.fn();
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
    });
  });

  afterEach(() => {
    cleanup();
    featureFlagRegistry.reset();
    tokenVault.clear();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('covers FemevDrawer 7 tabs, workflow stepper, LeanFlow/LaTeX/DeepScreen, PastaLean, LeanCert & Lungo modal', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 })));
    const onApplyCodeToEditor = vi.fn();

    const { container } = render(<FemevDrawer isOpen={true} onClose={vi.fn()} onApplyCodeToEditor={onApplyCodeToEditor} />);

    // Workflow tab: Stepper + Phase 1 -> 2 -> 3 -> 4
    fireEvent.click(screen.getByRole('button', { name: /Run Python Simulation/i }));
    await waitFor(() => expect(screen.getByRole('button', { name: /Advance to Conjecture/i })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /Advance to Conjecture/i }));
    await waitFor(() => expect(screen.getByRole('button', { name: /Validate via Veriphy CAS/i })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /Validate via Veriphy CAS/i }));
    await waitFor(() => expect(screen.getByRole('button', { name: /Verify 6-Kernel Consensus/i })).toBeTruthy());
    // Real fail-closed client check first
    fireEvent.click(screen.getByRole('button', { name: /Verify 6-Kernel Consensus/i }));
    await waitFor(() => expect(screen.getByText(/Awaiting 6-kernel multi-checker consensus run/i)).toBeTruthy());

    // Now test Phase 4 certified consensus display branch
    const mkSpy = vi.spyOn(multiKernelVerifier, 'verifyMultiKernel').mockResolvedValueOnce({
      verified: true,
      multiKernelStatus: 'consensus',
      kernelsUsed: [...PARANOID_KERNELS],
      paranoidCheckPassed: true,
      cve2026_72844Status: 'not_affected',
      kernelDisagreements: [],
      kernelStatuses: PARANOID_KERNELS.map((k) => ({
        kernelName: k,
        status: 'passed',
        language: k === 'nanoda' ? 'haskell' : k === 'con-ron' ? 'rust' : k === 'lean4lean' || k === 'con-leche' ? 'lean4' : 'cpp',
        executionTimeMs: 4,
      })),
      certificate: {
        seal: 'SEAL_KERNEL_VERIFIED_TIER5',
        verifiedAt: Date.now(),
        contentHash: 'sha256:wave6femev',
        kernelCheckPassed: true,
        paranoidCheckPassed: true,
        multiKernelStatus: 'consensus',
      },
    });
    fireEvent.click(screen.getByRole('button', { name: /Verify 6-Kernel Consensus/i }));
    await waitFor(() => expect(screen.getByText(/6\/6 Kernels Agreed/i)).toBeTruthy());
    mkSpy.mockRestore();

    // LeanFlow & LaTeX tab: Formalize -> AutoProve -> Deep Screen + Copy/Apply
    fireEvent.click(screen.getByRole('button', { name: /LeanFlow & LaTeX/i }));
    fireEvent.change(screen.getByTitle(/Lean project \/ paper identifier/i), { target: { value: 'euclid_paper' } });
    fireEvent.click(screen.getByRole('button', { name: /^Formalize$/i }));
    await waitFor(() => expect(screen.getByText(/span Alignment Ledger/i)).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /AutoProve/i }));
    await waitFor(() => expect(screen.getByRole('button', { name: /AutoProve/i })).toBeTruthy());
    fireEvent.change(screen.getByTitle(/Deep Screen budget cap/i), { target: { value: '5' } });
    fireEvent.click(screen.getByRole('button', { name: /Deep Screen/i }));
    await waitFor(() => expect(screen.getByText(/Deep Consensus/i)).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /Apply to Editor/i }));
    fireEvent.click(screen.getByRole('button', { name: /^Copy$/i }));

    // PastaLean tab
    fireEvent.click(screen.getByRole('button', { name: /^PastaLean$/i }));
    fireEvent.change(container.querySelector('textarea')!, { target: { value: 'def inc(n: int) -> int:\n    return n + 1\n' } });
    fireEvent.click(screen.getByRole('button', { name: /Translate AST/i }));
    await waitFor(() => expect(screen.getByText(/Apply Generated\.lean to Editor/i)).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /Apply Generated\.lean to Editor/i }));
    fireEvent.click(screen.getByRole('button', { name: /Apply Proofs\.lean to Editor/i }));
    for (const cpy of screen.getAllByRole('button', { name: /^Copy$/i })) {
      fireEvent.click(cpy);
    }

    // LeanCert tab: toggle radios + Verify Bounds
    fireEvent.click(screen.getByRole('button', { name: /^LeanCert$/i }));
    fireEvent.change(screen.getByPlaceholderText(/sin\(x\) < 1/i), { target: { value: 'x^2 >= 0' } });
    fireEvent.click(screen.getByDisplayValue('taylor-model'));
    fireEvent.click(screen.getByDisplayValue('solver'));
    fireEvent.click(screen.getByRole('button', { name: /Verify Bounds/i }));
    await waitFor(() => expect(screen.getByText(/Certificate Inspection/i)).toBeTruthy());

    // Paperproof, Timeline, 6-Kernel tabs + Lungo modal
    fireEvent.click(screen.getByRole('button', { name: /^Paperproof$/i }));
    fireEvent.click(screen.getByRole('button', { name: /^Timeline$/i }));
    fireEvent.click(screen.getByRole('button', { name: /^6-Kernel$/i }));
    fireEvent.click(screen.getByTitle(/Export verified Lean theorems via Lungo/i));
    fireEvent.click(screen.getByTitle(/Close Drawer/i));
    expect(onApplyCodeToEditor).toHaveBeenCalled();
  });

  it('covers FileExplorer delete confirm/cancel/F2/archive error + MonacoTabs Ctrl+W / context close actions / drag-drop', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 401 })));

    let projCtx!: ReturnType<typeof useProjectContext>;
    function Harness() {
      projCtx = useProjectContext();
      return (
        <>
          <FileExplorer onImportZipClick={vi.fn()} />
          <MonacoTabs onNewFileClick={() => void projCtx.createFile('extra.lean', 'theorem e : True := trivial')} onSplitToggle={vi.fn()} />
        </>
      );
    }

    render(
      <Providers>
        <Harness />
      </Providers>,
    );

    await act(async () => {
      await projCtx.loadProject(SAMPLE_PROJECT);
      projCtx.openFile('src/util.py');
      projCtx.openFile('notes.txt');
    });

    // Trigger ZIP creation error path & dismiss banner
    const zipErrSpy = vi.spyOn(archiveService, 'createArchive').mockImplementationOnce(() => {
      throw new Error('Zip buffer overflow');
    });
    fireEvent.click(screen.getByRole('button', { name: /Create ZIP Archive/i }));
    expect(screen.getByText(/Zip buffer overflow/i)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Dismiss/i }));
    zipErrSpy.mockRestore();

    // Context menu -> Delete -> Cancel -> Delete -> Confirm
    fireEvent.contextMenu(screen.getAllByText('notes.txt')[0]!, { clientX: 20, clientY: 20 });
    await waitFor(() => expect(screen.getByRole('menu', { name: /Explorer Context Menu/i })).toBeTruthy());
    fireEvent.click(screen.getByRole('menuitem', { name: /Delete \(Move to Trash\)/i }));
    fireEvent.click(screen.getByRole('button', { name: /^Cancel$/i }));

    fireEvent.contextMenu(screen.getAllByText('notes.txt')[0]!, { clientX: 20, clientY: 20 });
    fireEvent.click(screen.getByRole('menuitem', { name: /Delete \(Move to Trash\)/i }));
    fireEvent.click(screen.getByRole('button', { name: /^Confirm$/i }));

    // Keyboard F2 rename Escape + DragLeave on folder
    const utilNode = screen.getAllByText('util.py')[0]!;
    fireEvent.keyDown(utilNode.closest('[role="button"]')!, { key: 'F2' });
    fireEvent.keyDown(screen.getByDisplayValue('util.py'), { key: 'Escape' });
    const srcFolder = screen.getAllByText('src')[0]!;
    fireEvent.dragOver(srcFolder);
    fireEvent.dragLeave(srcFolder);

    // MonacoTabs: drag-drop reorder + context menu Close Saved / Close Others / Close to Right / Close + Ctrl+W
    await act(async () => {
      await projCtx.createFile('a.py', 'a=1');
      await projCtx.createFile('b.py', 'b=2');
      await projCtx.createFile('c.py', 'c=3');
    });
    const tabs = screen.getAllByRole('tab');
    fireEvent.dragStart(tabs[0]!, { dataTransfer: { setData: vi.fn() } });
    fireEvent.dragOver(tabs[1]!);
    fireEvent.drop(tabs[1]!);

    fireEvent.contextMenu(tabs[0]!, { clientX: 10, clientY: 10 });
    fireEvent.click(screen.getByRole('menuitem', { name: /Close to the Right/i }));

    fireEvent.keyDown(window, { key: 't', ctrlKey: true, shiftKey: true });
    const remainingTabs = screen.getAllByRole('tab');
    if (remainingTabs.length > 0) {
      fireEvent.contextMenu(remainingTabs[0]!, { clientX: 10, clientY: 10 });
      fireEvent.click(screen.getByRole('menuitem', { name: /Close Others/i }));
    }
    fireEvent.keyDown(window, { key: 'w', ctrlKey: true });
  });

  it('covers BlueprintWorkspaceModal (filters, zoom, claim/release/verify, tabs) & AutoCorrectionPanel (L1-L5 Python & Lean)', async () => {
    const sampleNodes: BlueprintNode[] = [
      {
        id: 'Ax1',
        name: 'BaseAxiom',
        kind: 'definition',
        language: 'lean4',
        filePath: 'Base.lean',
        lineRange: { start: 1, end: 4 },
        signature: 'def base := 1',
        status: 'unproven',
        code: 'def base := 1',
        contentHash: 'h1',
        complexityWeight: 1,
        layer: 0,
      },
      {
        id: 'Thm2',
        name: 'MainTheorem',
        kind: 'theorem',
        language: 'lean4',
        filePath: 'Main.lean',
        lineRange: { start: 5, end: 12 },
        signature: 'theorem main : True := trivial',
        status: 'claimed',
        claim: { userId: 'u1', userName: 'Ada', agentType: 'human', claimedAt: new Date().toISOString(), notes: 'working' },
        code: 'theorem main : True := trivial',
        contentHash: 'h2',
        complexityWeight: 3,
        layer: 1,
      },
    ];
    const mockWs: ArchonWorkspace = {
      id: 'ws-demo',
      name: 'Demo Blueprint',
      description: 'Test DAG',
      toolchain: 'v4.35.0',
      repositoryUrl: 'https://example.test/repo',
      nodes: sampleNodes,
      edges: [{ id: 'e1', from: 'Ax1', to: 'Thm2', role: 'proof_dependency', description: 'uses' }],
      collaborators: [
        { userId: 'u1', userName: 'Ada', userColor: '#3b82f6', status: 'editing', activeNodeId: 'Ax1', lastSeen: new Date().toISOString() },
      ],
      roadmap: [{ id: 'm1', title: 'Milestone 1', description: 'Prove base', completed: false, targetNodeIds: ['Ax1'] }],
      ledger: [
        {
          seq: 1,
          type: 'node_claimed',
          nodeId: 'Thm2',
          timestamp: new Date().toISOString(),
          author: { id: 'u1', name: 'Ada', role: 'human' },
          integrityHash: 'sha256:abc',
          payload: {},
        },
      ],
    };

    vi.spyOn(sharedWorkspaceClient, 'fetchWorkspaces').mockResolvedValue([
      { id: 'ws-demo', name: 'Demo Blueprint', description: 'Demo', nodeCount: 2, verifiedCount: 0, completionPercent: 0 },
    ]);
    vi.spyOn(sharedWorkspaceClient, 'fetchWorkspace').mockResolvedValue(mockWs);
    vi.spyOn(sharedWorkspaceClient, 'connect').mockImplementation(() => {});
    vi.spyOn(sharedWorkspaceClient, 'subscribe').mockImplementation((cb) => {
      cb({ type: 'connection_status', payload: { status: 'connected' } });
      return () => {};
    });
    vi.spyOn(sharedWorkspaceClient, 'claimNode').mockResolvedValue({ success: true, node: { ...sampleNodes[0]!, status: 'claimed' } });
    vi.spyOn(sharedWorkspaceClient, 'releaseNode').mockResolvedValue({ success: true, node: { ...sampleNodes[1]!, status: 'unproven', claim: undefined } });
    vi.spyOn(sharedWorkspaceClient, 'verifyNode').mockResolvedValue({ success: true, node: { ...sampleNodes[0]!, status: 'kernel_verified' } });

    const onOpenInEditor = vi.fn();
    render(<BlueprintWorkspaceModal isOpen={true} onClose={vi.fn()} onOpenInEditor={onOpenInEditor} />);

    await waitFor(() => expect(screen.getByText('BaseAxiom')).toBeTruthy());

    // Search, filters, zoom
    fireEvent.change(screen.getByPlaceholderText(/Search theorems/i), { target: { value: 'Base' } });
    fireEvent.change(screen.getByPlaceholderText(/Search theorems/i), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: /^unproven$/i }));
    fireEvent.click(screen.getByRole('button', { name: /^All Nodes$/i }));
    fireEvent.click(screen.getByRole('button', { name: /^\+$/ }));
    fireEvent.click(screen.getByRole('button', { name: /^-$/ }));
    fireEvent.click(screen.getByRole('button', { name: /^Reset$/i }));

    // Claim & Verify & Open in editor
    fireEvent.click(screen.getByRole('button', { name: /Claim Obligation/i }));
    await waitFor(() => expect(screen.getByRole('button', { name: /Release Claim/i })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /Release Claim/i }));
    fireEvent.click(screen.getByRole('button', { name: /Verify in Kernel/i }));
    await waitFor(() => expect(screen.getByText(/Kernel verified/i)).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /Open in Monaco Editor/i }));

    // Ledger & Harness tabs
    fireEvent.click(screen.getByRole('button', { name: /Shared Ledger & Roadmap/i }));
    fireEvent.click(screen.getByRole('button', { name: /AI Agent Seam/i }));
    cleanup();

    // AutoCorrectionPanel Python + Lean all 5 levels
    let modeStatus: 'ok' | '503' | '403' | '429' | 'contract_fail' = 'ok';
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const u = String(input);
        if (modeStatus === '503') return new Response(JSON.stringify({ message: 'Offline' }), { status: 503 });
        if (modeStatus === '403') return new Response(JSON.stringify({ message: 'Forbidden' }), { status: 403 });
        if (modeStatus === '429') return new Response(JSON.stringify({ retryAfter: 30 }), { status: 429 });

        if (u.includes('/autocorrect/deterministic')) {
          return new Response(
            JSON.stringify({ result: { correctedCode: 'def f():\n    return 1\n', appliedRules: ['F401'], engine: 'ruff' } }),
            { status: 200 },
          );
        }
        if (u.includes('/autocorrect/python-feedback')) {
          return new Response(
            JSON.stringify({ result: { repairedCode: 'def f() -> int:\n    return 1\n', diagnostics: [], appliedFixes: ['ret'] } }),
            { status: 200 },
          );
        }
        if (u.includes('/autocorrect/feedback-loop')) {
          return new Response(JSON.stringify({ result: { repairedCode: 'theorem t : True := trivial', attempts: 1, closedBy: 'trivial' } }), { status: 200 });
        }
        if (u.includes('/autocorrect/python-specialized')) {
          return new Response(
            JSON.stringify({
              result: {
                repairedCode: 'def f() -> int: return 1',
                contractGatePassed: modeStatus !== 'contract_fail',
                reason: 'Contract diverged',
                workerReports: [{ workerName: 'TypeTamer', description: 'Added return annotation' }],
              },
            }),
            { status: 200 },
          );
        }
        if (u.includes('/autocorrect/specialized')) {
          return new Response(JSON.stringify({ result: { repairedProof: 'theorem t : True := trivial' } }), { status: 200 });
        }
        if (u.includes('/autocorrect/cloud')) {
          return new Response(JSON.stringify({ result: { repairedProof: 'theorem t : True := trivial', passesApplied: [{ name: 'insert_sorries' }] } }), { status: 200 });
        }
        if (u.includes('/autocorrect/certified-cas')) {
          return new Response(JSON.stringify({ result: { kernelVerified: true, synthesizedTacticBlock: 'ring' } }), { status: 200 });
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );

    const onApplyFix = vi.fn();
    const { rerender } = render(
      <AutoCorrectionPanel isOpen={true} onClose={vi.fn()} currentCode={'import os\ndef f(x=[]):\n  pass'} language="python" onApplyFix={onApplyFix} />,
    );

    // L1 Python + Apply Preview
    fireEvent.click(screen.getByText(/Allow Unsafe Fixes/i));
    fireEvent.click(screen.getByRole('button', { name: /Run Deterministic Ruff Fixer/i }));
    await waitFor(() => expect(screen.getByRole('button', { name: /Apply Fix to Workspace/i })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /Apply Fix to Workspace/i }));

    // L2 Python
    fireEvent.click(screen.getByRole('button', { name: /L2\s*Feedback-Loop/i }));
    fireEvent.click(screen.getByRole('button', { name: /Run Feedback-Loop Auto-Repair/i }));
    await waitFor(() => expect(screen.getByText(/L2 Python: Injected/i)).toBeTruthy());

    // L3 Python pass + contract fail
    fireEvent.click(screen.getByRole('button', { name: /L3\s*Specialized Models/i }));
    fireEvent.click(screen.getByRole('button', { name: /Run Specialized Model Repair/i }));
    await waitFor(() => expect(screen.getByText(/Behavioral Contract Gate/i)).toBeTruthy());
    modeStatus = 'contract_fail';
    fireEvent.click(screen.getByRole('button', { name: /Run Specialized Model Repair/i }));
    await waitFor(() => expect(screen.getByText(/Contract diverged/i)).toBeTruthy());
    modeStatus = 'ok';

    // Rerender in Lean4 mode for L1 quick fix, L2 200/503, L3 200, L4 consent/403/429/200, L5 503/200
    rerender(
      <AutoCorrectionPanel
        isOpen={true}
        onClose={vi.fn()}
        currentCode={'theorem t : True := by sorry'}
        language="lean4"
        onApplyFix={onApplyFix}
        compilerOutput="Try this: exact trivial"
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /L1\s*Deterministic/i }));
    fireEvent.click(screen.getByRole('button', { name: /Fix All in File/i }));

    fireEvent.click(screen.getByRole('button', { name: /L2\s*Feedback-Loop/i }));
    fireEvent.click(screen.getByRole('button', { name: /Run Feedback-Loop Auto-Repair/i }));
    await waitFor(() => expect(screen.getByText(/L2 LeanProbe/i)).toBeTruthy());
    modeStatus = '503';
    fireEvent.click(screen.getByRole('button', { name: /Run Feedback-Loop Auto-Repair/i }));
    await waitFor(() => expect(screen.getByText(/LeanProbe compiler daemon offline/i)).toBeTruthy());
    modeStatus = 'ok';

    fireEvent.click(screen.getByRole('button', { name: /L3\s*Specialized Models/i }));
    fireEvent.click(screen.getByRole('button', { name: /Run Specialized Model Repair/i }));
    await waitFor(() => expect(screen.getByText(/L3 Leanstral/i)).toBeTruthy());

    fireEvent.click(screen.getByRole('button', { name: /L4\s*Cloud Metaprogramming/i }));
    fireEvent.click(screen.getByText(/I consent to sending this proof buffer/i));
    modeStatus = '429';
    fireEvent.click(screen.getByRole('button', { name: /Execute AXLE Cloud Repair/i }));
    await waitFor(() => expect(screen.getByText(/AXLE Rate Limit reached/i)).toBeTruthy());
    modeStatus = 'ok';
    fireEvent.click(screen.getByRole('button', { name: /Execute AXLE Cloud Repair/i }));
    await waitFor(() => expect(screen.getByText(/L4 AXLE Cloud/i)).toBeTruthy());

    fireEvent.click(screen.getByRole('button', { name: /L5\s*Certified CAS/i }));
    fireEvent.click(screen.getByRole('button', { name: /Certify Algebraic Goal via Veriphy/i }));
    await waitFor(() => expect(screen.getByText(/L5 Veriphy/i)).toBeTruthy());
  });

  it('covers ChatPanel, CollaborationPanel, InteractionPanel, McpToolsDrawer, ProjectDiscoveryModal, StorageContext & ProjectContext', async () => {
    featureFlagRegistry.set('ENABLE_YJS_COLLABORATION', true);
    featureFlagRegistry.set('ENABLE_AGENTIC_AUTOMATION', true);
    pyodideBuildService.setFeatureEnabled(true);

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const u = String(input);
        if (u.includes('/api/v1/lean/execute')) {
          return new Response(JSON.stringify({ stdout: 'lean step ok', stderr: '', exitCode: 0, durationMs: 5, verified: true, simulated: false }), { status: 200 });
        }
        if (u.includes('/api/v1/discovery')) {
          return new Response(JSON.stringify({ packages: [] }), { status: 200 });
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );

    vi.spyOn(MonacoYjsAdapter, 'connectSession').mockResolvedValue({
      applyLocalText: vi.fn(),
      destroy: vi.fn(),
    } as unknown as Awaited<ReturnType<typeof MonacoYjsAdapter.connectSession>>);

    let projCtx!: ReturnType<typeof useProjectContext>;
    let storCtx!: ReturnType<typeof useStorageProvider>;

    function CtxBridge() {
      projCtx = useProjectContext();
      storCtx = useStorageProvider();
      return null;
    }

    render(
      <Providers>
        <CtxBridge />
        <ChatPanel />
        <CollaborationPanel activeDocId="Main.lean" bufferContent="theorem x : True := trivial" />
        <InteractionPanel />
        <McpToolsDrawer isOpen={true} onClose={vi.fn()} />
        <ProjectDiscoveryModal isOpen={true} onClose={vi.fn()} onImportProject={vi.fn()} />
        <StorageModal />
      </Providers>,
    );

    await act(async () => {
      await projectRepository.saveProject(SAMPLE_PROJECT);
      await projCtx.loadProject(SAMPLE_PROJECT);
    });

    // ChatPanel: sessions sidebar, provider switch (no-ai), slash autocomplete, send message, export
    fireEvent.click(screen.getByTitle(/Show Sessions/i));
    fireEvent.click(screen.getByTitle(/New Conversation/i));
    fireEvent.change(screen.getByLabelText(/Select AI Provider/i), { target: { value: 'no-ai' } });
    fireEvent.change(screen.getByLabelText(/Chat prompt or slash command/i), { target: { value: '/' } });
    fireEvent.click(screen.getByRole('button', { name: /\/prove/i }));
    fireEvent.keyDown(screen.getByLabelText(/Chat prompt or slash command/i), { key: 'Enter' });
    fireEvent.click(screen.getByTitle(/Export Conversation JSON/i));
    chatStore.stopGeneration();

    // CollaborationPanel connect & disconnect
    fireEvent.change(screen.getByLabelText(/Room Identifier/i), { target: { value: 'room-42' } });
    fireEvent.click(screen.getByRole('button', { name: /^Connect$/i }));
    await waitFor(() => expect(MonacoYjsAdapter.connectSession).toHaveBeenCalled());

    // InteractionPanel run + template switch + data tab
    fireEvent.click(screen.getByRole('button', { name: /Run Pipeline/i }));
    await waitFor(() => expect(screen.getAllByText(/Pipeline/i).length).toBeGreaterThan(0));
    fireEvent.click(screen.getByRole('button', { name: /Session Data/i }));

    // McpToolsDrawer tabs, category filters, search & schema toggle
    fireEvent.click(screen.getByRole('button', { name: /Server Hub Tools/i }));
    fireEvent.click(screen.getByRole('button', { name: /LSP Client Tools/i }));
    fireEvent.click(screen.getByRole('button', { name: /Proof State/i }));
    fireEvent.change(screen.getByPlaceholderText(/Search client tools/i), { target: { value: 'goal' } });
    const inspectSchemaBtns = screen.getAllByRole('button', { name: /Ispeziona schema/i });
    if (inspectSchemaBtns[0]) fireEvent.click(inspectSchemaBtns[0]);

    // ProjectDiscoveryModal expand + import + pyodide build modal
    const inspectDeps = await waitFor(
      () => screen.getAllByRole('button', { name: /Ispeziona dipendenze/i }),
      { timeout: 3000 },
    );
    if (inspectDeps[0]) fireEvent.click(inspectDeps[0]);
    const pyBuildBtns = screen.queryAllByRole('button', { name: /Richiedi pyodide-build/i });
    if (pyBuildBtns[0]) fireEvent.click(pyBuildBtns[0]);
    const importBtns = screen.getAllByRole('button', { name: /Importa Progetto/i });
    if (importBtns[0]) fireEvent.click(importBtns[0]);

    // StorageContext & ProjectContext programmatic APIs (selectLocalFolder, vault, device flow, push/pull, zip import)
    vi.spyOn(localFsProvider, 'promptSelectDirectory').mockResolvedValue({ success: true, data: { folderName: 'local-lean' } } as never);
    vi.spyOn(localFsProvider, 'readProjectFromDirectory').mockResolvedValue({ success: true, data: SAMPLE_PROJECT } as never);
    vi.spyOn(localFsProvider, 'saveProject').mockResolvedValue({ success: true } as never);
    vi.spyOn(localFsProvider, 'checkSyncStatus').mockResolvedValue({ status: 'synced', diffs: [] } as never);
    vi.spyOn(githubProvider, 'getUserProfile').mockResolvedValue({ success: true, data: { login: 'ada', name: 'Ada', avatarUrl: '' } } as never);
    vi.spyOn(githubProvider, 'listRepositories').mockResolvedValue({ success: true, data: [{ owner: 'ada', name: 'lean-proofs', defaultBranch: 'main' }] } as never);
    vi.spyOn(githubProvider, 'commitAndPush').mockResolvedValue({ success: true, data: { commitSha: 'abcdef123456', filesCommitted: 2 } } as never);
    vi.spyOn(githubProvider, 'pullProject').mockResolvedValue({ success: true, data: SAMPLE_PROJECT } as never);
    vi.spyOn(githubProvider, 'checkSyncStatus').mockResolvedValue({ status: 'synced', diffs: [] } as never);
    vi.spyOn(tokenVault, 'encrypt').mockResolvedValue({ iv: 'a', salt: 'b', ciphertext: 'c' } as never);
    vi.spyOn(tokenVault, 'decrypt').mockResolvedValue('ghp_unlocked');
    vi.spyOn(tokenVault, 'getStoredPayload').mockReturnValue({ iv: 'a', salt: 'b', ciphertext: 'c' } as never);

    await act(async () => {
      await storCtx.selectLocalFolder();
      await storCtx.syncCurrentProject();
      storCtx.disconnectLocalFolder();
      await storCtx.saveTokenToVault('ghp_secret', 'passphrase123');
      await storCtx.unlockVault('passphrase123');
      await storCtx.setGitHubRepoTarget('ada', 'lean-proofs', 'main');
      await storCtx.pushToGitHub('Wave6 commit');
      await storCtx.pullFromGitHub('ada', 'lean-proofs', 'main');
      storCtx.lockVault();
      storCtx.clearVault();
      await projCtx.togglePinProject(SAMPLE_PROJECT.id);
    });

    // ProjectContext invalid ZIP + valid ZIP import
    const badZipFile = new File([new Uint8Array([1, 2, 3])], 'corrupt.zip', { type: 'application/zip' });
    Object.defineProperty(badZipFile, 'arrayBuffer', { value: async () => new Uint8Array([1, 2, 3]).buffer });
    const goodZipBytes = fflate.zipSync({
      'src/Main.lean': new TextEncoder().encode('theorem m : True := trivial'),
      'src/app.py': new TextEncoder().encode('print("hi")'),
    });
    const goodZipFile = new File([goodZipBytes as unknown as BlobPart], 'valid_mix.zip', { type: 'application/zip' });
    Object.defineProperty(goodZipFile, 'arrayBuffer', { value: async () => goodZipBytes.buffer });

    await act(async () => {
      const badRes = await projCtx.importZipFile(badZipFile);
      expect(badRes.success).toBe(false);
      const okRes = await projCtx.importZipFile(goodZipFile);
      expect(okRes.success).toBe(true);
      projCtx.clearError();
      expect(projCtx.getActiveFile()).toBeTruthy();
    });
  });
});
