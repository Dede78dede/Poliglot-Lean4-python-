// @vitest-environment jsdom
/**
 * Wave 10D: High-Yield UI, Context, Navigation & Modal Branch Closure
 *
 * Strictly zero mocks on verification-formula, session-manager, policy, zip-validator, or proof-outcome.
 */

import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fflate from 'fflate';

vi.mock('@monaco-editor/react', () => {
  const MockEditor = ({
    value,
    onChange,
    onMount,
  }: {
    value: string;
    onChange?: (v: string) => void;
    onMount?: (editor: unknown, monaco: unknown) => void;
  }) => {
    React.useEffect(() => {
      onMount?.(
        {
          getModel: () => ({ uri: 'mock://model', getValue: () => value, getWordUntilPosition: () => ({ startColumn: 1, endColumn: 1 }) }),
          addCommand: vi.fn(),
          onDidChangeCursorPosition: vi.fn(),
          focus: vi.fn(),
          getPosition: () => ({ lineNumber: 1, column: 1 }),
          layout: vi.fn(),
        },
        {
          KeyMod: { CtrlCmd: 2048 },
          KeyCode: { Enter: 3 },
          languages: {
            getLanguages: () => [],
            register: vi.fn(),
            setMonarchTokensProvider: vi.fn(),
            setLanguageConfiguration: vi.fn(),
            registerCompletionItemProvider: vi.fn(),
            registerCodeLensProvider: vi.fn(),
            registerInlayHintsProvider: vi.fn(),
            CompletionItemKind: { Snippet: 27 },
            CompletionItemInsertTextRule: { InsertAsSnippet: 4 },
            InlayHintKind: { Type: 1, Parameter: 2 },
          },
        },
      );
    }, [onMount]);
    return (
      <textarea
        data-testid="mock-monaco-editor"
        value={value}
        onChange={(e) => onChange?.(e.target.value)}
      />
    );
  };
  const MockDiffEditor = ({ original, modified }: { original: string; modified: string }) => (
    <div data-testid="mock-monaco-diff" data-orig={original} data-mod={modified} />
  );
  return { default: MockEditor, Editor: MockEditor, DiffEditor: MockDiffEditor };
});

import { App } from '../../src/App';
import { AuthProvider } from '../../src/context/AuthContext';
import { PyodideProvider, usePyodideContext } from '../../src/context/PyodideContext';
import { ProjectProvider, useProjectContext } from '../../src/context/ProjectContext';
import { StorageProvider, useStorageProvider } from '../../src/context/StorageContext';
import { MonacoTabs } from '../../src/components/project/MonacoTabs';
import { FileExplorer } from '../../src/components/project/FileExplorer';
import { FilePreview } from '../../src/components/project/FilePreview';
import { WorkspaceGrid } from '../../src/components/Layout/WorkspaceGrid';
import { ActivityBar } from '../../src/components/shell/ActivityBar';
import { ProjectDiscoveryModal } from '../../src/components/discovery/ProjectDiscoveryModal';
import { StorageSyncButton } from '../../src/components/storage/StorageSyncButton';
import { CollaborationPanel } from '../../src/components/collaboration/CollaborationPanel';
import { ProposalLoopPanel } from '../../src/components/femev/ProposalLoopPanel';
import { TranslationPanel } from '../../src/components/femev/TranslationPanel';
import { FemevDrawer } from '../../src/components/femev/FemevDrawer';
import { ProjectDrawer } from '../../src/components/project/ProjectDrawer';
import { RecommendationsPanel } from '../../src/components/config/RecommendationsPanel';
import { AxlePanel } from '../../src/components/proof/panels/AxlePanel';
import { ChatPanel } from '../../src/components/chat/ChatPanel';
import { AutoCorrectionPanel } from '../../src/components/autocorrect/AutoCorrectionPanel';
import { DesignSystemShowcase } from '../../src/shared/ui/showcase';
import { Tooltip } from '../../src/shared/ui/tooltip';

import * as apiClient from '../../src/services/auth/api-client';
import { APP_ROLES } from '../../shared/auth/roles';
import { editorTabsStore } from '../../src/services/shell/editor-tabs-store';
import { activityBarStore } from '../../src/services/shell/activity-bar-store';
import { sidePanelStore } from '../../src/services/shell/side-panel-store';
import { executionStore } from '../../src/services/execution/execution-store';
import { trashService } from '../../src/services/files/trash-service';
import { archiveService } from '../../src/services/files/archive-service';
import { chatStore } from '../../src/services/chat/chat-store';
import { featureFlagRegistry } from '../../shared/flags/feature-flag-registry';
import { configManager } from '../../src/services/config/config-manager';
import { proofAutomationClient } from '../../src/services/proof/proof-automation-client';
import { pyodideBuildService } from '../../src/services/discovery/pyodide-build-service';
import { discoveryEngine } from '../../src/services/discovery/DiscoveryEngine';
import { localFsProvider } from '../../src/services/storage/local-fs-provider';
import { githubProvider } from '../../src/services/storage/github-provider';
import { tokenVault } from '../../src/services/storage/webcrypto-keystore';
import { projectRepository } from '../../src/services/project-repository';
import { MonacoYjsAdapter } from '../../src/services/collaboration/monaco-yjs-adapter';
import { contextKeyService } from '../../src/services/navigation/context-key-service';
import { commandRegistry } from '../../src/services/navigation/command-registry';
import { APP_CONSTANTS } from '../../src/registries/constants';
import { AuthModal } from '../../src/components/auth/AuthModal';
import { StorageModal } from '../../src/components/storage/StorageModal';
import { BlueprintWorkspaceModal } from '../../src/components/collaboration/BlueprintWorkspaceModal';
import { BlueprintSyncPanel } from '../../src/components/proof/panels/BlueprintSyncPanel';
import { McpToolsDrawer } from '../../src/components/mcp/McpToolsDrawer';
import { SettingsModal } from '../../src/components/settings/SettingsModal';
import { settingsStore } from '../../src/services/settings/settings-store';
import { sharedWorkspaceClient } from '../../src/services/collaboration/blueprint-workspace-client';
import { defaultLeanLspClient } from '../../src/services/mcp/lean-lsp-client';
import * as leanExecutor from '../../src/services/lean-executor';
import { mathesisProvider } from '../../src/services/formalization/mathesis-provider';
import { ExecutionError } from '../../src/types/execution';

describe('Wave 10D — UI, Contexts, Navigation & Panel Branch Closure', () => {
  beforeEach(() => {
    localStorage.clear();
    window.history.pushState(null, '', '/');
    if (!URL.createObjectURL) {
      URL.createObjectURL = vi.fn().mockReturnValue('blob:mock');
    } else {
      vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock');
    }
    if (!URL.revokeObjectURL) {
      URL.revokeObjectURL = vi.fn();
    } else {
      vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    }
    Object.assign(navigator, {
      clipboard: { writeText: vi.fn().mockResolvedValue(undefined) },
    });
    Element.prototype.scrollIntoView = vi.fn();
    HTMLAnchorElement.prototype.click = vi.fn();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
    apiClient.setSessionBearerToken(null);
    sidePanelStore.setViewMode('explorer', 'tree');
    sidePanelStore.setCollapsed(false);
    activityBarStore.setPosition('left');
    executionStore.reset();
    trashService.emptyTrash();
    pyodideBuildService.setFeatureEnabled(false);
    tokenVault.clear();
  });

  it('covers App.tsx root views (/notebook, showcase, femev, ledger, settings), drawer tools, execution states, and zip upload', async () => {
    window.history.pushState(null, '', '/notebook');
    vi.spyOn(apiClient, 'fetchAuthStatus').mockResolvedValue({
      requiresBootstrap: false,
      envPasscodeConfigured: false,
      defaultRole: APP_ROLES.VIEWER,
      usersCount: 1,
    });
    vi.spyOn(apiClient, 'fetchCurrentSession').mockResolvedValue({
      authenticated: true,
      tokenId: 'tid-viewer',
      activeRole: APP_ROLES.VIEWER,
      baseRole: APP_ROLES.ADMIN,
      permissions: ['project:read'],
      expiresAt: '2027-01-01T00:00:00Z',
      user: { id: 'u1', username: 'ada', displayName: 'Ada', role: APP_ROLES.ADMIN, createdAt: '' },
    } as never);

    apiClient.setSessionBearerToken('tok-viewer');
    const app = render(<App />);
    await waitFor(() => expect(screen.getByText('POLYGLOT CODE STUDIO')).toBeTruthy());

    // Switch across Showcase -> open dialog -> close -> Virtualization tab
    fireEvent.keyDown(window, { key: '5', altKey: true });
    await waitFor(() => expect(screen.getByText(/Polyglot Design System Showcase/i)).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /Open Accessible Dialog/i }));
    await waitFor(() => expect(screen.getByText(/Export Workspace Archive/i)).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /Cancel/i }));
    const virtTab = screen.queryByRole('tab', { name: /Virtualization/i });
    if (virtTab) fireEvent.click(virtTab);

    // Switch to FEMEV view and Ledger view
    fireEvent.keyDown(window, { key: '3', altKey: true });
    await waitFor(() => expect(screen.getAllByText(/FEMEV/i).length).toBeGreaterThanOrEqual(1));
    fireEvent.keyDown(window, { key: '4', altKey: true });
    await waitFor(() => expect(screen.getByText(/Formal Proof Ledger/i)).toBeTruthy());

    // Back to Editor
    fireEvent.keyDown(window, { key: '1', altKey: true });
    await waitFor(() => expect(screen.getByRole('button', { name: /Verify Proof/i })).toBeTruthy());

    // Authenticated as VIEWER without proof:verify permission -> triggers FORBIDDEN_ROLE branch
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Verify Proof/i }));
    });
    await waitFor(() => expect(screen.getByText(/non dispone del permesso proof:verify/i)).toBeTruthy());

    // Close one tab then Reopen via Reopen button & Ctrl+Shift+T
    const closePyBtn = screen.getByRole('button', { name: /Close scratchpad\.py/i });
    fireEvent.click(closePyBtn);
    const reopenBtn = screen.queryByRole('button', { name: /Reopen \(/i });
    if (reopenBtn) {
      fireEvent.click(reopenBtn);
    }

    // Switch to Laboratorio avanzato, then open NavigationDrawer and launch lazy workbench tools
    fireEvent.click(screen.getByRole('button', { name: /^Laboratorio avanzato$/i }));
    const toolLabels = [
      'Discovery Hub',
      'Progetti',
      'Nuovo Progetto',
      'Auto-Correct L1-L5',
      'Proof Automation',
      'FEMEV Drawer',
      'Blueprint DAG',
      'AI Chat Studio',
      'LSpec & CI',
      'Pyodide Pipeline',
      'Archon Monitor',
      'GitHub & Storage',
      '5-Tier Memory',
      'Token Secrets',
      'MCP Tools',
      'Diff Viewer',
      'File Explorer',
    ];
    for (const label of toolLabels) {
      fireEvent.click(screen.getByRole('button', { name: /Apri menu navigazione/i }));
      const drawerEl = await waitFor(() => {
        const el = document.getElementById('navigation-drawer');
        if (!el) throw new Error('drawer missing');
        return el;
      });
      const toolBtn = within(drawerEl).getByRole('button', { name: new RegExp(`^${label}$`, 'i') });
      await act(async () => {
        fireEvent.click(toolBtn);
      });
    }

    // Trigger Ctrl+Enter & ZIP file input onChange
    fireEvent.keyDown(window, { key: 'Enter', ctrlKey: true });
    const zipInput = screen.getByLabelText(/Importa archivio ZIP progetto/i) as HTMLInputElement;
    const zipped = fflate.zipSync({ 'hello.py': new TextEncoder().encode('print(1)') });
    const zipFile = new File([zipped], 'demo.zip', { type: 'application/zip' });
    Object.defineProperty(zipFile, 'arrayBuffer', {
      value: async () => zipped.buffer.slice(zipped.byteOffset, zipped.byteOffset + zipped.byteLength),
    });
    await act(async () => {
      fireEvent.change(zipInput, { target: { files: [zipFile] } });
    });

    // Test simulated/error/verified execution store badges on right pane
    act(() => {
      executionStore.completeExecution(
        { stdout: '', stderr: 'stderr line', exitCode: 1, durationMs: 4, verified: false, simulated: true },
        'lean4',
      );
    });
    await waitFor(() => expect(screen.getByText(/stderr line/i)).toBeTruthy());

    act(() => {
      executionStore.completeExecution(
        { stdout: '', stderr: '', exitCode: 0, durationMs: 2, verified: true, simulated: false },
        'lean4',
      );
    });
    await waitFor(() => expect(screen.getByText(/No output\./i)).toBeTruthy());

    act(() => {
      executionStore.completeExecution(
        { stdout: 'failed theorem', stderr: '', exitCode: 1, durationMs: 3, verified: false, simulated: false },
        'lean4',
      );
    });
    await waitFor(() => expect(screen.getByText('failed theorem')).toBeTruthy());

    // Mobile nav buttons
    fireEvent.click(screen.getByRole('button', { name: /Vai al notebook/i }));
    fireEvent.click(screen.getByRole('button', { name: /Vai a Femev/i }));
    fireEvent.click(screen.getByRole('button', { name: /Vai all'editor/i }));
    fireEvent.click(screen.getByRole('button', { name: /Altre sezioni/i }));

    app.unmount();
  });

  it('covers DesignSystemShowcase, Tooltip, StorageSyncButton, and MenuBar branches', async () => {
    // Showcase + Tooltip focus/hover
    const sc = render(
      <div>
        <DesignSystemShowcase />
        <Tooltip content="Helpful tip" delay={0}>
          <button type="button">TipTarget</button>
        </Tooltip>
      </div>,
    );
    fireEvent.focus(screen.getByRole('button', { name: 'TipTarget' }));
    fireEvent.mouseEnter(screen.getByRole('button', { name: 'TipTarget' }));
    fireEvent.change(screen.getByPlaceholderText(/Enter Lean 4 statement/i), {
      target: { value: 'theorem z : True := by trivial' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Open Accessible Dialog/i }));
    fireEvent.click(screen.getByRole('button', { name: /Confirm Export/i }));
    sc.unmount();

    // StorageSyncButton variants via StorageContext + mocked providers
    vi.spyOn(apiClient, 'fetchAuthStatus').mockResolvedValue({
      requiresBootstrap: false,
      envPasscodeConfigured: false,
      defaultRole: APP_ROLES.VIEWER,
      usersCount: 1,
    });
    vi.spyOn(localFsProvider, 'promptSelectDirectory').mockResolvedValue({
      success: true,
      data: { folderName: 'LocalProj' },
    } as never);
    vi.spyOn(localFsProvider, 'readProjectFromDirectory').mockResolvedValue({
      success: false,
      error: new Error('empty'),
    } as never);
    vi.spyOn(localFsProvider, 'saveProject').mockResolvedValue({ success: true } as never);
    vi.spyOn(localFsProvider, 'checkSyncStatus').mockResolvedValue({
      status: 'uncommitted',
      diffs: [],
      message: 'Modified',
    });

    let storageApi!: ReturnType<typeof useStorageProvider>;
    function SyncHarness() {
      storageApi = useStorageProvider();
      return <StorageSyncButton />;
    }
    const sView = render(
      <AuthProvider>
        <PyodideProvider>
          <ProjectProvider>
            <StorageProvider>
              <SyncHarness />
            </StorageProvider>
          </ProjectProvider>
        </PyodideProvider>
      </AuthProvider>,
    );
    expect(screen.getByText('Browser DB')).toBeTruthy();

    await act(async () => {
      await storageApi.selectLocalFolder();
    });
    expect(screen.getByText('LocalProj')).toBeTruthy();

    await act(async () => {
      await storageApi.setGitHubRepoTarget('octo', 'lean-repo', 'main');
    });
    expect(screen.getByText('lean-repo@main')).toBeTruthy();
    sView.unmount();
  });

  it('covers MonacoTabs & WorkspaceGrid desktop/narrow, resizer, ZenMode, Diff & context menu branches', async () => {
    vi.spyOn(apiClient, 'fetchAuthStatus').mockResolvedValue({
      requiresBootstrap: false,
      envPasscodeConfigured: false,
      defaultRole: APP_ROLES.VIEWER,
      usersCount: 1,
    });

    // Corrupt & invalid layout schema fallbacks
    localStorage.setItem(APP_CONSTANTS.LOCAL_STORAGE_LAYOUT_KEY, '{bad-json');
    const originalInnerWidth = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { writable: true, configurable: true, value: 1440 });

    let projApi!: ReturnType<typeof useProjectContext>;
    function GridAndTabsHarness() {
      projApi = useProjectContext();
      return (
        <WorkspaceGrid
          language="lean4"
          editorNode={<div data-testid="editor-slot">Editor</div>}
          infoviewNode={<div data-testid="infoview-slot">Infoview</div>}
          outputNode={<div data-testid="output-slot">Output</div>}
          fileExplorerNode={<div data-testid="explorer-slot">Explorer</div>}
          isExplorerOpen={true}
          onToggleExplorer={vi.fn()}
          tabsNode={<MonacoTabs onNewFileClick={() => void projApi.createFile('new.txt', 'hi')} onSplitToggle={vi.fn()} />}
          pipelineNode={<div data-testid="pipeline-slot">Pipeline</div>}
          diffViewerNode={<div data-testid="diff-slot">DiffViewer</div>}
          isDiffActive={true}
        />
      );
    }

    const view = render(
      <AuthProvider>
        <PyodideProvider>
          <ProjectProvider>
            <GridAndTabsHarness />
          </ProjectProvider>
        </PyodideProvider>
      </AuthProvider>,
    );

    // Initially openTabs empty -> MonacoTabs renders null
    expect(screen.queryByRole('tablist')).toBeNull();

    await act(async () => {
      await projApi.loadProject({
        id: 'p-grid',
        name: 'GridProj',
        type: 'mixed',
        files: [
          { path: 'first.py', content: 'x=1', language: 'python', isDirty: false },
          { path: 'second.lean', content: 'def x := 1', language: 'lean4', isDirty: true },
          { path: 'third.txt', content: 'hi', language: 'text', isDirty: false },
        ],
        createdAt: '2026-01-01',
        updatedAt: '2026-01-01',
      });
      projApi.openFile('second.lean');
      projApi.openFile('third.txt');
    });

    // Diff slot active
    expect(screen.getByTestId('diff-slot')).toBeTruthy();

    // WorkspaceGrid desktop tabs + vertical separator drag
    fireEvent.click(screen.getByRole('button', { name: /Pipeline/i }));
    fireEvent.click(screen.getByRole('button', { name: /Output Console/i }));
    fireEvent.click(screen.getByRole('button', { name: /Infoview/i }));
    const sep = screen.getByRole('separator', { name: /Resize workspace panes/i });
    fireEvent.mouseDown(sep, { clientX: 500 });
    fireEvent.mouseMove(window, { clientX: 600 });
    fireEvent.mouseUp(window);

    // Toggle right ActivityBar position & narrow mobile layout
    act(() => {
      activityBarStore.setPosition('right');
      Object.defineProperty(window, 'innerWidth', { writable: true, configurable: true, value: 600 });
      window.dispatchEvent(new Event('resize'));
    });
    await waitFor(() => expect(screen.getAllByRole('button', { name: /Pipeline/i }).length).toBeGreaterThanOrEqual(1));
    fireEvent.click(screen.getByRole('button', { name: /Pipeline/i }));
    fireEvent.click(screen.getByRole('button', { name: /Output Console/i }));

    // MonacoTabs keyboard & context menu items: Close to Right, Close Others, Close
    const tabFirst = screen.getByRole('tab', { name: /first\.py/i });
    fireEvent.keyDown(tabFirst, { key: 'Enter' });
    fireEvent.keyDown(tabFirst, { key: ' ' });
    fireEvent.contextMenu(tabFirst, { clientX: 10, clientY: 10 });
    fireEvent.click(screen.getByRole('menuitem', { name: /Close to the Right/i }));

    await act(async () => {
      projApi.openFile('second.lean');
      projApi.openFile('third.txt');
    });
    fireEvent.contextMenu(screen.getByRole('tab', { name: /first\.py/i }), { clientX: 10, clientY: 10 });
    fireEvent.click(screen.getByRole('menuitem', { name: /Close Others/i }));

    // Ctrl+W ignored when input is focused
    const inp = document.createElement('input');
    document.body.appendChild(inp);
    inp.focus();
    fireEvent.keyDown(window, { key: 'w', ctrlKey: true });
    inp.blur();
    document.body.removeChild(inp);

    // Delete key on tab + Close menuitem
    fireEvent.keyDown(screen.getByRole('tab', { name: /first\.py/i }), { key: 'Delete' });
    expect(screen.queryByRole('tablist')).toBeNull();

    Object.defineProperty(window, 'innerWidth', { writable: true, configurable: true, value: originalInnerWidth });
    view.unmount();
  });

  it('covers FileExplorer & FilePreview context menu Preview, New File, Rename Esc/noop, DND & Archive extract', async () => {
    vi.spyOn(apiClient, 'fetchAuthStatus').mockResolvedValue({
      requiresBootstrap: false,
      envPasscodeConfigured: false,
      defaultRole: APP_ROLES.VIEWER,
      usersCount: 1,
    });
    const zipped = fflate.zipSync({ 'extracted/inside.py': new TextEncoder().encode('z = 3') });

    let projApi!: ReturnType<typeof useProjectContext>;
    function ExplorerOnly() {
      projApi = useProjectContext();
      return <FileExplorer onImportZipClick={vi.fn()} />;
    }

    const v = render(
      <AuthProvider>
        <PyodideProvider>
          <ProjectProvider>
            <ExplorerOnly />
          </ProjectProvider>
        </PyodideProvider>
      </AuthProvider>,
    );

    await act(async () => {
      await projApi.loadProject({
        id: 'proj-fe',
        name: 'FE',
        type: 'python',
        files: [
          { path: 'dir/sub.py', content: 'x'.repeat(2100), language: 'python' },
          { path: 'root.txt', content: 'short', language: 'text' },
          { path: 'bundle.zip', content: '', language: 'text' },
        ],
        createdAt: '2026-01-01',
        updatedAt: '2026-01-01',
      });
    });

    // Context menu -> Preview -> truncated + KB -> close preview
    fireEvent.contextMenu(screen.getByText('sub.py').closest('[role="button"]')!, { clientX: 20, clientY: 20 });
    fireEvent.click(screen.getByRole('menuitem', { name: /Preview/i }));
    await waitFor(() => expect(screen.getByText(/more characters truncated for preview/i)).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /Close Preview/i }));

    // Direct FilePreview with extensionless file (< 1024 B)
    const fp = render(<FilePreview path="README" content="plain body" onClose={vi.fn()} />);
    expect(screen.getByText('TEXT')).toBeTruthy();
    expect(screen.getByText('10 B')).toBeTruthy();
    fp.unmount();

    // Context menu -> New File
    fireEvent.contextMenu(screen.getByText('root.txt').closest('[role="button"]')!, { clientX: 25, clientY: 25 });
    fireEvent.click(screen.getByRole('menuitem', { name: /New File/i }));
    expect(screen.getByPlaceholderText(/src\/main\.py/i)).toBeTruthy();

    // Rename unchanged + Escape
    fireEvent.keyDown(screen.getByText('root.txt').closest('[role="button"]')!, { key: 'F2' });
    const renameInp = screen.getByDisplayValue('root.txt');
    fireEvent.keyDown(renameInp, { key: 'Enter' }); // unchanged -> closes
    fireEvent.keyDown(screen.getByText('root.txt').closest('[role="button"]')!, { key: 'F2' });
    fireEvent.keyDown(screen.getByDisplayValue('root.txt'), { key: 'Escape' });

    // Drag and drop root.txt onto folder 'dir'
    const rootItem = screen.getByText('root.txt').closest('[role="button"]')!;
    const dirBtn = screen.getByRole('button', { name: /^dir$/i });
    fireEvent.dragStart(rootItem, { dataTransfer: { setData: vi.fn(), effectAllowed: 'move' } });
    fireEvent.dragOver(dirBtn);
    await act(async () => {
      fireEvent.drop(dirBtn);
    });

    // Non-Error throw in archiveService.createArchive
    vi.spyOn(archiveService, 'createArchive').mockImplementationOnce(() => {
      throw 'raw zip err';
    });
    fireEvent.click(screen.getByRole('button', { name: /Create ZIP Archive/i }));
    expect(screen.getByText('Failed to create archive')).toBeTruthy();
    expect(zipped.byteLength).toBeGreaterThan(0);

    v.unmount();
  });

  it('covers AutoCorrectionPanel fallback/catch paths & ChatPanel sessions, providers, probes & diffs', async () => {
    const fetchSpy = vi.spyOn(apiClient, 'authorizedFetch');
    const onApplyFix = vi.fn();

    // AutoCorrectionPanel error & non-Error fallback paths
    const ac = render(
      <AutoCorrectionPanel
        isOpen={true}
        onClose={vi.fn()}
        currentCode="def f(): pass"
        language="python"
        onApplyFix={onApplyFix}
      />,
    );
    fireEvent.click(screen.getByRole('checkbox'));
    fetchSpy.mockRejectedValueOnce('raw L1 string');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Run Deterministic Ruff Fixer/i }));
    });
    fireEvent.click(screen.getByRole('button', { name: /L2/i }));
    fetchSpy.mockResolvedValueOnce(new Response(JSON.stringify({}), { status: 500 }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Run Feedback-Loop Auto-Repair/i }));
    });
    fetchSpy.mockRejectedValueOnce(new Error('L2 crash'));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Run Feedback-Loop Auto-Repair/i }));
    });
    fireEvent.click(screen.getByRole('button', { name: /L3/i }));
    fetchSpy.mockRejectedValueOnce('L3 boom');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Run Specialized Model Repair/i }));
    });
    ac.unmount();

    // ChatPanel inside ProjectProvider + sessions + providers + SpeculativeProbeCard + DiffPreviewModal
    vi.spyOn(apiClient, 'fetchAuthStatus').mockResolvedValue({
      requiresBootstrap: false,
      envPasscodeConfigured: false,
      defaultRole: APP_ROLES.VIEWER,
      usersCount: 1,
    });
    featureFlagRegistry.set('ENABLE_AGENTIC_AUTOMATION', true);
    let projApi!: ReturnType<typeof useProjectContext>;
    function ChatHarness() {
      projApi = useProjectContext();
      return <ChatPanel />;
    }
    const cv = render(
      <AuthProvider>
        <PyodideProvider>
          <ProjectProvider>
            <ChatHarness />
          </ProjectProvider>
        </PyodideProvider>
      </AuthProvider>,
    );

    await act(async () => {
      await projApi.loadProject({
        id: 'proj-chat',
        name: 'ChatProj',
        type: 'lean4',
        files: [{ path: 'Main.lean', content: 'theorem a : True := by sorry', language: 'lean4' }],
        createdAt: '2026-01-01',
        updatedAt: '2026-01-01',
      });
    });

    // Show sessions list, create new session, switch provider to 'no-ai' & model
    fireEvent.click(screen.getByTitle(/Show Sessions/i));
    fireEvent.click(screen.getByTitle(/New Conversation/i));
    fireEvent.change(screen.getByLabelText(/Select AI Provider/i), { target: { value: 'no-ai' } });
    fireEvent.change(screen.getByLabelText(/Select Model/i), { target: { value: 'local-heuristic-prover' } });

    // Toggle autonomous mode checkbox
    const autoCheckbox = screen.getByRole('checkbox');
    fireEvent.click(autoCheckbox);

    // Send /nope in no-ai + slash help + Shift+Enter (no send) + Enter (sends)
    const textbox = screen.getByRole('textbox', { name: /Chat prompt or slash command/i });
    fireEvent.change(textbox, { target: { value: '/prove goal' } });
    fireEvent.keyDown(textbox, { key: 'Enter', shiftKey: true });
    await act(async () => {
      fireEvent.keyDown(textbox, { key: 'Enter', shiftKey: false });
    });

    // Inject rich assistant message with speculative_probe + generic toolCall + proposedDiff via fresh session
    act(() => {
      const seeded = chatStore.createNewSession('Probe & Diff Session');
      seeded.messages.push({
        id: 'm-probe-diff',
        role: 'assistant',
        timestamp: Date.now(),
        status: 'complete',
        content: 'Probed tactics and prepared diff.',
        toolCalls: [
          {
            id: 'tc-1',
            name: 'polyglot_probe_tactic',
            status: 'completed',
            durationMs: 14,
            args: { text: 'rfl' },
            result: { valid: true, goalsBefore: ['⊢ 1 = 1'], goalsAfter: [], durationMs: 14 },
          },
          {
            id: 'tc-2',
            name: 'polyglot_probe_tactic',
            status: 'failed',
            args: { text: 'bad' },
            result: { valid: false, errors: ['tactic bad failed'] },
          },
          {
            id: 'tc-3',
            name: 'read_file',
            status: 'completed',
            durationMs: 5,
            args: { path: 'Main.lean' },
            result: { ok: true },
          },
        ],
        proposedDiff: {
          path: 'Main.lean',
          originalContent: 'sorry',
          proposedContent: 'trivial',
          applied: false,
        },
      });
      chatStore.selectSession(seeded.id);
    });

    // Wait for card render and expand toolCallCard + toggle probe card + inspect diff modal + apply diff
    await waitFor(() => expect(screen.getByText(/Inspect Diff/i)).toBeTruthy());
    fireEvent.click(screen.getByText('read_file'));
    fireEvent.click(screen.getByRole('button', { name: /Inspect Diff/i }));
    await waitFor(() => expect(screen.getByRole('dialog', { name: /Inspect Proposed Code Diff/i })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /Apply this tactic/i }));

    // Delete session button
    const delSessionBtns = screen.getAllByTitle(/Delete Session/i);
    if (delSessionBtns[0]) fireEvent.click(delSessionBtns[0]);
    cv.unmount();
  });

  it('covers ProjectDiscoveryModal, FemevDrawer, ProposalLoopPanel, TranslationPanel & CollaborationPanel', async () => {
    vi.spyOn(discoveryEngine, 'search').mockImplementation(async (query, eco) => {
      const { CURATED_PACKAGES } = await import('../../src/services/discovery/DiscoveryEngine');
      if (query === 'nothing_matches_xyz') {
        return { packages: [], total: 0, fromCache: false };
      }
      return {
        packages: CURATED_PACKAGES.filter((p) => eco === 'all' || p.ecosystem === eco),
        total: CURATED_PACKAGES.length,
        fromCache: true,
      };
    });
    pyodideBuildService.setFeatureEnabled(true);

    const onCloseDisc = vi.fn();
    const onImportProj = vi.fn();
    const discClosed = render(
      <ProjectDiscoveryModal isOpen={false} onClose={onCloseDisc} onImportProject={onImportProj} />,
    );
    expect(discClosed.container.firstChild).toBeNull();
    discClosed.unmount();

    const disc = render(
      <ProjectDiscoveryModal isOpen={true} onClose={onCloseDisc} onImportProject={onImportProj} />,
    );
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onCloseDisc).toHaveBeenCalled();

    // Ecosystem tabs, expand details, clear query
    fireEvent.click(screen.getByRole('button', { name: /Lean 4/i }));
    fireEvent.click(screen.getByRole('button', { name: /Python WASM/i }));
    fireEvent.click(screen.getByRole('button', { name: /Tutti/i }));
    const inspectBtns = await waitFor(
      () => screen.getAllByRole('button', { name: /Ispeziona dipendenze/i }),
      { timeout: 2000 },
    );
    fireEvent.click(inspectBtns[0]!);
    fireEvent.click(screen.getByRole('button', { name: /Nascondi dettagli/i }));

    const searchInp = screen.getByPlaceholderText(/Cerca per nome/i);
    fireEvent.change(searchInp, { target: { value: 'nothing_matches_xyz' } });
    await waitFor(() => expect(screen.getByText(/Nessun progetto trovato/i)).toBeTruthy(), { timeout: 2000 });
    fireEvent.click(screen.getByRole('button', { name: /Reimposta filtri di ricerca/i }));
    await waitFor(() => expect(screen.getAllByRole('button', { name: /Importa Progetto/i }).length).toBeGreaterThan(0), { timeout: 2000 });

    const buildReqBtn = screen.queryByRole('button', { name: /Richiedi pyodide-build/i });
    if (buildReqBtn) {
      fireEvent.click(buildReqBtn);
    }
    fireEvent.click(screen.getAllByRole('button', { name: /Importa Progetto/i })[0]!);
    expect(onImportProj).toHaveBeenCalled();
    disc.unmount();

    // FemevDrawer all tabs
    const onApplyEditor = vi.fn();
    const fdClosed = render(<FemevDrawer isOpen={false} onClose={vi.fn()} />);
    expect(fdClosed.container.firstChild).toBeNull();
    fdClosed.unmount();

    const fd = render(
      <FemevDrawer isOpen={true} onClose={vi.fn()} onApplyCodeToEditor={onApplyEditor} />,
    );
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Run Python Simulation/i }));
    });
    fireEvent.click(screen.getByRole('button', { name: /Advance to Conjecture/i }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Validate via Veriphy CAS/i }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Verify 6-Kernel Consensus/i }));
    });

    for (const tabName of ['Paperproof', 'Timeline', '6-Kernel']) {
      fireEvent.click(screen.getByRole('button', { name: tabName }));
    }
    expect(screen.getByText(/Lean 4\.35\.0 Multi-Kernel Matrix/i)).toBeTruthy();
    fireEvent.click(screen.getByTitle(/Close Drawer/i));
    fd.unmount();

    // ProposalLoopPanel
    const fetchSpy = vi.spyOn(apiClient, 'authorizedFetch');
    const pl = render(<ProposalLoopPanel />);
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ detail: 'Flag off', title: 'FEATURE_DISABLED' }), { status: 503 }),
    );
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Run Proposal Loop/i }));
    });
    await waitFor(() => expect(screen.getByRole('button', { name: /Apri Feature Flags/i })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /Apri Feature Flags/i }));

    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          proved: true,
          totalIterations: 3,
          totalCostUsd: 0.12,
          totalTimeMs: 4200,
          candidateProof: 'by omega',
          lessons: [{ id: 'l1', iteration: 1, errorClass: 'type', lesson: 'Try omega' }],
        }),
        { status: 200 },
      ),
    );
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Run Proposal Loop/i }));
    });
    await waitFor(() => expect(screen.getByText('CANDIDATE_CLOSED')).toBeTruthy());

    fetchSpy.mockRejectedValueOnce(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Run Proposal Loop/i }));
    });
    await waitFor(() => expect(screen.getByText('ABORTED')).toBeTruthy());

    fetchSpy.mockRejectedValueOnce('raw loop error');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Run Proposal Loop/i }));
    });
    pl.unmount();

    // TranslationPanel
    const tp = render(<TranslationPanel />);
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ translatedCode: 'def d := 1', lossyWarning: 'Lossy' }), { status: 200 }),
    );
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Using PastaLean\/Lungo/i }));
    });
    await waitFor(() => expect(screen.getByText(/LOSSY_TRANSLATION/i)).toBeTruthy());

    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          passed: true,
          checks: { definitionalRfl: true, lungoAssurance: true, differentialPassed: 20, differentialTotal: 20 },
          differentialRows: [
            { input: 3, py: '6', lean: '6', match: true },
            { input: 4, py: '8', lean: '9', match: false },
          ],
        }),
        { status: 200 },
      ),
    );
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Check Fidelity/i }));
    });
    await waitFor(() => expect(screen.getByText('FIDELITY_CONFIRMED')).toBeTruthy());

    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ detail: 'Disabled', title: 'FEATURE_DISABLED' }), { status: 503 }),
    );
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Check Fidelity/i }));
    });
    await waitFor(() => expect(screen.getByText('FIDELITY_FAILED')).toBeTruthy());
    fetchSpy.mockRejectedValueOnce('net err');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Check Fidelity/i }));
    });
    tp.unmount();

    // CollaborationPanel enabled/connected/disconnect/error
    featureFlagRegistry.set('ENABLE_YJS_COLLABORATION', false);
    const cpDisabled = render(<CollaborationPanel />);
    expect(screen.getByText(/ENABLE_YJS_COLLABORATION=false/i)).toBeTruthy();
    cpDisabled.unmount();

    featureFlagRegistry.set('ENABLE_YJS_COLLABORATION', true);
    const applyLocalText = vi.fn();
    const destroy = vi.fn();
    vi.spyOn(MonacoYjsAdapter, 'connectSession').mockImplementationOnce(async (opts) => {
      opts.onStatusChange('connecting');
      opts.onPeersChange([{ clientId: 1, userName: 'Ada', color: '#fff' }]);
      opts.onStatusChange('connected');
      opts.onRemoteText?.('remote update');
      return { applyLocalText, destroy } as never;
    });
    const cp = render(<CollaborationPanel bufferContent="init" onRemoteBufferChange={vi.fn()} />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^Connect$/i }));
    });
    await waitFor(() => expect(screen.getByText(/Connected · 1 peer$/i)).toBeTruthy());
    cp.rerender(<CollaborationPanel bufferContent="updated" onRemoteBufferChange={vi.fn()} />);
    expect(applyLocalText).toHaveBeenCalledWith('updated');
    fireEvent.click(screen.getByRole('button', { name: /Disconnect/i }));
    expect(destroy).toHaveBeenCalled();

    vi.spyOn(MonacoYjsAdapter, 'connectSession').mockRejectedValueOnce('auth fail string');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^Connect$/i }));
    });
    await waitFor(() => expect(screen.getByText('Auth Error')).toBeTruthy());
    cp.unmount();
  });

  it('covers ProjectDrawer, RecommendationsPanel, AxlePanel & direct ProjectContext / StorageContext edge branches', async () => {
    vi.spyOn(apiClient, 'fetchAuthStatus').mockResolvedValue({
      requiresBootstrap: false,
      envPasscodeConfigured: false,
      defaultRole: APP_ROLES.VIEWER,
      usersCount: 1,
    });

    // Context hook outside provider guards
    function BadProjHook() {
      useProjectContext();
      return null;
    }
    function BadStorageHook() {
      useStorageProvider();
      return null;
    }
    expect(() => render(<BadProjHook />)).toThrow(/useProjectContext must be used within/i);
    expect(() => render(<BadStorageHook />)).toThrow(/useStorageProvider must be used within/i);

    // RecommendationsPanel + deviceMemory + confirm & cancel & error apply
    Object.defineProperty(navigator, 'deviceMemory', { value: 32, configurable: true });
    const rp = render(<RecommendationsPanel />);
    const dismissBtns = screen.queryAllByRole('button', { name: /Dismiss \(90d\)/i });
    const applyBtns = screen.queryAllByRole('button', { name: /Review & Apply/i });
    if (applyBtns[0]) {
      fireEvent.click(applyBtns[0]);
      fireEvent.click(screen.getByRole('button', { name: /^Cancel$/i }));
      fireEvent.click(screen.getAllByRole('button', { name: /Review & Apply/i })[0]!);
      fireEvent.click(screen.getByRole('button', { name: /Confirm & Apply/i }));
    }
    if (dismissBtns[1]) {
      fireEvent.click(dismissBtns[1]);
    }
    vi.spyOn(configManager, 'applyProposal').mockReturnValueOnce({
      ok: false,
      error: { message: 'Validation refused' },
    } as never);
    const applyBtns2 = screen.queryAllByRole('button', { name: /Review & Apply/i });
    if (applyBtns2[0]) {
      fireEvent.click(applyBtns2[0]);
      fireEvent.click(screen.getByRole('button', { name: /Confirm & Apply/i }));
    }
    rp.unmount();

    // AxlePanel disprove / extract / simplify + consent + 403 error
    const onApplyAxle = vi.fn();
    const ap = render(<AxlePanel currentCode="theorem t : True := by trivial" onApplyCode={onApplyAxle} />);
    fireEvent.click(screen.getByRole('button', { name: /Run AXLE Metaprogramming/i }));
    // Close or confirm consent modal
    fireEvent.click(screen.getByRole('button', { name: /Grant Consent/i }));
    vi.spyOn(proofAutomationClient, 'disprove').mockResolvedValueOnce({
      hasCounterexample: true,
      counterexample: 'n = 0',
      negationProof: 'by decide',
      timeMs: 12,
    } as never);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Run AXLE Metaprogramming/i }));
    });
    await waitFor(() => expect(screen.getByText('Counterexample Identified')).toBeTruthy());

    fireEvent.click(screen.getByRole('button', { name: /Extract States/i }));
    vi.spyOn(proofAutomationClient, 'extractProofStates').mockResolvedValueOnce({
      totalLines: 1,
      perLineStates: [{ line: 1, codeLine: 'trivial', state: 'no goals' }],
    } as never);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Run AXLE Metaprogramming/i }));
    });

    fireEvent.click(screen.getByRole('button', { name: /Simplify Proof/i }));
    vi.spyOn(proofAutomationClient, 'simplifyProof').mockResolvedValueOnce({
      tacticsRemoved: 1,
      originalLength: 20,
      simplifiedLength: 10,
      simplifiedCode: 'by exact True.intro',
    } as never);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Run AXLE Metaprogramming/i }));
    });
    await waitFor(() => expect(screen.getByRole('button', { name: /Apply Simplified Code/i })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /Apply Simplified Code/i }));
    expect(onApplyAxle).toHaveBeenCalledWith('by exact True.intro');

    vi.spyOn(proofAutomationClient, 'simplifyProof').mockRejectedValueOnce(
      Object.assign(new Error('Consent missing'), { status: 403 }),
    );
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Run AXLE Metaprogramming/i }));
    });
    ap.unmount();

    // ProjectDrawer create python/lean4, pin, export ZIP, delete cancel/confirm, open inactive
    vi.spyOn(projectRepository, 'listProjects').mockResolvedValue([
      {
        id: 'pd-1',
        name: 'SavedPy',
        type: 'python',
        files: [{ path: 'a.py', content: 'x=1', language: 'python' }],
        createdAt: '2026-01-01',
        updatedAt: '2026-01-01',
        isPinned: false,
      },
      {
        id: 'pd-2',
        name: 'SavedMixed',
        type: 'mixed',
        files: [],
        createdAt: '2026-01-01',
        updatedAt: '2026-01-01',
        isPinned: true,
      },
    ]);
    vi.spyOn(projectRepository, 'saveProject').mockResolvedValue(undefined);
    vi.spyOn(projectRepository, 'deleteProject').mockResolvedValue(undefined);
    vi.spyOn(projectRepository, 'triggerDownload').mockImplementation(() => undefined);

    const pd = render(
      <AuthProvider>
        <PyodideProvider>
          <ProjectProvider>
            <ProjectDrawer isOpen={true} onClose={vi.fn()} onOpenZipDialog={vi.fn()} />
          </ProjectProvider>
        </PyodideProvider>
      </AuthProvider>,
    );
    await waitFor(() => expect(screen.getByText('SavedPy')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /Create New Multi-File Project/i }));
    fireEvent.click(screen.getByRole('button', { name: /^python$/i }));
    fireEvent.change(screen.getByPlaceholderText(/My Formal Verification Library/i), {
      target: { value: 'NewPyLib' },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Create Project/i }));
    });
    fireEvent.click(screen.getAllByTitle(/Download ZIP archive/i)[0]!);
    fireEvent.click(screen.getByTitle(/Delete project "SavedPy"/i));
    fireEvent.click(screen.getByRole('button', { name: /^Cancel$/i }));
    fireEvent.click(screen.getByTitle(/Delete project "SavedPy"/i));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^Confirm$/i }));
    });
    pd.unmount();

    // ProjectContext & StorageContext error / offline / deviceFlow / push / pull branches
    let projApi!: ReturnType<typeof useProjectContext>;
    let storApi!: ReturnType<typeof useStorageProvider>;
    let pyApi!: ReturnType<typeof usePyodideContext>;
    function CtxHarness() {
      projApi = useProjectContext();
      storApi = useStorageProvider();
      pyApi = usePyodideContext();
      return <span data-testid="ctx-ready">{pyApi.status}</span>;
    }

    const ch = render(
      <AuthProvider>
        <PyodideProvider>
          <ProjectProvider>
            <StorageProvider>
              <CtxHarness />
            </StorageProvider>
          </ProjectProvider>
        </PyodideProvider>
      </AuthProvider>,
    );

    // ProjectContext operations when currentProject is null
    await act(async () => {
      await projApi.createFile('orphan.py', '1');
      await projApi.deleteFile('orphan.py');
      projApi.updateFileContent('orphan.py', '2');
      expect(projApi.getActiveFile()).toBeNull();
      expect(await projApi.togglePinProject('missing-id')).toBe(false);
    });

    // importZipFile invalid extension & corrupt zip
    const badFile = new File([new TextEncoder().encode('not zip')], 'bad.zip', { type: 'application/zip' });
    Object.defineProperty(badFile, 'arrayBuffer', {
      value: async () => new TextEncoder().encode('not zip').buffer,
    });
    await act(async () => {
      const res = await projApi.importZipFile(badFile);
      expect(res.success).toBe(false);
    });

    // StorageContext failure/edge branches
    vi.spyOn(localFsProvider, 'promptSelectDirectory').mockResolvedValueOnce({
      success: false,
      error: new Error('User cancelled'),
    } as never);
    await act(async () => {
      expect(await storApi.selectLocalFolder()).toBe(false);
    });

    vi.spyOn(githubProvider, 'initiateDeviceFlow').mockResolvedValueOnce({
      success: false,
      error: new Error('No OAuth client'),
    } as never);
    await act(async () => {
      expect(await storApi.startDeviceFlow('cid')).toBeNull();
      expect(await storApi.unlockVault('wrong')).toBe(false);
      storApi.lockVault();
      storApi.clearVault();
      expect(await storApi.pullFromGitHub('o', 'r', 'main')).toBe(false);
      expect(await storApi.pushToGitHub('msg')).toBeNull();
      expect(await storApi.syncCurrentProject()).toBe(false);
    });

    // Valid project + github push/pull + deviceFlow poll success
    await act(async () => {
      await projApi.loadProject({
        id: 'p-stor',
        name: 'StorProj',
        type: 'lean4',
        files: [{ path: 'Main.lean', content: 'def k := 1', language: 'lean4' }],
        createdAt: '2026-01-01',
        updatedAt: '2026-01-01',
      });
    });

    vi.useFakeTimers();
    vi.spyOn(githubProvider, 'initiateDeviceFlow').mockResolvedValueOnce({
      success: true,
      data: { device_code: 'dc', user_code: 'UC-1', verification_uri: 'https://github.com/login/device', expires_in: 60, interval: 5 },
    } as never);
    vi.spyOn(githubProvider, 'pollDeviceToken')
      .mockResolvedValueOnce({ success: true, data: { error: 'authorization_pending' } } as never)
      .mockResolvedValueOnce({ success: true, data: { access_token: 'gho_123' } } as never);
    vi.spyOn(githubProvider, 'getUserProfile').mockResolvedValue({
      success: true,
      data: { login: 'ada', avatarUrl: '' },
    } as never);
    vi.spyOn(githubProvider, 'listRepositories').mockResolvedValue({ success: true, data: [] } as never);
    vi.spyOn(githubProvider, 'checkSyncStatus').mockResolvedValue({ status: 'synced', diffs: [] } as never);
    vi.spyOn(githubProvider, 'commitAndPush').mockResolvedValue({
      success: true,
      data: { commitSha: 'abcdef1234', filesCommitted: 1 },
    } as never);
    vi.spyOn(githubProvider, 'pullProject').mockResolvedValue({
      success: true,
      data: {
        id: 'p-pulled',
        name: 'Pulled',
        type: 'lean4',
        files: [{ path: 'Main.lean', content: 'def p := 2', language: 'lean4' }],
        createdAt: '2026-01-01',
        updatedAt: '2026-01-01',
      },
    } as never);

    await act(async () => {
      await storApi.startDeviceFlow('cid');
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5100);
      await vi.advanceTimersByTimeAsync(5100);
    });
    await act(async () => {
      await storApi.setGitHubRepoTarget('octo', 'r', 'main');
      expect(await storApi.syncCurrentProject()).toBe(true);
      expect(await storApi.pullFromGitHub('octo', 'r', 'main')).toBe(true);
    });
    vi.useRealTimers();
    ch.unmount();
  });

  it('covers AuthModal & StorageModal branches (bootstrap, all login modes, vault tokens/users CRUD, GitHub push/pull, PAT & clipboard fallback)', async () => {
    // 1) AuthModal closed -> null
    const closedAuth = render(
      <AuthProvider>
        <AuthModal isOpen={false} onClose={vi.fn()} />
      </AuthProvider>,
    );
    expect(closedAuth.container.firstChild).toBeNull();
    closedAuth.unmount();

    // 2) Bootstrap admin flow
    vi.spyOn(apiClient, 'fetchAuthStatus').mockResolvedValueOnce({
      requiresBootstrap: true,
      envPasscodeConfigured: false,
      userCount: 0,
    });
    vi.spyOn(apiClient, 'bootstrapAdminAccount')
      .mockRejectedValueOnce(new Error('Bootstrap failed'))
      .mockResolvedValueOnce({
        authenticated: true,
        token: 'raw-boot',
        tokenId: 't-boot',
        activeRole: APP_ROLES.ADMIN,
        baseRole: APP_ROLES.ADMIN,
        permissions: ['project:read', 'proof:verify'],
        expiresAt: '2027-01-01T00:00:00Z',
        user: { id: 'u-boot', username: 'rootadmin', displayName: 'Root', role: APP_ROLES.ADMIN, createdAt: '' },
      } as never);
    const onCloseAuth = vi.fn();
    const bootView = render(
      <AuthProvider>
        <AuthModal isOpen={true} onClose={onCloseAuth} />
      </AuthProvider>,
    );
    await waitFor(() => expect(screen.getByLabelText(/Username Admin/i)).toBeTruthy());
    fireEvent.change(screen.getByLabelText(/Username Admin/i), { target: { value: 'rootadmin' } });
    fireEvent.change(screen.getByLabelText(/Nome visualizzato/i), { target: { value: 'Root' } });
    fireEvent.change(screen.getByLabelText(/Password \(min 8 caratteri\)/i), { target: { value: 'supersecret123' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Crea Amministratore ed Entra/i }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Crea Amministratore ed Entra/i }));
    });
    expect(onCloseAuth).toHaveBeenCalled();
    bootView.unmount();

    // 3) Login modes: credentials, token, passcode (with envPasscodeConfigured=true)
    vi.spyOn(apiClient, 'fetchAuthStatus').mockResolvedValue({
      requiresBootstrap: false,
      envPasscodeConfigured: true,
      userCount: 2,
    });
    vi.spyOn(apiClient, 'loginWithCredentials')
      .mockRejectedValueOnce(new Error('Bad creds'))
      .mockResolvedValueOnce({
        authenticated: true,
        token: 'raw-cred',
        tokenId: 't-cred',
        activeRole: APP_ROLES.VIEWER,
        baseRole: APP_ROLES.VIEWER,
        permissions: ['project:read'],
        expiresAt: '2027-01-01T00:00:00Z',
        user: { id: 'u1', username: 'ada', displayName: 'Ada', role: APP_ROLES.VIEWER, createdAt: '' },
      } as never);
    vi.spyOn(apiClient, 'fetchCurrentSession').mockRejectedValueOnce(new Error('Invalid bearer'));

    const onCloseLogin = vi.fn();
    const loginView = render(
      <AuthProvider>
        <AuthModal isOpen={true} onClose={onCloseLogin} />
      </AuthProvider>,
    );
    await waitFor(() => expect(screen.getByRole('button', { name: /Passcode Admin/i })).toBeTruthy());

    // Switch to passcode mode (rejects), token mode (rejects), then credentials mode (succeeds)
    fireEvent.click(screen.getByRole('button', { name: /Passcode Admin/i }));
    fireEvent.change(screen.getByLabelText(/Passcode Amministratore Ambiente/i), { target: { value: 'pass-123' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Accedi al Workspace/i }));
    });
    fireEvent.click(screen.getByRole('button', { name: /Token Vault Bearer/i }));
    fireEvent.change(screen.getByLabelText(/Bearer Token dal Vault/i), { target: { value: 'tok_vault_123' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Accedi al Workspace/i }));
    });
    fireEvent.click(screen.getByRole('button', { name: /Utente e Password/i }));
    fireEvent.change(screen.getByLabelText(/^Username$/i), { target: { value: 'ada' } });
    fireEvent.change(screen.getByLabelText(/^Password$/i), { target: { value: 'pw123456' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Accedi al Workspace/i }));
    });
    expect(onCloseLogin).toHaveBeenCalled();
    loginView.unmount();

    // 4) Authenticated admin session: role switch, tokens tab (rotate/revoke/error), users tab (create/update/delete/error), logout
    vi.spyOn(apiClient, 'fetchCurrentSession').mockResolvedValue({
      authenticated: true,
      tokenId: null as unknown as string,
      activeRole: APP_ROLES.ADMIN,
      baseRole: APP_ROLES.ADMIN,
      permissions: ['project:read', 'settings:write'],
      expiresAt: '2027-01-01T00:00:00Z',
      user: { id: 'u-adm', username: 'admin', displayName: 'Admin', role: APP_ROLES.ADMIN, createdAt: '' },
    } as never);
    vi.spyOn(apiClient, 'switchSessionRole').mockResolvedValue({
      authenticated: true,
      tokenId: 't-adm',
      activeRole: APP_ROLES.ADMIN,
      baseRole: APP_ROLES.ADMIN,
      permissions: ['project:read'],
      expiresAt: '2027-01-01T00:00:00Z',
      user: { id: 'u-adm', username: 'admin', displayName: 'Admin', role: APP_ROLES.ADMIN, createdAt: '' },
    } as never);
    vi.spyOn(apiClient, 'logoutSession').mockResolvedValue(undefined);
    vi.spyOn(apiClient, 'fetchVaultTokens')
      .mockRejectedValueOnce('raw fetch tokens err')
      .mockResolvedValue([
        { id: 'vk-1', name: 'Active Key', role: APP_ROLES.VERIFIER, createdAt: '', expiresAt: '2027-01-01T00:00:00Z' },
        { id: 'vk-2', name: 'Revoked Key', createdAt: '', revokedAt: '2026-01-01T00:00:00Z' },
      ] as never);
    vi.spyOn(apiClient, 'createVaultToken')
      .mockRejectedValueOnce('raw create tok err')
      .mockResolvedValueOnce({ rawToken: 'pgs_new_secret_tok', summary: { id: 'vk-3', name: 'Workspace Token' } } as never);
    vi.spyOn(apiClient, 'rotateVaultToken').mockResolvedValueOnce({ newRawToken: 'pgs_rotated_tok' } as never);
    vi.spyOn(apiClient, 'revokeVaultToken').mockResolvedValueOnce(undefined);
    vi.spyOn(apiClient, 'fetchUsers')
      .mockRejectedValueOnce(new Error('Users load fail'))
      .mockResolvedValue([
        { id: 'u-1', username: 'ada', displayName: 'Ada', role: APP_ROLES.VIEWER, createdAt: '' },
      ] as never);
    vi.spyOn(apiClient, 'createUserAccount')
      .mockRejectedValueOnce(new Error('Duplicate user'))
      .mockResolvedValueOnce({ id: 'u-2', username: 'bob', displayName: 'Bob', role: APP_ROLES.VERIFIER, createdAt: '' } as never);
    vi.spyOn(apiClient, 'updateUserRoleRequest')
      .mockRejectedValueOnce('raw role fail')
      .mockResolvedValueOnce({ id: 'u-1', username: 'ada', displayName: 'Ada', role: APP_ROLES.COLLABORATOR, createdAt: '' } as never);
    vi.spyOn(apiClient, 'deleteUserAccount')
      .mockRejectedValueOnce(new Error('Cannot delete self'))
      .mockResolvedValueOnce(undefined);

    apiClient.setSessionBearerToken('tok-admin');
    const adminAuthView = render(
      <AuthProvider>
        <AuthModal isOpen={true} onClose={vi.fn()} />
      </AuthProvider>,
    );
    await waitFor(() => expect(screen.getByText('@admin · Token session')).toBeTruthy());

    // Role switch button
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Verifier/i }));
    });

    // Tokens tab (first hits fetch error, second succeeds)
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Token Vault/i }));
    });
    await waitFor(() => expect(screen.getByText('raw fetch tokens err')).toBeTruthy());
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Genera Token/i })); // rejects
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Genera Token/i })); // resolves & reloads tokens
    });
    await waitFor(() => expect(screen.getByText('pgs_new_secret_tok')).toBeTruthy());
    await act(async () => {
      fireEvent.click(screen.getByTitle(/Ruota token/i));
    });
    await act(async () => {
      fireEvent.click(screen.getByTitle(/Revoca token/i));
    });

    // Users tab (first fetchUsers fails, then re-open succeeds)
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Utenti & Ruoli/i }));
    });
    await waitFor(() => expect(screen.getByText('Users load fail')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /Sessione & Ruolo/i }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Utenti & Ruoli/i }));
    });
    await waitFor(() => expect(screen.getByLabelText('Ruolo utente ada')).toBeTruthy());

    fireEvent.change(screen.getByPlaceholderText('Username'), { target: { value: 'bob' } });
    fireEvent.change(screen.getByPlaceholderText(/Password \(min 8 char\)/i), { target: { value: 'password123' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^Crea$/i })); // reject
    });
    fireEvent.change(screen.getByPlaceholderText('Username'), { target: { value: 'bob' } });
    fireEvent.change(screen.getByPlaceholderText(/Password \(min 8 char\)/i), { target: { value: 'password123' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^Crea$/i })); // succeed
    });

    // Role change & delete (fail then succeed)
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Ruolo utente ada'), { target: { value: APP_ROLES.COLLABORATOR } });
    });
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Ruolo utente ada'), { target: { value: APP_ROLES.COLLABORATOR } });
    });
    await act(async () => {
      fireEvent.click(screen.getByLabelText('Elimina utente ada'));
    });
    await act(async () => {
      fireEvent.click(screen.getByLabelText('Elimina utente ada'));
    });

    fireEvent.click(screen.getByRole('button', { name: /Sessione & Ruolo/i }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Disconnetti e Revoca Sessione/i }));
    });
    adminAuthView.unmount();

    // 5) StorageModal: local folder, unlock vault error, PAT validation + raw error, device copy fallback, repo select + push fail + pull
    vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValueOnce(new Error('Clipboard blocked'));
    vi.spyOn(localFsProvider, 'promptSelectDirectory').mockResolvedValue({
      success: true,
      data: { folderName: 'WorkDir' },
    } as never);
    vi.spyOn(localFsProvider, 'readProjectFromDirectory').mockResolvedValue({
      success: false,
      error: new Error('none'),
    } as never);
    vi.spyOn(localFsProvider, 'saveProject').mockResolvedValue({ success: true } as never);
    vi.spyOn(localFsProvider, 'checkSyncStatus').mockResolvedValue({ status: 'synced', diffs: [] } as never);

    let storApi!: ReturnType<typeof useStorageProvider>;
    let projApi!: ReturnType<typeof useProjectContext>;
    function StorModalHarness() {
      storApi = useStorageProvider();
      projApi = useProjectContext();
      return <StorageModal />;
    }
    const smView = render(
      <AuthProvider>
        <PyodideProvider>
          <ProjectProvider>
            <StorageProvider>
              <StorModalHarness />
            </StorageProvider>
          </ProjectProvider>
        </PyodideProvider>
      </AuthProvider>,
    );
    expect(smView.container.firstChild).toBeNull();

    await act(async () => {
      await projApi.loadProject({
        id: 'p-sm',
        name: 'SM',
        type: 'lean4',
        files: [{ path: 'A.lean', content: 'def a := 1', language: 'lean4' }],
        createdAt: '2026-01-01',
        updatedAt: '2026-01-01',
      });
      await storApi.selectLocalFolder();
      storApi.openStorageModal();
    });
    await waitFor(() => expect(screen.getByText(/Connected: WorkDir/i)).toBeTruthy());
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Save Now to Disk/i }));
    });
    fireEvent.click(screen.getByRole('button', { name: /^Disconnect$/i }));

    // GitHub Auth & Vault tab: test PAT validation + encryption catch + Device Flow copy catch
    fireEvent.click(screen.getByRole('button', { name: /GitHub Auth & Vault/i }));
    fireEvent.click(screen.getByRole('button', { name: /Encrypt & Save into Vault/i }));
    expect(screen.getByText(/Personal Access Token cannot be empty/i)).toBeTruthy();

    fireEvent.change(screen.getByPlaceholderText(/GitHub Token/i), { target: { value: 'ghp_abc' } });
    fireEvent.change(screen.getByPlaceholderText(/Choose Master Passphrase/i), { target: { value: 'ab' } });
    fireEvent.click(screen.getByRole('button', { name: /Encrypt & Save into Vault/i }));
    expect(screen.getByText(/at least 4 characters/i)).toBeTruthy();

    vi.spyOn(tokenVault, 'encrypt').mockRejectedValueOnce('non-error string');
    fireEvent.change(screen.getByPlaceholderText(/Choose Master Passphrase/i), { target: { value: 'longpass' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Encrypt & Save into Vault/i }));
    });
    await waitFor(() => expect(screen.getByText('Encryption failed')).toBeTruthy());

    // Start device flow -> click Copy Code (clipboard fails gracefully) -> Cancel
    vi.spyOn(githubProvider, 'initiateDeviceFlow').mockResolvedValueOnce({
      success: true,
      data: { device_code: 'dc', user_code: 'CODE-99', verification_uri: 'https://github.com/login/device', expires_in: 60, interval: 60 },
    } as never);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Start Device Login/i }));
    });
    await waitFor(() => expect(screen.getByText('CODE-99')).toBeTruthy());
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Copy Code/i }));
    });
    fireEvent.click(screen.getByRole('button', { name: /^Cancel$/i }));

    // Encrypted vault stored -> lock & unlock failure -> Go to Commit tab unauth -> save valid PAT -> select repo & commit fail & pull
    vi.spyOn(githubProvider, 'getUserProfile').mockResolvedValue({
      success: true,
      data: { login: 'octo', name: 'Octo', avatarUrl: 'https://example.com/a.png' },
    } as never);
    vi.spyOn(githubProvider, 'listRepositories').mockResolvedValue({
      success: true,
      data: [
        { id: 1, fullName: 'octo/priv', defaultBranch: 'dev', isPrivate: true },
        { id: 2, fullName: 'octo/pub', defaultBranch: 'main', isPrivate: false },
      ],
    } as never);
    vi.spyOn(githubProvider, 'checkSyncStatus').mockResolvedValue({ status: 'uncommitted', diffs: [] } as never);
    vi.spyOn(githubProvider, 'commitAndPush')
      .mockResolvedValueOnce({
        success: false,
        error: new Error('Protected branch'),
      } as never)
      .mockResolvedValueOnce({
        success: true,
        data: { commitSha: 'deadbeef1234', filesCommitted: 1 },
      } as never);
    vi.spyOn(githubProvider, 'pullProject').mockResolvedValueOnce({
      success: false,
      error: new Error('Network error'),
    } as never);

    fireEvent.click(screen.getByRole('button', { name: /GitHub Sync & Commit/i }));
    expect(screen.getByText(/GitHub Authentication Required/i)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Go to Authentication/i }));

    fireEvent.change(screen.getByPlaceholderText(/GitHub Token/i), { target: { value: 'ghp_valid' } });
    fireEvent.change(screen.getByPlaceholderText(/Choose Master Passphrase/i), { target: { value: 'secret12' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Encrypt & Save into Vault/i }));
    });
    await waitFor(() => expect(screen.getByText(/@octo \(Authenticated\)/i)).toBeTruthy());

    // Lock vault then fail unlock once, then succeed unlock
    fireEvent.click(screen.getByRole('button', { name: /^Lock$/i }));
    fireEvent.change(screen.getByPlaceholderText(/Master Passphrase/i), { target: { value: 'wrongpass' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Unlock Vault/i }));
    });
    await waitFor(() => expect(screen.getByText(/Incorrect passphrase/i)).toBeTruthy());
    fireEvent.change(screen.getByPlaceholderText(/Master Passphrase/i), { target: { value: 'secret12' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Unlock Vault/i }));
    });
    await waitFor(() => expect(screen.getByText(/@octo \(Authenticated\)/i)).toBeTruthy());

    // Commit tab: select private repo, change branch, push failure then push success, pull
    fireEvent.click(screen.getByRole('button', { name: /GitHub Sync & Commit/i }));
    await act(async () => {
      fireEvent.change(screen.getByDisplayValue('Select a repository...'), { target: { value: 'octo/priv' } });
    });
    fireEvent.change(screen.getByPlaceholderText('main'), { target: { value: 'feature/x' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Commit & Push Atomically/i }));
    });
    await waitFor(() => expect(screen.getByText(/Connected to GitHub: octo\/priv@feature\/x|Protected branch|Commit failed/i)).toBeTruthy());
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Commit & Push Atomically/i }));
    });
    await waitFor(() => expect(screen.getByText(/Successfully pushed commit deadbee/i)).toBeTruthy());
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Pull from Remote/i }));
    });
    smView.unmount();
  });

  it('covers FileExplorer (empty/list/changes, rename errors, delete confirm, dragLeave) & ChatPanel (empty session, probes, diffs, export)', async () => {
    vi.spyOn(apiClient, 'fetchAuthStatus').mockResolvedValue({
      requiresBootstrap: false,
      envPasscodeConfigured: false,
      defaultRole: APP_ROLES.VIEWER,
      usersCount: 1,
    });

    let projApi!: ReturnType<typeof useProjectContext>;
    function ExplorerHarness() {
      projApi = useProjectContext();
      return <FileExplorer onImportZipClick={vi.fn()} />;
    }
    const feView = render(
      <AuthProvider>
        <PyodideProvider>
          <ProjectProvider>
            <ExplorerHarness />
          </ProjectProvider>
        </PyodideProvider>
      </AuthProvider>,
    );

    // Empty project tree message
    await act(async () => {
      await projApi.loadProject({
        id: 'fe-empty',
        name: 'EmptyFE',
        type: 'mixed',
        files: [],
        createdAt: '2026-01-01',
        updatedAt: '2026-01-01',
      });
    });
    expect(screen.getByText(/No files in workspace/i)).toBeTruthy();

    // Load project with dir, json, zip, clean + dirty
    await act(async () => {
      await projApi.loadProject({
        id: 'fe-full',
        name: 'FullFE',
        type: 'mixed',
        files: [
          { path: 'src/config.json', content: '{}', language: 'text', isDirty: true },
          { path: 'src/app.py', content: 'x = 1', language: 'python', isDirty: false },
          { path: 'proof.lean', content: 'def p := 1', language: 'lean4', isDirty: false },
          { path: 'pkg.zip', content: '', language: 'text', isDirty: false },
        ],
        createdAt: '2026-01-01',
        updatedAt: '2026-01-01',
      });
    });

    // Multi-select Ctrl+Click & Shift+Click, toggle folder collapse/expand, dragLeave
    const appRow = screen.getByText('app.py').closest('[role="button"]')!;
    const proofRow = screen.getByText('proof.lean').closest('[role="button"]')!;
    const folderRow = screen.getByText('src').closest('[role="button"]')!;
    fireEvent.click(appRow);
    fireEvent.click(proofRow, { shiftKey: true });
    fireEvent.click(proofRow, { ctrlKey: true });
    fireEvent.dragOver(folderRow);
    fireEvent.dragLeave(folderRow);
    fireEvent.click(folderRow); // collapse
    fireEvent.click(folderRow); // expand

    // Rename validation errors: slash & duplicate
    fireEvent.doubleClick(proofRow);
    const rnInput = screen.getByDisplayValue('proof.lean');
    fireEvent.change(rnInput, { target: { value: 'bad/name.lean' } });
    fireEvent.keyDown(rnInput, { key: 'Enter' });
    expect(screen.getByText(/cannot contain slashes/i)).toBeTruthy();

    fireEvent.change(rnInput, { target: { value: 'pkg.zip' } });
    fireEvent.keyDown(rnInput, { key: 'Enter' });
    expect(screen.getByText(/already exists/i)).toBeTruthy();

    fireEvent.change(rnInput, { target: { value: 'renamed.lean' } });
    await act(async () => {
      fireEvent.blur(rnInput);
    });
    await waitFor(() => expect(screen.getByText('renamed.lean')).toBeTruthy());

    // New file via context menu: submit empty blur + valid create
    fireEvent.contextMenu(screen.getByText('renamed.lean').closest('[role="button"]')!, { clientX: 5, clientY: 5 });
    fireEvent.click(screen.getByRole('menuitem', { name: /New File/i }));
    const nfInput = screen.getByPlaceholderText(/src\/main\.py/i);
    fireEvent.blur(nfInput);
    fireEvent.contextMenu(screen.getByText('renamed.lean').closest('[role="button"]')!, { clientX: 5, clientY: 5 });
    fireEvent.click(screen.getByRole('menuitem', { name: /New File/i }));
    fireEvent.change(screen.getByPlaceholderText(/src\/main\.py/i), { target: { value: 'added.py' } });
    await act(async () => {
      fireEvent.submit(screen.getByPlaceholderText(/src\/main\.py/i).closest('form')!);
    });

    // Context menu Rename + Delete cancel -> confirm
    fireEvent.contextMenu(screen.getByText('added.py').closest('[role="button"]')!, { clientX: 5, clientY: 5 });
    fireEvent.click(screen.getByRole('menuitem', { name: /Delete \(Move to Trash\)/i }));
    fireEvent.click(screen.getByRole('button', { name: /^Cancel$/i }));
    fireEvent.contextMenu(screen.getByText('added.py').closest('[role="button"]')!, { clientX: 5, clientY: 5 });
    fireEvent.click(screen.getByRole('menuitem', { name: /Delete \(Move to Trash\)/i }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^Confirm$/i }));
    });

    // Switch explorer viewModes: 'list' and 'changes' (dirty & empty)
    act(() => sidePanelStore.setViewMode('explorer', 'list'));
    expect(screen.getByText('src/config.json')).toBeTruthy();
    fireEvent.click(screen.getByText('src/config.json').closest('button')!);
    act(() => sidePanelStore.setViewMode('explorer', 'changes'));
    expect(screen.getByText('Modified Files')).toBeTruthy();
    feView.unmount();

    // ChatPanel edge branches: empty session fallbacks + rich messages + slash commands + export
    const cpView = render(
      <AuthProvider>
        <PyodideProvider>
          <ProjectProvider>
            <ChatPanel />
          </ProjectProvider>
        </PyodideProvider>
      </AuthProvider>,
    );
    // Delete all existing sessions so activeSession is undefined temporarily
    act(() => {
      for (const s of [...chatStore.getSnapshot().sessions]) {
        chatStore.deleteSession(s.id);
      }
    });
    fireEvent.change(screen.getByLabelText(/Select AI Provider/i), { target: { value: 'no-ai' } });
    fireEvent.change(screen.getByLabelText(/Select Model/i), { target: { value: 'default' } });

    // Create new session with user + assistant message (running tool, fallback probe, remaining goals probe, applied diff)
    act(() => {
      const s = chatStore.createNewSession('Branch Session');
      s.messages.push(
        { id: 'u-1', role: 'user', timestamp: Date.now(), status: 'complete', content: 'Help me' },
        {
          id: 'a-1',
          role: 'assistant',
          timestamp: Date.now(),
          status: 'complete',
          content: 'Checking tactics.',
          toolCalls: [
            { id: 'r1', name: 'running_tool', status: 'running', args: {} },
            { id: 'f1', name: 'failed_tool', status: 'failed', args: {} },
            { id: 'p-no-data', name: 'polyglot_probe_tactic', status: 'failed', args: { text: 'simp' } },
            {
              id: 'p-rem',
              name: 'polyglot_probe_tactic',
              status: 'completed',
              args: { text: 'intro h' },
              result: { valid: true, goalsBefore: [], goalsAfter: ['⊢ P'], durationMs: 7 },
            },
          ],
          proposedDiff: {
            path: 'Main.lean',
            originalContent: 'sorry',
            proposedContent: 'rfl',
            applied: false,
          },
        },
      );
      chatStore.selectSession(s.id);
    });

    await waitFor(() => expect(screen.getByText('Help me')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /Apply to File/i }));
    await waitFor(() => expect(screen.getByText('Applied')).toBeTruthy());

    // Second message diff reject + DiffPreview close button
    act(() => {
      const s = chatStore.getActiveSession()!;
      s.messages.push({
        id: 'a-2',
        role: 'assistant',
        timestamp: Date.now(),
        status: 'complete',
        content: 'Second diff',
        proposedDiff: { path: 'x.txt', originalContent: 'a', proposedContent: 'b', applied: false },
      });
      chatStore.selectSession(s.id);
    });
    await waitFor(() => expect(screen.getByRole('button', { name: /^Reject$/i })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /^Reject$/i }));

    // Export conversation + slash command '/' autocomplete + select button
    fireEvent.click(screen.getByTitle(/Export Conversation JSON/i));
    const box = screen.getByRole('textbox', { name: /Chat prompt or slash command/i });
    fireEvent.change(box, { target: { value: '/' } });
    const proveBtn = await waitFor(() => screen.getByRole('button', { name: '/prove' }));
    fireEvent.click(proveBtn);
    cpView.unmount();
  });

  it('covers AutoCorrectionPanel (lean4 L1-L5 & python L1-L3 success/error) & BlueprintSyncPanel', async () => {
    const fetchSpy = vi.spyOn(apiClient, 'authorizedFetch');
    const onApplyFix = vi.fn();

    // 1) AutoCorrectionPanel closed -> null
    const closedAc = render(
      <AutoCorrectionPanel isOpen={false} onClose={vi.fn()} currentCode="" language="lean4" onApplyFix={onApplyFix} />,
    );
    expect(closedAc.container.firstChild).toBeNull();
    closedAc.unmount();

    // 2) AutoCorrectionPanel in Lean 4 mode
    const acLean = render(
      <AutoCorrectionPanel
        isOpen={true}
        onClose={vi.fn()}
        currentCode={'theorem t : 1 = 1 := by\n  sorry'}
        language="lean4"
        compilerOutput={'Try this: rfl'}
        onApplyFix={onApplyFix}
      />,
    );
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Fix All in File/i }));
    });

    // L2 LeanProbe: 503 -> 400 (no msg) -> 200 (with Apply Fix)
    fireEvent.click(screen.getByRole('button', { name: /L2/i }));
    fetchSpy.mockResolvedValueOnce(new Response(JSON.stringify({}), { status: 503 }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Run Feedback-Loop Auto-Repair/i }));
    });
    fetchSpy.mockResolvedValueOnce(new Response(JSON.stringify({}), { status: 400 }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Run Feedback-Loop Auto-Repair/i }));
    });
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ result: { repairedCode: 'theorem t : 1 = 1 := by rfl', attempts: 1, closedBy: 'rfl' } }), { status: 200 }),
    );
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Run Feedback-Loop Auto-Repair/i }));
    });
    await waitFor(() => expect(screen.getByRole('button', { name: /Apply Fix to Workspace/i })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /Apply Fix to Workspace/i }));
    expect(onApplyFix).toHaveBeenCalledWith('theorem t : 1 = 1 := by rfl');

    // L3 Leanstral: offline + 200
    fireEvent.click(screen.getByRole('button', { name: /L3/i }));
    fetchSpy.mockResolvedValueOnce(new Response(JSON.stringify({}), { status: 503 }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Run Specialized Model Repair/i }));
    });
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ result: { repairedProof: 'by trivial' } }), { status: 200 }),
    );
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Run Specialized Model Repair/i }));
    });

    // L4 AXLE: grant consent -> 403, 429, 200, 500, Error throw
    fireEvent.click(screen.getByRole('button', { name: /L4/i }));
    fireEvent.click(screen.getByRole('checkbox'));
    fetchSpy.mockResolvedValueOnce(new Response(JSON.stringify({}), { status: 403 }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Execute AXLE Cloud Repair/i }));
    });
    fetchSpy.mockResolvedValueOnce(new Response(JSON.stringify({ retryAfter: 30 }), { status: 429 }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Execute AXLE Cloud Repair/i }));
    });
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ result: { repairedProof: 'by simp', passesApplied: [{ name: 'relax_defeq' }] } }), { status: 200 }),
    );
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Execute AXLE Cloud Repair/i }));
    });
    fetchSpy.mockResolvedValueOnce(new Response(JSON.stringify({}), { status: 500 }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Execute AXLE Cloud Repair/i }));
    });
    fetchSpy.mockRejectedValueOnce(new Error('L4 net error'));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Execute AXLE Cloud Repair/i }));
    });

    // L5 Veriphy: 503, 200 rejected, 200 verified, Error throw
    fireEvent.click(screen.getByRole('button', { name: /L5/i }));
    fetchSpy.mockResolvedValueOnce(new Response(JSON.stringify({}), { status: 503 }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Certify Algebraic Goal via Veriphy/i }));
    });
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ result: { kernelVerified: false } }), { status: 200 }),
    );
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Certify Algebraic Goal via Veriphy/i }));
    });
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ result: { kernelVerified: true, synthesizedTacticBlock: 'by ring' } }), { status: 200 }),
    );
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Certify Algebraic Goal via Veriphy/i }));
    });
    fetchSpy.mockRejectedValueOnce(new Error('L5 crash'));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Certify Algebraic Goal via Veriphy/i }));
    });
    acLean.unmount();

    // 3) AutoCorrectionPanel in Python mode: L1 fallback, L2 200, L3 contract fail & pass
    const acPy = render(
      <AutoCorrectionPanel isOpen={true} onClose={vi.fn()} currentCode="import os\nx = 1" language="python" onApplyFix={onApplyFix} />,
    );
    fetchSpy.mockResolvedValueOnce(new Response(JSON.stringify({}), { status: 500 }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Run Deterministic Ruff Fixer/i }));
    });
    fireEvent.click(screen.getByRole('button', { name: /L2/i }));
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ result: { repairedCode: 'x: int = 1', appliedFixes: ['T1'], diagnostics: [] } }), { status: 200 }),
    );
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Run Feedback-Loop Auto-Repair/i }));
    });
    fireEvent.click(screen.getByRole('button', { name: /L3/i }));
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ result: { repairedCode: 'x = 1', contractGatePassed: false, reason: 'Diverged', workerReports: [{ workerName: 'W1', description: 'Checked' }] } }), { status: 200 }),
    );
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Run Specialized Model Repair/i }));
    });
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ result: { repairedCode: 'x = 2', contractGatePassed: true, workerReports: [] } }), { status: 200 }),
    );
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Run Specialized Model Repair/i }));
    });
    acPy.unmount();

    // 4) BlueprintSyncPanel all 3 modes + drift + stubs + error
    const onApplyStub = vi.fn();
    const bsView = render(
      <BlueprintSyncPanel currentCode="def f(): pass" language="python" onApplyCode={onApplyStub} />,
    );
    vi.spyOn(proofAutomationClient, 'syncBlueprint')
      .mockRejectedValueOnce(new Error('Sync down'))
      .mockResolvedValueOnce({ mode: 'reconcile', timeMs: 8, driftDetected: false } as never)
      .mockResolvedValueOnce({
        mode: 'reconcile',
        timeMs: 11,
        driftDetected: true,
        discrepancies: [{ id: 'n1', type: 'missing', details: 'Drift detail' }],
      } as never)
      .mockResolvedValueOnce({
        mode: 'push',
        timeMs: 14,
        generatedStubs: 'theorem stub : True := by sorry',
        skippedFrozenNodes: ['frozen1'],
      } as never)
      .mockResolvedValueOnce({ mode: 'extract', timeMs: 6 } as never);

    for (let i = 0; i < 3; i++) {
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: /Execute Sync/i }));
      });
    }
    fireEvent.click(screen.getByRole('button', { name: /Generate Lean Stubs/i }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Execute Sync/i }));
    });
    await waitFor(() => expect(screen.getByRole('button', { name: /Append Stubs to Buffer/i })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /Append Stubs to Buffer/i }));
    expect(onApplyStub).toHaveBeenCalledWith('theorem stub : True := by sorry');
    fireEvent.click(screen.getByRole('button', { name: /Extract DAG/i }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Execute Sync/i }));
    });
    bsView.unmount();
  });

  it('covers BlueprintWorkspaceModal, McpToolsDrawer & SettingsModal branches', async () => {
    const mockWs = {
      id: 'ws-liquid-tensor',
      name: 'Liquid Tensor',
      toolchain: 'v4.35.0-rc4',
      nodes: [
        {
          id: 'base_ax',
          name: 'base_ax',
          kind: 'axiom',
          language: 'lean4',
          filePath: 'Base.lean',
          lineRange: { start: 1, end: 4 },
          signature: 'axiom base_ax : True',
          status: 'unproven',
          code: 'axiom base_ax : True',
          layer: 0,
        },
        {
          id: 'lemma_1',
          name: 'lemma_1',
          kind: 'theorem',
          language: 'lean4',
          filePath: 'Main.lean',
          lineRange: { start: 5, end: 10 },
          signature: 'theorem lemma_1 : True',
          status: 'claimed',
          claim: { userName: 'Ada', claimedAt: Date.now(), notes: 'Working' },
          code: 'theorem lemma_1 : True := by trivial',
          layer: 1,
        },
        {
          id: 'thm_final',
          name: 'thm_final',
          kind: 'theorem',
          language: 'lean4',
          filePath: 'Main.lean',
          lineRange: { start: 11, end: 15 },
          signature: 'theorem thm_final : True',
          status: 'kernel_verified',
          kernelCertificate: { durationMs: 12, toolchain: 'v4.35.0', signatureSeal: 'seal-xyz' },
          code: 'theorem thm_final : True := by trivial',
          layer: 2,
        },
      ],
      edges: [{ id: 'e1', from: 'base_ax', to: 'lemma_1', role: 'depends_on' }],
      collaborators: [{ userId: 'u1', userName: 'Ada', userColor: '#3b82f6', status: 'active', activeNodeId: 'base_ax' }],
      roadmap: [{ id: 'm1', title: 'Phase 1', description: 'Prove base', completed: true, targetNodeIds: ['base_ax'] }],
      ledger: [{ seq: 1, type: 'node_claimed', nodeId: 'lemma_1', timestamp: Date.now(), author: { name: 'Ada', role: 'verifier' }, integrityHash: 'h1' }],
    };

    let wsCb: ((ev: { type: string; payload: Record<string, unknown> }) => void) | null = null;
    vi.spyOn(sharedWorkspaceClient, 'fetchWorkspaces').mockResolvedValue([
      { id: 'ws-liquid-tensor', name: 'Liquid Tensor', completionPercent: 33 },
    ] as never);
    vi.spyOn(sharedWorkspaceClient, 'fetchWorkspace').mockResolvedValue(mockWs as never);
    vi.spyOn(sharedWorkspaceClient, 'connect').mockImplementation(() => undefined);
    vi.spyOn(sharedWorkspaceClient, 'updateCursor').mockImplementation(() => undefined);
    vi.spyOn(sharedWorkspaceClient, 'subscribe').mockImplementation((cb) => {
      wsCb = cb as never;
      return () => undefined;
    });
    vi.spyOn(sharedWorkspaceClient, 'claimNode')
      .mockResolvedValueOnce({ success: false, message: 'Already locked' } as never)
      .mockResolvedValueOnce({ success: true, node: { ...mockWs.nodes[0], status: 'claimed', claim: { userName: 'Ada', claimedAt: Date.now() } } } as never);
    vi.spyOn(sharedWorkspaceClient, 'releaseNode').mockResolvedValue({
      success: true,
      node: { ...mockWs.nodes[0], status: 'unproven' },
    } as never);
    vi.spyOn(sharedWorkspaceClient, 'verifyNode')
      .mockResolvedValueOnce({ success: false, message: 'Sorry detected' } as never)
      .mockResolvedValueOnce({
        success: true,
        node: { ...mockWs.nodes[0], status: 'kernel_verified', kernelCertificate: { durationMs: 5, toolchain: 'v4.35', signatureSeal: 's1' } },
      } as never);

    const onOpenInEd = vi.fn();
    const bwView = render(<BlueprintWorkspaceModal isOpen={true} onClose={vi.fn()} onOpenInEditor={onOpenInEd} />);
    await waitFor(() => expect(screen.getAllByText('base_ax').length).toBeGreaterThanOrEqual(1));

    act(() => {
      wsCb?.({ type: 'connection_status', payload: { status: 'connected' } });
      wsCb?.({ type: 'workspace_snapshot', payload: { workspace: mockWs, presences: mockWs.collaborators } });
      wsCb?.({ type: 'presence_joined', payload: { presences: mockWs.collaborators } });
      wsCb?.({ type: 'node_claimed', payload: { node: mockWs.nodes[1] } });
    });

    // Claim fail -> claim succeed -> release -> verify fail -> verify succeed
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Claim Obligation/i }));
    });
    await waitFor(() => expect(screen.getByText('Already locked')).toBeTruthy());
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Claim Obligation/i }));
    });
    await waitFor(() => expect(screen.getByRole('button', { name: /Release Claim/i })).toBeTruthy());
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Release Claim/i }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Verify in Kernel/i }));
    });
    await waitFor(() => expect(screen.getByText(/Verification rejected/i)).toBeTruthy());
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Verify in Kernel/i }));
    });
    await waitFor(() => expect(screen.getByText(/✓ Kernel verified:/i)).toBeTruthy());

    // Open in Monaco Editor, search/filter/zoom, tabs Ledger & Harness
    fireEvent.click(screen.getByRole('button', { name: /Open in Monaco Editor/i }));
    expect(onOpenInEd).toHaveBeenCalled();
    fireEvent.change(screen.getByPlaceholderText(/Search theorems & lemmas/i), { target: { value: 'lemma' } });
    fireEvent.click(screen.getByRole('button', { name: /^\+$/i }));
    fireEvent.click(screen.getByRole('button', { name: /^-$/i }));
    fireEvent.click(screen.getByRole('button', { name: /Reset/i }));
    fireEvent.click(screen.getByRole('button', { name: /Shared Ledger & Roadmap/i }));
    fireEvent.click(screen.getByRole('button', { name: /AI Agent Seam/i }));
    bwView.unmount();

    // McpToolsDrawer client + server search, filter & schema toggle
    vi.spyOn(defaultLeanLspClient, 'getSnapshot').mockReturnValue({
      transport: 'stdio',
      isConnected: true,
    } as never);
    const mcpClosed = render(<McpToolsDrawer isOpen={false} onClose={vi.fn()} />);
    expect(mcpClosed.container.firstChild).toBeNull();
    mcpClosed.unmount();

    const mcpOpen = render(<McpToolsDrawer isOpen={true} onClose={vi.fn()} />);
    fireEvent.change(screen.getByPlaceholderText(/Search client tools/i), { target: { value: 'goal' } });
    const inspectClientBtn = screen.getAllByRole('button', { name: /Ispeziona schema/i })[0];
    if (inspectClientBtn) {
      fireEvent.click(inspectClientBtn);
      fireEvent.click(screen.getByRole('button', { name: /Nascondi schema/i }));
    }
    fireEvent.click(screen.getByRole('button', { name: /Server Hub Tools/i }));
    fireEvent.change(screen.getByPlaceholderText(/Search server tools/i), { target: { value: 'manifest' } });
    const inspectServerBtn = screen.getAllByRole('button', { name: /Ispeziona schema/i })[0];
    if (inspectServerBtn) {
      fireEvent.click(inspectServerBtn);
      fireEvent.click(screen.getByRole('button', { name: /Nascondi schema/i }));
    }
    mcpOpen.unmount();

    // SettingsModal authenticated saveServerSettings success + error + import invalid/valid + export
    vi.spyOn(apiClient, 'fetchAuthStatus').mockResolvedValue({
      requiresBootstrap: false,
      envPasscodeConfigured: false,
      defaultRole: APP_ROLES.ADMIN,
      usersCount: 1,
    });
    vi.spyOn(apiClient, 'fetchCurrentSession').mockResolvedValue({
      authenticated: true,
      tokenId: 't-s',
      activeRole: APP_ROLES.ADMIN,
      baseRole: APP_ROLES.ADMIN,
      permissions: ['settings:read', 'settings:write'],
      expiresAt: '2027-01-01T00:00:00Z',
      user: { id: 'u1', username: 'admin', displayName: 'Admin', role: APP_ROLES.ADMIN, createdAt: '' },
    } as never);
    vi.spyOn(apiClient, 'saveServerSettings')
      .mockRejectedValueOnce(new Error('Server unreachable'))
      .mockResolvedValueOnce({} as never);

    apiClient.setSessionBearerToken('tok-settings');
    act(() => {
      settingsStore.openModal('editor');
    });
    const stView = render(
      <AuthProvider>
        <SettingsModal />
      </AuthProvider>,
    );
    await waitFor(() => expect(screen.getByRole('dialog', { name: /Polyglot Studio Settings/i })).toBeTruthy());
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Reset Section/i }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Export JSON/i }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Reset Section/i }));
    });

    // Import JSON (invalid -> error, then valid -> success)
    const impInput = document.querySelector('input[type="file"][accept=".json,application/json"]') as HTMLInputElement;
    if (impInput) {
      const badJson = new File(['{bad json'], 'bad.json', { type: 'application/json' });
      await act(async () => {
        fireEvent.change(impInput, { target: { files: [badJson] } });
      });
      await waitFor(() => expect(screen.getByText(/Expected property name|Unexpected token|not valid JSON/i)).toBeTruthy());

      const validJson = new File([settingsStore.exportJson()], 'good.json', { type: 'application/json' });
      await act(async () => {
        fireEvent.change(impInput, { target: { files: [validJson] } });
      });
      await waitFor(() => expect(screen.getByText(/✓ Settings imported/i)).toBeTruthy());
    }
    act(() => {
      settingsStore.closeModal();
    });
    stView.unmount();
  });

  it('closes App.tsx remaining dock, tab-close guard, applyCodeInEditor, FEMEVView & execution catch branches', async () => {
    if (!globalThis.ResizeObserver) {
      globalThis.ResizeObserver = class {
        observe() {}
        unobserve() {}
        disconnect() {}
      } as unknown as typeof ResizeObserver;
    }

    vi.spyOn(apiClient, 'fetchAuthStatus').mockResolvedValue({
      requiresBootstrap: false,
      envPasscodeConfigured: false,
      defaultRole: APP_ROLES.ADMIN,
      usersCount: 1,
    });
    vi.spyOn(apiClient, 'fetchCurrentSession').mockResolvedValue({
      authenticated: true,
      tokenId: 't-a',
      activeRole: APP_ROLES.ADMIN,
      baseRole: APP_ROLES.ADMIN,
      permissions: ['project:read', 'proof:verify'],
      expiresAt: '2027-01-01T00:00:00Z',
      user: { id: 'u-a', username: 'adm1', displayName: 'Admin', role: APP_ROLES.ADMIN, createdAt: '' },
    } as never);
    vi.spyOn(projectRepository, 'listProjects').mockResolvedValue([]);
    vi.spyOn(projectRepository, 'saveProject').mockResolvedValue(undefined);
    apiClient.setSessionBearerToken('tok-a');

    vi.spyOn(leanExecutor, 'executeLeanConsensus')
      .mockResolvedValueOnce({ status: 'error', exitCode: 0, stdout: '', stderr: 'consensus unconfirmed', durationMs: 5, verified: false, simulated: false, executionLevel: 'consensus_unconfirmed', certification: null } as never)
      .mockResolvedValueOnce({ status: 'success', exitCode: 0, stdout: 'consensus ok', stderr: '', durationMs: 5, verified: true, simulated: false, executionLevel: 'consensus_certified', certification: 'SEAL_KERNEL_VERIFIED_TIER5' } as never)
      .mockRejectedValueOnce(new ExecutionError('LEAN_EXECUTION_FAILED', 'Kernel error'))
      .mockRejectedValueOnce(new Error('Generic lean error'))
      .mockRejectedValueOnce('raw lean string err');

    const appView = render(<App />);
    await waitFor(() => expect(screen.getByText(/adm1 · ADMIN/i)).toBeTruthy());

    // 1. Switch to Laboratorio avanzato, open left workbench dock & click DAG (blueprint) + LSpec + Pipeline + Archon + Chat
    fireEvent.click(screen.getByRole('button', { name: /^Laboratorio avanzato$/i }));
    fireEvent.click(screen.getByRole('button', { name: /Toggle Workbench Dock/i }));
    const dockAside = await waitFor(() => screen.getByLabelText('Workbench Left Dock'));
    for (const label of ['Chat', 'LSpec', 'Pipeline', 'Archon', 'DAG', 'Files']) {
      await act(async () => {
        fireEvent.click(within(dockAside).getByRole('button', { name: label }));
      });
    }

    // 2. Edit code, open Diff Viewer, open Collab Drawer, toggle Split View
    const editorArea = await waitFor(() => screen.getByTestId('mock-monaco-editor'));
    fireEvent.change(editorArea, { target: { value: 'theorem edited : True := by trivial' } });
    fireEvent.click(screen.getByRole('button', { name: /Toggle Diff Viewer/i }));
    await waitFor(() => expect(screen.getByTestId('mock-monaco-diff')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /Toggle Diff Viewer/i }));
    fireEvent.click(screen.getByRole('button', { name: /Toggle Real-Time Collaboration/i }));
    fireEvent.click(screen.getByRole('button', { name: /Toggle Split View/i }));

    // 3. Lean execution paths (simulated, verified, ExecutionError, Error, non-Error)
    for (let i = 0; i < 5; i++) {
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: /Verify Proof/i }));
      });
    }
    await waitFor(() => expect(screen.getByText(/raw lean string err/i)).toBeTruthy());

    // 4. Tab management: switch to scratchpad.py, Reset Worker, Run Python, close scratchpad.py, close last Main.lean (<= 1 guard), reopen via Ctrl+Shift+T
    const pyTab = screen.getByRole('tab', { name: /scratchpad\.py/i });
    fireEvent.click(pyTab);
    fireEvent.click(screen.getByRole('button', { name: /Reset Worker/i }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Run Python/i }));
    });
    fireEvent.click(screen.getByRole('button', { name: /Close scratchpad\.py/i }));
    fireEvent.click(screen.getByRole('button', { name: /Close Main\.lean/i })); // <= 1 guard
    fireEvent.keyDown(window, { key: 't', ctrlKey: true, shiftKey: true });

    // 5. Open FemevDrawer and switch active tabs while on .py tab, then insert code via FEMEVView (triggers applyCodeInEditor branch)
    fireEvent.click(screen.getByRole('button', { name: /Apri menu navigazione/i }));
    const drawer = await waitFor(() => document.getElementById('navigation-drawer')!);
    await act(async () => {
      fireEvent.click(within(drawer).getByRole('button', { name: /^FEMEV Drawer$/i }));
    });
    await waitFor(() => expect(screen.getByRole('button', { name: /^Paperproof$/i })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /^Paperproof$/i }));
    fireEvent.click(screen.getByRole('button', { name: /^Timeline$/i }));
    fireEvent.click(screen.getByRole('button', { name: /^6-Kernel$/i }));
    fireEvent.click(screen.getByTitle(/Close Drawer/i));

    // 6. Switch to FEMEVView, insert formalized theorem while .py is active, then SettingsView + CommandPalette + Settings
    featureFlagRegistry.set('ENABLE_MATHESIS', true);
    vi.spyOn(mathesisProvider, 'formalize').mockResolvedValueOnce({
      leanCode: 'theorem non_neg : 0 <= 1 := by omega',
      leanScorerScore: 0.95,
      accepted: true,
    } as never);
    fireEvent.keyDown(window, { key: '3', altKey: true });
    await waitFor(() => expect(screen.getByRole('tab', { name: /Mathesis Autoformalize/i })).toBeTruthy());
    fireEvent.click(screen.getByRole('tab', { name: /Mathesis Autoformalize/i }));
    const mathesisPrompt = await waitFor(() =>
      screen.getByPlaceholderText(/Every natural number is greater than/i),
    );
    fireEvent.change(mathesisPrompt, { target: { value: 'Every natural number is non-negative' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^Formalize$/i }));
    });
    const insertCodeBtn = await waitFor(() => screen.getByRole('button', { name: /Insert into active file/i }));
    fireEvent.click(insertCodeBtn);

    await act(async () => {
      fireEvent.keyDown(window, { key: '6', altKey: true });
    });
    await act(async () => {
      fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    });
    await act(async () => {
      fireEvent.keyDown(window, { key: ',', ctrlKey: true });
    });
    await act(async () => {
      settingsStore.closeModal();
      await Promise.resolve();
    });

    appView.unmount();
  });

  it('closes FileExplorer list, changes, trash views, multi-select, delete confirm/cancel, rename validation & ZIP export', async () => {
    vi.spyOn(apiClient, 'fetchAuthStatus').mockResolvedValue({
      requiresBootstrap: false,
      envPasscodeConfigured: false,
      defaultRole: APP_ROLES.VIEWER,
      usersCount: 1,
    });
    const anchorClickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);

    let projApi!: ReturnType<typeof useProjectContext>;
    function FEHarness() {
      projApi = useProjectContext();
      return <FileExplorer onImportZipClick={vi.fn()} />;
    }

    const feView = render(
      <AuthProvider>
        <PyodideProvider>
          <ProjectProvider>
            <FEHarness />
          </ProjectProvider>
        </PyodideProvider>
      </AuthProvider>,
    );

    // Load project with nested folder, json, md, py, lean, and one dirty file
    await act(async () => {
      await projApi.loadProject({
        id: 'proj-fe-2',
        name: 'FE2',
        type: 'mixed',
        files: [
          { path: 'src/mod.lean', content: 'theorem t : True := by trivial', language: 'lean4', isDirty: true },
          { path: 'app.py', content: 'x = 1', language: 'python', isDirty: false },
          { path: 'config.json', content: '{}', language: 'json', isDirty: false },
          { path: 'notes.md', content: '# notes', language: 'markdown', isDirty: false },
        ],
        createdAt: '2026-01-01',
        updatedAt: '2026-01-01',
      });
    });

    // 1. Changes view with dirty file & clean workspace
    act(() => {
      sidePanelStore.setViewMode('explorer', 'changes');
    });
    expect(screen.getByText('Modified Files')).toBeTruthy();
    fireEvent.click(screen.getByText('src/mod.lean'));

    // 2. List view + single select + Ctrl toggle + Shift range
    act(() => {
      sidePanelStore.setViewMode('explorer', 'list');
    });
    const appRow = screen.getByText('app.py').closest('button')!;
    const jsonRow = screen.getByText('config.json').closest('button')!;
    const notesRow = screen.getByText('notes.md').closest('button')!;
    fireEvent.click(appRow);
    fireEvent.click(notesRow, { shiftKey: true });
    fireEvent.click(jsonRow, { ctrlKey: true }); // deselect
    fireEvent.click(jsonRow, { metaKey: true }); // re-select

    // 3. Tree view: folder toggle, preview button, rename validation, context menu delete cancel -> confirm, ZIP success
    act(() => {
      sidePanelStore.setViewMode('explorer', 'tree');
    });
    const folderBtn = screen.getByRole('button', { name: /^src$/i });
    fireEvent.click(folderBtn); // collapse
    fireEvent.click(folderBtn); // expand

    // Hover Preview & Delete buttons
    const previewBtns = screen.getAllByTitle('Preview file');
    fireEvent.click(previewBtns[0]!);
    await waitFor(() => expect(screen.getByRole('button', { name: /Close Preview/i })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /Close Preview/i }));

    // Rename validation: slash -> duplicate -> valid rename
    fireEvent.keyDown(screen.getByText('notes.md').closest('[role="button"]')!, { key: 'F2' });
    const renInp = screen.getByDisplayValue('notes.md');
    fireEvent.change(renInp, { target: { value: 'bad/name.md' } });
    fireEvent.keyDown(renInp, { key: 'Enter' });
    expect(screen.getByText('File name cannot contain slashes')).toBeTruthy();

    fireEvent.change(renInp, { target: { value: 'app.py' } });
    fireEvent.keyDown(renInp, { key: 'Enter' });
    expect(screen.getByText('File with this name already exists')).toBeTruthy();

    fireEvent.change(renInp, { target: { value: 'notes2.md' } });
    await act(async () => {
      fireEvent.keyDown(renInp, { key: 'Enter' });
    });
    await waitFor(() => expect(screen.getByText('notes2.md')).toBeTruthy());

    // Create ZIP Archive success path
    fireEvent.click(screen.getByRole('button', { name: /Create ZIP Archive/i }));
    expect(anchorClickSpy).toHaveBeenCalled();

    // Context menu -> Delete -> Cancel -> repeat -> Confirm
    fireEvent.contextMenu(screen.getByText('notes2.md').closest('[role="button"]')!, { clientX: 15, clientY: 15 });
    fireEvent.click(screen.getByRole('menuitem', { name: /Delete \(Move to Trash\)/i }));
    expect(screen.getByText(/Move 1 item to trash\?/i)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^Cancel$/i }));

    fireEvent.contextMenu(screen.getByText('notes2.md').closest('[role="button"]')!, { clientX: 15, clientY: 15 });
    fireEvent.click(screen.getByRole('menuitem', { name: /Delete \(Move to Trash\)/i }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^Confirm$/i }));
    });

    // 4. Trash view
    act(() => {
      sidePanelStore.setViewMode('explorer', 'trash');
    });
    feView.unmount();
    sidePanelStore.setViewMode('explorer', 'tree');
    anchorClickSpy.mockRestore();
  });

  it('closes ActivityBar & WorkspaceGrid remaining conditional branches (zenMode, collapse toggle, badges, legacy fallback, mobile python+infoview)', () => {
    // 1. ActivityBar: zenMode -> null
    activityBarStore.reset();
    sidePanelStore.reset();
    activityBarStore.setZenMode(true);
    const zenView = render(<ActivityBar />);
    expect(zenView.container.firstChild).toBeNull();
    zenView.unmount();

    // Render without onOpenSettings & set badge, then collapse/uncollapse & click settings
    activityBarStore.setZenMode(false);
    activityBarStore.setBadge('explorer', 3);
    const abView = render(<ActivityBar />);
    expect(screen.getByRole('status', { name: /Badge: 3/i })).toBeTruthy();

    // Unhandled key ('Escape') triggers default return in handleKeyDown
    const expTab = screen.getByRole('tab', { name: 'Explorer' });
    fireEvent.keyDown(expTab, { key: 'Escape' });

    // Click already-active Explorer -> toggles sidePanel collapsed=true; then click Unified Search -> expands sidePanel
    fireEvent.click(expTab);
    expect(sidePanelStore.getSnapshot().collapsed).toBe(true);
    fireEvent.click(screen.getByRole('tab', { name: 'Unified Search' }));
    expect(sidePanelStore.getSnapshot().collapsed).toBe(false);

    // Click Settings when onOpenSettings is undefined -> activates 'settings' activity
    fireEvent.click(screen.getByRole('tab', { name: 'Settings' }));
    expect(activityBarStore.getSnapshot().activeActivity).toBe('settings');
    act(() => {
      activityBarStore.setBadge('explorer', null);
    });
    abView.unmount();

    // 2. WorkspaceGrid: invalid localStorage layout + python + activeAuxiliaryTab='infoview' + legacy fileExplorer fallback (desktop + mobile)
    const originalInnerWidth = window.innerWidth;
    localStorage.setItem(APP_CONSTANTS.LOCAL_STORAGE_LAYOUT_KEY, JSON.stringify({ editorWidthRatio: 'bad' }));
    const gViewInvalid = render(
      <WorkspaceGrid
        language="python"
        isExplorerOpen={true}
        onToggleExplorer={vi.fn()}
        fileExplorerNode={<div>LegacyExplorer</div>}
        editorNode={<div>Ed</div>}
        infoviewNode={<div>Info</div>}
        outputNode={<div>Out</div>}
      />,
    );
    expect(screen.getByTitle('Hide Explorer (Ctrl+B)')).toBeTruthy();
    gViewInvalid.unmount();

    // Set persisted activeAuxiliaryTab: 'infoview' with language='python' on desktop & mobile
    localStorage.setItem(
      APP_CONSTANTS.LOCAL_STORAGE_LAYOUT_KEY,
      JSON.stringify({ editorWidthRatio: 0.6, infoviewHeightRatio: 0.5, activeAuxiliaryTab: 'infoview' }),
    );
    Object.defineProperty(window, 'innerWidth', { writable: true, configurable: true, value: 1200 });
    const gDesk = render(
      <WorkspaceGrid
        language="python"
        isExplorerOpen={false}
        onToggleExplorer={vi.fn()}
        fileExplorerNode={<div>LegacyExplorer</div>}
        editorNode={<div>Ed</div>}
        infoviewNode={<div>Info</div>}
        outputNode={<div>Out</div>}
      />,
    );
    expect(screen.getByTitle('Show Explorer (Ctrl+B)')).toBeTruthy();
    gDesk.unmount();

    Object.defineProperty(window, 'innerWidth', { writable: true, configurable: true, value: 600 });
    const gMob = render(
      <WorkspaceGrid
        language="python"
        isExplorerOpen={false}
        editorNode={<div>Ed</div>}
        infoviewNode={<div>Info</div>}
        outputNode={<div>Out</div>}
      />,
    );
    expect(screen.getByText('Out')).toBeTruthy();
    gMob.unmount();

    Object.defineProperty(window, 'innerWidth', { writable: true, configurable: true, value: originalInnerWidth });
    localStorage.removeItem(APP_CONSTANTS.LOCAL_STORAGE_LAYOUT_KEY);
    activityBarStore.reset();
    sidePanelStore.reset();
  });
});
