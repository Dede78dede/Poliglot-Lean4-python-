import React from 'react';
import type { BlueprintNode, BlueprintEdge } from '../../../shared/types/blueprint';
import type { LeftDockTab } from '../../hooks/useWorkbenchShellState';
import { ErrorBoundary } from '../../shared/ui/error-boundary';
import { ViewFallback } from './ViewFallback';

const FileExplorer = React.lazy(() =>
  import('../project/FileExplorer').then((m) => ({ default: m.FileExplorer })),
);
const ChatPanel = React.lazy(() =>
  import('../chat/ChatPanel').then((m) => ({ default: m.ChatPanel })),
);
const LSpecPanel = React.lazy(() =>
  import('../lean-tooling/LSpecPanel').then((m) => ({ default: m.LSpecPanel })),
);
const InteractionPanel = React.lazy(() =>
  import('../interaction/InteractionPanel').then((m) => ({ default: m.InteractionPanel })),
);
const ArchonPanel = React.lazy(() =>
  import('../orchestration/ArchonPanel').then((m) => ({ default: m.ArchonPanel })),
);
const BlueprintCanvas = React.lazy(() =>
  import('../blueprint/BlueprintCanvas').then((m) => ({ default: m.BlueprintCanvas })),
);

const DOCK_TABS: readonly {
  readonly id: LeftDockTab;
  readonly label: string;
  readonly tier: 'core' | 'lab';
}[] = [
  { id: 'explorer', label: 'Files', tier: 'core' },
  { id: 'chat', label: 'Chat', tier: 'core' },
  { id: 'lspec', label: 'LSpec', tier: 'lab' },
  { id: 'pipeline', label: 'Pipeline', tier: 'lab' },
  { id: 'archon', label: 'Archon', tier: 'lab' },
  { id: 'blueprint', label: 'DAG', tier: 'lab' },
];

export interface LeftWorkbenchDockProps {
  readonly leftDockTab: LeftDockTab;
  readonly onSelectTab: (tab: LeftDockTab) => void;
  readonly projectName: string;
  readonly blueprintNodes: readonly BlueprintNode[];
  readonly blueprintEdges: readonly BlueprintEdge[];
  readonly onImportZipClick: () => void;
  readonly onApplyCode: (code: string, targetLang?: 'lean4' | 'python', filePath?: string) => void;
  readonly onSelectBlueprintNode?: (nodeId: string) => void;
  readonly workspaceMode?: 'core' | 'lab';
}

export function LeftWorkbenchDock({
  leftDockTab,
  onSelectTab,
  projectName,
  blueprintNodes,
  blueprintEdges,
  onImportZipClick,
  onApplyCode,
  onSelectBlueprintNode,
  workspaceMode = 'lab',
}: LeftWorkbenchDockProps): React.JSX.Element {
  const visibleTabs = DOCK_TABS.filter((tab) => workspaceMode === 'lab' || tab.tier === 'core');

  return (
    <aside
      aria-label="Workbench Left Dock"
      className="w-72 md:w-80 border-r border-slate-800 bg-[#090d15] flex flex-col shrink-0 min-h-0 overflow-hidden"
    >
      <div className="flex items-center border-b border-slate-800 bg-[#06090e] px-1.5 py-1 gap-1 overflow-x-auto text-[11px] font-mono shrink-0">
        {visibleTabs.map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => onSelectTab(tab.id)}
            className={`px-2 py-1 rounded whitespace-nowrap ${
              leftDockTab === tab.id
                ? 'bg-blue-600 text-white'
                : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/60'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto">
        <ErrorBoundary fallbackTitle="Workbench Dock Panel">
          <React.Suspense fallback={<ViewFallback />}>
            {leftDockTab === 'explorer' && <FileExplorer onImportZipClick={onImportZipClick} />}
            {leftDockTab === 'chat' && <ChatPanel />}
            {leftDockTab === 'lspec' && (
              <LSpecPanel
                projectName={projectName}
                onAddToProject={(code) => onApplyCode(code, 'lean4')}
              />
            )}
            {leftDockTab === 'pipeline' && <InteractionPanel />}
            {leftDockTab === 'archon' && <ArchonPanel isEnabledDefault />}
            {leftDockTab === 'blueprint' && (
              <BlueprintCanvas
                nodes={blueprintNodes}
                edges={blueprintEdges}
                onSelectNode={onSelectBlueprintNode}
                onOpenGeneratedFile={(filePath, code) => onApplyCode(code, 'lean4', filePath)}
              />
            )}
          </React.Suspense>
        </ErrorBoundary>
      </div>
    </aside>
  );
}
