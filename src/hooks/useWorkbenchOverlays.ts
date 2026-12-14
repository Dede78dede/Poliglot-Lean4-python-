import { useState, useCallback } from 'react';
import type { WorkbenchToolId } from '../components/navigation/NavigationDrawer';
import { settingsStore } from '../services/settings/settings-store';
import { useStoreSelector } from '../services/stores/use-store-selector';
import { useStorageProvider } from '../context/StorageContext';
import {
  VIEWS,
  ActiveView,
  ROUTES,
  NAVIGATION_SECTIONS,
} from '../constants/navigation';

export type LeftDockTab = 'explorer' | 'lspec' | 'chat' | 'pipeline' | 'archon' | 'blueprint';

export function useWorkbenchOverlays() {
  const storage = useStorageProvider();

  const [activeView, setActiveView] = useState<ActiveView>(() => {
    if (typeof window !== 'undefined' && window.location.pathname.startsWith(ROUTES.NOTEBOOK)) {
      return VIEWS.NOTEBOOK;
    }
    return VIEWS.EDITOR;
  });

  const [isCommandPaletteOpen, setIsCommandPaletteOpen] = useState(false);
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);
  const [isCollabDrawerOpen, setIsCollabDrawerOpen] = useState(false);
  const [isLeftDockOpen, setIsLeftDockOpen] = useState(false);
  const [leftDockTab, setLeftDockTab] = useState<LeftDockTab>('explorer');
  const [isDiffMode, setIsDiffMode] = useState(false);
  const [isProjectDrawerOpen, setIsProjectDrawerOpen] = useState(false);
  const [isAutoCorrectOpen, setIsAutoCorrectOpen] = useState(false);
  const [isProofAutomationOpen, setIsProofAutomationOpen] = useState(false);
  const [isFemevDrawerOpen, setIsFemevDrawerOpen] = useState(false);
  const [isBlueprintModalOpen, setIsBlueprintModalOpen] = useState(false);
  const [isSecretsOpen, setIsSecretsOpen] = useState(false);
  const [isMcpDrawerOpen, setIsMcpDrawerOpen] = useState(false);
  const [isMemoryDrawerOpen, setIsMemoryDrawerOpen] = useState(false);
  const [isDiscoveryModalOpen, setIsDiscoveryModalOpen] = useState(false);
  const [isNewProjectModalOpen, setIsNewProjectModalOpen] = useState(false);

  const workspaceMode = useStoreSelector(
    settingsStore,
    (s) => s.settings.appearance.workspaceMode ?? 'core',
  );

  const navigateToView = useCallback((view: ActiveView) => {
    const meta = NAVIGATION_SECTIONS.find((s) => s.id === view);
    if (
      meta?.tier === 'lab' &&
      (settingsStore.getSnapshot().settings.appearance.workspaceMode ?? 'core') !== 'lab'
    ) {
      settingsStore.updateSettings('appearance', { workspaceMode: 'lab' }, 'Switched to Advanced Lab');
    }
    setActiveView(view);
    if (typeof window !== 'undefined') {
      const targetRoute =
        view === VIEWS.NOTEBOOK
          ? ROUTES.NOTEBOOK
          : view === VIEWS.FEMEV
          ? ROUTES.FEMEV
          : view === VIEWS.LEDGER
          ? ROUTES.LEDGER
          : view === VIEWS.SHOWCASE
          ? ROUTES.SHOWCASE
          : view === VIEWS.SETTINGS
          ? ROUTES.SETTINGS
          : ROUTES.HOME;
      window.history.pushState(null, '', targetRoute);
    }
  }, []);

  const setWorkspaceMode = useCallback(
    (mode: 'core' | 'lab') => {
      settingsStore.updateSettings('appearance', { workspaceMode: mode }, `Workspace Mode: ${mode}`);
      if (mode === 'core') {
        if (leftDockTab !== 'explorer' && leftDockTab !== 'chat') {
          setLeftDockTab('explorer');
        }
        if (activeView === VIEWS.FEMEV || activeView === VIEWS.LEDGER || activeView === VIEWS.SHOWCASE) {
          setActiveView(VIEWS.EDITOR);
          if (typeof window !== 'undefined') {
            window.history.pushState(null, '', ROUTES.HOME);
          }
        }
      }
    },
    [activeView, leftDockTab],
  );

  const handleOpenTool = useCallback(
    (toolId: WorkbenchToolId) => {
      switch (toolId) {
        case 'projects':
          setIsProjectDrawerOpen(true);
          break;
        case 'autocorrect':
          navigateToView(VIEWS.EDITOR);
          setIsAutoCorrectOpen(true);
          break;
        case 'proof':
          navigateToView(VIEWS.EDITOR);
          setIsProofAutomationOpen(true);
          break;
        case 'femev-drawer':
          setIsFemevDrawerOpen(true);
          break;
        case 'blueprint-modal':
          setIsBlueprintModalOpen(true);
          break;
        case 'discovery':
          setIsDiscoveryModalOpen(true);
          break;
        case 'new-project':
          setIsNewProjectModalOpen(true);
          break;
        case 'storage':
          storage.openStorageModal();
          break;
        case 'memory':
          setIsMemoryDrawerOpen(true);
          break;
        case 'secrets':
          setIsSecretsOpen(true);
          break;
        case 'mcp':
          setIsMcpDrawerOpen(true);
          break;
        case 'diff':
          navigateToView(VIEWS.EDITOR);
          setIsDiffMode((prev) => !prev);
          break;
        case 'dock-explorer':
          navigateToView(VIEWS.EDITOR);
          setIsLeftDockOpen(true);
          setLeftDockTab('explorer');
          break;
        case 'dock-lspec':
          navigateToView(VIEWS.EDITOR);
          setIsLeftDockOpen(true);
          setLeftDockTab('lspec');
          break;
        case 'dock-chat':
          navigateToView(VIEWS.EDITOR);
          setIsLeftDockOpen(true);
          setLeftDockTab('chat');
          break;
        case 'dock-pipeline':
          navigateToView(VIEWS.EDITOR);
          setIsLeftDockOpen(true);
          setLeftDockTab('pipeline');
          break;
        case 'dock-archon':
          navigateToView(VIEWS.EDITOR);
          setIsLeftDockOpen(true);
          setLeftDockTab('archon');
          break;
        case 'dock-blueprint':
          navigateToView(VIEWS.EDITOR);
          setIsLeftDockOpen(true);
          setLeftDockTab('blueprint');
          break;
      }
    },
    [navigateToView, storage],
  );

  return {
    activeView,
    workspaceMode,
    setWorkspaceMode,
    navigateToView,
    handleOpenTool,
    isCommandPaletteOpen,
    setIsCommandPaletteOpen,
    isDrawerOpen,
    setIsDrawerOpen,
    isCollabDrawerOpen,
    setIsCollabDrawerOpen,
    isLeftDockOpen,
    setIsLeftDockOpen,
    leftDockTab,
    setLeftDockTab,
    isDiffMode,
    setIsDiffMode,
    isProjectDrawerOpen,
    setIsProjectDrawerOpen,
    isAutoCorrectOpen,
    setIsAutoCorrectOpen,
    isProofAutomationOpen,
    setIsProofAutomationOpen,
    isFemevDrawerOpen,
    setIsFemevDrawerOpen,
    isBlueprintModalOpen,
    setIsBlueprintModalOpen,
    isSecretsOpen,
    setIsSecretsOpen,
    isMcpDrawerOpen,
    setIsMcpDrawerOpen,
    isMemoryDrawerOpen,
    setIsMemoryDrawerOpen,
    isDiscoveryModalOpen,
    setIsDiscoveryModalOpen,
    isNewProjectModalOpen,
    setIsNewProjectModalOpen,
  };
}
