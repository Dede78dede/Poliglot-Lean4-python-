import { useCallback } from 'react';
import {
  DEFAULT_WORKBENCH_FILES,
  useWorkbenchBuffers,
} from './useWorkbenchBuffers';
import { useWorkbenchExecution } from './useWorkbenchExecution';
import {
  useWorkbenchOverlays,
  type LeftDockTab,
} from './useWorkbenchOverlays';
import {
  useDynamicBlueprint,
  type BlueprintSummary,
} from './useDynamicBlueprint';

export { DEFAULT_WORKBENCH_FILES };
export type { LeftDockTab, BlueprintSummary };

export function useWorkbenchShellState() {
  const overlays = useWorkbenchOverlays();
  const buffers = useWorkbenchBuffers({
    navigateToView: overlays.navigateToView,
  });
  const execution = useWorkbenchExecution({
    currentCode: buffers.currentCode,
    currentLanguage: buffers.currentLanguage,
  });
  const blueprint = useDynamicBlueprint({
    files: buffers.files,
    executionState: execution.executionState,
  });

  const handleSelectBlueprintNode = useCallback(
    (nodeId: string) => {
      const target = blueprint.blueprintNodes.find((n) => n.id === nodeId);
      if (target?.filePath) {
        buffers.focusTab(target.filePath);
      }
    },
    [blueprint.blueprintNodes, buffers],
  );

  return {
    auth: execution.auth,
    pyodide: execution.pyodide,
    projectCtx: buffers.projectCtx,
    activeView: overlays.activeView,
    files: buffers.files,
    openTabs: buffers.openTabs,
    activeTab: buffers.activeTab,
    setActiveTab: buffers.setActiveTab,
    currentCode: buffers.currentCode,
    currentLanguage: buffers.currentLanguage,
    tabsState: buffers.tabsState,
    executionState: execution.executionState,
    compilerOutputText: execution.compilerOutputText,
    monacoEditor: buffers.monacoEditor,
    setMonacoEditor: buffers.setMonacoEditor,
    zipInputRef: buffers.zipInputRef,
    blueprintNodes: blueprint.blueprintNodes,
    blueprintEdges: blueprint.blueprintEdges,
    blueprintSummary: blueprint.blueprintSummary,
    handleSelectBlueprintNode,
    isCommandPaletteOpen: overlays.isCommandPaletteOpen,
    setIsCommandPaletteOpen: overlays.setIsCommandPaletteOpen,
    isDrawerOpen: overlays.isDrawerOpen,
    setIsDrawerOpen: overlays.setIsDrawerOpen,
    isCollabDrawerOpen: overlays.isCollabDrawerOpen,
    setIsCollabDrawerOpen: overlays.setIsCollabDrawerOpen,
    isLeftDockOpen: overlays.isLeftDockOpen,
    setIsLeftDockOpen: overlays.setIsLeftDockOpen,
    leftDockTab: overlays.leftDockTab,
    setLeftDockTab: overlays.setLeftDockTab,
    isDiffMode: overlays.isDiffMode,
    setIsDiffMode: overlays.setIsDiffMode,
    isProjectDrawerOpen: overlays.isProjectDrawerOpen,
    setIsProjectDrawerOpen: overlays.setIsProjectDrawerOpen,
    isAutoCorrectOpen: overlays.isAutoCorrectOpen,
    setIsAutoCorrectOpen: overlays.setIsAutoCorrectOpen,
    isProofAutomationOpen: overlays.isProofAutomationOpen,
    setIsProofAutomationOpen: overlays.setIsProofAutomationOpen,
    isFemevDrawerOpen: overlays.isFemevDrawerOpen,
    setIsFemevDrawerOpen: overlays.setIsFemevDrawerOpen,
    isBlueprintModalOpen: overlays.isBlueprintModalOpen,
    setIsBlueprintModalOpen: overlays.setIsBlueprintModalOpen,
    isSecretsOpen: overlays.isSecretsOpen,
    setIsSecretsOpen: overlays.setIsSecretsOpen,
    isMcpDrawerOpen: overlays.isMcpDrawerOpen,
    setIsMcpDrawerOpen: overlays.setIsMcpDrawerOpen,
    isMemoryDrawerOpen: overlays.isMemoryDrawerOpen,
    setIsMemoryDrawerOpen: overlays.setIsMemoryDrawerOpen,
    isDiscoveryModalOpen: overlays.isDiscoveryModalOpen,
    setIsDiscoveryModalOpen: overlays.setIsDiscoveryModalOpen,
    isNewProjectModalOpen: overlays.isNewProjectModalOpen,
    setIsNewProjectModalOpen: overlays.setIsNewProjectModalOpen,
    isCancellingPython: execution.isCancellingPython,
    workspaceMode: overlays.workspaceMode,
    setWorkspaceMode: overlays.setWorkspaceMode,
    navigateToView: overlays.navigateToView,
    handleOpenTool: overlays.handleOpenTool,
    handleExecute: execution.handleExecute,
    handleCancelPython: execution.handleCancelPython,
    handleCloseTab: buffers.handleCloseTab,
    handleNewTab: buffers.handleNewTab,
    handleReopenClosedTab: buffers.handleReopenClosedTab,
    updateCurrentBuffer: buffers.updateCurrentBuffer,
    applyCodeInEditor: buffers.applyCodeInEditor,
  };
}
