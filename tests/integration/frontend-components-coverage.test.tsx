// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, act } from '@testing-library/react';
import { AuthProvider } from '../../src/context/AuthContext';
import { PyodideProvider } from '../../src/context/PyodideContext';
import { ProjectProvider, useProjectContext } from '../../src/context/ProjectContext';
import { StorageProvider } from '../../src/context/StorageContext';
import { FileExplorer } from '../../src/components/project/FileExplorer';
import { MonacoTabs } from '../../src/components/project/MonacoTabs';
import { WorkspaceGrid } from '../../src/components/Layout/WorkspaceGrid';
import { SidePanel } from '../../src/components/shell/SidePanel';
import { ActivityBar } from '../../src/components/shell/ActivityBar';
import { DiffViewer } from '../../src/components/shell/DiffViewer';
import { Breadcrumbs } from '../../src/components/editor/Breadcrumbs';
import { CommandPalette } from '../../src/components/navigation/CommandPalette';
import { StatusBar } from '../../src/components/navigation/StatusBar';
import { TopBar } from '../../src/components/TopBar';
import { OutputPane } from '../../src/components/OutputPane';
import { LeanInfoview } from '../../src/components/LeanInfoview';
import { IntentSelector } from '../../src/components/IntentSelector';
import { GuidedPathBar } from '../../src/components/GuidedPathBar';
import { EditorPane } from '../../src/components/EditorPane';
import { Dialog } from '../../src/shared/ui/dialog';
import { Menu } from '../../src/shared/ui/menu';
import { SecurityAlert } from '../../src/shared/ui/security-alert';
import { DesignSystemShowcase } from '../../src/shared/ui/showcase';
import { Skeleton } from '../../src/shared/ui/skeleton';
import { Textarea } from '../../src/shared/ui/textarea';
import { Tooltip } from '../../src/shared/ui/tooltip';
import { ErrorBoundary } from '../../src/shared/ui/error-boundary';
import { VirtualizedContainer } from '../../src/shared/ui/virtualized-container';
import { Button } from '../../src/shared/ui/button';
import { activityBarStore } from '../../src/services/shell/activity-bar-store';
import { sidePanelStore } from '../../src/services/shell/side-panel-store';
import { editorTabsStore } from '../../src/services/shell/editor-tabs-store';
import { commandRegistry } from '../../src/services/navigation/command-registry';
import { statusBarRegistry } from '../../src/services/status-bar/status-bar-registry';
import { ExecutionError } from '../../src/types/execution';
import type { Project } from '../../src/types/projects';

vi.mock('@monaco-editor/react', () => {
  return {
    __esModule: true,
    default: ({
      value,
      onChange,
      onMount,
      language,
    }: {
      value?: string;
      onChange?: (val: string) => void;
      onMount?: (editor: unknown, monaco: unknown) => void;
      language?: string;
    }) => {
      const mountedRef = React.useRef(false);
      React.useEffect(() => {
        if (!onMount || mountedRef.current) return;
        mountedRef.current = true;
        const editorStub = {
          layout: vi.fn(),
          focus: vi.fn(),
          getModel: () => ({
            getValue: () => value ?? '',
            getWordUntilPosition: () => ({ startColumn: 1, endColumn: 1 }),
          }),
          onDidChangeCursorPosition: (cb: (e: { position: { lineNumber: number; column: number } }) => void) => {
            cb({ position: { lineNumber: 2, column: 5 } });
            return { dispose: vi.fn() };
          },
          addCommand: (_key: number, cb: () => void) => cb(),
        };
        const registeredLangs: { id: string }[] = [{ id: 'python' }];
        const monacoStub = {
          KeyMod: { CtrlCmd: 2048 },
          KeyCode: { Enter: 3 },
          languages: {
            getLanguages: () => registeredLangs,
            register: (lang: { id: string }) => registeredLangs.push(lang),
            setMonarchTokensProvider: vi.fn(),
            setLanguageConfiguration: vi.fn(),
            CompletionItemKind: { Snippet: 27 },
            CompletionItemInsertTextRule: { InsertAsSnippet: 4 },
            InlayHintKind: { Type: 1, Parameter: 2 },
            registerCompletionItemProvider: (_lang: string, provider: { provideCompletionItems: (m: unknown, p: unknown) => unknown }) => {
              provider.provideCompletionItems(editorStub.getModel(), { lineNumber: 1, column: 1 });
            },
            registerCodeLensProvider: (_lang: string, provider: { provideCodeLenses: (m: unknown) => unknown }) => {
              provider.provideCodeLenses(editorStub.getModel());
            },
            registerInlayHintsProvider: (_lang: string, provider: { provideInlayHints: (m: unknown) => unknown }) => {
              provider.provideInlayHints(editorStub.getModel());
            },
          },
        };
        void onMount(editorStub, monacoStub);
      }, [onMount]);

      return (
        <textarea
          aria-label={`Monaco ${language ?? 'code'} editor`}
          data-testid="mock-monaco-editor"
          value={value ?? ''}
          onChange={(e) => onChange?.(e.target.value)}
        />
      );
    },
    DiffEditor: ({
      original,
      modified,
      onMount,
    }: {
      original?: string;
      modified?: string;
      onMount?: (editor: unknown) => void;
    }) => {
      React.useEffect(() => {
        onMount?.({ layout: vi.fn() });
      }, [onMount]);
      return (
        <div data-testid="mock-diff-editor">
          <span>{original}</span>
          <span>{modified}</span>
        </div>
      );
    },
  };
});

class FakeResizeObserver {
  private readonly cb: ResizeObserverCallback;
  constructor(cb: ResizeObserverCallback) {
    this.cb = cb;
  }
  observe(target: Element) {
    queueMicrotask(() => {
      try {
        this.cb([{ target } as ResizeObserverEntry], this);
      } catch {
        // ignore unmounted
      }
    });
  }
  unobserve() {}
  disconnect() {}
}

class FakeWorker {
  public onmessage: ((ev: MessageEvent) => void) | null = null;
  public onerror: ((ev: ErrorEvent) => void) | null = null;
  addEventListener() {}
  removeEventListener() {}
  postMessage() {}
  terminate() {}
}

const SAMPLE_PROJECT: Project = {
  id: 'proj-comp-1',
  name: 'CompProj',
  type: 'mixed',
  files: [
    { path: 'src/Main.lean', content: 'theorem foo : True := by\n  sorry', language: 'lean4', isDirty: true },
    { path: 'src/app.py', content: 'def greet(x: int) -> int:\n    return x + 1', language: 'python', isDirty: false },
    { path: 'README.md', content: '# CompProj', language: 'markdown', isDirty: false },
  ],
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
};

function ProjectSeeder({ project, children }: { project: Project; children: React.ReactNode }) {
  const ctx = useProjectContext();
  React.useEffect(() => {
    void (async () => {
      await ctx.loadProject(project);
      ctx.openFile('src/app.py');
      ctx.openFile('README.md');
      ctx.openFile('src/Main.lean');
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- run once on mount to seed test workspace fixture
  }, []);
  return <>{children}</>;
}

describe('Frontend Components, Workspace Shell & UI Primitives Coverage', () => {
  beforeEach(() => {
    activityBarStore.reset();
    sidePanelStore.reset();
    editorTabsStore.reset();
    localStorage.clear();
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
    vi.stubGlobal('Worker', FakeWorker);
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 })));
    URL.createObjectURL = vi.fn(() => 'blob:zip');
    URL.revokeObjectURL = vi.fn();
    Element.prototype.scrollIntoView = vi.fn();
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn(async () => {}) },
    });
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 1280 });
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('exercises FileExplorer (tree, list, changes, trash, rename, create, zip, preview, multi-select delete) and MonacoTabs', async () => {
    const onImportZipClick = vi.fn();
    const onNewFileClick = vi.fn();
    const onSplitToggle = vi.fn();

    render(
      <PyodideProvider>
        <ProjectProvider>
          <ProjectSeeder project={SAMPLE_PROJECT}>
            <MonacoTabs onNewFileClick={onNewFileClick} onSplitToggle={onSplitToggle} />
            <FileExplorer onImportZipClick={onImportZipClick} />
          </ProjectSeeder>
        </ProjectProvider>
      </PyodideProvider>,
    );

    await waitFor(() => {
      expect(screen.getByRole('tab', { name: /Main\.lean/i })).toBeTruthy();
    });

    // MonacoTabs interactions: click new file, split, middle-click close, contextmenu actions
    fireEvent.click(screen.getAllByRole('button', { name: /Create new file/i })[0]!);
    expect(onNewFileClick).toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: /Split Editor View/i }));
    expect(onSplitToggle).toHaveBeenCalled();

    const mainTab = screen.getByRole('tab', { name: /Main\.lean/i });
    const appTab = screen.getByRole('tab', { name: /app\.py/i });
    fireEvent.dragStart(mainTab, { dataTransfer: { setData: vi.fn() } });
    fireEvent.dragOver(appTab);
    fireEvent.drop(appTab);
    fireEvent.contextMenu(mainTab, { clientX: 50, clientY: 50 });
    expect(screen.getByRole('menu', { name: /Tab Options/i })).toBeTruthy();
    fireEvent.click(screen.getByRole('menuitem', { name: /Copy Path/i }));

    fireEvent.contextMenu(mainTab, { clientX: 50, clientY: 50 });
    fireEvent.click(screen.getByRole('menuitem', { name: /Close Saved/i }));

    // Reopen via Ctrl+Shift+T, close via Ctrl+W, middle click, Close Others, Close to Right
    fireEvent.keyDown(window, { key: 'T', ctrlKey: true, shiftKey: true });
    fireEvent.keyDown(window, { key: 'w', ctrlKey: true });
    fireEvent(mainTab, new MouseEvent('auxclick', { bubbles: true, button: 1 }));
    fireEvent.keyDown(window, { key: 'T', ctrlKey: true, shiftKey: true });

    // FileExplorer: Create New File, ZIP, Preview, ContextMenu, Views
    fireEvent.click(screen.getByRole('button', { name: /Create ZIP Archive/i }));
    fireEvent.click(screen.getByRole('button', { name: /Import ZIP Project/i }));
    expect(onImportZipClick).toHaveBeenCalled();

    const createButtons = screen.getAllByRole('button', { name: /Create new file/i });
    fireEvent.click(createButtons[createButtons.length - 1]!);
    const input = screen.getByPlaceholderText(/src\/main\.py or Proof\.lean/i);
    fireEvent.change(input, { target: { value: 'src/extra.py' } });
    fireEvent.submit(input.closest('form')!);

    await waitFor(() => {
      expect(screen.getAllByText('extra.py').length).toBeGreaterThan(0);
    });

    // Toggle folder (undefined ?? true => true -> click 1 stores !false = true, click 2 collapses false, click 3 re-expands true)
    const folderBtn = screen.getByText('src');
    fireEvent.click(folderBtn);
    fireEvent.click(folderBtn);
    fireEvent.click(folderBtn);

    const extraMatches = screen.getAllByText('extra.py');
    const extraNode = extraMatches[extraMatches.length - 1]!;
    fireEvent.click(extraNode, { ctrlKey: true });
    fireEvent.doubleClick(extraNode.closest('[role="button"]')!);
    const renameInput = screen.getByDisplayValue('extra.py');
    fireEvent.change(renameInput, { target: { value: 'bad/name.py' } });
    fireEvent.keyDown(renameInput, { key: 'Enter' });
    expect(screen.getByText(/File name cannot contain slashes/i)).toBeTruthy();
    fireEvent.change(renameInput, { target: { value: 'renamed.py' } });
    fireEvent.keyDown(renameInput, { key: 'Enter' });

    await waitFor(() => {
      expect(screen.getAllByText('renamed.py').length).toBeGreaterThan(0);
    });

    // Context menu preview + delete + confirm
    const renamedMatches = screen.getAllByText('renamed.py');
    const renamedNode = renamedMatches[renamedMatches.length - 1]!;
    fireEvent.contextMenu(renamedNode, { clientX: 20, clientY: 20 });
    fireEvent.click(screen.getByRole('menuitem', { name: /^Preview$/i }));
    fireEvent.contextMenu(renamedNode, { clientX: 20, clientY: 20 });
    fireEvent.click(screen.getByRole('menuitem', { name: /Delete \(Move to Trash\)/i }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /^Confirm$/i })).toBeTruthy();
    });
    fireEvent.click(screen.getByRole('button', { name: /^Confirm$/i }));

    // Switch sidePanel viewModes: list -> changes -> trash -> tree
    act(() => sidePanelStore.setViewMode('explorer', 'list'));
    await waitFor(() => {
      expect(screen.getByText('src/Main.lean')).toBeTruthy();
    });
    act(() => sidePanelStore.setViewMode('explorer', 'changes'));
    await waitFor(() => {
      expect(screen.getByText(/Modified Files/i)).toBeTruthy();
    });
    act(() => sidePanelStore.setViewMode('explorer', 'trash'));
    act(() => sidePanelStore.setViewMode('explorer', 'tree'));
  });

  it('exercises WorkspaceGrid, SidePanel, ActivityBar & DiffViewer', async () => {
    const onOpenSettings = vi.fn();
    const onOpenCommandPalette = vi.fn();
    const onApplyModified = vi.fn();
    const onRevertToOriginal = vi.fn();
    const onCloseDiff = vi.fn();

    render(
      <WorkspaceGrid
        language="lean4"
        editorNode={<div>Editor Body</div>}
        infoviewNode={<div>Infoview Body</div>}
        outputNode={<div>Output Body</div>}
        tabsNode={<div>Tabs Node</div>}
        breadcrumbsNode={<div>Breadcrumbs Node</div>}
        pipelineNode={<div>Pipeline Body</div>}
        diffViewerNode={
          <DiffViewer
            original={'a\nb'}
            modified={'a\nb\nc'}
            language="lean4"
            onApplyModified={onApplyModified}
            onRevertToOriginal={onRevertToOriginal}
            onClose={onCloseDiff}
          />
        }
        isDiffActive={true}
        activityBarNode={<ActivityBar onOpenCommandPalette={onOpenCommandPalette} onOpenSettings={onOpenSettings} />}
        sidePanelNode={<SidePanel renderContent={(actId, vm) => <div>Panel:{actId}:{vm}</div>} />}
      />,
    );

    // DiffViewer controls
    expect(screen.getByTestId('mock-diff-editor')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Toggle diff layout/i }));
    fireEvent.click(screen.getByRole('button', { name: /Apply Changes/i }));
    expect(onApplyModified).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /Revert/i }));
    expect(onRevertToOriginal).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /Close Diff/i }));
    expect(onCloseDiff).toHaveBeenCalled();

    // WorkspaceGrid auxiliary tabs & resizer drag
    fireEvent.click(screen.getByRole('button', { name: /Output Console/i }));
    fireEvent.click(screen.getByRole('button', { name: /Pipeline/i }));
    fireEvent.click(screen.getByRole('button', { name: /Infoview/i }));
    const resizer = screen.getByRole('separator', { name: /Resize workspace panes/i });
    fireEvent.mouseDown(resizer, { clientX: 500 });
    fireEvent.mouseMove(window, { clientX: 600 });
    fireEvent.mouseUp(window);

    // SidePanel mode buttons & resize & close
    fireEvent.click(screen.getByRole('button', { name: /List View/i }));
    fireEvent.click(screen.getByRole('button', { name: /Changed Files/i }));
    fireEvent.click(screen.getByRole('button', { name: /Trash/i }));
    fireEvent.click(screen.getByRole('button', { name: /Tree View/i }));
    const sideResizer = screen.getByRole('separator', { name: /Resize Side Panel/i });
    fireEvent.mouseDown(sideResizer, { clientX: 250 });
    fireEvent.mouseMove(window, { clientX: 300 });
    fireEvent.mouseUp(window);

    // ActivityBar tabs + keyboard nav + settings + context menu
    const tabs = screen.getAllByRole('tab');
    fireEvent.keyDown(tabs[0]!, { key: 'ArrowDown' });
    fireEvent.keyDown(tabs[1]!, { key: 'ArrowUp' });
    fireEvent.keyDown(tabs[0]!, { key: 'End' });
    fireEvent.keyDown(tabs[tabs.length - 1]!, { key: 'Home' });
    fireEvent.click(screen.getByRole('tab', { name: /Search/i }));
    fireEvent.click(screen.getByRole('tab', { name: /Settings/i }));
    expect(onOpenSettings).toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: /Configure Activity Bar/i }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Move Primary Side Bar Right/i }));
    fireEvent.click(screen.getByRole('button', { name: /Configure Activity Bar/i }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Compact Activity Bar/i }));
    fireEvent.click(screen.getByRole('button', { name: /Configure Activity Bar/i }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Reset Layout to Default/i }));

    // Narrow viewport branch
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 600 });
    fireEvent(window, new Event('resize'));
    await waitFor(() => {
      expect(screen.getAllByRole('button', { name: /Pipeline/i }).length).toBeGreaterThan(0);
    });
  });

  it('exercises TopBar, OutputPane, LeanInfoview, Breadcrumbs, CommandPalette, StatusBar, EditorPane, IntentSelector, GuidedPathBar & shared/ui', async () => {
    const callbacks = {
      onLanguageChange: vi.fn(),
      onRunCode: vi.fn(),
      onOpenGallery: vi.fn(),
      onResetToTemplate: vi.fn(),
      onTimeoutChange: vi.fn(),
      onResetWorker: vi.fn(),
      onOpenProjects: vi.fn(),
      onOpenDiscovery: vi.fn(),
      onOpenMemory: vi.fn(),
      onOpenAutoCorrection: vi.fn(),
      onOpenProofAutomation: vi.fn(),
      onOpenBlueprint: vi.fn(),
      onOpenMcpTools: vi.fn(),
      onOpenSecrets: vi.fn(),
      onOpenFemev: vi.fn(),
      onImportZipClick: vi.fn(),
    };

    const cmdAction = vi.fn();
    commandRegistry.registerCommand({
      id: 'cov.test.cmd',
      title: 'Coverage Test Command',
      category: 'Tools',
      description: 'Execute test coverage command',
      handler: cmdAction,
    });
    statusBarRegistry.add({
      id: 'cov.status.item',
      alignment: 'center',
      text: 'Goals: 1',
      tooltip: 'Active Proof Goals',
      priority: 10,
      commandId: 'cov.test.cmd',
    });

    const onClear = vi.fn();
    const onNavigatePath = vi.fn();
    const onNavigateSymbol = vi.fn();
    const onPaletteClose = vi.fn();

    render(
      <AuthProvider>
        <PyodideProvider>
          <ProjectProvider>
            <StorageProvider>
              <TopBar
                language="python"
                executionState={{ kind: 'idle' }}
                timeoutMs={10000}
                isKiminaSimulated={true}
                projectName="DemoProj"
                {...callbacks}
              />
              <Breadcrumbs
                filePath="src/Main.lean"
                code={'theorem helper_one : True := by\n  trivial\n'}
                language="lean4"
                currentLine={2}
                onNavigatePath={onNavigatePath}
                onNavigateSymbol={onNavigateSymbol}
              />
              <EditorPane
                language="lean4"
                value="theorem a : True := by\n  trivial"
                onChange={vi.fn()}
                onCursorChange={vi.fn()}
                onRunRequested={vi.fn()}
              />
              <OutputPane
                executionState={{
                  kind: 'completed',
                  language: 'lean4',
                  result: {
                    stdout: 'All goals done',
                    stderr: 'warning line',
                    exitCode: 0,
                    durationMs: 12,
                    verified: true,
                    simulated: true,
                  },
                }}
                onClear={onClear}
              />
              <LeanInfoview
                isDegraded={true}
                lastResult={{ stdout: '', stderr: 'bad tactic', exitCode: 1, durationMs: 5, verified: false, simulated: true }}
                code="theorem x : True := by sorry"
              />
              <CommandPalette isOpen={true} onClose={onPaletteClose} />
              <StatusBar />
            </StorageProvider>
          </ProjectProvider>
        </PyodideProvider>
      </AuthProvider>,
    );

    // TopBar buttons + menus
    fireEvent.click(screen.getByRole('button', { name: /Python 3.14/i }));
    fireEvent.click(screen.getByRole('button', { name: /Lean 4/i }));
    expect(callbacks.onLanguageChange).toHaveBeenCalledWith('lean4');

    for (const label of ['Projects', 'Discovery', 'Memory', 'Auto-Fix', 'Auto-Prove', 'Blueprint', 'MCP Tools', 'Vault', 'FEMEV', 'Import ZIP', 'Gallery']) {
      fireEvent.click(screen.getByRole('button', { name: new RegExp(label, 'i') }));
    }
    fireEvent.click(screen.getByTitle('Reset to blank starter'));
    fireEvent.click(screen.getByTitle('Studio Settings'));
    fireEvent.change(screen.getByLabelText(/Execution Timeout/i), { target: { value: '20000' } });
    expect(callbacks.onTimeoutChange).toHaveBeenCalledWith(20000);
    fireEvent.click(screen.getByRole('button', { name: /Respawn Python Worker/i }));
    expect(callbacks.onResetWorker).toHaveBeenCalled();

    // OutputPane filters, copy, clear
    fireEvent.click(screen.getByRole('button', { name: /^stdout$/i }));
    fireEvent.click(screen.getByRole('button', { name: /^stderr$/i }));
    fireEvent.click(screen.getByRole('button', { name: /^All$/i }));
    fireEvent.click(screen.getByTitle('Copy console output'));
    fireEvent.click(screen.getByTitle('Clear console'));
    expect(onClear).toHaveBeenCalled();

    // Breadcrumbs clicks & Ctrl+Shift+.
    fireEvent.click(screen.getByText('Main.lean'));
    expect(onNavigatePath).toHaveBeenCalledWith('src/Main.lean');
    fireEvent.click(screen.getByText('helper_one'));
    expect(onNavigateSymbol).toHaveBeenCalled();
    fireEvent.keyDown(window, { key: '.', ctrlKey: true, shiftKey: true });

    // StatusBar item click
    fireEvent.click(screen.getByRole('button', { name: /Active Proof Goals/i }));

    // CommandPalette search & click
    const paletteInput = screen.getByLabelText(/Search workbench commands/i);
    fireEvent.change(paletteInput, { target: { value: 'Coverage Test Command' } });
    fireEvent.click(screen.getByText('Coverage Test Command'));
    expect(onPaletteClose).toHaveBeenCalled();

    // Re-render IntentSelector, GuidedPathBar, SecurityAlert, ErrorBoundary & DesignSystemShowcase
    cleanup();
    const Boom = () => {
      throw new Error('Synthetic UI failure');
    };
    const spyErr = vi.spyOn(console, 'error').mockImplementation(() => {});
    const onResetErr = vi.fn();

    render(
      <div>
        <IntentSelector
          onSelectLeanGuided={vi.fn()}
          onSelectPythonGuided={vi.fn()}
          onStartBlank={vi.fn()}
          onOpenGallery={vi.fn()}
          onOpenDiscovery={vi.fn()}
        />
        <GuidedPathBar
          currentStepIndex={1}
          totalSteps={3}
          currentExample={{
            id: 'step-1',
            title: 'Reflexivity',
            description: 'Prove a = a',
            language: 'lean4',
            category: 'Basics',
            difficulty: 'beginner',
            code: 'theorem refl_ex : 1 = 1 := by sorry',
            solution: 'theorem refl_ex : 1 = 1 := by rfl',
            tags: ['rfl'],
          }}
          showingSolution={false}
          onToggleSolution={vi.fn()}
          onResetStep={vi.fn()}
          onPrevStep={vi.fn()}
          onNextStep={vi.fn()}
          onExitGuide={vi.fn()}
          isVerified={true}
        />
        <SecurityAlert title="Rate Limited" message="Too many requests" type="rate_limit" retryAfterSeconds={10} onDismiss={vi.fn()} />
        <SecurityAlert title="Unauthorized" message="Login needed" type="auth_denied" onDismiss={vi.fn()} />
        <Skeleton width={100} height={20} />
        <Textarea hasError placeholder="Err textarea" />
        <Tooltip content="Tip">
          <Button>Target</Button>
        </Tooltip>
        <Menu
          trigger={<Button>Trigger Menu</Button>}
          items={[
            { id: 'i1', label: 'Action One', shortcut: '⌘1', onAction: vi.fn() },
            { id: 'i2', label: 'Delete Item', destructive: true, disabled: true },
          ]}
        />
        <Dialog isOpen={false} onOpenChange={vi.fn()} title="Dlg" description="Desc">
          <div>Dialog Content</div>
        </Dialog>
        <VirtualizedContainer
          items={[{ id: '1', label: 'One' }]}
          threshold={10}
          rowHeight={24}
          height={100}
          keyExtractor={(x) => x.id}
          renderItem={(x) => <div>{x.label}</div>}
        />
        <ErrorBoundary onReset={onResetErr}>
          <Boom />
        </ErrorBoundary>
        <DesignSystemShowcase />
      </div>,
    );
    spyErr.mockRestore();

    fireEvent.click(screen.getByRole('button', { name: /Retry component/i }));
    expect(onResetErr).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /Start 7 Proof Steps/i }));
    fireEvent.click(screen.getByRole('button', { name: /Start 6 Python Steps/i }));
    fireEvent.click(screen.getByRole('button', { name: /^Python$/i }));
    fireEvent.click(screen.getByRole('button', { name: /^Lean 4$/i }));
    fireEvent.click(screen.getByRole('tab', { name: /Virtualization/i }));
    fireEvent.click(screen.getByRole('tab', { name: /UI Primitives/i }));
    fireEvent.click(screen.getByRole('button', { name: /Open Accessible Dialog/i }));
    fireEvent.click(screen.getByRole('button', { name: /Confirm Export/i }));

    // Also cover failed OutputPane & verified LeanInfoview
    cleanup();
    render(
      <>
        <OutputPane
          executionState={{ kind: 'failed', language: 'python', error: new ExecutionError('PY_ERR', 'Syntax broken') }}
          onClear={vi.fn()}
        />
        <OutputPane executionState={{ kind: 'running', language: 'python' }} onClear={vi.fn()} />
        <LeanInfoview
          isDegraded={false}
          lastResult={{ stdout: 'No goals', stderr: '', exitCode: 0, durationMs: 3, verified: true, simulated: false }}
          code="theorem ok : True := trivial"
        />
      </>,
    );
    expect(screen.getByText(/No goals — proof complete!/i)).toBeTruthy();
  });
});
