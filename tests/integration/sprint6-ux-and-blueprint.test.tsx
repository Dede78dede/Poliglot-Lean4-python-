// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, act, waitFor } from '@testing-library/react';
import {
  GuidedCoreLabBanner,
  GUIDE_DISMISSED_STORAGE_KEY,
} from '../../src/components/shell/GuidedCoreLabBanner';
import { useDynamicBlueprint } from '../../src/hooks/useDynamicBlueprint';
import { useWorkbenchOverlays } from '../../src/hooks/useWorkbenchOverlays';
import { useWorkbenchShellState } from '../../src/hooks/useWorkbenchShellState';
import { useExecution } from '../../src/hooks/useExecution';
import { Menu } from '../../src/shared/ui/menu';
import { Tooltip } from '../../src/shared/ui/tooltip';
import { ErrorBoundary } from '../../src/shared/ui/error-boundary';
import { OutlinePanel } from '../../src/components/shell/OutlinePanel';
import { RecommendationsPanel } from '../../src/components/config/RecommendationsPanel';
import { CommandPalette } from '../../src/components/navigation/CommandPalette';
import { commandRegistry } from '../../src/services/navigation/command-registry';
import { configManager } from '../../src/services/config/config-manager';
import * as executionOrchestrator from '../../src/services/execution-orchestrator';
import { AuthProvider } from '../../src/context/AuthContext';
import { PyodideProvider } from '../../src/context/PyodideContext';
import { ProjectProvider } from '../../src/context/ProjectContext';
import { StorageProvider } from '../../src/context/StorageContext';
import { EXECUTION_STATUS, LANGUAGES, VIEWS } from '../../src/constants/navigation';
import { ExecutionError, type ExecutionState } from '../../src/types/execution';
import { settingsStore } from '../../src/services/settings/settings-store';

function DynamicBlueprintHarness({
  files,
  executionState,
}: {
  files: Record<string, string>;
  executionState: ExecutionState;
}) {
  const { blueprintNodes, blueprintSummary } = useDynamicBlueprint({ files, executionState });
  return (
    <div>
      <span data-testid="bp-count">{blueprintNodes.length}</span>
      <span data-testid="bp-acyclic">{String(blueprintSummary.acyclic)}</span>
      <span data-testid="bp-statuses">
        {blueprintNodes.map((n) => `${n.kind}:${n.status}`).join(',')}
      </span>
    </div>
  );
}

function OverlaysHarness({
  onReady,
}: {
  onReady: (api: ReturnType<typeof useWorkbenchOverlays>) => void;
}) {
  const api = useWorkbenchOverlays();
  React.useEffect(() => {
    onReady(api);
  });
  return (
    <div>
      <span data-testid="ov-view">{api.activeView}</span>
      <span data-testid="ov-mode">{api.workspaceMode}</span>
      <span data-testid="ov-dock">{api.leftDockTab}</span>
    </div>
  );
}

describe('Sprint 6 UX Focus, Guided Banner & Dynamic Witness Blueprint', () => {
  beforeEach(() => {
    localStorage.clear();
    settingsStore.resetAllToDefaults();
    window.history.replaceState(null, '', '/');
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('covers GuidedCoreLabBanner workflow steps, mode labels, and dismiss persistence', () => {
    const onChangeWorkspaceMode = vi.fn();
    const onNavigateView = vi.fn();
    const onOpenTool = vi.fn();
    const onFocusRun = vi.fn();

    const { rerender } = render(
      <GuidedCoreLabBanner
        workspaceMode="core"
        blueprintNodeCount={3}
        onChangeWorkspaceMode={onChangeWorkspaceMode}
        onNavigateView={onNavigateView}
        onOpenTool={onOpenTool}
        onFocusRun={onFocusRun}
      />,
    );

    expect(screen.getByText(/Core essenziale/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Codice & Esecuzione/i }));
    expect(onChangeWorkspaceMode).toHaveBeenCalledWith('core');
    expect(onNavigateView).toHaveBeenCalledWith(VIEWS.EDITOR);
    expect(onFocusRun).toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: /AI Chat/i }));
    expect(onOpenTool).toHaveBeenCalledWith('dock-chat');

    fireEvent.click(screen.getByRole('button', { name: /Lab & Blueprint/i }));
    expect(onChangeWorkspaceMode).toHaveBeenCalledWith('lab');
    expect(onOpenTool).toHaveBeenCalledWith('dock-blueprint');

    fireEvent.click(screen.getByRole('button', { name: /Verifica FEMEV/i }));
    expect(onNavigateView).toHaveBeenCalledWith(VIEWS.FEMEV);

    rerender(
      <GuidedCoreLabBanner
        workspaceMode="lab"
        blueprintNodeCount={5}
        onChangeWorkspaceMode={onChangeWorkspaceMode}
        onNavigateView={onNavigateView}
        onOpenTool={onOpenTool}
        onFocusRun={onFocusRun}
      />,
    );
    expect(screen.getByText(/Lab attivo · 5 nodi DAG/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Nascondi percorso guidato/i }));
    expect(localStorage.getItem(GUIDE_DISMISSED_STORAGE_KEY)).toBe('true');
    expect(screen.queryByTestId('guided-core-lab-banner')).toBeNull();
  });

  it('extracts dynamic python_witness & Lean theorem nodes and marks failed language nodes unproven', () => {
    const files = {
      'Main.lean': 'theorem add_comm_ok (a b : Nat) : a + b = b + a := by omega\n',
      'witness.py': 'def verify_add_witness(a: int, b: int) -> bool:\n    return a + b == b + a\n',
    };

    const { rerender } = render(
      <DynamicBlueprintHarness files={files} executionState={{ kind: EXECUTION_STATUS.IDLE }} />,
    );
    expect(Number(screen.getByTestId('bp-count').textContent)).toBeGreaterThanOrEqual(2);
    expect(screen.getByTestId('bp-statuses').textContent).toContain('python_witness:');

    rerender(
      <DynamicBlueprintHarness
        files={files}
        executionState={{
          kind: EXECUTION_STATUS.FAILED,
          language: LANGUAGES.PYTHON,
          error: new ExecutionError('PYTHON_RUNTIME_ERROR', 'ZeroDivisionError'),
        }}
      />,
    );
    expect(screen.getByTestId('bp-statuses').textContent).toContain('python_witness:unproven');

    rerender(
      <DynamicBlueprintHarness
        files={files}
        executionState={{
          kind: EXECUTION_STATUS.FAILED,
          language: LANGUAGES.LEAN4,
          error: new ExecutionError('LEAN_EXECUTION_FAILED', 'tactic failed'),
        }}
      />,
    );
    expect(screen.getByTestId('bp-statuses').textContent).toContain('unproven');
  });

  it('covers useWorkbenchOverlays navigation, mode resets, and drawer tool dispatch', () => {
    vi.stubGlobal(
      'Worker',
      class {
        onmessage = null;
        onerror = null;
        addEventListener() {}
        removeEventListener() {}
        postMessage() {}
        terminate() {}
      } as unknown as typeof Worker,
    );
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ requiresBootstrap: false }), { status: 200 })),
    );

    let api!: ReturnType<typeof useWorkbenchOverlays>;
    render(
      <AuthProvider>
        <PyodideProvider>
          <ProjectProvider>
            <StorageProvider>
              <OverlaysHarness onReady={(val) => { api = val; }} />
            </StorageProvider>
          </ProjectProvider>
        </PyodideProvider>
      </AuthProvider>,
    );

    act(() => {
      api.navigateToView(VIEWS.FEMEV);
    });
    expect(screen.getByTestId('ov-view').textContent).toBe(VIEWS.FEMEV);
    expect(screen.getByTestId('ov-mode').textContent).toBe('lab');

    act(() => {
      api.handleOpenTool('dock-blueprint');
    });
    expect(screen.getByTestId('ov-dock').textContent).toBe('blueprint');

    act(() => {
      api.setWorkspaceMode('core');
    });
    expect(screen.getByTestId('ov-mode').textContent).toBe('core');
    expect(screen.getByTestId('ov-dock').textContent).toBe('explorer');

    act(() => {
      api.navigateToView(VIEWS.FEMEV);
    });
    act(() => {
      api.setWorkspaceMode('core');
    });
    expect(screen.getByTestId('ov-view').textContent).toBe(VIEWS.EDITOR);

    act(() => {
      api.handleOpenTool('mcp');
      api.handleOpenTool('secrets');
      api.handleOpenTool('memory');
      api.handleOpenTool('discovery');
      api.handleOpenTool('diff');
    });
    expect(api.isMcpDrawerOpen).toBe(true);
    expect(api.isSecretsOpen).toBe(true);
    expect(api.isMemoryDrawerOpen).toBe(true);
    expect(api.isDiscoveryModalOpen).toBe(true);
    expect(api.isDiffMode).toBe(true);

    act(() => {
      api.navigateToView(VIEWS.NOTEBOOK);
      api.navigateToView(VIEWS.LEDGER);
      api.navigateToView(VIEWS.SHOWCASE);
      api.navigateToView(VIEWS.SETTINGS);
      api.handleOpenTool('projects');
      api.handleOpenTool('autocorrect');
      api.handleOpenTool('proof');
      api.handleOpenTool('femev-drawer');
      api.handleOpenTool('blueprint-modal');
      api.handleOpenTool('new-project');
      api.handleOpenTool('storage');
      api.handleOpenTool('dock-explorer');
      api.handleOpenTool('dock-lspec');
      api.handleOpenTool('dock-pipeline');
      api.handleOpenTool('dock-archon');
    });
    expect(api.isProjectDrawerOpen).toBe(true);
    expect(api.isAutoCorrectOpen).toBe(true);
    expect(api.isProofAutomationOpen).toBe(true);
    expect(api.isFemevDrawerOpen).toBe(true);
    expect(api.isBlueprintModalOpen).toBe(true);
    expect(api.isNewProjectModalOpen).toBe(true);
    expect(api.leftDockTab).toBe('archon');
  });

  it('covers useWorkbenchShellState handleSelectBlueprintNode, /notebook init, and useExecution error wrapping', async () => {
    window.history.replaceState(null, '', '/notebook');
    vi.stubGlobal(
      'Worker',
      class {
        onmessage = null;
        onerror = null;
        addEventListener() {}
        removeEventListener() {}
        postMessage() {}
        terminate() {}
      } as unknown as typeof Worker,
    );
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ requiresBootstrap: false }), { status: 200 })),
    );

    let shellApi!: ReturnType<typeof useWorkbenchShellState>;
    let execApi!: ReturnType<typeof useExecution>;
    function CombinedHarness() {
      shellApi = useWorkbenchShellState();
      execApi = useExecution();
      return <span data-testid="comb-view">{shellApi.activeView}</span>;
    }

    render(
      <AuthProvider>
        <PyodideProvider>
          <ProjectProvider>
            <StorageProvider>
              <CombinedHarness />
            </StorageProvider>
          </ProjectProvider>
        </PyodideProvider>
      </AuthProvider>,
    );

    expect(screen.getByTestId('comb-view').textContent).toBe(VIEWS.NOTEBOOK);
    const firstNode = shellApi.blueprintNodes[0];
    act(() => {
      if (firstNode) shellApi.handleSelectBlueprintNode(firstNode.id);
      shellApi.handleSelectBlueprintNode('nonexistent-node-id');
    });

    vi.spyOn(executionOrchestrator, 'executeCode')
      .mockRejectedValueOnce(new Error('Standard execution failure'))
      .mockRejectedValueOnce('string rejection failure');

    await act(async () => {
      await expect(execApi.runCode({ code: '1/0', language: 'python' })).rejects.toThrow('Standard execution failure');
    });
    await act(async () => {
      await expect(execApi.runCode({ code: '1/0', language: 'python' })).rejects.toThrow('string rejection failure');
    });
    act(() => {
      execApi.reset();
    });
    expect(execApi.state.kind).toBe(EXECUTION_STATUS.IDLE);
  });

  it('covers Menu, Tooltip, ErrorBoundary, GuidedCoreLabBanner storage error, OutlinePanel, RecommendationsPanel, and CommandPalette keyboard branches', async () => {
    const storageGetSpy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    const storageSetSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota');
    });

    const onMenuAction = vi.fn();
    const onItemAction = vi.fn();
    const onReset = vi.fn();
    const onSelectSymbol = vi.fn();

    let shouldCrash = true;
    function CrashOnce(): React.JSX.Element {
      if (shouldCrash) {
        throw new Error('Boom child render');
      }
      return <span>Recovered child</span>;
    }

    vi.spyOn(configManager, 'generateProposals').mockReturnValue([
      {
        id: 'prop-1',
        category: 'performance',
        title: 'Increase Parallel Workers',
        description: 'Optimize execution throughput',
        targetSetting: 'runtime.memoryLimitMb',
        currentValue: 512,
        proposedValue: 1024,
        expectedUtility: 0.25,
        sourceSignal: 'hardware',
      } as never,
    ]);
    vi.spyOn(configManager, 'applyProposal')
      .mockReturnValueOnce({ ok: false, error: new Error('Approval rejected') } as never)
      .mockReturnValueOnce({
        ok: true,
        value: { proposalId: 'prop-1', targetSetting: 'runtime.memoryLimitMb', value: 1024, appliedAt: new Date().toISOString() },
      } as never);
    vi.spyOn(configManager, 'dismissProposal').mockImplementation(() => {});

    const { rerender } = render(
      <div>
        <GuidedCoreLabBanner
          workspaceMode="core"
          blueprintNodeCount={0}
          onChangeWorkspaceMode={vi.fn()}
          onNavigateView={vi.fn()}
          onOpenTool={vi.fn()}
          onFocusRun={vi.fn()}
        />
        <Menu
          trigger={<button type="button">Open Menu</button>}
          onAction={onMenuAction}
          items={[
            { id: 'act-1', label: 'Run Action', onAction: onItemAction, shortcut: 'Ctrl+R' },
            { id: 'act-dis', label: 'Disabled Action', disabled: true, destructive: true },
          ]}
        />
        <Tooltip content="Helpful tip" delay={20}>
          <button type="button">HoverTarget</button>
        </Tooltip>
        <ErrorBoundary fallbackTitle="Custom Fallback" onReset={onReset}>
          <CrashOnce />
        </ErrorBoundary>
        <OutlinePanel
          code={[
            'class Foo:',
            '  def bar(self):',
            '    pass',
            'theorem t : True := trivial',
            'def d := 1',
            'axiom ax : Prop',
          ].join('\n')}
          language="lean4"
          onSelectSymbol={onSelectSymbol}
        />
        <RecommendationsPanel />
      </div>,
    );

    // Guided banner dismiss under storage throw
    fireEvent.click(screen.getByRole('button', { name: /Nascondi percorso guidato/i }));

    // Menu keyboard ArrowDown, click disabled item, outside click, Escape, and action item
    const menuTrigger = screen.getByRole('button', { name: 'Open Menu' });
    fireEvent.keyDown(menuTrigger, { key: 'ArrowDown' });
    expect(screen.getByRole('menu')).toBeTruthy();
    fireEvent.click(screen.getByRole('menuitem', { name: /Disabled Action/i }));
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole('menu')).toBeNull();
    fireEvent.click(menuTrigger);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    fireEvent.click(menuTrigger);
    fireEvent.click(screen.getByRole('menuitem', { name: /Run Action/i }));
    expect(onItemAction).toHaveBeenCalledTimes(1);
    expect(onMenuAction).toHaveBeenCalledWith('act-1');

    // Tooltip hover, escape, mouseout
    const tipTarget = screen.getByRole('button', { name: 'HoverTarget' });
    fireEvent.mouseOver(tipTarget);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 35));
    });
    expect(screen.getByRole('tooltip')).toBeTruthy();
    fireEvent.keyDown(tipTarget, { key: 'Escape' });
    expect(screen.queryByRole('tooltip')).toBeNull();
    fireEvent.focusIn(tipTarget);
    fireEvent.mouseOut(tipTarget);

    // ErrorBoundary recovery
    shouldCrash = false;
    fireEvent.click(screen.getByRole('button', { name: 'Retry component' }));
    expect(onReset).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Recovered child')).toBeTruthy();

    // RecommendationsPanel error -> cancel -> apply -> dismiss -> empty state
    await waitFor(() => expect(screen.getByRole('button', { name: 'Review & Apply' })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Review & Apply' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm & Apply' }));
    expect(screen.getByText(/Approval rejected/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Review & Apply' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByRole('button', { name: 'Review & Apply' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm & Apply' }));
    expect(screen.getByText(/Configuration applied successfully/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss (90d)' }));

    vi.spyOn(configManager, 'generateProposals').mockReturnValueOnce([]);
    fireEvent.click(screen.getByRole('button', { name: 'Rescan Signals' }));
    expect(screen.getByText(/System is fully tuned/i)).toBeTruthy();

    // OutlinePanel python symbols + filter
    const filterInput = screen.getByLabelText('Filter symbols');
    fireEvent.change(filterInput, { target: { value: 'does_not_exist' } });
    expect(screen.getByText('No matching symbols')).toBeTruthy();
    fireEvent.change(filterInput, { target: { value: '' } });

    rerender(
      <OutlinePanel
        code={'class MyClass:\n    def my_method(self):\n        return 1\n'}
        language="python"
        onSelectSymbol={onSelectSymbol}
      />,
    );
    fireEvent.click(screen.getByText('MyClass'));
    expect(onSelectSymbol).toHaveBeenCalled();

    storageGetSpy.mockRestore();
    storageSetSpy.mockRestore();

    // CommandPalette keyboard navigation (ArrowDown, ArrowUp, Enter, Escape, empty search)
    Element.prototype.scrollIntoView = vi.fn();
    commandRegistry.registerCommand({
      id: 'sprint6.kbd.cmd',
      title: 'Keyboard Test Cmd',
      category: 'File',
      handler: vi.fn(),
    });
    const onClosePalette = vi.fn();
    render(<CommandPalette isOpen={true} onClose={onClosePalette} />);
    const palInput = screen.getByLabelText('Search workbench commands');
    fireEvent.keyDown(palInput, { key: 'ArrowDown' });
    fireEvent.keyDown(palInput, { key: 'ArrowUp' });
    fireEvent.change(palInput, { target: { value: '__no_match_zzz__' } });
    fireEvent.keyDown(palInput, { key: 'ArrowDown' });
    expect(screen.getByText('No matching commands found.')).toBeTruthy();
    fireEvent.change(palInput, { target: { value: 'Keyboard Test Cmd' } });
    fireEvent.mouseEnter(screen.getByRole('option'));
    fireEvent.keyDown(palInput, { key: 'Enter' });
    fireEvent.keyDown(palInput, { key: 'Escape' });
    expect(onClosePalette).toHaveBeenCalled();
  });
});

