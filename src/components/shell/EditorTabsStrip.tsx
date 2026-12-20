import React from 'react';
import { KEYBOARD_SHORTCUTS } from '../../constants/navigation';
import type { EditorTabsSnapshot } from '../../services/shell/editor-tabs-store';
import X from 'lucide-react/dist/esm/icons/x';
import Plus from 'lucide-react/dist/esm/icons/plus';
import Columns from 'lucide-react/dist/esm/icons/columns';
import RotateCcw from 'lucide-react/dist/esm/icons/rotate-ccw';
import Users from 'lucide-react/dist/esm/icons/users';
import PanelLeft from 'lucide-react/dist/esm/icons/panel-left';
import GitCompare from 'lucide-react/dist/esm/icons/git-compare';
import Wrench from 'lucide-react/dist/esm/icons/wrench';
import Sparkles from 'lucide-react/dist/esm/icons/sparkles';

export interface EditorTabsStripProps {
  readonly openTabs: readonly string[];
  readonly activeTab: string;
  readonly tabsState: EditorTabsSnapshot;
  readonly isLeftDockOpen: boolean;
  readonly isDiffMode: boolean;
  readonly isCollabDrawerOpen: boolean;
  readonly workspaceMode: 'core' | 'lab';
  readonly onToggleLeftDock: () => void;
  readonly onSelectTab: (tab: string) => void;
  readonly onCloseTab: (tab: string, e: React.MouseEvent) => void;
  readonly onNewTab: () => void;
  readonly onReopenClosedTab: () => void;
  readonly onOpenAutoCorrect: () => void;
  readonly onOpenProofAutomation: () => void;
  readonly onToggleDiffMode: () => void;
  readonly onToggleCollabDrawer: () => void;
  readonly onToggleSplit: () => void;
}

export function EditorTabsStrip({
  openTabs,
  activeTab,
  tabsState,
  isLeftDockOpen,
  isDiffMode,
  isCollabDrawerOpen,
  workspaceMode,
  onToggleLeftDock,
  onSelectTab,
  onCloseTab,
  onNewTab,
  onReopenClosedTab,
  onOpenAutoCorrect,
  onOpenProofAutomation,
  onToggleDiffMode,
  onToggleCollabDrawer,
  onToggleSplit,
}: EditorTabsStripProps): React.JSX.Element {
  return (
    <div className="flex items-center justify-between border-b border-slate-800 bg-[#0F172A] px-2 min-h-[40px] shrink-0">
      <div className="flex items-center gap-1 overflow-x-auto h-full scrollbar-none touch-pan-x py-0.5">
        <button
          type="button"
          onClick={onToggleLeftDock}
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
            onClick={() => onSelectTab(tab)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                onSelectTab(tab);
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
              onClick={(e) => onCloseTab(tab, e)}
              className="p-1 min-h-[28px] min-w-[28px] flex items-center justify-center hover:bg-slate-700/60 rounded text-slate-500 hover:text-slate-200 touch-manipulation"
              aria-label={`Close ${tab}`}
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        ))}
        <button
          type="button"
          onClick={onNewTab}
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
            onClick={onReopenClosedTab}
            className="hidden sm:flex items-center gap-1 hover:text-slate-200 text-[11px] min-h-[36px] px-2 touch-manipulation whitespace-nowrap tabular-nums"
            title={`Reopen Closed Tab (${KEYBOARD_SHORTCUTS.REOPEN_TAB})`}
          >
            <RotateCcw className="w-3 h-3" />
            <span>Reopen ({tabsState.closedStack.length})</span>
          </button>
        )}

        {workspaceMode === 'lab' && (
          <>
            <button
              type="button"
              onClick={onOpenAutoCorrect}
              className="px-2 min-h-[36px] flex items-center gap-1 hover:text-slate-200 rounded touch-manipulation whitespace-nowrap shrink-0"
              title="Open 5-Level Auto-Correction"
              aria-label="Auto-Correction"
            >
              <Wrench className="w-3.5 h-3.5" />
              <span className="hidden lg:inline">Fix</span>
            </button>

            <button
              type="button"
              onClick={onOpenProofAutomation}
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
          onClick={onToggleDiffMode}
          className={`px-2 min-h-[36px] flex items-center gap-1 hover:text-slate-200 rounded touch-manipulation whitespace-nowrap shrink-0 ${
            isDiffMode ? 'text-blue-400 bg-slate-800/60' : ''
          }`}
          title="Toggle Diff Viewer"
          aria-label="Toggle Diff Viewer"
        >
          <GitCompare className="w-3.5 h-3.5" />
          <span className="hidden lg:inline">Diff</span>
        </button>

        {workspaceMode === 'lab' && (
          <button
            type="button"
            onClick={onToggleCollabDrawer}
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
          onClick={onToggleSplit}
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
  );
}
