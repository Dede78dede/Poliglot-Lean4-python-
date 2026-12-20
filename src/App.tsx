/**
 * Polyglot Code Studio Shell (Full-Workspace Integration)
 *
 * Connects all frontend providers (AuthProvider, PyodideProvider,
 * ProjectProvider, StorageProvider), live Python Pyodide WASM execution,
 * authenticated Lean kernel verification, dormant IDE drawers/panels,
 * RBAC account/role switching, and full WCAG 2.2 AA touch ergonomics.
 */

import React, { useEffect } from 'react';
import { ErrorBoundary } from './shared/ui/error-boundary';
import { Breadcrumbs } from './components/editor/Breadcrumbs';
import { StatusBar } from './components/navigation/StatusBar';
import { LeftWorkbenchDock } from './components/shell/LeftWorkbenchDock';
import { WorkspaceModalsHost } from './components/shell/WorkspaceModalsHost';
import { GuidedCoreLabBanner } from './components/shell/GuidedCoreLabBanner';
import { ViewFallback } from './components/shell/ViewFallback';
import { StudioHeaderBar } from './components/shell/StudioHeaderBar';
import { EditorTabsStrip } from './components/shell/EditorTabsStrip';
import { ExecutionStatusPane } from './components/shell/ExecutionStatusPane';
import { MobileTouchNav } from './components/shell/MobileTouchNav';
import {
  DEFAULT_WORKBENCH_FILES,
  useWorkbenchShellState,
} from './hooks/useWorkbenchShellState';
import { editorTabsStore } from './services/shell/editor-tabs-store';
import { settingsStore } from './services/settings/settings-store';
import { AuthProvider } from './context/AuthContext';
import { PyodideProvider } from './context/PyodideContext';
import { ProjectProvider } from './context/ProjectContext';
import { StorageProvider } from './context/StorageContext';
import {
  VIEWS,
  LANGUAGES,
  DEFAULT_FILE_NAMES,
  NAVIGATION_SECTIONS,
} from './constants/navigation';

const DesignSystemShowcase = React.lazy(() =>
  import('./shared/ui/showcase').then((m) => ({ default: m.DesignSystemShowcase })),
);
const FEMEVView = React.lazy(() =>
  import('./components/femev/FEMEVView').then((m) => ({ default: m.FEMEVView })),
);
const NotebookPanel = React.lazy(() =>
  import('./components/notebook/NotebookPanel').then((m) => ({ default: m.NotebookPanel })),
);
const CollaborationPanel = React.lazy(() =>
  import('./components/collaboration/CollaborationPanel').then((m) => ({
    default: m.CollaborationPanel,
  })),
);
const EditorPane = React.lazy(() =>
  import('./components/EditorPane').then((m) => ({
    default: m.EditorPane,
  })),
);
const DiffViewer = React.lazy(() =>
  import('./components/shell/DiffViewer').then((m) => ({ default: m.DiffViewer })),
);
const NavigationDrawer = React.lazy(() =>
  import('./components/navigation/NavigationDrawer').then((m) => ({
    default: m.NavigationDrawer,
  })),
);
const ProofLedgerView = React.lazy(() =>
  import('./components/shell/ProofLedgerView').then((m) => ({ default: m.ProofLedgerView })),
);
const StudioPreferencesView = React.lazy(() =>
  import('./components/shell/StudioPreferencesView').then((m) => ({
    default: m.StudioPreferencesView,
  })),
);

function useGlobalStudioShortcuts(shell: ReturnType<typeof useWorkbenchShellState>): void {
  const {
    handleExecute,
    handleReopenClosedTab,
    navigateToView,
    setIsCommandPaletteOpen,
    setIsDrawerOpen,
  } = shell;

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        void handleExecute();
      } else if ((e.ctrlKey || e.metaKey) && (e.key === 'k' || e.key === 'K')) {
        e.preventDefault();
        setIsCommandPaletteOpen((prev) => !prev);
      } else if ((e.ctrlKey || e.metaKey) && (e.key === 'm' || e.key === 'M')) {
        e.preventDefault();
        setIsDrawerOpen((prev) => !prev);
      } else if ((e.ctrlKey || e.metaKey) && e.key === ',') {
        e.preventDefault();
        settingsStore.openModal('editor');
      } else if ((e.ctrlKey || e.metaKey) && e.shiftKey && (e.key === 't' || e.key === 'T')) {
        e.preventDefault();
        handleReopenClosedTab();
      } else if (e.altKey && e.key >= '1' && e.key <= '6') {
        e.preventDefault();
        const index = parseInt(e.key, 10) - 1;
        const target = NAVIGATION_SECTIONS[index];
        if (target) {
          navigateToView(target.id);
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [handleExecute, handleReopenClosedTab, navigateToView, setIsCommandPaletteOpen, setIsDrawerOpen]);
}

function WorkspaceModeToolbar({
  workspaceMode,
  activeTab,
  onChangeMode,
}: {
  readonly workspaceMode: 'core' | 'lab';
  readonly activeTab: string;
  readonly onChangeMode: (mode: 'core' | 'lab') => void;
}): React.JSX.Element {
  return (
    <div className="border-b border-slate-800 bg-[#0b1220] px-3 sm:px-6 min-h-[38px] flex items-center justify-between gap-3 text-xs shrink-0">
      <div className="text-[11px] font-mono text-slate-400 truncate">
        <span>
          Spazio di lavoro:{' '}
          <span className="text-slate-200 font-semibold">
            {workspaceMode === 'lab' ? 'Laboratorio avanzato' : 'Core'}
          </span>
        </span>
        <span className="mx-1.5 text-slate-600" aria-hidden="true">·</span>
        <span className="text-slate-300">{activeTab}</span>
      </div>

      <div
        role="group"
        aria-label="Modalita spazio di lavoro"
        className="inline-flex items-center rounded-lg border border-slate-800 bg-slate-950/90 p-0.5 shrink-0"
      >
        <button
          type="button"
          aria-pressed={workspaceMode === 'core'}
          onClick={() => onChangeMode('core')}
          className={`min-h-[28px] px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors whitespace-nowrap focus:outline-hidden focus:ring-2 focus:ring-blue-500 ${
            workspaceMode === 'core' ? 'bg-blue-600 text-white' : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          Core
        </button>
        <button
          type="button"
          aria-pressed={workspaceMode === 'lab'}
          onClick={() => onChangeMode('lab')}
          className={`min-h-[28px] px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors whitespace-nowrap focus:outline-hidden focus:ring-2 focus:ring-blue-500 ${
            workspaceMode === 'lab' ? 'bg-blue-600 text-white' : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          Laboratorio avanzato
        </button>
      </div>
    </div>
  );
}

function DualEditorView({
  shell,
}: {
  readonly shell: ReturnType<typeof useWorkbenchShellState>;
}): React.JSX.Element {
  const {
    auth,
    pyodide,
    projectCtx,
    openTabs,
    activeTab,
    setActiveTab,
    currentCode,
    currentLanguage,
    tabsState,
    executionState,
    monacoEditor,
    setMonacoEditor,
    zipInputRef,
    isCollabDrawerOpen,
    setIsCollabDrawerOpen,
    isLeftDockOpen,
    setIsLeftDockOpen,
    handleCancelPython,
    isCancellingPython,
    handleCloseTab,
    handleNewTab,
    handleReopenClosedTab,
    handleExecute,
    updateCurrentBuffer,
    applyCodeInEditor,
    setIsDiffMode,
    isDiffMode,
  } = shell;

  return (
    <div className="flex flex-col flex-1 min-h-0 min-w-0 h-full overflow-hidden">
      <EditorTabsStrip
        openTabs={openTabs}
        activeTab={activeTab}
        tabsState={tabsState}
        isLeftDockOpen={isLeftDockOpen}
        isDiffMode={isDiffMode}
        isCollabDrawerOpen={isCollabDrawerOpen}
        workspaceMode={shell.workspaceMode}
        onToggleLeftDock={() => setIsLeftDockOpen((prev) => !prev)}
        onSelectTab={(tab) => {
          setActiveTab(tab);
          projectCtx.openFile(tab);
        }}
        onCloseTab={handleCloseTab}
        onNewTab={handleNewTab}
        onReopenClosedTab={handleReopenClosedTab}
        onOpenAutoCorrect={() => shell.setIsAutoCorrectOpen(true)}
        onOpenProofAutomation={() => shell.setIsProofAutomationOpen(true)}
        onToggleDiffMode={() => setIsDiffMode((prev) => !prev)}
        onToggleCollabDrawer={() => setIsCollabDrawerOpen((prev) => !prev)}
        onToggleSplit={() => editorTabsStore.toggleSplit(activeTab)}
      />

      <div className="border-b border-slate-800/80 bg-slate-950/80 px-3 sm:px-4 py-1.5 shrink-0 overflow-x-auto touch-pan-x">
        <Breadcrumbs
          filePath={`src/${activeTab}`}
          code={currentCode}
          language={currentLanguage}
          currentLine={1}
        />
      </div>

      <div className="flex flex-1 min-h-0 min-w-0 overflow-hidden">
        {isLeftDockOpen && (
          <LeftWorkbenchDock
            leftDockTab={shell.leftDockTab}
            onSelectTab={shell.setLeftDockTab}
            projectName={projectCtx.currentProject?.name ?? 'Polyglot'}
            blueprintNodes={shell.blueprintNodes}
            blueprintEdges={shell.blueprintEdges}
            onImportZipClick={() => zipInputRef.current?.click()}
            onApplyCode={applyCodeInEditor}
            onSelectBlueprintNode={shell.handleSelectBlueprintNode}
            workspaceMode={shell.workspaceMode}
          />
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 flex-1 min-h-0 min-w-0 divide-y md:divide-y-0 md:divide-x divide-slate-800 overflow-hidden">
          <div className="flex flex-col h-full min-h-0 min-w-0 bg-slate-950 overflow-hidden">
            <div className="flex items-center justify-between px-3 sm:px-4 py-2 border-b border-slate-800 text-xs text-slate-400 bg-slate-900/40 shrink-0">
              <span className="font-mono truncate">{activeTab}</span>
              <span className="text-slate-500 font-mono text-[11px]">
                UTF-8 · {currentLanguage.toUpperCase()}
              </span>
            </div>
            <div className="flex-1 min-h-0 min-w-0 overflow-hidden select-text">
              <React.Suspense fallback={<ViewFallback />}>
                {isDiffMode ? (
                  <DiffViewer
                    original={DEFAULT_WORKBENCH_FILES[activeTab] ?? ''}
                    modified={currentCode}
                    language={currentLanguage === LANGUAGES.LEAN4 ? 'lean4' : 'python'}
                    onApplyModified={updateCurrentBuffer}
                    onRevertToOriginal={updateCurrentBuffer}
                    onClose={() => setIsDiffMode(false)}
                  />
                ) : (
                  <EditorPane
                    language={currentLanguage}
                    value={currentCode}
                    onChange={updateCurrentBuffer}
                    onRunRequested={() => {
                      void handleExecute();
                    }}
                    onEditorMounted={setMonacoEditor}
                  />
                )}
              </React.Suspense>
            </div>
          </div>

          <ExecutionStatusPane
            currentLanguage={currentLanguage}
            executionState={executionState}
            pyodide={pyodide}
            isCancellingPython={isCancellingPython}
            onCancelPython={handleCancelPython}
            onOpenAuthModal={() => auth.openAuthModal()}
          />

          {isCollabDrawerOpen && (
            <aside
              aria-label="Editor Collaboration Drawer"
              className="col-span-1 md:col-span-2 border-t border-slate-800 max-h-[320px] overflow-y-auto"
            >
              <React.Suspense fallback={<ViewFallback />}>
                <CollaborationPanel
                  activeDocId={activeTab}
                  bufferContent={currentCode}
                  monacoEditor={monacoEditor}
                  onRemoteBufferChange={updateCurrentBuffer}
                />
              </React.Suspense>
            </aside>
          )}
        </div>
      </div>
    </div>
  );
}

function AppShell(): React.JSX.Element {
  "use memo";
  const shell = useWorkbenchShellState();
  useGlobalStudioShortcuts(shell);

  const {
    auth,
    projectCtx,
    activeView,
    files,
    activeTab,
    currentCode,
    currentLanguage,
    executionState,
    zipInputRef,
    isDrawerOpen,
    setIsDrawerOpen,
    navigateToView,
    handleExecute,
    updateCurrentBuffer,
    applyCodeInEditor,
    setIsCommandPaletteOpen,
  } = shell;

  return (
    <ErrorBoundary fallbackTitle="Polyglot Code Studio Root Shell Failure">
      <div className="flex flex-col h-screen w-screen bg-slate-950 text-slate-100 overflow-hidden font-sans select-none">
        <StudioHeaderBar
          isDrawerOpen={isDrawerOpen}
          workspaceMode={shell.workspaceMode}
          activeView={activeView}
          currentLanguage={currentLanguage}
          executionState={executionState}
          auth={auth}
          onOpenDrawer={() => setIsDrawerOpen(true)}
          onNavigateView={navigateToView}
          onOpenSettings={() => settingsStore.openModal('editor')}
          onOpenCommandPalette={() => setIsCommandPaletteOpen(true)}
          onExecute={() => void handleExecute()}
        />

        <input
          ref={zipInputRef}
          type="file"
          accept=".zip,application/zip"
          className="sr-only"
          aria-label="Importa archivio ZIP progetto"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) {
              void projectCtx.importZipFile(file);
              e.target.value = '';
            }
          }}
        />

        <main className="flex-1 min-h-0 min-w-0 overflow-hidden flex flex-col pb-14 md:pb-0">
          <WorkspaceModeToolbar
            workspaceMode={shell.workspaceMode}
            activeTab={activeTab}
            onChangeMode={shell.setWorkspaceMode}
          />

          <GuidedCoreLabBanner
            workspaceMode={shell.workspaceMode}
            blueprintNodeCount={shell.blueprintNodes.length}
            onChangeWorkspaceMode={shell.setWorkspaceMode}
            onNavigateView={navigateToView}
            onOpenTool={shell.handleOpenTool}
            onFocusRun={() => void handleExecute()}
          />

          {activeView === VIEWS.EDITOR && <DualEditorView shell={shell} />}

          {activeView === VIEWS.NOTEBOOK && (
            <div className="h-full w-full overflow-hidden">
              <React.Suspense fallback={<ViewFallback />}>
                <NotebookPanel />
              </React.Suspense>
            </div>
          )}

          {activeView === VIEWS.FEMEV && (
            <React.Suspense fallback={<ViewFallback />}>
              <FEMEVView
                leanCode={files[DEFAULT_FILE_NAMES.LEAN_MAIN] ?? currentCode}
                theoremName="add_comm_polyglot"
                onInsertCode={(code) => applyCodeInEditor(code, 'lean4')}
                onOpenFullDrawer={() => shell.setIsFemevDrawerOpen(true)}
              />
            </React.Suspense>
          )}

          {activeView === VIEWS.LEDGER && (
            <React.Suspense fallback={<ViewFallback />}>
              <ProofLedgerView />
            </React.Suspense>
          )}

          {activeView === VIEWS.SHOWCASE && (
            <div className="h-full overflow-y-auto">
              <React.Suspense fallback={<ViewFallback />}>
                <DesignSystemShowcase />
              </React.Suspense>
            </div>
          )}

          {activeView === VIEWS.SETTINGS && (
            <React.Suspense fallback={<ViewFallback />}>
              <StudioPreferencesView
                activeRole={auth.activeRole}
                onOpenAuthModal={() => auth.openAuthModal()}
                onOpenSettingsModal={() => settingsStore.openModal('editor')}
              />
            </React.Suspense>
          )}
        </main>

        <MobileTouchNav
          activeView={activeView}
          workspaceMode={shell.workspaceMode}
          onSelectView={navigateToView}
          onOpenDrawer={() => setIsDrawerOpen(true)}
        />

        <div className="hidden md:block">
          <StatusBar />
        </div>

        {isDrawerOpen && (
          <React.Suspense fallback={null}>
            <NavigationDrawer
              isOpen={isDrawerOpen}
              activeView={activeView}
              onSelectView={navigateToView}
              onClose={() => setIsDrawerOpen(false)}
              onOpenAuthModal={() => auth.openAuthModal()}
              onOpenSettingsModal={() => settingsStore.openModal('editor')}
              onOpenTool={shell.handleOpenTool}
              workspaceMode={shell.workspaceMode}
              onChangeWorkspaceMode={shell.setWorkspaceMode}
            />
          </React.Suspense>
        )}

        <WorkspaceModalsHost
          isAuthModalOpen={auth.isAuthModalOpen}
          onCloseAuthModal={() => auth.closeAuthModal()}
          isCommandPaletteOpen={shell.isCommandPaletteOpen}
          onCloseCommandPalette={() => setIsCommandPaletteOpen(false)}
          isProjectDrawerOpen={shell.isProjectDrawerOpen}
          onCloseProjectDrawer={() => shell.setIsProjectDrawerOpen(false)}
          onOpenZipDialog={() => zipInputRef.current?.click()}
          isAutoCorrectOpen={shell.isAutoCorrectOpen}
          onCloseAutoCorrect={() => shell.setIsAutoCorrectOpen(false)}
          currentCode={currentCode}
          currentLanguage={currentLanguage}
          compilerOutputText={shell.compilerOutputText}
          onUpdateBuffer={updateCurrentBuffer}
          isProofAutomationOpen={shell.isProofAutomationOpen}
          onCloseProofAutomation={() => shell.setIsProofAutomationOpen(false)}
          currentProject={projectCtx.currentProject}
          isFemevDrawerOpen={shell.isFemevDrawerOpen}
          onCloseFemevDrawer={() => shell.setIsFemevDrawerOpen(false)}
          onApplyCodeInEditor={applyCodeInEditor}
          isBlueprintModalOpen={shell.isBlueprintModalOpen}
          onCloseBlueprintModal={() => shell.setIsBlueprintModalOpen(false)}
          isSecretsOpen={shell.isSecretsOpen}
          onCloseSecrets={() => shell.setIsSecretsOpen(false)}
          isMcpDrawerOpen={shell.isMcpDrawerOpen}
          onCloseMcpDrawer={() => shell.setIsMcpDrawerOpen(false)}
          isMemoryDrawerOpen={shell.isMemoryDrawerOpen}
          onCloseMemoryDrawer={() => shell.setIsMemoryDrawerOpen(false)}
          onRestoreProject={(proj) => void projectCtx.loadProject(proj)}
          isDiscoveryModalOpen={shell.isDiscoveryModalOpen}
          onCloseDiscoveryModal={() => shell.setIsDiscoveryModalOpen(false)}
          isNewProjectModalOpen={shell.isNewProjectModalOpen}
          onCloseNewProjectModal={() => shell.setIsNewProjectModalOpen(false)}
          onNavigateEditor={() => navigateToView(VIEWS.EDITOR)}
        />
      </div>
    </ErrorBoundary>
  );
}

export function App(): React.JSX.Element {
  "use memo";
  return (
    <AuthProvider>
      <PyodideProvider>
        <ProjectProvider>
          <StorageProvider>
            <AppShell />
          </StorageProvider>
        </ProjectProvider>
      </PyodideProvider>
    </AuthProvider>
  );
}
