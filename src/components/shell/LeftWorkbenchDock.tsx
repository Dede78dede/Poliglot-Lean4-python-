import React from 'react';
import type { BlueprintNode, BlueprintEdge } from '../../../shared/types/blueprint';
import type { LeftDockTab } from '../../hooks/useWorkbenchShellState';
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

const DOCK_TABS: readonly { readonly id: LeftDockTab; readonly label: string }[] = [
  { id: 'explorer', label: 'Files' },
  { id: 'chat', label: 'Chat' },
  { id: 'lspec', label: 'LSpec' },
  { id: 'pipeline', label: 'Pipeline' },
  { id: 'archon', label: 'Archon' },
  { id: 'blueprint', label: 'DAG' },
];

export interface LeftWorkbenchDockProps {
  readonly leftDockTab: LeftDockTab;
  readonly onSelectTab: (tab: LeftDockTab) => void;
  readonly projectName: string;
  readonly blueprintNodes: readonly BlueprintNode[];
  readonly blueprintEdges: readonly BlueprintEdge[];
  readonly onImportZipClick: () => void;
  readonly onApplyCode: (code: string, targetLang?: 'lean4' | 'python', filePath?: string) => void;
}

export function LeftWorkbenchDock({
  leftDockTab,
  onSelectTab,
  projectName,
  blueprintNodes,
  blueprintEdges,
  onImportZipClick,
  onApplyCode,
}: LeftWorkbenchDockProps): React.JSX.Element {
  return (
    <aside
      aria-label="Workbench Left Dock"
      className="w-72 md:w-80 border-r border-slate-800 bg-[#090d15] flex flex-col shrink-0 min-h-0 overflow-hidden"
    >
      <div className="flex items-center border-b border-slate-800 bg-[#06090e] px-1.5 py-1 gap-1 overflow-x-auto text-[11px] font-mono shrink-0">
        {DOCK_TABS.map((tab) => (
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
              onOpenGeneratedFile={(filePath, code) => onApplyCode(code, 'lean4', filePath)}
            />
          )}
        </React.Suspense>
      </div>
    </aside>
  );
}
