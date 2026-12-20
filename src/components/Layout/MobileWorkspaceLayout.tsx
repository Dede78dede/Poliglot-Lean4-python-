import React from 'react';
import type { AuxiliaryTab } from '../../types/workspace';
import { AuxiliaryTabBar } from './AuxiliaryTabBar';

export interface MobileWorkspaceLayoutProps {
  readonly isLean: boolean;
  readonly activeTab: AuxiliaryTab;
  readonly tabsNode?: React.ReactNode;
  readonly breadcrumbsNode?: React.ReactNode;
  readonly editorNode: React.ReactNode;
  readonly infoviewNode: React.ReactNode;
  readonly outputNode: React.ReactNode;
  readonly pipelineNode?: React.ReactNode;
  readonly onSelectTab: (tab: AuxiliaryTab) => void;
}

export function MobileWorkspaceLayout({
  isLean,
  activeTab,
  tabsNode,
  breadcrumbsNode,
  editorNode,
  infoviewNode,
  outputNode,
  pipelineNode,
  onSelectTab,
}: MobileWorkspaceLayoutProps): React.JSX.Element {
  return (
    <div className="flex flex-col w-full h-full min-h-0 flex-1 overflow-hidden">
      <div className="h-1/2 min-h-0 w-full border-b border-neutral-800 overflow-hidden flex flex-col">
        {tabsNode && <div className="flex items-center bg-[#090d15] border-b border-neutral-800">{tabsNode}</div>}
        {breadcrumbsNode}
        <div className="flex-1 min-h-0 overflow-hidden">{editorNode}</div>
      </div>

      <div className="h-1/2 min-h-0 w-full flex flex-col bg-[#111827] overflow-hidden">
        <AuxiliaryTabBar
          isLean={isLean}
          activeTab={activeTab}
          hasPipeline={Boolean(pipelineNode)}
          onSelectTab={onSelectTab}
          variant="mobile"
        />

        <div className="flex-1 relative overflow-hidden">
          <div className={`w-full h-full ${activeTab === 'infoview' && isLean ? 'block' : 'hidden'}`}>
            {infoviewNode}
          </div>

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
    </div>
  );
}
