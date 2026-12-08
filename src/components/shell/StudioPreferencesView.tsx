import React from 'react';
import { Badge } from '../../shared/ui/badge';
import { ViewFallback } from './ViewFallback';

const RecommendationsPanel = React.lazy(() =>
  import('../config/RecommendationsPanel').then((m) => ({ default: m.RecommendationsPanel })),
);

export interface StudioPreferencesViewProps {
  readonly activeRole: string | null | undefined;
  readonly onOpenAuthModal: () => void;
  readonly onOpenSettingsModal: () => void;
}

export function StudioPreferencesView({
  activeRole,
  onOpenAuthModal,
  onOpenSettingsModal,
}: StudioPreferencesViewProps): React.JSX.Element {
  return (
    <div className="h-full p-4 sm:p-6 max-w-3xl mx-auto space-y-6 w-full overflow-y-auto">
      <header className="border-b border-slate-800 pb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-slate-100">Studio Preferences</h2>
          <p className="text-xs text-slate-400">
            Manage compiler optimization, roles, token vault, and workspace settings
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onOpenAuthModal}
            className="min-h-[40px] px-3 py-1.5 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs text-slate-200"
          >
            Sessione & Ruolo ({activeRole ?? 'guest'})
          </button>
          <button
            type="button"
            onClick={onOpenSettingsModal}
            className="min-h-[40px] px-3 py-1.5 rounded bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium"
          >
            Apri Configurazione Completa (12 Sezioni)
          </button>
        </div>
      </header>

      <div className="space-y-4 text-xs">
        <div className="flex items-center justify-between p-4 rounded-xl border border-slate-800 bg-slate-900/40 min-h-[52px]">
          <div>
            <div className="font-medium text-slate-200">React Compiler</div>
            <div className="text-slate-400">compilationMode: 'annotation' (Vite 8 Native Rust)</div>
          </div>
          <Badge variant="verified">ACTIVE</Badge>
        </div>

        <div className="flex items-center justify-between p-4 rounded-xl border border-slate-800 bg-slate-900/40 min-h-[52px]">
          <div>
            <div className="font-medium text-slate-200">List Virtualization</div>
            <div className="text-slate-400">Threshold-gated at 100 items via react-window v2</div>
          </div>
          <Badge variant="verified">ACTIVE</Badge>
        </div>

        <div className="flex items-center justify-between p-4 rounded-xl border border-slate-800 bg-slate-900/40 min-h-[52px]">
          <div>
            <div className="font-medium text-slate-200">WCAG 2.2 AA Conformance</div>
            <div className="text-slate-400">Accessible primitives &gt;=44px touch targets</div>
          </div>
          <Badge variant="verified">CONFORMANT</Badge>
        </div>
      </div>

      <React.Suspense fallback={<ViewFallback />}>
        <RecommendationsPanel />
      </React.Suspense>
    </div>
  );
}
