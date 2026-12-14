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
import { Button } from './shared/ui/button';
import { Badge } from './shared/ui/badge';
import { Breadcrumbs } from './components/editor/Breadcrumbs';
import { StatusBar } from './components/navigation/StatusBar';
import { LeftWorkbenchDock } from './components/shell/LeftWorkbenchDock';
import { WorkspaceModalsHost } from './components/shell/WorkspaceModalsHost';
import { GuidedCoreLabBanner } from './components/shell/GuidedCoreLabBanner';
import { ViewFallback } from './components/shell/ViewFallback';
import {
  DEFAULT_WORKBENCH_FILES,
  useWorkbenchShellState,
} from './hooks/useWorkbenchShellState';
import { editorTabsStore } from './services/shell/editor-tabs-store';
import { settingsStore } from './services/settings/settings-store';
import { EPISTEMIC_BADGES } from '../shared/types/verification-ui';
import { AuthProvider } from './context/AuthContext';
import { PyodideProvider } from './context/PyodideContext';
import { ProjectProvider } from './context/ProjectContext';
import { StorageProvider } from './context/StorageContext';
import {
  VIEWS,
  LANGUAGES,
  DEFAULT_FILE_NAMES,
  EXECUTION_STATUS,
  KEYBOARD_SHORTCUTS,
  NAVIGATION_SECTIONS,
} from './constants/navigation';
import Menu from 'lucide-react/dist/esm/icons/menu';
import X from 'lucide-react/dist/esm/icons/x';
import Plus from 'lucide-react/dist/esm/icons/plus';
import Columns from 'lucide-react/dist/esm/icons/columns';
import Search from 'lucide-react/dist/esm/icons/search';
import RotateCcw from 'lucide-react/dist/esm/icons/rotate-ccw';
import Code2 from 'lucide-react/dist/esm/icons/code-2';
import BookOpen from 'lucide-react/dist/esm/icons/book-open';
import ShieldCheck from 'lucide-react/dist/esm/icons/shield-check';
import MoreHorizontal from 'lucide-react/dist/esm/icons/more-horizontal';
import Users from 'lucide-react/dist/esm/icons/users';
import SettingsIcon from 'lucide-react/dist/esm/icons/settings';
import UserCheck from 'lucide-react/dist/esm/icons/user-check';
import PanelLeft from 'lucide-react/dist/esm/icons/panel-left';
import GitCompare from 'lucide-react/dist/esm/icons/git-compare';
import Wrench from 'lucide-react/dist/esm/icons/wrench';
import Sparkles from 'lucide-react/dist/esm/icons/sparkles';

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

function AppShell(): React.JSX.Element {
  "use memo";
  const shell = useWorkbenchShellState();
  const {
    auth,
    pyodide,
    projectCtx,
    activeView,
    files,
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
    isDrawerOpen,
    setIsDrawerOpen,
    isCollabDrawerOpen,
    setIsCollabDrawerOpen,
    isLeftDockOpen,
    setIsLeftDockOpen,
    navigateToView,
    handleExecute,
    handleCancelPython,
    isCancellingPython,
    handleCloseTab,
    handleNewTab,
    handleReopenClosedTab,
    updateCurrentBuffer,
    applyCodeInEditor,
    setIsCommandPaletteOpen,
    setIsDiffMode,
    isDiffMode,
  } = shell;

  // Global Keyboard Shortcuts (Ctrl+Enter, Ctrl+K, Ctrl+M, Ctrl+Shift+T, Ctrl+,, Alt+1..6)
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

  return (
    <ErrorBoundary fallbackTitle="Polyglot Code Studio Root Shell Failure">
      <div className="flex flex-col h-screen w-screen bg-slate-950 text-slate-100 overflow-hidden font-sans select-none">
        {/* Top Bar (3-zone Contract: Navigation Trigger + Wordmark, Nav Links, Account + Primary Action) */}
        <header className="flex items-center justify-between gap-4 sm:gap-8 px-3 sm:px-6 py-2 border-b border-slate-800 bg-slate-900/90 shrink-0 min-h-[52px]">
          <div className="flex items-center gap-2 sm:gap-3 shrink-0">
            <button
              type="button"
              onClick={() => setIsDrawerOpen(true)}
              className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg text-slate-300 hover:text-white hover:bg-slate-800/80 active:scale-95 transition-all focus:outline-hidden focus:ring-2 focus:ring-blue-500 touch-manipulation"
              aria-label="Apri menu navigazione"
              aria-expanded={isDrawerOpen}
              aria-controls="navigation-drawer"
              title={`Menu Navigazione (${KEYBOARD_SHORTCUTS.MENU_TOGGLE})`}
            >
              <Menu className="w-5 h-5" />
            </button>

            <span className="text-xs sm:text-sm font-bold tracking-tight text-white whitespace-nowrap shrink-0">
              POLYGLOT CODE STUDIO
            </span>
            <Badge variant="verified" unboxed className="hidden xl:inline-flex whitespace-nowrap shrink-0">
              · Lean 4 / Python 3.14
            </Badge>
          </div>

          <nav
            aria-label="Studio Navigation"
            className="hidden md:flex items-center gap-5 text-xs font-medium text-slate-400"
          >
            {NAVIGATION_SECTIONS.filter(
              (sec) => shell.workspaceMode === 'lab' || sec.tier === 'core',
            ).map((sec) => (
              <button
                key={sec.id}
                type="button"
                onClick={() => navigateToView(sec.id)}
                className={`min-h-[40px] px-2 py-1.5 rounded hover:text-slate-100 transition-colors whitespace-nowrap shrink-0 flex items-center gap-1.5 touch-manipulation ${
                  activeView === sec.id ? 'text-blue-400 font-semibold border-b-2 border-blue-400' : ''
                }`}
                aria-current={activeView === sec.id ? 'page' : undefined}
              >
                {sec.label}
              </button>
            ))}
          </nav>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => auth.openAuthModal()}
              className="min-h-[44px] px-2.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700/80 text-xs text-slate-200 flex items-center gap-1.5 whitespace-nowrap shrink-0 touch-manipulation focus:outline-hidden focus:ring-2 focus:ring-blue-500"
              aria-label="Sessione Utente e Ruolo"
              title="Gestisci Login e Ruolo"
            >
              <UserCheck className="w-3.5 h-3.5 text-blue-400 shrink-0" />
              <span className="hidden lg:inline font-mono">
                {auth.authenticated
                  ? `${auth.user?.username ?? 'session'} · ${(auth.activeRole ?? 'viewer').toUpperCase()}`
                  : 'Accedi'}
              </span>
            </button>

            <button
              type="button"
              onClick={() => settingsStore.openModal('editor')}
              className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700/80 text-slate-300 hover:text-white touch-manipulation focus:outline-hidden focus:ring-2 focus:ring-blue-500 shrink-0"
              aria-label="Apri Impostazioni Avanzate"
              title="Impostazioni Studio (Ctrl+,)"
            >
              <SettingsIcon className="w-4 h-4" />
            </button>

            <Button
              variant="secondary"
              size="sm"
              onClick={() => setIsCommandPaletteOpen(true)}
              className="min-h-[44px] px-3 text-xs text-slate-400 flex items-center gap-1.5 touch-manipulation whitespace-nowrap shrink-0"
              aria-label="Open Command Palette"
            >
              <Search className="w-4 h-4" />
              <span className="hidden xl:inline">Commands</span>
              <kbd className="hidden xl:inline-block px-1 text-[10px] bg-slate-800 rounded border border-slate-700">
                {KEYBOARD_SHORTCUTS.COMMANDS}
              </kbd>
            </Button>

            <Button
              variant="primary"
              size="sm"
              onClick={() => void handleExecute()}
              disabled={executionState.kind === EXECUTION_STATUS.RUNNING}
              className="min-h-[44px] px-3.5 text-xs font-medium touch-manipulation whitespace-nowrap shrink-0"
              aria-label={currentLanguage === LANGUAGES.PYTHON ? 'Run Python' : 'Verify Proof'}
            >
              {executionState.kind === EXECUTION_STATUS.RUNNING
                ? 'Running...'
                : currentLanguage === LANGUAGES.PYTHON
                ? 'Run Python (Ctrl+Enter)'
                : 'Verify Proof (Ctrl+Enter)'}
            </Button>
          </div>
        </header>

        {/* Hidden ZIP import input wired to ProjectContext & FileExplorer */}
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

        {/* Main Workspace Body */}
        <main className="flex-1 min-h-0 min-w-0 overflow-hidden flex flex-col pb-14 md:pb-0">
          {/* Workspace Mode Toolbar (Core Focus vs. Advanced Lab) */}
          <div className="border-b border-slate-800 bg-[#0b1220] px-3 sm:px-6 min-h-[38px] flex items-center justify-between gap-3 text-xs shrink-0">
            <div className="text-[11px] font-mono text-slate-400 truncate">
              <span>
                Spazio di lavoro:{' '}
                <span className="text-slate-200 font-semibold">
                  {shell.workspaceMode === 'lab' ? 'Laboratorio avanzato' : 'Core'}
                </span>
              </span>
              <span className="mx-1.5 text-slate-600" aria-hidden="true">
                ·
              </span>
              <span className="text-slate-300">{activeTab}</span>
            </div>

            <div
              role="group"
              aria-label="Modalita spazio di lavoro"
              className="inline-flex items-center rounded-lg border border-slate-800 bg-slate-950/90 p-0.5 shrink-0"
            >
              <button
                type="button"
                aria-pressed={shell.workspaceMode === 'core'}
                onClick={() => shell.setWorkspaceMode('core')}
                className={`min-h-[28px] px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors whitespace-nowrap focus:outline-hidden focus:ring-2 focus:ring-blue-500 ${
                  shell.workspaceMode === 'core'
                    ? 'bg-blue-600 text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Core
              </button>
              <button
                type="button"
                aria-pressed={shell.workspaceMode === 'lab'}
                onClick={() => shell.setWorkspaceMode('lab')}
                className={`min-h-[28px] px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors whitespace-nowrap focus:outline-hidden focus:ring-2 focus:ring-blue-500 ${
                  shell.workspaceMode === 'lab'
                    ? 'bg-blue-600 text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Laboratorio avanzato
              </button>
            </div>
          </div>

          <GuidedCoreLabBanner
            workspaceMode={shell.workspaceMode}
            blueprintNodeCount={shell.blueprintNodes.length}
            onChangeWorkspaceMode={shell.setWorkspaceMode}
            onNavigateView={navigateToView}
            onOpenTool={shell.handleOpenTool}
            onFocusRun={() => void handleExecute()}
          />

          {activeView === VIEWS.EDITOR && (
            <div className="flex flex-col flex-1 min-h-0 min-w-0 h-full overflow-hidden">
              {/* Editor Tabs Bar */}
              <div className="flex items-center justify-between border-b border-slate-800 bg-[#0F172A] px-2 min-h-[40px] shrink-0">
                <div className="flex items-center gap-1 overflow-x-auto h-full scrollbar-none touch-pan-x py-0.5">
                  <button
                    type="button"
                    onClick={() => setIsLeftDockOpen((prev) => !prev)}
                    className={`p-2 min-h-[36px] min-w-[36px] flex items-center justify-center rounded touch-manipulation ${
                      isLeftDockOpen ? 'bg-slate-800 text-blue-400' : 'text-slate-400 hover:text-slate-200'
                    }`}
                    title="Toggle Workbench Dock (Explorer / Chat / LSpec / Blueprint)"
                    aria-label="Toggle Workbench Dock"
                    aria-expanded={isLeftDockOpen}
                  >
                    <PanelLeft className="w-4 h-4" />
                  </button>

                  {openTabs.map((tab) => (
                    <div
                      key={tab}
                      tabIndex={0}
                      onClick={() => {
                        setActiveTab(tab);
                        projectCtx.openFile(tab);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          setActiveTab(tab);
                          projectCtx.openFile(tab);
                        }
                      }}
                      className={`flex items-center gap-2 px-3 min-h-[36px] text-xs font-mono border-r border-slate-800/80 cursor-pointer transition-colors touch-manipulation ${
                        activeTab === tab
                          ? 'bg-slate-950 text-blue-400 border-t-2 border-t-blue-500 font-medium'
                          : 'bg-slate-900/40 text-slate-400 hover:bg-slate-800/60 hover:text-slate-200'
                      }`}
                      role="tab"
                      aria-selected={activeTab === tab}
                    >
                      <span className="truncate max-w-[120px] sm:max-w-none">{tab}</span>
                      <button
                        type="button"
                        onClick={(e) => handleCloseTab(tab, e)}
                        className="p-1 min-h-[28px] min-w-[28px] flex items-center justify-center hover:bg-slate-700/60 rounded text-slate-500 hover:text-slate-200 touch-manipulation"
                        aria-label={`Close ${tab}`}
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                  <button
                    type="button"
                    onClick={handleNewTab}
                    className="p-2 min-h-[36px] min-w-[36px] flex items-center justify-center text-slate-400 hover:text-slate-200 hover:bg-slate-800/60 rounded touch-manipulation"
                    aria-label="New File Tab"
                    title="New File Tab"
                  >
                    <Plus className="w-4 h-4" />
                  </button>
                </div>

                <div className="flex items-center gap-1 sm:gap-2 pr-1 text-slate-400 text-xs shrink-0">
                  {tabsState.closedStack.length > 0 && (
                    <button
                      type="button"
                      onClick={handleReopenClosedTab}
                      className="hidden sm:flex items-center gap-1 hover:text-slate-200 text-[11px] min-h-[36px] px-2 touch-manipulation whitespace-nowrap tabular-nums"
                      title={`Reopen Closed Tab (${KEYBOARD_SHORTCUTS.REOPEN_TAB})`}
                    >
                      <RotateCcw className="w-3 h-3" />
                      <span>Reopen ({tabsState.closedStack.length})</span>
                    </button>
                  )}

                  {shell.workspaceMode === 'lab' && (
                    <>
                      <button
                        type="button"
                        onClick={() => shell.setIsAutoCorrectOpen(true)}
                        className="px-2 min-h-[36px] flex items-center gap-1 hover:text-slate-200 rounded touch-manipulation whitespace-nowrap shrink-0"
                        title="Open 5-Level Auto-Correction"
                        aria-label="Auto-Correction"
                      >
                        <Wrench className="w-3.5 h-3.5" />
                        <span className="hidden lg:inline">Fix</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => shell.setIsProofAutomationOpen(true)}
                        className="px-2 min-h-[36px] flex items-center gap-1 hover:text-slate-200 rounded touch-manipulation whitespace-nowrap shrink-0"
                        title="Open Proof Automation Drawer"
                        aria-label="Proof Automation"
                      >
                        <Sparkles className="w-3.5 h-3.5" />
                        <span className="hidden lg:inline">Provers</span>
                      </button>
                    </>
                  )}

                  <button
                    type="button"
                    onClick={() => setIsDiffMode((prev) => !prev)}
                    className={`px-2 min-h-[36px] flex items-center gap-1 hover:text-slate-200 rounded touch-manipulation whitespace-nowrap shrink-0 ${
                      isDiffMode ? 'text-blue-400 bg-slate-800/60' : ''
                    }`}
                    title="Toggle Diff Viewer"
                    aria-label="Toggle Diff Viewer"
                  >
                    <GitCompare className="w-3.5 h-3.5" />
                    <span className="hidden lg:inline">Diff</span>
                  </button>

                  {shell.workspaceMode === 'lab' && (
                    <button
                      type="button"
                      onClick={() => setIsCollabDrawerOpen((prev) => !prev)}
                      className={`px-2.5 min-h-[36px] flex items-center gap-1.5 hover:text-slate-200 rounded touch-manipulation whitespace-nowrap shrink-0 ${
                        isCollabDrawerOpen ? 'text-blue-400 bg-slate-800/60' : ''
                      }`}
                      title="Toggle Real-Time CRDT Collaboration"
                      aria-label="Toggle Real-Time Collaboration"
                      aria-expanded={isCollabDrawerOpen}
                    >
                      <Users className="w-3.5 h-3.5" />
                      <span className="hidden sm:inline">Collab</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => editorTabsStore.toggleSplit(activeTab)}
                    className={`p-2 min-h-[36px] min-w-[36px] flex items-center justify-center hover:text-slate-200 rounded touch-manipulation ${
                      tabsState.splitMode !== 'none' ? 'text-blue-400' : ''
                    }`}
                    title="Toggle Split View"
                    aria-label="Toggle Split View"
                  >
                    <Columns className="w-4 h-4" />
                  </button>
                </div>
              </div>

              {/* Breadcrumbs Navigation */}
              <div className="border-b border-slate-800/80 bg-slate-950/80 px-3 sm:px-4 py-1.5 shrink-0 overflow-x-auto touch-pan-x">
                <Breadcrumbs
                  filePath={`src/${activeTab}`}
                  code={currentCode}
                  language={currentLanguage}
                  currentLine={1}
                />
              </div>

              {/* Main Editor Area + Optional Left Workbench Dock */}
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
                  {/* Left Column: Code Buffer or Diff Viewer */}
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

                  {/* Right Column: Execution, Pyodide Worker Status & Lean 4 Infoview */}
                  <div className="flex flex-col h-full min-h-0 min-w-0 bg-slate-900/30 overflow-hidden">
                    <div className="flex items-center justify-between px-3 sm:px-4 py-2 border-b border-slate-800 text-xs text-slate-400 bg-slate-900/40 gap-2">
                      <span className="truncate">
                        {currentLanguage === LANGUAGES.PYTHON
                          ? 'Python 3.14 (Pyodide WASM) Output'
                          : 'Lean 4 Infoview & Diagnostics'}
                      </span>

                      <div className="flex items-center gap-2 shrink-0">
                        {currentLanguage === LANGUAGES.PYTHON && (
                          <div
                            className="flex items-center gap-2 text-[11px] font-mono"
                            data-testid="pyodide-posture"
                          >
                            <span
                              className={
                                pyodide.status === 'ready'
                                  ? 'text-emerald-400'
                                  : pyodide.status === 'error'
                                  ? 'text-rose-400'
                                  : 'text-amber-300'
                              }
                            >
                              Pyodide: {pyodide.status}
                            </span>
                            <span className="text-slate-600" aria-hidden="true">·</span>
                            <span
                              className={
                                pyodide.canInterruptCooperatively ? 'text-cyan-300' : 'text-slate-400'
                              }
                              title={
                                pyodide.canInterruptCooperatively
                                  ? 'SharedArrayBuffer cooperative SIGINT enabled'
                                  : 'Cross-origin isolation inactive; cancellation resets worker'
                              }
                            >
                              {pyodide.canInterruptCooperatively
                                ? 'SIGINT Ready'
                                : 'Worker Reset Cancel'}
                            </span>
                            <span className="text-slate-600 hidden sm:inline" aria-hidden="true">·</span>
                            <span
                              className="text-slate-400 hidden sm:inline"
                              title={
                                pyodide.verifiedSha256
                                  ? `WASM digest verified (${pyodide.cacheSource ?? 'opfs'})`
                                  : 'OPFS SHA-256 verification active'
                              }
                            >
                              {pyodide.verifiedSha256
                                ? `OPFS SHA-256 (${pyodide.cacheSource ?? 'verified'})`
                                : 'OPFS SHA-256'}
                            </span>
                            {executionState.kind === EXECUTION_STATUS.RUNNING &&
                              executionState.language === LANGUAGES.PYTHON &&
                              pyodide.cancelExecution && (
                                <button
                                  type="button"
                                  onClick={handleCancelPython}
                                  disabled={isCancellingPython}
                                  aria-label="Cancel Python Execution"
                                  className="min-h-[32px] px-2.5 py-1 rounded bg-rose-600 hover:bg-rose-500 disabled:opacity-60 text-white font-sans text-[11px] font-medium whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400 touch-manipulation"
                                >
                                  {isCancellingPython
                                    ? 'Cancelling...'
                                    : pyodide.canInterruptCooperatively
                                    ? 'Interrupt (SIGINT)'
                                    : 'Cancel'}
                                </button>
                              )}
                            <button
                              type="button"
                              onClick={() => pyodide.resetWorker()}
                              className="min-h-[32px] px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-[10px] whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 touch-manipulation"
                            >
                              Reset Worker
                            </button>
                          </div>
                        )}

                        {executionState.kind === EXECUTION_STATUS.COMPLETED &&
                          (executionState.language === LANGUAGES.PYTHON ? (
                            <Badge variant="verified">PYTHON WASM PASSED</Badge>
                          ) : executionState.result.simulated ? (
                            <Badge variant="warning">{EPISTEMIC_BADGES.SIMULATED_NON_CERTIFYING}</Badge>
                          ) : executionState.result.verified ? (
                            <Badge variant="warning">KIMINA PASSED (SINGLE ENGINE — CONSENSUS REQUIRED)</Badge>
                          ) : (
                            <Badge variant="error">{EPISTEMIC_BADGES.UNVERIFIED}</Badge>
                          ))}
                        {executionState.kind === EXECUTION_STATUS.FAILED && (
                          <Badge variant="error">EXECUTION FAILED</Badge>
                        )}
                      </div>
                    </div>

                    <div className="flex-1 p-3 sm:p-4 overflow-auto font-mono text-xs space-y-3 touch-pan-y select-text">
                      {executionState.kind === EXECUTION_STATUS.IDLE && (
                        <div className="text-slate-500">
                          {currentLanguage === LANGUAGES.PYTHON
                            ? `Press "Run Python" or use ${KEYBOARD_SHORTCUTS.VERIFY} to execute in local Pyodide WASM worker.`
                            : `Press "Verify Proof" or use ${KEYBOARD_SHORTCUTS.VERIFY} to execute formal verification.`}
                        </div>
                      )}

                      {executionState.kind === EXECUTION_STATUS.RUNNING && (
                        <div className="flex items-center justify-between gap-3 text-blue-400">
                          <div className="flex items-center gap-2 min-w-0">
                            <span className="animate-spin shrink-0">◷</span>
                            <span className="truncate">
                              {currentLanguage === LANGUAGES.PYTHON
                                ? isCancellingPython
                                  ? pyodide.canInterruptCooperatively
                                    ? 'Sending cooperative SIGINT to Pyodide WASM worker...'
                                    : 'Terminating Pyodide WASM worker...'
                                  : 'Executing Python script in Pyodide WASM worker...'
                                : 'Executing Lean kernel verifier and tactic evaluation...'}
                            </span>
                          </div>
                          {executionState.language === LANGUAGES.PYTHON && pyodide.cancelExecution && (
                            <button
                              type="button"
                              onClick={handleCancelPython}
                              disabled={isCancellingPython}
                              className="min-h-[36px] px-3 py-1 rounded bg-rose-950/70 hover:bg-rose-900/80 disabled:opacity-60 text-rose-200 border border-rose-700/70 text-[11px] font-sans font-medium whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400 touch-manipulation"
                            >
                              {isCancellingPython ? 'Cancelling...' : 'Cancel Run'}
                            </button>
                          )}
                        </div>
                      )}

                      {executionState.kind === EXECUTION_STATUS.COMPLETED && (
                        <div className="space-y-2">
                          {executionState.result.simulated && (
                            <div
                              role="alert"
                              aria-live="polite"
                              className="text-amber-400 bg-amber-950/40 p-3 rounded border border-amber-800 text-[11px]"
                            >
                              <span className="font-semibold">[NOTICE]</span> Execution completed in simulation fallback mode. This result is not verified by a Lean kernel.
                            </div>
                          )}
                          <div className="text-slate-300 bg-slate-900 p-3 rounded border border-slate-800 whitespace-pre-wrap text-[11px] sm:text-xs">
                            {executionState.result.stdout || executionState.result.stderr || 'No output.'}
                          </div>
                          <div className="text-[11px] text-slate-500 tabular-nums">
                            Execution time: {executionState.result.durationMs}ms · Exit code: {executionState.result.exitCode}
                          </div>
                        </div>
                      )}

                      {executionState.kind === EXECUTION_STATUS.FAILED && (
                        <div
                          role="alert"
                          aria-live="assertive"
                          className="text-rose-400 bg-rose-950/40 p-3 rounded border border-rose-800 space-y-2"
                        >
                          <div className="font-semibold text-xs">[ERROR] {executionState.error.code}</div>
                          <div className="text-[11px] text-rose-200">{executionState.error.message}</div>
                          {(executionState.error.details.reason === 'AUTH_REQUIRED' ||
                            executionState.error.details.reason === 'FORBIDDEN_ROLE') && (
                            <button
                              type="button"
                              onClick={() => auth.openAuthModal()}
                              className="px-2.5 py-1 rounded bg-blue-600 hover:bg-blue-500 text-white text-[11px] font-sans font-medium"
                            >
                              Apri Login / Cambia Ruolo
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  </div>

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
          )}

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

        {/* Mobile Touch Bar: Quick Thumb-zone Switcher (Android / iOS) */}
        <nav
          aria-label="Navigazione rapida mobile"
          className="md:hidden fixed bottom-0 left-0 right-0 z-40 bg-slate-900/95 backdrop-blur-md border-t border-slate-800 flex items-center justify-around px-2 h-14 pb-safe touch-manipulation"
        >
          <button
            type="button"
            onClick={() => navigateToView(VIEWS.EDITOR)}
            className={`flex flex-col items-center justify-center min-h-[44px] min-w-[56px] py-1 transition-colors ${
              activeView === VIEWS.EDITOR ? 'text-blue-400 font-semibold' : 'text-slate-400 hover:text-slate-200'
            }`}
            aria-label="Vai all'editor"
          >
            <Code2 className="w-5 h-5" />
            <span className="text-[10px] mt-0.5">Editor</span>
          </button>

          <button
            type="button"
            onClick={() => navigateToView(VIEWS.NOTEBOOK)}
            className={`flex flex-col items-center justify-center min-h-[44px] min-w-[56px] py-1 transition-colors ${
              activeView === VIEWS.NOTEBOOK ? 'text-blue-400 font-semibold' : 'text-slate-400 hover:text-slate-200'
            }`}
            aria-label="Vai al notebook"
          >
            <BookOpen className="w-5 h-5" />
            <span className="text-[10px] mt-0.5">Notebook</span>
          </button>

          {shell.workspaceMode === 'lab' ? (
            <button
              type="button"
              onClick={() => navigateToView(VIEWS.FEMEV)}
              className={`flex flex-col items-center justify-center min-h-[44px] min-w-[56px] py-1 transition-colors ${
                activeView === VIEWS.FEMEV ? 'text-blue-400 font-semibold' : 'text-slate-400 hover:text-slate-200'
              }`}
              aria-label="Vai a Femev"
            >
              <ShieldCheck className="w-5 h-5" />
              <span className="text-[10px] mt-0.5">Femev</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => navigateToView(VIEWS.SETTINGS)}
              className={`flex flex-col items-center justify-center min-h-[44px] min-w-[56px] py-1 transition-colors ${
                activeView === VIEWS.SETTINGS ? 'text-blue-400 font-semibold' : 'text-slate-400 hover:text-slate-200'
              }`}
              aria-label="Vai alle impostazioni"
            >
              <SettingsIcon className="w-5 h-5" />
              <span className="text-[10px] mt-0.5">Settings</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setIsDrawerOpen(true)}
            className="flex flex-col items-center justify-center min-h-[44px] min-w-[56px] py-1 text-slate-400 hover:text-slate-200 transition-colors"
            aria-label="Altre sezioni"
          >
            <MoreHorizontal className="w-5 h-5" />
            <span className="text-[10px] mt-0.5">Altro</span>
          </button>
        </nav>

        {/* 3-Zone Live Status Bar (Desktop & Tablet) */}
        <div className="hidden md:block">
          <StatusBar />
        </div>

        {/* Navigation Drawer Modal (Top-Left triggered) */}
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

        {/* Lazily mounted Workspace Drawers & Modals */}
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
