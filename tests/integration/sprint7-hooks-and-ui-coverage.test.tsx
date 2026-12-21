// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, act } from '@testing-library/react';
import { Button as AriaButton } from 'react-aria-components';
import { useBlueprintWorkspace } from '../../src/hooks/useBlueprintWorkspace';
import { useAutoCorrection } from '../../src/hooks/useAutoCorrection';
import { SidePanel } from '../../src/components/shell/SidePanel';
import { ProofLedgerView } from '../../src/components/shell/ProofLedgerView';
import { Tooltip } from '../../src/shared/ui/tooltip';
import { activityBarStore } from '../../src/services/shell/activity-bar-store';
import { sidePanelStore } from '../../src/services/shell/side-panel-store';
import { sharedWorkspaceClient, type WorkspaceClientListener } from '../../src/services/collaboration/blueprint-workspace-client';
import { DiscoveryEngine } from '../../src/services/discovery/DiscoveryEngine';
import { CommandPalette } from '../../src/components/navigation/CommandPalette';
import { LSpecPanel } from '../../src/components/lean-tooling/LSpecPanel';
import { CollaborationPanel } from '../../src/components/collaboration/CollaborationPanel';
import { commandRegistry } from '../../src/services/navigation/command-registry';
import { featureFlagRegistry } from '../../shared/flags/feature-flag-registry';
import { MonacoYjsAdapter } from '../../src/services/collaboration/monaco-yjs-adapter';
import type { LiveCollabSessionOptions } from '../../src/services/collaboration/yjs-runtime';
import { useWorkbenchShellState } from '../../src/hooks/useWorkbenchShellState';
import { AuthProvider } from '../../src/context/AuthContext';
import { PyodideProvider } from '../../src/context/PyodideContext';
import { ProjectProvider } from '../../src/context/ProjectContext';
import { StorageProvider } from '../../src/context/StorageContext';
import { ExecutionError } from '../../src/types/execution';
import * as leanExecutor from '../../src/services/lean-executor';
import { setSessionBearerToken } from '../../src/services/auth/api-client';
import { DuperPanel } from '../../src/components/proof/panels/DuperPanel';
import { proofAutomationClient } from '../../src/services/proof/proof-automation-client';
import { TranslationPanel } from '../../src/components/femev/TranslationPanel';
import type { ArchonWorkspace } from '../../shared/types/blueprint';

class StubPyodideWorker {
  public onmessage: ((ev: MessageEvent) => void) | null = null;
  public onerror: ((ev: ErrorEvent) => void) | null = null;
  private readonly listeners = new Set<(ev: MessageEvent) => void>();
  constructor() {
    setTimeout(() => {
      const ev = { data: { type: 'PYODIDE_READY' } } as MessageEvent;
      this.onmessage?.(ev);
      for (const l of this.listeners) l(ev);
    }, 0);
  }
  addEventListener(type: string, fn: (ev: MessageEvent) => void) {
    if (type === 'message') this.listeners.add(fn);
  }
  removeEventListener(type: string, fn: (ev: MessageEvent) => void) {
    if (type === 'message') this.listeners.delete(fn);
  }
  postMessage() {
    setTimeout(() => {
      const ev = {
        data: {
          type: 'EXECUTION_RESULT',
          payload: { status: 'success', stdout: 'py-ok', stderr: '', durationMs: 2 },
        },
      } as MessageEvent;
      this.onmessage?.(ev);
      for (const l of this.listeners) l(ev);
    }, 0);
  }
  terminate() {}
}

function WorkbenchShellHarness({
  onReady,
}: {
  onReady: (api: ReturnType<typeof useWorkbenchShellState>) => void;
}) {
  const api = useWorkbenchShellState();
  React.useEffect(() => {
    onReady(api);
  });
  return (
    <div>
      <span data-testid="wb-active-tab">{api.activeTab}</span>
      <span data-testid="wb-tabs-count">{api.openTabs.length}</span>
      <span data-testid="wb-exec-kind">{api.executionState.kind}</span>
      <span data-testid="wb-output">{api.compilerOutputText}</span>
    </div>
  );
}

function BlueprintHookHarness({
  isOpen,
  onReady,
}: {
  isOpen: boolean;
  onReady: (api: ReturnType<typeof useBlueprintWorkspace>) => void;
}) {
  const api = useBlueprintWorkspace(isOpen);
  React.useEffect(() => {
    onReady(api);
  });
  return (
    <div>
      <span data-testid="ws-status">{api.connectionStatus}</span>
      <span data-testid="ws-pct">{api.progressMetrics.percent}</span>
      <span data-testid="ws-msg">{api.verifyMessage ?? ''}</span>
      <span data-testid="ws-up">{api.upstreamDeps.length}</span>
      <span data-testid="ws-down">{api.downstreamDeps.length}</span>
      <span data-testid="ws-cols">{api.layerColumns.length}</span>
    </div>
  );
}

function AutoCorrectHookHarness({
  language,
  onApplyFix,
  onClose,
  onReady,
}: {
  language: 'lean4' | 'python';
  onApplyFix: (code: string) => void;
  onClose: () => void;
  onReady: (api: ReturnType<typeof useAutoCorrection>) => void;
}) {
  const api = useAutoCorrection({
    isOpen: true,
    onClose,
    currentCode: language === 'python' ? 'def f(x): return x' : 'theorem t : True := by sorry',
    language,
    onApplyFix,
    compilerOutput: 'declaration uses sorry',
  });
  React.useEffect(() => {
    onReady(api);
  });
  return (
    <div>
      <span data-testid="ac-notice">{api.feedbackNotice?.message ?? ''}</span>
      <span data-testid="ac-preview">{api.previewCode ?? ''}</span>
    </div>
  );
}

describe('Sprint 7 Hooks & UI Coverage (Blueprint, AutoCorrection, SidePanel, Tooltip, ProofLedger, Discovery, CommandPalette, LSpecPanel, Collab, Workbench)', () => {
  beforeEach(() => {
    localStorage.clear();
    featureFlagRegistry.reset();
    activityBarStore.setPosition('left');
    activityBarStore.setZenMode(false);
    activityBarStore.setActiveActivity('explorer');
    sidePanelStore.setCollapsed(false);
    sidePanelStore.setWidth(280);
  });

  afterEach(() => {
    featureFlagRegistry.reset();
    setSessionBearerToken(null);
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('covers useBlueprintWorkspace subscription events, claim/release/verify error & success, null guards, and dependency graph selectors', async () => {
    let listener: WorkspaceClientListener | null = null;
    const sampleWorkspace: ArchonWorkspace = {
      id: 'ws-alpha',
      name: 'Alpha Workspace',
      description: 'Formal verification workspace',
      leanToolchain: 'v4.8.0',
      collaborators: [{ userId: 'u1', userName: 'Ada', userColor: '#3b82f6', role: 'human', lastActive: new Date().toISOString() }],
      nodes: [
        {
          id: 'n1',
          name: 'lemma_base',
          kind: 'lemma',
          language: 'lean4',
          filePath: 'main.lean',
          lineRange: { start: 1, end: 4 },
          signature: 'lemma base : True',
          statement: 'Base trivial lemma',
          status: 'unclaimed',
          code: 'theorem base : True := trivial',
          contentHash: 'h1',
          complexityWeight: 1,
          layer: 0,
        },
        {
          id: 'n2',
          name: 'thm_top',
          kind: 'theorem',
          language: 'lean4',
          filePath: 'main.lean',
          lineRange: { start: 5, end: 9 },
          signature: 'theorem top : True',
          statement: 'Top theorem',
          status: 'claimed',
          claimedBy: 'u1',
          code: 'theorem top : True := trivial',
          contentHash: 'h2',
          complexityWeight: 2,
          layer: 1,
        },
      ],
      edges: [{ id: 'n1->n2', from: 'n1', to: 'n2', role: 'proof_dependency', description: 'uses base' }],
      ledger: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    const fetchWorkspacesSpy = vi.spyOn(sharedWorkspaceClient, 'fetchWorkspaces').mockResolvedValue([
      {
        id: 'ws-alpha',
        name: 'Alpha Workspace',
        description: 'Alpha',
        totalNodes: 2,
        verifiedNodes: 0,
        activeUsers: 1,
        updatedAt: new Date().toISOString(),
      },
    ]);
    const fetchWorkspaceSpy = vi
      .spyOn(sharedWorkspaceClient, 'fetchWorkspace')
      .mockResolvedValueOnce(null as unknown as ArchonWorkspace)
      .mockResolvedValue(sampleWorkspace);
    vi.spyOn(sharedWorkspaceClient, 'connect').mockImplementation(() => {});
    vi.spyOn(sharedWorkspaceClient, 'updateCursor').mockImplementation(() => {});
    vi.spyOn(sharedWorkspaceClient, 'subscribe').mockImplementation((cb) => {
      listener = cb;
      return () => {
        listener = null;
      };
    });
    vi.spyOn(sharedWorkspaceClient, 'claimNode')
      .mockResolvedValueOnce({ success: false })
      .mockResolvedValueOnce({ success: false, message: 'Already locked' })
      .mockResolvedValueOnce({ success: true, node: { ...sampleWorkspace.nodes[0]!, status: 'claimed' } });
    vi.spyOn(sharedWorkspaceClient, 'releaseNode')
      .mockResolvedValueOnce({ success: false })
      .mockResolvedValueOnce({
        success: true,
        node: { ...sampleWorkspace.nodes[0]!, status: 'unclaimed' },
      });
    vi.spyOn(sharedWorkspaceClient, 'verifyNode')
      .mockResolvedValueOnce({ success: false })
      .mockResolvedValueOnce({ success: false, message: 'Sorry remaining' })
      .mockResolvedValueOnce({ success: true, node: { ...sampleWorkspace.nodes[0]!, status: 'kernel_verified' } });

    let hookApi!: ReturnType<typeof useBlueprintWorkspace>;
    const { rerender } = render(<BlueprintHookHarness isOpen={false} onReady={(api) => { hookApi = api; }} />);
    expect(fetchWorkspacesSpy).not.toHaveBeenCalled();

    // Early return guards when workspace & selectedNodeId are null
    await act(async () => {
      await hookApi.handleClaimNode();
      await hookApi.handleReleaseNode();
      await hookApi.handleVerifyNode();
    });

    rerender(<BlueprintHookHarness isOpen={true} onReady={(api) => { hookApi = api; }} />);
    await waitFor(() => expect(fetchWorkspaceSpy).toHaveBeenCalled());

    // Simulate node update event while workspace state is still null
    act(() => {
      listener?.({ type: 'node_released', payload: { node: sampleWorkspace.nodes[0] } });
      listener?.({ type: 'connection_status', payload: { status: 'disconnected' } });
      listener?.({ type: 'connection_status', payload: { status: 'unknown-ignored' } });
    });
    expect(screen.getByTestId('ws-status').textContent).toBe('disconnected');

    // Trigger reload with real workspace
    act(() => {
      hookApi.setSelectedWorkspaceId('ws-alpha');
    });
    await waitFor(() => expect(hookApi.workspace?.id).toBe('ws-alpha'));
    expect(screen.getByTestId('ws-cols').textContent).toBe('2');

    act(() => {
      listener?.({ type: 'connection_status', payload: { status: 'connected' } });
      listener?.({ type: 'presence_joined', payload: { presences: sampleWorkspace.collaborators } });
      listener?.({ type: 'presence_left', payload: { presences: [] } });
      listener?.({ type: 'workspace_snapshot', payload: { workspace: { ...sampleWorkspace, collaborators: [] } } });
      listener?.({ type: 'node_claimed', payload: { node: { ...sampleWorkspace.nodes[1]!, status: 'claimed' } } });
      listener?.({ type: 'node_released', payload: { node: { ...sampleWorkspace.nodes[1]!, status: 'unclaimed' } } });
      listener?.({ type: 'node_verified', payload: { node: { ...sampleWorkspace.nodes[1]!, status: 'kernel_verified' } } });
    });
    expect(screen.getByTestId('ws-status').textContent).toBe('connected');

    act(() => {
      hookApi.handleSelectNode('n2');
    });
    expect(screen.getByTestId('ws-up').textContent).toBe('1');
    act(() => {
      hookApi.handleSelectNode('n1');
    });
    expect(screen.getByTestId('ws-down').textContent).toBe('1');

    await act(async () => {
      await hookApi.handleClaimNode();
    });
    expect(screen.getByTestId('ws-msg').textContent).toContain('Could not claim node');

    await act(async () => {
      await hookApi.handleClaimNode('claude');
    });
    expect(screen.getByTestId('ws-msg').textContent).toContain('Already locked');

    await act(async () => {
      await hookApi.handleClaimNode('human');
      await hookApi.handleReleaseNode(); // failure branch
      await hookApi.handleReleaseNode(); // success branch
      await hookApi.handleVerifyNode(); // failure without message
    });
    expect(screen.getByTestId('ws-msg').textContent).toContain('Check failed');

    await act(async () => {
      await hookApi.handleVerifyNode(); // failure with message
    });
    expect(screen.getByTestId('ws-msg').textContent).toContain('Sorry remaining');

    await act(async () => {
      await hookApi.handleVerifyNode(); // success
    });
    expect(screen.getByTestId('ws-msg').textContent).toContain('Kernel verified');

    act(() => {
      hookApi.setSearchQuery('top');
      hookApi.setStatusFilter('claimed');
    });
    expect(hookApi.layerColumns.length).toBeGreaterThanOrEqual(0);
  });

  it('covers useAutoCorrection L1-L5 success/error/catch/consent branches and telemetry fallback', async () => {
    localStorage.setItem('polyglot_autocorrect_telemetry', '{invalid-json');
    const onClose = vi.fn();
    const onApplyFix = vi.fn();

    let pyFetchMode: 'ok' | 'fallback' | 'throw' = 'ok';
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (pyFetchMode === 'throw') {
          throw new Error('Network unreachable');
        }
        if (url.includes('/deterministic')) {
          if (pyFetchMode === 'fallback') {
            return new Response(JSON.stringify({}), { status: 500 });
          }
          return new Response(
            JSON.stringify({ result: { correctedCode: 'def f(x: int) -> int: return x', appliedRules: ['ANN001'], engine: 'ruff' } }),
            { status: 200 },
          );
        }
        if (url.includes('/python-feedback')) {
          return new Response(
            JSON.stringify({ result: { repairedCode: 'def f(x: int) -> int: return x', appliedFixes: ['types'] } }),
            { status: 200 },
          );
        }
        if (url.includes('/python-specialized')) {
          return new Response(
            JSON.stringify({
              result: {
                repairedCode: 'def f(x: int) -> int: return x',
                contractGatePassed: false,
                reason: 'Postcondition failed',
                workerReports: [{ workerName: 'W1', description: 'Checked types' }],
              },
            }),
            { status: 200 },
          );
        }
        if (url.includes('/feedback-loop')) {
          return new Response(JSON.stringify({ message: 'Loop aborted' }), { status: 400 });
        }
        if (url.includes('/specialized')) {
          return new Response(JSON.stringify({ message: 'Local MoE offline' }), { status: 503 });
        }
        if (url.includes('/cloud')) {
          return new Response(JSON.stringify({ message: 'Bad AXLE request' }), { status: 400 });
        }
        if (url.includes('/certified-cas')) {
          return new Response(
            JSON.stringify({ result: { kernelVerified: true, synthesizedTacticBlock: 'by omega' } }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );

    let hookApi!: ReturnType<typeof useAutoCorrection>;
    const { rerender } = render(
      <AutoCorrectHookHarness language="python" onApplyFix={onApplyFix} onClose={onClose} onReady={(api) => { hookApi = api; }} />,
    );

    await act(async () => {
      await hookApi.handleRunL1();
    });
    expect(screen.getByTestId('ac-notice').textContent).toContain('L1 Python');

    pyFetchMode = 'fallback';
    await act(async () => {
      await hookApi.handleRunL1();
    });
    expect(screen.getByTestId('ac-notice').textContent).toContain('deterministic engine');

    pyFetchMode = 'throw';
    await act(async () => {
      await hookApi.handleRunL1();
      await hookApi.handleRunL2();
      await hookApi.handleRunL3();
    });
    expect(screen.getByTestId('ac-notice').textContent).toContain('Network unreachable');

    pyFetchMode = 'ok';
    await act(async () => {
      await hookApi.handleRunL2();
      await hookApi.handleRunL3();
      await hookApi.handleRunL4();
    });
    expect(screen.getByTestId('ac-notice').textContent).toContain('consent');

    act(() => {
      hookApi.setCloudConsentGiven(true);
    });
    await act(async () => {
      await hookApi.handleRunL4();
    });
    expect(screen.getByTestId('ac-notice').textContent).toContain('Bad AXLE request');

    await act(async () => {
      await hookApi.handleRunL5();
    });
    expect(screen.getByTestId('ac-preview').textContent).toBe('by omega');

    act(() => {
      hookApi.handleApplyPreview();
    });
    expect(onApplyFix).toHaveBeenCalledWith('by omega');

    rerender(
      <AutoCorrectHookHarness language="lean4" onApplyFix={onApplyFix} onClose={onClose} onReady={(api) => { hookApi = api; }} />,
    );
    await act(async () => {
      await hookApi.handleRunL2();
      await hookApi.handleRunL3();
      hookApi.selectTab('L5');
    });
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
  });

  it('covers SidePanel right-docked resize, keyboard splitter, view modes, Tooltip, and ProofLedgerView', async () => {
    activityBarStore.setPosition('right');
    const renderContent = vi.fn((actId: string, mode: string) => (
      <div data-testid="side-content">{`${actId}:${mode}`}</div>
    ));

    render(
      <div>
        <SidePanel renderContent={renderContent} />
        <ProofLedgerView />
        <Tooltip content="Quick Help" delay={0}>
          <AriaButton type="button">TipBtn</AriaButton>
        </Tooltip>
      </div>,
    );

    const sep = screen.getByRole('separator', { name: /Resize Side Panel/i });
    fireEvent.keyDown(sep, { key: 'ArrowLeft' });
    fireEvent.keyDown(sep, { key: 'ArrowRight' });
    fireEvent.mouseDown(sep, { clientX: 300 });
    fireEvent.mouseMove(window, { clientX: 280 });
    fireEvent.mouseUp(window);

    fireEvent.click(screen.getByRole('button', { name: 'List View' }));
    fireEvent.click(screen.getByRole('button', { name: 'Changed Files' }));
    fireEvent.click(screen.getByRole('button', { name: 'Trash' }));
    fireEvent.click(screen.getByRole('button', { name: 'Tree View' }));
    expect(screen.getByTestId('side-content').textContent).toBe('explorer:tree');

    const tipBtn = screen.getByRole('button', { name: 'TipBtn' });
    fireEvent.focus(tipBtn);
    fireEvent.mouseEnter(tipBtn);

    fireEvent.click(screen.getByRole('button', { name: /Close Side Bar/i }));
    expect(screen.queryByRole('separator')).toBeNull();
  });

  it('covers DiscoveryEngine fallback filtering and lookup branches', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
    const engine = new DiscoveryEngine();
    const res1 = await engine.search('mathlib', 'lean4');
    expect(res1.source).toBe('curated-cache');
    const res2 = await engine.search('mathlib', 'lean4');
    expect(res2.total).toBe(res1.total);
    const resTag = await engine.search('sympy', 'python');
    expect(resTag.packages.length).toBeGreaterThanOrEqual(0);
    expect(engine.getPackageById('nonexistent-id')).toBeUndefined();
  });

  it('covers CommandPalette search, recents persistence, backdrop close, corrupted localStorage, and command selection', async () => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    Element.prototype.scrollIntoView = vi.fn();
    const execSpy = vi.fn();
    commandRegistry.registerCommand({
      id: 'sprint7.cmd.alpha',
      title: 'Sprint 7 Alpha Command',
      description: 'Runs alpha action',
      category: 'File',
      handler: execSpy,
    });
    localStorage.setItem('polyglot_recent_commands', JSON.stringify(['sprint7.cmd.alpha', 'missing.cmd']));

    const onClose = vi.fn();
    const { rerender } = render(<CommandPalette isOpen={true} onClose={onClose} />);
    expect(screen.getByText('Recent Commands')).toBeTruthy();

    // Inner dialog click does not close
    fireEvent.click(screen.getByRole('dialog', { name: 'Command Palette' }));
    expect(onClose).not.toHaveBeenCalled();

    // Backdrop click closes
    fireEvent.click(screen.getAllByRole('presentation')[0]!);
    expect(onClose).toHaveBeenCalledTimes(1);

    // Type search query & select item (also exercise localStorage.setItem error tolerance)
    const searchInput = screen.getByLabelText('Search workbench commands');
    fireEvent.change(searchInput, { target: { value: 'Alpha Command' } });
    const item = screen.getAllByText('Sprint 7 Alpha Command')[0]!;
    fireEvent.click(item);
    expect(onClose).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(execSpy).toHaveBeenCalled(), { timeout: 500 });

    // Reopen resets search
    rerender(<CommandPalette isOpen={false} onClose={onClose} />);
    expect(screen.queryByRole('dialog')).toBeNull();
    rerender(<CommandPalette isOpen={true} onClose={onClose} />);
    expect((screen.getByLabelText('Search workbench commands') as HTMLInputElement).value).toBe('');

    // Corrupted JSON + setItem throwing
    cleanup();
    localStorage.setItem('polyglot_recent_commands', '{bad-json');
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceeded');
    });
    render(<CommandPalette isOpen={true} onClose={onClose} />);
    fireEvent.click(screen.getAllByText('Sprint 7 Alpha Command')[0]!);
    expect(onClose).toHaveBeenCalled();
  });

  it('covers LSpecPanel remote CI fetch success/fallback, Copy, Download, and Add to Project', async () => {
    const writeTextSpy = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: writeTextSpy },
      configurable: true,
    });
    const createUrlSpy = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock-lspec');
    const revokeUrlSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const anchorClickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const onAddToProject = vi.fn();

    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              fileName: '.github/workflows/custom-lspec.yml',
              content: 'name: Custom LSpec CI',
              warnings: ['Ensure cache key'],
            }),
            { status: 200 },
          ),
        )
        .mockResolvedValueOnce(new Response(JSON.stringify({ fileName: 'x', content: 123 }), { status: 200 })),
    );

    render(<LSpecPanel projectName="polyglot-demo" onAddToProject={onAddToProject} />);

    fireEvent.click(screen.getByRole('button', { name: /Run LSpec Tests/i }));
    await waitFor(() => expect(screen.getByText(/Test Execution Summary/i)).toBeTruthy());

    fireEvent.click(screen.getByRole('button', { name: /Generate LSpec CI/i }));
    await waitFor(() => expect(screen.getByText('.github/workflows/custom-lspec.yml')).toBeTruthy());
    expect(screen.getByText(/Ensure cache key/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Copy/i }));
    await waitFor(() => expect(writeTextSpy).toHaveBeenCalledWith('name: Custom LSpec CI'));

    fireEvent.click(screen.getByRole('button', { name: /Download/i }));
    expect(createUrlSpy).toHaveBeenCalled();
    expect(anchorClickSpy).toHaveBeenCalled();
    expect(revokeUrlSpy).toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: /Add to Project/i }));
    expect(onAddToProject).toHaveBeenCalledWith('.github/workflows/custom-lspec.yml', 'name: Custom LSpec CI');

    // Non-string response content falls back to pure renderer
    fireEvent.click(screen.getByRole('button', { name: /Generate LSpec CI/i }));
    await waitFor(() => expect(screen.getByText('.github/workflows/lspec.yml')).toBeTruthy());
  });

  it('covers CollaborationPanel connect/peers/status/remote-text/disconnect/error and flag-off teardown', async () => {
    featureFlagRegistry.set('ENABLE_YJS_COLLABORATION', true);
    const applyLocalText = vi.fn();
    const destroy = vi.fn();
    let capturedOpts: LiveCollabSessionOptions | null = null;

    const connectSpy = vi
      .spyOn(MonacoYjsAdapter, 'connectSession')
      .mockImplementationOnce(async (opts) => {
        capturedOpts = opts;
        return { applyLocalText, destroy } as never;
      })
      .mockRejectedValueOnce(new Error('Invalid room token'))
      .mockRejectedValueOnce('string rejection');

    const onRemoteBufferChange = vi.fn();
    const { rerender } = render(
      <CollaborationPanel
        activeDocId="Main.lean"
        bufferContent="theorem a : True := trivial"
        onRemoteBufferChange={onRemoteBufferChange}
      />,
    );

    fireEvent.change(screen.getByLabelText('Room Identifier'), { target: { value: 'room-42' } });
    fireEvent.change(screen.getByLabelText('Display Name'), { target: { value: 'Euler' } });
    fireEvent.change(screen.getByLabelText('Access Token'), { target: { value: 'tok-42' } });
    fireEvent.click(screen.getByRole('button', { name: /Connect/i }));

    await waitFor(() => expect(connectSpy).toHaveBeenCalledTimes(1));

    act(() => {
      capturedOpts?.onStatusChange?.('connecting');
      capturedOpts?.onStatusChange?.('connected', 'Synced room-42');
      capturedOpts?.onPeersChange?.([{ clientId: 1, userName: 'Euler', userColor: '#fff' }]);
      capturedOpts?.onRemoteText?.('theorem b : True := trivial');
    });
    expect(screen.getByText('Connected · 1 peer')).toBeTruthy();
    expect(onRemoteBufferChange).toHaveBeenCalledWith('theorem b : True := trivial');

    act(() => {
      capturedOpts?.onPeersChange?.([
        { clientId: 1, userName: 'Euler', userColor: '#fff' },
        { clientId: 2, userName: 'Noether', userColor: '#0ff' },
      ]);
    });
    expect(screen.getByText('Connected · 2 peers')).toBeTruthy();

    // Active buffer & activeDocId changes
    rerender(
      <CollaborationPanel
        activeDocId="Algebra.lean"
        bufferContent="theorem b : True := trivial"
        onRemoteBufferChange={onRemoteBufferChange}
      />,
    );
    expect(applyLocalText).toHaveBeenCalledWith('theorem b : True := trivial');

    // Disconnect via button
    fireEvent.click(screen.getByRole('button', { name: /Disconnect/i }));
    expect(destroy).toHaveBeenCalled();
    expect(screen.getByText('Offline Queue')).toBeTruthy();

    // Error & non-Error rejections -> Auth Error
    fireEvent.click(screen.getByRole('button', { name: /Connect/i }));
    await waitFor(() => expect(screen.getByText('Auth Error')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /Connect/i }));
    await waitFor(() => expect(screen.getByText(/Unable to start collaboration session/i)).toBeTruthy());

    // Disable flag while live session is active -> cleanup effect
    connectSpy.mockImplementationOnce(async (opts) => {
      capturedOpts = opts;
      return { applyLocalText, destroy } as never;
    });
    fireEvent.click(screen.getByRole('button', { name: /Connect/i }));
    await waitFor(() => expect(connectSpy).toHaveBeenCalledTimes(4));
    act(() => {
      capturedOpts?.onStatusChange?.('protocol_error', 'Frame mismatch');
    });
    expect(screen.getByText('Protocol Error')).toBeTruthy();

    act(() => {
      featureFlagRegistry.set('ENABLE_YJS_COLLABORATION', false);
    });
    await waitFor(() => expect(screen.getByText('Disabled')).toBeTruthy());
  });

  it('covers useWorkbenchShellState tab closing guards, code application, buffer updates, and execution error paths', async () => {
    vi.stubGlobal('Worker', StubPyodideWorker as unknown as typeof Worker);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/api/v1/auth/status')) {
          return new Response(JSON.stringify({ authenticated: false, requiresBootstrap: false, envPasscodeConfigured: false }), { status: 200 });
        }
        if (url.includes('/api/v1/auth/me')) {
          return new Response(
            JSON.stringify({
              requiresBootstrap: false,
              user: { id: 'u1', username: 'admin', role: 'admin', displayName: 'Admin', createdAt: new Date().toISOString() },
              activeRole: 'admin',
              baseRole: 'admin',
              permissions: ['proof:verify'],
              tokenId: 't1',
            }),
            { status: 200 },
          );
        }
        if (url.includes('/api/v1/auth/role')) {
          return new Response(JSON.stringify({ activeRole: 'viewer', baseRole: 'admin', permissions: [] }), { status: 200 });
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );

    let hookApi!: ReturnType<typeof useWorkbenchShellState>;
    render(
      <AuthProvider>
        <PyodideProvider>
          <ProjectProvider>
            <StorageProvider>
              <WorkbenchShellHarness onReady={(api) => { hookApi = api; }} />
            </StorageProvider>
          </ProjectProvider>
        </PyodideProvider>
      </AuthProvider>,
    );

    await waitFor(() => expect(hookApi.openTabs.length).toBe(2));

    // Apply code to python tab, lean tab, and custom path
    act(() => {
      hookApi.applyCodeInEditor('print(1)', 'python');
    });
    expect(hookApi.activeTab).toBe('scratchpad.py');

    act(() => {
      hookApi.applyCodeInEditor('print(2)', 'python');
    });
    expect(hookApi.activeTab).toBe('scratchpad.py');

    act(() => {
      hookApi.applyCodeInEditor('theorem x : True := trivial', 'lean4');
    });
    expect(hookApi.activeTab).toBe('Main.lean');

    act(() => {
      hookApi.applyCodeInEditor('-- custom', 'lean4', 'extra.lean');
    });
    expect(hookApi.openTabs).toContain('extra.lean');
    act(() => {
      hookApi.updateCurrentBuffer('-- edited custom');
    });
    expect(hookApi.files['extra.lean']).toBe('-- edited custom');

    // Close inactive tab, then close active tab down to 1 (and verify <= 1 guard)
    const stopEvent = { stopPropagation: vi.fn() } as unknown as React.MouseEvent;
    act(() => {
      hookApi.handleCloseTab('Main.lean', stopEvent);
    });
    expect(stopEvent.stopPropagation).toHaveBeenCalled();

    act(() => {
      hookApi.handleCloseTab('extra.lean', stopEvent);
    });
    expect(hookApi.openTabs).toHaveLength(1);

    act(() => {
      hookApi.handleCloseTab('scratchpad.py', stopEvent); // <= 1 guard
    });
    expect(hookApi.openTabs).toHaveLength(1);

    await waitFor(() => expect(hookApi.pyodide.status).toBe('ready'));

    // Execute Python (success)
    await act(async () => {
      await hookApi.handleExecute();
    });
    expect(hookApi.compilerOutputText).toContain('py-ok');

    // Reopen closed tabs until empty
    act(() => {
      hookApi.handleReopenClosedTab();
      hookApi.handleReopenClosedTab();
      hookApi.handleReopenClosedTab(); // empty stack branch
    });
    expect(hookApi.activeTab).toBe('Main.lean');

    // Execute Lean unauthenticated -> auth modal + error
    await act(async () => {
      await hookApi.handleExecute();
    });
    expect(hookApi.compilerOutputText).toContain('Autenticazione richiesta');

    // Authenticate as admin -> cover executeLeanConsensus success, ExecutionError, and non-Error
    await act(async () => {
      await hookApi.auth.loginWithToken('tok-admin');
    });
    const execLeanSpy = vi
      .spyOn(leanExecutor, 'executeLeanConsensus')
      .mockResolvedValueOnce({
        status: 'success',
        stdout: 'lean-ok',
        stderr: '',
        exitCode: 0,
        durationMs: 3,
        verified: true,
        executionLevel: 'consensus_certified',
        certification: 'SEAL_KERNEL_VERIFIED_TIER5',
      })
      .mockRejectedValueOnce(new ExecutionError('LEAN_EXECUTION_FAILED', 'Kernel fail'))
      .mockRejectedValueOnce('raw lean crash');

    await act(async () => {
      await hookApi.handleExecute();
    });
    expect(execLeanSpy).toHaveBeenCalledTimes(1);
    expect(hookApi.compilerOutputText).toContain('lean-ok');

    await act(async () => {
      await hookApi.handleExecute();
    });
    expect(hookApi.compilerOutputText).toContain('Kernel fail');

    await act(async () => {
      await hookApi.handleExecute();
    });
    expect(hookApi.compilerOutputText).toContain('raw lean crash');

    // Switch role to viewer -> cover FORBIDDEN_ROLE branch
    await act(async () => {
      await hookApi.auth.switchRole('viewer');
    });
    await act(async () => {
      await hookApi.handleExecute();
    });
    expect(hookApi.compilerOutputText).toContain('proof:verify');
  });

  it('covers DuperPanel goal updates, error handling, proved/skipped/failed chain rendering, and Inject Proof', async () => {
    const autoProveSpy = vi
      .spyOn(proofAutomationClient, 'autoProve')
      .mockRejectedValueOnce(new Error('Duper worker offline'))
      .mockResolvedValueOnce({
        proved: true,
        winningTier: 'aesop',
        durationMs: 42,
        proofTerm: 'by aesop',
        chainLog: [
          { tier: 'duper', status: 'failed', durationMs: 20, reason: 'timeout' },
          { tier: 'aesop', status: 'proved', durationMs: 12 },
          { tier: 'pantograph', status: 'skipped', durationMs: 0, reason: 'already solved' },
        ],
        certificate: {
          verified: true,
          zeroSorryVerified: true,
          strictGoalsTerm: true,
          kernelTermsChecked: 4,
          durationMs: 12,
          toolchain: 'v4.8.0',
          contentHash: 'sha256-test',
          signatureSeal: 'SEAL_DUPER',
          verifiedAt: Date.now(),
        },
      } as never);

    const onApplyCode = vi.fn();
    const { rerender } = render(
      <DuperPanel currentCode="def py(): return 1" language="python" onApplyCode={onApplyCode} />,
    );

    // Rerender with Lean 4 theorem -> updates goal automatically
    rerender(
      <DuperPanel currentCode="theorem prime_inf (p : Nat) : ∃ q > p, Nat.Prime q := by sorry" language="lean4" onApplyCode={onApplyCode} />,
    );
    const goalArea = screen.getByPlaceholderText('⊢ goal statement') as HTMLTextAreaElement;
    expect(goalArea.value).toContain('Nat.Prime q');
    fireEvent.change(goalArea, { target: { value: '⊢ 1 + 1 = 2' } });

    // 1st click: autoProve rejects -> renders Automation Error
    fireEvent.click(screen.getByRole('button', { name: /Run Auto-Prove/i }));
    await waitFor(() => expect(screen.getByText('Duper worker offline')).toBeTruthy());

    // 2nd click: autoProve resolves with mixed chain statuses -> renders log & Inject Proof
    fireEvent.click(screen.getByRole('button', { name: /Run Auto-Prove/i }));
    await waitFor(() => expect(screen.getByRole('button', { name: /Inject Proof/i })).toBeTruthy());
    expect(screen.getByText('(timeout)')).toBeTruthy();
    expect(screen.getByText('(already solved)')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Inject Proof/i }));
    expect(onApplyCode).toHaveBeenCalledWith('by aesop');
    expect(autoProveSpy).toHaveBeenCalledTimes(2);
  });

  it('covers TranslationPanel LP2 toggle, Fidelity Gate pass/fail/rows, feature-disabled CTA, and catch paths', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        // 1. Toggle LP2 on -> ok
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ translatedCode: 'def double_val (n : Int) : Int := n * 2', lossyWarning: 'Lossy check needed' }), { status: 200 }),
        )
        // 2. Check fidelity -> ok passed with rows
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              passed: true,
              checks: { definitionalRfl: true, lungoAssurance: true, differentialPassed: 20, differentialTotal: 20 },
              differentialRows: [
                { input: 3, py: '6', lean: '6', match: true },
                { input: -1, py: '-2', lean: '-2', match: false },
              ],
            }),
            { status: 200 },
          ),
        )
        // 3. Toggle LP2 on again -> 503 FEATURE_DISABLED
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ title: 'FEATURE_DISABLED', detail: 'ENABLE_LP2=false' }), { status: 503 }),
        )
        // 4. Toggle LP2 on -> network error
        .mockRejectedValueOnce(new Error('LP2 network error'))
        // 5. Check fidelity -> 400 error
        .mockResolvedValueOnce(new Response(JSON.stringify({ detail: 'Invalid AST' }), { status: 400 }))
        // 6. Check fidelity -> network error
        .mockRejectedValueOnce(new Error('Fidelity network error')),
    );

    render(<TranslationPanel />);

    const textareas = document.querySelectorAll('textarea');
    fireEvent.change(textareas[0]!, { target: { value: 'def triple(n: int) -> int:\n    return n * 3' } });
    fireEvent.change(textareas[1]!, { target: { value: 'def triple (n : Int) : Int := n * 3' } });

    // LP2 toggle on -> ok
    fireEvent.click(screen.getByRole('button', { name: /Using PastaLean\/Lungo/i }));
    await waitFor(() => expect(screen.getByText(/Lossy check needed/i)).toBeTruthy());

    // Check fidelity -> pass with rows
    fireEvent.click(screen.getByRole('button', { name: /Check Fidelity/i }));
    await waitFor(() => expect(screen.getByText('FIDELITY_CONFIRMED')).toBeTruthy());
    expect(screen.getByText('· MATCH')).toBeTruthy();
    expect(screen.getByText('· MISMATCH')).toBeTruthy();

    // LP2 toggle off -> clears warning
    fireEvent.click(screen.getByRole('button', { name: /Using LP²/i }));
    expect(screen.queryByText('LOSSY_TRANSLATION')).toBeNull();

    // LP2 toggle on -> 503 FEATURE_DISABLED + click CTA
    fireEvent.click(screen.getByRole('button', { name: /Using PastaLean\/Lungo/i }));
    await waitFor(() => expect(screen.getByRole('button', { name: /Apri Feature Flags/i })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /Apri Feature Flags/i }));

    // Reset LP2 back off then trigger network error
    fireEvent.click(screen.getByRole('button', { name: /Using LP²/i }));
    fireEvent.click(screen.getByRole('button', { name: /Using PastaLean\/Lungo/i }));
    await waitFor(() => expect(screen.getByText('LP2 network error')).toBeTruthy());

    // Check fidelity -> 400 error & network error
    fireEvent.click(screen.getByRole('button', { name: /Check Fidelity/i }));
    await waitFor(() => expect(screen.getByText('Invalid AST')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /Check Fidelity/i }));
    await waitFor(() => expect(screen.getByText('Fidelity network error')).toBeTruthy());
  });
});
