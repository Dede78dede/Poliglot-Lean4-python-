/**
 * Polyglot Code Studio Shell (Full-Workspace Integration)
 *
 * Connects all frontend providers (AuthProvider, PyodideProvider,
 * ProjectProvider, StorageProvider), live Python Pyodide WASM execution,
 * authenticated Lean kernel verification, dormant IDE drawers/panels,
 * RBAC account/role switching, and full WCAG 2.2 AA touch ergonomics.
 */

import React from 'react';
import { ErrorBoundary } from './shared/ui/error-boundary';
import { Breadcrumbs } from './components/editor/Breadcrumbs';
import { StatusBar } from './components/navigation/StatusBar';
import { LeftWorkbenchDock } from './components/shell/LeftWorkbenchDock';
import { GuidedCoreLabBanner } from './components/shell/GuidedCoreLabBanner';
import { ViewFallback } from './components/shell/ViewFallback';
import { StudioHeaderBar } from './components/shell/StudioHeaderBar';
import { ExecutionStatusPane } from './components/shell/ExecutionStatusPane';
import { MobileTouchNav } from './components/shell/MobileTouchNav';
import {
  AppShellModals,
  DualEditorTabsStrip,
  SecondaryWorkspaceView,
  useGlobalStudioShortcuts,
  WorkspaceModeToolbar,
  type WorkbenchShell,
} from './components/shell/AppShellSections';
import {
  DEFAULT_WORKBENCH_FILES,
  useWorkbenchShellState,
} from './hooks/useWorkbenchShellState';
import { settingsStore } from './services/settings/settings-store';
import { AuthProvider } from './context/AuthContext';
import { PyodideProvider } from './context/PyodideContext';
import { ProjectProvider } from './context/ProjectContext';
import { StorageProvider } from './context/StorageContext';
import { VIEWS, LANGUAGES } from './constants/navigation';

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

function DualEditorView({
  shell,
}: {
  readonly shell: WorkbenchShell;
}): React.JSX.Element {
  const {
    activeTab,
    currentCode,
    currentLanguage,
    monacoEditor,
    isDiffMode,
    isLeftDockOpen,
    isCollabDrawerOpen,
    updateCurrentBuffer,
    handleExecute,
  } = shell;

  return (
    <div className="flex flex-col flex-1 min-h-0 min-w-0 h-full overflow-hidden">
      <DualEditorTabsStrip shell={shell} />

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
            projectName={shell.projectCtx.currentProject?.name ?? 'Polyglot'}
            blueprintNodes={shell.blueprintNodes}
            blueprintEdges={shell.blueprintEdges}
            onImportZipClick={() => shell.zipInputRef.current?.click()}
            onApplyCode={shell.applyCodeInEditor}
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
                    onClose={() => shell.setIsDiffMode(false)}
                  />
                ) : (
                  <EditorPane
                    language={currentLanguage}
                    value={currentCode}
                    onChange={updateCurrentBuffer}
                    onRunRequested={() => {
                      void handleExecute();
                    }}
                    onEditorMounted={shell.setMonacoEditor}
                  />
                )}
              </React.Suspense>
            </div>
          </div>

          <ExecutionStatusPane
            currentLanguage={currentLanguage}
            executionState={shell.executionState}
            pyodide={shell.pyodide}
            isCancellingPython={shell.isCancellingPython}
            onCancelPython={shell.handleCancelPython}
            onOpenAuthModal={() => shell.auth.openAuthModal()}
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
    activeTab,
    currentLanguage,
    executionState,
    zipInputRef,
    isDrawerOpen,
    setIsDrawerOpen,
    navigateToView,
    handleExecute,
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

          {activeView === VIEWS.EDITOR ? (
            <DualEditorView shell={shell} />
          ) : (
            <SecondaryWorkspaceView shell={shell} />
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

        <AppShellModals shell={shell} />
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
