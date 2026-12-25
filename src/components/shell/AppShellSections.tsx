/**
 * Extracted AppShell sections, shortcuts, and secondary view bindings.
 * Keeps `src/App.tsx` focused on provider hierarchy, root error boundary,
 * and lazy dual-editor / collaboration wiring.
 */

import React, { useEffect } from 'react';
import { ViewFallback } from './ViewFallback';
import { EditorTabsStrip } from './EditorTabsStrip';
import { WorkspaceModalsHost } from './WorkspaceModalsHost';
import type { useWorkbenchShellState } from '../../hooks/useWorkbenchShellState';
import { editorTabsStore } from '../../services/shell/editor-tabs-store';
import { settingsStore } from '../../services/settings/settings-store';
import {
  VIEWS,
  DEFAULT_FILE_NAMES,
  NAVIGATION_SECTIONS,
} from '../../constants/navigation';

export type WorkbenchShell = ReturnType<typeof useWorkbenchShellState>;

const DesignSystemShowcase = React.lazy(() =>
  import('../../shared/ui/showcase').then((m) => ({ default: m.DesignSystemShowcase })),
);
const FEMEVView = React.lazy(() =>
  import('../femev/FEMEVView').then((m) => ({ default: m.FEMEVView })),
);
const NotebookPanel = React.lazy(() =>
  import('../notebook/NotebookPanel').then((m) => ({ default: m.NotebookPanel })),
);
const ProofLedgerView = React.lazy(() =>
  import('./ProofLedgerView').then((m) => ({ default: m.ProofLedgerView })),
);
const StudioPreferencesView = React.lazy(() =>
  import('./StudioPreferencesView').then((m) => ({
    default: m.StudioPreferencesView,
  })),
);

function dispatchGlobalShortcut(
  e: KeyboardEvent,
  shell: Pick<
    WorkbenchShell,
    | 'handleExecute'
    | 'handleReopenClosedTab'
    | 'navigateToView'
    | 'setIsCommandPaletteOpen'
    | 'setIsDrawerOpen'
  >,
): void {
  const isMod = e.ctrlKey || e.metaKey;
  if (isMod && e.key === 'Enter') {
    e.preventDefault();
    void shell.handleExecute();
    return;
  }
  if (isMod && (e.key === 'k' || e.key === 'K')) {
    e.preventDefault();
    shell.setIsCommandPaletteOpen((prev) => !prev);
    return;
  }
  if (isMod && (e.key === 'm' || e.key === 'M')) {
    e.preventDefault();
    shell.setIsDrawerOpen((prev) => !prev);
    return;
  }
  if (isMod && e.key === ',') {
    e.preventDefault();
    settingsStore.openModal('editor');
    return;
  }
  if (isMod && e.shiftKey && (e.key === 't' || e.key === 'T')) {
    e.preventDefault();
    shell.handleReopenClosedTab();
    return;
  }
  if (e.altKey && e.key >= '1' && e.key <= '6') {
    e.preventDefault();
    const target = NAVIGATION_SECTIONS[parseInt(e.key, 10) - 1];
    if (target) {
      shell.navigateToView(target.id);
    }
  }
}

export function useGlobalStudioShortcuts(shell: WorkbenchShell): void {
  const {
    handleExecute,
    handleReopenClosedTab,
    navigateToView,
    setIsCommandPaletteOpen,
    setIsDrawerOpen,
  } = shell;

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      dispatchGlobalShortcut(e, {
        handleExecute,
        handleReopenClosedTab,
        navigateToView,
        setIsCommandPaletteOpen,
        setIsDrawerOpen,
      });
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [handleExecute, handleReopenClosedTab, navigateToView, setIsCommandPaletteOpen, setIsDrawerOpen]);
}

export function WorkspaceModeToolbar({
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

export function DualEditorTabsStrip({
  shell,
}: {
  readonly shell: WorkbenchShell;
}): React.JSX.Element {
  return (
    <EditorTabsStrip
      openTabs={shell.openTabs}
      activeTab={shell.activeTab}
      tabsState={shell.tabsState}
      isLeftDockOpen={shell.isLeftDockOpen}
      isDiffMode={shell.isDiffMode}
      isCollabDrawerOpen={shell.isCollabDrawerOpen}
      workspaceMode={shell.workspaceMode}
      onToggleLeftDock={() => shell.setIsLeftDockOpen((prev) => !prev)}
      onSelectTab={(tab) => {
        shell.setActiveTab(tab);
        shell.projectCtx.openFile(tab);
      }}
      onCloseTab={shell.handleCloseTab}
      onNewTab={shell.handleNewTab}
      onReopenClosedTab={shell.handleReopenClosedTab}
      onOpenAutoCorrect={() => shell.setIsAutoCorrectOpen(true)}
      onOpenProofAutomation={() => shell.setIsProofAutomationOpen(true)}
      onToggleDiffMode={() => shell.setIsDiffMode((prev) => !prev)}
      onToggleCollabDrawer={() => shell.setIsCollabDrawerOpen((prev) => !prev)}
      onToggleSplit={() => editorTabsStore.toggleSplit(shell.activeTab)}
    />
  );
}

export function SecondaryWorkspaceView({
  shell,
}: {
  readonly shell: WorkbenchShell;
}): React.JSX.Element | null {
  switch (shell.activeView) {
    case VIEWS.NOTEBOOK:
      return (
        <div className="h-full w-full overflow-hidden">
          <React.Suspense fallback={<ViewFallback />}>
            <NotebookPanel />
          </React.Suspense>
        </div>
      );
    case VIEWS.FEMEV:
      return (
        <React.Suspense fallback={<ViewFallback />}>
          <FEMEVView
            leanCode={shell.files[DEFAULT_FILE_NAMES.LEAN_MAIN] ?? shell.currentCode}
            theoremName="add_comm_polyglot"
            onInsertCode={(code) => shell.applyCodeInEditor(code, 'lean4')}
            onOpenFullDrawer={() => shell.setIsFemevDrawerOpen(true)}
          />
        </React.Suspense>
      );
    case VIEWS.LEDGER:
      return (
        <React.Suspense fallback={<ViewFallback />}>
          <ProofLedgerView />
        </React.Suspense>
      );
    case VIEWS.SHOWCASE:
      return (
        <div className="h-full overflow-y-auto">
          <React.Suspense fallback={<ViewFallback />}>
            <DesignSystemShowcase />
          </React.Suspense>
        </div>
      );
    case VIEWS.SETTINGS:
      return (
        <React.Suspense fallback={<ViewFallback />}>
          <StudioPreferencesView
            activeRole={shell.auth.activeRole}
            onOpenAuthModal={() => shell.auth.openAuthModal()}
            onOpenSettingsModal={() => settingsStore.openModal('editor')}
          />
        </React.Suspense>
      );
    default:
      return null;
  }
}

export function AppShellModals({
  shell,
}: {
  readonly shell: WorkbenchShell;
}): React.JSX.Element {
  return (
    <WorkspaceModalsHost
      isAuthModalOpen={shell.auth.isAuthModalOpen}
      onCloseAuthModal={() => shell.auth.closeAuthModal()}
      isCommandPaletteOpen={shell.isCommandPaletteOpen}
      onCloseCommandPalette={() => shell.setIsCommandPaletteOpen(false)}
      isProjectDrawerOpen={shell.isProjectDrawerOpen}
      onCloseProjectDrawer={() => shell.setIsProjectDrawerOpen(false)}
      onOpenZipDialog={() => shell.zipInputRef.current?.click()}
      isAutoCorrectOpen={shell.isAutoCorrectOpen}
      onCloseAutoCorrect={() => shell.setIsAutoCorrectOpen(false)}
      currentCode={shell.currentCode}
      currentLanguage={shell.currentLanguage}
      compilerOutputText={shell.compilerOutputText}
      onUpdateBuffer={shell.updateCurrentBuffer}
      isProofAutomationOpen={shell.isProofAutomationOpen}
      onCloseProofAutomation={() => shell.setIsProofAutomationOpen(false)}
      currentProject={shell.projectCtx.currentProject}
      isFemevDrawerOpen={shell.isFemevDrawerOpen}
      onCloseFemevDrawer={() => shell.setIsFemevDrawerOpen(false)}
      onApplyCodeInEditor={shell.applyCodeInEditor}
      isBlueprintModalOpen={shell.isBlueprintModalOpen}
      onCloseBlueprintModal={() => shell.setIsBlueprintModalOpen(false)}
      isSecretsOpen={shell.isSecretsOpen}
      onCloseSecrets={() => shell.setIsSecretsOpen(false)}
      isMcpDrawerOpen={shell.isMcpDrawerOpen}
      onCloseMcpDrawer={() => shell.setIsMcpDrawerOpen(false)}
      isMemoryDrawerOpen={shell.isMemoryDrawerOpen}
      onCloseMemoryDrawer={() => shell.setIsMemoryDrawerOpen(false)}
      onRestoreProject={(proj) => void shell.projectCtx.loadProject(proj)}
      isDiscoveryModalOpen={shell.isDiscoveryModalOpen}
      onCloseDiscoveryModal={() => shell.setIsDiscoveryModalOpen(false)}
      isNewProjectModalOpen={shell.isNewProjectModalOpen}
      onCloseNewProjectModal={() => shell.setIsNewProjectModalOpen(false)}
      onNavigateEditor={() => shell.navigateToView(VIEWS.EDITOR)}
    />
  );
}
