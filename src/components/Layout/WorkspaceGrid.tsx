import React, { useState, useRef, useEffect, useCallback, useSyncExternalStore } from 'react';
import type { SupportedLanguage } from '../../types/language';
import type { AuxiliaryTab, WorkspaceLayout } from '../../types/workspace';
import { APP_CONSTANTS } from '../../registries/constants';
import { activityBarStore } from '../../services/shell/activity-bar-store';
import { sidePanelStore } from '../../services/shell/side-panel-store';
import { DesktopWorkspaceLayout } from './DesktopWorkspaceLayout';
import { MobileWorkspaceLayout } from './MobileWorkspaceLayout';

export interface WorkspaceGridProps {
  readonly language: SupportedLanguage;
  readonly editorNode: React.ReactNode;
  readonly infoviewNode: React.ReactNode;
  readonly outputNode: React.ReactNode;
  readonly fileExplorerNode?: React.ReactNode;
  readonly isExplorerOpen?: boolean;
  readonly onToggleExplorer?: () => void;
  readonly tabsNode?: React.ReactNode;
  readonly pipelineNode?: React.ReactNode;
  readonly activityBarNode?: React.ReactNode;
  readonly sidePanelNode?: React.ReactNode;
  readonly breadcrumbsNode?: React.ReactNode;
  readonly diffViewerNode?: React.ReactNode;
  readonly isDiffActive?: boolean;
}

const DEFAULT_WORKSPACE_LAYOUT: WorkspaceLayout = {
  editorWidthRatio: 0.55,
  infoviewHeightRatio: 0.65,
  activeAuxiliaryTab: 'infoview',
  isInfoviewVisible: true,
  isOutputVisible: true,
};

function isValidAuxTab(val: unknown): val is AuxiliaryTab {
  return val === 'infoview' || val === 'output' || val === 'pipeline' || val === 'problems';
}

function sanitizeLayout(raw: unknown): WorkspaceLayout {
  if (typeof raw !== 'object' || raw === null) return { ...DEFAULT_WORKSPACE_LAYOUT };
  const rec = raw as Record<string, unknown>;
  const editorWidthRatio =
    typeof rec.editorWidthRatio === 'number' && rec.editorWidthRatio >= 0.25 && rec.editorWidthRatio <= 0.8
      ? rec.editorWidthRatio
      : DEFAULT_WORKSPACE_LAYOUT.editorWidthRatio;
  const infoviewHeightRatio =
    typeof rec.infoviewHeightRatio === 'number' && rec.infoviewHeightRatio >= 0.2 && rec.infoviewHeightRatio <= 0.8
      ? rec.infoviewHeightRatio
      : DEFAULT_WORKSPACE_LAYOUT.infoviewHeightRatio;
  const activeAuxiliaryTab = isValidAuxTab(rec.activeAuxiliaryTab)
    ? rec.activeAuxiliaryTab
    : DEFAULT_WORKSPACE_LAYOUT.activeAuxiliaryTab;
  const isInfoviewVisible =
    typeof rec.isInfoviewVisible === 'boolean'
      ? rec.isInfoviewVisible
      : DEFAULT_WORKSPACE_LAYOUT.isInfoviewVisible;
  const isOutputVisible =
    typeof rec.isOutputVisible === 'boolean'
      ? rec.isOutputVisible
      : DEFAULT_WORKSPACE_LAYOUT.isOutputVisible;
  return { editorWidthRatio, infoviewHeightRatio, activeAuxiliaryTab, isInfoviewVisible, isOutputVisible };
}

function loadInitialLayout(): WorkspaceLayout {
  try {
    const raw = localStorage.getItem(APP_CONSTANTS.LOCAL_STORAGE_LAYOUT_KEY);
    if (!raw) return { ...DEFAULT_WORKSPACE_LAYOUT };
    return sanitizeLayout(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_WORKSPACE_LAYOUT };
  }
}

export function WorkspaceGrid({
  language,
  editorNode,
  infoviewNode,
  outputNode,
  fileExplorerNode,
  isExplorerOpen = false,
  onToggleExplorer,
  tabsNode,
  pipelineNode,
  activityBarNode,
  sidePanelNode,
  breadcrumbsNode,
  diffViewerNode,
  isDiffActive = false,
}: WorkspaceGridProps): React.JSX.Element {
  const [layout, setLayout] = useState<WorkspaceLayout>(loadInitialLayout);
  const [isNarrow, setIsNarrow] = useState<boolean>(() => {
    return typeof window !== 'undefined' ? window.innerWidth < 1024 : false;
  });
  const containerRef = useRef<HTMLDivElement>(null);
  const isDraggingSplitRef = useRef<boolean>(false);

  const activitySnapshot = useSyncExternalStore(
    activityBarStore.subscribe,
    activityBarStore.getSnapshot,
  );
  const sidePanelSnapshot = useSyncExternalStore(
    sidePanelStore.subscribe,
    sidePanelStore.getSnapshot,
  );

  // Responsive breakpoint check
  useEffect(() => {
    const checkWidth = () => {
      setIsNarrow(window.innerWidth < 1024);
    };
    checkWidth();
    window.addEventListener('resize', checkWidth);
    return () => window.removeEventListener('resize', checkWidth);
  }, []);

  // Save to localStorage on change
  useEffect(() => {
    localStorage.setItem(APP_CONSTANTS.LOCAL_STORAGE_LAYOUT_KEY, JSON.stringify(layout));
  }, [layout]);

  // Horizontal resizer between Editor and Auxiliary Column
  const handleMouseDownSplit = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    isDraggingSplitRef.current = true;

    const handleMouseMove = (moveEvent: MouseEvent) => {
      if (!isDraggingSplitRef.current || !containerRef.current) return;
      const rect = containerRef.current.getBoundingClientRect();
      const newRatio = Math.max(0.25, Math.min(0.8, (moveEvent.clientX - rect.left) / rect.width));
      setLayout((prev) => ({ ...prev, editorWidthRatio: newRatio }));
    };

    const handleMouseUp = () => {
      isDraggingSplitRef.current = false;
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
    };

    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);
  }, []);

  const handleStepEditorWidth = useCallback((delta: number) => {
    setLayout((prev) => ({
      ...prev,
      editorWidthRatio: Math.max(0.25, Math.min(0.8, prev.editorWidthRatio + delta)),
    }));
  }, []);

  const setActiveTab = (tab: AuxiliaryTab) => {
    setLayout((prev) => ({ ...prev, activeAuxiliaryTab: tab }));
  };

  const isLean = language === 'lean4';
  const activeTab = layout.activeAuxiliaryTab;
  const isActivityBarLeft = activitySnapshot.position === 'left';
  const showActivityBar = !activitySnapshot.isZenMode && Boolean(activityBarNode);
  const showSidePanel =
    !activitySnapshot.isZenMode &&
    !sidePanelSnapshot.collapsed &&
    Boolean(activitySnapshot.activeActivity) &&
    Boolean(sidePanelNode || fileExplorerNode);

  const renderedSidePanel = sidePanelNode ?? (
    fileExplorerNode && (
      <div
        className={`h-full border-r border-neutral-800 transition-all duration-150 flex flex-col shrink-0 ${
          isExplorerOpen ? 'w-60 opacity-100' : 'w-0 opacity-0 overflow-hidden border-none pointer-events-none'
        }`}
      >
        {fileExplorerNode}
      </div>
    )
  );

  return (
    <div
      ref={containerRef}
      className="relative flex-1 w-full h-full overflow-hidden select-none bg-[#0b0f17]"
    >
      {!isNarrow ? (
        <DesktopWorkspaceLayout
          isLean={isLean}
          activeTab={activeTab}
          layout={layout}
          isActivityBarLeft={isActivityBarLeft}
          showActivityBar={showActivityBar}
          showSidePanel={showSidePanel}
          renderedSidePanel={renderedSidePanel}
          activityBarNode={activityBarNode}
          fileExplorerNode={fileExplorerNode}
          isExplorerOpen={isExplorerOpen}
          onToggleExplorer={onToggleExplorer}
          tabsNode={tabsNode}
          breadcrumbsNode={breadcrumbsNode}
          diffViewerNode={diffViewerNode}
          isDiffActive={isDiffActive}
          editorNode={editorNode}
          infoviewNode={infoviewNode}
          outputNode={outputNode}
          pipelineNode={pipelineNode}
          onSelectTab={setActiveTab}
          onMouseDownSplit={handleMouseDownSplit}
          onStepEditorWidth={handleStepEditorWidth}
        />
      ) : (
        <MobileWorkspaceLayout
          isLean={isLean}
          activeTab={activeTab}
          tabsNode={tabsNode}
          breadcrumbsNode={breadcrumbsNode}
          editorNode={editorNode}
          infoviewNode={infoviewNode}
          outputNode={outputNode}
          pipelineNode={pipelineNode}
          onSelectTab={setActiveTab}
        />
      )}
    </div>
  );
}
