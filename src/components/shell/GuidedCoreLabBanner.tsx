import React, { useState } from 'react';
import X from 'lucide-react/dist/esm/icons/x';
import Compass from 'lucide-react/dist/esm/icons/compass';
import ArrowRight from 'lucide-react/dist/esm/icons/arrow-right';
import type { WorkbenchToolId } from '../navigation/NavigationDrawer';
import { VIEWS, type ActiveView } from '../../constants/navigation';

export const GUIDE_DISMISSED_STORAGE_KEY = 'polyglot_guide_dismissed_v1';

export interface GuidedCoreLabBannerProps {
  readonly workspaceMode: 'core' | 'lab';
  readonly blueprintNodeCount: number;
  readonly onChangeWorkspaceMode: (mode: 'core' | 'lab') => void;
  readonly onNavigateView: (view: ActiveView) => void;
  readonly onOpenTool: (toolId: WorkbenchToolId) => void;
  readonly onFocusRun: () => void;
}

function readInitialDismissed(): boolean {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return false;
    return window.localStorage.getItem(GUIDE_DISMISSED_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

export function GuidedCoreLabBanner({
  workspaceMode,
  blueprintNodeCount,
  onChangeWorkspaceMode,
  onNavigateView,
  onOpenTool,
  onFocusRun,
}: GuidedCoreLabBannerProps): React.JSX.Element | null {
  const [dismissed, setDismissed] = useState<boolean>(readInitialDismissed);

  if (dismissed) {
    return null;
  }

  const handleDismiss = () => {
    try {
      window.localStorage.setItem(GUIDE_DISMISSED_STORAGE_KEY, 'true');
    } catch {
      // Ignore storage restrictions
    }
    setDismissed(true);
  };

  return (
    <section
      aria-label="Percorso guidato Core e Lab"
      data-testid="guided-core-lab-banner"
      className="border-b border-slate-800 bg-[#080f1c] px-3 sm:px-6 py-2 flex flex-wrap items-center justify-between gap-2 text-xs shrink-0"
    >
      <div className="flex flex-wrap items-center gap-2 min-w-0">
        <div className="flex items-center gap-1.5 text-slate-300 font-medium shrink-0 mr-1">
          <Compass className="w-4 h-4 text-blue-400 shrink-0" />
          <span>Flusso guidato</span>
          <span className="text-slate-500 font-mono text-[11px]">
            ({workspaceMode === 'core' ? 'Core essenziale' : `Lab attivo · ${blueprintNodeCount} nodi DAG`})
          </span>
        </div>

        <nav aria-label="Fasi operative consigliate" className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => {
              onChangeWorkspaceMode('core');
              onNavigateView(VIEWS.EDITOR);
              onFocusRun();
            }}
            className="min-h-[40px] px-2.5 py-1.5 rounded-md border border-slate-700/80 bg-slate-900/90 hover:bg-slate-800 text-slate-200 flex items-center gap-1.5 transition-colors touch-manipulation focus:outline-hidden focus:ring-2 focus:ring-blue-500"
          >
            <span className="font-mono text-blue-400 font-semibold">1.</span>
            <span>Codice &amp; Esecuzione</span>
          </button>

          <ArrowRight className="w-3.5 h-3.5 text-slate-600 hidden sm:inline shrink-0" aria-hidden="true" />

          <button
            type="button"
            onClick={() => {
              onOpenTool('dock-chat');
            }}
            className="min-h-[40px] px-2.5 py-1.5 rounded-md border border-slate-700/80 bg-slate-900/90 hover:bg-slate-800 text-slate-200 flex items-center gap-1.5 transition-colors touch-manipulation focus:outline-hidden focus:ring-2 focus:ring-blue-500"
          >
            <span className="font-mono text-blue-400 font-semibold">2.</span>
            <span>AI Chat</span>
          </button>

          <ArrowRight className="w-3.5 h-3.5 text-slate-600 hidden sm:inline shrink-0" aria-hidden="true" />

          <button
            type="button"
            onClick={() => {
              onChangeWorkspaceMode('lab');
              onOpenTool('dock-blueprint');
            }}
            className="min-h-[40px] px-2.5 py-1.5 rounded-md border border-slate-700/80 bg-slate-900/90 hover:bg-slate-800 text-slate-200 flex items-center gap-1.5 transition-colors touch-manipulation focus:outline-hidden focus:ring-2 focus:ring-blue-500"
          >
            <span className="font-mono text-indigo-400 font-semibold">3.</span>
            <span>Lab &amp; Blueprint</span>
          </button>

          <ArrowRight className="w-3.5 h-3.5 text-slate-600 hidden sm:inline shrink-0" aria-hidden="true" />

          <button
            type="button"
            onClick={() => {
              onChangeWorkspaceMode('lab');
              onNavigateView(VIEWS.FEMEV);
            }}
            className="min-h-[40px] px-2.5 py-1.5 rounded-md border border-slate-700/80 bg-slate-900/90 hover:bg-slate-800 text-slate-200 flex items-center gap-1.5 transition-colors touch-manipulation focus:outline-hidden focus:ring-2 focus:ring-blue-500"
          >
            <span className="font-mono text-emerald-400 font-semibold">4.</span>
            <span>Verifica FEMEV</span>
          </button>
        </nav>
      </div>

      <button
        type="button"
        onClick={handleDismiss}
        aria-label="Nascondi percorso guidato"
        title="Nascondi percorso guidato"
        className="min-h-[40px] min-w-[40px] px-2 flex items-center justify-center gap-1 rounded-md border border-slate-800 bg-slate-900/70 hover:bg-slate-800 text-slate-400 hover:text-slate-200 transition-colors touch-manipulation focus:outline-hidden focus:ring-2 focus:ring-blue-500 shrink-0"
      >
        <X className="w-4 h-4" />
        <span className="hidden lg:inline text-[11px]">Chiudi guida</span>
      </button>
    </section>
  );
}
