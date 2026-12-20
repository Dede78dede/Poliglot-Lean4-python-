import React from 'react';
import { VIEWS, type ActiveView } from '../../constants/navigation';
import Code2 from 'lucide-react/dist/esm/icons/code-2';
import BookOpen from 'lucide-react/dist/esm/icons/book-open';
import ShieldCheck from 'lucide-react/dist/esm/icons/shield-check';
import MoreHorizontal from 'lucide-react/dist/esm/icons/more-horizontal';
import SettingsIcon from 'lucide-react/dist/esm/icons/settings';

export interface MobileTouchNavProps {
  readonly activeView: ActiveView;
  readonly workspaceMode: 'core' | 'lab';
  readonly onSelectView: (view: ActiveView) => void;
  readonly onOpenDrawer: () => void;
}

export function MobileTouchNav({
  activeView,
  workspaceMode,
  onSelectView,
  onOpenDrawer,
}: MobileTouchNavProps): React.JSX.Element {
  return (
    <nav
      aria-label="Navigazione rapida mobile"
      className="md:hidden fixed bottom-0 left-0 right-0 z-40 bg-slate-900/95 backdrop-blur-md border-t border-slate-800 flex items-center justify-around px-2 h-14 pb-safe touch-manipulation"
    >
      <button
        type="button"
        onClick={() => onSelectView(VIEWS.EDITOR)}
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
        onClick={() => onSelectView(VIEWS.NOTEBOOK)}
        className={`flex flex-col items-center justify-center min-h-[44px] min-w-[56px] py-1 transition-colors ${
          activeView === VIEWS.NOTEBOOK ? 'text-blue-400 font-semibold' : 'text-slate-400 hover:text-slate-200'
        }`}
        aria-label="Vai al notebook"
      >
        <BookOpen className="w-5 h-5" />
        <span className="text-[10px] mt-0.5">Notebook</span>
      </button>

      {workspaceMode === 'lab' ? (
        <button
          type="button"
          onClick={() => onSelectView(VIEWS.FEMEV)}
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
          onClick={() => onSelectView(VIEWS.SETTINGS)}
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
        onClick={onOpenDrawer}
        className="flex flex-col items-center justify-center min-h-[44px] min-w-[56px] py-1 text-slate-400 hover:text-slate-200 transition-colors"
        aria-label="Altre sezioni"
      >
        <MoreHorizontal className="w-5 h-5" />
        <span className="text-[10px] mt-0.5">Altro</span>
      </button>
    </nav>
  );
}
