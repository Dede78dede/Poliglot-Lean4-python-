import React from 'react';
import { PanelLeftClose, PanelLeft } from 'lucide-react';
import type { AuxiliaryTab, WorkspaceLayout } from '../../types/workspace';
import { AuxiliaryTabBar } from './AuxiliaryTabBar';

export interface DesktopWorkspaceLayoutProps {
  readonly isLean: boolean;
  readonly activeTab: AuxiliaryTab;
  readonly layout: WorkspaceLayout;
  readonly isActivityBarLeft: boolean;
  readonly showActivityBar: boolean;
  readonly showSidePanel: boolean;
  readonly renderedSidePanel: React.ReactNode;
  readonly activityBarNode?: React.ReactNode;
  readonly fileExplorerNode?: React.ReactNode;
  readonly isExplorerOpen: boolean;
  readonly onToggleExplorer?: () => void;
  readonly tabsNode?: React.ReactNode;
  readonly breadcrumbsNode?: React.ReactNode;
  readonly diffViewerNode?: React.ReactNode;
  readonly isDiffActive: boolean;
  readonly editorNode: React.ReactNode;
  readonly infoviewNode: React.ReactNode;
  readonly outputNode: React.ReactNode;
  readonly pipelineNode?: React.ReactNode;
  readonly onSelectTab: (tab: AuxiliaryTab) => void;
  readonly onMouseDownSplit: (e: React.MouseEvent) => void;
  readonly onStepEditorWidth: (delta: number) => void;
}

export function DesktopWorkspaceLayout({
  isLean,
  activeTab,
  layout,
  isActivityBarLeft,
  showActivityBar,
  showSidePanel,
  renderedSidePanel,
  activityBarNode,
  fileExplorerNode,
  isExplorerOpen,
  onToggleExplorer,
  tabsNode,
  breadcrumbsNode,
  diffViewerNode,
  isDiffActive,
  editorNode,
  infoviewNode,
  outputNode,
  pipelineNode,
  onSelectTab,
  onMouseDownSplit,
  onStepEditorWidth,
}: DesktopWorkspaceLayoutProps): React.JSX.Element {
  return (
    <div className="flex w-full h-full">
      {isActivityBarLeft && (
        <>
          {showActivityBar && activityBarNode}
          {showSidePanel && renderedSidePanel}
        </>
      )}

      {!activityBarNode && fileExplorerNode && (
        <div
          className={`h-full border-r border-neutral-800 transition-all duration-150 flex flex-col shrink-0 ${
            isExplorerOpen ? 'w-60 opacity-100' : 'w-0 opacity-0 overflow-hidden border-none pointer-events-none'
          }`}
        >
          {fileExplorerNode}
        </div>
      )}

      <div
        style={{ width: `${layout.editorWidthRatio * 100}%` }}
        className="h-full flex flex-col relative overflow-hidden min-w-[280px]"
      >
        <div className="flex items-center bg-[#090d15] border-b border-neutral-800">
          {!activityBarNode && onToggleExplorer && (
            <button
              type="button"
              onClick={onToggleExplorer}
              title={isExplorerOpen ? 'Hide Explorer (Ctrl+B)' : 'Show Explorer (Ctrl+B)'}
              className="p-2 text-slate-400 hover:text-slate-200 hover:bg-neutral-800/80 transition-colors border-r border-neutral-800 shrink-0"
            >
              {isExplorerOpen ? <PanelLeftClose className="w-4 h-4" /> : <PanelLeft className="w-4 h-4" />}
            </button>
          )}
          <div className="flex-1 overflow-x-auto min-w-0">{tabsNode}</div>
        </div>

        {breadcrumbsNode}

        <div className="flex-1 relative overflow-hidden">
          {isDiffActive && diffViewerNode ? diffViewerNode : editorNode}
        </div>
      </div>

      {/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- WAI-ARIA Window Splitter uses focusable role="separator" */}
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize workspace panes"
        aria-valuenow={Math.round(layout.editorWidthRatio * 100)}
        aria-valuemin={25}
        aria-valuemax={80}
        tabIndex={0}
        onMouseDown={onMouseDownSplit}
        onKeyDown={(e) => {
          if (e.key === 'ArrowLeft') {
            e.preventDefault();
            onStepEditorWidth(-0.02);
          } else if (e.key === 'ArrowRight') {
            e.preventDefault();
            onStepEditorWidth(0.02);
          }
        }}
        className="w-1.5 h-full bg-neutral-900 hover:bg-blue-600 transition-colors cursor-col-resize shrink-0 z-10 border-x border-neutral-800"
      />

      <div
        style={{ width: `${(1 - layout.editorWidthRatio) * 100}%` }}
        className="flex flex-col h-full bg-[#111827] overflow-hidden min-w-[260px]"
      >
        <AuxiliaryTabBar
          isLean={isLean}
          activeTab={activeTab}
          hasPipeline={Boolean(pipelineNode)}
          onSelectTab={onSelectTab}
          variant="desktop"
        />

        <div className="flex-1 relative overflow-hidden">
          {isLean && (
            <div className={`w-full h-full flex flex-col ${activeTab === 'infoview' ? 'block' : 'hidden'}`}>
              <div
                style={{ height: `${layout.infoviewHeightRatio * 100}%` }}
                className="overflow-hidden border-b border-neutral-800"
              >
                {infoviewNode}
              </div>
              <div style={{ height: `${(1 - layout.infoviewHeightRatio) * 100}%` }} className="overflow-hidden">
                {outputNode}
              </div>
            </div>
          )}

          <div
            className={`w-full h-full ${
              activeTab === 'output' || (!isLean && activeTab === 'infoview') ? 'block' : 'hidden'
            }`}
          >
            {outputNode}
          </div>

          {pipelineNode && (
            <div className={`w-full h-full ${activeTab === 'pipeline' ? 'block' : 'hidden'}`}>{pipelineNode}</div>
          )}
        </div>
      </div>

      {!isActivityBarLeft && (
        <>
          {showSidePanel && renderedSidePanel}
          {showActivityBar && activityBarNode}
        </>
      )}
    </div>
  );
}
